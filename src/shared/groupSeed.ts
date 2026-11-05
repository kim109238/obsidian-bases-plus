import { Notice, TFile, parsePropertyId } from 'obsidian';
import type { App, BasesAllOptions, BasesPropertyId, BasesViewConfig, EventRef, TFolder } from 'obsidian';
import { t } from './i18n';
// 편집 가능 판정과 등록된 속성 타입은 **셀 편집기가 이미 격리해 둔 것**이다(비공개 표면 1지점이 그 안에 있다).
// 여기서 다시 짜면 그 격리가 두 곳으로 갈라진다.
import { isEditableProperty, registeredPropertyType } from '../views/cellEditor';

/**
 * 그룹에 항목을 넣는 방법을 정한다 — 타임라인의 그룹 `+` 가 첫 사용처이고, 표·달력·칸반의 `+` 와
 * 그룹 사이 끌어 옮기기가 같은 판정을 쓴다(공통-1·공통-4·공통-5).
 *
 * 핵심은 **넣을 수 있는 방법을 세는 것**이지 못 넣는 경우를 빼는 것이 아니다. "수식만 빼고 전부" 같은
 * 부정형으로 두면 새 속성 종류가 생길 때마다 그 종류가 조용히 잘못된 쪽에 남는다.
 */

/**
 * 뷰 옵션 키. `.base` 에 그대로 적히므로 영어이고, 예약 이름(`order`·`sort`·`limit`·`data`·`groupBy`)을 비껴간다.
 *
 * **저장 키는 예전 "그룹 값 속성" 의 것을 그대로 쓴다.** 폴더 틀(텍스트)과 그룹 값 속성(고르기) 둘을 고르기 하나로
 * 합치면서(1.1 결정) 고르기에 폴더(`file.folder`)가 들어왔다 — 그 자리에 이미 `file.folder` 를 골라 둔 보드가
 * 그대로 살아난다. 폴더 틀 키(`groupFolderPattern`)는 읽지 않는다(1.1 은 미출시라 옮겨 줄 사용자가 없다).
 */
export const GROUP_TARGET_PROPERTY_KEY = 'groupValueProperty';

/**
 * 뷰 옵션 하나 — 그룹 기준에 **쓸 수 없을 때** 그룹 `+` 와 그룹 사이 옮기기가 그 그룹에 무엇으로 넣는가.
 * 수식 그룹은 값을 역산할 수 없어(추가 조사 2-5) 넣을 자리를 여기서 받는다:
 *
 * - 노트 속성(`note.*`) — 그 속성에 그룹 값을 쓴다(목록이면 항목마다)
 * - 폴더(`file.folder`) — **그 묶음 노트들이 지금 사는 폴더**로 옮긴다(`memberFolder`). 노트가 없는 칸반 열은 칸반이
 *   기억해 둔 마지막 폴더로 가고, 그것도 없으면 막는다 — 그룹 값으로 볼트 최상위에 폴더를 새로 만들지 않는다
 * - 태그(`file.tags`) — 프론트매터 `tags` 에 쓴다
 *
 * 목록 대상(태그·목록 속성)은 **있던 값을 두고 그룹 값이 없을 때만 끝에 더한다**(`merges`). 묶음은 수식이 정하므로
 * 목록을 그룹 값으로 갈아 끼울 까닭이 없다 — 갈아 끼우면 노트에 있던 태그가 사라졌다.
 *
 * **그룹 기준이 먼저다**(마스터 "그룹으로 지정한 사항이 첫번째"). 그룹 기준에 쓸 수 있으면(노트 속성·
 * 태그·폴더) 그것으로 넣고 이 옵션은 **읽지도 보이지도 않는다** — `.base` 에 적힌 값은 지우지 않는다. 태그로 묶고 대상을
 * 폴더로 고른 보드가 태그 대신 폴더를 만들던 어긋남이 이 규칙으로 없어진다. 그룹이 없어도 감춘다 — 넣을 그룹이 없다.
 *
 * 감추기는 `shouldHide`(d.ts 공개 1.10.2)다. 코어는 설정 화면을 열 때와 그 화면 안의 칸을 바꿀 때 다시 묻는다
 * (1.15.0 app.js 오프셋 2224512 `options(e)` → 2224586 `updateHiddenOptions`). 그룹 기준은 툴바의 다른 메뉴에서
 * 바꾸고, 그 메뉴를 누르면 설정 화면이 닫힌다(오프셋 2113714 바깥 누름 닫기) — 다시 열면 새 기준으로 보인다.
 *
 * **정의는 이 한 곳이다.** 이 키를 읽는 뷰(표·타임라인·칸반)가 모두 이 목록을 옵션에 싣는다. 타임라인은 표 목록을
 * 이어 받으므로 따로 싣지 않는다.
 */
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

