import { AbstractInputSuggest, parsePropertyId, setIcon } from 'obsidian';
import type { App, BasesEntry, BasesPropertyId, TFile } from 'obsidian';
import { valueTypeOf } from '../shared/renderValue';

/**
 * 셀에서 바로 프론트매터 값을 고친다(마스터 명시 요구, 실기동 3차).
 *
 * 쓰기는 전부 공개 API 다 — `FileManager.processFrontMatter`. 네이티브 표도 같은 API 로 쓴다
 * (1.13.4 app.js `updateProperty` 실측). 원자적이고 YAML 형식을 코어가 유지해 준다(개발 원칙 관7).
 *
 * **비공개 접근 1지점**: 값이 비어 있는 셀은 값 객체가 없어 타입을 알 수 없다. 그때만
 * `app.metadataTypeManager` 로 그 속성에 등록된 타입을 읽는다 — 없으면 텍스트로 떨어진다.
 * 이 파일이 그 접근을 격리한다.
 */
export type EditableKind = 'text' | 'number' | 'checkbox' | 'date' | 'datetime' | 'list';

/** 프론트매터 속성만 고칠 수 있다. file.*·formula.* 는 파일 자체나 계산식이라 네이티브도 읽기 전용이다. */
export function isEditableProperty(property: BasesPropertyId | null): property is BasesPropertyId {
	return !!property && parsePropertyId(property).type === 'note';
}

/**
 * 한 줄 입력으로 다룰 수 없는 값. 객체·계산 오류뿐이고 나머지는 전부 편집한다 —
 * 네이티브는 `note.*` 면 무엇이든 위젯 편집기를 띄우므로 여기 목록이 짧을수록 패리티가 높다.
 */
const UNEDITABLE_VALUE_TYPES = ['object', 'error'];

export function isEditableValueType(valueType: string | null): boolean {
	return valueType === null || UNEDITABLE_VALUE_TYPES.indexOf(valueType) === -1;
}

/**
 * 값이 비어 있는 셀의 값 타입. 빈 값은 `NullValue` 로 오고 그 static `type` 이 문자열 `"Null"` 이라
 * (1.13.4 app.js 오프셋 2158669) 우리 `valueTypeName()` 을 거치면 **JS null 이 아니라 문자열 `'null'`** 이다.
 * 이 둘을 같이 보지 않으면 빈 칸이 전부 텍스트 입력으로 떨어진다(마스터 6차 4번 — 빈 날짜 칸).
 */
const EMPTY_VALUE_TYPE = 'null';

function isEmptyValueType(valueType: string | null): boolean {
	return valueType === null || valueType === EMPTY_VALUE_TYPE;
}

/**
 * 이 칸이 **글자를 치는 칸**인지 — 텍스트·숫자·목록. 커서 모양을 가르는 데 쓴다(요구: "텍스트·숫자·목록의
 * 입력 위치에서만 텍스트 커서, 나머지 편집 가능 셀은 기본 커서").
 *
 * **긍정형으로 판정한다.** 10차에는 체크박스만 빼는 부정형이었는데, 요구의 "체크박스 **등** 나머지" 에는
 * 날짜·시각도 들어간다 — 그 둘이 텍스트 커서로 남아 정리가 안 된 것처럼 보였다(프리뷰 실측: 날짜 칸 `text`).
 * 빼는 목록은 앞으로도 늘 수 있으니 "치는 칸"을 세는 쪽이 안전하다.
 *
 * `resolveEditableKind` 와 달리 값 문자열이 필요 없어 셀마다 `toString()` 을 부르지 않는다.
 */
export function isTypingProperty(
	app: App,
	property: BasesPropertyId | null,
	valueType: string | null
): boolean {
	if (!isEditableProperty(property)) return false;

	switch (valueType) {
		case 'number':
		case 'list':
		case 'string':
			return true;
		// 눌러서 뒤집거나(체크박스) 달력으로 고르는(날짜·시각) 칸은 치는 칸이 아니다.
		case 'boolean':
		case 'date':
			return false;
	}

	// 링크·URL 등 나머지 값은 저장 원문을 텍스트로 고친다.
	if (!isEmptyValueType(valueType)) return true;

	// 값이 비면 등록된 유형을 본다. 모르는 유형은 텍스트 입력으로 떨어지므로 치는 칸이다.
	const kind = registeredKind(app, parsePropertyId(property).name);

	return kind === null || kind === 'text' || kind === 'number' || kind === 'list';
}

/**
 * 목록으로 등록된 속성에 **목록이 아닌 값 하나**가 들어 있을 때 코어가 알약 하나로 감싸는 값 타입들.
 * 프론트매터 스칼라가 Bases 값이 될 때 나올 수 있는 타입만 센다(1.15.0 app.js `fromFrontMatter` — 문자열은
 * 링크 → URL → 날짜 순으로 시도한 뒤 일반 변환). 객체는 감쌀 수 없어 넣지 않는다 — **긍정형 목록**이다.
 */
const WRAPPED_SCALAR_TYPES = ['string', 'number', 'boolean', 'date', 'link', 'url'];

/**
 * 이 칸을 **알약으로 그릴지** 정한다(7차 1번). 값이 목록이면 당연히 알약이고, 값이 비어 있으면 등록된
 * 속성 유형이 목록 계열(multitext·tags·aliases)일 때 알약이다 — 빈 태그 칸에도 바로 추가할 수 있어야 한다.
 * 값에서 문자열을 뽑지 않아 셀마다 `toString()` 을 부르지 않는다.
 *
 * **목록 속성에 글자 하나로 적힌 값도 알약이다**(표-4 · 마스터 확인 "텍스트 형태로 입력된 값은 수정이
 * 안되었다"). `status: 진행중` 처럼 적으면 값이 목록이 아니라 문자열로 오는데, 전에는 그것을 평문으로 그리고
 * 편집은 목록 종류라고 막아(`beginEdit` 의 `kind === 'list'`) 칸이 아무 반응도 없었다. 코어 위젯은 그 값을
 * 알약 하나로 감싼다(app.js `Gp`: `String.isString(o)?[o]:[String(o)]`) — 문서 속성에서 "하나로" 보이는 것이 그것이다.
 */
export function isChipProperty(
	app: App,
	property: BasesPropertyId | null,
	valueType: string | null
): property is BasesPropertyId {
	if (!isEditableProperty(property)) return false;
	if (valueType === 'list') return true;
	if (!isEmptyValueType(valueType) && WRAPPED_SCALAR_TYPES.indexOf(valueType ?? '') === -1) return false;

	return registeredKind(app, parsePropertyId(property).name) === 'list';
}

/**
 * 이 열이 **목록 타입으로 등록돼 있는지**(`multitext`·`tags`·`aliases`). 값이 비어 있어도 판정이 서므로
 * 목록값 순서 메뉴가 나올 열을 이것으로 가른다(디자인 F2). 값에서 아무것도 읽지 않는다.
 */
export function isListProperty(app: App, property: BasesPropertyId | null): property is BasesPropertyId {
	if (!isEditableProperty(property)) return false;

	return registeredKind(app, parsePropertyId(property).name) === 'list';
}

/**
 * 셀에 심는 **등록된 속성 타입**. 정렬을 그린 값이 아니라 이 값으로 잡아야 빈 숫자 칸도 우측에 선다
 * (디자인 E5 — 네이티브 `data-property-type` 과 같은 자리·같은 이름).
 * `note.*` 가 아니면 등록된 위젯이 없으므로 null 이고, 그때는 값 타입이 정렬을 잡는다.
 */
export function registeredPropertyType(app: App, property: BasesPropertyId | null): string | null {
	if (!isEditableProperty(property)) return null;

	return registeredWidget(app, parsePropertyId(property).name);
}

/**
 * 체크박스로 등록된 속성인지 — 제목 앞자리(`Before title`)가 글리프인지 알약인지를 가른다. 안 고른 자리(null)는
 * 체크박스가 아니다. **포함 판정**이다 — 등록 타입이 곧 체크박스 여부라 빼는 목록을 세지 않는다.
 * 달력과 칸반이 이 한 함수를 본다(칸반 기준 F 7·8번 — 두 뷰의 거동이 같아야 한다).
 */
export function isCheckboxProperty(app: App, property: BasesPropertyId | null): boolean {
	return property !== null && registeredPropertyType(app, property) === 'checkbox';
}

