'use strict';

// 옵시디언이 주입하는 모듈·DOM 확장의 최소 스텁. 번들을 실제로 require 해 돌리기 위한 검증 자산으로 plugin/test/ 에 둔다.

let idSeq = 0;

/** 지금 주 버튼이 눌린 포인터 — pointermove 의 `buttons` 를 실물처럼 내기 위해 누름·뗌을 따라간다. */
const pressedPointers = new Set();

/**
 * 이벤트 객체. **포인터 이벤트의 버튼 값은 실물 형상이다**(실브라우저 실측 — 이름 끌기·칸반 끌기 로그):
 *
 *   pointerdown  button 0 · buttons 1
 *   pointermove  button -1 · buttons 1(누른 채) 또는 0
 *   pointerup    button 0 · buttons 0      pointercancel  button 0 · buttons 0
 *
 * 예전 스텁은 모든 이벤트에 `button: 0` 을 줘서, pointermove 로 드래그를 시작하는 칸반이 `button !== 0` 에
 * 걸려 **실물에서는 한 번도 시작되지 않는** 결함을 초록으로 통과시켰다(1.1 신규-1). 테스트가 값을 넘기면 그 값이 이긴다.
 */
function makeEvent(type, evt) {
	const given = evt || {};
	const pointerId = given.pointerId !== undefined ? given.pointerId : 1;
	const buttons =
		type === 'pointerdown' ? { button: 0, buttons: 1 }
		: type === 'pointermove' ? { button: -1, buttons: pressedPointers.has(pointerId) ? 1 : 0 }
		: type === 'pointerup' || type === 'pointercancel' ? { button: 0, buttons: 0 }
		: { button: 0 };
	const event = Object.assign(
		{
			type,
			defaultPrevented: false,
			propagationStopped: false,
			preventDefault() { this.defaultPrevented = true; },
			stopPropagation() { this.propagationStopped = true; },
		},
		buttons,
		given
	);

	if (type === 'pointerdown' && event.button === 0) pressedPointers.add(pointerId);
	if (type === 'pointerup' || type === 'pointercancel') pressedPointers.delete(pointerId);

	return event;
}

/** 구획 사이에 눌림 상태가 새지 않게 비운다(run.cjs `resetStubs`). */
function resetPointers() {
	pressedPointers.clear();
}

class FakeEl {
	constructor(tag, cls) {
		this.tag = tag;
		this.id = ++idSeq;
		this.classes = new Set();
		this.children = [];
		this.parent = null;
		this.text = '';
		this.attrs = {};
		this.listeners = [];
		this.hidden = false;
		this.style = {};
		this.iconName = null;
		this.tooltip = null;
		/** 레이아웃이 없으므로 폭은 테스트가 직접 넣어 준다(열 폭 굳히기·자동 맞춤 검증용). */
		this.offsetWidth = 0;
		this.scrollWidth = 0;
		/** 안쪽 스크롤 컨테이너의 넘침을 계산할 때 쓴다(알약 칸 자동 폭). */
		this.clientWidth = 0;
		/** 세로 좌표 — 드래그가 드롭 자리를 정할 때 쓴다. 실물도 레이아웃 전에는 전부 0 이다. */
		this.offsetTop = 0;
		this.offsetHeight = 0;
		/**
		 * 가로 좌표. 실물 rect 는 `left`·`right` 를 늘 갖고 요소마다 다르다 — 0 으로 고정해 두면
		 * **가로로 늘어선 것의 순서 판정**(알약 차례 바꾸기)이 하네스에서 전부 같은 자리로 뭉쳐
		 * 검사가 성립하지 않는다. 세로와 같은 방식으로 테스트가 심는다.
		 */
		this.offsetLeft = 0;
		/**
		 * 스크롤 위치. 실물에서는 늘 있는 값이고, 스크롤된 목록 위에 절대 배치 요소를 세울 때
		 * 좌표가 이만큼 어긋난다(헤드리스 실측). 없는 것으로 두면 그 계산이 스텁에서만 다른 가지를 탄다.
		 */
		this.scrollTop = 0;
		this.captured = null;
		// 실물 입력 요소는 만들어진 순간부터 value 가 빈 문자열이다 — undefined 로 두면 아직 아무것도 안 친
		// 입력칸을 읽는 코드가 스텁에서만 터진다(목록 편집기의 빈 입력칸 Backspace).
		if (tag === 'input' || tag === 'textarea') this.value = '';
		if (cls) String(cls).split(/\s+/).filter(Boolean).forEach((c) => this.classes.add(c));
	}

	_child(tag, arg) {
		let cls = '';
		let text = '';
		let attr = null;
		// `type` 은 `DomElementInfo` 의 최상위 필드다(d.ts 공개) — 실물은 이것을 속성으로 심는다.
		// 안 받으면 `createEl('input', { type: 'color' })` 이 스텁에서만 타입 없는 입력이 된다.
		let type = null;
		if (typeof arg === 'string') cls = arg;
		else if (arg && typeof arg === 'object') {
			cls = Array.isArray(arg.cls) ? arg.cls.join(' ') : arg.cls || '';
			text = arg.text || '';
			attr = arg.attr || null;
			type = arg.type || null;
		}
		const el = new FakeEl(tag, cls);
		if (text) el.text = text;
		if (type) el.attrs.type = type;
		if (attr) Object.assign(el.attrs, attr);
		el.parent = this;
		this.children.push(el);
		return el;
	}

	createDiv(arg) { return this._child('div', arg); }
	createSpan(arg) { return this._child('span', arg); }
	createEl(tag, arg) { return this._child(tag, arg); }

	/**
	 * SVG 요소. **실물은 HTML 요소와 표면이 다르다** — 옵시디언 DOM 확장(1.13.6 `enhance.js`)은
	 * `show`·`hide`·`on`·`isShown` 을 `HTMLElement.prototype` 에만 걸고 `SVGElement.prototype` 에는
	 * `setCssStyles`·`setCssProps` 둘만 건다(헤드리스 실측 — 대조군 div 에는 전부 있다).
	 * 스텁이 이 차이를 안 흉내 내면 SVG 에 `hide()` 를 부르는 코드가 하네스만 통과하고 실물에서 터진다.
	 */
	createSvg(tag, arg) {
		const el = this._child(tag, arg);
		el.svg = true;

		return el;
	}

	appendChild(el) {
		/*
		 * **이미 붙어 있는 노드를 다시 붙이는 것은 뽑았다 꽂는 것이다.** 실물 DOM 은 그때 그 서브트리가
		 * 쥐고 있던 포인터 캡처를 암묵적으로 놓아 준다(lostpointercapture) — 그 뒤의 pointermove·pointerup 은
		 * 그 요소로 안 온다. 갱신마다 요소를 다시 append 하는 우리 구조에서는 드래그가 그 순간 끊긴다.
		 * 스텁이 이걸 흉내 내지 않으면 "떼도 안 끝나는 드래그"가 하네스를 그냥 통과한다(마스터 4차 4·5번).
		 */
		this.insertBefore(el, null);
		return el;
	}