/** 그룹 대상 속성이 쓰이는가 — 그룹 기준이 있고 그 기준에 **쓸 수 없을 때**(수식·다른 `file.*`)뿐이다. */
export function needsGroupTarget(property: BasesPropertyId | null): boolean {
	return property !== null && !isGroupTarget(property);
}

/**
 * 그룹 기준 속성. `BasesViewConfig.groupBy` 는 d.ts 공개 멤버가 아니라 캐스팅으로 읽는다 — 표·칸반의 `readGroupBy` 와
 * **같은 읽기 전용 1지점**이다(새 지점이 아니다). 옵션 목록은 뷰 밖(등록의 `options(config)`)에서 만들어져 뷰의 것을 못 빌린다.
 */
export function readGroupByProperty(config: BasesViewConfig | undefined): BasesPropertyId | null {
	const property = (config as unknown as { groupBy?: { property?: unknown } } | undefined)?.groupBy?.property;

	return typeof property === 'string' ? (property as BasesPropertyId) : null;
}

/**
 * 그룹 대상으로 고를 수 있는 속성 — **넣을 수 있는 것을 센다**(긍정형): 노트 속성 · 폴더 · 태그. 수식과 그 밖의
 * `file.*`(이름·만든 날 등)은 값을 쓸 자리가 없어 고르기에서 뺀다(`BasesPropertyOption.filter`, d.ts 공개 1.10.0).
 */
export function isGroupTarget(property: BasesPropertyId): boolean {
	return property === 'file.folder' || property === 'file.tags' || parsePropertyId(property).type === 'note';
}

export interface GroupSeedPlan {
	/**
	 * 이 그룹에 넣을 방법이 있는가. 없으면 `+` 를 비활성으로 둔다 —
	 * 눌러 놓고 아무 일도 안 일어나는 것보다 처음부터 막는 편이 낫다.
	 */
	canPlace: boolean;
	/**
	 * 만든 파일을 옮길 폴더. `null` 이면 옮기지 않는다.
	 * **빈 문자열은 볼트 최상위라 옮기는 자리다** — 거짓 값으로 다루면 최상위 그룹이 통째로 빠진다.
	 * 앞뒤 `/` 는 늘 떼어져 있다(`normalizeFolder`) — 코어의 최상위 경로 `/` 도 빈 문자열로 온다.
	 */
	folder: string | null;
	/** 그룹 값을 프론트매터 `tags` 에 심는가(그룹 기준이 `file.tags` 인 경우). */
	tags: boolean;
	/** 그룹 값을 심을 프론트매터 속성. 그룹 기준에 쓸 수 있으면 그 기준이고, 옵션은 기준에 못 쓸 때만 읽는다. */
	property: BasesPropertyId | null;
	/**
	 * 이 그룹 기준은 **값을 써서** 넣는가(태그·프론트매터 속성). 값이 비어 있는 묶음("없음")에서는 `tags`·`property` 가
	 * 비지만 기준 자체는 그대로라 이 값으로 남긴다 — 그 묶음으로 옮기려면 값을 지워야 하는지가 이것으로 갈린다(`canMoveToGroup`).
	 */
	writesValue: boolean;
	/**
	 * 목록 값(태그·목록 속성)을 **갈아 끼우지 않고 더하는가.** 그룹 대상 속성으로 넣을 때(그룹 기준에 못 쓰는 수식 그룹)다 —
	 * 묶음은 수식이 정하므로 있던 항목을 둔 채 그룹 값이 없을 때만 끝에 더한다. 그룹 기준 자체에 쓸 때(태그·목록 속성으로
	 * 묶은 보드)는 갈아 끼운다 — 코어가 목록 **통째**를 묶음 키로 쓰므로 그래야 그 묶음에 들어간다(`groupValueItems`).
	 */
	merges: boolean;
}

