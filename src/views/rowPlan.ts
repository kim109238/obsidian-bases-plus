import type { BasesEntry, Value } from 'obsidian';

export type RowLimitMode = 'all' | 'pages' | 'group-top' | 'group-pages';

export const ROW_LIMIT_CHOICES: Record<RowLimitMode, string> = {
	all: 'Show all',
	pages: 'Pages',
	'group-top': 'Top rows per group',
	'group-pages': 'Pages per group',
};

export const ROW_LIMIT_KEY = 'rowLimit';
export const PAGE_SIZE_KEY = 'pageSize';
export const GROUP_SIZE_KEY = 'groupSize';
export const LIMIT_ROWS_KEY = 'limitRows';

export const DEFAULT_PAGE_SIZE = 50;
export const MIN_PAGE_SIZE = 1;

export const MANUAL_ORDER_KEY = 'manualOrder';
export const MANUAL_ORDER_ENABLED_KEY = 'manualOrderEnabled';
export const GROUP_ORDER_ENABLED_KEY = 'groupOrderEnabled';
export const GROUP_ORDER_KEY = 'groupOrder';
export const COLLAPSED_GROUPS_KEY = 'collapsedGroups';

export interface ConfigReader {
	get(key: string): unknown;
}

export interface SourceGroup {
	key: Value | null;
	hasKey: boolean;
	entries: BasesEntry[];
}

export interface PagerState {
	page: number;
	pageCount: number;
}

export interface PlanGroup {
	id: string | null;
	key: Value | null;
	hasKey: boolean;
	entries: BasesEntry[];
	total: number;
	collapsed: boolean;
	truncated: boolean;
	pager: PagerState | null;
}

export interface RowPlan {
	groups: PlanGroup[];
	pager: PagerState | null;
	notice: string | null;
	ordering: boolean;
	groupOrdering: boolean;
	page: number;
	order: string[];
}

export interface RowPlanInput {
	entries: BasesEntry[];
	groups: SourceGroup[];
	limit: RowLimitMode;
	pageSize: number;
	groupSize: number;
	page: number;
	groupPages: Map<string, number>;
	expandedGroups: Set<string>;
	collapsedGroups: Set<string>;
	manualOrder: boolean;
	groupManualOrder: boolean;
	sorted: boolean;
	rowOrder: string[];
	groupOrder: string[];
	rowRank: ((entry: BasesEntry) => RankResult) | null;
	groupRank: ((id: string) => number | null) | null;
	groupDescending: boolean;
	rankDescending: boolean;
}

export interface RankResult {
	rank: number | null;
	text: string;
}

const NOTICE_SORT_ACTIVE =
	'Manual order is paused while a sort is active. Clear the sort to reorder rows.';
const NOTICE_GROUP_PAGING_NEEDS_GROUP =
	'Group paging needs a group. Choose Group by in the toolbar.';

export function resolveRowLimit(config: ConfigReader | undefined): RowLimitMode {
	if (!config) return 'all';

	const stored = config.get(ROW_LIMIT_KEY);
	if (typeof stored === 'string' && stored in ROW_LIMIT_CHOICES) return stored as RowLimitMode;

	const legacyToggle = config.get(LIMIT_ROWS_KEY);
	if (legacyToggle === false) return 'all';
	if (legacyToggle === true) return 'pages';

	return hasValue(config.get(PAGE_SIZE_KEY)) ? 'pages' : 'all';
}

function hasValue(value: unknown): boolean {
	if (value === undefined || value === null) return false;

	return typeof value === 'string' ? value.trim() !== '' : true;
}

export function resolvePageSize(value: unknown, fallback: number = DEFAULT_PAGE_SIZE): number {
	const parsed =
		typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : NaN;

	return Number.isFinite(parsed) && parsed >= MIN_PAGE_SIZE ? Math.floor(parsed) : fallback;
}

