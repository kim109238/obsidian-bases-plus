import { BasesView, Menu, Notice, setIcon, setTooltip } from 'obsidian';
import type {
	BasesAllOptions,
	BasesEntry,
	BasesPropertyId,
	BasesViewConfig,
	BasesViewRegistration,
	Plugin,
	QueryController,
	Value,
} from 'obsidian';
import { appLanguage, t, translateChoices } from '../shared/i18n';
import { DEFAULT_OPEN_MODE, addOpenItem, openModeChoices, openTarget, resolveOpenMode } from '../shared/openTarget';
import type { OpenMode } from '../shared/openTarget';
import { readConfigProperty } from '../shared/viewConfig';
import { CARD_GLYPHS, openCardValueMenu, renderCardProps } from '../shared/cardBody';
import type { CardPropRow, CardPropsHost } from '../shared/cardBody';
import {
	NewItemFolderMove,
	applyGroupPlacement,
	canMoveToGroup,
	groupSeedOptions,
	homesOf,
	placementNotice,
	planGroupSeed,
	seedGroupValue,
} from '../shared/groupSeed';
import { readEditableValue, toggleCheckbox } from './cellEditor';
import { collectValues } from './valueOrder';
import { COLOR_BY_KEY, barColorCss, barColorFor, readBarColors, readDefaultColor, resolveBarColors } from './barColors';
import type { BarColor } from './barColors';
import {
	GROUP_ORDER_ENABLED_KEY,
	GROUP_ORDER_KEY,
	MANUAL_ORDER_KEY,
	buildRowPlan,
	groupIdOf,
	groupMemberLists,
	readStringList,
	resolvePageSize,
} from './rowPlan';
import type { PlanGroup, RowLimitMode, RowPlan, SourceGroup } from './rowPlan';
import { OrderDrag } from './orderDrag';
import type { OrderSlot } from './orderDrag';
import { createPager } from './pager';
import type { PagerHandle } from './pager';
import { createErrorEl, createNoticeEl, showViewError, syncGroupAddEl, syncNoticeEl } from './viewShell';
import { CHECKBOX_KEY, CHECKBOX_MISSING_KEY, LIST_KEY, PROPERTY_DISPLAY_KEY, SHOW_EMPTY_KEY } from './calendarView';

/** `.base` 파일의 `views[].type` 에 그대로 기록된다. 바꾸면 기존 `.base` 가 뷰를 못 찾는다. */
export const PLUS_KANBAN_VIEW_TYPE = 'bases-plus-kanban';

const OPEN_MODE_KEY = 'openMode';
/**
 * 열 제한 — 표의 `Row limit` 4택 중 **그룹 계열 둘만** 남긴 것이다(디자인 B4). 뷰 전체를 끊는 페이징은
 * 칸반에서 뜻이 없다: 이미 열로 나뉘어 있어 "몇 번째 페이지"가 어느 열의 이야기인지 정해지지 않는다.
 */
const CARD_LIMIT_KEY = 'cardLimit';
const CARDS_PER_COLUMN_KEY = 'cardsPerColumn';

const CARD_LIMIT_CHOICES: Record<string, string> = {
	all: 'Show all',
	'group-top': 'Top cards per column',
	'group-pages': 'Pages per column',
};

/**
 * 기본이 페이징인 것은 표와 다르다(디자인 B4). 표가 `Show all` 을 기본으로 둔 것은 잘린 줄 모르는 상태를
 * 없애려는 것인데, 칸반은 열 바닥의 페이저와 머리의 개수가 잘림을 두 곳에서 말한다. 반대로 제한이 없으면
 * 필터 없는 base 에서 카드가 볼트 파일 수만큼 그려진다(성1).
 */
const DEFAULT_CARD_LIMIT: RowLimitMode = 'group-pages';
/** 설정 탭의 `defaultPageSize`(50)를 쓰지 않는다 — 행 높이 30px 짜리 표의 값이라 카드에는 여섯 배 다른 높이가 된다. */
const DEFAULT_CARDS_PER_COLUMN = 10;
/** 클릭과 드래그의 경계. 타임라인·달력 계약 그대로다(디자인 D4). */
const DRAG_THRESHOLD = 3;
/** 끌어 놓은 직후의 클릭 한 번을 삼키는 시간. 달력 계약 그대로다. */
const CLICK_AFTER_DRAG_MS = 250;

const NOTICE_NEEDS_GROUP = 'Kanban needs a group. Choose Group by in the toolbar.';
const NOTICE_LOCKED = 'Set a group target property to move cards.';
/** 노트가 없어 넣을 폴더를 모르는 열의 `+` 툴팁(그룹 대상 속성이 폴더인 수식 보드). */
const NOTICE_NO_HOME = 'This column has no notes, so its folder is unknown.';

/** 카드 한 장의 요소들. 풀에서 재사용하고 남는 것은 감춘다(성2). */
interface CardEl {
	el: HTMLElement;
	headEl: HTMLElement;
	checkEl: HTMLElement;
	titleEl: HTMLElement;
	pillEl: HTMLElement;
	propsEl: HTMLElement;
	propRows: CardPropRow[];
	entry: BasesEntry | null;
	/** 카드의 식별자 = 파일 경로. 드래그가 **요소가 아니라 이 값을 잡는다**(디자인 D4). */
	id: string | null;
}

/** 열 하나. 머리·카드 자리·바닥 셋으로 끝난다(디자인 A1). */
interface ColumnEl {
	el: HTMLElement;
	headEl: HTMLElement;
	valueEl: HTMLElement;
	countEl: HTMLElement;
	addEl: HTMLElement;
	cardsEl: HTMLElement;
	footEl: HTMLElement;
	moreEl: HTMLElement;
	pager: PagerHandle;
	cards: CardEl[];
	groupId: string | null;
}

/** 카드를 잡았지만 아직 3px 을 안 넘긴 상태. 넘기면 그때 드래그가 시작된다(D4). */
interface PendingDrag {
	id: string;
	pointerId: number;
	el: HTMLElement;
	x: number;
	y: number;
}

