import { setTooltip } from 'obsidian';
import { t } from '../shared/i18n';

/**
 * 뷰 껍데기 중 **표·달력이 똑같이 쓰는 두 줄** — 안내 띠와 오류 줄.
 *
 * 뷰마다 다시 만들면 같은 성격의 줄이 뷰마다 다른 문구·다른 여백을 갖게 된다. 요소를 만드는 자리가
 * 뷰마다 다르므로(표는 머리 위, 달력은 머리와 요일 줄 사이) 통째로 세우는 함수 하나가 아니라
 * **만들기와 갱신을 나눈 네 함수**로 둔다.
 */

/**
 * 기능이 조건 때문에 지금 동작하지 않을 때만 나오는 한 줄(표 A4). 오류가 아니라 상태 설명이다.
 */
export function createNoticeEl(parentEl: HTMLElement): HTMLElement {
	const el = parentEl.createDiv({ cls: 'bases-plus-notice' });
	el.hide();

	return el;
}

/**
 * 안내 문구는 **여기 한 곳에서** 옮긴다 — 문구를 만드는 층(`rowPlan`)이 계산 전용이라 번역을 들일 수 없다.
 * 이미 옮겨진 문구(그래프가 수를 끼워 조립한 것)는 사전에 없어 그대로 지나간다.
 */
export function syncNoticeEl(el: HTMLElement, notice: string | null): void {
	if (notice === null) {
		el.hide();
		el.setText('');
		return;
	}

	el.show();
	el.setText(t(notice));
}

export function createErrorEl(parentEl: HTMLElement): HTMLElement {
	const el = parentEl.createDiv({ cls: 'bases-plus-error' });
	el.hide();

	return el;
}

/**
 * 렌더가 실패했을 때. **루트 요소를 지우지 않는다** — 임베드 안 `.bases-view:empty` 는
 * `display: none` 이라 화면에서 흔적 없이 사라진다(임베드 함정 B).
 */
export function showViewError(el: HTMLElement): void {
	el.show();
	el.setText(t('Bases Plus could not render this view. Open the developer console for the reason.'));
}

/**
 * 그룹 `+` 를 쓸 수 있는지 맞춘다 — 표·타임라인 헤딩과 칸반 열 머리가 같은 모습·같은 말로 막힌다.
 * 못 쓰는 `+` 는 **왜 못 쓰는지**를 툴팁으로 말한다. 눌러 놓고 아무 일도 안 일어나는 것보다 처음부터 막는 편이 낫다.
 * `role="button"` 짜리라 `disabled` 프로퍼티가 없어 `aria-disabled` 와 키보드 차례로 같은 뜻을 만든다.
 *
 * @param disabledReason 막는 이유(옮긴 문구). `null` 이면 쓸 수 있다.
 */
export function syncGroupAddEl(addEl: HTMLElement, disabledReason: string | null): void {
	const enabled = disabledReason === null;

	addEl.toggleClass('is-disabled', !enabled);
	addEl.setAttr('aria-disabled', enabled ? 'false' : 'true');
	addEl.setAttr('tabindex', enabled ? '0' : '-1');
	// 툴팁 지연 — 코어 기본값은 1초이고 `0` 은 조용히 그 기본값으로 되돌아가, 공개 경로로 낼 수 있는 가장 빠른 값이 1 이다
	// (측정과 근거는 `graphView.ts` 의 같은 상수 주석).
	setTooltip(addEl, disabledReason ?? t('New item'), { delay: 1 });
}