	/**
	 * 실물 DOM 표준. `ref` 앞에 넣고, null 이면 맨 뒤다. 붙어 있는 노드면 **옮기기**다 — 실물은 그때 그 서브트리의
	 * 포인터 캡처를 놓고(위 appendChild) **그 안의 포커스를 blur 한다**(크로미움 149 CDP 실측 — 포커스된 입력이 든
	 * 행을 같은 부모에 다시 append 하자 blur, activeElement BODY). 1.1 까지 이 blur 는 "알려진 빈틈"으로 막아 뒀다 —
	 * 표가 갱신마다 행을 다시 붙여 기존 검사 3건([20]·[104])이 실물 동작대로 빨개졌기 때문이다. 1.2 요구 11 에서
	 * 행 세우기를 "제자리면 옮기지 않는다"로 고치며 빈틈을 닫았다. 다시 관대하게 두면 그 결함이 하네스를 통과한다.
	 */
	insertBefore(el, ref) {
		// 실물 사양 그대로 — 자기 앞에 넣으라면 자기 다음 형제 앞이다(그래도 옮기기라 blur 는 난다).
		if (ref === el) ref = el.nextSibling;
		if (el.parent) {
			el.blurIfFocusedWithin();
			el.parent.children = el.parent.children.filter((c) => c !== el);
			el.releaseCaptureTree();
		}
		el.parent = this;
		const at = ref ? this.children.indexOf(ref) : -1;
		if (at === -1) this.children.push(el);
		else this.children.splice(at, 0, el);
		return el;
	}

	/** 실물 DOM 표준 표면 — 행 세우기가 "이미 제자리인가"를 이웃으로 본다. */
	get parentNode() { return this.parent; }
	get firstChild() { return this.children[0] || null; }
	get nextSibling() {
		if (!this.parent) return null;
		const kids = this.parent.children;
		return kids[kids.indexOf(this) + 1] || null;
	}
	/** 실물 DOM 표준 — 자기 자신도 포함한다. */
	contains(other) {
		for (let el = other; el; el = el.parent) if (el === this) return true;
		return false;
	}

	/**
	 * **포커스는 문서에 하나뿐이다.** 실물은 다른 요소에 포커스를 주면 앞의 것에서 blur 가 나고, 포커스를 쥔
	 * 요소를 트리에서 떼어도 blur 가 난다(크로미움 149 CDP 실측 — 포커스된 입력을 부모에서 비우자 blur 가 오고
	 * activeElement 가 BODY 로 떨어졌다). 스텁이 이것을 안 흉내 내면 "편집 입력으로 포커스가 옮겨 가며
	 * 상시 입력칸이 blur 되는" 경로가 하네스에서만 안 돌아, 그 blur 가 편집 상태를 푸는 결함을 못 잡는다(표-4).
	 * 포커스 자리는 `resetStubs()` 가 구획마다 새로 만드는 `document` 에 둔다.
	 */
	blurIfFocusedWithin() {
		const doc = global.document;
		const active = doc && doc.activeElement;
		if (!active) return;

		for (let el = active; el; el = el.parent) {
			if (el === this) {
				active.blur();
				return;
			}
		}
	}

	/** 자기와 하위가 쥔 포인터 캡처를 놓는다 — 실물의 암묵 해제와 같은 자리. */
	releaseCaptureTree() {
		if (this.captured !== null) {
			const id = this.captured;
			this.captured = null;
			this.dispatch('lostpointercapture', { pointerId: id });
		}
		this.children.forEach((child) => child.releaseCaptureTree());
	}

	empty() {
		// 떼기 **전에** blur 를 낸다 — 실물도 노드를 떼는 단계에서 blur 를 보내고, 그 처리기는 아직 붙은 트리를 본다.
		this.children.forEach((c) => c.blurIfFocusedWithin());
		this.children.forEach((c) => { c.parent = null; });
		this.children = [];
		this.text = '';
	}
	remove() {
		this.blurIfFocusedWithin();
		if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
		this.parent = null;
	}
	detach() { this.remove(); }

	addClass(...cls) { cls.forEach((c) => this.classes.add(c)); }
	removeClass(...cls) { cls.forEach((c) => this.classes.delete(c)); }
	hasClass(c) { return this.classes.has(c); }
	toggleClass(c, on) { if (on) this.classes.add(c); else this.classes.delete(c); }

	setText(t) { this.text = String(t); this.children = []; }
	/** 실제 DOM 과 같이 하위 텍스트를 모두 이어 준다 — 편집 시작값이 이 값으로 잡힌다. */
	get textContent() { return this.text || this.children.map((c) => c.textContent).join(''); }
	/**
	 * 입력 요소용 최소 표면. 앞서 포커스를 쥔 요소는 blur 된다(위 `blurIfFocusedWithin` 주석). 실물처럼 옵션(`preventScroll`)을 받고
	 * 마지막 옵션을 남긴다 — 스크롤은 흉내 내지 않으니 "칸을 밀지 말라고 했는가" 는 이것으로 본다(알약 칸 `refocus`).
	 */
	focus(options) {
		const doc = global.document;
		const previous = doc && doc.activeElement;
		if (previous && previous !== this && previous.focused) previous.blur();
		if (doc) doc.activeElement = this;
		this.focused = true;
		this.focusOptions = options || null;
		this.dispatch('focus');
	}
	/** 실물처럼 blur 이벤트까지 낸다 — 코드가 blur() 로 편집을 끝내는 경로가 있다. */
	blur() {
		const doc = global.document;
		if (doc && doc.activeElement === this) doc.activeElement = null;
		this.focused = false;
		this.dispatch('blur');
	}
	select() { this.selected = true; }
	/** 날짜 입력의 달력 — 실제로 못 띄우니 호출만 기록한다. */
	showPicker() { this.pickerShown = true; }
	setAttr(k, v) { this.attrs[k] = v; }
	getAttr(k) { return this.attrs[k]; }
	/**
	 * 실물 요소가 늘 갖는 DOM 표준 표면. 옵시디언 헬퍼(`setAttr`)만 두면 표준 쪽을 쓰는 코드가
	 * **스텁에서만 터진다** — 속성 줄의 툴팁을 떼는 호출이 그랬다(렌더가 통째로 실패했다).
	 */
	setAttribute(k, v) { this.attrs[k] = v; }
	getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
	removeAttribute(k) { delete this.attrs[k]; }

	/**
	 * 실물은 레이아웃이 없어도 이 메서드를 늘 갖고 0 을 돌려준다 — 없는 것으로 두면 드래그 계산이
	 * 스텁에서만 다른 가지를 탄다. 테스트는 offsetTop·offsetHeight 를 심어 실제 좌표를 흉내 낸다.
	 */
	getBoundingClientRect() {
		return {
			top: this.offsetTop,
			bottom: this.offsetTop + this.offsetHeight,
			height: this.offsetHeight,
			left: this.offsetLeft,
			right: this.offsetLeft + this.offsetWidth,
			width: this.offsetWidth,
		};
	}
	/**
	 * 실물은 `CSSStyleDeclaration` 에 그대로 대입한다 — 그래서 **커스텀 속성(`--x`)은 조용히 무시된다.**
	 * 스텁이 받아 주면 화면에서만 죽는 버그를 하네스가 통과시킨다(옵시디언이 `setCssProps` 를 따로 둔 이유).
	 */
	setCssStyles(s) {
		Object.keys(s).forEach((name) => {
			if (name.startsWith('--')) return;
			this.style[name] = s[name];
		});
	}

	/** 커스텀 속성 전용 통로(d.ts 공개). 실물은 `style.setProperty` 를 부른다. */
	setCssProps(props) { Object.assign(this.style, props); }

