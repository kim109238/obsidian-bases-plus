import { BasesView, Menu, setIcon } from 'obsidian';
import type {
	App,
	BasesAllOptions,
	BasesEntry,
	BasesPropertyId,
	BasesViewConfig,
	BasesViewRegistration,
	Plugin,
	QueryController,
	TFile,
} from 'obsidian';
import { placeAfter } from '../shared/placeChild';
import {
	DEFAULT_OPEN_MODE,
	addOpenItem,
	openModeChoices,
	openTarget,
	resolveOpenMode,
} from '../shared/openTarget';
import type { OpenMode } from '../shared/openTarget';
import {
	isCheckboxForm,
	isCheckboxProperty,
	isEditableProperty,
	readEditableValue,
	registeredPropertyType,
	toggleCheckbox,
	writeValue,
} from './cellEditor';
import { collectValues } from './valueOrder';
import {
	COLOR_BY_KEY,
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
import { createErrorEl, createNoticeEl, showViewError, syncNoticeEl } from './viewShell';
import { formatDateText, formatLikeText, parseDateText } from './dateText';
import { atMidnight, screenLanguage, weekStartFor } from './timelineAxis';
import {
	CALENDAR_ITEM_CHOICES,
	CALENDAR_MODE_CHOICES,
	WEEK_START_CHOICES,
	bucketByWeek,
	buildPeriod,
	dayDiff,
	layoutWeek,
	shiftPeriod,
	weekdayNames,
} from './calendarGrid';
import type {
	CalendarItem,
	CalendarItemKinds,
	CalendarMode,
	CalendarPeriod,
	CalendarPlacement,
} from './calendarGrid';
// 진행중 판정은 타임라인과 **같은 규칙·같은 키**를 쓴다(1.1 달력-6).
import {
	IN_PROGRESS_PROPERTY_KEY,
	IN_PROGRESS_VALUE_KEY,
	readInProgressRule,
	resolveEnd,
} from '../shared/inProgress';
import { OPTION_GROUPS, optionGroup, readConfigProperty } from '../shared/viewConfig';
// 카드 한 장의 속성 목록은 **칸반 카드와 같은 모듈**이다(칸반 기준 C2).
import { CARD_GLYPHS, createCardPropRow, holdCardPick, pickCardValue, releaseCardPicks, renderCardPill, renderCardProps } from '../shared/cardBody';
import type { CardPropRow, CardPropsHost } from '../shared/cardBody';
import { CalendarTaskSource } from './calendarTasks';
import type { CalendarTask } from './calendarTasks';
import { openPeriodPicker } from './calendarPeriodPicker';
import { countOverdue, openOverdueList, overdueTasks } from './calendarOverdue';
import { t, translateChoices } from '../shared/i18n';

/** `.base` 파일의 `views[].type` 에 그대로 기록된다. 바꾸면 기존 `.base` 가 뷰를 못 찾는다. */
export const PLUS_CALENDAR_VIEW_TYPE = 'bases-plus-calendar';

/**
 * 날짜 속성 키는 **타임라인과 같은 이름**이다 — 한 base 에서 뷰 종류를 바꿔도 고른 속성이 살아 있다.
 * 이 둘은 화면을 조정하는 옵션이 아니라 화면이 성립하는 조건이라 옵션 맨 위에 온다(디자인 F).
 */
const START_DATE_KEY = 'startDate';
const END_DATE_KEY = 'endDate';
/** 월·주 전환. `view` 는 `.base` 의 예약 이름과 헷갈리므로 접두사를 붙인다. */
const MODE_KEY = 'calendarView';
const ITEMS_PER_DAY_KEY = 'itemsPerDay';
const WEEK_START_KEY = 'weekStart';
const WRAP_KEY = 'wrapItems';
const SHOW_TASKS_KEY = 'showTasks';
/** 칩 제목 앞에 서는 체크박스 속성(마스터 1차 요청 — "title prefix"). */
const CHECKBOX_KEY = 'checkboxProperty';
/** 체크박스 속성이 **없는 노트**에도 체크박스를 세울지(마스터 2차 11번 하위). */
const CHECKBOX_MISSING_KEY = 'checkboxWhenMissing';
/** 칩에서 값을 바로 고르는 목록 속성(마스터 1차 요청 — 예 `status`). */
const LIST_KEY = 'listProperty';
/** 속성 줄을 이름과 함께 볼지, 값만 한 줄로 볼지(마스터 2차 10번). */
const PROPERTY_DISPLAY_KEY = 'propertyDisplay';
/** 값이 빈 속성도 줄을 세울지(마스터 2차 10번). */
const SHOW_EMPTY_KEY = 'showEmptyProperties';
/** 열기 방식은 표와 **같은 키**다 — 뷰를 바꿔도 고른 방식이 그대로 산다. */
const OPEN_MODE_KEY = 'openMode';
/** 태스크 칩에 그 태스크가 든 노트 이름을 덧붙일지(1.2 요구 28 · 마스터 답 14번 ⓐ). 기본은 끔 — 지금 화면이다. */
const TASK_NOTE_KEY = 'taskNoteName';

const DEFAULT_ITEMS_PER_DAY = 3;
/** 끈 직후 이만큼은 클릭을 열기로 보지 않는다. 사람 손으로는 구분되지 않는 길이다. */
const CLICK_AFTER_DRAG_MS = 250;
/**
 * 제목 옮기기에서 클릭과 끌기를 가르는 거리 — **타임라인 몸통과 같은 3px** 이다(`timelineView.ts` `DRAG_THRESHOLD`).
 * 칸이 바뀌었는지만 보면 칸 경계 위에서 누른 손이 2px 떨려도 하루 옮기기가 되어 노트가 안 열렸다(교차 검토 지적 1).
 */
const MOVE_THRESHOLD = 3;
/** 주 보기는 `+N` 없이 전부 보여 주고 줄을 최소 이만큼 잡는다(마스터 1차 요청). */
const WEEK_MIN_LANES = 7;

const NOTICE_NEEDS_START = 'Choose a start date property to draw the calendar.';
/** 임베드에서 잘릴 때의 권고. 한 주는 1행이라 어디에 넣어도 잘리지 않는다(디자인 A4). */
const NOTICE_EMBED_TALLER =
	'This calendar is taller than the embed. Set a height on the embed or use week view.';

/** 태스크 상태 글리프. 상태를 색이 아니라 **글리프가 말한다**(디자인 D2). */
/** 글리프는 칸반 카드와 같은 것을 쓴다 — 같은 성격은 같은 모습이다. */
const TASK_GLYPHS = CARD_GLYPHS;

/** 속성 줄 표시 방식. 우리 컨트롤 이름이라 영어다(확정 D3-B). */
const PROPERTY_DISPLAY_CHOICES: Record<string, string> = {
	names: 'Name and value',
	values: 'Values only',
};

/** 칩 안에서 **바로 고칠 수 있는 타입**(마스터 2차 10번). 나머지는 값을 보여 주기만 한다. */

/** 주 하나가 그리드로 선다 — **줄이 곧 행**이라 같은 줄의 높이가 구조적으로 하나가 된다(1차 16·22번). */
interface WeekEl {
	el: HTMLElement;
	/** 배경·상태(오늘·주말·달 밖)를 지는 칸. 줄 전체를 가로질러 깔린다. */
	days: HTMLElement[];
	heads: DayHead[];
	slots: SlotEl[];
	/** 칸별 `+N`. 7개를 풀로 들고 필요한 칸만 보인다. */
	mores: HTMLElement[];
	/** 이 주가 기간에서 몇 번째인가 — `+N` 이 어느 줄을 펼칠지 정한다. */
	index: number;
	/** 이 주의 첫 날 — 포인터가 선 칸을 날짜로 되돌린다(주 경계를 넘는 드래그). */
	firstDate: Date | null;
}

/** 날짜 숫자와 추가 버튼 — **항목이 있든 없든 같은 자리**에 선다(마스터 1차 19번). */
interface DayHead {
	el: HTMLElement;
	numEl: HTMLElement;
	addEl: HTMLElement;
	date: Date | null;
}

interface SlotEl {
	el: HTMLElement;
	/** 파일 칩. 속성을 켜면 카드처럼 자란다(1차 요청 — 이름·값 목록이 칩 **안**에). */
	itemEl: HTMLElement;
	headEl: HTMLElement;
	checkEl: HTMLElement;
	/** 제목 앞자리가 체크박스가 아닐 때 서는 알약(1.1 달력-5). 둘 중 하나만 보인다. */
	leadPillEl: HTMLElement;
	itemTextEl: HTMLElement;
	pillEl: HTMLElement;
	propsEl: HTMLElement;
	/** 속성 줄 풀. 갱신마다 다시 만들지 않는다(성2). */
	propRows: PropRow[];
	/** 기간 끝단 손잡이. **실제 시작·끝 조각에만** 보인다 — 주 경계에서 잘린 쪽은 그 끝이 아니다. */
	startHandleEl: HTMLElement;
	endHandleEl: HTMLElement;
	/** 태스크 줄(배경 없는 평면). */
	taskEl: HTMLElement;
	markEl: HTMLElement;
	taskTextEl: HTMLElement;
	/** 태스크가 든 노트 이름(1.2 요구 28). 옵션을 켜야 선다. */
	taskNoteEl: HTMLElement;
	item: CalendarItem | null;
	/** 이번 갱신에 이 슬롯이 잡은 자리 — 끝단 드래그가 미리보기를 이 값에서 만든다. */
	placement: CalendarPlacement | null;
	/** 이 슬롯이 속한 주의 첫 날 — 끌어서 얻은 칸 번호를 날짜로 되돌린다. */
	weekStart: Date | null;
}

/** 칩 안 속성 한 줄 — 칸반 카드와 같은 모듈이 만들고 채운다. */
type PropRow = CardPropRow;

/**
 * 드래그 한 번. 계약은 타임라인 그대로다 — 하루 스냅·Esc 취소·놓을 때 한 번 저장.
 *
 * **요소가 아니라 항목 id 를 잡는다.** 미리보기가 그리드를 다시 배치하면 슬롯 요소는 풀에서 다른 항목을
 * 맡게 되므로, 요소를 들고 있으면 놓는 순간 엉뚱한 노트에 쓴다(3차 11번 ⓐ 계열의 사고).
 */
interface ItemDrag {
	itemId: string;
	/**
	 * `start`·`end` 는 끝단 손잡이, `move` 는 제목을 잡고 통째로 옮기기다(1.2 확인 시트 요청 — "제목을 잡고 이동시키면
	 * 제목 기준으로 날짜가 이동"). 옮기기는 잡은 칸에서 몇 칸 갔는지만큼 시작과 종료를 함께 민다.
	 */
	kind: 'start' | 'end' | 'move';
	pointerId: number;
	fromStart: Date;
	fromEnd: Date;
	/** 옮기기에서 누른 칸의 날짜. 놓은 칸과의 차이가 옮길 날 수다. 손잡이 끌기에서는 쓰지 않는다. */
	grabDay: Date | null;
	/** 누른 자리. 옮기기는 여기서 `MOVE_THRESHOLD` 를 넘기 전까지 클릭이다. */
	originX: number;
	originY: number;
	/** 옮기기에서 종료도 함께 미는가 — 노트에 종료 값이 실제로 있을 때만이다(오늘까지 늘린 끝은 값이 아니다). */
	moveEnd: boolean;
	moved: boolean;
	detachKeys: () => void;
}

/**
 * 달력 — **새로 그리는 것은 7열 그리드와 칸 안 배치뿐이다**(디자인 결론).
 * 막대·오늘 틴트는 타임라인에서, 이동 버튼·열기·속성 렌더·안내 띠는 표에서 가져온다.
 *
 * 표를 상속하지 않는다. 달력은 열 헤더·행·그룹·페이징을 하나도 쓰지 않아(E) 상속하면 쓰지 않는 DOM 이
 * 통째로 따라온다. 대신 **모듈을 계승한다** — 열기(`openTarget`)·값 렌더(`renderValue`)·안내 띠와 오류
 * 줄(`viewShell`)·날짜 문자열(`dateText`)·화면 언어와 첫 요일(`timelineAxis`)이 전부 확정분 그대로다.
 *
 * 그리드의 단위는 **칸이 아니라 주**다. 칸마다 항목을 쌓으면 같은 줄의 높이가 칸마다 따로 정해져
 * 막대가 어긋난다(마스터 1차 16·22번). 줄을 그리드 행으로 두면 높이가 구조적으로 하나가 된다.
 */
export class PlusCalendarView extends BasesView {
	type = PLUS_CALENDAR_VIEW_TYPE;

	private readonly containerEl: HTMLElement;
	private readonly rootEl: HTMLElement;
	private readonly calendarEl: HTMLElement;
	private readonly periodEl: HTMLElement;
	private readonly colorButtonEl: HTMLElement;
	private readonly overdueButtonEl: HTMLElement;
	private readonly modeEls = new Map<CalendarMode, HTMLElement>();
	private readonly noticeEl: HTMLElement;
	private readonly weekdaysEl: HTMLElement;
	private readonly gridEl: HTMLElement;
	private readonly errorEl: HTMLElement;
	private readonly weekdayEls: HTMLElement[] = [];
	private readonly weekEls: WeekEl[] = [];

	/** 보고 있는 기간. **저장하지 않는다** — 보는 위치이지 뷰 설정이 아니다(페이지 번호와 같은 판단). */
	private anchor: Date | null = null;
	/**
	 * 펼친 줄들. **여러 줄을 함께 펼칠 수 있다**(마스터 1차 9번 — 앞서 펼친 줄이 접힐 필요는 없다).
	 * 저장하지 않고 기간을 옮기면 풀린다.
	 */
	private readonly expandedWeeks = new Set<number>();

	/** 속성 목록 모듈이 뷰에게 받는 것들. 리스너는 뷰가 등록해 unload 때 함께 떨어진다. */
	private readonly cardProps: CardPropsHost;

	private readonly taskSource: CalendarTaskSource;
	private taskMap = new Map<string, CalendarTask[]>();
	/** 태스크를 한 번이라도 모았는가. 모으기 전에는 지난 태스크 수를 모른다 — 점을 "없음"으로 그리지 않는다(함정 C). */
	private tasksLoaded = false;
	/** 마지막으로 태스크를 모은 쿼리 결과. 결과가 갈리면 다시 모은다. */
	private taskData: unknown = null;
	private taskRun = 0;

	/** 진행 중인 드래그. 하나뿐이다. */
	private drag: ItemDrag | null = null;
	/**
	 * 끈 제스처가 끝난 시각. 그 직후의 클릭은 열기로 새지 않게 무시한다.
	 *
	 * **스스로 풀리는 값이라야 한다.** 한 번 세우고 클릭에서 내리는 표식으로 두면, 그 클릭이 우리 슬롯이
	 * 아니라 캡처를 쥔 루트로 갈 때 표식이 남아 **다음번 진짜 클릭을 삼킨다**(열기가 조용히 죽는다).
	 */
	private dragEndedAt = 0;
	/** 마지막 갱신에 그린 것들. 미리보기가 값을 다시 읽지 않고 이 배열만 고쳐 다시 배치한다. */
	private lastItems: CalendarItem[] = [];
	private lastPeriod: CalendarPeriod | null = null;
	private lastMode: CalendarMode = 'month';

	/**
	 * 클릭·우클릭이 그 항목의 파일을 찾는 통로. 항목은 계산 층이 만들어 파일을 모른다.
	 * **base 결과의 모든 노트**를 담는다 — 시작 날짜가 없는 노트도 그 본문의 태스크는 달력에 서므로 열 수 있어야 한다.
	 */
	private readonly entries = new Map<string, BasesEntry>();
	private readonly taskFiles = new Map<string, string>();

	constructor(controller: QueryController, containerEl: HTMLElement) {
		super(controller);

		this.containerEl = containerEl;
		this.rootEl = containerEl.createDiv({ cls: 'bases-plus-view is-calendar' });
		this.calendarEl = this.rootEl.createDiv({ cls: 'bases-plus-calendar' });

		/*
		 * 머리 — 기간 이름과 그것을 바꾸는 컨트롤은 한 묶음이다(확정 1). **그 묶음째 오른쪽으로 간다**
		 * (1.1 달력-7): 컨트롤이 한쪽에 모여 눈이 한 번만 이동한다. 확정 1 은 지켜진다 —
		 * 둘을 떼지 않고 자리만 옮겼다.
		 */
		const headEl = this.calendarEl.createDiv({ cls: 'bases-plus-cal-head' });
		// 오른쪽 끝 컨트롤은 한 상자에 묶는다 — 팔레트가 감춰져도 세그먼트 자리가 흔들리지 않는다.
		const toolsEl = headEl.createDiv({ cls: 'bases-plus-cal-tools' });
		// 이름을 누르면 년·월을 고른다(마스터 1차 요청). 누를 수 있는 것이라 버튼 어휘를 쓴다.
		this.periodEl = toolsEl.createEl('button', {
			cls: 'bases-plus-cal-period',
			attr: { type: 'button', 'aria-label': t('Choose month') },
		});
		this.registerDomEvent(this.periodEl, 'click', () => this.pickPeriod());

		const navEl = toolsEl.createDiv({ cls: 'bases-plus-cal-nav' });
		this.createNavButton(navEl, 'lucide-chevron-left', t('Previous period'), () => this.step(-1));
		// 문구 버튼은 확정분 `Show all (N)` 과 같은 어휘다 — 같은 성격이라 같은 모습이어야 한다.
		const todayEl = navEl.createEl('button', {
			cls: 'bases-plus-group-more bases-plus-cal-today',
			text: t('Today'),
			attr: { type: 'button' },
		});
		this.registerDomEvent(todayEl, 'click', () => this.goToday());
		this.createNavButton(navEl, 'lucide-chevron-right', t('Next period'), () => this.step(1));

		/*
		 * 색표 진입점 — 공개 뷰 옵션에 버튼 종류가 없어(타임라인이 푸터에 둔 것과 같은 사정) 머리에 둔다.
		 * `Color by` 가 비면 고를 값이 없어 버튼 자체를 감춘다.
		 */
		this.colorButtonEl = toolsEl.createEl('button', {
			cls: 'bases-plus-cal-tool clickable-icon',
			attr: { type: 'button', 'aria-label': t('Item colors') },
		});
		setIcon(this.colorButtonEl, 'lucide-palette');
		this.registerDomEvent(this.colorButtonEl, 'click', (evt) => {
			evt.preventDefault();
			this.openItemColors();
		});

		// 두 개짜리 세그먼트라 드롭다운을 쓰지 않는다(A2).
		const modesEl = toolsEl.createDiv({ cls: 'bases-plus-cal-modes' });
		for (const mode of ['month', 'week'] as CalendarMode[]) {
			const el = modesEl.createEl('button', {
				cls: 'bases-plus-cal-mode',
				text: t(CALENDAR_MODE_CHOICES[mode]),
				attr: { type: 'button' },
			});
			this.registerDomEvent(el, 'click', () => this.setMode(mode));
			this.modeEls.set(mode, el);
		}

		/*
		 * 지난 미완료 태스크(1.2 요구 30) — 머리 오른쪽 끝의 아이콘 버튼. 그런 태스크가 있으면 **점**이 붙고, 누르면 목록이
		 * 뜬다. 보이는 항목에 태스크가 없으면(`Items shown` 이 파일만) 버튼째 감춘다. 팔레트와 같은 아이콘 버튼 어휘다.
		 */
		this.overdueButtonEl = toolsEl.createEl('button', {
			cls: 'bases-plus-cal-tool bases-plus-cal-overdue clickable-icon',
			attr: { type: 'button', 'aria-label': t('Overdue tasks') },
		});
		setIcon(this.overdueButtonEl, 'lucide-list-todo');
		this.overdueButtonEl.hide();
		this.registerDomEvent(this.overdueButtonEl, 'click', (evt) => {
			evt.preventDefault();
			this.openOverdue();
		});

		this.noticeEl = createNoticeEl(this.calendarEl);
		this.weekdaysEl = this.calendarEl.createDiv({ cls: 'bases-plus-cal-weekdays' });
		this.gridEl = this.calendarEl.createDiv({ cls: 'bases-plus-cal-grid' });
		this.errorEl = createErrorEl(this.rootEl);

		/*
		 * **드래그의 이동·놓기는 뷰 루트가 받는다.** 손잡이에 걸면 미리보기가 그리드를 다시 배치하는 순간
		 * 그 요소가 부모에 다시 붙어 실물 DOM 이 포인터 캡처를 암묵 해제한다 — 그 뒤로는 이동도 놓기도
		 * 손잡이로 오지 않아 **마우스를 떼도 드래그가 안 끝났다**(4차 4·5번 · 재현으로 확정).
		 * 루트는 갱신에서 다시 붙지 않으므로 캡처가 제스처 내내 살아 있다.
		 */
		this.registerDomEvent(this.rootEl, 'pointermove', (evt) => this.onDragMove(evt));
		this.registerDomEvent(this.rootEl, 'pointerup', (evt) => this.onDragEnd(evt));
		this.registerDomEvent(this.rootEl, 'pointercancel', () => this.cancelDrag());
		// 캡처를 잃으면(창 밖으로 나가거나 다른 창이 가져가면) 끄는 것을 끝낸다 — 갇힌 드래그를 안 만든다.
		this.registerDomEvent(this.rootEl, 'lostpointercapture', () => this.cancelDrag());

		// Tasks 캐시가 갱신되면 다시 모은다 — 우리 화면이 그 플러그인보다 오래된 상태로 남지 않게.
		this.taskSource = new CalendarTaskSource(this.app, () => {
			this.taskData = null;
			this.onDataUpdated();
		});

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
	}

	onunload(): void {
		if (this.drag) this.finishDrag(false);
		this.taskSource.unload();
		this.rootEl.remove();
		this.weekEls.length = 0;
	}

	onDataUpdated(): void {
		// 네이티브 뷰 3종이 모두 여기서 is-loading 을 뗀다. 빠뜨리면 로딩 표시가 남는다.
		this.containerEl.removeClass('is-loading');

		try {
			this.render();
			this.errorEl.hide();
		} catch (error) {
			console.error('Bases Plus: rendering the calendar failed.', error);
			showViewError(this.errorEl);
		}
	}

	private render(): void {
		const locale = screenLanguage();
		const weekStart = this.getWeekStart(locale);
		const today = atMidnight(new Date());
		const mode = this.getMode();
		/*
		 * 보고 있는 자리는 **기간의 시작이 아니라 그 안의 날짜**다. 그릴 때마다 기간 시작으로 내리면
		 * 월→주 전환이 오늘이 든 주가 아니라 **그 달 1일이 든 주**로 뛰고(8월 10일에서 7월 26일 주가 떴다),
		 * 다시 월로 돌아올 때 지난달이 된다. 기간 경계로 내리는 것은 이동할 때뿐이다(`shiftPeriod`).
		 */
		const period = buildPeriod(this.anchor ?? today, mode, weekStart, today, locale);
		if (this.anchor === null) this.anchor = today;

		const startProperty = this.readProperty(START_DATE_KEY);
		const items = this.collectItems(startProperty, this.readProperty(END_DATE_KEY));

		this.lastItems = items;
		this.lastPeriod = period;
		this.lastMode = mode;

		this.syncHead(period, mode);
		this.syncWeekdays(weekStart, locale);
		this.syncGrid(period, items, mode);
		// 안내는 그리드를 세운 뒤에 정한다 — 임베드에서 잘리는지는 높이를 만들어 봐야 안다(A4).
		syncNoticeEl(this.noticeEl, startProperty === null ? NOTICE_NEEDS_START : this.embedNotice());
		this.ensureTasks();
	}

	// ── 머리 ────────────────────────────────────────────────────────────────────────

	private syncHead(period: CalendarPeriod, mode: CalendarMode): void {
		this.periodEl.setText(period.title);
		this.modeEls.forEach((el, key) => el.toggleClass('is-active', key === mode));
		this.calendarEl.toggleClass('is-week', mode === 'week');
		this.calendarEl.toggleClass('is-wrap', this.config.get(WRAP_KEY) === true);
		this.syncOverdue();
	}

	/**
	 * 지난 미완료 버튼(1.2 요구 30). 태스크를 안 보이면 버튼이 없고, 보이면 늘 서되 **그런 태스크가 있을 때만 점**이 붙는다.
	 * 개수는 툴팁에 싣는다 — 점은 있다·없다만 말한다.
	 */
	private syncOverdue(): void {
		if (!this.showTasks()) {
			this.overdueButtonEl.hide();
			this.overdueButtonEl.removeClass('has-overdue');
			return;
		}

		const count = this.tasksLoaded ? countOverdue(this.taskMap, atMidnight(new Date())) : 0;

		this.overdueButtonEl.show();
		this.overdueButtonEl.toggleClass('has-overdue', count > 0);
		this.overdueButtonEl.setAttr(
			'aria-label',
			count > 0 ? t('Overdue tasks ({{count}})', { count }) : t('Overdue tasks')
		);
	}

	private allTasks(): CalendarTask[] {
		const out: CalendarTask[] = [];
		this.taskMap.forEach((tasks) => out.push(...tasks));

		return out;
	}

	private openOverdue(): void {
		openOverdueList({
			app: this.app,
			locale: screenLanguage(),
			tasks: overdueTasks(this.allTasks(), atMidnight(new Date())),
			noteName: (task) => this.noteNameOf(task.path),
			onOpen: (task) => {
				const file = this.entries.get(task.path)?.file;
				if (file) void openTarget(this.app, file, this.getOpenMode());
			},
		});
	}

	/** 태스크가 든 노트의 이름. 결과에서 그 노트를 못 찾으면 경로 끝을 쓴다. */
	private noteNameOf(path: string): string {
		const file = this.entries.get(path)?.file;
		if (file) return file.basename;

		const name = path.slice(path.lastIndexOf('/') + 1);

		return name.endsWith('.md') ? name.slice(0, -3) : name;
	}

	private syncWeekdays(weekStart: number, locale: string): void {
		const names = weekdayNames(weekStart, locale);

		while (this.weekdayEls.length < names.length) {
			this.weekdayEls.push(this.weekdaysEl.createDiv({ cls: 'bases-plus-cal-weekday' }));
		}

		this.weekdayEls.forEach((el, index) => el.setText(names[index] ?? ''));
	}

	private step(direction: number): void {
		const weekStart = this.getWeekStart(screenLanguage());

		this.anchor = shiftPeriod(this.anchor ?? new Date(), this.getMode(), direction, weekStart);
		// 보는 위치가 바뀌면 상태도 초기로 — 펼침은 지금 보려는 것이지 설정이 아니다(확정 2).
		this.expandedWeeks.clear();
		this.onDataUpdated();
	}

	private goToday(): void {
		this.anchor = atMidnight(new Date());
		this.expandedWeeks.clear();
		this.onDataUpdated();
	}

	private setMode(mode: CalendarMode): void {
		if (this.getMode() === mode) return;

		this.config.set(MODE_KEY, mode);
		this.expandedWeeks.clear();
		this.onDataUpdated();
	}

	/** 기간 이름을 누르면 년·월을 고른다(마스터 1차 요청). 공개 API 만 쓰는 코어 어휘의 대화상자다. */
	private pickPeriod(): void {
		const at = this.anchor ?? atMidnight(new Date());

		openPeriodPicker({
			app: this.app,
			locale: screenLanguage(),
			current: at,
			onChoose: (date) => {
				this.anchor = date;
				this.expandedWeeks.clear();
				this.onDataUpdated();
			},
		});
	}

	// ── 그리드 ──────────────────────────────────────────────────────────────────────

	private syncGrid(period: CalendarPeriod, items: CalendarItem[], mode: CalendarMode): void {
		// 주 보기는 `+N` 없이 전부 보여 준다(마스터 1차 요청).
		const limit = mode === 'week' ? Number.POSITIVE_INFINITY : this.getItemsPerDay();
		// 줄마다 전체 목록을 훑지 않는다 — 한 번 나눠 담아 두고 자기 줄 몫만 본다(성1).
		const buckets = bucketByWeek(period.weeks, items);
		const properties = this.itemProperties();
		const context = this.slotContext();

		let prevWeek: HTMLElement | null = null;

		period.weeks.forEach((days, weekIndex) => {
			const weekEl = this.getWeek(weekIndex);

			this.renderWeek(weekEl, layoutWeek(days, buckets[weekIndex] ?? [], limit), weekIndex, limit, properties, context, mode);
			// 제자리면 옮기지 않는다 — 누르는 사이 다시 그려 칩이 옮겨지면 뗄 때 click 이 안 와 노트가 안 열린다(1.2 요구 24).
			placeAfter(this.gridEl, weekEl.el, prevWeek);
			prevWeek = weekEl.el;
		});

		/*
		 * 풀에 남은 주는 **데이터도 비운다**(첫 날짜·칸의 항목). 찾기(`dayAt`·`slotFor`)가 요소의 `.hidden` 을
		 * 보면 안 된다 — 실물 `hide()` 는 `style.display` 만 바꿔 `.hidden` 이 늘 거짓이다(1.15.0 enhance.js).
		 */
		for (let i = period.weeks.length; i < this.weekEls.length; i++) {
			const week = this.weekEls[i];
			week.firstDate = null;
			for (const slot of week.slots) {
				// 감추는 칩의 열린 값 고르기는 쓰지 않고 닫는다(칸반 카드와 같은 카드 모듈 규칙).
				releaseCardPicks([slot.pillEl, slot.leadPillEl, ...slot.propRows.map((row) => row.valueEl)]);
				slot.item = null;
			}
			week.el.hide();
		}
	}

	private renderWeek(
		week: WeekEl,
		layout: ReturnType<typeof layoutWeek>,
		index: number,
		limit: number,
		properties: BasesPropertyId[],
		context: SlotContext,
		mode: CalendarMode
	): void {
		const expanded = this.expandedWeeks.has(index);
		const visibleLanes = expanded ? layout.laneCount : Math.min(layout.laneCount, limit);
		const hasMore = !expanded && layout.hidden.some((count) => count > 0);
		const laneRows = mode === 'week' ? Math.max(WEEK_MIN_LANES, visibleLanes) : visibleLanes + (hasMore ? 1 : 0);

		week.el.show();
		week.index = index;
		week.firstDate = layout.days[0]?.date ?? null;
		week.el.toggleClass('is-expanded', expanded);
		/*
		 * 행을 **명시적으로** 세운다. 배경 칸이 `grid-row: 1 / -1` 로 줄 전체를 덮어야 하는데,
		 * `-1` 은 명시적 그리드의 마지막 선이라 자동 행만 있으면 첫 행에서 끝난다.
		 * 마지막 한 줄은 아래 여백이다 — 컨테이너 padding 으로 주면 배경 칸이 거기까지 안 닿는다.
		 */
		week.el.setCssStyles({
			/*
			 * 마지막 한 줄은 아래 여백이자 **남는 높이를 먹는 자리**다(`minmax(4px, 1fr)`). 고정 4px 로 두면
			 * `min-height` 로 생긴 여유가 어느 행에도 안 들어가 배경 칸이 주 바닥까지 못 닿고 격자색이 비친다.
			 */
			gridTemplateRows: `auto repeat(${Math.max(1, laneRows)}, ${laneTrack(mode)}) minmax(var(--size-2-2), 1fr)`,
		});

		for (let col = 0; col < week.days.length; col++) {
			const day = layout.days[col];

			week.days[col].toggleClass('is-today', !!day?.today);
			week.days[col].toggleClass('is-outside', !!day?.outside);
			week.days[col].toggleClass('is-weekend', !!day?.weekend);

			const head = week.heads[col];
			head.date = day?.date ?? null;
			head.numEl.setText(day ? String(day.date.getDate()) : '');
			// 배경 칸과 날짜 줄은 형제라 CSS 가 서로를 못 본다 — 같은 표식을 양쪽에 붙인다.
			head.el.toggleClass('is-today', !!day?.today);
			head.el.toggleClass('is-outside', !!day?.outside);
		}

		let used = 0;
		// 칩은 배경 칸·날짜 줄·`+N` 단추 뒤에 선다(만든 차례) — 그 마지막 단추 다음부터 세운다.
		let prevSlot: HTMLElement = week.mores[week.mores.length - 1];
		for (const placement of layout.placements) {
			if (placement.lane >= visibleLanes) continue;

			const slot = this.getSlot(week, used++);

			this.renderSlot(slot, placement, properties, context, layout.days[0].date);
			placeAfter(week.el, slot.el, prevSlot);
			prevSlot = slot.el;
		}

		for (let i = used; i < week.slots.length; i++) {
			const hidden = week.slots[i];
			releaseCardPicks([hidden.pillEl, hidden.leadPillEl, ...hidden.propRows.map((row) => row.valueEl)]);
			week.slots[i].item = null;
			week.slots[i].el.hide();
		}

		for (let col = 0; col < week.mores.length; col++) {
			const count = layout.hidden[col] ?? 0;
			const moreEl = week.mores[col];

			if (!hasMore || count === 0) {
				moreEl.hide();
				continue;
			}

			moreEl.show();
			moreEl.setText(`+${count}`);
			moreEl.setCssStyles({ gridColumn: `${col + 1}`, gridRow: `${visibleLanes + 2}` });
		}
	}

	private getWeek(index: number): WeekEl {
		while (this.weekEls.length <= index) this.weekEls.push(this.createWeek(this.weekEls.length));

		this.weekEls[index].el.show();

		return this.weekEls[index];
	}

	private createWeek(index: number): WeekEl {
		const el = this.gridEl.createDiv({ cls: 'bases-plus-cal-week' });
		const week: WeekEl = { el, days: [], heads: [], slots: [], mores: [], index, firstDate: null };

		for (let col = 0; col < 7; col++) {
			const dayEl = el.createDiv({ cls: 'bases-plus-cal-day' });
			// 열만 칸마다 다르다 — 줄 전체를 덮는 `grid-row: 1 / -1` 은 고정 값이라 클래스가 준다(styles.css, 공식 lint).
			dayEl.setCssStyles({ gridColumn: `${col + 1}` });
			week.days.push(dayEl);
		}

		for (let col = 0; col < 7; col++) {
			const headEl = el.createDiv({ cls: 'bases-plus-cal-dayhead' });
			// 첫 줄(`grid-row: 1`)은 고정 값이라 클래스가 준다.
			headEl.setCssStyles({ gridColumn: `${col + 1}` });

			const head: DayHead = {
				el: headEl,
				numEl: headEl.createDiv({ cls: 'bases-plus-cal-daynum' }),
				addEl: headEl.createEl('button', {
					cls: 'bases-plus-cal-add',
					attr: { type: 'button', 'aria-label': t('New item on this day') },
				}),
				date: null,
			};
			setIcon(head.addEl, 'lucide-plus');
			// 항목이 있든 없든 **같은 자리**에 선다 — 빈 칸에만 있으면 바쁜 날에 손이 갈 곳이 없다(1차 19번).
			this.registerDomEvent(head.addEl, 'click', (evt) => {
				evt.preventDefault();
				evt.stopPropagation();
				if (head.date) void this.addItem(head.date);
			});

			week.heads.push(head);
		}

		for (let col = 0; col < 7; col++) {
			const moreEl = el.createEl('button', { cls: 'bases-plus-cal-more', attr: { type: 'button' } });
			moreEl.hide();
			// 펼치면 되접는 단추를 두지 않는다 — 초기화는 기간 이동으로 충분하다(마스터 1차 8번).
			this.registerDomEvent(moreEl, 'click', (evt) => {
				evt.preventDefault();
				evt.stopPropagation();
				this.expandedWeeks.add(week.index);
				this.onDataUpdated();
			});
			week.mores.push(moreEl);
		}

		return week;
	}

	private getSlot(week: WeekEl, index: number): SlotEl {
		while (week.slots.length <= index) week.slots.push(this.createSlot(week));

		return week.slots[index];
	}

	private createSlot(week: WeekEl): SlotEl {
		const el = week.el.createDiv({ cls: 'bases-plus-cal-slot' });
		const itemEl = el.createDiv({ cls: 'bases-plus-cal-item' });
		const headEl = itemEl.createDiv({ cls: 'bases-plus-cal-item-head' });
		const taskEl = el.createDiv({ cls: 'bases-plus-cal-task' });
		const slot: SlotEl = {
			el,
			itemEl,
			headEl,
			checkEl: headEl.createEl('button', {
				cls: 'bases-plus-cal-check-box',
				attr: { type: 'button', 'aria-label': t('Toggle checkbox') },
			}),
			/*
			 * 제목 앞이 체크박스가 아닐 때 서는 알약(1.1 달력-5). 오른쪽 값 알약과 **같은 그림·같은 동작**이고
			 * 폭 상한만 좁다 — 왼쪽이 길면 제목이 통째로 사라진다.
			 *
			 * 클래스는 따로 둔다. 같은 클래스를 두 자리에 쓰면 "값 알약"을 가리키는 선택자가 둘을 다 잡아
			 * 어느 쪽을 잰 것인지 알 수 없게 된다(하네스·프리뷰 probe 가 그 자리를 이름으로 찾는다).
			 */
			leadPillEl: headEl.createEl('button', {
				cls: 'bases-plus-cal-lead-pill',
				attr: { type: 'button', 'aria-label': t('Change value') },
			}),
			itemTextEl: headEl.createSpan({ cls: 'bases-plus-cal-item-text' }),
			pillEl: headEl.createEl('button', {
				cls: 'bases-plus-cal-item-pill',
				attr: { type: 'button', 'aria-label': t('Change value') },
			}),
			propsEl: itemEl.createDiv({ cls: 'bases-plus-cal-item-props' }),
			propRows: [],
			startHandleEl: itemEl.createDiv({ cls: 'bases-plus-cal-handle mod-start' }),
			endHandleEl: itemEl.createDiv({ cls: 'bases-plus-cal-handle mod-end' }),
			taskEl,
			markEl: taskEl.createSpan({ cls: 'bases-plus-cal-check' }),
			taskTextEl: taskEl.createSpan({ cls: 'bases-plus-cal-task-text' }),
			taskNoteEl: taskEl.createSpan({ cls: 'bases-plus-cal-task-note' }),
			item: null,
			placement: null,
			weekStart: null,
		};

		taskEl.hide();
		slot.taskNoteEl.hide();
		slot.checkEl.hide();
		slot.leadPillEl.hide();
		slot.pillEl.hide();
		slot.propsEl.hide();
		slot.startHandleEl.hide();
		slot.endHandleEl.hide();

		this.bindHandle(slot, slot.startHandleEl, 'start');
		this.bindHandle(slot, slot.endHandleEl, 'end');
		/*
		 * 제목을 잡고 끌면 통째로 옮긴다(1.2 확인 시트 요청). **제목 글자만** 잡는다 — 그 밖의 몸통은 지금처럼 누르면
		 * 열리기만 한다(C6 의 몸통 끌기 취소는 그대로다). 누르기만 하고 날짜가 안 바뀌면 클릭이라 노트가 열린다.
		 */
		this.registerDomEvent(slot.itemTextEl, 'pointerdown', (evt) => this.onMoveStart(slot, evt));

		// 리스너는 요소를 만들 때 한 번만 건다. 갱신마다 걸면 등록이 누적된다(성2).
		this.registerDomEvent(el, 'click', (evt) => {
			// 끈 직후의 클릭은 삼킨다 — 끌어 놓고 노트가 열리면 안 된다.
			if (Date.now() - this.dragEndedAt < CLICK_AFTER_DRAG_MS) return;

			const file = this.fileOf(slot.item);
			if (!file) return;
			// 수식어·보조 버튼 클릭은 코어 링크 동작에 그대로 넘긴다.
			if (evt.button !== 0 || evt.metaKey || evt.ctrlKey || evt.shiftKey || evt.altKey) return;

			evt.preventDefault();
			evt.stopPropagation();
			void openTarget(this.app, file, this.getOpenMode());
		});
		this.registerDomEvent(el, 'contextmenu', (evt) => {
			const file = this.fileOf(slot.item);
			if (evt.defaultPrevented || !file) return;

			evt.preventDefault();
			const menu = new Menu();
			addOpenItem(menu, this.app, file, this.getOpenMode());
			menu.showAtMouseEvent(evt);
		});
		/*
		 * 호버하면 **같은 항목의 조각이 전부** 물든다(마스터 1차 요청 — "그 대상이 어떤 건지 나타낼 수
		 * 있도록"). 한 주 안에서는 막대가 한 요소지만 주를 넘으면 주마다 조각이 하나씩 생긴다.
		 */
		this.registerDomEvent(el, 'pointerenter', () => this.highlight(slot.item?.id ?? null));
		this.registerDomEvent(el, 'pointerleave', () => this.highlight(null));

		this.registerDomEvent(slot.checkEl, 'click', (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
			void this.toggleCheck(slot.item);
		});
		this.registerDomEvent(slot.pillEl, 'click', (evt) => this.pickPillValue(slot, LIST_KEY, evt));
		// 제목 앞 알약도 **그 자리에서 고친다** — 오른쪽 알약과 같은 메뉴다(1.1 달력-5).
		this.registerDomEvent(slot.leadPillEl, 'click', (evt) => this.pickPillValue(slot, CHECKBOX_KEY, evt));

		return slot;
	}

	/**
	 * 손잡이는 **누르기만** 받는다. 끄는 동안의 이동·놓기는 뷰 루트가 받는다 —
	 * 미리보기가 그리드를 다시 배치하면 이 요소는 부모에 다시 붙고, 그 순간 실물 DOM 이
	 * 포인터 캡처를 암묵 해제해 여기로는 아무 이벤트도 오지 않는다(4차 4·5번의 원인).
	 */
	private bindHandle(slot: SlotEl, el: HTMLElement, kind: ItemDrag['kind']): void {
		this.registerDomEvent(el, 'pointerdown', (evt) => this.onDragStart(slot, kind, evt));
		// 끈 뒤에도 클릭이 뒤따른다 — 손잡이 위 클릭이 열기로 새지 않게 여기서 끊는다.
		this.registerDomEvent(el, 'click', (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
		});
	}

	private renderSlot(
		slot: SlotEl,
		placement: CalendarPlacement,
		properties: BasesPropertyId[],
		context: SlotContext,
		weekStart: Date
	): void {
		const { item } = placement;

		slot.item = item;
		slot.placement = placement;
		slot.weekStart = weekStart;
		slot.el.show();
		slot.el.setAttr('data-item', item.id);
		// 줄이 곧 행이다 — 걸친 칸을 가로지르는 한 요소라 칸 경계에서 끊기지 않는다(1차 16번).
		slot.el.setCssStyles({
			gridColumn: `${placement.from + 1} / ${placement.to + 2}`,
			gridRow: `${placement.lane + 2}`,
		});

		if (item.kind === 'task') {
			slot.itemEl.hide();
			slot.taskEl.show();
			slot.markEl.setText(TASK_GLYPHS[item.status ?? 'todo'] ?? TASK_GLYPHS.todo);
			slot.taskTextEl.setText(item.label);
			slot.taskEl.toggleClass('is-done', item.status === 'done');
			slot.taskEl.toggleClass('is-cancelled', item.status === 'cancelled');
			/*
			 * 시작(🛫)부터 기한(📅)까지 이어진 태스크는 막대다(1.2 요구 26). 파일 칩과 갈리게 **채우지 않고 테두리만** 두르고,
			 * 주 경계에서 끊긴 쪽은 파일 막대처럼 각지게 한다. 하루짜리는 지금처럼 평면이다.
			 */
			const span = placement.from !== placement.to || placement.clippedStart || placement.clippedEnd;
			slot.taskEl.toggleClass('is-span', span);
			slot.taskEl.toggleClass('is-clipped-start', span && placement.clippedStart);
			slot.taskEl.toggleClass('is-clipped-end', span && placement.clippedEnd);
			// 노트 이름은 옵션을 켰을 때만(1.2 요구 28 — 기본 끔). 할 일 글이 먼저 읽히게 뒤에 옅게 붙는다.
			if (context.taskNoteName) {
				slot.taskNoteEl.show();
				slot.taskNoteEl.setText(this.noteNameOf(this.taskFiles.get(item.id) ?? ''));
			} else {
				slot.taskNoteEl.hide();
			}
			return;
		}

		slot.taskEl.hide();
		slot.itemEl.show();
		slot.itemTextEl.setText(item.label);
		slot.itemEl.toggleClass('is-clipped-start', placement.clippedStart);
		slot.itemEl.toggleClass('is-clipped-end', placement.clippedEnd);
		// 오늘까지 늘린 구간은 **끝이 값이 아니다** — 점선으로 구분하고 아래에서 손잡이도 감춘다(1.1 달력-6).
		slot.itemEl.toggleClass('is-open-ended', item.extended && !placement.clippedEnd);

		const entry = this.entries.get(item.id) ?? null;

		// 제목으로 옮길 수 있는 칩만 손 모양을 보인다 — 옮길 수 없는 칩에서 잡히는 척하지 않는다.
		slot.itemTextEl.toggleClass('is-movable', entry !== null && this.canMove(entry));
		this.paintItem(slot, entry, context);
		this.renderHandles(slot, placement);
		this.renderLead(slot, entry, context);
		this.renderPill(slot, entry, context);
		this.renderProperties(slot, entry, properties, context);
	}

	/**
	 * 칩 색 — **타임라인 막대의 산식 그대로다**(확정 8-1: 옅은 채움 + 왼쪽 3px 띠).
	 * `Color by` 도 기본 색도 안 정하면 색이 없다 — 마스터 2차 8번("기본값도 배경색이 거의 없었으면")대로
	 * 아주 옅은 바탕만 남기고 글자는 본문색이다. **기본 색을 정하면 그때부터 타임라인과 같은 모습**이다
	 * (1.1 공통-2).
	 */
	private paintItem(slot: SlotEl, entry: BasesEntry | null, context: SlotContext): void {
		const found =
			entry && context.colorProperty
				? barColorFor(entry, context.colorProperty, context.colorOrder, context.colors)
				: null;
		const color = found ?? context.defaultColor;

		slot.itemEl.toggleClass('is-tinted', color !== null);
		slot.itemEl.setCssProps({ '--bases-plus-cal-color': barColorCss(color) });
		// 띠는 **막대가 실제로 시작하는 조각에만** 선다 — 주 경계에서 잘린 쪽은 그 기간의 시작이 아니다.
		slot.itemEl.toggleClass('is-band', color !== null && !slot.itemEl.hasClass('is-clipped-start'));
	}

	/**
	 * 끝단 손잡이 — **실제 시작·끝 조각에만** 둔다(2차 요청). 주 경계에서 잘린 쪽에 손잡이를 두면
	 * 그 조각의 끝을 기간의 끝으로 착각하게 된다. 종료 속성을 안 정했으면 끝을 쓸 자리가 없어 감춘다.
	 */
	private renderHandles(slot: SlotEl, placement: CalendarPlacement): void {
		/*
		 * 쓸 자리가 없는 끝에는 손잡이를 세우지 않는다(달력 기준 429행). 정하지 않은 종료뿐 아니라 **노트 속성이 아닌**
		 * 시작·종료(파일 날짜·수식)도 같다 — 끌면 프론트매터에 그 이름의 키가 생겼다.
		 */
		const fileItem = placement.item.kind === 'file';
		const startWritable = fileItem && isEditableProperty(this.readProperty(START_DATE_KEY));
		const endWritable = fileItem && isEditableProperty(this.readProperty(END_DATE_KEY));
		/*
		 * 오늘까지 늘린 끝에는 손잡이를 두지 않는다(1.1 달력-6). 그 자리는 **실제 값이 아니라 우리가 그린 것**이라
		 * 끌면 사용자가 정하지 않은 종료일이 오늘 근처 날짜로 써진다.
		 */
		const openEnded = placement.item.extended;

		if (startWritable && !placement.clippedStart) slot.startHandleEl.show();
		else slot.startHandleEl.hide();

		if (endWritable && !openEnded && !placement.clippedEnd) slot.endHandleEl.show();
		else slot.endHandleEl.hide();
	}

	/**
	 * 속성은 칩 안에 목록으로 선다(1차 22번 수정 · 2차 10번 UI 조정).
	 *
	 * 이름과 값은 **두 열 그리드**라 줄마다 값이 같은 x 에서 시작한다 — 이름 길이가 제각각이라
	 * 흐름 배치로는 정렬이 안 맞는다(마스터 캡처의 지적). 이름을 감추면 값만 남는다(`Values only`).
	 */
	private renderProperties(
		slot: SlotEl,
		entry: BasesEntry | null,
		properties: BasesPropertyId[],
		context: SlotContext
	): void {
		// 줄을 채우는 것은 **칸반 카드와 같은 모듈**이다(칸반 기준 C2 — 같은 값을 두 화면이 다르게 그리지 않는다).
		const used = renderCardProps(this.cardProps, slot.propsEl, slot.propRows, entry, properties, {
			namesShown: context.namesShown,
			showEmpty: context.showEmpty,
		});

		if (used === 0) slot.propsEl.hide();
		else slot.propsEl.show();
	}

	private createRow(slot: SlotEl): PropRow {
		return createCardPropRow(this.cardProps, slot.propsEl);
	}

	/**
	 * 제목 앞자리(1.1 달력-5). 그 노트의 값이 **체크박스 형태면 글리프**로 서고 누르면 그 자리에서 뒤집힌다.
	 * 그 밖이면 오른쪽 값 알약과 같은 알약이 서고 누르면 값 메뉴가 뜬다 — 둘 중 하나만 보인다.
	 * 형태는 칩마다 그 노트의 값으로 가린다 — 체크박스로 등록된 속성이라도 글·목록이 적힌 노트는 알약이다(1.2 D18).
	 */
	private renderLead(slot: SlotEl, entry: BasesEntry | null, context: SlotContext): void {
		// 값 고르기가 열린 자리 — 같은 노트면 칸을 지키고, 다른 노트면 쓰지 않고 닫힌다(칸반과 같은 카드 모듈 규칙).
		if (holdCardPick(slot.leadPillEl, entry, context.lead)) {
			slot.checkEl.hide();
			slot.leadPillEl.hide();
			return;
		}

		if (!entry || !context.lead) {
			slot.checkEl.hide();
			slot.leadPillEl.hide();
			return;
		}

		const raw = readEditableValue(entry, context.lead);

		if (!isCheckboxForm(this.app, entry, context.lead)) {
			slot.checkEl.hide();
			this.fillPill(slot.leadPillEl, raw);
			return;
		}

		slot.leadPillEl.hide();
		/*
		 * **속성이 없는 노트에는 기본으로 안 세운다**(2차 11번 하위). 없는 속성 자리에 컨트롤을 두면
		 * 눌렀을 때 그 노트에 없던 키가 생긴다 — 켜는 옵션은 두되 기본은 안 만드는 쪽이다.
		 */
		if (raw === '' && !context.checkboxWhenMissing) {
			slot.checkEl.hide();
			return;
		}

		const checked = raw === 'true';

		slot.checkEl.show();
		slot.checkEl.setText(checked ? TASK_GLYPHS.done : TASK_GLYPHS.todo);
		slot.checkEl.toggleClass('is-checked', checked);
	}

	/** 값 알약 — 누르면 새 값 칸과 그 base 에 실제로 있는 값들이 뜬다. */
	private renderPill(slot: SlotEl, entry: BasesEntry | null, context: SlotContext): void {
		// 그 노트의 값이 체크박스 형태면 글리프가 선다 — 칸반 카드와 같은 공용 함수다(1.2 확인 시트 마스터 요청).
		renderCardPill(this.cardProps, slot.pillEl, entry, context.list);
	}

	/** 알약 하나를 채운다 — 제목 앞자리와 오른쪽이 **같은 글자 규칙**을 쓴다(빈 값은 `—`). */
	private fillPill(el: HTMLElement, text: string): void {
		el.show();
		el.setText(text === '' ? '—' : text);
	}

	/** 알약을 눌렀을 때 — 그 속성의 값 메뉴를 연다. 제목 앞 알약과 오른쪽 알약이 같은 길을 쓴다. */
	private pickPillValue(slot: SlotEl, key: string, evt: MouseEvent): void {
		const property = this.readProperty(key);
		const entry = slot.item ? this.entries.get(slot.item.id) : null;
		// 노트 속성이 아니면 고칠 것이 없다 — 누름을 끊지 않아 칩 누름(열기)으로 간다(칸반과 같다 · 교차 검토 지적 2).
		if (!isEditableProperty(property) || !entry) return;

		evt.preventDefault();
		evt.stopPropagation();
		this.openValueMenu(entry, property, key === LIST_KEY ? slot.pillEl : slot.leadPillEl, true);
	}

	/**
	 * 이번 갱신에 슬롯마다 필요한 값들. 슬롯 안에서 매번 config 를 읽으면 같은 답을 수백 번 구한다(성1).
	 */
	private slotContext(): SlotContext {
		const colorProperty = this.readProperty(COLOR_BY_KEY);
		const order = colorProperty ? collectValues(this.data?.data ?? [], colorProperty, Array.from(readBarColors(this.config).keys())) : [];

		return {
			lead: this.readProperty(CHECKBOX_KEY),
			checkboxWhenMissing: this.config.get(CHECKBOX_MISSING_KEY) === true,
			list: this.readProperty(LIST_KEY),
			colorProperty,
			colorOrder: order,
			colors: colorProperty ? resolveBarColors(order, readBarColors(this.config)) : new Map<string, BarColor>(),
			defaultColor: readDefaultColor(this.config),
			namesShown: this.config.get(PROPERTY_DISPLAY_KEY) !== 'values',
			showEmpty: this.config.get(SHOW_EMPTY_KEY) === true,
			taskNoteName: this.config.get(TASK_NOTE_KEY) === true,
		};
	}

	/**
	 * 색표 대화상자 — **타임라인의 그것을 그대로 연다**(같은 모듈·같은 저장 키). 두 뷰가 같은 base 에서
	 * 같은 값에 다른 색을 주면 안 된다. `Color by` 가 비어도 연다 — 기본 색 줄이 그 안에 있다(1.1 공통-2).
	 */
	private openItemColors(): void {
		const property = this.readProperty(COLOR_BY_KEY);

		openBarColorModal({
			app: this.app,
			title: property ? this.config.getDisplayName(property) : t('Item colors'),
			values: property ? collectValues(this.data?.data ?? [], property, Array.from(readBarColors(this.config).keys())) : [],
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

	private highlight(id: string | null): void {
		for (const week of this.weekEls) {
			for (const slot of week.slots) {
				slot.el.toggleClass('is-hovered', id !== null && slot.item?.id === id);
			}
		}
	}

	private async toggleCheck(item: CalendarItem | null): Promise<void> {
		const property = this.readProperty(CHECKBOX_KEY);
		const entry = item ? this.entries.get(item.id) : null;
		// 체크박스 형태가 아닌 값은 뒤집지 않는다 — 글리프가 서지 않는 자리지만 쓰는 길에서 한 번 더 막는다(칸반과 같다 · D18).
		if (!property || !entry?.file || !isCheckboxForm(this.app, entry, property)) return;

		await toggleCheckbox(this.app, entry.file, property, readEditableValue(entry, property) === 'true');
		this.onDataUpdated();
	}

	/** 값 고르기 — 칩의 알약과 속성 줄이 **같은 길**을 쓴다. */
	private openValueMenu(entry: BasesEntry, property: BasesPropertyId, el: HTMLElement, replace: boolean): void {
		// **칸반 카드와 같은 모듈**이다 — 같은 값 후보를 두 화면이 다르게 내지 않는다(맨 위가 새 값 칸).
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

	// ── 드래그 (2·3차 요청 — 타임라인 계약 그대로) ─────────────────────────────────

	/**
	 * 포인터가 선 칸의 날짜. **가로 거리만 세지 않는다** — 주가 바뀌는 세로 이동을 그렇게는 못 읽어
	 * 위 줄의 날짜로 못 올라갔다(3차 11번 ⓑ). 어느 주 위에 있는지부터 찾고 그 안에서 칸을 센다.
	 */
	private dayAt(clientX: number, clientY: number): Date | null {
		for (const week of this.weekEls) {
			if (!week.firstDate) continue;

			const box = rectOf(week.el);
			if (!box || box.width <= 0) continue;
			if (clientY < box.top || clientY > box.bottom) continue;

			// 칸 폭은 **주 폭을 일곱으로 나눈 값**이다 — 격자선(gap)까지 포함해 경계가 어긋나지 않는다.
			const column = Math.floor((clientX - box.left) / (box.width / 7));

			return shiftDays(week.firstDate, Math.min(6, Math.max(0, column)));
		}

		return null;
	}

	private slotFor(itemId: string): SlotEl | null {
		for (const week of this.weekEls) {
			for (const slot of week.slots) {
				// 감춘 칸은 항목이 비어 있다(주 안의 남는 칸·풀에 남은 주 모두) — 항목으로만 가린다.
				if (slot.item?.id === itemId) return slot;
			}
		}

		return null;
	}

	private onDragStart(slot: SlotEl, kind: ItemDrag['kind'], evt: PointerEvent): void {
		const item = slot.item;
		if (evt.button !== 0 || this.drag || !item || item.kind !== 'file') return;
		if (this.readProperty(START_DATE_KEY) === null) return;
		// 고칠 끝에 쓸 자리가 있어야 한다 — 정하지 않았거나 노트 속성이 아니면 받지 않는다(타임라인 C3 · D24).
		if (kind === 'start' && !isEditableProperty(this.readProperty(START_DATE_KEY))) return;
		if (kind === 'end' && !isEditableProperty(this.readProperty(END_DATE_KEY))) return;

		evt.preventDefault();
		evt.stopPropagation();

		this.drag = {
			itemId: item.id,
			kind,
			pointerId: evt.pointerId,
			fromStart: item.start,
			fromEnd: item.end,
			grabDay: null,
			originX: evt.clientX,
			originY: evt.clientY,
			moveEnd: false,
			moved: false,
			detachKeys: this.watchEscape(),
		};

		slot.itemEl.addClass('is-dragging');
		// 캡처는 **루트**가 쥔다 — 손잡이는 재배치에 다시 붙어 캡처를 잃는다(위 생성자 주석).
		capturePointer(this.rootEl, evt.pointerId);
	}

	/**
	 * 제목을 잡고 옮기기(1.2 확인 시트 요청). 손잡이와 달리 **누르는 순간 캡처하지 않는다** — 캡처를 쥐면 뗄 때의 click 이
	 * 루트로 가서, 제목을 누르기만 한 클릭이 노트를 못 연다. 3px 을 넘고 날짜가 바뀌는 첫 이동에서 캡처한다(`onDragMove`).
	 * 그 전의 이동은 칩·칸 위에서 일어나 루트까지 올라오므로 루트의 리스너가 그대로 받는다.
	 */
	private onMoveStart(slot: SlotEl, evt: PointerEvent): void {
		const item = slot.item;
		if (evt.button !== 0 || this.drag || !item || item.kind !== 'file') return;

		const entry = this.entries.get(item.id);
		if (!entry || !this.canMove(entry)) return;

		const grabDay = this.dayAt(evt.clientX, evt.clientY);
		if (!grabDay) return;

		// 글자 고르기가 시작되지 않게만 막는다. 전파는 두어 칩의 click(열기)이 그대로 산다.
		evt.preventDefault();

		this.drag = {
			itemId: item.id,
			kind: 'move',
			pointerId: evt.pointerId,
			fromStart: item.start,
			fromEnd: item.end,
			grabDay,
			originX: evt.clientX,
			originY: evt.clientY,
			// 종료는 **그리는 쪽이 종료로 보는 값이 있을 때만** 함께 민다(`movableEnd`).
			moveEnd: this.movableEnd(entry) !== null,
			moved: false,
			detachKeys: this.watchEscape(),
		};
	}

	/**
	 * 제목으로 옮길 수 있는가. 시작이 노트 속성이어야 하고(D24 — 파일 날짜·수식에는 쓸 자리가 없다), 종료 값이 있는 칩이면
	 * 종료도 노트 속성이어야 한다 — 시작만 옮기면 기간이 줄거나 늘어 "통째로 옮긴다" 가 아니게 된다.
	 */
	private canMove(entry: BasesEntry): boolean {
		const startProperty = this.readProperty(START_DATE_KEY);
		if (!isEditableProperty(startProperty)) return false;

		const endProperty = this.readProperty(END_DATE_KEY);
		if (endProperty === null || isEditableProperty(endProperty)) return true;

		return this.movableEnd(entry) === null;
	}

	/**
	 * 옮기기가 함께 밀 종료. **그리는 쪽과 같은 판정**(`resolveEnd`)이라 시작보다 앞서 적힌 종료는 없는 것이다 — 그런 노트는
	 * 하루짜리로 그려지고 옮기기도 시작만 쓴다. 다르게 보면 거꾸로 적힌 종료를 새 시작 날짜로 덮었다(교차 검토 지적 2).
	 * 진행중 규칙은 넘기지 않는다 — 오늘까지 늘린 끝은 값이 아니라 쓰지 않는다.
	 */
	private movableEnd(entry: BasesEntry): Date | null {
		const start = entryDate(entry, this.readProperty(START_DATE_KEY));
		if (!start) return null;

		return resolveEnd({
			rule: null,
			entry,
			start,
			end: entryDate(entry, this.readProperty(END_DATE_KEY)),
			today: atMidnight(new Date()),
		}).end;
	}

	private onDragMove(evt: PointerEvent): void {
		const drag = this.drag;
		if (!drag || drag.pointerId !== evt.pointerId) return;
		/*
		 * 아직 캡처하지 않은 옮기기는 뷰 밖에서 뗀 것을 못 듣는다. 버튼이 떨어진 채 다시 들어오면 그 누름은 끝난 것이다 —
		 * 남겨 두면 누르지도 않은 이동이 칩을 끌고 다닌다(갇힌 드래그).
		 */
		if (drag.kind === 'move' && !drag.moved && (evt.buttons & 1) === 0) {
			this.finishDrag(false);
			return;
		}
		// 제목 옮기기는 누른 자리에서 3px 을 넘어야 끌기다 — 칸 경계 위 손 떨림은 클릭으로 남는다(타임라인 몸통과 같다).
		if (
			drag.kind === 'move' &&
			!drag.moved &&
			Math.abs(evt.clientX - drag.originX) < MOVE_THRESHOLD &&
			Math.abs(evt.clientY - drag.originY) < MOVE_THRESHOLD
		) {
			return;
		}

		const next = this.nextDates(drag, evt.clientX, evt.clientY);
		if (!next) return;

		// 칩을 누르면 그 노트가 열리므로 드래그와 구분해야 한다 — 날짜가 실제로 바뀔 때부터 드래그다(확정 5).
		if (!drag.moved && next.start.getTime() === drag.fromStart.getTime() && next.end.getTime() === drag.fromEnd.getTime()) {
			return;
		}

		evt.preventDefault();
		if (!drag.moved && drag.kind === 'move') {
			// 옮기기는 여기서부터 드래그다 — 이제야 루트가 캡처를 쥐고 끄는 표식을 단다(`onMoveStart` 주석).
			capturePointer(this.rootEl, evt.pointerId);
		}
		drag.moved = true;
		this.preview(drag, next);
	}

	private onDragEnd(evt: PointerEvent): void {
		const drag = this.drag;
		if (!drag || drag.pointerId !== evt.pointerId) return;

		const next = drag.moved ? this.nextDates(drag, evt.clientX, evt.clientY) : null;

		this.finishDrag(drag.moved);
		if (next) {
			void this.writeDates(drag, next);
			return;
		}

		/*
		 * 끌다가 날짜가 없는 자리(그리드 밖)에서 놓았다 — 쓰지 않으니 미리보기도 제자리로 돌린다. 안 돌리면 옮긴 모습이 다음
		 * 갱신까지 남았다(교차 검토 지적 6, 1.1 부터 — 끝단 손잡이도 같다).
		 */
		if (drag.moved) this.restoreItem(drag);
	}

	/**
	 * 끈 결과의 날짜. 포인터가 선 칸이 곧 목표 날짜다 — 주를 넘어도 같은 규칙이라 위 줄로 올라간다.
	 * 뒤집힌 기간은 만들지 않는다(끝을 시작 앞으로 끌면 시작에서 멈춘다).
	 */
	private nextDates(drag: ItemDrag, clientX: number, clientY: number): { start: Date; end: Date } | null {
		const target = this.dayAt(clientX, clientY);
		if (!target) return null;

		if (drag.kind === 'move') {
			// 잡은 칸에서 몇 칸 갔는지만큼 민다 — 시작 칸의 제목을 잡았으면 놓은 칸이 곧 시작 날짜다.
			const delta = drag.grabDay ? dayDiff(drag.grabDay, target) : 0;
			const start = shiftDays(drag.fromStart, delta);
			if (drag.moveEnd) return { start, end: shiftDays(drag.fromEnd, delta) };

			/*
			 * 종료 값이 없는 칩 — 하루짜리는 끝이 시작을 따라가고, 오늘까지 늘린 칩은 끝(오늘)이 그대로다. 어느 쪽이든
			 * 종료는 쓰지 않는다(`writeDates`). 시작이 그 끝을 넘으면 거꾸로 된 막대가 되지 않게 끝을 시작에 맞춘다.
			 */
			const single = drag.fromStart.getTime() === drag.fromEnd.getTime();

			return { start, end: single || drag.fromEnd < start ? start : drag.fromEnd };
		}

		if (drag.kind === 'start') {
			return { start: target > drag.fromEnd ? drag.fromEnd : target, end: drag.fromEnd };
		}

		return { start: drag.fromStart, end: target < drag.fromStart ? drag.fromStart : target };
	}

	/**
	 * 끄는 동안 화면을 **끝난 뒤와 같은 모습**으로 만든다. 끌던 칩만 옮기면 옆 항목 위에 겹쳐 그려져
	 * 이웃이 함께 바뀐 것처럼 보였다(3차 11번 ⓐ 실측: 미리보기 `2 / 8` 이 이웃 `5 / 7` 을 덮었다).
	 * 값은 다시 읽지 않고 **이번에 그린 항목 배열만 고쳐** 다시 배치한다(성1).
	 */
	private preview(drag: ItemDrag, next: { start: Date; end: Date }): void {
		const period = this.lastPeriod;
		if (!period) return;

		const item = this.lastItems.find((candidate) => candidate.id === drag.itemId);
		if (!item) return;

		item.start = next.start;
		item.end = next.end;

		try {
			this.syncGrid(period, this.lastItems, this.lastMode);
		} catch (error) {
			console.error('Bases Plus: previewing the drag failed.', error);
			return;
		}

		// 다시 배치하면 슬롯이 다른 항목을 맡을 수 있다 — 끌고 있는 항목의 지금 슬롯을 다시 찾는다.
		this.slotFor(drag.itemId)?.itemEl.addClass('is-dragging');
	}

	private async writeDates(drag: ItemDrag, next: { start: Date; end: Date }): Promise<void> {
		const startProperty = this.readProperty(START_DATE_KEY);
		const endProperty = this.readProperty(END_DATE_KEY);
		const entry = this.entries.get(drag.itemId);
		const file = entry?.file;
		if (!file || !entry || !startProperty) return;

		const startChanged = next.start.getTime() !== drag.fromStart.getTime();
		/*
		 * 옮기기는 **종료 값이 있을 때만** 종료를 쓴다(`moveEnd`). 하루짜리·오늘까지 늘린 칩은 그리는 끝이 시작을 따라갈 뿐
		 * 값이 아니다 — 쓰면 정하지 않은 종료가 생긴다.
		 */
		const endChanged =
			endProperty !== null &&
			next.end.getTime() !== drag.fromEnd.getTime() &&
			(drag.kind !== 'move' || drag.moveEnd);
		/*
		 * **노트 속성에만 쓴다**. 시작 날짜 옵션은 `file.ctime` 같은 파일 날짜를 일부러 남기는데(달력 기준 564행),
		 * 그 날짜를 끌면 `writeValue` 가 접두를 떼고 이름만 써 프론트매터에 `ctime` 이 새로 생기거나 수식 이름과 같은 노트
		 * 속성을 덮었다. 이 몸짓이 바꾸는 값 중 하나라도 쓸 수 없으면 아무것도 안 쓰고, 다시 그려 원래 자리로 돌린다.
		 */
		const blocked = (startChanged && !isEditableProperty(startProperty)) || (endChanged && !isEditableProperty(endProperty));

		if (!blocked && startChanged) {
			await writeValue(this.app, file, startProperty, formatLikeText(readEditableValue(entry, startProperty), next.start));
		}

		// 원래 종료가 없던 항목도 끝을 끌면 **기간이 된다** — 그때 종료가 새로 생긴다.
		if (!blocked && endProperty && endChanged) {
			await writeValue(this.app, file, endProperty, formatLikeText(readEditableValue(entry, endProperty), next.end));
		}

		this.onDataUpdated();
	}

	/** Escape·pointercancel — 원위치로 두고 저장하지 않는다(C3). */
	private cancelDrag(): void {
		const drag = this.drag;
		if (!drag) return;

		this.finishDrag(false);
		this.restoreItem(drag);
	}

	/** 끌기 전 날짜로 되돌려 다시 그린다 — Esc·포인터 취소·그리드 밖 놓기가 같은 길이다. */
	private restoreItem(drag: ItemDrag): void {
		const item = this.lastItems.find((candidate) => candidate.id === drag.itemId);
		if (item) {
			item.start = drag.fromStart;
			item.end = drag.fromEnd;
		}

		this.onDataUpdated();
	}

	private finishDrag(moved: boolean): void {
		const drag = this.drag;
		if (!drag) return;

		this.drag = null;
		drag.detachKeys();
		releasePointer(this.rootEl, drag.pointerId);
		// 끈 제스처 뒤에는 클릭이 따라온다 — 그 직후를 삼켜 노트가 열리지 않게 한다.
		if (moved) this.dragEndedAt = Date.now();
		this.slotFor(drag.itemId)?.itemEl.removeClass('is-dragging');
	}

	private watchEscape(): () => void {
		const doc = this.rootEl.ownerDocument as EscapeKeyHost | undefined;
		if (!doc || typeof doc.addEventListener !== 'function') return () => {};

		const onKey = (evt: KeyboardEvent): void => {
			if (evt.key !== 'Escape') return;

			evt.preventDefault();
			this.cancelDrag();
		};

		doc.addEventListener('keydown', onKey, true);

		return () => {
			if (typeof doc.removeEventListener === 'function') doc.removeEventListener('keydown', onKey, true);
		};
	}

	// ── 항목 ────────────────────────────────────────────────────────────────────────

	/**
	 * 쿼리 행에서 항목을 만든다. **날짜가 없는 항목은 달력에 안 나오고 안내 띠도 띄우지 않는다** —
	 * 정상 상태다(C1).
	 */
	private collectItems(
		startProperty: BasesPropertyId | null,
		endProperty: BasesPropertyId | null
	): CalendarItem[] {
		this.entries.clear();
		this.taskFiles.clear();

		const out: CalendarItem[] = [];
		if (startProperty === null) return out;

		const entries = this.data?.data ?? [];
		const kinds = this.getItemKinds();
		const rule = readInProgressRule(this.config);
		const today = atMidnight(new Date());
		// 파일의 완료는 제목 앞 체크박스 값이다(1.2 요구 27 · 마스터 답 13번 ⓐ). 그 밖의 파일은 할 일로 둔다.
		const lead = this.readProperty(CHECKBOX_KEY);

		entries.forEach((entry, index) => {
			const file = entry.file;
			if (!file) return;

			/*
			 * 파일을 안 그리는 모드에서도, **시작 날짜가 없어도** 행은 기억한다 — 태스크가 딸린 파일을 열고 고치는
			 * 경로가 이 자리다. 태스크는 base 결과의 모든 노트에서 모으는데(`loadTasks`) 여기서 날짜 없는 노트를 빼면
			 * 그 노트의 태스크는 달력에 서고도 눌러서 열리지 않았다(1.2 요구 24).
			 */
			this.entries.set(file.path, entry);

			const start = entryDate(entry, startProperty);
			if (!start || kinds === 'tasks') return;

			// 종료가 비었고 진행중이면 오늘까지 늘린다(1.1 달력-6). 늘린 것은 실제 값이 아니라 표식이 따라간다.
			const { end, extended } = resolveEnd({
				rule,
				entry,
				start,
				end: entryDate(entry, endProperty),
				today,
			});

			out.push({
				id: file.path,
				kind: 'file',
				start,
				end: end ?? start,
				extended,
				label: file.basename,
				status: null,
				done: lead !== null && isCheckboxForm(this.app, entry, lead) && readEditableValue(entry, lead) === 'true',
				index,
			});
		});

		if (kinds === 'files') return out;

		let taskIndex = 0;
		this.taskMap.forEach((tasks, path) => {
			for (const task of tasks) {
				const id = `${path}#${task.line}`;

				this.taskFiles.set(id, path);
				// 태스크는 **자기 날짜 칸**에 선다 — 파일이 놓인 칸이 아니다(마스터 확정 2026-08-06).
				// 어느 날짜인지는 상태가 정한다(완료일·취소일·기한 — 1.1 달력-1).
				// 미완 태스크에 시작과 기한이 둘 다 있으면 시작부터 기한까지 막대다(1.2 요구 26 — `taskSpanFor`).
				out.push({
					id,
					kind: 'task',
					start: task.start,
					end: task.date,
					extended: false,
					label: task.text,
					status: task.status,
					done: task.status !== 'todo',
					index: taskIndex++,
				});
			}
		});

		return out;
	}

	/**
	 * 칩 안에 그릴 속성. 이름은 칩이 이미 말하고 있어 뺀다.
	 */
	private itemProperties(): BasesPropertyId[] {
		const properties = this.data?.properties ?? [];

		return properties.filter((property) => property !== 'file.name');
	}

	private fileOf(item: CalendarItem | null): TFile | null {
		if (!item) return null;

		const path = item.kind === 'task' ? this.taskFiles.get(item.id) ?? null : item.id;
		if (path === null) return null;

		return this.entries.get(path)?.file ?? null;
	}

	/**
	 * 그 날짜로 항목을 만든다 — 그 날짜를 **시작 속성에 심는다**(C4). 종료까지 만들지 않는 것은 타임라인의
	 * 빈 트랙 클릭과 같은 판단이다: 사용자가 말하지 않은 값을 만들지 않는다.
	 */
	private async addItem(date: Date): Promise<void> {
		const property = this.readProperty(START_DATE_KEY);
		if (!property || !String(property).startsWith('note.')) return;

		const name = String(property).slice(String(property).indexOf('.') + 1);

		try {
			await this.createFileForView(undefined, (frontmatter: Record<string, unknown>) => {
				frontmatter[name] = formatDateText(date);
			});
		} catch (error) {
			console.error('Bases Plus: creating the item failed.', error);
		}
	}

	// ── 태스크 (선수집 후 렌더 2단) ─────────────────────────────────────────────────

	/**
	 * 본문 읽기가 비동기라 **렌더 안에서 기다리지 않는다**(함정 C). 첫 화면은 파일 칩만 그리고,
	 * 태스크가 모이면 다시 그린다 — "태스크 없음"을 보여주지 않는다. 아직 모르는 것을 없다고 말하면 거짓이다.
	 */
	private ensureTasks(): void {
		if (!this.showTasks()) {
			this.taskData = null;
			this.tasksLoaded = false;
			if (this.taskMap.size > 0) this.taskMap = new Map();
			return;
		}

		if (this.taskData === this.data) return;

		this.taskData = this.data;
		void this.loadTasks();
	}

	private async loadTasks(): Promise<void> {
		const run = ++this.taskRun;
		const files: TFile[] = [];

		for (const entry of this.data?.data ?? []) {
			if (entry.file) files.push(entry.file);
		}

		try {
			const tasks = await this.taskSource.collect(files);
			// 늦게 온 결과가 새 결과를 덮지 않게 한다 — 갱신이 겹치면 순서가 뒤집힌다(함정 C).
			if (run !== this.taskRun) return;

			this.taskMap = tasks;
			this.tasksLoaded = true;
			this.onDataUpdated();
		} catch (error) {
			console.error('Bases Plus: collecting tasks failed.', error);
		}
	}

	// ── 뷰 옵션 읽기 ────────────────────────────────────────────────────────────────

	private getMode(): CalendarMode {
		return this.config.get(MODE_KEY) === 'week' ? 'week' : 'month';
	}

	private getItemsPerDay(): number {
		const stored = Number(this.config.get(ITEMS_PER_DAY_KEY));

		return Number.isFinite(stored) && stored >= 1 ? Math.floor(stored) : DEFAULT_ITEMS_PER_DAY;
	}

	/**
	 * 첫 요일. **옵시디언에는 이 설정이 없어** 화면 언어에서 파생된 값이 기본이고(한국어=일요일),
	 * 뷰 옵션이 그 위를 덮는다(디자인 B3).
	 */
	private getWeekStart(locale: string): number {
		const stored = this.config.get(WEEK_START_KEY);
		const value = Number(stored);

		return stored !== undefined && stored !== null && (value === 0 || value === 1)
			? value
			: weekStartFor(locale);
	}

	/**
	 * 무엇을 그릴지 — 파일만·태스크만·둘 다(1.1 달력-3).
	 *
	 * 저장 키는 예전 토글과 **같은 `showTasks`** 다. 켜 두고 쓰던 base 의 `true` 를 "둘 다"로 읽어,
	 * 옵션이 3택으로 바뀌어도 화면이 그대로다. 값이 없으면 지금까지의 기본인 파일만이다.
	 */
	private getItemKinds(): CalendarItemKinds {
		const raw = this.config.get(SHOW_TASKS_KEY);
		if (raw === 'tasks') return 'tasks';

		return raw === 'both' || raw === true ? 'both' : 'files';
	}

	private showTasks(): boolean {
		return this.getItemKinds() !== 'files';
	}

	private getOpenMode(): OpenMode {
		return resolveOpenMode(this.config.get(OPEN_MODE_KEY));
	}

	private readProperty(key: string): BasesPropertyId | null {
		return readConfigProperty(this.config, key);
	}

	/**
	 * 임베드에서 잘리는지. **스스로 높이를 만드는 것이 처방이고 이 띠는 그래도 잘릴 때의 두 번째 처방**이다
	 * (A4). 사용자가 `--bases-embed-height` 를 낮게 준 경우에만 선다 — 기본은 auto 라 잘리지 않는다.
	 */
	private embedNotice(): string | null {
		const host = closest(this.containerEl, '.bases-embed');
		if (!host) return null;

		const available = numberOf(host, 'clientHeight');
		const needed = numberOf(this.rootEl, 'scrollHeight');

		return available > 0 && needed > available + 1 ? NOTICE_EMBED_TALLER : null;
	}

	private createNavButton(parentEl: HTMLElement, icon: string, label: string, onClick: () => void): void {
		// 이동 버튼은 **표 확정분의 페이저 버튼 그대로**다 — 자리만 푸터에서 머리로 옮긴다(확정 1).
		const el = parentEl.createEl('button', {
			cls: 'bases-plus-pager-button',
			attr: { type: 'button', 'aria-label': label },
		});
		setIcon(el, icon);
		this.registerDomEvent(el, 'click', (evt) => {
			evt.preventDefault();
			onClick();
		});
	}
}

/** 이번 갱신에 슬롯마다 쓰는 값들 — 색·조작 속성·속성 줄 표시 방식. */
interface SlotContext {
	/** 제목 앞자리에 세울 속성(1.1 달력-5). 그 노트의 값이 체크박스 형태면 글리프, 그 밖이면 작은 알약이다(D18). */
	lead: BasesPropertyId | null;
	/** 속성이 **없는 노트**에도 체크박스를 세울지(2차 11번 하위). 알약 자리에는 걸리지 않는다. */
	checkboxWhenMissing: boolean;
	list: BasesPropertyId | null;
	colorProperty: BasesPropertyId | null;
	colorOrder: string[];
	colors: Map<string, BarColor>;
	/** 값에 색이 없을 때 쓸 색(1.1 공통-2). 안 정했으면 null 이고 칩은 지금처럼 색 표식이 없다. */
	defaultColor: BarColor | null;
	namesShown: boolean;
	showEmpty: boolean;
	/** 태스크 칩에 노트 이름을 덧붙일지(1.2 요구 28). */
	taskNoteName: boolean;
}

/**
 * 줄 하나의 높이. 월 보기는 내용만큼(`min-content`)이고, **주 보기는 최소 한 줄 높이를 보장**한다 —
 * 빈 줄이라도 자리를 잡아야 최소 7줄이 선다(마스터 1차 요청).
 */
function laneTrack(mode: CalendarMode): string {
	return mode === 'week' ? 'minmax(var(--bases-plus-cal-item-height), min-content)' : 'min-content';
}

/**
 * Escape 를 받으려고 문서에서 쓰는 최소 표면. **하네스 요소에는 `ownerDocument` 가 없어** 능력으로 확인하고,
 * `Function` 대신 실제 시그니처를 적어 등록·해제 호출까지 타입이 산다.
 */
type EscapeKeyHost = {
	addEventListener?: (type: 'keydown', listener: (evt: KeyboardEvent) => void, capture: boolean) => void;
	removeEventListener?: (type: 'keydown', listener: (evt: KeyboardEvent) => void, capture: boolean) => void;
};

/** 레이아웃이 없는 하네스에서는 전부 0 이라 드래그가 아무 일도 하지 않는다 — 실물에서만 값이 선다. */
function rectOf(el: HTMLElement | undefined): { top: number; bottom: number; left: number; width: number } | null {
	const measurable = el as { getBoundingClientRect?: () => DOMRect } | undefined;
	if (typeof measurable?.getBoundingClientRect !== 'function') return null;

	const box = measurable.getBoundingClientRect();

	return { top: box.top, bottom: box.bottom, left: box.left, width: box.width };
}

function shiftDays(date: Date, steps: number): Date {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate() + steps);
}

function capturePointer(el: HTMLElement | undefined, pointerId: number): void {
	const target = el as { setPointerCapture?(id: number): void } | undefined;
	if (typeof target?.setPointerCapture === 'function') target.setPointerCapture(pointerId);
}

function releasePointer(el: HTMLElement | undefined, pointerId: number): void {
	const target = el as { releasePointerCapture?(id: number): void } | undefined;
	if (typeof target?.releasePointerCapture === 'function') target.releasePointerCapture(pointerId);
}

function entryDate(entry: BasesEntry, property: BasesPropertyId | null): Date | null {
	if (!property) return null;

	return parseDateText(readEditableValue(entry, property));
}

function closest(el: HTMLElement, selector: string): HTMLElement | null {
	const candidate = el as unknown as { closest?(selector: string): HTMLElement | null };

	return typeof candidate.closest === 'function' ? candidate.closest(selector) : null;
}

function numberOf(el: HTMLElement | null, key: string): number {
	const value = (el as unknown as Record<string, unknown> | null)?.[key];

	return typeof value === 'number' ? value : 0;
}

/**
 * 날짜 속성 드롭다운에서 **날짜가 될 수 없는 것만** 뺀다(디자인 F — "날짜 타입만").
 *
 * 포함이 아니라 제외로 판정하는 이유는 빠뜨렸을 때 어느 쪽이 안전한가가 반대이기 때문이다. 목록에서
 * 빠지면 사용자가 자기 날짜 속성을 **고를 수 없어** 화면이 통째로 비고, 남으면 선택지가 하나 더 보일
 * 뿐이다. `file.ctime`·`file.mtime` 처럼 등록된 위젯이 없는 날짜도 이 방향이라야 살아남는다.
 */
function isDateCandidate(app: App, property: BasesPropertyId): boolean {
	const type = registeredPropertyType(app, property);

	return type !== 'checkbox' && type !== 'number' && type !== 'tags' && type !== 'multitext' && type !== 'aliases';
}

/**
 * 뷰 옵션 — 칸은 디자인 F 그대로이고, 1.2 요구 29 로 **항목별 묶음**에 나눠 담았다(키·종류·기본값은 그대로).
 * 묶음 이름은 칸반과 같다(`OPTION_GROUPS`, 팀 결정 7). 코어는 묶음을 접은 채 세우므로 묶지 않는 칸은 둘뿐이다.
 * - 날짜 속성 둘 — 이걸 정하지 않으면 화면이 비어 있다. 빈 화면 안내("시작 날짜 속성을 정하세요")가 가리키는 칸이 접혀 있으면 안 된다
 * - 열기 방식 — 항목을 누를 때마다 걸리는 칸이라 가장 자주 바뀐다(칸반·표와 같은 이유)
 */
export function calendarViewOptions(app: App, config?: BasesViewConfig): BasesAllOptions[] {
	return [
		{
			type: 'property',
			key: START_DATE_KEY,
			displayName: t('Start date'),
			filter: (property: BasesPropertyId) => isDateCandidate(app, property),
		},
		{
			type: 'property',
			key: END_DATE_KEY,
			displayName: t('End date'),
			filter: (property: BasesPropertyId) => isDateCandidate(app, property),
		},
		{
			type: 'dropdown',
			key: OPEN_MODE_KEY,
			displayName: t('Open items with'),
			default: DEFAULT_OPEN_MODE,
			options: openModeChoices(),
		},
		optionGroup(OPTION_GROUPS.display, [
			{
				type: 'dropdown',
				key: MODE_KEY,
				displayName: t('View'),
				default: 'month',
				options: translateChoices(CALENDAR_MODE_CHOICES),
			},
			{
				type: 'text',
				key: ITEMS_PER_DAY_KEY,
				// 요구의 "윈도우 크기"가 이것이다 — 같은 일을 하는 옵션이 둘이 되지 않는다(확정 3).
				displayName: t('Items per day'),
				placeholder: String(DEFAULT_ITEMS_PER_DAY),
				// 주 보기는 `+N` 없이 전부 보여 주므로 이 값이 아무 일도 하지 않는다(마스터 1차 요청).
				shouldHide: () => false,
			},
			{
				type: 'dropdown',
				key: WEEK_START_KEY,
				displayName: t('Week starts on'),
				// 옵시디언에 첫 요일 설정이 없어 **화면 언어의 값**이 기본이다(디자인 B3).
				default: String(weekStartFor(screenLanguage())),
				options: translateChoices(WEEK_START_CHOICES),
			},
		]),
		optionGroup(OPTION_GROUPS.items, [
			{
				type: 'property',
				key: COLOR_BY_KEY,
				// 색 규칙은 **타임라인과 같은 키·같은 대화상자**다 — 한 base 에서 같은 값이 두 색이면 안 된다.
				displayName: t('Color by'),
			},
			// 칸반 `Title lines` 와 같은 자리다 — 항목 제목을 몇 줄로 보일지.
			{ type: 'toggle', key: WRAP_KEY, displayName: t('Wrap item text'), default: false },
			{
				type: 'dropdown',
				key: PROPERTY_DISPLAY_KEY,
				displayName: t('Properties in item'),
				default: 'names',
				options: translateChoices(PROPERTY_DISPLAY_CHOICES),
			},
			{
				type: 'toggle',
				key: SHOW_EMPTY_KEY,
				// 두 표시 방식 **모두에서** 산다(3차 6번 — 값만 보기에서 옵션이 사라져 안 먹는 것으로 보였다).
				displayName: t('Show empty properties'),
				default: false,
			},
		]),
		optionGroup(OPTION_GROUPS.editing, [
			{
				type: 'property',
				key: CHECKBOX_KEY,
				/*
				 * 마스터 표현은 "title prefix" — 제목 앞에 서는 자리라 이름에 그대로 담았다.
				 * 1.1 달력-5 로 **자리를 일반화**했다: 체크박스 타입이면 지금 글리프, 그 밖의 속성이면
				 * 오른쪽 값 알약과 같은 작은 알약이 서고 그 자리에서 값을 고른다. 그래서 타입 필터가 없다.
				 * 다만 **노트 속성만** 고르게 한다(1.2 마스터 결정 D21) — 알약은 그 자리에서 값을 고쳐 쓰는데 파일 속성·수식에는
				 * 쓸 자리가 없다. 이미 골라 둔 것은 코어가 물음표 아이콘으로 그대로 보이고, 우리 쪽은 메뉴를 열지 않는다.
				 */
				displayName: t('Before title'),
				filter: isEditableProperty,
			},
			{
				type: 'toggle',
				key: CHECKBOX_MISSING_KEY,
				displayName: t('Checkbox on notes without it'),
				default: false,
				// 체크박스일 때만 뜻이 있는 옵션이다 — 알약 자리에서는 값이 없으면 `—` 가 선다.
				shouldHide: () => !isCheckboxProperty(app, readConfigProperty(config, CHECKBOX_KEY)),
			},
			{
				type: 'property',
				key: LIST_KEY,
				displayName: t('Editable property'),
				// 값 알약도 같다 — 노트 속성만(D21).
				filter: isEditableProperty,
			},
		]),
		optionGroup(OPTION_GROUPS.tasks, [
			{
				type: 'dropdown',
				key: SHOW_TASKS_KEY,
				/*
				 * 태스크를 켜면 본문을 읽어야 하고 화면 항목이 몇 배가 될 수 있어 기본은 파일만이다(F).
				 * 예전 토글과 **같은 키**를 쓰고 그때의 `true` 는 "둘 다"로 읽는다 — 쓰던 base 가 안 바뀐다.
				 */
				displayName: t('Items shown'),
				default: 'files',
				options: translateChoices(CALENDAR_ITEM_CHOICES),
			},
			{
				type: 'toggle',
				key: TASK_NOTE_KEY,
				/*
				 * 태스크 칩에 노트 이름(1.2 요구 28 · 마스터 답 14번 ⓐ). 기본은 끔 — 지금 화면이다(팀 결정 1).
				 * 태스크를 안 보이면 뜻이 없어 감춘다(`Checkbox on notes without it` 과 같은 방식).
				 */
				displayName: t('Note name on tasks'),
				default: false,
				shouldHide: () => {
					const raw = config?.get(SHOW_TASKS_KEY);

					return !(raw === 'tasks' || raw === 'both' || raw === true);
				},
			},
		]),
		/*
		 * 진행중 막대(1.1 달력-6) — **타임라인과 같은 키**라 한 base 에서 두 뷰가 같은 항목을 같은 길이로 그린다.
		 * 둘 다 정해야 규칙이 선다. 값 칸은 상태 값을 그대로 적는 자리라 자리표시자로 형태를 보인다.
		 */
		optionGroup(OPTION_GROUPS.inProgress, [
			{ type: 'property', key: IN_PROGRESS_PROPERTY_KEY, displayName: t('In progress property') },
			{
				type: 'text',
				key: IN_PROGRESS_VALUE_KEY,
				displayName: t('In progress value'),
				placeholder: t('In progress'),
			},
		]),
	];
}

export function createPlusCalendarRegistration(app: App): BasesViewRegistration {
	return {
		name: t('Plus calendar'),
		// 코어가 날짜·달력에 쓰는 그 글리프다.
		icon: 'calendar',
		factory: (controller, containerEl) => new PlusCalendarView(controller, containerEl),
		options: (config: BasesViewConfig) => calendarViewOptions(app, config),
	};
}

/** @returns Bases 코어 플러그인이 꺼져 있으면 false. */
export function registerPlusCalendarView(plugin: Plugin): boolean {
	return plugin.registerBasesView(PLUS_CALENDAR_VIEW_TYPE, createPlusCalendarRegistration(plugin.app));
}

export {
	MODE_KEY,
	ITEMS_PER_DAY_KEY,
	WEEK_START_KEY,
	WRAP_KEY,
	SHOW_TASKS_KEY,
	CHECKBOX_KEY,
	CHECKBOX_MISSING_KEY,
	LIST_KEY,
	PROPERTY_DISPLAY_KEY,
	SHOW_EMPTY_KEY,
	TASK_NOTE_KEY,
};