/**
 * 칸반 — **새로 그리는 상자는 열 하나뿐이다**(디자인 결론). 그룹 헤딩을 가로로 세우고 그 아래에 행 대신
 * 달력 칩을 놓으면 칸반이 된다.
 *
 * 표를 상속하지 않고 모듈만 계승한다. 달력이 택한 경계와 같다 — 열 헤더·행·전체 페이징을 안 쓰는 뷰가
 * 표를 상속하면 안 쓰는 DOM 이 생성자에서 통째로 만들어진다.
 *
 * 세로 스크롤을 만들지 않는다(임베드가 통째로 잘린다). 열의 길이를 잡는 것은 열마다 붙는 페이징이라,
 * 칸반에서 페이징은 성능 장치가 아니라 **레이아웃 장치**다.
 */
export class PlusKanbanView extends BasesView {
	type = PLUS_KANBAN_VIEW_TYPE;

	private readonly containerEl: HTMLElement;
	private readonly rootEl: HTMLElement;
	private readonly noticeEl: HTMLElement;
	private readonly boardEl: HTMLElement;
	private readonly indicatorEl: HTMLElement;
	private readonly errorEl: HTMLElement;
	private readonly columns: ColumnEl[] = [];
	private readonly cardProps: CardPropsHost;
	private readonly cardDrag: OrderDrag;

	/** 열마다 보고 있는 페이지. 저장하지 않는다 — 보는 위치이지 뷰 설정이 아니다(표와 같은 판단). */
	private readonly columnPages = new Map<string, number>();
	/** `Show all (N)` 로 펼쳐 둔 열. 저장하지 않는다. */
	private readonly expanded = new Set<string>();
	/**
	 * 이 화면이 열린 뒤 한 번이라도 그려진 열(디자인 B3). 마지막 카드를 옮겨도 열이 남는다 —
	 * 카드를 다 옮긴 열이 사라지면 그 열로 되돌릴 길이 없어진다. **저장하지 않는다**.
	 */
	private readonly seenColumns: string[] = [];
	/**
	 * 열마다 그 그룹의 실제 키 값 — 목록으로 묶은 열(태그 둘 이상 등)에 카드를 넣을 때 항목을 하나씩 심는다
	 * (`groupValueItems`). 카드를 다 옮긴 열도 열이 남으므로(세션 기억) 키도 같이 기억한다. 저장하지 않는다.
	 */
	private readonly groupKeys = new Map<string, unknown>();
	/**
	 * 위의 두 기억(`seenColumns`·`groupKeys`)이 따르는 그룹 기준. 기억은 **그 기준 안에서만** 뜻이 있다 —
	 * 기준을 바꾸면 옛 기준의 열이 새 열 옆에 남고(status → priority 로 바꾸면 "진행중"·"완료" 가 그대로 선다),
	 * 그 열에 놓으면 옛 기준의 키로 심는다. 기준이 바뀌면 둘 다 비운다(`forgetOtherGrouping`).
	 */
	private rememberedFor: BasesPropertyId | null = null;
	private plan: RowPlan | null = null;
	/**
	 * 열마다 **마지막으로 본** 그 열 노트들이 사는 폴더(groupSeed `homesOf`). 그룹 대상 속성이 폴더인 수식 보드가 옮길
	 * 폴더다. 카드를 다 옮겨 빈 열이 되어도 남는다 — 열 기억(`seenColumns`)과 같은 수명이고 함께 버린다
	 * (`forgetOtherGrouping`). 기억이 없는 빈 열은 넣을 폴더를 몰라 막는다 — 그룹 값으로 폴더를 짐작하지 않는다.
	 */
	private readonly groupHomes = new Map<string, string>();
	private pending: PendingDrag | null = null;
	/** 다른 열 위에 있다 — 놓으면 값이 바뀐다. */
	private dropColumn: ColumnEl | null = null;
	private dragEndedAt = 0;
	/**
	 * 열의 `+` 로 만든 새 노트를 그 열의 폴더로 옮기는 감시 — **표·타임라인의 그룹 `+` 와 같은 것**이다
	 * (groupSeed `NewItemFolderMove`). 이것이 없어 폴더로 묶은 보드에서 만든 노트가 누른 열이 아니라 코어가
	 * 정한 자리(그 열이 아닌 다른 열)에 나타났다.
	 */
	private readonly folderMove = new NewItemFolderMove(
		this.app,
		() => this.rootEl.ownerDocument?.defaultView
	);

	constructor(controller: QueryController, containerEl: HTMLElement) {
		super(controller);

		this.containerEl = containerEl;
		this.rootEl = containerEl.createDiv({ cls: 'bases-plus-view is-kanban' });
		this.noticeEl = createNoticeEl(this.rootEl);
		this.boardEl = this.rootEl.createDiv({ cls: 'bases-plus-kb-board' });
		// 표시자는 **보드에 하나**다 — 열마다 두면 "지금 어디로 가는가"가 화면에 여러 곳이 된다(D2).
		this.indicatorEl = this.boardEl.createDiv({ cls: 'bases-plus-drop-indicator' });
		this.errorEl = createErrorEl(this.rootEl);

		const self = this;
		this.cardProps = {
			app: this.app,
			// `config` 는 팩토리가 끝난 뒤에 붙으므로 **읽을 때** 본다(생성자에서 잡으면 undefined 다).
			get config() {
				return self.config;
			},
			refresh: () => this.onDataUpdated(),
			openValueMenu: (entry, property, evt) => this.openValueMenu(entry, property, evt),
			bind: (el, type, callback) => this.registerDomEvent(el, type, callback),
		};

		this.cardDrag = new OrderDrag({
			containerEl: this.boardEl,
			indicatorEl: this.indicatorEl,
			// 캡처는 **갱신에서 다시 붙지 않는 요소**가 쥔다. 카드가 쥐면 다시 그리는 순간 캡처가 풀린다(D4).
			captureEl: this.rootEl,
			slots: (id) => this.cardSlots(id),
			commit: (ids) => this.commitCardOrder(ids),
			// 열이 둘 이상이면 카드가 혼자라도 끌 수 있다 — 그 제스처로 **다른 열에 놓기**를 한다.
			// 감춘 열은 `groupId` 가 비어 있다(`hideColumnsFrom`) — `.hidden` 은 실물에서 늘 거짓이라 보지 않는다.
			allowSingle: () => this.columns.filter((column) => column.groupId !== null).length > 1,
		});

		this.registerDomEvent(this.rootEl, 'pointermove', (evt) => this.onPointerMove(evt));
		this.registerDomEvent(this.rootEl, 'pointerup', (evt) => this.onPointerUp(evt));
		this.registerDomEvent(this.rootEl, 'pointercancel', () => this.cancelDrag());
		this.registerDomEvent(this.rootEl, 'lostpointercapture', () => this.cancelDrag());
	}

