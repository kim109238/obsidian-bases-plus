import type { BasesPropertyId, BasesViewConfig } from 'obsidian';

export const COLUMN_SIZE_KEY = 'columnSize';

export const MIN_COLUMN_WIDTH = 40;

export function readColumnWidths(config: BasesViewConfig | undefined): Map<BasesPropertyId, number> {
	const widths = new Map<BasesPropertyId, number>();
	if (!config) return widths;

	const stored = config.get(COLUMN_SIZE_KEY);

	if (!stored || typeof stored !== 'object') return widths;

	const record = stored as Record<string, unknown>;

	for (const property of Object.keys(record)) {
		const width = record[property];
		if (typeof width === 'number' && width >= MIN_COLUMN_WIDTH) {
			widths.set(property as BasesPropertyId, Math.round(width));
		}
	}

	return widths;
}

export function saveColumnWidths(
	config: BasesViewConfig,
	widths: Map<BasesPropertyId, number>
): void {
	if (widths.size === 0) {
		config.set(COLUMN_SIZE_KEY, null);
		return;
	}

	const stored: Record<string, number> = {};
	widths.forEach((width, property) => {
		stored[property] = width;
	});

	config.set(COLUMN_SIZE_KEY, stored);
}
