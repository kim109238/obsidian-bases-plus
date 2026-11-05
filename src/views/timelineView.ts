import { LinkValue, Menu, Notice, TFile, setIcon, setTooltip } from 'obsidian';
import type {
	BasesAllOptions,
	BasesEntry,
	BasesPropertyId,
	BasesViewConfig,
	BasesViewRegistration,
	EventRef,
	Plugin,
	QueryController,
} from 'obsidian';
import { PlusTableView, tableViewOptions } from './tableView';
// 날짜 문자열 규칙은 달력과 **한 곳에서** 온다 — 두 뷰가 같은 값을 다르게 읽거나 쓰면 안 된다.
import { formatLikeText as formatLike, parseDateText } from './dateText';
import type { PlusGroupHeading, PlusRow, PlusTableHost } from './tableView';
import type { PagerState, RowPlan } from './rowPlan';
import { addOpenItem, openTarget } from '../shared/openTarget';
import {
	dateCellKind,
	focusDateInput,
	isEditableProperty,
	readEditableValue,
	registeredPropertyType,
	renderDateCell,
	writeValue,
} from './cellEditor';
import { collectValues } from './valueOrder';
// 진행중 판정은 달력과 **같은 규칙·같은 키**를 쓴다(1.1 달력-6).
import {
	IN_PROGRESS_PROPERTY_KEY,
	IN_PROGRESS_VALUE_KEY,
	readInProgressRule,
	resolveEnd,
} from '../shared/inProgress';
import {
	BAR_COLORS_KEY,
	COLOR_BY_KEY,
	DEFAULT_COLOR_KEY,
	barColorCss,
	barColorFor,
	openBarColorModal,
	readBarColors,
	readDefaultColor,
	resolveBarColors,
	saveBarColors,
	saveDefaultColor,
} from './barColors';
import type { BarColor } from './barColors';
import {
	ZOOM_LEVELS,
	addUnits,
	atMidnight,
	axisWidth,
	buildRange,
	buildTiers,
	dateAt,
	screenLanguage,
	startOfUnit,
	weekBandsOf,
	weekStartFor,
	xOf,
	zoomLevelOf,
} from './timelineAxis';
import type { AxisRange, AxisTier, TimelineUnit, ZoomLevel } from './timelineAxis';
import { t } from '../shared/i18n';

/** `.base` 파일의 `views[].type` 에 그대로 기록된다. 바꾸면 기존 `.base` 가 뷰를 못 찾는다. */
export const PLUS_TIMELINE_VIEW_TYPE = 'bases-plus-timeline';

/**
 * 이 둘은 **화면을 조정하는 옵션이 아니라 화면이 성립하는 조건**이라 뷰 옵션 맨 위에 온다(디자인 H).
 * 정하지 않으면 트랙이 통째로 비어 안내 띠가 대신 선다.
 */
const START_DATE_KEY = 'startDate';
const END_DATE_KEY = 'endDate';
/**
 * 막대 위 글자로 쓸 속성. 비우면 파일 이름이다 — 지금까지의 화면이 기본이다.
 * 왼쪽 표의 열은 네이티브 속성 메뉴가 정하고, **막대 글자는 이 옵션이 정한다**(자리가 둘로 갈리지 않게).
 *
 * **여러 개를 받는다**(마스터 3차 요청). 공개 옵션 종류에 "속성 여럿"이 없어 `multitext` 로 받고 우리가
 * 속성 id 로 해석한다 — 그래프 뷰 명세가 y 속성을 받는 방식과 같은 관례다.
 */
const BAR_LABEL_KEY = 'barLabel';
/**
 * 연관 파일(1.1 타임라인-1 · 2026-08-08 취소분의 골격 재도입). 기본 꺼짐이라 쓰던 base 는 안 바뀐다.
 *
 * 이번 카드가 그때 확정과 다른 두 곳 — 범위는 **아웃링크만**(백링크는 나중에 값 하나 더 붙일 자리),
 * 중복은 **허용**(쿼리 행으로 이미 있는 파일도 연관으로 또 보인다).
 */
const SHOW_OUTLINKS_KEY = 'showOutlinks';
/**
 * 값 사이 구분자. 쉼표를 쓰지 않는 이유는 **목록 값이 이미 쉼표로 이어지기** 때문이다 —
 * `태그1, 태그2 · 진행중` 처럼 갈라져야 어디까지가 한 속성인지 읽힌다.
 */
const BAR_LABEL_SEPARATOR = ' · ';
/** 배율·판 폭은 화면에서 직접 바꾸는 값이라 옵션 목록에 넣지 않는다 — 설정 창에 또 두면 자리가 둘이 된다(H). */
const UNIT_KEY = 'timelineUnit';
const LABEL_WIDTH_KEY = 'timelineLabelWidth';
/** 연관 행은 **편 것을 저장한다** — 기본이 접힘이라 그쪽이 저장량이 작다(그룹 접기와 반대 방향 · F3). */

const DEFAULT_LABEL_WIDTH = 320;
/** 열 하나가 설 수 있는 폭. 네이티브 `--bases-table-column-min-width` 와 같은 하한이다(D2). */
const MIN_LABEL_WIDTH = 40;
/** 배율이 커지면 짧은 기간이 1px 미만이 된다 — 막대가 사라지지 않게 이만큼은 남긴다. */
const MIN_BAR_WIDTH = 6;
/** 이름은 보이는 구간 왼쪽에서 이만큼 안쪽에서 시작한다(확정 7-4). */
const LABEL_INSET = 8;
/** 움직인 거리가 이보다 작으면 클릭, 넘으면 드래그다(확정 5). */
const DRAG_THRESHOLD = 3;
/**
 * 툴팁 지연. 코어 기본값은 1초이고 `0` 은 조용히 그 기본값으로 되돌아간다 — 공개 경로로 낼 수 있는
 * 가장 빠른 값이 1 이다(측정과 근거는 `graphView.ts` 의 같은 상수 주석에 있다).
 */
const TOOLTIP_DELAY = 1;

const NOTICE_NEEDS_START = 'Choose a start date property to draw the timeline.';
// 안내 문구는 화면에 붙는 자리(`syncNoticeEl`)에서 옮긴다 — 여기서는 원문 그대로 둔다.

/** 트랙 한 줄에 사는 요소들. 행 요소 풀과 같은 순서로 쌓여 재사용된다(성2). */
interface TimelineTrack {
	el: HTMLElement;
	barEl: HTMLElement;
	pointEl: HTMLElement;
	labelEl: HTMLElement;
	startHandleEl: HTMLElement;
	endHandleEl: HTMLElement;
	/** 지금 그리고 있는 막대의 트랙 안 좌표 — 스크롤 때 이름 자리를 이 값으로 다시 잡는다. */
	left: number;
	width: number;
	/** 행의 세로 자리. 스크롤 중에 **보이는 행만** 다시 계산하려고 갱신 때 한 번 잰다(확정 7-4). */
	top: number;
	active: boolean;
	/** 막대 위에 쓸 글자. 기본은 파일 이름이고 `Bar label` 옵션이 정하면 그 속성 값이다. */
	label: string;
	file: TFile | null;
	start: Date | null;
	end: Date | null;
	point: boolean;
	/** 종료 값이 없어 오늘까지 늘린 막대인가(1.1 달력-6) — 점선·손잡이 감춤이 이 값을 따른다. */
	extended: boolean;
}

/** 이번 갱신에 막대 하나가 알아야 할 전부. 트랙 요소와 값이 여기서 만나 DOM 에 붙는다. */
interface BarRow {
	track: TimelineTrack;
	entry: BasesEntry | null;
	file: TFile | null;
	label: string;
	start: Date | null;
	end: Date | null;
	/** 종료 값이 없어 **오늘까지 늘린** 막대인가(1.1 달력-6). 그 끝에는 손잡이를 두지 않고 점선으로 구분한다. */
	extended: boolean;
}

type GestureKind = 'move' | 'start' | 'end';

interface BarGesture {
	kind: GestureKind;
	pointerId: number;
	track: TimelineTrack;
	startX: number;
	/** 제스처 시작 시점의 날짜 — Escape 로 되돌릴 원본이다. */
	fromStart: Date;
	fromEnd: Date;
	/** 제스처 시작 시점에 종료 날짜가 실제로 있었는지 — 없던 항목에 종료를 만들지 말지 정한다. */
	hadEnd: boolean;
	moved: boolean;
	detachKeys: () => void;
}

interface DividerGesture {
	pointerId: number;
	startX: number;
	startWidth: number;
	moved: boolean;
}

/** 연관 행 하나(1.1 타임라인-1 골격). 쿼리 밖 파일이라 `BasesEntry` 도 `PlusRow` 도 아니다. */
interface LinkedRow {
	el: HTMLElement;
	labelEl: HTMLElement;
	/**
	 * 왼쪽 판의 칸들 — **윗줄과 같은 개수·같은 폭**으로 선다(마스터 1.1 확인 발견 2). 첫 칸이 이름이고
	 * 나머지는 빈 칸이다. 한 칸으로 두면 칸 경계선이 이 줄에서만 끊긴다.
	 */
	cells: HTMLElement[];
	valueEl: HTMLElement;
	/**
	 * 막대 트랙 — **쿼리 행과 같은 트랙**이다(`createTrack`). 그래서 끌어 옮기기·양끝 늘이기·점 늘이기가 같은
	 * 코드로 돈다. 쿼리 행 트랙(`this.tracks`)은 행 풀과 짝이라 여기에 따로 둔다.
	 */
	track: TimelineTrack;
	/** 칸마다 지금 그린 날짜 입력(없으면 null). 칸 빈자리를 누르면 이것에 포커스를 준다(표와 같은 동작). */
	dateInputs: (HTMLElement | null)[];
	/** 포커스가 있는 날짜 칸 — 그동안 그 칸을 다시 그리지 않는다(치던 값·열린 달력이 사라지지 않게). */
	focusedCell: number;
	/** 이번 화면에 붙어 있는가. 풀은 id 로 남겨 두고(아래 `sweepLinkedRows`) 붙은 줄만 막대·라벨을 갱신한다. */
	attached: boolean;
	/** 칸 폭을 베껴 오는 부모 행. 행 풀이 자리 기준이라 갱신마다 다시 잡는다. */
	parent: PlusRow | null;
	/** 부모 경로 + 자식 경로. 중복 허용이라 자식 경로 하나로는 줄을 못 가린다. */
	id: string;
}

