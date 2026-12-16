import { BasesView, Menu, Notice, parsePropertyId, setIcon } from 'obsidian';
import type {
	BasesAllOptions,
	BasesOptions,
	BasesEntry,
	BasesPropertyId,
	BasesSortConfig,
	BasesViewConfig,
	BasesViewRegistration,
	Plugin,
	BasesEntryGroup,
	QueryController,
	TFile,
} from 'obsidian';
import { renderValue, valueTypeOf } from '../shared/renderValue';
import { placeAfter } from '../shared/placeChild';
import {
	DEFAULT_OPEN_MODE,
	addOpenItem,
	openModeChoices,
	openTarget,
	resolveOpenMode,
} from '../shared/openTarget';
import type { OpenMode } from '../shared/openTarget';
import { MIN_COLUMN_WIDTH, readColumnWidths, saveColumnWidths } from './columnWidths';
import {
	beginCellEdit,
	dateCellKind,
	focusDateInput,
	isChipProperty,
	isEditableProperty,
	isEditableValueType,
	isListProperty,
	propertyTypeIcon,
	readChipItems,
	readEditableValue,
	registeredPropertyType,
	renderChipCell,
	renderDateCell,
	isTypingProperty,
	resolveEditableKind,
	toggleCheckbox,
} from './cellEditor';
import {
	COLLAPSED_GROUPS_KEY,
	GROUP_ORDER_ENABLED_KEY,
	GROUP_ORDER_KEY,
	GROUP_SIZE_KEY,
	MANUAL_ORDER_ENABLED_KEY,
	MANUAL_ORDER_KEY,
	PAGE_SIZE_KEY,
	ROW_LIMIT_CHOICES,
	ROW_LIMIT_KEY,
	buildRowPlan,
	groupIdOf,
	groupMemberLists,
	readStringList,
	resolvePageSize,
	resolveRowLimit,
} from './rowPlan';
import type { PagerState, PlanGroup, RowPlan, SourceGroup } from './rowPlan';
import { createPager } from './pager';
import type { PagerHandle } from './pager';
import { createErrorEl, createNoticeEl, showViewError, syncGroupAddEl, syncNoticeEl } from './viewShell';
import { OrderDrag } from './orderDrag';
import type { OrderSlot } from './orderDrag';
import type { ChipOrderSession } from './cellEditor';
import { collectValues, openValueOrderModal, readValueOrder, saveValueOrder } from './valueOrder';
import { VaultValueIndex, mergeValueCandidates } from './vaultValues';
// 그룹에 넣는 방법 판정·쓰기는 그룹 `+` 와 같은 것을 쓴다 — 뷰마다 베끼지 않는다(공통-1·공통-4).
import {
	NewItemFolderMove,
	applyGroupPlacement,
	canMoveToGroup,
	ensureFolder,
	groupSeedOptions,
	homesOf,
	placementNotice,
	planGroupSeed,
	seedGroupValue,
} from '../shared/groupSeed';
import { appLanguage, t, translateChoices } from '../shared/i18n';
import { OPTION_GROUPS, optionGroup } from '../shared/viewConfig';

/** `.base` 파일의 `views[].type` 에 그대로 기록되는 값. 바꾸면 기존 `.base` 가 뷰를 못 찾는다. */
export const PLUS_TABLE_VIEW_TYPE = 'bases-plus-table';

/** 뷰 옵션 키 — 툴바에서 고른 값이 `.base` 에 저장된다(D21 · 우리 뷰는 설정 탭 전역값을 보지 않는다). */
const OPEN_MODE_KEY = 'openMode';

/** 표시 속성이 하나도 없을 때 네이티브가 쓰는 기본 열과 같다(`BasesViewConfig.getOrder` 기본값). */
const FILE_NAME_PROPERTY: BasesPropertyId = 'file.name';
/** `file.name` 값은 평문 문자열이라 그대로 그리면 링크가 아니다. 네이티브 표는 이 열만 파일 링크로 그린다. */
const FILE_LINK_PROPERTY: BasesPropertyId = 'file.file';

/** 코어 `renderFileLink` 가 내는 파일 링크. 이름 열에서 이 위를 눌렀을 때만 연다 — 네이티브도 링크에만 반응한다. */
const LINK_SELECTOR = '.internal-link, a';
const HANDLE_SELECTOR = '.bases-plus-order-handle';
/** 열 경계 손잡이 — 폭 조절 자리다. 열 끌기는 여기서 시작하지 않는다(표-5). */
const RESIZER_SELECTOR = '.bases-plus-th-resizer';

export interface PlusCell {
	el: HTMLElement;
	/** 값 마크업만 갱신하는 자리 — 네이티브 셀 렌더러가 `bases-rendered-value` 를 붙이는 요소에 해당한다. */
	valueEl: HTMLElement;
	/** 클릭 시점에 이 셀이 어느 열인지 알아야 한다 — 열이 바뀌어도 셀 요소는 재사용되기 때문이다. */
	property: BasesPropertyId | null;
	/** 마지막으로 그린 값의 타입 — 편집기를 무엇으로 띄울지 정한다. */
	valueType: string | null;
	/**
	 * 표시 상태에서 이미 살아 있는 편집기(알약 입력칸·날짜 입력). 편집 모드가 없어서, 셀을 눌렀을 때
	 * 새 편집기를 띄우는 대신 이 요소에 포커스를 준다. 편집을 끊을 때도 이 요소를 blur 한다.
	 */
	liveEl: HTMLElement | null;
	/** 편집을 끝내는 통로 — 저장하고 닫는다. 편집 중이 아니면 null. */
	stopEdit: (() => void) | null;
	/**
	 * 지금 편집 중인 **대상**(`<파일 경로>` 와 `<속성>` 을 이은 문자열). 요소 풀은 자리 기준이라 순서가 바뀌면 같은 칸이
	 * 다른 파일을 맡는다 — 그때도 갱신을 건너뛰면 그 칸만 이전 파일의 값을 계속 보여 준다(타임라인-2).
	 */
	editKey: string | null;
}

export interface PlusRow {
	el: HTMLElement;
	/**
	 * 셀들이 실제로 들어가는 자리. 표에서는 행 요소 자신이지만 **타임라인에서는 왼쪽 판**이다 —
	 * 그 판이 `sticky` 로 남아야 하므로 셀을 감싸는 상자가 한 겹 더 필요하다(타임라인 A2).
	 */
	cellsEl: HTMLElement;
	cells: PlusCell[];
	/** 리스너가 최신 항목을 읽는 통로 — 리스너를 다시 걸지 않기 위해 참조만 갈아끼운다. */
	entry: BasesEntry | null;
	/** 수동 순서 손잡이. 셀들 **뒤에** 있어야 `:first-child` 가 계속 첫 셀을 잡는다(C2 함정). */
	handleEl: HTMLElement;
	/** 지금 이 행이 속한 그룹 — 드래그를 자기 그룹 안으로 가두는 데 쓴다(C4). */
	groupId: string | null;
}

interface PlusHeaderCell {
	el: HTMLElement;
	/**
	 * 여백은 반드시 이 안쪽 요소가 가진다. 헤더 칸(flex 항목)에 padding 을 주면 flex-basis 0 계산에서
	 * 그 여백만큼 폭이 달라져 본문 열과 어긋난다(네이티브도 같은 이유로 라벨을 따로 둔다).
	 */
	labelEl: HTMLElement;
	/** 속성 유형 아이콘. 네이티브도 라벨 안 첫 자리에 둔다(`.bases-table-header-icon`). */
	iconEl: HTMLElement;
	nameEl: HTMLElement;
	/** 열 경계의 드래그 손잡이. */
	resizerEl: HTMLElement;
}

export interface PlusGroupHeading {
	el: HTMLElement;
	/** 접기 화살표. 코어가 파일탐색기·검색결과·속성 헤딩에 전부 쓰는 그 글리프다(D1). */
	toggleEl: HTMLElement;
	/** 그룹 기준 속성 이름. 못 읽으면 감춘다. */
	propertyEl: HTMLElement;
	valueEl: HTMLElement;
	/** 그룹의 실제 행 수. F9·F10 이 켜지면 보이는 행 수와 달라져 이 숫자가 유일한 단서가 된다(D1). */
	countEl: HTMLElement;
	handleEl: HTMLElement;
	groupId: string | null;
	/** 그 그룹에 항목을 더하는 `+`(공통-4). 타임라인은 이 요소를 자기 오른쪽 상자로 옮겨 쓴다. */
	addEl: HTMLElement;
	/**
	 * 이 그룹의 **마지막 요소**(마지막 행, 잘렸으면 그룹 푸터). 그룹을 끌 때 슬롯의 아래 끝이 되어
	 * "마지막 그룹 뒤"를 가리키는 표시자가 표 맨 아래에 선다(액션 4). 행이 없거나 접혔으면 헤딩 자신이다.
	 */
	endEl: HTMLElement;
}

/** 잘린 그룹의 마지막 줄 — `Show all (N)`(F9) 또는 그룹 페이저(F10)가 여기 선다. */
interface PlusGroupFooter {
	el: HTMLElement;
	moreEl: HTMLElement;
	pager: PagerHandle;
	groupId: string | null;
}

interface ColumnResize {
	property: BasesPropertyId;
	index: number;
	pointerId: number;
	startX: number;
	startWidth: number;
	/** RTL 이면 오른쪽으로 끌 때 폭이 줄어야 한다. */
	direction: 1 | -1;
	/** 이 제스처가 확정값으로 굳힌 열들 — 끌지 않고 놓으면 되돌린다. */
	frozen: BasesPropertyId[];
	/** 실제로 폭이 움직였는지. 안 움직였으면 저장하지 않는다(더블클릭이 폭을 저장해 버리지 않게). */
	moved: boolean;
}

/**
 * 묶음 B(표·카드)의 진입점. 네이티브 표 뷰와 같은 형태(열 헤더 · 속성 열 · 셀 렌더 · 열 폭 조절)로 그리고,
 * 네이티브처럼 **파일 이름 링크**를 눌러 여는데 여는 방식은 뷰 옵션 `Open rows with` 를 따른다(묶음 A).
 *
 * 무엇을 어떤 순서로 그릴지는 이 클래스가 정하지 않는다 — `rowPlan.ts` 가 세운 계획을 요소 풀에 붙일 뿐이다.
 * 타임라인(2단계)의 왼쪽 판이 같은 계획을 그대로 먹는다.
 */
export class PlusTableView extends BasesView {
	type = PLUS_TABLE_VIEW_TYPE;

	protected readonly containerEl: HTMLElement;
	protected readonly rootEl: HTMLElement;
	private readonly noticeEl: HTMLElement;
	protected readonly tableEl: HTMLElement;
	protected readonly headEl: HTMLElement;
	/**
	 * 열 헤더 칸이 실제로 들어가는 자리. 표에서는 머리 줄 자신이지만 타임라인에서는 **왼쪽 위 빈칸의
	 * 바닥 줄**이다 — 축의 층들이 그 위에 함께 쌓여야 두 판의 머리가 한 줄에서 끝난다(타임라인 A3).
	 */
	protected headCellsEl: HTMLElement;
	protected readonly rowsEl: HTMLElement;
	/** 드래그 중에만 보이는 드롭 자리. 행·그룹·값 목록이 같은 표시자를 쓴다. */
	private readonly dropIndicatorEl: HTMLElement;
	protected readonly footerEl: HTMLElement;
	/**
	 * 머리줄 맨 왼쪽의 그룹 모두 접기·펼치기(1.2 요구 1 · 3차에 바닥줄에서 옮김). 그룹이 있을 때만 선다.
	 * 타임라인은 이 단추를 왼쪽 판 머리(코너)로 옮겨 단다 — 그래서 하위 클래스가 볼 수 있다.
	 */
	protected readonly collapseAllEl: HTMLElement;
	/** 그 단추가 지금 무엇을 하는가 — 바뀔 때만 아이콘을 다시 그린다. null 은 단추가 없다. */
	private collapseAllState: 'collapse' | 'expand' | null = null;
	private readonly footerPager: PagerHandle;
	protected readonly errorEl: HTMLElement;
	private readonly headerCells: PlusHeaderCell[] = [];
	protected readonly rows: PlusRow[] = [];
	protected readonly headings: PlusGroupHeading[] = [];
	private readonly groupFooters: PlusGroupFooter[] = [];
	/** 편집 중인 셀 — 갱신이 와도 이 셀만은 다시 그리지 않는다(타이핑 중에 입력칸이 사라지지 않게). */
	private editing: PlusCell | null = null;
	/** 이번 갱신에 행 상자에 마지막으로 세운 요소 — 다음 것은 그 바로 뒤에 선다(`placeRowEl`). */
	private placedLast: HTMLElement | null = null;
	/** 그중 마지막 **행** — 그룹의 끝이다. 행 상자에는 행 아닌 것(헤딩·푸터·하위 클래스가 세운 것)도 선다. */
	private placedLastRow: HTMLElement | null = null;
	/** 지금 그리는 중인가 — 그리는 도중에 끝난 편집이 다시 그리기를 부르지 않게 막는다(재진입 방지). */
	private rendering = false;
	/** 사용자가 정한 열 폭. `.base` 의 `columnSize` 와 같은 내용이며 네이티브 표와 같은 키다. */
	private widths: Map<BasesPropertyId, number>;
	private resize: ColumnResize | null = null;
	/** 보고 있는 페이지. **저장하지 않는다** — 보는 위치이지 뷰 설정이 아니다(B4). */
	private page = 1;
	private readonly groupPages = new Map<string, number>();
	/** `Show all` 로 이번에 펼쳐 둔 그룹. 저장하지 않는다 — 설정을 바꾸는 것이 아니다(D3). */
	private readonly expandedGroups = new Set<string>();
	/** 마지막으로 세운 계획. 드래그가 "같은 묶음"을 여기서 읽는다. */
	private plan: RowPlan | null = null;
	/**
	 * 묶음마다 그 노트들이 사는 폴더 — 그릴 때마다 다시 센다(groupSeed `homesOf`). 그룹 대상 속성이 폴더인 수식 보드가
	 * 옮길 폴더다. 표의 헤딩은 노트가 있는 묶음에만 서므로 기억해 둘 빈 묶음이 없다(칸반과 다르다).
	 */
	private groupHomes = new Map<string, string>();
	private readonly rowDrag: OrderDrag;
	private readonly groupDrag: OrderDrag;
	/**
	 * 알약 차례 바꾸기(표-3·표-8)는 **뷰가 소유한다** — 캡처를 루트가 쥐어야 갱신에서 안 풀리고,
	 * 루트 리스너 한 벌로 이동·놓기를 받는다. 어느 칸의 알약인지는 제스처마다 이 자리에 꽂힌다.
	 */
	private readonly chipDrag: OrderDrag;
	private chipOrder: ChipOrderSession | null = null;
	/** 열 차례 바꾸기(표-5). 헤더는 가로로 늘어서므로 알약과 같은 가로 판정을 쓴다. */
	private readonly columnDrag: OrderDrag;
	/** 헤더 줄의 드롭 표시자 — 행 컨테이너의 것과 좌표계가 달라 따로 둔다. */
	private readonly headerIndicatorEl: HTMLElement;
	/**
	 * 행을 끌어 **다른 그룹으로 옮기는** 중인가(공통-1). 순서 바꾸기와 같은 제스처에 얹혀 있고,
	 * 포인터가 다른 그룹의 헤딩 위에 있을 때만 대상이 잡힌다 — 그때는 순서를 저장하지 않는다.
	 */
	private groupMove: { path: string; from: string | null; target: PlusGroupHeading } | null = null;
	/**
	 * 이 표의 **이름 링크**를 잡고 시작한 HTML5 드래그(공통-1). 손잡이 드래그와 대상 판정·쓰기는 같고,
	 * 시작과 놓기가 포인터가 아니라 드래그 이벤트로 온다 — `onNameDragStart` 주석.
	 */
	private nameDrag: { path: string; from: string | null } | null = null;
	/**
	 * 새 파일을 그 그룹 폴더로 옮기기 위한 감시(공통-4·공통-5). 코어가 만든 직후에 한 번만 쓴다.
	 * 칸반 열의 `+` 와 **같은 것**이다(groupSeed `NewItemFolderMove`).
	 */
	private readonly folderMove = new NewItemFolderMove(
		this.app,
		() => this.rootEl.ownerDocument?.defaultView
	);
	private footerMounted = false;
	/**
	 * 마지막으로 잰 내용 맞춤 폭(열 속성 → px). 숨은 칸에서 그릴 때 다시 재지 않고 이 값을 쓴다 — 새로 붙은 행도 머리와 같은 폭을 받는다.
	 * 저장하지 않는다(화면에만 쓰는 값이다).
	 */
	private readonly lastAutoWidths = new Map<BasesPropertyId, number>();
	/** 숨은 칸에서 그려 재기를 미뤘다 — 다시 보이면(`watchShow`) 잰다. */
	private remeasureOnShow = false;
	/**
	 * 볼트 전체 노트가 쓴 값(1.2 요구 8) — 알약 칸의 후보를 처음 열 때 만든다. 후보를 안 여는 뷰는 볼트를 훑지도,
	 * 메타데이터 캐시 이벤트를 받지도 않는다.
	 */
	private vaultValues: VaultValueIndex | null = null;

