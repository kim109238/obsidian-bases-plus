import { AbstractInputSuggest, setIcon } from 'obsidian';
import type { App, BasesEntry, BasesPropertyId, BasesViewConfig } from 'obsidian';
import { renderValue, valueTypeOf } from './renderValue';
import { t } from './i18n';
import {
	beginCellEdit,
	isCheckboxForm,
	isEditableProperty,
	isEditableValueType,
	readEditableValue,
	readListItems,
	registeredPropertyType,
	resolveEditableKind,
	toggleCheckbox,
	valueInForm,
	writeValue,
} from '../views/cellEditor';
import type { EditableKind } from '../views/cellEditor';
import { collectValues } from '../views/valueOrder';

/**
 * 카드 한 장의 **속성 목록**. 달력 칩과 칸반 카드가 같은 것을 쓴다 — 같은 값을 두 화면이 다르게 그리는
 * 상태를 구조에서 없앤다(칸반 기준 C2).
 *
 * 두 열 그리드라 값의 시작 x 가 모든 줄에서 같고, 빈 값 줄은 기본으로 접히며 `Show empty properties` 를
 * 켜면 자리를 지켜 `—` 가 선다. 클래스는 달력 것을 그대로 쓴다 — 클래스가 같으면 스타일 규칙이 하나라
 * 두 화면이 저절로 같아진다.
 */

/** 체크박스 값·태스크 상태에 쓰는 글리프. 코어 입력칸은 좁은 자리에서 찌그러져 우리가 그린다. */
export const CARD_GLYPHS: Record<string, string> = { todo: '☐', done: '☑', cancelled: '☒' };

/**
 * 카드 안에서 바로 고칠 수 있는 타입. 1.1 까지는 목록형·날짜·체크박스만이었고(달력 2차 10번), 1.2 요구 12
 * ("텍스트 형태도 바로 수정 가능하였으면")로 **글과 숫자**가 들었다(팀 결정 3). **포함 목록**이다 — 객체·오류 값은
 * 값 타입 판정(`isEditableValueType`)이 먼저 거른다.
 */
const INLINE_EDITABLE: EditableKind[] = ['text', 'number', 'list', 'date', 'datetime', 'checkbox'];

/** 값이 링크로 그려진 자리. 누르면 링크를 따라가야지 고치기로 새면 안 된다 — 표 칸과 같은 선택자다(`tableView` `LINK_SELECTOR`). */
const LINK_SELECTOR = '.internal-link, a';

/** 카드 안 속성 한 줄. 값이 고칠 수 있는 타입이면 그 자리에서 편집기가 뜬다. */
export interface CardPropRow {
	el: HTMLElement;
	nameEl: HTMLElement;
	valueEl: HTMLElement;
	/** 체크박스 값은 **우리 글리프**로 그린다 — 코어 입력칸은 이 자리에서 찌그러진다(달력 3차 4번 ⓒ·8번). */
	checkEl: HTMLElement;
	property: BasesPropertyId | null;
	entry: BasesEntry | null;
	kind: EditableKind | null;
}

/** 뷰가 카드 목록에 내주는 것. 리스너 등록을 뷰가 맡아야 unload 때 함께 떨어진다(관4). */
export interface CardPropsHost {
	app: App;
	config: BasesViewConfig;
	/** 값이 바뀐 뒤 다시 그린다. */
	refresh(): void;
	/**
	 * 목록형 값과 값 알약은 **값 고르기**(`pickCardValue`)로 고친다 — 뷰가 자기 base 의 값으로 연다(둘 다 같은
	 * 함수를 쓴다). `replace` 면 `el` 을 감추고 그 바로 뒤에 입력칸을 세우고(알약), 아니면 `el` 을 비우고 그 안에 세운다(속성 줄).
	 */
	openValueMenu(entry: BasesEntry, property: BasesPropertyId, el: HTMLElement, replace: boolean): void;
	/** `Component.registerDomEvent` 로 이어지는 통로. */
	bind(el: HTMLElement, type: 'click' | 'pointerdown', callback: (evt: MouseEvent) => void): void;
}

export interface CardPropsOptions {
	/** 이름 칸을 보일지(`Properties in item` 이 `Name and value` 인가). */
	namesShown: boolean;
	/** 빈 값 줄도 자리를 지킬지(`Show empty properties`). */
	showEmpty: boolean;
}

