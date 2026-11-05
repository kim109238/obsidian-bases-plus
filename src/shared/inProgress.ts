import type { BasesEntry, BasesPropertyId, BasesViewConfig } from 'obsidian';
// 값 읽기는 셀 편집기가 이미 격리해 둔 것을 쓴다 — 값 객체·빈 값 처리가 한 곳에만 있게(groupSeed 와 같은 이유).
import { readEditableValue } from '../views/cellEditor';

/**
 * 진행중이면 오늘까지 그린다 — 달력 칩과 타임라인 막대가 **같은 규칙**을 쓴다(1.1 달력-6).
 * 같은 데이터를 두 뷰가 다른 길이로 그리면 어긋나 보이므로 판정을 여기 한 곳에 둔다.
 *
 * 늘린 구간은 **실제 값이 아니다.** 그 끝을 끌면 종료 속성에 오늘 근처 날짜가 써지므로, 부르는 쪽은
 * `extended` 를 받아 끝단 손잡이를 감추고 그 구간을 점선으로 구분한다.
 */

/** 뷰 옵션 키. `.base` 에 그대로 적히므로 영어이고, 달력과 타임라인이 **같은 키**를 쓴다. */
export const IN_PROGRESS_PROPERTY_KEY = 'inProgressProperty';
export const IN_PROGRESS_VALUE_KEY = 'inProgressValue';

export interface InProgressRule {
	property: BasesPropertyId;
	value: string;
}

/** 둘 다 정해야 규칙이 선다 — 속성만 정하고 값이 비면 "아무 값이나"가 되어 종료 없는 항목이 전부 늘어난다. */
export function readInProgressRule(config: BasesViewConfig | undefined): InProgressRule | null {
	if (!config) return null;

	const property = readPropertyId(config, IN_PROGRESS_PROPERTY_KEY);
	const raw = config.get(IN_PROGRESS_VALUE_KEY);
	const value = typeof raw === 'string' ? raw.trim() : '';

	return property && value !== '' ? { property, value } : null;
}

export interface ResolvedEnd {
	/** 그릴 종료일. 종료 값이 없고 늘리지도 않으면 `null` 이라 부르는 쪽의 기본 동작(하루짜리·점)이 그대로 산다. */
	end: Date | null;
	/** 오늘까지 늘린 것인가. 실제 값이 아니므로 손잡이를 감추고 점선으로 구분한다. */
	extended: boolean;
}

/**
 * 늘리는 조건은 셋을 **모두** 만족할 때다.
 *
 * - 종료 값이 없다(있는데 시작보다 앞서는 값도 없는 것으로 본다 — 두 뷰의 기존 판정 그대로다)
 * - 시작이 오늘 이거나 그 전이다 — 앞으로 시작할 일을 오늘까지 늘리면 거꾸로 그려진다
 * - 상태 속성 값이 규칙의 값과 같다(앞뒤 공백과 대소문자는 무시한다 — 사람이 손으로 적는 값이다)
 */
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

/** `getAsPropertyId` 는 d.ts 공개지만 런타임이 낮으면 없을 수 있어 저장 값으로 떨어진다(뷰의 날짜 옵션과 같은 처리). */
function readPropertyId(config: BasesViewConfig, key: string): BasesPropertyId | null {
	try {
		return config.getAsPropertyId(key);
	} catch {
		const raw = config.get(key);

		return typeof raw === 'string' && raw !== '' ? (raw as BasesPropertyId) : null;
	}
}