/**
 * 무슨 입력으로 고칠지 정한다 — 곧 **그 노트의 값이 지금 어떤 형태인가**다. 값이 있으면 그 값의 타입(공개
 * `Value.type`)이 우선이고, **값이 비어 있으면** 등록된 속성 타입을 본다 — 빈 날짜 칸에 달력이 뜨는 경로가 이것이다.
 * 빈 칸이 편집이 안 되던 것은 앞서, 빈 칸의 타입을 못 찾던 것은 여기서 고쳤다.
 *
 * 등록 타입과 값 형태가 어긋나면 **값 형태를 따른다**(1.2 마스터 결정 D18 — "해당 속성 형태로. 목록형태면 그렇게,
 * 텍스트 형태면 그렇게"). 코어도 값 객체를 등록 타입이 아니라 원문의 형태로 만든다(1.15.1 app.js 오프셋 1950458
 * `fromFrontMatter` — 글자는 링크·URL·날짜를 시도한 뒤 글자다).
 */
export function resolveEditableKind(
	app: App,
	property: BasesPropertyId,
	valueType: string | null,
	current: string
): EditableKind {
	switch (valueType) {
		case 'number':
			return 'number';
		case 'boolean':
			return 'checkbox';
		case 'date':
			// 날짜와 날짜+시각은 값 타입이 같다. 저장 문자열이 시각을 담고 있으면 시각까지 고칠 수 있어야 한다
			// (네이티브도 `mod-date` / `mod-datetime` 두 입력으로 갈린다).
			return /^\d{4}-\d{2}-\d{2}[T ]/.test(current) ? 'datetime' : 'date';
		case 'list':
			return 'list';
	}

	// 문자열·링크·URL 등은 저장된 원문(`[[노트]]` 형태 포함)을 그대로 고친다.
	if (!isEmptyValueType(valueType) && valueType !== 'string') return 'text';

	const registered = registeredKind(app, parsePropertyId(property).name);

	/*
	 * **글자 값은 글로 고친다** — 등록 타입이 체크박스·숫자·날짜여도 그렇다(D18). 그 편집기들은 글을 담지 못한다:
	 * 체크박스는 글을 `true` 로 덮고(1.2 요구 14 의 가드가 막았다), 숫자·날짜 입력은 글자를 빈칸으로 비워 나가는 순간
	 * 빈 값 = 속성 삭제로 저장했다(크로미움 149 실측 — `due: "next week"` 가 지워졌다).
	 * 목록 속성에 글자 하나로 적힌 값만 목록이다 — 코어도 알약 하나로 감싸고 고치면 목록이 된다(표-4).
	 * 빈 글자는 고칠 원문이 없어 등록 타입을 따른다.
	 */
	if (valueType === 'string' && current.trim() !== '' && registered !== 'list') return 'text';

	return registered ?? 'text';
}

/**
 * 그 노트의 그 칸이 **체크박스 형태**인가 — 값이 참거짓이거나, 비었는데 체크박스로 등록된 속성이다. 제목 앞자리가
 * 글리프로 설지와 뒤집기를 받을지를 이것으로 가른다(D18 — 등록 타입이 아니라 값의 형태). 노트 속성만이다 —
 * 파일 속성·수식은 뒤집어 쓸 자리가 없다.
 */
export function isCheckboxForm(app: App, entry: BasesEntry, property: BasesPropertyId | null): boolean {
	if (!isEditableProperty(property)) return false;

	return resolveEditableKind(app, property, valueTypeOf(entry, property), readEditableValue(entry, property)) === 'checkbox';
}

/**
 * 고른 글자를 **그 칸의 형태대로** 바꾼다 — 목록이면 배열, 숫자면 숫자, 체크박스면 참거짓, 그 밖은 글자다.
 * 글자가 그 형태로 안 읽히면 글자 그대로다(값을 지어내지 않는다). 값 메뉴가 쓴다.
 */
export function valueInForm(kind: EditableKind, text: string): unknown {
	if (kind === 'list') return [text];

	if (kind === 'number') {
		const parsed = Number(text);
		return text.trim() !== '' && Number.isFinite(parsed) ? parsed : text;
	}

	if (kind === 'checkbox' && (text === 'true' || text === 'false')) return text === 'true';

	return text;
}

/**
 * 편집기에 채울 현재 값. **화면 글자가 아니라 값 객체에서 읽는다** — 날짜·체크박스는 입력 요소로 그려져
 * 화면 텍스트가 비어 있고("날짜 칸을 누르면 값이 지워지던" 원인), 링크는 화면에 보이는 글자와
 * 저장된 원문(`[[노트|별칭]]`)이 다르다.
 */
export function readEditableValue(entry: BasesEntry, property: BasesPropertyId): string {
	try {
		const value = entry.getValue(property);
		if (!value) return '';

		// 빈 값은 NullValue 로 오고 toString() 이 문자열 "null" 이다 — 그대로 쓰면 그 글자가 입력칸에 박힌다.
		const text = value.toString();
		return text === 'null' ? '' : text;
	} catch (error) {
		console.error('Bases Plus: could not read the current property value.', error);
		return '';
	}
}

export interface CellEditRequest {
	app: App;
	file: TFile;
	property: BasesPropertyId;
	kind: EditableKind;
	/** 편집기가 들어갈 자리. 원래 값 마크업은 호출부가 비운다. */
	el: HTMLElement;
	/** 현재 화면에 보이던 문자열 — 입력 초기값으로 쓴다. */
	current: string;
	/** 목록 편집기가 항목을 하나씩 읽는 통로 — 쉼표로 나누는 것보다 정확하다. */
	entry: BasesEntry;
	/** 편집이 끝났을 때(저장·취소 모두). 호출부가 셀을 다시 그린다. */
	onDone: () => void;
}

/**
 * 조합(IME) 중의 Enter·Escape 는 우리 것이 아니다 — 한글·일본어는 그 키로 글자를 **확정**한다.
 * 가로채면 확정 전 글자가 입력칸에 반영되기 전에 저장이 돌아 방금 친 글자가 사라진다
 * (마스터 6차 3번 "엔터를 쳐도 값이 반영되지 않는다"). 네이티브도 속성 편집기마다 같은 가드를 둔다
 * (1.13.4 app.js — 숫자 편집기 오프셋 1864000 부근, 다중값 편집기 오프셋 1822474: `if (!e.isComposing)`).
 */
function isComposing(evt: KeyboardEvent): boolean {
	return evt.isComposing === true;
}

/**
 * 셀 자리에 편집기를 띄운다. Enter·포커스 이탈이면 저장, Escape 면 취소 — 네이티브 속성 편집기와 같은 규칙이다.
 *
 * **목록·날짜는 여기 오지 않는다** — 그 칸들은 표시 상태부터 살아 있는 편집기라 편집 모드 자체가 없다
 * (`renderChipCell` · `renderDateCell`). 체크박스도 편집기를 띄우지 않고 호출부가 바로 뒤집는다.
 *
 * @returns 편집을 밖에서 끝내는 통로(저장하고 닫는다). 대상이 바뀌어 그 칸을 다시 그려야 할 때 쓴다.
 */
export function beginCellEdit(request: CellEditRequest): () => void {
	const { el, kind, current } = request;
	// 텍스트만 여러 줄이다 — 나머지 종류(숫자·날짜)는 줄바꿈이 값으로 성립하지 않는다.
	const multiline = kind === 'text';
	const inputEl = multiline
		? el.createEl('textarea', { cls: 'bases-plus-cell-input bases-plus-cell-textarea', attr: { rows: '1' } })
		: el.createEl('input', { cls: 'bases-plus-cell-input', attr: { type: inputType(kind) } });

	inputEl.value = current;
	inputEl.focus();
	inputEl.select();
	if (multiline) fitToContent(inputEl);
	// 날짜는 한 번 눌러 달력이 뜨는 것이 네이티브 감각에 가깝다 — 클릭 핸들러 안이라 사용자 제스처가 살아 있다.
	if (kind === 'date' || kind === 'datetime') showPicker(inputEl as HTMLInputElement);

	let settled = false;
	const finish = (commit: boolean): void => {
		if (settled) return;
		settled = true;

		if (commit) void writeProperty(request, parseInput(kind, inputEl.value));
		request.onDone();
	};

	// input·textarea 합집합에서는 이벤트 맵 추론이 무너진다 — 리스너 등록만 HTMLElement 로 좁혀 쓴다.
	const eventEl: HTMLElement = inputEl;

	eventEl.addEventListener('keydown', (evt) => {
		if (isComposing(evt)) return;

		if (evt.key === 'Enter') {
			// Shift+Enter 는 줄바꿈이다 — 코어 속성 편집기와 같은 규칙(app.js 오프셋 1851500: `if (e.shiftKey) return`).
			// 그냥 Enter 는 저장이라, 표시 상태의 한 줄 말줄임(가이드 절 A)과도 어긋나지 않는다.
			if (multiline && evt.shiftKey) return;

			evt.preventDefault();
			finish(true);
		} else if (evt.key === 'Escape') {
			evt.preventDefault();
			finish(false);
		}
	});
	// 줄이 늘면 편집기도 같이 자란다 — 셀은 편집 중에만 높이를 푼다(styles.css `.is-editing`).
	if (multiline) eventEl.addEventListener('input', () => fitToContent(inputEl));
	eventEl.addEventListener('blur', () => finish(true));
	// 편집 중 클릭이 행 열기·다른 셀 편집으로 새지 않게 한다.
	eventEl.addEventListener('click', (evt) => evt.stopPropagation());

	return () => finish(true);
}

