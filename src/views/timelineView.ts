import {
	BooleanValue,
	DateValue,
	LinkValue,
	ListValue,
	Menu,
	NullValue,
	NumberValue,
	ObjectValue,
	StringValue,
	TFile,
	parsePropertyId,
	setIcon,
} from 'obsidian';
import type {
	App,
	BasesAllOptions,
	BasesEntry,
	BasesOptions,
	BasesPropertyId,
	BasesViewConfig,
	BasesViewRegistration,
	Plugin,
	QueryController,
	Value,
} from 'obsidian';
import { PlusTableView, copyColumnWidth, tableOptionParts } from './tableView';
// 날짜 문자열 규칙은 달력과 **한 곳에서** 온다 — 두 뷰가 같은 값을 다르게 읽거나 쓰면 안 된다.
import { formatLikeText as formatLike, parseDateText } from './dateText';
import type { PlusGroupHeading, PlusRow, PlusTableHost } from './tableView';
import type { PagerState, RowPlan } from './rowPlan';
import { addOpenItem, openTarget } from '../shared/openTarget';
import { isEditableProperty, readEditableValue, registeredPropertyType, writeValue } from './cellEditor';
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
import { OPTION_GROUPS, optionGroup } from '../shared/viewConfig';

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
 * 막대 글자 고르기 칸 셋(1.2 요구 34 · 마스터 답 ⓐ — "속성 선택하듯 선택할 수 있는 항목으로"). 공개 옵션 종류에 "속성 여럿"이
 * 없어 **속성 고르기 칸을 셋** 둔다 — 다른 옵션과 같은 모양이고 셋까지 이어 붙인다(넷 이상 잇는 쓰임은 아직 보이지 않았다).
 *
 * 위 예전 글자 칸(`barLabel`)은 **셋이 모두 비었을 때만** 읽는다 — 그 칸에 적어 둔 base 가 옵션을 건드리기 전까지 그대로다
 * (팀 결정 1). 고르기 칸을 하나라도 정하면 그쪽이 이긴다.
 */
const BAR_LABEL_PICK_KEYS = ['barLabel1', 'barLabel2', 'barLabel3'];
/**
 * 연관 파일(1.1 타임라인-1 · 2026-08-08 취소분의 골격 재도입). 기본 꺼짐이라 쓰던 base 는 안 바뀐다.
 *
 * 이번 카드가 그때 확정과 다른 두 곳 — 범위는 **아웃링크만**(백링크는 나중에 값 하나 더 붙일 자리),
 * 중복은 **허용**(쿼리 행으로 이미 있는 파일도 연관으로 또 보인다).
 */
const SHOW_OUTLINKS_KEY = 'showOutlinks';
/**
 * 백링크(1.2 요구 37) — 이 노트를 가리키는 노트도 연관 행으로 편다. `Show outlinks` 옆에 같은 꼴의 토글이고 **기본 꺼짐**이라
 * 쓰던 base 는 안 바뀐다(팀 결정 1). 둘 다 켜면 한 부모 아래 합쳐 한 번씩만 선다 — 연관 행 id 가 부모 + 자식이라 같은 자식이
 * 두 줄이면 줄을 못 가린다.
 */
const SHOW_BACKLINKS_KEY = 'showBacklinks';
/**
 * 값 사이 구분자. 쉼표를 쓰지 않는 이유는 **목록 값이 이미 쉼표로 이어지기** 때문이다 —
 * `태그1, 태그2 · 진행중` 처럼 갈라져야 어디까지가 한 속성인지 읽힌다.
 */
const BAR_LABEL_SEPARATOR = ' · ';
/** 배율·판 폭은 화면에서 직접 바꾸는 값이라 옵션 목록에 넣지 않는다 — 설정 창에 또 두면 자리가 둘이 된다(H). */
const UNIT_KEY = 'timelineUnit';
const LABEL_WIDTH_KEY = 'timelineLabelWidth';

const DEFAULT_LABEL_WIDTH = 320;
/**
 * 무한 스크롤(1.2 요구 33 ⓑ)의 한 번 늘리는 양의 하한과 횟수 상한. 끝 판정이 "눈금 하나 남음" 이라 한 번에 눈금 둘 이상 늘려야
 * 늘린 직후 같은 자리에서 또 늘지 않는다. 열 번(처음 한 폭에 더해 화면 열 폭)을 넘으면 늘리지 않는다 — 축 칸 요소가 끝없이
 * 늘어 다시 그리기가 무거워지는 것을 막는다(교차 검토 지적 3). 뷰를 다시 열면 처음 길이다.
 *
 * **앞쪽(지난 날짜)도 같은 값이다**(1.2 2차 확인 — "왼쪽으로도 무한으로"). 앞뒤가 따로 센다 — 한쪽을 열 번 늘려도 다른 쪽은
 * 그대로 열 번 남는다. 그래서 이름에서 `TAIL` 을 뗐다.
 */
const MIN_EXTEND_STEP_UNITS = 2;
const MAX_EXTEND_STEPS = 10;
/** 링크 해석 알림(`resolved`)을 모아 받는 시간. 알림은 파일이 바뀔 때마다 온다(d.ts) — 묶어서 한 번만 본다. */
const RESOLVED_DELAY = 200;
/** 열 하나가 설 수 있는 폭. 네이티브 `--bases-table-column-min-width` 와 같은 하한이다(D2). */
const MIN_LABEL_WIDTH = 40;
/** 배율이 커지면 짧은 기간이 1px 미만이 된다 — 막대가 사라지지 않게 이만큼은 남긴다. */
const MIN_BAR_WIDTH = 6;
/** 이름은 보이는 구간 왼쪽에서 이만큼 안쪽에서 시작한다(확정 7-4). */
const LABEL_INSET = 8;
/** 움직인 거리가 이보다 작으면 클릭, 넘으면 드래그다(확정 5). */
const DRAG_THRESHOLD = 3;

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
	/** 점 항목의 좌우 바깥 손잡이 — 막대 손잡이와 같은 규칙으로 서고 감춰진다. */
	pointStartEl: HTMLElement;
	pointEndEl: HTMLElement;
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

/** 그 항목에 **종료 값**이 있는가 — 오늘까지 늘린 끝(`extended`)은 값이 아니라 그린 자리라 없는 것으로 본다(1.1 달력-6). */
function hasEndValue(track: TimelineTrack): boolean {
	return track.end !== null && !track.extended;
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
	/**
	 * 옮길 수 없는 막대를 누른 것이다(1.2 마스터 결정 D24) — 움직여도 따라가지 않고 쓰지 않는다. 움직이지 않고 떼면
	 * 여느 막대처럼 열린다. 누르기 자체를 받지 않으면 열기도 사라져 이 표시로 둘을 가른다.
	 */
	locked: boolean;
	moved: boolean;
	detachKeys: () => void;
}

interface DividerGesture {
	pointerId: number;
	startX: number;
	startWidth: number;
	moved: boolean;
}

/**
 * 연관 행 하나(1.1 타임라인-1 골격). 쿼리 밖 파일이라 컨트롤러가 준 `BasesEntry` 는 없지만, **왼쪽 판은 표의 행 그
 * 자체다**(1.2 — 마스터 확인 "연관항목도 보여질 수 있는 부분이 있다면 기존 항목과 동일하게"). 칸 그리기·편집·열기를
 * 표의 것(`syncCells`·`createCell`)으로 돌리고, 항목은 프론트매터로 만든 것(`linkedEntryOf`)을 넘긴다.
 */
