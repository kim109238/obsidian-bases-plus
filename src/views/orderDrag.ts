/**
 * 드래그로 순서를 바꾸는 **하나뿐인 패턴**. 행·그룹 헤딩·값 순서 대화상자가 전부 이것을 쓴다
 * (디자인 F3 — "드래그로 순서를 바꾸는 패턴이 플러그인 안에 하나만 있어야 한다").
 *
 * HTML5 `draggable` 이 아니라 **포인터 이벤트 + `setPointerCapture`** 다. 열 폭 조절이 이미 같은 방식이고
 * (`tableView.ts` `onResizeStart`), 마우스·터치·펜이 한 경로이며 팝아웃 창에서도 동작한다.
 * 공식 가이드에 HTML5 draggable 의 모바일 터치 동작 언급이 없다는 것도 같은 판단이다(개발 원칙 4절).
 */

export interface OrderSlot {
	el: HTMLElement;
	/** 저장에 그대로 나가는 식별자 — 행은 파일 경로, 그룹은 그룹 키 문자열, 값 목록은 값 문자열이다. */
	id: string;
	/**
	 * 슬롯이 여러 요소에 걸칠 때의 **아래 끝**. 그룹은 헤딩 하나가 아니라 헤딩 + 행들 + 푸터가 한 덩어리라,
	 * 이것이 없으면 "마지막 그룹 뒤"를 가리킬 때 표시자가 그 그룹의 **헤딩 바로 아래**(= 행들 위)에 선다
	 * — 마스터가 본 "표 맨 아래로 끌면 이동선이 안 그려진다"가 그 그림이다(액션 4).
	 */
	endEl?: HTMLElement;
}

export interface OrderDragHost {
	/** 드롭 표시자의 좌표 기준. `position: relative` 여야 한다. */
	containerEl: HTMLElement;
	indicatorEl: HTMLElement;
	/**
	 * 포인터 캡처를 쥘 요소 — **갱신에서 다시 붙지 않는 것**이어야 한다(보통 뷰 루트).
	 * 손잡이가 쥐면 렌더가 그 요소를 부모에 다시 붙이는 순간 실물 DOM 이 캡처를 암묵 해제하고,
	 * 그 뒤 이동·놓기가 오지 않아 **떼도 안 끝나는 드래그**가 된다(표-9 · 달력이 같은 사고를 먼저 겪었다).
	 * 없으면 손잡이가 쥔다 — 값 순서 대화상자처럼 다시 그리지 않는 목록은 그래도 된다.
	 */
	captureEl?: HTMLElement;
	/**
	 * 슬롯이 늘어선 방향. 기본은 세로(행·그룹·값 목록)이고, **가로**는 셀 안 알약처럼 옆으로 늘어선 것이다
	 * (표-3·표-8). 방향마다 모듈을 복사하지 않는다 — 판정·표시자·자동 스크롤이 이 값 하나로 갈린다.
	 */
	axis?: 'x' | 'y';
	/**
	 * 끌고 있는 항목과 **같은 묶음**의 슬롯들 — 위에서 아래 순서. 그룹·페이지 경계를 여기서 잘라 넘긴다.
	 * 그래서 다른 그룹 위에서는 드롭 표시자가 아예 서지 않는다(C4).
	 */
	slots(id: string): OrderSlot[];
	/** 놓았을 때 **한 번**. 끄는 동안 저장하면 `.base`(임베드에서는 호스트 노트)를 그만큼 다시 쓴다. */
	commit(ids: string[]): void;
	/**
	 * 슬롯이 하나뿐일 때도 시작할까. 순서만 보면 뜻이 없지만, 표의 행은 **다른 그룹으로 옮기는** 제스처가
	 * 같은 드래그에 얹혀 있어(공통-1) 그룹에 행이 하나여도 끌 수 있어야 한다.
	 */
	allowSingle?: () => boolean;
}

/** 포인터가 스크롤 영역 끝에서 이만큼 안쪽에 들어오면 자동 스크롤한다. */
const EDGE = 24;
const EDGE_STEP = 12;

interface Gesture {
	id: string;
	pointerId: number;
	handleEl: HTMLElement;
	slots: OrderSlot[];
	/** 지금 표시자가 서 있는 자리 — 슬롯 사이의 경계 번호(0..slots.length). */
	target: number;
	/** 드래그를 취소할 Escape 리스너. 놓거나 취소할 때 반드시 떼어 낸다. */
	detachKeys: () => void;
}

export class OrderDrag {
	private gesture: Gesture | null = null;

	constructor(private readonly host: OrderDragHost) {}

	get active(): boolean {
		return this.gesture !== null;
	}

