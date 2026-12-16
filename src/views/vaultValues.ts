import { getAllTags } from 'obsidian';
import type { App, EventRef } from 'obsidian';
import { findExistingKey } from './cellEditor';

/**
 * 볼트 전체 노트가 한 속성에 적어 둔 값 — 표 알약 칸의 값 후보를 이 base 밖까지 넓힌다(1.2 요구 8).
 *
 * **공개 API 만 쓴다**(마스터 답 12-14, 질문 3 ⓑ) — `vault.getMarkdownFiles()` 로 노트를 훑고
 * `metadataCache.getFileCache(file)` 에서 읽는다. 코어 표가 쓰는 후보 함수(`getFrontmatterPropertyValuesForKey`·
 * `getTags`)는 d.ts 에 없는 비공개라 부르지 않는다.
 *
 * 코어 표는 칸의 위젯마다 제안기가 다르다 — 그래서 여기도 둘이다.
 * - 목록 칸(`values`) — 코어 목록 위젯의 후보(1.15.0 app.js 오프셋 1693854 `c5e` → 1594043
 *   `getFrontmatterPropertyValuesForKey`)를 옮겼다. 프론트매터 그 키의 글자 값, 코어 `mae`(1577282)와 같은 거르기
 *   (빈 글자·줄바꿈이 든 글자·공백이 든 100자 넘는 글자를 뺀다)
 * - 태그 칸(`tags`) — 코어 태그 위젯의 후보(1695834 `ZH` → 1643831 `RH` → `getTags`)를 옮겼다. 노트마다 공개
 *   `getAllTags` 로 프론트매터 태그와 본문 인라인 태그를 모으고, 상위 태그(`a/b` 의 `a`)도 넣는다
 * - 차례는 둘 다 코어와 같은 `Intl.Collator`(1241182 — 숫자를 수로 읽고 대소문자를 가리지 않는다)
 *
 * 코어와 다른 점 — 표 칸의 후보 전체(`tableView.ts` `suggestionsOf`)로 보면 아래가 전부다.
 * - 목록 칸: 이 base 노트의 값은 이 거르기를 거치지 않고 원문 그대로 더한다(`mergeValueCandidates`, 1.1 부터) —
 *   숫자·참거짓이 글자로(`3`, `true`), 두 줄 글자·긴 문장도 든다. 태그 칸은 볼트 태그만 쓰므로 이 차이가 없다
 * - 목록 칸: 글자 아닌 항목이나 빈 자리가 섞인 목록(`[a, 3]`, `[a, null]`)에서 글자 항목을 건진다. 코어는 전부
 *   글자인 목록만 받아(749103 `Eo`) 그 노트의 값을 통째로 버린다 — 우리 후보가 조금 많다
 * - 목록 칸: 속성 이름은 정확히 같은 키를 먼저, 없으면 대소문자만 다른 키를 본다 — 알약이 원문을 읽는 규칙
 *   (`readChipItems`)과 같다. 코어 후보는 정확히 같은 키만 본다
 * - 태그 칸: 대소문자만 다른 두 꼴을 같은 수만큼 쓴 볼트에서는 먼저 본 꼴을 남긴다 — 우리는 `getMarkdownFiles`
 *   차례, 코어는 메타데이터 캐시의 파일 차례라 어느 꼴이 남는지 갈릴 수 있다
 * - 둘 다: 설정의 "제외된 파일" 을 거르지 않는다 — 코어는 거르지만(`isUserIgnored`) 그 목록을 읽는 공개 API 가 없다
 * - 둘 다: 글자를 친 뒤 거르는 법 — 코어는 퍼지 매칭 후 점수순, 우리는 친 글자를 품은 값만 이 차례 그대로
 *   (`cellEditor.ts` `ChipValueSuggest`, 1.1 부터)
 * - 둘 다: 코어는 글자를 칠 때마다 볼트를 다시 훑는다. 우리는 한 번 훑어 두고, 메타데이터 캐시가 바뀐다고
 *   알릴 때만 버린다(다시 훑는 것은 다음에 후보를 열 때) — 큰 볼트에서도 글자 하나에 볼트를 훑지 않는다
 */