/**
 * 속성 줄을 채운다. 요소는 풀에서 재사용하고 남는 줄은 감춘다(성2).
 *
 * @returns 실제로 그린 줄 수. 0이면 부르는 쪽이 목록 상자를 감춘다.
 */
export function renderCardProps(
	host: CardPropsHost,
	parentEl: HTMLElement,
	rows: CardPropRow[],
	entry: BasesEntry | null,
	properties: BasesPropertyId[],
	options: CardPropsOptions
): number {
	if (!entry || properties.length === 0) {
		clearCardProps(rows, 0);
		return 0;
	}

	let used = 0;

	for (const property of properties) {
		const text = readEditableValue(entry, property);
		// 빈 값 줄은 기본으로 접는다 — 켜면 자리를 지켜 어떤 속성이 비었는지가 보인다.
		if (text === '' && !options.showEmpty) continue;

		const row = getCardPropRow(host, parentEl, rows, used++);

		row.property = property;
		row.entry = entry;
		row.kind = inlineCardKind(host.app, property, entry, text);
		row.el.show();
		row.el.toggleClass('is-editable', row.kind !== null);

		// 이 줄에서 값 고르기가 열려 있고 같은 노트·같은 속성이면 그 칸을 지킨다 — 값 자리를 다시 그리지 않는다(지적 2).
		if (holdCardPick(row.valueEl, entry, property)) {
			if (options.namesShown) row.nameEl.show();
			else row.nameEl.hide();
			continue;
		}

		if (options.namesShown) {
			row.nameEl.show();
			row.nameEl.setText(host.config.getDisplayName(property));
		} else {
			row.nameEl.hide();
		}

		row.valueEl.empty();
		/*
		 * 두 타입만 **직접 그린다.**
		 * ① 체크박스 — 코어 렌더러의 `input` 이 이 자리에서 16×0 으로 찌그러지거나 열 폭만큼 늘어난
		 *    저대비 상자가 된다(달력 3차 4번 ⓒ·8번 실측). 제목 앞 체크박스와 같은 글리프로 통일한다.
		 * ② 날짜 — 분절 입력칸이라 폭이 111px 에서 줄지 않는데 값 자리는 그보다 좁아져 잘린다.
		 * 나머지 타입은 확정분대로 `renderTo` 를 태운다(링크·태그는 좁은 자리에서도 온전하다).
		 */
		row.checkEl = row.valueEl.createSpan({ cls: 'bases-plus-cal-prop-check' });
		if (row.kind === 'checkbox') {
			row.checkEl.show();
			row.checkEl.setText(text === 'true' ? CARD_GLYPHS.done : CARD_GLYPHS.todo);
			row.checkEl.toggleClass('is-checked', text === 'true');
		} else {
			row.checkEl.hide();

			if (text !== '' && (row.kind === 'date' || row.kind === 'datetime')) {
				row.valueEl.createSpan({ cls: 'bases-plus-cal-prop-text', text });
			} else if (text !== '') {
				renderValue(host.app, entry, property, row.valueEl);
			} else {
				// 빈 값은 그릴 것이 없어 자리가 사라진다 — 줄을 세우기로 했으면 자리는 남겨야 한다.
				row.valueEl.createSpan({ cls: 'bases-plus-cal-prop-empty', text: '—' });
			}
		}

		/*
		 * 이름을 감춘 방식에서는 **어떤 속성인지 툴팁이 답한다**(달력 3차 6번의 모호함 처리).
		 * 빈 값이면 `—` 만 남아 더욱 그렇다 — 값 위에 속성 이름을 달아 둔다.
		 */
		if (options.namesShown) row.valueEl.removeAttribute('aria-label');
		else row.valueEl.setAttr('aria-label', host.config.getDisplayName(property));
	}

	parentEl.toggleClass('is-values-only', !options.namesShown);
	clearCardProps(rows, used);

	return used;
}

