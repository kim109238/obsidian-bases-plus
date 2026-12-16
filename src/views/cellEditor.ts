import { AbstractInputSuggest, parsePropertyId, setIcon } from 'obsidian';
import type { App, BasesEntry, BasesPropertyId, TFile } from 'obsidian';
import { valueTypeOf } from '../shared/renderValue';

export type EditableKind = 'text' | 'number' | 'checkbox' | 'date' | 'datetime' | 'list';

export function isEditableProperty(property: BasesPropertyId | null): property is BasesPropertyId {
	return !!property && parsePropertyId(property).type === 'note';
}

const UNEDITABLE_VALUE_TYPES = ['object', 'error'];

export function isEditableValueType(valueType: string | null): boolean {
	return valueType === null || UNEDITABLE_VALUE_TYPES.indexOf(valueType) === -1;
}

const EMPTY_VALUE_TYPE = 'null';

function isEmptyValueType(valueType: string | null): boolean {
	return valueType === null || valueType === EMPTY_VALUE_TYPE;
}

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
		case 'boolean':
		case 'date':
			return false;
	}

	if (!isEmptyValueType(valueType)) return true;

	const kind = registeredKind(app, parsePropertyId(property).name);

	return kind === null || kind === 'text' || kind === 'number' || kind === 'list';
}

const WRAPPED_SCALAR_TYPES = ['string', 'number', 'boolean', 'date', 'link', 'url'];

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

export function isListProperty(app: App, property: BasesPropertyId | null): property is BasesPropertyId {
	if (!isEditableProperty(property)) return false;

	return registeredKind(app, parsePropertyId(property).name) === 'list';
}

export function registeredPropertyType(app: App, property: BasesPropertyId | null): string | null {
	if (!isEditableProperty(property)) return null;

	return registeredWidget(app, parsePropertyId(property).name);
}

export function isCheckboxProperty(app: App, property: BasesPropertyId | null): boolean {
	return property !== null && registeredPropertyType(app, property) === 'checkbox';
}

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
			return /^\d{4}-\d{2}-\d{2}[T ]/.test(current) ? 'datetime' : 'date';
		case 'list':
			return 'list';
	}

	if (!isEmptyValueType(valueType) && valueType !== 'string') return 'text';

	const registered = registeredKind(app, parsePropertyId(property).name);

	if (valueType === 'string' && current.trim() !== '' && registered !== 'list') return 'text';

	return registered ?? 'text';
}

export function isCheckboxForm(app: App, entry: BasesEntry, property: BasesPropertyId | null): boolean {
	if (!isEditableProperty(property)) return false;

	return resolveEditableKind(app, property, valueTypeOf(entry, property), readEditableValue(entry, property)) === 'checkbox';
}

export function valueInForm(kind: EditableKind, text: string): unknown {
	if (kind === 'list') return [text];

	if (kind === 'number') {
		const parsed = Number(text);
		return text.trim() !== '' && Number.isFinite(parsed) ? parsed : text;
	}

	if (kind === 'checkbox' && (text === 'true' || text === 'false')) return text === 'true';

	return text;
}

export function readEditableValue(entry: BasesEntry, property: BasesPropertyId): string {
	try {
		const value = entry.getValue(property);
		if (!value) return '';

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
	el: HTMLElement;
	current: string;
	entry: BasesEntry;
	onDone: () => void;
}

function isComposing(evt: KeyboardEvent): boolean {
	return evt.isComposing === true;
}

export function beginCellEdit(request: CellEditRequest): () => void {
	const { el, kind, current } = request;
	const multiline = kind === 'text';
	const inputEl = multiline
		? el.createEl('textarea', { cls: 'bases-plus-cell-input bases-plus-cell-textarea', attr: { rows: '1' } })
		: el.createEl('input', { cls: 'bases-plus-cell-input', attr: { type: inputType(kind) } });

	inputEl.value = current;
	inputEl.focus();
	inputEl.select();
	if (multiline) fitToContent(inputEl);
	if (kind === 'date' || kind === 'datetime') showPicker(inputEl as HTMLInputElement);

	let settled = false;
	const finish = (commit: boolean): void => {
		if (settled) return;
		settled = true;

		if (commit) void writeProperty(request, parseInput(kind, inputEl.value));
		request.onDone();
	};

	const eventEl: HTMLElement = inputEl;

	eventEl.addEventListener('keydown', (evt) => {
		if (isComposing(evt)) return;

		if (evt.key === 'Enter') {
			if (multiline && evt.shiftKey) return;

			evt.preventDefault();
			finish(true);
		} else if (evt.key === 'Escape') {
			evt.preventDefault();
			finish(false);
		}
	});
	if (multiline) eventEl.addEventListener('input', () => fitToContent(inputEl));
	eventEl.addEventListener('blur', () => finish(true));
	eventEl.addEventListener('click', (evt) => evt.stopPropagation());

	return () => finish(true);
}

function fitToContent(inputEl: HTMLElement): void {
	const measurable = inputEl as unknown as { scrollHeight?: unknown };
	if (typeof measurable.scrollHeight !== 'number') return;

	inputEl.setCssStyles({ height: '' });
	inputEl.setCssStyles({ height: `${measurable.scrollHeight}px` });
}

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
	el: HTMLElement;
	current: string;
	onFocusChange: (focused: boolean) => void;
}

