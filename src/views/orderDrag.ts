export interface OrderSlot {
	el: HTMLElement;
	id: string;
	endEl?: HTMLElement;
}

export interface OrderDragHost {
	containerEl: HTMLElement;
	indicatorEl: HTMLElement;
	captureEl?: HTMLElement;
	axis?: 'x' | 'y';
	slots(id: string): OrderSlot[];
	commit(ids: string[]): void;
	allowSingle?: () => boolean;
}

const EDGE = 24;
const EDGE_STEP = 12;

interface Gesture {
	id: string;
	pointerId: number;
	handleEl: HTMLElement;
	slots: OrderSlot[];
	target: number;
	detachKeys: () => void;
}

export class OrderDrag {
	private gesture: Gesture | null = null;

	constructor(private readonly host: OrderDragHost) {}

	get active(): boolean {
		return this.gesture !== null;
	}

	start(id: string, handleEl: HTMLElement, evt: PointerEvent): void {
		if (!isPrimaryPress(evt) || this.gesture) return;

		const slots = this.host.slots(id);
		const from = slots.findIndex((slot) => slot.id === id);
		if (from === -1) return;
		if (slots.length < 2 && !this.host.allowSingle?.()) return;

		evt.preventDefault();
		evt.stopPropagation();

		this.gesture = {
			id,
			pointerId: evt.pointerId,
			handleEl,
			slots,
			target: from,
			detachKeys: this.watchEscape(handleEl),
		};

		handleEl.addClass('is-active');
		slots[from].el.addClass('is-being-dragged');
		capturePointer(this.host.captureEl ?? handleEl, evt.pointerId);
		this.moveIndicator(from);
	}

	refresh(): void {
		const gesture = this.gesture;
		if (!gesture) return;

		const slots = this.host.slots(gesture.id);
		if (slots.findIndex((slot) => slot.id === gesture.id) === -1) {
			this.finish();
			return;
		}

		gesture.slots.forEach((slot) => slot.el.removeClass('is-being-dragged'));
		gesture.slots = slots;
		gesture.target = Math.min(gesture.target, slots.length);
		slots.forEach((slot) => slot.el.toggleClass('is-being-dragged', slot.id === gesture.id));
		this.moveIndicator(gesture.target);
	}

	move(evt: PointerEvent): void {
		const gesture = this.gesture;
		if (!gesture || gesture.pointerId !== evt.pointerId) return;

		evt.preventDefault();

		const axis = this.host.axis ?? 'y';
		const at = axis === 'x' ? evt.clientX : evt.clientY;
		this.autoScroll(at, axis);

		const target = boundaryAt(gesture.slots, at, axis);
		if (target === gesture.target) return;

		gesture.target = target;
		this.moveIndicator(target);
	}

	end(evt: PointerEvent): void {
		const gesture = this.gesture;
		if (!gesture || gesture.pointerId !== evt.pointerId) return;

		const ids = reorder(gesture.slots, gesture.id, gesture.target);
		this.finish();

		if (ids) this.host.commit(ids);
	}

	cancel(): void {
		if (this.gesture) this.finish();
	}

	nudge(id: string, delta: number): boolean {
		const slots = this.host.slots(id);
		const from = slots.findIndex((slot) => slot.id === id);
		const to = from + delta;
		if (from === -1 || to < 0 || to >= slots.length) return false;

		const ids = slots.map((slot) => slot.id);
		ids.splice(from, 1);
		ids.splice(to, 0, id);
		this.host.commit(ids);

		return true;
	}

	private finish(): void {
		const gesture = this.gesture;
		if (!gesture) return;

		this.gesture = null;
		gesture.detachKeys();
		gesture.handleEl.removeClass('is-active');
		releasePointer(this.host.captureEl ?? gesture.handleEl, gesture.pointerId);
		gesture.slots.forEach((slot) => slot.el.removeClass('is-being-dragged'));
		this.host.indicatorEl.removeClass('is-active');
	}

	private moveIndicator(target: number): void {
		const { containerEl, indicatorEl } = this.host;
		const axis = this.host.axis ?? 'y';
		const at = boundaryOffset(containerEl, this.gesture?.slots ?? [], target, axis);
		if (at === null) return;

		indicatorEl.addClass('is-active');
		indicatorEl.setCssStyles(axis === 'x' ? { left: `${at}px` } : { top: `${at}px` });
	}

	private watchEscape(handleEl: HTMLElement): () => void {
		const doc = handleEl.ownerDocument as EscapeKeyHost | undefined;
		if (!doc || typeof doc.addEventListener !== 'function') return () => {};

		const onKey = (evt: KeyboardEvent): void => {
			if (evt.key !== 'Escape') return;

			evt.preventDefault();
			this.cancel();
		};

		doc.addEventListener('keydown', onKey, true);

		return () => {
			if (typeof doc.removeEventListener === 'function') doc.removeEventListener('keydown', onKey, true);
		};
	}

