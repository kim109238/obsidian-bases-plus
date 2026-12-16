import type { BasesOptionGroup, BasesOptions, BasesPropertyId, BasesViewConfig } from 'obsidian';
import { t } from './i18n';

/**
 * 뷰 옵션 묶음 이름(1.2 요구 29) — 다섯 뷰가 **같은 이름**을 쓴다(팀 결정 7). 이름을 뷰마다 적으면 한쪽만 바뀐다.
 * 같은 키의 칸은 어느 뷰에서나 같은 묶음에 서고, 묶음은 어느 뷰에서나 **이 표의 차례**로 선다 — 뷰는 그중 쓰는 것만 고른다.
 *
 * 묶음은 옵션을 담는 그릇일 뿐이다. 코어는 묶음 안 칸도 그 칸의 키로 읽고 쓴다(설치본 1.15.1 app.js 오프셋 2201251 —
 * `items` 를 돌며 같은 렌더러에 넘기고 `e.get(x.key)`·`e.set(x.key, …)`) — `.base` 에 적히는 키와 값은 묶기 전과 같다.
 * 코어는 설정 화면을 열 때마다 묶음을 **접은 채** 세운다(같은 자리 `let T=!0` · `N.hide()`). 그래서 화면을 세우는 데
 * 꼭 정해야 하는 칸(날짜 속성·X 속성)과 가장 자주 바꾸는 칸(열기 방식), 보일 때는 그것 없이 옮기지 못하는 칸(그룹 대상
 * 속성)은 묶지 않고 맨 위에 둔다.
 *
 * `Layout` 은 쓰지 않는다 — 같은 설정 화면 맨 위 뷰 종류 칸의 이름이다(코어 `plugins.bases.label-view-layout`).
 */
export const OPTION_GROUPS = {
	/** 화면 전체의 보기 — 기간·쪽 나누기·높이 */
	display: 'Display',
	/** 항목(칩·카드·막대) 하나의 모습 — 색·제목 줄·막대 글자·속성 목록 */
	items: 'Items',
	/** 항목 안에서 그 자리에서 값을 고치는 칸 */
	editing: 'Editing',
	/** 표·타임라인 — 행과 그룹을 손으로 늘어놓기(1.2 3차) */
	order: 'Order',
	/** 그래프만 — 세로축 범위와 단위(1.2 3차) */
	yAxis: 'Y axis',
	/** 달력만 — 태스크 보이기 */
	tasks: 'Tasks',
	/** 타임라인만 — 나가는 링크·백링크 행(1.2 3차) */
	links: 'Links',
	/** 달력·타임라인 — 진행중 막대 규칙(같은 키) */
	inProgress: 'In progress',
} as const;

/** 옵션 묶음 하나(`BasesOptionGroup`, d.ts 공개 1.10.0). 이름은 화면 언어로 옮긴다. */
export function optionGroup(name: (typeof OPTION_GROUPS)[keyof typeof OPTION_GROUPS], items: BasesOptions[]): BasesOptionGroup<BasesOptions> {
	return { type: 'group', displayName: t(name), items };
}

/**
 * 속성 옵션 값 읽기. `getAsPropertyId` 는 d.ts 공개지만 **런타임이 낮으면 없을 수 있어** 저장 값으로 떨어진다.
 *
 * 뷰 안에서만 쓰던 처리인데 옵션 목록(`shouldHide`)과 공용 판정에서도 같은 값이 필요해 여기로 올렸다 —
 * 같은 자리를 네 곳에서 따로 읽으면 한 곳만 고쳐진 채 남는다.
 */
export function readConfigProperty(config: BasesViewConfig | undefined, key: string): BasesPropertyId | null {
	if (!config) return null;

	try {
		return config.getAsPropertyId(key);
	} catch {
		const raw = config.get(key);

		return typeof raw === 'string' && raw !== '' ? (raw as BasesPropertyId) : null;
	}
}