	/**
	 * **실물 그대로다**(1.15.0 asar enhance.js — `HTMLElement.prototype.hide`·`show`). 감추기는 `style.display` 만
	 * 바꾸고 원래 값은 `data-display` 속성에 맡긴다. **`hidden` 은 건드리지 않는다** — 실물에서 `el.hidden` 은
	 * `hide()` 뒤에도 거짓이다. 예전 스텁은 `hidden = true` 를 세워, `.hidden` 으로 감춤을 판정하는 코드가
	 * 하네스에서만 맞았다(타임라인 축 범위·그래프 휠 가로채기가 실물에서만 어긋났다). 검사는 `style.display` 를 본다.
	 */
	hide() {
		this._htmlOnly('hide');
		const display = this.style.display;
		if (display === 'none') return;

		this.style.display = 'none';
		if (display) this.setAttribute('data-display', display);
		else this.removeAttribute('data-display');
	}

	show() {
		this._htmlOnly('show');
		if (this.style.display !== 'none') return;

		this.style.display = this.getAttribute('data-display') || '';
		this.removeAttribute('data-display');
	}

	/** SVG 에는 없는 헬퍼를 부르면 실물처럼 터진다(위 `createSvg` 주석의 실측). */
	_htmlOnly(name) {
		if (this.svg) throw new TypeError(`stub: <${this.tag}> 는 SVG 라 ${name}() 이 없다 (HTMLElement.prototype 전용)`);
	}

	/** 폭 조절이 잡는 포인터. 실제 캡처는 없고 호출만 기록한다. */
	setPointerCapture(id) { this.captured = id; }
	releasePointerCapture(id) { if (this.captured === id) this.captured = null; }

	addEventListener(type, cb) { this.listeners.push({ type, cb }); }
	removeEventListener(type, cb) { this.listeners = this.listeners.filter((l) => !(l.type === type && l.cb === cb)); }

	/**
	 * 이 요소 하나에만 쏜다(캡처를 쥔 루트에 직접 쏘는 용도). 기본값은 "수식어 없는 주 버튼 클릭" 이고,
	 * 포인터 이벤트의 `button`·`buttons` 는 실물 형상을 따른다(`makeEvent`).
	 */
	dispatch(type, evt) {
		const event = makeEvent(type, evt);
		this.listeners.filter((l) => l.type === type).forEach((l) => l.cb(event));
		return event;
	}

	/**
	 * 실물처럼 **위로 전파**한다 — 같은 이벤트 객체가 대상에서 조상으로 올라가고 `stopPropagation` 이면 멈춘다.
	 * 드래그처럼 여러 층(우리 뷰 루트 → 코어 `.bases-view`)이 같은 이벤트를 차례로 보고 `defaultPrevented` 로
	 * 물러서는 계약은 전파가 있어야 재현된다 — 요소 하나에만 쏘면 누가 먼저 받는지가 검사에서 사라진다.
	 */
	bubble(type, evt) {
		const event = makeEvent(type, Object.assign({ target: this }, evt || {}));
		for (let el = this; el && !event.propagationStopped; el = el.parent) {
			event.currentTarget = el;
			el.listeners.filter((l) => l.type === type).forEach((l) => l.cb(event));
		}
		return event;
	}

	/**
	 * 실물 요소가 늘 갖는 표면 둘. 없는 것으로 두면 이걸 쓰는 코드가 스텁에서만 다른 가지를 탄다 —
	 * 달력의 끝단 드래그가 칸 폭을 재는 경로가 그랬다(하네스는 통과하고 실물만 동작).
	 */
	get parentElement() { return this.parent; }
	/**
	 * 실물 요소는 늘 문서를 안다. 없는 것으로 두면 문서에 리스너를 거는 코드가 **조용히 아무것도 안 한다** —
	 * 끄는 중 Esc 취소가 그 경로라 하네스에서 검증조차 안 됐다(4차). `defaultView` 는 노드에 없어
	 * undefined 이고, 그걸 쓰는 코드는 전부 능력 확인 뒤 폴백을 갖는다.
	 */
	get ownerDocument() { return global.document || null; }
	/** 클래스 셀렉터(`.foo`)만 다룬다 — 우리 코드가 쓰는 형태가 그것뿐이다. */
	querySelector(selector) {
		const cls = String(selector).replace(/^\./, '');
		return this.children.reduce((hit, child) => hit || (child.classes.has(cls) ? child : child.querySelector(selector)), null);
	}

	/**
	 * 실물 요소가 늘 갖는 표면. 없는 것으로 두면 이걸 쓰는 코드가 **조용히 아무것도 안 한다** —
	 * 우리 `isInside()` 계열이 전부 능력 확인(`typeof el.closest === 'function'`)을 거치기 때문에
	 * 스텁에 없으면 가드가 항상 거짓이 되어 검사를 그냥 통과한다(0828 모달 커맨드 가드가 그 자리다).
	 * `querySelector` 와 같은 범위 — 클래스 셀렉터만 다루고 쉼표로 여럿을 받는다.
	 */
	closest(selector) {
		const wanted = String(selector).split(',').map((s) => s.trim().replace(/^\./, '')).filter(Boolean);
		for (let el = this; el; el = el.parent) {
			if (wanted.some((cls) => el.classes.has(cls))) return el;
		}
		return null;
	}

	/** 실물 DOM 표준. 코어 `View.addAction` 이 액션 묶음 맨 앞에 넣을 때 쓴다(app.js 오프셋 1083488). */
	prepend(el) {
		// 옮기기다 — 실물처럼 그 안의 포커스가 blur 된다(insertBefore 주석).
		return this.insertBefore(el, this.firstChild);
	}

	/** 하위 트리에서 클래스로 찾기 — 검증용. */
	find(cls) {
		if (this.classes.has(cls)) return this;
		for (const c of this.children) { const hit = c.find(cls); if (hit) return hit; }
		return null;
	}

	findAll(cls, acc) {
		acc = acc || [];
		if (this.classes.has(cls)) acc.push(this);
		this.children.forEach((c) => c.findAll(cls, acc));
		return acc;
	}

	countNodes() { return this.children.reduce((n, c) => n + 1 + c.countNodes(), 0); }
}

class Component {
	constructor() { this._registered = []; this._domEvents = []; this._children = []; }
	register(cb) { this._registered.push(cb); }
	registerEvent(ref) { this._registered.push(() => ref); }
	/**
	 * **옵션까지 넘긴다** — 실물 `registerDomEvent(t,e,i,r){t.addEventListener(e,i,r),…}`(1.15.0 app.js 오프셋 833953).
	 * 버리면 `{ capture: true }` 로 건 리스너가 실브라우저 검사에서 버블 단계로 돌아, 코어 링크 리스너보다 **늦게**
	 * 불린다 — 이름 링크 클릭을 캡처로 먼저 받는 계약을 진짜 브라우저에서 잴 수 없었다.
	 */
	registerDomEvent(el, type, cb, options) { this._domEvents.push({ el, type, cb, options }); el.addEventListener(type, cb, options); }
	addChild(c) { this._children.push(c); return c; }
	unload() {
		this._domEvents.forEach(({ el, type, cb, options }) => el.removeEventListener(type, cb, options));
		this._registered.forEach((cb) => cb());
		if (typeof this.onunload === 'function') this.onunload();
	}
}

