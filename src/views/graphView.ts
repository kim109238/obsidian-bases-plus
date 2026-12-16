import { BasesView, Menu, setTooltip } from 'obsidian';
import type {
	BasesAllOptions,
	BasesEntry,
	BasesPropertyId,
	BasesViewRegistration,
	Plugin,
	QueryController,
	TFile,
} from 'obsidian';
import {
	DEFAULT_OPEN_MODE,
	addOpenItem,
	openModeChoices,
	openTarget,
	resolveOpenMode,
} from '../shared/openTarget';
import type { OpenMode } from '../shared/openTarget';
import { readEditableValue } from './cellEditor';
import { createErrorEl, createNoticeEl, showViewError, syncNoticeEl } from './viewShell';
import { PALETTE_SIZE } from './barColors';
import { estimateTextWidth, screenLanguage } from './timelineAxis';
import {
	axisValueOf,
	buildCategoryAxis,
	buildNumberAxis,
	buildTimeAxis,
	buildValueAxis,
	collectCategories,
	detectAxisKind,
	linePaths,
	parseAxisNumber,
	ratioOf,
	thinByGap,
	windowRange,
} from './graphScale';
import type { Axis, AxisKind, PlotPoint, ValueRange, ValueRangeMode } from './graphScale';
import { t, translateChoices } from '../shared/i18n';
import { OPTION_GROUPS, optionGroup } from '../shared/viewConfig';

export const PLUS_GRAPH_VIEW_TYPE = 'bases-plus-graph';

const X_PROPERTY_KEY = 'xProperty';
const UNITS_KEY = 'yUnits';
const X_WINDOW_KEY = 'xWindow';
const SHOW_DOTS_KEY = 'showDots';
const MISSING_VALUES_KEY = 'missingValues';
const Y_RANGE_KEY = 'yRange';
const Y_MIN_KEY = 'yMin';
const Y_MAX_KEY = 'yMax';
const PLOT_HEIGHT_KEY = 'plotHeight';
const OPEN_MODE_KEY = 'openMode';

const SHOW_DOTS_CHOICES: Record<string, string> = {
	always: 'Always',
	hover: 'On hover',
	auto: 'Auto',
};

const MISSING_VALUES_CHOICES: Record<string, string> = {
	break: 'Break line',
	connect: 'Connect',
};

const Y_RANGE_CHOICES: Record<ValueRangeMode, string> = {
	zero: 'From zero',
	data: 'Fit to data',
	manual: 'Set manually',
};

const PAD_LEFT = 36;
const PAD_RIGHT = 8;
const PAD_TOP = 8;
const PAD_BOTTOM = 30;

const DOT_DIAMETER = 6;
const TOOLTIP_DELAY = 1;
const TOOLTIP_PLACEMENT = 'top';
const Y_TICK_SLOT = 44;
const TICK_BASELINE = 4;
const TICK_BELOW = 16;
const DAY_MS = 86400000;

const FALLBACK_WIDTH = 640;
const FALLBACK_HEIGHT = 240;

const NOTICE_NEEDS_PROPERTIES = 'Choose an X and Y property to draw the graph.';
const NOTICE_NO_VALUES = 'No numeric values to plot in the selected Y properties.';

interface GraphSlot {
	x: number;
	xText: string;
	label: string;
	file: TFile | null;
}

interface SeriesPoint {
	slot: number;
	y: number;
	yText: string;
}

interface GraphSeries {
	property: BasesPropertyId;
	name: string;
	unit: string;
	color: number;
	dashed: boolean;
	points: SeriesPoint[];
}

interface GraphPlan {
	kind: AxisKind;
	categories: string[];
	slots: GraphSlot[];
	series: GraphSeries[];
	skipped: number;
}

interface GraphDot {
	el: HTMLElement;
	file: TFile | null;
}

interface LegendItem {
	el: HTMLElement;
	swatchEl: HTMLElement;
	nameEl: HTMLElement;
	property: BasesPropertyId | null;
}

interface SizeWatcher {
	observe(el: HTMLElement): void;
	disconnect(): void;
}