/**
 * 여러 줄 편집기의 높이를 내용에 맞춘다. `scrollHeight` 를 읽으려면 먼저 높이를 비워야 한다 —
 * 안 그러면 줄을 지워도 한 번 늘어난 높이가 그대로 남는다. 레이아웃이 없는 하네스에서는 둘 다 없어 건너뛴다.
 */
function fitToContent(inputEl: HTMLElement): void {
	const measurable = inputEl as unknown as { scrollHeight?: unknown };
	if (typeof measurable.scrollHeight !== 'number') return;

	// 인라인 높이를 비우면 CSS 의 `height: auto` 로 돌아간다 — 편집기가 서는 두 자리(표 칸 `.bases-plus-cell-textarea`,
	// 카드 속성 줄 `.bases-plus-cal-prop-value .bases-plus-cell-input`) 모두 styles.css 가 auto 를 준다. 고정 값은 인라인에 쓰지 않는다(공식 lint).
	inputEl.setCssStyles({ height: '' });
	inputEl.setCssStyles({ height: `${measurable.scrollHeight}px` });
}

/**
 * 이 칸을 **살아 있는 날짜 입력으로 그릴지** 정한다(표-1 · 1.1). 값이 날짜면 저장 문자열이 시각을 담았는지로
 * 갈리고, 값이 비어 있으면 등록된 속성 유형이 날짜 계열일 때다 — 빈 날짜 칸도 그 자리에서 고칠 수 있어야 한다.
 *
 * @returns 날짜 칸이 아니면 null.
 */
export function dateCellKind(
	app: App,
	property: BasesPropertyId | null,
	valueType: string | null,
	current: string
): 'date' | 'datetime' | null {
	if (!isEditableProperty(property)) return null;

	if (valueType === 'date') return /^\d{4}-\d{2}-\d{2}[T ]/.test(current) ? 'datetime' : 'date';
	if (!isEmptyValueType(valueType)) return null;

	const kind = registeredKind(app, parsePropertyId(property).name);

	return kind === 'date' || kind === 'datetime' ? kind : null;
}

export interface DateCellRequest {
	app: App;
	file: TFile;
	property: BasesPropertyId;
	kind: 'date' | 'datetime';
	/** 입력이 들어갈 자리. 호출부가 비운 뒤 넘긴다. */
	el: HTMLElement;
	/** 저장된 원문 — 입력 값으로 옮겨 넣는다. */
	current: string;
	/** 입력칸에 포커스가 들고 날 때. 호출부가 그동안 이 셀을 다시 그리지 않게 표시한다. */
	onFocusChange: (focused: boolean) => void;
}

/**
 * 날짜·날짜시각 셀을 **잠기지 않은 입력**으로 그린다(표-1 · 추가 조사 안 2).
 *
 * 전에는 `Value.renderTo` 를 태웠는데 코어 `DateValue.renderTo` 는 **언제나 `disabled` 입력**을 만들고
 * (1.13.7 app.js 오프셋 2167349) 코어 스타일시트가 잠긴 입력을 반투명으로 칠한다
 * (`input[type='date']:disabled { opacity: 0.5 }`, app.css:8258-8268). 프리뷰 실측에서 그 칸만
 * opacity 0.5 · 같은 행 텍스트 칸은 1 이었다 — 마스터가 말한 "값이 있어도 회색" 이 이것이다.
 *
 * 네이티브 표는 `note.*` 를 속성 편집기로 그려서 잠기지 않은 입력을 세운다(app.js 오프셋 1861175):
 * `cls: "metadata-input metadata-input-text mod-date", type: "date", attr: { max: "9999-12-31" }`.
 * 마크업을 그대로 따르므로 달력 아이콘·구분자 색·빈 값 표시가 전부 코어 규칙을 그냥 탄다.
 *
 * 커밋 자리만 네이티브와 다르다 — 코어는 blur 에서 쓰고(오프셋 1859700) 우리는 `change` 에서 쓴다.
 * 달력에서 고른 즉시 저장되는 쪽이 표에서 자연스럽고, 값이 안 바뀌면 쓰지 않으므로 파일을 덧쓰지 않는다.
 *
 * @returns 그린 입력 요소. 저장 원문이 날짜 형식이 아니면 null 이고 호출부가 값 렌더로 떨어진다.
 */
export function renderDateCell(request: DateCellRequest): HTMLElement | null {
	const { kind } = request;
	const initial = dateInputValue(kind, request.current);
	if (initial === null) return null;

	const inputEl = request.el.createEl('input', {
		cls: `metadata-input metadata-input-text mod-${kind} bases-plus-date-input`,
		attr: {
			type: kind === 'date' ? 'date' : 'datetime-local',
			// 네이티브와 같은 상한 — 연도 칸에 다섯 자리를 못 넣게 막는다(app.js 오프셋 1861175·1861714).
			max: kind === 'date' ? '9999-12-31' : '9999-12-31T23:59',
		},
	});

	inputEl.value = initial;
	// 빈 값 표시는 코어 규칙이 읽는 표식이다 — 평시 감춤·안내 글자 색이 전부 여기 걸린다(app.css:15704).
	inputEl.toggleClass('is-empty', initial === '');

	let saved = initial;

	inputEl.addEventListener('input', () => inputEl.toggleClass('is-empty', inputEl.value === ''));
	inputEl.addEventListener('change', () => {
		if (inputEl.value === saved) return;

		saved = inputEl.value;
		void writeValue(request.app, request.file, request.property, storedDateValue(kind, inputEl.value));
	});
	inputEl.addEventListener('keydown', (evt) => {
		// 조합 중 Enter·Escape 는 한글을 확정하는 키다 — 네이티브 날짜 편집기도 같은 가드를 둔다.
		if (isComposing(evt)) return;

		if (evt.key === 'Enter') {
			evt.preventDefault();
			inputEl.blur();
		} else if (evt.key === 'Escape') {
			evt.preventDefault();
			// 되돌리기 — 코어도 Escape 에서 마지막 값으로 되돌리고 포커스를 뺀다(app.js 오프셋 1859700).
			inputEl.value = saved;
			inputEl.toggleClass('is-empty', saved === '');
			inputEl.blur();
		}
	});
	inputEl.addEventListener('focus', () => request.onFocusChange(true));
	inputEl.addEventListener('blur', () => request.onFocusChange(false));
	// 날짜 칸 클릭이 행 열기로 새지 않게 한다 — 알약 칸과 같은 규칙이다.
	inputEl.addEventListener('click', (evt) => evt.stopPropagation());

	return inputEl;
}

/**
 * 저장 원문 → 입력칸 값. `<input type=date>` 는 `YYYY-MM-DD`, `datetime-local` 은 `YYYY-MM-DDTHH:mm(:ss)`
 * 만 받아들이고 그 밖의 문자열은 **조용히 빈 칸이 된다** — 그러면 값이 있는데도 빈 칸으로 보인다.
 * 그래서 형식이 안 맞으면 null 을 돌려 호출부가 기존 값 렌더로 떨어지게 한다.
 */
function dateInputValue(kind: 'date' | 'datetime', raw: string): string | null {
	const trimmed = raw.trim();
	if (trimmed === '') return '';

	const match = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?))?/.exec(trimmed);
	if (!match) return null;

	if (kind === 'date') return match[1];

	return match[2] ? `${match[1]}T${match[2]}` : `${match[1]}T00:00`;
}