	constructor(
		controller: QueryController,
		containerEl: HTMLElement,
		private readonly host: PlusTableHost
	) {
		super(controller);

		// 설정 탭에서 기본 행 수를 바꾸면 이미 열려 있는 뷰도 따라와야 한다. 구독 해제는 Component 가 맡는다(관2·성5).
		this.register(
			host.onSettingsChanged(() => {
				// 아직 첫 데이터가 오기 전이면 그릴 것이 없다 — config 도 그때 붙는다(T27).
				if (this.data) this.onDataUpdated();
			})
		);

		this.containerEl = containerEl;
		this.rootEl = containerEl.createDiv({ cls: 'bases-plus-view' });
		// 안내 띠와 오류 줄은 달력과 **같은 것**을 쓴다 — 같은 성격의 줄이 뷰마다 다른 문구를 갖지 않게.
		this.noticeEl = createNoticeEl(this.rootEl);
		this.tableEl = this.rootEl.createDiv({ cls: 'bases-plus-table' });
		this.headEl = this.tableEl.createDiv({ cls: 'bases-plus-thead' });
		this.headCellsEl = this.headEl;
		this.rowsEl = this.tableEl.createDiv({ cls: 'bases-plus-rows' });
		this.dropIndicatorEl = this.rowsEl.createDiv({ cls: 'bases-plus-drop-indicator' });
		/*
		 * 그룹 모두 접기·펼치기(1.2 요구 1 · 팀 결정 2) — **머리줄 맨 왼쪽**, 그룹 헤딩의 접기 화살표들 바로 위다(1.2 3차 마스터 요청
		 * "버튼 위치만 위쪽에"). 머리줄은 붙박이(sticky)라 아무리 내려가도 손 닿는 자리에 있고, 화살표 열의 머리에 서서 "이 화살표
		 * 전부" 로 읽힌다. 글리프가 화살표와 같은 8px 축에 서고, 첫 열 머리 글자는 단추만큼 비켜 선다(`has-collapse-all`).
		 * 모양은 페이저 버튼 그대로다(아이콘 하나짜리 도구). 아이콘·이름은 코어 파일 탐색기의 그 단추다(1.15.0 app.js 오프셋 1362126
		 * `setIsAllCollapsed`). 열 칸이 아니라 머리줄의 자식이라 열 끌기·폭 조절·열 메뉴에 걸리지 않는다.
		 */
		this.collapseAllEl = this.headEl.createEl('button', {
			cls: 'bases-plus-pager-button bases-plus-head-collapse',
			attr: { type: 'button' },
		});
		this.collapseAllEl.hide();
		this.registerDomEvent(this.collapseAllEl, 'click', () => this.toggleAllGroups());
		this.footerEl = this.rootEl.createDiv({ cls: 'bases-plus-footer' });
		this.footerPager = createPager(
			this.footerEl,
			{
				register: (el, type, handler) => this.registerDomEvent(el, type, handler),
				onGo: (page) => {
					this.page = page;
					this.onDataUpdated();
				},
			},
			'bases-plus-footer-bar'
		);
		// 페이지가 하나뿐이면 바 자체를 두지 않는다 — 빈 30px 띠를 남기지 않는다(B2).
		this.footerEl.detach();
		this.errorEl = createErrorEl(this.rootEl);

		this.rowDrag = new OrderDrag({
			containerEl: this.rowsEl,
			indicatorEl: this.dropIndicatorEl,
			captureEl: this.rootEl,
			slots: (path) => this.rowSlots(path),
			commit: (paths) => this.commitRowOrder(paths),
			// 그룹이 둘 이상이면 행이 혼자라도 끌 수 있다 — 그 제스처로 **다른 그룹에 놓기**를 한다(공통-1).
			allowSingle: () => this.groupSlots().length > 1,
		});
		this.groupDrag = new OrderDrag({
			containerEl: this.rowsEl,
			indicatorEl: this.dropIndicatorEl,
			captureEl: this.rootEl,
			slots: () => this.groupSlots(),
			commit: (ids) => this.commitGroupOrder(ids),
		});

		/*
		 * 열 표시자는 공통 클래스(`bases-plus-drop-indicator`)를 **달지 않는다** — 머리 줄이 행 컨테이너보다
		 * 앞에 있어, 달면 "표의 드롭 표시자"를 찾는 코드가 이것을 먼저 집는다. 모양은 CSS 에서 공유한다.
		 */
		this.headerIndicatorEl = this.headCellsEl.createDiv({ cls: 'bases-plus-column-drop' });

		// getter 안의 `this` 는 넘기는 객체라 뷰의 것은 화살표 함수로 읽는다(그 안의 `this` 는 뷰다).
		const chipContainerEl = (): HTMLElement => this.chipOrder?.containerEl ?? this.rowsEl;
		const chipIndicatorEl = (): HTMLElement => this.chipOrder?.indicatorEl ?? this.dropIndicatorEl;
		this.columnDrag = new OrderDrag({
			containerEl: this.headCellsEl,
			indicatorEl: this.headerIndicatorEl,
			captureEl: this.rootEl,
			axis: 'x',
			slots: () => this.columnSlots(),
			commit: (ids) => this.commitColumnOrder(ids),
		});
		this.chipDrag = new OrderDrag({
			// 좌표 기준·표시자는 지금 끌고 있는 알약 칸의 것이다 — 셀마다 다르므로 그때그때 읽는다.
			get containerEl() {
				return chipContainerEl();
			},
			get indicatorEl() {
				return chipIndicatorEl();
			},
			captureEl: this.rootEl,
			axis: 'x',
			// 슬롯 id 는 **자리 번호**다 — 목록에는 같은 값이 둘 이상 들어갈 수 있어 값으로 잡으면 뭉친다.
			slots: () => (this.chipOrder?.pillEls ?? []).map((el, index) => ({ el, id: String(index) })),
			commit: (order) => this.chipOrder?.commit(order.map((at) => Number(at))),
		});

		/*
		 * **이동·놓기는 뷰 루트가 받고 캡처도 루트가 쥔다**(표-9). 손잡이에 걸면 갱신이 그 요소를 부모에
		 * 다시 붙이는 순간 실물 DOM 이 포인터 캡처를 암묵 해제해, 그 뒤 이동·놓기가 손잡이로 오지 않는다 —
		 * `end()` 가 안 돌아 제스처가 남고 **Esc 를 누르기 전에는 다시 끌 수 없다**(마스터 액션 4의 두 번째 증상).
		 * 컨트롤러는 볼트·설정이 바뀔 때마다 `onDataUpdated()` 를 부르므로 그 사고가 간헐적으로 났다.
		 * 달력이 먼저 같은 사고를 겪고 이 구조로 고쳤다(`calendarView.ts` 생성자 주석).
		 */
		this.registerDomEvent(this.rootEl, 'pointermove', (evt) => this.onOrderMove(evt));
		this.registerDomEvent(this.rootEl, 'pointerup', (evt) => this.onOrderEnd(evt));
		this.registerDomEvent(this.rootEl, 'pointercancel', () => this.cancelOrderDrags());
		// 캡처를 잃으면(창 밖으로 나가거나 다른 창이 가져가면) 끄는 것을 끝낸다 — 갇힌 드래그를 안 만든다.
		this.registerDomEvent(this.rootEl, 'lostpointercapture', () => this.cancelOrderDrags());

		// 이름 링크를 끌어 다른 그룹에 놓기(공통-1) — 시작·대상·놓기가 드래그 이벤트로 온다(`onNameDragStart` 주석).
		this.registerDomEvent(this.rootEl, 'dragstart', (evt) => this.onNameDragStart(evt));
		this.registerDomEvent(this.rootEl, 'dragenter', (evt) => this.onNameDragOver(evt));
		this.registerDomEvent(this.rootEl, 'dragover', (evt) => this.onNameDragOver(evt));
		this.registerDomEvent(this.rootEl, 'dragleave', (evt) => this.onNameDragLeave(evt));
		this.registerDomEvent(this.rootEl, 'drop', (evt) => this.onNameDrop(evt));

		this.watchShow();

		// 여기서 `this.config` 를 읽으면 안 된다 — 컨트롤러는 팩토리가 **끝난 뒤에** `view.config` 를 붙인다
		// (1.13.4 app.js 오프셋 2500709: `this.view = a(this, ...)` 다음 줄이 `this.view.config = r`).
		// 생성자에서 건드리면 TypeError 가 나고, 탭에서는 빈 화면·임베드에서는 코드블록 오류 토스트가 된다.
		this.widths = new Map();
	}

	/** 이동·놓기·취소는 두 드래그가 루트에서 함께 받는다 — 진행 중이 아닌 쪽은 스스로 걸러 낸다. */
	private onOrderMove(evt: PointerEvent): void {
		this.trackGroupMove(evt);
		this.rowDrag.move(evt);
		/*
		 * 다른 그룹 머리 위에서는 행 이동선을 감춘다 — 거기 놓으면 값만 바뀌고 그룹 안의 자리는 저장되지 않는다
		 * (놓는 순간 순서 저장을 취소한다, `onOrderEnd`). 선은 순서 드래그가 그려 늘 **원래 그룹** 안에 서므로,
		 * 남겨 두면 원래 그룹의 그 자리로 간다고 읽힌다(칸반 열과 같은 규칙). 원래 그룹으로 돌아오면 다시 선다.
		 */
		if (this.rowDrag.active) this.dropIndicatorEl.toggleClass('is-active', this.groupMove === null);
		this.groupDrag.move(evt);
		this.chipDrag.move(evt);
		this.columnDrag.move(evt);
	}

	private onOrderEnd(evt: PointerEvent): void {
		const move = this.takeGroupMove();
		if (move) {
			// 순서 저장 대신 그룹 이동이다 — 같은 제스처에서 둘 다 하면 값과 차례가 함께 흔들린다.
			this.rowDrag.cancel();
			void this.moveRowToGroup(move.path, move.target);
			this.groupDrag.end(evt);
			this.chipDrag.end(evt);
			this.columnDrag.end(evt);
			this.releaseChipOrder();
			return;
		}

		this.rowDrag.end(evt);
		this.groupDrag.end(evt);
		this.chipDrag.end(evt);
		this.columnDrag.end(evt);
		this.releaseChipOrder();
	}

	private cancelOrderDrags(): void {
		this.takeGroupMove();
		this.rowDrag.cancel();
		this.groupDrag.cancel();
		this.chipDrag.cancel();
		this.columnDrag.cancel();
		this.releaseChipOrder();
	}

	/** 알약 드래그가 끝났으면 그 칸의 재그리기 금지를 푼다. 저장은 `commit` 이 이미 했다. */
	private releaseChipOrder(): void {
		if (!this.chipOrder || this.chipDrag.active) return;

		const session = this.chipOrder;
		this.chipOrder = null;
		session.done();
	}

	/**
	 * 끄는 도중 포인터가 어느 그룹 위에 있는지 본다(공통-1). 드롭 대상이 **헤딩이 아니라 그룹 전체**라
	 * 순서 드래그의 슬롯 판정과는 별개다 — 그 판정은 자기 그룹 안으로 가둬 두기 때문이다(C4).
	 */
	private trackGroupMove(evt: PointerEvent): void {
		if (!this.rowDrag.active) return;

		const row = this.rows.find((item) => item.el.hasClass('is-being-dragged') && item.entry);
		const path = row?.entry?.file?.path ?? null;
		if (!row || path === null) return;

		this.aimGroupMove(path, row.groupId, evt.clientY);
	}

	/**
	 * 그 y 에서 놓을 그룹을 잡고 그 헤딩을 강조한다. 손잡이 드래그와 이름 끌기가 **같은 판정**을 쓴다 —
	 * 자기 그룹이거나 넣을 방법이 없는 그룹이면 대상이 아니다.
	 */
	private aimGroupMove(path: string, from: string | null, clientY: number): PlusGroupHeading | null {
		const target = this.headingAt(clientY);
		const next = target && target.groupId !== from && this.canDropInto(target) ? target : null;

		if (this.groupMove?.target !== next) {
			this.groupMove?.target.el.removeClass('is-drop-target');
			this.groupMove = next ? { path, from, target: next } : null;
			next?.el.addClass('is-drop-target');
		}

		return next;
	}

	/**
	 * 이름 링크를 잡고 끌기 시작했다(공통-1 "이름을 끌어 다른 그룹으로").
	 *
	 * **이름 칸은 포인터 드래그가 아니라 HTML5 드래그다.** 그 링크는 코어 `renderFileLink` 가 그리는데
	 * (1.15.0 app.js 오프셋 1962376) 코어가 `dragManager.handleDrag` 로 이미 `draggable` 을 켜 둔다
	 * (오프셋 1569763) — 잡고 움직이면 브라우저가 드래그를 시작하고 포인터 스트림은 `pointercancel` 로 끊긴다.
	 * 그 드래그를 받는 것은 코어 Bases 가 `.bases-view` 전체에 건 드롭 처리였다(오프셋 2227683 — 뷰 전체를
	 * `is-being-dragged-over` 로 칠하고, 놓으면 base 필터에서 유도한 값을 쓴다). 마스터가 본 "base 전체가 활성화된
	 * 것처럼 보이고 이동이 안 된다"가 그 그림이다(실브라우저 재현: 코어 칠 true · 우리 대상 없음 · 값 그대로).
	 *
	 * 그래서 우리 루트에서 **먼저** 받는다. 코어 드롭 처리는 `defaultPrevented` 면 물러난다(오프셋 1570724).
	 * 시작점이 이 표의 행 자신의 파일 링크일 때만 받는다 — 다른 칸의 링크는 다른 파일이다. 표 밖(노트 편집기
	 * 등)에 놓아 링크를 넣는 코어 동작은 우리 루트 밖이라 그대로 산다.
	 */
	private onNameDragStart(evt: DragEvent): void {
		this.endNameDrag();

		const row = this.ownLinkRowOf(evt.target);
		const path = row?.entry?.file?.path ?? null;
		// 그룹이 하나뿐이면 옮길 곳이 없다 — 코어 드래그를 그대로 둔다.
		if (!row || path === null || this.groupSlots().length < 2) return;

		this.nameDrag = { path, from: row.groupId };
		/*
		 * 끝은 **시작한 노드 자신**에서 받는다. 놓자마자 다시 그리면 그 링크가 표에서 떨어져 dragend 가 루트까지
		 * 오르지 않는다(실브라우저 실측: drop → 다시 그림 → 떨어진 노드에 dragend). 표 밖에 놓은 뒤 이 상태가 남으면
		 * 다음에 다른 곳에서 끌어 온 파일을 이 행으로 읽는다. 코어 dragManager 도 같은 자리에 단다
		 * (1.15.0 app.js 오프셋 1565672 `onDragStartGlobal`).
		 */
		evt.target?.addEventListener('dragend', () => this.endNameDrag(), { once: true });
	}

	/**
	 * 이 표에서 시작한 이름 끌기는 **표 위에서는 우리가 받는다** — 다른 그룹 위면 놓을 수 있고(`move`),
	 * 그 밖이면 놓을 수 없다(`none`). 이미 이 base 에 있는 행이라 코어의 "base 에 넣기"는 뜻이 없고,
	 * 그것이 뷰 전체를 칠하면 "여기 놓으면 된다"로 읽힌다(마스터가 헷갈린 그 신호).
	 * 전파는 끊지 않는다 — 코어 드래그 그림자가 창에 건 dragover 로 포인터를 따라온다.
	 */
	private onNameDragOver(evt: DragEvent): void {
		const drag = this.nameDrag;
		if (!drag) return;

		const target = this.aimGroupMove(drag.path, drag.from, evt.clientY);
		evt.preventDefault();
		if (evt.dataTransfer) evt.dataTransfer.dropEffect = target ? 'move' : 'none';
	}

	/** 표 밖으로 나가면 강조를 지운다. 표 안의 자식 경계를 넘을 때도 오므로 나간 곳을 본다. */
	private onNameDragLeave(evt: DragEvent): void {
		if (!this.nameDrag || isWithin(evt.relatedTarget, this.rootEl)) return;

		this.takeGroupMove();
	}

	private onNameDrop(evt: DragEvent): void {
		const drag = this.nameDrag;
		if (!drag) return;

		this.aimGroupMove(drag.path, drag.from, evt.clientY);
		const move = this.takeGroupMove();
		this.nameDrag = null;
		evt.preventDefault();
		// 놓기는 여기서 끝난다 — 임베드면 편집기가 이 놓기를 글 삽입으로 받지 않게 한다.
		evt.stopPropagation();

		if (move) void this.moveRowToGroup(move.path, move.target);
	}