const EMPTY_PLAN: GroupSeedPlan = { canPlace: true, folder: null, tags: false, property: null, writesValue: false, merges: false };

/** `getAsPropertyId` 는 d.ts 공개지만 런타임이 낮으면 없을 수 있어 저장 값으로 떨어진다(뷰의 날짜 옵션과 같은 처리). */
export function readGroupTargetProperty(config: BasesViewConfig | undefined): BasesPropertyId | null {
	if (!config) return null;

	try {
		return config.getAsPropertyId(GROUP_TARGET_PROPERTY_KEY);
	} catch {
		const raw = config.get(GROUP_TARGET_PROPERTY_KEY);

		return typeof raw === 'string' && raw !== '' ? (raw as BasesPropertyId) : null;
	}
}

/**
 * 폴더 경로를 이 모듈의 약속으로 맞춘다 — **빈 문자열이 볼트 최상위**이고 앞뒤 `/` 가 없다.
 * 계획(`planGroupSeed`)의 폴더는 전부 이것을 거친다. 옮기기·폴더 만들기·안내 문구가 모두 그 값을 쓴다.
 *
 * 코어의 최상위 폴더 경로는 `/` 다(1.15.0 app.js 오프셋 1278616 `isRoot(){return this.path==="/"}`) — 그래서
 * `file.folder` 로 묶으면 최상위 파일들의 묶음 값이 `/` 다(오프셋 1978451 `parent.path`). 그것을 그대로 폴더로 쓰면
 * `ensureFolder` 가 `['', '']` 를 돌아 `createFolder('')` 를 부르고, 코어가 빈 이름을 `/` 로 정규화해
 * "Folder already exists." 로 던진다(오프셋 1285369). `moveFileTo` 는 `//이름.md` 를 만든다.
 * 그 묶음으로 옮기는 네 경로(이름 끌기·손잡이 끌기·칸반 카드 끌기·그룹 `+`)가 모두 조용히 실패했다.
 */
export function normalizeFolder(path: string): string {
	return path.replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
}

/**
 * @param property 그룹 기준 속성. 그룹이 없으면 `null` 이다.
 * @param groupId 그 그룹의 값. 그룹이 없으면 `null`, 값이 비어 있는 묶음이면 빈 문자열이다.
 * @param home 그 묶음 노트들이 사는 폴더(`homesOf` — 뷰가 그릴 때마다 센다). 지금 노트가 없는 칸반 열이면 칸반이 기억해 둔
 *   마지막 폴더이고, 그것도 없으면 `null` 이다. 그룹 대상 속성이 폴더인 수식 보드가 **옮길 폴더**로 쓴다.
 *   빠뜨리면 그 묶음이 막히므로 기본값을 두지 않는다 — 부르는 자리가 모두 넘긴다.
 */