/** 입력칸 값 → 저장 값. 비면 null 이라 속성이 지워진다. 시각은 네이티브처럼 초까지 적는다(코어 `format`). */
function storedDateValue(kind: 'date' | 'datetime', raw: string): string | null {
	if (raw === '') return null;
	if (kind === 'date') return raw;

	return raw.length === 16 ? `${raw}:00` : raw;
}

export interface ChipCellRequest {
	app: App;
	file: TFile;
	property: BasesPropertyId;
	entry: BasesEntry;
	/** 알약이 들어갈 자리. 호출부가 비운 뒤 넘긴다. */
	el: HTMLElement;
	/** 현재 화면 문자열 — 항목을 못 세는 값일 때 쉼표로 나누는 대비 경로에 쓴다. */
	current: string;
	/** 입력칸에 포커스가 들고 남을 때. 호출부가 그동안 이 셀을 다시 그리지 않게 표시한다. */
	onFocusChange: (focused: boolean) => void;
	/**
	 * 입력칸의 제안 목록이 될 값들(표-2) — 표는 이 base 안 값과 볼트 노트들이 쓴 값을 넘긴다(1.2 요구 8).
	 * 호출부가 넘기지 않으면 제안을 붙이지 않는다.
	 */
	suggestValues?: () => string[];
	/**
	 * 알약을 끌어 차례를 바꾼다(표-3·표-8). **드래그 모듈은 뷰가 소유한다** — 캡처를 뷰 루트가 쥐어야
	 * 갱신에서 안 풀리기 때문이다(표-9 와 같은 이유). 셀은 슬롯과 저장 방법만 넘긴다.
	 */
	beginOrder?: (evt: PointerEvent, session: ChipOrderSession) => void;
}

/** 알약 차례 바꾸기 한 번에 필요한 것 — 셀이 만들고 뷰가 그 위에서 드래그를 돌린다. */
export interface ChipOrderSession {
	/** 좌표 기준이자 표시자의 부모. */
	containerEl: HTMLElement;
	indicatorEl: HTMLElement;
	/** 지금 화면에 선 알약들 — 자리 번호가 곧 슬롯 id 다(같은 값이 둘 이상일 수 있다). */
	pillEls: HTMLElement[];
	/** 끌기 시작한 알약의 자리. */
	from: number;
	/** 새 차례로 저장한다. */
	commit: (order: number[]) => void;
	/** 끝났을 때(저장·취소 모두) — 재그리기 금지를 푼다. */
	done: () => void;
}

/**
 * 목록·태그 셀을 **표시 상태에서도** 알약으로 그린다(마스터 7차 1번 — "셀에서 텍스트와 구분되지 않음.
 * tags 와 같은 형태로 보여지고, 바로 x 로 제거 가능하고, 별도 UI 변경 없이 바로 추가되도록").
 *
 * 6차의 알약 편집기와 다른 점은 **편집 모드가 없다는 것**이다. 알약과 입력칸이 늘 떠 있고, x 를 누르면
 * 그 자리에서 지워져 바로 저장되며, 뒤쪽 입력칸에 치고 Enter 를 누르면 바로 항목이 는다.
 * 준거는 네이티브 문서 속성 편집기의 상시 알약 UI 다(`.multi-select-container`, app.js 오프셋 1822474).
 *
 * @returns 다시 그릴 때 호출부가 붙잡아 둘 입력 요소.
 */