	private autoScroll(at: number, axis: 'x' | 'y'): void {
		const scroller = scrollParent(this.host.containerEl, axis);
		if (!scroller) return;

		const box = rectOf(scroller);
		if (!box) return;

		if (axis === 'x') {
			if (at < box.left + EDGE) scroller.scrollLeft -= EDGE_STEP;
			else if (at > box.right - EDGE) scroller.scrollLeft += EDGE_STEP;
			return;
		}

		if (at < box.top + EDGE) scroller.scrollTop -= EDGE_STEP;
		else if (at > box.bottom - EDGE) scroller.scrollTop += EDGE_STEP;
	}
}

function isPrimaryPress(evt: PointerEvent): boolean {
	return evt.button === 0 || (evt.button === -1 && (evt.buttons & 1) === 1);
}

function boundaryAt(slots: OrderSlot[], at: number, axis: 'x' | 'y'): number {
	for (let i = 0; i < slots.length; i++) {
		const span = spanOf(slots[i], axis);
		if (!span) continue;

		if (at < (span.start + span.end) / 2) return i;
	}

	return slots.length;
}

function spanOf(slot: OrderSlot, axis: 'x' | 'y'): Span | null {
	const head = rectOf(slot.el);
	if (!head) return null;

	const tail = slot.endEl ? rectOf(slot.endEl) : null;

	if (axis === 'x') {
		const end = tail && tail.right > head.right ? tail.right : head.right;

		return { start: head.left, end };
	}

	const end = tail && tail.bottom > head.bottom ? tail.bottom : head.bottom;

	return { start: head.top, end };
}

function boundaryOffset(
	containerEl: HTMLElement,
	slots: OrderSlot[],
	target: number,
	axis: 'x' | 'y'
): number | null {
	const origin = rectOf(containerEl);
	if (!origin || slots.length === 0) return null;

	const at = Math.min(target, slots.length - 1);
	const span = spanOf(slots[at], axis);
	if (!span) return null;

	const scrolled = (containerEl as { scrollTop?: unknown; scrollLeft?: unknown })[
		axis === 'x' ? 'scrollLeft' : 'scrollTop'
	];
	const offset = typeof scrolled === 'number' ? scrolled : 0;
	const originAt = axis === 'x' ? origin.left : origin.top;

	return Math.round((target >= slots.length ? span.end : span.start) - originAt) + offset;
}

function reorder(slots: OrderSlot[], id: string, target: number): string[] | null {
	const ids = slots.map((slot) => slot.id);
	const from = ids.indexOf(id);
	if (from === -1) return null;

	const to = target > from ? target - 1 : target;
	if (to === from) return null;

	ids.splice(from, 1);
	ids.splice(to, 0, id);

	return ids;
}

interface Box {
	top: number;
	bottom: number;
	height: number;
	left: number;
	right: number;
}

interface Span {
	start: number;
	end: number;
}

function rectOf(el: HTMLElement | undefined): Box | null {
	const measurable = el as { getBoundingClientRect?: () => Box } | undefined;
	if (typeof measurable?.getBoundingClientRect !== 'function') return null;

	const box = measurable.getBoundingClientRect();

	return typeof box?.top === 'number' ? box : null;
}

type EscapeKeyHost = {
	addEventListener?: (type: 'keydown', listener: (evt: KeyboardEvent) => void, capture: boolean) => void;
	removeEventListener?: (type: 'keydown', listener: (evt: KeyboardEvent) => void, capture: boolean) => void;
};

function scrollParent(el: HTMLElement, axis: 'x' | 'y'): HTMLElement | null {
	type Scrollable = HTMLElement & {
		scrollHeight?: number;
		clientHeight?: number;
		scrollWidth?: number;
		clientWidth?: number;
	};
	let current = el as Scrollable | null;

	while (current) {
		const size = axis === 'x' ? current.scrollWidth : current.scrollHeight;
		const view = axis === 'x' ? current.clientWidth : current.clientHeight;

		if (typeof size === 'number' && typeof view === 'number' && size > view) return current;

		current = current.parentElement;
	}

	return null;
}

function capturePointer(el: HTMLElement, pointerId: number): void {
	const target = el as { setPointerCapture?(id: number): void };
	if (typeof target.setPointerCapture === 'function') target.setPointerCapture(pointerId);
}

function releasePointer(el: HTMLElement, pointerId: number): void {
	const target = el as { releasePointerCapture?(id: number): void };
	if (typeof target.releasePointerCapture === 'function') target.releasePointerCapture(pointerId);
}