export function planGroupSeed(
	config: BasesViewConfig | undefined,
	property: BasesPropertyId | null,
	groupId: string | null,
	home: string | null
): GroupSeedPlan {
	// 그룹이 없는 자리(푸터 `+`)는 코어가 정한 자리에 그냥 만든다 — 맞출 그룹이 없다.
	if (groupId === null) return EMPTY_PLAN;

	// 그룹 기준이 먼저다 — 기준에 쓸 수 있으면 그것이 대상이고 그룹 대상 속성은 읽지 않는다(`groupSeedOptions`).
	const target = needsGroupTarget(property) ? readGroupTargetProperty(config) : property;

	/*
	 * 폴더 — 폴더로 묶은 보드는 그룹 값이 곧 그 폴더다. 코어 경로라 최상위가 `/` 다 — 이 모듈의 약속(빈 문자열)으로
	 * 맞춘다(`normalizeFolder`). 수식 보드가 대상을 폴더로 고르면 **그 묶음 노트들이 사는 폴더**로 간다 — 수식
	 * `file.folder.split('/')[-1]` 의 묶음 category 는 graph/category 에 있는데 그룹 값을 경로로 쓰면 최상위에 category
	 * 폴더가 새로 생겼다(마스터 확인).
	 *
	 * 사는 폴더를 모르면(노트가 없고 칸반 기억도 없는 열) **막는다** — 그룹 값을 경로로 짐작하면 같은 사고가 빈 열에서 다시
	 * 난다(마지막 카드를 뺐다가 다시 넣으면 graph/category 가 아니라 최상위 category 로 갔다). 값이 빈 묶음만은
	 * 짐작이 아니라 규칙이다 — 그 묶음의 자리는 볼트 최상위다.
	 */
	const folder =
		target !== 'file.folder'
			? null
			: property === 'file.folder'
				? normalizeFolder(groupId)
				: home ?? (groupId === '' ? '' : null);

	// 값 — 그대로 쓸 수 있는 것은 태그와 프론트매터 속성 둘이다. 나머지(수식·다른 `file.*`)는 심을 자리가 없다.
	const tags = target === 'file.tags';
	const seedProperty = isEditableProperty(target) ? target : null;

	const writesValue = tags || seedProperty !== null;
	// 그룹 대상 속성으로 넣을 때만 목록에 더한다 — 그룹 기준 자체에 쓸 때는 갈아 끼워야 그 묶음에 든다(`merges`).
	const merges = needsGroupTarget(property);

	/*
	 * 값이 비어 있는 묶음은 **심을 값이 없다.** 그래도 막지 않는다 — 코어가 그냥 만드는 것이 곧 그 그룹이다.
	 * 대상이 폴더면 그 묶음도 노트들이 사는 폴더로 간다(수식 보드면 대개 볼트 최상위). 여기서 막으면 "없음" 그룹의
	 * `+` 가 이유 없이 죽는다.
	 */
	if (groupId === '') return { canPlace: true, folder, tags: false, property: null, writesValue, merges };

	return { canPlace: folder !== null || writesValue, folder, tags, property: seedProperty, writesValue, merges };
}

/**
 * 그 묶음 노트들이 **가장 많이 사는 폴더**. 동률이면 화면에서 먼저 나오는 노트의 폴더다 — `paths` 가 화면 순서로 오고
 * 처음 본 폴더가 앞에 서므로, 더 많을 때만 바꾸면 동률은 먼저 나온 쪽이 남는다. 노트가 없으면 `null` 이다.
 * 볼트 최상위는 이 모듈의 약속대로 빈 문자열이다.
 */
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

/**
 * 묶음마다 그 노트들이 사는 폴더(`memberFolder`). `lists` 는 묶음 id → 그 묶음 노트 경로(화면 순서)다(rowPlan
 * `groupMemberLists`). 노트가 없는 묶음은 빠진다 — 그 자리는 칸반의 기억이 채우거나 비어 막힌다(`planGroupSeed`).
 */
export function homesOf(lists: ReadonlyMap<string, readonly string[]>): Map<string, string> {
	const homes = new Map<string, string>();
	for (const [id, paths] of lists) {
		const home = memberFolder(paths);
		if (home !== null) homes.set(id, home);
	}

	return homes;
}

/**
 * 그룹 값의 **항목들**. 목록으로 묶은 그룹(태그·목록 속성)은 그룹 키가 노트의 목록 값 **통째**다 — 코어가 값 전체를
 * 한 묶음의 키로 쓴다(1.15.0 app.js 오프셋 2190558 `gV`: `getValue(property)` 를 `looseEquals` 로 묶는다).
 * 그래서 태그가 둘인 노트들의 그룹 id(`String(key)`)는 둘을 ", " 로 이은 글자이고, 그것을 그대로 심으면 잘못된
 * 태그 하나가 생긴다. 항목은 키에서 하나씩 꺼낸다 — 글자를 쉼표로 다시 쪼개면 쉼표가 든 값이 갈라진다.
 *
 * `ListValue.length()`·`get()` 은 d.ts `@public`(1.10.0)이다 — 능력 확인으로 감싼다(`readListItems` 와 같은 읽기).
 * 목록이 아니거나 못 읽으면 그룹 id 하나다(지금까지와 같다).
 */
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

