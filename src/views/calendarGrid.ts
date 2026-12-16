import { atMidnight } from './timelineAxis';
import { isWeekend } from '../shared/weekday';

export type CalendarMode = 'month' | 'week';

export const CALENDAR_MODE_CHOICES: Record<CalendarMode, string> = {
	month: 'Month',
	week: 'Week',
};

export const WEEK_START_CHOICES: Record<string, string> = {
	'0': 'Sunday',
	'1': 'Monday',
};

export type CalendarItemKinds = 'files' | 'tasks' | 'both';

export const CALENDAR_ITEM_CHOICES: Record<CalendarItemKinds, string> = {
	files: 'Files only',
	tasks: 'Tasks only',
	both: 'Files and tasks',
};

export type TaskStatus = 'todo' | 'done' | 'cancelled';

export interface CalendarDay {
	date: Date;
	outside: boolean;
	weekend: boolean;
	today: boolean;
}

export interface CalendarPeriod {
	mode: CalendarMode;
	anchor: Date;
	weeks: CalendarDay[][];
	title: string;
}

export interface CalendarItem {
	id: string;
	kind: 'file' | 'task';
	start: Date;
	end: Date;
	extended: boolean;
	label: string;
	status: TaskStatus | null;
	done: boolean;
	index: number;
}

export interface CalendarPlacement {
	item: CalendarItem;
	from: number;
	to: number;
	lane: number;
	clippedStart: boolean;
	clippedEnd: boolean;
}

export interface CalendarWeekLayout {
	days: CalendarDay[];
	placements: CalendarPlacement[];
	hidden: number[];
	laneCount: number;
}

const WEEK_DAYS = 7;

export function startOfWeek(date: Date, weekStart: number): Date {
	const at = atMidnight(date);
	const back = (at.getDay() - weekStart + WEEK_DAYS) % WEEK_DAYS;

	return new Date(at.getFullYear(), at.getMonth(), at.getDate() - back);
}

export function shiftPeriod(anchor: Date, mode: CalendarMode, step: number, weekStart: number): Date {
	const at = atMidnight(anchor);

	if (mode === 'week') {
		const first = startOfWeek(at, weekStart);

		return new Date(first.getFullYear(), first.getMonth(), first.getDate() + step * WEEK_DAYS);
	}

	return new Date(at.getFullYear(), at.getMonth() + step, 1);
}

export function buildPeriod(
	anchor: Date,
	mode: CalendarMode,
	weekStart: number,
	today: Date,
	locale: string
): CalendarPeriod {
	const at = atMidnight(anchor);

	if (mode === 'week') {
		const first = startOfWeek(at, weekStart);

		return {
			mode,
			anchor: first,
			weeks: [daysOf(first, WEEK_DAYS, null, today)],
			title: weekTitle(first, addDays(first, WEEK_DAYS - 1), locale),
		};
	}

	const firstOfMonth = new Date(at.getFullYear(), at.getMonth(), 1);
	const gridStart = startOfWeek(firstOfMonth, weekStart);
	const lead = dayDiff(gridStart, firstOfMonth);
	const monthLength = new Date(at.getFullYear(), at.getMonth() + 1, 0).getDate();
	const weekCount = Math.ceil((lead + monthLength) / WEEK_DAYS);
	const days = daysOf(gridStart, weekCount * WEEK_DAYS, firstOfMonth.getMonth(), today);
	const weeks: CalendarDay[][] = [];

	for (let i = 0; i < weekCount; i++) {
		weeks.push(days.slice(i * WEEK_DAYS, (i + 1) * WEEK_DAYS));
	}

	return { mode, anchor: firstOfMonth, weeks, title: monthTitle(firstOfMonth, locale) };
}

