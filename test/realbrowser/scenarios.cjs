'use strict';
/**
 * 시나리오 — 진짜 입력(CDP `Input.dispatchMouseEvent`)과 진짜 HTML5 드래그(`Input.setInterceptDrags` →
 * `dispatchDragEvent`)로 끌고, 기대값을 단언한다.
 *
 * 단언의 이름 앞 `(실물)` 은 우리 코드가 아니라 **브라우저·옵시디언 실물의 사실**이다. 그것이 깨지면 우리 코드가
 * 기대는 전제가 바뀐 것이라 나머지 단언보다 먼저 봐야 한다.
 *
 * 각 시나리오는 페이지를 새로 열어 서로의 상태를 물려받지 않는다.
 */

const TABLE_GROUPS = { 진행중: ['A', 'B'], 완료: ['C'] };

/** 연달아 오는 이동을 접은 이벤트 기록을 한 줄로 — 실패할 때 무엇이 어떤 순서로 왔는지 보인다. */
const sequence = (log) => log.map((e) => `${e.type}${e.count > 1 ? '×' + e.count : ''}`).join(' → ');
const indexOf = (log, type) => log.findIndex((e) => e.type === type);

/** 이름 링크를 진짜 HTML5 드래그로 집는다. 네이티브 드래그가 시작되지 않으면 null. */
async function grabLink(t, linkRect) {
	await t.send('Input.setInterceptDrags', { enabled: true });
	const intercepted = t.waitEvent('Input.dragIntercepted', 2000);
	await t.mouse('mousePressed', linkRect.cx, linkRect.cy, { buttons: 1 });
	await t.glide({ x: linkRect.cx, y: linkRect.cy }, { x: linkRect.cx + 4, y: linkRect.cy + 12 }, 4, 1);
	return intercepted;
}

/** 집은 드래그를 그 자리로 가져가 놓는다. 놓기 전 상태를 돌려준다. */
async function dropAt(t, drag, at) {
	await t.send('Input.dispatchDragEvent', { type: 'dragEnter', x: at.x, y: at.y, data: drag.data });
	for (let i = 0; i < 3; i++) {
		await t.send('Input.dispatchDragEvent', { type: 'dragOver', x: at.x, y: at.y + i, data: drag.data });
		await t.sleep(30);
	}
	const over = await t.evaluate('__state()');
	await t.shot('over');
	await t.send('Input.dispatchDragEvent', { type: 'drop', x: at.x, y: at.y + 2, data: drag.data });
	await t.mouse('mouseReleased', at.x, at.y + 2, { buttons: 0 });
	await t.sleep(150);
	await t.send('Input.setInterceptDrags', { enabled: false });
	return over;
}

/** 포인터로 끈다(손잡이·카드·열 머리). 네이티브 드래그가 끼면 그 사실을 돌려준다. */
async function pointerDrag(t, from, to, steps) {
	await t.send('Input.setInterceptDrags', { enabled: true });
	const intercepted = t.waitEvent('Input.dragIntercepted', 600);
	await t.mouse('mousePressed', from.x, from.y, { buttons: 1 });
	await t.glide(from, to, steps, 1);
	const native = await intercepted;
	const over = await t.evaluate('__state()');
	await t.shot('over');
	await t.mouse('mouseReleased', to.x, to.y, { buttons: 0 });
	await t.sleep(150);
	await t.send('Input.setInterceptDrags', { enabled: false });
	return { native, over };
}

/**
 * 기대 실패 — 알고 있는 결함이라 지금은 실패하는 것이 맞는 단언의 표시. 값이 있으면 그 단언이 실패해도 전체를 빨갛게
 * 만들지 않고 `KNOWN` 으로 찍는다. **통과하면 실패로 센다** — 고쳐진 뒤 표시를 걷어 내지 않고 남겨 두면 그 단언이
 * 아무것도 지키지 않게 되기 때문이다. 고쳐지면 이 값을 null 로 바꾼다.
 */
// 표 쪽 수정(알약 위 mousedown·click 은 입력칸에 포커스를 주지 않는다)이 합쳐져 보통 단언으로 켰다.
const KNOWN_CHIP_FOCUS = null;

/** 기대 실패 표시가 붙은 단언. 표시가 없으면 보통 단언이다. */
function checkKnown(t, known, name, condition, detail) {
	if (!known) return t.check(name, condition, detail);
	if (condition) return t.check(`${name} — 기대 실패로 표시했는데 통과했다. 표시를 걷는다`, false, known);
	console.log(`  KNOWN ${name}${detail ? ' — ' + detail : ''} (기대 실패: ${known})`);
}