interface LinkedRow {
	el: HTMLElement;
	/** 표의 행과 같은 모양 — 칸이 윗줄과 같은 개수·같은 폭으로 선다(마스터 1.1 확인 발견 2). */
	row: PlusRow;
	/**
	 * 막대 트랙 — **쿼리 행과 같은 트랙**이다(`createTrack`). 그래서 끌어 옮기기·양끝 늘이기·점 늘이기가 같은
	 * 코드로 돈다. 쿼리 행 트랙(`this.tracks`)은 행 풀과 짝이라 여기에 따로 둔다.
	 */
	track: TimelineTrack;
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

/** 이름 열 — 표가 파일 링크로 그리는 그 열이다. 연관 행에서는 링크가 링크로 칠해지게 상자에 표식을 붙인다. */
const FILE_NAME_PROPERTY = 'file.name';

/**
 * 쿼리 밖 파일의 항목 — **공개 `BasesEntry` 의 표면 전부**(`file`·`getValue`)를 갖는다(d.ts 1.10.0). 표의 칸 그리기·
 * 편집·막대 글자·색·진행중 판정이 이것 하나로 쿼리 행과 같은 길을 탄다(디자인 F4 — "`BasesEntry` 없이 `Value` 를 직접
 * 만들어 `renderTo` 를 태운다"). 값은 부를 때 캐시에서 읽으므로 쓰고 나면 다음 갱신에 새 값이 보인다.
 */
function linkedEntryOf(app: App, file: TFile): BasesEntry {
	const entry: BasesEntry = {
		file,
		getValue: (property: BasesPropertyId): Value | null => linkedValueOf(app, file, property),
	};

	return entry;
}

/**
 * 속성 하나의 값. 노트 속성은 프론트매터 원문을, 파일 속성은 `TFile` 의 공개 조각을 값으로 바꾼다. 수식은 base 가 고른
 * 파일이 아니라 계산할 수 없어 null 이다 — 표에서 빈 칸이다(디자인 F3 "연관 행의 수식 열 — 빈칸").
 */
function linkedValueOf(app: App, file: TFile, property: BasesPropertyId): Value | null {
	const { type, name } = parsePropertyId(property);

	if (type === 'note') {
		const front = (app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as Record<string, unknown>;
		const key = frontmatterKey(front, name);

		return key === null ? NullValue.value : frontmatterValue(app, file, key, front[key]);
	}

	return type === 'file' ? fileValueOf(app, file, name) : null;
}

/** 키는 정확히 같은 이름을 먼저, 없으면 대소문자만 다른 이름이다 — 표의 쓰기(`writeValue`)가 찾는 자리와 같다. */
function frontmatterKey(front: Record<string, unknown>, name: string): string | null {
	if (Object.prototype.hasOwnProperty.call(front, name)) return name;

	const lowered = name.toLowerCase();

	return Object.keys(front).find((key) => key.toLowerCase() === lowered) ?? null;
}

/**
 * 프론트매터 원문 → 값. **코어와 같은 차례다**(1.15.0 app.js 오프셋 1971347 `fromFrontMatter`) — `tags` 는 목록, 글자는
 * 링크 → 날짜 → 글자, 그 밖은 형태대로(오프셋 1981279 — 숫자·참거짓·목록·객체). 코어가 그 사이에 보는 URL 은 공개 판정이
 * 없어 글자로 남는다 — 그리는 모양만 링크가 아닐 뿐 편집 종류는 같다(글자). 객체는 `ObjectValue` 로 둬야 표가 편집을
 * 막는다 — 글자로 바꾸면 고치는 순간 객체가 글자로 덮인다.
 */
function frontmatterValue(app: App, file: TFile, key: string, raw: unknown): Value {
	if (raw === null || raw === undefined) return NullValue.value;
	if (key.toLowerCase() === 'tags') return new ListValue(Array.isArray(raw) ? raw.slice() : [raw]);

	if (typeof raw === 'string') {
		return LinkValue.parseFromString(app, raw, file.path) ?? DateValue.parseFromString(raw) ?? new StringValue(raw);
	}
	if (typeof raw === 'number') return new NumberValue(raw);
	if (typeof raw === 'boolean') return new BooleanValue(raw);
	if (Array.isArray(raw)) return new ListValue(raw.slice());

	// 런타임 생성자는 객체 하나를 받는다(app.js `ObjectValue:()=>Bi` → `constructor(e)`) — d.ts 가 생성자를 안 적었을 뿐이다.
	return new (ObjectValue as unknown as new (value: unknown) => Value)(Object.assign({}, raw));
}

/**
 * 파일 속성 — `TFile` 의 공개 조각으로 바로 나오는 것만 **센다**(포함 목록). 링크·태그·백링크처럼 캐시를 다시 엮어야 하는
 * 것은 null 이라 빈 칸이다. `file.file` 은 코어 링크(`LinkValue`)라 hover 미리보기·우클릭 메뉴가 그대로 달린다(F4).
 */
function fileValueOf(app: App, file: TFile, name: string): Value | null {
	switch (name) {
		case 'file': {
			const linktext = app.metadataCache.fileToLinktext(file, '');
			return LinkValue.parseFromString(app, `[[${linktext}]]`, '') ?? new StringValue(file.basename);
		}
		// 코어 `name` 은 짧은 이름(마크다운이면 확장자 없이 — 비공개 `getShortName`), `fullname` 이 확장자까지다
		// (1.15.0 app.js 오프셋 1978340 `objectAccess`).
		case 'name':
			return new StringValue(file.extension === 'md' ? file.basename : file.name);
		case 'fullname':
			return new StringValue(file.name);
		case 'basename':
			return new StringValue(file.basename);
		case 'path':
			return new StringValue(file.path);
		case 'folder':
			return new StringValue(file.parent?.path ?? file.path.slice(0, Math.max(0, file.path.lastIndexOf('/'))));
		case 'ext':
			return new StringValue(file.extension);
		case 'size':
			return new NumberValue(file.stat.size);
		case 'ctime':
			return DateValue.parseFromString(localDateTime(file.stat.ctime));
		case 'mtime':
			return DateValue.parseFromString(localDateTime(file.stat.mtime));
		default:
			return null;
	}
}

/** 파일 시각 → `YYYY-MM-DDTHH:mm:ss`(로컬). 코어의 파일 시각도 날짜+시각 값이다. */
function localDateTime(ms: number): string {
	const at = new Date(ms);
	const two = (n: number): string => String(n).padStart(2, '0');

	return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
}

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
	/**
	 * 백링크 역인덱스(대상 경로 → 가리키는 경로들). 공개 `resolvedLinks` 를 뒤집어 만든다 — 백링크 전용 API 는 비공개다(F4).
	 * **처음 쓸 때 한 번 만들고 `resolved` 때만 버린다**(디자인 J2 성능 게이트) — 갱신마다 볼트 링크를 다시 훑지 않는다.
	 */
	private backlinkIndex: Map<string, string[]> | null = null;
	/** 헤딩 요소 → 그 그룹의 `+`. 헤딩 자체는 표가 만들고 재사용하므로 자리를 따로 기억한다. */
	private readonly addEls = new Map<HTMLElement, HTMLElement>();
	/** `this.rows` 와 같은 순서로 쌓인다 — 행 하나가 트랙 하나를 갖는다. */
	private readonly tracks: TimelineTrack[] = [];
	/**
	 * 왼쪽 판 안 가로 스크롤(1.2 요구 32 · 마스터 답 ⓐ — "그 영역에서만 보여질 수 있도록"). 판 폭은 그대로 두고, 열 합계가
	 * 판 폭을 넘치면 판 아래에 판 폭만 한 가로 스크롤 띠가 선다. 띠가 정본이고 판의 칸·열 머리는 그 값만큼 밀린다(CSS 변수 하나).
	 * 넘치지 않으면 띠도 밀기도 없다 — 지금 화면이 기본이다(팀 결정 1).
	 */
	private readonly paneScrollEl: HTMLElement;
	private readonly paneSpacerEl: HTMLElement;
	/** 판 안에서 민 거리. **저장하지 않는다** — 보는 자리이지 뷰 설정이 아니다(바깥 스크롤과 같다). */
	private paneScroll = 0;
	/** 열 합계가 판을 넘친 만큼 — 밀 수 있는 끝이다. */
	private paneOverflow = 0;
	private range: AxisRange | null = null;
	/**
	 * 끝에 닿아 더 늘린 횟수(1.2 요구 33 — 무한 스크롤). 축 끝 뒤에는 늘 화면 한 폭이 있고, 오른쪽 끝까지 밀 때마다 한 폭씩
	 * (눈금 둘 이상) 는다 — 열 번까지(`MAX_EXTEND_STEPS`). **저장하지 않는다** — 보는 자리다.
	 */
	private tailSteps = 0;
	/**
	 * 앞쪽(지난 날짜)으로 늘린 횟수 — 뒤쪽과 **같은 규칙**이다(1.2 2차 확인 — "날짜 트랙은 왼쪽으로도 무한으로"). 축 앞에도 늘 화면
	 * 한 폭이 있고, 왼쪽 끝까지 밀 때마다 한 폭씩 는다 — 열 번까지. 앞에 붙인 만큼 원점이 당겨지고, 보던 자리는
	 * `keepViewOnOriginShift` 가 그만큼 밀어 그대로 둔다. 저장하지 않는다.
	 */
	private headSteps = 0;
	/**
	 * 처음 그리기는 **오늘에서** 연다(1.2 2차 확인 — "처음 화면이 열리면 오늘 기준으로"). 오늘 단추와 같은 자리다. 한 번 열고 나면
	 * 다시 그리기·데이터 갱신·편집은 보던 자리를 지킨다. 화면 폭이 없어(숨은 칸·아직 안 붙은 임베드) 못 갔으면 폭이 생길 때까지
	 * 남겨 둔다(`watchLayout`). 저장하지 않는다 — 뷰를 다시 열면 또 오늘이다.
	 */
	private openAtToday = true;
	/** 마지막으로 그린 뷰 이름 — 같은 종류 뷰 사이 전환을 알아챈다(`afterRender`). 아직 안 그렸으면 undefined. */
	private drawnViewName: string | null | undefined = undefined;
	/** 마지막으로 **보인** 그리기의 트랙 폭 — 숨은 칸(폭 0)의 그리기가 축 원점을 옮기지 않게 이 폭으로 센다(`afterRender`). */
	private shownTrackWidth = 0;
	/** 화면 폭이 있는 그리기를 한 번이라도 했는가 — 그 뒤의 폭 0 은 "아직 안 붙음" 이 아니라 "숨음" 이다. */
	private shownOnce = false;
	/** 숨은 칸에서 그려 화면 재기를 미뤘다 — 보일 때 `relayoutAfterShow` 가 한다. */
	private relayoutOnShow = false;
	/** 숨은 동안 데이터로 원점이 옮겨진 몫 — 숨은 칸은 넣는 스크롤을 먹지 않아 보일 때 민다. */
	private shiftOnShow = 0;
	/**
	 * 이번 화면에 그린 연관 목록의 서명(부모 경로와 그 연관 경로들). 링크 해석 알림이 와도 이것이 같으면 다시 그리지 않는다
	 * (교차 검토 지적 4 — 편집기 자동 저장마다 뷰 전체를 한 번 더 그렸다).
	 */
	private linkSignature = '';
	private readonly drawnLinks: string[] = [];
	private resolvedTimer = 0;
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

		// 판 안 가로 스크롤 띠 — 행들 뒤에서 판 자리에 붙어(sticky) 화면 아래에 남는다. 진짜 스크롤 요소라 막대·끌기·키가 코어 그대로다.
		this.paneScrollEl = this.tableEl.createDiv({ cls: 'bases-plus-tl-pane-scroll' });
		this.paneSpacerEl = this.paneScrollEl.createDiv({ cls: 'bases-plus-tl-pane-spacer' });
		this.paneScrollEl.hide();
		this.registerDomEvent(this.paneScrollEl, 'scroll', () => this.setPaneScroll(numberOf(this.paneScrollEl, 'scrollLeft')));

		// 머리 — 왼쪽 위 빈칸(열 이름 줄이 그 **바닥**에 온다)과 축 층을 한 줄에 세운다(A3).
		this.headEl.addClass('bases-plus-tl-head');
		this.cornerEl = this.headEl.createDiv({ cls: 'bases-plus-tl-corner' });
		this.headCellsEl = this.cornerEl.createDiv({ cls: 'bases-plus-tl-corner-cols' });
		this.dividerEl = this.cornerEl.createDiv({ cls: 'bases-plus-tl-divider' });
		/*
		 * 그룹 모두 접기 단추는 왼쪽 판 머리(코너)의 열 이름 줄 맨 왼쪽에 선다(1.2 3차) — 표의 머리줄과 같은 자리다.
		 * 열 이름 줄이 아니라 코너에 단다: 판 안 가로 스크롤은 열 이름 칸만 밀므로 단추는 제자리에 남는다.
		 */
		this.cornerEl.appendChild(this.collapseAllEl);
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
		this.registerDomEvent(this.scrollEl, 'scroll', () => {
			this.queueLabels();
			this.extendAtEnd();
			this.extendAtStart();
		});
		this.watchLayout();
		/*
		 * 링크 해석이 끝나면 연관 목록이 바뀌었을 수 있다 — 역인덱스를 버리고, 연관을 켠 뷰만 다시 그린다(F3 "캐시가 준비되면
		 * 다시 그린다"). 컨트롤러의 갱신은 해석 **전**(`changed`)에 와서 그때 읽은 링크 표가 한 박자 늦다.
		 */
		this.registerEvent(
			this.app.metadataCache.on('resolved', () => {
				this.backlinkIndex = null;
				if (this.data && (this.config?.get(SHOW_OUTLINKS_KEY) === true || this.config?.get(SHOW_BACKLINKS_KEY) === true)) {
					this.queueLinkCheck();
				}
			})
		);
		// 확대·축소가 **무엇을 고정하는가**가 핵심이다 — 휠은 포인터 아래 날짜를 붙잡는다(B4).
		this.registerDomEvent(this.scrollEl, 'wheel', (evt) => this.onWheel(evt), {
			passive: false,
		});
	}

