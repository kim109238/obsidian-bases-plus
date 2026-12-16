import { estimateTextWidth } from './timelineAxis';

export type AxisKind = 'time' | 'number' | 'category';

export interface AxisTick {
	value: number;
	label: string;
}

export interface Axis {
	kind: AxisKind;
	min: number;
	max: number;
	ticks: AxisTick[];
}

export interface PlotPoint {
	x: number;
	y: number;
	slot: number;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/;

const LABEL_GAP = 8;
const MIN_TICK_SLOT = 56;

const DAY_MS = 86400000;

export function parseAxisDate(text: string): number | null {
	const match = DATE_PATTERN.exec(text.trim());
	if (!match) return null;

	const date = new Date(
		Number(match[1]),
		Number(match[2]) - 1,
		Number(match[3]),
		Number(match[4] || 0),
		Number(match[5] || 0),
		Number(match[6] || 0)
	);

	return Number.isNaN(date.getTime()) ? null : date.getTime();
}

export function parseAxisNumber(text: string): number | null {
	const trimmed = text.trim();
	if (trimmed === '') return null;

	const value = Number(trimmed);

	return Number.isFinite(value) ? value : null;
}

export function detectAxisKind(texts: string[]): AxisKind {
	let filled = 0;
	let dates = 0;
	let numbers = 0;

	for (const text of texts) {
		if (text.trim() === '') continue;

		filled++;
		if (parseAxisDate(text) !== null) dates++;
		else if (parseAxisNumber(text) !== null) numbers++;
	}

	if (filled === 0) return 'category';
	if (dates === filled) return 'time';
	if (numbers === filled) return 'number';

	return 'category';
}

export function collectCategories(texts: string[]): string[] {
	const out: string[] = [];

	for (const text of texts) {
		const value = text.trim();
		if (value === '' || out.indexOf(value) !== -1) continue;

		out.push(value);
	}

	return out;
}

export function axisValueOf(text: string, kind: AxisKind, categories: string[]): number | null {
	if (kind === 'time') return parseAxisDate(text);
	if (kind === 'number') return parseAxisNumber(text);

	const at = categories.indexOf(text.trim());

	return at === -1 ? null : at;
}

export function ratioOf(axis: Axis, value: number): number {
	if (axis.max === axis.min) return 0.5;

	return (value - axis.min) / (axis.max - axis.min);
}

export type ValueRangeMode = 'zero' | 'data' | 'manual';

export interface ValueRange {
	mode: ValueRangeMode;
	min: number | null;
	max: number | null;
}

export const AUTO_VALUE_RANGE: ValueRange = { mode: 'zero', min: null, max: null };

export function buildValueAxis(
	values: number[],
	targetTicks: number,
	locale: string,
	range: ValueRange = AUTO_VALUE_RANGE
): Axis {
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;

	for (const value of values) {
		if (value < min) min = value;
		if (value > max) max = value;
	}

	if (!Number.isFinite(min) || !Number.isFinite(max)) {
		min = 0;
		max = 1;
	}

	const fixedMin = range.mode === 'manual' ? range.min : null;
	const fixedMax = range.mode === 'manual' ? range.max : null;

	if (fixedMin !== null) min = fixedMin;
	if (fixedMax !== null) max = fixedMax;

	if (range.mode === 'zero') {
		if (min > 0) min = 0;
		if (max < 0) max = 0;
	}

	if (min > max) {
		const swap = min;
		min = max;
		max = swap;
	}

	if (max === min) max = min + 1;

	const step = niceStep((max - min) / Math.max(1, targetTicks));
	const from = fixedMin !== null ? min : Math.floor(min / step) * step;
	const count = Math.max(1, Math.ceil((max - from) / step - 1e-9));
	const to = fixedMax !== null ? max : from + step * count;
	const decimals = decimalsFor(step);
	const ticks: AxisTick[] = [];

	for (let i = 0; i <= count; i++) {
		const value = from + step * i;
		if (value > to + step * 1e-9) break;

		ticks.push({ value, label: formatNumber(value, decimals, locale) });
	}

	return { kind: 'number', min: from, max: to, ticks };
}

export function buildTimeAxis(min: number, max: number, width: number, locale: string): Axis {
	const span = max - min;
	const ticks = fitTicks(width, (count) => {
		const out: AxisTick[] = [];

		for (let i = 0; i < count; i++) {
			const value = count === 1 ? min : min + (span * i) / (count - 1);
			out.push({ value, label: timeLabel(value, span, locale) });
		}

		return out;
	});

	return { kind: 'time', min, max, ticks };
}

export function buildNumberAxis(values: number[], width: number, locale: string): Axis {
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;

	for (const value of values) {
		if (value < min) min = value;
		if (value > max) max = value;
	}

	if (!Number.isFinite(min) || !Number.isFinite(max)) {
		min = 0;
		max = 1;
	}
	if (max === min) max = min + 1;

	const budget = Math.max(2, Math.floor(width / MIN_TICK_SLOT));
	const step = niceStep((max - min) / budget);
	const from = Math.floor(min / step) * step;
	const count = Math.max(1, Math.ceil((max - from) / step - 1e-9));
	const decimals = decimalsFor(step);
	const ticks: AxisTick[] = [];

	for (let i = 0; i <= count; i++) {
		const value = from + step * i;
		ticks.push({ value, label: formatNumber(value, decimals, locale) });
	}

	return { kind: 'number', min: from, max: from + step * count, ticks };
}

export function buildCategoryAxis(categories: string[], width: number): Axis {
	const max = Math.max(0, categories.length - 1);

	if (categories.length === 0) return { kind: 'category', min: 0, max: 0, ticks: [] };

	const widest = categories.reduce((at, name) => Math.max(at, estimateTextWidth(name)), 0);
	const budget = Math.max(1, Math.floor(width / (widest + LABEL_GAP)));
	const step = Math.max(1, Math.ceil(categories.length / budget));
	const ticks: AxisTick[] = [];

	for (let i = 0; i < categories.length; i += step) {
		ticks.push({ value: i, label: categories[i] });
	}

	return { kind: 'category', min: 0, max, ticks };
}

function fitTicks(width: number, build: (count: number) => AxisTick[]): AxisTick[] {
	let count = Math.max(2, Math.min(8, Math.floor(width / MIN_TICK_SLOT)));
	let ticks = build(count);

	while (count > 2) {
		const widest = ticks.reduce((at, tick) => Math.max(at, estimateTextWidth(tick.label)), 0);
		if ((widest + LABEL_GAP) * count <= width) break;

		count--;
		ticks = build(count);
	}

	return ticks;
}

export function linePaths(
	points: PlotPoint[],
	connect: boolean,
	clip?: { from: number; to: number; top?: number; bottom?: number }
): string[] {
	const out: string[] = [];
	let current: PlotPoint[] = [];
	const flush = (): void => {
		if (current.length === 0) return;

		let pieces = clip ? clipPolyline(current, clip.from, clip.to, 'x') : [current];
		if (clip && clip.top !== undefined && clip.bottom !== undefined) {
			const stacked: PlotPoint[][] = [];
			for (const piece of pieces) {
				for (const cut of clipPolyline(piece, clip.top, clip.bottom, 'y')) stacked.push(cut);
			}
			pieces = stacked;
		}

		for (const piece of pieces) out.push(pathOf(piece));
		current = [];
	};

	for (const point of points) {
		const previous = current[current.length - 1];
		if (previous && !connect && point.slot !== previous.slot + 1) flush();

		current.push(point);
	}

	flush();

	return out.filter((path) => path !== '');
}

function clipPolyline(points: PlotPoint[], from: number, to: number, axis: 'x' | 'y'): PlotPoint[][] {
	const at = (point: PlotPoint): number => (axis === 'x' ? point.x : point.y);
	const inside = (point: PlotPoint): boolean => at(point) >= from && at(point) <= to;
	const out: PlotPoint[][] = [];
	let current: PlotPoint[] = [];

	points.forEach((point, index) => {
		const previous = index > 0 ? points[index - 1] : null;

		if (inside(point)) {
			if (previous && !inside(previous)) current.push(crossing(previous, point, at(previous) < from ? from : to, axis));
			current.push(point);
			return;
		}

		if (previous && inside(previous)) {
			current.push(crossing(previous, point, at(point) < from ? from : to, axis));
			out.push(current);
			current = [];
			return;
		}

		if (previous && ((at(previous) < from && at(point) > to) || (at(previous) > to && at(point) < from))) {
			out.push([crossing(previous, point, from, axis), crossing(previous, point, to, axis)]);
		}
	});

	if (current.length > 0) out.push(current);

	return out;
}

function crossing(a: PlotPoint, b: PlotPoint, cut: number, axis: 'x' | 'y'): PlotPoint {
	const span = axis === 'x' ? b.x - a.x : b.y - a.y;
	const start = axis === 'x' ? a.x : a.y;
	const ratio = span === 0 ? 0 : (cut - start) / span;

	return axis === 'x'
		? { x: cut, y: a.y + (b.y - a.y) * ratio, slot: b.slot }
		: { x: a.x + (b.x - a.x) * ratio, y: cut, slot: b.slot };
}

export function windowRange(min: number, max: number, size: number, ratio: number): { min: number; max: number } {
	const span = max - min;
	if (!(size > 0) || size >= span) return { min, max };

	const at = min + (span - size) * Math.min(1, Math.max(0, ratio));

	return { min: at, max: at + size };
}

function pathOf(points: PlotPoint[]): string {
	if (points.length < 2) return '';

	return points.map((point, index) => `${index === 0 ? 'M' : 'L'}${round(point.x)},${round(point.y)}`).join(' ');
}

export function thinByGap(positions: number[], minGap: number): boolean[] {
	const keep: boolean[] = [];
	let last = Number.NEGATIVE_INFINITY;

	for (const at of positions) {
		const on = at - last >= minGap;
		keep.push(on);
		if (on) last = at;
	}

	return keep;
}

function niceStep(rough: number): number {
	if (!(rough > 0)) return 1;

	const magnitude = Math.pow(10, Math.floor(Math.log10(rough)));
	const normalized = rough / magnitude;
	const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;

	return step * magnitude;
}

function decimalsFor(step: number): number {
	const digits = Math.ceil(-Math.log10(step));

	return Math.min(6, Math.max(0, Number.isFinite(digits) ? digits : 0));
}

function formatNumber(value: number, decimals: number, locale: string): string {
	const safe = Object.is(value, -0) ? 0 : value;

	try {
		return new Intl.NumberFormat(locale, {
			minimumFractionDigits: decimals,
			maximumFractionDigits: decimals,
		}).format(safe);
	} catch {
		return safe.toFixed(decimals);
	}
}

function timeLabel(value: number, span: number, locale: string): string {
	const date = new Date(value);

	if (span < 2 * DAY_MS) return format(locale, { hour: 'numeric', minute: '2-digit' }, date);
	if (span < 400 * DAY_MS) return format(locale, { month: 'numeric', day: 'numeric' }, date);

	return format(locale, { year: 'numeric', month: 'short' }, date);
}

function format(locale: string, options: Intl.DateTimeFormatOptions, date: Date): string {
	try {
		return new Intl.DateTimeFormat(locale, options).format(date);
	} catch {
		return new Intl.DateTimeFormat(undefined, options).format(date);
	}
}

function round(value: number): number {
	return Math.round(value * 100) / 100;
}