/** 연관 행 id — 줄바꿈은 파일 경로에 못 들어가는 문자라 구분자로 안전하다. */
function linkedIdOf(parent: TFile, child: TFile): string {
	return `${parent.path}\n${child.path}`;
}

function childPathOf(id: string): string {
	const at = id.indexOf('\n');

	return at === -1 ? id : id.slice(at + 1);
}

/**
 * 날짜 꼴 원문 — 코어가 날짜 값으로 만드는 `YYYY-MM-DD`(뒤에 시각이 붙을 수 있다). 연관 행 칸이 날짜 칸인지
 * 가를 때 값 타입 대신 쓴다(`dateCellKind` 가 받는 값 타입 자리).
 */
const DATE_TEXT = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?$/;

/** 프론트매터에서 그 속성의 값을 문자열로. 속성 id 는 `note.시작` 처럼 오므로 접두사를 뗀다. */
function readFrontmatterText(front: Record<string, unknown>, property: BasesPropertyId | null): string {
	if (!property) return '';

	const key = property.slice(property.indexOf('.') + 1);
	const raw = front[key];

	return typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';
}

/**
 * 타임라인 — **왼쪽은 확정된 표 그 자체**이고 오른쪽 시간 트랙만 새로 그린다(디자인 결론).
 *
 * 그래서 이 클래스는 표 뷰를 상속한다. 열·셀 편집·그룹 헤딩·행 높이·수동 순서·페이저는 한 줄도 다시
 * 만들지 않고, 표가 열어 둔 네 자리(`createRowCellsEl`·`createRow`·`afterRowAppended`·`afterRender`)에
 * 축·막대·오늘 틴트·연관 행을 얹는다.
 */
export class PlusTimelineView extends PlusTableView {
	type = PLUS_TIMELINE_VIEW_TYPE;

	private readonly scrollEl: HTMLElement;
	private readonly cornerEl: HTMLElement;
	private readonly dividerEl: HTMLElement;
	private readonly axisEl: HTMLElement;
	private readonly toolsEl: HTMLElement;
	private readonly unitLabelEl: HTMLElement;
	private readonly addButtonEl: HTMLElement;
	private readonly tierEls: HTMLElement[] = [];
	/**
	 * 연관 행 풀 — **id(부모 경로 + 자식 경로) 기준**이다. 중복을 허용해 같은 파일이 여러 줄에 뜨므로
	 * 경로 하나로는 줄을 못 가린다. 자리 기준 풀은 부모를 접고 펼 때마다 자리가 밀린다.
	 */
	private readonly linkedRows = new Map<string, LinkedRow>();
	/** 이번 갱신에 실제로 쓰인 연관 행 id. 갱신 끝에 여기 없는 줄을 걷어낸다. */
	private readonly usedLinkIds = new Set<string>();
	/** 부모 행 → 접기 화살표. 행 요소는 자리 기준 풀이라 요소를 키로 잡는다. */
	private readonly linkToggles = new Map<PlusRow, HTMLElement>();
	/**
	 * 펼친 부모의 경로. **저장하지 않는다** — 보고 있는 상태이지 뷰 설정이 아니다(그래프의 감춘 시리즈·
	 * 달력의 `+N` 펼침과 같은 판단).
	 *
	 * 2026-08-08 취소의 유력한 원인이 이 자리다: 그때 설계(F3)는 펼침을 뷰 설정에 저장했는데, **임베드에서
	 * 뷰 설정 저장은 호스트 노트의 코드블록 텍스트를 고치는 일**이라(1.13.4 실측) 화살표를 누를 때마다
	 * 노트가 바뀌고 그 코드블록이 다시 그려진다 — 접기가 "동작하지 않는" 것으로 보인다. 메모리에 두면
	 * 그 통로 자체가 없다.
	 */
	private readonly expandedLinks = new Set<string>();
	/** 헤딩 요소 → 그 그룹의 `+`. 헤딩 자체는 표가 만들고 재사용하므로 자리를 따로 기억한다. */
	private readonly addEls = new Map<HTMLElement, HTMLElement>();
	/** `this.rows` 와 같은 순서로 쌓인다 — 행 하나가 트랙 하나를 갖는다. */
	private readonly tracks: TimelineTrack[] = [];
	private range: AxisRange | null = null;
	private labelWidth = DEFAULT_LABEL_WIDTH;
	private bar: BarGesture | null = null;
	private divider: DividerGesture | null = null;
	private scrollFrame = 0;

	constructor(controller: QueryController, containerEl: HTMLElement, host: PlusTableHost) {
		super(controller, containerEl, host);

		this.rootEl.addClass('is-timeline');

		// 가로·세로 스크롤을 한 요소가 맡는다(A1) — 왼쪽 판과 머리가 그 안에서 sticky 로 남는다.
		this.scrollEl = this.rootEl.createDiv({ cls: 'bases-plus-timeline' });
		this.scrollEl.appendChild(this.tableEl);
		this.tableEl.addClass('bases-plus-tl-content');
		this.rootEl.appendChild(this.errorEl);

		// 머리 — 왼쪽 위 빈칸(열 이름 줄이 그 **바닥**에 온다)과 축 층을 한 줄에 세운다(A3).
		this.headEl.addClass('bases-plus-tl-head');
		this.cornerEl = this.headEl.createDiv({ cls: 'bases-plus-tl-corner' });
		this.headCellsEl = this.cornerEl.createDiv({ cls: 'bases-plus-tl-corner-cols' });
		this.dividerEl = this.cornerEl.createDiv({ cls: 'bases-plus-tl-divider' });
		this.axisEl = this.headEl.createDiv({ cls: 'bases-plus-tl-axis' });

		this.toolsEl = this.footerEl.createDiv({ cls: 'bases-plus-tl-tools' });
		this.createTool('lucide-zoom-out', t('Zoom out'), () => this.zoom(1));
		// 이름을 누르면 단계를 바로 고른다 — `−`·`+` 로 여섯 번 누르지 않아도 되게(마스터 2차 2번).
		this.unitLabelEl = this.toolsEl.createDiv({ cls: 'bases-plus-tl-unit' });
		this.unitLabelEl.setAttr('role', 'button');
		this.unitLabelEl.setAttr('tabindex', '0');
		this.unitLabelEl.setAttr('aria-label', t('Zoom level'));
		this.registerDomEvent(this.unitLabelEl, 'click', (evt) => this.openZoomMenu(evt));
		this.registerDomEvent(this.unitLabelEl, 'keydown', (evt) => {
			if (evt.key !== 'Enter' && evt.key !== ' ') return;

			evt.preventDefault();
			this.openZoomMenu(evt);
		});
		this.createTool('lucide-zoom-in', t('Zoom in'), () => this.zoom(-1));
		/*
		 * 오늘 — **달력과 같은 글자 버튼**이다(1.1 타임라인-5). 예전에는 십자선 아이콘이라
		 * 마스터가 못 찾았다. 클래스도 달력의 그것을 그대로 쓴다: 두 뷰의 같은 기능이 같은 모습이어야 한다.
		 */
		const todayEl = this.toolsEl.createEl('button', {
			// `bases-plus-tl-today` 는 쓰지 않는다 — 예전 오늘 **틴트 요소**의 이름이라 "그 요소가 없다"를
			// 지키는 검사([42])가 이 버튼을 그것으로 오인한다. 없앤 이름은 되쓰지 않는다.
			cls: 'bases-plus-group-more bases-plus-tl-today-button',
			text: t('Today'),
			attr: { type: 'button' },
		});
		this.registerDomEvent(todayEl, 'click', (evt) => {
			evt.preventDefault();
			this.scrollToToday();
		});
		// 색 단추는 늘 선다 — `Color by` 가 비어도 기본 색을 고를 자리가 이 대화상자뿐이다(1.1 공통-2).
		this.createTool('lucide-palette', t('Bar colors'), () => this.openBarColors());
		this.addButtonEl = this.createTool('lucide-plus', t('New item'), () => void this.addItem(null));

		this.registerDomEvent(this.dividerEl, 'pointerdown', (evt) => this.onDividerStart(evt));
		this.registerDomEvent(this.dividerEl, 'pointermove', (evt) => this.onDividerMove(evt));
		this.registerDomEvent(this.dividerEl, 'pointerup', (evt) => this.onDividerEnd(evt));
		this.registerDomEvent(this.dividerEl, 'pointercancel', (evt) => this.onDividerEnd(evt));
		this.registerDomEvent(this.scrollEl, 'scroll', () => this.queueLabels());
		// 확대·축소가 **무엇을 고정하는가**가 핵심이다 — 휠은 포인터 아래 날짜를 붙잡는다(B4).
		this.registerDomEvent(this.scrollEl, 'wheel', (evt) => this.onWheel(evt), {
			passive: false,
		});
	}

	onunload(): void {
		this.cancelBar();
		// 폴더 감시 해제는 표(부모)가 맡는다 — 항목 추가가 그쪽으로 올라갔다(공통-4).
		super.onunload();
	}

	/**
	 * 계획은 표가 세운다. 여기서 더하는 것은 날짜 속성이 없을 때의 안내 띠뿐이다.
	 */
	protected buildPlan(): RowPlan {
		const plan = super.buildPlan();

		if (plan.notice !== null || this.getStartProperty() !== null) return plan;

		return { ...plan, notice: NOTICE_NEEDS_START };
	}

	/** 셀은 **왼쪽 판 안에** 들어간다 — 그 판이 가로 스크롤에도 제자리에 남아야 하기 때문이다(A2). */
	protected createRowCellsEl(rowEl: HTMLElement): HTMLElement {
		rowEl.addClass('bases-plus-tl-row');
		const labelEl = rowEl.createDiv({ cls: 'bases-plus-tl-label' });
		this.tracks.push(this.createTrack(rowEl));

		return labelEl;
	}

	protected createRow(): PlusRow {
		const row = super.createRow();
		return row;
	}

