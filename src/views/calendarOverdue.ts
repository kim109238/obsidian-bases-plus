import { Modal } from 'obsidian';
import type { App } from 'obsidian';
import { CARD_GLYPHS } from '../shared/cardBody';
import { t } from '../shared/i18n';
import type { CalendarTask } from './calendarTasks';
import { dayDiff } from './calendarGrid';

export function overdueTasks(tasks: Iterable<CalendarTask>, today: Date): CalendarTask[] {
	const out: CalendarTask[] = [];

	for (const task of tasks) {
		if (isOverdue(task, today)) out.push(task);
	}

	return out.sort(
		(a, b) => (a.due as Date).getTime() - (b.due as Date).getTime() || a.path.localeCompare(b.path) || a.line - b.line
	);
}

export function countOverdue(taskMap: Map<string, CalendarTask[]>, today: Date): number {
	let count = 0;

	taskMap.forEach((tasks) => {
		for (const task of tasks) {
			if (isOverdue(task, today)) count++;
		}
	});

	return count;
}

function isOverdue(task: CalendarTask, today: Date): boolean {
	return task.status === 'todo' && task.due !== null && dayDiff(task.due, today) > 0;
}

export interface OverdueListRequest {
	app: App;
	locale: string;
	tasks: CalendarTask[];
	noteName(task: CalendarTask): string;
	onOpen(task: CalendarTask): void;
}

export function openOverdueList(request: OverdueListRequest): Modal {
	const modal = new OverdueListModal(request);
	modal.open();

	return modal;
}

class OverdueListModal extends Modal {
	constructor(private readonly request: OverdueListRequest) {
		super(request.app);
	}

	onOpen(): void {
		this.modalEl.addClass('bases-plus-modal');
		this.modalEl.addClass('bases-plus-overdue-modal');

		const { contentEl } = this;
		contentEl.empty();

		const headerEl = contentEl.createDiv({ cls: 'bases-plus-modal-header' });
		headerEl.createDiv({
			cls: 'bases-plus-modal-title',
			text: t('Overdue tasks ({{count}})', { count: this.request.tasks.length }),
		});

		const listEl = contentEl.createDiv({ cls: 'bases-plus-overdue-list' });

		if (this.request.tasks.length === 0) {
			listEl.createDiv({ cls: 'bases-plus-overdue-empty', text: t('No overdue tasks.') });
			return;
		}

		for (const task of this.request.tasks) {
			const rowEl = listEl.createEl('button', { cls: 'bases-plus-overdue-item', attr: { type: 'button' } });
			rowEl.createSpan({ cls: 'bases-plus-overdue-check', text: CARD_GLYPHS.todo });

			const bodyEl = rowEl.createDiv({ cls: 'bases-plus-overdue-body' });
			bodyEl.createDiv({ cls: 'bases-plus-overdue-text', text: task.text });

			const metaEl = bodyEl.createDiv({ cls: 'bases-plus-overdue-meta' });
			metaEl.createSpan({ cls: 'bases-plus-overdue-note', text: this.request.noteName(task) });
			metaEl.createSpan({ cls: 'bases-plus-overdue-due', text: formatDue(this.request.locale, task.due as Date) });

			rowEl.addEventListener('click', () => {
				this.close();
				this.request.onOpen(task);
			});
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

function formatDue(locale: string, date: Date): string {
	const options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' };

	try {
		return new Intl.DateTimeFormat(locale, options).format(date);
	} catch {
		return new Intl.DateTimeFormat(undefined, options).format(date);
	}
}
