import { BasesView, Menu, Notice, setIcon, setTooltip } from 'obsidian';
import type {
	App,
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
import { OPTION_GROUPS, optionGroup, readConfigProperty } from '../shared/viewConfig';
import { CARD_GLYPHS, holdCardPick, pickCardValue, releaseCardPicks, renderCardPill, renderCardProps } from '../shared/cardBody';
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
import { isCheckboxForm, isCheckboxProperty, isEditableProperty, readEditableValue, toggleCheckbox } from './cellEditor';
import { barColorCss, readBarColor, renderCustomSwatch, renderPaletteSwatches, renderSwatch } from './barColors';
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
/**
 * 카드 제목 줄내림(1.2 요구 18 — "제목, 줄내림 할지 여부 필요", 마스터 답 8번 ⓑ 세 갈래). 기본은 1.1 화면 그대로 두 줄이다
 * (팀 결정 1). 달력의 `Wrap item text` 토글과 이름을 맞추지 않은 것은 두 값이 아니라 셋이라서다.
 */
const TITLE_LINES_KEY = 'titleLines';
type TitleLines = 'one' | 'two' | 'all';
const DEFAULT_TITLE_LINES: TitleLines = 'two';
/**
 * 열 폭(1.2 요구 13 — "사이즈 조절 되도록", 마스터 답 5번 ⓐ). 열 경계를 끌어 **모든 열을 같은 폭**으로 정하고 base 에
 * 저장한다. 비어 있으면 CSS 기본(`--bases-plus-kb-col-width`)이다 — 쓰던 base 는 끌기 전까지 그대로다(팀 결정 1).
 * 열마다 따로 두지 않는 이유는 디자인 B2 — 같은 카드가 열마다 다른 모습이 되지 않게 한다.
 */
const COLUMN_WIDTH_KEY = 'columnWidth';
/** 카드 제목 한 줄에 서너 글자는 남는 폭 — 그보다 좁으면 값 알약과 제목이 서로를 지운다. */
const MIN_COLUMN_WIDTH = 160;
/** 노트 본문 폭(`--file-line-width` 700px)에 열 하나가 겨우 드는 폭. 그 이상은 보드가 칸반이 아니라 목록이 된다. */
const MAX_COLUMN_WIDTH = 640;
/**
 * 열 색(1.2 요구 15·20 — "색상은 백그라운드 색상으로. 위에서 바로 설정"). 열 머리의 팔레트 단추로 **그 열 값의 색**을 고르고
 * 열 배경을 그 색으로 옅게 칠한다. 저장 형태는 `{ 그룹 값: 팔레트 번호 }` 다 — 카드 색(`Color by` · `barColors`)과 키를
 * 나눈다. 카드 색은 아무 속성으로나 고르는 것이라, 한 표에 섞으면 열 값과 다른 속성의 값이 한 이름으로 부딪친다.
 * 정하지 않은 열은 칠하지 않는다 — 쓰던 base 는 고르기 전까지 그대로다(팀 결정 1).
 */
const COLUMN_COLORS_KEY = 'columnColors';
const TITLE_LINES_CHOICES: Record<TitleLines, string> = {
	one: 'One line',
	two: 'Two lines',
	all: 'Full title',
};
/**
 * 카드 높이. 카드 안 여백과 간격을
 * 함께 고른다(최소 높이는 두지 않는다 — 걸면 내용이 위에 붙고 아래만 빈다). 기본은 **보통**(여백 12 · 제목–속성 6 · 속성 줄 사이 4)이다.
 * 좁게는 여백 8 · 4 · 2 로 1.2 에 가까운 촘촘한 카드, 넓게는 위아래 16 · 8 · 6. 값은 CSS 가 가진다(styles.css `is-card-…`) — 뷰는
 * 클래스 하나만 건다.
 */
const CARD_HEIGHT_KEY = 'cardHeight';
type CardHeight = 'compact' | 'medium' | 'large';
const DEFAULT_CARD_HEIGHT: CardHeight = 'medium';
const CARD_HEIGHT_CHOICES: Record<CardHeight, string> = {
	compact: 'Compact',
	medium: 'Medium',
	large: 'Large',
};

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
	/** 제목 앞자리가 체크박스가 아닐 때 서는 알약 — 달력 칩과 같은 클래스·같은 동작이다(칸반 기준 F 7번). */
	leadPillEl: HTMLElement;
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
	/** 열 오른쪽 경계의 폭 손잡이 — 표 열 폭 손잡이와 같은 모습이다(1.2 요구 13). */
	resizerEl: HTMLElement;
	/** 열 색 단추와 그 아래 펼치는 색 줄(1.2 요구 15·20). */
	paletteEl: HTMLElement;
	swatchesEl: HTMLElement;
	/** 색 줄을 세운 그룹 — 펼친 동안 같은 줄을 지키려고 기억한다. */
	swatchesFor: string | null;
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

/** 열 폭을 끄는 중. 놓을 때 한 번 저장한다 — 끄는 동안 쓰면 `.base`(임베드면 호스트 노트)를 그만큼 다시 쓴다. */
interface ColumnResize {
	pointerId: number;
	handleEl: HTMLElement;
	startX: number;
	startWidth: number;
	width: number;
}

/** 카드나 열 머리를 잡았지만 아직 3px 을 안 넘긴 상태. 넘기면 그때 드래그가 시작된다(D4). */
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
	/** 열 차례를 바꿀 때 서는 **세로** 표시자(1.2 요구 17) — 표 열 머리의 표시자와 같은 클래스다. */
	private readonly columnIndicatorEl: HTMLElement;
	private readonly errorEl: HTMLElement;
	private readonly columns: ColumnEl[] = [];
	private readonly cardProps: CardPropsHost;
	private readonly cardDrag: OrderDrag;
	/** 열 머리를 끌어 열 차례를 바꾼다(1.2 요구 17). 카드 끌기와 같은 모듈이고 방향만 가로다. */
	private readonly columnDrag: OrderDrag;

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
	/** 열 머리를 눌렀다 — 3px 을 넘기면 열 끌기가 시작된다. 그 전에 떼면 클릭이다(`+` 는 머리 안에 있다). */
	private pendingColumn: PendingDrag | null = null;
	/** 색 줄을 펼친 열. 한 번에 하나다 — 저장하지 않는다(보는 상태다). */
	private swatchingColumn: string | null = null;
	private resize: ColumnResize | null = null;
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
		this.columnIndicatorEl = this.boardEl.createDiv({ cls: 'bases-plus-column-drop bases-plus-kb-col-drop' });
		this.errorEl = createErrorEl(this.rootEl);

		// getter 안의 `this` 는 host 객체라 뷰의 config 는 화살표 함수로 읽는다(그 안의 `this` 는 뷰다).
		const currentConfig = (): BasesViewConfig => this.config;
		this.cardProps = {
			app: this.app,
			// `config` 는 팩토리가 끝난 뒤에 붙으므로 **읽을 때** 본다(생성자에서 잡으면 undefined 다).
			get config() {
				return currentConfig();
			},
			refresh: () => this.onDataUpdated(),
			openValueMenu: (entry, property, el, replace) => this.openValueMenu(entry, property, el, replace),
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

		/*
		 * 열 차례 — 열 머리를 끌면 **옵션 없이 바로** 바뀌고 저장된다(1.2 요구 17 · 팀 결정 5). 카드 차례가 토글 없이 늘 켜져
		 * 있는 것과 같은 판단이다. 저장은 표의 그룹 수동 순서와 같은 키(`groupOrder` + `groupOrderEnabled`)라 레이아웃을 표로
		 * 바꿔도 같은 차례가 산다. 되돌리기는 열 머리 우클릭의 "툴바 정렬 차례로 되돌리기"다.
		 */
		this.columnDrag = new OrderDrag({
			containerEl: this.boardEl,
			indicatorEl: this.columnIndicatorEl,
			captureEl: this.rootEl,
			axis: 'x',
			slots: () => this.columnSlots(),
			commit: (ids) => this.commitColumnOrder(ids),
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

		// 끄는 중이면 그 폭을 지킨다 — 다른 갱신이 와도 손 밑의 경계가 튀지 않게(저장은 놓을 때).
		if (!this.resize) this.applyColumnWidth(this.readColumnWidth());
		// 제목 줄내림은 보드 전체에 한 번 건다 — 카드마다 읽지 않는다(성1).
		const titleLines = this.getTitleLines();
		this.rootEl.toggleClass('is-title-one', titleLines === 'one');
		this.rootEl.toggleClass('is-title-all', titleLines === 'all');
		const cardHeight = this.getCardHeight();
		this.rootEl.toggleClass('is-card-compact', cardHeight === 'compact');
		this.rootEl.toggleClass('is-card-large', cardHeight === 'large');

		const columns = this.columnList(plan, groups);
		const properties = this.cardProperties();
		const context = this.cardContext();

		columns.forEach((group, index) => this.renderColumn(this.getColumn(index), group, properties, context));
		this.hideColumnsFrom(columns.length);
		this.cardDrag.refresh();
		this.columnDrag.refresh();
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

		return this.inManualOrder(columns);
	}

	/**
	 * 끌어 정한 열 차례(1.2 요구 17)가 켜져 있으면 **빈 열까지** 그 차례로 세운다. 계획 층은 카드가 있는 그룹만 수동 순서로
	 * 세우고, 빈 열은 위에서 원본 차례의 이웃 뒤에 끼우므로 그대로 두면 끌어 놓은 빈 열이 제자리로 돌아간다.
	 * 저장된 차례에 없는 열(새로 생긴 값)은 뒤에 원래 차례대로 선다 — 표의 그룹 순서 3단과 같은 규칙이다.
	 */
	private inManualOrder(columns: PlanGroup[]): PlanGroup[] {
		if (this.config.get(GROUP_ORDER_ENABLED_KEY) !== true) return columns;

		const rank = new Map<string, number>();
		readStringList(this.config, GROUP_ORDER_KEY).forEach((id, index) => {
			if (!rank.has(id)) rank.set(id, index);
		});
		if (rank.size === 0) return columns;

		const at = (column: PlanGroup): number => (column.id === null ? -1 : rank.get(column.id) ?? -1);

		return columns
			.map((column, index) => ({ column, index }))
			.sort((a, b) => {
				const ra = at(a.column);
				const rb = at(b.column);
				if (ra !== -1 && rb !== -1) return ra - rb;
				if (ra !== -1) return -1;
				if (rb !== -1) return 1;

				return a.index - b.index;
			})
			.map((item) => item.column);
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
		this.paintColumn(column, group.id);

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

		this.renderLead(card, entry, context);
		this.renderPill(card, entry, context);

		const used = renderCardProps(this.cardProps, card.propsEl, card.propRows, entry, properties, {
			namesShown: context.namesShown,
			showEmpty: context.showEmpty,
		});
		if (used === 0) card.propsEl.hide();
		else card.propsEl.show();

		// 잠긴 화면에서는 커서가 손가락이 아니라 기본 화살표다 — 잡을 수 없다는 것이 손을 대기 전에 읽힌다(D3).
		card.el.toggleClass('is-locked', !context.canMove);
	}

	/**
	 * 제목 앞자리 — **달력과 같은 규칙**이다(칸반 기준 F 7번, 달력 `renderLead`). 그 노트의 값이 체크박스 형태면
	 * 글리프로 서고 누르면 뒤집힌다. 그 밖이면 오른쪽 값 알약과 같은 알약이 서고 누르면 값 메뉴가 뜬다.
	 * 형태는 **카드마다** 그 노트의 값으로 가린다 — 체크박스로 등록된 속성이라도 그 노트에 글·목록이 적혀 있으면
	 * 알약이다(1.2 마스터 결정 D18). 값이 비면 등록 타입을 따른다.
	 *
	 * 1.1 칸반은 타입을 보지 않고 늘 글리프를 그려, 글 속성(`status: 진행중`)에서 누르면 값이 `true` 로
	 * 덮였다(1.2 요구 14 · 교차 검토 1-1).
	 */
	private renderLead(card: CardEl, entry: BasesEntry, context: CardContext): void {
		// 이 자리에 값 고르기가 열려 있고 같은 노트면 칸을 지킨다. 다른 노트가 왔으면 쓰지 않고 닫힌다(지적 2).
		if (holdCardPick(card.leadPillEl, entry, context.lead)) {
			card.checkEl.hide();
			card.leadPillEl.hide();
			return;
		}

		if (!context.lead) {
			card.checkEl.hide();
			card.leadPillEl.hide();
			return;
		}

		const raw = readEditableValue(entry, context.lead);

		if (!isCheckboxForm(this.app, entry, context.lead)) {
			card.checkEl.hide();
			fillPill(card.leadPillEl, raw);
			return;
		}

		card.leadPillEl.hide();
		// 속성이 없는 노트에는 기본으로 안 세운다 — 누르면 없던 키가 생긴다(달력 2차 11번 하위와 같은 판단).
		if (raw === '' && !context.checkboxWhenMissing) {
			card.checkEl.hide();
			return;
		}

		const checked = raw === 'true';

		card.checkEl.show();
		card.checkEl.setText(checked ? CARD_GLYPHS.done : CARD_GLYPHS.todo);
		card.checkEl.toggleClass('is-checked', checked);
	}

	/**
	 * 값 알약 — 제목 줄 **오른쪽 끝**이다(C2). 제목 뒤에 붙이면 카드마다 자리가 흔들린다.
	 * 그 노트의 값이 체크박스 형태면 알약 대신 글리프가 선다 — 달력 칩과 같은 공용 함수다(1.2 확인 시트 마스터 요청).
	 */
	private renderPill(card: CardEl, entry: BasesEntry, context: CardContext): void {
		renderCardPill(this.cardProps, card.pillEl, entry, context.list);
	}

	/*
	 * 카드 색은 따로 칠하지 않는다 — **그 카드가 놓인 열의 색**을 따른다. 열이 `--bases-plus-kb-col-color` 를 갖고 카드는 CSS 가 그 값을 물려받아 바탕·테두리를 맞춘다.
	 * 1.2 까지의 `Color by`(카드마다 값별 색)는 칸반에서 걷었다 — 쓰던 base 의 저장값(`colorBy`·`barColors`·`defaultColor`)은
	 * 읽지도 쓰지도 않는다. 달력·타임라인의 같은 키는 그대로다.
	 */

	// ── 요소 풀 ─────────────────────────────────────────────────────────────────────

	private getColumn(index: number): ColumnEl {
		while (this.columns.length <= index) this.columns.push(this.createColumn());

		return this.columns[index];
	}

	private createColumn(): ColumnEl {
		const el = this.boardEl.createDiv({ cls: 'bases-plus-kb-column' });
		const headEl = el.createDiv({ cls: 'bases-plus-kb-colhead' });
		/*
		 * 폭 손잡이는 **표 열 폭 손잡이와 같은 클래스**다 — 같은 성격은 같은 모습(두께·커서·활성색). 자리만 열 사이 틈의
		 * 가운데로 옮긴다(styles.css `.bases-plus-kb-col-resizer`). 어느 열 경계를 끌어도 모든 열이 같이 변한다.
		 */
		const resizerEl = el.createDiv({ cls: 'bases-plus-th-resizer bases-plus-kb-col-resizer' });
		// 열 머리의 자식은 **표 그룹 헤딩의 클래스를 그대로** 쓴다 — 클래스가 같으면 스타일 규칙이 하나다(A1).
		const valueEl = headEl.createDiv({ cls: 'bases-plus-group-value' });
		const countEl = headEl.createDiv({ cls: 'bases-plus-group-count' });
		headEl.createDiv({ cls: 'bases-plus-kb-spacer' });
		// 열 색 단추 — `+` 앞이다. 평소에는 머리에 손을 올릴 때 드러난다(칸반 기준 F — 열마다 서면 머리가 시끄럽다).
		const paletteEl = headEl.createDiv({ cls: 'bases-plus-kb-palette clickable-icon' });
		const addEl = headEl.createDiv({ cls: 'bases-plus-group-add clickable-icon' });
		// 색 줄은 머리 **바로 아래**다 — "위에서 바로 설정". 고르면 접힌다.
		const swatchesEl = el.createDiv({ cls: 'bases-plus-kb-swatches' });
		const cardsEl = el.createDiv({ cls: 'bases-plus-kb-cards' });
		const footEl = el.createDiv({ cls: 'bases-plus-kb-colfoot' });
		const moreEl = footEl.createEl('button', { cls: 'bases-plus-group-more', attr: { type: 'button' } });

		setIcon(paletteEl, 'lucide-palette');
		paletteEl.setAttr('role', 'button');
		paletteEl.setAttr('tabindex', '0');
		setTooltip(paletteEl, t('Column color'), { delay: 1 });
		swatchesEl.hide();

		setIcon(addEl, 'lucide-plus');
		addEl.setAttr('role', 'button');
		addEl.setAttr('tabindex', '0');
		setTooltip(addEl, t('New item'), { delay: 1 });

		const column: ColumnEl = {
			el,
			headEl,
			resizerEl,
			paletteEl,
			swatchesEl,
			swatchesFor: null,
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
		this.registerDomEvent(resizerEl, 'pointerdown', (evt) => this.onResizeStart(column, evt));
		// 열 머리를 끌면 열 차례가 바뀐다(요구 17). `+` 위의 누름은 끌기가 아니다 — 끊지 않으면 `+` 를 누르다 3px 떨린 손이 열을 옮긴다.
		this.registerDomEvent(headEl, 'pointerdown', (evt) => this.onHeadDown(column, evt));
		this.registerDomEvent(addEl, 'pointerdown', (evt) => evt.stopPropagation());
		this.registerDomEvent(paletteEl, 'pointerdown', (evt) => evt.stopPropagation());
		this.registerDomEvent(paletteEl, 'click', (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
			this.toggleSwatches(column);
		});
		this.registerDomEvent(headEl, 'contextmenu', (evt) => this.onHeadMenu(evt));
		// 두 번 누르면 기본 폭으로 — 표 열 폭 손잡이의 "되돌리기" 감각을 잇는다. 저장값을 지우는 것이 곧 되돌리기다.
		this.registerDomEvent(resizerEl, 'dblclick', (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
			this.resetColumnWidth();
		});
		// 손잡이 위 클릭이 다른 데로 새지 않게 한다.
		this.registerDomEvent(resizerEl, 'click', (evt) => evt.stopPropagation());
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
			// 클래스는 달력의 제목 앞 알약 그대로다 — 오른쪽 알약과 클래스를 나눠 두어야 선택자가 둘을 가른다.
			leadPillEl: headEl.createEl('button', {
				cls: 'bases-plus-cal-lead-pill',
				attr: { type: 'button', 'aria-label': t('Change value') },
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
		card.leadPillEl.hide();
		card.pillEl.hide();
		card.propsEl.hide();

		// 카드는 **몸통을 잡는다**(D4). 손잡이를 붙이면 카드마다 grip 글리프가 생겨 시끄럽다.
		this.registerDomEvent(el, 'pointerdown', (evt) => this.onCardDown(card, evt));
		this.registerDomEvent(el, 'click', (evt) => this.onCardClick(card, evt));
		this.registerDomEvent(el, 'contextmenu', (evt) => this.onCardMenu(card, evt));

		// 카드 안 컨트롤에서 시작한 포인터는 거기서 끊는다 — 열기로도 이동으로도 새지 않는다(D4).
		this.registerDomEvent(card.checkEl, 'pointerdown', (evt) => evt.stopPropagation());
		this.registerDomEvent(card.leadPillEl, 'pointerdown', (evt) => evt.stopPropagation());
		this.registerDomEvent(card.pillEl, 'pointerdown', (evt) => evt.stopPropagation());
		this.registerDomEvent(card.checkEl, 'click', (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
			void this.toggleCheck(card);
		});
		// 제목 앞 알약과 오른쪽 알약은 **같은 길**이다 — 고른 속성만 다르다(달력 `pickPillValue`).
		this.registerDomEvent(card.leadPillEl, 'click', (evt) => this.pickPillValue(card, CHECKBOX_KEY, evt));
		this.registerDomEvent(card.pillEl, 'click', (evt) => this.pickPillValue(card, LIST_KEY, evt));

		return card;
	}

	private hideColumnsFrom(index: number): void {
		for (let i = index; i < this.columns.length; i++) {
			this.hideCardsFrom(this.columns[i], 0);
			this.columns[i].groupId = null;
			this.columns[i].el.hide();
		}
	}

	private hideCardsFrom(column: ColumnEl, index: number): void {
		for (let i = index; i < column.cards.length; i++) {
			const card = column.cards[i];
			// 감추는 카드에 열린 값 고르기는 쓰지 않고 닫는다 — 그 노트가 다른 곳에서 바뀌어 열을 떠난 경우다(재검토 남은 것 2).
			releaseCardPicks([card.pillEl, card.leadPillEl, ...card.propRows.map((row) => row.valueEl)]);
			card.entry = null;
			card.id = null;
			card.el.hide();
		}
	}

	// ── 드래그 ──────────────────────────────────────────────────────────────────────

	/** 카드를 눌렀다 — 아직 드래그가 아니다. 3px 을 넘겨야 시작한다(D4). */
	private onCardDown(card: CardEl, evt: PointerEvent): void {
		if (evt.button !== 0 || card.id === null || !this.canMoveCards()) return;

		this.pending = { id: card.id, pointerId: evt.pointerId, el: card.el, x: evt.clientX, y: evt.clientY };
	}

	private onPointerMove(evt: PointerEvent): void {
		if (this.resize) {
			this.moveResize(evt);
			return;
		}

		if (this.moveColumnDrag(evt)) return;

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

		if (this.resize) {
			this.endResize(evt);
			return;
		}

		this.pendingColumn = null;
		if (this.columnDrag.active) {
			this.dragEndedAt = Date.now();
			this.columnDrag.end(evt);
			return;
		}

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
		this.cancelResize();
		this.pendingColumn = null;
		this.columnDrag.cancel();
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

	// ── 열 차례 (1.2 요구 17) ───────────────────────────────────────────────────────

	/** 열 머리를 눌렀다 — 아직 끌기가 아니다. 3px 을 넘겨야 시작한다(카드와 같은 문턱 · D4). */
	private onHeadDown(column: ColumnEl, evt: PointerEvent): void {
		if (evt.button !== 0 || column.groupId === null || this.columnSlots().length < 2) return;

		this.pendingColumn = { id: column.groupId, pointerId: evt.pointerId, el: column.headEl, x: evt.clientX, y: evt.clientY };
	}

	/** @returns 열 끌기가 이 움직임을 가져갔으면 true — 카드 끌기 판정으로 넘기지 않는다. */
	private moveColumnDrag(evt: PointerEvent): boolean {
		// 버튼을 뗀 채 움직이면 누르던 머리는 잊는다(카드의 `pending` 과 같은 이유).
		if (this.pendingColumn && (evt.buttons & 1) === 0) this.pendingColumn = null;

		const pending = this.pendingColumn;
		if (pending && pending.pointerId === evt.pointerId && !this.columnDrag.active) {
			const moved = Math.abs(evt.clientX - pending.x) + Math.abs(evt.clientY - pending.y);
			if (moved < DRAG_THRESHOLD) return true;

			this.pendingColumn = null;
			this.columnDrag.start(pending.id, pending.el, evt);
		}

		if (!this.columnDrag.active) return false;

		this.columnDrag.move(evt);
		return true;
	}

	/** 지금 선 열들 — 왼쪽에서 오른쪽. 감춘 열은 `groupId` 가 비어 있다(`hideColumnsFrom`). */
	private columnSlots(): OrderSlot[] {
		return this.columns
			.filter((column) => column.groupId !== null)
			.map((column) => ({ el: column.el, id: column.groupId as string }));
	}

	/** 놓을 때 한 번 — 보이는 열 전부의 차례를 저장하고 수동 차례를 켠다. 빈 열도 그 자리를 지킨다. */
	private commitColumnOrder(ids: string[]): void {
		this.config.set(GROUP_ORDER_KEY, ids);
		this.config.set(GROUP_ORDER_ENABLED_KEY, true);
		this.onDataUpdated();
	}

	/** 열 머리 우클릭 — 끌어 정한 차례를 버리고 툴바 `Group by` 방향의 차례로 돌아간다(팀 결정 5). */
	private onHeadMenu(evt: MouseEvent): void {
		evt.preventDefault();
		const manual = this.config.get(GROUP_ORDER_ENABLED_KEY) === true;
		const menu = new Menu();

		menu.addItem((item) =>
			item
				.setTitle(t('Reset to toolbar order'))
				.setIcon('lucide-rotate-ccw')
				// 끌어 정한 차례가 없으면 되돌릴 것이 없다 — 항목은 두고 흐리게(어디서 되돌리는지가 늘 보인다).
				.setDisabled(!manual)
				.onClick(() => this.resetColumnOrder())
		);
		menu.showAtMouseEvent(evt);
	}

	private resetColumnOrder(): void {
		this.config.set(GROUP_ORDER_ENABLED_KEY, false);
		this.config.set(GROUP_ORDER_KEY, null);
		this.onDataUpdated();
	}

	// ── 열 색 (1.2 요구 15·20) ──────────────────────────────────────────────────────

	/**
	 * 색 줄 — "색 없음" 하나 + **막대 색 대화상자와 같은 고르기**(팔레트 아홉 + 직접 고르기, barColors `renderPaletteSwatches`·
	 * `renderCustomSwatch`)다. 타임라인·달력·칸반의 색 고르기가 한 모양이고, 직접 고른 색은
	 * hex 로 저장된다(막대 색과 같은 형태 · 밝기는 보정하지 않는다 — 1.1 팀 기본값).
	 *
	 * 펼칠 때 한 번 세운다 — 열려 있는 동안 다시 그리기가 와도 다시 세우지 않는다. 직접 고르기 창(운영체제 색 대화상자)이 떠 있는
	 * 동안 그 입력을 갈아 끼우면 고른 색이 사라진다.
	 */
	private buildSwatches(column: ColumnEl, current: BarColor | null): void {
		const pick = (color: BarColor | null): void => this.setColumnColor(column.groupId, color);
		const stripEl = column.swatchesEl;

		stripEl.empty();
		const noneEl = renderSwatch(stripEl, t('No color'), '', current === null);
		noneEl.addClass('is-none');
		noneEl.setAttr('data-slot', 'none');
		noneEl.addEventListener('click', () => pick(null));
		renderPaletteSwatches(stripEl, current, pick);
		/*
		 * 직접 고르기는 **둘째 줄**에 이름과 함께 선다. 열 폭(기본 216px)에 "색 없음 + 아홉" 이 한 줄로 차서, 같은 줄에 두면 직접 고르기
		 * 칸만 홀로 줄을 넘었다 — 아직 고른 색이 없으면 검정 씨앗 값이라 "열한째 색 = 검정" 으로 읽혔다(프리뷰 캡처).
		 */
		const customRowEl = stripEl.createDiv({ cls: 'bases-plus-kb-swatch-custom' });
		customRowEl.createSpan({ cls: 'bases-plus-kb-swatch-custom-label', text: t('Custom color') });
		renderCustomSwatch(customRowEl, current, pick);
	}

	private toggleSwatches(column: ColumnEl): void {
		if (column.groupId === null) return;

		this.swatchingColumn = this.swatchingColumn === column.groupId ? null : column.groupId;
		this.onDataUpdated();
	}

	/** 그 열의 색 — 열 배경(옅게)·색 단추 표시·색 줄의 골라 둔 칸. 색 줄은 펼친 열에서만 보인다. */
	private paintColumn(column: ColumnEl, groupId: string | null): void {
		const color = groupId === null ? null : this.readColumnColors().get(groupId) ?? null;

		column.el.toggleClass('is-colored', color !== null);
		column.el.setCssProps({ '--bases-plus-kb-col-color': barColorCss(color) });

		const open = groupId !== null && this.swatchingColumn === groupId;
		column.el.toggleClass('is-swatching', open);
		if (open) {
			// 펼칠 때만 세운다 — 열린 동안의 다시 그리기는 줄을 건드리지 않는다(`buildSwatches` 주석).
			if (column.swatchesFor !== groupId) this.buildSwatches(column, color);
			column.swatchesFor = groupId;
			column.swatchesEl.show();
		} else {
			column.swatchesFor = null;
			column.swatchesEl.hide();
		}
	}

	/** 고르면 그 자리에서 저장하고 색 줄을 접는다 — 확인 버튼이 있는 화면은 이 플러그인에 없다(색표 대화상자와 같다). */
	private setColumnColor(groupId: string | null, color: BarColor | null): void {
		if (groupId === null) return;

		const colors = this.readColumnColors();
		if (color === null) colors.delete(groupId);
		else colors.set(groupId, color);

		const record: Record<string, number | string> = {};
		colors.forEach((color, id) => {
			record[id] = color;
		});

		this.swatchingColumn = null;
		this.config.set(COLUMN_COLORS_KEY, Object.keys(record).length > 0 ? record : null);
		this.onDataUpdated();
	}

	/** 손으로 고친 `.base` 에서 오므로 관대하게 읽는다 — 색 하나는 색표와 같은 규칙(`readBarColor`)이다. */
	private readColumnColors(): Map<string, number | string> {
		const stored: unknown = this.config.get(COLUMN_COLORS_KEY);
		const out = new Map<string, number | string>();
		if (!stored || typeof stored !== 'object') return out;

		const record = stored as Record<string, unknown>;
		for (const id of Object.keys(record)) {
			const color = readBarColor(record[id]);
			if (color !== null) out.set(id, color);
		}

		return out;
	}

	// ── 열 폭 (1.2 요구 13) ─────────────────────────────────────────────────────────

	/**
	 * 폭 손잡이를 눌렀다. 캡처는 **뷰 루트**가 쥔다 — 끄는 동안 다른 갱신이 와서 열을 다시 그려도 캡처가 풀리지 않게
	 * (카드 끌기와 같은 이유, 디자인 D4). 기준 폭은 지금 그려진 열의 실제 폭이다(뷰가 열보다 좁아 줄어든 경우까지).
	 */
	private onResizeStart(column: ColumnEl, evt: PointerEvent): void {
		if (evt.button !== 0) return;

		// 열 끌기·카드 끌기로 새지 않게 한다 — 손잡이는 열 안에 있다.
		evt.preventDefault();
		evt.stopPropagation();

		const box = boxOf(column.el);
		const startWidth = box && box.right > box.left ? Math.round(box.right - box.left) : this.readColumnWidth() ?? MIN_COLUMN_WIDTH;

		this.resize = { pointerId: evt.pointerId, handleEl: column.resizerEl, startX: evt.clientX, startWidth, width: startWidth };
		column.resizerEl.addClass('is-active');
		setCapture(this.rootEl, evt.pointerId);
	}

	private moveResize(evt: PointerEvent): void {
		const resize = this.resize;
		if (!resize || resize.pointerId !== evt.pointerId) return;

		evt.preventDefault();
		resize.width = clampColumnWidth(resize.startWidth + evt.clientX - resize.startX);
		this.applyColumnWidth(resize.width);
	}

	/** 놓았다 — 폭이 바뀌었을 때만 한 번 저장한다. */
	private endResize(evt: PointerEvent): void {
		const resize = this.resize;
		if (!resize || resize.pointerId !== evt.pointerId) return;

		this.finishResize();
		if (resize.width !== resize.startWidth) this.config.set(COLUMN_WIDTH_KEY, resize.width);
	}

	/** 끊긴 포인터·언로드 — 저장하지 않고 저장된 폭으로 되돌린다. */
	private cancelResize(): void {
		if (!this.resize) return;

		this.finishResize();
		this.applyColumnWidth(this.readColumnWidth());
	}

	private finishResize(): void {
		const resize = this.resize;
		if (!resize) return;

		// 먼저 비운다 — 캡처를 놓으면 `lostpointercapture` 가 곧바로 `cancelDrag` 를 부른다.
		this.resize = null;
		resize.handleEl.removeClass('is-active');
		releaseCapture(this.rootEl, resize.pointerId);
	}

	private resetColumnWidth(): void {
		this.applyColumnWidth(null);
		// 저장값이 없으면 쓰지 않는다 — `config.set` 만으로 `.base`(임베드면 호스트 노트)가 다시 쓰일 수 있다.
		if (this.config.get(COLUMN_WIDTH_KEY) === undefined || this.config.get(COLUMN_WIDTH_KEY) === null) return;

		this.config.set(COLUMN_WIDTH_KEY, null);
	}

	/** 폭은 뷰 루트의 변수 하나다 — 열마다 넣지 않는다. 비우면 CSS 기본이 산다(`setCssProps` — 커스텀 속성). */
	private applyColumnWidth(width: number | null): void {
		this.rootEl.setCssProps({ '--bases-plus-kb-col-width': width === null ? '' : `${width}px` });
	}

	private readColumnWidth(): number | null {
		const stored = Number(this.config.get(COLUMN_WIDTH_KEY));

		return Number.isFinite(stored) && stored > 0 ? clampColumnWidth(stored) : null;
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
		// 체크박스 형태가 아닌 값은 뒤집지 않는다 — 글리프가 서지 않는 자리지만 쓰는 길에서 한 번 더 막는다(D18).
		if (!property || !card.entry || !file || !isCheckboxForm(this.app, card.entry, property)) return;

		await toggleCheckbox(this.app, file, property, readEditableValue(card.entry, property) === 'true');
		this.onDataUpdated();
	}

	/**
	 * 알약을 눌렀을 때 — 그 속성의 값 메뉴를 연다. 제목 앞 알약과 오른쪽 알약이 같은 길을 쓴다.
	 * 노트 속성이 아니면(file.*·formula.*) 고칠 것이 없다 — 누름을 끊지 않아 카드 누름(열기)으로 간다. 카드 속성 줄의
	 * 고칠 수 없는 값과 같은 거동이다(교차 검토 지적 2).
	 */
	private pickPillValue(card: CardEl, key: string, evt: MouseEvent): void {
		const property = this.readProperty(key);
		if (!card.entry || !isEditableProperty(property)) return;

		evt.preventDefault();
		evt.stopPropagation();
		this.openValueMenu(card.entry, property, key === LIST_KEY ? card.pillEl : card.leadPillEl, true);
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

	/** 값 고르기 — 달력 칩과 **같은 길**이다(맨 위가 새 값 칸, 아래가 그 base 에 실제로 있는 값). */
	private openValueMenu(entry: BasesEntry, property: BasesPropertyId, el: HTMLElement, replace: boolean): void {
		// **달력 칩과 같은 모듈**이다 — 같은 값 후보를 두 화면이 다르게 내지 않는다.
		pickCardValue({
			app: this.app,
			entries: this.data?.data ?? [],
			entry,
			property,
			el,
			replace,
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
		return {
			lead: this.readProperty(CHECKBOX_KEY),
			checkboxWhenMissing: this.config.get(CHECKBOX_MISSING_KEY) === true,
			list: this.readProperty(LIST_KEY),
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
			key: group.key ?? null,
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

	/** 손으로 고친 `.base` 의 모르는 값은 기본(보통)으로 읽는다. */
	private getCardHeight(): CardHeight {
		const stored = this.config.get(CARD_HEIGHT_KEY);

		return stored === 'compact' || stored === 'medium' || stored === 'large' ? stored : DEFAULT_CARD_HEIGHT;
	}

	/** 손으로 고친 `.base` 의 모르는 값은 기본(두 줄)으로 읽는다. */
	private getTitleLines(): TitleLines {
		const stored = this.config.get(TITLE_LINES_KEY);

		return stored === 'one' || stored === 'two' || stored === 'all' ? stored : DEFAULT_TITLE_LINES;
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
	/** 제목 앞자리에 세울 속성. 그 노트의 값이 체크박스 형태면 글리프, 그 밖이면 작은 알약이다(달력과 같다 · D18). */
	lead: BasesPropertyId | null;
	/** 속성이 **없는 노트**에도 체크박스를 세울지. 알약 자리에는 걸리지 않는다. */
	checkboxWhenMissing: boolean;
	list: BasesPropertyId | null;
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

function clampColumnWidth(width: number): number {
	return Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(width)));
}

function setCapture(el: HTMLElement, pointerId: number): void {
	const target = el as { setPointerCapture?(id: number): void };
	if (typeof target.setPointerCapture === 'function') target.setPointerCapture(pointerId);
}

function releaseCapture(el: HTMLElement, pointerId: number): void {
	const target = el as { releasePointerCapture?(id: number): void };
	if (typeof target.releasePointerCapture === 'function') target.releasePointerCapture(pointerId);
}

/** 알약 하나를 채운다 — 제목 앞자리와 오른쪽이 **같은 글자 규칙**을 쓴다(빈 값은 `—`). 달력 `fillPill` 과 같다. */
function fillPill(el: HTMLElement, text: string): void {
	el.show();
	el.setText(text === '' ? '—' : text);
}

/**
 * 뷰 옵션 — 달력과 겹치는 것은 **이름·종류·기본값·거동이 모두 같다**(디자인 F).
 * 같은 일을 하는 옵션이 뷰마다 다른 이름을 갖지 않는다. 1.2 요구 29 로 달력과 **같은 묶음 이름**에 나눠 담았다
 * (`OPTION_GROUPS`, 팀 결정 7 — 키·종류·기본값은 그대로). 코어는 묶음을 접은 채 세우므로 묶지 않는 칸은 둘뿐이다.
 */
export function kanbanViewOptions(app: App, config?: BasesViewConfig): BasesAllOptions[] {
	return [
		{
			type: 'dropdown',
			key: OPEN_MODE_KEY,
			// 카드를 누를 때마다 걸리는 설정이라 가장 자주 바뀐다 — 그래서 맨 위다.
			displayName: t('Open items with'),
			default: DEFAULT_OPEN_MODE,
			options: openModeChoices(),
		},
		// 그룹에 넣는 방법 — 카드를 다른 열로 끌기와 열 `+` 가 읽는다. 정의는 groupSeed 한 곳이다.
		// 그룹 기준에 쓸 수 있으면(노트 속성·태그·폴더) 감춘다 — 그 기준이 먼저라 이 옵션을 읽지 않는다.
		// 보일 때는 이것 없이 카드를 못 옮기는 보드라 묶지 않고 위에 둔다(접힌 묶음 안에 두면 안내가 가리키는 칸이 안 보인다).
		...groupSeedOptions(config),
		optionGroup(OPTION_GROUPS.display, [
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
		]),
		optionGroup(OPTION_GROUPS.items, [
			// `Color by` 는 칸반에 없다 — 카드 색은 열 색을 따른다. 열 색은 열 머리 색 단추가 정한다.
			// 제목 줄내림 — 제목이 속성 목록보다 먼저 서듯 옵션도 그 앞이다(1.2 요구 18). 달력 `Wrap item text` 와 같은 자리다.
			{
				type: 'dropdown',
				key: TITLE_LINES_KEY,
				displayName: t('Title lines'),
				default: DEFAULT_TITLE_LINES,
				options: translateChoices(TITLE_LINES_CHOICES),
			},
			// 카드 높이 — 카드 하나의 모습이라 항목 묶음, 제목 줄 바로 뒤다.
			{
				type: 'dropdown',
				key: CARD_HEIGHT_KEY,
				displayName: t('Card height'),
				default: DEFAULT_CARD_HEIGHT,
				options: translateChoices(CARD_HEIGHT_CHOICES),
			},
			{
				type: 'dropdown',
				key: PROPERTY_DISPLAY_KEY,
				displayName: t('Properties in item'),
				default: 'names',
				options: translateChoices({ names: 'Name and value', values: 'Values only' }),
			},
			{ type: 'toggle', key: SHOW_EMPTY_KEY, displayName: t('Show empty properties'), default: false },
		]),
		optionGroup(OPTION_GROUPS.editing, [
			/*
			 * 타입 필터는 없다 — 체크박스면 글리프, 그 밖이면 알약으로 서는 자리다(달력과 같다). 다만 **노트 속성만** 고르게 한다
			 * (1.2 마스터 결정 D21) — 알약은 그 자리에서 값을 고쳐 쓰는데 파일 속성·수식에는 쓸 자리가 없다. 이미 골라 둔 것은
			 * 코어가 물음표 아이콘으로 그대로 보이고, 우리 쪽은 메뉴를 열지 않고 아무것도 쓰지 않는다(`pickPillValue`).
			 */
			{ type: 'property', key: CHECKBOX_KEY, displayName: t('Before title'), filter: isEditableProperty },
			{
				type: 'toggle',
				key: CHECKBOX_MISSING_KEY,
				displayName: t('Checkbox on notes without it'),
				default: false,
				// 체크박스일 때만 뜻이 있는 옵션이다 — 알약 자리에서는 값이 없으면 `—` 가 선다(달력과 같은 조건).
				shouldHide: () => !isCheckboxProperty(app, readConfigProperty(config, CHECKBOX_KEY)),
			},
			// 값 알약도 같다 — 노트 속성만(D21).
			{ type: 'property', key: LIST_KEY, displayName: t('Editable property'), filter: isEditableProperty },
		]),
	];
}

export function createPlusKanbanRegistration(app: App): BasesViewRegistration {
	return {
		name: t('Plus kanban'),
		// 코어가 열·보드에 쓰는 그 글리프다.
		icon: 'columns-3',
		factory: (controller, containerEl) => new PlusKanbanView(controller, containerEl),
		options: (config: BasesViewConfig) => kanbanViewOptions(app, config),
	};
}

/** @returns Bases 코어 플러그인이 꺼져 있으면 false. */
export function registerPlusKanbanView(plugin: Plugin): boolean {
	return plugin.registerBasesView(PLUS_KANBAN_VIEW_TYPE, createPlusKanbanRegistration(plugin.app));
}

export { CARD_HEIGHT_KEY, CARD_LIMIT_KEY, CARDS_PER_COLUMN_KEY, COLUMN_COLORS_KEY, COLUMN_WIDTH_KEY, TITLE_LINES_KEY };
