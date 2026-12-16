import type { BasesEntry, BasesPropertyId, BasesViewConfig } from 'obsidian';
import { readEditableValue } from '../views/cellEditor';

export const IN_PROGRESS_PROPERTY_KEY = 'inProgressProperty';
export const IN_PROGRESS_VALUE_KEY = 'inProgressValue';

export interface InProgressRule {
	property: BasesPropertyId;
	value: string;
}

export function readInProgressRule(config: BasesViewConfig | undefined): InProgressRule | null {
	if (!config) return null;

	const property = readPropertyId(config, IN_PROGRESS_PROPERTY_KEY);
	const raw = config.get(IN_PROGRESS_VALUE_KEY);
	const value = typeof raw === 'string' ? raw.trim() : '';

	return property && value !== '' ? { property, value } : null;
}

export interface ResolvedEnd {
	end: Date | null;
	extended: boolean;
}

export function resolveEnd(input: {
	rule: InProgressRule | null;
	entry: BasesEntry | null;
	start: Date;
	end: Date | null;
	today: Date;
}): ResolvedEnd {
	const { rule, entry, start, end, today } = input;
	const given = end && end >= start ? end : null;
	if (given) return { end: given, extended: false };

	if (!rule || !entry || start > today) return { end: null, extended: false };

	return matchesRule(entry, rule) ? { end: today, extended: true } : { end: null, extended: false };
}

function matchesRule(entry: BasesEntry, rule: InProgressRule): boolean {
	return readEditableValue(entry, rule.property).trim().toLowerCase() === rule.value.toLowerCase();
}

function readPropertyId(config: BasesViewConfig, key: string): BasesPropertyId | null {
	try {
		return config.getAsPropertyId(key);
	} catch {
		const raw = config.get(key);

		return typeof raw === 'string' && raw !== '' ? (raw as BasesPropertyId) : null;
	}
}