	onunload(): void {
		this.cancelDrag();
		// 새 파일을 기다리던 감시가 남으면 뷰가 사라진 뒤에도 볼트 이벤트를 잡는다(관2).
		this.folderMove.disarm();
		this.rootEl.remove();
		this.columns.length = 0;
	}

	onDataUpdated(): void {
		// 네이티브 뷰 3종이 모두 여기서 is-loading 을 뗀다. 빠뜨리면 로딩 표시가 남는다.
		this.containerEl.removeClass('is-loading');

		try {
			this.render();
			this.errorEl.hide();
		} catch (error) {
			console.error('Bases Plus: rendering the kanban failed.', error);
			showViewError(this.errorEl);
		}
	}

	// ── 렌더 ────────────────────────────────────────────────────────────────────────

	private render(): void {
		const groups = this.sourceGroups();
		const property = this.getGroupProperty();
		this.forgetOtherGrouping(property);

		if (groups.length === 0) {
			// 그룹이 없으면 열이 없다 — 칸반은 그룹 헤딩을 세운 화면이라 그것이 없으면 성립하지 않는다.
			syncNoticeEl(this.noticeEl, t(NOTICE_NEEDS_GROUP));
			this.hideColumnsFrom(0);
			this.plan = null;
			return;
		}

		const plan = buildRowPlan({
			entries: this.data?.data ?? [],
			groups,
			limit: this.getCardLimit(),
			pageSize: this.getCardsPerColumn(),
			groupSize: this.getCardsPerColumn(),
			page: 1,
			groupPages: this.columnPages,
			expandedGroups: this.expanded,
			collapsedGroups: new Set<string>(),
			// 칸반에는 순서 토글이 없다 — 카드를 끄는 것이 이 화면의 기본 조작이라 늘 켜 둔다.
			manualOrder: true,
			groupManualOrder: this.config.get(GROUP_ORDER_ENABLED_KEY) === true,
			sorted: this.hasSort(),
			rowOrder: readStringList(this.config, MANUAL_ORDER_KEY),
			groupOrder: readStringList(this.config, GROUP_ORDER_KEY),
			rowRank: null,
			groupRank: null,
			groupDescending: this.getGroupDirection() === 'DESC',
			rankDescending: false,
		});

		this.plan = plan;
		for (const group of groups) {
			if (group.hasKey && group.key) this.groupKeys.set(groupIdOf(group), group.key);
		}
		// 노트가 있는 열만 갱신한다 — 빈 열은 마지막으로 본 폴더를 그대로 쥔다.
		for (const [id, home] of homesOf(groupMemberLists(groups, plan.order))) this.groupHomes.set(id, home);
		// 넣을 방법이 없는 그룹이면 카드를 잠그고 이유를 띠가 말한다(D3).
		syncNoticeEl(this.noticeEl, this.isLocked(plan) ? t(NOTICE_LOCKED) : null);
		this.rootEl.toggleClass('is-locked', this.isLocked(plan));

		const columns = this.columnList(plan, groups);
		const properties = this.cardProperties();
		const context = this.cardContext();

		columns.forEach((group, index) => this.renderColumn(this.getColumn(index), group, properties, context));
		this.hideColumnsFrom(columns.length);
		this.cardDrag.refresh();
	}

	/**
	 * 그룹 기준이 바뀌었으면 옛 기준의 열 기억과 키를 버린다. 같은 기준 안에서는 지킨다 — 카드를 다 옮긴 빈 열이
	 * 남아야 그 열로 되돌릴 길이 있다(디자인 B3). 방향(오름·내림)만 바뀐 것은 같은 기준이다.
	 * 기준을 끈 것(`null`)도 바뀐 것이다 — 다시 켤 때 그 사이의 기억을 들고 오지 않는다.
	 */
	private forgetOtherGrouping(property: BasesPropertyId | null): void {
		if (property === this.rememberedFor) return;

		this.rememberedFor = property;
		this.seenColumns.length = 0;
		this.groupKeys.clear();
		this.groupHomes.clear();
	}

	/**
	 * 열 목록. 셋을 합친 것이다(디자인 B3).
	 *
	 * 1. 계획이 낸 그룹 — 카드가 있는 열
	 * 2. **카드가 0장인 그룹** — 계획은 빈 그룹을 지우지만 열은 남아야 한다. 자리는 원본 그룹 차례를 따라
	 *    앞 열 뒤에 끼워 넣는다(툴바 정렬이 준 차례가 그대로 보인다)
	 * 3. 이 화면이 열린 뒤 한 번이라도 그려진 열 — 마지막 카드를 옮겨도 남는다. 저장하지 않는다
	 *
	 * 카드를 다 옮긴 열이 사라지면 그 열로 되돌릴 길이 없어진다 — 칸반에서 가장 나쁜 사고다.
	 */
	private columnList(plan: RowPlan, groups: SourceGroup[]): PlanGroup[] {
		const columns = plan.groups.slice();

		groups.forEach((group, index) => {
			const id = groupIdOf(group);
			if (columns.some((column) => column.id === id)) return;

			// 앞선 원본 그룹이 이미 서 있는 자리 바로 뒤 — 없으면 맨 앞이다.
			let at = 0;
			for (let before = index - 1; before >= 0; before--) {
				const found = columns.findIndex((column) => column.id === groupIdOf(groups[before]));
				if (found !== -1) {
					at = found + 1;
					break;
				}
			}

			columns.splice(at, 0, emptyColumn(id, group.key, group.hasKey));
		});

		for (const column of columns) {
			if (column.id !== null && this.seenColumns.indexOf(column.id) === -1) this.seenColumns.push(column.id);
		}

		for (const id of this.seenColumns) {
			if (columns.some((column) => column.id === id)) continue;

			columns.push(emptyColumn(id, null, id !== ''));
		}

		return columns;
	}