export function clearCardProps(rows: CardPropRow[], from: number): void {
	for (let i = from; i < rows.length; i++) {
		// 감추는 줄에 열린 값 고르기는 쓰지 않고 닫는다 — 그 줄은 다음에 다른 노트를 맡는다.
		holdCardPick(rows[i].valueEl, null, null);
		rows[i].property = null;
		rows[i].entry = null;
		rows[i].el.hide();
	}
}

function getCardPropRow(
	host: CardPropsHost,
	parentEl: HTMLElement,
	rows: CardPropRow[],
	index: number
): CardPropRow {
	while (rows.length <= index) rows.push(createCardPropRow(host, parentEl));

	return rows[index];
}

export function createCardPropRow(host: CardPropsHost, parentEl: HTMLElement): CardPropRow {
	const el = parentEl.createDiv({ cls: 'bases-plus-cal-item-prop' });
	// **이름을 먼저 만든다** — 그리드 열은 DOM 순서가 정하므로 값이 앞서면 두 칸이 뒤바뀐다.
	const nameEl = el.createSpan({ cls: 'bases-plus-cal-prop-name' });
	const valueEl = el.createSpan({ cls: 'bases-plus-cal-prop-value bases-rendered-value' });
	const row: CardPropRow = {
		el,
		nameEl,
		valueEl,
		checkEl: valueEl.createSpan({ cls: 'bases-plus-cal-prop-check' }),
		property: null,
		entry: null,
		kind: null,
	};

	row.checkEl.hide();

	// 값 클릭은 **수정**이지 열기가 아니다 — 카드 클릭(열기)으로 새지 않게 여기서 끊는다.
	host.bind(row.valueEl, 'click', (evt) => {
		if (!row.property || !row.entry || row.kind === null) return;
		// 링크 글자 위는 링크를 따라간다 — 글 값이 고치는 줄이 된 뒤로(요구 12) 끊으면 링크가 안 열린다.
		if (isInside(evt.target, LINK_SELECTOR)) return;

		evt.preventDefault();
		evt.stopPropagation();
		editCardProperty(host, row);
	});
	/*
	 * 고치는 중인 입력칸 안의 누름은 카드 끌기가 아니다 — 칸반 카드는 몸통 누름으로 끌기를 시작하므로, 끊지 않으면
	 * 글자를 끌어 고르는 손짓이 3px 을 넘는 순간 카드가 잡힌다(디자인 D4 의 "카드 안 컨트롤에서 시작한 포인터").
	 */
	host.bind(row.valueEl, 'pointerdown', (evt) => {
		// 클래스로 본다 — 편집기는 `beginCellEdit` 의 입력·여러 줄 칸이고 둘 다 이 클래스를 단다(태그 선택자는 하네스 스텁이 못 읽는다).
		if (isInside(evt.target, '.bases-plus-cell-input')) evt.stopPropagation();
	});

	return row;
}

/** 카드 안에서 바로 고칠 수 있는 타입인지. */
export function inlineCardKind(
	app: App,
	property: BasesPropertyId,
	entry: BasesEntry,
	current: string
): EditableKind | null {
	if (!String(property).startsWith('note.')) return null;

	const valueType = valueTypeOf(entry, property);
	// 객체·계산 오류는 한 줄 입력으로 다룰 수 없다 — 표 칸과 같은 판정이다.
	if (!isEditableValueType(valueType)) return null;

	const kind = resolveEditableKind(app, property, valueType, current);

	return INLINE_EDITABLE.indexOf(kind) === -1 ? null : kind;
}

/** 쓰기는 **표 셀 편집과 같은 공개 경로**다 — 같은 값이 뷰마다 다르게 저장되면 안 된다. */
export function editCardProperty(host: CardPropsHost, row: CardPropRow): void {
	const { property, entry, kind } = row;
	const file = entry?.file;
	if (!property || !entry || !file || kind === null) return;

	const current = readEditableValue(entry, property);

	if (kind === 'checkbox') {
		void toggleCheckbox(host.app, file, property, current === 'true').then(() => host.refresh());
		return;
	}

	if (kind === 'list') {
		host.openValueMenu(entry, property, row.valueEl, false);
		return;
	}

	// 글·숫자·날짜는 그 자리 입력이다(요구 12 · 팀 결정 3). 글은 여러 줄(Shift+Enter), Enter·포커스 이탈이 저장이다.
	row.valueEl.empty();
	beginCellEdit({
		app: host.app,
		file,
		property,
		kind,
		el: row.valueEl,
		current,
		entry,
		onDone: () => host.refresh(),
	});
}