/**
 * 실물 `TFile` 은 `stat`(ctime·mtime·size)을 늘 갖는다(d.ts `TAbstractFile` → `TFile.stat`).
 * 없는 것으로 두면 수정 시각으로 캐시를 무효화하는 코드가 스텁에서만 다른 가지를 탄다 —
 * 달력 태스크 수집이 그 경로다(파일이 안 바뀌면 본문을 다시 읽지 않는다).
 */
/**
 * **실물 파일은 이름 조각을 늘 갖는다** — `path`·`name`·`basename`·`extension` 이 그것이다(d.ts 공개).
 * 빈 껍데기로 두면 그 조각을 읽는 코드(이름순 정렬 등)가 스텁에서만 `undefined` 로 터진다.
 * 경로를 안 주는 기존 호출(`new TFile()`)도 그대로 살아 있게 기본값을 빈 문자열로 둔다.
 */
class TFile {
	constructor(path) {
		this.stat = { ctime: 0, mtime: 0, size: 0 };
		this.path = path || '';
		this.name = this.path.slice(this.path.lastIndexOf('/') + 1);
		const dot = this.name.lastIndexOf('.');
		this.basename = dot === -1 ? this.name : this.name.slice(0, dot);
		this.extension = dot === -1 ? '' : this.name.slice(dot + 1);
	}
}


/**
 * 폴더도 실물처럼 **다른 클래스**다 — `create` 이벤트는 폴더에도 오고, 우리 코드는 `instanceof TFile` 로
 * 그 둘을 가른다. 폴더를 파일과 같은 모양으로 두면 그 판정이 하네스에서 늘 참이 되어 의미를 잃는다.
 */
class TFolder {
	constructor(path) {
		this.path = path || '';
		this.name = this.path.slice(this.path.lastIndexOf('/') + 1);
		this.children = [];
	}
	/** 실물과 같은 규칙 — 볼트 최상위 폴더의 경로는 빈 문자열이 아니라 `/` 다(1.15.0 app.js 오프셋 1278616). */
	isRoot() { return this.path === '/'; }
}

/**
 * 실물 형상에 맞춘다 — 1.13.4 app.js 오프셋 2488870 의 기반 클래스 생성자는 `app`·`queryController`·
 * `allProperties` 만 세운다. **`config` 와 `data` 는 여기서 안 세운다.**
 * 컨트롤러가 팩토리를 부른 다음 줄에서 `view.config = ...` 를 붙이고(오프셋 2500709),
 * `data` 는 갱신 때마다 `view.data = new BasesQueryResult(...)` 로 갈아 끼운 뒤 `onDataUpdated()` 를 부른다
 * (오프셋 2502560). 스텁이 생성자에서 config 를 세워 두면 생성자 안 config 접근 버그를 못 잡는다.
 */
class BasesView extends Component {
	constructor(controller) {
		super();
		this.queryController = controller;
		this.app = controller.app;
		this.allProperties = [];
	}

	/**
	 * 공개 API(d.ts `@since 1.10.2` · `Promise<void>`). 실물은 새 노트 메뉴를 띄우고 코어가 자리를 정하는데
	 * (app.js 오프셋 2450455), 하네스가 잡아야 하는 것은 **그 순서**다.
	 *
	 * 1. 폴더를 정한다 — 테스트가 `app.newFilePlan` 으로 코어의 결정을 심는다(템플릿 → newItemFolder →
	 *    필터 유도 → 기본 위치의 결과값이라고 보면 된다)
	 * 2. 그 폴더가 없으면 만들고 **폴더에 대한 `create`** 를 쏜다
	 * 3. 마크다운 파일을 만들고 **파일에 대한 `create`** 를 쏜다
	 * 4. 프론트매터는 코어가 필터에서 유도한 값(`plan.derived`)을 먼저 넣고 **그다음** 우리 콜백을 돌린다
	 *
	 * 콜백만 부르고 이벤트를 안 쏘던 예전 스텁은 2·3을 통째로 건너뛰어, 폴더 이벤트가 우리 감시를 먼저 푸는
	 * 결함(공통-5)을 초록으로 통과시켰다(0828 추가 조사 2-6).
	 */
	async createFileForView(baseFileName, frontmatterProcessor) {
		const plan = this.app.newFilePlan || {};
		const vault = this.app.vault;
		const folders = vault.folders || (vault.folders = {});
		const files = vault.files || (vault.files = {});
		const folderPath = plan.folder || '';

		if (folderPath !== '' && !folders[folderPath]) {
			folders[folderPath] = new TFolder(folderPath);
			vault.trigger('create', folders[folderPath]);
		}

		const name = baseFileName || plan.name || 'Untitled';
		const file = new TFile();
		file.basename = name;
		file.name = `${name}.md`;
		file.extension = 'md';
		file.path = folderPath === '' ? file.name : `${folderPath}/${file.name}`;
		files[file.path] = file;
		vault.trigger('create', file);

		// 코어 유도 값이 먼저다 — 우리 콜백이 같은 키를 덮는다는 전제가 여기서 드러난다.
		const frontmatter = Object.assign({}, plan.derived);
		if (frontmatterProcessor) frontmatterProcessor(frontmatter);
		BasesView.created.push({ baseFileName, frontmatter, file });
	}
}
BasesView.created = [];

/**
 * 코어와 같은 DOM 을 만든다 — X → 헤더(제목) → 본문 순(app.js 오프셋 1131131).
 *
 * 래퍼 `.modal-header` 를 빼면 두 가지가 실물과 달라져 검수를 통과시켜 놓고 실물은 안 고쳐진다:
 * ①`.modal-header` 의 `margin-bottom: 0.75em`(11.25px) 팬텀 여백이 재현되지 않는다
 * ②`.modal-title` 이 `.modal` 직속 flex 항목이 되어 `margin-inline: auto` 가 가로 중앙 정렬로 먹는다.
 * 닫기 버튼 클래스도 실물과 같아야 한다 — 플러그인 Modal 이 만드는 것은 `.modal-header-button` 이다.
 */
/**
 * 쿼리 결과 — **형상이 실물과 같아야 한다.** 1.13.4 는 `data` 만 인스턴스 소유이고 `properties` 와
 * `groupedData` 는 **프로토타입의 non-enumerable getter** 다
 * (`Object.defineProperty(e.prototype,"groupedData",{get:...,enumerable:!1})`).
 *
 * 이 차이가 실물에서만 나는 버그를 만든다 — 결과 객체를 `{...result}` 로 얕게 베끼면 프로토타입이 끊겨
 * 두 getter 가 통째로 사라진다. 스텁을 평범한 객체로 두면 그 사고가 하네스를 그냥 통과한다.
 */
class BasesQueryResult {
	constructor(data, properties, groupedData) {
		this.data = data || [];
		this._properties = properties || [];
		this._groupedData = groupedData || null;
	}
}
Object.defineProperty(BasesQueryResult.prototype, 'properties', {
	get() { return this._properties; },
	enumerable: false,
	configurable: true,
});
Object.defineProperty(BasesQueryResult.prototype, 'groupedData', {
	get() {
		// 실물도 그룹 기준이 없으면 키 없는 묶음 하나를 준다(d.ts 주석과 같은 계약).
		return this._groupedData || [{ key: null, hasKey: () => false, entries: this.data }];
	},
	enumerable: false,
	configurable: true,
});

/**
 * 키 스코프 — 코어 `Scope` 와 같은 판정이다(1.15.1 app.js 오프셋 1129301 `handleKey`, 1131397 `getModifiers`).
 * 등록 차례대로 훑어 **처음 맞는 항목이 답한다**. 키가 정해진 항목이 맞으면 그 함수가 undefined 를 돌려줘도
 * 부모로 넘기지 않는다 — 그래서 모달의 Esc 는 코어가 생성자에서 먼저 등록한 것이 늘 이긴다.
 */