	private renderColumn(
		column: ColumnEl,
		group: PlanGroup,
		properties: BasesPropertyId[],
		context: CardContext
	): void {
		column.el.show();
		column.groupId = group.id;

		column.valueEl.empty();
		if (group.key && group.hasKey) {
			group.key.renderTo(column.valueEl, this.app.renderContext);
		} else if (group.id) {
			// 세션 기억으로 남은 빈 열 — 값 객체가 없으니 그 열의 이름(그룹 값)을 글자로 세운다(B3).
			column.valueEl.setText(group.id);
		} else {
			// 값이 비어 있는 열은 표와 같은 문구를 쓴다(`None` · ko `없음`).
			column.valueEl.setText(this.emptyGroupLabel(group.id));
		}

		column.countEl.setText(String(group.total));

		/*
		 * `+` 는 **항상 보인다**(B1). 표·타임라인이 호버로 감춘 것은 헤딩이 세로로 쌓여 줄줄이 늘어서기
		 * 때문인데, 칸반은 열마다 하나씩 나란해 그 조건이 없다. 보드에 넣을 방법이 아예 없으면 그리지 않는다(D3).
		 */
		if (this.isLocked(this.plan)) {
			column.addEl.hide();
		} else {
			/*
			 * 보드는 넣을 수 있는데 **이 열만** 못 넣는 경우가 있다 — 그룹 대상 속성이 폴더인 수식 보드에서 노트가 없고
			 * 기억해 둔 폴더도 없는 열이다. 그 열의 `+` 는 흐리게 세우고 이유를 툴팁으로 말한다(표의 못 쓰는 `+` 와 같은 모습).
			 */
			const plan = planGroupSeed(this.config, this.getGroupProperty(), group.id, this.homeOf(group.id));
			column.addEl.show();
			syncGroupAddEl(column.addEl, plan.canPlace ? null : t(NOTICE_NO_HOME));
		}

		group.entries.forEach((entry, index) => this.renderCard(column, this.getCard(column, index), entry, properties, context));
		this.hideCardsFrom(column, group.entries.length);
		this.renderColumnFoot(column, group);
	}

	/** 열 바닥 — `Show all (N)` 또는 페이저. 한 번에 하나만 보이고, 둘 다 없으면 줄 자체를 안 만든다(B4). */
	private renderColumnFoot(column: ColumnEl, group: PlanGroup): void {
		if (group.truncated) {
			column.footEl.show();
			column.footEl.removeClass('is-paged');
			column.moreEl.show();
			column.moreEl.setText(t('Show all ({{count}})', { count: group.total }));
			column.pager.update(null);
			return;
		}

		column.moreEl.hide();

		if (group.pager) {
			column.footEl.show();
			column.footEl.addClass('is-paged');
			column.pager.update(group.pager);
			return;
		}

		column.pager.update(null);
		column.footEl.hide();
	}

	private renderCard(
		column: ColumnEl,
		card: CardEl,
		entry: BasesEntry,
		properties: BasesPropertyId[],
		context: CardContext
	): void {
		const file = entry.file;

		card.el.show();
		card.entry = entry;
		card.id = file?.path ?? null;
		card.el.setAttr('data-card', card.id ?? '');
		card.titleEl.setText(file?.basename ?? '');

		this.renderCheck(card, entry, context);
		this.renderPill(card, entry, context);
		this.paintCard(card, entry, context);

		const used = renderCardProps(this.cardProps, card.propsEl, card.propRows, entry, properties, {
			namesShown: context.namesShown,
			showEmpty: context.showEmpty,
		});
		if (used === 0) card.propsEl.hide();
		else card.propsEl.show();

		// 잠긴 화면에서는 커서가 손가락이 아니라 기본 화살표다 — 잡을 수 없다는 것이 손을 대기 전에 읽힌다(D3).
		card.el.toggleClass('is-locked', !context.canMove);
	}

	/** 제목 앞 체크박스 — 달력과 같은 옵션·같은 글리프·같은 쓰기 경로다. */
	private renderCheck(card: CardEl, entry: BasesEntry, context: CardContext): void {
		if (!context.checkbox) {
			card.checkEl.hide();
			return;
		}

		const raw = readEditableValue(entry, context.checkbox);
		if (raw === '' && !context.checkboxWhenMissing) {
			card.checkEl.hide();
			return;
		}

		const checked = raw === 'true';

		card.checkEl.show();
		card.checkEl.setText(checked ? CARD_GLYPHS.done : CARD_GLYPHS.todo);
		card.checkEl.toggleClass('is-checked', checked);
	}

	/** 값 알약 — 제목 줄 **오른쪽 끝**이다(C2). 제목 뒤에 붙이면 카드마다 자리가 흔들린다. */
	private renderPill(card: CardEl, entry: BasesEntry, context: CardContext): void {
		if (!context.list) {
			card.pillEl.hide();
			return;
		}

		const text = readEditableValue(entry, context.list);

		card.pillEl.show();
		card.pillEl.setText(text === '' ? '—' : text);
	}

	/** 카드 색 — 달력 칩 산식 그대로다(옅은 채움 + 왼쪽 3px 띠). 저장 키도 두 뷰가 같은 것을 쓴다. */
	private paintCard(card: CardEl, entry: BasesEntry, context: CardContext): void {
		const found = context.colorProperty
			? barColorFor(entry, context.colorProperty, context.colorOrder, context.colors)
			: null;
		const color = found ?? context.defaultColor;

		card.el.toggleClass('is-tinted', color !== null);
		card.el.toggleClass('is-band', color !== null);
		card.el.setCssProps({ '--bases-plus-kb-color': barColorCss(color) });
	}

	// ── 요소 풀 ─────────────────────────────────────────────────────────────────────

	private getColumn(index: number): ColumnEl {
		while (this.columns.length <= index) this.columns.push(this.createColumn());

		return this.columns[index];
	}

