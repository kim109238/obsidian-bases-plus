import { Menu } from 'obsidian';
import type { App, BasesEntry, BasesPropertyId, BasesViewConfig } from 'obsidian';
import { renderValue, valueTypeOf } from './renderValue';
import { t } from './i18n';
import {
	beginCellEdit,
	isListProperty,
	readEditableValue,
	resolveEditableKind,
	toggleCheckbox,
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

/** 카드 안에서 바로 고칠 수 있는 타입 — 목록형·날짜·체크박스만이다(달력 2차 10번). */
const INLINE_EDITABLE: EditableKind[] = ['list', 'date', 'datetime', 'checkbox'];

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
	/** 목록형 값은 메뉴로 고른다 — 뷰가 자기 메뉴를 연다(둘 다 같은 `openValueMenu` 를 쓴다). */
	openValueMenu(entry: BasesEntry, property: BasesPropertyId, evt: MouseEvent): void;
	/** `Component.registerDomEvent` 로 이어지는 통로. */
	bind(el: HTMLElement, type: 'click', callback: (evt: MouseEvent) => void): void;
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

		evt.preventDefault();
		evt.stopPropagation();
		editCardProperty(host, row, evt);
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

	const kind = resolveEditableKind(app, property, valueTypeOf(entry, property), current);

	return INLINE_EDITABLE.indexOf(kind) === -1 ? null : kind;
}

/** 쓰기는 **표 셀 편집과 같은 공개 경로**다 — 같은 값이 뷰마다 다르게 저장되면 안 된다. */
export function editCardProperty(host: CardPropsHost, row: CardPropRow, evt: MouseEvent): void {
	const { property, entry, kind } = row;
	const file = entry?.file;
	if (!property || !entry || !file || kind === null) return;

	const current = readEditableValue(entry, property);

	if (kind === 'checkbox') {
		void toggleCheckbox(host.app, file, property, current === 'true').then(() => host.refresh());
		return;
	}

	if (kind === 'list') {
		host.openValueMenu(entry, property, evt);
		return;
	}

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

/**
 * 목록형 값 고르기 — 카드의 값 알약과 속성 줄이 **같은 메뉴**를 쓰고, 달력 칩과 칸반 카드가 그 메뉴를
 * 함께 쓴다. 후보는 그 base 안에 실제로 있는 값이다(공개 경로만 쓴다 — 볼트 전역 후보는 보류).
 */
export function openCardValueMenu(input: {
	app: App;
	entries: BasesEntry[];
	entry: BasesEntry;
	property: BasesPropertyId;
	evt: MouseEvent;
	onDone: () => void;
}): void {
	const { app, entries, entry, property, evt, onDone } = input;
	const file = entry.file;
	if (!file) return;

	const current = readEditableValue(entry, property);
	const values = collectValues(entries, property, []);
	const menu = new Menu();
	// 목록 타입이면 배열로 써야 프론트매터가 네이티브와 같은 모양이 된다(항목 추가와 같은 판단).
	const asList = isListProperty(app, property);

	for (const value of values) {
		menu.addItem((menuItem) =>
			menuItem
				.setTitle(value)
				.setChecked(value === current)
				.onClick(() => {
					void writeValue(app, file, property, asList ? [value] : value).then(() => onDone());
				})
		);
	}

	if (values.length === 0) menu.addItem((menuItem) => menuItem.setTitle(t('No values yet')).setDisabled(true));

	menu.showAtMouseEvent(evt);
}