/** 값 알약 옆에 서는 체크박스 글리프와 그것이 지금 맡은 항목. 알약 요소 하나에 하나다. */
interface PillCheck {
	el: HTMLElement;
	entry: BasesEntry | null;
	property: BasesPropertyId | null;
}

const pillChecks = new WeakMap<HTMLElement, PillCheck>();

/**
 * 값 알약(`Editable property`) — **그 노트의 값의 형태대로** 선다(1.2 확인 시트 마스터 요청 "체크박스면 체크박스 형태로").
 * 제목 앞자리(`Before title`)와 같은 판정(`isCheckboxForm` · D18)이다 — 참거짓이거나 비었는데 체크박스로 등록된 속성이면
 * 알약 대신 **글리프**가 서고 누르면 그 자리에서 뒤집힌다. 그 밖(글·숫자·날짜·목록)은 알약이고 누르면 값 고르기다.
 *
 * 제목 앞자리와 다른 점 — 빈 값에도 글리프가 선다. 이 자리는 사용자가 "고칠 속성"으로 고른 것이라 1.1 부터 빈 값에도
 * `—` 알약을 세워 값을 새로 넣게 했다. 글리프도 같은 약속을 잇는다(`Checkbox on notes without it` 은 제목 앞자리 옵션이다).
 *
 * 달력 칩과 칸반 카드가 **이 한 함수**를 쓴다 — 글리프 요소는 처음 필요할 때 알약 바로 뒤에 만든다.
 */
export function renderCardPill(
	host: CardPropsHost,
	pillEl: HTMLElement,
	entry: BasesEntry | null,
	property: BasesPropertyId | null
): void {
	const check = pillCheckOf(host, pillEl);

	check.entry = entry;
	check.property = property;

	// 이 알약 자리에 값 고르기가 열려 있고 같은 노트·같은 속성이면 칸을 지킨다 — 알약은 감춘 채 둔다(지적 2).
	if (holdCardPick(pillEl, entry, property)) {
		pillEl.hide();
		check.el.hide();
		return;
	}

	if (!entry || !property) {
		pillEl.hide();
		check.el.hide();
		return;
	}

	const raw = readEditableValue(entry, property);

	if (isCheckboxForm(host.app, entry, property)) {
		const checked = raw === 'true';

		pillEl.hide();
		check.el.show();
		check.el.setText(checked ? CARD_GLYPHS.done : CARD_GLYPHS.todo);
		check.el.toggleClass('is-checked', checked);
		return;
	}

	check.el.hide();
	pillEl.show();
	pillEl.setText(raw === '' ? '—' : raw);
}

function pillCheckOf(host: CardPropsHost, pillEl: HTMLElement): PillCheck {
	const found = pillChecks.get(pillEl);
	if (found) return found;

	const parentEl = pillEl.parentElement as HTMLElement;
	const el = parentEl.createEl('button', {
		cls: 'bases-plus-cal-pill-check',
		attr: { type: 'button', 'aria-label': t('Toggle checkbox') },
	});
	// 알약 **바로 뒤**다 — 같은 자리(오른쪽 끝)에 둘 중 하나만 선다.
	parentEl.insertBefore(el, pillEl.nextSibling);
	el.hide();

	const check: PillCheck = { el, entry: null, property: null };
	pillChecks.set(pillEl, check);

	// 글리프에서 시작한 누름은 카드 끌기도 열기도 아니다(디자인 D4).
	host.bind(el, 'pointerdown', (evt) => evt.stopPropagation());
	host.bind(el, 'click', (evt) => {
		evt.preventDefault();
		evt.stopPropagation();

		const { entry, property } = check;
		const file = entry?.file;
		// 쓰는 길에서 형태를 한 번 더 본다 — 그사이 값이 글로 바뀌었으면 뒤집지 않는다(D18 가드와 같다).
		if (!entry || !file || !property || !isCheckboxForm(host.app, entry, property)) return;

		void toggleCheckbox(host.app, file, property, readEditableValue(entry, property) === 'true').then(() => host.refresh());
	});

	return check;
}