	private createColumn(): ColumnEl {
		const el = this.boardEl.createDiv({ cls: 'bases-plus-kb-column' });
		const headEl = el.createDiv({ cls: 'bases-plus-kb-colhead' });
		// 열 머리의 자식은 **표 그룹 헤딩의 클래스를 그대로** 쓴다 — 클래스가 같으면 스타일 규칙이 하나다(A1).
		const valueEl = headEl.createDiv({ cls: 'bases-plus-group-value' });
		const countEl = headEl.createDiv({ cls: 'bases-plus-group-count' });
		headEl.createDiv({ cls: 'bases-plus-kb-spacer' });
		const addEl = headEl.createDiv({ cls: 'bases-plus-group-add clickable-icon' });
		const cardsEl = el.createDiv({ cls: 'bases-plus-kb-cards' });
		const footEl = el.createDiv({ cls: 'bases-plus-kb-colfoot' });
		const moreEl = footEl.createEl('button', { cls: 'bases-plus-group-more', attr: { type: 'button' } });

		setIcon(addEl, 'lucide-plus');
		addEl.setAttr('role', 'button');
		addEl.setAttr('tabindex', '0');
		setTooltip(addEl, t('New item'), { delay: 1 });

		const column: ColumnEl = {
			el,
			headEl,
			valueEl,
			countEl,
			addEl,
			cardsEl,
			footEl,
			moreEl,
			pager: createPager(
				footEl,
				{
					register: (target, type, handler) => this.registerDomEvent(target, type, handler),
					onGo: (page) => this.goColumnPage(column, page),
				},
				'bases-plus-kb-pager'
			),
			cards: [],
			groupId: null,
		};

		this.registerDomEvent(addEl, 'click', (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
			void this.addItem(column.groupId);
		});
		this.registerDomEvent(moreEl, 'click', (evt) => {
			evt.preventDefault();
			if (column.groupId !== null) this.expanded.add(column.groupId);
			this.onDataUpdated();
		});

		return column;
	}

	private getCard(column: ColumnEl, index: number): CardEl {
		while (column.cards.length <= index) column.cards.push(this.createCard(column));

		return column.cards[index];
	}

	private createCard(column: ColumnEl): CardEl {
		const el = column.cardsEl.createDiv({ cls: 'bases-plus-kb-card' });
		const headEl = el.createDiv({ cls: 'bases-plus-kb-card-head' });
		const card: CardEl = {
			el,
			headEl,
			checkEl: headEl.createEl('button', {
				cls: 'bases-plus-cal-check-box',
				attr: { type: 'button', 'aria-label': t('Toggle checkbox') },
			}),
			titleEl: headEl.createDiv({ cls: 'bases-plus-kb-card-title' }),
			pillEl: headEl.createEl('button', {
				cls: 'bases-plus-cal-item-pill',
				attr: { type: 'button', 'aria-label': t('Change value') },
			}),
			// 속성 목록은 **달력 칩과 같은 클래스**를 함께 단다 — 두 열 그리드 규칙이 하나라 두 화면이 저절로 같아진다.
			propsEl: el.createDiv({ cls: 'bases-plus-cal-item-props bases-plus-kb-card-props' }),
			propRows: [],
			entry: null,
			id: null,
		};

		card.checkEl.hide();
		card.pillEl.hide();
		card.propsEl.hide();

		// 카드는 **몸통을 잡는다**(D4). 손잡이를 붙이면 카드마다 grip 글리프가 생겨 시끄럽다.
		this.registerDomEvent(el, 'pointerdown', (evt) => this.onCardDown(card, evt));
		this.registerDomEvent(el, 'click', (evt) => this.onCardClick(card, evt));
		this.registerDomEvent(el, 'contextmenu', (evt) => this.onCardMenu(card, evt));

		// 카드 안 컨트롤에서 시작한 포인터는 거기서 끊는다 — 열기로도 이동으로도 새지 않는다(D4).
		this.registerDomEvent(card.checkEl, 'pointerdown', (evt) => evt.stopPropagation());
		this.registerDomEvent(card.pillEl, 'pointerdown', (evt) => evt.stopPropagation());
		this.registerDomEvent(card.checkEl, 'click', (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
			void this.toggleCheck(card);
		});
		this.registerDomEvent(card.pillEl, 'click', (evt) => {
			const property = this.readProperty(LIST_KEY);
			if (!card.entry || !property) return;

			evt.preventDefault();
			evt.stopPropagation();
			this.openValueMenu(card.entry, property, evt);
		});

		return card;
	}

	private hideColumnsFrom(index: number): void {
		for (let i = index; i < this.columns.length; i++) {
			this.columns[i].groupId = null;
			this.columns[i].el.hide();
		}
	}

	private hideCardsFrom(column: ColumnEl, index: number): void {
		for (let i = index; i < column.cards.length; i++) {
			column.cards[i].entry = null;
			column.cards[i].id = null;
			column.cards[i].el.hide();
		}
	}

	// ── 드래그 ──────────────────────────────────────────────────────────────────────

	/** 카드를 눌렀다 — 아직 드래그가 아니다. 3px 을 넘겨야 시작한다(D4). */
	private onCardDown(card: CardEl, evt: PointerEvent): void {
		if (evt.button !== 0 || card.id === null || !this.canMoveCards()) return;

		this.pending = { id: card.id, pointerId: evt.pointerId, el: card.el, x: evt.clientX, y: evt.clientY };
	}

	private onPointerMove(evt: PointerEvent): void {
		/*
		 * 버튼을 뗀 채 움직이면 누르던 카드는 잊는다. 문턱 전에는 캡처가 없어 뷰 밖에서 뗀 pointerup 이 여기 오지
		 * 않는다 — 그대로 두면 다음에 빈자리를 누르고 끌 때 **그 옛 카드**가 끌려 나온다(마우스 pointerId 는 늘 같다).
		 */
		if (this.pending && (evt.buttons & 1) === 0) this.pending = null;

		const pending = this.pending;
		if (pending && pending.pointerId === evt.pointerId && !this.cardDrag.active) {
			const moved = Math.abs(evt.clientX - pending.x) + Math.abs(evt.clientY - pending.y);
			if (moved < DRAG_THRESHOLD) return;

			this.cardDrag.start(pending.id, pending.el, evt);
		}

		this.trackColumnMove(evt);
		this.cardDrag.move(evt);
		/*
		 * 다른 열 위에서는 이동선을 감춘다 — 그 열에 놓으면 값만 바뀌고 열 안의 자리는 저장되지 않는다(놓는 순간
		 * 순서 저장을 취소한다, `onPointerUp`). 선은 순서 드래그가 그리는 것이라 늘 **원래 열** 안에 서므로,
		 * 남겨 두면 원래 열의 그 자리로 간다고 읽힌다. 원래 열로 돌아오면 다시 선다 — 그때는 차례 바꾸기다.
		 */
		this.indicatorEl.toggleClass('is-active', this.cardDrag.active && this.dropColumn === null);
		this.syncIndicatorBox();
	}