	private endNameDrag(): void {
		this.nameDrag = null;
		this.takeGroupMove();
	}

	/**
	 * 드래그가 시작된 요소가 **그 행 자신의 파일 링크 칸** 안이면 그 행. 이름 열(`file.name`)과 파일 열(`file.file`)만
	 * 센다 — 다른 링크 칸은 다른 파일을 가리켜 그것을 이 행으로 읽으면 엉뚱한 노트를 옮긴다.
	 */
	private ownLinkRowOf(target: EventTarget | null): PlusRow | null {
		for (let el = target as HTMLElement | null; el && el !== this.rootEl; el = el.parentElement) {
			for (const row of this.rows) {
				const cell = row.cells.find((item) => item.el === el);
				if (!cell) continue;

				const own = cell.property === FILE_NAME_PROPERTY || cell.property === FILE_LINK_PROPERTY;

				return own && row.entry ? row : null;
			}
		}

		return null;
	}

	/** 지금 잡혀 있는 그룹 이동을 꺼내고 표시를 지운다. */
	private takeGroupMove(): { path: string; from: string | null; target: PlusGroupHeading } | null {
		const move = this.groupMove;
		if (!move) return null;

		move.target.el.removeClass('is-drop-target');
		this.groupMove = null;

		return move;
	}

	/** 그 y 를 품는 그룹의 헤딩. 헤딩부터 그 그룹의 마지막 행까지가 한 덩어리다. */
	private headingAt(clientY: number): PlusGroupHeading | null {
		for (const heading of this.headings) {
			// 풀에 남아 감춘 헤딩은 `groupId` 가 비어 있다 — `.hidden` 은 실물에서 늘 거짓이라 보지 않는다.
			if (heading.groupId === null) continue;

			const top = boxOf(heading.el)?.top;
			const bottom = boxOf(heading.endEl)?.bottom;
			if (typeof top !== 'number' || typeof bottom !== 'number') continue;

			if (clientY >= top && clientY <= bottom) return heading;
		}

		return null;
	}

	/**
	 * 이 그룹에 놓을 수 있는가 — 넣을 방법이 없으면(수식 그룹에 옵션을 안 정했을 때) 대상으로 잡지 않는다
	 * (눌러 놓고 아무 일도 안 일어나는 것보다 처음부터 막는다).
	 */
	private canDropInto(heading: PlusGroupHeading): boolean {
		const property = this.getGroupProperty();

		return canMoveToGroup(planGroupSeed(this.config, property, heading.groupId, this.homeOf(heading.groupId)), heading.groupId);
	}

	/**
	 * 항목을 그 그룹으로 옮긴다 — 속성 그룹이면 값을 쓰고, 대상이 폴더면 파일을 옮긴다.
	 * 확인 창은 없고 **간 자리를 안내로 알린다**(이 플러그인에는 확인 버튼이 없다).
	 */
	private async moveRowToGroup(path: string, heading: PlusGroupHeading): Promise<void> {
		const entry = (this.data?.data ?? []).find((item) => item.file?.path === path);
		const groupId = heading.groupId;
		if (!entry || groupId === null) return;

		const plan = planGroupSeed(this.config, this.getGroupProperty(), groupId, this.homeOf(groupId));
		if (!canMoveToGroup(plan, groupId)) return;

		try {
			const placed = await applyGroupPlacement(this.app, entry.file, plan, groupId, this.groupKeyOf(groupId));
			// 값이 빈 묶음은 이름 대신 화면의 그 묶음 이름(없음)으로 알린다. 아무것도 안 바뀌었으면 안내하지 않는다.
			const notice = placementNotice(placed, groupId || noValueLabel());
			if (notice !== null) new Notice(notice);
		} catch (error) {
			console.error('Bases Plus: moving the item into that group failed.', error);
		}

		this.onDataUpdated();
	}

	/**
	 * 그 그룹의 실제 키 값. 목록으로 묶은 그룹(태그 둘 이상 등)은 그룹 id 가 항목을 이은 글자라, 심을 항목은
	 * 이 값에서 하나씩 꺼낸다(`groupValueItems`). 헤딩은 계획에 있는 그룹에만 서므로 계획에서 찾으면 된다.
	 */
	private groupKeyOf(groupId: string | null): unknown {
		if (groupId === null) return null;

		return this.plan?.groups.find((group) => group.id === groupId)?.key ?? null;
	}

	/** 그 묶음 노트들이 사는 폴더(`groupHomes`). 그룹이 없거나 모르면 `null` 이다. */
	private homeOf(groupId: string | null): string | null {
		return groupId === null ? null : this.groupHomes.get(groupId) ?? null;
	}

	/**
	 * 그릴 때마다 그룹마다 `+` 를 쓸 수 있는지 다시 본다 — 요소는 풀에서 재사용되므로 만들 때 정한 상태가
	 * 그대로 남으면 안 된다(성2 의 요소 재사용 규칙과 같은 이유).
	 */
	protected syncGroupAdd(): void {
		const property = this.getGroupProperty();

		for (const heading of this.headings) {
			const plan = planGroupSeed(this.config, property, heading.groupId, this.homeOf(heading.groupId));
			this.setGroupAddEnabled(heading.addEl, plan.canPlace);
		}
	}

	/**
	 * 못 쓰는 `+` 는 **왜 못 쓰는지**를 툴팁으로 말한다(모습·말은 칸반 열 머리와 같은 `syncGroupAddEl`). 표의 헤딩은
	 * 노트가 있는 묶음에만 서므로 막히는 이유는 하나 — 수식 그룹에 그룹 대상 속성을 안 정한 것이다.
	 */
	private setGroupAddEnabled(addEl: HTMLElement, enabled: boolean): void {
		syncGroupAddEl(addEl, enabled ? null : t('Set a group target property to add items to this group.'));
	}

	/**
	 * 그 그룹에 항목을 하나 만든다(공통-4). 파일 만들기는 코어에 맡긴다 — `createFileForView` 가 base 의
	 * 필터에서 폴더·프론트매터를 유도하고 새 파일 위에 편집 창까지 띄운다(app.js 오프셋 2450455).
	 * 우리가 더하는 것은 **그룹에 맞추는 일**뿐이다: 값 심기와, 폴더 그룹이면 만든 뒤 옮기기.
	 */
	protected async addItem(groupId: string | null): Promise<void> {
		const plan = planGroupSeed(this.config, this.getGroupProperty(), groupId, this.homeOf(groupId));
		// 넣을 방법이 없으면 만들지 않는다 — 그 자리의 `+` 는 이미 비활성이다.
		if (!plan.canPlace) return;

		if (plan.folder !== null) this.folderMove.arm(plan.folder);

		try {
			await this.createFileForView(undefined, (frontmatter: Record<string, unknown>) =>
				seedGroupValue(this.app, frontmatter, plan, groupId, this.groupKeyOf(groupId))
			);
		} catch (error) {
			console.error('Bases Plus: creating the item failed.', error);
			this.folderMove.disarm();
		}
	}

	/**
	 * 무엇을 만들지 고른다(공통-6). 마크다운은 지금까지의 코어 경로 그대로이고, **캔버스만** 우리 경로다 —
	 * `createFileForView` 는 언제나 마크다운을 만든다(app.js 오프셋 2450455).
	 */
	private openAddMenu(evt: MouseEvent, heading: PlusGroupHeading): void {
		const plan = planGroupSeed(this.config, this.getGroupProperty(), heading.groupId, this.homeOf(heading.groupId));
		if (!plan.canPlace) return;

		const menu = new Menu();
		menu.addItem((item) =>
			item
				.setSection('action')
				.setTitle(t('New note'))
				.setIcon('lucide-file-text')
				.onClick(() => void this.addItem(heading.groupId))
		);
		/*
		 * 캔버스는 **언제나 고를 수 있다**(공통-6 · 마스터 확인 "캔버스를 누르면 동작하지 않는다. 기본 base 의
		 * '+ 추가' 처럼"). 전에는 속성으로만 그룹을 맞추는 자리에서 흐리게 막았는데, 안내 문구로 바뀐 항목을
		 * 눌러도 아무 일이 없어 고장으로 보였다. 코어 '+ 추가' 는 그룹을 모른 채 언제나 만들고 연다 —
		 * 캔버스도 그렇게 만들고, 그룹에 못 넣는 자리면 그 사실을 안내로 알린다(`addCanvasItem`).
		 */
		menu.addItem((item) =>
			item
				.setSection('action')
				.setTitle(t('New canvas'))
				// 코어가 캔버스에 쓰는 아이콘 그대로다(app.js 오프셋 3338700 `icon = "lucide-layout-dashboard"`).
				.setIcon('lucide-layout-dashboard')
				.onClick(() => void this.addCanvasItem(heading.groupId))
		);
		menu.showAtMouseEvent(evt);
	}

	/**
	 * 캔버스를 만든다(공통-6). 공개 API 만 쓴다 — 코어의 `fileManager.createNewFile` 은 d.ts 에 없다.
	 *
	 * **초기 내용은 빈 문자열이다.** 코어도 새 캔버스에 데이터를 안 넘기고(1.13.7 app.js 오프셋 3338514
	 * `createNewCanvasFile` → `createNewFile(folder, name, "canvas", data)` 의 `data` 가 늘 undefined),
	 * 캔버스 뷰가 빈 내용을 그대로 받는다(오프셋 3341210 `setViewData`: 내용이 없으면 JSON 파싱 대신
	 * 빈 캔버스 안내를 띄운다). `{"nodes":[],"edges":[]}` 로 채우면 코어가 안 만드는 모양을 우리가 짓는 것이다.
	 *
	 * 잃는 것 두 가지를 결과 문서에 적었다 — base 필터에서 폴더·값을 유도해 주는 코어 로직과,
	 * 새 파일 위에 편집 창을 띄워 주는 동작이다. 둘 다 `createFileForView` 안쪽이라 우리가 못 부른다.
	 *
	 * **새 탭으로 연다** — 캔버스는 새 파일 위 편집 창 대신 탭으로 연다. 코어 '+ 추가' 가 편집 창을
	 * 못 띄우는 자리(폰)에서 하는 열기 그대로다 — `getLeaf("tab").openFile(p, {active: true, eState: {rename:
	 * "all"}})`(1.15.0 app.js 오프셋 2209739). 전에는 `getLeaf()` 라 **지금 탭**이 캔버스로 바뀌어 base 가 사라졌다.
	 */
	private async addCanvasItem(groupId: string | null): Promise<void> {
		const plan = planGroupSeed(this.config, this.getGroupProperty(), groupId, this.homeOf(groupId));
		if (!plan.canPlace) return;

		try {
			// 폴더 그룹 최상위 묶음의 `/` 는 계획이 이미 빈 문자열로 맞춰 준다(groupSeed `normalizeFolder`).
			const folder = plan.folder ?? this.newFileFolder();
			await ensureFolder(this.app, folder);

			const file = await this.app.vault.create(await this.freeCanvasPath(folder), '');
			await this.app.workspace.getLeaf('tab').openFile(file, { active: true, eState: { rename: 'all' } });

			/*
			 * 그룹을 속성 값으로만 맞추는 자리면 캔버스는 그 그룹에 들어갈 수 없다 — JSON 파일이라 프론트매터가
			 * 없다. 만든 자리와 그 사실을 알린다(확인 창 대신 안내). 폴더로 맞추는 자리는 이미 그 그룹이다.
			 */
			if (plan.folder === null && groupId !== null && groupId !== '' && (plan.tags || plan.property !== null)) {
				// 볼트 최상위를 부르는 말은 그룹 `+` 안내와 같다(groupSeed `NewItemFolderMove`).
				const where = folder === '' ? t('the vault folder') : folder;

				new Notice(
					t('Created {{name}} in {{folder}}. Canvas files cannot carry properties, so it is not in this group.', {
						name: file.name,
						folder: where,
					})
				);
			}
		} catch (error) {
			console.error('Bases Plus: creating the canvas failed.', error);
		}
	}

	/**
	 * 새 캔버스를 둘 폴더 — 그룹이 자리를 정하지 않을 때 쓴다. 빈 문자열이 볼트 최상위다.
	 *
	 * **볼트 최상위 폴더의 경로는 `/` 다**(1.15.0 app.js 오프셋 1278616 `isRoot(){return this.path==="/"}`).
	 * 전에는 그 `/` 를 그대로 써서 폴더 만들기가 빈 이름으로 `createFolder` 를 불렀고, 코어가 "Folder already
	 * exists." 로 던져 **캔버스가 안 만들어졌다** — 새 파일 위치가 기본값(최상위)인 볼트에서 그룹이 폴더를 정하지
	 * 않는 자리(그룹 없음·"없음" 묶음)가 전부 그랬다(공통-6 "캔버스를 누르면 동작하지 않는다"). 하네스는
	 * 이 표면이 없어 오류를 삼키고 빈 문자열로 떨어져 통과했다.
	 *
	 * 두 번째 인자(새 파일 경로)의 확장자로 코어가 **캔버스 자리 규칙**을 고른다 — 캔버스 플러그인이 `canvas` 에
	 * 자기 "새 캔버스 위치" 설정을 등록해 둔다(오프셋 2973400 `registerFileParentCreator(rl, …)`). 코어의 새 캔버스
	 * 명령이 쓰는 자리와 같다. 인자는 d.ts 공개(`getNewFileParent(sourcePath, newFilePath?)`)다.
	 */
	private newFileFolder(): string {
		try {
			const parent = this.app.fileManager.getNewFileParent(
				this.app.workspace.getActiveFile()?.path ?? '',
				'Untitled.canvas'
			);

			return !parent || parent.isRoot() ? '' : parent.path;
		} catch (error) {
			console.error('Bases Plus: could not read the new file location.', error);
			return '';
		}
	}

	/** 비어 있는 캔버스 경로. 코어처럼 `Untitled` 로 시작해 숫자를 붙여 나간다(파일명이라 번역하지 않는다). */
	private async freeCanvasPath(folder: string): Promise<string> {
		const at = (name: string): string => (folder === '' ? `${name}.canvas` : `${folder}/${name}.canvas`);

		if (!this.app.vault.getAbstractFileByPath(at('Untitled'))) return at('Untitled');

		for (let i = 1; i < 1000; i++) {
			if (!this.app.vault.getAbstractFileByPath(at(`Untitled ${i}`))) return at(`Untitled ${i}`);
		}

		return at(`Untitled ${Date.now()}`);
	}

	/** 알약을 누른 순간 — 그 칸을 이번 제스처의 대상으로 꽂고 드래그를 시작한다. */
	private beginChipOrder(evt: PointerEvent, session: ChipOrderSession): void {
		if (this.chipDrag.active) return;

		this.chipOrder = session;
		this.chipDrag.start(String(session.from), session.pillEls[session.from], evt);
		// 슬롯이 하나뿐이면 드래그가 시작되지 않는다 — 대상만 꽂아 둔 채로 남기지 않는다.
		if (!this.chipDrag.active) this.releaseChipOrder();
	}

	onunload(): void {
		// 리스너는 registerDomEvent 로 걸어 뒀으므로 Component 가 알아서 푼다(관2·성5).
		this.rowDrag.cancel();
		this.groupDrag.cancel();
		this.chipDrag.cancel();
		this.columnDrag.cancel();
		this.endNameDrag();
		// 새 파일을 기다리던 감시가 남으면 뷰가 사라진 뒤에도 볼트 이벤트를 잡는다(관2).
		this.folderMove.disarm();
		this.rootEl.remove();
		this.rows.length = 0;
		this.headerCells.length = 0;
		this.resize = null;
	}

	onDataUpdated(): void {
		// 네이티브 뷰 3종이 모두 여기서 is-loading 을 뗀다. 빠뜨리면 로딩 표시가 남는다.
		this.containerEl.removeClass('is-loading');

		try {
			this.render();
			this.errorEl.hide();
		} catch (error) {
			// 여기서 막지 않으면 원인이 화면에 남지 않는다 — 탭에서는 컨트롤러가 이 예외로 멈춰 표가 통째로 비고
			// (오프셋 2502560 의 notifyView 는 try/catch 가 없다), 임베드에서는 코어가 코드블록 오류 토스트만 띄운다.
			console.error('Bases Plus: rendering the table failed.', error);
			this.showError();
		}
	}

	private render(): void {
		this.rendering = true;
		try {
			this.renderOnce();
		} finally {
			this.rendering = false;
		}
	}

	/**
	 * 지금 그리는 중인가 — 하위 클래스가 "이번 갱신에 세운 것" 과 "지난 갱신을 마친 상태" 중 무엇을 볼지 가른다.
	 * 폭 다시 재기는 그리기 안(내용 맞춤)과 밖(열 경계 누르고 떼기·폭 저장) 양쪽에서 불린다.
	 */
	protected isRendering(): boolean {
		return this.rendering;
	}

