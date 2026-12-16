import { Modal } from 'obsidian';
import type { App } from 'obsidian';
import { CARD_GLYPHS } from '../shared/cardBody';
import { t } from '../shared/i18n';
import type { CalendarTask } from './calendarTasks';
import { dayDiff } from './calendarGrid';

/**
 * 지난 미완료 태스크 목록(1.2 요구 30). 달력 머리의 점 버튼이 연다.
 *
 * 목록 조건은 볼트의 Live 일정 쿼리 "지난 완료 되지 않은 일정" 과 같다 — **기한(📅)이 오늘보다 앞이고 완료되지 않은 태스크**.
 * 취소한 일은 완료되지 않았지만 끝난 일이라 넣지 않는다(달력이 완료와 같은 줄로 긋는 것과 같은 판단).
 *
 * 보는 기간과 무관하게 base 결과의 모든 노트에서 모은 태스크를 본다 — 지난 일은 대개 지금 보는 달 밖에 있다.
 * 누르면 그 태스크가 든 노트를 뷰의 열기 방식으로 연다. 완료 체크는 하지 않는다(본문 줄 쓰기는 판정 전이다).
 *
 * `Menu` 가 아니라 `Modal` 인 이유 — 지난 일은 수십 개가 될 수 있어 스크롤되는 목록이 필요하고, 줄마다 노트 이름과
 * 기한을 함께 보여야 한다. 껍데기는 년·월 선택 창과 같은 `.bases-plus-modal` 이다.
 */
export function overdueTasks(tasks: Iterable<CalendarTask>, today: Date): CalendarTask[] {
	const out: CalendarTask[] = [];

	for (const task of tasks) {
		if (isOverdue(task, today)) out.push(task);
	}

	// 오래 밀린 것이 위 — 같은 날이면 노트·줄 차례로 흔들리지 않게 둔다.
	return out.sort(
		(a, b) => (a.due as Date).getTime() - (b.due as Date).getTime() || a.path.localeCompare(b.path) || a.line - b.line
	);
}

/**
 * 지난 미완료가 몇 개인가 — 머리의 점은 그릴 때마다 이것만 묻는다. 목록을 만들어 정렬하면 태스크 수만큼 매번 일이 늘어
 * 큰 볼트에서 다시 그리기가 20% 남짓 느려졌다(1.2 요구 25 실측). 목록은 버튼을 누를 때만 만든다.
 */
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
	/** 태스크가 든 노트의 이름. 노트를 못 찾으면 경로에서 떼어 낸다. */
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

			// 고르는 순간 닫고 연다 — 노트를 모달로 여는 방식이면 이 창 위에 또 창이 서지 않게 먼저 닫는다.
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

/** 기한 표기는 화면 언어를 따른다 — 기간 이름·축과 같은 규칙이다(확정 D3-B). */
function formatDue(locale: string, date: Date): string {
	const options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' };

	try {
		return new Intl.DateTimeFormat(locale, options).format(date);
	} catch {
		return new Intl.DateTimeFormat(undefined, options).format(date);
	}
}