	onunload(): void {
		this.cancelBar();
		if (this.resolvedTimer) timerHostOf(this.rootEl).clearTimeout?.(this.resolvedTimer);
		this.resolvedTimer = 0;
		// 폴더 감시 해제는 표(부모)가 맡는다 — 항목 추가가 그쪽으로 올라갔다(공통-4).
		super.onunload();
	}

	/**
	 * 계획은 표가 세운다. 여기서 더하는 것은 날짜 속성이 없을 때의 안내 띠뿐이다.
	 */
	protected buildPlan(): RowPlan {
		// 그리기 첫 자리 — 지난 그리기가 중간에 멈췄어도 연관 서명은 이번 행으로만 센다.
		this.drawnLinks.length = 0;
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
		/*
		 * 같은 base 의 **같은 종류 뷰 둘 사이**를 오가면 코어가 이 인스턴스를 그대로 두고 config 만 갈아 끼운다(1.15.0 app.js
		 * 오프셋 2231575 `update` — 종류가 다를 때만 새로 만든다). 그린 뷰 이름(공개 `config.name`)이 바뀌었으면 처음 여는 것으로
		 * 친다 — 오늘에서 열고, 늘린 횟수와 지난 축을 버린다(교차 검토 지적 3). 이름을 바꿔도 같은 길이다(그때도 오늘로 간다).
		 */
		const viewName = typeof this.config?.name === 'string' ? this.config.name : null;
		const switched = this.drawnViewName !== undefined && viewName !== this.drawnViewName;
		this.drawnViewName = viewName;
		if (switched) {
			this.openAtToday = true;
			this.headSteps = 0;
			this.tailSteps = 0;
		}
		const previous = switched ? null : this.range;
		/*
		 * 축은 **데이터가 요구하는 길이와 화면이 요구하는 길이 중 긴 쪽**이다. 짧으면 오른쪽에 격자도
		 * 행 선도 없는 빈 띠가 남는데, 임베드에서는 폭이 좁아 안 보이고 base 를 직접 열었을 때만 드러난다
		 * (마스터 1차 요청 3번). 눈금 하나를 더 얹어 반 칸이 남지 않게 한다.
		 */
		const clientWidth = numberOf(this.scrollEl, 'clientWidth');
		const trackWidth = Math.max(0, clientWidth - this.labelWidth);
		/*
		 * 축을 세는 트랙 폭 — **숨은 칸(폭 0)이면 마지막으로 보인 폭**이다(교차 검토 지적 2). 코어는 안 보이는 탭을 `display: none` 으로
		 * 감추는데(1.15.0 app.js 오프셋 1407216) 그 동안에도 링크 알림·노트 지우기 같은 길로 다시 그려진다. 앞뒤 한 폭이 0 으로 빠지면
		 * 원점이 한 폭 뒤로 가고, 크로미움은 다시 보일 때 옛 scrollLeft 를 되살려 날짜 트랙이 한 폭(일 배율 18일) 밀린 채 굳었다.
		 * 보이지만 트랙이 0 인 좁은 칸(판이 뷰보다 넓다)은 그 폭 그대로다 — 늘리지 않는 막기가 그 값에 기댄다.
		 */
		if (clientWidth > 0) this.shownTrackWidth = trackWidth;
		const axisTrack = clientWidth > 0 ? trackWidth : this.shownTrackWidth;
		/*
		 * 보던 자리는 **축을 바꾸기 전에** 읽는다(`keepViewOnOriginShift`). 축이 줄어든 뒤에 읽으면 브라우저가 이미 새 끝으로 깎아 둔
		 * 값이라, 접어서 원점이 뒤로 간 화면이 0 으로 떨어졌다(1년 이른 연관 행을 접으면 부모 막대 화면 x 394 → 928 — 실브라우저
		 * `timeline-linked-axis`). 바로 위 폭 읽기가 이미 레이아웃을 맞춰 둬 읽기 값이 더 들지 않는다.
		 */
		const scrolledBefore = numberOf(this.scrollEl, 'scrollLeft');
		const fillUnits = axisTrack > 0 ? axisTrack / level.width + 1 : 0;
		/*
		 * 데이터 끝 뒤에 **화면 한 폭**(1.2 요구 33 ⓐ) — 오늘 근처에서 끝나는 막대의 긴 글자가 축 끝에서 잘리지 않고, 더 밀어 볼
		 * 자리가 생긴다. 끝에 닿아 늘린 만큼(`tailSteps` × 한 폭, 눈금 둘 이상)을 더한다(ⓑ 무한 스크롤). 화면 폭을 모르면(하네스)
		 * 0 이고, 트랙이 안 보이면(왼쪽 판이 뷰보다 넓다) 늘린 것도 안 더한다.
		 */
		const screenUnits = axisTrack > 0 ? Math.ceil(axisTrack / level.width) : 0;
		const tailUnits = screenUnits === 0 ? 0 : screenUnits + this.tailSteps * Math.max(MIN_EXTEND_STEP_UNITS, screenUnits);
		/*
		 * 앞쪽도 **같은 규칙**(1.2 2차 확인) — 데이터 시작(과 오늘) 앞에 화면 한 폭, 왼쪽 끝에 닿아 늘린 만큼 더. 이 한 폭이 있어야
		 * 처음 열 때 오늘을 화면 가운데에 세울 수 있다(오늘 앞에 반 폭이 없으면 0 에 막혀 오늘이 왼쪽 끝에 붙는다).
		 */
		const headUnits = screenUnits === 0 ? 0 : screenUnits + this.headSteps * Math.max(MIN_EXTEND_STEP_UNITS, screenUnits);
		const range = buildRange(datesOf(rows.concat(linkedBars)), level, weekStart, today, fillUnits, tailUnits, headUnits);
		// 이번 화면의 연관 목록 서명 — 링크 해석 알림이 와도 이것이 같으면 다시 그리지 않는다.
		this.linkSignature = this.drawnLinks.join('\n\n');
		this.drawnLinks.length = 0;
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
		/*
		 * 숨은 칸(한 번 보인 뒤 폭 0)에서는 화면을 재는 셋(판 넘침, 줄 세로 자리, 막대 글자 자리)을 건너뛰고 보일 때 한다. 숨은 칸은
		 * 폭·스크롤·자리를 모두 0 으로 읽어, 재면 띠가 사라지고 판 밀기가 0 으로 풀리며 막대 글자가 스크롤 0 자리에 선다(교차 검토 지적 2
		 * 와 같은 길 — 실측 막대 글자 x 158 → −42, 판 밀기 30 → 0). 보이는 때는 `watchLayout` 이 안다.
		 */
		if (this.isHiddenAfterShown()) {
			this.relayoutOnShow = true;
			// 숨은 동안 데이터로 원점이 옮겨졌으면 그 차이를 모아 두었다가 보일 때 민다 — 숨은 칸은 넣는 스크롤을 먹지 않는다.
			this.shiftOnShow += originShift(previous, range);
			return;
		}
		if (clientWidth > 0) this.shownOnce = true;
		this.relayoutOnShow = false;
		this.syncPaneScroll();
		this.measureRows();
		const shift = this.shiftOnShow + originShift(previous, range);
		this.shiftOnShow = 0;
		this.keepViewOnOriginShift(shift, scrolledBefore);
		// 처음 그리기는 오늘에서 연다 — 화면 폭이 있을 때 한 번만. 그 뒤로는 위 줄이 보던 자리를 지킨다.
		if (this.openAtToday && trackWidth > 0) {
			this.openAtToday = false;
			this.scrollToToday();
		}
		this.updateLabels();
	}

	/**
	 * 축 원점이 옮겨졌으면 **보던 날짜를 그 자리에 둔다**. 연관 행을 펼쳐 이른 날짜가 들어오면 원점이
	 * 앞으로 당겨지고, 그대로 두면 같은 스크롤 위치에 다른 날짜가 와서 화면이 통째로 밀려 보인다. 접어서 원점이 뒤로
	 * 가면 반대로 당긴다(0 아래로는 안 간다). 배율이 바뀐 갱신은 손대지 않는다 — 확대·축소는 자기 기준점을 따로 잡는다.
	 * 왼쪽 끝에서 축 앞을 늘릴 때(`extendAtStart`)도 이 길이다 — 붙인 폭만큼 원점이 당겨져 그만큼 민다.
	 *
	 * @param shift 원점이 옮겨진 만큼(`originShift` — 숨은 동안 모아 둔 몫 포함).
	 * @param scrolledBefore 축을 바꾸기 전의 스크롤 자리(`afterRender` 머리에서 읽는다).
	 */
	private keepViewOnOriginShift(shift: number, scrolledBefore: number): void {
		if (shift === 0) return;

		this.setScrollLeft(scrolledBefore + shift);
	}