export function renderDateCell(request: DateCellRequest): HTMLElement | null {
	const { kind } = request;
	const initial = dateInputValue(kind, request.current);
	if (initial === null) return null;

	const inputEl = request.el.createEl('input', {
		cls: `metadata-input metadata-input-text mod-${kind} bases-plus-date-input`,
		attr: {
			type: kind === 'date' ? 'date' : 'datetime-local',
			max: kind === 'date' ? '9999-12-31' : '9999-12-31T23:59',
		},
	});

	inputEl.value = initial;
	inputEl.toggleClass('is-empty', initial === '');

	let saved = initial;

	inputEl.addEventListener('input', () => inputEl.toggleClass('is-empty', inputEl.value === ''));
	inputEl.addEventListener('change', () => {
		if (inputEl.value === saved) return;

		saved = inputEl.value;
		void writeValue(request.app, request.file, request.property, storedDateValue(kind, inputEl.value));
	});
	inputEl.addEventListener('keydown', (evt) => {
		if (isComposing(evt)) return;

		if (evt.key === 'Enter') {
			evt.preventDefault();
			inputEl.blur();
		} else if (evt.key === 'Escape') {
			evt.preventDefault();
			inputEl.value = saved;
			inputEl.toggleClass('is-empty', saved === '');
			inputEl.blur();
		}
	});
	inputEl.addEventListener('focus', () => request.onFocusChange(true));
	inputEl.addEventListener('blur', () => request.onFocusChange(false));
	inputEl.addEventListener('click', (evt) => evt.stopPropagation());

	return inputEl;
}

function dateInputValue(kind: 'date' | 'datetime', raw: string): string | null {
	const trimmed = raw.trim();
	if (trimmed === '') return '';

	const match = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?))?/.exec(trimmed);
	if (!match) return null;

	if (kind === 'date') return match[1];

	return match[2] ? `${match[1]}T${match[2]}` : `${match[1]}T00:00`;
}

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
	el: HTMLElement;
	current: string;
	onFocusChange: (focused: boolean) => void;
	suggestValues?: () => string[];
	beginOrder?: (evt: PointerEvent, session: ChipOrderSession) => void;
}

export interface ChipOrderSession {
	containerEl: HTMLElement;
	indicatorEl: HTMLElement;
	pillEls: HTMLElement[];
	from: number;
	commit: (order: number[]) => void;
	done: () => void;
}

export function renderChipCell(request: ChipCellRequest): HTMLElement {
	const items = readChipItems(request.app, request.entry, request.property, request.current);
	const containerEl = request.el.createDiv({ cls: 'multi-select-container bases-plus-chips' });
	const indicatorEl = containerEl.createDiv({ cls: 'bases-plus-drop-indicator bases-plus-chip-drop' });
	const inputEl = containerEl.createEl('input', {
		cls: 'bases-plus-cell-multi-input bases-plus-chip-input',
		attr: { type: 'text' },
	});
	const pillEls: HTMLElement[] = [];

	const save = (): Promise<void> =>
		writeValue(request.app, request.file, request.property, items.length > 0 ? items.slice() : null);

	let inputFocused = false;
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
						items.splice(index, 1);
						redraw();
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

	const refocus = (): void => {
		inputEl.focus({ preventScroll: true });

		const last = pillEls[pillEls.length - 1];
		const caret = inputEl.offsetLeft + CARET_ROOM - containerEl.clientWidth;
		containerEl.scrollLeft = last ? Math.max(0, Math.min(caret, last.offsetLeft)) : 0;
	};

	const editPill = (index: number, pillEl: HTMLElement): void => {
		if (editingPill) return;

		editingPill = true;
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
		editEl.addEventListener('click', (evt) => evt.stopPropagation());
	};

	if (request.suggestValues) {
		new ChipValueSuggest(request.app, inputEl, () => {
			const used = new Set(items);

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

	inputEl.addEventListener('blur', () => {
		const pending = inputEl.value.trim();
		if (pending !== '') {
			items.push(pending);
			inputEl.value = '';
			redraw();
			void save();
		}

		inputFocused = false;
		if (redrawing || editingPill) return;

		request.onFocusChange(false);
	});
	containerEl.addEventListener('focusout', (evt) => {
		if (isWithin(containerEl, evt.relatedTarget)) return;

		containerEl.scrollLeft = 0;
	});
	inputEl.addEventListener('focus', () => {
		inputFocused = true;
		request.onFocusChange(true);
	});
	containerEl.addEventListener('click', (evt) => {
		evt.stopPropagation();
		if (closestPill(evt.target)) return;
		inputEl.focus();
	});
	containerEl.addEventListener('mousedown', (evt) => {
		if (evt.target === inputEl) return;
		if (isInsideRemoveButton(evt.target)) return;

		evt.preventDefault();
		if (closestPill(evt.target)) return;
		inputEl.focus({ preventScroll: true });
	});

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
		const from = pillEls.indexOf(pending.pillEl);
		if (from === -1 || editingPill || !request.beginOrder) return;

		request.onFocusChange(true);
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
			done: () => {
				if (!inputFocused) request.onFocusChange(false);
			},
		});
	};

	redraw();

	return inputEl;
}