export function renderChipCell(request: ChipCellRequest): HTMLElement {
	// 값 객체가 아니라 **프론트매터 원문**에서 읽는다 — 태그의 `#` 과 글자 하나짜리 목록 값(`readChipItems` 주석).
	const items = readChipItems(request.app, request.entry, request.property, request.current);
	const containerEl = request.el.createDiv({ cls: 'multi-select-container bases-plus-chips' });
	// 알약 차례를 바꿀 때 서는 **세로** 막대. 표의 가로 막대와 같은 어휘이고 방향만 다르다(표-3·표-8).
	const indicatorEl = containerEl.createDiv({ cls: 'bases-plus-drop-indicator bases-plus-chip-drop' });
	const inputEl = containerEl.createEl('input', {
		cls: 'bases-plus-cell-multi-input bases-plus-chip-input',
		attr: { type: 'text' },
	});
	const pillEls: HTMLElement[] = [];

	const save = (): Promise<void> =>
		writeValue(request.app, request.file, request.property, items.length > 0 ? items.slice() : null);

	// 실물 `HTMLInputElement` 에는 포커스 여부를 묻는 속성이 없다(스텁에만 있다) — 우리 리스너로 센다.
	let inputFocused = false;
	/** 알약 하나를 고치는 중인가(표-4). 그동안에는 끌기도, 다시 그리기도 하지 않는다. */
	let editingPill = false;
	let redrawing = false;
	const redraw = (): void => {
		redrawing = true;
		containerEl.empty();
		containerEl.appendChild(indicatorEl);
		pillEls.length = 0;
		items.forEach((item, index) =>
			pillEls.push(
				createPill(
					containerEl,
					item,
					() => {
						// 편집 모드 없이 그 자리에서 지우고 바로 저장한다.
						items.splice(index, 1);
						redraw();
						/*
						 * 지운 뒤 칸이 쉬고 있으면(x 를 누르면 포커스가 입력칸에서 알약으로 갔다가 그 알약과 함께 떨어진다) 쉬는 모습으로 —
						 * 그대로 두면 줄어든 칸 끝으로 깎인 자리에 남아 첫 알약 앞이 잘려 보인다(`…료 ×` 와 같은 꼴, 교차 검토 지적 1).
						 */
						if (!inputFocused) containerEl.scrollLeft = 0;
						void save();
					},
					(pillEl) => editPill(index, pillEl)
				)
			)
		);
		containerEl.appendChild(inputEl);
		redrawing = false;
	};

	/**
	 * 알약을 붙이거나 뗀 뒤 입력칸에 포커스를 돌려준다 — **칸은 우리가 민다**(1.2 2차 확인 — 타임라인 연관 행에서 값을 고르자 알약이
	 * `…료 ×` 로 잘려 보이고, 스크롤해야 제자리로 왔다). 그냥 `focus()` 는 브라우저가 입력칸(최소 4ch)을 보이게 하려고 칸을 가로로
	 * 밀어, 방금 붙인 알약 앞쪽이 칸 밖으로 나갔다 — 크로미움 149 실측, 80px 칸에서 scrollLeft 0 → 25, 알약 [-25, 28]. 칸을 떠나도
	 * 그대로였고 다시 그려야 0 으로 돌아왔다.
	 *
	 * 미는 양 — 마지막(방금 붙인) 알약의 앞머리가 보이는 한에서 입력칸 첫 글자 자리가 보이게. 둘 다 못 담는 좁은 칸이면 알약이
	 * 이긴다 — 더 치면 브라우저가 캐럿을 따라 민다(같은 실측 — 치자 0 → 66).
	 */
	const refocus = (): void => {
		inputEl.focus({ preventScroll: true });

		const last = pillEls[pillEls.length - 1];
		const caret = inputEl.offsetLeft + CARET_ROOM - containerEl.clientWidth;
		containerEl.scrollLeft = last ? Math.max(0, Math.min(caret, last.offsetLeft)) : 0;
	};

	/**
	 * 알약을 그 자리에서 고친다(표-4). 알약 상자는 그대로 두고 **안쪽만 입력으로** 바꾼다 —
	 * 요소를 갈아 끼우면 칸 폭이 튀고 드래그 슬롯도 흔들린다.
	 *
	 * 확정은 Enter·포커스 이탈, 취소는 Escape 다(셀 편집기와 같은 규칙). 값을 비우면 그 항목을 지운다 —
	 * 빈 알약을 남기면 프론트매터에 빈 문자열이 쌓인다.
	 */
	const editPill = (index: number, pillEl: HTMLElement): void => {
		if (editingPill) return;

		editingPill = true;
		// 끄기·다시 그리기를 함께 막는다 — 고치는 도중 알약이 새 요소가 되면 치던 값이 사라진다.
		request.onFocusChange(true);
		pillEl.empty();
		pillEl.addClass('is-editing');

		const editEl = pillEl.createEl('input', {
			cls: 'bases-plus-pill-input',
			attr: { type: 'text' },
		});
		editEl.value = items[index];
		editEl.focus();
		editEl.select();

		let settled = false;
		const finish = (commit: boolean): void => {
			if (settled) return;
			settled = true;
			editingPill = false;

			const next = editEl.value.trim();
			if (commit && next !== items[index]) {
				if (next === '') items.splice(index, 1);
				else items[index] = next;
				redraw();
				void save();
			} else {
				redraw();
			}

			if (!inputFocused) request.onFocusChange(false);
		};

		editEl.addEventListener('keydown', (evt) => {
			// 조합 중 Enter 는 한글을 확정하는 키다 — 여기서 가로채면 방금 친 글자를 잃는다.
			if (isComposing(evt)) return;

			if (evt.key === 'Enter') {
				evt.preventDefault();
				finish(true);
			} else if (evt.key === 'Escape') {
				evt.preventDefault();
				finish(false);
			}
		});
		editEl.addEventListener('blur', () => finish(true));
		// 고치는 도중의 클릭이 행 열기·다른 편집으로 새지 않게 한다.
		editEl.addEventListener('click', (evt) => evt.stopPropagation());
	};

	/*
	 * 예전에 쓴 값을 보며 고른다(표-2). 후보는 호출부가 정한다 — 표는 이 base 안 값에 볼트 노트들이 쓴 값까지
	 * 넘긴다(1.2 요구 8, 공개 경로로 모은다 — `vaultValues.ts`).
	 * 팝업 자체는 공개 `AbstractInputSuggest` 라 코어 제안 목록과 같은 모습·같은 키보드 조작이다.
	 */
	if (request.suggestValues) {
		new ChipValueSuggest(request.app, inputEl, () => {
			const used = new Set(items);

			/*
			 * 이미 붙어 있는 값은 뺀다 — 다시 고르면 같은 값이 두 번 들어간다.
			 * 빈 값(공백뿐인 것 포함)도 뺀다. 알약은 원문을 그대로 보이느라 목록 안의 `""` 를 빈 알약으로
			 * 두지만(코어 `Gp` 와 같다), 제안 줄로 내면 빈 줄이 생기고 고르면 `""` 가 저장된다. 직접 칠 때도 빈 글자는
			 * 항목이 되지 않는다(Enter 처리기의 `trim`).
			 */
			return (request.suggestValues as () => string[])().filter((value) => value.trim() !== '' && !used.has(value));
		}, (value) => {
			items.push(value);
			inputEl.value = '';
			redraw();
			refocus();
			void save();
		});
	}

	inputEl.addEventListener('keydown', (evt) => {
		// 조합 중 Enter 는 한글을 확정하는 키다 — 가로채면 방금 친 글자를 잃는다(6차 3번과 같은 가드).
		if (isComposing(evt)) return;

		if (evt.key === 'Enter') {
			evt.preventDefault();
			const pending = inputEl.value.trim();
			if (pending === '') return;

			items.push(pending);
			inputEl.value = '';
			redraw();
			refocus();
			void save();
		} else if (evt.key === 'Escape') {
			evt.preventDefault();
			inputEl.value = '';
			inputEl.blur();
		} else if (evt.key === 'Backspace' && inputEl.value === '' && items.length > 0) {
			evt.preventDefault();
			items.pop();
			redraw();
			refocus();
			void save();
		}
	});

	// 치다 만 글자도 버리지 않는다 — 셀을 떠나는 순간 항목으로 굳힌다.
	inputEl.addEventListener('blur', () => {
		const pending = inputEl.value.trim();
		if (pending !== '') {
			items.push(pending);
			inputEl.value = '';
			redraw();
			void save();
		}

		inputFocused = false;
		/*
		 * 알약을 고치러 들어가면 포커스가 이 입력칸에서 알약 입력으로 **옮겨 가며** 여기 blur 가 난다(실물은
		 * 늘 그렇다 — 포커스는 하나뿐이다). 그때 재그리기 금지를 풀면 고치는 도중 갱신이 와서 칸이 새로
		 * 그려지고 치던 값이 사라진다. 금지는 알약 편집이 끝날 때(`editPill` 의 `finish`) 푼다.
		 */
		if (redrawing || editingPill) return;

		request.onFocusChange(false);
	});
	/*
	 * 칸을 떠나면 쉬는 모습으로 — 새로 그린 칸처럼 알약 첫머리부터 보인다. 치느라 민 자리가 남으면 그 줄만 밀려 보인다(1.2 2차 확인).
	 * **칸 단위로 본다**(`focusout` 은 칸 안 어디서 나든 올라온다) — 포커스가 칸 밖으로 갈 때만 되돌린다.
	 *   - 같은 칸 안으로 옮겨 가는 것은 떠난 것이 아니다(교차 검토 지적 1). 알약 x 를 누르면 mousedown 기본 동작이 포커스를 알약
	 *     (tabindex 0)으로 옮긴다 — 그때 되돌리면 x 가 누름과 뗌 사이에 커서 밑에서 빠져 click 이 칸 상자로 갔다(크로미움 149 실측)
	 *   - 알약에서 칸 밖으로 나가는 것도 떠난 것이다(재검토 지적 2 — Shift+Tab 으로 알약에 간 뒤, x 를 누른 채 끌어 뺀 뒤 칸 밖을 누르면
	 *     밀린 채 남았다). 입력칸 blur 만 들으면 이 길을 못 본다
	 * **칸이 스스로 다시 그리는 중의 것도 되돌린다**(재검토 2 R3-4). 다시 그리기가 포커스 든 요소를 떼면 크로미움은 떼기 전에 focusout 을
	 * 낸다. 전에는 그것을 건너뛰었는데, 알약 고치기(더블클릭 → Enter) 끝의 다시 그리기는 포커스를 돌려주지 않아 칸이 밀린 채 남았다.
	 * 포커스를 돌려주는 길(Enter·고르기·Backspace)은 바로 뒤 `refocus` 가 자리를 처음부터 다시 세우고, x 로 지우기는 지운 뒤 0 을 넣어
	 * 되돌려도 결과가 같다. 칸 편집 중 **뷰가** 다시 그릴 때의 자리·포커스는 이 칸을 건드리지 않는 표의 편집 막기(`onFocusChange`)가 지킨다.
	 */
	containerEl.addEventListener('focusout', (evt) => {
		if (isWithin(containerEl, evt.relatedTarget)) return;

		containerEl.scrollLeft = 0;
	});
	inputEl.addEventListener('focus', () => {
		inputFocused = true;
		request.onFocusChange(true);
	});
	// 셀 클릭이 행 열기로 새지 않게 하고, 빈자리를 눌러도 바로 칠 수 있게 한다.
	containerEl.addEventListener('click', (evt) => {
		evt.stopPropagation();
		// 알약 위 클릭은 입력칸으로 가지 않는다 — 아래 mousedown 처리기의 알약 분기와 같은 이유다.
		if (closestPill(evt.target)) return;
		inputEl.focus();
	});
	containerEl.addEventListener('mousedown', (evt) => {
		if (evt.target === inputEl) return;
		/*
		 * **알약의 x 위에서는 손대지 않는다**(표-7). 여기서 입력칸에 포커스를 주면 브라우저가 그 입력을
		 * 보이게 하려고 컨테이너를 오른쪽으로 스크롤하고, 알약이 그만큼 왼쪽으로 밀려 **x 가 커서 밑에서
		 * 사라진다.** mouseup 이 다른 요소에서 나 click 이 성립하지 않아 첫 클릭이 먹지 않았다.
		 * 프리뷰 실측(넘치는 칸) — 포커스로 scrollLeft 0→31, x 가 31px 왼쪽으로. x 는 20px 도 안 된다.
		 */
		if (isInsideRemoveButton(evt.target)) return;

		// 글자 선택·네이티브 끌기는 알약 위에서도 막는다(더블클릭이 단어를 고르지 않게).
		evt.preventDefault();
		/*
		 * **알약 위에서는 입력칸에 포커스를 주지 않는다**. 알약을 누르는 것은 차례 끌기나 더블클릭
		 * 편집의 시작이지 치기가 아니다. 포커스를 주면 코어 제안 상자가 포커스에 열려(1.15.0 app.js 오프셋 1626007
		 * `onInputFocus` → `onInputChange`) 끄는 내내 목록이 뜬다. 전에는 누르는 순간 끌기가 시작되며 pointerdown 을
		 * 막아 이 mousedown 자체가 오지 않았는데, 끌기 문턱(아래 `press`)을 넣으면서 다시 오게 됐다
		 * (크로미움 149 실측 — 알약 셋 칸에서 클릭·차례 끌기 뒤 activeElement 가 상시 입력칸).
		 */
		if (closestPill(evt.target)) return;
		// 넘치지 않는 칸의 빈자리를 눌렀을 때도 칸이 흔들리지 않게 스크롤을 막는다 — 포커스만 옮긴다.
		inputEl.focus({ preventScroll: true });
	});

	/*
	 * 알약 몸통을 끌면 차례 바꾸기다(표-3 태그 · 표-8 목록 — 같은 알약이라 한 코드다).
	 * x 버튼은 지우기라 뺀다(표-7). 이동·놓기는 **뷰가 루트에서** 받는다 — 끄는 도중 행이 다시 붙으면
	 * 그 서브트리의 캡처가 풀리기 때문이다(표-9 에서 확정한 것과 같은 자리).
	 *
	 * **누르는 것만으로는 시작하지 않는다**(표-4). 누르는 순간 시작하면 루트가 포인터 캡처를 쥐는데, 실물은
	 * 그 뒤의 click·dblclick 을 **캡처한 요소**로 보낸다 — 크로미움 149 CDP 실측에서 알약 둘인 칸을 제자리
	 * 더블클릭하자 click·dblclick 이 모두 뷰 루트로 갔고 알약의 dblclick 은 한 번도 안 불렸다. 알약이 하나면
	 * 슬롯이 하나라 끌기가 시작되지 않아 캡처도 없었다 — 마스터가 본 "하나면 되고 둘부터 반응이 없다"가 이 갈림이다.
	 * 그래서 칸반 카드처럼(kanbanView `onCardDown`) 누른 자리를 기억해 두고 **움직임이 문턱을 넘을 때** 시작한다.
	 */
	let press: ChipPress | null = null;

	containerEl.addEventListener('pointerdown', (evt) => {
		press = null;
		if (evt.button !== 0 || editingPill || !request.beginOrder) return;
		if (isInsideRemoveButton(evt.target) || evt.target === inputEl) return;

		const pillEl = closestPill(evt.target) as HTMLElement | null;
		if (!pillEl || pillEls.indexOf(pillEl) === -1) return;

		press = { evt, pillEl, pointerId: evt.pointerId, x: evt.clientX, y: evt.clientY };
	});
	containerEl.addEventListener('pointermove', (evt) => {
		const pending = press;
		if (!pending || pending.pointerId !== evt.pointerId) return;
		// 버튼이 떨어진 뒤의 이동이다(칸 밖에서 뗐다) — 그 누름은 이미 끝났다.
		if ((evt.buttons & 1) === 0) {
			press = null;
			return;
		}
		if (Math.abs(evt.clientX - pending.x) + Math.abs(evt.clientY - pending.y) < CHIP_DRAG_THRESHOLD) return;

		press = null;
		beginOrder(pending);
	});
	containerEl.addEventListener('pointerup', () => {
		press = null;
	});
	containerEl.addEventListener('pointercancel', () => {
		press = null;
	});

	const beginOrder = (pending: ChipPress): void => {
		// 누른 뒤에 칸이 다시 그려졌으면 그 알약은 이제 없다 — 엉뚱한 자리를 끌지 않는다.
		const from = pillEls.indexOf(pending.pillEl);
		if (from === -1 || editingPill || !request.beginOrder) return;

		// 끄는 동안에는 이 칸을 다시 그리지 않는다 — 알약이 새 요소가 되면 잡고 있던 슬롯이 사라진다.
		request.onFocusChange(true);
		/*
		 * 시작에는 **누를 때의 이벤트**를 넘긴다. 이동 이벤트는 실물에서 `button` 이 -1 이라(버튼 상태가 안 바뀐
		 * 이동 — 크로미움 실측) 순서 드래그의 주 버튼 판정에서 거절된다. 캡처는 포인터 id 로 잡으므로
		 * 지금(이동 중) 잡아도 같은 포인터다.
		 */
		request.beginOrder(pending.evt, {
			containerEl,
			indicatorEl,
			pillEls,
			from,
			commit: (order) => {
				items.splice(0, items.length, ...order.map((at) => items[at]));
				redraw();
				void save();
			},
			// 입력칸에 포커스가 있으면 그쪽이 계속 잡고 있다 — 드래그만 끝났다고 재그리기를 풀지 않는다.
			done: () => {
				if (!inputFocused) request.onFocusChange(false);
			},
		});
	};

	redraw();

	return inputEl;
}

