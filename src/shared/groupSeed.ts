import { Notice, TFile, parsePropertyId } from 'obsidian';
import type { App, BasesAllOptions, BasesPropertyId, BasesViewConfig, EventRef, TFolder } from 'obsidian';
import { t } from './i18n';
import { isEditableProperty, registeredPropertyType } from '../views/cellEditor';

export const GROUP_TARGET_PROPERTY_KEY = 'groupValueProperty';

export function groupSeedOptions(config?: BasesViewConfig): BasesAllOptions[] {
	return [
		{
			type: 'property',
			key: GROUP_TARGET_PROPERTY_KEY,
			displayName: t('Group target property'),
			filter: isGroupTarget,
			shouldHide: () => !needsGroupTarget(readGroupByProperty(config)),
		},
	];
}

export function needsGroupTarget(property: BasesPropertyId | null): boolean {
	return property !== null && !isGroupTarget(property);
}

export function readGroupByProperty(config: BasesViewConfig | undefined): BasesPropertyId | null {
	const property = (config as unknown as { groupBy?: { property?: unknown } } | undefined)?.groupBy?.property;

	return typeof property === 'string' ? (property as BasesPropertyId) : null;
}

export function isGroupTarget(property: BasesPropertyId): boolean {
	return property === 'file.folder' || property === 'file.tags' || parsePropertyId(property).type === 'note';
}

export interface GroupSeedPlan {
	canPlace: boolean;
	folder: string | null;
	tags: boolean;
	property: BasesPropertyId | null;
	writesValue: boolean;
	merges: boolean;
}

const EMPTY_PLAN: GroupSeedPlan = { canPlace: true, folder: null, tags: false, property: null, writesValue: false, merges: false };

export function readGroupTargetProperty(config: BasesViewConfig | undefined): BasesPropertyId | null {
	if (!config) return null;

	try {
		return config.getAsPropertyId(GROUP_TARGET_PROPERTY_KEY);
	} catch {
		const raw = config.get(GROUP_TARGET_PROPERTY_KEY);

		return typeof raw === 'string' && raw !== '' ? (raw as BasesPropertyId) : null;
	}
}

export function normalizeFolder(path: string): string {
	return path.replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
}

export function planGroupSeed(
	config: BasesViewConfig | undefined,
	property: BasesPropertyId | null,
	groupId: string | null,
	home: string | null
): GroupSeedPlan {
	if (groupId === null) return EMPTY_PLAN;

	const target = needsGroupTarget(property) ? readGroupTargetProperty(config) : property;

	const folder =
		target !== 'file.folder'
			? null
			: property === 'file.folder'
				? normalizeFolder(groupId)
				: home ?? (groupId === '' ? '' : null);

	const tags = target === 'file.tags';
	const seedProperty = isEditableProperty(target) ? target : null;

	const writesValue = tags || seedProperty !== null;
	const merges = needsGroupTarget(property);

	if (groupId === '') return { canPlace: true, folder, tags: false, property: null, writesValue, merges };

	return { canPlace: folder !== null || writesValue, folder, tags, property: seedProperty, writesValue, merges };
}

export function memberFolder(paths: readonly string[]): string | null {
	const counts = new Map<string, number>();
	for (const path of paths) {
		const folder = folderOf(path);
		counts.set(folder, (counts.get(folder) ?? 0) + 1);
	}

	let best: string | null = null;
	let most = 0;
	for (const [folder, count] of counts) {
		if (count > most) {
			best = folder;
			most = count;
		}
	}

	return best;
}

export function homesOf(lists: ReadonlyMap<string, readonly string[]>): Map<string, string> {
	const homes = new Map<string, string>();
	for (const [id, paths] of lists) {
		const home = memberFolder(paths);
		if (home !== null) homes.set(id, home);
	}

	return homes;
}

export function groupValueItems(key: unknown, groupId: string): string[] {
	const list = key as { length?: () => number; get?: (index: number) => unknown } | null | undefined;
	if (!list || typeof list.length !== 'function' || typeof list.get !== 'function') return [groupId];

	try {
		const items: string[] = [];
		const size = list.length();
		for (let i = 0; i < size; i++) items.push(String(list.get(i)).trim());

		const kept = items.filter((item) => item !== '' && item !== 'null');
		return kept.length > 0 ? kept : [groupId];
	} catch (error) {
		console.error('Bases Plus: could not read the group value items.', error);
		return [groupId];
	}
}

export function seedGroupValue(
	app: App,
	frontmatter: Record<string, unknown>,
	plan: GroupSeedPlan,
	groupId: string | null,
	key: unknown = null
): void {
	if (groupId === null || groupId === '') return;

	if (plan.tags) {
		const items = groupValueItems(key, groupId).map(withoutHash);
		frontmatter.tags = plan.merges ? withItems(frontmatter.tags, items, true) : items;
		return;
	}

	if (!plan.property) return;

	const name = parsePropertyId(plan.property).name;
	const type = registeredPropertyType(app, plan.property);

	if (type !== 'multitext' && type !== 'tags' && type !== 'aliases') {
		frontmatter[name] = groupId;
		return;
	}

	const raw = groupValueItems(key, groupId);
	const items = type === 'tags' ? raw.map(withoutHash) : raw;
	frontmatter[name] = plan.merges ? withItems(frontmatter[name], items, type === 'tags') : items;
}