	/**
	 * 표시자의 가로 자리 — **끌고 있는 카드가 선 열의 카드 폭**이다(D2). 공통 규칙은 부모 전체를 채우므로
	 * 보드에 하나뿐인 표시자가 열을 넘나들 수 있게 자리를 커스텀 속성으로 넣는다.
	 */
	private syncIndicatorBox(): void {
		if (!this.cardDrag.active) return;

		const column = this.columnOfCard(this.draggingId());
		const cards = column ? boxOf(column.cardsEl) : null;
		const board = boxOf(this.boardEl);
		if (!cards || !board) return;

		this.indicatorEl.setCssProps({
			'--bases-plus-kb-drop-left': `${cards.left - board.left}px`,
			'--bases-plus-kb-drop-width': `${cards.right - cards.left}px`,
		});
	}

	private onPointerUp(evt: PointerEvent): void {
		this.pending = null;

		const target = this.takeDropColumn();
		if (target && this.cardDrag.active) {
			const id = this.draggingId();
			// 순서 저장 대신 열 이동이다 — 같은 제스처에서 둘 다 하면 값과 차례가 함께 흔들린다.
			this.cardDrag.cancel();
			this.dragEndedAt = Date.now();
			if (id !== null) void this.moveCardToColumn(id, target);
			return;
		}

		if (this.cardDrag.active) this.dragEndedAt = Date.now();
		this.cardDrag.end(evt);
	}

	private cancelDrag(): void {
		this.pending = null;
		this.takeDropColumn();
		this.cardDrag.cancel();
	}

	/**
	 * 끄는 도중 포인터가 어느 열 위에 있는지 본다. 드롭 대상은 머리가 아니라 **열 전체**다 —
	 * 순서 드래그의 슬롯 판정은 자기 열 안에 갇혀 있어 별개로 본다(D2).
	 */
	private trackColumnMove(evt: PointerEvent): void {
		if (!this.cardDrag.active) return;

		const from = this.columnOfCard(this.draggingId());
		const over = this.columnAt(evt.clientX, evt.clientY);
		const next = over && over !== from && this.canDropInto(over) ? over : null;

		if (this.dropColumn === next) return;

		this.dropColumn?.el.removeClass('is-drop-target');
		this.dropColumn = next;
		// 다른 열 위일 때만 물든다 — 같은 열 안 이동은 값이 안 바뀌므로 신호도 달라야 한다(D2).
		next?.el.addClass('is-drop-target');
	}

	private takeDropColumn(): ColumnEl | null {
		const column = this.dropColumn;
		if (!column) return null;

		column.el.removeClass('is-drop-target');
		this.dropColumn = null;

		return column;
	}

	private columnAt(clientX: number, clientY: number): ColumnEl | null {
		for (const column of this.columns) {
			if (column.groupId === null) continue;

			const box = boxOf(column.el);
			if (!box) continue;

			if (clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom) return column;
		}

		return null;
	}

	private columnOfCard(id: string | null): ColumnEl | null {
		if (id === null) return null;

		// 감춘 카드는 `id` 가 비어 있다(`hideCardsFrom`) — 같은 이유로 `.hidden` 을 보지 않는다.
		return this.columns.find((column) => column.cards.some((card) => card.id === id)) ?? null;
	}

	private draggingId(): string | null {
		for (const column of this.columns) {
			for (const card of column.cards) {
				if (card.id !== null && card.el.hasClass('is-being-dragged')) return card.id;
			}
		}

		return null;
	}

	/** 같은 열의 카드들 — 위에서 아래 순서. 열 경계를 여기서 잘라 넘겨 다른 열에는 표시자가 서지 않는다. */
	private cardSlots(id: string): OrderSlot[] {
		const column = this.columnOfCard(id);
		if (!column) return [];

		return column.cards
			.filter((card) => card.id !== null)
			.map((card) => ({ el: card.el, id: card.id as string }));
	}

	/**
	 * 열 안 차례를 저장한다. **자르기 전 전체 목록의 자리만 갈아 끼운다** — 페이지·열 밖 카드의 상대
	 * 위치를 지키려는 것이고, 표의 행 순서와 같은 저장 형태·같은 키다.
	 */
	private commitCardOrder(ids: string[]): void {
		const plan = this.plan;
		if (!plan || !plan.ordering) return;

		const inColumn = new Set(ids);
		let next = 0;
		const order = plan.order.map((path) => (inColumn.has(path) ? ids[next++] : path));

		this.config.set(MANUAL_ORDER_KEY, order);
		this.onDataUpdated();
	}

	/**
	 * 카드를 그 열로 옮긴다 — 속성 그룹이면 값을 쓰고, 대상이 폴더면 파일을 옮긴다.
	 * 확인 창은 없고 **간 자리를 안내로 알린다**. 쓰기 경로는 표의 그룹 이동과 같은 것이다.
	 */
	private async moveCardToColumn(id: string, column: ColumnEl): Promise<void> {
		const entry = (this.data?.data ?? []).find((item) => item.file?.path === id);
		const groupId = column.groupId;
		if (!entry?.file || groupId === null) return;

		const plan = planGroupSeed(this.config, this.getGroupProperty(), groupId, this.homeOf(groupId));
		if (!canMoveToGroup(plan, groupId)) return;

		try {
			const placed = await applyGroupPlacement(this.app, entry.file, plan, groupId, this.groupKeys.get(groupId) ?? null);
			// 값이 빈 묶음은 이름 대신 화면의 그 묶음 이름(없음)으로 알린다. 아무것도 안 바뀌었으면 안내하지 않는다.
			const notice = placementNotice(placed, groupId || this.emptyGroupLabel(groupId));
			if (notice !== null) new Notice(notice);
		} catch (error) {
			console.error('Bases Plus: moving the card into that column failed.', error);
		}

		this.onDataUpdated();
	}