export function readStringList(config: ConfigReader | undefined, key: string): string[] {
	const stored = config?.get(key);
	if (!Array.isArray(stored)) return [];

	return stored.filter((item): item is string => typeof item === 'string');
}

export function groupIdOf(group: SourceGroup): string {
	if (!group.hasKey || !group.key) return '';

	try {
		return String(group.key);
	} catch (error) {
		console.error('Bases Plus: could not read the group key.', error);
		return '';
	}
}

export function groupMemberLists(groups: SourceGroup[], order: readonly string[]): Map<string, string[]> {
	const rank = new Map<string, number>();
	order.forEach((path, index) => rank.set(path, index));

	const lists = new Map<string, string[]>();
	for (const group of groups) {
		const id = groupIdOf(group);
		const list = lists.get(id) ?? [];
		lists.set(id, list);

		for (const entry of group.entries) {
			const path = entry.file?.path;
			if (path) list.push(path);
		}
	}

	const last = order.length;
	for (const list of lists.values()) list.sort((a, b) => (rank.get(a) ?? last) - (rank.get(b) ?? last));

	return lists;
}

export function buildRowPlan(input: RowPlanInput): RowPlan {
	const ordering = input.manualOrder && !input.sorted;
	const groupOrdering = input.groupManualOrder;
	const hasGroupBy = input.groups.length > 0;

	let entries = ordering ? applyRowOrder(input.entries, input.rowOrder) : input.entries.slice();
	if (input.rowRank) entries = applyValueOrder(entries, input.rowRank, input.rankDescending);

	const rank = new Map<BasesEntry, number>();
	entries.forEach((entry, index) => rank.set(entry, index));

	const paged = input.limit === 'pages' ? pageOf(entries.length, input.pageSize, input.page) : null;
	const visible = paged ? entries.slice((paged.page - 1) * input.pageSize, paged.page * input.pageSize) : entries;

	const groups = hasGroupBy
		? splitGroups(input, visible, rank)
		: [flatGroup(input, visible)];

	return {
		groups,
		pager: paged && paged.pageCount > 1 ? paged : null,
		notice: noticeFor(input, hasGroupBy),
		ordering,
		groupOrdering: groupOrdering && hasGroupBy,
		page: paged ? paged.page : 1,
		order: entries.map((entry) => entry.file?.path ?? ''),
	};
}

function flatGroup(input: RowPlanInput, visible: BasesEntry[]): PlanGroup {
	return cutGroup(input, { id: null, key: null, hasKey: false, entries: visible }, visible.length);
}

function splitGroups(
	input: RowPlanInput,
	visible: BasesEntry[],
	rank: Map<BasesEntry, number>
): PlanGroup[] {
	const allowed = new Set(visible);
	const kept: { source: SourceGroup; id: string; entries: BasesEntry[] }[] = [];

	for (const group of input.groups) {
		const entries = group.entries
			.filter((entry) => allowed.has(entry))
			.sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0));

		if (entries.length === 0) continue;

		kept.push({ source: group, id: groupIdOf(group), entries });
	}

	sortGroups(kept, input);

	return kept.map((item) =>
		cutGroup(
			input,
			{ id: item.id, key: item.source.key, hasKey: item.source.hasKey, entries: item.entries },
			item.entries.length
		)
	);
}

