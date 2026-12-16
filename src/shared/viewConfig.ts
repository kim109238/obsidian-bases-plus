import type { BasesOptionGroup, BasesOptions, BasesPropertyId, BasesViewConfig } from 'obsidian';
import { t } from './i18n';

export const OPTION_GROUPS = {
	display: 'Display',
	items: 'Items',
	editing: 'Editing',
	order: 'Order',
	yAxis: 'Y axis',
	tasks: 'Tasks',
	links: 'Links',
	inProgress: 'In progress',
} as const;

export function optionGroup(name: (typeof OPTION_GROUPS)[keyof typeof OPTION_GROUPS], items: BasesOptions[]): BasesOptionGroup<BasesOptions> {
	return { type: 'group', displayName: t(name), items };
}

export function readConfigProperty(config: BasesViewConfig | undefined, key: string): BasesPropertyId | null {
	if (!config) return null;

	try {
		return config.getAsPropertyId(key);
	} catch {
		const raw = config.get(key);

		return typeof raw === 'string' && raw !== '' ? (raw as BasesPropertyId) : null;
	}
}