class Scope {
	constructor(parent) { this.parent = parent; this.keys = []; }
	register(modifiers, key, func) {
		const handler = { scope: this, modifiers: modifiers ? Scope.compileModifiers(modifiers) : null, key, func };
		this.keys.push(handler);
		return handler;
	}
	unregister(handler) { this.keys = this.keys.filter((item) => item !== handler); }
	handleKey(evt, info) {
		for (const item of this.keys) {
			if (item.modifiers !== null && item.modifiers !== info.modifiers) continue;
			if (item.key && item.key !== info.vkey && !(info.key && item.key.toLowerCase() === info.key.toLowerCase())) continue;
			const result = item.func(evt, info);
			if (result !== undefined || item.key !== null || item.modifiers !== null) return result;
		}
		if (this.parent) return this.parent.handleKey(evt, info);
	}
	static compileModifiers(list) { return list.slice().sort().join(','); }
	/** 키보드 이벤트의 수식 키 — 코어 키맵이 스코프에 넘기는 `modifiers` 값이다. */
	static getModifiers(evt) {
		const list = [];
		if (evt.ctrlKey) list.push('Ctrl');
		if (evt.metaKey) list.push('Meta');
		if (evt.altKey) list.push('Alt');
		if (evt.shiftKey) list.push('Shift');
		return Scope.compileModifiers(list);
	}
}

/**
 * 닫히는 길도 실물과 같게 둔다 — 코어 `Modal`(공개 이름 `Modal:()=>ei`, 1.15.1 오프셋 2414771)은 생성자에서
 * `scope.register([], "Escape", this.onEscapeKey.bind(this))` 하고(오프셋 1196606), `onEscapeKey` 는
 * `defaultPrevented` 만 보고 닫는다(오프셋 1199220). 열 때 키맵에 스코프를 올리고 닫을 때 내린다(오프셋 1197936).
 * 이 길이 없던 스텁은 **"남이 쏜 가짜 Esc 가 모달을 닫는다"** 를 하네스에서 절대 못 냈다(1.2 항목 2·3).
 * 키맵(`app.keymap`)은 실브라우저 부트가 세운다. 노드 검사에는 없어서 그 자리를 건너뛴다.
 */
class Modal {
	constructor(app) {
		this.app = app;
		this.scope = new Scope();
		this.scope.register([], 'Escape', this.onEscapeKey.bind(this));
		this.containerEl = new FakeEl('div', 'modal-container');
		this.modalEl = this.containerEl.createDiv('modal');
		this.closeButtonEl = this.modalEl.createDiv('modal-header-button mod-raised clickable-icon');
		this.headerEl = this.modalEl.createDiv('modal-header');
		this.titleEl = this.headerEl.createDiv('modal-title');
		this.contentEl = this.modalEl.createDiv('modal-content');
		this.isOpen = false;
		Modal.instances.push(this);
	}
	setTitle(t) { this.titleEl.setText(t); return this; }
	open() {
		this.isOpen = true;
		if (this.app && this.app.keymap) this.app.keymap.pushScope(this.scope);
		if (this.onOpen) this.onOpen();
	}
	close() {
		this.isOpen = false;
		if (this.app && this.app.keymap) this.app.keymap.popScope(this.scope);
		if (this.onClose) this.onClose();
	}
	onEscapeKey(evt) {
		if (evt.defaultPrevented) return;
		evt.preventDefault();
		this.close();
	}
}
Modal.instances = [];

class MenuItem {
	constructor() { this.section = null; this.title = null; this.icon = null; this.click = null; this.disabled = false; }
	setSection(s) { this.section = s; return this; }
	setTitle(t) { this.title = t; return this; }
	setIcon(i) { this.icon = i; return this; }
	setDisabled(d) { this.disabled = d; return this; }
	setChecked(c) { this.checked = c; return this; }
	onClick(cb) { this.click = cb; return this; }
}

class Menu {
	constructor() { this.items = []; this.shown = false; Menu.instances.push(this); }
	addItem(cb) { const item = new MenuItem(); cb(item); this.items.push(item); return this; }
	addSeparator() { return this; }
	showAtMouseEvent() { this.shown = true; return this; }
	showAtPosition() { this.shown = true; return this; }
}
Menu.instances = [];

/**
 * 뷰의 DOM 형상을 실물대로 세운다(app.js 오프셋 1081691). 컨테이너 하나만 두면 모달이 그 안의
 * 머리띠·액션 묶음을 다루는 코드가 **하네스에서만 아무 일도 안 한다** — 0828 개정에서 모달이
 * 그 줄을 그대로 쓰기로 하면서 필요해졌다.
 *
 *   .workspace-leaf-content
 *   ├── .view-header
 *   │   ├── .view-header-nav-buttons
 *   │   ├── .view-header-title-container > .view-header-title
 *   │   └── .view-actions      ← addAction 이 여기에 **앞에서부터** 넣는다
 *   └── .view-content
 */
class StubLeafView {
	constructor(app) {
		this.app = app;
		this.file = null;
		this.editor = { stub: 'editor' };
		this.mode = 'source';
		const containerEl = (this.containerEl = new FakeEl('div', 'workspace-leaf-content'));
		const headerEl = (this.headerEl = containerEl.createDiv({ cls: 'view-header' }));
		headerEl.createDiv({ cls: 'view-header-nav-buttons' });
		// 제목은 데스크톱에서 contentEditable 이다(app.js 오프셋 2436650) — 모달-4 가 이 자리에 기댄다.
		this.titleEl = headerEl
			.createDiv({ cls: 'view-header-title-container' })
			.createDiv({ cls: 'view-header-title' });
		this.titleEl.setAttr('contenteditable', 'true');
		this.actionsEl = headerEl.createDiv({ cls: 'view-actions' });
		// 코어 MarkdownView 가 생성자에서 다는 읽기 전환 버튼(오프셋 3030067). 우리 버튼은 이것보다 앞에 서야 한다.
		this.modeButtonEl = this.addAction('lucide-book-open', '', () => {});
		this.contentEl = containerEl.createDiv({ cls: 'view-content' });
	}

	/** 코어와 같다 — **prepend** 이고 툴팁이 aria-label 까지 단다(오프셋 1083488 · 1056664). */
	addAction(icon, title, callback) {
		const el = new FakeEl('button', 'clickable-icon view-action');
		this.actionsEl.prepend(el);
		el.iconName = icon;
		el.tooltip = title;
		el.setAttribute('aria-label', title);
		el.addEventListener('mousedown', (evt) => evt.preventDefault());
		el.addEventListener('click', (evt) => {
			if (evt.button === 0 || evt.button === 1) callback(evt);
		});
		return el;
	}

	getMode() { return this.mode; }
}

/**
 * 실물 `MarkdownView` 자리. 본문은 필요 없고 **정체성만** 필요하다 — `workspace.activeEditor` 의 setter 가
 * `e instanceof MarkdownView` 면 대입을 조용히 버린다(app.js 오프셋 2861716). 우리가 어댑터를 따로 두는
 * 이유가 그 한 줄이므로, 스텁에도 같은 관문이 있어야 "어댑터라서 통과했다"가 검사로 증명된다.
 */