	/**
	 * 숨은 칸에서 그린 뒤 처음 보일 때 — 그때 건너뛴 화면 재기(판 넘침, 줄 세로 자리, 막대 글자)를 하고 숨은 동안 모아 둔 원점 차이만큼
	 * 민다. 크로미움은 다시 보일 때 숨기 전 스크롤을 되살려 둔다(교차 검토 실측) — 그 위에 민다.
	 */
	/** 한 번 보인 뒤 지금 폭이 0 인가 — 코어가 안 보이는 탭을 `display: none` 으로 감춘 때다. 아직 안 붙은 처음과는 다르다. */
	private isHiddenAfterShown(): boolean {
		return this.shownOnce && numberOf(this.scrollEl, 'clientWidth') === 0;
	}

	private relayoutAfterShow(): void {
		this.relayoutOnShow = false;
		this.syncPaneScroll();
		this.measureRows();

		const shift = this.shiftOnShow;
		this.shiftOnShow = 0;
		this.keepViewOnOriginShift(shift, numberOf(this.scrollEl, 'scrollLeft'));
		this.updateLabels();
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
		const picked = BAR_LABEL_PICK_KEYS.map((key) => this.readProperty(key)).filter(
			(property): property is BasesPropertyId => property !== null
		);

		return picked.length > 0 ? picked : readLegacyBarLabel(this.config);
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
		const barOf = this.barBuilder(startProperty, endProperty);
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

			out.push(barOf(track, entry));
		}

