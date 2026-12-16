import { getAllTags } from 'obsidian';
import type { App, EventRef } from 'obsidian';
import { findExistingKey } from './cellEditor';

export class VaultValueIndex {
	private readonly cache = new Map<string, string[]>();
	private tagCache: string[] | null = null;

	constructor(private readonly app: App, register: (ref: EventRef) => void) {
		const drop = (): void => {
			this.cache.clear();
			this.tagCache = null;
		};
		const metadata = app.metadataCache;

		register(metadata.on('changed', drop));
		register(metadata.on('deleted', drop));
		register(metadata.on('resolved', drop));
	}

	values(name: string): string[] {
		const cached = this.cache.get(name);
		if (cached) return cached;

		const values = this.scan(name);
		this.cache.set(name, values);

		return values;
	}

	tags(): string[] {
		if (this.tagCache) return this.tagCache;

		const counts = new Map<string, number>();
		const add = (raw: string): void => {
			const tag = raw.endsWith('/') ? raw.slice(0, -1) : raw;
			if (!isTag(tag)) return;

			counts.set(tag, (counts.get(tag) ?? 0) + 1);
			const at = tag.lastIndexOf('/');
			if (at !== -1) add(tag.slice(0, at));
		};

		for (const file of this.app.vault.getMarkdownFiles()) {
			const cache = this.app.metadataCache.getFileCache(file);
			if (!cache) continue;

			for (const tag of getAllTags(cache) ?? []) add(tag);
		}

		const byLower = new Map<string, { tag: string; max: number }>();
		for (const [tag, count] of counts) {
			const seen = byLower.get(tag.toLowerCase());
			if (!seen || count > seen.max) byLower.set(tag.toLowerCase(), { tag, max: count });
		}

		this.tagCache = Array.from(byLower.values(), (item) => item.tag.slice(1)).sort(compareValues);

		return this.tagCache;
	}

	private scan(name: string): string[] {
		const seen = new Set<string>();

		for (const file of this.app.vault.getMarkdownFiles()) {
			const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
			if (!frontmatter) continue;

			const key = Object.prototype.hasOwnProperty.call(frontmatter, name) ? name : findExistingKey(frontmatter, name);
			if (key === null) continue;

			const raw: unknown = frontmatter[key];
			if (Array.isArray(raw)) {
				for (const item of raw as unknown[]) {
					if (isCandidate(item)) seen.add(item);
				}
			} else if (isCandidate(raw)) {
				seen.add(raw);
			}
		}

		return Array.from(seen).sort(compareValues);
	}
}

export function mergeValueCandidates(base: string[], vault: string[]): string[] {
	const seen = new Set<string>(base);
	for (const value of vault) seen.add(value);

	return Array.from(seen).sort(compareValues);
}

const valueCollator = new Intl.Collator(undefined, { usage: 'sort', sensitivity: 'base', numeric: true });
const compareValues = (a: string, b: string): number => valueCollator.compare(a, b);

const TAG_SHAPE = /^#[^\u2000-\u206F\u2E00-\u2E7F'!"#$%&()*+,.:;<=>?@^`{|}~[\]\\\s]+$/;
const DIGITS_ONLY = /^#\d+$/;

function isTag(tag: string): boolean {
	return TAG_SHAPE.test(tag) && !DIGITS_ONLY.test(tag);
}

const LONG_TEXT = 100;

function isCandidate(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	if (value.trim().length === 0 || value.includes('\n')) return false;

	return !(value.length > LONG_TEXT && value.includes(' '));
}