/** 열려 있는 값 고르기 — 칸이 선 자리(알약이나 속성 줄 값 자리)마다 하나다. */
interface OpenPick {
	/** 그 칸이 쓸 노트 — 다시 그리기가 그 자리에 다른 노트를 올렸는지 이것으로 본다. */
	path: string;
	property: BasesPropertyId;
	/** 쓰지 않고 조용히 닫는다(뷰를 다시 그리라고 부르지 않는다 — 다시 그리는 도중이다). */
	dismiss: () => void;
}

const openPicks = new WeakMap<HTMLElement, OpenPick>();

/**
 * 다시 그리기가 값 고르기가 열린 자리를 만났다. 카드·칩 요소는 풀에서 **자리 차례로** 재사용되므로 그 자리에
 * 다른 노트가 올 수 있다 — 그대로 두면 옛 칸이 새 노트의 카드에 남고 Enter 가 옛 노트에 쓴다.
 *
 * @returns 같은 노트·같은 속성이라 칸을 지켜야 하면 true(부르는 쪽은 그 자리를 그리지 않고 감춘 채 둔다).
 *   다른 노트·다른 속성·빈 자리면 쓰지 않고 닫고 false 다.
 */
export function holdCardPick(el: HTMLElement, entry: BasesEntry | null, property: BasesPropertyId | null): boolean {
	const open = openPicks.get(el);
	if (!open) return false;

	if (entry?.file?.path === open.path && property === open.property) return true;

	open.dismiss();
	return false;
}

/**
 * 감추는 카드·칩의 열린 값 고르기를 쓰지 않고 닫는다. 칸이 열린 카드의 노트가 다른 곳에서 바뀌어
 * 열(날짜)을 떠나면 그 요소는 감춰지기만 하고 다시 그리기의 묶기 판정을 안 탄다 — 보이지 않는 칸의 Enter·blur 가 방금 바뀐 값을
 * 친 글로 덮을 수 있었다. 속성 줄이 줄 때 `clearCardProps` 가 하는 것과 같다.
 */
export function releaseCardPicks(els: HTMLElement[]): void {
	for (const el of els) holdCardPick(el, null, null);
}

/** 값 고르기 한 번에 필요한 것. */
export interface CardValuePick {
	app: App;
	/** 후보를 모을 항목들 — 그 base 에 실제로 있는 값이 후보다(공개 경로만 · 팀 결정 10). */
	entries: BasesEntry[];
	entry: BasesEntry;
	property: BasesPropertyId;
	/** `replace` 면 감추고 바로 뒤에 입력칸을 세울 요소(알약), 아니면 비우고 그 안에 세울 요소(속성 줄 값 자리). */
	el: HTMLElement;
	replace: boolean;
	/** 끝났을 때(저장·취소 모두). 뷰가 다시 그린다. */
	onDone: () => void;
}