	/** 그 열 노트들이 사는 폴더 — 빈 열이면 마지막으로 본 폴더다(`groupHomes`). 모르면 `null` 이다. */
	private homeOf(groupId: string | null): string | null {
		return groupId === null ? null : this.groupHomes.get(groupId) ?? null;
	}

	private canDropInto(column: ColumnEl): boolean {
		return canMoveToGroup(planGroupSeed(this.config, this.getGroupProperty(), column.groupId, this.homeOf(column.groupId)), column.groupId);
	}

	/** 카드를 끌 수 있는가 — 넣을 방법이 아예 없으면(수식 그룹에 옵션 미지정) 잠근다(D3). */
	private canMoveCards(): boolean {
		return !this.isLocked(this.plan);
	}

	private isLocked(plan: RowPlan | null): boolean {
		if (!plan) return false;

		const property = this.getGroupProperty();

		return plan.groups.every((group) => !planGroupSeed(this.config, property, group.id, this.homeOf(group.id)).canPlace);
	}

	// ── 카드 조작 ───────────────────────────────────────────────────────────────────

	private onCardClick(card: CardEl, evt: MouseEvent): void {
		// 끈 직후의 클릭은 삼킨다 — 끌어 놓고 노트가 열리면 안 된다(D4).
		if (Date.now() - this.dragEndedAt < CLICK_AFTER_DRAG_MS) return;

		const file = card.entry?.file;
		if (!file) return;

		evt.preventDefault();
		void openTarget(this.app, file, this.getOpenMode());
	}

	private onCardMenu(card: CardEl, evt: MouseEvent): void {
		const file = card.entry?.file;
		if (!file) return;

		evt.preventDefault();
		const menu = new Menu();
		addOpenItem(menu, this.app, file, this.getOpenMode());
		menu.showAtMouseEvent(evt);
	}

	private async toggleCheck(card: CardEl): Promise<void> {
		const property = this.readProperty(CHECKBOX_KEY);
		const file = card.entry?.file;
		if (!property || !card.entry || !file) return;

		await toggleCheckbox(this.app, file, property, readEditableValue(card.entry, property) === 'true');
		this.onDataUpdated();
	}

	/**
	 * 그 열에 맞춰 만든다 — 표·타임라인의 그룹 더하기와 같은 계획·같은 경로다(공통-4·공통-5). 값을 심고,
	 * 계획이 폴더를 정하면(폴더 그룹이거나 그룹 대상 속성이 폴더) 만든 뒤 그 폴더로 옮긴다.
	 */
	private async addItem(groupId: string | null): Promise<void> {
		const plan = planGroupSeed(this.config, this.getGroupProperty(), groupId, this.homeOf(groupId));
		if (!plan.canPlace) return;

		if (plan.folder !== null) this.folderMove.arm(plan.folder);

		try {
			await this.createFileForView(undefined, (frontmatter: Record<string, unknown>) =>
				seedGroupValue(this.app, frontmatter, plan, groupId, groupId === null ? null : this.groupKeys.get(groupId) ?? null)
			);
		} catch (error) {
			console.error('Bases Plus: creating the card failed.', error);
			this.folderMove.disarm();
		}
	}

	/** 목록형 값 고르기 — 달력 칩과 **같은 메뉴**다(그 base 에 실제로 있는 값이 후보다). */
	private openValueMenu(entry: BasesEntry, property: BasesPropertyId, evt: MouseEvent): void {
		// 메뉴는 **칸반 카드와 같은 모듈**이다 — 같은 값 후보를 두 화면이 다르게 내지 않는다.
		openCardValueMenu({
			app: this.app,
			entries: this.data?.data ?? [],
			entry,
			property,
			evt,
			onDone: () => this.onDataUpdated(),
		});
	}

	private goColumnPage(column: ColumnEl, page: number): void {
		if (column.groupId === null) return;

		this.columnPages.set(column.groupId, page);
		this.onDataUpdated();
	}

	// ── 설정 읽기 ───────────────────────────────────────────────────────────────────

	private cardContext(): CardContext {
		const colorProperty = this.readProperty(COLOR_BY_KEY);
		const order = colorProperty
			? collectValues(this.data?.data ?? [], colorProperty, Array.from(readBarColors(this.config).keys()))
			: [];

		return {
			checkbox: this.readProperty(CHECKBOX_KEY),
			checkboxWhenMissing: this.config.get(CHECKBOX_MISSING_KEY) === true,
			list: this.readProperty(LIST_KEY),
			colorProperty,
			colorOrder: order,
			colors: colorProperty ? resolveBarColors(order, readBarColors(this.config)) : new Map<string, BarColor>(),
			defaultColor: readDefaultColor(this.config),
			namesShown: this.config.get(PROPERTY_DISPLAY_KEY) !== 'values',
			showEmpty: this.config.get(SHOW_EMPTY_KEY) === true,
			canMove: this.canMoveCards(),
		};
	}

	/** 카드에 그릴 속성 — 파일 이름은 뺀다(제목이 이미 말한다). */
	private cardProperties(): BasesPropertyId[] {
		return (this.data?.properties ?? []).filter((property) => property !== 'file.name');
	}

	private sourceGroups(): SourceGroup[] {
		const grouped = this.data?.groupedData ?? [];
		if (!grouped.some((group) => group.key != null)) return [];

		return grouped.map((group) => ({
			key: (group.key ?? null) as Value | null,
			hasKey: hasGroupKey(group),
			entries: group.entries,
		}));
	}

	private getCardLimit(): RowLimitMode {
		const stored = this.config.get(CARD_LIMIT_KEY);

		return stored === 'all' || stored === 'group-top' || stored === 'group-pages' ? stored : DEFAULT_CARD_LIMIT;
	}

	private getCardsPerColumn(): number {
		return resolvePageSize(this.config.get(CARDS_PER_COLUMN_KEY), DEFAULT_CARDS_PER_COLUMN);
	}

	private getOpenMode(): OpenMode {
		return resolveOpenMode(this.config.get(OPEN_MODE_KEY));
	}

	private readProperty(key: string): BasesPropertyId | null {
		return readConfigProperty(this.config, key);
	}

