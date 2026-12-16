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

export const CARD_GLYPHS: Record<string, string> = { todo: '☐', done: '☑', cancelled: '☒' };

const INLINE_EDITABLE: EditableKind[] = ['text', 'number', 'list', 'date', 'datetime', 'checkbox'];

const LINK_SELECTOR = '.internal-link, a';

export interface CardPropRow {
	el: HTMLElement;
	nameEl: HTMLElement;
	valueEl: HTMLElement;
	checkEl: HTMLElement;
	property: BasesPropertyId | null;
	entry: BasesEntry | null;
	kind: EditableKind | null;
}

export interface CardPropsHost {
	app: App;
	config: BasesViewConfig;
	refresh(): void;
	openValueMenu(entry: BasesEntry, property: BasesPropertyId, el: HTMLElement, replace: boolean): void;
	bind(el: HTMLElement, type: 'click' | 'pointerdown', callback: (evt: MouseEvent) => void): void;
}

export interface CardPropsOptions {
	namesShown: boolean;
	showEmpty: boolean;
}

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
		if (text === '' && !options.showEmpty) continue;

		const row = getCardPropRow(host, parentEl, rows, used++);

		row.property = property;
		row.entry = entry;
		row.kind = inlineCardKind(host.app, property, entry, text);
		row.el.show();
		row.el.toggleClass('is-editable', row.kind !== null);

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
				row.valueEl.createSpan({ cls: 'bases-plus-cal-prop-empty', text: '—' });
			}
		}

		if (options.namesShown) row.valueEl.removeAttribute('aria-label');
		else row.valueEl.setAttr('aria-label', host.config.getDisplayName(property));
	}

	parentEl.toggleClass('is-values-only', !options.namesShown);
	clearCardProps(rows, used);

	return used;
}

export function clearCardProps(rows: CardPropRow[], from: number): void {
	for (let i = from; i < rows.length; i++) {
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

	host.bind(row.valueEl, 'click', (evt) => {
		if (!row.property || !row.entry || row.kind === null) return;
		if (isInside(evt.target, LINK_SELECTOR)) return;

		evt.preventDefault();
		evt.stopPropagation();
		editCardProperty(host, row);
	});
	host.bind(row.valueEl, 'pointerdown', (evt) => {
		if (isInside(evt.target, '.bases-plus-cell-input')) evt.stopPropagation();
	});

	return row;
}

export function inlineCardKind(
	app: App,
	property: BasesPropertyId,
	entry: BasesEntry,
	current: string
): EditableKind | null {
	if (!String(property).startsWith('note.')) return null;

	const valueType = valueTypeOf(entry, property);
	if (!isEditableValueType(valueType)) return null;

	const kind = resolveEditableKind(app, property, valueType, current);

	return INLINE_EDITABLE.indexOf(kind) === -1 ? null : kind;
}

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

interface PillCheck {
	el: HTMLElement;
	entry: BasesEntry | null;
	property: BasesPropertyId | null;
}

const pillChecks = new WeakMap<HTMLElement, PillCheck>();

export function renderCardPill(
	host: CardPropsHost,
	pillEl: HTMLElement,
	entry: BasesEntry | null,
	property: BasesPropertyId | null
): void {
	const check = pillCheckOf(host, pillEl);

	check.entry = entry;
	check.property = property;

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
	parentEl.insertBefore(el, pillEl.nextSibling);
	el.hide();

	const check: PillCheck = { el, entry: null, property: null };
	pillChecks.set(pillEl, check);

	host.bind(el, 'pointerdown', (evt) => evt.stopPropagation());
	host.bind(el, 'click', (evt) => {
		evt.preventDefault();
		evt.stopPropagation();

		const { entry, property } = check;
		const file = entry?.file;
		if (!entry || !file || !property || !isCheckboxForm(host.app, entry, property)) return;

		void toggleCheckbox(host.app, file, property, readEditableValue(entry, property) === 'true').then(() => host.refresh());
	});

	return check;
}

interface OpenPick {
	path: string;
	property: BasesPropertyId;
	dismiss: () => void;
}

const openPicks = new WeakMap<HTMLElement, OpenPick>();

export function holdCardPick(el: HTMLElement, entry: BasesEntry | null, property: BasesPropertyId | null): boolean {
	const open = openPicks.get(el);
	if (!open) return false;

	if (entry?.file?.path === open.path && property === open.property) return true;

	open.dismiss();
	return false;
}

export function releaseCardPicks(els: HTMLElement[]): void {
	for (const el of els) holdCardPick(el, null, null);
}

export interface CardValuePick {
	app: App;
	entries: BasesEntry[];
	entry: BasesEntry;
	property: BasesPropertyId;
	el: HTMLElement;
	replace: boolean;
	onDone: () => void;
}

export function pickCardValue(input: CardValuePick): void {
	const { app, entries, entry, property, el, replace, onDone } = input;
	const file = entry.file;
	if (!file || !isEditableProperty(property)) return;

	const parentEl = replace ? el.parentElement : el;
	if (!parentEl) return;

	openPicks.get(el)?.dismiss();

	const current = readEditableValue(entry, property);
	const form = resolveEditableKind(app, property, valueTypeOf(entry, property), current);
	const values = collectValues(entries, property, []);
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
	inputEl.value = form === 'list' ? '' : current;

	let settled = false;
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
	inputEl.addEventListener('pointerdown', (evt) => evt.stopPropagation());
	inputEl.addEventListener('click', (evt) => evt.stopPropagation());

	inputEl.focus();
	inputEl.select();
}

interface ValueChoice {
	kind: 'keep' | 'typed' | 'value';
	value: string;
	isNew: boolean;
}

interface CardValueSuggestInput {
	initial: string;
	checked: string[];
	values: string[];
	pick: (value: string | null) => void;
	dismiss: () => void;
	isSettled: () => boolean;
}

class CardValueSuggest extends AbstractInputSuggest<ValueChoice> {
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

	close(): void {
		const wasOpen = this.listOpen;
		this.listOpen = false;
		super.close();

		if (wasOpen && !this.input.isSettled() && this.stillFocused()) this.input.dismiss();
	}

	private stillFocused(): boolean {
		const doc = this.fieldEl.ownerDocument as (Document & { hasFocus?: () => boolean }) | null;
		if (!doc || doc.activeElement !== this.fieldEl) return false;

		return typeof doc.hasFocus !== 'function' || doc.hasFocus();
	}

	getSuggestions(query: string): ValueChoice[] {
		const typed = query.trim();
		const known = this.input.values.filter((value) => value.trim() !== '');
		const asValue = (value: string): ValueChoice => ({ kind: 'value', value, isNew: false });

		if (typed === '') return [{ kind: 'keep', value: '', isNew: false }].concat(known.map(asValue)) as ValueChoice[];

		const head: ValueChoice = { kind: 'typed', value: typed, isNew: known.indexOf(typed) === -1 };

		if (typed === this.input.initial.trim()) return [head].concat(known.filter((value) => value !== typed).map(asValue));

		const needle = typed.toLowerCase();

		return [head].concat(known.filter((value) => value !== typed && value.toLowerCase().indexOf(needle) !== -1).map(asValue));
	}

	renderSuggestion(choice: ValueChoice, el: HTMLElement): void {
		el.addClass('bases-plus-value-choice');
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

function isInside(target: EventTarget | null, selector: string): boolean {
	const candidate = target as { closest?(selector: string): unknown } | null;

	return !!candidate && typeof candidate.closest === 'function' && !!candidate.closest(selector);
}