	/**
	 * 손잡이를 눌렀다 — 또는 누른 채 문턱을 넘겼다(칸반 카드는 3px 움직여야 드래그라 pointermove 로 온다).
	 * 주 버튼이 아니거나 옮길 곳이 없으면 아무 일도 일어나지 않는다.
	 */
	start(id: string, handleEl: HTMLElement, evt: PointerEvent): void {
		if (!isPrimaryPress(evt) || this.gesture) return;

		const slots = this.host.slots(id);
		const from = slots.findIndex((slot) => slot.id === id);
		if (from === -1) return;
		if (slots.length < 2 && !this.host.allowSingle?.()) return;

		evt.preventDefault();
		// 헤딩을 끄는 것이 접기로 새지 않게 한다 — 손잡이가 pointerdown 을 소비한다(D2).
		evt.stopPropagation();

		this.gesture = {
			id,
			pointerId: evt.pointerId,
			handleEl,
			slots,
			target: from,
			detachKeys: this.watchEscape(handleEl),
		};

		handleEl.addClass('is-active');
		slots[from].el.addClass('is-being-dragged');
		capturePointer(this.host.captureEl ?? handleEl, evt.pointerId);
		this.moveIndicator(from);
	}

	/**
	 * 끄는 도중에 화면을 다시 그렸다 — 슬롯을 **id 로 다시 잡는다**. 요소 풀은 자리 기준이라 같은 요소가
	 * 다른 항목을 맡을 수 있어, 시작 시점에 굳어 둔 슬롯을 그대로 재면 엉뚱한 자리를 가리킨다.
	 * 끌던 항목이 사라졌으면(다른 페이지로 밀렸거나 필터에서 빠졌으면) 제스처를 접는다.
	 */
	refresh(): void {
		const gesture = this.gesture;
		if (!gesture) return;

		const slots = this.host.slots(gesture.id);
		if (slots.findIndex((slot) => slot.id === gesture.id) === -1) {
			this.finish();
			return;
		}

		gesture.slots.forEach((slot) => slot.el.removeClass('is-being-dragged'));
		gesture.slots = slots;
		gesture.target = Math.min(gesture.target, slots.length);
		slots.forEach((slot) => slot.el.toggleClass('is-being-dragged', slot.id === gesture.id));
		this.moveIndicator(gesture.target);
	}

	move(evt: PointerEvent): void {
		const gesture = this.gesture;
		if (!gesture || gesture.pointerId !== evt.pointerId) return;

		evt.preventDefault();

		const axis = this.host.axis ?? 'y';
		const at = axis === 'x' ? evt.clientX : evt.clientY;
		this.autoScroll(at, axis);

		const target = boundaryAt(gesture.slots, at, axis);
		if (target === gesture.target) return;

		gesture.target = target;
		this.moveIndicator(target);
	}

	/** 놓았다. 자리가 실제로 바뀌었을 때만 저장한다 — 누르기만 하고 놓으면 `.base` 를 건드리지 않는다. */
	end(evt: PointerEvent): void {
		const gesture = this.gesture;
		if (!gesture || gesture.pointerId !== evt.pointerId) return;

		const ids = reorder(gesture.slots, gesture.id, gesture.target);
		this.finish();

		if (ids) this.host.commit(ids);
	}

	/** Escape·pointercancel·언로드 — 원위치로 두고 저장하지 않는다(C3). */
	cancel(): void {
		if (this.gesture) this.finish();
	}

	/** 손잡이에 포커스를 둔 채 화살표 키. 한 칸 옮기고 **즉시** 저장한다(C3). */
	nudge(id: string, delta: number): boolean {
		const slots = this.host.slots(id);
		const from = slots.findIndex((slot) => slot.id === id);
		const to = from + delta;
		if (from === -1 || to < 0 || to >= slots.length) return false;

		const ids = slots.map((slot) => slot.id);
		ids.splice(from, 1);
		ids.splice(to, 0, id);
		this.host.commit(ids);

		return true;
	}

	private finish(): void {
		const gesture = this.gesture;
		if (!gesture) return;

		this.gesture = null;
		gesture.detachKeys();
		gesture.handleEl.removeClass('is-active');
		releasePointer(this.host.captureEl ?? gesture.handleEl, gesture.pointerId);
		gesture.slots.forEach((slot) => slot.el.removeClass('is-being-dragged'));
		this.host.indicatorEl.removeClass('is-active');
	}

	private moveIndicator(target: number): void {
		const { containerEl, indicatorEl } = this.host;
		const axis = this.host.axis ?? 'y';
		const at = boundaryOffset(containerEl, this.gesture?.slots ?? [], target, axis);
		if (at === null) return;

		indicatorEl.addClass('is-active');
		// 가로로 늘어선 것 사이에서는 표시자가 **세로 막대**다 — 자리도 left 로 잡는다.
		indicatorEl.setCssStyles(axis === 'x' ? { left: `${at}px` } : { top: `${at}px` });
	}

