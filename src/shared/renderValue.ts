import type { App, BasesEntry, BasesPropertyId, Value } from 'obsidian';

export function renderValue(
	app: App,
	entry: BasesEntry,
	propertyId: BasesPropertyId,
	el: HTMLElement
): string | null {
	const value = entry.getValue(propertyId);
	if (!value) return null;

	value.renderTo(el, app.renderContext);
	return valueTypeName(value);
}

export function valueTypeOf(entry: BasesEntry, propertyId: BasesPropertyId): string | null {
	const value = entry.getValue(propertyId);

	return value ? valueTypeName(value) : null;
}

function valueTypeName(value: Value): string | null {
	const constructor = value.constructor as unknown as { type?: unknown };

	return typeof constructor.type === 'string' ? constructor.type.toLowerCase() : null;
}