export class PlusGraphView extends BasesView {
	type = PLUS_GRAPH_VIEW_TYPE;

	private readonly containerEl: HTMLElement;
	private readonly rootEl: HTMLElement;
	private readonly graphEl: HTMLElement;
	private readonly noticeEl: HTMLElement;
	private readonly legendEl: HTMLElement;
	private readonly plotEl: HTMLElement;
	private readonly canvasEl: SVGElement;
	private readonly gridEl: SVGElement;
	private readonly axisEl: SVGElement;
	private readonly linesEl: SVGElement;
	private readonly dotsEl: HTMLElement;
	private readonly railEl: HTMLElement;
	private railShown = false;
	private readonly railTrackEl: HTMLElement;
	private readonly errorEl: HTMLElement;
	private readonly legendItems: LegendItem[] = [];
	private readonly dots: GraphDot[] = [];
	private plan: GraphPlan | null = null;
	private outOfRange = 0;
	private readonly hidden = new Set<string>();
	private windowAt = 1;
	private lastWidth = 0;
	private lastHeight = 0;

	constructor(controller: QueryController, containerEl: HTMLElement) {
		super(controller);

		this.containerEl = containerEl;
		this.rootEl = containerEl.createDiv({ cls: 'bases-plus-view is-graph' });
		this.graphEl = this.rootEl.createDiv({ cls: 'bases-plus-graph' });

		this.noticeEl = createNoticeEl(this.graphEl);
		this.legendEl = this.graphEl.createDiv({ cls: 'bases-plus-graph-legend' });
		this.plotEl = this.graphEl.createDiv({ cls: 'bases-plus-graph-plot' });
		this.canvasEl = this.plotEl.createSvg('svg', { cls: 'bases-plus-graph-canvas' });
		this.gridEl = this.canvasEl.createSvg('g', { cls: 'bases-plus-graph-grid' });
		this.axisEl = this.canvasEl.createSvg('g', { cls: 'bases-plus-graph-axis' });
		this.linesEl = this.canvasEl.createSvg('g', { cls: 'bases-plus-graph-lines' });
		this.dotsEl = this.plotEl.createDiv({ cls: 'bases-plus-graph-dots' });
		this.railEl = this.graphEl.createDiv({ cls: 'bases-plus-graph-rail' });
		this.railTrackEl = this.railEl.createDiv({ cls: 'bases-plus-graph-rail-track' });
		this.errorEl = createErrorEl(this.rootEl);

		this.hideRail();
		this.registerDomEvent(this.railEl, 'scroll', () => this.onRailScroll());
		this.registerDomEvent(this.plotEl, 'wheel', (evt) => this.onWheel(evt), { passive: false });

		this.watchResize();
	}

	onunload(): void {
		this.rootEl.remove();
		this.dots.length = 0;
		this.legendItems.length = 0;
		this.hidden.clear();
	}

	onDataUpdated(): void {
		this.containerEl.removeClass('is-loading');

		try {
			this.render();
			this.errorEl.hide();
		} catch (error) {
			console.error('Bases Plus: rendering the graph failed.', error);
			showViewError(this.errorEl);
		}
	}

	private render(): void {
		const xProperty = this.readProperty(X_PROPERTY_KEY);
		const properties = xProperty === null ? [] : this.seriesProperties(xProperty);

		if (xProperty === null || properties.length === 0) {
			this.plan = null;
			this.legendEl.hide();
			this.plotEl.hide();
			this.hideRail();
			syncNoticeEl(this.noticeEl, NOTICE_NEEDS_PROPERTIES);
			return;
		}

		this.plan = this.collect(xProperty, properties);
		this.legendEl.show();
		this.plotEl.show();
		this.syncPlotHeight();
		this.layout(this.plan);
		syncNoticeEl(this.noticeEl, this.noticeFor(this.plan));
	}

	private seriesProperties(xProperty: BasesPropertyId): BasesPropertyId[] {
		const visible = this.data?.properties ?? [];

		return visible.filter((property) => !isSameProperty(property, xProperty));
	}