/**
 * 알약을 누른 채 이만큼 움직여야 끌기다 — 칸반 카드·타임라인 막대와 같은 값·같은 잣대(가로+세로 이동량)다
 * (kanbanView·timelineView 의 `DRAG_THRESHOLD`). 그보다 작으면 클릭·더블클릭으로 남는다.
 */
const CHIP_DRAG_THRESHOLD = 3;

/** 알약 칸 입력의 첫 글자 자리 — 캐럿(1px)과 그 옆 한 픽셀. 이만큼 보이면 "여기에 친다" 가 읽힌다(`refocus`). */
const CARET_ROOM = 2;

/** 알약을 눌렀지만 아직 끌기가 시작되지 않은 상태. */
interface ChipPress {
	/** 누를 때의 이벤트 — 끌기 시작에 그대로 넘긴다(`button` 이 0 인 것은 이것뿐이다). */
	evt: PointerEvent;
	pillEl: HTMLElement;
	pointerId: number;
	x: number;
	y: number;
}

/**
 * 알약 칸 입력의 자동완성(표-2). 코어 속성 편집기가 쓰는 것과 같은 공개 클래스라 팝업 모양·키보드 조작
 * (↑↓·Enter·Esc)이 네이티브와 같다. 우리가 정하는 것은 후보 목록과 고른 뒤의 처리뿐이다.
 */
class ChipValueSuggest extends AbstractInputSuggest<string> {
	constructor(
		app: App,
		inputEl: HTMLInputElement,
		private readonly options: () => string[],
		private readonly pick: (value: string) => void
	) {
		super(app, inputEl);
	}

	getSuggestions(query: string): string[] {
		const needle = query.trim().toLowerCase();
		const all = this.options();

		return needle === '' ? all : all.filter((value) => value.toLowerCase().indexOf(needle) !== -1);
	}

	renderSuggestion(value: string, el: HTMLElement): void {
		el.setText(value);
	}

	selectSuggestion(value: string): void {
		// 기본 구현은 입력칸에 값을 넣는다 — 우리는 그 자리에서 알약으로 굳히므로 입력칸을 비운다.
		this.close();
		this.pick(value);
	}
}

/** 눌린 자리가 속한 알약. 실물에서 이벤트 타깃은 알약 안의 글자나 아이콘이라 조상을 훑어야 한다. */
function closestPill(target: EventTarget | null): unknown {
	const candidate = target as { closest?(selector: string): unknown } | null;

	return candidate && typeof candidate.closest === 'function' ? candidate.closest('.multi-select-pill') : null;
}

/** 그 대상(포커스가 옮겨 갈 곳 등)이 상자 안인지. 없거나(창 밖·문서 밖으로) 노드가 아니면 거짓이다. 능력으로 본다(팝아웃 realm). */
function isWithin(containerEl: HTMLElement, target: EventTarget | null): boolean {
	return !!target && typeof containerEl.contains === 'function' && containerEl.contains(target as Node);
}

/** 지우기 버튼(또는 그 안 아이콘) 위인지. 팝아웃 창은 realm 이 달라 `instanceof` 가 거짓이라 능력으로 판별한다. */
function isInsideRemoveButton(target: EventTarget | null): boolean {
	const candidate = target as { closest?(selector: string): unknown } | null;

	return (
		!!candidate &&
		typeof candidate.closest === 'function' &&
		!!candidate.closest('.multi-select-pill-remove-button')
	);
}