	private renderOnce(): void {
		const properties = this.getColumns();

		// 저장된 폭은 그릴 때마다 다시 읽는다 — 다른 창에서 같은 base 를 고쳤을 수 있다. 끄는 중에는 손대지 않는다.
		if (!this.resize) this.widths = readColumnWidths(this.config);

		const plan = this.buildPlan();
		this.plan = plan;
		this.groupHomes = homesOf(groupMemberLists(this.sourceGroups(), plan.order));
		this.page = plan.page;

		// 순서 모드는 표 전체를 같은 값만큼 민다 — 변수 하나로 잡아 축이 갈라지지 않게 한다(A3).
		// 여백 열은 행·그룹 중 **하나만 켜져도** 생긴다. 어느 손잡이를 그릴지는 아래 두 표식이 따로 정한다.
		this.rootEl.toggleClass('is-ordering', plan.ordering || plan.groupOrdering);
		this.rootEl.toggleClass('is-row-ordering', plan.ordering);
		this.rootEl.toggleClass('is-group-ordering', plan.groupOrdering);
		this.syncNotice(plan.notice);
		this.syncHeader(properties);
		// 단추가 서면 첫 열 머리 글자가 비켜 선다 — 열 폭을 재기 전에 정해야 그 여백까지 내용 폭에 든다.
		this.syncCollapseAll();
		this.syncGroups(plan, properties);
		/*
		 * 끄는 도중에 다시 그렸으면 슬롯을 다시 잡는다 — 요소 풀은 자리 기준이라 방금 그린 뒤에는
		 * 같은 요소가 다른 항목을 맡고 있을 수 있다. 캡처는 루트가 쥐고 있어 제스처 자체는 살아 있다.
		 */
		this.rowDrag.refresh();
		this.groupDrag.refresh();
		this.columnDrag.refresh();
		// 헤딩은 이 시점에 그룹 값을 갖는다 — `+` 를 쓸 수 있는지는 그 값으로만 정해진다.
		this.syncGroupAdd();
		// 폭을 안 정한 열은 내용에 맞춘다 — 행을 다 붙인 뒤라야 잰 값이 맞다. 끄는 중에는 건드리지 않는다.
		if (!this.resize) this.applyAutoWidths(properties);
		this.syncFooter(plan.pager);
		this.afterRender(plan, properties);
	}

	/**
	 * 계획을 다 붙인 뒤. 표는 여기서 할 일이 없고 **타임라인이 축·막대·오늘 틴트를 그린다** —
	 * 그때는 행 요소가 이미 제자리에 있어 좌표를 재도 맞다.
	 */
	protected afterRender(_plan: RowPlan, _properties: BasesPropertyId[]): void {}

	/**
	 * 행 하나를 붙인 직후. 타임라인이 **그 행의 연관 행을 바로 뒤에 끼워 넣는 자리**다 —
	 * 나중에 붙이면 부모와 떨어지고, `appendChild` 는 이미 붙은 요소를 맨 뒤로 옮기기 때문이다(F1).
	 */
	protected afterRowAppended(_row: PlusRow): void {}

	/** 계획 세우기 — 자르기·순서·페이지 계산은 전부 `rowPlan.ts` 가 한다. 여기서는 설정을 읽어 넘길 뿐이다. */
	protected buildPlan(): RowPlan {
		const entries = this.data?.data ?? [];
		const groups = this.sourceGroups();
		const limit = resolveRowLimit(this.config);
		const sort = this.readSort();
		const groupProperty = this.getGroupProperty();
		const sortProperty = sort.length > 0 ? sort[0].property : null;

		return buildRowPlan({
			entries,
			groups,
			limit,
			pageSize: resolvePageSize(this.config.get(PAGE_SIZE_KEY), this.host.getDefaultPageSize()),
			groupSize: resolvePageSize(this.config.get(GROUP_SIZE_KEY), this.host.getDefaultPageSize()),
			page: this.page,
			groupPages: this.groupPages,
			expandedGroups: this.expandedGroups,
			collapsedGroups: new Set(readStringList(this.config, COLLAPSED_GROUPS_KEY)),
			manualOrder: this.config.get(MANUAL_ORDER_ENABLED_KEY) === true,
			groupManualOrder: this.config.get(GROUP_ORDER_ENABLED_KEY) === true,
			sorted: sort.length > 0,
			rowOrder: readStringList(this.config, MANUAL_ORDER_KEY),
			groupOrder: readStringList(this.config, GROUP_ORDER_KEY),
			// 목록값 순서는 그 열이 **정렬 열일 때만** 행에 걸린다(F4).
			rowRank: this.valueRankFor(sortProperty),
			groupRank: this.groupRankFor(groupProperty),
			rankDescending: sort.length > 0 && sort[0].direction === 'DESC',
			groupDescending: this.getGroupDirection() === 'DESC',
		});
	}

	/**
	 * 그룹 기준이 걸려 있을 때만 그룹을 넘긴다. 그룹 기준이 없어도 컨트롤러는 키 없는 그룹 하나를 주므로
	 * (d.ts — "If there is no groupBy configured, returns a single group with an empty key")
	 * **키가 하나라도 있는지**로 가른다.
	 */
	private sourceGroups(): SourceGroup[] {
		const grouped = this.data?.groupedData ?? [];
		if (!grouped.some((group) => group.key != null)) return [];

		return grouped.map((group) => ({
			key: group.key ?? null,
			hasKey: hasGroupKey(group),
			entries: group.entries,
		}));
	}

	/** 정렬 설정. `getSort()` 는 d.ts 공개지만 런타임이 낮으면 없을 수 있어 능력으로 확인한다. */
	private readSort(): BasesSortConfig[] {
		try {
			const config = this.config as unknown as { getSort?: () => BasesSortConfig[] };
			const sort = typeof config.getSort === 'function' ? config.getSort() : null;

			return Array.isArray(sort) ? sort : [];
		} catch (error) {
			console.error('Bases Plus: could not read the sort config.', error);
			return [];
		}
	}

	/** 목록값 순서를 행 순위로 바꾼다. 그 열이 목록 타입이 아니거나 순서를 안 정했으면 null 이라 아무 일도 없다. */
	private valueRankFor(property: BasesPropertyId | null) {
		if (!isListProperty(this.app, property)) return null;

		const order = readValueOrder(this.config, property);
		if (order.length === 0) return null;

		const rank = new Map<string, number>();
		order.forEach((value, index) => {
			if (!rank.has(value)) rank.set(value, index);
		});

		return (entry: BasesEntry) => {
			const text = readEditableValue(entry, property);

			return { rank: rank.get(text) ?? null, text };
		};
	}

	private groupRankFor(property: BasesPropertyId | null) {
		if (!isListProperty(this.app, property)) return null;

		const order = readValueOrder(this.config, property);
		if (order.length === 0) return null;

		const rank = new Map<string, number>();
		order.forEach((value, index) => {
			if (!rank.has(value)) rank.set(value, index);
		});

		return (id: string) => rank.get(id) ?? null;
	}

	protected showError(): void {
		showViewError(this.errorEl);
	}

	/** 열은 컨트롤러가 준 표시 속성 순서 그대로다 — 네이티브 표도 같은 값을 쓴다(속성 툴바 메뉴 소유). */
	protected getColumns(): BasesPropertyId[] {
		const properties = this.data?.properties ?? [];

		return properties.length > 0 ? properties : [FILE_NAME_PROPERTY];
	}

	/** 뷰 옵션(툴바)에 저장된 열기 방식. 우리 뷰는 설정 탭 전역값이 아니라 이 값을 쓴다(D21). */
	protected getOpenMode(): OpenMode {
		return resolveOpenMode(this.config.get(OPEN_MODE_KEY));
	}

	/**
	 * 기능이 조건 때문에 지금 동작하지 않을 때만 나오는 한 줄(A4). 오류가 아니라 상태 설명이라
	 * `--text-error` 를 쓰지 않는다 — 사용자가 뭘 잘못한 것이 아니다.
	 */
	private syncNotice(notice: string | null): void {
		syncNoticeEl(this.noticeEl, notice);
	}

	private syncHeader(properties: BasesPropertyId[]): void {
		while (this.headerCells.length < properties.length) {
			this.headerCells.push(this.createHeaderCell());
		}

		for (let i = 0; i < this.headerCells.length; i++) {
			const header = this.headerCells[i];
			const property = properties[i] ?? null;

			// 속성을 숨기면 열이 줄어든다. 요소는 재사용을 위해 남기고 감추기만 한다(성2).
			if (!property) {
				header.el.hide();
				continue;
			}

			header.el.show();
			header.el.setAttr('data-property', property);
			// 사용자가 base 에서 이름을 바꿨으면 그 이름이 나온다.
			header.nameEl.setText(this.config.getDisplayName(property));
			// setIcon 은 같은 아이콘이면 아무것도 안 하고 다르면 갈아 끼운다 — 다시 그려도 svg 가 쌓이지 않는다.
			setIcon(header.iconEl, propertyTypeIcon(this.app, property));
			applyWidth(header.el, this.widths.get(property));
		}
	}

	/**
	 * 그룹 헤딩·행·그룹 푸터를 계획 순서대로 세운다. 요소는 풀에서 재사용하고 남는 것은 감춘다 — 갱신마다
	 * 컨테이너를 비우고 다시 만드는 구현은 공식 성능 요구(성1·성2 — 수천 항목 감당·DOM 재사용) 위반이다.
	 * 세우기는 `placeRowEl` 이 한다 — 이미 제자리인 요소는 옮기지 않는다(1.2 요구 11).
	 *
	 * **접힌 그룹의 행도 DOM 에서 지우지 않고 감춘다** — 요소 풀 재사용 구조를 깨지 않기 위해서다(D2).
	 */
	private syncGroups(plan: RowPlan, properties: BasesPropertyId[]): void {
		const propertyTypes = properties.map((property) => registeredPropertyType(this.app, property));
		let rowIndex = 0;
		let headingIndex = 0;
		let footerIndex = 0;

		this.placedLast = null;
		this.placedLastRow = null;

		for (const group of plan.groups) {
			// 이 그룹이 실제로 차지한 마지막 요소 — 그룹 드래그의 슬롯 아래 끝이다(액션 4).
			let heading: PlusGroupHeading | null = null;

			if (group.id !== null) {
				heading = this.getHeading(headingIndex);
				// `:first-child` 로 대신하면 안 된다 — 풀에서 남아 감춰진 헤딩·행이 앞쪽에 있을 수 있다.
				heading.el.toggleClass('is-first-group', headingIndex === 0);
				headingIndex++;
				this.renderGroupHeading(heading, group);
				this.placeRowEl(heading.el);
				// 접힌 그룹은 행이 감춰져 있어 헤딩 자신이 끝이다.
				heading.endEl = heading.el;
			}

			for (const entry of group.entries) {
				const row = this.getRow(rowIndex++);

				row.entry = entry;
				row.groupId = group.id;
				if (group.collapsed) row.el.hide();
				else row.el.show();
				this.syncCells(row, entry, properties, propertyTypes);
				this.placeRowEl(row.el);
				this.afterRowAppended(row);
				/*
				 * 그룹의 끝은 **그 시점까지 세운 마지막 행**이다. 하위 클래스가 이 행 뒤에 행을 더
				 * 세울 수 있어서다 — 타임라인이 연관 행을 그렇게 끼운다(`afterRowAppended`). 부모 행으로
				 * 잡으면 그 아래 연관 행이 그룹 밖으로 남아, 거기 놓았을 때 그룹 이동이 안 되고
				 * "마지막 그룹 뒤" 표시자도 연관 행 위에 선다. **행만** 센다 — 행 뒤에 행 아닌 것이 서도 그것을
				 * 집지 않는다. 상자의 마지막 자식으로 잡으면 안 된다 — 아직 안 세운 요소와 풀에 남은 요소가 뒤쪽에 산다.
				 */
				if (heading && !group.collapsed) heading.endEl = this.placedLastRow ?? row.el;
			}

			if (group.truncated || group.pager) {
				const footer = this.getGroupFooter(footerIndex++);
				this.renderGroupFooter(footer, group);
				this.placeRowEl(footer.el);
				if (heading && !group.collapsed) heading.endEl = footer.el;
			}
		}

		for (let i = rowIndex; i < this.rows.length; i++) {
			this.rows[i].entry = null;
			this.rows[i].groupId = null;
			this.rows[i].el.hide();
		}

		for (let i = headingIndex; i < this.headings.length; i++) {
			this.headings[i].groupId = null;
			this.headings[i].el.hide();
		}

		for (let i = footerIndex; i < this.groupFooters.length; i++) {
			this.groupFooters[i].groupId = null;
			this.groupFooters[i].el.hide();
		}
	}

	/**
	 * 행 상자에 요소 하나를 계획 순서대로 세운다 — 앞서 세운 것 바로 뒤다. **이미 제자리면 옮기지 않는다.**
	 *
	 * 1.1 까지는 갱신마다 모든 요소를 `appendChild` 로 다시 붙여 순서를 잡았다. 붙어 있는 노드를 다시 붙이는 것은
	 * 뽑았다 꽂는 것이라, 그 안에 포커스가 있으면 브라우저가 blur 를 낸다(크로미움 149 실측 — 그 blur 가
	 * `syncGroups` 의 행 appendChild 에서 나는 것을 스택으로 확인했다). 그래서 칸에 치는 도중 그 노트가 다른 곳에서
	 * 바뀌어 다시 그리면 편집기가 치던 값으로 확정되며 닫혔다(1.2 요구 11). 규칙은 달력과 같은 `placeAfter` 다.
	 *
	 * 포커스가 든 요소가 제자리가 아니면 **그 요소 대신 사이에 낀 것들을 뒤로 보낸다** — 아직 세우지 않은 요소이거나
	 * 풀에 남은 요소라, 뒤에서 제자리를 찾거나 감춘 채 남는다. 세운 것들은 늘 표시자 바로 뒤부터 이어져 있어
	 * 포커스가 든 요소는 언제나 그 뒤쪽에 있다.
	 */
	protected placeRowEl(el: HTMLElement): void {
		const prev = this.placedLast ?? this.dropIndicatorEl;

		if (prev.nextSibling !== el && holdsFocus(el)) moveBetweenToEnd(this.rowsEl, prev, el);
		placeAfter(this.rowsEl, el, prev);
		this.placedLast = el;
		if (el.hasClass('bases-plus-row')) this.placedLastRow = el;
	}

	private getRow(index: number): PlusRow {
		while (this.rows.length <= index) this.rows.push(this.createRow());

		return this.rows[index];
	}

	private getHeading(index: number): PlusGroupHeading {
		while (this.headings.length <= index) this.headings.push(this.createHeading());

		this.headings[index].el.show();

		return this.headings[index];
	}

	private getGroupFooter(index: number): PlusGroupFooter {
		while (this.groupFooters.length <= index) this.groupFooters.push(this.createGroupFooter());

		this.groupFooters[index].el.show();

		return this.groupFooters[index];
	}

	/** 네이티브와 같은 "속성명 값" 형태에 접기 화살표·개수·손잡이가 앞뒤로 붙는다(D1). */
	private renderGroupHeading(heading: PlusGroupHeading, group: PlanGroup): void {
		const propertyName = this.getGroupPropertyName();

		heading.groupId = group.id;

		if (propertyName === null) {
			heading.propertyEl.hide();
		} else {
			heading.propertyEl.show();
			heading.propertyEl.setText(propertyName);
		}

		heading.valueEl.empty();

		// 그룹 기준 값이 비어 있는 묶음 — 네이티브도 이 자리에 "없음" 문구를 넣는다.
		if (!group.key || !group.hasKey) heading.valueEl.setText(noValueLabel());
		else group.key.renderTo(heading.valueEl, this.app.renderContext);

		heading.countEl.setText(String(group.total));
		heading.el.addClass('is-collapsible');
		heading.el.toggleClass('is-collapsed', group.collapsed);
		heading.el.setAttr('aria-expanded', group.collapsed ? 'false' : 'true');
	}

	/** `Show all (N)`(F9)과 그룹 페이저(F10)는 같은 자리를 쓴다 — 한 번에 하나만 보인다. */
	private renderGroupFooter(footer: PlusGroupFooter, group: PlanGroup): void {
		footer.groupId = group.id;
		// 접힌 그룹은 페이저·펼치기 버튼도 함께 감춘다(D4).
		if (group.collapsed) footer.el.hide();

		if (group.truncated) {
			footer.el.removeClass('is-paged');
			footer.moreEl.show();
			// 괄호 안은 **그 그룹의 전체 행 수**다. 네이티브 `buttonShowAllCount` 를 빌린 우리 컨트롤 이름이라 영어다.
			footer.moreEl.setText(t('Show all ({{count}})', { count: group.total }));
			footer.pager.update(null);
			return;
		}

		footer.el.addClass('is-paged');
		footer.moreEl.hide();
		footer.pager.update(group.pager);
	}

