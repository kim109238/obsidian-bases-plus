import { ColorComponent, Modal, setIcon } from 'obsidian';
import type { App, BasesEntry, BasesPropertyId, BasesViewConfig } from 'obsidian';
import { readEditableValue, readListItems } from './cellEditor';
import { t } from '../shared/i18n';

export const BAR_COLORS_KEY = 'barColors';
export const COLOR_BY_KEY = 'colorBy';
export const DEFAULT_COLOR_KEY = 'defaultColor';

export const PALETTE_SIZE = 9;

const AUTO_ORDER = [9, 2, 3, 1, 4, 5, 6, 7, 8];

export type BarColor = number | string;

const HEX_PATTERN = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function autoSlot(index: number): number {
	return AUTO_ORDER[index % AUTO_ORDER.length];
}

export function readBarColor(raw: unknown): BarColor | null {
	if (typeof raw === 'string' && raw.charAt(0) === '#') {
		if (!HEX_PATTERN.test(raw)) return null;
		const hex = raw.toLowerCase();

		return hex.length === 4 ? `#${hex.charAt(1)}${hex.charAt(1)}${hex.charAt(2)}${hex.charAt(2)}${hex.charAt(3)}${hex.charAt(3)}` : hex;
	}

	const slot = typeof raw === 'number' ? raw : Number(raw);

	return Number.isFinite(slot) && slot >= 1 && slot <= PALETTE_SIZE ? Math.floor(slot) : null;
}

export function barColorCss(color: BarColor | null): string {
	if (color === null) return '';

	return typeof color === 'number' ? `var(--bases-plus-series-${color})` : color;
}

export function readBarColors(config: BasesViewConfig | undefined): Map<string, BarColor> {
	const stored: unknown = config?.get(BAR_COLORS_KEY);
	const out = new Map<string, BarColor>();
	if (!stored || typeof stored !== 'object') return out;

	const record = stored as Record<string, unknown>;

	for (const value of Object.keys(record)) {
		const color = readBarColor(record[value]);
		if (color !== null) out.set(value, color);
	}

	return out;
}

export function saveBarColors(config: BasesViewConfig, colors: Map<string, BarColor>): void {
	const record: Record<string, BarColor> = {};
	colors.forEach((color, value) => {
		record[value] = color;
	});

	config.set(BAR_COLORS_KEY, Object.keys(record).length > 0 ? record : null);
}

export function readDefaultColor(config: BasesViewConfig | undefined): BarColor | null {
	return readBarColor(config?.get(DEFAULT_COLOR_KEY));
}

export function saveDefaultColor(config: BasesViewConfig, color: BarColor | null): void {
	config.set(DEFAULT_COLOR_KEY, color);
}

export function resolveBarColors(values: string[], saved: Map<string, BarColor>): Map<string, BarColor> {
	const out = new Map<string, BarColor>();

	values.forEach((value, index) => {
		out.set(value, saved.get(value) ?? autoSlot(index));
	});

	saved.forEach((color, value) => {
		if (!out.has(value)) out.set(value, color);
	});

	return out;
}

export function barColorFor(
	entry: BasesEntry,
	property: BasesPropertyId,
	order: string[],
	colors: Map<string, BarColor>
): BarColor | null {
	const items = readListItems(entry, property, readEditableValue(entry, property));
	if (items.length === 0) return null;

	for (const value of order) {
		if (items.indexOf(value) !== -1) return colors.get(value) ?? null;
	}

	for (const item of items) {
		const found = colors.get(item);
		if (found !== undefined) return found;
	}

	return null;
}

export interface BarColorRequest {
	app: App;
	title: string;
	values: string[];
	colors: Map<string, BarColor>;
	defaultColor: BarColor | null;
	hasProperty: boolean;
	onChange(colors: Map<string, BarColor>): void;
	onDefaultChange(color: BarColor | null): void;
}

const EMPTY_TEXT = 'No values yet. Values appear here once notes in this base use this property.';
const NO_PROPERTY_TEXT = 'Set Color by in view options to give each value its own color.';
const CUSTOM_SEED = '#000000';

export function openBarColorModal(request: BarColorRequest): Modal {
	const modal = new BarColorModal(request);
	modal.open();

	return modal;
}

class BarColorModal extends Modal {
	private readonly colors: Map<string, BarColor>;
	private defaultColor: BarColor | null;
	private defaultEl: HTMLElement | null = null;
	private listEl: HTMLElement | null = null;

	constructor(private readonly request: BarColorRequest) {
		super(request.app);
		this.colors = new Map(request.colors);
		this.defaultColor = request.defaultColor;
	}