function createPill(
	containerEl: HTMLElement,
	item: string,
	onRemove: () => void,
	onEdit: (pillEl: HTMLElement) => void
): HTMLElement {
	const pillEl = containerEl.createDiv({ cls: 'multi-select-pill' });
	pillEl.createDiv({ cls: 'multi-select-pill-content', text: item });

	/*
	 * 그 자리에서 고치기(표-4) — 더블클릭이 주 경로이고, 키보드에서는 Enter 다.
	 * 알약은 순수 div 라 키보드로 닿지 않으므로 역할과 차례를 준다.
	 */
	pillEl.setAttr('role', 'button');
	pillEl.setAttr('tabindex', '0');
	pillEl.addEventListener('dblclick', (evt) => {
		evt.preventDefault();
		evt.stopPropagation();
		onEdit(pillEl);
	});
	pillEl.addEventListener('keydown', (evt) => {
		if (evt.key !== 'Enter' || evt.isComposing === true) return;
		/*
		 * **알약 자신에 포커스가 있을 때의 Enter 만** 편집을 연다. 알약을 고치는 입력은 이 알약 **안에**
		 * 서므로 그 입력에서 친 확정 Enter 도 여기로 올라온다. 확정이 알약을 새로 그려 이 알약은 이미 떨어졌는데도
		 * 여기서 편집을 다시 열면, 떨어진 알약 안에 입력이 생겨 포커스도 blur 도 오지 않고 "고치는 중" 이 풀리지
		 * 않는다 — 뷰는 그 칸을 편집 중으로 보고 다시 그리지 않아, 그 행의 알약이 더는 안 열렸다(마스터 확인
		 * "한 row 에서 첫 수정 뒤 수정 안 됨, 다른 row 를 고치면 다시 됨"). 크로미움 실측: 확정 Enter 의 전파 경로가
		 * 편집 입력 → 떨어진 알약(is-editing) → 알약 칸이었고, 확정 뒤 뷰의 편집 중 칸이 남아 있었다.
		 */
		if (evt.target !== pillEl) return;

		evt.preventDefault();
		evt.stopPropagation();
		onEdit(pillEl);
	});

	const removeEl = pillEl.createDiv({ cls: 'multi-select-pill-remove-button' });
	setIcon(removeEl, 'lucide-x');
	removeEl.addEventListener('click', (evt) => {
		evt.preventDefault();
		evt.stopPropagation();
		onRemove();
	});

	return pillEl;
}

/**
 * 목록 항목을 하나씩 읽는다. `toString()` 은 항목을 ", " 로 이어 붙이므로 항목 안에 쉼표가 있으면 되돌릴 수
 * 없다 — 그래서 항목을 직접 센다. 목록이 아니거나 못 읽으면 지금 문자열을 쉼표로 나눠 떨어진다.
 *
 * **비공개 접근이 아니다.** `ListValue.length()`·`get()` 은 둘 다 d.ts 의 `@public`(1.10.0)이고,
 * 캐스팅이 필요한 이유는 `getValue()` 의 반환 타입이 기반 `Value` 라 TS 가 목록인지 모르기 때문뿐이다
 * — `renderValue.ts` 의 `Value.type` 읽기와 같은 계열(타입 좁히기)이다. 능력 확인으로 감싼다.
 */
export function readListItems(entry: BasesEntry, property: BasesPropertyId, current: string): string[] {
	try {
		const value = entry.getValue(property) as unknown as {
			length?: () => number;
			get?: (index: number) => { toString(): string };
		} | null;

		if (!value || typeof value.length !== 'function' || typeof value.get !== 'function') {
			return splitList(current);
		}

		const items: string[] = [];
		const size = value.length();
		for (let i = 0; i < size; i++) items.push(String(value.get(i)));

		return items.map((item) => item.trim()).filter((item) => item !== '' && item !== 'null');
	} catch (error) {
		console.error('Bases Plus: could not read the list items.', error);
		return splitList(current);
	}
}

/**
 * 알약 칸의 항목 — **프론트매터 원문**에서 읽는다(표-4 · 발견 1). 값 객체(`readListItems`)로 읽으면 원문과
 * 두 군데서 갈린다.
 *
 * - `tags` 는 코어가 항목마다 `#` 을 붙인 태그 값으로 바꾼다(1.15.0 app.js `Uce`: `charAt(0)==="#"?o:"#"+o`).
 *   그것을 그리면 원문에 없는 `#` 이 보이고, 그대로 저장하면 **손대지 않은 항목까지 `#` 이 붙어 써진다** —
 *   한 노트에 `"#검토"` 와 `검토` 가 섞여 쌓인 것이 이 경로다(마스터 발견 1).
 * - 목록으로 등록된 속성에 글자 하나로 적힌 값(`status: 진행중`)은 목록 값이 아니다.
 *
 * 코어 표가 정확히 이 자리를 읽는다 — `note.*` 칸은 `getRawProperty` 로 원문을 위젯에 넘기고(오프셋 2196652),
 * 위젯이 `Gp` 로 감싼다(오프셋 1660473). 그 원문은 `BasesEntry` 가 만들어질 때 받은
 * `metadataCache.getFileCache(file).frontmatter` 다(오프셋 2093868) — 우리는 같은 자리를 **공개**
 * `getFileCache` 로 읽는다. 캐시가 없을 때만(마크다운이 아닌 파일 등) 값 객체로 떨어진다.
 * 코어 태그 위젯도 원문을 그대로 두고 저장한다(오프셋 1682442 `zH` — 화면에서만 `#` 을 떼어 그린다).
 *
 * **원문을 다듬지 않는다.** 항목을 하나 고쳐 저장할 때 손대지 않은 항목은 그대로 다시 써져야 한다.
 */
export function readChipItems(app: App, entry: BasesEntry, property: BasesPropertyId, current?: string): string[] {
	const raw = readRawProperty(app, entry, parsePropertyId(property).name);
	if (raw === undefined) return readListItems(entry, property, current ?? readEditableValue(entry, property));

	return wrapAsList(raw);
}

/**
 * 프론트매터 원문 한 칸. 키는 코어처럼 정확히 같은 이름을 먼저, 없으면 대소문자만 다른 이름을 찾는다
 * (app.js `vr`). 캐시가 없으면 undefined, 캐시는 있는데 그 키가 없으면 null 이다.
 */
function readRawProperty(app: App, entry: BasesEntry, name: string): unknown {
	try {
		const cache = app.metadataCache.getFileCache(entry.file);
		if (!cache) return undefined;

		const frontmatter: Record<string, unknown> = cache.frontmatter ?? {};
		const key = Object.prototype.hasOwnProperty.call(frontmatter, name) ? name : findExistingKey(frontmatter, name);

		return key === null ? null : frontmatter[key];
	} catch (error) {
		console.error('Bases Plus: could not read the frontmatter value.', error);
		return undefined;
	}
}

/** 코어 `Gp` 와 같은 규칙 — 비면 항목 없음, 배열은 빈 자리(null)만 빼고 글자로, 그 밖은 글자 하나다. */
function wrapAsList(raw: unknown): string[] {
	if (raw === null || raw === undefined || raw === '') return [];
	if (Array.isArray(raw)) {
		return (raw as unknown[]).filter((item) => item !== null && item !== undefined).map(rawText);
	}

	return [rawText(raw)];
}

/**
 * 원문 한 항목의 글자. 스칼라는 코어처럼 `String()` 이고, 객체(목록 안에 들어간 객체 — YAML 로만 생긴다)는
 * `[object Object]` 대신 JSON 으로 보인다 — 코어는 그 글자를 그리지만 그것으로는 무엇이 들었는지 알 수 없다.
 */
function rawText(value: unknown): string {
	if (typeof value === 'string') return value;
	if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);

	return JSON.stringify(value) ?? '';
}

function splitList(raw: string): string[] {
	return raw
		.split(',')
		.map((item) => item.trim())
		.filter((item) => item !== '');
}

/**
 * 체크박스 값은 입력칸 없이 그 자리에서 뒤집는다 — 네이티브도 체크박스는 바로 눌러 바꾼다.
 *
 * **체크박스가 아닌 값은 덮지 않는다**(1.2 — 칸반 `Before title` 결함). 뒤집기는 참·거짓 하나를 쓰는 일이라,
 * 그 자리에 글이나 숫자가 있으면 `status: 진행중` 이 `status: true` 가 되어 되돌릴 수 없다. 화면이 글리프를
 * 잘못 세워도(등록 타입은 체크박스인데 이 노트에는 글이 적힌 경우 등) 쓰는 순간 원문을 보고 막는다.
 */
export function toggleCheckbox(
	app: App,
	file: TFile,
	property: BasesPropertyId,
	current: boolean
): Promise<void> {
	return writeValue(app, file, property, !current, isCheckboxRaw);
}