	/**
	 * 그룹 기준 속성의 표시 이름. `BasesViewConfig.groupBy` 는 d.ts 공개 멤버가 아니라 캐스팅으로 읽는다 —
	 * **읽기 전용 1지점**이고(D1 채택), 못 읽으면 속성명을 생략할 뿐 값은 그대로 그려진다.
	 * 이름을 얻은 뒤 `getDisplayName()` 은 공개 API 다.
	 */
	private getGroupPropertyName(): string | null {
		const property = this.getGroupProperty();

		return property === null ? null : this.config.getDisplayName(property);
	}

	protected getGroupProperty(): BasesPropertyId | null {
		const property = this.readGroupBy()?.property;

		return typeof property === 'string' ? (property as BasesPropertyId) : null;
	}

	/** 툴바 `Group by` 의 오름·내림. 못 읽으면 오름차순으로 본다(네이티브 기본값과 같다). */
	private getGroupDirection(): string | null {
		const direction = this.readGroupBy()?.direction;

		return typeof direction === 'string' ? direction : null;
	}

	/**
	 * `BasesViewConfig.groupBy` 는 d.ts 공개 멤버가 아니라 캐스팅으로 읽는다 — **읽기 전용 1지점**이다(D1 채택).
	 * 속성과 방향 둘 다 같은 객체에서 나오므로 접근 지점이 늘지 않는다.
	 */
	private readGroupBy(): { property?: unknown; direction?: unknown } | undefined {
		return (this.config as unknown as { groupBy?: { property?: unknown; direction?: unknown } })?.groupBy;
	}

	protected syncCells(
		row: PlusRow,
		entry: BasesEntry,
		properties: BasesPropertyId[],
		propertyTypes: (string | null)[]
	): void {
		if (row.cells.length < properties.length) {
			while (row.cells.length < properties.length) row.cells.push(this.createCell(row));
			// 손잡이는 늘 셀들 뒤에 있어야 한다 — 앞에 두면 본문 첫 열만 `:first-child` 두 배 규칙을 잃는다(C2 함정).
			row.el.appendChild(row.handleEl);
		}

		for (let i = 0; i < row.cells.length; i++) {
			const cell = row.cells[i];
			const property = properties[i] ?? null;

			/*
			 * 편집 중인 칸은 건드리지 않는다 — 타이핑 도중 갱신이 오면 입력칸이 사라진다.
			 * 다만 **그 칸이 맡은 대상이 그대로일 때만** 이다(타임라인-2). 행 요소는 자리 기준 풀이라
			 * 순서가 바뀌면 같은 요소가 다른 파일을 맡는데, 그때까지 건너뛰면 그 칸만 이전 파일의 알약을
			 * 계속 보여 준다 — 값이 다른 행으로 옮겨간 것처럼 보이던 결함이다.
			 */
			if (this.editing === cell) {
				if (cell.editKey === editKeyOf(entry, property)) continue;

				this.endEdit(cell);
			}

			cell.property = property;

			if (!property) {
				cell.el.hide();
				continue;
			}

			cell.el.show();
			cell.el.setAttr('data-property', property);
			// 정렬은 **등록된 속성 타입**이 잡는다 — 그래야 값이 빈 숫자 칸도 우측에 선다(E5).
			cell.el.setAttr('data-property-type', propertyTypes[i]);
			cell.valueEl.empty();
			cell.valueType = this.renderCell(cell, entry, property);
			cell.el.setAttr('data-value-type', cell.valueType);
			cell.el.toggleClass('is-editable', isEditableProperty(property) && isEditableValueType(cell.valueType));
			// 글자를 치는 칸에만 텍스트 커서를 준다 — 체크박스·날짜는 누르거나 고르는 칸이다.
			cell.el.toggleClass('is-typing', isTypingProperty(this.app, property, cell.valueType));
			applyWidth(cell.el, this.widths.get(property));
		}
	}

	/**
	 * 알약 칸 입력의 후보(표-2 · 1.2 요구 8). 이벤트 구독은 이 뷰 수명에 묶인다 — 뷰가 닫히면 풀린다(관2).
	 * 코어 표처럼 칸의 위젯마다 다르다(`vaultValues.ts` 머리 주석). 위젯 판정은 열 아이콘·정렬이 이미 쓰는 그 자리다.
	 * - 태그 칸 — 볼트 태그**만**(본문 인라인 태그·상위 태그 포함). 이 base 노트도 볼트 노트라 이미 들어 있고,
	 *   원문을 따로 섞으면 태그 규칙을 거치지 않은 값(`#bar`, `a.b`)이 끼어 코어에 없는 후보가 뜬다(재검토 R1)
	 * - 목록 칸 — 이 base 안에서 그 속성이 쓴 값 + 볼트 노트들이 쓴 값. 둘 다 알약과 같은 **원문**에서 모은다 —
	 *   값 객체로 모으면 `#` 붙은 글자가 후보가 되고 고르면 그대로 저장된다(발견 1)
	 */
	private suggestionsOf(property: BasesPropertyId): string[] {
		if (!this.vaultValues) this.vaultValues = new VaultValueIndex(this.app, (ref) => this.registerEvent(ref));
		if (registeredPropertyType(this.app, property) === 'tags') return this.vaultValues.tags();

		return mergeValueCandidates(
			collectValues(this.data?.data ?? [], property, [], (item) => readChipItems(this.app, item, property)),
			this.vaultValues.values(parsePropertyId(property).name)
		);
	}

	/** @returns 그린 값의 타입 이름. 셀이 비면 null 이라 정렬용 속성이 붙지 않는다. */
	private renderCell(cell: PlusCell, entry: BasesEntry, property: BasesPropertyId): string | null {
		// file.file 의 renderTo 가 네이티브 파일 링크(hover 미리보기·우클릭 메뉴 포함)를 공개 API 만으로 낸다.
		const source = property === FILE_NAME_PROPERTY ? FILE_LINK_PROPERTY : property;

		cell.liveEl = null;

		if (source === property) {
			const valueType = valueTypeOf(entry, property);

			// 목록·태그는 값이 있든 없든 **표시 상태부터** 알약이다 — 편집 모드가 따로 없다(7차 1번).
			if (isChipProperty(this.app, property, valueType)) {
				// 알약 칸의 입력칸도 살아 있는 편집기다 — 대상이 바뀌어 편집을 끊을 때 이 요소를 blur 한다.
				cell.liveEl = renderChipCell({
					app: this.app,
					file: entry.file,
					property,
					entry,
					el: cell.valueEl,
					current: readEditableValue(entry, property),
					// 입력칸에 포커스가 있는 동안에는 이 칸을 다시 그리지 않는다 — 치던 글자가 사라지지 않게.
					onFocusChange: (focused) => this.setEditing(cell, focused, entry, property),
					beginOrder: (evt, session) => this.beginChipOrder(evt, session),
					// 후보는 `suggestionsOf` — 표-2 · 1.2 요구 8. 칸반·달력의 값 메뉴는 넓히지 않는다(팀 결정 10).
					suggestValues: () => this.suggestionsOf(property),
				});

				return 'list';
			}

			// 날짜도 표시 상태부터 살아 있는 입력이다(표-1) — 잠긴 입력의 반투명(코어 opacity 0.5)이 없어지고
			// 네이티브 표처럼 그 자리에서 바로 고친다. 형식이 안 맞는 값은 아래 값 렌더로 떨어진다.
			const current = readEditableValue(entry, property);
			const kind = dateCellKind(this.app, property, valueType, current);

			if (kind !== null) {
				cell.liveEl = renderDateCell({
					app: this.app,
					file: entry.file,
					property,
					kind,
					el: cell.valueEl,
					current,
					onFocusChange: (focused) => this.setEditing(cell, focused, entry, property),
				});

				if (cell.liveEl) return valueType;
				cell.valueEl.empty();
			}
		}

		const type = renderValue(this.app, entry, source, cell.valueEl);

		if (type === null && source === FILE_LINK_PROPERTY) cell.valueEl.setText(entry.file.basename);

		return type;
	}

	/**
	 * 표시 상태에서 살아 있는 편집기(알약·날짜)가 포커스를 얻고 잃을 때. 포커스가 있는 동안에는 그 칸을
	 * 다시 그리지 않는다 — 치던 글자·열어 둔 달력이 사라지지 않게 한다.
	 */
	private setEditing(cell: PlusCell, focused: boolean, entry: BasesEntry, property: BasesPropertyId): void {
		if (focused) {
			this.editing = cell;
			this.markEditing(cell, entry, property, () => cell.liveEl?.blur());
			return;
		}

		if (this.editing !== cell) return;

		this.editing = null;
		cell.stopEdit = null;
		cell.editKey = null;
	}

	/** 편집이 시작될 때 그 칸에 대상과 끝내는 통로를 들려 둔다. */
	private markEditing(cell: PlusCell, entry: BasesEntry, property: BasesPropertyId, stop: () => void): void {
		cell.stopEdit = stop;
		cell.editKey = editKeyOf(entry, property);
	}

	/**
	 * 편집을 끝낸다 — 저장하고 닫는다. **다시 그리는 도중에** 불리므로 여기서 또 그리지 않는다
	 * (닫힌 뒤 이어지는 그 렌더가 이 칸을 새 대상으로 그린다).
	 */
	private endEdit(cell: PlusCell): void {
		const stop = cell.stopEdit;

		cell.stopEdit = null;
		cell.editKey = null;
		if (stop) stop();

		if (this.editing === cell) this.editing = null;
		cell.el.removeClass('is-editing');
	}

	private createHeaderCell(): PlusHeaderCell {
		const el = this.headCellsEl.createDiv({ cls: 'bases-plus-th' });
		const labelEl = el.createDiv({ cls: 'bases-plus-th-label' });
		// 네이티브 헤더 라벨도 아이콘·이름 두 조각이다(app.js 헤더 셀 생성 — `bases-table-header-icon`/`-name`).
		const iconEl = labelEl.createDiv({ cls: 'bases-plus-th-icon' });
		const nameEl = labelEl.createDiv({ cls: 'bases-plus-th-name' });
		const resizerEl = el.createDiv({ cls: 'bases-plus-th-resizer' });
		const header: PlusHeaderCell = { el, labelEl, iconEl, nameEl, resizerEl };

		// 포인터 캡처를 잡으면 이후 이동·놓기 이벤트가 손잡이로 직접 온다 — 창(document)에 리스너를 붙일 일이 없고
		// 팝아웃 창에서도 그대로 동작한다. 마우스·터치·펜이 같은 경로다.
		this.registerDomEvent(resizerEl, 'pointerdown', (evt) => this.onResizeStart(header, evt));
		this.registerDomEvent(resizerEl, 'pointermove', (evt) => this.onResizeMove(evt));
		this.registerDomEvent(resizerEl, 'pointerup', (evt) => this.onResizeEnd(evt));
		this.registerDomEvent(resizerEl, 'pointercancel', (evt) => this.onResizeEnd(evt));
			// 경계 더블클릭 = 그 열 폭 되돌리기. 네이티브도 같은 자리에 같은 동작을 건다
		// (1.13.4 app.js 오프셋 3112287 `onTableHeaderResizerDblclick` → `resetColumnSize`).
		this.registerDomEvent(resizerEl, 'dblclick', (evt) => this.onResizerDoubleClick(header, evt));
		/*
		 * 헤더를 끌면 열 차례가 바뀐다(표-5). **경계 손잡이는 폭 조절이라 뺀다** — 같은 자리에서 두 제스처가
		 * 겹치면 폭을 줄이려다 열이 옮겨진다. 이동·놓기는 다른 드래그와 같이 루트가 받는다.
		 */
		this.registerDomEvent(el, 'pointerdown', (evt) => {
			if (isInside(evt.target, RESIZER_SELECTOR)) return;

			const property = el.getAttr('data-property');
			if (property) this.columnDrag.start(property, labelEl, evt);
		});
		// 목록 타입 열에만 메뉴가 뜬다. 다른 열은 항목이 없어 메뉴 자체를 만들지 않는다(F2).
		this.registerDomEvent(el, 'contextmenu', (evt) => this.onHeaderContextMenu(header, evt));

		return header;
	}

	protected createRow(): PlusRow {
		const el = this.rowsEl.createDiv({ cls: 'bases-plus-row' });
		// 셀 상자는 하위 클래스가 갈아 끼운다 — 타임라인은 `sticky` 왼쪽 판을 한 겹 씌운다(A2).
		const cellsEl = this.createRowCellsEl(el);
		const handleEl = this.createOrderHandle(el, 'Reorder row');
		const row: PlusRow = { el, cellsEl, cells: [], entry: null, handleEl, groupId: null };

		// 리스너는 행 요소를 만들 때 한 번만 건다. 갱신마다 걸면 등록이 누적된다.
		this.registerDomEvent(el, 'contextmenu', (evt) => {
			// 파일 링크 위 우클릭은 코어가 링크 메뉴를 띄우며 preventDefault 를 건다 — 그 위에 겹쳐 열지 않는다.
			if (evt.defaultPrevented || !row.entry) return;

			evt.preventDefault();
			const menu = new Menu();
			addOpenItem(menu, this.app, row.entry.file, this.getOpenMode());
			menu.showAtMouseEvent(evt);
		});

		this.bindOrderHandle(
			handleEl,
			this.rowDrag,
			() => row.entry?.file?.path ?? null,
			(path) => focusHandle(this.rows.find((item) => item.entry?.file?.path === path)?.handleEl)
		);

		return row;
	}

	/** 표에서는 셀이 행 요소의 직속 자식이다 — 감싸는 상자가 없어야 `:first-child` 규칙이 첫 열을 잡는다. */
	protected createRowCellsEl(rowEl: HTMLElement): HTMLElement {
		return rowEl;
	}

	protected createHeading(): PlusGroupHeading {
		// 네이티브 헤딩도 속성명·값 두 조각이다(app.js `createGroupHeadingEl`). 앞뒤로 자식만 늘어난다.
		const el = this.rowsEl.createDiv({ cls: 'bases-plus-group-heading' });
		const toggleEl = el.createDiv({ cls: 'bases-plus-group-toggle' });
		// 코어가 파일탐색기·검색결과·속성 헤딩·접은 문단에 전부 쓰는 그 하나다.
		setIcon(toggleEl, 'right-triangle');

		/*
		 * 그 그룹에 항목을 더하는 `+`(공통-4). 타임라인에 있던 것을 여기로 **올렸다** — 표·타임라인이
		 * 같은 헤딩을 쓰므로 한 곳에만 있으면 된다. 타임라인은 이 요소를 자기 오른쪽 상자로 옮겨 붙인다.
		 */
		const addEl = el.createDiv({ cls: 'bases-plus-group-add clickable-icon' });
		setIcon(addEl, 'lucide-plus');
		addEl.setAttr('role', 'button');

		const heading: PlusGroupHeading = {
			el,
			toggleEl,
			propertyEl: el.createDiv({ cls: 'bases-plus-group-property' }),
			valueEl: el.createDiv({ cls: 'bases-plus-group-value' }),
			countEl: el.createDiv({ cls: 'bases-plus-group-count' }),
			// 손잡이는 행과 같은 순서로 **맨 뒤에** 만든다(C2 함정).
			handleEl: this.createOrderHandle(el, 'Reorder group'),
			groupId: null,
			addEl,
			// 행을 붙이면서 갱신된다. 그전까지는 헤딩 자신이 그룹의 끝이다.
			endEl: el,
		};

		el.setAttr('role', 'button');
		el.setAttr('tabindex', '0');

		this.registerDomEvent(el, 'click', (evt) => {
			// 손잡이 위 클릭은 드래그 시작이지 접기가 아니다(D2).
			if (isInside(evt.target, HANDLE_SELECTOR)) return;

			this.toggleGroup(heading.groupId);
		});
		this.registerDomEvent(el, 'keydown', (evt) => {
			if (evt.key !== 'Enter' && evt.key !== ' ') return;

			evt.preventDefault();
			this.toggleGroup(heading.groupId);
		});
		this.bindOrderHandle(
			heading.handleEl,
			this.groupDrag,
			() => heading.groupId,
			(id) => focusHandle(this.headings.find((item) => item.groupId === id)?.handleEl)
		);
		this.setGroupAddEnabled(addEl, true);
		this.registerDomEvent(addEl, 'click', (evt) => {
			evt.preventDefault();
			// 헤딩 클릭은 접기라 여기서 끊는다.
			evt.stopPropagation();
			this.openAddMenu(evt, heading);
		});

		return heading;
	}