	private collect(xProperty: BasesPropertyId, properties: BasesPropertyId[]): GraphPlan {
		const entries = this.data?.data ?? [];
		const texts: string[] = [];

		for (const entry of entries) texts.push(readEditableValue(entry, xProperty));

		const kind = detectAxisKind(texts);
		const categories = kind === 'category' ? collectCategories(texts) : [];
		const rows: { slot: GraphSlot; entry: BasesEntry }[] = [];
		let skipped = 0;

		entries.forEach((entry, index) => {
			const x = axisValueOf(texts[index], kind, categories);
			if (x === null) {
				skipped++;
				return;
			}

			rows.push({
				slot: { x, xText: texts[index], label: entry.file?.basename ?? '', file: entry.file ?? null },
				entry,
			});
		});

		rows.sort((a, b) => a.slot.x - b.slot.x);

		const units = this.readUnits();
		const series: GraphSeries[] = [];

		properties.forEach((property) => {
			const points: SeriesPoint[] = [];

			rows.forEach((row, slot) => {
				const text = readEditableValue(row.entry, property);
				const y = parseAxisNumber(text);
				if (y === null) return;

				points.push({ slot, y, yText: text });
			});

			if (points.length === 0) return;

			const index = series.length;

			series.push({
				property,
				name: this.displayName(property),
				unit: units[index] ?? '',
				color: (index % PALETTE_SIZE) + 1,
				dashed: index >= PALETTE_SIZE,
				points,
			});
		});

		return { kind, categories, slots: rows.map((row) => row.slot), series, skipped };
	}

	private noticeFor(plan: GraphPlan): string | null {
		const lines: string[] = [];

		if (plan.series.length === 0) lines.push(t(NOTICE_NO_VALUES));
		if (plan.skipped > 0) {
			lines.push(
				plan.skipped === 1
					? t('1 row has no X value and is not drawn.')
					: t('{{count}} rows have no X value and are not drawn.', { count: plan.skipped })
			);
		}
		if (this.outOfRange > 0) {
			lines.push(
				this.outOfRange === 1
					? t('1 value is outside the Y range and is not drawn.')
					: t('{{count}} values are outside the Y range and are not drawn.', { count: this.outOfRange })
			);
		}

		return lines.length === 0 ? null : lines.join(' ');
	}

	private layout(plan: GraphPlan): void {
		const width = numberOf(this.plotEl, 'clientWidth') || FALLBACK_WIDTH;
		const height = numberOf(this.plotEl, 'clientHeight') || FALLBACK_HEIGHT;

		this.lastWidth = width;
		this.lastHeight = height;
		this.canvasEl.setAttr('width', String(width));
		this.canvasEl.setAttr('height', String(height));

		const top = PAD_TOP;
		const bottom = Math.max(top + 1, height - PAD_BOTTOM);
		const locale = screenLanguage();

		const shown = plan.series.filter((series) => !this.hidden.has(series.property));
		const values: number[] = [];
		for (const series of shown) {
			for (const point of series.points) values.push(point.y);
		}

		const yAxis = buildValueAxis(values, Math.max(2, Math.floor((bottom - top) / Y_TICK_SLOT)), locale, this.valueRange());
		this.outOfRange = values.reduce((count, value) => count + (value < yAxis.min || value > yAxis.max ? 1 : 0), 0);
		const widest = yAxis.ticks.reduce((at, tick) => Math.max(at, estimateTextWidth(tick.label)), 0);
		const left = Math.min(
			Math.max(1, Math.round(width / 2)),
			Math.max(PAD_LEFT, Math.ceil(widest) + TICK_BASELINE + 2)
		);
		const right = Math.max(left + 1, width - PAD_RIGHT);
		const xAxis = this.buildXAxis(plan, right - left, locale);
		const xOf = (value: number): number => left + ratioOf(xAxis, value) * (right - left);
		const yOf = (value: number): number => bottom - ratioOf(yAxis, value) * (bottom - top);

		this.syncLegend(plan.series);
		this.syncGrid(yAxis, yOf, left, right);
		this.syncAxis(xAxis, xOf, left, right, bottom);
		this.syncSeries(plan, shown, xOf, yOf, { from: left, to: right, top, bottom });
		this.syncRail(plan, right - left, left, width);
	}

