import { appLanguage } from '../shared/i18n';

export type TimelineUnit = 'day' | 'week' | 'month' | 'quarter' | 'year';

export interface ZoomLevel {
	id: string;
	unit: TimelineUnit;
	width: number;
}

export const ZOOM_LEVELS: ZoomLevel[] = [
	{ id: 'day', unit: 'day', width: 32 },
	{ id: 'week-wide', unit: 'week', width: 64 },
	{ id: 'week', unit: 'week', width: 40 },
	{ id: 'month-wide', unit: 'month', width: 96 },
	{ id: 'month', unit: 'month', width: 56 },
	{ id: 'quarter', unit: 'quarter', width: 72 },
	{ id: 'year', unit: 'year', width: 96 },
];

export const DEFAULT_ZOOM = ZOOM_LEVELS[0];

export function zoomLevelOf(value: unknown): ZoomLevel {
	const found = typeof value === 'string' ? ZOOM_LEVELS.find((level) => level.id === value) : undefined;

	return found ?? DEFAULT_ZOOM;
}

const MIN_UNIT_COUNT = 14;
const RANGE_PADDING = 1;

const DAY_MS = 86400000;

export interface AxisRange {
	origin: Date;
	unit: TimelineUnit;
	width: number;
	unitCount: number;
	weekStart: number;
}

export interface AxisSegment {
	left: number;
	width: number;
	label: string;
	today: boolean;
}

export interface AxisTier {
	unit: TimelineUnit;
	last: boolean;
	segments: AxisSegment[];
}

const TIERS: Record<TimelineUnit, TimelineUnit[]> = {
	day: ['year', 'month', 'day'],
	week: ['year', 'month', 'week'],
	month: ['year', 'quarter', 'month'],
	quarter: ['year', 'quarter'],
	year: ['year'],
};