	private createGroupFooter(): PlusGroupFooter {
		const el = this.rowsEl.createDiv({ cls: 'bases-plus-group-footer' });
		const footer: PlusGroupFooter = {
			el,
			moreEl: el.createEl('button', { cls: 'bases-plus-group-more', attr: { type: 'button' } }),
			pager: createPager(
				el,
				{
					register: (target, type, handler) => this.registerDomEvent(target, type, handler),
					onGo: (page) => {
						if (footer.groupId !== null) this.groupPages.set(footer.groupId, page);
						this.onDataUpdated();
					},
				},
				'bases-plus-group-pager'
			),
			groupId: null,
		};

		this.registerDomEvent(footer.moreEl, 'click', () => {
			if (footer.groupId === null) return;

			// 펼침은 저장하지 않는다 — 이번에 더 보려는 것이지 설정을 바꾸는 것이 아니다(D3).
			this.expandedGroups.add(footer.groupId);
			this.onDataUpdated();
		});

		return footer;
	}

	/** 손잡이는 절대 배치라 DOM 어디에 있든 같은 자리에 그려진다 — 그래서 내용 뒤에 붙일 수 있다(C2). */
	private createOrderHandle(parentEl: HTMLElement, label: string): HTMLElement {
		const el = parentEl.createDiv({ cls: 'bases-plus-order-handle' });
		// 코어가 마크다운 표의 행 드래그에 쓰는 바로 그 글리프다(app.js 오프셋 2032173 에서 이름을 조립한다).
		setIcon(el, 'lucide-grip-vertical');
		el.setAttr('role', 'button');
		el.setAttr('tabindex', '0');
		el.setAttr('aria-label', label);

		return el;
	}

	/**
	 * @param refocus 옮긴 뒤 그 항목의 손잡이를 다시 찾아 포커스를 준다. 키보드 이동은 `commit` 이
	 *   곧바로 다시 그리는데, 요소 풀은 **자리 기준**이라 같은 요소가 다른 행을 맡게 된다 —
	 *   그대로 두면 포커스가 풀리거나 다음 화살표가 엉뚱한 행을 옮긴다(마스터 15번 "됐다 풀리는 느낌").
	 */
	private bindOrderHandle(
		el: HTMLElement,
		drag: OrderDrag,
		idOf: () => string | null,
		refocus: (id: string) => void
	): void {
		// 시작만 손잡이가 받는다 — 이동·놓기·취소는 루트가 받는다(생성자 주석 · 표-9).
		this.registerDomEvent(el, 'pointerdown', (evt) => {
			const id = idOf();
			if (id !== null) drag.start(id, el, evt);
		});
		// 손잡이에 포커스를 두고 화살표 키로도 옮긴다. 포커스는 손잡이에 남는다(C3).
		this.registerDomEvent(el, 'keydown', (evt) => {
			const delta = evt.key === 'ArrowUp' ? -1 : evt.key === 'ArrowDown' ? 1 : 0;
			const id = idOf();
			if (delta === 0 || id === null) return;

			evt.preventDefault();
			if (drag.nudge(id, delta)) refocus(id);
		});
		// 손잡이 클릭이 행 열기·그룹 접기로 새지 않게 한다.
		this.registerDomEvent(el, 'click', (evt) => evt.stopPropagation());
	}

	/** 드래그는 **자기 그룹·자기 페이지 안에서만** 이다 — 밖으로는 드롭 표시자가 서지 않는다(C4). */
	private rowSlots(path: string): OrderSlot[] {
		const owner = this.rows.find((row) => row.entry?.file?.path === path);
		if (!owner) return [];

		return this.rows
			.filter((row) => row.entry !== null && row.groupId === owner.groupId)
			.map((row) => ({ el: row.el, id: row.entry?.file?.path ?? '' }));
	}

	/**
	 * 지금 보이는 열 헤더들 — 감춰 둔 풀 요소는 뺀다. id 는 속성 id 라 `setOrder` 에 그대로 나간다.
	 *
	 * 보이는지는 `.hidden` 이 아니라 **열 목록**이 정한다(`syncHeader` 가 앞에서부터 그 수만큼 보인다). 실물 `hide()` 는
	 * `display` 만 바꿔 `.hidden` 이 늘 거짓이고(1.15.0 enhance.js), 풀에 남은 헤더는 옛 `data-property` 를 그대로 든다 —
	 * 그것을 세면 열을 숨긴 뒤 다른 열을 끌 때 **숨긴 열이 차례에 다시 섞여 되살아난다**(실브라우저 실측).
	 */
	private columnSlots(): OrderSlot[] {
		return this.headerCells
			.slice(0, this.getColumns().length)
			.map((header) => ({ el: header.el, id: header.el.getAttr('data-property') ?? '' }))
			.filter((slot) => slot.id !== '');
	}

	/**
	 * 열 차례를 저장한다(표-5). **비공개 1지점** — `BasesViewConfig.setOrder` 는 런타임에 있지만 d.ts 에
	 * 없다(1.13.7 app.js 오프셋 2313331 `setOrder=function(e){this.order=e,this.query.save()}`).
	 * 쓰도록 허용받은 자리이고, 능력 확인으로 감싸 없어지면 그 기능만 조용히 꺼진다.
	 *
	 * `config.set('order', ids)` 로는 안 된다 — `set` 은 `data.order` 에 넣고 `getOrder()` 는 `this.order`
	 * 를 읽어 자리가 다르다. 그리고 `order` 는 **뷰 공용**이라 같은 base 의 다른 뷰(네이티브 표 포함)에도
	 * 반영된다 — 네이티브 속성 메뉴가 고치는 값과 같은 자리라 그것이 옳은 동작이다.
	 */
	private commitColumnOrder(ids: string[]): void {
		const config = this.config as unknown as { setOrder?: (ids: string[]) => void };
		if (typeof config?.setOrder !== 'function') return;

		try {
			config.setOrder(ids);
		} catch (error) {
			console.error('Bases Plus: could not save the column order.', error);
			return;
		}

		this.onDataUpdated();
	}

	private groupSlots(): OrderSlot[] {
		return this.headings
			.filter((heading) => heading.groupId !== null)
			// 그룹은 헤딩부터 그 그룹의 마지막 행까지가 한 덩어리다 — 그래야 표시자가 행들 사이에서도 맞는다.
			.map((heading) => ({ el: heading.el, id: heading.groupId ?? '', endEl: heading.endEl }));
	}

	/**
	 * 전체 순서 안에서 이번에 옮긴 자리들만 갈아 끼운다 — 페이지·그룹 밖 행의 상대 위치는 그대로 남는다(C4).
	 * 저장은 **놓을 때 한 번**이다. 지금 쿼리 결과에 없는 경로는 버린다(열 폭 저장과 같은 규칙).
	 */
	private commitRowOrder(paths: string[]): void {
		const full = this.plan?.order.slice() ?? [];
		const slots: number[] = [];

		for (let i = 0; i < full.length; i++) {
			if (paths.indexOf(full[i]) !== -1) slots.push(i);
		}

		slots.forEach((at, index) => {
			full[at] = paths[index];
		});

		this.config.set(MANUAL_ORDER_KEY, full.length > 0 ? full : null);
		this.onDataUpdated();
	}

	private commitGroupOrder(ids: string[]): void {
		this.config.set(GROUP_ORDER_KEY, ids.length > 0 ? ids : null);
		this.onDataUpdated();
	}

	/** 접힘은 `.base` 에 저장한다(확정 4) — 다시 열어도 접힌 채다. 쓰기는 클릭당 한 번이라 열 폭과 같은 급이다. */
	private toggleGroup(id: string | null): void {
		if (id === null) return;

		const collapsed = readStringList(this.config, COLLAPSED_GROUPS_KEY);
		const at = collapsed.indexOf(id);

		if (at === -1) collapsed.push(id);
		else collapsed.splice(at, 1);

		this.config.set(COLLAPSED_GROUPS_KEY, collapsed.length > 0 ? collapsed : null);
		this.onDataUpdated();
	}

	/**
	 * 머리줄 단추 — 하나라도 펴져 있으면 모두 접고, 전부 접혀 있으면 모두 편다(코어 파일 탐색기와 같은 판정).
	 * "모두" 는 이 뷰의 그룹 전부다 — 다른 페이지에 있는 그룹도 함께 접힌다. 접힘은 그룹 하나를 접을 때와 같은
	 * 자리(`.base` 의 `collapsedGroups`)에 쓴다(확정 4). 지금 없는 그룹의 접힘 기록은 건드리지 않는다.
	 */
	private toggleAllGroups(): void {
		const ids = this.allGroupIds();
		if (ids.length === 0) return;

		const collapsed = readStringList(this.config, COLLAPSED_GROUPS_KEY);
		const next = this.allCollapsed(ids, collapsed)
			? collapsed.filter((id) => ids.indexOf(id) === -1)
			: collapsed.concat(ids.filter((id) => collapsed.indexOf(id) === -1));

		this.config.set(COLLAPSED_GROUPS_KEY, next.length > 0 ? next : null);
		this.onDataUpdated();
	}

	/** 이 뷰의 그룹 id 전부(페이지에 가린 것 포함). 그룹 기준이 없으면 비어 단추가 서지 않는다. */
	private allGroupIds(): string[] {
		return Array.from(new Set(this.sourceGroups().map(groupIdOf)));
	}

	private allCollapsed(ids: string[], collapsed: string[]): boolean {
		return ids.every((id) => collapsed.indexOf(id) !== -1);
	}

	private syncCollapseAll(): void {
		const ids = this.allGroupIds();
		const state = ids.length === 0
			? null
			: this.allCollapsed(ids, readStringList(this.config, COLLAPSED_GROUPS_KEY)) ? 'expand' : 'collapse';

		/*
		 * 단추는 첫 열 머리 칸의 앞자리에 겹쳐 선다 — 그 칸의 글자만 단추만큼 비켜 세운다(CSS 가 이 표식으로 여백만 준다).
		 * 열 경계는 그대로라 본문 열과 어긋나지 않는다. 칸은 자리 기준 풀이라 [0] 이 늘 맨 왼쪽 열이다.
		 */
		this.headerCells.forEach((header, index) => header.el.toggleClass('has-collapse-all', index === 0 && state !== null));
		if (state === this.collapseAllState) return;

		this.collapseAllState = state;
		if (state === null) {
			this.collapseAllEl.hide();
			return;
		}

		this.collapseAllEl.show();
		setIcon(this.collapseAllEl, state === 'expand' ? 'lucide-chevrons-up-down' : 'lucide-chevrons-down-up');
		this.collapseAllEl.setAttr('aria-label', state === 'expand' ? t('Expand all') : t('Collapse all'));
	}

	/**
	 * 열 헤더 우클릭 — **목록 타입 열에만** 메뉴가 뜬다(F2). 다른 열에는 항목이 없어 메뉴 자체를 만들지 않는다.
	 * 흐리게 남겨 두면 "왜 안 되지"를 묻게 만든다.
	 */
	private onHeaderContextMenu(header: PlusHeaderCell, evt: MouseEvent): void {
		const property = header.el.getAttr('data-property') as BasesPropertyId | null;
		if (evt.defaultPrevented || !isListProperty(this.app, property)) return;

		evt.preventDefault();

		const menu = new Menu();
		menu.addItem((item) =>
			item
				.setSection('action')
				// 네이티브 열 헤더 메뉴가 대화상자를 여는 항목에 말줄임표를 붙인다(`Edit property...`).
				.setTitle(t('Set value order...'))
				.setIcon('lucide-list-ordered')
				.onClick(() => this.openValueOrder(property))
		);
		menu.showAtMouseEvent(evt);
	}

	private openValueOrder(property: BasesPropertyId): void {
		openValueOrderModal({
			app: this.app,
			title: this.config.getDisplayName(property),
			values: collectValues(this.data?.data ?? [], property, readValueOrder(this.config, property)),
			onOrder: (order) => {
				// 놓는 순간 저장한다 — 확인 버튼이 없는 것이 이 플러그인의 계약이다(F3).
				saveValueOrder(this.config, property, order);
				this.onDataUpdated();
			},
		});
	}

	/**
	 * 이름 링크 클릭을 **이 뷰의 열기 방식**으로 연다. 이름 칸과 타임라인 연관 행 이름이 이 한 규칙을 쓴다
	 * (마스터 확인 — 연관 행 이름만 옵션의 모달이 아니라 코어 방식으로 열렸다).
	 *
	 * - 수식어·보조 버튼 클릭은 코어 링크 동작(Cmd 클릭 = 새 탭 등)에 그대로 넘긴다
	 * - 링크 밖(칸 여백) 클릭은 가로채지 않는다
	 * - **캡처 단계에서 불려야 한다** — 코어가 링크에 직접 건 리스너(`renderFileLink`)는 `defaultPrevented` 를
	 *   보지 않고 현재 탭에 연다. 여기서 전파를 끊어야 한 번 클릭에 두 번 열리지 않는다. hover 미리보기·우클릭
	 *   메뉴는 다른 이벤트라 코어 것이 그대로 남는다
	 * - 열기 방식은 클릭 시점에 다시 읽는다 — 뷰 옵션을 바꾸면 다음 클릭부터 바로 반영된다
	 *
	 * @returns 가로채 열었으면 true.
	 */
	protected openFromNameLink(file: TFile, evt: MouseEvent): boolean {
		if (evt.button !== 0 || evt.metaKey || evt.ctrlKey || evt.shiftKey || evt.altKey) return false;
		if (!isInsideLink(evt.target)) return false;

		evt.preventDefault();
		evt.stopPropagation();
		void openTarget(this.app, file, this.getOpenMode());
		return true;
	}

	/**
	 * 셀 클릭 갈래는 셋이다 — 이름 열의 파일 링크는 열기(네이티브와 같은 진입점), 프론트매터 열은 바로 편집,
	 * 그 밖(파일·수식 열, 다른 열의 링크)은 건드리지 않는다.
	 */
	private onCellClick(row: PlusRow, cell: PlusCell, evt: MouseEvent): void {
		if (!row.entry) return;
		// 수식어·보조 버튼 클릭은 코어 링크 동작(Cmd 클릭 = 새 탭 등)에 그대로 넘긴다.
		if (evt.button !== 0 || evt.metaKey || evt.ctrlKey || evt.shiftKey || evt.altKey) return;

		if (cell.property === FILE_NAME_PROPERTY) {
			this.openFromNameLink(row.entry.file, evt);
			return;
		}

		// 값 안의 링크(태그·내부 링크)는 그 목적지로 가야 한다 — 편집으로 가로채지 않는다.
		if (isInsideLink(evt.target)) return;
		if (this.editing === cell || !isEditableProperty(cell.property)) return;
		if (!isEditableValueType(cell.valueType)) return;
		// 알약 셀은 늘 편집 상태다 — 모드 전환이 없으니 여기서 편집기를 띄우지 않는다(알약 쪽이 클릭을 받는다).
		if (isChipProperty(this.app, cell.property, cell.valueType)) {
			/*
			 * 다만 **셀 여백도 빈자리다**. 알약 누름이 입력칸을 열지 않게 된 뒤로 알약이 칸을 채우면
			 * 입력칸은 가로 스크롤 끝으로 밀려 안 보이고, 마우스로 여는 자리는 알약 사이 틈뿐이었다(실브라우저 120px 열
			 * 실측 — 3px). 셀 상자·값 상자 자체를 누른 것만 센다(긍정형) — 알약·x·입력칸·칸 안 빈자리는 이 처리기가
			 * 캡처 단계라 먼저 보지만 알약 칸이 자기 규칙으로 받는다.
			 * 스크롤을 막지 않는다 — 입력칸이 보이도록 칸이 밀려야 치는 글자가 보인다.
			 */
			if (cell.liveEl && (evt.target === cell.el || evt.target === cell.valueEl)) {
				evt.preventDefault();
				evt.stopPropagation();
				cell.liveEl.focus();
			}
			return;
		}

		/*
		 * 날짜 칸도 늘 살아 있다(표-1). 입력칸 위 클릭은 브라우저가 알아서 처리하므로 손대지 않고,
		 * 셀의 빈자리를 눌렀을 때만 그 입력에 포커스를 주고 달력을 띄운다 — 전에 셀 클릭으로 얻던 동작이다.
		 */
		if (cell.liveEl) {
			if (evt.target === cell.liveEl) return;

			evt.preventDefault();
			evt.stopPropagation();
			focusDateInput(cell.liveEl);
			return;
		}

		evt.preventDefault();
		evt.stopPropagation();
		this.beginEdit(row, cell, cell.property);
	}