class MarkdownView {}

class WorkspaceLeaf {
	constructor(app) {
		if (WorkspaceLeaf.constructorThrows) throw new Error('stub: WorkspaceLeaf constructor is not callable');
		this.app = app;
		this.view = new StubLeafView(app);
		this.opened = [];
		this.detached = false;
		WorkspaceLeaf.instances.push(this);
	}
	async openFile(file, state) {
		if (WorkspaceLeaf.openFileThrows) throw new Error('stub: openFile failed');
		this.opened.push({ file, state });
		// 실물도 파일을 연 다음에야 뷰가 대상과 제목을 안다(`load()` 에서 titleEl 을 채운다).
		this.view.file = file;
		this.view.titleEl.setText(file && file.basename ? file.basename : '');
	}
	/**
	 * 실물은 여기서 뷰를 unload 한다 — 그때 편집기는 **자기 DOM 이 아직 붙어 있다고 보고** 정리한다.
	 * 그래서 뗀 시점에 컨테이너가 아직 모달 안에 있었는지를 남긴다. 상자를 먼저 비우고 떼면 이 값이
	 * false 가 되고, 그것이 팝업을 띄운 채 닫을 때 예외가 나던 자리다(참조 구현과 순서가 반대였다).
	 */
	detach() {
		this.detached = true;
		// **직속 부모만 보면 안 잡힌다** — `empty()` 는 자기 직속 자식의 부모만 끊으므로, 모달이 상자를
		// 먼저 비워도 편집기 컨테이너는 여전히 그 사이 div 를 부모로 갖는다. 뿌리까지 올라가야 갈린다.
		let root = this.view && this.view.containerEl;
		while (root && root.parent) root = root.parent;
		this.detachedFromRoot = root || null;
	}
}
WorkspaceLeaf.instances = [];
WorkspaceLeaf.constructorThrows = false;
WorkspaceLeaf.openFileThrows = false;

/**
 * 입력칸 자동완성. **실물 형상 그대로 둔다**(d.ts `AbstractInputSuggest`, `@since 1.4.10`) —
 * 생성자가 `(app, textInputEl)` 이고, `getSuggestions`·`renderSuggestion`·`selectSuggestion` 은
 * 서브클래스가 준다. 기본 `selectSuggestion` 은 값을 입력칸에 넣고 팝업을 닫는다.
 * 스텁이 이 표면을 안 가지면 이 클래스를 상속하는 코드가 **모듈 로드 시점에** 터진다.
 */
/**
 * 제안 창 — **키 경로까지 실물대로** 둔다(1.15.0 app.js `Sl`·`yd`·`jo`, 오프셋 1235049 · 1624000 부근).
 * - 생성자에서 자기 스코프에 ↑↓·Enter(목록 `yd`)를, 그다음 Esc(창 `Sl`)를 등록한다. Enter 는 조합 중이 아니면 **강조된 줄**을
 *   고르고, Esc 는 창을 닫는다. 둘 다 false 를 돌려 코어 키맵이 전파를 끊는다 — 칸의 keydown 처리기에는 오지 않는다
 * - 목록을 채우면 첫 줄이 강조된다(`setSuggestions` 의 `setSelectedItem(0)`). 비면 창을 닫는다
 * - 열 때 키맵에 스코프를 올리고 닫을 때 내린다. 키맵은 실브라우저 부트(`app.keymap`)가 세우고, 노드에서는 이 모듈의
 *   `pressKey` 가 쓰는 대역 더미에 올린다
 * 이 길이 없던 스텁은 "칸에 Enter·Esc 를 바로 보낸다" 로 검사해 코어가 먼저 키를 가져가는 결함을 못 냈다.
 */
const fallbackScopes = [];

class PopoverSuggest {
	constructor(app, scope) {
		this.app = app;
		this.isOpen = false;
		this.scope = new Scope(scope);
		// 목록 상태는 실물처럼 `suggestions` 아래에 둔다(코어 `yd` 의 values·selectedItem) — 하위 클래스 필드와 이름이 부딪치지 않게.
		const list = (this.suggestions = { values: [], selectedItem: 0 });
		this.scope.register([], 'ArrowUp', (evt) => { if (!evt.isComposing) { list.selectedItem = Math.max(0, list.selectedItem - 1); return false; } });
		this.scope.register([], 'ArrowDown', (evt) => { if (!evt.isComposing) { list.selectedItem = Math.min(list.values.length - 1, list.selectedItem + 1); return false; } });
		this.scope.register([], 'Enter', (evt) => { if (!evt.isComposing) { this.useSelectedItem(evt); return false; } });
		this.scope.register([], 'Escape', (evt) => { this.onEscapeKey(evt); return false; });
	}
	onEscapeKey() { this.close(); }
	useSelectedItem(evt) {
		const value = this.suggestions.values[this.suggestions.selectedItem];
		if (value === undefined) return false;
		this.selectSuggestion(value, evt);
		return true;
	}
	open() {
		if (this.isOpen) return;
		this.isOpen = true;
		const keymap = this.app && this.app.keymap;
		if (keymap) keymap.pushScope(this.scope);
		else fallbackScopes.push(this.scope);
	}
	close() {
		const keymap = this.app && this.app.keymap;
		if (keymap) keymap.popScope(this.scope);
		else {
			const at = fallbackScopes.lastIndexOf(this.scope);
			if (at !== -1) fallbackScopes.splice(at, 1);
		}
		this.isOpen = false;
		this.suggestions.values = [];
	}
}

/** 실물 `isActiveElement` — 포커스를 쥔 요소인가. 실물 DOM 이든 FakeEl 이든 문서의 activeElement 로 본다. */
function isActive(el) {
	const doc = (el && el.ownerDocument) || global.document;
	return !!doc && doc.activeElement === el;
}

class AbstractInputSuggest extends PopoverSuggest {
	constructor(app, textInputEl) {
		super(app);
		this.textInputEl = textInputEl;
		this.limit = 100;
		// 코어와 같다 — 치면 다시 걸러 열고, 포커스가 오면 바로 연다(데스크톱), 칸을 떠나면 닫는다.
		textInputEl.addEventListener('input', () => this.onInputChange());
		textInputEl.addEventListener('focus', () => this.onInputChange());
		textInputEl.addEventListener('blur', () => this.close());
		AbstractInputSuggest.instances.push(this);
	}
	onInputChange() {
		if (!isActive(this.textInputEl)) return;
		this.showSuggestions(this.getSuggestions(this.getValue()) || []);
	}
	showSuggestions(values) {
		if (values.length === 0) {
			this.close();
			return;
		}
		this.suggestions.values = this.limit > 0 ? values.slice(0, this.limit) : values;
		this.suggestions.selectedItem = 0;
		this.open();
	}
	setValue(value) { this.textInputEl.value = value; }
	getValue() { return this.textInputEl.value; }
	onSelect(callback) { this.selectCallback = callback; return this; }
	selectSuggestion(value, evt) {
		this.setValue(value);
		this.close();
		if (this.selectCallback) this.selectCallback(value, evt);
	}
}
AbstractInputSuggest.instances = [];

/**
 * 노드 검사의 키 누르기 — 코어 키맵 순서다(1.15.0 app.js `onKeyEvent`: window 캡처에서 맨 위 스코프가 먼저 받고, false 면
 * preventDefault + stopPropagation). 맨 위 스코프가 가져가면 대상 요소에는 오지 않는다. 실브라우저는 부트의 키맵이 같은 일을 한다.
 */