	/** 그룹 헤딩 오른쪽 끝의 `+`. 호버 때만 드러나고, 누르면 **그 그룹의 값을 심어** 만든다(G). */
	protected createHeading(): PlusGroupHeading {
		const heading = super.createHeading();

		/*
		 * 헤딩 글자를 **한 상자에 묶는다.** 조각마다 따로 `sticky` 를 걸면 가로로 스크롤할 때 세 조각이
		 * 같은 x 로 몰려 속성명과 값이 겹쳐 찍힌다(스크롤 400 실측: `Status` 위에 `진행중`).
		 * 묶어 두면 상자 하나가 붙고 안쪽 배치는 그대로 남는다 — 목업도 같은 구조다(`.tl-group-inner`).
		 */
		const innerEl = heading.el.createDiv({ cls: 'bases-plus-tl-group-inner' });
		innerEl.appendChild(heading.toggleEl);
		innerEl.appendChild(heading.propertyEl);
		innerEl.appendChild(heading.valueEl);

		/*
		 * 개수와 `+` 도 한 상자에 묶어 **오른쪽에 정박한다.** 개수만 붙여 두면 그 옆의 `+` 가 상자 밖으로
		 * 밀려 가로 스크롤에서 사라진다(마스터 2차 8번). 둘이 한 덩어리라 사이 간격도 그대로 남는다.
		 */
		const tailEl = heading.el.createDiv({ cls: 'bases-plus-tl-group-tail' });
		tailEl.appendChild(heading.countEl);

		// `+` 자체는 표(부모)가 만든다 — 여기서는 그 요소를 오른쪽 상자로 옮겨 붙이기만 한다(공통-4).
		tailEl.appendChild(heading.addEl);

		return heading;
	}

	/**
	 * 축·막대·오늘 틴트. 행이 이미 제자리에 있어 좌표를 재도 맞는 유일한 시점이다.
	 */
	protected afterRender(_plan: RowPlan, properties: BasesPropertyId[]): void {
		const startProperty = this.getStartProperty();
		const endProperty = this.getEndProperty();
		const today = atMidnight(new Date());
		const locale = screenLanguage();
		const level = this.getZoom();
		const weekStart = weekStartFor(locale);

		this.labelWidth = this.readLabelWidth();
		// 헤딩은 이 시점에 그룹 값을 갖는다 — `+` 를 쓸 수 있는지는 그 값으로만 정해진다.
		this.syncGroupAdd();

		const rows = this.collectBars(startProperty, endProperty);
		/*
		 * 지금 **펼쳐져 붙은** 연관 행의 날짜도 축 범위에 넣는다. 빼면 쿼리 행 날짜 밖의 연관 막대가
		 * 축 밖에 선다 — 부모가 2026-08 · 자식이 2025-03 이면 left 가 −16768px 이었다. 끌기가 들어와 체감이 커졌다.
		 * 기준은 접힌 그룹을 범위에서 뺀 규칙과 같은 **보이는 줄만**이다 — 접힌 부모의 연관 날짜는 축을 늘리지 않는다.
		 * 축 끝에 붙여 그리는 길은 고르지 않았다: 막대가 실제 날짜가 아닌 자리에 서고, 그것을 끌면 엉뚱한 날짜가 써진다.
		 */
		const linkedBars = this.collectLinkedBars(startProperty, endProperty);
		const previous = this.range;
		/*
		 * 축은 **데이터가 요구하는 길이와 화면이 요구하는 길이 중 긴 쪽**이다. 짧으면 오른쪽에 격자도
		 * 행 선도 없는 빈 띠가 남는데, 임베드에서는 폭이 좁아 안 보이고 base 를 직접 열었을 때만 드러난다
		 * (마스터 1차 요청 3번). 눈금 하나를 더 얹어 반 칸이 남지 않게 한다.
		 */
		const trackWidth = Math.max(0, numberOf(this.scrollEl, 'clientWidth') - this.labelWidth);
		const fillUnits = trackWidth > 0 ? trackWidth / level.width + 1 : 0;
		const range = buildRange(datesOf(rows.concat(linkedBars)), level, weekStart, today, fillUnits);
		this.range = range;

		this.applyMetrics(range);
		this.syncAxis(buildTiers(range, today, locale));
		this.syncToday(range, today);
		this.syncWeekBands(range);
		// 연관 행 막대는 축이 선 뒤라야 자리를 안다. 정리는 그 다음이다(안 쓰인 줄을 걷어낸다).
		this.sweepLinkedRows();
		// 연관 막대도 **같은 칠하기**다 — 점·막대 갈림, 손잡이, 자리 계산이 쿼리 행과 한 길이다.
		this.syncBars(rows.concat(linkedBars), range, startProperty);
		this.syncTools(level);
		this.measureRows();
		this.keepViewOnOriginShift(previous, range);
		this.updateLabels();
	}

	/**
	 * 축 원점이 옮겨졌으면 **보던 날짜를 그 자리에 둔다**. 연관 행을 펼쳐 이른 날짜가 들어오면 원점이
	 * 앞으로 당겨지고, 그대로 두면 같은 스크롤 위치에 다른 날짜가 와서 화면이 통째로 밀려 보인다. 접어서 원점이 뒤로
	 * 가면 반대로 당긴다(0 아래로는 안 간다). 배율이 바뀐 갱신은 손대지 않는다 — 확대·축소는 자기 기준점을 따로 잡는다.
	 */
	private keepViewOnOriginShift(previous: AxisRange | null, range: AxisRange): void {
		if (!previous || previous.unit !== range.unit || previous.width !== range.width) return;

		const shift = xOf(range, previous.origin);
		if (shift === 0) return;

		this.setScrollLeft(numberOf(this.scrollEl, 'scrollLeft') + shift);
	}

	/** 줌·오늘 컨트롤은 페이저가 없어도 서야 한다 — 푸터를 늘 붙여 둔다. */
	protected syncFooter(pager: PagerState | null): void {
		super.syncFooter(pager);
		this.rootEl.appendChild(this.footerEl);
		this.rootEl.appendChild(this.errorEl);
	}

	// ── 날짜 속성 ────────────────────────────────────────────────────────────────────

	private getStartProperty(): BasesPropertyId | null {
		return this.readProperty(START_DATE_KEY);
	}

	private getEndProperty(): BasesPropertyId | null {
		return this.readProperty(END_DATE_KEY);
	}

	private readProperty(key: string): BasesPropertyId | null {
		try {
			return this.config.getAsPropertyId(key);
		} catch {
			const raw = this.config.get(key);

			return typeof raw === 'string' && raw !== '' ? (raw as BasesPropertyId) : null;
		}
	}

	private getZoom(): ZoomLevel {
		return zoomLevelOf(this.config.get(UNIT_KEY));
	}

	/**
	 * 막대 글자로 쓸 속성들. **예전 단일 저장값(문자열)도 그대로 읽는다** — `property` 옵션으로 고른 값이
	 * `.base` 에 문자열로 남아 있어서, 배열만 받으면 그 뷰의 막대 글자가 조용히 파일 이름으로 돌아간다.
	 * 손으로 고친 `.base` 에서 오는 값이라 관대하게 읽는다(`resolvePageSize` 선례 · F5).
	 */
	private readBarLabelProperties(): BasesPropertyId[] {
		const stored = this.config.get(BAR_LABEL_KEY);
		const lines = Array.isArray(stored) ? stored : typeof stored === 'string' ? [stored] : [];

		return lines
			.filter((line): line is string => typeof line === 'string')
			.map((line) => line.trim())
			.filter((line) => line !== '') as BasesPropertyId[];
	}

	private readLabelWidth(): number {
		const stored = Number(this.config.get(LABEL_WIDTH_KEY));

		return Number.isFinite(stored) && stored >= MIN_LABEL_WIDTH ? Math.round(stored) : DEFAULT_LABEL_WIDTH;
	}

	// ── 막대 ────────────────────────────────────────────────────────────────────────

	/**
	 * 이번에 그릴 막대들. 쿼리 행은 트랙 풀에서 자리를 받고, 연관 행은 자기 트랙을 이미 갖고 있다.
	 * 여기서는 **무엇을 어디에 그릴지만** 정하고 DOM 은 건드리지 않는다.
	 */
	private collectBars(
		startProperty: BasesPropertyId | null,
		endProperty: BasesPropertyId | null
	): BarRow[] {
		const labelProperties = this.readBarLabelProperties();
		const rule = readInProgressRule(this.config);
		const today = atMidnight(new Date());
		const out: BarRow[] = [];

		for (let i = 0; i < this.rows.length; i++) {
			const row = this.rows[i];
			const track = this.tracks[i];
			if (!track) continue;

			const entry = row.entry;
			if (!entry || this.inCollapsedGroup(row)) {
				out.push({ track, entry: null, file: null, label: '', start: null, end: null, extended: false });
				continue;
			}

			const start = entryDate(entry, startProperty);
			// 종료가 비었고 진행중이면 오늘까지 늘린다 — 달력과 **같은 규칙 함수**다(1.1 달력-6).
			const resolved = start
				? resolveEnd({ rule, entry, start, end: entryDate(entry, endProperty), today })
				: { end: null, extended: false };

			out.push({
				track,
				entry,
				file: entry.file,
				label: barLabelOf(entry.file, joinLabel(labelProperties.map((prop) => readEditableValue(entry, prop)))),
				start,
				end: resolved.end,
				extended: resolved.extended,
			});
		}

		return out;
	}

	private syncBars(rows: BarRow[], range: AxisRange, startProperty: BasesPropertyId | null): void {
		const colorProperty = this.readProperty(COLOR_BY_KEY);
		const order = colorProperty ? this.colorValues(colorProperty) : [];
		const colors = colorProperty ? resolveBarColors(order, readBarColors(this.config)) : new Map<string, BarColor>();
		// 값에 색이 없으면 기본 색으로 떨어진다(1.1 공통-2). 기본 색도 없으면 그때가 강조색이다.
		const fallback = readDefaultColor(this.config);

		for (const row of rows) {
			const { track } = row;
			track.file = row.file;
			track.label = row.label;
			track.start = row.start;
			track.end = row.end;

			// 시작 날짜가 없으면 트랙은 비고 왼쪽 표에는 그대로 나온다 — 오류가 아니다(C4·F3).
			if (!row.start || startProperty === null) {
				track.active = false;
				track.barEl.hide();
				track.pointEl.hide();
				track.labelEl.hide();
				continue;
			}

			// 늘린 끝도 여기서는 보통 종료와 같게 다룬다 — 길이 계산은 같고, 다른 것은 표식과 손잡이뿐이다.
			const end = row.end && row.end >= row.start ? row.end : null;
			// 시작만 있거나 시작=종료면 점 항목이다 — 배율이 년이면 하루가 1px 미만이라 막대는 사라진다(C4).
			const point = end === null || end.getTime() === row.start.getTime();
			const left = xOf(range, row.start);
			const right = point ? left : xOf(range, addUnits(end, 'day', 1, range.weekStart));

			track.active = true;
			track.point = point;
			track.left = left;
			track.width = point ? 0 : Math.max(MIN_BAR_WIDTH, right - left);
			track.extended = row.extended;

			const slot = row.entry && colorProperty ? barColorFor(row.entry, colorProperty, order, colors) : null;

			this.paintBar(track, slot ?? fallback);
		}
	}