	/**
	 * 포인터 캡처가 잡혀 있어 키 이벤트는 손잡이로 오지 않는다 — 문서에서 받는다.
	 * 등록과 해제가 이 클래스 안에서 짝을 이루므로 밖으로 새지 않는다.
	 */
	private watchEscape(handleEl: HTMLElement): () => void {
		const doc = handleEl.ownerDocument as EscapeKeyHost | undefined;
		if (!doc || typeof doc.addEventListener !== 'function') return () => {};

		const onKey = (evt: KeyboardEvent): void => {
			if (evt.key !== 'Escape') return;

			evt.preventDefault();
			this.cancel();
		};

		doc.addEventListener('keydown', onKey, true);

		return () => {
			if (typeof doc.removeEventListener === 'function') doc.removeEventListener('keydown', onKey, true);
		};
	}

	/**
	 * 스크롤 영역 끝에서는 그 영역을 따라 스크롤한다(C3). 세로는 코어의 `.bases-view` 가 주체이고,
	 * 가로는 알약 칸처럼 **자기 자신이 스크롤 컨테이너**인 경우가 많아 컨테이너부터 훑는다.
	 */
	private autoScroll(at: number, axis: 'x' | 'y'): void {
		const scroller = scrollParent(this.host.containerEl, axis);
		if (!scroller) return;

		const box = rectOf(scroller);
		if (!box) return;

		if (axis === 'x') {
			if (at < box.left + EDGE) scroller.scrollLeft -= EDGE_STEP;
			else if (at > box.right - EDGE) scroller.scrollLeft += EDGE_STEP;
			return;
		}

		if (at < box.top + EDGE) scroller.scrollTop -= EDGE_STEP;
		else if (at > box.bottom - EDGE) scroller.scrollTop += EDGE_STEP;
	}
}

/**
 * 주 버튼으로 누르고 있는가. 누르는 순간(pointerdown)은 `button` 이 0 이다. 움직이다 시작하는 경우는
 * pointermove 라 **`button` 이 -1 이다** — 실물은 이동 중 버튼 변화가 없으면 -1 을 준다(Pointer Events 명세,
 * 실브라우저 실측 `pointermove b-1/bs1`). 그때는 지금 눌린 버튼 묶음(`buttons`)에서 주 버튼을 본다.
 * `button` 만 보면 칸반 카드 드래그가 실물에서 한 번도 시작되지 않는다(1.1 신규-1 "동작하지 않음").
 */
function isPrimaryPress(evt: PointerEvent): boolean {
	return evt.button === 0 || (evt.button === -1 && (evt.buttons & 1) === 1);
}

/**
 * 포인터가 지금 어느 경계에 있는지. 슬롯의 **가운데**를 넘으면 그 아래로 간다 —
 * 위에서 아래로 훑을 때 표시자가 한 칸씩 자연스럽게 내려간다.
 */
function boundaryAt(slots: OrderSlot[], at: number, axis: 'x' | 'y'): number {
	for (let i = 0; i < slots.length; i++) {
		const span = spanOf(slots[i], axis);
		if (!span) continue;

		if (at < (span.start + span.end) / 2) return i;
	}

	return slots.length;
}

/**
 * 슬롯이 실제로 차지하는 세로 범위. 그룹은 헤딩에서 시작해 **마지막 행(또는 그룹 푸터) 아래**에서 끝난다 —
 * 헤딩만 재면 그룹 하나가 30px 짜리로 보여, 그 아래 행들 위에서는 표시자가 계속 위쪽 경계에 머문다.
 */
function spanOf(slot: OrderSlot, axis: 'x' | 'y'): Span | null {
	const head = rectOf(slot.el);
	if (!head) return null;

	const tail = slot.endEl ? rectOf(slot.endEl) : null;

	if (axis === 'x') {
		const end = tail && tail.right > head.right ? tail.right : head.right;

		return { start: head.left, end };
	}

	const end = tail && tail.bottom > head.bottom ? tail.bottom : head.bottom;

	return { start: head.top, end };
}