	private valueRange(): ValueRange {
		const stored = this.config.get(Y_RANGE_KEY);
		const mode: ValueRangeMode =
			stored === 'data' || stored === 'manual' || stored === 'zero' ? stored : 'zero';

		return { mode, min: this.readNumber(Y_MIN_KEY), max: this.readNumber(Y_MAX_KEY) };
	}

	private readNumber(key: string): number | null {
		const raw = this.config.get(key);
		if (raw === null || raw === undefined || raw === '') return null;

		const value = Number(raw);

		return Number.isFinite(value) ? value : null;
	}

	private syncPlotHeight(): void {
		const height = this.readNumber(PLOT_HEIGHT_KEY);
		const sized = height !== null && height > 0;

		this.plotEl.toggleClass('is-sized', sized);
		this.plotEl.setCssProps({ '--bases-plus-graph-height': sized ? `${height}px` : '' });
	}

	private buildXAxis(plan: GraphPlan, width: number, locale: string): Axis {
		if (plan.kind === 'category') return buildCategoryAxis(plan.categories, width);

		const xs = plan.slots.map((slot) => slot.x);

		if (plan.kind === 'number') {
			const full = buildNumberAxis(xs, width, locale);
			const size = this.windowSize(plan.kind);
			if (size === null) return full;

			const at = windowRange(full.min, full.max, size, this.windowAt);

			return buildNumberAxis([at.min, at.max], width, locale);
		}

		const min = xs.length > 0 ? xs[0] : 0;
		const max = xs.length > 0 ? xs[xs.length - 1] : 1;
		const size = this.windowSize(plan.kind);
		const at = size === null ? { min, max } : windowRange(min, max, size, this.windowAt);

		return buildTimeAxis(at.min, at.max, width, locale);
	}

	private windowSize(kind: AxisKind): number | null {
		if (kind === 'category') return null;

		const stored = Number(this.config.get(X_WINDOW_KEY));
		if (!Number.isFinite(stored) || stored <= 0) return null;

		return kind === 'time' ? stored * DAY_MS : stored;
	}

	private fullSpan(plan: GraphPlan): number {
		const xs = plan.slots.map((slot) => slot.x);
		if (xs.length === 0) return 0;

		return xs[xs.length - 1] - xs[0];
	}

	private syncLegend(series: GraphSeries[]): void {
		while (this.legendItems.length < series.length) this.legendItems.push(this.createLegendItem());

		this.legendItems.forEach((item, index) => {
			const found = series[index];

			if (!found) {
				item.property = null;
				item.el.hide();
				return;
			}

			const off = this.hidden.has(found.property);

			item.property = found.property;
			item.el.show();
			item.swatchEl.setCssProps({ '--bases-plus-graph-color': `var(--bases-plus-series-${found.color})` });
			item.swatchEl.toggleClass('is-dashed', found.dashed);
			item.nameEl.setText(found.unit === '' ? found.name : `${found.name}(${found.unit})`);
			item.el.toggleClass('is-off', off);
			item.el.setAttr('aria-pressed', String(!off));
			item.el.setAttr('aria-label', t(off ? 'Show {{name}}' : 'Hide {{name}}', { name: found.name }));
		});
	}

	private createLegendItem(): LegendItem {
		const el = this.legendEl.createEl('button', {
			cls: 'bases-plus-graph-legend-item',
			attr: { type: 'button' },
		});
		const item: LegendItem = {
			el,
			swatchEl: el.createDiv({ cls: 'bases-plus-graph-swatch' }),
			nameEl: el.createSpan({ cls: 'bases-plus-graph-legend-name' }),
			property: null,
		};

		this.registerDomEvent(el, 'click', (evt) => {
			if (!item.property) return;

			evt.preventDefault();
			this.toggleSeries(item.property);
		});

		return item;
	}