	onOpen(): void {
		this.modalEl.addClass('bases-plus-modal');
		this.modalEl.addClass('bases-plus-bar-color-modal');
		this.modalEl.setAttr('aria-label', this.request.title);

		const { contentEl } = this;
		contentEl.empty();

		const headerEl = contentEl.createDiv({ cls: 'bases-plus-modal-header' });
		headerEl.createDiv({ cls: 'bases-plus-modal-title', text: this.request.title });

		const actionsEl = headerEl.createDiv({ cls: 'bases-plus-modal-actions' });
		const resetEl = actionsEl.createEl('button', {
			cls: 'bases-plus-modal-action',
			attr: { type: 'button', 'aria-label': t('Reset colors') },
		});
		setIcon(resetEl.createSpan({ cls: 'bases-plus-modal-action-icon' }), 'lucide-rotate-ccw');
		resetEl.createSpan({ text: t('Reset colors') });
		resetEl.addEventListener('click', () => this.reset());

		this.defaultEl = contentEl.createDiv({ cls: 'bases-plus-bar-color-default' });
		this.listEl = contentEl.createDiv({ cls: 'bases-plus-bar-color-list' });
		this.renderDefault();
		this.renderItems();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private reset(): void {
		this.colors.clear();
		this.defaultColor = null;
		this.request.onChange(new Map());
		this.request.onDefaultChange(null);
		this.renderDefault();
		this.renderItems();
	}

	private choose(value: string, color: BarColor): void {
		this.colors.set(value, color);
		this.request.onChange(new Map(this.colors));
		this.renderItems();
	}

	private chooseDefault(color: BarColor | null): void {
		this.defaultColor = color;
		this.request.onDefaultChange(color);
		this.renderDefault();
	}

	private renderDefault(): void {
		const rowEl = this.defaultEl;
		if (!rowEl) return;

		rowEl.empty();
		rowEl.addClass('bases-plus-bar-color-item');
		rowEl.createDiv({ cls: 'bases-plus-bar-color-label', text: t('Default color') });

		const swatchesEl = rowEl.createDiv({ cls: 'bases-plus-bar-color-swatches' });

		const accentEl = this.swatch(swatchesEl, t('Accent color'), 'var(--color-accent)', this.defaultColor === null);
		accentEl.setAttr('data-slot', 'accent');
		accentEl.addEventListener('click', () => this.chooseDefault(null));

		this.palette(swatchesEl, this.defaultColor, (color) => this.chooseDefault(color));
		this.custom(swatchesEl, this.defaultColor, (color) => this.chooseDefault(color));
	}

	private renderItems(): void {
		const listEl = this.listEl;
		if (!listEl) return;

		listEl.empty();

		if (!this.request.hasProperty) {
			listEl.createDiv({ cls: 'bases-plus-bar-color-empty', text: t(NO_PROPERTY_TEXT) });
			return;
		}

		if (this.request.values.length === 0) {
			listEl.createDiv({ cls: 'bases-plus-bar-color-empty', text: t(EMPTY_TEXT) });
			return;
		}

		this.request.values.forEach((value, index) => {
			const itemEl = listEl.createDiv({ cls: 'bases-plus-bar-color-item' });
			itemEl.setAttr('data-value', value);
			itemEl.createDiv({ cls: 'bases-plus-bar-color-label', text: value });

			const swatchesEl = itemEl.createDiv({ cls: 'bases-plus-bar-color-swatches' });
			const current = this.colors.get(value) ?? autoSlot(index);

			this.palette(swatchesEl, current, (color) => this.choose(value, color));
			this.custom(swatchesEl, current, (color) => this.choose(value, color));
		});
	}

	private palette(swatchesEl: HTMLElement, current: BarColor | null, onPick: (color: BarColor) => void): void {
		renderPaletteSwatches(swatchesEl, current, onPick);
	}

	private custom(swatchesEl: HTMLElement, current: BarColor | null, onPick: (color: BarColor) => void): void {
		renderCustomSwatch(swatchesEl, current, onPick);
	}

	private swatch(swatchesEl: HTMLElement, label: string, paint: string, selected: boolean): HTMLElement {
		return renderSwatch(swatchesEl, label, paint, selected);
	}
}

export function renderPaletteSwatches(swatchesEl: HTMLElement, current: BarColor | null, onPick: (color: BarColor) => void): void {
	for (let slot = 1; slot <= PALETTE_SIZE; slot++) {
		const swatchEl = renderSwatch(swatchesEl, t('Color {{index}}', { index: slot }), barColorCss(slot), current === slot);
		swatchEl.setAttr('data-slot', String(slot));
		swatchEl.addEventListener('click', () => onPick(slot));
	}
}

export function renderCustomSwatch(swatchesEl: HTMLElement, current: BarColor | null, onPick: (color: BarColor) => void): HTMLElement {
	const hex = typeof current === 'string' ? current : null;
	const customEl = swatchesEl.createDiv({ cls: 'bases-plus-bar-color-custom' });
	customEl.setAttr('aria-label', t('Custom color'));
	customEl.toggleClass('is-selected', hex !== null);

	new ColorComponent(customEl).setValue(hex ?? CUSTOM_SEED).onChange((value) => {
		const color = readBarColor(value);
		if (color !== null) onPick(color);
	});

	return customEl;
}

export function renderSwatch(swatchesEl: HTMLElement, label: string, paint: string, selected: boolean): HTMLElement {
	const swatchEl = swatchesEl.createEl('button', {
		cls: 'bases-plus-bar-color-swatch',
		attr: { type: 'button', 'aria-label': label },
	});
	swatchEl.setCssStyles({ backgroundColor: paint });
	swatchEl.toggleClass('is-selected', selected);

	return swatchEl;
}
