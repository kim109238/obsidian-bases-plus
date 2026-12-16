export function placeAfter(parent: HTMLElement, el: HTMLElement, prev: Node | null): void {
	const next = prev ? prev.nextSibling : parent.firstChild;

	if (next !== el) parent.insertBefore(el, next);
}