	private toggleSeries(property: BasesPropertyId): void {
		if (this.hidden.has(property)) this.hidden.delete(property);
		else this.hidden.add(property);

		if (this.plan) this.layout(this.plan);
	}

	private syncGrid(axis: Axis, yOf: (value: number) => number, left: number, right: number): void {
		this.gridEl.empty();

		for (const tick of axis.ticks) {
			const at = yOf(tick.value);

			this.gridEl.createSvg('line', {
				attr: { x1: left, y1: at, x2: right, y2: at },
			});
			this.gridEl.createSvg('text', {
				attr: { x: left - TICK_BASELINE - 2, y: at + TICK_BASELINE, 'text-anchor': 'end' },
			}).setText(tick.label);
		}
	}

	private syncAxis(
		axis: Axis,
		xOf: (value: number) => number,
		left: number,
		right: number,
		bottom: number
	): void {
		this.axisEl.empty();
		this.axisEl.createSvg('line', { attr: { x1: left, y1: bottom, x2: right, y2: bottom } });

		axis.ticks.forEach((tick, index) => {
			const anchor = index === 0 ? 'start' : index === axis.ticks.length - 1 ? 'end' : 'middle';

			this.axisEl.createSvg('text', {
				attr: { x: xOf(tick.value), y: bottom + TICK_BELOW, 'text-anchor': anchor },
			}).setText(tick.label);
		});
	}

	private syncSeries(
		plan: GraphPlan,
		shown: GraphSeries[],
		xOf: (value: number) => number,
		yOf: (value: number) => number,
		clip: { from: number; to: number; top: number; bottom: number }
	): void {
		const connect = this.config.get(MISSING_VALUES_KEY) === 'connect';
		const mode = this.readShowDots();
		let used = 0;
		let thinned = false;

		this.linesEl.empty();

		for (const series of shown) {
			const points: PlotPoint[] = series.points.map((point) => ({
				x: xOf(plan.slots[point.slot].x),
				y: yOf(point.y),
				slot: point.slot,
			}));

			for (const path of linePaths(points, connect, clip)) {
				const pathEl = this.linesEl.createSvg('path', { cls: 'bases-plus-graph-line', attr: { d: path } });
				pathEl.setCssProps({ '--bases-plus-graph-color': `var(--bases-plus-series-${series.color})` });
				pathEl.toggleClass('is-dashed', series.dashed);
			}

			const keep = thinByGap(points.map((point) => point.x), DOT_DIAMETER);

			series.points.forEach((point, index) => {
				if (!keep[index]) {
					thinned = true;
					return;
				}

				if (points[index].x < clip.from - 0.5 || points[index].x > clip.to + 0.5) return;
				if (points[index].y < clip.top - 0.5 || points[index].y > clip.bottom + 0.5) return;

				const slot = plan.slots[point.slot];
				const dot = this.getDot(used++);

				dot.file = slot.file;
				dot.el.show();
				dot.el.setCssStyles({ left: `${points[index].x}px`, top: `${points[index].y}px` });
				dot.el.setCssProps({ '--bases-plus-graph-color': `var(--bases-plus-series-${series.color})` });
				setTooltip(
					dot.el,
					`${slot.label} · ${slot.xText} · ${series.name} ${point.yText}${series.unit}`,
					{ delay: TOOLTIP_DELAY, placement: TOOLTIP_PLACEMENT }
				);
			});
		}

		for (let i = used; i < this.dots.length; i++) {
			this.dots[i].file = null;
			this.dots[i].el.hide();
		}

		const hover = mode === 'hover' || (mode === 'auto' && thinned);
		this.dotsEl.toggleClass('is-hover-only', hover);
	}