	private paintBar(track: TimelineTrack, color: BarColor | null): void {
		const name = track.label;

		if (track.point) {
			track.barEl.hide();
			track.pointEl.show();
			track.pointEl.setCssStyles({ left: `${track.left}px` });
		} else {
			track.pointEl.hide();
			track.barEl.show();
			track.barEl.setCssStyles({ left: `${track.left}px`, width: `${track.width}px` });
		}

		/*
		 * **막대는 언제나 옅다**(확정 4·8 개정). 색이 정해졌으면 `is-tinted`
		 * 로 그 색을 쓰고, 없으면 CSS 의 강조색 선언으로 떨어진다. 어느 쪽이든 채움이 20% 라 글자는
		 * 늘 본문색이고 막대 경계에서 갈리지 않는다.
		 */
		track.barEl.toggleClass('is-tinted', color !== null);
		track.pointEl.toggleClass('is-tinted', color !== null);
		/*
		 * 오늘까지 늘린 막대는 **끝이 값이 아니다**(1.1 달력-6). 점선으로 구분하고 그 끝의 손잡이를 감춘다 —
		 * 끌면 사용자가 정하지 않은 종료일이 써진다.
		 */
		track.barEl.toggleClass('is-open-ended', track.extended);
		if (track.extended) track.endHandleEl.hide();
		else track.endHandleEl.show();
		const paint = barColorCss(color);
		track.barEl.setCssProps({ '--bases-plus-tl-color': paint });
		track.pointEl.setCssProps({ '--bases-plus-tl-color': paint });

		track.labelEl.setText(name);
	}

	/**
	 * 이름의 자리 — **보이는 구간의 왼쪽 + 8px**(확정 7-4 ⓑ). 막대가 조금이라도 보이면 이름이 보이고,
	 * 다 가려지면 이름도 함께 사라진다.
	 *
	 * `sticky` 로는 안 된다 — 트랙이 `overflow: hidden` 이라 스크롤 컨테이너가 되어 안쪽 sticky 가 바깥
	 * 가로 스크롤을 따라가지 않는다(확정 7-3 실측). 그래서 스크롤마다 계산하는 길을 택했고, 대상은
	 * **화면에 보이는 행**뿐이며 `requestAnimationFrame` 으로 묶는다.
	 */
	private updateLabels(): void {
		const scrollLeft = numberOf(this.scrollEl, 'scrollLeft');
		const clientWidth = numberOf(this.scrollEl, 'clientWidth');
		const scrollTop = numberOf(this.scrollEl, 'scrollTop');
		const clientHeight = numberOf(this.scrollEl, 'clientHeight');
		const viewLeft = scrollLeft;
		const viewRight = scrollLeft + Math.max(0, clientWidth - this.labelWidth);
		// 레이아웃이 없는 하네스에서는 전부 0 이라 세로 창을 걸지 않는다 — 모든 행이 대상이 된다.
		const windowed = clientHeight > 0;

		for (const track of this.allTracks()) {
			if (!track.active) continue;
			if (windowed && (track.top + 60 < scrollTop || track.top > scrollTop + clientHeight)) continue;

			const width = track.point ? 12 : track.width;
			const visLeft = Math.max(track.left, viewLeft);
			const visRight = Math.min(track.left + width, viewRight);

			if (visRight - visLeft <= 0 && clientWidth > 0) {
				track.labelEl.hide();
				continue;
			}

			const left = Math.max(track.left, viewLeft) + LABEL_INSET;
			track.labelEl.show();
			track.labelEl.setCssStyles({ left: `${left}px` });

			/*
			 * 글자색은 막대 경계에서 **갈리지 않는다**(확정 7-1 ㉠ 개정). 막대가 언제나 옅어져
			 * 글자가 늘 본문색이라, 그라디언트를 글자 모양으로 자르던(`background-clip: text`) 산식이 통째로
			 * 죽었다 — 남겨 두면 계산도 CSS 선언도 결과가 늘 같은 죽은 코드다.
			 */
		}
	}

	private queueLabels(): void {
		const view = this.rootEl.ownerDocument?.defaultView as
			| { requestAnimationFrame?: (cb: () => void) => number; cancelAnimationFrame?: (id: number) => void }
			| undefined;

		if (typeof view?.requestAnimationFrame !== 'function') {
			this.updateLabels();
			return;
		}

		if (this.scrollFrame) return;

		this.scrollFrame = view.requestAnimationFrame(() => {
			this.scrollFrame = 0;
			this.updateLabels();
		});
	}

	/** 세로 자리를 갱신마다 한 번만 잰다 — 스크롤할 때마다 재면 성1·성2 에 걸린다. */
	private measureRows(): void {
		for (let i = 0; i < this.tracks.length; i++) {
			this.tracks[i].top = numberOf(this.rows[i]?.el, 'offsetTop');
		}

		// 연관 행도 같은 세로 창으로 라벨을 고른다 — 안 재면 0 에 머물러 아래로 스크롤하면 화면 밖으로 셈된다.
		this.linkedRows.forEach((linked) => {
			if (linked.attached) linked.track.top = numberOf(linked.el, 'offsetTop');
		});
	}

	/** 스크롤 라벨 갱신이 도는 트랙들 — 쿼리 행 트랙과 **지금 붙어 있는** 연관 행 트랙. */
	private *allTracks(): Generator<TimelineTrack> {
		for (const track of this.tracks) yield track;
		for (const linked of this.linkedRows.values()) {
			if (linked.attached) yield linked.track;
		}
	}

	// ── 축·오늘·치수 ────────────────────────────────────────────────────────────────

	private applyMetrics(range: AxisRange): void {
		const width = axisWidth(range);

		// **커스텀 속성은 `setCssProps` 로만 들어간다** — `setCssStyles` 는 CSSStyleDeclaration 에 그대로
		// 대입하는 경로라 `--x` 를 조용히 버린다(옵시디언이 통로를 둘로 나눠 둔 이유다).
		this.scrollEl.setCssProps({
			'--bases-plus-tl-label-width': `${this.labelWidth}px`,
			'--bases-plus-tl-unit-width': `${range.width}px`,
			'--bases-plus-tl-axis-width': `${width}px`,
		});
	}

	private syncAxis(tiers: AxisTier[]): void {
		while (this.tierEls.length < tiers.length) {
			this.tierEls.push(this.axisEl.createDiv({ cls: 'bases-plus-tl-tier' }));
		}

		for (let i = 0; i < this.tierEls.length; i++) {
			const tierEl = this.tierEls[i];
			const tier = tiers[i];

			if (!tier) {
				tierEl.hide();
				continue;
			}

			tierEl.show();
			// 맨 아래 층만 열 이름 줄과 같은 30px 이다 — 그래야 두 판의 머리가 한 줄에서 끝난다(A3).
			tierEl.toggleClass('is-last', tier.last);
			tierEl.empty();

			for (const segment of tier.segments) {
				const segEl = tierEl.createDiv({ cls: 'bases-plus-tl-seg' });
				segEl.setCssStyles({ left: `${segment.left}px`, width: `${segment.width}px` });
				const labelEl = segEl.createDiv({ cls: 'bases-plus-tl-seg-label', text: segment.label });
				// 배경만으로는 축에서 어느 칸인지 덜 읽힌다 — 그 날짜 글자를 함께 올린다(B3).
				labelEl.toggleClass('is-today', segment.today);
			}
		}
	}

	/**
	 * 오늘 칸의 자리만 알려 준다 — **그리는 것은 트랙의 배경**이다(3차 4·6번).
	 * 행 전체를 덮는 요소로 두면 그룹 헤딩 줄까지 가로질러, 띠 색이 불투명하다는 가정에만 기대 가려진다.
	 */
	// ── 연관 파일 (1.1 타임라인-1 · 골격) ──────────────────────────────────────────────

	/**
	 * 그 파일이 가리키는 파일들. **공개 `resolvedLinks` 하나로 끝난다** — 스파이크가 "비공개 0지점"으로
	 * 판정한 그 경로다. 해석에 실패한 링크는 애초에 이 표에 없으므로 "실제로 있는 파일" 조건이 공짜다.
	 *
	 * 중복은 **거르지 않는다**(F2 확정과 정반대). 쿼리 행으로 이미 있는 파일도
	 * 연관으로 또 나온다. 자기 자신만 뺀다 — 자기를 자기 하위로 그리면 무한이다.
	 */
	private outlinksOf(file: TFile | null): TFile[] {
		if (!file) return [];

		const links = this.app.metadataCache.resolvedLinks?.[file.path];
		if (!links) return [];

		const out: TFile[] = [];
		for (const path of Object.keys(links)) {
			if (path === file.path) continue;

			const target = this.app.vault.getFileByPath(path);
			if (target) out.push(target);
		}

		// 연관끼리는 이름순이다 — 부모의 정렬·수동 순서는 부모 행에만 걸린다(F2).
		out.sort((a, b) => a.basename.localeCompare(b.basename));

		return out;
	}

	/**
	 * 부모 행 뒤에 연관 행을 끼운다. **여기서 끼워야 부모와 붙는다** — 나중에 붙이면 `appendChild` 가
	 * 요소를 맨 뒤로 옮겨 부모와 떨어진다(표 뷰가 이 훅을 연 이유다).
	 */
	protected afterRowAppended(row: PlusRow): void {
		const on = this.config.get(SHOW_OUTLINKS_KEY) === true;
		const file = row.entry?.file ?? null;
		const children = on ? this.outlinksOf(file) : [];

		this.syncLinkToggle(row, file, on, children.length > 0);
		if (!file || children.length === 0 || !this.expandedLinks.has(file.path)) return;
		/*
		 * 접힌 그룹의 부모는 감춰져 있다 — 연관 행만 붙이면 **접힌 헤딩 아래에 떠 있는 줄**이 된다.
		 * 펼침은 그대로 기억하므로 그룹을 다시 펴면 함께 돌아온다. `row.el.hidden` 으로 가리지 않는다:
		 * 실물 `hide()` 는 `style.display` 만 바꾸고 `hidden` 은 건드리지 않는다(1.15.0 asar 실측).
		 */
		if (this.inCollapsedGroup(row)) return;

		for (const child of children) {
			const linked = this.getLinkedRow(linkedIdOf(file, child));
			linked.parent = row;
			linked.attached = true;
			this.renderLinkedRow(linked, child);
			this.syncLinkedCells(linked);
			this.renderLinkedDates(linked, child);
			this.rowsEl.appendChild(linked.el);
		}
	}

