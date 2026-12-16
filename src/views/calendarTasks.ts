import type { App, CachedMetadata, Events, EventRef, TFile } from 'obsidian';
import type { TaskStatus } from './calendarGrid';
import { parseDateText } from './dateText';

export interface CalendarTask {
	path: string;
	line: number;
	status: TaskStatus;
	text: string;
	date: Date;
	start: Date;
	due: Date | null;
}

const TASKS_CACHE_EVENT = 'obsidian-tasks-plugin:cache-update';
const TASKS_REQUEST_EVENT = 'obsidian-tasks-plugin:request-cache-update';

const TASKS_PROBE_TIMEOUT = 200;

interface CachedFileTasks {
	mtime: number;
	tasks: CalendarTask[];
}

export class CalendarTaskSource {
	private snapshot: Map<string, CalendarTask[]> | null = null;
	private probed = false;
	private probing: Promise<void> | null = null;
	private readonly parsed = new Map<string, CachedFileTasks>();
	private ref: EventRef | null = null;

	constructor(
		private readonly app: App,
		private readonly onUpdate: () => void
	) {}

	unload(): void {
		if (!this.ref) return;

		(this.app.workspace as unknown as Events).offref(this.ref);
		this.ref = null;
	}

	async collect(files: TFile[]): Promise<Map<string, CalendarTask[]>> {
		await this.probe();

		const out = new Map<string, CalendarTask[]>();

		for (const file of files) {
			const tasks = this.snapshot
				? this.snapshot.get(file.path) ?? []
				: await this.parse(file);

			if (tasks.length > 0) out.set(file.path, tasks);
		}

		return out;
	}

	private probe(): Promise<void> {
		if (this.probed) return Promise.resolve();
		if (this.probing) return this.probing;

		const events = this.app.workspace as unknown as Events;

		this.probing = new Promise<void>((resolve) => {
			let settled = false;
			const finish = (): void => {
				if (settled) return;

				settled = true;
				this.probed = true;
				this.probing = null;
				resolve();
			};

			const timer = window.setTimeout(finish, TASKS_PROBE_TIMEOUT);

			try {
				this.ref = events.on(TASKS_CACHE_EVENT, (payload: unknown) => {
					this.snapshot = groupTasks(payload);
					if (settled) this.onUpdate();
				});

				events.trigger(TASKS_REQUEST_EVENT, (payload: unknown) => {
					this.snapshot = groupTasks(payload);
					window.clearTimeout(timer);
					finish();
				});
			} catch (error) {
				console.error('Bases Plus: asking the Tasks plugin for its cache failed.', error);
				window.clearTimeout(timer);
				finish();
			}
		});

		return this.probing;
	}

	private async parse(file: TFile): Promise<CalendarTask[]> {
		const cache = this.app.metadataCache.getFileCache(file);
		const lines = taskLines(cache);
		if (lines.length === 0) {
			this.parsed.delete(file.path);
			return [];
		}

		const mtime = mtimeOf(file);
		const cached = this.parsed.get(file.path);
		if (cached && cached.mtime === mtime) return cached.tasks;

		let text = '';
		try {
			text = await this.app.vault.cachedRead(file);
		} catch (error) {
			console.error('Bases Plus: reading a note for its tasks failed.', error);
			return [];
		}

		const rows = text.split('\n');
		const tasks: CalendarTask[] = [];

		for (const line of lines) {
			const parsed = parseTaskLine(rows[line] ?? '');
			if (!parsed || !parsed.date) continue;

			tasks.push({
				path: file.path,
				line: line + 1,
				status: parsed.status,
				text: parsed.text,
				date: parsed.date,
				start: parsed.start ?? parsed.date,
				due: parsed.due,
			});
		}

		this.parsed.set(file.path, { mtime, tasks });

		return tasks;
	}
}

export function parseTaskLine(
	line: string
): { status: TaskStatus; text: string; date: Date | null; start: Date | null; due: Date | null } | null {
	const match = /^\s*(?:[-*+]|\d+[.)])\s+\[(.)\]\s*(.*)$/.exec(line);
	if (!match) return null;

	const body = match[2];
	const status = taskStatusOf(match[1]);
	const due = emojiDate(body, '📅');
	const span = taskSpanFor(status, {
		start: emojiDate(body, '🛫'),
		due,
		done: emojiDate(body, '✅'),
		cancelled: emojiDate(body, '❌'),
	});

	return {
		status,
		text: cleanTaskText(body),
		date: span ? span.end : null,
		start: span ? span.start : null,
		due,
	};
}

export function taskDateFor(
	status: TaskStatus,
	dates: { due: Date | null; done: Date | null; cancelled: Date | null }
): Date | null {
	if (status === 'done') return dates.done ?? dates.due;
	if (status === 'cancelled') return dates.cancelled ?? dates.due;

	return dates.due;
}