	private syncRail(plan: GraphPlan, plotWidth: number, left: number, width: number): void {
		const size = this.windowSize(plan.kind);
		const span = this.fullSpan(plan);

		if (size === null || span <= 0 || size >= span) {
			this.hideRail();
			return;
		}

		this.railEl.show();
		this.railShown = true;
		this.railEl.setCssProps({
			'--bases-plus-graph-rail-start': `${left}px`,
			'--bases-plus-graph-rail-end': `${Math.max(0, width - plotWidth - left)}px`,
		});
		this.railTrackEl.setCssStyles({ width: `${Math.round(plotWidth * (span / size))}px` });

		const max = Math.max(0, numberOf(this.railTrackEl, 'offsetWidth') - numberOf(this.railEl, 'clientWidth'));
		const target = Math.round(max * this.windowAt);
		if (max > 0 && Math.abs(numberOf(this.railEl, 'scrollLeft') - target) > 1) this.setRailScroll(target);
	}

	private hideRail(): void {
		this.railEl.hide();
		this.railShown = false;
	}

	private setRailScroll(value: number): void {
		const target = this.railEl as unknown as { scrollLeft?: number };
		if (typeof target.scrollLeft !== 'number') return;

		target.scrollLeft = value;
	}

	private onRailScroll(): void {
		const plan = this.plan;
		if (!plan) return;

		const max = Math.max(0, numberOf(this.railTrackEl, 'offsetWidth') - numberOf(this.railEl, 'clientWidth'));
		if (max <= 0) return;

		const at = Math.min(1, Math.max(0, numberOf(this.railEl, 'scrollLeft') / max));
		if (Math.abs(at - this.windowAt) < 0.0005) return;

		this.windowAt = at;
		this.layout(plan);
	}

	private onWheel(evt: WheelEvent): void {
		if (!this.railShown) return;

		const horizontal = evt.shiftKey ? evt.deltaY : evt.deltaX;
		if (horizontal === 0 || (!evt.shiftKey && Math.abs(evt.deltaX) <= Math.abs(evt.deltaY))) return;

		evt.preventDefault();
		this.setRailScroll(numberOf(this.railEl, 'scrollLeft') + horizontal);
		this.onRailScroll();
	}

	private getDot(index: number): GraphDot {
		while (this.dots.length <= index) this.dots.push(this.createDot());

		return this.dots[index];
	}

	private createDot(): GraphDot {
		const el = this.dotsEl.createDiv({ cls: 'bases-plus-graph-dot' });
		const dot: GraphDot = { el, file: null };

		el.hide();

		this.registerDomEvent(el, 'click', (evt) => {
			if (!dot.file) return;
			if (evt.button !== 0 || evt.metaKey || evt.ctrlKey || evt.shiftKey || evt.altKey) return;

			evt.preventDefault();
			evt.stopPropagation();
			void openTarget(this.app, dot.file, this.getOpenMode());
		});
		this.registerDomEvent(el, 'contextmenu', (evt) => {
			if (evt.defaultPrevented || !dot.file) return;

			evt.preventDefault();
			const menu = new Menu();
			addOpenItem(menu, this.app, dot.file, this.getOpenMode());
			menu.showAtMouseEvent(evt);
		});

		return dot;
	}

	private watchResize(): void {
		const view = this.plotEl.ownerDocument?.defaultView as
			| { ResizeObserver?: new (callback: () => void) => SizeWatcher }
			| undefined;
		if (typeof view?.ResizeObserver !== 'function') return;

		const observer = new view.ResizeObserver(() => this.onResized());

		observer.observe(this.plotEl);
		this.register(() => observer.disconnect());
	}

	private onResized(): void {
		const plan = this.plan;
		const width = numberOf(this.plotEl, 'clientWidth') || FALLBACK_WIDTH;
		const height = numberOf(this.plotEl, 'clientHeight') || FALLBACK_HEIGHT;
		if (!plan || (width === this.lastWidth && height === this.lastHeight)) return;

		try {
			this.layout(plan);
			syncNoticeEl(this.noticeEl, this.noticeFor(plan));
		} catch (error) {
			console.error('Bases Plus: laying out the graph failed.', error);
			showViewError(this.errorEl);
		}
	}

	private readProperty(key: string): BasesPropertyId | null {
		try {
			return this.config.getAsPropertyId(key);
		} catch {
			const raw = this.config.get(key);

			return typeof raw === 'string' && raw !== '' ? (raw as BasesPropertyId) : null;
		}
	}