	/**
	 * 연관 행의 날짜·날짜시각 칸을 **표와 같은 상시 입력**으로 그린다. 값은 프론트매터 원문이고
	 * 쓰기는 표와 같은 `renderDateCell`(→ `processFrontMatter`)이다. 연관 파일은 쿼리 밖이라 `BasesEntry` 가
	 * 없지만 이 입력이 받는 것은 파일·속성·원문뿐이다.
	 *
	 * 칸 종류는 표와 **같은 판정**(`dateCellKind`)이다 — 값 타입 자리에는 원문이 날짜 꼴인지를 넣는다(코어도
	 * 날짜 꼴 문자열을 날짜 값으로 만든다). 날짜 칸이 아니면(글·목록·체크박스·file.*·formula.*) 지금처럼 빈 칸이다.
	 * 첫 칸은 이름이라 건너뛴다.
	 */
	private renderLinkedDates(linked: LinkedRow, file: TFile): void {
		const properties = this.getColumns();
		const front = (this.app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as Record<string, unknown>;

		for (let i = 1; i < linked.cells.length; i++) {
			// 포커스가 든 칸은 그대로 둔다 — 치던 값과 열어 둔 달력이 갱신에 지워지지 않게(표의 편집 가드와 같은 뜻).
			if (linked.focusedCell === i) continue;

			const cellEl = linked.cells[i];
			cellEl.empty();
			linked.dateInputs[i] = null;

			const property = properties[i] ?? null;
			cellEl.setAttr('data-property', property);
			if (!property || !isEditableProperty(property)) continue;

			const raw = readFrontmatterText(front, property);
			const valueType = raw === '' ? null : DATE_TEXT.test(raw) ? 'date' : 'text';
			const kind = dateCellKind(this.app, property, valueType, raw);
			if (kind === null) continue;

			const valueEl = cellEl.createDiv({ cls: 'bases-plus-value bases-rendered-value' });
			const index = i;
			linked.dateInputs[i] = renderDateCell({
				app: this.app,
				file,
				property,
				kind,
				el: valueEl,
				current: raw,
				onFocusChange: (focused) => {
					if (focused) linked.focusedCell = index;
					else if (linked.focusedCell === index) linked.focusedCell = -1;
				},
			});
		}
	}

	/**
	 * 연관 행의 칸을 윗줄에 맞춘다 — **개수는 지금 열 수, 폭은 부모 행 칸의 폭 규칙 그대로**다.
	 * 폭을 따로 계산하지 않고 베끼는 이유는 기준이 하나여야 어긋나지 않아서다(사용자 지정·내용 맞춤·채움·
	 * 끄는 중 어느 경우든 부모 칸이 이미 맞는 값을 갖고 있다).
	 */
	private syncLinkedCells(linked: LinkedRow): void {
		const count = this.getColumns().length;

		while (linked.cells.length < count) linked.cells.push(linked.labelEl.createDiv({ cls: 'bases-plus-cell' }));

		linked.cells.forEach((cellEl, i) => {
			if (i >= count) {
				cellEl.hide();
				return;
			}

			cellEl.show();
			cellEl.setCssStyles({ flex: linked.parent?.cells[i]?.el.style.flex ?? '' });
		});
	}

	/** 표가 열 폭을 칠한 직후(내용 맞춤·끄는 중·되돌리기) — 행 풀 밖의 연관 행도 같은 폭을 받는다. */
	protected afterColumnWidths(): void {
		this.linkedRows.forEach((linked) => this.syncLinkedCells(linked));
	}

	/**
	 * 부모 이름 앞의 접기 화살표. 그룹 헤딩과 **같은 어휘**(`.collapse-icon`)를 쓴다(F1).
	 *
	 * 연관이 없는 행에서는 **그리지 않되 자리는 남긴다**(`is-empty`). 자리까지 빼면 링크가 있는 행과
	 * 없는 행의 이름이 서로 다른 x 에서 시작해 목록이 들쭉날쭉해진다 — 화살표를 안 그린다는 F1 의 뜻은
	 * 지키면서 정렬만 살린다. 옵션을 끄면 그때는 요소째 감춘다(그 화면에는 이 개념이 없다).
	 */
	private syncLinkToggle(row: PlusRow, file: TFile | null, on: boolean, has: boolean): void {
		const cell = row.cells[0];
		if (!cell) return;

		const existing = this.linkToggles.get(row);
		if (!on) {
			existing?.hide();
			return;
		}

		const toggleEl = existing ?? this.createLinkToggle(row);
		toggleEl.show();
		// 셀은 갱신마다 값을 다시 그리므로 화살표를 **매번 맨 앞으로 되돌린다**(그리기가 순서를 흩는다).
		cell.el.prepend(toggleEl);
		toggleEl.toggleClass('is-empty', !has || !file);

		const expanded = has && !!file && this.expandedLinks.has(file.path);
		toggleEl.toggleClass('is-collapsed', !expanded);
		toggleEl.setAttr('aria-expanded', expanded ? 'true' : 'false');
	}

	private createLinkToggle(row: PlusRow): HTMLElement {
		const toggleEl = row.cells[0].el.createDiv({ cls: 'bases-plus-tl-link-toggle collapse-icon' });
		setIcon(toggleEl, 'right-triangle');
		toggleEl.setAttr('role', 'button');

		this.registerDomEvent(toggleEl, 'click', (evt) => {
			// 이름 셀 안이라 그대로 두면 파일이 열린다 — 화살표는 접기만 한다.
			evt.preventDefault();
			evt.stopPropagation();

			const path = row.entry?.file?.path;
			if (!path) return;

			if (this.expandedLinks.has(path)) this.expandedLinks.delete(path);
			else this.expandedLinks.add(path);

			this.onDataUpdated();
		});
		this.linkToggles.set(row, toggleEl);

		return toggleEl;
	}

	/** 연관 행은 **id 로 재사용한다** — 자리 기준 풀은 부모가 접히고 펴질 때마다 자리가 밀린다. */
	private getLinkedRow(id: string): LinkedRow {
		const existing = this.linkedRows.get(id);
		this.usedLinkIds.add(id);
		if (existing) return existing;

		const el = this.rowsEl.createDiv({ cls: 'bases-plus-row bases-plus-tl-row is-linked' });
		el.setAttr('data-linked-id', id);
		const labelEl = el.createDiv({ cls: 'bases-plus-tl-label' });
		// 이름 칸 — 나머지 칸은 `syncLinkedCells` 가 열 수만큼 뒤에 잇는다.
		const cellEl = labelEl.createDiv({ cls: 'bases-plus-cell' });
		/*
		 * `markdown-rendered` 가 있어야 링크가 링크로 보인다 — 코어는 `.internal-link` 를 **그 상자 안에서만**
		 * 칠한다(app.css:13388). 쿼리 행의 이름 칸은 `FileValue` 가 그 클래스를 붙여 주는데 연관 행은
		 * `LinkValue` 라 우리가 붙인다. 첫 캡처에서 연관 행 이름만 평문으로 보여 잡았다.
		 */
		const valueEl = cellEl.createDiv({ cls: 'bases-plus-value bases-rendered-value markdown-rendered' });
		/*
		 * 이름 링크 클릭은 **쿼리 행 이름과 같은 열기 방식**이다(마스터 확인 — 연관 파일만 옵션의 모달이
		 * 아니라 코어 방식으로 열렸다). 이름은 코어 링크(`LinkValue.renderTo`)라 그대로 두면 코어가 현재 탭에 연다 —
		 * 표의 이름 칸처럼 **캡처 단계**에서 먼저 받아 같은 규칙(`openFromNameLink`)으로 연다. hover 미리보기·우클릭
		 * 메뉴는 코어 것이 그대로 남는다. 파일은 누를 때 경로로 다시 찾는다(줄은 id 로 재사용된다).
		 */
		this.registerDomEvent(
			cellEl,
			'click',
			(evt) => {
				const file = this.app.vault.getFileByPath(childPathOf(id));
				if (file) this.openFromNameLink(file, evt);
			},
			{ capture: true }
		);
		const track = this.createTrack(el);
		const linked: LinkedRow = {
			el,
			labelEl,
			cells: [cellEl],
			valueEl,
			track,
			dateInputs: [],
			focusedCell: -1,
			attached: false,
			parent: null,
			id,
		};

		/*
		 * 날짜 칸의 빈자리를 누르면 그 입력에 포커스를 주고 달력을 띄운다 — 표의 날짜 칸과 같은 동작이다
		 * (`onCellClick`). 입력 위 클릭은 브라우저가 처리하므로 손대지 않는다. 판(label)에 한 번만 걸어
		 * 칸이 늘어도 리스너가 쌓이지 않는다.
		 */
		this.registerDomEvent(labelEl, 'click', (evt) => {
			// 눌린 자리에서 위로 올라가며 그 칸을 찾는다(판 안의 칸만 본다).
			let index = -1;
			for (let el = evt.target as HTMLElement | null; el && el !== labelEl && index === -1; el = el.parentElement) {
				index = linked.cells.indexOf(el);
			}
			const inputEl = index > 0 ? linked.dateInputs[index] : null;
			if (!inputEl || evt.target === inputEl) return;

			evt.preventDefault();
			evt.stopPropagation();
			focusDateInput(inputEl);
		});

		this.linkedRows.set(id, linked);

		return linked;
	}

	/**
	 * 연관 행 한 줄. 이름은 **네이티브 링크**다 — `LinkValue.parseFromString` 이 곧 코어의 링크 렌더라
	 * hover 미리보기·우클릭 메뉴가 비공개 없이 그대로 달린다(F4).
	 */
	private renderLinkedRow(linked: LinkedRow, file: TFile): void {
		linked.el.show();
		linked.valueEl.empty();

		const linktext = this.app.metadataCache.fileToLinktext(file, '');
		const value = LinkValue.parseFromString(this.app, `[[${linktext}]]`, '');
		if (value) value.renderTo(linked.valueEl, this.app.renderContext);
		else linked.valueEl.setText(file.basename);
	}

	/**
	 * 이번 화면의 연관 막대들 — 칠하기는 쿼리 행과 같은 `syncBars` 가 한다. 날짜는 **프론트매터에서 직접 읽는다**
	 * — 연관 파일은 쿼리 밖이라 `BasesEntry` 가 없다. 날짜가 없으면 트랙만 비고 왼쪽 이름은 그대로 남는다(F3).
	 *
	 * 라벨·색·진행중 늘이기는 다음 판이다 — 라벨은 비우고, 진행중 규칙은 항목 값이 필요해 걸지 않는다.
	 */
	private collectLinkedBars(startProperty: BasesPropertyId | null, endProperty: BasesPropertyId | null): BarRow[] {
		const out: BarRow[] = [];

		this.linkedRows.forEach((linked, id) => {
			if (!this.usedLinkIds.has(id)) return;

			const file = this.app.vault.getFileByPath(childPathOf(id));
			const front = file ? this.app.metadataCache.getFileCache(file)?.frontmatter : null;
			const start = front ? parseDateText(readFrontmatterText(front, startProperty)) : null;
			const end = front ? parseDateText(readFrontmatterText(front, endProperty)) : null;

			out.push({ track: linked.track, entry: null, file, label: '', start, end, extended: false });
		});

		return out;
	}

	/**
	 * 이번 갱신에 안 쓰인 연관 행을 **떼어 낸다** — 풀에서는 지우지 않는다. 연관 행은 막대 트랙의 끌기 리스너를
	 * 뷰 수명으로 건다(`createTrack` → `registerDomEvent`). 지우고 다시 만들면 접고 펼 때마다 리스너가 쌓인다.
	 * id(부모 + 자식) 기준이라 풀 크기는 이번 세션에 펼쳐 본 줄 수로 묶인다.
	 */
	private sweepLinkedRows(): void {
		this.linkedRows.forEach((linked, id) => {
			if (this.usedLinkIds.has(id)) return;

			linked.el.remove();
			linked.attached = false;
			// 떼어 낸 줄의 날짜 칸은 포커스를 잃는다 — 다시 붙을 때 새로 그려야 한다.
			linked.focusedCell = -1;
		});
		this.usedLinkIds.clear();
	}

	private syncToday(range: AxisRange, today: Date): void {
		const at = startOfUnit(today, range.unit, range.weekStart);

		this.scrollEl.setCssProps({ '--bases-plus-tl-today-left': `${xOf(range, at)}px` });
	}

	/**
	 * 주말 띠와 주 경계선(1.1 타임라인-3). 오늘 틴트와 같이 **자리만 알려 주고 그리는 것은 배경**이다 —
	 * 요소로 두면 행마다 주말이 7일에 두 개씩 늘어 성능 규정에 걸린다.
	 *
	 * 색을 지우면(빈 문자열) 뷰 선언의 `transparent` 로 떨어져 띠가 사라진다. **선언을 통째로 끄지 않는
	 * 이유**는 그 자리에 격자선이 함께 들어 있어서다 — 변수가 하나라도 없는 값이 되면 `background-image`
	 * 전체가 무효가 되어 격자까지 사라진다(마스터 4차 2번의 증상).
	 */
	private syncWeekBands(range: AxisRange): void {
		const bands = weekBandsOf(range);

		this.scrollEl.setCssProps({
			'--bases-plus-tl-weekend-left': `${bands.weekendLeft}px`,
			'--bases-plus-tl-week-left': `${bands.weekLeft}px`,
		});
		this.scrollEl.toggleClass('is-week-bands', bands.enabled);
	}

	private syncTools(level: ZoomLevel): void {
		this.unitLabelEl.setText(levelName(level));

		// 그룹이 없으면 헤딩이 없어 `+` 가 설 자리가 없다 — 그때만 푸터에 하나 둔다(G).
		if (this.getGroupProperty() === null) this.addButtonEl.show();
		else this.addButtonEl.hide();
	}

	// ── 줌·스크롤 ──────────────────────────────────────────────────────────────────

	/**
	 * 배율을 한 단계 옮긴다. **화면 가운데 날짜를 고정**한다 — 왼쪽 끝을 고정하면 보던 날짜가 화면 밖으로
	 * 날아간다(B4).
	 */
	private zoom(step: number, anchorX?: number): void {
		const range = this.range;
		if (!range) return;

		// 단계 목록을 걷는다 — 같은 달력 단위에 폭이 다른 단계가 둘 있어 단위로는 셀 수 없다.
		const at = ZOOM_LEVELS.findIndex((level) => level.id === this.getZoom().id);
		const next = ZOOM_LEVELS[at + step];
		if (!next) return;

		const clientWidth = numberOf(this.scrollEl, 'clientWidth');
		const trackWidth = Math.max(0, clientWidth - this.labelWidth);
		const anchor = anchorX === undefined ? trackWidth / 2 : anchorX;
		const anchorDate = dateAt(range, numberOf(this.scrollEl, 'scrollLeft') + anchor);

		this.config.set(UNIT_KEY, next.id);
		this.onDataUpdated();

		const after = this.range;
		if (!after) return;

		this.setScrollLeft(xOf(after, anchorDate) - anchor);
	}

	/**
	 * 배율 메뉴. 사다리 이름을 그대로 항목으로 내고 지금 단계에 체크를 둔다 — 어디에 있는지가 목록에서 읽힌다.
	 * 고른 단계로 바로 뛸 때도 **화면 가운데 날짜를 고정**한다(`−`·`+` 와 같은 계약 · B4).
	 */
	private openZoomMenu(evt: Event): void {
		evt.preventDefault();

		const current = this.getZoom();
		const menu = new Menu();

		for (const level of ZOOM_LEVELS) {
			menu.addItem((item) =>
				item
					.setTitle(levelName(level))
					.setChecked(level.id === current.id)
					.onClick(() => this.zoomTo(level))
			);
		}

		const mouse = evt as MouseEvent;
		if (typeof mouse.clientX === 'number') {
			menu.showAtMouseEvent(mouse);
			return;
		}

		// 키보드로 열었을 때 — 이름 위에 세운다. 0,0 에 띄우면 화면 구석에서 열려 맥락을 잃는다.
		const box = this.unitLabelEl.getBoundingClientRect();
		menu.showAtPosition({ x: box.left, y: box.top });
	}

	private zoomTo(level: ZoomLevel): void {
		const at = ZOOM_LEVELS.findIndex((item) => item.id === this.getZoom().id);
		const to = ZOOM_LEVELS.findIndex((item) => item.id === level.id);
		if (at === -1 || to === -1 || at === to) return;

		this.zoom(to - at);
	}

	private onWheel(evt: WheelEvent): void {
		if (!evt.ctrlKey && !evt.metaKey) return;

		evt.preventDefault();
		const box = rectOf(this.scrollEl);
		const anchor = box ? evt.clientX - box.left - this.labelWidth : undefined;

		this.zoom(evt.deltaY > 0 ? 1 : -1, anchor === undefined ? undefined : Math.max(0, anchor));
	}

	/** 오늘로 이동. 배율은 그대로다(B4). */
	private scrollToToday(): void {
		const range = this.range;
		if (!range) return;

		const clientWidth = numberOf(this.scrollEl, 'clientWidth');
		const trackWidth = Math.max(0, clientWidth - this.labelWidth);
		const at = xOf(range, startOfUnit(atMidnight(new Date()), range.unit, range.weekStart));

		this.setScrollLeft(at - trackWidth / 2);
	}

	private setScrollLeft(value: number): void {
		const target = this.scrollEl as unknown as { scrollLeft?: number };
		if (typeof target.scrollLeft !== 'number') return;

		target.scrollLeft = Math.max(0, Math.round(value));
		this.updateLabels();
	}

	// ── 판 경계 폭 조절 ─────────────────────────────────────────────────────────────

	private onDividerStart(evt: PointerEvent): void {
		if (evt.button !== 0 || this.divider) return;

		evt.preventDefault();
		evt.stopPropagation();
		this.divider = {
			pointerId: evt.pointerId,
			startX: evt.clientX,
			startWidth: this.labelWidth,
			moved: false,
		};
		this.dividerEl.addClass('is-active');
		capturePointer(this.dividerEl, evt.pointerId);
	}

	private onDividerMove(evt: PointerEvent): void {
		const gesture = this.divider;
		if (!gesture || gesture.pointerId !== evt.pointerId) return;

		evt.preventDefault();
		// 상한은 뷰 폭의 절반이다 — 왼쪽 판이 트랙을 다 먹지 않게 막는다(D2).
		const clientWidth = numberOf(this.scrollEl, 'clientWidth');
		const max = clientWidth > 0 ? Math.round(clientWidth / 2) : Number.MAX_SAFE_INTEGER;
		const width = Math.min(max, Math.max(MIN_LABEL_WIDTH, Math.round(gesture.startWidth + (evt.clientX - gesture.startX))));

		if (width === this.labelWidth) return;

		gesture.moved = true;
		this.labelWidth = width;
		this.scrollEl.setCssProps({ '--bases-plus-tl-label-width': `${width}px` });
		this.updateLabels();
	}

	/** 놓을 때 한 번 저장한다 — 끄는 동안 저장하면 임베드에서 호스트 노트를 그만큼 다시 쓴다(D2). */
	private onDividerEnd(evt: PointerEvent): void {
		const gesture = this.divider;
		if (!gesture || gesture.pointerId !== evt.pointerId) return;

		this.divider = null;
		this.dividerEl.removeClass('is-active');
		releasePointer(this.dividerEl, evt.pointerId);

		if (!gesture.moved) return;

		this.config.set(LABEL_WIDTH_KEY, this.labelWidth);
	}

	// ── 막대 드래그 ────────────────────────────────────────────────────────────────

	private createTrack(rowEl: HTMLElement): TimelineTrack {
		const el = rowEl.createDiv({ cls: 'bases-plus-tl-track' });
		const barEl = el.createDiv({ cls: 'bases-plus-tl-bar' });
		const pointEl = el.createDiv({ cls: 'bases-plus-tl-point' });
		const labelEl = el.createDiv({ cls: 'bases-plus-tl-bar-label' });
		// 손잡이는 **이름보다 위 층**에 둔다 — 이름이 손잡이를 덮으면 기간을 못 고친다(확정 7-1).
		const startHandleEl = barEl.createDiv({ cls: 'bases-plus-tl-bar-handle mod-start' });
		const endHandleEl = barEl.createDiv({ cls: 'bases-plus-tl-bar-handle mod-end' });
		/*
		 * 점 항목에도 끝단 손잡이를 준다(마스터 1차 요청 2번 — "시작과 종료일이 같아도 날짜 수정이 가능하면").
		 * 다이아몬드는 12px 이고 45도 돌아 있어 히트 영역이 작다 — 손잡이를 그 좌우 바깥에 따로 세워
		 * **점을 끌어 기간으로 늘릴 수 있게** 한다. 막대 손잡이와 같은 두께·같은 커서다.
		 */
		const pointStartEl = pointEl.createDiv({ cls: 'bases-plus-tl-point-handle mod-start' });
		const pointEndEl = pointEl.createDiv({ cls: 'bases-plus-tl-point-handle mod-end' });

		const track: TimelineTrack = {
			el,
			barEl,
			pointEl,
			labelEl,
			startHandleEl,
			endHandleEl,
			left: 0,
			width: 0,
			top: 0,
			active: false,
			label: '',
			file: null,
			start: null,
			end: null,
			point: false,
			extended: false,
		};

		barEl.hide();
		pointEl.hide();
		labelEl.hide();

		this.bindBar(track, barEl, 'move');
		this.bindBar(track, startHandleEl, 'start');
		this.bindBar(track, endHandleEl, 'end');
		this.bindBar(track, pointEl, 'move');
		this.bindBar(track, pointStartEl, 'start');
		this.bindBar(track, pointEndEl, 'end');
		// 날짜가 없는 행은 트랙이 비어 있다 — 그 빈자리를 누르면 그 날짜로 시작을 잡는다(마스터 1차 요청 1번).
		this.registerDomEvent(el, 'click', (evt) => this.onEmptyTrackClick(track, evt));

		return track;
	}

	private bindBar(track: TimelineTrack, el: HTMLElement, kind: GestureKind): void {
		this.registerDomEvent(el, 'pointerdown', (evt) => this.onBarStart(track, kind, evt));
		this.registerDomEvent(el, 'pointermove', (evt) => this.onBarMove(evt));
		this.registerDomEvent(el, 'pointerup', (evt) => this.onBarEnd(evt));
		this.registerDomEvent(el, 'pointercancel', () => this.cancelBar());
		this.registerDomEvent(el, 'contextmenu', (evt) => {
			if (evt.defaultPrevented || !track.file) return;

			evt.preventDefault();
			const menu = new Menu();
			addOpenItem(menu, this.app, track.file, this.getOpenMode());
			menu.showAtMouseEvent(evt);
		});
	}

	private onBarStart(track: TimelineTrack, kind: GestureKind, evt: PointerEvent): void {
		if (evt.button !== 0 || this.bar || !track.active || !track.start) return;
		// 종료 속성을 안 정했으면 고칠 끝이 없다 — 통째 이동만 남는다(C3).
		if (kind !== 'move' && this.getEndProperty() === null) return;

		evt.preventDefault();
		evt.stopPropagation();

		this.bar = {
			kind,
			pointerId: evt.pointerId,
			track,
			startX: evt.clientX,
			fromStart: track.start,
			fromEnd: track.end ?? track.start,
			// 원래 종료가 없던 항목을 그냥 옮겼다고 종료를 새로 만들지 않는다 — 끝을 끌었을 때만 생긴다.
			hadEnd: track.end !== null,
			moved: false,
			detachKeys: this.watchEscape(),
		};

		track.barEl.addClass('is-dragging');
		capturePointer(evt.target as HTMLElement, evt.pointerId);
	}

	private onBarMove(evt: PointerEvent): void {
		const gesture = this.bar;
		if (!gesture || gesture.pointerId !== evt.pointerId) return;

		const moved = Math.abs(evt.clientX - gesture.startX);
		// 막대를 누르면 그 노트가 열리므로 드래그와 구분해야 한다 — 3px 이 그 경계다(확정 5).
		if (!gesture.moved && moved < DRAG_THRESHOLD) return;

		evt.preventDefault();
		gesture.moved = true;
		this.previewBar(gesture, evt.clientX - gesture.startX);
	}

	private onBarEnd(evt: PointerEvent): void {
		const gesture = this.bar;
		if (!gesture || gesture.pointerId !== evt.pointerId) return;

		const { track } = gesture;
		this.finishBar();

		if (!gesture.moved) {
			// 움직이지 않았으면 클릭이다 — 왼쪽 이름 링크와 **같은 방식**으로 연다(확정 5).
			if (track.file) void openTarget(this.app, track.file, this.getOpenMode());
			return;
		}

		const next = this.nextDates(gesture, evt.clientX - gesture.startX);
		void this.writeDates(track, next.start, next.end, gesture.hadEnd || gesture.kind === 'end');
	}

	/** Escape·pointercancel — 원위치로 두고 저장하지 않는다(C3). */
	private cancelBar(): void {
		const gesture = this.bar;
		if (!gesture) return;

		const { track } = gesture;
		this.finishBar();

		track.start = gesture.fromStart;
		track.end = gesture.fromEnd;
		if (this.range) this.layoutBar(track, this.range);
		this.updateLabels();
	}

	private finishBar(): void {
		const gesture = this.bar;
		if (!gesture) return;

		this.bar = null;
		gesture.detachKeys();
		gesture.track.barEl.removeClass('is-dragging');
	}

	/** 끄는 동안 화면만 먼저 움직인다 — 저장은 놓을 때 한 번이다(C3). */
	private previewBar(gesture: BarGesture, deltaX: number): void {
		const range = this.range;
		if (!range) return;

		const next = this.nextDates(gesture, deltaX);
		gesture.track.start = next.start;
		gesture.track.end = next.end;
		this.layoutBar(gesture.track, range);
		this.updateLabels();
	}

	/**
	 * 끈 거리를 날짜로 바꾼다. **눈금 단위로 스냅**하고, 끝을 시작보다 앞으로 끌면 최소 1단위에서 멈춘다 —
	 * 뒤집힌 기간을 만들지 않는다(C3).
	 */
	private nextDates(gesture: BarGesture, deltaX: number): { start: Date; end: Date } {
		const range = this.range;
		if (!range) return { start: gesture.fromStart, end: gesture.fromEnd };

		const steps = Math.round(deltaX / range.width);

		if (gesture.kind === 'move') {
			return {
				start: shiftDate(gesture.fromStart, range.unit, steps),
				end: shiftDate(gesture.fromEnd, range.unit, steps),
			};
		}

		if (gesture.kind === 'start') {
			const start = shiftDate(gesture.fromStart, range.unit, steps);

			return { start: start > gesture.fromEnd ? gesture.fromEnd : start, end: gesture.fromEnd };
		}

		const end = shiftDate(gesture.fromEnd, range.unit, steps);

		return { start: gesture.fromStart, end: end < gesture.fromStart ? gesture.fromStart : end };
	}

	private layoutBar(track: TimelineTrack, range: AxisRange): void {
		if (!track.start) return;

		const end = track.end && track.end >= track.start ? track.end : null;
		const point = end === null || end.getTime() === track.start.getTime();
		const left = xOf(range, track.start);
		const right = point ? left : xOf(range, addUnits(end, 'day', 1, range.weekStart));

		track.point = point;
		track.left = left;
		track.width = point ? 0 : Math.max(MIN_BAR_WIDTH, right - left);

		if (point) {
			track.barEl.hide();
			track.pointEl.show();
			track.pointEl.setCssStyles({ left: `${left}px` });
		} else {
			track.pointEl.hide();
			track.barEl.show();
			track.barEl.setCssStyles({ left: `${left}px`, width: `${track.width}px` });
		}
	}

	/**
	 * 놓았을 때 한 번 쓴다 — 셀 편집과 **같은 API·같은 타이밍**이다(C3). 시각이 붙어 있던 값은 시각을 지킨다.
	 */
	private async writeDates(track: TimelineTrack, start: Date, end: Date, writeEnd: boolean): Promise<void> {
		const file = track.file;
		const startProperty = this.getStartProperty();
		const endProperty = this.getEndProperty();
		if (!file || !startProperty) return;

		const before = this.originalText(file, startProperty);
		await writeValue(this.app, file, startProperty, formatLike(before, start));

		if (endProperty && writeEnd) {
			const beforeEnd = this.originalText(file, endProperty);
			await writeValue(this.app, file, endProperty, formatLike(beforeEnd, end));
		}

		this.onDataUpdated();
	}

	/**
	 * 빈 트랙 클릭 — 그 자리의 날짜로 **시작만** 잡는다(마스터 1차 요청 1번).
	 *
	 * 종료까지 함께 넣지 않는 이유는 사용자가 말하지 않은 값을 만들지 않기 위해서다. 시작만 있으면
	 * 다이아몬드가 서고, 그 끝단을 끌면 기간이 된다 — "눌러 놓고 끌어 늘린다"로 이야기가 하나로 이어진다.
	 */
	private onEmptyTrackClick(track: TimelineTrack, evt: MouseEvent): void {
		const range = this.range;
		const startProperty = this.getStartProperty();
		/*
		 * 막대가 있는 트랙은 막대가 클릭을 받는다 — 빈자리에서만 동작한다. **연관 행도 같다**(마스터
		 * 결정): 그 연관 노트에 뷰의 시작 속성으로 쓰고, 그 속성이 없던 노트에는 새로 생긴다. 왼쪽 판의 날짜 칸·
		 * 이름 링크는 판 쪽 요소라 이 트랙 클릭과 겹치지 않고, 막대를 끈 뒤의 클릭은 막대가 있어(`active`) 여기서 빠진다.
		 */
		if (!range || !startProperty || track.active || !track.file) return;
		if (evt.button !== 0 || evt.defaultPrevented || this.bar) return;

		const box = rectOf(track.el);
		if (!box) return;

		evt.preventDefault();
		evt.stopPropagation();

		const at = startOfUnit(dateAt(range, evt.clientX - box.left), range.unit, range.weekStart);
		void this.writeDates(track, at, at, false);
	}

	/**
	 * 쓰기 전 원문 — 시각이 붙어 있던 값은 시각을 지키려고 읽는다(`formatLike`). 쿼리 밖 파일(연관 행)은 항목이
	 * 없으므로 **프론트매터 원문**에서 읽는다. 빈 문자열로 두면 `2026-08-05T10:30` 이 날짜만 남고 시각이 지워진다.
	 */
	private originalText(file: TFile, property: BasesPropertyId): string {
		const entry = (this.data?.data ?? []).find((candidate) => candidate.file?.path === file.path);
		if (entry) return readEditableValue(entry, property);

		const front = this.app.metadataCache.getFileCache(file)?.frontmatter;

		return front ? readFrontmatterText(front as Record<string, unknown>, property) : '';
	}

	private watchEscape(): () => void {
		const doc = this.rootEl.ownerDocument as EscapeKeyHost | undefined;
		if (!doc || typeof doc.addEventListener !== 'function') return () => {};

		const onKey = (evt: KeyboardEvent): void => {
			if (evt.key !== 'Escape') return;

			evt.preventDefault();
			this.cancelBar();
		};

		doc.addEventListener('keydown', onKey, true);

		return () => {
			if (typeof doc.removeEventListener === 'function') doc.removeEventListener('keydown', onKey, true);
		};
	}

	// ── 색 대화상자 ────────────────────────────────────────────────────────────────

	private colorValues(property: BasesPropertyId): string[] {
		return collectValues(this.data?.data ?? [], property, Array.from(readBarColors(this.config).keys()));
	}

	/**
	 * 색 대화상자의 진입점이 **푸터 버튼**인 것은 공개 뷰 옵션에 버튼 종류가 없기 때문이다 —
	 * `BasesOptions` 는 dropdown·file·folder·formula·multitext·property·slider·text·toggle 뿐이고
	 * 색 타입은 아예 없다. 그래서 기본 색(1.1 공통-2)·직접 고른 색(공통-3)도 이 대화상자 안이 유일한 길이다.
	 *
	 * **`Color by` 가 비어도 연다**(확정 8-3 개정). 값 목록은 그때 비지만 기본 색 줄은 남는다.
	 */
	private openBarColors(): void {
		const property = this.readProperty(COLOR_BY_KEY);

		openBarColorModal({
			app: this.app,
			title: property ? this.config.getDisplayName(property) : t('Bar colors'),
			values: property ? this.colorValues(property) : [],
			colors: readBarColors(this.config),
			defaultColor: readDefaultColor(this.config),
			hasProperty: property !== null,
			onChange: (colors) => {
				saveBarColors(this.config, colors);
				this.onDataUpdated();
			},
			onDefaultChange: (color) => {
				saveDefaultColor(this.config, color);
				this.onDataUpdated();
			},
		});
	}

	// ── 푸터 도구 ──────────────────────────────────────────────────────────────────

	private createTool(icon: string, label: string, onClick: () => void): HTMLElement {
		const el = this.toolsEl.createEl('button', {
			cls: 'bases-plus-tl-tool clickable-icon',
			attr: { type: 'button', 'aria-label': label },
		});
		setIcon(el, icon);
		this.registerDomEvent(el, 'click', (evt) => {
			evt.preventDefault();
			onClick();
		});

		return el;
	}
}

/**
 * 배율 이름은 **우리 컨트롤 이름**이라 영어로 둔다(확정 D3-B). 같은 달력 단위의 넓은 단계는 `+` 를 붙여
 * 두 단계가 이름으로도 갈리게 한다 — 눌렀는데 이름이 안 바뀌면 아무 일도 안 일어난 것으로 읽힌다.
 */
function levelName(level: ZoomLevel): string {
	const base = t({ day: 'Day', week: 'Week', month: 'Month', quarter: 'Quarter', year: 'Year' }[level.unit]);

	return level.id.endsWith('-wide') ? `${base} +` : base;
}

/**
 * 값이 있는 것만 이어 붙인다 — 빈 속성이 섞여도 구분자가 홀로 남지 않는다(`· 진행중` 같은 꼴을 안 만든다).
 * 속성이 아닌 줄은 값이 비어 그 줄만 조용히 빠진다(그래프 뷰 명세와 같은 규칙).
 */
function joinLabel(values: string[]): string {
	return values.map((value) => value.trim()).filter((value) => value !== '').join(BAR_LABEL_SEPARATOR);
}

/** 고른 속성이 전부 비어 있으면 파일 이름으로 떨어진다 — 막대가 이름 없이 서는 상태를 만들지 않는다. */
function barLabelOf(file: TFile | null, text: string): string {
	const trimmed = text.trim();

	return trimmed !== '' ? trimmed : file?.basename ?? '';
}

function entryDate(entry: BasesEntry, property: BasesPropertyId | null): Date | null {
	if (!property) return null;

	return parseDateText(readEditableValue(entry, property));
}

function datesOf(
	rows: { start: Date | null; end: Date | null }[]
): Date[] {
	const out: Date[] = [];
	for (const row of rows) {
		if (row.start) out.push(row.start);
		if (row.end) out.push(row.end);
	}

	return out;
}

/**
 * 눈금 단위로 옮기되 **날짜의 일자는 지킨다** — 월 배율에서 8월 3일을 한 칸 옮기면 9월 3일이지
 * 9월 1일이 아니다. `addUnits` 는 눈금 경계로 내리는 함수라 여기에는 맞지 않는다.
 */
function shiftDate(date: Date, unit: TimelineUnit, steps: number): Date {
	switch (unit) {
		case 'day':
			return new Date(date.getFullYear(), date.getMonth(), date.getDate() + steps);
		case 'week':
			return new Date(date.getFullYear(), date.getMonth(), date.getDate() + steps * 7);
		case 'month':
			return new Date(date.getFullYear(), date.getMonth() + steps, date.getDate());
		case 'quarter':
			return new Date(date.getFullYear(), date.getMonth() + steps * 3, date.getDate());
		default:
			return new Date(date.getFullYear() + steps, date.getMonth(), date.getDate());
	}
}

function numberOf(el: HTMLElement | undefined, key: string): number {
	const value = (el as unknown as Record<string, unknown> | undefined)?.[key];

	return typeof value === 'number' ? value : 0;
}

function rectOf(el: HTMLElement): { left: number } | null {
	const measurable = el as { getBoundingClientRect?: () => { left: number } };

	return typeof measurable.getBoundingClientRect === 'function' ? measurable.getBoundingClientRect() : null;
}

/**
 * Escape 를 받으려고 문서에서 쓰는 최소 표면. **하네스 요소에는 `ownerDocument` 가 없어** 능력으로 확인하고,
 * `Function` 대신 실제 시그니처를 적어 등록·해제 호출까지 타입이 산다.
 */
type EscapeKeyHost = {
	addEventListener?: (type: 'keydown', listener: (evt: KeyboardEvent) => void, capture: boolean) => void;
	removeEventListener?: (type: 'keydown', listener: (evt: KeyboardEvent) => void, capture: boolean) => void;
};

/** 타이머는 그 요소가 사는 창에서 잰다 — 팝아웃 창에서도 살아 있게(공식 lint `prefer-window-timers` 와 같은 이유). */
type TimerHost = {
	setTimeout?: (handler: () => void, timeout: number) => number;
	clearTimeout?: (id: number) => void;
};

function capturePointer(el: HTMLElement | undefined, pointerId: number): void {
	const target = el as { setPointerCapture?(id: number): void } | undefined;
	if (typeof target?.setPointerCapture === 'function') target.setPointerCapture(pointerId);
}

function releasePointer(el: HTMLElement | undefined, pointerId: number): void {
	const target = el as { releasePointerCapture?(id: number): void } | undefined;
	if (typeof target?.releasePointerCapture === 'function') target.releasePointerCapture(pointerId);
}

/**
 * 뷰 옵션 — 표의 것을 그대로 두고 타임라인 것만 더한다(H).
 * 날짜 속성 둘이 **맨 위**인 이유는 이걸 정하지 않으면 화면이 비어 있기 때문이다.
 */
function timelineViewOptions(config: BasesViewConfig, host: PlusTableHost): BasesAllOptions[] {
	return ([
		{ type: 'property', key: START_DATE_KEY, displayName: t('Start date') },
		{ type: 'property', key: END_DATE_KEY, displayName: t('End date') },
		/*
		 * 진행중 막대(1.1 달력-6) — **달력과 같은 키**라 한 base 에서 두 뷰가 같은 항목을 같은 길이로 그린다.
		 * 종료가 비어 있어도 상태가 이 값이면 오늘까지 늘려 그린다. 둘 다 정해야 규칙이 선다.
		 */
		{ type: 'property', key: IN_PROGRESS_PROPERTY_KEY, displayName: t('In progress property') },
		{
			type: 'text',
			key: IN_PROGRESS_VALUE_KEY,
			displayName: t('In progress value'),
			placeholder: t('In progress'),
		},
	] as BasesAllOptions[])
		.concat(tableViewOptions(config, host))
		// 그룹에 넣는 방법(`Group target property`)은 표 목록 끝에 실려 온다 — 정의는 groupSeed 한 곳.
		.concat([
			{ type: 'property', key: COLOR_BY_KEY, displayName: t('Color by') },
			{
				type: 'multitext',
				key: BAR_LABEL_KEY,
				// 한 줄에 속성 하나. 비우면 파일 이름이다.
				displayName: t('Bar label'),
			},
			/*
			 * 연관 파일(1.1 타임라인-1) — **기본이 꺼짐**이라 쓰던 base 는 바뀌지 않는다. 2026-08-08 에
			 * 취소된 기능의 골격 재도입이고, 그때 취소 사유가 임베드였다(F 장 개정 절).
			 */
			{ type: 'toggle', key: SHOW_OUTLINKS_KEY, displayName: t('Show outlinks') },
		] as BasesAllOptions[]);
}


export function createPlusTimelineRegistration(host: PlusTableHost): BasesViewRegistration {
	return {
		name: t('Plus timeline'),
		// 코어가 간트·기간에 쓰는 그 글리프다.
		icon: 'gantt-chart',
		factory: (controller, containerEl) => new PlusTimelineView(controller, containerEl, host),
		options: (config) => timelineViewOptions(config, host),
	};
}

/** @returns Bases 코어 플러그인이 꺼져 있으면 false. */
export function registerPlusTimelineView(plugin: Plugin, host: PlusTableHost): boolean {
	return plugin.registerBasesView(PLUS_TIMELINE_VIEW_TYPE, createPlusTimelineRegistration(host));
}

export { BAR_COLORS_KEY, DEFAULT_COLOR_KEY, LABEL_WIDTH_KEY, START_DATE_KEY, END_DATE_KEY, UNIT_KEY };
