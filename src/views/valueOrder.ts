import { Modal, setIcon } from 'obsidian';
import type { App, BasesEntry, BasesPropertyId, BasesViewConfig } from 'obsidian';
import { OrderDrag } from './orderDrag';
import type { OrderSlot } from './orderDrag';
import { t } from '../shared/i18n';
import { readListItems, readEditableValue } from './cellEditor';

export const LIST_VALUE_ORDER_KEY = 'listValueOrder';

export function readValueOrder(
	config: BasesViewConfig | undefined,
	property: BasesPropertyId
): string[] {
	const stored = config?.get(LIST_VALUE_ORDER_KEY);
	if (!stored || typeof stored !== 'object') return [];

	const order = (stored as Record<string, unknown>)[property];
	if (!Array.isArray(order)) return [];

	return order.filter((item): item is string => typeof item === 'string');
}

export function saveValueOrder(
	config: BasesViewConfig,
	property: BasesPropertyId,
	order: string[] | null
): void {
	const stored = config.get(LIST_VALUE_ORDER_KEY);
	const record: Record<string, unknown> =
		stored && typeof stored === 'object' ? { ...(stored as Record<string, unknown>) } : {};

	if (order === null || order.length === 0) delete record[property];
	else record[property] = order;

	config.set(LIST_VALUE_ORDER_KEY, Object.keys(record).length > 0 ? record : null);
}

export function collectValues(
	entries: BasesEntry[],
	property: BasesPropertyId,
	saved: string[],
	read: (entry: BasesEntry) => string[] = (entry) => readListItems(entry, property, readEditableValue(entry, property))
): string[] {
	const seen = new Set<string>();

	for (const entry of entries) {
		for (const item of read(entry)) {
			seen.add(item);
		}
	}

	const ordered = saved.filter((value) => seen.has(value));
	const rest = Array.from(seen).filter((value) => ordered.indexOf(value) === -1);
	rest.sort((a, b) => a.localeCompare(b));

	return ordered.concat(rest);
}

const EMPTY_TEXT = 'No values yet. Values appear here once notes in this base use this property.';

export interface ValueOrderRequest {
	app: App;
	title: string;
	values: string[];
	onOrder(order: string[] | null): void;
}

export function openValueOrderModal(request: ValueOrderRequest): Modal {
	const modal = new ValueOrderModal(request);
	modal.open();

	return modal;
}

class ValueOrderModal extends Modal {
	private values: string[];
	private listEl: HTMLElement | null = null;
	private indicatorEl: HTMLElement | null = null;
	private drag: OrderDrag | null = null;

	constructor(private readonly request: ValueOrderRequest) {
		super(request.app);
		this.values = request.values.slice();
	}

	onOpen(): void {
		this.modalEl.addClass('bases-plus-modal');
		this.modalEl.addClass('bases-plus-value-order-modal');
		this.modalEl.setAttr('aria-label', this.request.title);

		const { contentEl } = this;
		contentEl.empty();

		const headerEl = contentEl.createDiv({ cls: 'bases-plus-modal-header' });
		headerEl.createDiv({ cls: 'bases-plus-modal-title', text: this.request.title });

		const actionsEl = headerEl.createDiv({ cls: 'bases-plus-modal-actions' });
		const resetEl = actionsEl.createEl('button', {
			cls: 'bases-plus-modal-action',
			attr: { type: 'button', 'aria-label': t('Reset order') },
		});
		setIcon(resetEl.createSpan({ cls: 'bases-plus-modal-action-icon' }), 'lucide-rotate-ccw');
		resetEl.createSpan({ text: t('Reset order') });
		resetEl.addEventListener('click', () => this.reset());

		this.listEl = contentEl.createDiv({ cls: 'bases-plus-value-order-list' });
		this.indicatorEl = this.listEl.createDiv({ cls: 'bases-plus-drop-indicator' });
		this.drag = new OrderDrag({
			containerEl: this.listEl,
			indicatorEl: this.indicatorEl,
			slots: () => this.slots(),
			commit: (ids) => this.commit(ids),
		});
		this.renderItems();
	}

	onClose(): void {
		this.drag?.cancel();
		this.contentEl.empty();
	}

	private reset(): void {
		this.values = this.values.slice().sort((a, b) => a.localeCompare(b));
		this.request.onOrder(null);
		this.renderItems();
	}

	private commit(ids: string[]): void {
		this.values = ids;
		this.request.onOrder(ids.slice());
		this.renderItems();
	}

	private slots(): OrderSlot[] {
		const listEl = this.listEl;
		if (!listEl) return [];

		return listEl.children
			? Array.from(listEl.children)
					.filter((el): el is HTMLElement => (el as HTMLElement).hasClass?.('bases-plus-value-order-item'))
					.map((el) => ({ el, id: el.getAttr('data-value') ?? '' }))
			: [];
	}

	private renderItems(): void {
		const listEl = this.listEl;
		const indicatorEl = this.indicatorEl;
		if (!listEl || !indicatorEl) return;

		listEl.empty();
		listEl.appendChild(indicatorEl);
		listEl.toggleClass('is-single', this.values.length === 1);

		if (this.values.length === 0) {
			listEl.createDiv({ cls: 'bases-plus-value-order-empty', text: t(EMPTY_TEXT) });
			return;
		}

		for (const value of this.values) {
			const itemEl = listEl.createDiv({ cls: 'bases-plus-value-order-item' });
			itemEl.setAttr('data-value', value);
			itemEl.createDiv({ cls: 'bases-plus-value-order-label', text: value });

			const handleEl = itemEl.createDiv({ cls: 'bases-plus-order-handle' });
			setIcon(handleEl, 'lucide-grip-vertical');
			handleEl.setAttr('role', 'button');
			handleEl.setAttr('tabindex', '0');
			handleEl.setAttr('aria-label', t('Reorder value'));

			handleEl.addEventListener('pointerdown', (evt) => this.drag?.start(value, handleEl, evt));
			handleEl.addEventListener('pointermove', (evt) => this.drag?.move(evt));
			handleEl.addEventListener('pointerup', (evt) => this.drag?.end(evt));
			handleEl.addEventListener('pointercancel', () => this.drag?.cancel());
			handleEl.addEventListener('keydown', (evt) => {
				const delta = evt.key === 'ArrowUp' ? -1 : evt.key === 'ArrowDown' ? 1 : 0;
				if (delta === 0) return;

				evt.preventDefault();
				this.drag?.nudge(value, delta);
			});
		}
	}
}