/**
 * 새 항목에 그룹 값을 심는다. 목록 타입은 배열로 넣어야 프론트매터가 네이티브와 같은 모양이 된다.
 * 폴더는 프론트매터로 못 정하므로 만든 뒤 옮긴다(확정 6) — 그 일은 부르는 쪽이 한다.
 *
 * 목록 그룹이면 그 노트의 목록을 **그 그룹과 같은 값 목록**으로 만든다 — 그래야 그 그룹에 들어간다(`groupValueItems`).
 * 그룹 대상 속성으로 넣을 때(`plan.merges`)는 갈아 끼우지 않고 **없는 항목만 끝에 더한다**(`withItems`).
 * 태그는 항목마다 앞의 `#` 을 떼고 저장한다(원문 그대로 보이기와 같은 저장 형태).
 *
 * @param key 그 그룹의 실제 키 값(`BasesEntryGroup.key`). 없으면 그룹 id 하나를 심는다.
 */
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

	// 프론트매터 `tags` 속성으로 묶어도(note.tags) 코어 값은 항목마다 `#` 을 붙인다 — 저장은 `#` 없이다.
	const raw = groupValueItems(key, groupId);
	const items = type === 'tags' ? raw.map(withoutHash) : raw;
	frontmatter[name] = plan.merges ? withItems(frontmatter[name], items, type === 'tags') : items;
}

/**
 * 있던 목록에 **없는 항목만** 끝에 더한다. 있던 항목은 노트에 적힌 그대로 둔다(`#` 이 붙어 있어도). 더할 것이 없으면
 * 있던 값을 그대로 돌려준다 — 쓰지 않는다. 태그는 `#` 을 떼고 대소문자 없이 같은지 본다(옵시디언 태그가 그렇게 같다).
 * 목록이 아니던 값(글자 하나)은 그 하나를 첫 항목으로 둔다.
 */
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

