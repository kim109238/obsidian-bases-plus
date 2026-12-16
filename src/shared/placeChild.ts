/**
 * `parent` 안에서 `el` 을 `prev` 바로 뒤(없으면 맨 앞)에 세운다 — **이미 거기 있으면 옮기지 않는다.**
 *
 * 요소 풀을 계획 순서대로 다시 세우는 뷰(표·타임라인의 행, 달력의 주·칩)가 함께 쓴다. 붙어 있는 노드를 다시
 * 붙이는 것(`appendChild`)은 뽑았다 꽂는 것이라 브라우저가 두 가지를 잃는다(크로미움 149 실측).
 *   - 그 안의 포커스 — blur 가 나서 치던 편집기가 확정되며 닫혔다(1.2 요구 11)
 *   - 누른 채인 요소 — 누름과 뗌 사이에 옮겨지면 뗄 때 click 이 아예 오지 않아 칩을 눌러도 노트가 안 열렸다(1.2 요구 24)
 * 갱신마다 모든 요소를 다시 붙이던 것을 "제자리면 그대로" 로 바꾸면 순서가 같은 갱신에서는 아무것도 움직이지 않는다.
 */
export function placeAfter(parent: HTMLElement, el: HTMLElement, prev: Node | null): void {
	const next = prev ? prev.nextSibling : parent.firstChild;

	if (next !== el) parent.insertBefore(el, next);
}