/** 알약 셋(alpha·beta·gamma)이 든 목록 칸이 있는 표. */
const CHIP_TAGS = ['alpha', 'beta', 'gamma'];
const PILL = '.bases-plus-chips .multi-select-pill';
async function mountChips(t) {
	await t.load();
	await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(TABLE_GROUPS)}, props: ['file.name', 'note.tags'], tags: ${JSON.stringify(CHIP_TAGS)} })`);
	await t.evaluate('__resetLog()');
	const pills = await t.evaluate(`document.querySelectorAll(${JSON.stringify(PILL)}).length`);
	t.check('(전제) 알약이 그려졌다(행마다 셋)', pills === CHIP_TAGS.length * 3, String(pills));
}

/** 첫 행 알약 칸의 저장 값. */
const firstTags = (t) => t.evaluate(`__fm['notes/A.md'].tags`);

/** 지금 포커스 — 상시 입력칸(`bases-plus-chip-input`)이 가져갔는지 본다. */
const focusState = (t) =>
	t.evaluate(`({ active: String(document.activeElement && document.activeElement.className), log: __focusLog.slice() })`);
const onChipInput = (focus) => focus.active.indexOf('bases-plus-chip-input') !== -1;

/** 진짜 더블클릭 — 누름·뗌 두 벌, 둘째 벌이 clickCount 2 라 브라우저가 dblclick 을 낸다. */
async function doubleClick(t, x, y) {
	await t.mouse('mousePressed', x, y, { buttons: 1, clickCount: 1 });
	await t.mouse('mouseReleased', x, y, { buttons: 0, clickCount: 1 });
	await t.mouse('mousePressed', x, y, { buttons: 1, clickCount: 2 });
	await t.mouse('mouseReleased', x, y, { buttons: 0, clickCount: 2 });
	await t.sleep(100);
}

/**
 * 그룹 모두 접기 단추 둘레의 사실(1.2 3차). 표는 머리줄, 타임라인은 왼쪽 판 머리(코너)의 열 이름 줄에 단추가 선다.
 * `head` 는 단추가 사는 상자, `cols` 는 열 이름 줄이다(표는 둘이 같다).
 */
const HEAD_TABLE = { head: '.bases-plus-thead', cols: '.bases-plus-thead', heads: '.bases-plus-thead > .bases-plus-th', cells: ':scope > .bases-plus-cell' };
const HEAD_TIMELINE = { head: '.bases-plus-tl-corner', cols: '.bases-plus-tl-corner-cols', heads: '.bases-plus-tl-corner-cols > .bases-plus-th', cells: '.bases-plus-tl-label > .bases-plus-cell' };
const headCollapseFacts = (scope) => `(() => {
	const shown = (sel) => Array.from(document.querySelectorAll(sel)).filter((el) => el.getClientRects().length > 0);
	const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) }; };
	const midX = (el) => { const r = el.getBoundingClientRect(); return r.left + r.width / 2; };
	const btn = shown('.bases-plus-head-collapse')[0] || null;
	const head = document.querySelector(${JSON.stringify(scope.head)});
	const heads = shown(${JSON.stringify(scope.heads)});
	const row = shown('.bases-plus-row:not(.is-linked)')[0];
	const cells = row ? Array.from(row.querySelectorAll(${JSON.stringify(scope.cells)})).filter((el) => el.getClientRects().length > 0) : [];
	const first = heads[0] || null;
	const firstIcon = first ? first.querySelector('.bases-plus-th-icon') : null;
	const firstName = first ? first.querySelector('.bases-plus-th-name') : null;
	const b = box(btn);
	const hit = b ? document.elementFromPoint(b.cx, b.cy) : null;
	const headRect = head ? head.getBoundingClientRect() : null;
	const edge = b && headRect ? document.elementFromPoint(headRect.left + 0.5, b.cy) : null;
	const cs = btn ? getComputedStyle(btn) : null;
	return {
		btn: b, glyph: btn ? box(btn.querySelector('svg')) : null, glyphCx: btn && btn.querySelector('svg') ? midX(btn.querySelector('svg')) : null,
		cols: box(document.querySelector(${JSON.stringify(scope.cols)})),
		label: btn ? btn.getAttribute('aria-label') : null,
		inHead: !!btn && !!btn.closest(${JSON.stringify(scope.head)}),
		toggleCxs: shown('.bases-plus-group-heading .bases-plus-group-toggle svg').map(midX),
		expanded: shown('.bases-plus-group-heading').map((el) => el.getAttribute('aria-expanded')),
		iconLeft: firstIcon ? box(firstIcon).l : null,
		iconRight: firstIcon ? box(firstIcon).r : null,
		nameClipped: firstName ? firstName.scrollWidth - firstName.clientWidth : null,
		firstWidth: first ? Math.round(first.getBoundingClientRect().width) : null,
		firstRight: first ? box(first).r : null,
		firstShadow: first ? getComputedStyle(first).boxShadow : null,
		firstCellShadow: cells[0] ? getComputedStyle(cells[0]).boxShadow : null,
		thBg: first ? getComputedStyle(first).backgroundColor : null,
		headBg: head ? getComputedStyle(head).backgroundColor : null,
		bg: cs ? cs.backgroundColor : null,
		bgImage: cs ? cs.backgroundImage : null,
		headLefts: heads.map((el) => box(el).l), cellLefts: cells.map((el) => box(el).l),
		hitIsButton: !!hit && !!btn && (hit === btn || btn.contains(hit)),
		leftEdgeIsButton: !!edge && !!btn && (edge === btn || btn.contains(edge)),
		leftEdgeHit: edge ? String(edge.className && edge.className.baseVal !== undefined ? 'svg' : edge.className) : null,
		footer: shown('.bases-plus-footer').length,
	};
})()`;
/**
 * 화면 한 조각의 어두운 화소 수 — 잉크가 있는지를 픽셀로 본다. 겹친 요소의 잘림은 누름 판정(`elementFromPoint`)으로 못 잰다
 * (옆 칸·폭 손잡이가 위에 있어 잘리든 안 잘리든 같은 답이 나온다 — 자르지 않은 사본으로 확인했다). PNG 는 8비트 RGB·RGBA 만 푼다.
 */
async function darkPixels(t, clip, threshold) {
	const res = await t.send('Page.captureScreenshot', { format: 'png', clip: Object.assign({ scale: 1 }, clip) });
	const buf = Buffer.from(res.data, 'base64');
	let pos = 8;
	let width = 0, height = 0, type = 0;
	const idat = [];
	while (pos < buf.length) {
		const len = buf.readUInt32BE(pos);
		const name = buf.toString('ascii', pos + 4, pos + 8);
		const data = buf.subarray(pos + 8, pos + 8 + len);
		if (name === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); type = data[9]; }
		if (name === 'IDAT') idat.push(data);
		pos += 12 + len;
	}
	const bpp = type === 6 ? 4 : 3;
	const raw = require('zlib').inflateSync(Buffer.concat(idat));
	const stride = width * bpp;
	const out = Buffer.alloc(stride * height);
	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)];
		for (let x = 0; x < stride; x++) {
			const v = raw[y * (stride + 1) + 1 + x];
			const a = x >= bpp ? out[y * stride + x - bpp] : 0;
			const b = y > 0 ? out[(y - 1) * stride + x] : 0;
			const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
			const p = a + b - c;
			const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
			const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			out[y * stride + x] = (v + [0, a, b, (a + b) >> 1, paeth][filter]) & 255;
		}
	}
	let dark = 0;
	for (let i = 0; i < out.length; i += bpp) if (Math.max(out[i], out[i + 1], out[i + 2]) < (threshold || 160)) dark++;
	return dark;
}

/** 글리프 가운데가 그룹 접기 화살표 글리프 가운데와 같은가(0.5px 안) — 상자 왼쪽이 아니라 잉크로 맞춘다. */
const glyphOnArrows = (f) => f.glyphCx !== null && f.toggleCxs.length > 0 && f.toggleCxs.every((x) => Math.abs(x - f.glyphCx) <= 0.5);
/** 진짜 누름 한 번. */
async function clickAt(t, at) {
	await t.mouse('mousePressed', at.cx, at.cy, { buttons: 1 });
	await t.mouse('mouseReleased', at.cx, at.cy, { buttons: 0 });
	await t.sleep(80);
}

const scenarios = [
	{
		name: 'table-name',
		title: '표 — 이름 링크를 끌어 다른 그룹에 놓는다(수동 순서 꺼짐)',
		async run(t) {
			await t.load();
			await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(TABLE_GROUPS)} })`);
			await t.evaluate('__resetLog()');

			const handleDisplay = await t.evaluate(`getComputedStyle(document.querySelector('.bases-plus-row .bases-plus-order-handle')).display`);
			t.check('(전제) 수동 순서가 꺼져 행 손잡이가 없다', handleDisplay === 'none', handleDisplay);

			const link = await t.evaluate(`__rect('.bases-plus-row .internal-link', 0)`);
			const heading = await t.evaluate(`__rect('.bases-plus-group-heading', 1)`);
			const drag = await grabLink(t, link);
			t.check('(실물) 이름 링크를 잡고 움직이면 HTML5 드래그가 시작된다', drag !== null);
			if (!drag) return;

			const over = await dropAt(t, drag, { x: heading.cx, y: heading.cy });
			t.check('끄는 동안 코어가 뷰 전체를 칠하지 않는다', over.coreHover === false);
			t.check('다른 그룹 헤딩이 놓을 자리로 강조된다', over.dropTargets.length === 1 && over.dropTargets[0].text === '완료', JSON.stringify(over.dropTargets));

			const after = await t.evaluate('__state()');
			const log = after.log;
			t.check('(실물) dragstart 다음에 pointercancel 이 온다', indexOf(log, 'dragstart') !== -1 && indexOf(log, 'dragstart') < indexOf(log, 'pointercancel'), sequence(log));
			t.check('놓으면 그 그룹의 값으로 바뀐다', after.fm['notes/A.md']?.status === '완료', JSON.stringify(after.fm));
			t.check('옮긴 자리를 안내로 알린다', after.notices.some((m) => m.indexOf('완료') !== -1), JSON.stringify(after.notices));
			t.check('코어의 "base 에 넣기"는 돌지 않는다', after.coreDrops.length === 0, JSON.stringify(after.coreDrops));
			t.check('놓고 나면 강조가 남지 않는다', after.dropTargets.length === 0, JSON.stringify(after.dropTargets));
		},
	},
	{
		name: 'table-empty-group',
		title: '표 — 수식으로 묶고 그룹 대상 속성을 폴더로 고른 표에서 이름을 값이 빈 묶음에 놓는다',
		async run(t) {
			await t.load();
			// 값이 빈 묶음(볼트 최상위 파일들)과 달력테스트 묶음. 그룹 기준이 수식이라 값을 쓸 자리는 없고 폴더로만 넣는다 —
			// 그 묶음 노트가 사는 폴더로 간다. 노트는 수식 `file.folder.split('/')[-1]` 이 그 값을 내는 자리에 산다.
			await t.evaluate(`__mount('bases-plus-table', { groups: { '': ['A'], 달력테스트: ['B'] }, paths: { A: 'A.md', B: '달력테스트/B.md' }, groupBy: { property: 'formula.폴더수식', direction: 'ASC' }, stored: { groupValueProperty: 'file.folder' } })`);
			await t.evaluate('__resetLog()');

			const link = await t.evaluate(`__rect('.bases-plus-row .internal-link', 1)`);
			const heading = await t.evaluate(`__rect('.bases-plus-group-heading', 0)`);
			const drag = await grabLink(t, link);
			t.check('(실물) 이름 링크를 잡고 움직이면 HTML5 드래그가 시작된다', drag !== null);
			if (!drag) return;

			const over = await dropAt(t, drag, { x: heading.cx, y: heading.cy });
			t.check('값이 빈 묶음 헤딩이 놓을 자리로 강조된다', over.dropTargets.length === 1, JSON.stringify(over.dropTargets));
			t.check('끄는 동안 코어가 뷰 전체를 칠하지 않는다', over.coreHover === false);

			const after = await t.evaluate(`({ path: __view.data.data[1].file.path, notices: __state().notices })`);
			t.check('놓으면 볼트 최상위로 옮겨진다', after.path === 'B.md', JSON.stringify(after));
			t.check('간 자리를 그 묶음 이름으로 알린다', after.notices.some((m) => m.indexOf('None') !== -1), JSON.stringify(after.notices));
		},
	},
	{
		name: 'table-handle',
		title: '표 — 수동 순서를 켜고 손잡이로 다른 그룹에 놓는다',
		async run(t) {
			await t.load();
			await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(TABLE_GROUPS)}, stored: { manualOrderEnabled: true } })`);
			await t.evaluate('__resetLog()');

			const row = await t.evaluate(`__rect('.bases-plus-row', 0)`);
			await t.mouse('mouseMoved', row.cx, row.cy, { buttons: 0 });
			const handle = await t.evaluate(`__rect('.bases-plus-row .bases-plus-order-handle', 0)`);
			const heading = await t.evaluate(`__rect('.bases-plus-group-heading', 1)`);
			t.check('(전제) 행 손잡이가 보인다', handle !== null && handle.w > 0, JSON.stringify(handle));
			if (!handle) return;

			const { native, over } = await pointerDrag(t, { x: handle.cx, y: handle.cy }, { x: handle.cx, y: heading.cy }, 8);
			t.check('손잡이는 HTML5 드래그를 시작하지 않는다', native === null);
			t.check('다른 그룹 헤딩이 놓을 자리로 강조된다', over.dropTargets.length === 1 && over.dropTargets[0].text === '완료', JSON.stringify(over.dropTargets));

			const after = await t.evaluate('__state()');
			t.check('놓으면 그 그룹의 값으로 바뀐다', after.fm['notes/A.md']?.status === '완료', JSON.stringify(after.fm));
			t.check('옮긴 자리를 안내로 알린다', after.notices.some((m) => m.indexOf('완료') !== -1), JSON.stringify(after.notices));
		},
	},
	{
		name: 'table-line',
		title: '표 — 손잡이로 다른 그룹 머리 위로 끄는 동안 원래 그룹에 행 이동선이 남지 않는다',
		async run(t) {
			await t.load();
			await t.evaluate(`__mount('bases-plus-table', { groups: { 진행중: ['A', 'B', 'C'], 완료: ['D'] }, stored: { manualOrderEnabled: true } })`);
			await t.evaluate('__resetLog()');

			// 행 상자 직속 드롭 표시자 — 다른 그룹에 놓으면 값만 바뀌고 그룹 안의 자리는 저장되지 않으므로 그 위에서는 없어야 한다.
			const line = () =>
				t.evaluate(`(() => {
					const el = document.querySelector('.bases-plus-rows > .bases-plus-drop-indicator');
					const shown = !!el && getComputedStyle(el).display !== 'none';
					return { shown, top: shown ? Math.round(el.getBoundingClientRect().top) : null };
				})()`);

			const first = await t.evaluate(`__rect('.bases-plus-row', 0)`);
			await t.mouse('mouseMoved', first.cx, first.cy, { buttons: 0 });
			const handle = await t.evaluate(`__rect('.bases-plus-row .bases-plus-order-handle', 0)`);
			const b = await t.evaluate(`__rect('.bases-plus-row', 1)`);
			const c = await t.evaluate(`__rect('.bases-plus-row', 2)`);
			const heading = await t.evaluate(`__rect('.bases-plus-group-heading', 1)`);

			await t.mouse('mousePressed', handle.cx, handle.cy, { buttons: 1 });
			await t.glide({ x: handle.cx, y: handle.cy }, { x: handle.cx, y: heading.cy }, 10, 1);
			const overOther = await t.evaluate('__state()');
			const lineOverOther = await line();
			await t.shot('over-other');
			t.check('(전제) 다른 그룹 헤딩이 놓을 자리로 강조된다', overOther.dropTargets.length === 1 && overOther.dropTargets[0].text === '완료', JSON.stringify(overOther.dropTargets));
			t.check('다른 그룹 머리 위에서는 행 이동선이 없다(원래 그룹에도 남지 않는다)', lineOverOther.shown === false, JSON.stringify(lineOverOther));

			// 원래 그룹으로 돌아와 B 와 C 사이 — 그룹 안 차례 바꾸기라 선이 다시 선다.
			const between = { x: handle.cx, y: (b.y + b.h + c.y) / 2 };
			await t.glide({ x: handle.cx, y: heading.cy }, between, 10, 1);
			const lineBack = await line();
			t.check('원래 그룹으로 돌아오면 그 그룹 안에 행 이동선이 다시 선다', lineBack.shown === true && lineBack.top >= Math.round(b.y) && lineBack.top <= Math.round(c.y + c.h), JSON.stringify(lineBack));

			await t.mouse('mouseReleased', between.x, between.y, { buttons: 0 });
			await t.sleep(150);
			const after = await t.evaluate(`({ order: __view.config.stored.manualOrder || null, fm: __fm })`);
			t.check('원래 그룹에 놓으면 차례만 바뀐다', JSON.stringify(after.order) === '["notes/B.md","notes/A.md","notes/C.md","notes/D.md"]' && Object.keys(after.fm).length === 0, JSON.stringify(after));
		},
	},
	{
		name: 'kanban',
		title: '칸반 — 카드를 3px 넘게 끌어 다른 열에 놓는다',
		async run(t) {
			await t.load();
			await t.evaluate(`__mount('bases-plus-kanban', { groups: ${JSON.stringify(TABLE_GROUPS)} })`);
			await t.evaluate('__resetLog()');

			const card = await t.evaluate(`__rect('.bases-plus-kb-card', 0)`);
			const column = await t.evaluate(`__rect('.bases-plus-kb-column', 1)`);
			const { native, over } = await pointerDrag(t, { x: card.cx, y: card.cy }, { x: column.cx, y: card.cy }, 10);

			const after = await t.evaluate('__state()');
			const move = after.log.find((e) => e.type === 'pointermove');
			t.check('(실물) 누른 채 움직이면 pointermove 의 button 은 -1 · buttons 는 1 이다', !!move && move.button === -1 && move.buttons === 1, JSON.stringify(move));
			t.check('카드는 HTML5 드래그를 시작하지 않는다', native === null);
			t.check('문턱을 넘기면 카드가 잡힌다', over.dragging === 1, String(over.dragging));
			t.check('다른 열이 놓을 자리로 물든다', over.dropTargets.length === 1 && over.dropTargets[0].text === '완료', JSON.stringify(over.dropTargets));
			t.check('놓으면 그 열의 값으로 바뀐다', after.fm['notes/A.md']?.status === '완료', JSON.stringify(after.fm));
			t.check('옮긴 자리를 안내로 알린다', after.notices.some((m) => m.indexOf('완료') !== -1), JSON.stringify(after.notices));
		},
	},
	{
		name: 'kanban-columns',
		title: '[323·324] 칸반 — 열 머리를 진짜로 끌어 열 차례를 바꾸고, 열 경계를 진짜로 끌어 모든 열의 폭을 바꾼다(1.2 요구 13·17)',
		async run(t) {
			await t.load();
			await t.evaluate(`__mount('bases-plus-kanban', { groups: { 진행중: ['A', 'B'], 대기: ['C'], 완료: ['D'] } })`);
			const names = `Array.from(document.querySelectorAll('.bases-plus-kb-column')).filter((c) => c.getClientRects().length > 0).map((c) => c.querySelector('.bases-plus-group-value').textContent).join('|')`;
			const widths = `Array.from(document.querySelectorAll('.bases-plus-kb-column')).filter((c) => c.getClientRects().length > 0).map((c) => Math.round(c.getBoundingClientRect().width))`;

			t.check('(전제) 툴바 차례다', (await t.evaluate(names)) === '진행중|대기|완료');

			// 첫 열 머리의 빈자리(값 글자 오른쪽)를 잡고 셋째 열 가운데 너머로 끈다.
			const head = await t.evaluate(`__rect('.bases-plus-kb-colhead', 0)`);
			const third = await t.evaluate(`__rect('.bases-plus-kb-column', 2)`);
			const marker = `(() => { const el = document.querySelector('.bases-plus-kb-col-drop'); return !!el && getComputedStyle(el).display !== 'none'; })()`;
			await t.mouse('mousePressed', head.x + head.w / 2, head.cy, { buttons: 1 });
			await t.glide({ x: head.x + head.w / 2, y: head.cy }, { x: third.x + third.w - 20, y: head.cy }, 10, 1);
			const during = { marker: await t.evaluate(marker), state: await t.evaluate('__state()') };
			await t.shot('column-drag');
			await t.mouse('mouseReleased', third.x + third.w - 20, head.cy, { buttons: 0 });
			await t.sleep(150);
			const moved = { names: await t.evaluate(names), stored: await t.evaluate(`({ order: __view.config.stored.groupOrder || null, on: __view.config.stored.groupOrderEnabled === true, fm: __fm })`) };

			t.check('끄는 동안 세로 표시자가 서고 그 열이 잡힌다', during.marker === true && during.state.dragging === 1, JSON.stringify({ marker: during.marker, dragging: during.state.dragging }));
			t.check('놓으면 그 차례로 서고 저장된다', moved.names === '대기|완료|진행중' && JSON.stringify(moved.stored.order) === '["대기","완료","진행중"]' && moved.stored.on, JSON.stringify(moved));
			t.check('열 끌기는 노트를 쓰지 않는다', Object.keys(moved.stored.fm).length === 0, JSON.stringify(moved.stored.fm));

			// 열 경계 손잡이 — 첫 열의 오른쪽 경계를 80px 오른쪽으로.
			const before = await t.evaluate(widths);
			const handle = await t.evaluate(`__rect('.bases-plus-kb-col-resizer', 0)`);
			const firstCol = await t.evaluate(`__rect('.bases-plus-kb-column', 0)`);
			t.check('폭 손잡이는 열 사이 틈 안에 선다(카드 위가 아니다)', !!handle && handle.x >= firstCol.x + firstCol.w - 0.5, JSON.stringify({ handle, firstCol }));
			await t.mouse('mousePressed', handle.cx, handle.cy, { buttons: 1 });
			await t.glide({ x: handle.cx, y: handle.cy }, { x: handle.cx + 80, y: handle.cy }, 8, 1);
			await t.mouse('mouseReleased', handle.cx + 80, handle.cy, { buttons: 0 });
			await t.sleep(150);
			const after = await t.evaluate(widths);
			const stored = await t.evaluate(`__view.config.stored.columnWidth`);
			await t.shot('column-width');
			t.check('모든 열이 같은 폭으로 80px 넓어지고 그 폭이 저장된다', after.every((w) => w === before[0] + 80) && stored === before[0] + 80, JSON.stringify({ before, after, stored }));
			t.check('폭 끌기는 열 차례를 건드리지 않는다', (await t.evaluate(names)) === '대기|완료|진행중');
		},
	},
	{
		name: 'kanban-line',
		title: '칸반 — 다른 열 위로 끄는 동안 원래 열에 이동선이 남지 않는다',
		async run(t) {
			await t.load();
			await t.evaluate(`__mount('bases-plus-kanban', { groups: { 진행중: ['A', 'B', 'C'], 완료: ['D'] } })`);
			await t.evaluate('__resetLog()');

			/*
			 * 이동선(보드에 하나인 드롭 표시자)이 보이는지와 그 가로 자리. 다른 열에 놓으면 값만 바뀌고 그 열 안의 자리는
			 * 저장되지 않으므로(놓는 순간 순서 저장을 취소한다), 다른 열 위에서는 선이 없어야 한다 — 원래 열에 남으면
			 * "여기로 간다"로 읽힌다.
			 */
			const line = () =>
				t.evaluate(`(() => {
					const el = document.querySelector('.bases-plus-kb-board > .bases-plus-drop-indicator');
					const shown = !!el && getComputedStyle(el).display !== 'none';
					const box = shown ? el.getBoundingClientRect() : null;
					const columns = Array.from(document.querySelectorAll('.bases-plus-kb-column')).filter((c) => c.getClientRects().length > 0);
					const inColumn = box ? columns.findIndex((c) => { const r = c.getBoundingClientRect(); return box.left >= r.left - 1 && box.right <= r.right + 1; }) : -1;
					return { shown, inColumn };
				})()`);

			const a = await t.evaluate(`__rect('.bases-plus-kb-card', 0)`);
			const b = await t.evaluate(`__rect('.bases-plus-kb-card', 1)`);
			const c = await t.evaluate(`__rect('.bases-plus-kb-card', 2)`);
			// 둘째 열의 카드 D 위 — 짧은 열은 카드가 끝나는 곳에서 열 상자도 끝난다.
			const d = await t.evaluate(`__rect('.bases-plus-kb-card', 3)`);

			await t.mouse('mousePressed', a.cx, a.cy, { buttons: 1 });
			await t.glide({ x: a.cx, y: a.cy }, { x: d.cx, y: d.cy }, 10, 1);
			const overOther = await t.evaluate('__state()');
			const lineOverOther = await line();
			await t.shot('over-other');
			t.check('(전제) 다른 열이 놓을 자리로 물든다', overOther.dropTargets.length === 1 && overOther.dropTargets[0].text === '완료', JSON.stringify(overOther.dropTargets));
			t.check('다른 열 위에서는 이동선이 없다(원래 열에도 남지 않는다)', lineOverOther.shown === false, JSON.stringify(lineOverOther));

			// 원래 열로 돌아와 B 와 C 사이 — 열 안 차례 바꾸기라 그 열에 선이 다시 선다.
			const between = { x: a.cx, y: (b.y + b.h + c.y) / 2 };
			await t.glide({ x: d.cx, y: d.cy }, between, 10, 1);
			const lineBack = await line();
			t.check('원래 열로 돌아오면 그 열 안에 이동선이 다시 선다', lineBack.shown === true && lineBack.inColumn === 0, JSON.stringify(lineBack));

			await t.mouse('mouseReleased', between.x, between.y, { buttons: 0 });
			await t.sleep(150);
			const after = await t.evaluate(`({ order: __view.config.stored.manualOrder || null, fm: __fm })`);
			t.check('원래 열에 놓으면 차례만 바뀐다', JSON.stringify(after.order) === '["notes/B.md","notes/A.md","notes/C.md","notes/D.md"]' && Object.keys(after.fm).length === 0, JSON.stringify(after));
		},
	},
	{
		name: 'hidden-columns',
		title: '표 — 열을 숨긴 뒤 다른 열을 끈다(풀에 감춘 헤더)',
		async run(t) {
			await t.load();
			await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(TABLE_GROUPS)}, props: ['file.name', 'note.status', 'note.due'] })`);
			await t.evaluate(`__update({ groups: ${JSON.stringify(TABLE_GROUPS)}, props: ['file.name', 'note.status'] })`);

			const hidden = await t.evaluate('__hiddenFacts()');
			t.check('(실물 형상) 감춘 헤더는 hide() 가 display 만 바꿔 .hidden 이 거짓이다', hidden.headers.length === 1 && hidden.headers[0].hiddenIsFalse === true, JSON.stringify(hidden.headers));

			const first = await t.evaluate(`__rect('.bases-plus-th', 0)`);
			const second = await t.evaluate(`__rect('.bases-plus-th', 1)`);
			await pointerDrag(t, { x: first.cx, y: first.cy }, { x: second.x + second.w - 4, y: first.cy }, 8);

			const after = await t.evaluate('__state()');
			t.check('숨긴 열이 차례에 다시 섞이지 않는다', JSON.stringify(after.order) === '["note.status","file.name"]', JSON.stringify(after.order));
		},
	},
	{
		name: 'hidden-heading',
		title: '표 — 그룹 하나가 사라진 뒤(풀에 감춘 헤딩) 이름 링크를 끈다',
		async run(t) {
			await t.load();
			await t.evaluate(`__mount('bases-plus-table', { groups: { 진행중: ['A', 'B'], 완료: ['C'], 보류: ['D'] } })`);
			await t.evaluate(`__update({ groups: ${JSON.stringify(TABLE_GROUPS)} })`);
			await t.evaluate('__resetLog()');

			const hidden = await t.evaluate('__hiddenFacts()');
			t.check('(전제) 헤딩 하나가 풀에 감춰져 있다', hidden.headings === 1, String(hidden.headings));

			const link = await t.evaluate(`__rect('.bases-plus-row .internal-link', 0)`);
			const heading = await t.evaluate(`__rect('.bases-plus-group-heading', 1)`);
			const drag = await grabLink(t, link);
			t.check('(실물) 이름 링크를 잡고 움직이면 HTML5 드래그가 시작된다', drag !== null);
			if (!drag) return;

			await dropAt(t, drag, { x: heading.cx, y: heading.cy });
			const after = await t.evaluate('__state()');
			t.check('놓으면 그 그룹의 값으로 바뀐다', after.fm['notes/A.md']?.status === '완료', JSON.stringify(after.fm));
		},
	},
	{
		name: 'hidden-cards',
		title: '칸반 — 카드가 빠져 풀에 감춘 카드가 남은 뒤 카드를 끈다',
		async run(t) {
			await t.load();
			await t.evaluate(`__mount('bases-plus-kanban', { groups: { 진행중: ['A', 'B', 'C'], 완료: ['D'] } })`);
			await t.evaluate(`__update({ groups: { 진행중: ['A'], 완료: ['B', 'C', 'D'] } })`);
			await t.evaluate('__resetLog()');

			const hidden = await t.evaluate('__hiddenFacts()');
			t.check('(전제) 카드 둘이 풀에 감춰져 있다', hidden.cards === 2, String(hidden.cards));

			const card = await t.evaluate(`__rect('.bases-plus-kb-card', 0)`);
			const column = await t.evaluate(`__rect('.bases-plus-kb-column', 1)`);
			await pointerDrag(t, { x: card.cx, y: card.cy }, { x: column.cx, y: card.cy }, 10);

			const after = await t.evaluate('__state()');
			t.check('놓으면 그 열의 값으로 바뀐다', after.fm['notes/A.md']?.status === '완료', JSON.stringify(after.fm));
		},
	},
	{
		name: 'pager',
		title: '페이저 — 칸반 열 페이저와 표의 두 페이저가 한 줄이다',
		async run(t) {
			await t.load();
			const measure = (selector) =>
				t.evaluate(`(() => {
					const bar = Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find((el) => el.offsetParent);
					if (!bar) return null;
					const kids = Array.from(bar.children).filter((el) => el.offsetParent);
					const middle = (el) => { const b = el.getBoundingClientRect(); return Math.round(b.top + b.height / 2); };
					const svg = bar.querySelector('svg');
					const column = bar.closest('.bases-plus-kb-column');
					return {
						display: getComputedStyle(bar).display,
						pieces: kids.length,
						oneRow: new Set(kids.map(middle)).size === 1,
						glyphFromColumn: svg && column ? Math.round(svg.getBoundingClientRect().left - column.getBoundingClientRect().left) : null,
					};
				})()`);
			const many = { 진행중: ['A', 'B', 'C', 'D', 'E'], 완료: ['F'] };

			await t.evaluate(`__mount('bases-plus-kanban', { groups: ${JSON.stringify(many)}, stored: { cardsPerColumn: '2' } })`);
			const kanban = await measure('.bases-plus-kb-pager');
			await t.shot('kanban');
			t.check('칸반 열 페이저가 한 줄이다', !!kanban && kanban.display === 'flex' && kanban.pieces === 3 && kanban.oneRow, JSON.stringify(kanban));
			t.check('칸반 페이저 글리프가 열 왼쪽 8px 축에 선다', !!kanban && kanban.glyphFromColumn === 8, JSON.stringify(kanban));

			await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(many)}, stored: { rowLimit: 'group-pages', groupSize: '2' } })`);
			const group = await measure('.bases-plus-group-pager');
			t.check('표 그룹 페이저가 한 줄이다', !!group && group.display === 'flex' && group.pieces === 3 && group.oneRow, JSON.stringify(group));

			await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(many)}, stored: { rowLimit: 'pages', pageSize: '2' } })`);
			const footer = await measure('.bases-plus-footer-bar');
			t.check('표 뷰 페이저가 한 줄이다', !!footer && footer.display === 'flex' && footer.pieces === 3 && footer.oneRow, JSON.stringify(footer));
		},
	},
	{
		name: 'chip-reorder',
		title: '표 — 알약을 끌어 목록 값 차례를 바꾼다',
		async run(t) {
			await mountChips(t);
			const first = await t.evaluate(`__rect(${JSON.stringify(PILL)}, 0)`);
			const third = await t.evaluate(`__rect(${JSON.stringify(PILL)}, 2)`);
			const { native, over } = await pointerDrag(t, { x: first.cx, y: first.cy }, { x: third.x + third.w - 2, y: third.cy }, 10);
			const selection = await t.evaluate('String(getSelection())');

			t.check('알약은 HTML5 드래그를 시작하지 않는다', native === null);
			t.check('끄는 동안 그 알약이 잡힌다', over.dragging >= 1, String(over.dragging));
			t.check('끄는 동안 글자 선택이 생기지 않는다', selection === '', JSON.stringify(selection));
			const tags = await firstTags(t);
			t.check('놓으면 그 차례로 저장된다', JSON.stringify(tags) === '["beta","gamma","alpha"]', JSON.stringify(tags));
			const focus = await focusState(t);
			// 끌기 뒤에는 지금 코드도 포커스를 가져가지 않는다(실측) — 기대 실패는 누르기 쪽뿐이다.
			t.check('끈 뒤 상시 입력칸이 포커스를 가져가지 않는다', !onChipInput(focus), JSON.stringify(focus));
		},
	},
	{
		name: 'chip-click',
		title: '표 — 알약을 한 번 누른다(끌지 않음)',
		async run(t) {
			await mountChips(t);
			const second = await t.evaluate(`__rect(${JSON.stringify(PILL)}, 1)`);
			// 손 떨림만큼(1px) 움직였다 — 문턱 안이라 끌기가 아니다.
			await t.mouse('mousePressed', second.cx, second.cy, { buttons: 1 });
			await t.mouse('mouseMoved', second.cx + 1, second.cy, { buttons: 1 });
			await t.mouse('mouseReleased', second.cx + 1, second.cy, { buttons: 0 });
			await t.sleep(80);

			const tags = await firstTags(t);
			const dragging = await t.evaluate(`document.querySelectorAll('.is-being-dragged').length`);
			t.check('누르기만 하면 차례가 그대로다', JSON.stringify(tags) === JSON.stringify(CHIP_TAGS), JSON.stringify(tags));
			t.check('끌기 상태가 남지 않는다', dragging === 0, String(dragging));
			const focus = await focusState(t);
			checkKnown(t, KNOWN_CHIP_FOCUS, '누른 뒤 상시 입력칸이 포커스를 가져가지 않는다', !onChipInput(focus), JSON.stringify(focus));
		},
	},
	{
		name: 'chip-dblclick',
		title: '표 — 알약이 여럿인 칸에서 알약을 더블클릭해 고친다',
		async run(t) {
			await mountChips(t);
			const second = await t.evaluate(`__rect(${JSON.stringify(PILL)}, 1)`);
			await doubleClick(t, second.cx, second.cy);

			const editing = await t.evaluate(`(() => {
				const input = document.querySelector('.bases-plus-pill-input');
				return { input: !!input, value: input ? input.value : null, focused: !!input && document.activeElement === input };
			})()`);
			t.check('더블클릭한 그 알약이 입력으로 바뀐다', editing.input && editing.value === 'beta', JSON.stringify(editing));
			t.check('그 입력에 포커스가 간다', editing.focused, JSON.stringify(editing));
			if (!editing.input) return;

			await t.evaluate(`(() => { const input = document.querySelector('.bases-plus-pill-input'); input.select(); return true; })()`);
			await t.send('Input.insertText', { text: 'X' });
			await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
			await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
			await t.sleep(80);
			const tags = await firstTags(t);
			t.check('Enter 로 그 값만 바뀐다', JSON.stringify(tags) === '["alpha","X","gamma"]', JSON.stringify(tags));
		},
	},
	{
		name: 'chip-reedit',
		title: '표 — 한 행의 알약을 고쳐 확정한 뒤 같은 행 알약을 다시 고친다',
		async run(t) {
			await mountChips(t);

			/*
			 * 마스터 확인: "하나의 row 의 리스트항목에서 첫번째를 수정 후 이 후 첫번째든 두번째든 수정 안됨. 다른 row 를
			 * 수정 후 다시 수정을 하려고 하면 정상 동작 함". 고친 뒤 실물은 저장이 메타데이터 갱신으로 돌아와 뷰를 다시
			 * 그린다 — 여기서는 저장 뒤 onDataUpdated 를 불러 그 차례를 흉내 낸다.
			 */
			const editAt = async (index, text) => {
				const pill = await t.evaluate(`__rect(${JSON.stringify(PILL)}, ${index})`);
				await doubleClick(t, pill.cx, pill.cy);
				const opened = await t.evaluate(`(() => { const input = document.querySelector('.bases-plus-pill-input'); if (!input) return false; input.select(); return true; })()`);
				if (!opened) return false;
				await t.send('Input.insertText', { text });
				await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
				await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
				await t.sleep(80);
				await t.evaluate('__view.onDataUpdated()');
				await t.sleep(50);
				return true;
			};

			t.check('첫 편집이 열린다', await editAt(0, 'one'));
			t.check('첫 편집이 저장된다', JSON.stringify(await firstTags(t)) === '["one","beta","gamma"]', JSON.stringify(await firstTags(t)));

			const left = await t.evaluate(`(() => ({ inputs: document.querySelectorAll('.bases-plus-pill-input').length, editingPills: document.querySelectorAll('.multi-select-pill.is-editing').length }))()`);
			t.check('확정 뒤 열린 편집이 남지 않는다', left.inputs === 0 && left.editingPills === 0, JSON.stringify(left));

			t.check('같은 행의 같은 알약을 다시 고칠 수 있다', await editAt(0, 'two'));
			t.check('같은 행의 다른 알약도 고칠 수 있다', await editAt(1, 'three'));
			t.check('두 번째·세 번째 편집도 저장된다', JSON.stringify(await firstTags(t)) === '["two","three","gamma"]', JSON.stringify(await firstTags(t)));
		},
	},
	{
		name: 'chip-remove',
		title: '표 — 알약의 x 를 한 번 눌러 지운다',
		async run(t) {
			await mountChips(t);
			const remove = await t.evaluate(`__rect('.bases-plus-chips .multi-select-pill-remove-button', 0)`);
			t.check('(전제) x 가 보인다', remove !== null, JSON.stringify(remove));
			if (!remove) return;

			await t.mouse('mousePressed', remove.cx, remove.cy, { buttons: 1 });
			await t.mouse('mouseReleased', remove.cx, remove.cy, { buttons: 0 });
			await t.sleep(80);
			const tags = await firstTags(t);
			t.check('한 번 눌러 그 값이 지워진다', JSON.stringify(tags) === '["beta","gamma"]', JSON.stringify(tags));
		},
	},
	{
		name: 'chip-cell-gutter',
		title: '표 — 좁은 알약 칸(120px)에서 셀 여백을 눌러 상시 입력칸을 연다',
		async run(t) {
			await t.load();
			await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(TABLE_GROUPS)}, props: ['file.name', 'note.tags'], tags: ${JSON.stringify(CHIP_TAGS)}, stored: { columnSize: { 'note.tags': 120 } } })`);
			await t.evaluate('__resetLog()');

			/*
			 * 칸 가운데 줄을 1px 마다 짚어 무엇이 눌리는지 센다 — 알약·x 는 입력칸을 열지 않고, 칸 안 빈자리·입력칸·
			 * 셀 여백(셀 상자·값 상자)이 연다. 알약이 칸을 채우면 입력칸은 가로 스크롤 끝으로 밀려 안 보인다.
			 */
			const facts = await t.evaluate(`(() => {
				const cell = document.querySelector('.bases-plus-row .bases-plus-cell[data-property="note.tags"]');
				const value = cell.querySelector('.bases-plus-value');
				const chips = cell.querySelector('.bases-plus-chips');
				const input = chips.querySelector('.bases-plus-chip-input');
				const c = cell.getBoundingClientRect(), b = chips.getBoundingClientRect(), i = input.getBoundingClientRect();
				const y = b.top + b.height / 2;
				let opens = 0, gutter = null;
				for (let x = Math.ceil(c.left) + 1; x < c.right - 1; x++) {
					const el = document.elementFromPoint(x, y);
					if (el === cell || el === value) { opens++; if (!gutter) gutter = { x, y }; }
					else if (el === chips || el === input) opens++;
				}
				const inputVisible = Math.max(0, Math.round(Math.min(i.right, b.right) - Math.max(i.left, b.left)));
				return { width: Math.round(c.width), opens, gutter, inputVisible };
			})()`);
			t.check('(전제) 알약이 칸을 채워 입력칸이 보이지 않는다', facts.inputVisible === 0, JSON.stringify(facts));
			t.check('(전제) 누를 셀 여백이 있다', !!facts.gutter, JSON.stringify(facts));
			if (!facts.gutter) return;

			await t.mouse('mousePressed', facts.gutter.x, facts.gutter.y, { buttons: 1 });
			await t.mouse('mouseReleased', facts.gutter.x, facts.gutter.y, { buttons: 0 });
			await t.sleep(80);
			const focus = await focusState(t);
			t.check('셀 여백을 누르면 상시 입력칸이 포커스를 가져간다', onChipInput(focus), JSON.stringify(Object.assign({ shouldOpenPx: facts.opens }, focus)));
			const shown = await t.evaluate(`(() => {
				const chips = document.querySelector('.bases-plus-row .bases-plus-cell[data-property="note.tags"] .bases-plus-chips');
				const b = chips.getBoundingClientRect(), i = chips.querySelector('.bases-plus-chip-input').getBoundingClientRect();
				return Math.max(0, Math.round(Math.min(i.right, b.right) - Math.max(i.left, b.left)));
			})()`);
			t.check('열린 입력칸이 칸 안에 보인다(치는 글자가 보인다)', shown > 0, `보이는 폭 ${shown}px`);
		},
	},
	{
		name: 'timeline-linked',
		title: '타임라인 — 연관 행의 막대를 끌고 날짜 칸에 친다(쿼리 밖 파일에 쓴다)',
		async run(t) {
			await t.load();
			// Child C 는 날짜가 없다 — 빈 트랙을 눌러 시작을 잡는 줄이다(아래 ③).
			await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: { 'Child A': { start: '2026-08-11', end: '2026-08-13' }, 'Child B': { start: '2026-08-12T10:30' }, 'Child C': {} } })`);

			// 펼치기 — 진짜 클릭으로 부모 이름 앞 화살표를 누른다.
			const toggle = await t.evaluate(`__rect('.bases-plus-tl-link-toggle', 0)`);
			t.check('(전제) 연관 화살표가 보인다', toggle !== null, JSON.stringify(toggle));
			if (!toggle) return;
			await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
			await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
			await t.sleep(80);
			const rows = await t.evaluate(`document.querySelectorAll('.bases-plus-tl-row.is-linked').length`);
			t.check('(전제) 연관 행 셋이 펼쳐졌다', rows === 3, String(rows));
			await t.shot('expanded');

			// ① 막대 끌기 — Child A 의 막대를 두 칸 오른쪽으로. 눈금 폭은 뷰가 정한 값을 읽는다.
			const unit = await t.evaluate(`parseFloat(getComputedStyle(document.querySelector('.bases-plus-timeline')).getPropertyValue('--bases-plus-tl-unit-width'))`);
			await t.evaluate(`(() => { const bar = document.querySelector('.bases-plus-tl-row.is-linked .bases-plus-tl-bar'); bar.scrollIntoView({ inline: 'center', block: 'nearest' }); return true; })()`);
			const bar = await t.evaluate(`__rect('.bases-plus-tl-row.is-linked .bases-plus-tl-bar', 0)`);
			t.check('(전제) 연관 막대가 화면 안에 있다', !!bar && bar.cx > 0 && bar.cx < 900 && unit > 0, JSON.stringify({ bar, unit }));
			if (bar && unit > 0) {
				const { native } = await pointerDrag(t, { x: bar.cx, y: bar.cy }, { x: bar.cx + unit * 2, y: bar.cy }, 8);
				await t.sleep(80);
				const fm = (await t.evaluate('__state()')).fm['notes/Child A.md'];
				t.check('(실물) 막대 끌기는 네이티브 드래그가 아니다', !native, JSON.stringify(native));
				t.check('연관 막대를 끌면 그 파일의 기간이 두 칸 옮겨진다', fm.start === '2026-08-13' && fm.end === '2026-08-15', JSON.stringify(fm));
			}

			// ② 날짜 칸 — Child B 의 날짜시각 칸을 눌러 진짜 키로 친다. 시각이 지켜져야 한다.
			const input = await t.evaluate(`(() => {
				const rows = Array.from(document.querySelectorAll('.bases-plus-tl-row.is-linked'));
				const row = rows.find((el) => el.textContent.indexOf('Child B') !== -1);
				const el = row && row.querySelector('.bases-plus-cell[data-property="note.start"] input');
				if (!el) return null;
				el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
				const r = el.getBoundingClientRect();
				return { type: el.type, value: el.value, x: r.x, y: r.y, h: r.height };
			})()`);
			t.check('(전제) 연관 행 날짜시각 칸이 입력이다', !!input && input.type === 'datetime-local' && input.value === '2026-08-12T10:30', JSON.stringify(input));
			if (!input) return;
			// 달 칸(맨 앞)을 눌러 포커스를 준다.
			await t.mouse('mousePressed', input.x + 6, input.y + input.h / 2, { buttons: 1 });
			await t.mouse('mouseReleased', input.x + 6, input.y + input.h / 2, { buttons: 0 });
			await t.sleep(60);
			const focused = await t.evaluate(`document.activeElement && document.activeElement.type`);
			t.check('(실물) 날짜 칸을 누르면 입력이 포커스를 갖는다', focused === 'datetime-local', String(focused));
			// 달·일만 바꾼다(09/01). 연·시·분은 손대지 않는다 — 원래 시각이 남아야 한다.
			for (const ch of '0901') {
				await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, code: 'Digit' + ch, text: ch, windowsVirtualKeyCode: 48 + Number(ch) });
				await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code: 'Digit' + ch, windowsVirtualKeyCode: 48 + Number(ch) });
				await t.sleep(20);
			}
			await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
			await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
			await t.sleep(100);
			const fmB = (await t.evaluate('__state()')).fm['notes/Child B.md'];
			t.check('진짜 키로 친 날짜가 그 연관 파일에 써진다(시각 그대로)', fmB.start === '2026-09-01T10:30:00', JSON.stringify(fmB));
			t.check('부모 파일은 건드리지 않는다', !(await t.evaluate('__state()')).fm['notes/Parent.md'], JSON.stringify((await t.evaluate('__state()')).fm['notes/Parent.md']));

			// ③ 날짜 없는 연관 줄의 빈 트랙 — 진짜 클릭 한 번으로 그 자리 날짜를 시작으로 잡는다(쿼리 행과 같다).
			// 누를 자리는 부모 막대의 첫 칸 가운데다 — 두 트랙은 원점이 같아 같은 x 가 같은 날짜(2026-08-10)다.
			const spot = await t.evaluate(`(() => {
				const parent = document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar');
				parent.scrollIntoView({ inline: 'center', block: 'nearest' });
				const unit = parseFloat(getComputedStyle(document.querySelector('.bases-plus-timeline')).getPropertyValue('--bases-plus-tl-unit-width'));
				const row = Array.from(document.querySelectorAll('.bases-plus-tl-row.is-linked')).find((el) => el.textContent.indexOf('Child C') !== -1);
				const track = row && row.querySelector('.bases-plus-tl-track');
				if (!track) return null;
				const p = parent.getBoundingClientRect(), r = track.getBoundingClientRect();
				return { x: p.x + unit / 2, y: r.y + r.height / 2 };
			})()`);
			t.check('(전제) 날짜 없는 연관 줄의 트랙이 보인다', !!spot && spot.x > 320 && spot.x < 900, JSON.stringify(spot));
			if (!spot) return;
			await t.mouse('mousePressed', spot.x, spot.y, { buttons: 1 });
			await t.mouse('mouseReleased', spot.x, spot.y, { buttons: 0 });
			await t.sleep(120);
			const fmC = (await t.evaluate('__state()')).fm['notes/Child C.md'];
			t.check('날짜 없는 연관 줄의 빈 트랙을 누르면 그 날짜로 시작을 잡는다', !!fmC && fmC.start === '2026-08-10' && fmC.end === undefined, JSON.stringify(fmC));
		},
	},
	{
		name: 'timeline-linked-axis',
		title: '타임라인 — 쿼리 행보다 1년 이른 연관 파일을 펼치고 접는다(축 범위·보던 자리)',
		async run(t) {
			await t.load();
			await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: { Early: { start: '2025-03-03', end: '2025-03-05' } } })`);

			const facts = `(() => {
				const tl = document.querySelector('.bases-plus-timeline');
				const parent = document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar');
				const early = document.querySelector('.bases-plus-tl-row.is-linked .bases-plus-tl-bar');
				return {
					axis: parseFloat(getComputedStyle(tl).getPropertyValue('--bases-plus-tl-axis-width')),
					scrollLeft: tl.scrollLeft,
					parentX: Math.round(parent.getBoundingClientRect().x),
					earlyLeft: early && early.offsetParent ? parseFloat(early.style.left) : null,
				};
			})()`;
			// 부모 막대가 화면 가운데쯤 오게 민다 — 펼친 뒤에도 그 자리에 있어야 한다.
			await t.evaluate(`(() => { document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar').scrollIntoView({ inline: 'center', block: 'nearest' }); return true; })()`);
			const before = await t.evaluate(facts);
			t.check('(전제) 부모 막대가 화면 안에 있다', before.parentX > 320 && before.parentX < 900, JSON.stringify(before));
			/*
			 * 보던 자리가 0 이 아니어야 접을 때 깎임을 잰다 — 축이 줄어든 **뒤에** 스크롤을 읽으면 브라우저가 새 끝으로 깎아 둔 값이라
			 * 원점 보정이 0 으로 떨어진다(1.2 2차 확인 때 드러났다 — 그 전에는 이 자리가 늘 0 이라 우연히 통과했다).
			 */
			t.check('(전제) 보던 자리가 축 맨 앞이 아니다', before.scrollLeft > 0, JSON.stringify(before));

			const toggle = await t.evaluate(`__rect('.bases-plus-tl-link-toggle', 0)`);
			await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
			await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
			await t.sleep(80);
			const open = await t.evaluate(facts);
			t.check('펼치면 이른 연관 막대가 축 안에서 시작한다', open.earlyLeft !== null && open.earlyLeft >= 0, JSON.stringify(open));
			t.check('펼치면 축이 늘어난다', open.axis > before.axis, `${before.axis} → ${open.axis}`);
			t.check('펼쳐도 부모 막대가 화면 같은 자리다(보던 날짜 유지)', Math.abs(open.parentX - before.parentX) <= 1, `${before.parentX} → ${open.parentX} (scrollLeft ${before.scrollLeft} → ${open.scrollLeft})`);

			await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
			await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
			await t.sleep(80);
			const closed = await t.evaluate(facts);
			t.check('접으면 축이 돌아온다', closed.axis === before.axis, `${before.axis} → ${closed.axis}`);
			t.check('접어도 부모 막대가 화면 같은 자리다', Math.abs(closed.parentX - before.parentX) <= 1, `${before.parentX} → ${closed.parentX}`);
		},
	},
	{
		name: 'card-props-grid',
		title: '칸반 카드 — 속성 줄의 이름·값 열이 줄마다 맞는다(서브그리드)',
		async run(t) {
			/*
			 * 속성 줄은 바깥 두 열 그리드를 물려받는 서브그리드다(전에는 줄 상자가 없는 contents 표시 값 — 제출 검사가
			 * 부분 지원으로 경고했다). 줄이 자기 상자를 가져도 이름 열 폭·값 시작 x·baseline 이 그대로여야 한다.
			 */
			const measure = `(() => {
				const list = Array.from(document.querySelectorAll('.bases-plus-kb-card .bases-plus-cal-item-props')).find((el) => el.getClientRects().length > 0);
				const rows = Array.from(list.querySelectorAll('.bases-plus-cal-item-prop')).filter((row) => row.style.display !== 'none');
				const lr = list.getBoundingClientRect();
				return {
					display: rows.map((row) => getComputedStyle(row).display),
					valueX: rows.map((row) => Math.round((row.querySelector('.bases-plus-cal-prop-value').getBoundingClientRect().left - lr.left) * 10) / 10),
					nameTopGap: rows.map((row) => {
						const n = row.querySelector('.bases-plus-cal-prop-name');
						if (!n.getClientRects().length) return null;
						return Math.round((row.querySelector('.bases-plus-cal-prop-value').getBoundingClientRect().top - n.getBoundingClientRect().top) * 10) / 10;
					}),
				};
			})()`;

			await t.load();
			await t.evaluate(`__mount('bases-plus-kanban', { groups: ${JSON.stringify(TABLE_GROUPS)}, props: ['file.name', 'note.status', 'note.due'] })`);
			const names = await t.evaluate(measure);
			t.check('(전제) 줄이 둘 이상이다', names.valueX.length >= 2, JSON.stringify(names));
			t.check('줄은 자기 상자를 가진 그리드다', names.display.every((d) => d === 'grid'), JSON.stringify(names.display));
			t.check('줄마다 값이 같은 x 에서 시작한다', names.valueX.every((x) => x === names.valueX[0]) && names.valueX[0] > 0, JSON.stringify(names.valueX));
			t.check('이름과 값이 같은 높이에 선다(baseline)', names.nameTopGap.every((gap) => gap !== null && Math.abs(gap) <= 0.5), JSON.stringify(names.nameTopGap));

			await t.load();
			await t.evaluate(`__mount('bases-plus-kanban', { groups: ${JSON.stringify(TABLE_GROUPS)}, props: ['file.name', 'note.status', 'note.due'], stored: { propertyDisplay: 'values' } })`);
			const values = await t.evaluate(measure);
			t.check('값만 보기에서는 값이 줄 맨 앞에서 시작한다', values.valueX.every((x) => x === 0), JSON.stringify(values.valueX));
		},
	},
	{
		name: 'timeline-linked-open',
		title: '타임라인 — 연관 행 이름을 진짜 클릭으로 눌러 옵션의 열기 방식(모달)으로 연다',
		async run(t) {
			await t.load();
			await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: { 'Child A': { start: '2026-08-11' } } })`);
			const toggle = await t.evaluate(`__rect('.bases-plus-tl-link-toggle', 0)`);
			await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
			await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
			await t.sleep(80);

			/*
			 * 코어 링크 리스너를 **같은 계약**으로 단다 — 코어 `renderFileLink` 는 링크 요소에 직접 click 을 걸고
			 * `defaultPrevented` 를 보지 않고 연다. 우리 처리가 캡처 단계에서 전파를 끊어야 이것이 안 돈다.
			 */
			const ready = await t.evaluate(`(() => {
				const link = document.querySelector('.bases-plus-tl-row.is-linked .bases-plus-cell .internal-link');
				if (!link) return false;
				window.__coreOpens = 0;
				link.addEventListener('click', () => { window.__coreOpens++; });
				link.scrollIntoView({ block: 'nearest', inline: 'nearest' });
				return true;
			})()`);
			t.check('(전제) 연관 행 이름이 링크다', ready);
			if (!ready) return;
			const modals = `window.__modules.obsidian.Modal.instances.map((m) => ({ open: m.isOpen, file: m.file ? m.file.path : null }))`;
			const link = await t.evaluate(`__rect('.bases-plus-tl-row.is-linked .bases-plus-cell .internal-link', 0)`);

			await t.mouse('mousePressed', link.cx, link.cy, { buttons: 1 });
			await t.mouse('mouseReleased', link.cx, link.cy, { buttons: 0 });
			await t.sleep(120);
			const opened = await t.evaluate(modals);
			t.check('누르면 그 연관 파일이 모달로 열린다', opened.length === 1 && opened[0].open && opened[0].file === 'notes/Child A.md', JSON.stringify(opened));
			t.check('코어 링크 동작은 돌지 않는다(한 번 클릭에 두 번 열리지 않는다)', (await t.evaluate('window.__coreOpens')) === 0, String(await t.evaluate('window.__coreOpens')));
			await t.evaluate(`window.__modules.obsidian.Modal.instances.forEach((m) => m.isOpen && m.close()); true`);

			// Cmd 클릭은 코어에 넘긴다 — 쿼리 행 이름과 같은 규칙이다(CDP modifiers 4 = Meta).
			await t.mouse('mousePressed', link.cx, link.cy, { buttons: 1, modifiers: 4 });
			await t.mouse('mouseReleased', link.cx, link.cy, { buttons: 0, modifiers: 4 });
			await t.sleep(120);
			t.check('Cmd 클릭은 코어 링크 동작이 받는다', (await t.evaluate('window.__coreOpens')) === 1 && (await t.evaluate(modals)).length === 1, String(await t.evaluate('window.__coreOpens')));
		},
	},
	{
		name: 'modal-escape',
		title: '달력 — 항목을 모달로 열고, 다른 플러그인이 쏘는 가짜 Esc 와 갱신을 견딘 뒤 진짜 Esc 로 닫는다',
		async run(t) {
			await t.load();
			await t.evaluate(`__mount('bases-plus-calendar', { groups: { 진행중: ['A'] }, props: ['file.name', 'note.due'], stored: { startDate: 'note.due' } })`);
			// 보는 달을 표본 날짜(2026-11)로 고정한다 — 달력은 오늘이 든 달을 열어 실행 날짜에 따라 항목이 사라진다.
			await t.evaluate(`(() => { __view.anchor = new Date(2026, 10, 1); __view.onDataUpdated(); return true; })()`);
			const item = await t.evaluate(`__rect('.bases-plus-cal-item', 0)`);
			t.check('(전제) 달력에 항목이 보인다', item !== null);
			if (!item) return;

			const modals = `window.__modules.obsidian.Modal.instances.map((m) => ({ open: m.isOpen, file: m.file ? m.file.path : null }))`;
			await t.mouse('mousePressed', item.cx, item.cy, { buttons: 1 });
			await t.mouse('mouseReleased', item.cx, item.cy, { buttons: 0 });
			await t.sleep(120);
			const opened = await t.evaluate(modals);
			t.check('(전제) 항목을 누르면 모달로 열린다', opened.length === 1 && opened[0].open && opened[0].file === 'notes/A.md', JSON.stringify(opened));

			// 모달이 떠 있는 동안 달력이 다시 그려져도(메타데이터·Tasks 갱신) 모달은 그대로다 — 가설 하나를 지운다.
			await t.evaluate(`(() => { for (let i = 0; i < 3; i++) __view.onDataUpdated(); return true; })()`);
			await t.sleep(100);
			t.check('모달이 떠 있는 동안 달력을 다시 그려도 그대로다', (await t.evaluate(modals))[0].open === true);

			/*
			 * Datepicker 플러그인(0.3.25 main.js `_Datepicker.close()`)이 하는 일 그대로다 — 날짜 위에 커서가 서거나 떠날 때마다
			 * 50ms 뒤 문서에 Esc keydown 을 쏜다. 옵시디언에서는 `activeDocument` 이고 여기서는 같은 문서다.
			 */
			await t.evaluate(`(() => {
				setTimeout(() => {
					const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true });
					document.dispatchEvent(escapeEvent);
				}, 50);
				return true;
			})()`);
			await t.sleep(150);
			const fake = await t.evaluate(`__keymap.seen.filter((k) => k.key === 'Escape')`);
			t.check('(실물) 문서에 쏜 Esc 는 키맵에 닿고 isTrusted 가 거짓이다', fake.length === 1 && fake[0].trusted === false, JSON.stringify(fake));
			t.check('남이 쏜 가짜 Esc 로는 모달이 닫히지 않는다', (await t.evaluate(modals))[0].open === true);

			// 사람이 누른 Esc — CDP 키 입력은 브라우저가 진짜 입력으로 낸다.
			await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
			await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
			await t.sleep(80);
			const real = await t.evaluate(`__keymap.seen.filter((k) => k.key === 'Escape')`);
			t.check('(실물) 진짜 키 입력의 Esc 는 isTrusted 가 참이다', real.length === 2 && real[1].trusted === true, JSON.stringify(real));
			t.check('사람이 누른 Esc 로는 닫힌다', (await t.evaluate(modals))[0].open === false);
		},
	},
	{
		name: 'formula-tags-target',
		title: '[297] 표 — 수식으로 묶고 그룹 대상 속성을 태그로 고른 표에서 태그 둘인 노트의 이름을 다른 묶음에 놓는다',
		async run(t) {
			await t.load();
			await t.evaluate(`__mount('bases-plus-table', { groups: { g1: ['A'], g2: ['B'] }, groupBy: { property: 'formula.cat', direction: 'ASC' }, stored: { groupValueProperty: 'file.tags' } })`);
			// 실측 그대로 — 태그 둘인 노트(프론트매터는 그릴 때마다 __fm 에서 읽는다).
			await t.evaluate(`(() => { __fm['notes/A.md'] = { tags: ['프로젝트', '중요'] }; __view.onDataUpdated(); return true; })()`);
			await t.evaluate('__resetLog()');

			const link = await t.evaluate(`__rect('.bases-plus-row .internal-link', 0)`);
			const heading = await t.evaluate(`__rect('.bases-plus-group-heading', 1)`);
			const drag = await grabLink(t, link);
			t.check('(실물) 이름 링크를 잡고 움직이면 HTML5 드래그가 시작된다', drag !== null);
			if (!drag) return;

			await dropAt(t, drag, { x: heading.cx, y: heading.cy });
			const after = await t.evaluate('__state()');
			t.check('있던 태그를 두고 그룹 값을 끝에 더한다', JSON.stringify(after.fm['notes/A.md']?.tags) === '["프로젝트","중요","g2"]', JSON.stringify(after.fm['notes/A.md']));
			t.check('값을 썼으니 안내한다', after.notices.some((m) => m === 'Moved to g2.'), JSON.stringify(after.notices));
		},
	},
	{
		name: 'same-folder-move',
		title: '[299] 표 — 수식으로 묶고 그룹 대상 속성을 폴더로 고른 표에서 이미 그 폴더에 사는 노트를 다른 묶음에 놓는다',
		async run(t) {
			await t.load();
			// 수식이 폴더와 무관한 보드 — 모든 노트가 notes/ 에 산다. 놓아도 갈 폴더가 지금 폴더다.
			await t.evaluate(`__mount('bases-plus-table', { groups: { g1: ['A'], g2: ['B', 'C'] }, groupBy: { property: 'formula.cat', direction: 'ASC' }, stored: { groupValueProperty: 'file.folder' } })`);
			await t.evaluate(`(() => { __view.app.vault.folders.notes = { path: 'notes', name: 'notes', children: [] }; return true; })()`);
			await t.evaluate('__resetLog()');

			const link = await t.evaluate(`__rect('.bases-plus-row .internal-link', 0)`);
			const heading = await t.evaluate(`__rect('.bases-plus-group-heading', 1)`);
			const drag = await grabLink(t, link);
			t.check('(실물) 이름 링크를 잡고 움직이면 HTML5 드래그가 시작된다', drag !== null);
			if (!drag) return;

			const over = await dropAt(t, drag, { x: heading.cx, y: heading.cy });
			t.check('(전제) 다른 묶음 헤딩이 놓을 자리로 강조된다', over.dropTargets.length === 1, JSON.stringify(over.dropTargets));
			const after = await t.evaluate(`({ path: __view.data.data[0].file.path, notices: __state().notices })`);
			t.check('같은 폴더면 이름을 바꾸지 않는다', after.path === 'notes/A.md', JSON.stringify(after));
			t.check('바뀐 것이 없으면 안내하지 않는다', after.notices.length === 0, JSON.stringify(after.notices));
		},
	},
	{
		name: 'kanban-empty-column',
		title: '[296] 칸반 — 수식으로 묶고 대상을 폴더로 고른 보드에서 마지막 카드를 뺀 빈 열에 카드를 다시 놓는다',
		async run(t) {
			await t.load();
			// 수식 `file.folder.split('/')[-1]` 의 보드 — category 열의 노트는 graph/category 에 산다.
			const FORMULA = `groupBy: { property: 'formula.폴더수식', direction: 'ASC' }, stored: { groupValueProperty: 'file.folder' }`;
			await t.evaluate(`__mount('bases-plus-kanban', { groups: { '': ['A'], category: ['B'] }, paths: { A: 'A.md', B: 'graph/category/B.md' }, ${FORMULA} })`);
			await t.evaluate(`(() => { for (const p of ['graph', 'graph/category']) __view.app.vault.folders[p] = { path: p, name: p.slice(p.lastIndexOf('/') + 1), children: [] }; return true; })()`);
			// 마지막 카드가 다른 열로 갔다 — category 열은 기억으로만 남고 노트가 없다.
			await t.evaluate(`__update({ groups: { '': ['A', 'B'] }, paths: { A: 'A.md', B: 'B.md' } })`);
			await t.evaluate('__resetLog()');

			const columns = await t.evaluate(`Array.from(document.querySelectorAll('.bases-plus-kb-column')).filter((el) => el.getClientRects().length > 0).map((el) => ({ name: el.querySelector('.bases-plus-group-value').textContent, cards: el.querySelectorAll('.bases-plus-kb-card').length }))`);
			t.check('(전제) 빈 category 열이 남는다', columns.length === 2 && columns[1].name === 'category', JSON.stringify(columns));

			const card = await t.evaluate(`__rect('.bases-plus-kb-card', 0)`);
			const column = await t.evaluate(`__rect('.bases-plus-kb-column', 1)`);
			const { over } = await pointerDrag(t, { x: card.cx, y: card.cy }, { x: column.cx, y: card.cy }, 10);
			t.check('빈 열이 놓을 자리로 물든다', over.dropTargets.length === 1 && over.dropTargets[0].text === 'category', JSON.stringify(over.dropTargets));

			const after = await t.evaluate(`({ path: __view.data.data[0].file.path, folders: Object.keys(__view.app.vault.folders), notices: __state().notices })`);
			t.check('마지막으로 본 폴더 graph/category 로 간다', after.path === 'graph/category/A.md', JSON.stringify(after));
			t.check('최상위에 category 폴더를 짓지 않는다', after.folders.indexOf('category') === -1, JSON.stringify(after.folders));
		},
	},
	{
		name: 'kanban-no-home',
		title: '[296] 칸반 — 수식으로 묶고 대상을 폴더로 고른 보드에서 처음부터 노트가 없는 열(넣을 폴더를 모른다)에 카드를 놓는다',
		async run(t) {
			await t.load();
			await t.evaluate(`__mount('bases-plus-kanban', { groups: { '': ['A'], category: [] }, paths: { A: 'A.md' }, groupBy: { property: 'formula.폴더수식', direction: 'ASC' }, stored: { groupValueProperty: 'file.folder' } })`);
			await t.evaluate('__resetLog()');
			// + 의 실제 모습 — 코어 비활성 아이콘과 같은 0.4 여야 한다. 칸반의 "늘 보인다" 규칙(0,3,0)이 이겨 1 이던 자리다.
			const adds = await t.evaluate(`Array.from(document.querySelectorAll('.bases-plus-kb-column')).filter((el) => el.getClientRects().length > 0).map((el) => { const add = el.querySelector('.bases-plus-group-add'); const cs = getComputedStyle(add); return { disabled: add.classList.contains('is-disabled'), opacity: cs.opacity, cursor: cs.cursor }; })`);
			t.check('노트 없는 열의 + 는 흐리다 (opacity 0.4)', adds.length === 2 && adds[1].disabled && adds[1].opacity === '0.4' && adds[1].cursor === 'not-allowed', JSON.stringify(adds));
			t.check('(대조) 노트 있는 열의 + 는 또렷하다', adds.length === 2 && !adds[0].disabled && adds[0].opacity === '1', JSON.stringify(adds));
			await t.shot('no-home');

			const card = await t.evaluate(`__rect('.bases-plus-kb-card', 0)`);
			const column = await t.evaluate(`__rect('.bases-plus-kb-column', 1)`);
			const { over } = await pointerDrag(t, { x: card.cx, y: card.cy }, { x: column.cx, y: card.cy }, 10);
			t.check('그 열은 놓을 자리로 물들지 않는다', over.dropTargets.length === 0, JSON.stringify(over.dropTargets));
			const after = await t.evaluate(`({ path: __view.data.data[0].file.path, folders: Object.keys(__view.app.vault.folders), notices: __state().notices })`);
			t.check('놓아도 옮기지 않고 폴더도 짓지 않는다', after.path === 'A.md' && after.folders.length === 0 && after.notices.length === 0, JSON.stringify(after));
		},
	},
	{
		name: 'kanban-before-title',
		title: '[301] 칸반 — 제목 앞자리를 글 속성으로 고르면 알약이 서고, 진짜 클릭이 값 고르기를 연다(값을 true 로 덮지 않는다)',
		async run(t) {
			/*
			 * 1.2 요구 14 · 칸반 기준 F 7번. 1.1 칸반은 타입을 보지 않고 글리프를 그려 글 속성에서 누르면 `status: true` 가
			 * 됐다. 이제 달력과 같이 글 속성이면 알약이다 — 실물 CSS 에서 알약이 제목 앞에 서고 오른쪽 알약과 같은
			 * 모습인지, 진짜 클릭이 메뉴만 열고 노트를 쓰지도 열지도 않는지 본다.
			 */
			const measure = `(() => {
				const card = Array.from(document.querySelectorAll('.bases-plus-kb-card')).find((el) => el.getClientRects().length > 0);
				const lead = card.querySelector('.bases-plus-cal-lead-pill');
				const box = card.querySelector('.bases-plus-cal-check-box');
				const title = card.querySelector('.bases-plus-kb-card-title');
				const pill = card.querySelector('.bases-plus-cal-item-pill');
				const shown = (el) => !!el && el.getClientRects().length > 0;
				const style = (el) => { const cs = getComputedStyle(el); return { font: cs.fontSize, bg: cs.backgroundColor, radius: cs.borderTopLeftRadius }; };
				return {
					lead: shown(lead), box: shown(box), text: lead ? lead.textContent : null,
					leadRight: shown(lead) ? lead.getBoundingClientRect().right : null,
					titleLeft: title.getBoundingClientRect().left,
					leadStyle: shown(lead) ? style(lead) : null, pillStyle: shown(pill) ? style(pill) : null,
					leadWidth: shown(lead) ? lead.getBoundingClientRect().width : null, cardWidth: card.getBoundingClientRect().width,
				};
			})()`;
			const menus = `window.__modules.obsidian.Menu.instances.map((m) => ({ shown: m.shown, items: m.items.map((i) => i.title) }))`;
			/*
			 * 1.2 팀 결정 3 — 값 메뉴 자리에 **새 값 칸 + 이 base 의 값 목록**이 선다(코어 메뉴 안에는 입력칸을 세울 수 없다).
			 * 진짜 클릭 뒤 그 칸이 알약 자리에 서고 포커스를 쥐는지, 목록에 그 base 의 값이 있는지를 본다.
			 */
			const picker = `(() => {
				const input = document.querySelector('.bases-plus-value-input');
				const list = window.__modules.obsidian.AbstractInputSuggest.instances;
				const suggest = list[list.length - 1];
				return {
					input: !!input, focused: !!input && document.activeElement === input, value: input ? input.value : null,
					items: suggest && input ? suggest.getSuggestions(input.value).map((c) => c.value) : [],
				};
			})()`;
			const modals = `window.__modules.obsidian.Modal.instances.length`;

			await t.load();
			await t.evaluate(`__mount('bases-plus-kanban', { groups: ${JSON.stringify(TABLE_GROUPS)}, props: ['file.name', 'note.due'], stored: { checkboxProperty: 'note.status', listProperty: 'note.status' } })`);
			await t.evaluate('__resetLog()');
			const text = await t.evaluate(measure);
			await t.shot('lead-pill');

			t.check('글 속성이면 제목 앞에 알약이 선다', text.lead && text.text === '진행중', JSON.stringify(text));
			t.check('글리프는 서지 않는다', text.box === false, JSON.stringify(text));
			t.check('알약이 제목 앞(왼쪽)에 선다', text.lead && text.leadRight <= text.titleLeft + 0.5, JSON.stringify(text));
			t.check('오른쪽 값 알약과 같은 모습이다(글자 크기·바탕·모서리)', text.lead && JSON.stringify(text.leadStyle) === JSON.stringify(text.pillStyle), JSON.stringify([text.leadStyle, text.pillStyle]));
			t.check('제목 앞 알약은 카드 폭의 30% 를 넘지 않는다', text.lead && text.leadWidth <= text.cardWidth * 0.3 + 0.5, JSON.stringify(text));

			/*
			 * 제목 앞자리를 진짜로 누른다 — 서 있는 것이 알약이든 글리프든 그 자리다. 1.1 은 여기에 글리프가 서 있어
			 * 한 번 누르면 `status: true` 가 됐다. 무엇이 서 있든 노트는 그대로여야 한다.
			 */
			const slot = text.lead ? '.bases-plus-cal-lead-pill' : '.bases-plus-cal-check-box';
			const lead = await t.evaluate(`__rect('${slot}', 0)`);
			await t.mouse('mousePressed', lead.cx, lead.cy, { buttons: 1 });
			await t.mouse('mouseReleased', lead.cx, lead.cy, { buttons: 0 });
			await t.sleep(80);
			const clicked = { menus: await t.evaluate(menus), picker: await t.evaluate(picker), modals: await t.evaluate(modals), fm: (await t.evaluate('__state()')).fm };
			t.check('제목 앞자리를 눌러도 노트를 쓰지도 열지도 않는다', Object.keys(clicked.fm).length === 0 && clicked.modals === 0, JSON.stringify(clicked));
			t.check('진짜 클릭이 값 고르기를 연다 — 새 값 칸이 포커스를 쥐고 그 base 의 값이 목록에 있다',
				clicked.menus.length === 0 && clicked.picker.input && clicked.picker.focused && clicked.picker.value === '진행중' && clicked.picker.items.indexOf('진행중') !== -1,
				JSON.stringify(clicked));
			await t.shot('value-picker');

			// 진짜 키 입력 — 새 글을 치고 Enter 면 그 글로 쓴다(친 글자가 첫 줄이라 Enter 가 친 값을 고른다).
			await t.send('Input.insertText', { text: '검토' });
			await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
			await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
			await t.sleep(80);
			const typed = { fm: (await t.evaluate('__state()')).fm, picker: await t.evaluate(picker) };
			t.check('새 글을 쳐서 Enter 면 그 글로 쓰고 칸이 닫힌다', JSON.stringify(Object.values(typed.fm)).indexOf('"status":"검토"') !== -1 && !typed.picker.input, JSON.stringify(typed));
			// 아래 끌기 검사는 노트가 그대로인 상태에서 본다 — 방금 쓴 값을 비운다.
			await t.evaluate('(() => { const fm = __state().fm; Object.keys(fm).forEach((k) => delete fm[k]); return true; })()');

			/*
			 * 진짜 Esc — 열린 제안 창이 키맵에서 먼저 받는다(부트 키맵 = 코어 `onKeyEvent` 순서). 창만 닫히고 칸이 남으면 다음 바깥
			 * 누름에 버리려던 글이 써졌다. 칸까지 닫히고 아무것도 안 써져야 한다.
			 */
			const again = await t.evaluate(`__rect('${slot}', 0)`);
			await t.mouse('mousePressed', again.cx, again.cy, { buttons: 1 });
			await t.mouse('mouseReleased', again.cx, again.cy, { buttons: 0 });
			await t.sleep(80);
			await t.send('Input.insertText', { text: '버릴 글' });
			await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
			await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
			await t.sleep(80);
			const escaped = { picker: await t.evaluate(picker), fm: (await t.evaluate('__state()')).fm };
			const empty = await t.evaluate(`__rect('.bases-plus-kb-board', 0)`);
			await t.mouse('mousePressed', empty.x + empty.w - 4, empty.y + empty.h - 4, { buttons: 1 });
			await t.mouse('mouseReleased', empty.x + empty.w - 4, empty.y + empty.h - 4, { buttons: 0 });
			await t.sleep(80);
			const after = (await t.evaluate('__state()')).fm;
			t.check('진짜 Esc 는 칸까지 닫고 쓰지 않는다 — 이어 빈자리를 눌러도 쓰지 않는다', !escaped.picker.input && Object.keys(escaped.fm).length === 0 && Object.keys(after).length === 0,
				JSON.stringify({ escaped, after }));

			// 알약에서 시작한 누름은 카드 끌기가 아니다(D4) — 끊지 않으면 다른 열로 끌려가 값이 바뀐다.
			const column = await t.evaluate(`__rect('.bases-plus-kb-column', 1)`);
			const { over } = await pointerDrag(t, { x: lead.cx, y: lead.cy }, { x: column.cx, y: lead.cy }, 10);
			const dragged = (await t.evaluate('__state()')).fm;
			t.check('제목 앞자리에서 시작한 끌기는 카드를 잡지 않는다', over.dragging === 0 && Object.keys(dragged).length === 0, JSON.stringify({ dragging: over.dragging, fm: dragged }));

			// 대조 — 체크박스로 등록된 속성이면 글리프가 서고 알약은 물러난다(같은 카드 요소를 다시 쓴다).
			await t.evaluate(`(() => {
				__view.app.metadataTypeManager.getPropertyInfo = (key) => ({ name: key, widget: key === 'done' ? 'checkbox' : 'text', occurrences: 0 });
				__view.config.set('checkboxProperty', 'note.done');
				__view.config.set('checkboxWhenMissing', true);
				return __update({ groups: ${JSON.stringify(TABLE_GROUPS)} });
			})()`);
			const checkbox = await t.evaluate(measure);
			await t.shot('glyph');
			t.check('(대조) 체크박스 속성이면 글리프가 서고 알약은 물러난다', checkbox.box === true && checkbox.lead === false, JSON.stringify(checkbox));
		},
	},
	{
		name: 'edit-survives-update',
		title: '[304] 표·타임라인 — 칸에 치는 도중 그 노트가 바뀌어 다시 그려도 입력이 닫히지 않고 포커스가 남는다',
		async run(t) {
			/*
			 * 1.2 요구 11. "다른 곳에서 바뀐다" 는 코어가 쿼리를 다시 돌려 onDataUpdated 를 부르는 것이다 — 같은 노트의
			 * 새 값 객체가 온다(`__update`). 1.1 은 갱신마다 행을 전부 다시 붙였고(appendChild), 포커스가 든 행을 옮기는
			 * 순간 브라우저가 blur 를 내 편집기가 치던 값으로 확정되며 닫혔다.
			 */
			const focusFacts = `(() => {
				const el = document.activeElement;
				const row = el && el.closest && el.closest('.bases-plus-row');
				const cell = el && el.closest && el.closest('.bases-plus-cell');
				return { tag: el ? el.tagName : null, cls: el ? String(el.className) : null, value: el && 'value' in el ? el.value : null,
					row: row ? row.querySelector('.bases-plus-cell').textContent : null, property: cell ? cell.getAttribute('data-property') : null };
			})()`;
			const fm = async () => (await t.evaluate('__state()')).fm;

			// ① 표 — 글 칸(여러 줄 입력). C(완료 그룹)의 due 칸을 고친다.
			await t.load();
			await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(TABLE_GROUPS)}, props: ['file.name', 'note.status', 'note.due'] })`);
			const cell = await t.evaluate(`__rect('.bases-plus-row .bases-plus-cell[data-property="note.due"]', 2)`);
			await t.mouse('mousePressed', cell.cx, cell.cy, { buttons: 1 });
			await t.mouse('mouseReleased', cell.cx, cell.cy, { buttons: 0 });
			await t.sleep(60);
			await t.send('Input.insertText', { text: 'xyz' });
			const before = await t.evaluate(focusFacts);
			t.check('(전제) 글 칸 입력에 포커스가 있고 친 글자가 있다', before.tag === 'TEXTAREA' && /xyz$/.test(before.value || '') && before.row === 'C', JSON.stringify(before));
			await t.evaluate(`__update({ groups: ${JSON.stringify(TABLE_GROUPS)} })`);
			await t.sleep(60);
			const after = await t.evaluate(focusFacts);
			t.check('표 글 칸 — 다시 그려도 입력이 닫히지 않고 포커스가 남는다', after.tag === 'TEXTAREA' && after.value === before.value && after.property === 'note.due' && after.row === before.row, JSON.stringify(after));
			t.check('표 글 칸 — 치던 값이 저장되지 않는다(확정되지 않았다)', Object.keys(await fm()).length === 0, JSON.stringify(await fm()));

			// 그 노트의 그룹 값이 다른 곳에서 바뀌었다 — C 가 진행중으로 온다. 앞에 있던 완료 헤딩이 빠지며 행 사이에 낀다.
			await t.evaluate(`__update({ groups: { 진행중: ['A', 'B', 'C'] } })`);
			await t.sleep(60);
			const regrouped = await t.evaluate(focusFacts);
			const order = await t.evaluate(`Array.from(document.querySelectorAll('.bases-plus-rows > *')).filter((el) => el.getClientRects().length > 0 && !el.classList.contains('bases-plus-drop-indicator')).map((el) => el.classList.contains('bases-plus-group-heading') ? 'H:' + el.querySelector('.bases-plus-group-value').textContent : el.textContent.slice(0, 1)).join('|')`);
			t.check('표 글 칸 — 그룹이 바뀌어도 포커스가 남는다', regrouped.tag === 'TEXTAREA' && regrouped.value === before.value && regrouped.row === before.row, JSON.stringify(regrouped));
			t.check('표 — 그룹이 바뀐 화면 순서가 맞다', order === 'H:진행중|A|B|C', order);
			t.check('표 글 칸 — 그룹이 바뀌어도 치던 값이 저장되지 않는다', Object.keys(await fm()).length === 0, JSON.stringify(await fm()));

			// ② 표 — 알약 칸의 상시 입력.
			await t.load();
			await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(TABLE_GROUPS)}, props: ['file.name', 'note.tags'], tags: ${JSON.stringify(CHIP_TAGS)} })`);
			await t.evaluate(`document.querySelector('.bases-plus-row .bases-plus-cell[data-property="note.tags"] .bases-plus-chip-input').focus(); true`);
			await t.send('Input.insertText', { text: 'new' });
			const chipBefore = await t.evaluate(focusFacts);
			t.check('(전제) 알약 칸 입력에 포커스가 있다', /bases-plus-chip-input/.test(chipBefore.cls || '') && chipBefore.value === 'new', JSON.stringify(chipBefore));
			await t.evaluate(`__update({ groups: ${JSON.stringify(TABLE_GROUPS)} })`);
			await t.sleep(60);
			const chipAfter = await t.evaluate(focusFacts);
			t.check('표 알약 칸 — 다시 그려도 포커스와 친 글자가 남는다', /bases-plus-chip-input/.test(chipAfter.cls || '') && chipAfter.value === 'new', JSON.stringify(chipAfter));
			t.check('표 알약 칸 — 친 글자가 항목으로 굳지 않는다', JSON.stringify(await firstTags(t)) === JSON.stringify(CHIP_TAGS), JSON.stringify(await firstTags(t)));

			// ③ 타임라인 — 쿼리 행 날짜 칸, ④ 연관 행 날짜 칸.
			await t.load();
			await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: { 'Child B': { start: '2026-08-12' } } })`);
			const toggle = await t.evaluate(`__rect('.bases-plus-tl-link-toggle', 0)`);
			await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
			await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
			await t.sleep(80);

			for (const [label, selector] of [
				['타임라인 쿼리 행 날짜 칸', '.bases-plus-tl-row:not(.is-linked) .bases-plus-cell[data-property="note.start"] input'],
				['타임라인 연관 행 날짜 칸', '.bases-plus-tl-row.is-linked .bases-plus-cell[data-property="note.start"] input'],
			]) {
				const box = await t.evaluate(`(() => {
					const el = document.querySelector('${selector}');
					if (!el) return null;
					el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
					const r = el.getBoundingClientRect();
					return { x: r.x, y: r.y, h: r.height };
				})()`);
				t.check(`(전제) ${label}이 입력이다`, !!box, JSON.stringify(box));
				if (!box) continue;
				await t.mouse('mousePressed', box.x + 6, box.y + box.h / 2, { buttons: 1 });
				await t.mouse('mouseReleased', box.x + 6, box.y + box.h / 2, { buttons: 0 });
				await t.sleep(60);
				// 달만 친다 — 아직 확정(Enter·blur) 전이다.
				await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '0', code: 'Digit0', text: '0', windowsVirtualKeyCode: 48 });
				await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '0', code: 'Digit0', windowsVirtualKeyCode: 48 });
				await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '9', code: 'Digit9', text: '9', windowsVirtualKeyCode: 57 });
				await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '9', code: 'Digit9', windowsVirtualKeyCode: 57 });
				await t.sleep(40);
				const dateBefore = await t.evaluate(focusFacts);
				const fmBefore = JSON.stringify(await fm());
				t.check(`(전제) ${label}에 포커스가 있다`, dateBefore.tag === 'INPUT', JSON.stringify(dateBefore));
				await t.evaluate('__view.onDataUpdated(); true');
				await t.sleep(60);
				const dateAfter = await t.evaluate(focusFacts);
				t.check(`${label} — 다시 그려도 포커스가 남는다`, dateAfter.tag === 'INPUT' && dateAfter.row === dateBefore.row && dateAfter.value === dateBefore.value, JSON.stringify({ before: dateBefore, after: dateAfter }));
				t.check(`${label} — 다시 그리기가 값을 쓰지 않는다`, JSON.stringify(await fm()) === fmBefore, JSON.stringify(await fm()));
				await t.evaluate('document.activeElement && document.activeElement.blur(); true');
				await t.sleep(40);
			}
		},
	},
	{
		name: 'calendar-task-open',
		title: '[306] 달력 — 태스크를 진짜 클릭으로 누르면 그 노트가 열린다(시작 날짜가 없는 노트 · 누르는 사이 다시 그리기)',
		async run(t) {
			/*
			 * 1.2 요구 24. 노트 A 는 시작 날짜(due)가 있고 B 는 없다. 둘 다 본문에 기한 태스크가 있다. 태스크는 base 결과의
			 * 모든 노트에서 모으므로 둘 다 달력에 선다 — 누르면 그 노트가 열려야 한다(옵션의 열기 방식 = 모달).
			 */
			await t.load();
			await t.evaluate(`__mount('bases-plus-calendar', { groups: { 진행중: ['A', 'B'] }, props: ['file.name'], stored: { startDate: 'note.due', showTasks: 'both', openMode: 'modal' } })`);
			await t.evaluate(`(() => {
				const view = __view;
				// 보는 달을 표본 날짜(2026-11)로 고정한다 — 달력은 오늘이 든 달을 열어, 12월부터 아래 태스크가 화면 밖으로 빠졌다(modal-escape 와 같은 방법).
				view.anchor = new Date(2026, 10, 1);
				const body = { 'notes/A.md': '- [ ] A 할 일 📅 2026-11-12', 'notes/B.md': '- [ ] B 할 일 📅 2026-11-13' };
				// B 는 시작 날짜가 없다 — 값 읽기에서 due 만 비운다.
				const b = view.data.data.find((entry) => entry.file.path === 'notes/B.md');
				const original = b.getValue;
				b.getValue = (prop) => (prop === 'note.due' ? null : original(prop));
				view.app.metadataCache.getFileCache = (file) => (body[file.path] ? { listItems: [{ task: ' ', position: { start: { line: 0 } } }] } : null);
				view.app.vault.cachedRead = async (file) => body[file.path] || '';
				view.taskData = null;
				view.onDataUpdated();
				return true;
			})()`);
			await t.sleep(400);
			const tasks = await t.evaluate(`Array.from(document.querySelectorAll('.bases-plus-cal-task')).filter((el) => el.getClientRects().length > 0).map((el) => el.textContent)`);
			t.check('(전제) 두 노트의 태스크가 달력에 선다', tasks.length === 2, JSON.stringify(tasks));
			await t.shot('tasks');
			const modals = `window.__modules.obsidian.Modal.instances.filter((m) => m.isOpen).map((m) => m.file ? m.file.path : null)`;
			const closeAll = `window.__modules.obsidian.Modal.instances.forEach((m) => m.isOpen && m.close()); window.__modules.obsidian.Modal.instances.length = 0; true`;
			const taskRect = (label) => t.evaluate(`(() => {
				const el = Array.from(document.querySelectorAll('.bases-plus-cal-task')).find((item) => item.getClientRects().length > 0 && item.textContent.indexOf(${JSON.stringify(label)}) !== -1);
				if (!el) return null;
				const r = el.getBoundingClientRect();
				return { cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
			})()`);

			for (const [label, path] of [['A 할 일', 'notes/A.md'], ['B 할 일', 'notes/B.md']]) {
				const at = await taskRect(label);
				if (!at) continue;
				await t.mouse('mousePressed', at.cx, at.cy, { buttons: 1 });
				await t.mouse('mouseReleased', at.cx, at.cy, { buttons: 0 });
				await t.sleep(120);
				const opened = await t.evaluate(modals);
				t.check(`${label} — 누르면 그 노트가 열린다${path === 'notes/B.md' ? '(시작 날짜 없음)' : ''}`, opened.length === 1 && opened[0] === path, JSON.stringify(opened));
				await t.evaluate(closeAll);
			}

			// 우클릭 — 시작 날짜 없는 노트의 태스크도 열기 메뉴가 뜬다(진짜 오른쪽 버튼).
			const atB = await taskRect('B 할 일');
			if (atB) {
				const menusBefore = await t.evaluate('window.__modules.obsidian.Menu.instances.length');
				await t.mouse('mousePressed', atB.cx, atB.cy, { button: 'right', buttons: 2 });
				await t.mouse('mouseReleased', atB.cx, atB.cy, { button: 'right', buttons: 0 });
				await t.sleep(80);
				const menus = await t.evaluate(`window.__modules.obsidian.Menu.instances.slice(${menusBefore}).map((m) => ({ shown: m.shown, items: m.items.map((i) => i.title) }))`);
				t.check('B 할 일 — 우클릭하면 열기 메뉴가 뜬다(시작 날짜 없음)', menus.length === 1 && menus[0].shown && menus[0].items.length === 1, JSON.stringify(menus));
			}

			// 누르는 사이(누름과 뗌 사이)에 다시 그린다 — 태스크가 늦게 도착하거나 볼트가 바뀌면 생긴다.
			const at = await taskRect('A 할 일');
			if (at) {
				await t.mouse('mousePressed', at.cx, at.cy, { buttons: 1 });
				await t.evaluate('__view.onDataUpdated(); true');
				await t.mouse('mouseReleased', at.cx, at.cy, { buttons: 0 });
				await t.sleep(120);
				const opened = await t.evaluate(modals);
				t.check('누르는 사이 다시 그려도 그 노트가 열린다', opened.length === 1 && opened[0] === 'notes/A.md', JSON.stringify(opened));
				await t.evaluate(closeAll);
			}
		},
	},
	{
		name: 'calendar-title-move',
		title: '[404] 달력 — 제목을 진짜 마우스로 누르기만 하면 열리고, 잡고 끌면 통째로 옮겨진다(1.2 확인 시트 요청)',
		async run(t) {
			/*
			 * 제목 옮기기는 누르는 순간 캡처하지 않는다 — 캡처를 쥐면 뗄 때의 click 이 루트로 가서 제목 클릭이 노트를 못 연다.
			 * 노드 하네스는 click 이 어디로 가는지를 흉내 내지 못해 진짜 입력으로 본다. A 의 시작(due)은 2026-11-03 이다.
			 */
			await t.load();
			await t.evaluate(`__mount('bases-plus-calendar', { groups: { 진행중: ['A'] }, props: ['file.name'], stored: { startDate: 'note.due', openMode: 'modal' } })`);
			await t.evaluate(`(() => { __view.anchor = new Date(2026, 10, 1); __view.onDataUpdated(); return true; })()`);
			const title = await t.evaluate(`__rect('.bases-plus-cal-item-text', 0)`);
			t.check('(전제) 제목이 보인다', title !== null);
			if (!title) return;

			const modals = `window.__modules.obsidian.Modal.instances.filter((m) => m.isOpen).map((m) => m.file ? m.file.path : null)`;
			const closeAll = `window.__modules.obsidian.Modal.instances.forEach((m) => m.isOpen && m.close()); window.__modules.obsidian.Modal.instances.length = 0; true`;
			t.check('옮길 수 있는 제목은 손 모양이다', (await t.evaluate(`getComputedStyle(document.querySelector('.bases-plus-cal-item-text')).cursor`)) === 'grab');

			await t.mouse('mousePressed', title.cx, title.cy, { buttons: 1 });
			await t.mouse('mouseReleased', title.cx, title.cy, { buttons: 0 });
			await t.sleep(120);
			t.check('제목을 누르기만 하면 그 노트가 열린다', JSON.stringify(await t.evaluate(modals)) === '["notes/A.md"]', JSON.stringify(await t.evaluate(modals)));
			t.check('누르기만 하면 아무것도 안 쓴다', JSON.stringify(await t.evaluate(`window.__fm['notes/A.md'] || {}`)) === '{}');
			await t.evaluate(closeAll);

			// 두 칸 오른쪽으로 끈다 — 칸 폭은 주 폭 ÷ 7 이다(뷰와 같은 셈).
			const step = await t.evaluate(`(() => { const r = document.querySelector('.bases-plus-cal-week').getBoundingClientRect(); return r.width / 7; })()`);
			const x2 = title.cx + step * 2;
			await t.mouse('mousePressed', title.cx, title.cy, { buttons: 1 });
			for (let i = 1; i <= 6; i++) await t.mouse('mouseMoved', title.cx + ((x2 - title.cx) * i) / 6, title.cy, { buttons: 1 });
			await t.mouse('mouseReleased', x2, title.cy, { buttons: 0 });
			await t.sleep(150);
			const written = await t.evaluate(`window.__fm['notes/A.md'] || {}`);
			t.check('끌면 시작이 두 칸만큼 옮겨 써진다', written.due === '2026-11-05', JSON.stringify(written));
			t.check('끌어 놓은 뒤에는 노트가 열리지 않는다', (await t.evaluate(modals)).length === 0, JSON.stringify(await t.evaluate(modals)));
			await t.evaluate(closeAll);
		},
	},
	{
		name: 'calendar-title-jitter',
		title: '[405] 달력 — 긴 막대 제목을 칸 경계 바로 왼쪽에서 누르고 2px 떨면 클릭이다(교차 검토 지적 1)',
		async run(t) {
			/*
			 * 제목 옮기기는 칸이 바뀌는 것만으로 끌기가 되지 않는다 — 누른 자리에서 3px 을 넘어야 한다(타임라인 몸통과 같다).
			 * 고치기 전에는 11-03–11-06 막대가 `due 2026-11-04`·`end 2026-11-07` 로 써지고 노트가 안 열렸다(교차 검토 재현).
			 */
			const NAME = 'Alpha long title that spans several day cells';
			await t.load();
			await t.evaluate(`__mount('bases-plus-calendar', { groups: { 진행중: [${JSON.stringify(NAME)}] }, props: ['file.name'], stored: { startDate: 'note.due', endDate: 'note.end', openMode: 'modal' } })`);
			await t.evaluate(`(() => {
				const view = __view;
				const entry = view.data.data[0];
				const original = entry.getValue;
				entry.getValue = (prop) => prop === 'note.end' ? { toString: () => '2026-11-06', renderTo(el) { el.setText('2026-11-06'); } } : original(prop);
				view.anchor = new Date(2026, 10, 1);
				view.onDataUpdated();
				return true;
			})()`);
			const geo = await t.evaluate(`(() => {
				const title = document.querySelector('.bases-plus-cal-item-text');
				const box = title.getBoundingClientRect();
				const week = title.closest('.bases-plus-cal-week').getBoundingClientRect();
				const cell = week.width / 7;
				let edge = null;
				for (let c = 1; c < 7; c++) { const x = week.left + cell * c; if (x - 3 > box.left && x + 3 < box.right) { edge = x; break; } }
				return { cy: box.top + box.height / 2, edge };
			})()`);
			t.check('(전제) 제목이 칸 경계를 가로지른다', geo && geo.edge !== null, JSON.stringify(geo));
			if (!geo || geo.edge === null) return;

			const modals = `window.__modules.obsidian.Modal.instances.filter((m) => m.isOpen).length`;
			const written = `window.__fm[${JSON.stringify('notes/' + NAME + '.md')}] || {}`;
			await t.mouse('mousePressed', geo.edge - 1, geo.cy, { buttons: 1 });
			await t.mouse('mouseMoved', geo.edge + 1, geo.cy, { buttons: 1 });
			await t.mouse('mouseReleased', geo.edge + 1, geo.cy, { buttons: 0 });
			await t.sleep(150);
			t.check('2px 떨림은 클릭이다 — 쓰지 않는다', JSON.stringify(await t.evaluate(written)) === '{}', JSON.stringify(await t.evaluate(written)));
			t.check('2px 떨림은 클릭이다 — 노트가 열린다', (await t.evaluate(modals)) === 1, String(await t.evaluate(modals)));
			await t.evaluate(`window.__modules.obsidian.Modal.instances.forEach((m) => m.isOpen && m.close()); true`);

			// 대조군 — 같은 자리에서 4px 가면 하루 옮긴다.
			await t.mouse('mousePressed', geo.edge - 1, geo.cy, { buttons: 1 });
			await t.mouse('mouseMoved', geo.edge + 3, geo.cy, { buttons: 1 });
			await t.mouse('mouseReleased', geo.edge + 3, geo.cy, { buttons: 0 });
			await t.sleep(150);
			const moved = await t.evaluate(written);
			t.check('문턱을 넘으면 하루 옮긴다(대조군)', moved.due === '2026-11-04' && moved.end === '2026-11-07', JSON.stringify(moved));
			t.check('옮긴 뒤에는 노트가 열리지 않는다', (await t.evaluate(modals)) === 0);
		},
	},
	{
		name: 'timeline-linked-width',
		title: '[308] 타임라인 — 펼친 연관 행의 긴 이름도 첫 열 자동 폭이 잰다(잘리지 않는다)',
		async run(t) {
			/*
			 * 1.2 요구 35. 첫 열(이름)은 폭을 안 정하면 내용에 맞춰 잰다 — 쿼리 행만 재고 펼친 연관 행은 안 재서,
			 * 연관 이름이 쿼리 이름보다 길면 들여쓰기까지 더해 잘렸다. 상한(300px) 안의 길이로 본다.
			 */
			const LONG = 'Child with a longer name';
			const measure = `(() => {
				const rows = Array.from(document.querySelectorAll('.bases-plus-tl-row')).filter((el) => el.getClientRects().length > 0);
				return rows.map((row) => {
					const cell = row.querySelector('.bases-plus-cell');
					const link = cell.querySelector('.internal-link') || cell.querySelector('.bases-plus-value');
					const c = cell.getBoundingClientRect();
					const range = document.createRange();
					range.selectNodeContents(link);
					const text = range.getBoundingClientRect();
					return { linked: row.classList.contains('is-linked'), name: link.textContent, cell: Math.round(c.width), textRight: Math.round(text.right), cellRight: Math.round(c.right - parseFloat(getComputedStyle(cell).paddingInlineEnd || '0')) };
				});
			})()`;

			await t.load();
			await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: { ${JSON.stringify(LONG)}: { start: '2026-08-11' } } })`);
			const folded = await t.evaluate(measure);
			const toggle = await t.evaluate(`__rect('.bases-plus-tl-link-toggle', 0)`);
			await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
			await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
			await t.sleep(80);
			const rows = await t.evaluate(measure);
			await t.shot('expanded');
			const linked = rows.find((row) => row.linked);
			const parent = rows.find((row) => !row.linked);

			t.check('(전제) 연관 행이 펼쳐졌다', !!linked && linked.name === LONG, JSON.stringify(rows));
			if (!linked || !parent) return;
			t.check('연관 행 이름이 칸 안에서 끝난다(잘리지 않는다)', linked.textRight <= linked.cellRight + 0.5, JSON.stringify(linked));
			t.check('펼치면 첫 열이 연관 이름만큼 넓어진다', parent.cell > folded[0].cell, JSON.stringify({ folded: folded[0].cell, expanded: parent.cell }));
			t.check('쿼리 행과 연관 행의 첫 열 폭이 같다', parent.cell === linked.cell, JSON.stringify({ parent: parent.cell, linked: linked.cell }));

			// 접으면 다시 쿼리 행 이름만큼으로 돌아온다 — 펼친 줄만 잰다.
			await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
			await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
			await t.sleep(80);
			const again = await t.evaluate(measure);
			t.check('접으면 첫 열이 쿼리 이름 폭으로 돌아온다', again.length === 1 && again[0].cell === folded[0].cell, JSON.stringify({ folded: folded[0].cell, again: again.map((row) => row.cell) }));
		},
	},
	{
		name: 'timeline-linked-width-resizer',
		title: '[308] 타임라인 — 연관 행을 펼친 채 이름 열 경계를 눌렀다 떼고, 더블클릭으로 폭을 되돌려도 연관 이름이 잘리지 않는다',
		async run(t) {
			/*
			 * 교차 검토 지적 1(검토 재현 `qa-linked-width-click` 을 들였다). 끌지 않은 누르고 떼기와 더블클릭(폭 되돌리기)은
			 * 그리기 밖에서 내용 맞춤을 다시 잰다. 그때 연관 행이 빠져 첫 열이 부모 이름 폭으로 줄었다(199 → 72px).
			 */
			const LONG = 'Child with a longer name';
			const measure = `(() => {
				const rows = Array.from(document.querySelectorAll('.bases-plus-tl-row')).filter((el) => el.getClientRects().length > 0);
				return rows.map((row) => {
					const cell = row.querySelector('.bases-plus-cell');
					const link = cell.querySelector('.internal-link') || cell.querySelector('.bases-plus-value');
					const c = cell.getBoundingClientRect();
					const range = document.createRange();
					range.selectNodeContents(link);
					const text = range.getBoundingClientRect();
					return { linked: row.classList.contains('is-linked'), cell: Math.round(c.width), textRight: Math.round(text.right), cellRight: Math.round(c.right - parseFloat(getComputedStyle(cell).paddingInlineEnd || '0')) };
				});
			})()`;
			const fits = (rows) => { const linked = rows.find((r) => r.linked); return !!linked && linked.textRight <= linked.cellRight + 0.5; };

			await t.load();
			await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: { ${JSON.stringify(LONG)}: { start: '2026-08-11' } } })`);
			const toggle = await t.evaluate(`__rect('.bases-plus-tl-link-toggle', 0)`);
			await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
			await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
			await t.sleep(80);
			const before = await t.evaluate(measure);
			t.check('(전제) 펼친 연관 이름이 칸 안이다', fits(before), JSON.stringify(before));

			const rz = await t.evaluate(`__rect('.bases-plus-th-resizer', 0)`);
			await t.mouse('mousePressed', rz.cx, rz.cy, { buttons: 1 });
			await t.mouse('mouseReleased', rz.cx, rz.cy, { buttons: 0 });
			await t.sleep(80);
			const clicked = await t.evaluate(measure);
			await t.shot('after-click');
			t.check('경계를 누르고 떼기만 해도 연관 이름이 칸 안이다', fits(clicked) && clicked[0].cell === before[0].cell, JSON.stringify({ before, clicked }));

			await doubleClick(t, rz.cx, rz.cy);
			const reset = await t.evaluate(measure);
			const stored = await t.evaluate('__view.config.stored.columnSize || null');
			t.check('더블클릭으로 폭을 되돌려도 연관 이름이 칸 안이다', fits(reset) && reset[0].cell === before[0].cell && stored === null, JSON.stringify({ before, reset, stored }));
		},
	},
	{
		name: 'typed-text-value',
		title: '[303-2] 표 — 숫자·날짜·체크박스로 등록된 속성에 글이 적힌 칸을 진짜로 눌렀다 나간다',
		async run(t) {
			/*
			 * 1.2 마스터 결정 D18 — 값의 형태대로 고친다. 코어는 값을 등록 타입이 아니라 원문 형태로 만들어(글자는 글자 값)
			 * 숫자·날짜 속성에 글이 적힌 칸이 생긴다. 전에는 등록 타입의 숫자·날짜 입력이 떠 브라우저가 글자를 빈칸으로
			 * 비웠고, 나가면 빈 값 = 속성 삭제로 저장했다. 체크박스는 요구 14 의 가드가 막아 아무 일도 없었다.
			 */
			for (const widget of ['number', 'date', 'checkbox']) {
				await t.load();
				await t.evaluate(`(async () => {
					await __mount('bases-plus-table', { groups: { 진행중: ['A'] }, props: ['file.name', 'note.due'] });
					__view.app.metadataTypeManager.getPropertyInfo = (key) => ({ name: key, widget: key === 'due' ? '${widget}' : 'text', occurrences: 0 });
					window.__fm['notes/A.md'] = { due: 'next week' };
					// 글자 값 — 실물 StringValue 처럼 static type 이 'String' 이다(값 타입을 생성자에서 읽는다).
					const entry = __view.data.data[0];
					const original = entry.getValue;
					const text = { toString: () => 'next week', renderTo: (el) => el.setText('next week'), constructor: { type: 'String' } };
					entry.getValue = (prop) => (prop === 'note.due' ? text : original(prop));
					__view.onDataUpdated();
					return true;
				})()`);
				const cell = await t.evaluate(`__rect('.bases-plus-row .bases-plus-cell[data-property="note.due"]', 0)`);
				await t.mouse('mousePressed', cell.cx, cell.cy, { buttons: 1 });
				await t.mouse('mouseReleased', cell.cx, cell.cy, { buttons: 0 });
				await t.sleep(60);
				const editor = await t.evaluate(`(() => { const el = document.activeElement; return { tag: el.tagName, type: el.type || null, value: 'value' in el ? el.value : null }; })()`);
				await t.evaluate(`document.activeElement && document.activeElement.blur(); true`);
				await t.sleep(80);
				const fm = (await t.evaluate('__state()')).fm['notes/A.md'];
				t.check(`${widget} 속성 — 글 편집기가 뜨고 그 글이 보인다`, editor.tag === 'TEXTAREA' && editor.value === 'next week', JSON.stringify(editor));
				t.check(`${widget} 속성 — 그대로 나가도 원문이 남는다`, fm && fm.due === 'next week', JSON.stringify(fm));
			}
		},
	},
	{
		name: 'timeline-non-note-date',
		title: '[312·314] 타임라인 — 시작 날짜가 파일 날짜(file.ctime)인 막대는 끌리지 않고, 누르면 열리고, 아무것도 쓰지 않는다',
		async run(t) {
			/*
			 * 날짜 옵션은 파일 날짜·수식도 고를 수 있는데, 그 막대를 끌면 프론트매터에 `ctime` 이 새로 써졌다.
			 * 쓰기 쪽 막기에 더해 1.2 마스터 결정 D24 로 몸짓을 처음부터 막는다 — 쓸 수 없는 시작 손잡이는 없고, 막대는
			 * 끌어도 따라가지 않으며(커서도 손이 아니라 화살표), 움직이지 않고 떼면 열린다. 종료는 노트 속성이라 끝 손잡이는 남는다.
			 */
			await t.load();
			await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: {} })`);
			await t.evaluate(`(() => {
				const view = __view;
				const entry = view.data.data[0];
				const original = entry.getValue;
				const ctime = { toString: () => '2026-08-10', renderTo: (el) => el.setText('2026-08-10'), constructor: { type: 'Date' } };
				entry.getValue = (prop) => (prop === 'file.ctime' ? ctime : original(prop));
				view.config.set('startDate', 'file.ctime');
				window.__fm['notes/Parent.md'] = { start: '2026-08-10', end: '2026-08-12' };
				view.onDataUpdated();
				return true;
			})()`);
			await t.evaluate(`(() => { document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar').scrollIntoView({ inline: 'center', block: 'nearest' }); return true; })()`);
			const unit = await t.evaluate(`parseFloat(getComputedStyle(document.querySelector('.bases-plus-timeline')).getPropertyValue('--bases-plus-tl-unit-width'))`);
			const bar = await t.evaluate(`__rect('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar', 0)`);
			t.check('(전제) 시작이 file.ctime 인 막대가 화면에 있다', !!bar && unit > 0, JSON.stringify({ bar, unit }));
			if (!bar || !(unit > 0)) return;

			const looks = await t.evaluate(`(() => {
				const barEl = document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar');
				const shown = (sel) => { const el = barEl.querySelector(sel); return !!el && el.getClientRects().length > 0; };
				return { cursor: getComputedStyle(barEl).cursor, start: shown('.bases-plus-tl-bar-handle.mod-start'), end: shown('.bases-plus-tl-bar-handle.mod-end') };
			})()`);
			t.check('옮길 수 없는 막대의 커서는 손이 아니라 화살표다', looks.cursor === 'default', JSON.stringify(looks));
			t.check('쓸 수 없는 시작에는 손잡이가 없고, 노트 속성인 종료의 손잡이는 남는다', looks.start === false && looks.end === true, JSON.stringify(looks));

			// 끌기 — 누른 채 두 칸 옮기는 동안 막대가 따라가지 않는다.
			await t.mouse('mousePressed', bar.cx, bar.cy, { buttons: 1 });
			await t.glide({ x: bar.cx, y: bar.cy }, { x: bar.cx + unit * 2, y: bar.cy }, 8, 1);
			const during = await t.evaluate(`__rect('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar', 0)`);
			await t.mouse('mouseReleased', bar.cx + unit * 2, bar.cy, { buttons: 0 });
			await t.sleep(100);
			const fm = (await t.evaluate('__state()')).fm['notes/Parent.md'];
			const opened = await t.evaluate(`window.__modules.obsidian.Modal.instances.length`);
			t.check('끄는 동안 막대가 따라가지 않는다', !!during && Math.abs(during.x - bar.x) < 0.5, JSON.stringify({ before: bar.x, during: during && during.x }));
			t.check('끌어도 ctime 을 쓰지 않고 노트의 시작·종료도 그대로다', JSON.stringify(fm) === JSON.stringify({ start: '2026-08-10', end: '2026-08-12' }), JSON.stringify(fm));
			t.check('끈 뒤에는 열리지 않는다', opened === 0, String(opened));

			// 누르기 — 움직이지 않고 떼면 연다(옵션의 열기 방식 — 모달).
			await t.mouse('mousePressed', bar.cx, bar.cy, { buttons: 1 });
			await t.mouse('mouseReleased', bar.cx, bar.cy, { buttons: 0 });
			await t.sleep(120);
			const clicked = await t.evaluate(`window.__modules.obsidian.Modal.instances.filter((m) => m.isOpen).map((m) => m.file ? m.file.path : null)`);
			t.check('누르면 그 노트가 열린다', clicked.length === 1 && clicked[0] === 'notes/Parent.md', JSON.stringify(clicked));
	},
	},
	{
		name: 'timeline-pane-scroll',
		title: '[1.2-32] 타임라인 — 열이 왼쪽 판을 넘치면 판 안에서만 가로로 민다(띠·휠, 끝에서도 날짜 트랙으로 안 넘긴다)',
		async run(t) {
			/*
			 * 1.2 요구 32(마스터 답 ⓐ). 판 폭은 그대로 두고 넘친 열은 판 안에서 민다. 띠(판 아래 가로 스크롤)가 정본이고 칸과
			 * 열 머리가 같은 값만큼 밀린다. 넘치지 않으면 띠가 없다 — 지금 화면이 기본이다.
			 */
			const facts = `(() => {
				const tl = document.querySelector('.bases-plus-timeline');
				const strip = document.querySelector('.bases-plus-tl-pane-scroll');
				const label = document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-label');
				const heads = Array.from(document.querySelectorAll('.bases-plus-tl-corner-cols > .bases-plus-th')).filter((el) => el.getClientRects().length > 0);
				const cells = Array.from(label.querySelectorAll(':scope > .bases-plus-cell')).filter((el) => el.getClientRects().length > 0);
				const sr = strip.getBoundingClientRect(), lr = label.getBoundingClientRect();
				return {
					shown: strip.getClientRects().length > 0,
					stripLeft: Math.round(sr.left), stripWidth: Math.round(sr.width), stripHeight: Math.round(sr.height),
					labelLeft: Math.round(lr.left), labelWidth: Math.round(lr.width),
					max: strip.scrollWidth - strip.clientWidth, stripScroll: strip.scrollLeft,
					pane: getComputedStyle(tl).getPropertyValue('--bases-plus-tl-pane-scroll').trim(),
					outer: tl.scrollLeft,
					headLefts: heads.map((el) => Math.round(el.getBoundingClientRect().left)),
					cellLefts: cells.map((el) => Math.round(el.getBoundingClientRect().left)),
					cy: Math.round(lr.top + lr.height / 2), cx: Math.round(lr.left + lr.width / 2),
				};
			})()`;

			await t.load();
			await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: {} })`);
			const wide = await t.evaluate(facts);
			t.check('넘치지 않으면 띠가 없다(지금 화면 그대로)', wide.shown === false, JSON.stringify(wide));

			// 판을 좁혀 열이 넘치게 한다 — 구분선을 끈 것과 같은 저장 값이다.
			await t.evaluate(`(() => { __view.config.set('timelineLabelWidth', 150); __view.onDataUpdated(); return true; })()`);
			const before = await t.evaluate(facts);
			t.check('넘치면 판 아래에 띠가 선다', before.shown === true && before.stripHeight > 0, JSON.stringify(before));
			t.check('띠는 판과 같은 자리·같은 폭이다', before.stripLeft === before.labelLeft && before.stripWidth === before.labelWidth, JSON.stringify(before));
			t.check('띠로 밀 수 있는 끝이 넘친 만큼이다', before.max > 0, JSON.stringify(before));
			t.check('(전제) 밀기 전에는 머리와 칸의 열 자리가 같다', JSON.stringify(before.headLefts) === JSON.stringify(before.cellLefts), JSON.stringify(before));

			// 진짜 휠(가로)을 판 위에서 — 판만 밀리고 타임라인은 그대로다.
			await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: before.cx, y: before.cy, deltaX: 40, deltaY: 0 });
			await t.sleep(120);
			const wheeled = await t.evaluate(facts);
			t.check('판 위 가로 휠은 판을 민다', wheeled.pane === '40px' && wheeled.stripScroll === 40, JSON.stringify(wheeled));
			t.check('타임라인(바깥)은 움직이지 않는다', wheeled.outer === before.outer, JSON.stringify({ before: before.outer, after: wheeled.outer }));
			t.check('칸과 열 머리가 같은 만큼 밀린다(열 자리가 맞다)', JSON.stringify(wheeled.headLefts) === JSON.stringify(wheeled.cellLefts) && wheeled.cellLefts[0] === before.cellLefts[0] - 40, JSON.stringify(wheeled));

			// 띠를 끝까지 민다 — 띠가 정본이라 칸이 따라온다.
			await t.evaluate(`(() => { const s = document.querySelector('.bases-plus-tl-pane-scroll'); s.scrollLeft = s.scrollWidth; return true; })()`);
			await t.sleep(120);
			const end = await t.evaluate(facts);
			t.check('띠를 끝까지 밀면 칸이 넘친 만큼 밀린다', end.pane === end.max + 'px', JSON.stringify(end));

			/*
			 * 끝에서 더 굴려도 바깥(날짜 트랙)으로 넘기지 않는다(1.2 2차 확인 — "왼쪽 판 스크롤은 거기서만 동작했으면"). 전에는 겹친
			 * 스크롤의 기본 동작대로 넘겼다. 판 위 휠(뷰가 막는다)과 판 아래 띠 위 휠(진짜 스크롤 요소 — CSS 가 막는다) 둘 다 잰다.
			 */
			await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: end.cx, y: end.cy, deltaX: 60, deltaY: 0 });
			await t.sleep(150);
			const chained = await t.evaluate(facts);
			t.check('판 끝에서 더 굴려도 타임라인이 움직이지 않는다', chained.outer === end.outer && chained.pane === end.pane, JSON.stringify({ before: end.outer, after: chained.outer, pane: chained.pane }));
			const strip = await t.evaluate(`__rect('.bases-plus-tl-pane-scroll', 0)`);
			await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: strip.cx, y: strip.cy, deltaX: 60, deltaY: 0 });
			await t.sleep(150);
			const stripChained = await t.evaluate(facts);
			t.check('띠 끝에서 더 굴려도 타임라인이 움직이지 않는다', stripChained.outer === end.outer && stripChained.pane === end.pane, JSON.stringify({ before: end.outer, after: stripChained.outer, pane: stripChained.pane }));
			await t.shot('pane-scrolled');

			// 앞 끝도 같다 — 띠를 처음으로 돌리고 판·띠 위에서 앞으로 굴린다.
			await t.evaluate(`(() => { const s = document.querySelector('.bases-plus-tl-pane-scroll'); s.scrollLeft = 0; return true; })()`);
			await t.sleep(120);
			const start = await t.evaluate(facts);
			await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: start.cx, y: start.cy, deltaX: -60, deltaY: 0 });
			await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: strip.cx, y: strip.cy, deltaX: -60, deltaY: 0 });
			await t.sleep(150);
			const before0 = await t.evaluate(facts);
			t.check('앞 끝에서 더 굴려도(판·띠) 타임라인이 움직이지 않는다', before0.outer === start.outer && before0.pane === '0px', JSON.stringify({ before: start.outer, after: before0.outer, pane: before0.pane }));

			// 판을 다시 넓히면 넘침이 없어져 띠가 사라지고 밀기도 0 으로 돌아온다.
			await t.evaluate(`(() => { __view.config.set('timelineLabelWidth', 900); __view.onDataUpdated(); return true; })()`);
			const back = await t.evaluate(facts);
			t.check('넘침이 없어지면 띠가 사라지고 밀기가 0 이다', back.shown === false && back.pane === '0px', JSON.stringify(back));
		},
	},
	{
		name: 'timeline-axis-tail',
		title: '[1.2-33] 타임라인 — 축 끝 뒤에 화면 한 폭이 있고, 진짜 스크롤로 끝에 닿으면 한 폭 더 늘어난다',
		async run(t) {
			const facts = `(() => {
				const tl = document.querySelector('.bases-plus-timeline');
				const parent = document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar');
				const label = document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar-label');
				const lastSeg = Array.from(document.querySelectorAll('.bases-plus-tl-tier.is-last .bases-plus-tl-seg')).pop();
				return {
					axis: parseFloat(getComputedStyle(tl).getPropertyValue('--bases-plus-tl-axis-width')),
					track: tl.clientWidth - parseFloat(getComputedStyle(tl).getPropertyValue('--bases-plus-tl-label-width')),
					scrollLeft: tl.scrollLeft, scrollWidth: tl.scrollWidth, clientWidth: tl.clientWidth,
					barRight: parent ? parseFloat(parent.style.left) + parseFloat(parent.style.width) : null,
					labelText: label ? label.textContent : null,
					lastSeg: lastSeg ? lastSeg.textContent : null,
				};
			})()`;

			await t.load();
			// 오늘 끝나는 막대 — 원문의 "오늘 기준으로 … 텍스트가 길면 보여지지 않는다" 자리다.
			const today = new Date();
			const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
			const start = new Date(today); start.setDate(start.getDate() - 2);
			await t.evaluate(`__mountLinked({ parent: { start: '${iso(start)}', end: '${iso(today)}' }, children: {} })`);
			const first = await t.evaluate(facts);
			t.check('데이터 끝 뒤에 화면 한 폭 넘게 축이 남는다', first.axis - first.barRight >= first.track, JSON.stringify(first));

			await t.evaluate(`(() => { const tl = document.querySelector('.bases-plus-timeline'); tl.scrollLeft = tl.scrollWidth; return true; })()`);
			await t.sleep(150);
			const grown = await t.evaluate(facts);
			t.check('끝까지 밀면 축이 한 폭 더 늘어난다', grown.axis - first.axis >= first.track - 32, JSON.stringify({ before: first.axis, after: grown.axis, track: first.track }));
			t.check('늘어난 뒤에도 보던 자리 그대로다(끝으로 튀지 않는다)', grown.scrollLeft === first.scrollWidth - first.clientWidth, JSON.stringify({ before: first.scrollWidth - first.clientWidth, after: grown.scrollLeft }));
			await t.shot('extended');
		},
	},
	{
		name: 'timeline-linked-text',
		title: '[1.2-36] 타임라인 — 연관 행의 글 칸을 진짜 클릭으로 열고 진짜 키로 쳐서 그 연관 노트에 쓴다',
		async run(t) {
			await t.load();
			await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: { 'Child A': { start: '2026-08-11', end: '2026-08-13', status: '검토' } } })`);
			// 글 열을 하나 더 보인다 — 표시 속성은 툴바 몫이라 데이터를 갈아 끼우는 것과 같다.
			await t.evaluate(`(() => {
				const view = __view;
				const props = ['file.name', 'note.status', 'note.start', 'note.end'];
				view.allProperties = props;
				view.data = new window.__modules.obsidian.BasesQueryResult(view.data.data, props, null);
				view.onDataUpdated();
				return true;
			})()`);
			const toggle = await t.evaluate(`__rect('.bases-plus-tl-link-toggle', 0)`);
			if (!toggle) { t.check('(전제) 연관 화살표가 보인다', false); return; }
			await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
			await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
			await t.sleep(80);

			const cell = await t.evaluate(`__rect('.bases-plus-tl-row.is-linked .bases-plus-cell[data-property="note.status"]', 0)`);
			const shown = await t.evaluate(`(() => { const el = document.querySelector('.bases-plus-tl-row.is-linked .bases-plus-cell[data-property="note.status"]'); return el ? el.textContent : null; })()`);
			t.check('연관 행 글 칸에 그 노트의 값이 보인다', shown === '검토', String(shown));
			if (!cell) return;
			await t.mouse('mousePressed', cell.cx, cell.cy, { buttons: 1 });
			await t.mouse('mouseReleased', cell.cx, cell.cy, { buttons: 0 });
			await t.sleep(80);
			const editor = await t.evaluate(`(() => { const el = document.activeElement; return el ? { tag: el.tagName, value: el.value } : null; })()`);
			t.check('진짜 클릭이 글 편집기를 열고 포커스를 준다', !!editor && editor.tag === 'TEXTAREA' && editor.value === '검토', JSON.stringify(editor));
			await t.send('Input.insertText', { text: '완료' });
			await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
			await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
			await t.sleep(120);
			const fm = (await t.evaluate('__state()')).fm;
			t.check('진짜 키로 친 값이 그 연관 노트에 써진다', fm['notes/Child A.md'].status === '완료', JSON.stringify(fm['notes/Child A.md']));
			t.check('부모 노트는 건드리지 않는다', !fm['notes/Parent.md'] || fm['notes/Parent.md'].status === undefined, JSON.stringify(fm['notes/Parent.md']));
			await t.shot('edited');
		},
	},
	{
		name: 'timeline-chip-pick',
		title: '[1.2 2차] 타임라인 연관 행 목록 칸(80px)에 값을 고르고 쳐서 붙인다 — 알약이 칸 안에서 밀리지 않고, 떠나면 처음 모습',
		async run(t) {
			/*
			 * 원문 "상태를 선택시 알약이 잘 안보인다 … 스크롤 하면 알약이 이동되어 올바로 보인다". 마스터 캡처는 연관 행 status 칸에 값을
			 * 고른 직후 `…료 ×` 만 보였다. 원인 — 붙인 뒤 입력칸으로 돌아가는 `focus()` 가 칸을 가로로 밀었다(80px 칸 0 → 25).
			 * 고르기는 코어 제안 팝업 대신 같은 공개 진입점(`selectSuggestion`)을 부른다 — 스텁 팝업은 진짜 DOM 이 아니다.
			 */
			const facts = `(() => {
				const chips = document.querySelector('.bases-plus-tl-row.is-linked .bases-plus-cell[data-property="note.status"] .bases-plus-chips');
				const c = chips.getBoundingClientRect();
				const at = (el) => { const b = el.getBoundingClientRect(); return [Math.round(b.left - c.left), Math.round(b.right - c.left)]; };
				const input = chips.querySelector('.bases-plus-chip-input');
				return {
					width: chips.clientWidth, scrollLeft: chips.scrollLeft,
					pills: Array.from(chips.querySelectorAll('.multi-select-pill')).map(at), input: at(input),
					focused: document.activeElement === input, fm: window.__fm['notes/Child A.md'].status || null,
				};
			})()`;
			await t.load();
			await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: { 'Child A': { start: '2026-08-11', end: '2026-08-13' } } })`);
			await t.evaluate(`(() => {
				const view = __view;
				view.app.metadataTypeManager.getPropertyInfo = (key) => ({ name: key, widget: key === 'start' || key === 'end' ? 'date' : key === 'status' ? 'multitext' : 'text', occurrences: 0 });
				view.config.set('columnSize', { 'note.status': 80 });
				const props = ['file.name', 'note.start', 'note.status'];
				view.allProperties = props;
				view.data = new window.__modules.obsidian.BasesQueryResult(view.data.data, props, null);
				view.onDataUpdated();
				return true;
			})()`);
			const toggle = await t.evaluate(`__rect('.bases-plus-tl-link-toggle', 0)`);
			await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
			await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
			await t.sleep(100);
			const cell = await t.evaluate(`__rect('.bases-plus-tl-row.is-linked .bases-plus-cell[data-property="note.status"] .bases-plus-chips', 0)`);
			if (!cell) { t.check('(전제) 연관 행 목록 칸이 보인다', false); return; }
			await t.mouse('mousePressed', cell.cx, cell.cy, { buttons: 1 });
			await t.mouse('mouseReleased', cell.cx, cell.cy, { buttons: 0 });
			await t.sleep(80);

			// 고르기 — 알약 하나에 입력칸(최소 4ch)이 붙으면 80px 칸을 넘친다(넘침 25px).
			await t.evaluate(`(() => { const s = window.__modules.obsidian.AbstractInputSuggest.instances.find((x) => x.textInputEl === document.activeElement); s.selectSuggestion('완료'); return true; })()`);
			await t.sleep(120);
			const picked = await t.evaluate(facts);
			t.check('(전제) 고른 값이 그 연관 노트에 붙었다', JSON.stringify(picked.fm) === '["완료"]', JSON.stringify(picked));
			t.check('고른 직후 알약이 칸 안에 온전히 보인다(앞머리 0)', picked.pills.length === 1 && picked.pills[0][0] === 0 && picked.pills[0][1] <= picked.width, JSON.stringify(picked));
			t.check('입력칸 첫 글자 자리도 보인다(이어서 칠 수 있다)', picked.focused && picked.input[0] + 2 <= picked.width, JSON.stringify(picked));

			// 쳐서 붙이기 — 알약 둘이면 칸을 크게 넘친다. 방금 붙인 알약이 온전히 보인다.
			await t.send('Input.insertText', { text: '진행' });
			await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
			await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
			await t.sleep(120);
			const typed = await t.evaluate(facts);
			const last = typed.pills[typed.pills.length - 1] || [NaN, NaN];
			t.check('(전제) 친 값이 붙었다', JSON.stringify(typed.fm) === '["완료","진행"]', JSON.stringify(typed));
			t.check('Enter 로 붙인 알약이 칸 안에 온전히 보인다', last[0] >= 0 && last[1] <= typed.width, JSON.stringify(typed));
			await t.shot('typed');

			// 떠나면 처음 모습 — 다른 줄과 같이 알약 첫머리부터 보인다.
			await t.mouse('mousePressed', 5, 650, { buttons: 1 });
			await t.mouse('mouseReleased', 5, 650, { buttons: 0 });
			await t.sleep(120);
			const left = await t.evaluate(facts);
			t.check('칸을 떠나면 알약 첫머리부터 보인다(scrollLeft 0)', !left.focused && left.scrollLeft === 0 && left.pills[0][0] === 0, JSON.stringify(left));
		},
	},
	{
		name: 'chip-x-after-commit',
		title: '[1.2 2차 · 교차 검토 1] 좁은 목록 칸(80px)에 쳐서 Enter 로 붙인 직후 방금 붙인 알약의 x 를 진짜로 한 번 누른다 — 타임라인 연관 행과 표',
		async run(t) {
			/*
			 * 교차 검토 지적 1 — 붙인 뒤 칸이 밀려 있는 채(포커스는 입력칸) x 를 누르면, mousedown 기본 동작이 포커스를 알약으로 옮기고
			 * 그 blur 가 칸을 0 으로 되돌려 x 가 누름과 뗌 사이에 커서 밑에서 빠졌다. click 이 칸 상자로 가 입력칸에 포커스가 돌아와
			 * 다시 눌러도 같았다(main 은 한 번에 지워진다). 검토자 프로브를 들였다.
			 */
			const facts = (sel) => `(() => {
				const chips = document.querySelector('${sel}');
				const c = chips.getBoundingClientRect();
				const xs = Array.from(chips.querySelectorAll('.multi-select-pill-remove-button')).map((el) => { const b = el.getBoundingClientRect(); return { cx: Math.round(b.left + b.width / 2), cy: Math.round(b.top + b.height / 2), inCell: [Math.round(b.left - c.left), Math.round(b.right - c.left)] }; });
				return { width: chips.clientWidth, scrollLeft: chips.scrollLeft, xs, x: Math.round(c.left), y: Math.round(c.top + c.height / 2) };
			})()`;
			const commitThenX = async (name, sel, read) => {
				const f0 = await t.evaluate(facts(sel));
				await t.mouse('mousePressed', f0.x + f0.width - 3, f0.y, { buttons: 1 });
				await t.mouse('mouseReleased', f0.x + f0.width - 3, f0.y, { buttons: 0 });
				await t.sleep(80);
				await t.send('Input.insertText', { text: '진행' });
				await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
				await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
				await t.sleep(120);
				const f1 = await t.evaluate(facts(sel));
				const target = f1.xs[f1.xs.length - 1];
				t.check(`${name} — (전제) 칸이 밀려 있고 방금 붙인 알약의 x 가 칸 안에 보인다`, f1.scrollLeft > 0 && target.inCell[0] >= 0 && target.inCell[1] <= f1.width, JSON.stringify(f1));
				await t.mouse('mousePressed', target.cx, target.cy, { buttons: 1 });
				await t.mouse('mouseReleased', target.cx, target.cy, { buttons: 0 });
				await t.sleep(150);
				const after = await t.evaluate(read);
				t.check(`${name} — x 를 한 번 누르면 그 알약이 지워진다`, JSON.stringify(after) === '["완료"]', JSON.stringify(after));
				const f2 = await t.evaluate(facts(sel));
				t.check(`${name} — 지운 뒤 칸이 첫 알약부터 보인다`, f2.scrollLeft === 0, JSON.stringify(f2));
			};

			// 타임라인 연관 행 status 칸(목록) — `완료` 하나에서 시작.
			await t.load();
			await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: { 'Child A': { start: '2026-08-11', end: '2026-08-13', status: ['완료'] } } })`);
			await t.evaluate(`(() => {
				const view = __view;
				view.app.metadataTypeManager.getPropertyInfo = (key) => ({ name: key, widget: key === 'start' || key === 'end' ? 'date' : key === 'status' ? 'multitext' : 'text', occurrences: 0 });
				view.config.set('columnSize', { 'note.status': 80 });
				const props = ['file.name', 'note.start', 'note.status'];
				view.allProperties = props;
				view.data = new window.__modules.obsidian.BasesQueryResult(view.data.data, props, null);
				view.onDataUpdated();
				return true;
			})()`);
			const toggle = await t.evaluate(`__rect('.bases-plus-tl-link-toggle', 0)`);
			await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
			await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
			await t.sleep(100);
			await commitThenX('타임라인 연관 행', '.bases-plus-tl-row.is-linked .bases-plus-cell[data-property="note.status"] .bases-plus-chips', `window.__fm['notes/Child A.md'].status`);

			// 표 80px 목록 칸 — 같은 공용 칸이다.
			await t.load();
			await t.evaluate(`__mount('bases-plus-table', { groups: { '대기': ['A'] }, props: ['file.name', 'note.tags'], tags: ['완료'], stored: { columnSize: { 'note.tags': 80 } } })`);
			await commitThenX('표', '.bases-plus-row .bases-plus-chips', `__fm['notes/A.md'].tags`);
		},
	},
	{
		name: 'chip-leave-via-pill',
		title: '[재검토 2] 알약 칸 — 쳐서 Enter 로 붙인 뒤 포커스가 알약으로 간 채(Shift+Tab, x 를 누른 채 끌어 빼기) 칸 밖을 누르면 처음 모습이다',
		async run(t) {
			/*
			 * 재검토 지적 2 — "칸을 떠나면 처음 모습" 을 입력칸 blur 로만 봐서, 알약에서 칸 밖으로 나가는 길(Shift+Tab 뒤, x 를 누른 채 끌어
			 * 빼 지우지 않은 뒤)에서는 칸이 밀린 채(51) 남아 첫 알약이 잘려 보였다. 검토자 프로브를 들였다.
			 */
			const sel = '.bases-plus-tl-row.is-linked .bases-plus-cell[data-property="note.status"] .bases-plus-chips';
			const facts = `(() => {
				const chips = document.querySelector('${sel}');
				const c = chips.getBoundingClientRect();
				const xs = Array.from(chips.querySelectorAll('.multi-select-pill-remove-button')).map((el) => { const b = el.getBoundingClientRect(); return { cx: Math.round(b.left + b.width / 2), cy: Math.round(b.top + b.height / 2) }; });
				return { width: chips.clientWidth, scrollLeft: chips.scrollLeft, xs, active: String(document.activeElement && document.activeElement.className), fm: window.__fm['notes/Child A.md'].status || null, x: Math.round(c.left), y: Math.round(c.top + c.height / 2) };
			})()`;
			const mountAndCommit = async () => {
				await t.load();
				await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: { 'Child A': { start: '2026-08-11', end: '2026-08-13', status: ['완료'] } } })`);
				await t.evaluate(`(() => {
					const view = __view;
					view.app.metadataTypeManager.getPropertyInfo = (key) => ({ name: key, widget: key === 'start' || key === 'end' ? 'date' : key === 'status' ? 'multitext' : 'text', occurrences: 0 });
					view.config.set('columnSize', { 'note.status': 80 });
					const props = ['file.name', 'note.start', 'note.status'];
					view.allProperties = props;
					view.data = new window.__modules.obsidian.BasesQueryResult(view.data.data, props, null);
					view.onDataUpdated();
					return true;
				})()`);
				const toggle = await t.evaluate(`__rect('.bases-plus-tl-link-toggle', 0)`);
				await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
				await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
				await t.sleep(100);
				const f = await t.evaluate(facts);
				await t.mouse('mousePressed', f.x + f.width - 3, f.y, { buttons: 1 });
				await t.mouse('mouseReleased', f.x + f.width - 3, f.y, { buttons: 0 });
				await t.sleep(80);
				await t.send('Input.insertText', { text: '진행' });
				await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
				await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
				await t.sleep(120);
				return t.evaluate(facts);
			};
			const leave = async () => {
				await t.mouse('mousePressed', 5, 650, { buttons: 1 });
				await t.mouse('mouseReleased', 5, 650, { buttons: 0 });
				await t.sleep(120);
				return t.evaluate(facts);
			};

			const a = await mountAndCommit();
			await t.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
			await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
			await t.sleep(80);
			const b = await t.evaluate(facts);
			t.check('Shift+Tab — (전제) 칸이 밀린 채 포커스가 알약으로 갔다', a.scrollLeft > 0 && b.active.indexOf('multi-select-pill') !== -1, JSON.stringify({ a: a.scrollLeft, b }));
			const c = await leave();
			t.check('Shift+Tab — 그 뒤 칸 밖을 누르면 처음 모습(scrollLeft 0)이다', c.scrollLeft === 0, JSON.stringify(c));

			const d = await mountAndCommit();
			const target = d.xs[d.xs.length - 1];
			await t.mouse('mousePressed', target.cx, target.cy, { buttons: 1 });
			await t.mouse('mouseMoved', target.cx + 40, target.cy + 60, { buttons: 1 });
			await t.mouse('mouseReleased', target.cx + 40, target.cy + 60, { buttons: 0 });
			await t.sleep(80);
			const e = await t.evaluate(facts);
			t.check('x 끌어 빼기 — (전제) 지우지 않았고 칸이 밀린 채다', JSON.stringify(e.fm) === '["완료","진행"]' && e.scrollLeft > 0, JSON.stringify(e));
			const g = await leave();
			t.check('x 끌어 빼기 — 그 뒤 칸 밖을 누르면 처음 모습(scrollLeft 0)이다', g.scrollLeft === 0, JSON.stringify(g));
		},
	},
	{
		name: 'timeline-pane-inner-scroll',
		title: '[재검토 1] 타임라인 — 왼쪽 판 안 좁은 알약 칸을 트랙패드로 민다(판이 안 넘칠 때, 넘쳐 끝까지 민 때) — 칸이 먼저, 날짜 트랙은 그대로',
		async run(t) {
			/*
			 * 재검토 지적 1 — 판 위 가로 몸짓을 늘 판이 갖게 하자(리드 결정) 판 안 알약 칸도 막혀, 스크롤바를 감춘 알약 칸을 마우스로 밀
			 * 길이 없어졌다(칸 밖 알약 x 에 못 닿는다 — 실기동 3-6). 판을 넘친 끝에서는 1.2 첫 판부터 막혀 있었다. 칸이 그 방향으로 더 갈 수
			 * 있으면 칸을 먼저 민다. 검토자 프로브(qa-r2 r2-chip-trackpad-pane, qa-r2b)를 들였다.
			 */
			const sel = '.bases-plus-tl-row.is-linked .bases-plus-cell[data-property="note.status"] .bases-plus-chips';
			const facts = `(() => {
				const chips = document.querySelector('${sel}');
				const c = chips.getBoundingClientRect();
				const xs = Array.from(chips.querySelectorAll('.multi-select-pill-remove-button')).map((el) => { const b = el.getBoundingClientRect(); return [Math.round(b.left - c.left), Math.round(b.right - c.left)]; });
				const tl = document.querySelector('.bases-plus-timeline');
				return { chip: chips.scrollLeft, max: chips.scrollWidth - chips.clientWidth, width: chips.clientWidth, xs, x: Math.round(c.left), y: Math.round(c.top + c.height / 2), track: tl.scrollLeft, pane: getComputedStyle(tl).getPropertyValue('--bases-plus-tl-pane-scroll').trim() };
			})()`;
			const mount = async (labelWidth) => {
				await t.load();
				await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: { 'Child A': { start: '2026-08-11', end: '2026-08-13', status: ['완료', '진행'] } } })`);
				await t.evaluate(`(() => { const view = __view; view.app.metadataTypeManager.getPropertyInfo = (key) => ({ name: key, widget: key === 'start' || key === 'end' ? 'date' : key === 'status' ? 'multitext' : 'text', occurrences: 0 }); view.config.set('columnSize', { 'note.status': 80 }); ${labelWidth ? `view.config.set('timelineLabelWidth', ${labelWidth});` : ''} const props = ['file.name', 'note.start', 'note.status']; view.allProperties = props; view.data = new window.__modules.obsidian.BasesQueryResult(view.data.data, props, null); view.onDataUpdated(); return true; })()`);
				const toggle = await t.evaluate(`__rect('.bases-plus-tl-link-toggle', 0)`);
				await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
				await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
				await t.sleep(100);
			};
			const wheel = async (f, dx) => {
				await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: f.x + 30, y: f.y, deltaX: dx, deltaY: 0 });
				await t.sleep(150);
				return t.evaluate(facts);
			};

			// 판이 안 넘칠 때(Demo1 처럼).
			await mount(null);
			const a = await t.evaluate(facts);
			t.check('안 넘친 판 — (전제) 둘째 알약 x 가 칸 밖이고 판은 안 넘친다', a.xs[1][1] > a.width && a.chip === 0 && a.pane === '0px', JSON.stringify(a));
			const b = await wheel(a, 60);
			t.check('안 넘친 판 — 알약 칸 위 옆 밀기로 칸이 밀려 둘째 x 가 칸 안에 들어온다', b.chip > 0 && b.xs[1][1] <= b.width, JSON.stringify(b));
			t.check('안 넘친 판 — (그대로) 날짜 트랙은 안 움직인다', b.track === a.track, `${a.track} -> ${b.track}`);
			const c = await wheel(b, 400);
			const d = await wheel(c, 60);
			t.check('안 넘친 판 — 칸이 끝에 닿은 뒤 더 밀어도 날짜 트랙은 안 움직인다', c.chip === c.max && d.chip === c.chip && d.track === a.track, JSON.stringify({ c, d }));

			// 판이 넘쳐 띠를 끝까지 민 때 — 1.2 첫 판부터 막혀 있던 자리.
			await mount(220);
			await t.evaluate(`(() => { document.querySelector('.bases-plus-tl-pane-scroll').scrollLeft = 10000; return true; })()`);
			await t.sleep(120);
			const e = await t.evaluate(facts);
			const f = await wheel(e, 60);
			t.check('넘친 판 끝 — 알약 칸이 밀린다', f.chip > e.chip && f.pane === e.pane && f.track === e.track, JSON.stringify({ e, f }));
			// 칸을 처음으로 돌리고 판도 처음으로 — 앞으로 밀면 칸이 먼저(이미 0 이면) 판이 밀린다.
			await t.evaluate(`(() => { document.querySelector('${sel}').scrollLeft = 0; return true; })()`);
			await t.sleep(60);
			const g = await wheel(await t.evaluate(facts), -40);
			t.check('넘친 판 — 칸이 앞 끝이면 판이 앞으로 밀린다(날짜 트랙은 그대로)', parseFloat(g.pane) < parseFloat(e.pane) && g.track === e.track, JSON.stringify({ e: e.pane, g }));
		},
	},
	{
		name: 'timeline-pane-inner-scroll-edge',
		title: '[재검토 2 R3-2·R3-3] 판 안 알약 칸 먼저 밀기의 끝 판정 — 화면 확대(분수 끝)에서 끝에 닿으면 판으로 넘어가고, RTL 칸도 밀린다',
		async run(t) {
			/*
			 * 끝을 `scrollWidth − clientWidth`(정수)로 세던 때는 화면 확대(루트 zoom 1.1 — 끝 81.818)에서 매번 82 를 넣고 브라우저가 깎아 "밀었다"
			 * 로 돌아와 판으로 못 넘기고 갇혔다. RTL 칸은 범위가 −max…0 이라 0…max 로 자르면 음수 쪽으로 못 갔다. 넣은 뒤 읽은 값으로 판정한다.
			 * 검토자 프로브를 들였다. 몸짓 하나는 한 칸만 민다(남은 몫을 넘기지 않는다 —
			 * 브라우저의 휠 붙잡기와 같다) — 그래서 되돌림은 출발값이 아니라 "판이 뒤로 밀렸다" 로 잰다.
			 */
			const sel = '.bases-plus-tl-row.is-linked .bases-plus-cell[data-property="note.status"] .bases-plus-chips';
			const facts = `(() => {
				const chips = document.querySelector('${sel}');
				const c = chips.getBoundingClientRect();
				const tl = document.querySelector('.bases-plus-timeline');
				return { chip: chips.scrollLeft, max: chips.scrollWidth - chips.clientWidth, x: Math.round(c.left), y: Math.round(c.top + c.height / 2), track: tl.scrollLeft, pane: parseFloat(getComputedStyle(tl).getPropertyValue('--bases-plus-tl-pane-scroll')), dir: getComputedStyle(chips).direction };
			})()`;
			const mount = async (before, labelWidth) => {
				await t.load();
				await t.evaluate(before);
				await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: { 'Child A': { start: '2026-08-11', end: '2026-08-13', status: ['완료', '진행'] } } })`);
				await t.evaluate(`(() => { const view = __view; view.app.metadataTypeManager.getPropertyInfo = (key) => ({ name: key, widget: key === 'start' || key === 'end' ? 'date' : key === 'status' ? 'multitext' : 'text', occurrences: 0 }); view.config.set('columnSize', { 'note.status': 80 }); ${labelWidth ? `view.config.set('timelineLabelWidth', ${labelWidth});` : ''} const props = ['file.name', 'note.start', 'note.status']; view.allProperties = props; view.data = new window.__modules.obsidian.BasesQueryResult(view.data.data, props, null); view.onDataUpdated(); return true; })()`);
				const toggle = await t.evaluate(`__rect('.bases-plus-tl-link-toggle', 0)`);
				await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
				await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
				await t.sleep(100);
			};
			const wheel = async (at, dx, times) => {
				for (let i = 0; i < times; i++) {
					await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x + 15, y: at.y, deltaX: dx, deltaY: 0 });
					await t.sleep(60);
				}
				return t.evaluate(facts);
			};

			// 화면 확대 — 판이 넘친 채 판을 가운데(40px)에 두고 칸 위에서 앞으로 여덟 번, 뒤로 여덟 번.
			await mount(`(() => { document.documentElement.style.zoom = '1.1'; return true; })()`, 220);
			await t.evaluate(`(() => { document.querySelector('.bases-plus-tl-pane-scroll').scrollLeft = 40; return true; })()`);
			await t.sleep(120);
			const a = await t.evaluate(facts);
			t.check('확대 — (전제) 칸 끝이 분수다(정수 끝과 어긋난다)', a.max > 0 && Number.isInteger(a.max) && a.pane === 40, JSON.stringify(a));
			const fwd = await wheel(a, 17, 8);
			t.check('확대 — 칸 끝에 닿은 뒤 더 밀면 판이 밀린다(끝에서 갇히지 않는다)', fwd.pane > a.pane && fwd.chip > a.max - 1 && fwd.track === a.track, JSON.stringify({ a, fwd }));
			const back = await wheel(fwd, -17, 8);
			t.check('확대 — 돌아오면 칸이 0 까지 오고 판도 뒤로 밀린다', back.chip === 0 && back.pane < fwd.pane && back.track === a.track, JSON.stringify({ fwd, back }));

			// RTL — 칸 범위가 −max…0 이다. 판은 안 넘친다.
			await mount(`(() => { document.documentElement.setAttribute('dir', 'rtl'); document.body.classList.add('mod-rtl', 'is-rtl'); return true; })()`, null);
			const r = await t.evaluate(facts);
			t.check('RTL — (전제) 칸이 rtl 이고 넘친다', r.dir === 'rtl' && r.max > 0, JSON.stringify(r));
			const r1 = await wheel(r, -60, 2);
			t.check('RTL — 옆 밀기로 칸이 음수 쪽으로 밀린다(칸 밖 알약이 들어온다)', r1.chip < -1 && r1.track === r.track, JSON.stringify({ r, r1 }));
		},
	},
	{
		name: 'timeline-pane-slow-swipe',
		title: '타임라인 왼쪽 판 위 느린 몸짓(한 번 0.4·0.75·1.5, 배율 1·2) — 알약 칸·판·비스듬한 세로 굴리기가 값만큼 쌓인다',
		async run(t) {
			/*
			 * 판 위 몸짓은 우리 코드가 스크롤 값을 넣는데, 브라우저가 넣는 값을 기기 픽셀로 맞춰 1 미만·분수 값이 사라졌다 — 한 번 0.4 는
			 * 멎고(배율 2 에서는 0.75 도), 1.5 는 1 이 됐다. 맥 트랙패드의 느린 끝(관성 꼬리, 천천히 미는 손)이 이 값이다. 브라우저가 칸을
			 * 직접 밀던 때는 값만큼 쌓였다. 칸마다 못 넣은 나머지를 모아 다음 몸짓에 더한다. 기대는 **페이지가 받은 휠 값의 합**, 기기 픽셀
			 * 한 칸 안이다 — CDP 휠 값은 기기 배율 2 에서 페이지에 절반으로 온다(실측 — 판처럼 우리 계산만 하는 자리도 정확히 절반 움직였다).
			 */
			const chipSel = '.bases-plus-tl-row.is-linked .bases-plus-cell[data-property="note.status"] .bases-plus-chips';
			const chipFacts = `(() => { const chips = document.querySelector('${chipSel}'); const c = chips.getBoundingClientRect(); const tl = document.querySelector('.bases-plus-timeline'); return { chip: chips.scrollLeft, x: Math.round(c.left), y: Math.round(c.top + c.height / 2), track: tl.scrollLeft }; })()`;
			// 페이지가 받은 휠 값의 합을 돌려준다(가로, 세로).
			const swipe = async (at, dx, dy, n) => {
				await t.evaluate(`(() => { window.__wheelSum = { x: 0, y: 0 }; if (!window.__wheelSumOn) { window.__wheelSumOn = true; window.addEventListener('wheel', (e) => { window.__wheelSum.x += e.deltaX; window.__wheelSum.y += e.deltaY; }, { capture: true, passive: true }); } return true; })()`);
				for (let i = 0; i < n; i++) await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: dx, deltaY: dy });
				await t.sleep(200);
				return t.evaluate('window.__wheelSum');
			};
			const near = (got, want, dsf) => Math.abs(got - want) <= 1 / dsf + 0.01;

			for (const dsf of [1, 2]) {
				await t.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 700, deviceScaleFactor: dsf, mobile: false });
				for (const d of [0.4, 0.75, 1.5]) {
					// ① 판 안 알약 칸(판은 안 넘친다) — 칸을 40 에 두고 뒤로 20번.
					await t.load();
					await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: { 'Child A': { start: '2026-08-11', end: '2026-08-13', status: ['완료', '진행', '대기'] } } })`);
					await t.evaluate(`(() => { const view = __view; view.app.metadataTypeManager.getPropertyInfo = (key) => ({ name: key, widget: key === 'start' || key === 'end' ? 'date' : key === 'status' ? 'multitext' : 'text', occurrences: 0 }); view.config.set('columnSize', { 'note.status': 80 }); const props = ['file.name', 'note.start', 'note.status']; view.allProperties = props; view.data = new window.__modules.obsidian.BasesQueryResult(view.data.data, props, null); view.onDataUpdated(); return true; })()`);
					const toggle = await t.evaluate(`__rect('.bases-plus-tl-link-toggle', 0)`);
					await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
					await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
					await t.sleep(100);
					await t.evaluate(`(() => { document.querySelector('${chipSel}').scrollLeft = 40; return true; })()`);
					await t.sleep(60);
					const a = await t.evaluate(chipFacts);
					const sumA = await swipe({ x: a.x + 15, y: a.y }, -d, 0, 20);
					const b = await t.evaluate(chipFacts);
					t.check(`배율 ${dsf}, 한 번 ${d} — 알약 칸이 받은 값만큼 밀린다(${a.chip} → ${a.chip + sumA.x})`, Math.abs(sumA.x) > 0 && near(b.chip, a.chip + sumA.x, dsf) && b.track === a.track, `${a.chip} -> ${b.chip}(받은 합 ${sumA.x}), 날짜 트랙 ${a.track} -> ${b.track}`);

					// ② 판 자체(판이 넘친다) — 판을 40 에 두고 이름 칸 위에서 앞으로 20번.
					await t.evaluate(`(() => { __view.config.set('timelineLabelWidth', 150); __view.onDataUpdated(); document.querySelector('.bases-plus-tl-pane-scroll').scrollLeft = 40; return true; })()`);
					await t.sleep(120);
					const name = await t.evaluate(`__rect('.bases-plus-tl-row:not(.is-linked) .bases-plus-cell', 0)`);
					const p0 = await t.evaluate(`parseFloat(getComputedStyle(document.querySelector('.bases-plus-timeline')).getPropertyValue('--bases-plus-tl-pane-scroll'))`);
					const sumP = await swipe({ x: name.cx, y: name.cy }, d, 0, 20);
					const p1 = await t.evaluate(`parseFloat(getComputedStyle(document.querySelector('.bases-plus-timeline')).getPropertyValue('--bases-plus-tl-pane-scroll'))`);
					t.check(`배율 ${dsf}, 한 번 ${d} — 판이 받은 값만큼 밀린다(${p0} → ${p0 + sumP.x})`, sumP.x > 0 && Math.abs(p1 - (p0 + sumP.x)) <= 1, `${p0} -> ${p1}(받은 합 ${sumP.x})`);
				}

				// ③ 판 위 비스듬한 세로 몸짓의 세로 몫(코어 칸이 세로로 굴린다) — 한 번 세로 0.4 · 가로 0.1 을 20번.
				await t.load();
				const names = Array.from({ length: 30 }, (_, i) => 'N' + String(i).padStart(2, '0'));
				await t.evaluate(`__mount('bases-plus-timeline', { groups: { 진행중: ${JSON.stringify(names)} }, stored: { startDate: 'note.due' } })`);
				await t.sleep(100);
				const label = await t.evaluate(`__rect('.bases-plus-tl-row .bases-plus-tl-label', 2)`);
				await t.evaluate(`(() => { document.getElementById('host').scrollTop = 40; return true; })()`);
				await t.sleep(60);
				const v0 = await t.evaluate(`({ top: document.getElementById('host').scrollTop, track: document.querySelector('.bases-plus-timeline').scrollLeft })`);
				const sumV = await swipe({ x: label.cx, y: label.cy }, 0.1, 0.4, 20);
				const v1 = await t.evaluate(`({ top: document.getElementById('host').scrollTop, track: document.querySelector('.bases-plus-timeline').scrollLeft })`);
				t.check(`배율 ${dsf} — 판 위 비스듬한 느린 세로 몸짓이 받은 세로 값만큼 굴린다(${v0.top} → ${v0.top + sumV.y})`, sumV.y > 0 && near(v1.top, v0.top + sumV.y, dsf) && v1.track === v0.track, JSON.stringify({ v0, v1, sum: sumV }));
			}
			await t.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
		},
	},
	{
		name: 'timeline-pane-slow-swipe-end',
		title: '타임라인 — 끝에 닿은 알약 칸 위 느린 몸짓은 판으로 넘어가 받은 값만큼 쌓이고, 관성 꼬리는 칸 끝을 지나 판으로 이어진다',
		async run(t) {
			/*
			 * 칸이 끝에 닿았는데도 넣으려던 값이 작으면 "모으는 중" 으로 보고 몸짓을 먹어, 끝 칸 위 느린 밀기에서 판이 덜 밀렸다(0.4 → 3/16,
			 * 1.5 → 30/60). "끝" 과 "모으는 중" 을 가른다 — 그 방향으로 남은 거리가 1px 미만이면 끝이고, 모은 값째 판으로 넘긴다. 한 번에 끝을
			 * 넘는 몫도 넘긴다. 기대는 페이지가 받은 휠 값의 합이다(판 끝에서 잘림). 몸짓 사이는 트랙패드처럼 16ms 다.
			 */
			const sel = '.bases-plus-tl-row.is-linked .bases-plus-cell[data-property="note.status"] .bases-plus-chips';
			// 커서 자리는 칸의 **보이는** 구간(판 상자 안) 가운데다 — 판을 덜 밀면 칸이 판 오른쪽 끝에 걸친다.
			const facts = `(() => { const chips = document.querySelector('${sel}'); const c = chips.getBoundingClientRect(); const tl = document.querySelector('.bases-plus-timeline'); const strip = document.querySelector('.bases-plus-tl-pane-scroll');
				const corner = document.querySelector('.bases-plus-tl-corner').getBoundingClientRect(); const vl = Math.max(c.left, corner.left + 20), vr = Math.min(c.right, corner.right - 8);
				return { chip: chips.scrollLeft, max: chips.scrollWidth - chips.clientWidth, x: Math.round((vl + vr) / 2), y: Math.round(c.top + c.height / 2), track: tl.scrollLeft,
					pane: parseFloat(getComputedStyle(tl).getPropertyValue('--bases-plus-tl-pane-scroll')), paneMax: strip.scrollWidth - strip.clientWidth }; })()`;
			const mount = async (zoom) => {
				await t.load();
				if (zoom) await t.evaluate(`(() => { document.documentElement.style.zoom = '${zoom}'; return true; })()`);
				await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: { 'Child A': { start: '2026-08-11', end: '2026-08-13', status: ['완료', '진행', '대기'] } } })`);
				await t.evaluate(`(() => { const view = __view; view.app.metadataTypeManager.getPropertyInfo = (key) => ({ name: key, widget: key === 'start' || key === 'end' ? 'date' : key === 'status' ? 'multitext' : 'text', occurrences: 0 }); view.config.set('columnSize', { 'note.status': 80 }); view.config.set('timelineLabelWidth', 220); const props = ['file.name', 'note.start', 'note.status']; view.allProperties = props; view.data = new window.__modules.obsidian.BasesQueryResult(view.data.data, props, null); view.onDataUpdated(); return true; })()`);
				const toggle = await t.evaluate(`__rect('.bases-plus-tl-link-toggle', 0)`);
				await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
				await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
				await t.sleep(100);
			};
			const swipe = async (at, values) => {
				await t.evaluate(`(() => { window.__wheelSum = { x: 0, y: 0 }; if (!window.__wheelSumOn) { window.__wheelSumOn = true; window.addEventListener('wheel', (e) => { window.__wheelSum.x += e.deltaX; window.__wheelSum.y += e.deltaY; }, { capture: true, passive: true }); } return true; })()`);
				for (const v of values) {
					await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: v, deltaY: 0 });
					await t.sleep(16);
				}
				await t.sleep(200);
				return t.evaluate('window.__wheelSum');
			};

			// ① 끝에 닿은 칸 위 느린 몸짓 — 판으로.
			for (const d of [0.2, 0.4, 0.75, 1.5]) {
				await mount();
				await t.evaluate(`(() => { document.querySelector('.bases-plus-tl-pane-scroll').scrollLeft = 30; document.querySelector('${sel}').scrollLeft = 1000; return true; })()`);
				await t.sleep(120);
				const a = await t.evaluate(facts);
				const hit = await t.evaluate(`!!(document.elementFromPoint(${a.x}, ${a.y}) || { closest: () => null }).closest('${sel}')`);
				t.check(`끝 칸 위 한 번 ${d} — (전제) 칸이 끝이고 커서가 칸 위다`, hit && a.chip >= a.max - 1 && a.pane === 30, JSON.stringify(a));
				const sum = await swipe(a, Array(40).fill(d));
				const b = await t.evaluate(facts);
				const want = Math.min(sum.x, a.paneMax - a.pane);
				t.check(`끝 칸 위 한 번 ${d} — 판이 받은 값만큼 밀린다(${a.pane} → ${a.pane + want})`, Math.abs((b.pane - a.pane) - want) <= 1 && b.track === a.track, JSON.stringify({ a: a.pane, b: b.pane, sum: sum.x, paneMax: a.paneMax }));
			}

			// ② 관성 꼬리(12 → 0.1, 합 59.25) — 칸 끝 25px 앞에서 시작해 끝까지 간 뒤 나머지가 판으로.
			const tail = [12, 10, 8, 6, 5, 4, 3, 2.5, 2, 1.5, 1.2, 1, 0.8, 0.6, 0.5, 0.4, 0.3, 0.2, 0.15, 0.1];
			await mount();
			await t.evaluate(`(() => { document.querySelector('.bases-plus-tl-pane-scroll').scrollLeft = 30; const c = document.querySelector('${sel}'); c.scrollLeft = c.scrollWidth - c.clientWidth - 25; return true; })()`);
			await t.sleep(120);
			const a = await t.evaluate(facts);
			const tailHit = await t.evaluate(`!!(document.elementFromPoint(${a.x}, ${a.y}) || { closest: () => null }).closest('${sel}')`);
			t.check('관성 꼬리 — (전제) 커서가 칸 위다', tailHit, JSON.stringify(a));
			const sum = await swipe(a, tail);
			const b = await t.evaluate(facts);
			const toEnd = a.max - a.chip;
			const wantPane = Math.min(sum.x - toEnd, a.paneMax - a.pane);
			t.check('관성 꼬리 — 칸 끝까지 간 뒤 나머지가 판으로 간다(±2)', Math.abs(b.chip - a.max) < 1 && Math.abs((b.pane - a.pane) - wantPane) <= 2 && b.track === a.track, JSON.stringify({ a, b, sum: sum.x, wantPane }));

			/*
			 * ③ 화면 축소(CSS zoom 0.67) — 칸의 정수 끝(141)이 실제 끝(141.791)보다 작아, 끝을 넘는 몸짓을 넣으면 브라우저가 기기 픽셀(1.49)로
			 * 맞추며 넣으려던 값보다 더 민다. 넘길 몫(넣으려던 값 − 움직인 값)이 음수가 돼 판을 1px 뒤로 밀었다(끝 3.3 앞에서 한 번 1.9 — 판
			 * 30 → 29). 넘길 몫은 몸짓 방향으로만 자른다. 몸짓마다 판 자리를 읽어(우리 처리 뒤에 도는 window 거품 단계) 뒤로 간 적이 없는지 본다.
			 */
			await mount('0.67');
			await t.evaluate(`(() => { document.querySelector('.bases-plus-tl-pane-scroll').scrollLeft = 30; const c = document.querySelector('${sel}'); c.scrollLeft = c.scrollWidth - c.clientWidth - 3.3; return true; })()`);
			await t.sleep(120);
			const z = await t.evaluate(facts);
			await t.evaluate(`(() => { const tl = document.querySelector('.bases-plus-timeline'); window.__paneTrail = [${z.pane}]; window.addEventListener('wheel', () => { window.__paneTrail.push(parseFloat(getComputedStyle(tl).getPropertyValue('--bases-plus-tl-pane-scroll'))); }, { passive: true }); return true; })()`);
			const zoomHit = await t.evaluate(`!!(document.elementFromPoint(${z.x}, ${z.y}) || { closest: () => null }).closest('${sel}')`);
			t.check('축소 0.67 — (전제) 커서가 칸 위이고 칸이 끝 앞이다', zoomHit && z.max - z.chip > 1 && z.pane === 30, JSON.stringify(z));
			await swipe(z, Array(8).fill(1.9));
			const zEnd = await t.evaluate(facts);
			const trail = await t.evaluate('window.__paneTrail');
			t.check('축소 0.67 — (전제) 칸의 실제 끝이 정수 끝을 넘고 판이 앞으로 밀렸다', zEnd.chip > zEnd.max && zEnd.pane > z.pane, JSON.stringify({ z, zEnd }));
			t.check('축소 0.67 — 칸 끝을 지나는 몸짓이 판을 한 번도 뒤로 밀지 않는다', trail.every((v, i) => i === 0 || v >= trail[i - 1]), JSON.stringify(trail));
		},
	},
	{
		name: 'timeline-pane-vertical-chain',
		title: '타임라인 — 우리 칸이 세로 끝이면 판 위 비스듬한 세로 몸짓(느리게·빠르게·관성 꼬리)의 남은 몫이 바깥 세로 칸으로 받은 값만큼 간다',
		async run(t) {
			/*
			 * 판 위 세로가 주인인 비스듬한 몸짓은 휠 기본 동작을 막고 세로 몫을 우리가 굴린다(`scrollVertically`). 우리 칸이 세로 끝이거나
			 * 끝을 지나면 남은 몫을 바깥 세로 칸에 넘긴다 — 브라우저 스크롤 넘김과 같은 차례다. 다른 검사는 우리 칸이 세로로 안 넘치는
			 * 하네스라 이 길을 안 지나, 넘김을 끊어도 모두 통과했다(그 빌드에서는 빠른 몸짓 12 × 5 도 바깥 칸이 0). 그래서 우리 칸 높이를
			 * 300 으로 묶어 세로로 넘치게 하고, 바깥 칸(#host)에 1200px 자리를 붙인다. 기대는 페이지가 받은 세로 휠 값의 합이다. 몸짓 사이는
			 * 트랙패드처럼 16ms 다.
			 */
			const names = Array.from({ length: 30 }, (_, i) => 'N' + String(i).padStart(2, '0'));
			const facts = `(() => { const tl = document.querySelector('.bases-plus-timeline'); const host = document.getElementById('host');
				return { top: tl.scrollTop, maxY: tl.scrollHeight - tl.clientHeight, host: host.scrollTop, hostRoom: host.scrollHeight - host.clientHeight, track: tl.scrollLeft }; })()`;
			// 커서 자리 — 우리 칸 위 130, 판 열 안. 바깥 칸이 굴러 우리 칸이 올라가도 칸 안에 남는 높이다.
			const point = `(() => { const tl = document.querySelector('.bases-plus-timeline').getBoundingClientRect(); const corner = document.querySelector('.bases-plus-tl-corner').getBoundingClientRect();
				const x = Math.round(corner.left + 40), y = Math.round(tl.top + 130); const el = document.elementFromPoint(x, y);
				return { x, y, pane: !!(el && el.closest && el.closest('.bases-plus-tl-label, .bases-plus-tl-corner, .bases-plus-order-handle')) }; })()`;
			// top — 우리 칸의 세로 자리(식). 바깥 칸은 0 에서 시작한다.
			const mount = async (top) => {
				await t.load();
				await t.evaluate(`__mount('bases-plus-timeline', { groups: { 진행중: ${JSON.stringify(names)} }, stored: { startDate: 'note.due' } })`);
				await t.evaluate(`(() => { const tl = document.querySelector('.bases-plus-timeline'); tl.style.height = '300px'; tl.style.maxHeight = '300px'; tl.style.flex = '0 0 auto';
					const spacer = document.createElement('div'); spacer.style.height = '1200px'; document.getElementById('host').appendChild(spacer); return true; })()`);
				await t.sleep(80);
				await t.evaluate(`(() => { const tl = document.querySelector('.bases-plus-timeline'); tl.scrollTop = ${top}; document.getElementById('host').scrollTop = 0; return true; })()`);
				await t.sleep(120);
			};
			const swipe = async (at, dxs, dys) => {
				await t.evaluate(`(() => { window.__wheelSum = { x: 0, y: 0 }; if (!window.__wheelSumOn) { window.__wheelSumOn = true; window.addEventListener('wheel', (e) => { window.__wheelSum.x += e.deltaX; window.__wheelSum.y += e.deltaY; }, { capture: true, passive: true }); } return true; })()`);
				for (let i = 0; i < dys.length; i++) {
					await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: dxs[i], deltaY: dys[i] });
					await t.sleep(16);
				}
				await t.sleep(200);
				return t.evaluate('window.__wheelSum');
			};

			// ① 우리 칸이 세로 끝 — 몸짓 전부가 바깥 칸 몫이다. 느린 것(나머지를 모아 넘김)과 빠른 것.
			for (const [label, dx, dy, n] of [['느리게 0.4', 0.1, 0.4, 40], ['빠르게 12', 3, 12, 5]]) {
				await mount('100000');
				const a = await t.evaluate(facts);
				const at = await t.evaluate(point);
				t.check(`${label} — (전제) 우리 칸이 세로로 넘쳐 끝에 있고, 바깥 칸에 굴릴 자리가 있고, 커서가 판 위다`, a.maxY >= 1 && a.top >= a.maxY - 1 && a.host === 0 && a.hostRoom > 120 && at.pane, JSON.stringify({ a, at }));
				const sum = await swipe(at, Array(n).fill(dx), Array(n).fill(dy));
				const b = await t.evaluate(facts);
				t.check(`${label} × ${n} — 바깥 칸이 받은 세로 값만큼 굴러간다(0 → ${Math.round(sum.y * 100) / 100}), 우리 칸과 날짜 트랙은 그대로`, sum.y > 0 && Math.abs(b.host - sum.y) <= 1 && b.top === a.top && b.track === a.track, JSON.stringify({ a, b, sum: sum.y }));
			}

			// ② 관성 꼬리(세로 12 → 0.1, 합 59.25) — 우리 칸 끝 25 앞에서 시작해 끝까지 간 뒤 나머지가 바깥 칸으로.
			const tail = [12, 10, 8, 6, 5, 4, 3, 2.5, 2, 1.5, 1.2, 1, 0.8, 0.6, 0.5, 0.4, 0.3, 0.2, 0.15, 0.1];
			await mount('tl.scrollHeight - tl.clientHeight - 25');
			const a = await t.evaluate(facts);
			const at = await t.evaluate(point);
			t.check('관성 꼬리 — (전제) 우리 칸이 끝 25 앞이고 커서가 판 위다', Math.abs(a.maxY - a.top - 25) < 1 && a.host === 0 && at.pane, JSON.stringify({ a, at }));
			const sum = await swipe(at, tail.map((v) => v / 4), tail);
			const b = await t.evaluate(facts);
			const wantHost = sum.y - (a.maxY - a.top);
			t.check(`관성 꼬리 — 우리 칸이 세로 끝까지 간 뒤 나머지가 바깥 칸으로 간다(0 → ${Math.round(wantHost * 100) / 100} ±2)`, Math.abs(b.top - a.maxY) < 1 && Math.abs(b.host - wantHost) <= 2 && b.track === a.track, JSON.stringify({ a, b, sum: sum.y, wantHost }));
		},
	},
	{
		name: 'timeline-hbar-wheel',
		title: '[재검토 2 R3-1] 날짜 트랙 가로 스크롤 막대 위 휠 — 막대의 판 열 쪽(왼쪽)에서도 날짜 트랙을 민다',
		async run(t) {
			/*
			 * 판 열 가로 범위만으로 판을 가리면 그 x 를 지나는 날짜 트랙 가로 스크롤 막대의 왼쪽까지 판으로 잡혀 날짜 트랙이 안 밀렸다. 막대 위
			 * 휠의 대상은 우리 스크롤 칸 자신이다 — 판이 아니다. 검토자 프로브를 들였다.
			 */
			await t.load();
			await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: {} })`);
			await t.sleep(100);
			const s = await t.evaluate(`(() => { const tl = document.querySelector('.bases-plus-timeline'); const b = tl.getBoundingClientRect(); const c = document.querySelector('.bases-plus-tl-corner').getBoundingClientRect(); const h = tl.offsetHeight - tl.clientHeight; return { h, left: { x: Math.round(b.left + 60), y: Math.round(b.top + tl.clientHeight + h / 2) }, right: { x: Math.round(c.right + 200), y: Math.round(b.top + tl.clientHeight + h / 2) } }; })()`);
			t.check('(전제) 날짜 트랙 가로 스크롤 막대가 있다', s.h > 0, String(s.h));
			for (const [name, at] of [['판 열 쪽(왼쪽)', s.left], ['날짜 쪽(오른쪽)', s.right]]) {
				await t.evaluate(`(() => { document.querySelector('.bases-plus-timeline').scrollLeft = 1500; return true; })()`);
				await t.sleep(60);
				const before = await t.evaluate(`document.querySelector('.bases-plus-timeline').scrollLeft`);
				await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 60, deltaY: 0 });
				await t.sleep(150);
				const after = await t.evaluate(`document.querySelector('.bases-plus-timeline').scrollLeft`);
				t.check(`막대의 ${name} 위 옆 밀기는 날짜 트랙을 민다`, after > before, `${before} -> ${after}`);
			}
		},
	},
	{
		name: 'chip-focus-redraw-and-pill-edit',
		title: '[재검토 2 R3-4] 알약 칸 — 포커스 든 채 뷰를 다시 그려도 자리·포커스가 그대로, 알약을 고친 뒤(더블클릭 → Enter) 칸을 떠나면 처음 모습',
		async run(t) {
			/*
			 * R3-4 — focusout 의 "칸이 다시 그리는 중" 막기가 알약 고치기 끝의 focusout 을 삼켜 칸이 밀린 채(58) 남았다. 그 막기를 걷었다.
			 * 걷어도 칸 편집 중 **뷰가** 다시 그릴 때 자리·포커스가 그대로인지를 같이 잠근다 — 그 길을 지키는 것은 표의 편집 막기다
			 * (막기를 걷은 변이가 살아남았던 이유 — 검토자 변이 기록). 검토자 프로브를 들였다.
			 */
			const sel = '.bases-plus-tl-row.is-linked .bases-plus-cell[data-property="note.status"] .bases-plus-chips';
			const facts = `(() => {
				const chips = document.querySelector('${sel}');
				const c = chips.getBoundingClientRect();
				return { scrollLeft: chips.scrollLeft, width: Math.round(c.width), x: Math.round(c.left), y: Math.round(c.top + c.height / 2),
					focused: document.activeElement === chips.querySelector('.bases-plus-chip-input'),
					pills: Array.from(chips.querySelectorAll('.multi-select-pill')).map((el) => { const b = el.getBoundingClientRect(); return [Math.round(b.left - c.left), Math.round(b.right - c.left)]; }),
					fm: window.__fm['notes/Child A.md'].status || null };
			})()`;
			const mountAndCommit = async () => {
				await t.load();
				await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: { 'Child A': { start: '2026-08-11', end: '2026-08-13', status: ['완료'] } } })`);
				await t.evaluate(`(() => { const view = __view; view.app.metadataTypeManager.getPropertyInfo = (key) => ({ name: key, widget: key === 'start' || key === 'end' ? 'date' : key === 'status' ? 'multitext' : 'text', occurrences: 0 }); view.config.set('columnSize', { 'note.status': 80 }); const props = ['file.name', 'note.start', 'note.status']; view.allProperties = props; view.data = new window.__modules.obsidian.BasesQueryResult(view.data.data, props, null); view.onDataUpdated(); return true; })()`);
				const toggle = await t.evaluate(`__rect('.bases-plus-tl-link-toggle', 0)`);
				await t.mouse('mousePressed', toggle.cx, toggle.cy, { buttons: 1 });
				await t.mouse('mouseReleased', toggle.cx, toggle.cy, { buttons: 0 });
				await t.sleep(100);
				const f = await t.evaluate(facts);
				await t.mouse('mousePressed', f.x + f.width - 3, f.y, { buttons: 1 });
				await t.mouse('mouseReleased', f.x + f.width - 3, f.y, { buttons: 0 });
				await t.sleep(80);
				await t.send('Input.insertText', { text: '진행' });
				await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
				await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
				await t.sleep(120);
				return t.evaluate(facts);
			};

			// ① 포커스 든 채(칸이 밀린 채) 뷰 다시 그리기 — 자리·포커스 그대로.
			const a = await mountAndCommit();
			t.check('(전제) 붙인 뒤 칸이 밀려 있고 포커스가 입력칸이다', a.scrollLeft > 0 && a.focused, JSON.stringify(a));
			await t.evaluate(`(() => { __view.onDataUpdated(); return true; })()`);
			await t.sleep(120);
			const b = await t.evaluate(facts);
			t.check('포커스 든 채 뷰를 다시 그려도 칸 자리와 포커스가 그대로다', b.scrollLeft === a.scrollLeft && b.focused, JSON.stringify({ a: a.scrollLeft, b }));

			// ② 둘째 알약을 더블클릭해 고치고 Enter, 그리고 칸 밖 누르기.
			const c = await mountAndCommit();
			const px = c.x + Math.max(c.pills[1][0], 0) + 8;
			for (const count of [1, 2]) {
				await t.mouse('mousePressed', px, c.y, { buttons: 1, clickCount: count });
				await t.mouse('mouseReleased', px, c.y, { buttons: 0, clickCount: count });
			}
			await t.sleep(120);
			const editing = await t.evaluate(`!!document.querySelector('.bases-plus-pill-input')`);
			await t.send('Input.insertText', { text: '대기' });
			await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
			await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
			await t.sleep(120);
			await t.mouse('mousePressed', 5, 650, { buttons: 1 });
			await t.mouse('mouseReleased', 5, 650, { buttons: 0 });
			await t.sleep(120);
			const d = await t.evaluate(facts);
			t.check('(전제) 둘째 알약을 고쳤다', editing && JSON.stringify(d.fm) === '["완료","대기"]', JSON.stringify({ editing, fm: d.fm }));
			t.check('알약을 고친 뒤 칸 밖을 누르면 처음 모습(scrollLeft 0)이다', d.scrollLeft === 0, JSON.stringify(d));
		},
	},
	{
		name: 'timeline-pane-wheel-rows',
		title: '[재검토 3 · 리드 결정] 타임라인 — 그룹 머리 줄과 손잡이 없는 줄의 여백 열도 판 열 위면 판이다(날짜 트랙 쪽 자리는 그대로)',
		async run(t) {
			/*
			 * 재검토 지적 3(리드 결정) — 그룹 머리 줄의 판 쪽 자리에서 옆으로 밀면 날짜 트랙이 움직였다(1670 → 1730). 판 요소가 아닌 줄 자리라
			 * 판 판정에 안 걸렸다. 손잡이 없는 줄의 여백 열 자리채움(그룹 순서만 켰을 때)도 같은 꼴이다. 판 열 위면 판이다 — 판이 넘치면 판을
			 * 밀고, 아니면 아무 일도 없다.
			 */
			const facts = `(() => {
				const tl = document.querySelector('.bases-plus-timeline');
				const head = Array.from(document.querySelectorAll('.bases-plus-group-heading')).find((el) => el.getClientRects().length > 0).getBoundingClientRect();
				const label = Array.from(document.querySelectorAll('.bases-plus-tl-row .bases-plus-tl-label')).find((el) => el.getClientRects().length > 0).getBoundingClientRect();
				return { track: tl.scrollLeft, pane: getComputedStyle(tl).getPropertyValue('--bases-plus-tl-pane-scroll').trim(),
					paneSide: { x: Math.round(label.left + 40), y: Math.round(head.bottom - 15) }, trackSide: { x: Math.round(label.right + 120), y: Math.round(head.bottom - 15) },
					gutter: { x: Math.round(label.left - 8), y: Math.round(label.top + label.height / 2) }, gutterHit: String((document.elementFromPoint(Math.round(label.left - 8), Math.round(label.top + label.height / 2)) || {}).className) };
			})()`;
			const wheel = async (at, dx) => {
				await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: dx, deltaY: 0 });
				await t.sleep(150);
				return t.evaluate(facts);
			};

			await t.load();
			await t.evaluate(`__mount('bases-plus-timeline', { groups: { 대기: ['A', 'B'], 완료: ['C'] }, props: ['file.name', 'note.status', 'note.due'], stored: { startDate: 'note.due', groupOrderEnabled: true } })`);
			await t.sleep(100);
			const a = await t.evaluate(facts);
			const b = await wheel(a.paneSide, 60);
			t.check('그룹 머리 줄의 판 쪽 자리 — 옆으로 밀어도 날짜 트랙이 안 움직인다', b.track === a.track, `${a.track} -> ${b.track}`);
			t.check('(전제) 손잡이 없는 줄의 여백 열은 줄 자리채움이다(판 요소가 아니다)', a.gutterHit.indexOf('bases-plus-row') !== -1, a.gutterHit);
			const c = await wheel(a.gutter, 60);
			t.check('손잡이 없는 줄의 여백 열 — 옆으로 밀어도 날짜 트랙이 안 움직인다', c.track === a.track, `${a.track} -> ${c.track}`);
			const d = await wheel(a.trackSide, 60);
			t.check('(그대로) 그룹 머리 줄의 날짜 트랙 쪽 자리는 날짜 트랙을 민다', d.track > a.track, `${a.track} -> ${d.track}`);

			// 판이 넘치면 그룹 머리 줄의 판 쪽 자리에서 판이 밀린다.
			await t.evaluate(`(() => { __view.config.set('timelineLabelWidth', 150); __view.onDataUpdated(); return true; })()`);
			await t.sleep(100);
			const e = await t.evaluate(facts);
			const f = await wheel(e.paneSide, 40);
			t.check('판이 넘치면 그룹 머리 줄의 판 쪽 자리에서 판이 밀린다(날짜 트랙은 그대로)', f.pane === '40px' && f.track === e.track, JSON.stringify({ e: e.pane, f }));
		},
	},
	{
		name: 'timeline-hidden-redraw',
		title: '[교차 검토 2] 타임라인 — 보던 자리(1000)에서 칸이 숨은 동안 다시 그리고 다시 보이면 막대·막대 글자·띠·보던 날짜가 그대로다',
		async run(t) {
			/*
			 * 코어는 안 보이는 탭을 `display: none` 으로 감추고(1.15.0 app.js 오프셋 1407216), 그 동안에도 링크 해석 알림·노트 지우기 같은
			 * 길로 다시 그려진다. 숨은 칸은 폭·스크롤을 0 으로 읽고 넣는 스크롤을 먹지 않으며, 크로미움은 다시 보일 때 옛 스크롤을 되살린다.
			 * 축 앞 한 폭이 트랙 폭에서 나와 날짜 트랙이 한 폭(18일) 밀린 채 굳었다.
			 * 출발 스크롤은 0 도 끝도 아닌 자리다 — 0 에서는 깎일 것이 없어 고치기 전에도 통과한다(검토 카드 후보).
			 */
			const facts = `(() => {
				const tl = document.querySelector('.bases-plus-timeline');
				const r = __view.range;
				const bar = document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar');
				const label = document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar-label');
				const strip = document.querySelector('.bases-plus-tl-pane-scroll');
				return {
					scrollLeft: tl.scrollLeft, viewDay: Date.UTC(r.origin.getFullYear(), r.origin.getMonth(), r.origin.getDate()) / 86400000 + tl.scrollLeft / r.width,
					barX: Math.round(bar.getBoundingClientRect().left), labelX: label.getClientRects().length ? Math.round(label.getBoundingClientRect().left) : null,
					strip: strip.getClientRects().length > 0, pane: getComputedStyle(tl).getPropertyValue('--bases-plus-tl-pane-scroll').trim(),
				};
			})()`;
			const hide = (on) => t.evaluate(`(() => { document.getElementById('host').style.display = '${on ? 'none' : ''}'; return true; })()`);

			await t.load();
			await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-30' }, children: { A: { start: '2026-08-11', end: '2026-08-13' } } })`);
			/*
			 * 판을 좁혀 띠를 세우고 30px 민다. 날짜 트랙은 막대가 화면 왼쪽에 걸친 자리(막대 글자가 보이는 구간 왼쪽에 붙는다)로.
			 * 열 폭은 저장해 둔다 — 내용 맞춤 열은 숨은 그리기에서 표가 폭 0 을 재어 40px 로 박는 별개 결함(표 공용, main 에도 있다 —
			 * 결과 문서 "알아 둘 것")이 있어, 그 열로는 띠가 사라진 것이 이 고침의 결함인지 가를 수 없다.
			 */
			await t.evaluate(`(() => { __view.config.set('columnSize', { 'file.name': 100, 'note.start': 120, 'note.end': 120 }); __view.config.set('timelineLabelWidth', 150); __view.onDataUpdated(); return true; })()`);
			await t.evaluate(`(() => { const bar = document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar'); document.querySelector('.bases-plus-timeline').scrollLeft = parseFloat(bar.style.left) + 200; document.querySelector('.bases-plus-tl-pane-scroll').scrollLeft = 30; return true; })()`);
			await t.sleep(150);
			const before = await t.evaluate(facts);
			t.check('(전제) 출발 자리가 0 이 아니고 띠가 서서 30px 밀렸다', before.scrollLeft > 100 && before.strip && before.pane === '30px', JSON.stringify(before));

			// ① 그냥 다시 그리기 ② 링크 해석 알림 길(연관 표시 켜짐 — 부모에 링크가 하나 더) — 둘 다 숨은 동안.
			for (const [name, redraw] of [
				['다시 그리기', `__view.onDataUpdated()`],
				['링크 해석 알림', `(() => { const app = __view.app; const stub = window.__modules.obsidian; const file = new stub.TFile('notes/B.md'); app.vault.files[file.path] = file; window.__fm[file.path] = { start: '2026-08-20', end: '2026-08-21' }; app.metadataCache.resolvedLinks['notes/Parent.md']['notes/B.md'] = 1; __view.backlinkIndex = null; __view.queueLinkCheck(); })()`],
			]) {
				await t.evaluate('__resetLog()');
				await hide(true);
				await t.evaluate(`(() => { ${redraw}; return true; })()`);
				await t.sleep(400);
				const renders = await t.evaluate(`__log.filter((e) => e.type === 'render').length`);
				await hide(false);
				await t.sleep(200);
				const after = await t.evaluate(facts);
				t.check(`${name} — (전제) 숨은 동안 한 번 그렸다`, renders >= 1, String(renders));
				t.check(`${name} — 다시 보이면 막대가 같은 화면 자리다(보던 날짜 그대로)`, after.barX === before.barX && Math.abs(after.viewDay - before.viewDay) < 1e-6, JSON.stringify({ before, after }));
				t.check(`${name} — 막대 글자도 같은 자리다`, after.labelX === before.labelX, JSON.stringify({ before: before.labelX, after: after.labelX }));
				t.check(`${name} — 띠와 판 밀기가 그대로다`, after.strip && after.pane === before.pane, JSON.stringify(after));
			}

			/*
			 * 오른쪽 끝 근처 — 숨은 그리기가 앞뒤 한 폭을 빼면 축이 두 폭 짧아져, 크로미움이 되살린 스크롤이 새 끝으로 깎인다(1.2 첫 판부터
			 * 있던 꼴). 앞뒤 한 폭을 마지막으로 보인 폭으로 세는 것이 이 자리를 지킨다 — 원점 차이만 모아 미는 길로는 못 지킨다(변이 대조).
			 */
			// 보이는 채로 한 번 그려 온전한 축(앞뒤 한 폭)에서 출발한다 — 앞 갈래가 남긴 축 모양 위에서 재면 고치기 전 코드도 통과한다.
			await t.evaluate(`(() => { __view.onDataUpdated(); const tl = document.querySelector('.bases-plus-timeline'); tl.scrollLeft = tl.scrollWidth - tl.clientWidth - 200; return true; })()`);
			await t.sleep(150);
			const nearEnd = await t.evaluate(facts);
			await hide(true);
			await t.evaluate(`(() => { __view.onDataUpdated(); return true; })()`);
			await hide(false);
			await t.sleep(200);
			const nearEndAfter = await t.evaluate(facts);
			t.check('오른쪽 끝 근처에서도 다시 보이면 보던 날짜 그대로다', Math.abs(nearEndAfter.viewDay - nearEnd.viewDay) < 1e-6, JSON.stringify({ before: nearEnd, after: nearEndAfter }));
			// 출발 자리로 돌려 다음 갈래(③)를 같은 자리에서 잰다.
			await t.evaluate(`(() => { document.querySelector('.bases-plus-timeline').scrollLeft = ${before.scrollLeft}; return true; })()`);
			await t.sleep(150);

			// ③ 숨은 동안 데이터가 바뀌어 원점이 앞으로 간다(부모 시작이 1년 앞) — 다시 보이면 보던 날짜 그대로.
			await hide(true);
			await t.evaluate(`(() => {
				const view = __view; const old = view.data.data[0]; const Date0 = old.getValue('note.start').constructor;
				const earlier = new Date0('2025-08-10');
				const entry = { file: old.file, getValue: (p) => (p === 'note.start' ? earlier : old.getValue(p)) };
				view.data = new window.__modules.obsidian.BasesQueryResult([entry], view.data.properties, null);
				view.onDataUpdated(); return true; })()`);
			await hide(false);
			await t.sleep(200);
			const moved = await t.evaluate(facts);
			t.check('숨은 동안 원점이 옮겨져도 다시 보이면 보던 날짜 그대로다', Math.abs(moved.viewDay - before.viewDay) < 1e-6, JSON.stringify({ before: before.viewDay, after: moved.viewDay }));
			await t.evaluate(`(() => { __view.onDataUpdated(); return true; })()`);
			const settled = await t.evaluate(facts);
			t.check('그 뒤 보이는 상태의 갱신에서도 보던 날짜 그대로다', Math.abs(settled.viewDay - before.viewDay) < 1e-6, JSON.stringify({ before: before.viewDay, after: settled.viewDay }));
			await t.shot('shown-again');
		},
	},
	{
		name: 'timeline-pane-wheel-vertical',
		title: '[교차 검토 · 리드 결정] 타임라인 — 판 위 가로 몸짓은 언제나 판의 것, 세로는 그대로(우리 칸과 임베드처럼 바깥 칸)',
		async run(t) {
			/*
			 * 리드 결정 — 원문 "왼쪽 판 스크롤은 거기서만 동작 했으면 좋겠다" 를 글자대로. 판이 안 넘쳐 띠가 없어도 판 위 가로 밀기는
			 * 날짜 트랙을 안 움직이고, 세로가 주인인 비스듬한 몸짓의 가로 몫도 안 보낸다. 세로는 그대로 굴러야 한다 — 우리 칸이 세로로
			 * 굴릴 때와, 임베드처럼 높이가 auto 라 바깥(노트) 칸이 굴릴 때 둘 다.
			 */
			const names = Array.from({ length: 30 }, (_, i) => 'N' + String(i).padStart(2, '0'));
			const facts = (scroller) => `(() => {
				const tl = document.querySelector('.bases-plus-timeline');
				const outer = ${scroller};
				const label = document.querySelectorAll('.bases-plus-tl-row .bases-plus-tl-label')[2].getBoundingClientRect();
				const track = document.querySelectorAll('.bases-plus-tl-row .bases-plus-tl-track')[2].getBoundingClientRect();
				return { left: tl.scrollLeft, top: outer.scrollTop, room: outer.scrollHeight - outer.clientHeight, strip: document.querySelector('.bases-plus-tl-pane-scroll').getClientRects().length > 0,
					pane: { x: Math.round(label.left + label.width / 2), y: Math.round(label.top + label.height / 2) }, track: { x: Math.round(label.right + 200), y: Math.round(track.top + track.height / 2) } };
			})()`;
			const wheel = async (at, dx, dy) => {
				await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: dx, deltaY: dy });
				await t.sleep(150);
			};

			/*
			 * 세로로 굴리는 칸은 우리 칸이 아니다 — 탭으로 연 base 는 코어의 `.bases-view`(app.css `overflow: auto`)가, 임베드는 높이가
			 * auto 라 노트의 스크롤 칸이 굴린다(하네스 실측 — 조상 사슬에서 세로로 넘치는 첫 칸). 둘 다 잰다.
			 */
			for (const mode of ['탭(코어 칸)', '임베드(노트 칸)']) {
				await t.load();
				if (mode !== '탭(코어 칸)') {
					// 코어 `.bases-embed` 처럼 높이 auto — 코어 칸이 세로로 다 펴지고 바깥 칸(노트의 스크롤 칸 자리)이 세로로 굴린다.
					await t.evaluate(`(() => { const vc = document.querySelector('.harness-leaf .view-content'); vc.style.overflow = 'auto'; const host = document.getElementById('host'); host.style.flex = 'none'; host.style.height = 'auto'; host.style.overflow = 'visible'; return true; })()`);
				}
				await t.evaluate(`__mount('bases-plus-timeline', { groups: { 진행중: ${JSON.stringify(names)} }, stored: { startDate: 'note.due' } })`);
				await t.sleep(100);
				const scroller = mode === '탭(코어 칸)' ? `document.getElementById('host')` : `document.querySelector('.harness-leaf .view-content')`;
				const start = await t.evaluate(facts(scroller));
				t.check(`${mode} — (전제) 판이 안 넘쳐 띠가 없고 세로로 굴릴 자리가 있다`, start.strip === false && start.room > 120, JSON.stringify(start));

				await wheel(start.pane, 60, 0);
				const sideways = await t.evaluate(facts(scroller));
				t.check(`${mode} — 띠가 없어도 판 위 가로 밀기는 날짜 트랙을 안 움직인다`, sideways.left === start.left, JSON.stringify({ before: start.left, after: sideways.left }));

				await wheel(start.pane, 0, 60);
				const down = await t.evaluate(facts(scroller));
				t.check(`${mode} — 판 위 세로 휠은 그대로 세로로 굴린다`, down.top > start.top, JSON.stringify({ before: start.top, after: down.top }));

				await wheel(down.pane, 8, 60);
				const diagonal = await t.evaluate(facts(scroller));
				t.check(`${mode} — 세로가 주인인 비스듬한 몸짓은 세로만 굴리고 날짜 트랙은 그대로다`, diagonal.top > down.top && diagonal.left === start.left, JSON.stringify({ before: { top: down.top, left: start.left }, after: { top: diagonal.top, left: diagonal.left } }));

				await wheel(diagonal.track, 60, 0);
				const onTrack = await t.evaluate(facts(scroller));
				t.check(`${mode} — (그대로) 날짜 트랙 위 가로 밀기는 날짜 트랙을 움직인다`, onTrack.left > diagonal.left, JSON.stringify({ before: diagonal.left, after: onTrack.left }));
			}
		},
	},
	{
		name: 'timeline-open-today',
		title: '[1.2 2차] 타임라인 — 처음 열면 오늘 칸이 날짜 트랙 가운데다(오늘 단추와 같은 자리), 다시 그려도 보던 자리, 숨은 칸은 보일 때',
		async run(t) {
			/*
			 * 원문 "처음 화면이 열리면 오늘 기준으로 해야 한다". 표본은 오늘에서 센 거리(넉 달 전·일곱 달 뒤)라 날짜가 바뀌어도 뜻이 같다.
			 * 앞날 데이터는 오늘이 축 맨 앞 근처다 — 축 앞에 한 폭이 없으면 0 에 막혀 오늘이 가운데에 못 선다.
			 */
			const facts = `(() => {
				const tl = document.querySelector('.bases-plus-timeline');
				const lw = parseFloat(getComputedStyle(tl).getPropertyValue('--bases-plus-tl-label-width'));
				const seg = document.querySelector('.bases-plus-tl-tier.is-last .bases-plus-tl-seg-label.is-today');
				const box = tl.getBoundingClientRect();
				return {
					scrollLeft: tl.scrollLeft, clientWidth: tl.clientWidth,
					mid: Math.round(box.left + lw + (tl.clientWidth - lw) / 2),
					todayX: seg ? Math.round(seg.parentElement.getBoundingClientRect().left) : null,
				};
			})()`;
			const iso = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

			for (const [name, from] of [['지난 데이터', -120], ['앞날 데이터', 200]]) {
				await t.load();
				await t.evaluate(`__mountLinked({ parent: { start: '${iso(from)}', end: '${iso(from + 2)}' }, children: {} })`);
				await t.sleep(80);
				const opened = await t.evaluate(facts);
				t.check(`${name} — 처음 열면 오늘 칸이 날짜 트랙 가운데에 선다`, opened.todayX !== null && Math.abs(opened.todayX - opened.mid) <= 1, JSON.stringify(opened));

				// 다시 그려도 보던 자리 — 조금 옮겨 두고 다시 그린다.
				await t.evaluate(`(() => { const tl = document.querySelector('.bases-plus-timeline'); tl.scrollLeft = tl.scrollLeft + 200; return true; })()`);
				await t.sleep(80);
				const moved = await t.evaluate(facts);
				await t.evaluate(`(() => { __view.onDataUpdated(); return true; })()`);
				await t.sleep(80);
				const redrawn = await t.evaluate(facts);
				t.check(`${name} — 다시 그려도 보던 자리 그대로다(오늘로 안 돌아간다)`, redrawn.scrollLeft === moved.scrollLeft && redrawn.todayX === moved.todayX, JSON.stringify({ moved, redrawn }));

				// 오늘 단추 — 처음 연 자리와 같다.
				const button = await t.evaluate(`__rect('.bases-plus-tl-today-button', 0)`);
				await t.mouse('mousePressed', button.cx, button.cy, { buttons: 1 });
				await t.mouse('mouseReleased', button.cx, button.cy, { buttons: 0 });
				await t.sleep(80);
				const pressed = await t.evaluate(facts);
				t.check(`${name} — 오늘 단추와 같은 자리다`, pressed.todayX === opened.todayX, JSON.stringify({ opened: opened.todayX, pressed: pressed.todayX }));
			}

			// 숨은 칸에서 처음 그렸으면(폭 0) 그때는 못 간다 — 보이는 순간 간다(웹 표준 ResizeObserver).
			await t.load();
			await t.evaluate(`(() => { document.getElementById('host').style.display = 'none'; return true; })()`);
			await t.evaluate(`__mountLinked({ parent: { start: '${iso(-120)}', end: '${iso(-118)}' }, children: {} })`);
			const hiddenWidth = await t.evaluate(`document.querySelector('.bases-plus-timeline').clientWidth`);
			t.check('(전제) 숨은 칸에서는 화면 폭이 없다', hiddenWidth === 0, String(hiddenWidth));
			await t.evaluate(`(() => { document.getElementById('host').style.display = ''; return true; })()`);
			await t.sleep(200);
			const shown = await t.evaluate(facts);
			t.check('숨은 칸이 보이면 그때 오늘 칸이 트랙 가운데에 선다', shown.todayX !== null && Math.abs(shown.todayX - shown.mid) <= 1, JSON.stringify(shown));
			await t.shot('shown');
		},
	},
	{
		name: 'timeline-axis-head',
		title: '[1.2 2차] 타임라인 — 왼쪽 끝까지 밀면 축 앞이 한 폭씩 늘고(열 번까지) 보던 날짜·막대·오늘 칸·막대 글자가 제자리, 끌기도 맞는 날짜를 쓴다',
		async run(t) {
			/*
			 * 원문 "날짜 트랙은 왼쪽으로도 무한으로 늘어나야 한다". 앞에 붙이면 원점이 당겨져 모든 좌표가 그만큼 밀린다 — 스크롤도 그만큼
			 * 밀어 화면은 그대로여야 한다. "보던 날짜" 는 뷰의 축 모델(원점 + 스크롤 ÷ 칸 폭)로, 막대·오늘 칸은 화면 x 로 잰다.
			 */
			const facts = `(() => {
				const tl = document.querySelector('.bases-plus-timeline');
				const r = __view.range;
				const originDay = Date.UTC(r.origin.getFullYear(), r.origin.getMonth(), r.origin.getDate()) / 86400000;
				const bar = document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar');
				const label = document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar-label');
				const seg = document.querySelector('.bases-plus-tl-tier.is-last .bases-plus-tl-seg-label.is-today');
				return {
					axis: parseFloat(getComputedStyle(tl).getPropertyValue('--bases-plus-tl-axis-width')),
					scrollLeft: tl.scrollLeft, viewDay: originDay + tl.scrollLeft / r.width,
					barX: Math.round(bar.getBoundingClientRect().left), barTop: Math.round(bar.getBoundingClientRect().top),
					labelX: label.getClientRects().length > 0 ? Math.round(label.getBoundingClientRect().left) : null,
					todayX: seg ? Math.round(seg.parentElement.getBoundingClientRect().left) : null,
				};
			})()`;
			const toLeftEnd = async (from) => {
				const track = await t.evaluate(`__rect('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-track', 0)`);
				await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 700, y: track.cy, deltaX: -(from.scrollLeft + 200), deltaY: 0 });
				await t.sleep(150);
				return t.evaluate(facts);
			};

			await t.load();
			await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: {} })`);
			// 막대가 보이는 데서 출발한다 — 처음 자리는 오늘이라 막대가 화면 밖일 수 있다.
			await t.evaluate(`(() => { document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar').scrollIntoView({ inline: 'center', block: 'nearest' }); return true; })()`);
			await t.sleep(80);
			const start = await t.evaluate(facts);
			t.check('(전제) 막대 글자가 막대 왼쪽 + 8px 에 선다', start.labelX === start.barX + 8, JSON.stringify(start));

			// 진짜 휠로 왼쪽 끝까지 민다 — 끝(0)에 닿는 순간 앞에 한 폭이 붙고 스크롤이 그만큼 밀린다.
			const reach = start.scrollLeft;
			const first = await toLeftEnd(start);
			t.check('왼쪽 끝에 닿으면 축 앞이 늘어난다', first.axis > start.axis, `${start.axis} → ${first.axis}`);
			t.check('늘어도 보던 날짜 그대로다(축 모델로 0 자리 날짜)', Math.abs(first.viewDay - (start.viewDay - reach / 32)) < 1e-6, JSON.stringify({ start: start.viewDay, reach, first: first.viewDay }));
			t.check('막대와 오늘 칸이 화면에서 함께 옮겨진다(민 만큼만)', first.barX - start.barX === reach && first.todayX - start.todayX === reach, JSON.stringify({ start, first }));

			// 막대가 다시 보이게 와서 — 글자 자리와 끌기가 새 원점에서 맞는지 본다.
			await t.evaluate(`(() => { document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar').scrollIntoView({ inline: 'center', block: 'nearest' }); return true; })()`);
			await t.sleep(100);
			const back = await t.evaluate(facts);
			t.check('늘린 뒤에도 막대 글자가 막대 왼쪽 + 8px 에 선다', back.labelX === back.barX + 8, JSON.stringify(back));
			const from = { x: back.barX + 20, y: back.barTop + 6 };
			const pulled = await pointerDrag(t, from, { x: from.x + 64, y: from.y }, 8);
			const fm = (await t.evaluate('__state()')).fm['notes/Parent.md'] || {};
			t.check('늘린 뒤 막대를 이틀(64px) 끌면 이틀 뒤 날짜가 써진다', fm.start === '2026-08-12' && fm.end === '2026-08-14', JSON.stringify({ fm, native: !!pulled.native }));

			// 열 번까지 — 끝에 닿을 때마다 한 폭씩, 열한 번째부터는 그대로다(처음 한 번 + 이번 열한 번).
			let now = await t.evaluate(facts);
			const grown = [];
			for (let i = 0; i < 11; i++) {
				const next = await toLeftEnd(now);
				grown.push(Math.round(next.axis - now.axis));
				now = next;
			}
			t.check('앞으로 늘리기는 열 번까지다', grown.filter((d) => d > 0).length === 9 && grown.slice(9).every((d) => d === 0), grown.join(','));
			await t.shot('head-extended');
		},
	},
	{
		name: 'timeline-order-head',
		title: '[1.2 2차 발견] 타임라인 순서 모드 — 왼쪽 판을 밀어도 열 머리가 여백 열(손잡이 자리)까지 비치지 않는다',
		async run(t) {
			/*
			 * 2차 확인 "목록에 없는 발견" 둘째 줄 — 순서 모드에서 판을 밀면 열 머리가 판보다 여백 열(16px)만큼 왼쪽까지 비쳤다. 본문은 판
			 * 상자(여백 열 뒤)가 자르는데 머리는 코너(여백 열까지)가 잘라서다. 머리 줄과 본문 줄의 여백 열 자리를 1px 마다 짚어 본다.
			 */
			const scan = `(() => {
				const root = document.querySelector('.bases-plus-view');
				const gutter = parseFloat(getComputedStyle(root).getPropertyValue('--bases-plus-order-gutter'));
				const cols = document.querySelector('.bases-plus-tl-corner-cols').getBoundingClientRect();
				const label = document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-label').getBoundingClientRect();
				const hy = Math.round(cols.top + cols.height / 2), by = Math.round(label.top + label.height / 2);
				let headLeaks = 0, bodyLeaks = 0;
				for (let x = 0; x < gutter; x++) {
					const h = document.elementFromPoint(x, hy), b = document.elementFromPoint(x, by);
					if (h && h.closest('.bases-plus-th')) headLeaks++;
					if (b && b.closest('.bases-plus-cell')) bodyLeaks++;
				}
				const th = Array.from(document.querySelectorAll('.bases-plus-tl-corner-cols > .bases-plus-th')).filter((el) => el.getClientRects().length > 0).map((el) => Math.round(el.getBoundingClientRect().left));
				const td = Array.from(document.querySelectorAll('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-label > .bases-plus-cell')).filter((el) => el.getClientRects().length > 0).map((el) => Math.round(el.getBoundingClientRect().left));
				return { gutter, headLeaks, bodyLeaks, sameColumns: JSON.stringify(th) === JSON.stringify(td), th, td,
					pane: getComputedStyle(document.querySelector('.bases-plus-timeline')).getPropertyValue('--bases-plus-tl-pane-scroll').trim() };
			})()`;
			await t.load();
			await t.evaluate(`__mountLinked({ parent: { start: '2026-08-10', end: '2026-08-12' }, children: {} })`);
			await t.evaluate(`(() => { __view.config.set('manualOrderEnabled', true); __view.config.set('timelineLabelWidth', 150); __view.onDataUpdated(); return true; })()`);
			const still = await t.evaluate(scan);
			t.check('(전제) 순서 모드라 여백 열이 있다', still.gutter > 0, JSON.stringify(still));
			await t.evaluate(`(() => { document.querySelector('.bases-plus-tl-pane-scroll').scrollLeft = 40; return true; })()`);
			await t.sleep(120);
			const pushed = await t.evaluate(scan);
			t.check('(전제) 판이 40px 밀렸다', pushed.pane === '40px', JSON.stringify(pushed));
			t.check('민 열 머리가 여백 열 자리에 비치지 않는다', pushed.headLeaks === 0, JSON.stringify(pushed));
			t.check('(그대로) 본문 칸도 여백 열 자리에 비치지 않는다', pushed.bodyLeaks === 0, JSON.stringify(pushed));
			t.check('(그대로) 민 뒤에도 머리와 칸의 열 자리가 같다', pushed.sameColumns, JSON.stringify(pushed));
			await t.shot('pushed');
		},
	},
	{
		name: 'lint-style-classes',
		title: '[407] 41 — 고정 값 인라인·!important 를 클래스로 옮긴 자리가 실물 CSS 에서 같은 값을 받는다',
		async run(t) {
			/*
			 * 공식 lint 를 0건으로 맞추며 인라인 고정 값(채움 열 `flex: 1 1 auto`, 달력 칸 `grid-row`, 편집기 `height: auto`)을
			 * CSS 클래스로, 재기 규칙의 `!important` 를 선택자 우선순위와 "재는 동안 인라인 폭 걷기"로 바꿨다.
			 * 노드 하네스는 CSS 를 적용하지 않으므로 계산된 값은 여기서만 보인다. `(계산)` 단언은 고치기 전 코드에서도 같아야 한다.
			 */
			await t.load();
			await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(TABLE_GROUPS)}, props: ['file.name', 'note.status', 'note.due'] })`);
			const cols = () => t.evaluate(`(() => {
				const heads = Array.from(document.querySelectorAll('.bases-plus-thead > .bases-plus-th')).filter((el) => el.getClientRects().length > 0);
				const cell = Array.from(document.querySelectorAll('.bases-plus-row .bases-plus-cell[data-property="note.due"]')).filter((el) => el.getClientRects().length > 0)[0];
				const flex = (el) => { const cs = getComputedStyle(el); return cs.flexGrow + ' ' + cs.flexShrink + ' ' + cs.flexBasis; };
				return { heads: heads.map(flex), inline: heads.map((el) => el.style.flex), widths: heads.map((el) => Math.round(el.getBoundingClientRect().width)), lastCell: cell ? flex(cell) : null };
			})()`);
			const first = await cols();
			t.check('(계산) 마지막 열 머리·칸은 남는 자리를 채운다(1 1 auto)', first.heads[2] === '1 1 auto' && first.lastCell === '1 1 auto', JSON.stringify(first));
			t.check('(계산) 앞 열은 내용 폭 고정이다(0 0 Npx)', /^0 0 \d+(\.\d+)?px$/.test(first.heads[0]) && /^0 0 \d+(\.\d+)?px$/.test(first.heads[1]), JSON.stringify(first.heads));
			t.check('채움 열은 인라인 값이 없다(클래스가 준다)', first.inline[2] === '', JSON.stringify(first.inline));

			// 한 번 넓어진 열 — 인라인 400 을 심고 다시 그린다. 재기가 인라인을 못 이기면 400 이 남는다(`!important` 가 막던 결함).
			await t.evaluate(`document.querySelectorAll('.bases-plus-thead > .bases-plus-th')[0].style.flex = '0 0 400px'; true`);
			await t.evaluate(`__update({ groups: ${JSON.stringify(TABLE_GROUPS)} })`);
			await t.sleep(60);
			const again = await cols();
			t.check('(계산) 넓혀 둔 열이 다시 그리면 내용 폭으로 돌아온다', again.widths[0] === first.widths[0] && again.inline[0] === first.inline[0], `${JSON.stringify(first.widths)} → ${JSON.stringify(again.widths)} · ${again.inline[0]}`);
			t.check('(계산) 다시 그려도 마지막 열은 채운다', again.heads[2] === '1 1 auto', JSON.stringify(again.heads));
			/*
			 * 다시 그리기는 칸마다 폭을 먼저 비우고 잰다. 그 비우기를 안 거치고 재기에 들어오는 칸이 있다 — 치는 도중이라 그리기가
			 * 건너뛴 칸, 폭 되돌리기(`applyWidths`)의 재기. 그 길을 바로 부른다: 인라인 400 을 든 채 재도 내용 폭이 나와야 한다.
			 */
			await t.evaluate(`(() => { document.querySelectorAll('.bases-plus-thead > .bases-plus-th')[0].style.flex = '0 0 400px'; __view.applyAutoWidths(__view.getColumns()); return true; })()`);
			const direct = await cols();
			t.check('(계산) 인라인 폭을 든 채 재도 내용 폭이 나온다', direct.widths[0] === first.widths[0] && direct.inline[0] === first.inline[0], `${JSON.stringify(first.widths)} → ${JSON.stringify(direct.widths)} · ${direct.inline[0]}`);

			// 여러 줄 편집기 — 줄을 지우면 높이가 줄어야 한다(높이를 비운 뒤 scrollHeight 를 읽는다).
			const cell = await t.evaluate(`__rect('.bases-plus-row .bases-plus-cell[data-property="note.due"]', 0)`);
			await t.mouse('mousePressed', cell.cx, cell.cy, { buttons: 1 });
			await t.mouse('mouseReleased', cell.cx, cell.cy, { buttons: 0 });
			await t.sleep(60);
			const textareaHeight = () => t.evaluate(`(() => { const el = document.querySelector('.bases-plus-cell-textarea'); return el ? Math.round(el.getBoundingClientRect().height) : null; })()`);
			await t.evaluate(`(() => { const el = document.querySelector('.bases-plus-cell-textarea'); el.select(); return true; })()`);
			await t.send('Input.insertText', { text: 'x' });
			const one = await textareaHeight();
			await t.send('Input.insertText', { text: '\ny\nz' });
			const three = await textareaHeight();
			await t.evaluate(`(() => { const el = document.querySelector('.bases-plus-cell-textarea'); el.select(); return true; })()`);
			await t.send('Input.insertText', { text: 'x' });
			const back = await textareaHeight();
			t.check('(계산) 편집기는 줄이 늘면 자라고 지우면 줄어든다', one !== null && three > one && back === one, `${one} → ${three} → ${back}`);
			await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
			await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });

			// 달력 — 배경 칸은 주의 줄 전체를, 날짜 줄은 첫 줄을 차지한다.
			await t.load();
			await t.evaluate(`__mount('bases-plus-calendar', { groups: { 진행중: ['A', 'B'] }, props: ['file.name'], stored: { startDate: 'note.due' } })`);
			const grid = await t.evaluate(`(() => {
				const week = Array.from(document.querySelectorAll('.bases-plus-cal-week')).filter((el) => el.getClientRects().length > 0)[0];
				const day = week.querySelector('.bases-plus-cal-day');
				const head = week.querySelector('.bases-plus-cal-dayhead');
				const d = getComputedStyle(day);
				const h = getComputedStyle(head);
				return { day: d.gridRowStart + '/' + d.gridRowEnd, head: h.gridRowStart + '/' + h.gridRowEnd, inline: day.style.gridRow + '|' + head.style.gridRow,
					dayHeight: Math.round(day.getBoundingClientRect().height), weekHeight: Math.round(week.getBoundingClientRect().height),
					dayTop: Math.round(day.getBoundingClientRect().top - week.getBoundingClientRect().top), headTop: Math.round(head.getBoundingClientRect().top - week.getBoundingClientRect().top) };
			})()`);
			t.check('(계산) 배경 칸은 줄 1 부터 끝까지다', grid.day === '1/-1', JSON.stringify(grid));
			t.check('(계산) 배경 칸이 주의 높이를 다 덮는다', grid.dayHeight === grid.weekHeight && grid.dayTop === 0, JSON.stringify(grid));
			t.check('(계산) 날짜 줄은 첫 줄이다', grid.head === '1/auto' && grid.headTop === 0, JSON.stringify(grid));
			t.check('줄은 인라인이 아니라 클래스가 준다', grid.inline === '|', JSON.stringify(grid));
		},
	},
	{
		name: 'head-collapse',
		title: '[28c] 1.2 3차 — 그룹 모두 접기 단추가 머리줄 맨 왼쪽에 선다(표·타임라인), 내려가도 그 자리다',
		async run(t) {
			/*
			 * 마스터 요청 "버튼 위치만 위쪽에". 단추는 머리줄(표)·코너(타임라인)에 절대 배치로 얹혀 그룹 헤딩 접기 화살표 위에 서고,
			 * 첫 열 머리 글자만 비켜 선다. 열 경계는 머리와 본문에서 같아야 한다 — 흐름에 넣으면 머리 열만 밀린다.
			 * 노드 하네스는 CSS 를 적용하지 않아 자리·겹침·sticky·호버는 여기서만 보인다.
			 */
			const many = { 진행중: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'], 완료: ['M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X'] };
			const facts = headCollapseFacts;
			const click = (at) => clickAt(t, at);

			// ① 표
			await t.load();
			t.check('(실물) 이 브라우저는 호버 매체다 — 호버 규칙이 산다', await t.evaluate(`matchMedia('(hover: hover)').matches`) === true);
			await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(many)}, props: ['file.name', 'note.status', 'note.due'] })`);
			const table = await t.evaluate(facts(HEAD_TABLE));
			await t.shot('table');
			t.check('표 — 단추가 머리줄 안에 선다', table.inHead && !!table.btn, JSON.stringify(table));
			t.check('표 — 글리프 가운데가 그룹 접기 화살표 글리프 가운데와 같다', glyphOnArrows(table), JSON.stringify({ glyph: table.glyphCx, toggles: table.toggleCxs }));
			t.check('표 — 세로로 머리줄 가운데다', !!table.btn && Math.abs(table.btn.cy - table.cols.cy) <= 1, JSON.stringify({ btn: table.btn, cols: table.cols }));
			t.check('표 — 첫 열 머리 글자가 단추 뒤 8px 에 선다(겹치지 않는다)', table.iconLeft !== null && table.iconLeft >= table.btn.r + 8, JSON.stringify({ btn: table.btn, iconLeft: table.iconLeft }));
			t.check('표 — 첫 열 머리 글자가 잘리지 않는다(비켜 선 여백까지 열 폭에 든다)', table.nameClipped === 0, JSON.stringify({ clipped: table.nameClipped, width: table.firstWidth }));
			t.check('표 — 열 경계가 머리와 본문에서 같다', table.headLefts.length > 1 && JSON.stringify(table.headLefts) === JSON.stringify(table.cellLefts), JSON.stringify({ heads: table.headLefts, cells: table.cellLefts }));
			t.check('표 — 단추 자리를 누르면 단추가 받는다(첫 열 머리가 덮지 않는다)', table.hitIsButton, JSON.stringify(table));
			t.check('표 — 넘길 페이지가 없으면 바닥줄이 없다(단추가 위로 갔다)', table.footer === 0, String(table.footer));
			t.check('표 — 쉴 때 단추 배경은 투명이다', table.bg === 'rgba(0, 0, 0, 0)', table.bg);

			/*
			 * 키보드 포커스 링 — 단추 상자가 표 왼쪽 끝 1px 밖에서 시작해 바깥 링이면 왼쪽 변이 잘린다(재검토 지적). 진짜 Tab 으로 포커스를
			 * 옮기고(`:focus-visible`), 표 왼쪽 끝 3px 띠에 링이 찍혔는지 픽셀로 본다 — 머리 배경은 흰색이라 흰색이 아닌 화소가 링이다.
			 */
			await t.evaluate(`(() => { if (document.activeElement) document.activeElement.blur(); return true; })()`);
			await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
			await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
			await t.sleep(60);
			const focused = await t.evaluate(`(() => { const b = document.querySelector('.bases-plus-head-collapse'); return { on: document.activeElement === b, visible: b.matches(':focus-visible'), shadow: getComputedStyle(b).boxShadow }; })()`);
			t.check('(전제) 진짜 Tab 한 번으로 단추에 키보드 포커스가 간다', focused.on && focused.visible, JSON.stringify(focused));
			const ringLeft = await darkPixels(t, { x: 0, y: table.btn.t + 4, width: 3, height: table.btn.b - table.btn.t - 8 }, 240);
			t.check('표 — 포커스 링의 왼쪽 변이 표 안에서 보인다(안쪽 링)', ringLeft > 0 && focused.shadow.indexOf('inset') !== -1, JSON.stringify({ ringLeft, shadow: focused.shadow }));
			await t.evaluate(`(() => { document.activeElement.blur(); return true; })()`);

			/*
			 * 첫 열 머리에 마우스가 오면 그 칸이 호버 칠이 된다. 단추가 머리 배경을 칠하고 있으면 그 칠 속에 단추 자리만 구멍으로
			 * 남는다 — 단추는 그 칸의 자식이 아니라 칸이 호버돼도 단추는 호버가 아니다.
			 */
			await t.mouse('mouseMoved', table.iconLeft + 24, table.btn.cy, { buttons: 0 });
			await t.sleep(60);
			const thHover = await t.evaluate(facts(HEAD_TABLE));
			t.check('(전제) 첫 열 머리가 호버 칠이 됐다', thHover.thBg !== table.thBg, `${table.thBg} → ${thHover.thBg}`);
			t.check('표 — 첫 열 머리 호버 때 단추 자리가 구멍으로 남지 않는다(단추 배경 투명)', thHover.bg === 'rgba(0, 0, 0, 0)', thHover.bg);
			await t.mouse('mouseMoved', 600, 650, { buttons: 0 });

			await click(table.btn);
			const folded = await t.evaluate(facts(HEAD_TABLE));
			t.check('표 — 진짜로 누르면 모두 접히고 "모두 펼치기" 가 된다', folded.expanded.length === 2 && folded.expanded.every((v) => v === 'false') && folded.label === 'Expand all', JSON.stringify(folded));
			t.check('표 — 접혀도 단추는 같은 자리다', JSON.stringify(folded.btn) === JSON.stringify(table.btn), JSON.stringify({ before: table.btn, after: folded.btn }));
			await click(folded.btn);
			const unfolded = await t.evaluate(facts(HEAD_TABLE));
			t.check('표 — 다시 누르면 모두 펴진다', unfolded.expanded.every((v) => v === 'true') && unfolded.label === 'Collapse all', JSON.stringify(unfolded));

			// 세로로 내려가도 머리줄과 함께 그 화면 자리에 남는다(sticky) — 바닥까지 내려갈 일이 없다.
			await t.mouse('mouseMoved', 600, 650, { buttons: 0 });
			const scrolled = await t.evaluate(`(() => { const v = document.getElementById('host'); v.scrollTop = 400; return v.scrollTop; })()`);
			await t.sleep(60);
			const down = await t.evaluate(facts(HEAD_TABLE));
			t.check('(전제) 표가 세로로 스크롤됐다', scrolled > 0, String(scrolled));
			t.check('표 — 내려가도 단추가 같은 화면 자리다', JSON.stringify(down.btn) === JSON.stringify(unfolded.btn) && down.hitIsButton, JSON.stringify({ before: unfolded.btn, after: down.btn }));
			await click(down.btn);
			const foldedDown = await t.evaluate(facts(HEAD_TABLE));
			t.check('표 — 내려간 자리에서 눌러도 모두 접힌다', foldedDown.expanded.every((v) => v === 'false'), JSON.stringify(foldedDown.expanded));

			// 그룹이 없으면 단추도, 첫 열 머리 여백도 없다.
			// 그룹 기준이 없을 때 실물처럼 키 없는 묶음 하나만 준다(스텁 BasesQueryResult 의 groupedData 를 비운다).
			await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(many)}, props: ['file.name', 'note.status'] })`);
			await t.evaluate(`(() => { const d = __view.data; __view.data = new window.__modules.obsidian.BasesQueryResult(d.data, d.properties, null); __view.onDataUpdated(); return true; })()`);
			const plain = await t.evaluate(facts(HEAD_TABLE));
			t.check('그룹 없는 표 — 단추가 없고 첫 열 머리 글자가 제자리다', plain.btn === null && plain.iconLeft !== null && plain.iconLeft === plain.headLefts[0] + 8, JSON.stringify(plain));

			// ② 타임라인 — 왼쪽 판 머리(코너)의 열 이름 줄
			await t.load();
			await t.evaluate(`__mount('bases-plus-timeline', { groups: ${JSON.stringify(TABLE_GROUPS)}, props: ['file.name', 'note.status', 'note.due'], stored: { startDate: 'note.due' } })`);
			const tl = await t.evaluate(facts(HEAD_TIMELINE));
			await t.shot('timeline');
			t.check('타임라인 — 단추가 왼쪽 판 머리(코너) 안에 선다', tl.inHead && !!tl.btn, JSON.stringify(tl));
			t.check('타임라인 — 글리프 가운데가 그룹 접기 화살표 글리프 가운데와 같다', glyphOnArrows(tl), JSON.stringify({ glyph: tl.glyphCx, toggles: tl.toggleCxs }));
			t.check('타임라인 — 세로로 열 이름 줄 가운데다(위 축 층 쪽이 아니다)', Math.abs(tl.btn.cy - tl.cols.cy) <= 1, JSON.stringify({ btn: tl.btn, cols: tl.cols }));
			t.check('타임라인 — 첫 열 머리 글자가 단추 뒤 8px 에 선다', tl.iconLeft !== null && tl.iconLeft >= tl.btn.r + 8, JSON.stringify({ btn: tl.btn, iconLeft: tl.iconLeft }));
			t.check('타임라인 — 첫 열 머리 글자가 잘리지 않는다', tl.nameClipped === 0, JSON.stringify({ clipped: tl.nameClipped, width: tl.firstWidth }));
			t.check('타임라인 — 열 경계가 머리와 본문에서 같다', tl.headLefts.length > 1 && JSON.stringify(tl.headLefts) === JSON.stringify(tl.cellLefts), JSON.stringify({ heads: tl.headLefts, cells: tl.cellLefts }));
			t.check('타임라인 — 단추 자리를 누르면 단추가 받는다', tl.hitIsButton, JSON.stringify(tl));
			t.check('타임라인 — 바닥줄은 도구 때문에 그대로 선다(단추만 빠졌다)', tl.footer === 1, String(tl.footer));
			// 첫 열 머리의 왼쪽 선(x = 코너 안 11px)이 단추 한가운데를 지난다 — 그 칸만 선을 긋지 않는다.
			t.check('타임라인 — 단추가 선 첫 열 머리는 왼쪽 선을 긋지 않는다', tl.firstShadow === 'none', tl.firstShadow);
			t.check('타임라인 — 본문 첫 칸의 선은 그대로다', !!tl.firstCellShadow && tl.firstCellShadow !== 'none', String(tl.firstCellShadow));
			t.check('타임라인 — 판을 밀지 않았을 때 단추 배경은 투명이다', tl.bg === 'rgba(0, 0, 0, 0)', tl.bg);
			await click(tl.btn);
			const tlFolded = await t.evaluate(facts(HEAD_TIMELINE));
			t.check('타임라인 — 진짜로 누르면 모두 접힌다', tlFolded.expanded.length === 2 && tlFolded.expanded.every((v) => v === 'false') && tlFolded.label === 'Expand all', JSON.stringify(tlFolded));

			/*
			 * 판 안 가로 스크롤 — 열 이름은 밀리고 단추는 제자리다. 밀려 온 글자는 단추 밑으로 들어간다 — 그때만 단추가 머리 배경으로
			 * 덮고(쉴 때는 투명), 코너 왼쪽 끝부터 덮어 단추 앞 틈으로 열 머리 조각이 비치지 않는다.
			 */
			await click(tlFolded.btn);
			await t.mouse('mouseMoved', 600, 650, { buttons: 0 });
			await t.evaluate(`(() => { __view.config.set('timelineLabelWidth', 150); __view.onDataUpdated(); const s = document.querySelector('.bases-plus-tl-pane-scroll'); s.scrollLeft = 40; return true; })()`);
			await t.sleep(120);
			const pane = await t.evaluate(facts(HEAD_TIMELINE));
			await t.shot('timeline-pane-scrolled');
			t.check('(전제) 왼쪽 판이 밀렸다', pane.headLefts[0] < tl.headLefts[0], JSON.stringify({ before: tl.headLefts, after: pane.headLefts }));
			t.check('타임라인 — 판을 밀어도 단추는 제자리이고 누름을 받는다', JSON.stringify(pane.btn) === JSON.stringify(tl.btn) && pane.hitIsButton, JSON.stringify({ before: tl.btn, after: pane.btn }));
			t.check('타임라인 — 판을 밀면 단추가 머리 배경으로 덮는다', pane.bg === pane.headBg && pane.bg !== 'rgba(0, 0, 0, 0)', `${pane.bg} / 머리 ${pane.headBg}`);
			t.check('타임라인 — 판을 밀어도 코너 왼쪽 끝 1px 부터 단추다(앞 틈으로 열 머리가 비치지 않는다)', pane.leftEdgeIsButton, String(pane.leftEdgeHit));
			/*
			 * 판을 민 채 첫 열 머리(단추 뒤로 보이는 조각)에 마우스를 올리면 그 칸이 호버 칠이 된다 — 덮인 단추 자리도 같은 칠을 받아야 구멍이
			 * 안 남는다(디자인 재검토 남은 것 1). 칠은 픽셀로 견준다 — 단추 자리 한 화소와 바로 뒤 첫 열 머리 한 화소의 밝기가 같다.
			 */
			const firstVisible = await t.evaluate(`(() => { const th = document.querySelector('.bases-plus-tl-corner-cols > .bases-plus-th.has-collapse-all'); const r = th.getBoundingClientRect(); return { right: Math.round(r.right) }; })()`);
			t.check('(전제) 판을 민 뒤에도 단추 뒤로 첫 열 머리가 보인다', firstVisible.right > pane.btn.r + 4, JSON.stringify({ firstRight: firstVisible.right, btn: pane.btn }));
			await t.mouse('mouseMoved', pane.btn.r + 3, pane.btn.cy, { buttons: 0 });
			await t.sleep(60);
			const thHoverPane = await t.evaluate(facts(HEAD_TIMELINE));
			const shade = async (x) => darkPixels(t, { x, y: pane.btn.t + 1, width: 1, height: 1 }, 250);
			const underButton = await shade(pane.btn.l + 3);
			const besideButton = await shade(pane.btn.r + 2);
			t.check(
				'타임라인 — 판을 민 채 첫 열 머리를 호버하면 단추 자리도 같은 칠이다(구멍이 없다)',
				thHoverPane.bgImage.indexOf('linear-gradient') !== -1 && underButton === besideButton && besideButton === 1,
				JSON.stringify({ bgImage: thHoverPane.bgImage, underButton, besideButton })
			);
			await t.mouse('mouseMoved', 600, 650, { buttons: 0 });
			await t.mouse('mouseMoved', pane.btn.cx, pane.btn.cy, { buttons: 0 });
			await t.sleep(60);
			const paneHover = await t.evaluate(facts(HEAD_TIMELINE));
			t.check(
				'타임라인 — 판을 민 채 단추에 올리면 머리 배경 위에 호버를 덧칠한다(반투명 한 겹이면 밑 글자가 비친다)',
				paneHover.bg === paneHover.headBg && paneHover.bgImage.indexOf('linear-gradient') !== -1,
				`${paneHover.bg} · ${paneHover.bgImage}`
			);
		},
	},
	{
		name: 'head-collapse-edges',
		title: '[28c] 1.2 3차 보정 — 순서 모드·Year 배율·모바일·좁힌 첫 열에서도 단추 자리가 맞다',
		async run(t) {
			/*
			 * 교차 검토 지적 5 — 기본 표·타임라인만 재던 자리를 넓힌다(검토자 탐침 qa-table-order·qa-tl-order·qa-table-mobile·
			 * qa2-narrow-first 를 옮겼다). 여백 열(16px)·모바일 아이콘(18px)에서도 글리프 가운데가 화살표 가운데에 오는지는 단추 자리를
			 * 값이 아니라 식으로 둔 덕이다 — 식이 깨지면 여기서 갈린다.
			 */
			const small = { 진행중: ['A', 'B'], 완료: ['C'] };
			const cases = [
				['표 순서 모드', 'bases-plus-table', HEAD_TABLE, { manualOrderEnabled: true, groupOrderEnabled: true }, false],
				['타임라인 순서 모드', 'bases-plus-timeline', HEAD_TIMELINE, { startDate: 'note.due', manualOrderEnabled: true, groupOrderEnabled: true }, false],
				['타임라인 Year 배율(축 층 하나)', 'bases-plus-timeline', HEAD_TIMELINE, { startDate: 'note.due', timelineUnit: 'year' }, false],
				['표 모바일', 'bases-plus-table', HEAD_TABLE, {}, true],
				['타임라인 모바일', 'bases-plus-timeline', HEAD_TIMELINE, { startDate: 'note.due' }, true],
			];
			for (const [label, viewId, scope, stored, mobile] of cases) {
				await t.load();
				if (mobile) await t.evaluate(`document.body.classList.add('is-mobile'); true`);
				await t.evaluate(`__mount(${JSON.stringify(viewId)}, { groups: ${JSON.stringify(small)}, props: ['file.name', 'note.status', 'note.due'], stored: ${JSON.stringify(stored)} })`);
				const f = await t.evaluate(headCollapseFacts(scope));
				t.check(`${label} — 글리프 가운데가 화살표 글리프 가운데와 같다`, glyphOnArrows(f), JSON.stringify({ glyph: f.glyphCx, toggles: f.toggleCxs }));
				t.check(`${label} — 열 이름 줄 안, 세로 가운데다`, !!f.btn && f.btn.t >= f.cols.t && f.btn.b <= f.cols.b && Math.abs(f.btn.cy - f.cols.cy) <= 1, JSON.stringify({ btn: f.btn, cols: f.cols }));
				t.check(`${label} — 첫 열 머리 글자가 단추 뒤 8px 에 선다`, f.iconLeft !== null && f.iconLeft >= f.btn.r + 8, JSON.stringify({ btn: f.btn, iconLeft: f.iconLeft }));
				t.check(`${label} — 단추 자리를 누르면 단추가 받는다`, f.hitIsButton, String(f.leftEdgeHit));
				t.check(`${label} — 열 경계가 머리와 본문에서 같다`, f.headLefts.length > 1 && JSON.stringify(f.headLefts) === JSON.stringify(f.cellLefts), JSON.stringify({ heads: f.headLefts, cells: f.cellLefts }));
				if (mobile) t.check(`${label} — 모바일 아이콘(18px)만큼 단추가 커진다(30×26)`, f.btn.r - f.btn.l === 30 && f.btn.b - f.btn.t === 26, JSON.stringify(f.btn));
				await t.shot(label.replace(/[^A-Za-z0-9가-힣]+/g, '-'));
			}

			/*
			 * 첫 열을 손으로 좁혀 저장한 그룹 표(교차 검토 지적 1) — 폭을 저장한 열은 단추 여백만큼 넓어지지 않는다. 라벨이 자기 칸에서
			 * 자르지 않으면 유형 아이콘(단추 뒤 35–49px)이 40px 칸 밖으로 나가 둘째 열 머리 아이콘과 붙는다. 라벨에서 자르면 라벨 여백만으로
			 * 43px 라 3px 가 여전히 넘치고 칸 안에 아이콘 조각(5px)이 남는다 — 라벨 내용 상자에서 자른다.
			 */
			await t.load();
			await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(small)}, props: ['file.name', 'note.status'], stored: { columnSize: { 'file.name': 40 } } })`);
			const narrow = await t.evaluate(headCollapseFacts(HEAD_TABLE));
			await t.shot('narrow-first-40');
			t.check('(전제) 첫 열이 저장 폭 40px 이고 유형 아이콘이 칸 끝을 넘는 자리다', narrow.firstWidth === 40 && narrow.iconRight > narrow.firstRight, JSON.stringify({ width: narrow.firstWidth, iconRight: narrow.iconRight, firstRight: narrow.firstRight }));
			/*
			 * 단추 오른쪽 끝부터 옆 열 머리 아이콘 앞까지를 픽셀로 본다 — 자르지 않으면 첫 열 유형 아이콘의 잉크가 칸 끝(조각)이나 옆 열
			 * 머리(넘침)에 찍힌다. 칸 경계선은 밝은 회색이라 어두운 화소로 세지 않는다.
			 */
			const strip = { x: narrow.btn.r + 2, y: narrow.btn.t, width: narrow.firstRight + 6 - (narrow.btn.r + 2), height: narrow.btn.b - narrow.btn.t };
			const ink = await darkPixels(t, strip);
			t.check('좁힌 첫 열 — 단추 뒤부터 옆 열 머리 앞까지 아이콘 잉크가 없다(넘침도 칸 안 조각도 없다)', ink === 0, JSON.stringify({ strip, ink }));
			// 같은 자리를 넓은 첫 열에서 재면 그 열 유형 아이콘의 잉크가 잡힌다 — 띠가 잉크를 볼 수 있는 자리라는 대조다.
			await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(small)}, props: ['file.name', 'note.status'], stored: { columnSize: { 'file.name': 120 } } })`);
			const wide = await t.evaluate(headCollapseFacts(HEAD_TABLE));
			const wideInk = await darkPixels(t, { x: wide.btn.r + 2, y: wide.btn.t, width: strip.width, height: strip.height });
			t.check('(대조) 넓은 첫 열(120px)에서는 같은 자리에 유형 아이콘 잉크가 있고 이름이 다 보인다', wideInk > 0 && wide.nameClipped === 0, JSON.stringify({ wideInk, clipped: wide.nameClipped }));
		},
	},
	{
		name: 'hidden-redraw-widths',
		title: '[표 공용] 안 보이는 탭에서 다시 그려도 내용 맞춤 열 폭이 40px 로 굳지 않는다, 보이면 다시 잰다(표·타임라인)',
		async run(t) {
			/*
			 * 코어는 안 보이는 탭을 `display: none` 으로 감춘다. 그 상태로 다시 그리면 상자가 없어 내용 폭을 0 으로 읽고 열이 하한(40px)으로
			 * 굳었다(72·125 → 40·40px — 타임라인 담당이 찾은 표 공용 결함, main 에도 있었다). 숨은 동안은 마지막으로 잰 폭을 쓰고, 보이면 다시 잰다.
			 * 폭을 저장한 열은 원래 안 걸린다 — 여기서는 저장하지 않은 열만 본다.
			 */
			const widthsOf = (heads, cells) => `(() => {
				const shown = (sel) => Array.from(document.querySelectorAll(sel)).filter((el) => el.getClientRects().length > 0);
				const heads = shown(${JSON.stringify(heads)});
				const rows = shown('.bases-plus-row:not(.is-linked)');
				return {
					heads: heads.map((el) => Math.round(el.getBoundingClientRect().width)),
					flex: Array.from(document.querySelectorAll(${JSON.stringify(heads)})).map((el) => el.style.flex),
					aligned: rows.every((row) => {
						const cells = Array.from(row.querySelectorAll(${JSON.stringify(cells)})).filter((el) => el.getClientRects().length > 0);
						return cells.every((cell, i) => !heads[i] || Math.round(cell.getBoundingClientRect().left) === Math.round(heads[i].getBoundingClientRect().left));
					}),
					rows: rows.length,
				};
			})()`;
			const hide = (on) => t.evaluate(`(() => { document.querySelector('.harness-leaf').style.display = ${on ? "'none'" : "''"}; return true; })()`);
			const more = { 진행중: ['A', 'B', 'D'], 완료: ['C', 'Eleventh long name'] };
			for (const [label, viewId, heads, cells, stored] of [
				['표', 'bases-plus-table', '.bases-plus-thead > .bases-plus-th', ':scope > .bases-plus-cell', {}],
				['타임라인', 'bases-plus-timeline', '.bases-plus-tl-corner-cols > .bases-plus-th', '.bases-plus-tl-label > .bases-plus-cell', { startDate: 'note.due' }],
			]) {
				await t.load();
				await t.evaluate(`__mount(${JSON.stringify(viewId)}, { groups: ${JSON.stringify(TABLE_GROUPS)}, props: ['file.name', 'note.status', 'note.due'], stored: ${JSON.stringify(stored)} })`);
				const before = await t.evaluate(widthsOf(heads, cells));
				t.check(`${label} — (전제) 보이는 그리기의 내용 맞춤 폭이 하한(40px)보다 넓다`, before.heads[0] > 40 && before.heads[1] > 40, JSON.stringify(before));

				/*
				 * 재는 횟수를 센다(교차 재검토 2 — 검토자 탐침 r3-hidden 꼴). 숨은 동안 0번, 보일 때 1번, 그 뒤 창 폭 바꾸기·세로 스크롤 0번이어야
				 * 한다 — 미룬 표식 없이 크기 감시가 늘 재면 창을 끌 때마다 강제 리플로우가 두 번씩 돈다(성2). 폭 값만 보면 늘 재도 초록이다.
				 */
				await t.evaluate(`(() => { const v = __view; window.__measureCount = 0; const original = v.measureColumns.bind(v); v.measureColumns = (...args) => { window.__measureCount++; return original(...args); }; return true; })()`);

				// 숨긴 채 다시 그린다 — 행이 늘어 풀에 새 행이 붙는 갱신이다(새 행도 머리와 같은 폭을 받아야 한다).
				await hide(true);
				await t.evaluate(`__update({ groups: ${JSON.stringify(more)}, props: ['file.name', 'note.status', 'note.due'] })`);
				const hidden = await t.evaluate(widthsOf(heads, cells));
				t.check(`${label} — 숨은 동안 재지 않는다(0번)`, await t.evaluate('window.__measureCount') === 0, String(await t.evaluate('window.__measureCount')));
				t.check(`${label} — 숨은 동안 그린 열 폭이 40px 로 굳지 않는다(마지막으로 잰 폭)`, hidden.flex[0] === `0 0 ${before.heads[0]}px` && hidden.flex[1] === `0 0 ${before.heads[1]}px`, JSON.stringify({ before: before.heads, hidden: hidden.flex }));

				await hide(false);
				await t.sleep(150);
				const after = await t.evaluate(widthsOf(heads, cells));
				t.check(`${label} — 보이면 다시 잰다(늘어난 긴 이름까지 첫 열이 넓어진다)`, after.heads[0] > before.heads[0], JSON.stringify({ before: before.heads, after: after.heads }));
				t.check(`${label} — 보인 뒤 새 행까지 열 경계가 머리와 같다`, after.aligned && after.rows === 5, JSON.stringify(after));
				const shownCount = await t.evaluate('window.__measureCount');
				t.check(`${label} — 보이면 한 번만 잰다`, shownCount === 1, String(shownCount));

				// 창 폭을 바꾸고 세로로 굴린다 — 크기 감시는 불리지만 미룬 것이 없으니 다시 재지 않는다.
				await t.send('Emulation.setDeviceMetricsOverride', { width: 700, height: 600, deviceScaleFactor: 1, mobile: false });
				await t.sleep(150);
				await t.evaluate(`(() => { document.getElementById('host').scrollTop = 60; return true; })()`);
				await t.sleep(100);
				await t.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
				await t.sleep(150);
				const laterCount = await t.evaluate('window.__measureCount');
				t.check(`${label} — 그 뒤 창 폭 바꾸기·세로 스크롤로는 다시 재지 않는다`, laterCount === shownCount, `${shownCount} → ${laterCount}`);
			}

			// 처음부터 숨은 채 그린 표 — 잰 폭이 없다. 칸을 건드리지 않고 두었다가 보이면 잰다(보이는 그리기와 같은 폭).
			await t.load();
			await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(TABLE_GROUPS)}, props: ['file.name', 'note.status', 'note.due'] })`);
			const visible = await t.evaluate(widthsOf('.bases-plus-thead > .bases-plus-th', ':scope > .bases-plus-cell'));
			await t.load();
			await hide(true);
			await t.evaluate(`__mount('bases-plus-table', { groups: ${JSON.stringify(TABLE_GROUPS)}, props: ['file.name', 'note.status', 'note.due'] })`);
			await hide(false);
			await t.sleep(150);
			const shownLater = await t.evaluate(widthsOf('.bases-plus-thead > .bases-plus-th', ':scope > .bases-plus-cell'));
			t.check('처음부터 숨은 채 그린 표 — 보이면 보이는 그리기와 같은 폭으로 잰다', JSON.stringify(shownLater.heads) === JSON.stringify(visible.heads) && shownLater.aligned, JSON.stringify({ visible: visible.heads, shownLater: shownLater.heads }));
		},
	},
	{
		name: 'calendar-narrow-head',
		title: '[1.2 3차] 달력 — 320px 칸에서 한국어 머리(태스크 버튼까지)가 넘치지 않는다, 넓으면 간격이 그대로다',
		async run(t) {
			/*
			 * 2차 확인 "목록에 없는 발견" 첫 줄 — 지난 미완료 버튼이 더해진 뒤 320px 한국어에서 머리가 5px 넘쳤다. 머리 폭이 좁을 때만
			 * 컨트롤 사이와 버튼 안 여백을 줄인다(컨테이너 쿼리). 머리는 높이가 고정이라 넘치면 감기지 않고 옆으로 삐져나간다.
			 */
			const facts = `(() => {
				const head = document.querySelector('.bases-plus-cal-head');
				const tools = document.querySelector('.bases-plus-cal-tools');
				const overdue = document.querySelector('.bases-plus-cal-overdue');
				const items = Array.from(tools.children).filter((el) => el.getClientRects().length > 0);
				const mid = (el) => { const r = el.getBoundingClientRect(); return Math.round(r.top + r.height / 2); };
				const hr = head.getBoundingClientRect();
				const or = overdue.getBoundingClientRect();
				const host = document.getElementById('host');
				return {
					headWidth: Math.round(hr.width), headOverflow: head.scrollWidth - head.clientWidth, hostOverflow: host.scrollWidth - host.clientWidth,
					overdueShown: overdue.getClientRects().length > 0, overdueInside: Math.round(or.right) <= Math.round(hr.right),
					oneRow: new Set(items.map(mid)).size === 1, gap: getComputedStyle(tools).columnGap,
					todayPadding: getComputedStyle(document.querySelector('.bases-plus-cal-today')).paddingLeft,
				};
			})()`;
			await t.load();
			await t.evaluate(`(() => { window.__modules.obsidian.setLanguage('ko'); document.querySelector('.harness-leaf').style.width = '320px'; return true; })()`);
			await t.evaluate(`__mount('bases-plus-calendar', { groups: { 진행중: ['A', 'B'] }, props: ['file.name'], stored: { startDate: 'note.due', showTasks: 'both' } })`);
			await t.sleep(60);
			const narrow = await t.evaluate(facts);
			await t.shot('narrow-ko');
			t.check('(전제) 한국어 화면이고 태스크 버튼이 섰다', narrow.overdueShown, JSON.stringify(narrow));
			t.check('320px — 머리가 넘치지 않는다', narrow.headOverflow === 0 && narrow.hostOverflow === 0, JSON.stringify(narrow));
			t.check('320px — 태스크 버튼이 머리 안에서 끝난다', narrow.overdueInside, JSON.stringify(narrow));
			t.check('320px — 컨트롤이 한 줄이다', narrow.oneRow, JSON.stringify(narrow));
			t.check('320px — 간격과 버튼 안 여백만 줄었다', narrow.gap === '2px' && narrow.todayPadding === '4px', JSON.stringify(narrow));

			// 넓은 칸 — 지금 모습 그대로다(쿼리가 걸리지 않는다).
			await t.evaluate(`(() => { document.querySelector('.harness-leaf').style.width = ''; return true; })()`);
			await t.sleep(60);
			const wide = await t.evaluate(facts);
			t.check('넓으면 간격과 여백이 그대로다', wide.gap === '4px' && wide.todayPadding === '6px' && wide.headOverflow === 0, JSON.stringify(wide));
			await t.evaluate(`window.__modules.obsidian.setLanguage('en')`);
		},
	},
];

module.exports = { scenarios };