export function layoutWeek(days: CalendarDay[], items: CalendarItem[], limit: number): CalendarWeekLayout {
	const hidden = days.map(() => 0);
	if (days.length === 0) return { days, placements: [], hidden, laneCount: 0 };

	const first = days[0].date;
	const last = days[days.length - 1].date;
	const within = items.filter((item) => item.end >= first && item.start <= last);
	const lanes: boolean[][] = days.map(() => []);
	const placements: CalendarPlacement[] = [];

	const floor = days.map(() => 0);

	const place = (item: CalendarItem, from: number, to: number): void => {
		let lane = 0;
		for (let col = from; col <= to; col++) lane = Math.max(lane, floor[col]);
		while (occupied(lanes, from, to, lane)) lane++;

		for (let col = from; col <= to; col++) lanes[col][lane] = true;
		placements.push({
			item,
			from,
			to,
			lane,
			clippedStart: item.start < days[from].date,
			clippedEnd: item.end > days[to].date,
		});
	};

	const placeGroup = (group: CalendarItem[]): void => {
		for (const item of group.filter(isMultiDay).sort(compareSpans)) {
			place(item, Math.max(0, dayDiff(first, item.start)), Math.min(days.length - 1, dayDiff(first, item.end)));
		}

		for (const item of group.filter((item) => !isMultiDay(item)).sort(compareSingles)) {
			const col = dayDiff(first, item.start);
			if (col < 0 || col >= days.length) continue;

			place(item, col, col);
		}
	};

	placeGroup(within.filter((item) => !item.done));
	for (let col = 0; col < days.length; col++) floor[col] = lanes[col].length;
	placeGroup(within.filter((item) => item.done));

	placements.sort((a, b) => a.lane - b.lane || a.from - b.from);

	const visible = Math.max(1, Math.floor(limit) || 1);
	let laneCount = 0;

	for (const placement of placements) {
		laneCount = Math.max(laneCount, placement.lane + 1);
		if (placement.lane < visible) continue;

		for (let col = placement.from; col <= placement.to; col++) hidden[col]++;
	}

	return { days, placements, hidden, laneCount };
}

export function bucketByWeek(weeks: CalendarDay[][], items: CalendarItem[]): CalendarItem[][] {
	const buckets: CalendarItem[][] = weeks.map(() => []);
	if (weeks.length === 0) return buckets;

	const first = weeks[0][0].date;
	const last = weeks.length - 1;

	for (const item of items) {
		const from = Math.max(0, Math.floor(dayDiff(first, item.start) / 7));
		const to = Math.min(last, Math.floor(dayDiff(first, item.end) / 7));

		for (let week = from; week <= to; week++) buckets[week].push(item);
	}

	return buckets;
}

export function dayDiff(from: Date, to: Date): number {
	return dayNumber(to) - dayNumber(from);
}

function dayNumber(date: Date): number {
	return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
}

function addDays(date: Date, count: number): Date {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate() + count);
}

function daysOf(from: Date, count: number, month: number | null, today: Date): CalendarDay[] {
	const todayNumber = dayNumber(today);
	const out: CalendarDay[] = [];

	for (let i = 0; i < count; i++) {
		const date = addDays(from, i);

		out.push({
			date,
			outside: month !== null && date.getMonth() !== month,
			weekend: isWeekend(date),
			today: dayNumber(date) === todayNumber,
		});
	}

	return out;
}

function isMultiDay(item: CalendarItem): boolean {
	return dayDiff(item.start, item.end) > 0;
}

function compareSpans(a: CalendarItem, b: CalendarItem): number {
	const start = a.start.getTime() - b.start.getTime();
	if (start !== 0) return start;

	const span = dayDiff(b.start, b.end) - dayDiff(a.start, a.end);
	if (span !== 0) return span;

	return compareLabels(a, b);
}

function compareSingles(a: CalendarItem, b: CalendarItem): number {
	if (a.kind !== b.kind) return a.kind === 'file' ? -1 : 1;

	return compareLabels(a, b);
}

function compareLabels(a: CalendarItem, b: CalendarItem): number {
	const byLabel = a.label.localeCompare(b.label);
	if (byLabel !== 0) return byLabel;

	return a.index - b.index;
}

function occupied(lanes: boolean[][], from: number, to: number, lane: number): boolean {
	for (let col = from; col <= to; col++) {
		if (lanes[col][lane]) return true;
	}

	return false;
}

function monthTitle(date: Date, locale: string): string {
	return format(locale, { year: 'numeric', month: 'long' }, date);
}

function weekTitle(from: Date, to: Date, locale: string): string {
	const options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'long', day: 'numeric' };

	try {
		const formatter = new Intl.DateTimeFormat(locale, options) as unknown as {
			formatRange?: (a: Date, b: Date) => string;
		};
		if (typeof formatter.formatRange === 'function') return formatter.formatRange(from, to);
	} catch {
		return `${format(locale, options, from)} – ${format(locale, options, to)}`;
	}

	return `${format(locale, options, from)} – ${format(locale, options, to)}`;
}

export function weekdayNames(weekStart: number, locale: string): string[] {
	const sunday = new Date(2026, 7, 2);
	const out: string[] = [];

	for (let i = 0; i < WEEK_DAYS; i++) {
		out.push(format(locale, { weekday: 'short' }, addDays(sunday, (weekStart + i) % WEEK_DAYS)));
	}

	return out;
}

function format(locale: string, options: Intl.DateTimeFormatOptions, date: Date): string {
	try {
		return new Intl.DateTimeFormat(locale, options).format(date);
	} catch {
		return new Intl.DateTimeFormat(undefined, options).format(date);
	}
}