function pressKey(target, init) {
	const event = makeEvent('keydown', init);
	const scope = fallbackScopes[fallbackScopes.length - 1];
	if (scope) {
		const info = { modifiers: Scope.getModifiers(event), key: event.key, vkey: event.key };
		if (scope.handleKey(event, info) === false) {
			event.preventDefault();
			event.stopPropagation();
			return event;
		}
	}
	return target.bubble('keydown', init);
}

/** 구획 사이에 열린 제안 창의 스코프가 새지 않게 비운다(run.cjs `resetStubs`). */
function resetScopes() {
	fallbackScopes.length = 0;
}

class Notice {
	constructor(message) { this.message = message; Notice.messages.push(message); }
}
Notice.messages = [];

/**
 * 설정 탭 — 1.13 의 **선언형 API** 를 실물대로 갖는다(d.ts `PluginSettingTab`, 1.15.0 app.js).
 * - `update()` 가 `getSettingDefinitions()` 를 불러 `settingItems` 에 담는다. 코어는 탭을 붙일 때 한 번 부른다(검색 색인)
 * - `getControlValue` 기본은 `this.plugin.settings[키]` 를 읽는다
 * - `setControlValue` 기본은 `settings[키] = 값` 뒤 **`plugin.saveData()` 를 바로 부른다** — 플러그인의
 *   `saveSettings()` 를 거치지 않는다. 덮어쓰지 않으면 열린 뷰에 알리는 경로가 빠진다는 것이 하네스에서도 드러나게 둔다
 */
class PluginSettingTab {
	constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = new FakeEl('div', 'settings'); this.settingItems = []; }
	getSettingDefinitions() { return []; }
	update() { this.settingItems = this.getSettingDefinitions(); }
	getControlValue(key) { const settings = this.plugin.settings; return settings ? settings[key] : undefined; }
	setControlValue(key, value) {
		const settings = this.plugin.settings;
		if (!settings) return undefined;
		settings[key] = value;
		return this.plugin.saveData(settings);
	}
}

class Setting {
	constructor(containerEl) { this.containerEl = containerEl; }
	setName() { return this; }
	setDesc() { return this; }
	setHeading() { return this; }
	addSlider(cb) { const c = { setLimits: () => c, setValue: () => c, setDynamicTooltip: () => c, onChange: () => c }; cb(c); Setting.built.push({ kind: 'slider' }); return this; }
	/** 실물 TextComponent 처럼 `inputEl` 을 노출한다(d.ts 공개) — 숫자 입력으로 바꿔 쓰는 경로를 그대로 태운다. */
	addText(cb) {
		const rec = { kind: 'text', value: null, change: null, inputEl: new FakeEl('input') };
		const c = {
			inputEl: rec.inputEl,
			setValue: (v) => { rec.value = v; return c; },
			setPlaceholder: (p) => { rec.placeholder = p; return c; },
			onChange: (fn) => { rec.change = fn; return c; },
		};
		cb(c);
		Setting.built.push(rec);
		return this;
	}
	addToggle(cb) { const c = { setValue: () => c, onChange: () => c }; cb(c); Setting.built.push({ kind: 'toggle' }); return this; }
	addDropdown(cb) { const rec = { kind: 'dropdown', options: null, value: null }; const c = { addOptions: (o) => { rec.options = o; return c; }, setValue: (v) => { rec.value = v; return c; }, onChange: () => c }; cb(c); Setting.built.push(rec); return this; }
}
Setting.built = [];

/**
 * 색 선택기(d.ts 공개 `ColorComponent`). **실물 형상 그대로**다 — 설치본 1.13.7 `app.js` 의 그 클래스는
 *
 *   - 생성자에서 `containerEl.createEl("input", { type: "color" })` 하나를 만든다
 *   - **`change` 에서만** 콜백을 부른다(`input` 이 아니다) — 색을 끄는 동안 저장이 쏟아지지 않는 근거다
 *   - `setValue` 는 `input.value` 대입이라 여섯 자리 hex 가 아니면 브라우저가 `#000000` 으로 떨어뜨린다
 *
 * 관대하게 만들면(임의 이벤트 수용·아무 문자열 저장) 그 셋이 전부 하네스만 통과한다.
 */
class ColorComponent {
	constructor(containerEl) {
		this.colorPickerEl = containerEl.createEl('input', { type: 'color' });
		this.colorPickerEl.value = '#000000';
		this.colorPickerEl.addEventListener('change', () => {
			if (this.changeCallback) this.changeCallback(this.getValue());
		});
	}

	setValue(value) {
		this.colorPickerEl.value = /^#[0-9a-f]{6}$/i.test(String(value)) ? String(value).toLowerCase() : '#000000';
		return this;
	}

	getValue() { return this.colorPickerEl.value; }
	setDisabled(disabled) { this.colorPickerEl.attrs.disabled = disabled; return this; }
	onChange(cb) { this.changeCallback = cb; return this; }
}

class Plugin extends Component {
	constructor(app, manifest) { super(); this.app = app; this.manifest = manifest; this.basesViews = []; this.settingTabs = []; }
	registerBasesView(id, registration) { this.basesViews.push({ id, registration }); return true; }
	/** 실물은 붙일 때 `update()` 로 정의를 한 번 읽는다(설정 검색 색인) — 정의를 만드는 코드가 여기서 돈다. */
	addSettingTab(tab) { this.settingTabs.push(tab); if (typeof tab.update === 'function') tab.update(); }
	async loadData() { return null; }
	async saveData() {}
}

const Platform = { isDesktopApp: true, isMobile: false, isDesktop: true, isMobileApp: false };

/**
 * 값 객체 — 연관 행이 `BasesEntry` 없이 셀을 채울 때 **우리가 직접 만드는** 그 클래스들이다
 * (판정 ②). 실물처럼 static `type` 을 갖고 `renderTo` 로 마크업을 남긴다.
 */