export function taskSpanFor(
	status: TaskStatus,
	dates: { start: Date | null; due: Date | null; done: Date | null; cancelled: Date | null }
): { start: Date; end: Date } | null {
	const cell = taskDateFor(status, dates);
	if (!cell) return null;

	if (status === 'todo' && dates.start && dates.due && dates.start.getTime() < dates.due.getTime()) {
		return { start: dates.start, end: dates.due };
	}

	return { start: cell, end: cell };
}

export function taskStatusOf(symbol: string): TaskStatus {
	if (symbol === 'x' || symbol === 'X') return 'done';
	if (symbol === '-') return 'cancelled';

	return 'todo';
}

function emojiDate(text: string, mark: string): Date | null {
	const match = new RegExp(`${mark}\\s*(\\d{4}-\\d{2}-\\d{2})`, 'u').exec(text);

	return match ? parseDateText(match[1]) : null;
}

function cleanTaskText(text: string): string {
	return text
		.replace(/[📅🛫➕⏳✅❌🔁🆔⛔]\s*\S*/gu, ' ')
		.replace(/[🔺⏫🔼🔽⏬]/gu, ' ')
		.replace(/\s*\^[A-Za-z0-9-]+\s*$/, '')
		.replace(/\s+/g, ' ')
		.trim();
}

function taskLines(cache: CachedMetadata | null): number[] {
	const items = cache?.listItems ?? [];
	const out: number[] = [];

	for (const item of items) {
		if (typeof item.task === 'string') out.push(item.position.start.line);
	}

	return out;
}

function mtimeOf(file: TFile): number {
	const stat = (file as unknown as { stat?: { mtime?: unknown } }).stat;

	return typeof stat?.mtime === 'number' ? stat.mtime : 0;
}

function groupTasks(payload: unknown): Map<string, CalendarTask[]> {
	const list = (payload as { tasks?: unknown } | null)?.tasks;
	const out = new Map<string, CalendarTask[]>();
	if (!Array.isArray(list)) return out;

	for (const raw of list) {
		const task = readPluginTask(raw);
		if (!task) continue;

		const bucket = out.get(task.path);
		if (bucket) bucket.push(task);
		else out.set(task.path, [task]);
	}

	return out;
}

function readPluginTask(raw: unknown): CalendarTask | null {
	const task = raw as {
		startDate?: unknown;
		dueDate?: unknown;
		doneDate?: unknown;
		cancelledDate?: unknown;
		description?: unknown;
		status?: { symbol?: unknown; type?: unknown };
		taskLocation?: { path?: unknown; lineNumber?: unknown; _path?: unknown };
		path?: unknown;
		lineNumber?: unknown;
	} | null;
	if (!task) return null;

	const status = pluginStatusOf(task.status);
	const due = readMomentDate(task.dueDate);
	const span = taskSpanFor(status, {
		start: readMomentDate(task.startDate),
		due,
		done: readMomentDate(task.doneDate),
		cancelled: readMomentDate(task.cancelledDate),
	});
	const path = firstString(task.taskLocation?.path, task.taskLocation?._path, task.path);
	if (!span || !path) return null;

	return {
		path,
		line: typeof task.lineNumber === 'number' ? task.lineNumber : numberOr(task.taskLocation?.lineNumber, 0),
		status,
		text: typeof task.description === 'string' ? task.description : '',
		date: span.end,
		start: span.start,
		due,
	};
}

function pluginStatusOf(status: { symbol?: unknown; type?: unknown } | undefined): TaskStatus {
	if (typeof status?.symbol === 'string' && status.symbol !== '') return taskStatusOf(status.symbol);

	const type = typeof status?.type === 'string' ? status.type.toUpperCase() : '';
	if (type === 'DONE') return 'done';
	if (type === 'CANCELLED') return 'cancelled';

	return 'todo';
}

function readMomentDate(value: unknown): Date | null {
	const candidate = value as { toDate?: () => Date; format?: (pattern: string) => string } | null;
	if (!candidate) return null;

	try {
		if (typeof candidate.format === 'function') return parseDateText(candidate.format('YYYY-MM-DD'));
		if (typeof candidate.toDate === 'function') {
			const date = candidate.toDate();

			return date instanceof Date && !Number.isNaN(date.getTime())
				? new Date(date.getFullYear(), date.getMonth(), date.getDate())
				: null;
		}
	} catch {
		return null;
	}

	return typeof value === 'string' ? parseDateText(value) : null;
}

function firstString(...values: unknown[]): string | null {
	for (const value of values) {
		if (typeof value === 'string' && value !== '') return value;
	}

	return null;
}

function numberOr(value: unknown, fallback: number): number {
	return typeof value === 'number' ? value : fallback;
}