export class VaultValueIndex {
	private readonly cache = new Map<string, string[]>();
	private tagCache: string[] | null = null;

	/**
	 * @param register 이벤트를 쓰는 쪽 수명에 묶는 통로 — 뷰의 `registerEvent` 를 넘긴다(관2·성5). 뷰가 닫히면 풀린다.
	 */
	constructor(private readonly app: App, register: (ref: EventRef) => void) {
		const drop = (): void => {
			this.cache.clear();
			this.tagCache = null;
		};
		const metadata = app.metadataCache;

		// 이벤트 자리에서는 버리기만 한다 — 노트를 고칠 때마다 볼트를 훑지 않는다.
		register(metadata.on('changed', drop));
		register(metadata.on('deleted', drop));
		// 시작 직후 캐시를 채우는 동안 연 후보가 모자란 채로 남지 않게 한다.
		register(metadata.on('resolved', drop));
	}

	/** 그 이름의 속성에 볼트 노트들이 쓴 값. 정렬돼 있고 같은 글자는 한 번만 나온다. */
	values(name: string): string[] {
		const cached = this.cache.get(name);
		if (cached) return cached;

		const values = this.scan(name);
		this.cache.set(name, values);

		return values;
	}

	/**
	 * 볼트의 태그 — `#` 을 뗀 이름. 코어 `getTags` 와 같은 규칙이다(1.15.0 app.js 1580940 바로 뒤).
	 * - 노트마다 `getAllTags`(프론트매터 + 본문). 끝의 `/` 는 떼고, 태그 꼴이 아니거나 숫자뿐인 것은 뺀다(`dx`)
	 * - 상위 경로도 하나씩 센다 — `#a/b` 면 `#a` 도 후보다
	 * - 대소문자만 다른 태그는 하나로 — 가장 많이 쓴 꼴을 남긴다
	 */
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

/**
 * 이 base 안 값과 볼트 값을 하나로 — 같은 글자는 한 번만, 차례는 코어 후보와 같다.
 * 이 base 안 값은 거르지 않는다(1.1 부터 내던 후보가 그대로 남는다 — 글자로 읽힌 숫자도).
 */
export function mergeValueCandidates(base: string[], vault: string[]): string[] {
	const seen = new Set<string>(base);
	for (const value of vault) seen.add(value);

	return Array.from(seen).sort(compareValues);
}

/** 코어 후보의 차례 — `new Intl.Collator(void 0, {usage:"sort", sensitivity:"base", numeric:!0})`(1.15.0 app.js 오프셋 1241182). */
const compareValues = new Intl.Collator(undefined, { usage: 'sort', sensitivity: 'base', numeric: true }).compare;

/** 코어 태그 꼴(720238 `E9` 를 끝까지 — 1558970 `M4e`)과 숫자뿐인 태그(`T4e`). */
const TAG_SHAPE = /^#[^\u2000-\u206F\u2E00-\u2E7F'!"#$%&()*+,.:;<=>?@^`{|}~[\]\\\s]+$/;
const DIGITS_ONLY = /^#\d+$/;

/** 코어 `dx` — 태그로 셀 수 있는 글자인가. */
function isTag(tag: string): boolean {
	return TAG_SHAPE.test(tag) && !DIGITS_ONLY.test(tag);
}

/** 코어 `B4e` — 공백이 든 글자가 이보다 길면 값이 아니라 문장으로 본다. */
const LONG_TEXT = 100;

/** 코어 `mae` 와 같은 거르기 — 글자이고, 비지 않고, 한 줄이고, 문장이 아니다. */
function isCandidate(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	if (value.trim().length === 0 || value.includes('\n')) return false;

	return !(value.length > LONG_TEXT && value.includes(' '));
}