/**
 * 체크박스로 뒤집어도 되는 원문 — 키가 없거나 비었거나, 참·거짓이거나, 그 글자(`"true"`·`"false"`)뿐이다.
 * **포함 목록**이다. 빼는 목록("글자만 아니면")으로 두면 숫자·목록·객체가 조용히 덮이는 쪽에 남는다.
 */
export function isCheckboxRaw(value: unknown): boolean {
	if (value === undefined || value === null || typeof value === 'boolean') return true;
	if (typeof value !== 'string') return false;

	const text = value.trim().toLowerCase();

	return text === '' || text === 'true' || text === 'false';
}

/** 쓰기 직전 원문이 덮을 수 없는 값이라 멈췄다 — 콜백 안에서 던져 파일을 다시 쓰지 않게 한다. */
class KeptValue extends Error {}

function inputType(kind: EditableKind): string {
	if (kind === 'number') return 'number';
	if (kind === 'date') return 'date';
	if (kind === 'datetime') return 'datetime-local';

	return 'text';
}

/**
 * 살아 있는 날짜 입력에 포커스를 주고 달력을 띄운다 — 셀의 빈자리를 눌렀을 때의 경로다.
 * 클릭 핸들러 안에서 불려야 사용자 제스처가 살아 있어 달력이 실제로 뜬다.
 */
export function focusDateInput(el: HTMLElement): void {
	el.focus();
	showPicker(el as HTMLInputElement);
}

/** 브라우저마다 없을 수 있고, 사용자 제스처 밖이면 던진다 — 실패해도 입력칸은 그대로 쓸 수 있다. */
function showPicker(inputEl: HTMLInputElement): void {
	const picker = inputEl as unknown as { showPicker?: () => void };
	if (typeof picker.showPicker !== 'function') return;

	try {
		picker.showPicker();
	} catch {
		// 달력이 안 뜰 뿐 타이핑으로 고칠 수 있다.
	}
}

function parseInput(kind: EditableKind, raw: string): unknown {
	const trimmed = raw.trim();
	if (trimmed === '') return null;

	if (kind === 'number') {
		const parsed = Number(trimmed);
		return Number.isFinite(parsed) ? parsed : null;
	}

	// 목록(multitext·tags·aliases)은 여기 오지 않는다 — 알약 셀이 항목 배열을 직접 저장한다(renderChipCell).
	return trimmed;
}

function writeProperty(request: CellEditRequest, value: unknown): Promise<void> {
	return writeValue(request.app, request.file, request.property, value);
}

/**
 * null 이면 속성을 지운다 — 빈 값을 빈 문자열로 남기면 프론트매터에 껍데기가 쌓인다.
 *
 * 타임라인의 끝단 드래그도 이 경로로 쓴다 — 셀 편집과 **같은 API·같은 타이밍**(놓을 때 한 번)이라
 * 쓰기가 두 갈래로 갈리지 않는다(타임라인 C3).
 *
 * `canReplace` 를 주면 **쓰기 직전 원문**을 그것으로 본다. 거절하면 콜백 안에서 던져 멈춘다 — 코어는 콜백이
 * 아무것도 안 바꿔도 프론트매터를 다시 직렬화해 쓰므로(1.15.1 app.js 오프셋 1597178 `O4`) 그냥 돌아오면
 * 파일이 건드려진다. 화면에 그린 값이 아니라 원문을 보는 이유는, 그사이 다른 곳에서 값이 바뀌었을 수 있어서다.
 */
export async function writeValue(
	app: App,
	file: TFile,
	property: BasesPropertyId,
	value: unknown,
	canReplace?: (existing: unknown) => boolean
): Promise<void> {
	const name = parsePropertyId(property).name;

	try {
		await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			// 대소문자만 다른 키가 이미 있으면 그 키를 그대로 쓴다 — 네이티브도 같은 자리를 찾아 쓴다.
			const key = findExistingKey(frontmatter, name) ?? name;

			if (canReplace && !canReplace(frontmatter[key])) throw new KeptValue();

			if (value === null) delete frontmatter[key];
			else frontmatter[key] = value;
		});
	} catch (error) {
		// 일부러 멈춘 것은 오류가 아니다 — 콘솔에는 오류만 남긴다(개발 원칙 성6).
		if (error instanceof KeptValue) return;

		console.error('Bases Plus: writing the property failed.', error);
	}
}

export function findExistingKey(frontmatter: Record<string, unknown>, name: string): string | null {
	const lowered = name.toLowerCase();

	for (const key of Object.keys(frontmatter)) {
		if (key.toLowerCase() === lowered) return key;
	}

	return null;
}

/**
 * 위젯 → 아이콘. 네이티브 헤더는 `metadataTypeManager.getWidget(위젯).icon` 으로 코어 등록표에서 바로 꺼내지만,
 * 그러면 비공개 표면이 한 겹 더 늘어난다 — 그래서 그 등록표를 실측해 여기 옮겼다
 * (1.13.4 app.js 오프셋 1732300 `registeredTypeWidgets` 와 각 위젯 정의 1849700~1869500).
 *
 * 값은 코어와 1:1 이다. 옵시디언이 아이콘을 바꿔도 깨지지 않고 **틀린 아이콘만** 남는 종류의 부채라,
 * 갱신할 자리를 이 표 하나로 모아 둔다.
 */
const WIDGET_ICONS: Record<string, string> = {
	aliases: 'lucide-forward',
	checkbox: 'lucide-check-square',
	date: 'lucide-calendar',
	datetime: 'lucide-clock',
	file: 'lucide-file',
	folder: 'lucide-folder',
	multitext: 'lucide-list',
	number: 'lucide-binary',
	property: 'lucide-info',
	tags: 'lucide-tags',
	text: 'lucide-text',
};

/** 등록표에 없는 위젯. 코어도 같은 자리에서 이 아이콘으로 떨어진다(app.js 오프셋 1869700 — `unknown` 위젯). */
const UNKNOWN_WIDGET_ICON = 'lucide-file-question';

/**
 * 열 헤더에 붙는 속성 유형 아이콘. 네이티브 표 헤더의 `render()` 와 같은 갈래다(app.js 오프셋 3143700):
 * `note.*` 는 등록된 위젯의 아이콘, `formula.*`·`file.*` 는 출처가 정해 주는 고정 아이콘이다.
 */
export function propertyTypeIcon(app: App, property: BasesPropertyId): string {
	const { type, name } = parsePropertyId(property);

	if (type === 'formula') return 'lucide-square-function';
	if (type === 'file') return 'lucide-info';

	const widget = registeredWidget(app, name);

	return widget === null ? UNKNOWN_WIDGET_ICON : WIDGET_ICONS[widget] ?? UNKNOWN_WIDGET_ICON;
}

/** 등록된 위젯 이름을 편집기 종류로 옮긴다. 모르는 위젯이면 null 이라 텍스트 입력으로 떨어진다. */
function registeredKind(app: App, name: string): EditableKind | null {
	switch (registeredWidget(app, name)) {
		case 'number':
			return 'number';
		case 'checkbox':
			return 'checkbox';
		case 'date':
			return 'date';
		case 'datetime':
			return 'datetime';
		case 'multitext':
		case 'tags':
		case 'aliases':
			return 'list';
		case 'text':
			return 'text';
		default:
			return null;
	}
}

/**
 * **이 플러그인에서 `app.metadataTypeManager` 를 만지는 유일한 자리다**(비공개 1지점 — d.ts 에 없다).
 * 값이 비어 타입을 알 수 없는 셀의 편집기 종류와 열 헤더의 유형 아이콘이 둘 다 이 한 통로를 쓴다.
 * 기능 감지로 감싸 접근이 실패해도 편집·렌더가 멈추지 않게 했다 — 실패하면 텍스트·미지 아이콘으로 떨어진다.
 *
 * 코어도 이름을 소문자로 낮춰 찾고, 못 찾으면 `{ widget: "text" }` 를 돌려준다(app.js `getPropertyInfo`).
 */
function registeredWidget(app: App, name: string): string | null {
	try {
		const manager = (app as unknown as {
			metadataTypeManager?: { getPropertyInfo?(key: string): { widget?: unknown } };
		}).metadataTypeManager;

		if (!manager || typeof manager.getPropertyInfo !== 'function') return null;

		const widget = manager.getPropertyInfo(name.toLowerCase())?.widget;

		return typeof widget === 'string' ? widget : null;
	} catch (error) {
		console.error('Bases Plus: could not read the registered property type.', error);
		return null;
	}
}