export function atMidnight(date: Date): Date {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function dayNumber(date: Date): number {
	return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
}

function daysInMonth(date: Date): number {
	return new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
}

export function startOfUnit(date: Date, unit: TimelineUnit, weekStart: number): Date {
	const at = atMidnight(date);

	switch (unit) {
		case 'day':
			return at;
		case 'week': {
			const back = (at.getDay() - weekStart + 7) % 7;
			return new Date(at.getFullYear(), at.getMonth(), at.getDate() - back);
		}
		case 'month':
			return new Date(at.getFullYear(), at.getMonth(), 1);
		case 'quarter':
			return new Date(at.getFullYear(), Math.floor(at.getMonth() / 3) * 3, 1);
		default:
			return new Date(at.getFullYear(), 0, 1);
	}
}

export function addUnits(date: Date, unit: TimelineUnit, count: number, weekStart: number): Date {
	const at = startOfUnit(date, unit, weekStart);

	switch (unit) {
		case 'day':
			return new Date(at.getFullYear(), at.getMonth(), at.getDate() + count);
		case 'week':
			return new Date(at.getFullYear(), at.getMonth(), at.getDate() + count * 7);
		case 'month':
			return new Date(at.getFullYear(), at.getMonth() + count, 1);
		case 'quarter':
			return new Date(at.getFullYear(), at.getMonth() + count * 3, 1);
		default:
			return new Date(at.getFullYear() + count, 0, 1);
	}
}

export function unitOffset(origin: Date, date: Date, unit: TimelineUnit): number {
	const days = dayNumber(date) - dayNumber(origin);

	if (unit === 'day') return days;
	if (unit === 'week') return days / 7;

	const months =
		(date.getFullYear() - origin.getFullYear()) * 12 + (date.getMonth() - origin.getMonth());
	const within = (date.getDate() - 1) / daysInMonth(date);
	const exact = months + within;

	if (unit === 'month') return exact;
	if (unit === 'quarter') return exact / 3;

	return exact / 12;
}

export function xOf(range: AxisRange, date: Date): number {
	return unitOffset(range.origin, date, range.unit) * range.width;
}

export function dateAt(range: AxisRange, x: number): Date {
	const units = x / range.width;
	const whole = Math.floor(units);
	const step = addUnits(range.origin, range.unit, whole, range.weekStart);
	const next = addUnits(range.origin, range.unit, whole + 1, range.weekStart);
	const span = dayNumber(next) - dayNumber(step);
	const into = Math.floor((units - whole) * span);

	return new Date(step.getFullYear(), step.getMonth(), step.getDate() + into);
}

export function axisWidth(range: AxisRange): number {
	return range.unitCount * range.width;
}

export interface WeekBands {
	enabled: boolean;
	weekendLeft: number;
	weekLeft: number;
}

export function weekBandsOf(range: AxisRange): WeekBands {
	if (range.unit !== 'day') return { enabled: false, weekendLeft: 0, weekLeft: 0 };

	const originDay = range.origin.getDay();

	return {
		enabled: true,
		weekendLeft: ((6 - originDay + 7) % 7) * range.width,
		weekLeft: ((range.weekStart - originDay + 7) % 7) * range.width,
	};
}

export function buildRange(
	dates: Date[],
	level: ZoomLevel,
	weekStart: number,
	today: Date,
	fillUnits = 0,
	tailUnits = 0,
	headUnits = 0
): AxisRange {
	let min = atMidnight(today);
	let max = atMidnight(today);

	for (const date of dates) {
		const at = atMidnight(date);
		if (at < min) min = at;
		if (at > max) max = at;
	}

	const origin = addUnits(min, level.unit, -(RANGE_PADDING + Math.max(0, Math.ceil(headUnits))), weekStart);
	const tail = addUnits(max, level.unit, RANGE_PADDING + 1, weekStart);
	const span = Math.ceil(unitOffset(origin, tail, level.unit));

	return {
		origin,
		unit: level.unit,
		width: level.width,
		unitCount: Math.max(MIN_UNIT_COUNT, span + Math.max(0, Math.ceil(tailUnits)), Math.ceil(fillUnits)),
		weekStart,
	};
}

export function buildTiers(range: AxisRange, today: Date, locale: string): AxisTier[] {
	const units = TIERS[range.unit];
	const todayStart = startOfUnit(today, range.unit, range.weekStart).getTime();

	return units.map((tierUnit, index) => {
		const last = index === units.length - 1;
		const segments: AxisSegment[] = [];
		let openBucket = NaN;

		for (let i = 0; i < range.unitCount; i++) {
			const at = addUnits(range.origin, range.unit, i, range.weekStart);
			const bucket = startOfUnit(at, tierUnit, range.weekStart).getTime();
			const previous = segments[segments.length - 1];
			const left = i * range.width;

			if (previous && bucket === openBucket) {
				previous.width = left + range.width - previous.left;
				continue;
			}

			openBucket = bucket;
			segments.push({
				left,
				width: range.width,
				label: labelOf(new Date(bucket), tierUnit, locale),
				today: last && at.getTime() === todayStart,
			});
		}

		thinLabels(segments, last ? range.width : Infinity);

		return { unit: tierUnit, last, segments };
	});
}

function thinLabels(segments: AxisSegment[], slot: number): void {
	if (!Number.isFinite(slot) || segments.length === 0) return;

	let widest = 0;
	for (const segment of segments) widest = Math.max(widest, estimateTextWidth(segment.label));

	const step = Math.max(1, Math.ceil((widest + LABEL_GAP) / slot));
	if (step === 1) return;

	segments.forEach((segment, index) => {
		if (index % step !== 0) segment.label = '';
	});
}

const LABEL_GAP = 8;

export function estimateTextWidth(text: string): number {
	let width = 0;
	for (const char of text) width += /[\u1100-\u11FF\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF]/.test(char) ? 12 : 6.5;

	return width;
}

function labelOf(date: Date, unit: TimelineUnit, locale: string): string {
	switch (unit) {
		case 'day':
			return String(date.getDate());
		case 'week':
			return format(locale, { month: 'short', day: 'numeric' }, date);
		case 'month':
			return format(locale, { month: 'short' }, date);
		case 'quarter': {
			const quarter = Math.floor(date.getMonth() / 3) + 1;
			return locale.startsWith('ko') ? `${quarter}분기` : `Q${quarter}`;
		}
		default:
			return format(locale, { year: 'numeric' }, date);
	}
}

function format(locale: string, options: Intl.DateTimeFormatOptions, date: Date): string {
	try {
		return new Intl.DateTimeFormat(locale, options).format(date);
	} catch {
		return new Intl.DateTimeFormat(undefined, options).format(date);
	}
}

export function screenLanguage(): string {
	return appLanguage();
}

export function weekStartFor(locale: string): number {
	const intl = Intl as unknown as {
		Locale?: new (tag: string) => { getWeekInfo?: () => { firstDay?: number } };
	};
	if (typeof intl.Locale !== 'function') return 0;

	try {
		const firstDay = new intl.Locale(locale).getWeekInfo?.()?.firstDay;

		return typeof firstDay === 'number' ? firstDay % 7 : 0;
	} catch {
		return 0;
	}
}
