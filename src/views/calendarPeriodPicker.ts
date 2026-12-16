import { Modal, setIcon } from 'obsidian';
import type { App } from 'obsidian';
import { t } from '../shared/i18n';

export interface PeriodPickerRequest {
	app: App;
	locale: string;
	current: Date;
	onChoose(date: Date): void;
}

export function openPeriodPicker(request: PeriodPickerRequest): Modal {
	const modal = new PeriodPickerModal(request);
	modal.open();

	return modal;
}

class PeriodPickerModal extends Modal {
	private year: number;
	private yearEl: HTMLElement | null = null;
	private monthsEl: HTMLElement | null = null;

	constructor(private readonly request: PeriodPickerRequest) {
		super(request.app);
		this.year = request.current.getFullYear();
	}

	onOpen(): void {
		this.modalEl.addClass('bases-plus-modal');
		this.modalEl.addClass('bases-plus-period-modal');

		const { contentEl } = this;
		contentEl.empty();

		const headerEl = contentEl.createDiv({ cls: 'bases-plus-modal-header' });
		const navEl = headerEl.createDiv({ cls: 'bases-plus-period-nav' });

		this.createStep(navEl, 'lucide-chevron-left', t('Previous year'), -1);
		this.yearEl = navEl.createDiv({ cls: 'bases-plus-modal-title bases-plus-period-year' });
		this.createStep(navEl, 'lucide-chevron-right', t('Next year'), 1);

		this.monthsEl = contentEl.createDiv({ cls: 'bases-plus-period-months' });
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private createStep(parentEl: HTMLElement, icon: string, label: string, step: number): void {
		const el = parentEl.createEl('button', {
			cls: 'bases-plus-pager-button',
			attr: { type: 'button', 'aria-label': label },
		});
		setIcon(el, icon);
		el.addEventListener('click', () => {
			this.year += step;
			this.render();
		});
	}

	private render(): void {
		const monthsEl = this.monthsEl;
		if (!this.yearEl || !monthsEl) return;

		this.yearEl.setText(format(this.request.locale, { year: 'numeric' }, new Date(this.year, 0, 1)));
		monthsEl.empty();

		for (let month = 0; month < 12; month++) {
			const date = new Date(this.year, month, 1);
			const el = monthsEl.createEl('button', {
				cls: 'bases-plus-period-month',
				text: format(this.request.locale, { month: 'short' }, date),
				attr: { type: 'button' },
			});

			el.toggleClass(
				'is-current',
				month === this.request.current.getMonth() && this.year === this.request.current.getFullYear()
			);
			el.addEventListener('click', () => {
				this.request.onChoose(date);
				this.close();
			});
		}
	}
}

function format(locale: string, options: Intl.DateTimeFormatOptions, date: Date): string {
	try {
		return new Intl.DateTimeFormat(locale, options).format(date);
	} catch {
		return new Intl.DateTimeFormat(undefined, options).format(date);
	}
}