class Value {
	renderTo(el) { el.setText(String(this)); }
	toString() { return ''; }
}
class StringValue extends Value {
	constructor(data) { super(); this.data = data; }
	toString() { return String(this.data); }
}
StringValue.type = 'String';
class NumberValue extends StringValue {}
NumberValue.type = 'Number';
class BooleanValue extends StringValue {
	renderTo(el) { el.createEl('input', { attr: { type: 'checkbox', checked: !!this.data, disabled: true } }); }
}
BooleanValue.type = 'Boolean';
class TagValue extends StringValue {
	renderTo(el) { el.createSpan({ cls: 'tag', text: String(this.data) }); }
}
TagValue.type = 'Tag';
class ListValue extends Value {
	constructor(items) { super(); this.items = items.slice(); }
	length() { return this.items.length; }
	get(i) { return this.items[i]; }
	toString() { return this.items.map(String).join(', '); }
	renderTo(el) { el.createDiv({ cls: 'value-list-container', text: this.toString() }); }
}
ListValue.type = 'List';
class DateValue extends StringValue {
	renderTo(el) { el.createEl('input', { attr: { type: 'date', value: String(this.data), disabled: true } }); }
	/** 실물 정규식과 같은 범위 — 날짜와 날짜+시각을 받고 형식이 안 맞으면 null 이다. */
	static parseFromString(input) {
		return /^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(String(input).trim()) ? new DateValue(String(input).trim()) : null;
	}
}
DateValue.type = 'Date';
class LinkValue extends StringValue {
	/** 실물 생성자 형상 그대로다(1.15.0 app.js 오프셋 1979198) — `(app, 링크 경로, 원본 경로, 별칭 StringValue|null)`. */
	constructor(app, data, sourcePath, display) {
		super(data);
		this.app = app;
		this.sourcePath = sourcePath;
		this.display = display || null;
	}
	/** 실물은 **저장 원문**을 낸다 — `[[경로|별칭]]`. 안쪽 글자만 내면 링크 칸을 고칠 때 원문을 잃는 결함을 하네스가 못 본다. */
	toString() { return `[[${this.data}${this.display ? '|' + this.display : ''}]]`; }
	renderTo(el) { el.createSpan({ cls: 'internal-link', text: this.display ? String(this.display) : String(this.data) }); }
	/** 실물과 같은 판정 — 앞뒤가 정확히 `[[`·`]]` 일 때만(다듬지 않는다), 마지막 `|` 뒤가 별칭이다. 아니면 null. */
	static parseFromString(app, input, sourcePath) {
		const text = String(input);
		if (!text.startsWith('[[') || !text.endsWith(']]')) return null;

		let inner = text.slice(2, -2);
		let display = null;
		const bar = inner.lastIndexOf('|');
		if (bar !== -1) {
			display = new StringValue(inner.substring(bar + 1));
			inner = inner.substring(0, bar);
		}
		return new LinkValue(app, inner, sourcePath, display);
	}
}
LinkValue.type = 'Link';
class NullValue extends Value {
	toString() { return 'null'; }
	renderTo() {}
}
/** 실물 생성자는 객체 하나를 받는다(1.15.0 app.js `ObjectValue:()=>Bi` → `constructor(e)`) — d.ts 는 생성자를 안 적었다. */
class ObjectValue extends Value {
	constructor(data) { super(); this.data = data; }
	toString() { return JSON.stringify(this.data); }
}
ObjectValue.type = 'Object';
NullValue.type = 'Null';
NullValue.value = new NullValue();

/** 실물과 같은 규칙 — `#` 앵커·`|` 별칭을 떼고 파일 경로 부분만 남긴다. */
function getLinkpath(linktext) {
	return String(linktext).split('|')[0].split('#')[0].trim();
}

/**
 * 화면 언어. 실물은 공개 `getLanguage()` 로 앱 설정 언어를 준다(d.ts `@since 1.8.7`).
 * 테스트가 `setLanguage()` 로 바꾼 값을 그대로 돌려주고, `resetStubs()` 가 영어로 되돌린다.
 */
let appLanguage = 'en';
function getLanguage() { return appLanguage; }
function setLanguage(code) { appLanguage = code || 'en'; }

function setIcon(el, icon) { el.iconName = icon; }
/**
 * 툴팁. **SVG 요소에는 걸 수 없다** — 실물은 `aria-label` 을 심어 두고 hover 때 코어 툴팁 렌더러가
 * 대상의 `isShown()` 을 부르는데, 그 헬퍼가 `HTMLElement.prototype` 에만 있어 SVG 에서는 값이 뜨는 대신
 * 매번 TypeError 가 난다(1.13.6 app.js 오프셋 1058520 · enhance.js 헤드리스 실측).
 * 실물은 hover 에서 터지고 여기서는 호출에서 터진다 — 같은 결함을 하네스가 먼저 잡게 하는 쪽이다.
 */
function setTooltip(el, tooltip, options) {
	if (el && el.svg) throw new TypeError('stub: SVG 요소에는 툴팁이 뜨지 않는다 (코어 툴팁이 isShown() 을 부른다)');

	el.tooltip = tooltip;
	// 실물이 하는 일이 이것뿐이다 — 화면 검증에서도 코어가 위임으로 잡는 그 표식이 DOM 에 남아야 한다.
	el.attrs['aria-label'] = tooltip;

	// 옵션도 실물처럼 `data-*` 로 심는다(app.js 오프셋 1060639 `Yg`) — 코어 툴팁이 뜰 때 그 자리를 다시 읽는다.
	const opts = options || {};
	if (opts.placement && opts.placement !== 'bottom') el.attrs['data-tooltip-position'] = opts.placement;
	if (opts.classes) el.attrs['data-tooltip-classes'] = opts.classes.join(' ');
	if (opts.delay) el.attrs['data-tooltip-delay'] = String(opts.delay);
	if (opts.gap) el.attrs['data-tooltip-gap'] = String(opts.gap);
}

/**
 * 실물과 같은 규칙(1.15.0 app.js 오프셋 2093303 `Ct` = 공개 `parsePropertyId`) — 첫 점 앞이 출처(note·file·formula)이고,
 * **점이 없거나 그 셋이 아니면 통째로 노트 속성**이다(`시작` → `{ note, 시작 }`, `status.sub` → `{ note, status.sub }`).
 * 예전 스텁은 점이 없으면 엉뚱한 출처를 내어, 접두 없는 id(코어가 `.base` 의 `order` 에 그렇게 적는다)를 다루는 길을 못 봤다.
 */
function parsePropertyId(propertyId) {
	const id = String(propertyId);
	const at = id.indexOf('.');
	if (at === -1) return { type: 'note', name: id };

	const type = id.slice(0, at);
	return type !== 'note' && type !== 'formula' && type !== 'file' ? { type: 'note', name: id } : { type, name: id.slice(at + 1) };
}

/**
 * 노트의 태그 전부 — 실물 그대로다(d.ts `getAllTags`, 1.15.0 app.js 오프셋 729636 `Jl`). 프론트매터 태그를 먼저
 * (`/^tags$/i` 키, 글자 하나면 그 하나, 목록이면 글자 항목만, 앞뒤 공백을 떼고 빈 것과 공백이 든 것을 빼고 `#` 을 붙인다 —
 * `Qu`·`z2`), 그다음 본문 인라인 태그(`cache.tags[].tag`, `#` 이 붙어 있다)를 잇는다. 캐시가 없으면 null.
 */
function getAllTags(cache) {
	if (!cache) return null;

	const out = [];
	const frontmatter = cache.frontmatter;
	const key = frontmatter ? Object.keys(frontmatter).find((name) => /^tags$/i.test(name)) : undefined;
	const raw = key === undefined ? null : frontmatter[key];
	const items = !raw ? [] : typeof raw === 'string' ? [raw.trim()] : Array.isArray(raw) ? raw.filter((item) => typeof item === 'string').map((item) => item.trim()) : [];
	for (const item of items) {
		if (item && item.indexOf(' ') === -1) out.push(item.charAt(0) === '#' ? item : '#' + item);
	}
	for (const tag of cache.tags || []) out.push(tag.tag);

	return out;
}

module.exports = {
	FakeEl,
	resetPointers,
	resetScopes,
	pressKey,
	Component,
	BasesView,
	Modal,
	Scope,
	Menu,
	PopoverSuggest,
	AbstractInputSuggest,
	MenuItem,
	WorkspaceLeaf,
	MarkdownView,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	ColorComponent,
	Platform,
	BasesQueryResult,
	setIcon,
	setTooltip,
	getLanguage,
	setLanguage,
	parsePropertyId,
	getAllTags,
	getLinkpath,
	Value,
	StringValue,
	NumberValue,
	BooleanValue,
	TagValue,
	ListValue,
	DateValue,
	LinkValue,
	NullValue,
	ObjectValue,
	TFile,
	TFolder,
};
