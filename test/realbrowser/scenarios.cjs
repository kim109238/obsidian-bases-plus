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
];

module.exports = { scenarios };