	private beginEdit(row: PlusRow, cell: PlusCell, property: BasesPropertyId): void {
		const entry = row.entry;
		if (!entry) return;

		// 화면 글자가 아니라 값 객체에서 읽는다 — 날짜·체크박스는 입력 요소로 그려져 화면 텍스트가 비어 있다.
		const current = readEditableValue(entry, property);
		const kind = resolveEditableKind(this.app, property, cell.valueType, current);

		// 체크박스는 입력칸 없이 그 자리에서 뒤집는다 — 네이티브도 체크박스만은 바로 눌러 바꾼다.
		if (kind === 'checkbox') {
			void toggleCheckbox(this.app, entry.file, property, current === 'true');
			return;
		}

		// 목록은 편집 모드가 없다 — 셀이 늘 알약이라 여기까지 오지 않는다(onCellClick 이 먼저 걸러낸다).
		if (kind === 'list') return;

		cell.el.addClass('is-editing');
		cell.valueEl.empty();
		this.editing = cell;

		const stop = beginCellEdit({
			app: this.app,
			file: entry.file,
			property,
			kind,
			el: cell.valueEl,
			current,
			entry,
			onDone: () => {
				this.editing = null;
				cell.stopEdit = null;
				cell.editKey = null;
				cell.el.removeClass('is-editing');
				// 저장했으면 볼트 변경으로 갱신이 오지만, 취소했을 때도 원래 값을 되살려야 한다.
				// 다시 그리는 도중에 끝났으면(대상이 바뀌어 끊었을 때) 그 렌더가 이어서 그리므로 여기서는 안 부른다.
				if (!this.rendering) this.onDataUpdated();
			},
		});

		this.markEditing(cell, entry, property, stop);
	}

	protected createCell(row: PlusRow): PlusCell {
		const el = row.cellsEl.createDiv({ cls: 'bases-plus-cell' });
		const valueEl = el.createDiv({ cls: 'bases-plus-value bases-rendered-value' });
		const cell: PlusCell = {
			el,
			valueEl,
			property: null,
			valueType: null,
			liveEl: null,
			stopEdit: null,
			editKey: null,
		};

		// 코어가 링크에 직접 건 리스너는 defaultPrevented 를 보지 않고 현재 탭에 파일을 연다(renderFileLink).
		// 캡처 단계에서 먼저 끊어야 한 번 클릭에 두 번 열리지 않는다.
		this.registerDomEvent(el, 'click', (evt) => this.onCellClick(row, cell, evt), {
			capture: true,
		});

		return cell;
	}

	/**
	 * 열 경계 더블클릭 — 그 열의 폭을 되돌린다(헤더 메뉴의 "Reset column width" 와 같은 동작).
	 * 네이티브도 주 버튼일 때만 반응한다.
	 *
	 * 이 제스처는 pointerdown·up 을 두 번 태우고 지나간다 — 그 두 번이 폭을 굳혀 저장해 버리면 되돌리려던
	 * 순간에 오히려 폭이 박힌다. 그래서 `onResizeEnd` 가 **끌지 않은 제스처는 굳히기를 되돌리고 저장도 하지
	 * 않는다**. 여기서는 폭만 다시 정하면 된다.
	 *
	 * 되돌린다 = **`columnSize` 에서 그 열 키를 지운다**(마스터 8차 4번). 잰 값을 설정으로 다시 박아 넣지
	 * 않는다 — 네이티브도 같은 방식이다: `resetColumnSize` 가 `customWidth = 0` 으로 두고,
	 * `saveColumnSizes` 가 `customWidth &&` 로 걸러 **키를 아예 안 쓴다**(1.13.4 app.js 오프셋 3139304).
	 * 설정이 없는 열은 아래 `applyAutoWidths()` 가 내용에 맞춰 준다.
	 */
	private onResizerDoubleClick(header: PlusHeaderCell, evt: MouseEvent): void {
		const property = header.el.getAttr('data-property') as BasesPropertyId | null;
		if (evt.button !== 0 || !property) return;

		evt.preventDefault();
		evt.stopPropagation();

		this.widths.delete(property);
		this.commitWidths();
	}

	/**
	 * 사용자가 폭을 정하지 않은 열을 **내용이 다 보이는 폭**으로 세운다(마스터 8차 4번 — "설정값이 제거되면서
	 * 내용들이 다 보이는 형태").
	 *
	 * 균등 배분(`flex: 1 1 0`)만으로는 긴 값이 잘린다. 그렇다고 `flex-basis: auto` 로 두면 헤더와 본문이
	 * **각자의 내용**을 기준으로 잡아 열이 어긋난다(디자인 문서가 344 대 353 으로 실측한 그 함정).
	 * 그래서 열마다 한 번 재서 **헤더·본문에 같은 px 을 준다** — 기준이 하나라 어긋나지 않는다.
	 *
	 * `flex-grow: 1` 은 남는 자리를 나눠 갖게 하고 `flex-shrink: 0` 은 내용 아래로 줄지 않게 한다.
	 * 잰 폭은 화면에만 쓰고 `.base` 에는 쓰지 않는다 — 사용자가 정한 값과 섞이면 안 된다.
	 */
	private applyAutoWidths(properties: BasesPropertyId[]): void {
		/*
		 * 숨은 칸(코어가 안 보이는 탭을 `display: none` 으로 감춘 때, 아직 안 붙은 임베드)에서는 재지 않는다 — 상자가 없어 내용 폭을
		 * 0 으로 읽고, 열이 하한(40px)으로 굳었다. 마지막으로 잰 폭을 그대로 쓰고
		 * 다시 보이면 잰다. 폭이 0 이어도 상자가 있는 칸(좁힌 사이드바)은 재기가 맞으므로(`max-content`) 그대로 잰다.
		 */
		const measurable = hasLayoutBox(this.tableEl);
		if (!measurable) this.remeasureOnShow = true;
		const needs = measurable
			? this.measureColumns(properties)
			: properties.map((property) => this.lastAutoWidths.get(property) ?? null);
		const last = properties.length - 1;

		for (let i = 0; i < properties.length; i++) {
			if (this.widths.has(properties[i])) continue;

			/*
			 * 마지막 열은 **남는 자리를 채운다**(C3 · 열이 하나면 그 열이 곧 마지막이라 C1 도 여기서 선다).
			 * 나머지는 내용에 맞춘 고정 폭이다(C2) — 늘리면 내용 비율이 무너지고, 줄이면 값이 잘린다.
			 */
			if (i === last) {
				applyFillWidth(this.headerCells[i]?.el);
				for (const row of this.rows) applyFillWidth(row.cells[i]?.el);
				continue;
			}

			const need = needs[i];
			// 숨은 칸에서 아직 한 번도 못 잰 열 — 칸을 건드리지 않고 보일 때 잰다.
			if (need === null || need === undefined) continue;

			if (measurable) this.lastAutoWidths.set(properties[i], need);
			applyAutoWidth(this.headerCells[i]?.el, need);
			for (const row of this.rows) applyAutoWidth(row.cells[i]?.el, need);
		}

		this.afterColumnWidths();
	}

	/**
	 * 숨은 칸에서 그려 재기를 미룬 뒤 다시 보이는 때를 본다 — 웹 표준 `ResizeObserver`(그래프 뷰와 같다 · 모2)이고 정리는 `register` 가
	 * 맡는다(성5). 미룬 것이 있을 때만 열 폭을 다시 잰다 — 다시 그리지 않는다. 창 폭을 바꾸는 것만으로는 아무것도 안 한다.
	 * 타임라인은 이 뷰를 물려받아 같이 고쳐진다 — 생성자에서 먼저 만들어 타임라인 자기 감시보다 먼저 불린다(열 폭이 먼저 선다).
	 */
	private watchShow(): void {
		const view = this.rootEl.ownerDocument?.defaultView as
			| { ResizeObserver?: new (callback: () => void) => { observe(el: HTMLElement): void; disconnect(): void } }
			| null
			| undefined;
		if (typeof view?.ResizeObserver !== 'function') return;

		const observer = new view.ResizeObserver(() => {
			if (!this.remeasureOnShow || !this.data || this.resize || !hasLayoutBox(this.tableEl)) return;

			this.remeasureOnShow = false;
			this.applyAutoWidths(this.getColumns());
		});

		observer.observe(this.rootEl);
		this.register(() => observer.disconnect());
	}

	/**
	 * 열 폭 규칙이 칸에 붙은 직후. 표는 할 일이 없고 **타임라인의 연관 행이 여기서 윗줄의 폭을 따라간다** —
	 * 연관 행은 행 풀(`this.rows`) 밖이라 내용 맞춤(위)과 끄는 중(`applyColumnWidth`)의 칠하기가 닿지 않는다
	 * (마스터 1.1 확인 발견 2 — 연관 행만 칸 경계 없이 한 칸으로 그려졌다).
	 */
	protected afterColumnWidths(): void {}

	/**
	 * 폭을 안 정한 열마다 **내용이 다 보이는 폭**을 잰다(C2).
	 *
	 * 그냥 `scrollWidth` 로는 못 잰다 — 내용이 상자보다 좁으면 그 상자 폭이 나와서, 한 번 넓어진 열이
	 * 다시 좁아지지 않는다(묶음 1 의 실측: 네 열이 모두 220.75 로 뭉쳤다). 그래서 **코어가 열 폭을 잴 때
	 * 쓰는 기법을 그대로 쓴다** — 재는 동안만 열을 `width: max-content` 로 풀어 고유 폭을 읽는다
	 * (app.css:15680 `.bases-td.is-measuring`).
	 *
	 * 켜고 끄는 것을 한 번으로 묶어 강제 리플로우를 두 번으로 제한한다. 폭을 다 정해 둔 표에서는
	 * 아예 켜지 않는다. 끄는 도중에는 호출되지 않는다(`render()` 가 막는다).
	 */
	private measureColumns(properties: BasesPropertyId[]): number[] {
		const needs = properties.map(() => MIN_COLUMN_WIDTH);
		const pending = properties.some((property, i) => !this.widths.has(property) && i !== properties.length - 1);
		if (!pending) return needs;

		/*
		 * 재는 칸의 인라인 폭(`flex`)을 재는 동안만 걷는다 — 인라인은 어떤 클래스 규칙보다 세서 `is-measuring` 의
		 * `max-content` 가 먹지 않는다(한 번 넓어진 열이 안 좁아진다). 전에는 CSS `!important` 로 눌렀다 — 공식 CSS lint 가
		 * 짚는 자리라 인라인을 비우는 쪽으로 바꿨다. 다 걷은 뒤 한꺼번에 읽어 강제 리플로우는 그대로 두 번이다.
		 */
		const measured = properties.map((property, i) => (this.widths.has(property) ? [] : this.measuredCells(i)));
		const held = measured.flat().map((el) => ({ el, flex: el.style.flex }));
		for (const { el } of held) el.setCssStyles({ flex: '' });
		this.tableEl.addClass('is-measuring');
		try {
			measured.forEach((cells, i) => {
				if (!this.widths.has(properties[i])) needs[i] = this.intrinsicWidth(cells);
			});
		} finally {
			this.tableEl.removeClass('is-measuring');
			for (const { el, flex } of held) el.setCssStyles({ flex });
		}

		return needs;
	}

	/**
	 * 접힌 그룹의 행인가 — **계획이 정한다.** 행 요소의 `.hidden` 으로 가리지 않는다: 실물 `hide()` 는
	 * `style.display` 만 바꿔 `.hidden` 이 늘 거짓이다(1.15.0 enhance.js). 감춘 행 = 접힌 그룹의 행 또는
	 * 풀에 남은 행(`entry` 가 비었다)뿐이라 이 둘로 "지금 안 보이는 행"이 빠짐없이 갈린다.
	 */
	protected inCollapsedGroup(row: PlusRow): boolean {
		if (row.groupId === null || !this.plan) return false;

		return this.plan.groups.some((group) => group.id === row.groupId && group.collapsed);
	}

	/**
	 * 그 열에서 가장 넓은 칸의 폭. 재는 동안 셀 자체가 `max-content` 라 상자 폭이 곧 내용 + 여백이다.
	 * 상·하한은 네이티브와 같은 토큰 기준이다 — 한 열이 화면을 다 먹지 않게 막는다.
	 */
	private intrinsicWidth(cells: HTMLElement[]): number {
		let widest = 0;

		for (const cellEl of cells) widest = Math.max(widest, measureWidth(cellEl));

		return Math.min(MAX_AUTO_FIT_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.ceil(widest)));
	}

	/** 그 열에서 재는 칸 — 머리, 지금 보이는 행(접힌 그룹·풀에 남은 행 제외), 행 풀 밖의 줄(`extraMeasuredCells`). */
	private measuredCells(index: number): HTMLElement[] {
		const cells: HTMLElement[] = [];
		const header = this.headerCells[index]?.el;
		if (header) cells.push(header);

		for (const row of this.rows) {
			if (!row.entry || this.inCollapsedGroup(row)) continue;

			const cellEl = row.cells[index]?.el;
			if (cellEl) cells.push(cellEl);
		}

		cells.push(...this.extraMeasuredCells(index));

		return cells;
	}

	/**
	 * 자동 폭을 잴 때 함께 재는 칸 — 행 풀(`this.rows`) **밖의** 줄이 그 열에 보이는 칸이다. 표에는 없고 타임라인이
	 * 펼친 연관 행의 칸을 낸다(1.2 요구 35 — 안 재면 연관 이름이 쿼리 이름보다 길 때 잘렸다). 재는 동안의
	 * `is-measuring` 규칙은 표 안의 모든 칸에 걸리므로 그 줄도 같은 방식으로 풀린다.
	 */
	protected extraMeasuredCells(_index: number): HTMLElement[] {
		return [];
	}

	private onResizeStart(header: PlusHeaderCell, evt: PointerEvent): void {
		const properties = this.getColumns();
		const index = this.headerCells.indexOf(header);
		const property = properties[index] ?? null;

		if (evt.button !== 0 || !property) return;

		evt.preventDefault();

		// 끄는 순간 모든 열의 현재 폭을 확정값으로 굳힌다. 안 그러면 한 열을 넓힐 때 나머지가 같이 줄어드는데,
		// 네이티브는 끄는 열만 바뀌고 표가 넓어진다 — 굳혀 두면 그다음부터 네이티브와 같이 움직인다.
		const frozen = this.freezeColumnWidths(properties);
		this.applyWidths(properties);

		this.resize = {
			property,
			index,
			pointerId: evt.pointerId,
			startX: evt.clientX,
			startWidth: this.widths.get(property) ?? MIN_COLUMN_WIDTH,
			direction: isRightToLeft(header.el) ? -1 : 1,
			frozen,
			moved: false,
		};

		header.resizerEl.addClass('is-active');
		capturePointer(header.resizerEl, evt.pointerId);
	}

	private onResizeMove(evt: PointerEvent): void {
		const resize = this.resize;
		if (!resize || resize.pointerId !== evt.pointerId) return;

		evt.preventDefault();

		const delta = (evt.clientX - resize.startX) * resize.direction;
		const width = Math.max(MIN_COLUMN_WIDTH, Math.round(resize.startWidth + delta));

		if (this.widths.get(resize.property) === width) return;

		resize.moved = true;
		this.widths.set(resize.property, width);
		this.applyColumnWidth(resize.index, width);
	}

	private onResizeEnd(evt: PointerEvent): void {
		const resize = this.resize;
		if (!resize || resize.pointerId !== evt.pointerId) return;

		const header = this.headerCells[resize.index];
		header?.resizerEl.removeClass('is-active');
		releasePointer(header?.resizerEl, evt.pointerId);
		this.resize = null;

		if (!resize.moved) {
			// 누르기만 하고 놓았다 — 굳히기를 되돌리고 저장도 하지 않는다. 이 자리가 폭 되돌리기 더블클릭
			// 자리이기도 해서, 여기서 저장하면 되돌리려던 순간에 오히려 폭이 `.base` 에 박힌다.
			for (const property of resize.frozen) this.widths.delete(property);
			this.applyWidths(this.getColumns());
			return;
		}

		// 끄는 동안이 아니라 놓을 때 한 번만 저장한다 — 매 프레임 저장하면 `.base` 파일을 그만큼 다시 쓴다.
		this.commitWidths();
	}

	/**
	 * 유동 폭으로 서 있던 열들을 지금 화면에 보이는 폭 그대로 확정값으로 바꾼다.
	 * @returns 이번에 굳힌 열들 — 끌지 않고 놓았을 때 되돌릴 대상이다.
	 */
	private freezeColumnWidths(properties: BasesPropertyId[]): BasesPropertyId[] {
		const frozen: BasesPropertyId[] = [];

		for (let i = 0; i < properties.length; i++) {
			const property = properties[i];
			if (this.widths.has(property)) continue;

			this.widths.set(property, Math.max(MIN_COLUMN_WIDTH, measureWidth(this.headerCells[i]?.el)));
			frozen.push(property);
		}

		return frozen;
	}

	/** 끄는 동안에는 바뀐 열 하나만 다시 칠한다 — 표 전체를 다시 그리면 프레임이 무너진다. */
	private applyColumnWidth(index: number, width: number | undefined): void {
		applyWidth(this.headerCells[index]?.el, width);

		for (const row of this.rows) {
			applyWidth(row.cells[index]?.el, width);
		}

		this.afterColumnWidths();
	}

	/** 전 열의 폭을 화면에 반영한다. 폭을 되돌렸을 때 내용 맞춤으로 돌아가는 경로이기도 하다. */
	private applyWidths(properties: BasesPropertyId[]): void {
		for (let i = 0; i < properties.length; i++) {
			this.applyColumnWidth(i, this.widths.get(properties[i]));
		}

		// 방금 폭을 지운 열은 유동으로 돌아간 상태다 — 곧바로 내용 맞춤 폭을 다시 얹는다.
		this.applyAutoWidths(properties);
	}

	private commitWidths(): void {
		const properties = this.getColumns();

		// 지금 없는 열의 폭은 버린다 — 네이티브도 현재 표시 속성만 저장한다(app.js `saveColumnSizes`).
		this.widths.forEach((_width, property) => {
			if (properties.indexOf(property) === -1) this.widths.delete(property);
		});

		saveColumnWidths(this.config, this.widths);
		this.applyWidths(properties);
	}

	/**
	 * 페이저 바는 넘길 것이 있을 때만 선다. 없으면 요소를 아예 떼어 **빈 30px 띠를 남기지 않는다**(B2).
	 * 그룹 모두 접기 단추는 머리줄로 옮겨 갔다(1.2 3차) — 그룹이 있어도 넘길 것이 없으면 바닥줄이 없다.
	 * 오류 줄은 늘 맨 아래에 있어야 해서 함께 다시 붙인다.
	 */
	protected syncFooter(pager: PagerState | null): void {
		this.footerPager.update(pager);

		const needed = pager !== null;
		if (needed === this.footerMounted) return;

		this.footerMounted = needed;
		if (!needed) {
			this.footerEl.detach();
			return;
		}

		this.rootEl.appendChild(this.footerEl);
		this.rootEl.appendChild(this.errorEl);
	}
}