		return out;
	}

	/**
	 * 항목 하나 → 막대 하나. 쿼리 행과 연관 행이 **이 한 함수**를 쓴다 — 막대 글자·진행중 늘이기가 두 갈래로 갈리지 않게
	 * (1.2 — 연관 막대에 글자가 없던 것이 그 갈림이었다). 갱신마다 한 번 읽는 옵션은 바깥에서 묶어 둔다.
	 */
	private barBuilder(
		startProperty: BasesPropertyId | null,
		endProperty: BasesPropertyId | null
	): (track: TimelineTrack, entry: BasesEntry) => BarRow {
		const labelProperties = this.readBarLabelProperties();
		const rule = readInProgressRule(this.config);
		const today = atMidnight(new Date());

		return (track, entry) => {
			const start = entryDate(entry, startProperty);
			// 종료가 비었고 진행중이면 오늘까지 늘린다 — 달력과 **같은 규칙 함수**다(1.1 달력-6).
			const resolved = start
				? resolveEnd({ rule, entry, start, end: entryDate(entry, endProperty), today })
				: { end: null, extended: false };

			return {
				track,
				entry,
				file: entry.file,
				label: barLabelOf(entry.file, joinLabel(labelProperties.map((prop) => readEditableValue(entry, prop)))),
				start,
				end: resolved.end,
				extended: resolved.extended,
			};
		};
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
		this.syncBarGestures(track);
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

		return out;
	}

	/**
	 * 링크 해석 알림을 모아 한 번 본다 — 그동안 온 알림은 같은 한 번에 묶인다. 연관 목록(펼쳤든 안 펼쳤든 화살표가 걸린 목록)이
	 * 그린 때와 같으면 다시 그리지 않는다.
	 */
	private queueLinkCheck(): void {
		const host = timerHostOf(this.rootEl);
		if (this.resolvedTimer || typeof host.setTimeout !== 'function') return;

		this.resolvedTimer = host.setTimeout(() => {
			this.resolvedTimer = 0;
			if (this.linkSignatureNow() !== this.linkSignature) this.onDataUpdated();
		}, RESOLVED_DELAY);
	}

	/** 지금 링크 표로 본 연관 목록 서명 — 그릴 때(`afterRowAppended`)와 같은 행·같은 함수로 센다. */
	private linkSignatureNow(): string {
		const outlinks = this.config.get(SHOW_OUTLINKS_KEY) === true;
		const backlinks = this.config.get(SHOW_BACKLINKS_KEY) === true;
		if (!outlinks && !backlinks) return '';

		const parts: string[] = [];
		for (const row of this.rows) {
			const file = row.entry?.file;
			if (file) parts.push(linkSignatureOf(file, this.linkedFilesOf(file, outlinks, backlinks)));
		}

		return parts.join('\n\n');
	}

	/** 그 파일을 가리키는 파일들 — 역인덱스에서 읽는다. 해석된 링크만 들어 있어 "실제로 있는 파일" 조건이 아웃링크와 같다. */
	private backlinksOf(file: TFile | null): TFile[] {
		if (!file) return [];

		const out: TFile[] = [];
		for (const path of this.getBacklinkIndex().get(file.path) ?? []) {
			if (path === file.path) continue;

			const source = this.app.vault.getFileByPath(path);
			if (source) out.push(source);
		}

		return out;
	}

	private getBacklinkIndex(): Map<string, string[]> {
		if (this.backlinkIndex) return this.backlinkIndex;

		const index = new Map<string, string[]>();
		const all = this.app.metadataCache.resolvedLinks ?? {};
		for (const source of Object.keys(all)) {
			for (const target of Object.keys(all[source] ?? {})) {
				const list = index.get(target);
				if (list) list.push(source);
				else index.set(target, [source]);
			}
		}
		this.backlinkIndex = index;

		return index;
	}

	/**
	 * 펼칠 연관 파일 — 켠 방향(아웃링크·백링크)을 합쳐 **한 번씩만** 낸다. 연관끼리는 이름순이다 — 부모의 정렬·수동 순서는
	 * 부모 행에만 걸린다(F2).
	 */
	private linkedFilesOf(file: TFile | null, outlinks: boolean, backlinks: boolean): TFile[] {
		const byPath = new Map<string, TFile>();

		if (outlinks) for (const one of this.outlinksOf(file)) byPath.set(one.path, one);
		if (backlinks) for (const one of this.backlinksOf(file)) byPath.set(one.path, one);

		return Array.from(byPath.values()).sort((a, b) => a.basename.localeCompare(b.basename));
	}

	/**
	 * 부모 행 뒤에 연관 행을 끼운다. **여기서 끼워야 부모와 붙는다** — 표의 세우기(`placeRowEl`)는 앞서 세운 것
	 * 바로 뒤에 세우므로 부모 행 다음이 이 자리다(표 뷰가 이 훅을 연 이유다). 세우기는 표와 같은 함수라 이미
	 * 제자리인 연관 행은 옮기지 않는다 — 날짜 칸에 치는 도중 다시 그려도 포커스가 빠지지 않는다(1.2 요구 11).
	 */
	protected afterRowAppended(row: PlusRow): void {
		const outlinks = this.config.get(SHOW_OUTLINKS_KEY) === true;
		const backlinks = this.config.get(SHOW_BACKLINKS_KEY) === true;
		const on = outlinks || backlinks;
		const file = row.entry?.file ?? null;
		const children = on ? this.linkedFilesOf(file, outlinks, backlinks) : [];

		if (on && file) this.drawnLinks.push(linkSignatureOf(file, children));
		this.syncLinkToggle(row, file, on, children.length > 0);
		if (!file || children.length === 0 || !this.expandedLinks.has(file.path)) return;
		/*
		 * 접힌 그룹의 부모는 감춰져 있다 — 연관 행만 붙이면 **접힌 헤딩 아래에 떠 있는 줄**이 된다.
		 * 펼침은 그대로 기억하므로 그룹을 다시 펴면 함께 돌아온다. `row.el.hidden` 으로 가리지 않는다:
		 * 실물 `hide()` 는 `style.display` 만 바꾸고 `hidden` 은 건드리지 않는다(1.15.0 asar 실측).
		 */
		if (this.inCollapsedGroup(row)) return;

		const properties = this.getColumns();
		const propertyTypes = properties.map((property) => registeredPropertyType(this.app, property));

		for (const child of children) {
			const linked = this.getLinkedRow(linkedIdOf(file, child));
			const entry = linkedEntryOf(this.app, child);
			linked.parent = row;
			linked.attached = true;
			linked.el.show();
			linked.row.entry = entry;
			/*
			 * 칸은 **표가 그린다** — 값 표시·글/숫자 편집·체크박스 뒤집기·목록 알약·날짜 입력·이름 링크 열기가 쿼리 행과 한
			 * 코드다(1.2 요구 36 · 시트 192행). 쓰기는 표와 같은 `processFrontMatter` 라 그 연관 노트에 적힌다(관7). 편집 중인
			 * 칸을 건너뛰는 가드도 표의 것이라, 치는 도중 갱신이 와도 입력이 안 사라진다.
			 */
			this.syncCells(linked.row, entry, properties, propertyTypes);
			this.syncLinkedCells(linked);
			this.placeRowEl(linked.el);
		}
	}

	/**
	 * 연관 행의 칸을 윗줄에 맞춘다 — **개수는 지금 열 수, 폭은 부모 행 칸의 폭 규칙 그대로**다.
	 * 폭을 따로 계산하지 않고 베끼는 이유는 기준이 하나여야 어긋나지 않아서다(사용자 지정·내용 맞춤·채움·
	 * 끄는 중 어느 경우든 부모 칸이 이미 맞는 값을 갖고 있다).
	 */
	private syncLinkedCells(linked: LinkedRow): void {
		// 개수와 감추기는 표(`syncCells`)가 이미 맞췄다 — 여기서는 폭만 베낀다.
		linked.row.cells.forEach((cell, i) => {
			copyColumnWidth(linked.parent?.cells[i]?.el, cell.el);
			/*
			 * 이름 칸에는 `markdown-rendered` 가 있어야 링크가 링크로 보인다 — 코어는 `.internal-link` 를 **그 상자 안에서만**
			 * 칠한다(app.css:13388). 쿼리 행의 이름 칸은 `FileValue` 가 그 클래스를 붙여 주는데 연관 행은 `LinkValue` 라 우리가
			 * 붙인다. 다른 칸에는 붙이지 않는다 — 그 상자의 본문 규칙이 입력·알약에 번지지 않게.
			 */
			cell.valueEl.toggleClass('markdown-rendered', cell.property === FILE_NAME_PROPERTY);
		});
	}

	/** 표가 열 폭을 칠한 직후(내용 맞춤·끄는 중·되돌리기) — 행 풀 밖의 연관 행도 같은 폭을 받는다. */
	protected afterColumnWidths(): void {
		this.linkedRows.forEach((linked) => this.syncLinkedCells(linked));
		// 열 폭이 바뀌면 판을 넘친 만큼도 바뀐다 — 열 경계를 끄는 동안에도 띠가 따라간다.
		this.syncPaneScroll();
	}

	/**
	 * 자동 폭을 잴 때 **지금 펼쳐 붙은** 연관 행의 칸도 잰다(1.2 요구 35). 들여쓴 이름이 쿼리 이름보다 길면 첫 열이
	 * 그만큼 넓어진다. "지금 붙은 줄" 을 무엇으로 가리는지는 언제 재느냐에 달렸다.
	 *   - 그리는 중(내용 맞춤) — 이번 갱신에 세운 id(`usedLinkIds`). 떼기(`sweepLinkedRows`)가 재기보다 뒤라 `attached` 는
	 *     곧 떼어 낼 지난 줄까지 참이다 — 그것을 세면 접은 뒤에 폭이 안 돌아온다
	 *   - 그리기 밖(열 경계를 누르고 떼기·폭 되돌리기·폭 저장) — 떼기를 마친 `attached`. 그때 `usedLinkIds` 는 이미
	 *     비어 있어, 그것으로 거르면 연관 이름이 빠져 첫 열이 줄었다(교차 검토 지적 1 — 실브라우저 199 → 72px)
	 */
	protected extraMeasuredCells(index: number): HTMLElement[] {
		const out: HTMLElement[] = [];
		const rendering = this.isRendering();

		this.linkedRows.forEach((linked, id) => {
			const cellEl = linked.row.cells[index]?.el;
			const shown = rendering ? this.usedLinkIds.has(id) : linked.attached;
			if (shown && cellEl) out.push(cellEl);
		});

		return out;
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
		// 칸 상자 — 칸은 표(`syncCells` → `createCell`)가 열 수만큼 세운다. 클릭 갈래(이름 열기·편집)도 그쪽이 건다.
		const cellsEl = el.createDiv({ cls: 'bases-plus-tl-label' });
		const track = this.createTrack(el);
		/*
		 * 표의 행 모양에는 순서 손잡이 자리가 있다. 연관 행은 순서 대상이 아니라(계획 층 밖 — 디자인 F0 "다음 판") 감춘 빈
		 * 자리로 둔다. 여백 열 자리채움은 CSS 가 이미 연관 행에 늘 세운다(`.is-linked::before`).
		 */
		const handleEl = el.createDiv();
		handleEl.hide();
		const row: PlusRow = { el, cellsEl, cells: [], entry: null, handleEl, groupId: null };
		const linked: LinkedRow = { el, row, track, attached: false, parent: null, id };

		// 행 우클릭 — 쿼리 행과 같은 열기 메뉴다(표 `createRow`). 링크·막대 위는 그쪽 메뉴가 먼저 막는다.
		this.registerDomEvent(el, 'contextmenu', (evt) => {
			if (evt.defaultPrevented || !row.entry) return;

			evt.preventDefault();
			const menu = new Menu();
			addOpenItem(menu, this.app, row.entry.file, this.getOpenMode());
			menu.showAtMouseEvent(evt);
		});

		this.linkedRows.set(id, linked);

		return linked;
	}

	/**
	 * 이번 화면의 연관 막대들 — 칠하기는 쿼리 행과 같은 `syncBars` 가, 막대 하나는 같은 `barBuilder` 가 만든다. 그래서
	 * 막대 글자(`Bar label`)·값별 색과 기본 색(`Color by`·`Bar colors`)·진행중 늘이기가 쿼리 행과 같다(1.2 — 시트 192행
	 * "색상이 반영되지 않는다 … 제목이라던지 그런게 표시되지 않는다"). 날짜가 없으면 트랙만 비고 왼쪽 줄은 남는다(F3).
	 */
	private collectLinkedBars(startProperty: BasesPropertyId | null, endProperty: BasesPropertyId | null): BarRow[] {
		const barOf = this.barBuilder(startProperty, endProperty);
		const out: BarRow[] = [];

		this.linkedRows.forEach((linked, id) => {
			if (!this.usedLinkIds.has(id) || !linked.row.entry) return;

			out.push(barOf(linked.track, linked.row.entry));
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

			/*
			 * 그 줄에서 고치던 칸은 **표의 규칙대로 끝낸다**(대상이 바뀌어 끊을 때와 같은 `stopEdit` — 날짜·알약은 포커스만
			 * 빼고, 글 편집기는 친 값으로 닫는다). 안 끝내면 표가 그 칸을 편집 중으로 기억해, 다시 펼 때 떼어진 옛 입력을
			 * 그대로 둔다.
			 */
			for (const cell of linked.row.cells) cell.stopEdit?.();
			linked.el.remove();
			linked.attached = false;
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
		if (!evt.ctrlKey && !evt.metaKey) {
			this.onPaneWheel(evt);
			return;
		}

		evt.preventDefault();
		const box = rectOf(this.scrollEl);
		const anchor = box ? evt.clientX - box.left - this.labelWidth : undefined;

		this.zoom(evt.deltaY > 0 ? 1 : -1, anchor === undefined ? undefined : Math.max(0, anchor));
	}

	// ── 왼쪽 판 안 가로 스크롤 (1.2 요구 32) ─────────────────────────────────────────────

	/**
	 * 판을 넘친 만큼을 다시 재고 띠를 세우거나 감춘다. **잰 값은 열 머리 칸들의 폭 합계**다 — 밀기(transform)는 폭에
	 * 안 걸리지만 `scrollWidth` 에는 걸려 민 만큼 줄어든다. 레이아웃이 없는 하네스에서는 0 이라 띠가 안 선다.
	 */
	private syncPaneScroll(): void {
		// 숨은 칸은 폭을 0 으로 읽어 넘침이 0 이 된다 — 재지 않고 보일 때 잰다(표가 그리는 중 `afterColumnWidths` 로도 온다).
		if (this.isHiddenAfterShown()) {
			this.relayoutOnShow = true;
			return;
		}

		const columns = Array.from(this.headCellsEl.children as unknown as ArrayLike<HTMLElement>).filter((el) => el.hasClass('bases-plus-th'));
		const total = columns.reduce((sum, el) => sum + numberOf(el, 'offsetWidth'), 0);
		const overflow = Math.max(0, Math.round(total - numberOf(this.headCellsEl, 'clientWidth')));

		this.paneOverflow = overflow;
		if (overflow < 1) {
			this.paneScrollEl.hide();
			this.setPaneScroll(0);
			return;
		}

		this.paneScrollEl.show();
		// 띠 폭은 판 폭(CSS 변수)이라, 안쪽을 판 폭 + 넘친 만큼으로 두면 끝까지 민 자리가 곧 넘친 만큼이다.
		this.paneSpacerEl.setCssStyles({ width: `${this.labelWidth + overflow}px` });

		const next = Math.min(this.paneScroll, overflow);
		setScrollLeftOf(this.paneScrollEl, next);
		this.setPaneScroll(next);
	}

	private setPaneScroll(value: number): void {
		const at = Math.max(0, Math.min(Math.round(value), this.paneOverflow));

		this.paneScroll = at;
		this.scrollEl.setCssProps({ '--bases-plus-tl-pane-scroll': `${at}px` });
		// 밀지 않았을 때는 밀기 규칙 자체가 안 걸린다 — 칸마다 쌓임 맥락이 생기지 않아 지금 화면과 같다.
		this.scrollEl.toggleClass('is-pane-scrolled', at > 0);
	}

	/**
	 * **왼쪽 판 위의 가로 몸짓은 언제나 판의 것이다**(1.2 2차 확인 원문 "왼쪽 판 스크롤은 거기서만 동작 했으면 좋겠다" — 리드 결정으로
	 * 글자대로 읽는다). 날짜 트랙으로는 어떤 가로 몫도 보내지 않는다.
	 *   - 가로가 주인인 몸짓(트랙패드 옆 밀기·Shift+휠) — 판을 민다. 끝에 닿아도, 판이 넘치지 않아 밀 것이 없어도 받아서 버린다
	 *     (전에는 끝에서, 또 띠가 없을 때 날짜 트랙이 움직였다)
	 *   - 세로가 주인인 비스듬한 몸짓 — 가로 몫은 버리고 세로 몫만 우리가 굴린다(`scrollVertically`). 그대로 두면 브라우저가 가로 몫을
	 *     날짜 트랙에 준다. 세로는 우리 칸이 아니라 노트가 굴릴 때도 있다(임베드 — 코어 `.bases-embed` 높이 auto, 1.15.0 app.css 오프셋
	 *     388652) — 세로로 굴릴 수 있는 가장 가까운 조상에 준다
	 *   - 세로만인 몸짓 — 손대지 않는다(브라우저 그대로)
	 * 판 아래 띠는 진짜 스크롤 요소라 CSS(`overscroll-behavior-x`)가 끝 넘김을 막는다 — 여기 오지 않는다(`isInsidePane`).
	 *
	 * **판 안의 가로 스크롤 칸이 먼저다**(재검토 지적 1). 커서 밑의 칸(좁은 알약 칸)이 그 방향으로 더 갈 수 있으면 그 칸을 민다 —
	 * 브라우저 스크롤 넘김과 같은 "안쪽부터" 차례다. 알약 칸은 스크롤바를 감춰(`styles.css` `scrollbar-width: none`) 마우스로는 이
	 * 길뿐인데, 막으면 칸 밖 알약의 x 에 닿을 수 없었다. 그 칸이 끝이면 판, 판도 끝이면 버린다 — 날짜 트랙으로는 여전히 안 간다.
	 *
	 * **판의 자리**는 판 열 위 전부다(재검토 지적 3 — 리드 결정). 그룹 머리 줄과 손잡이 없는 줄의 여백 열처럼 판 요소가 아닌 줄 자체도
	 * 판 열(코너와 같은 가로 범위) 안이면 판이다. 날짜 트랙 쪽 자리는 그대로 날짜 트랙이다.
	 */
	private onPaneWheel(evt: WheelEvent): void {
		if (!this.isOverPane(evt)) return;

		const shifted = evt.deltaX === 0 && evt.shiftKey;
		const dx = shifted ? evt.deltaY : evt.deltaX;
		const dy = shifted ? 0 : evt.deltaY;
		if (dx === 0) return;

		evt.preventDefault();
		if (Math.abs(dy) > Math.abs(dx)) {
			scrollVertically(this.scrollEl, dy, evt.timeStamp);
			return;
		}
		// 판 안 칸이 먼저다 — 그 칸이 끝이거나 끝을 넘는 몫은 판으로 넘어온다(`scrollInnerHorizontally`).
		const outer = scrollInnerHorizontally(evt.target, this.scrollEl, dx, evt.timeStamp);
		if (outer === 0 || this.paneOverflow < 1) return;

		/*
		 * 판도 정수 px 로만 민다 — 느린 몸짓(한 번 1 미만)은 그대로 반올림하면 멎거나(0.4) 부풀었다(0.75 가 1). 못 민 나머지를 모아 다음
		 * 몸짓에 더한다(`takeScrollRest`). 끝에 닿으면 나머지를 버린다.
		 */
		const want = takeScrollRest(this.paneScrollEl, outer, evt.timeStamp);
		const next = Math.max(0, Math.min(this.paneScroll + want, this.paneOverflow));
		const applied = Math.round(next) - this.paneScroll;
		keepScrollRest(this.paneScrollEl, outer, next === this.paneScroll + want ? want - applied : 0, evt.timeStamp);
		if (applied === 0) return;

		setScrollLeftOf(this.paneScrollEl, this.paneScroll + applied);
		this.setPaneScroll(this.paneScroll + applied);
	}

	/**
	 * 휠이 판 위인가 — 판 요소 위(`isInsidePane`)이거나, 판 열(코너의 가로 범위) 안의 줄 자리다(그룹 머리 줄, 여백 열 자리채움).
	 * 판 아래 띠는 브라우저와 CSS 몫이라 빼고, 레이아웃이 없으면(하네스) 요소로만 본다.
	 */
	private isOverPane(evt: WheelEvent): boolean {
		/*
		 * 우리 스크롤 칸 **자신**이 대상이면 판이 아니다 — 날짜 트랙 가로 스크롤 막대 위나 줄 없는 빈자리다(재검토 2 R3-1). 판 열 가로
		 * 범위만 보면 막대의 왼쪽 위 휠까지 판으로 잡혀 날짜 트랙이 안 밀렸다. 막대 위 휠은 그 막대의 칸을 굴리는 것이 관례다.
		 */
		if (evt.target === this.scrollEl) return false;
		if (isInsideSelector(evt.target, '.bases-plus-tl-pane-scroll')) return false;
		if (isInsidePane(evt.target)) return true;

		const corner = boxOf(this.cornerEl);
		return !!corner && corner.right > corner.left && evt.clientX >= corner.left && evt.clientX < corner.right;
	}

	/**
	 * 오른쪽 끝에 닿으면 축을 화면 한 폭 더 늘린다(1.2 요구 33 ⓑ — "타임라인이 스크롤이 계속 되면 좋겠다"). 원점은 그대로라
	 * 보던 자리가 움직이지 않는다. 늘린 뒤에는 끝이 멀어져 같은 스크롤에서 다시 늘지 않는다.
	 */
	private extendAtEnd(): void {
		const clientWidth = numberOf(this.scrollEl, 'clientWidth');
		const scrollWidth = numberOf(this.scrollEl, 'scrollWidth');
		if (clientWidth <= 0 || scrollWidth <= clientWidth || !this.range) return;
		/*
		 * 트랙이 눈금 하나도 안 보이면(저장된 왼쪽 판 폭이 뷰보다 넓은 좁은 창·임베드) 늘려도 볼 것이 없고 축도 안 는다 — 늘리지
		 * 않는다. 안 막으면 끝 판정이 늘 참이라 스크롤 이벤트마다(세로도) 뷰 전체를 다시 그렸다(교차 검토 지적 1).
		 */
		if (clientWidth - this.labelWidth < this.range.width || this.tailSteps >= MAX_EXTEND_STEPS) return;

		// 눈금 하나만큼 남았으면 끝이다 — 픽셀 반올림으로 끝까지 못 닿는 경우를 받는다. 한 번에 눈금 둘 이상 늘어 같은 자리에서는 다시 안 는다.
		if (numberOf(this.scrollEl, 'scrollLeft') + clientWidth < scrollWidth - this.range.width) return;

		this.tailSteps++;
		this.onDataUpdated();
	}

	/**
	 * 왼쪽 끝에 닿으면 축 앞에 화면 한 폭을 더 붙인다(1.2 2차 확인 — "왼쪽으로도 무한으로"). 오른쪽(`extendAtEnd`)과 같은 문턱·같은
	 * 막기다. 원점이 그만큼 당겨지므로 다시 그린 뒤 `keepViewOnOriginShift` 가 스크롤을 붙인 폭만큼 밀어 보던 날짜를 제자리에 둔다
	 * — 막대·눈금·오늘 칸·막대 글자·끌기 스냅은 전부 그 원점에서 다시 재므로 함께 옮겨진다.
	 */
	private extendAtStart(): void {
		const clientWidth = numberOf(this.scrollEl, 'clientWidth');
		const scrollWidth = numberOf(this.scrollEl, 'scrollWidth');
		if (clientWidth <= 0 || scrollWidth <= clientWidth || !this.range) return;
		if (clientWidth - this.labelWidth < this.range.width || this.headSteps >= MAX_EXTEND_STEPS) return;

		// 눈금 하나만큼 남았으면 끝이다. 늘린 뒤에는 스크롤이 붙인 폭만큼 밀려 같은 자리에서는 다시 안 는다.
		if (numberOf(this.scrollEl, 'scrollLeft') > this.range.width) return;

		this.headSteps++;
		this.onDataUpdated();
	}

	/**
	 * 화면 폭이 생기는 때를 본다 — 웹 표준 `ResizeObserver`(그래프 뷰와 같다 · 모2)이고 정리는 `register` 가 맡는다(성5). 하는 일은 둘뿐이고
	 * 둘 다 아니면 아무것도 안 한다(창 폭을 바꿔도 다시 그리지 않는다).
	 *   - 처음 그릴 때 화면 폭이 없어(숨은 칸·아직 안 붙은 임베드) 오늘로 못 갔으면 한 번 다시 그려 거기서 간다
	 *   - 숨은 칸에서 그려 화면 재기를 미뤘으면(교차 검토 지적 2) 보일 때 그것만 한다(`relayoutAfterShow`) — 다시 그리지 않는다
	 */
	private watchLayout(): void {
		const view = this.scrollEl.ownerDocument?.defaultView as
			| { ResizeObserver?: new (callback: () => void) => { observe(el: HTMLElement): void; disconnect(): void } }
			| undefined;
		if (typeof view?.ResizeObserver !== 'function') return;

		const observer = new view.ResizeObserver(() => {
			const clientWidth = numberOf(this.scrollEl, 'clientWidth');
			if (!this.data || clientWidth <= 0) return;

			if (this.openAtToday) {
				if (clientWidth - this.labelWidth > 0) this.onDataUpdated();
				return;
			}
			if (this.relayoutOnShow) this.relayoutAfterShow();
		});

		observer.observe(this.scrollEl);
		this.register(() => observer.disconnect());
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
		this.syncPaneScroll();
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
			pointStartEl,
			pointEndEl,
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

	/**
	 * 이 막대에서 **어떤 몸짓을 받을지** — 그 몸짓이 바꾸는 값을 쓸 수 있을 때만이다(1.2 마스터 결정 D24 — 처음부터 막는다).
	 * 쓰기 쪽 막기(`writeDates`)가 최후 방어이고, 여기는 쓸 수 없는 손잡이를 아예 세우지 않는 화면 쪽 규칙이다.
	 *   - 시작 손잡이 — 시작이 노트 속성이고 종료 속성을 정했을 때(정하지 않았으면 고칠 끝이 없다 — C3 그대로)
	 *   - 끝 손잡이 — 종료가 노트 속성이고, 오늘까지 늘린 끝이 아닐 때(1.1 달력-6)
	 *   - 통째 이동 — 시작이 노트 속성이고, 종료 **값**이 있는 항목이면 종료도 노트 속성일 때(종료만 못 옮기면 기간이 바뀐다)
	 * 달력 기준 429행 "쓸 자리가 없으면 손잡이를 아예 안 세운다" 를 쓸 수 없는 속성(파일 날짜·수식)까지 넓힌 것이다.
	 * 오늘까지 늘린 막대는 종료 값이 없다(`hasEndValue`) — 늘린 끝은 그린 자리다.
	 */
	private barGestures(track: TimelineTrack): Record<GestureKind, boolean> {
		const startProperty = this.getStartProperty();
		const endProperty = this.getEndProperty();
		const startWritable = isEditableProperty(startProperty);
		const endWritable = isEditableProperty(endProperty);

		return {
			start: startWritable && endProperty !== null,
			end: endWritable && !track.extended,
			move: startWritable && (!hasEndValue(track) || endProperty === null || endWritable),
		};
	}

	/** 손잡이를 세우거나 감추고, 옮길 수 없는 막대에 표식을 단다(커서가 손이 아니라 화살표 — 칸반 잠금과 같은 어휘). */
	private syncBarGestures(track: TimelineTrack): void {
		const allowed = this.barGestures(track);

		for (const el of [track.startHandleEl, track.pointStartEl]) {
			if (allowed.start) el.show();
			else el.hide();
		}
		for (const el of [track.endHandleEl, track.pointEndEl]) {
			if (allowed.end) el.show();
			else el.hide();
		}
		track.barEl.toggleClass('is-locked', !allowed.move);
		track.pointEl.toggleClass('is-locked', !allowed.move);
	}

	private onBarStart(track: TimelineTrack, kind: GestureKind, evt: PointerEvent): void {
		if (evt.button !== 0 || this.bar || !track.active || !track.start) return;

		const allowed = this.barGestures(track);
		// 받을 수 없는 손잡이는 서 있지 않다 — 그래도 누름이 닿으면 막대로 넘긴다(그 막대의 규칙을 따른다).
		if (kind !== 'move' && !allowed[kind]) return;

		evt.preventDefault();
		evt.stopPropagation();

		this.bar = {
			kind,
			pointerId: evt.pointerId,
			track,
			startX: evt.clientX,
			fromStart: track.start,
			fromEnd: track.end ?? track.start,
			/*
			 * 원래 종료가 없던 항목을 그냥 옮겼다고 종료를 새로 만들지 않는다 — 끝을 끌었을 때만 생긴다. **오늘까지 늘린 막대도
			 * 종료가 없던 항목이다**(1.1 달력-6) — 늘린 끝을 종료로 읽으면 통째 이동·시작 손잡이가 정한 적 없는 종료를 썼다
			 * (2차 교차 검토 지적 A). 늘린 끝은 미리보기의 길이로만 쓴다(`fromEnd`).
			 */
			hadEnd: hasEndValue(track),
			locked: kind === 'move' && !allowed.move,
			moved: false,
			detachKeys: this.watchEscape(),
		};

		if (!this.bar.locked) track.barEl.addClass('is-dragging');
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
		// 옮길 수 없는 막대는 따라가지 않는다 — 움직였다는 것만 기억해 떼어도 열리지 않게 한다.
		if (gesture.locked) return;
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

		if (gesture.locked) return;

		const next = this.nextDates(gesture, evt.clientX - gesture.startX);
		void this.writeDates(track, next.start, next.end, gesture.hadEnd || gesture.kind === 'end', {
			start: gesture.fromStart,
			end: gesture.hadEnd ? gesture.fromEnd : null,
		});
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
	 *
	 * **노트 속성에만 쓴다**. 날짜 옵션은 파일 날짜·수식도 고를 수 있는데, 그 날짜를 끌거나 빈 트랙을 누르면
	 * `writeValue` 가 접두를 떼고 이름만 써 프론트매터에 `ctime` 이 새로 생기거나 수식 이름과 같은 노트 속성을 덮었다.
	 * 이 몸짓이 **바꾸는** 값 중 하나라도 쓸 수 없으면 아무것도 쓰지 않는다 — 통째 이동에서 종료만 쓰면 기간이 바뀐다.
	 * 바뀌지 않는 쪽(끝 손잡이를 끌 때의 시작)이 쓸 수 없는 자리면 그것만 건너뛴다. 막으면 다시 그려 원래 자리로 돌린다.
	 *
	 * @param from 몸짓 전의 시작·종료. 빈 트랙 클릭처럼 전에 없던 값이면 null 이다.
	 */
	private async writeDates(
		track: TimelineTrack,
		start: Date,
		end: Date,
		writeEnd: boolean,
		from: { start: Date | null; end: Date | null }
	): Promise<void> {
		const file = track.file;
		const startProperty = this.getStartProperty();
		const endProperty = this.getEndProperty();
		if (!file || !startProperty) return;

		const startWritable = isEditableProperty(startProperty);
		const endWritable = isEditableProperty(endProperty);
		const startChanged = from.start === null || start.getTime() !== from.start.getTime();
		const endChanged = writeEnd && (from.end === null || end.getTime() !== from.end.getTime());

		if ((startChanged && !startWritable) || (endChanged && endProperty !== null && !endWritable)) {
			this.onDataUpdated();
			return;
		}

		if (startWritable) {
			const before = this.originalText(file, startProperty);
			await writeValue(this.app, file, startProperty, formatLike(before, start));
		}

		if (endProperty && writeEnd && endWritable) {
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
		// 시작이 노트 속성이 아니면 쓸 자리가 없다 — 누르기를 받지 않는다(1.2 마스터 결정 D24).
		if (!isEditableProperty(startProperty)) return;

		const box = rectOf(track.el);
		if (!box) return;

		evt.preventDefault();
		evt.stopPropagation();

		const at = startOfUnit(dateAt(range, evt.clientX - box.left), range.unit, range.weekStart);
		void this.writeDates(track, at, at, false, { start: null, end: null });
	}

	/**
	 * 쓰기 전 원문 — 시각이 붙어 있던 값은 시각을 지키려고 읽는다(`formatLike`). 쿼리 밖 파일(연관 행)은 항목이
	 * 없으므로 **프론트매터 원문**에서 읽는다. 빈 문자열로 두면 `2026-08-05T10:30` 이 날짜만 남고 시각이 지워진다.
	 */
	private originalText(file: TFile, property: BasesPropertyId): string {
		const entry = (this.data?.data ?? []).find((candidate) => candidate.file?.path === file.path);
		if (entry) return readEditableValue(entry, property);

		const front = this.app.metadataCache.getFileCache(file)?.frontmatter;

		return front ? readFrontmatterText(front, property) : '';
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

/**
 * 예전 글자 칸(`barLabel`)의 줄들 — 한 줄에 속성 id 하나. 1.2 전에 `property` 옵션으로 고른 값은 문자열로 남아 있어 그것도 읽는다.
 * 손으로 고친 `.base` 에서 오는 값이라 관대하게 읽는다(`resolvePageSize` 선례 · F5).
 */
function readLegacyBarLabel(config: BasesViewConfig): BasesPropertyId[] {
	const stored = config.get(BAR_LABEL_KEY);
	const lines = Array.isArray(stored) ? stored : typeof stored === 'string' ? [stored] : [];

	return lines
		.filter((line): line is string => typeof line === 'string')
		.map((line) => line.trim())
		.filter((line) => line !== '') as BasesPropertyId[];
}

/** 고른 속성이 전부 비어 있으면 파일 이름으로 떨어진다 — 막대가 이름 없이 서는 상태를 만들지 않는다. */
function barLabelOf(file: TFile | null, text: string): string {
	const trimmed = text.trim();

	return trimmed !== '' ? trimmed : file?.basename ?? '';
}

/**
 * 축 원점이 옮겨진 만큼(px) — 새 축에서 지난 원점의 자리다. 배율이 바뀐 갱신은 0 이다(확대·축소는 자기 기준점을 따로 잡는다).
 * 지난 축이 없으면(처음, 같은 종류 뷰 전환) 0 이다.
 */
function originShift(previous: AxisRange | null, range: AxisRange): number {
	if (!previous || previous.unit !== range.unit || previous.width !== range.width) return 0;

	return xOf(range, previous.origin);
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

function setScrollLeftOf(el: HTMLElement, value: number): void {
	const target = el as unknown as { scrollLeft?: number };
	if (typeof target.scrollLeft === 'number' && target.scrollLeft !== Math.round(value)) target.scrollLeft = Math.round(value);
}

/**
 * 판 요소 위인가 — 행의 왼쪽 판, 머리의 왼쪽 위 칸(열 이름 줄 포함), 순서 손잡이 열. 팝아웃 창은 realm 이 달라 `instanceof` 대신
 * 능력으로 본다. 판 요소가 아닌 줄 자리(그룹 머리 줄, 손잡이 없는 줄의 여백 열 자리채움 `::before`)는 판 열 위치로 가린다
 * (`PlusTimelineView.isOverPane`).
 */
function isInsidePane(target: EventTarget | null): boolean {
	return isInsideSelector(target, '.bases-plus-tl-label, .bases-plus-tl-corner, .bases-plus-order-handle');
}

/** 그 선택자의 요소 안인가. 팝아웃 창은 realm 이 달라 능력으로 본다. */
function isInsideSelector(target: EventTarget | null, selector: string): boolean {
	const candidate = target as { closest?(selector: string): unknown } | null;

	return !!candidate && typeof candidate.closest === 'function' && !!candidate.closest(selector);
}

/** 화면 가로 범위. 레이아웃이 없으면(하네스) null. */
function boxOf(el: HTMLElement): { left: number; right: number } | null {
	const measurable = el as { getBoundingClientRect?: () => { left: number; right: number } };

	return typeof measurable.getBoundingClientRect === 'function' ? measurable.getBoundingClientRect() : null;
}

/**
 * 커서 밑에서 판 안의 가로 스크롤 칸(좁은 알약 칸)을 먼저 민다 — 휠 기본 동작을 막았으니 브라우저 대신 "안쪽부터" 차례를 지킨다.
 * 대상부터 위로 우리 스크롤 칸 전까지, 사용자가 가로로 굴릴 수 있는 칸(계산된 `overflow-x` 가 auto·scroll)이 그 방향으로 더 갈 수
 * 있으면 그 칸을 민다. 판 상자처럼 `overflow: hidden` 으로 자르기만 하는 칸은 건너뛴다.
 *
 * @returns 바깥(판)으로 넘길 몫 — 다 밀었으면 0. 그 칸이 끝이면 모아 둔 나머지까지 더한 값째, 끝을 넘으면 넘은 몫이다(`nudgeScroll`).
 */
function scrollInnerHorizontally(target: EventTarget | null, stop: HTMLElement, dx: number, at: number): number {
	const view = stop.ownerDocument?.defaultView;
	let el = target as HTMLElement | null;
	if (!el || typeof view?.getComputedStyle !== 'function') return dx;

	let rest = dx;
	for (; el && el !== stop && rest !== 0; el = el.parentElement) {
		const max = numberOf(el, 'scrollWidth') - numberOf(el, 'clientWidth');
		if (max < 1) continue;

		const overflow = view.getComputedStyle(el).overflowX;
		if (overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay') continue;

		rest = nudgeScroll(el, 'scrollLeft', rest, at);
	}

	return rest;
}

/**
 * 세로 몫만 굴린다 — 판 위 비스듬한 몸짓의 가로 몫을 버리느라 휠 기본 동작을 막았을 때 쓴다. 우리 스크롤 칸부터 위로 올라가며 세로로
 * 더 굴릴 수 있는 첫 칸에 준다(브라우저의 스크롤 넘김과 같은 차례). 우리 칸은 CSS 가 `overflow: auto` 로 정해 두어 바로 보고, 조상은
 * 계산된 `overflow-y` 로 사용자가 굴릴 수 있는 칸인지 본다. 문서 자체(body·html)는 굴리지 않는다 — 옵시디언은 노트도 안쪽 칸이 굴린다.
 */
function scrollVertically(from: HTMLElement, dy: number, at: number): void {
	let rest = dy;
	const doc = from.ownerDocument;
	const view = doc?.defaultView;

	for (let el: HTMLElement | null = from; el && el !== doc?.body && el !== doc?.documentElement; el = el.parentElement) {
		const max = numberOf(el, 'scrollHeight') - numberOf(el, 'clientHeight');
		if (max < 1) continue;
		if (el !== from) {
			const overflow = view?.getComputedStyle(el).overflowY;
			if (overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay') continue;
		}

		rest = nudgeScroll(el, 'scrollTop', rest, at);
		if (rest === 0) return;
	}
}

/**
 * 스크롤 칸을 그만큼 밀고 **실제로 움직였는지** 읽어 본다. 끝을 우리가 `scrollWidth − clientWidth` 로 세면 정수라, 화면 확대의 분수
 * 끝(80.909)에서 매번 81 을 넣고 브라우저가 깎아 "밀었다" 로 돌아와 그 몸짓을 바깥(판)으로 못 넘기고 갇혔다. RTL 칸은 범위가 −max…0
 * 이라 0…max 로 자르면 음수 쪽으로 아예 못 갔다. 넣은 뒤 읽은 값은 둘 다 브라우저가 정한다.
 *
 * **넣은 값의 나머지는 모은다.** 브라우저는 넣는 값을 기기 픽셀로 맞춰, 느린 몸짓(한 번 1 미만)은 사라지고 1.5 는 1 이 됐다 — 맥
 * 트랙패드의 느린 끝(관성 꼬리, 천천히 미는 손)에서 칸이 멈칫했다. 못 넣은 만큼을 칸마다 모아 다음 몸짓에 더한다(`takeScrollRest`).
 *
 * **"끝" 과 "모으는 중" 을 가른다** — 넣기 전에 그 방향으로 남은 거리(`scrollRoom`)를 잰다. 안 움직인 것만 보고 가르면, 끝에 닿은
 * 칸 위 느린 몸짓을 "모으는 중" 으로 먹어 바깥(판)이 덜 밀렸다(한 번 0.4 → 받은 16 중 3).
 *   - 남은 거리가 1px 미만이면 끝이다 — 모은 값째 바깥으로 넘긴다
 *   - 이번 몫이 남은 거리를 넘으면 끝까지 밀고 넘은 몫을 바깥으로 넘긴다(관성 꼬리가 칸 끝을 지나 판으로 이어진다)
 *   - 그 밖에는 이 칸의 몫이다 — 브라우저가 못 넣은 나머지를 모은다
 *
 * @returns 바깥 칸으로 넘길 몫 — 다 이 칸이 가졌으면 0.
 */
function nudgeScroll(el: HTMLElement, key: 'scrollLeft' | 'scrollTop', delta: number, at: number): number {
	const want = takeScrollRest(el, delta, at);
	const room = scrollRoom(el, key, want);

	if (room < 1) {
		keepScrollRest(el, delta, 0, at);
		return want;
	}

	const before = numberOf(el, key);
	el[key] = before + want;
	const moved = numberOf(el, key) - before;

	if (Math.abs(want) > room) {
		keepScrollRest(el, delta, 0, at);
		/*
		 * 넘길 몫은 몸짓 방향으로만 — 칸의 정수 끝(141)이 실제 끝(141.791 — CSS zoom 0.67)보다 작으면 브라우저가 기기 픽셀로 맞추며
		 * 넣으려던 값보다 더 밀어, 넘길 몫이 음수가 돼 판을 1px 뒤로 밀었다. 더 민 만큼은 이 칸이 가진 것으로 친다.
		 */
		const over = want - moved;
		return Math.sign(over) === Math.sign(delta) ? over : 0;
	}

	keepScrollRest(el, delta, want - moved, at);
	return 0;
}

/**
 * 그 방향으로 더 밀 수 있는 거리(px). 범위는 0…max 이고, 오른쪽에서 왼쪽(RTL) 칸의 가로는 −max…0 이다(크로미움 표준). max 는 정수라
 * 화면 확대의 분수 끝(81.818)이 max(81)를 조금 넘을 수 있다 — 그때는 0 아래로 나와 끝으로 읽힌다.
 */
function scrollRoom(el: HTMLElement, key: 'scrollLeft' | 'scrollTop', delta: number): number {
	const now = numberOf(el, key);
	const max = key === 'scrollLeft' ? numberOf(el, 'scrollWidth') - numberOf(el, 'clientWidth') : numberOf(el, 'scrollHeight') - numberOf(el, 'clientHeight');
	const rtl = key === 'scrollLeft' && el.ownerDocument?.defaultView?.getComputedStyle(el).direction === 'rtl';
	const low = rtl ? -max : 0;
	const high = rtl ? 0 : max;

	return delta > 0 ? high - now : now - low;
}

/**
 * 스크롤 칸마다 못 넣은 나머지(px)와 그 몸짓의 방향·때. 칸이 떨어지면 함께 사라지게 약한 표다. 판은 띠 요소를 열쇠로 쓴다.
 */
const scrollRests = new WeakMap<object, { rest: number; sign: number; at: number }>();
/** 이만큼 쉬면 새 몸짓이다 — 나머지를 버린다. 트랙패드 휠 이벤트는 수 ms 간격이라 넉넉하다. */
const SCROLL_REST_PAUSE = 150;

/** 이번 몸짓에 넣을 값 — 같은 방향으로 이어지는 몸짓이면 모아 둔 나머지를 더한다. 방향이 바뀌었거나 잠시 멈췄으면 버린다. */
function takeScrollRest(owner: object, delta: number, at: number): number {
	const kept = scrollRests.get(owner);
	if (!kept || kept.sign !== Math.sign(delta) || at - kept.at > SCROLL_REST_PAUSE) return delta;

	return delta + kept.rest;
}

function keepScrollRest(owner: object, delta: number, rest: number, at: number): void {
	scrollRests.set(owner, { rest: Math.abs(rest) < 0.001 ? 0 : rest, sign: Math.sign(delta), at });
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

function timerHostOf(el: HTMLElement): TimerHost {
	return el.ownerDocument?.defaultView ?? window;
}

/** 부모 하나의 연관 목록 서명 — 줄바꿈은 경로에 못 들어가는 문자라 구분자로 안전하다(`linkedIdOf` 와 같은 이유). */
function linkSignatureOf(parent: TFile, children: TFile[]): string {
	return [parent.path].concat(children.map((child) => child.path)).join('\n');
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
 * 뷰 옵션 — 표의 칸을 그대로 받고 타임라인 것만 더한다(H). 1.2 3차로 묶음에 나눠 담았다(키·종류·기본값은 그대로).
 * 묶음 이름과 차례는 다섯 뷰 공용이다(`OPTION_GROUPS`) — 같은 키의 칸은 달력·표와 같은 묶음에 선다.
 * - 묶지 않음 — 날짜 속성 둘(정하지 않으면 화면이 비어 있다, 빈 화면 안내가 가리키는 칸), 그다음 표의 열기 방식·그룹 대상 속성
 * - `Display` 행 자르기(표) · `Items` 막대 색·글자 · `Order` 수동 순서(표) · `Links` 연관 행 · `In progress` 진행중 막대(달력)
 */
function timelineViewOptions(config: BasesViewConfig, host: PlusTableHost): BasesAllOptions[] {
	const table = tableOptionParts(config, host);

	return [
		{ type: 'property', key: START_DATE_KEY, displayName: t('Start date') },
		{ type: 'property', key: END_DATE_KEY, displayName: t('End date') },
		// 열기 방식과 그룹에 넣는 방법(`Group target property`) — 정의는 표(그 안의 groupSeed) 한 곳.
		...table.top,
		optionGroup(OPTION_GROUPS.display, table.display),
		optionGroup(OPTION_GROUPS.items, [
			// 막대 색 — 달력 `Color by` 와 같은 키·같은 묶음이다(한 base 에서 같은 값이 두 색이면 안 된다).
			{ type: 'property', key: COLOR_BY_KEY, displayName: t('Color by') },
			// 막대 글자 고르기 칸 셋(1.2 요구 34). 비우면 파일 이름이다.
			...BAR_LABEL_PICK_KEYS.map((key, i): BasesOptions => ({ type: 'property', key, displayName: t('Bar label {{n}}', { n: String(i + 1) }) })),
			/*
			 * 예전 글자 칸 — **그 칸이 실제로 쓰일 때만 보인다**(고르기 칸이 모두 비었고 값이 있을 때). 거기 적힌 값이 막대에 걸리고
			 * 있는데 칸을 숨기면 어디서 오는 글자인지 찾을 수 없다. 비우면 사라진다.
			 */
			{
				type: 'multitext',
				key: BAR_LABEL_KEY,
				displayName: t('Bar label (old text field)'),
				shouldHide: () =>
					BAR_LABEL_PICK_KEYS.some((key) => typeof config.get(key) === 'string' && config.get(key) !== '') ||
					readLegacyBarLabel(config).length === 0,
			},
		]),
		optionGroup(OPTION_GROUPS.order, table.order),
		optionGroup(OPTION_GROUPS.links, [
			/*
			 * 연관 파일(1.1 타임라인-1) — **기본이 꺼짐**이라 쓰던 base 는 바뀌지 않는다. 2026-08-08 에
			 * 취소된 기능의 골격 재도입이고, 그때 취소 사유가 임베드였다(F 장 개정 절).
			 */
			{ type: 'toggle', key: SHOW_OUTLINKS_KEY, displayName: t('Show outlinks') },
			// 백링크(1.2 요구 37) — 바로 옆, 같은 꼴. 기본 꺼짐.
			{ type: 'toggle', key: SHOW_BACKLINKS_KEY, displayName: t('Show backlinks') },
		]),
		/*
		 * 진행중 막대(1.1 달력-6) — **달력과 같은 키·같은 묶음**이라 한 base 에서 두 뷰가 같은 항목을 같은 길이로 그린다.
		 * 종료가 비어 있어도 상태가 이 값이면 오늘까지 늘려 그린다. 둘 다 정해야 규칙이 선다.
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