	/**
	 * `BasesViewConfig.groupBy` 는 d.ts 공개 멤버가 아니라 캐스팅으로 읽는다 — 표가 이미 쓰는
	 * **읽기 전용 1지점**과 같은 자리다(비공개 지점이 늘지 않는다).
	 */
	private getGroupProperty(): BasesPropertyId | null {
		const property = this.readGroupBy()?.property;

		return typeof property === 'string' ? (property as BasesPropertyId) : null;
	}

	private getGroupDirection(): string | null {
		const direction = this.readGroupBy()?.direction;

		return typeof direction === 'string' ? direction : null;
	}

	private readGroupBy(): { property?: unknown; direction?: unknown } | undefined {
		return (this.config as unknown as { groupBy?: { property?: unknown; direction?: unknown } })?.groupBy;
	}

	private hasSort(): boolean {
		try {
			const config = this.config as unknown as { getSort?: () => unknown[] };

			return typeof config.getSort === 'function' ? (config.getSort() ?? []).length > 0 : false;
		} catch {
			return false;
		}
	}

	/**
	 * 값이 비어 있는 열의 이름. 표의 헤딩과 같은 문구를 쓴다 — 그쪽 함수가 파일 안에 갇혀 있어
	 * 같은 세 줄이 여기 한 번 더 있다(표는 지금 다른 담당이 고치는 중이라 손대지 않았다).
	 */
	private emptyGroupLabel(id: string | null): string {
		if (id === null) return '';

		return appLanguage() === 'ko' ? '없음' : 'None';
	}
}

/** 카드가 0장인 열. 빈 열은 오류가 아니라 "이 상태인 일이 지금 없다"는 정상 상태라 문구를 넣지 않는다(B3). */
function emptyColumn(id: string, key: Value | null, hasKey: boolean): PlanGroup {
	return { id, key, hasKey, entries: [], total: 0, collapsed: false, truncated: false, pager: null };
}

/** 카드 한 장이 알아야 할 설정. 카드마다 config 를 읽으면 같은 답을 수백 번 구한다(성1). */
interface CardContext {
	checkbox: BasesPropertyId | null;
	checkboxWhenMissing: boolean;
	list: BasesPropertyId | null;
	colorProperty: BasesPropertyId | null;
	colorOrder: string[];
	colors: Map<string, BarColor>;
	defaultColor: BarColor | null;
	namesShown: boolean;
	showEmpty: boolean;
	/** 카드를 끌 수 있는가 — 잠긴 화면에서는 커서가 기본 화살표다(D3). */
	canMove: boolean;
}

/** 그룹 키가 있는지 — 컨트롤러는 함수로 주기도 하고 값으로 주기도 한다. */
function hasGroupKey(group: { hasKey?: unknown; key?: unknown }): boolean {
	if (typeof group.hasKey === 'function') return (group.hasKey as () => boolean)();
	if (typeof group.hasKey === 'boolean') return group.hasKey;

	return group.key != null;
}

interface Box {
	top: number;
	bottom: number;
	left: number;
	right: number;
}

function boxOf(el: HTMLElement): Box | null {
	const measurable = el as { getBoundingClientRect?: () => Box };

	return typeof measurable.getBoundingClientRect === 'function' ? measurable.getBoundingClientRect() : null;
}

/**
 * 뷰 옵션 — 달력과 겹치는 것은 **이름·종류·기본값·거동이 모두 같다**(디자인 F).
 * 같은 일을 하는 옵션이 뷰마다 다른 이름을 갖지 않는다.
 */
export function kanbanViewOptions(config?: BasesViewConfig): BasesAllOptions[] {
	return [
		{
			type: 'dropdown',
			key: OPEN_MODE_KEY,
			// 카드를 누를 때마다 걸리는 설정이라 가장 자주 바뀐다 — 그래서 맨 위다.
			displayName: t('Open items with'),
			default: DEFAULT_OPEN_MODE,
			options: openModeChoices(),
		},
		{
			type: 'dropdown',
			key: CARD_LIMIT_KEY,
			displayName: t('Card limit'),
			default: DEFAULT_CARD_LIMIT,
			options: translateChoices(CARD_LIMIT_CHOICES),
		},
		{
			type: 'text',
			key: CARDS_PER_COLUMN_KEY,
			displayName: t('Cards per column'),
			placeholder: String(DEFAULT_CARDS_PER_COLUMN),
			shouldHide: () => config?.get(CARD_LIMIT_KEY) === 'all',
		},
		{ type: 'property', key: COLOR_BY_KEY, displayName: t('Color by') },
		{
			type: 'dropdown',
			key: PROPERTY_DISPLAY_KEY,
			displayName: t('Properties in item'),
			default: 'names',
			options: translateChoices({ names: 'Name and value', values: 'Values only' }),
		},
		{ type: 'toggle', key: SHOW_EMPTY_KEY, displayName: t('Show empty properties'), default: false },
		{ type: 'property', key: CHECKBOX_KEY, displayName: t('Before title') },
		{
			type: 'toggle',
			key: CHECKBOX_MISSING_KEY,
			displayName: t('Checkbox on notes without it'),
			default: false,
			shouldHide: () => !config?.get(CHECKBOX_KEY),
		},
		{ type: 'property', key: LIST_KEY, displayName: t('Editable property') },
		// 그룹에 넣는 방법 — 카드를 다른 열로 끌기와 열 `+` 가 읽는다. 정의는 groupSeed 한 곳이다.
		// 그룹 기준에 쓸 수 있으면(노트 속성·태그·폴더) 감춘다 — 그 기준이 먼저라 이 옵션을 읽지 않는다.
		...groupSeedOptions(config),
	] as BasesAllOptions[];
}

export function createPlusKanbanRegistration(): BasesViewRegistration {
	return {
		name: t('Plus kanban'),
		// 코어가 열·보드에 쓰는 그 글리프다.
		icon: 'columns-3',
		factory: (controller, containerEl) => new PlusKanbanView(controller, containerEl),
		options: (config: BasesViewConfig) => kanbanViewOptions(config),
	};
}

/** @returns Bases 코어 플러그인이 꺼져 있으면 false. */
export function registerPlusKanbanView(plugin: Plugin): boolean {
	return plugin.registerBasesView(PLUS_KANBAN_VIEW_TYPE, createPlusKanbanRegistration());
}

export { CARD_LIMIT_KEY, CARDS_PER_COLUMN_KEY };