	private readUnits(): string[] {
		return this.readLines(UNITS_KEY);
	}

	private readLines(key: string): string[] {
		const stored = this.config.get(key);
		const lines = Array.isArray(stored) ? stored : typeof stored === 'string' ? [stored] : [];

		return lines
			.filter((line): line is string => typeof line === 'string')
			.map((line) => line.trim())
			.filter((line) => line !== '');
	}

	private readShowDots(): string {
		const stored = this.config.get(SHOW_DOTS_KEY);

		return typeof stored === 'string' && SHOW_DOTS_CHOICES[stored] !== undefined ? stored : 'auto';
	}

	private displayName(property: BasesPropertyId): string {
		try {
			return this.config.getDisplayName(property) || String(property);
		} catch {
			return String(property);
		}
	}

	private getOpenMode(): OpenMode {
		return resolveOpenMode(this.config.get(OPEN_MODE_KEY));
	}
}

function isSameProperty(a: BasesPropertyId, b: BasesPropertyId): boolean {
	if (a === b) return true;

	const left = String(a);
	const right = String(b);

	if (left.indexOf('.') === -1) return `note.${left}` === right;
	if (right.indexOf('.') === -1) return `note.${right}` === left;

	return false;
}

function numberOf(el: HTMLElement | null, key: string): number {
	const value = (el as unknown as Record<string, unknown> | null)?.[key];

	return typeof value === 'number' ? value : 0;
}

export function graphViewOptions(): BasesAllOptions[] {
	return [
		{ type: 'property', key: X_PROPERTY_KEY, displayName: t('X property') },
		{
			type: 'dropdown',
			key: OPEN_MODE_KEY,
			displayName: t('Open points with'),
			default: DEFAULT_OPEN_MODE,
			options: openModeChoices(),
		},
		optionGroup(OPTION_GROUPS.display, [
			{
				type: 'text',
				key: X_WINDOW_KEY,
				displayName: t('X window'),
				placeholder: t('All'),
			},
			{ type: 'text', key: PLOT_HEIGHT_KEY, displayName: t('Plot height'), placeholder: t('Auto') },
			{ type: 'dropdown', key: SHOW_DOTS_KEY, displayName: t('Show dots'), default: 'auto', options: translateChoices(SHOW_DOTS_CHOICES) },
			{
				type: 'dropdown',
				key: MISSING_VALUES_KEY,
				displayName: t('Missing values'),
				default: 'break',
				options: translateChoices(MISSING_VALUES_CHOICES),
			},
		]),
		optionGroup(OPTION_GROUPS.yAxis, [
			{
				type: 'multitext',
				key: UNITS_KEY,
				displayName: t('Units'),
			},
			{
				type: 'dropdown',
				key: Y_RANGE_KEY,
				displayName: t('Y range'),
				default: 'zero',
				options: translateChoices(Y_RANGE_CHOICES),
			},
			{ type: 'text', key: Y_MIN_KEY, displayName: t('Y min'), placeholder: t('Auto') },
			{ type: 'text', key: Y_MAX_KEY, displayName: t('Y max'), placeholder: t('Auto') },
		]),
	];
}

export function createPlusGraphRegistration(): BasesViewRegistration {
	return {
		name: t('Plus graph'),
		icon: 'line-chart',
		factory: (controller, containerEl) => new PlusGraphView(controller, containerEl),
		options: () => graphViewOptions(),
	};
}

export function registerPlusGraphView(plugin: Plugin): boolean {
	return plugin.registerBasesView(PLUS_GRAPH_VIEW_TYPE, createPlusGraphRegistration());
}

export {
	X_PROPERTY_KEY,
	X_WINDOW_KEY,
	UNITS_KEY,
	SHOW_DOTS_KEY,
	MISSING_VALUES_KEY,
	OPEN_MODE_KEY,
	Y_RANGE_KEY,
	Y_MIN_KEY,
	Y_MAX_KEY,
	PLOT_HEIGHT_KEY,
};