const CHIP_DRAG_THRESHOLD = 3;

const CARET_ROOM = 2;

interface ChipPress {
	evt: PointerEvent;
	pillEl: HTMLElement;
	pointerId: number;
	x: number;
	y: number;
}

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
		this.close();
		this.pick(value);
	}
}

function closestPill(target: EventTarget | null): unknown {
	const candidate = target as { closest?(selector: string): unknown } | null;

	return candidate && typeof candidate.closest === 'function' ? candidate.closest('.multi-select-pill') : null;
}

function isWithin(containerEl: HTMLElement, target: EventTarget | null): boolean {
	return !!target && typeof containerEl.contains === 'function' && containerEl.contains(target as Node);
}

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

	pillEl.setAttr('role', 'button');
	pillEl.setAttr('tabindex', '0');
	pillEl.addEventListener('dblclick', (evt) => {
		evt.preventDefault();
		evt.stopPropagation();
		onEdit(pillEl);
	});
	pillEl.addEventListener('keydown', (evt) => {
		if (evt.key !== 'Enter' || evt.isComposing === true) return;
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

export function readChipItems(app: App, entry: BasesEntry, property: BasesPropertyId, current?: string): string[] {
	const raw = readRawProperty(app, entry, parsePropertyId(property).name);
	if (raw === undefined) return readListItems(entry, property, current ?? readEditableValue(entry, property));

	return wrapAsList(raw);
}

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

function wrapAsList(raw: unknown): string[] {
	if (raw === null || raw === undefined || raw === '') return [];
	if (Array.isArray(raw)) {
		return (raw as unknown[]).filter((item) => item !== null && item !== undefined).map(rawText);
	}

	return [rawText(raw)];
}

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

export function toggleCheckbox(
	app: App,
	file: TFile,
	property: BasesPropertyId,
	current: boolean
): Promise<void> {
	return writeValue(app, file, property, !current, isCheckboxRaw);
}

export function isCheckboxRaw(value: unknown): boolean {
	if (value === undefined || value === null || typeof value === 'boolean') return true;
	if (typeof value !== 'string') return false;

	const text = value.trim().toLowerCase();

	return text === '' || text === 'true' || text === 'false';
}

class KeptValue extends Error {}

function inputType(kind: EditableKind): string {
	if (kind === 'number') return 'number';
	if (kind === 'date') return 'date';
	if (kind === 'datetime') return 'datetime-local';

	return 'text';
}

export function focusDateInput(el: HTMLElement): void {
	el.focus();
	showPicker(el as HTMLInputElement);
}

function showPicker(inputEl: HTMLInputElement): void {
	const picker = inputEl as unknown as { showPicker?: () => void };
	if (typeof picker.showPicker !== 'function') return;

	try {
		picker.showPicker();
	} catch {
		return;
	}
}

function parseInput(kind: EditableKind, raw: string): unknown {
	const trimmed = raw.trim();
	if (trimmed === '') return null;

	if (kind === 'number') {
		const parsed = Number(trimmed);
		return Number.isFinite(parsed) ? parsed : null;
	}

	return trimmed;
}

function writeProperty(request: CellEditRequest, value: unknown): Promise<void> {
	return writeValue(request.app, request.file, request.property, value);
}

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
			const key = findExistingKey(frontmatter, name) ?? name;

			if (canReplace && !canReplace(frontmatter[key])) throw new KeptValue();

			if (value === null) delete frontmatter[key];
			else frontmatter[key] = value;
		});
	} catch (error) {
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

const UNKNOWN_WIDGET_ICON = 'lucide-file-question';

export function propertyTypeIcon(app: App, property: BasesPropertyId): string {
	const { type, name } = parsePropertyId(property);

	if (type === 'formula') return 'lucide-square-function';
	if (type === 'file') return 'lucide-info';

	const widget = registeredWidget(app, name);

	return widget === null ? UNKNOWN_WIDGET_ICON : WIDGET_ICONS[widget] ?? UNKNOWN_WIDGET_ICON;
}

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