function sortGroups(
	kept: { source: SourceGroup; id: string; entries: BasesEntry[] }[],
	input: RowPlanInput
): void {
	const manual = new Map<string, number>();
	if (input.groupManualOrder) {
		input.groupOrder.forEach((id, index) => {
			if (!manual.has(id)) manual.set(id, index);
		});
	}

	if (manual.size === 0 && !input.groupRank) return;

	const original = new Map<string, number>();
	kept.forEach((item, index) => original.set(item.id, index));

	const reverse = input.groupDescending && !!input.groupRank && manual.size === 0;

	kept.sort((a, b) => {
		const tier = tierOf(a.id) - tierOf(b.id);
		if (tier !== 0) return tier;

		const within = withinTier(a.id) - withinTier(b.id);
		if (within !== 0) return within;

		if (input.groupRank && tierOf(a.id) === 2) {
			const byText = a.id.localeCompare(b.id);
			if (byText !== 0) return byText;
		}

		return (original.get(a.id) ?? 0) - (original.get(b.id) ?? 0);
	});

	if (reverse) kept.reverse();

	function tierOf(id: string): number {
		if (manual.has(id)) return 0;
		if (input.groupRank && input.groupRank(id) !== null) return 1;

		return 2;
	}

	function withinTier(id: string): number {
		const manualIndex = manual.get(id);
		if (manualIndex !== undefined) return manualIndex;

		return input.groupRank ? input.groupRank(id) ?? 0 : 0;
	}
}

function cutGroup(
	input: RowPlanInput,
	group: { id: string | null; key: Value | null; hasKey: boolean; entries: BasesEntry[] },
	total: number
): PlanGroup {
	const id = group.id;
	const collapsed = id !== null && input.collapsedGroups.has(id);
	const base: PlanGroup = {
		id,
		key: group.key,
		hasKey: group.hasKey,
		entries: group.entries,
		total,
		collapsed,
		truncated: false,
		pager: null,
	};

	if (input.limit === 'group-top') {
		if (id !== null && input.expandedGroups.has(id)) return base;
		if (total <= input.groupSize) return base;

		return { ...base, entries: group.entries.slice(0, input.groupSize), truncated: true };
	}

	if (input.limit === 'group-pages') {
		const pager = pageOf(total, input.groupSize, id === null ? 1 : input.groupPages.get(id) ?? 1);
		const start = (pager.page - 1) * input.groupSize;

		return {
			...base,
			entries: group.entries.slice(start, start + input.groupSize),
			pager: pager.pageCount > 1 ? pager : null,
		};
	}

	return base;
}

export function pageOf(total: number, size: number, page: number): PagerState {
	const pageCount = Math.max(1, Math.ceil(total / Math.max(1, size)));

	return { page: Math.min(Math.max(1, Math.floor(page) || 1), pageCount), pageCount };
}

export function applyRowOrder(entries: BasesEntry[], order: string[]): BasesEntry[] {
	if (order.length === 0) return entries.slice();

	const rank = new Map<string, number>();
	order.forEach((path, index) => {
		if (!rank.has(path)) rank.set(path, index);
	});

	const known: { entry: BasesEntry; rank: number }[] = [];
	const rest: BasesEntry[] = [];

	for (const entry of entries) {
		const at = rank.get(entry.file?.path ?? '');
		if (at === undefined) rest.push(entry);
		else known.push({ entry, rank: at });
	}

	known.sort((a, b) => a.rank - b.rank);

	return known.map((item) => item.entry).concat(rest);
}

export function applyValueOrder(
	entries: BasesEntry[],
	rankOf: (entry: BasesEntry) => RankResult,
	descending: boolean
): BasesEntry[] {
	const decorated = entries.map((entry, index) => ({ entry, index, ...rankOf(entry) }));

	decorated.sort((a, b) => {
		if (a.rank !== null && b.rank !== null) return a.rank - b.rank || a.index - b.index;
		if (a.rank !== null) return -1;
		if (b.rank !== null) return 1;

		return a.text.localeCompare(b.text) || a.index - b.index;
	});

	const sorted = decorated.map((item) => item.entry);

	return descending ? sorted.reverse() : sorted;
}

function noticeFor(input: RowPlanInput, hasGroupBy: boolean): string | null {
	if (input.manualOrder && input.sorted) return NOTICE_SORT_ACTIVE;
	if (input.limit === 'group-pages' && !hasGroupBy) return NOTICE_GROUP_PAGING_NEEDS_GROUP;

	return null;
}