function withItems(current: unknown, items: readonly string[], tags: boolean): unknown {
	const list: unknown[] = Array.isArray(current) ? current.slice() : current === null || current === undefined || current === '' ? [] : [current];
	const keyOf = (value: unknown): string => (tags ? withoutHash(String(value)).toLowerCase() : String(value));
	const have = new Set(list.map(keyOf));

	let added = false;
	for (const item of items) {
		if (have.has(keyOf(item))) continue;
		have.add(keyOf(item));
		list.push(item);
		added = true;
	}

	return added ? list : current;
}

function withoutHash(tag: string): string {
	return tag.replace(/^#/, '');
}

export async function moveFileTo(app: App, file: TFile, folder: string): Promise<string | null> {
	if (folderOf(file.path) === folder) return null;

	await ensureFolder(app, folder);
	const path = availablePathIn(app, folder, file.basename, file.extension);
	await app.fileManager.renameFile(file, path);

	return path;
}

function basenameOf(path: string): string {
	const name = path.slice(path.lastIndexOf('/') + 1);
	const dot = name.lastIndexOf('.');

	return dot <= 0 ? name : name.slice(0, dot);
}

function folderOf(path: string): string {
	const at = path.lastIndexOf('/');

	return at === -1 ? '' : path.slice(0, at);
}

export function availablePathIn(app: App, folder: string, basename: string, extension: string): string {
	const prefix = folder === '' ? '' : `${folder}/`;
	const suffix = extension === '' ? '' : `.${extension}`;
	const siblings = siblingNames(app, folder);
	const free = (name: string): boolean => !app.vault.getAbstractFileByPath(prefix + name) && !siblings.has(name.toLowerCase());

	let name = basename + suffix;
	for (let i = 1; !free(name) && i < 10000; i++) name = `${basename} ${i}${suffix}`;

	return prefix + name;
}

function siblingNames(app: App, folder: string): Set<string> {
	const vault = app.vault as App['vault'] & { getRoot?: () => TFolder };
	const parent = folder === '' ? (typeof vault.getRoot === 'function' ? vault.getRoot() : null) : vault.getFolderByPath(folder);
	const names = new Set<string>();
	for (const child of parent?.children ?? []) names.add(child.name.toLowerCase());

	return names;
}

export type TimerHost = {
	setTimeout?: (handler: () => void, timeout: number) => number;
	clearTimeout?: (id: number) => void;
};

export class NewItemFolderMove {
	private watch: EventRef | null = null;
	private timer = 0;

	constructor(
		private readonly app: App,
		private readonly win: () => TimerHost | null | undefined
	) {}

	arm(folder: string): void {
		this.disarm();

		const where = folder === '' ? t('the vault folder') : folder;

		this.watch = this.app.vault.on('create', (file) => {
			if (!(file instanceof TFile) || !file.name) return;
			this.disarm();

			void this.moveInto(file, folder, where);
		});

		const win = this.win();
		if (typeof win?.setTimeout === 'function') this.timer = win.setTimeout(() => this.disarm(), 60000);
	}

	disarm(): void {
		if (this.watch) {
			this.app.vault.offref(this.watch);
			this.watch = null;
		}

		const win = this.win();
		if (this.timer && typeof win?.clearTimeout === 'function') win.clearTimeout(this.timer);
		this.timer = 0;
	}

	private async moveInto(file: TFile, folder: string, where: string): Promise<void> {
		try {
			await moveFileTo(this.app, file, folder);
			new Notice(t('Added to {{folder}}.', { folder: where }));
		} catch (error) {
			console.error('Bases Plus: moving the new item into its folder failed.', error);
		}
	}
}

export async function ensureFolder(app: App, folder: string): Promise<void> {
	let at = '';
	for (const part of folder === '' ? [] : folder.split('/')) {
		at = at === '' ? part : `${at}/${part}`;
		if (!app.vault.getFolderByPath(at)) await app.vault.createFolder(at);
	}
}

export async function applyGroupPlacement(
	app: App,
	file: TFile,
	plan: GroupSeedPlan,
	groupId: string,
	key: unknown = null
): Promise<GroupPlacement> {
	let wrote = false;
	if (plan.tags || plan.property) {
		await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			const before = JSON.stringify(frontmatter);
			seedGroupValue(app, frontmatter, plan, groupId, key);
			wrote = JSON.stringify(frontmatter) !== before;
		});
	}

	const name = file.basename;
	const moved = plan.folder === null ? null : await moveFileTo(app, file, plan.folder);
	const renamedTo = moved !== null && basenameOf(moved) !== name ? basenameOf(moved) : null;

	return { changed: wrote || moved !== null, renamedTo };
}

export interface GroupPlacement {
	changed: boolean;
	renamedTo: string | null;
}

export function placementNotice(placed: GroupPlacement, group: string): string | null {
	if (placed.renamedTo !== null) return t('Moved to {{group}} and renamed to {{name}}.', { group, name: placed.renamedTo });

	return placed.changed ? t('Moved to {{group}}.', { group }) : null;
}

export function canMoveToGroup(plan: GroupSeedPlan, groupId: string | null): boolean {
	if (groupId === null || !plan.canPlace) return false;
	if (groupId !== '') return true;

	return plan.folder !== null && !plan.writesValue;
}
