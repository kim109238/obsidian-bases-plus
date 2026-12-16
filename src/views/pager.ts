import { setIcon } from 'obsidian';
import type { PagerState } from './rowPlan';
import { t } from '../shared/i18n';

export interface PagerHandle {
	el: HTMLElement;
	update(state: PagerState | null): void;
}

export interface PagerOptions {
	register(el: HTMLElement, type: 'click' | 'keydown', handler: (evt: Event) => void): void;
	onGo(page: number): void;
}

export function createPager(parentEl: HTMLElement, options: PagerOptions, cls: string): PagerHandle {
	const el = parentEl.createDiv({ cls });
	let state: PagerState = { page: 1, pageCount: 1 };
	let editing = false;

	const prevEl = createButton(el, 'lucide-chevron-left', t('Previous page'));
	const pageEl = el.createDiv({ cls: 'bases-plus-pager-page' });
	const nextEl = createButton(el, 'lucide-chevron-right', t('Next page'));

	pageEl.setAttr('role', 'button');
	pageEl.setAttr('tabindex', '0');

	const go = (page: number): void => {
		const next = Math.min(Math.max(1, Math.floor(page) || 1), state.pageCount);
		if (next !== state.page) options.onGo(next);
	};

	options.register(prevEl, 'click', () => go(state.page - 1));
	options.register(nextEl, 'click', () => go(state.page + 1));
	options.register(pageEl, 'click', () => beginEdit());
	options.register(pageEl, 'keydown', (evt) => {
		const key = (evt as KeyboardEvent).key;
		if (key !== 'Enter' && key !== ' ') return;

		evt.preventDefault();
		beginEdit();
	});

	function beginEdit(): void {
		if (editing) return;

		editing = true;
		pageEl.empty();

		const inputEl = pageEl.createEl('input', {
			cls: 'bases-plus-pager-input',
			attr: { type: 'text', inputmode: 'numeric', 'aria-label': t('Page number') },
		});
		inputEl.value = String(state.page);
		inputEl.focus();
		inputEl.select();

		let settled = false;
		const finish = (commit: boolean): void => {
			if (settled) return;

			settled = true;
			editing = false;
			const typed = Number(inputEl.value.trim());
			render();
			if (commit && Number.isFinite(typed)) go(typed);
		};

		inputEl.addEventListener('keydown', (evt) => {
			if (evt.isComposing === true) return;

			if (evt.key === 'Enter') {
				evt.preventDefault();
				finish(true);
			} else if (evt.key === 'Escape') {
				evt.preventDefault();
				finish(false);
			}
		});
		inputEl.addEventListener('blur', () => finish(true));
		inputEl.addEventListener('click', (evt) => evt.stopPropagation());
	}

	function render(): void {
		pageEl.setText(`${state.page} / ${state.pageCount}`);
		pageEl.setAttr('aria-label', t('Page {{page}} of {{count}}', { page: state.page, count: state.pageCount }));
		setDisabled(prevEl, state.page <= 1);
		setDisabled(nextEl, state.page >= state.pageCount);
	}

	render();

	return {
		el,
		update(next) {
			if (!next) {
				el.hide();
				return;
			}

			el.show();
			state = next;
			if (!editing) render();
		},
	};
}

function createButton(parentEl: HTMLElement, icon: string, label: string): HTMLElement {
	const el = parentEl.createEl('button', {
		cls: 'bases-plus-pager-button',
		attr: { type: 'button', 'aria-label': label },
	});
	setIcon(el, icon);

	return el;
}

function setDisabled(el: HTMLElement, disabled: boolean): void {
	(el as HTMLButtonElement).disabled = disabled;
}
