import { setTooltip } from 'obsidian';
import { t } from '../shared/i18n';

export function createNoticeEl(parentEl: HTMLElement): HTMLElement {
	const el = parentEl.createDiv({ cls: 'bases-plus-notice' });
	el.hide();

	return el;
}

export function syncNoticeEl(el: HTMLElement, notice: string | null): void {
	if (notice === null) {
		el.hide();
		el.setText('');
		return;
	}

	el.show();
	el.setText(t(notice));
}

export function createErrorEl(parentEl: HTMLElement): HTMLElement {
	const el = parentEl.createDiv({ cls: 'bases-plus-error' });
	el.hide();

	return el;
}

export function showViewError(el: HTMLElement): void {
	el.show();
	el.setText(t('Bases Plus could not render this view. Open the developer console for the reason.'));
}

export function syncGroupAddEl(addEl: HTMLElement, disabledReason: string | null): void {
	const enabled = disabledReason === null;

	addEl.toggleClass('is-disabled', !enabled);
	addEl.setAttr('aria-disabled', enabled ? 'false' : 'true');
	addEl.setAttr('tabindex', enabled ? '0' : '-1');
	setTooltip(addEl, disabledReason ?? t('New item'), { delay: 1 });
}