/** 태그 앞의 `#` 을 뗀다 — 프론트매터 `tags` 는 `#` 없이 적는다(원문 그대로 보이기와 같은 저장 형태). */
function withoutHash(tag: string): string {
	return tag.replace(/^#/, '');
}

/**
 * 파일을 그 폴더로 옮긴다. 가리킨 자리가 없으면 **단마다 만든 뒤** 옮긴다 — 코어도 자기가 만드는 파일에
 * 같은 일을 한다(`getOrCreateFolder`). 빈 문자열은 볼트 최상위다.
 *
 * **그 폴더에 같은 이름이 있으면 ` 1`·` 2` … 를 붙인다**(`availablePathIn`). 이름을 그대로 쓰면 코어 어댑터가
 * "Destination file already exists!" 로 던져(1.15.0 app.js 오프셋 521994 rename) 옮기기가 통째로 실패하고, 부르는 쪽은
 * 콘솔에만 남긴다 — 그룹 `+` 로 만든 "무제 1" 이 같은 이름이 있는 그룹 폴더로 못 가고 볼트 최상위에 남던 원인이다.
 * 코어 파일 탐색기도 파일을 폴더로 옮길 때 같은 규칙을 쓴다(오프셋 1375246 `getAvailablePath(d,h)`).
 *
 * 되돌리기가 없으므로 부르는 쪽이 안내를 띄운다(확인 창은 두지 않는다).
 *
 * @returns 옮긴 경로. 이미 그 폴더에 있어 옮기지 않았으면 `null` 이다.
 */
export async function moveFileTo(app: App, file: TFile, folder: string): Promise<string | null> {
	// 이미 그 폴더에 있으면 옮길 일이 없다 — 자기 이름을 겹친 것으로 세면 ` 1` 이 붙는다.
	if (folderOf(file.path) === folder) return null;

	await ensureFolder(app, folder);
	const path = availablePathIn(app, folder, file.basename, file.extension);
	await app.fileManager.renameFile(file, path);

	return path;
}

/** 경로의 파일 이름에서 확장자를 뗀 것 — 안내에 쓰는 이름이다(`TFile.basename` 과 같은 규칙). */
function basenameOf(path: string): string {
	const name = path.slice(path.lastIndexOf('/') + 1);
	const dot = name.lastIndexOf('.');

	return dot <= 0 ? name : name.slice(0, dot);
}

/** 경로의 폴더 — 이 모듈의 약속대로 볼트 최상위는 빈 문자열이다. */
function folderOf(path: string): string {
	const at = path.lastIndexOf('/');

	return at === -1 ? '' : path.slice(0, at);
}

/**
 * 그 폴더 안에서 쓸 수 있는 파일 경로 — 같은 이름이 있으면 코어처럼 `이름 1`·`이름 2` … 다(1.15.0 app.js 오프셋 1287630
 * `getAvailablePath`). 그 메서드는 d.ts 에 없어 공개 `getAbstractFileByPath`·`TFolder.children` 으로 같은 일을 한다.
 * 대소문자만 다른 이름도 겹친 것으로 센다 — 코어는 대소문자를 가리지 않고 찾고(`getAbstractFileByPathInsensitive`),
 * macOS 파일 시스템도 그렇다.
 */
export function availablePathIn(app: App, folder: string, basename: string, extension: string): string {
	const prefix = folder === '' ? '' : `${folder}/`;
	const suffix = extension === '' ? '' : `.${extension}`;
	const siblings = siblingNames(app, folder);
	const free = (name: string): boolean => !app.vault.getAbstractFileByPath(prefix + name) && !siblings.has(name.toLowerCase());

	let name = basename + suffix;
	for (let i = 1; !free(name) && i < 10000; i++) name = `${basename} ${i}${suffix}`;

	return prefix + name;
}

/** 그 폴더에 이미 있는 이름들(소문자). 폴더를 못 찾으면 비어 있다 — 그때는 경로 확인만으로 판정한다. */
function siblingNames(app: App, folder: string): Set<string> {
	const vault = app.vault as App['vault'] & { getRoot?: () => TFolder };
	const parent = folder === '' ? (typeof vault.getRoot === 'function' ? vault.getRoot() : null) : vault.getFolderByPath(folder);
	const names = new Set<string>();
	for (const child of parent?.children ?? []) names.add(child.name.toLowerCase());

	return names;
}

/** 창의 타이머. 팝아웃 창에서는 전역이 아니라 그 창의 것을 써야 한다 — 능력으로 확인한다. */
export type TimerHost = {
	setTimeout?: (handler: () => void, timeout: number) => number;
	clearTimeout?: (id: number) => void;
};

/**
 * 그룹 `+` 로 만든 새 파일을 **그 그룹의 폴더로 옮긴다**(공통-5). 파일 만들기는 코어(`createFileForView`)가
 * 하므로 만들어질 자리를 우리가 못 정한다 — 그래서 만들기 직전에 볼트의 `create` 를 지켜보다가 처음 오는
 * 파일을 계획의 폴더로 옮긴다. 표·타임라인과 칸반이 **이 하나**를 쓴다. 칸반 열의 `+` 에는 이 옮기기가 없어,
 * 폴더로 묶은 보드에서 만든 노트가 누른 열이 아닌 다른 열에 나타났다.
 */
export class NewItemFolderMove {
	private watch: EventRef | null = null;
	private timer = 0;

	/** @param win 타이머를 걸 창 — 뷰가 사는 창이다(팝아웃이면 그 창). 걸 때마다 다시 묻는다. */
	constructor(
		private readonly app: App,
		private readonly win: () => TimerHost | null | undefined
	) {}

	/** 다음에 만들어지는 파일을 `folder` 로 옮긴다. 1분 안에 안 오면 감시를 푼다. */
	arm(folder: string): void {
		this.disarm();

		// 볼트 최상위를 부르는 말은 코어를 따른다(설치본 1.13.7 의 새 노트 위치 설정 어휘).
		const where = folder === '' ? t('the vault folder') : folder;

		this.watch = this.app.vault.on('create', (file) => {
			/*
			 * 폴더가 만들어져도 같은 이벤트가 온다. **파일인지 본 뒤에 감시를 푼다** — 코어는 파일을 만들기
			 * 전에 폴더를 만들므로(app.js 오프셋 2450455), 먼저 풀면 그 폴더가 새로 생기는 상황에서만
			 * 항목이 엉뚱한 자리에 남는다(공통-5).
			 */
			if (!(file instanceof TFile) || !file.name) return;
			this.disarm();

			// 안 옮기면 그 그룹에 추가한 항목이 **다른 그룹에 나타난다**(확정 6).
			void this.moveInto(file, folder, where);
		});

		const win = this.win();
		if (typeof win?.setTimeout === 'function') this.timer = win.setTimeout(() => this.disarm(), 60000);
	}

	/** 감시를 푼다 — 만들기가 실패했을 때와 뷰가 내려갈 때(관2 — 뷰가 사라진 뒤에도 볼트 이벤트를 잡지 않게). */
	disarm(): void {
		if (this.watch) {
			this.app.vault.offref(this.watch);
			this.watch = null;
		}

		const win = this.win();
		if (this.timer && typeof win?.clearTimeout === 'function') win.clearTimeout(this.timer);
		this.timer = 0;
	}

	/** 그 폴더로 옮기고 어디로 갔는지 알린다(되돌리기가 없는 이동이라 확인 창 대신 안내다). */
	private async moveInto(file: TFile, folder: string, where: string): Promise<void> {
		try {
			await moveFileTo(this.app, file, folder);
			new Notice(t('Added to {{folder}}.', { folder: where }));
		} catch (error) {
			console.error('Bases Plus: moving the new item into its folder failed.', error);
		}
	}
}

/**
 * 그 폴더가 없으면 **단마다** 만든다. 폴더 경로는 `Projects/진행/마일스톤` 처럼 여러 단이 올 수 있고,
 * `createFolder` 는 이미 있으면 던진다(1.13.7 "Folder already exists.").
 */
export async function ensureFolder(app: App, folder: string): Promise<void> {
	let at = '';
	for (const part of folder === '' ? [] : folder.split('/')) {
		at = at === '' ? part : `${at}/${part}`;
		if (!app.vault.getFolderByPath(at)) await app.vault.createFolder(at);
	}
}

/**
 * 있는 항목을 **다른 그룹으로 옮긴다**(공통-1). 계획은 그룹 `+` 와 같은 것을 쓴다 — 속성 그룹이면 값을 쓰고,
 * 대상이 폴더(폴더 그룹이거나, 수식 그룹의 그룹 대상 속성이 폴더)면 파일을 계획의 폴더로 옮긴다.
 *
 * **값이 비어 있는 묶음("없음")으로는 옮기지 않는다** — 그것은 값을 지우는 일이라 되돌리기 없는 파괴가 되고,
 * 필요하면 그 칸을 비우는 편이 뜻이 분명하다. 판정은 `canMoveToGroup` 이 한다.
 *
 * @param key 그 그룹의 실제 키 값 — 목록 그룹이면 항목을 하나씩 심는다(`seedGroupValue`).
 * @returns 실제로 무엇이 바뀌었는가 — 안내는 이것으로 정한다(`placementNotice`).
 */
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

/** 옮기기의 결과. */
export interface GroupPlacement {
	/** 값을 썼거나 파일을 옮겼다. 이미 그 자리·그 값이면 거짓이다 — 그때는 안내하지 않는다. */
	changed: boolean;
	/** 같은 이름이 있어 이름을 비켜 옮겼으면 새 이름(` 1` 이 붙은 것). */
	renamedTo: string | null;
}

/**
 * 옮긴 뒤 띄울 안내. 아무것도 안 바뀌었으면 `null` 이다 — 이미 그 폴더에 사는 노트를 놓고 "옮겼습니다" 가 뜨면 거짓 안내다.
 * 이름이 바뀌었으면 새 이름을 함께 말한다 — 링크는 코어가 따라 고치지만 사용자는 이름이 바뀐 줄 모른다.
 *
 * @param group 화면의 그 묶음 이름(값이 빈 묶음이면 `없음`).
 */
export function placementNotice(placed: GroupPlacement, group: string): string | null {
	if (placed.renamedTo !== null) return t('Moved to {{group}} and renamed to {{name}}.', { group, name: placed.renamedTo });

	return placed.changed ? t('Moved to {{group}}.', { group }) : null;
}

/**
 * 이 그룹으로 항목을 옮길 수 있는가 — 넣을 방법이 있을 때다.
 *
 * 값이 비어 있는 묶음("없음")은 **자리(폴더)만으로 정해지는 기준일 때만** 옮긴다. 값을 써서 넣는 기준(태그·속성)이면
 * 그 묶음으로 가는 일이 곧 값을 지우는 일이라 되돌리기 없는 파괴가 되어 막는다. 수식으로 묶고
 * 그룹 대상 속성을 폴더로 고른 보드는 지울 값이 없다 — 그 묶음 노트들이 사는 폴더(대개 볼트 최상위)로 옮기는 것이 곧 그 묶음이다.
 */
export function canMoveToGroup(plan: GroupSeedPlan, groupId: string | null): boolean {
	if (groupId === null || !plan.canPlace) return false;
	if (groupId !== '') return true;

	return plan.folder !== null && !plan.writesValue;
}
