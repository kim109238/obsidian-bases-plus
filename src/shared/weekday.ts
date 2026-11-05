/**
 * 요일 판정 — **달력과 타임라인이 같은 함수를 쓴다.**
 *
 * 원래 `calendarGrid.ts` 안에만 있었는데 타임라인이 주말 띠를 그리게 되면서(1.1 타임라인-3) 같은 규칙이
 * 두 곳에 생길 뻔했다. 같은 규칙이 두 벌이면 한쪽만 고쳐져 두 뷰가 다른 날을 주말로 칠하는 날이 온다.
 */

/** 주말은 토·일이다 — 첫 요일 옵션과 무관하다(무엇이 주말인지는 주가 어디서 시작하든 같다). */
export function isWeekend(date: Date): boolean {
	const day = date.getDay();

	return day === 0 || day === 6;
}