/**
 * 채움 열 표식 — `flex: 1 1 auto` 는 styles.css 의 이 클래스가 준다. 고정 값은 인라인으로 쓰지 않는다(공식 lint
 * `no-static-styles-assignment`). 인라인 폭을 쓰는 자리는 이 표식을 걷는다 — 인라인을 비웠을 때 채움이 남지 않게.
 */
export const FILL_WIDTH_CLASS = 'is-fill-width';

/** 확정 폭이면 그 폭으로 고정하고, 없으면 클래스가 주는 유동 배분으로 되돌린다. */
function applyWidth(el: HTMLElement | undefined, width: number | undefined): void {
	if (!el) return;

	el.removeClass(FILL_WIDTH_CLASS);
	el.setCssStyles({ flex: typeof width === 'number' ? `0 0 ${width}px` : '' });
}

/** 한 칸의 폭 규칙을 다른 칸에 베낀다 — 인라인 폭과 채움 표식을 함께(타임라인 연관 행이 윗줄 칸을 따른다). */
export function copyColumnWidth(source: HTMLElement | undefined, target: HTMLElement): void {
	target.setCssStyles({ flex: source?.style.flex ?? '' });
	target.toggleClass(FILL_WIDTH_CLASS, !!source && source.hasClass(FILL_WIDTH_CLASS));
}

/**
 * 상자가 있는가 — `display: none` 조상 아래(안 보이는 탭)거나 문서에 안 붙었으면 상자가 없어 무엇을 재도 0 이다.
 * 능력으로 본다 — 노드 하네스 요소에는 `getClientRects` 가 없고 그때는 잴 수 있다고 친다(폭은 검사가 직접 넣는다).
 */
function hasLayoutBox(el: HTMLElement): boolean {
	const measurable = el as { getClientRects?: () => { length: number } };

	return typeof measurable.getClientRects !== 'function' || measurable.getClientRects().length > 0;
}

/**
 * 폭을 안 정한 **비마지막** 열(C2) — 내용에 맞춘 고정 폭이다. 남는 자리를 나눠 가지면(`flex-grow: 1`)
 * 열마다 필요 폭이 달라도 똑같이 벌어져 마스터가 지적한 "컬럼별 기본 사이즈가 안 맞는" 그림이 된다.
 */
function applyAutoWidth(el: HTMLElement | undefined, width: number): void {
	if (!el) return;

	el.removeClass(FILL_WIDTH_CLASS);
	el.setCssStyles({ flex: `0 0 ${width}px` });
}

/**
 * 폭을 안 정한 **마지막** 열(C3 · 열이 하나면 C1) — 남는 자리를 채워 화면 끝에 닿는다.
 * 앞 열들의 합이 화면을 넘으면 이 열은 최소 폭까지 줄고 표가 가로로 스크롤한다(C7 · 최소 폭은 CSS 가 지킨다).
 */
function applyFillWidth(el: HTMLElement | undefined): void {
	if (!el) return;

	el.setCssStyles({ flex: '' });
	el.addClass(FILL_WIDTH_CLASS);
}

/**
 * 그룹 기준 값이 비었을 때의 문구. **우리 문구가 아니라 네이티브 출력의 재현**이라 화면 언어를 따라간다(D3-B).
 * 네이티브 키는 `labelGroupKeyNone` = `None`(ko `없음`)이다 — 우리가 쓰던 `No value` 는 네이티브에 없는 말이었다.
 * 화면 언어는 공개 `getLanguage()` 한 곳에서만 읽는다(`shared/i18n` — 코어가 쓰는 값과 같다).
 * 우리 컨트롤 이름(New tab 등)은 영어 그대로 둔다 — 플러그인 안에서 언어가 섞이지 않게.
 */
function noValueLabel(): string {
	return appLanguage() === 'ko' ? '없음' : 'None';
}

/**
 * 그룹 기준 값이 실제로 있는지. `BasesEntryGroup.hasKey()` 는 d.ts 공개 멤버지만 없을 수도 있어 능력으로 확인한다.
 * 못 물어보면 값이 있는 것으로 보고 그대로 그린다.
 */
function hasGroupKey(group: BasesEntryGroup): boolean {
	const candidate = group as unknown as { hasKey?: unknown };

	return typeof candidate.hasKey === 'function' ? !!(candidate.hasKey as () => boolean)() : true;
}

/** 팝아웃 창은 realm 이 달라 `instanceof` 가 거짓이 된다 — 능력으로 판별한다(attachFileMenu 와 같은 이유). */
function isInside(target: EventTarget | null, selector: string): boolean {
	const candidate = target as { closest?(selector: string): unknown } | null;

	return !!candidate && typeof candidate.closest === 'function' && !!candidate.closest(selector);
}

function isInsideLink(target: EventTarget | null): boolean {
	return isInside(target, LINK_SELECTOR);
}

/** `target` 이 `root` 이거나 그 안인가. 창 밖으로 나가면 `relatedTarget` 이 null 이라 거짓이다. */
function isWithin(target: EventTarget | null, root: HTMLElement): boolean {
	for (let el = target as HTMLElement | null; el; el = el.parentElement) {
		if (el === root) return true;
	}

	return false;
}

/**
 * 편집 중인 칸이 맡은 대상. 파일 경로와 속성 둘 다 봐야 한다 — 같은 파일의 다른 열, 다른 파일의 같은 열이
 * 모두 "대상이 바뀐 것" 이다. 경로에는 줄바꿈이 못 들어가므로 구분자로 쓴다.
 */
function editKeyOf(entry: BasesEntry, property: BasesPropertyId | null): string {
	return `${entry.file?.path ?? ''}\n${property ?? ''}`;
}

/** 그 요소 안에 지금 포커스가 있는가 — 요소가 사는 문서의 것을 본다(팝아웃 창은 문서가 따로다). */
function holdsFocus(el: HTMLElement): boolean {
	const active = el.ownerDocument?.activeElement ?? null;

	return active !== null && el.contains(active);
}

/**
 * `prev` 와 `el` 사이에 낀 형제들을 상자 맨 뒤로 보낸다 — `el` 을 옮기지 않고 `prev` 바로 뒤로 오게 한다.
 * `el` 이 `prev` 뒤에 없으면(끝까지 가도 못 만나면) 아무것도 하지 않는다 — 그때는 부르는 쪽이 평소대로 옮긴다.
 */
function moveBetweenToEnd(parent: HTMLElement, prev: Node, el: HTMLElement): void {
	const between: ChildNode[] = [];
	for (let node = prev.nextSibling; node && node !== el; node = node.nextSibling) between.push(node);

	if (between.length === 0 || between[between.length - 1].nextSibling !== el) return;

	for (const node of between) parent.appendChild(node);
}

/** 화면 상자. 레이아웃이 없는 하네스에서는 0 이 나오므로 능력으로 확인한다. */
function boxOf(el: HTMLElement | undefined): { top: number; bottom: number } | null {
	const measurable = el as { getBoundingClientRect?: () => { top: number; bottom: number } } | undefined;
	if (typeof measurable?.getBoundingClientRect !== 'function') return null;

	const box = measurable.getBoundingClientRect();

	return typeof box?.top === 'number' ? box : null;
}

function measureWidth(el: HTMLElement | undefined): number {
	const measurable = el as { offsetWidth?: unknown } | undefined;

	return typeof measurable?.offsetWidth === 'number' ? Math.round(measurable.offsetWidth) : 0;
}

/**
 * 자동 맞춤 폭의 상한. 네이티브 `--bases-table-column-max-width` 와 같은 값이다(app.css:2069) —
 * 아주 긴 제목 하나가 열을 화면 밖까지 늘리지 않게 막는다.
 */
const MAX_AUTO_FIT_WIDTH = 300;


function isRightToLeft(el: HTMLElement): boolean {
	const view = el.ownerDocument?.defaultView;
	if (!view || typeof view.getComputedStyle !== 'function') return false;

	return view.getComputedStyle(el).direction === 'rtl';
}

/** 다시 그린 뒤 그 항목을 맡게 된 손잡이로 포커스를 옮긴다. 요소가 없어졌으면 아무 일도 하지 않는다. */
function focusHandle(el: HTMLElement | undefined): void {
	const target = el as { focus?(): void } | undefined;
	if (typeof target?.focus === 'function') target.focus();
}

function capturePointer(el: HTMLElement | undefined, pointerId: number): void {
	const target = el as { setPointerCapture?(id: number): void } | undefined;
	if (typeof target?.setPointerCapture === 'function') target.setPointerCapture(pointerId);
}

function releasePointer(el: HTMLElement | undefined, pointerId: number): void {
	const target = el as { releasePointerCapture?(id: number): void } | undefined;
	if (typeof target?.releasePointerCapture === 'function') target.releasePointerCapture(pointerId);
}

/**
 * 공개 뷰 옵션에는 숫자 입력 컨트롤이 없다 — d.ts 의 종류는 dropdown·file·folder·formula·multitext·
 * property·slider·text·toggle 뿐이고, 슬라이더 컨트롤은 눈금과 값 표시만 있어 직접 입력이 안 된다
 * (app.js 오프셋 1122885 — `span.slider-value` + `input[type=range]`). 그래서 자유 입력이 되는 text 로 받는다.
 *
 * 행 제한은 **드롭다운 하나**다. F3(전체 페이징)과 F10(그룹 페이징)이 배타라는 규칙이 UI 구조 자체가 되어
 * 잘못된 조합이 표현조차 안 된다(디자인 B1 · 대원칙).
 *
 * 칸은 묶음별 부품으로 낸다(1.2 3차 — 옵션 묶기를 나머지 뷰로). 표는 이 부품을 묶음에 담아 내고, 타임라인은 같은 부품 사이에
 * 자기 묶음을 끼워 낸다 — 표의 칸 정의는 이 한 곳이다. 키·종류·기본값은 묶기 전과 같다.
 */
export function tableOptionParts(
	config: BasesViewConfig,
	host: PlusTableHost
): { top: BasesAllOptions[]; display: BasesOptions[]; order: BasesOptions[] } {
	const placeholder = (key: string): string =>
		String(resolvePageSize(config?.get(key), host.getDefaultPageSize()));

	return {
		top: [
			{
				type: 'dropdown',
				key: OPEN_MODE_KEY,
				// 행을 누를 때마다 걸리는 설정이라 가장 자주 바뀐다 — 그래서 맨 위다(G1).
				displayName: t('Open rows with'),
				default: DEFAULT_OPEN_MODE,
				options: openModeChoices(),
			},
			/*
			 * 그룹에 넣는 방법 — 그룹 이동(이름·손잡이 끌기)과 그룹 `+` 가 읽는다. 정의는 groupSeed 한 곳이다.
			 * 그룹 기준에 쓸 수 있으면(노트 속성·태그·폴더) 감춘다 — 그 기준이 먼저라 이 옵션을 읽지 않는다.
			 * 보일 때는 이것 없이 행을 다른 그룹으로 못 옮기는 표라 묶지 않고 위에 둔다(칸반과 같은 자리 · 접힌 묶음 안에 두면
			 * 안내가 가리키는 칸이 안 보인다).
			 */
			...groupSeedOptions(config),
		],
		display: [
			{
				type: 'dropdown',
				key: ROW_LIMIT_KEY,
				displayName: t('Row limit'),
				// 기본이 `Show all` 이다 — 잘라야 할 만큼 큰 base 는 네이티브 툴바의 결과 수 제한이 이미 맡는다(B1).
				default: 'all',
				options: translateChoices(ROW_LIMIT_CHOICES),
			},
			{
				type: 'text',
				key: PAGE_SIZE_KEY,
				displayName: t('Rows per page'),
				// 입력칸은 문자열만 보여 준다(app.js 오프셋 2480068) — 예전 숫자 값은 칸이 비어 보이므로,
				// 비었을 때 실제로 적용되는 값(= 설정 탭 기본값)을 자리표시자로 띄워 화면과 동작이 어긋나지 않게 한다.
				placeholder: placeholder(PAGE_SIZE_KEY),
				shouldHide: () => resolveRowLimit(config) !== 'pages',
			},
			{
				type: 'text',
				key: GROUP_SIZE_KEY,
				// F9 와 F10 이 같은 숫자를 쓴다 — 다른 것은 남은 행에 닿는 방법뿐이다(B1).
				displayName: t('Rows per group'),
				placeholder: placeholder(GROUP_SIZE_KEY),
				shouldHide: () => {
					const mode = resolveRowLimit(config);

					return mode !== 'group-top' && mode !== 'group-pages';
				},
			},
		],
		order: [
			{
				type: 'toggle',
				key: MANUAL_ORDER_ENABLED_KEY,
				displayName: t('Manual order'),
				default: false,
			},
			{
				type: 'toggle',
				key: GROUP_ORDER_ENABLED_KEY,
				// 행 순서와 **독립된 축**이라 옵션도 따로 둔다(마스터 추가 요구).
				// 그룹이 없을 때도 감추지 않는다 — 조용히 사라지면 사용자가 옵션을 찾아 헤맨다(C1 과 같은 판단).
				displayName: t('Group manual order'),
				default: false,
			},
		],
	};
}

/**
 * 표 뷰 옵션 — 묶지 않는 둘(열기 방식, 그룹 대상 속성)과 묶음 둘(`Display` 행 자르기, `Order` 수동 순서).
 * 묶음 이름과 차례는 다섯 뷰 공용이다(`OPTION_GROUPS`, 팀 결정 7). `Row limit` 은 칸반 `Card limit` 과 같은 일이라 같은 묶음이다.
 */
export function tableViewOptions(config: BasesViewConfig, host: PlusTableHost): BasesAllOptions[] {
	const parts = tableOptionParts(config, host);

	return [
		...parts.top,
		optionGroup(OPTION_GROUPS.display, parts.display),
		optionGroup(OPTION_GROUPS.order, parts.order),
	];
}

/**
 * 뷰가 플러그인 쪽에서 얻어야 하는 것 — 설정 탭 값과 그 변경 알림. 플러그인 객체를 통째로 넘기지 않는 이유는
 * 뷰가 설정 저장·다른 기능에 손대지 못하게 하기 위해서다.
 */
export interface PlusTableHost {
	/** 뷰 옵션 `Rows per page`·`Rows per group` 이 비어 있을 때 쓸 값. */
	getDefaultPageSize(): number;
	/** @returns 구독 해제 함수. 뷰가 unload 될 때 호출된다. */
	onSettingsChanged(callback: () => void): () => void;
}

export function createPlusTableRegistration(host: PlusTableHost): BasesViewRegistration {
	return {
		name: t('Plus table'),
		icon: 'table',
		factory: (controller, containerEl) => new PlusTableView(controller, containerEl, host),
		options: (config) => tableViewOptions(config, host),
	};
}

/** @returns Bases 코어 플러그인이 꺼져 있으면 false. */
export function registerPlusTableView(plugin: Plugin, host: PlusTableHost): boolean {
	return plugin.registerBasesView(PLUS_TABLE_VIEW_TYPE, createPlusTableRegistration(host));
}