/**
 * 경계 `target` 이 컨테이너 안에서 갖는 y. 슬롯이 없으면 null 이라 표시자를 건드리지 않는다.
 *
 * **스크롤 오프셋을 더해야 한다.** `getBoundingClientRect()` 는 지금 화면에 보이는 거리를 주는데,
 * 표시자는 `position: absolute` 라 그 `top` 이 **스크롤과 함께 움직이는 좌표계**에서 해석된다.
 * 그래서 스크롤된 목록에서는 잰 값이 `scrollTop` 만큼 작아 표시자가 그만큼 위에 그려진다
 * (헤드리스 실측: 스크롤 60 일 때 계산 60 · 실제 0 — 정확히 60px 어긋남).
 * 표의 행 컨테이너는 스스로 스크롤하지 않아 이 값이 0 이고, 값 순서 대화상자의 목록에서만 살아난다.
 */
function boundaryOffset(
	containerEl: HTMLElement,
	slots: OrderSlot[],
	target: number,
	axis: 'x' | 'y'
): number | null {
	const origin = rectOf(containerEl);
	if (!origin || slots.length === 0) return null;

	const at = Math.min(target, slots.length - 1);
	const span = spanOf(slots[at], axis);
	if (!span) return null;

	const scrolled = (containerEl as { scrollTop?: unknown; scrollLeft?: unknown })[
		axis === 'x' ? 'scrollLeft' : 'scrollTop'
	];
	const offset = typeof scrolled === 'number' ? scrolled : 0;
	const originAt = axis === 'x' ? origin.left : origin.top;

	// 마지막 경계는 그 슬롯의 **끝**이다 — 그룹이면 마지막 행 아래라 표시자가 표 맨 아래에 선다(액션 4).
	return Math.round((target >= slots.length ? span.end : span.start) - originAt) + offset;
}

/**
 * 새 순서. 자리가 그대로면 null 이라 호출부가 저장하지 않는다.
 * `target` 은 **원래 배열 기준의 경계**라, 자기 자리보다 뒤면 뽑아낸 만큼 한 칸 당겨진다.
 */
function reorder(slots: OrderSlot[], id: string, target: number): string[] | null {
	const ids = slots.map((slot) => slot.id);
	const from = ids.indexOf(id);
	if (from === -1) return null;

	const to = target > from ? target - 1 : target;
	if (to === from) return null;

	ids.splice(from, 1);
	ids.splice(to, 0, id);

	return ids;
}

interface Box {
	top: number;
	bottom: number;
	height: number;
	left: number;
	right: number;
}

/** 슬롯이 축 방향으로 차지하는 구간. 세로면 top~bottom, 가로면 left~right 다. */
interface Span {
	start: number;
	end: number;
}

/** 레이아웃이 없는 하네스에서는 0 이 나온다 — 그래도 계산이 터지지 않게 능력으로 확인한다. */
function rectOf(el: HTMLElement | undefined): Box | null {
	const measurable = el as { getBoundingClientRect?: () => Box } | undefined;
	if (typeof measurable?.getBoundingClientRect !== 'function') return null;

	const box = measurable.getBoundingClientRect();

	return typeof box?.top === 'number' ? box : null;
}

/**
 * Escape 를 받으려고 문서에서 쓰는 최소 표면. **하네스 요소에는 `ownerDocument` 가 없어** 능력으로 확인하고,
 * `Function` 대신 실제 시그니처를 적어 등록·해제 호출까지 타입이 산다.
 */
type EscapeKeyHost = {
	addEventListener?: (type: 'keydown', listener: (evt: KeyboardEvent) => void, capture: boolean) => void;
	removeEventListener?: (type: 'keydown', listener: (evt: KeyboardEvent) => void, capture: boolean) => void;
};

/**
 * 그 축으로 스크롤되는 가장 가까운 조상(자기 자신 포함). 세로는 우리 뷰에서 코어 `.bases-view` 이고,
 * 가로는 알약 칸처럼 컨테이너 자신인 경우가 많다.
 */
function scrollParent(el: HTMLElement, axis: 'x' | 'y'): HTMLElement | null {
	type Scrollable = HTMLElement & {
		scrollHeight?: number;
		clientHeight?: number;
		scrollWidth?: number;
		clientWidth?: number;
	};
	let current = el as Scrollable | null;

	while (current) {
		const size = axis === 'x' ? current.scrollWidth : current.scrollHeight;
		const view = axis === 'x' ? current.clientWidth : current.clientHeight;

		if (typeof size === 'number' && typeof view === 'number' && size > view) return current;

		current = current.parentElement;
	}

	return null;
}

function capturePointer(el: HTMLElement, pointerId: number): void {
	const target = el as { setPointerCapture?(id: number): void };
	if (typeof target.setPointerCapture === 'function') target.setPointerCapture(pointerId);
}

function releasePointer(el: HTMLElement, pointerId: number): void {
	const target = el as { releasePointerCapture?(id: number): void };
	if (typeof target.releasePointerCapture === 'function') target.releasePointerCapture(pointerId);
}
