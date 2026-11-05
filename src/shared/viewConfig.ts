import type { BasesPropertyId, BasesViewConfig } from 'obsidian';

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