/**
 * 값 고르기 — 카드의 값 알약과 목록 속성 줄이 **같은 길**을 쓰고, 달력 칩과 칸반 카드가 그 길을 함께 쓴다.
 * **맨 위가 새 값을 치는 칸이고 그 아래가 이 base 의 값 목록이다**(팀 결정 3 — "값 알약 메뉴 맨 위에 새 값을 치는 칸").
 *
 * 1.1 의 코어 메뉴(`Menu`)를 버린 이유 — 메뉴 안에는 입력칸을 세울 수 없다. 코어 메뉴는 누름(mousedown)을 막아 안에 둔
 * 입력이 포커스를 못 받고 Enter·Esc·화살표를 메뉴 키맵이 가져가며, 데스크톱 기본 설정에서는 운영체제 메뉴로 그려져
 * DOM 이 아예 없다(1.15.0 app.js `Menu` 생성자 — `useNativeMenu`, `mousedown` 의 `preventDefault`). 그래서 그 자리에 입력칸을
 * 세우고 목록은 코어 속성 편집기와 같은 공개 제안 창(`AbstractInputSuggest`)으로 띄운다 — 모양·키보드 조작이 네이티브와 같다.
 *
 * **키는 제안 창이 먼저 받는다**. 칸에 포커스가 오면 제안 창이 열리고, 열린 동안 Enter·Esc 는 코어 키맵이
 * window 캡처 단계에서 그 창의 스코프로 넘기고 전파를 끊는다(1.15.0 app.js `onKeyEvent`·`Sl`·`yd`). 칸의 keydown 처리기에는
 * 오지 않는다. 그래서 동작을 제안 창 쪽에서 정한다.
 * - Enter 는 강조된 줄을 고른다 — 코어는 목록을 채울 때마다 첫 줄을 강조한다(`setSuggestions` 의 `setSelectedItem(0)`). 그래서
 *   **첫 줄을 늘 "친 그대로" 로 둔다**: 친 글(있는 값과 똑같으면 그 값), 손대기 전이면 지금 값, 칸이 비었으면 "그대로 두기"(쓰지 않음)
 * - Esc 는 코어가 창을 닫는 것(`close`)으로 온다. 칸에 포커스가 남은 채 창이 닫히면 Esc(또는 모바일 뒤로)뿐이라 그때 **칸까지 쓰지
 *   않고 닫는다**(`CardValueSuggest.close`). 창이 닫혀 있을 때의 Enter·Esc 는 칸의 keydown 이 받는다(모바일은 포커스 뒤에 연다)
 * - 칸을 떠나면 친 값을 쓴다. 그대로거나 비었으면 쓰지 않는다(지우는 길이 아니다)
 * - 고른 값과 친 값은 **그 노트의 그 칸의 형태대로** 쓴다(D18 — 목록이면 배열, 숫자면 숫자, 글이면 글자). 태그면 `#` 을 뗀다
 * - 목록이면 칸을 비운 채 열고, 친 값·고른 값 하나로 목록을 바꾼다(지금 항목은 체크로만 보인다)
 * - 칸이 열린 자리를 다시 그리면 같은 노트일 때만 칸이 남는다(`holdCardPick`)
 */
export function pickCardValue(input: CardValuePick): void {
	const { app, entries, entry, property, el, replace, onDone } = input;
	const file = entry.file;
	/*
	 * **노트 속성만 고친다** — 카드 속성 줄과 같은 판정이다(`inlineCardKind`). 파일 속성(file.*)·수식(formula.*)은 쓸
	 * 자리가 없는데, 그대로 두면 `writeValue` 가 접두를 떼고 이름만 써 프론트매터에 그 이름의 키가 새로 생기거나 같은
	 * 이름의 노트 속성을 덮었다(교차 검토 지적 2 — `file.folder` → `folder: "other"`, 1.1 부터 있던 결함).
	 */
	if (!file || !isEditableProperty(property)) return;

	const parentEl = replace ? el.parentElement : el;
	if (!parentEl) return;

	// 같은 자리에 먼저 연 칸이 있으면 쓰지 않고 닫는다 — 한 자리에 칸은 하나다.
	openPicks.get(el)?.dismiss();

	const current = readEditableValue(entry, property);
	/*
	 * 형태는 편집기를 고르는 판정과 같은 함수다 — 값이 있으면 값의 형태, 비면 등록 타입. 후보는 글자로 모이므로
	 * (`collectValues`) 그대로 쓰면 숫자 칸에 `"5"` 가, 체크박스 칸에 `"true"` 가 적혔다(교차 검토 지적 2 의 딸린 것).
	 */
	const form = resolveEditableKind(app, property, valueTypeOf(entry, property), current);
	const values = collectValues(entries, property, []);
	/*
	 * 태그는 코어가 값에 `#` 을 붙여 준다(cellEditor `readChipItems` 주석) — 후보도 `#완료` 로 모인다. 프론트매터의 tags 는
	 * `#` 없이 적는 것이 코어 형식이라, 그대로 쓰면 `tags: ["#완료"]` 가 됐다.
	 */
	const isTags = registeredPropertyType(app, property) === 'tags';
	const checked = form === 'list' ? readListItems(entry, property, current) : [current];

	if (!replace) el.empty();
	const inputEl = parentEl.createEl('input', {
		cls: 'bases-plus-cell-input bases-plus-value-input',
		attr: { type: 'text', 'aria-label': t('Change value') },
	});
	if (replace) {
		parentEl.insertBefore(inputEl, el.nextSibling);
		el.hide();
	}
	/*
	 * 목록이면 칸을 **비운 채** 연다. 칸에 `a, b` 를 채우면 사용자는 더하기로 여기고
	 * `, c` 를 붙이는데, 쓰기는 친 글 전체를 항목 하나로 감싸 `["a, b, c"]` 가 됐다. 지금 항목은 목록의 체크 표시로만 보이고, 친 값이나
	 * 고른 값은 1.1 메뉴처럼 **그 값 하나로 목록을 바꾼다**.
	 */
	inputEl.value = form === 'list' ? '' : current;

	let settled = false;
	/** @param silent 다시 그리는 도중의 닫기 — 쓰지도, 다시 그리라고 부르지도 않는다. */
	const finish = (text: string | null, silent?: boolean): void => {
		if (settled) return;
		settled = true;

		if (openPicks.get(el) === pick) openPicks.delete(el);
		suggest.close();
		inputEl.remove();
		if (silent) return;
		if (replace) el.show();

		let next = text === null ? '' : text.trim();
		if (isTags) next = next.replace(/^#/, '');
		if (next === '' || next === current || (isTags && `#${next}` === current)) {
			onDone();
			return;
		}

		void writeValue(app, file, property, valueInForm(form, next)).then(() => onDone());
	};

	const pick: OpenPick = { path: file.path, property, dismiss: () => finish(null, true) };
	openPicks.set(el, pick);

	const suggest = new CardValueSuggest(app, inputEl, {
		initial: inputEl.value,
		checked,
		values,
		pick: (value) => finish(value),
		dismiss: () => finish(null),
		isSettled: () => settled,
	});

	inputEl.addEventListener('keydown', (evt) => {
		// 제안 창이 닫혀 있을 때만 여기 온다. 조합 중 Enter·Esc 는 한글을 확정하는 키다(셀 편집기와 같은 가드).
		if (evt.isComposing) return;

		if (evt.key === 'Enter') {
			evt.preventDefault();
			finish(inputEl.value);
		} else if (evt.key === 'Escape') {
			evt.preventDefault();
			finish(null);
		}
	});
	inputEl.addEventListener('blur', () => finish(inputEl.value));
	// 고르는 동안의 누름·클릭이 카드 끌기·열기로 새지 않게 한다(디자인 D4).
	inputEl.addEventListener('pointerdown', (evt) => evt.stopPropagation());
	inputEl.addEventListener('click', (evt) => evt.stopPropagation());

	inputEl.focus();
	inputEl.select();
}

/**
 * 제안 창의 한 줄.
 * - `keep` — 칸이 비었을 때의 첫 줄. 고르면 아무것도 쓰지 않는다
 * - `typed` — 친 글 그대로(첫 줄). 있는 값과 똑같으면 그 값이다
 * - `value` — 이 base 에 있는 값
 */
interface ValueChoice {
	kind: 'keep' | 'typed' | 'value';
	value: string;
	isNew: boolean;
}

interface CardValueSuggestInput {
	/** 칸을 열 때의 글 — 이것과 같은 동안은 "손대기 전" 이라 걸러내지 않고 전부 보인다. */
	initial: string;
	/** 지금 값(목록이면 그 항목들) — 체크 표시를 단다. */
	checked: string[];
	values: string[];
	pick: (value: string | null) => void;
	/** 칸에 포커스가 남은 채 창이 닫혔다(Esc · 모바일 뒤로) — 쓰지 않고 칸까지 닫는다. */
	dismiss: () => void;
	isSettled: () => boolean;
}

/**
 * 값 고르기의 목록. 코어 속성 편집기가 쓰는 공개 클래스라 팝업 모양·키보드 조작(↑↓·Enter·Esc)이 네이티브와 같다.
 * **첫 줄은 늘 "친 그대로"** 다 — 코어 Enter 가 강조된 첫 줄을 고르기 때문이다(`pickCardValue` 주석).
 */
class CardValueSuggest extends AbstractInputSuggest<ValueChoice> {
	/** 목록이 열려 있는가 — 공개 표면에 없어 `open`·`close` 에서 스스로 센다. */
	private listOpen = false;

	constructor(
		app: App,
		private readonly fieldEl: HTMLInputElement,
		private readonly input: CardValueSuggestInput
	) {
		super(app, fieldEl);
	}

	open(): void {
		super.open();
		this.listOpen = true;
	}

	/**
	 * 코어는 Esc 를 받으면 창만 닫는다(`onEscapeKey` → `close`). 칸에 포커스가 남은 채 열린 창이 닫히는 길은 Esc 와 모바일 뒤로뿐이다 —
	 * 칸을 떠나면(blur) 포커스가 이미 빠졌고, 목록은 늘 한 줄 이상이라 비어서 닫히는 일이 없다. 그때 칸까지 쓰지 않고 닫는다.
	 * 그대로 두면 칸과 친 글이 남아 다음 바깥 누름(blur)에 버리려던 글이 써졌다(지적 1).
	 */
	close(): void {
		const wasOpen = this.listOpen;
		this.listOpen = false;
		super.close();

		if (wasOpen && !this.input.isSettled() && this.stillFocused()) this.input.dismiss();
	}

	/**
	 * 포커스가 칸에 **남은 채** 닫혔는가 — Esc 다. 창 전환은 다르다: 창이 포커스를 잃으면 칸에 blur 가 오지만 `activeElement` 는
	 * 칸 그대로라(브라우저 성질) 이것만 보면 Esc 로 읽혀 친 글이 버려졌다. 문서가 포커스를 잃었으면
	 * Esc 가 아니라 "칸을 떠남" 이고, 칸의 blur 처리가 친 값을 쓴다 — 표 칸 편집기와 같다(팀 기본값: Esc 만 취소).
	 */
	private stillFocused(): boolean {
		const doc = this.fieldEl.ownerDocument as (Document & { hasFocus?: () => boolean }) | null;
		if (!doc || doc.activeElement !== this.fieldEl) return false;

		return typeof doc.hasFocus !== 'function' || doc.hasFocus();
	}

	getSuggestions(query: string): ValueChoice[] {
		const typed = query.trim();
		const known = this.input.values.filter((value) => value.trim() !== '');
		const asValue = (value: string): ValueChoice => ({ kind: 'value', value, isNew: false });

		// 칸이 비었으면 첫 줄은 "그대로 두기" — 비운 채 Enter 가 첫 값을 쓰지 않게(지적 1).
		if (typed === '') return [{ kind: 'keep', value: '', isNew: false }].concat(known.map(asValue)) as ValueChoice[];

		const head: ValueChoice = { kind: 'typed', value: typed, isNew: known.indexOf(typed) === -1 };

		// 손대기 전에는 걸러내지 않는다 — 지금 값을 첫 줄로 두고 나머지 전부.
		if (typed === this.input.initial.trim()) return [head].concat(known.filter((value) => value !== typed).map(asValue));

		const needle = typed.toLowerCase();

		return [head].concat(known.filter((value) => value !== typed && value.toLowerCase().indexOf(needle) !== -1).map(asValue));
	}

	renderSuggestion(choice: ValueChoice, el: HTMLElement): void {
		el.addClass('bases-plus-value-choice');
		// 새 값은 더하기, 지금 값은 체크 — 코어 메뉴의 체크 표시를 잇는다(1.1 메뉴의 `setChecked`).
		const iconEl = el.createSpan({ cls: 'bases-plus-value-choice-icon' });
		if (choice.kind === 'keep') {
			el.addClass('is-keep');
			el.createSpan({ cls: 'bases-plus-value-choice-text', text: t('Leave as is') });
			return;
		}
		if (choice.isNew) setIcon(iconEl, 'lucide-plus');
		else if (this.input.checked.indexOf(choice.value) !== -1) setIcon(iconEl, 'lucide-check');
		el.createSpan({ cls: 'bases-plus-value-choice-text', text: choice.value });
	}

	selectSuggestion(choice: ValueChoice): void {
		this.input.pick(choice.kind === 'keep' ? null : choice.value);
	}
}

/** `target` 이 그 선택자에 드는 요소이거나 그 안인가. 팝아웃 창은 realm 이 달라 `instanceof` 대신 능력으로 본다. */
function isInside(target: EventTarget | null, selector: string): boolean {
	const candidate = target as { closest?(selector: string): unknown } | null;

	return !!candidate && typeof candidate.closest === 'function' && !!candidate.closest(selector);
}
