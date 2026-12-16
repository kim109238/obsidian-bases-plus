'use strict';
/*
 * 노드 검사 — 빌드한 번들(main.js)을 스텁(obsidian-stub.cjs) 위에 올려 돌린다. `npm test` 가 빌드 뒤 부른다.
 * 임시 검사를 꽂을 때 — `main()` 은 모듈 중간(`main().catch` 줄)에서 불려 첫 await 전까지 동기로 돈다. 그 사이 그 줄 아래쪽 const 를
 * 만지면 TDZ 로 터진다 — 임시 검사는 한 틱 기다린 뒤(`await null`) 돈다.
 */

const Module = require('module');
const stub = require('./obsidian-stub.cjs');

const BUNDLE = require('path').join(__dirname, '..', 'main.js');

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
	if (request === 'obsidian') return stub;
	return originalLoad.call(this, request, parent, isMain);
};

const { FakeEl, Modal, Menu, WorkspaceLeaf, MarkdownView, Notice, Platform, Setting, TFile, BasesView, BasesQueryResult } = stub;

// attachFileMenu 가 전역 document 를 본다 — 노드에는 없으므로 최소 스텁을 깔아 둔다.
function makeDoc() {
	const doc = {
		listeners: [],
		addEventListener(type, cb) { this.listeners.push({ type, cb }); },
		removeEventListener(type, cb) { this.listeners = this.listeners.filter((l) => !(l.type === type && l.cb === cb)); },
		rightClick(target) { this.listeners.filter((l) => l.type === 'contextmenu').forEach((l) => l.cb({ type: 'contextmenu', target })); },
	};
	return doc;
}
global.document = makeDoc();
// 타이머는 팝아웃 창까지 살도록 `window.setTimeout` 으로 부른다(공식 lint `prefer-window-timers`) —
// 실물에는 늘 있는 전역이라 노드에도 같은 자리를 세운다. 없으면 그 경로가 하네스에서만 터진다.
global.window = {
	setTimeout, clearTimeout, setInterval, clearInterval,
	// 실물 `window.document` — 메인 창 문서를 이것으로 읽는 자리가 있다(attachFileMenu). `resetStubs()` 가 문서를 갈아 끼워도 따라간다.
	get document() { return global.document; },
};

/** `.bases-view[data-view-type=...]` 안을 우클릭한 것처럼 보이는 대상. */
function targetInBasesView(viewType) {
	const viewEl = { getAttribute: (k) => (k === 'data-view-type' ? viewType : null) };
	return { closest: (sel) => (sel === '.bases-view' ? viewEl : null) };
}
const targetOutside = { closest: () => null };

let pass = 0;
const failures = [];
function check(name, condition, detail) {
	if (condition) { pass++; console.log(`  ok   ${name}`); }
	else { failures.push(name); console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`); }
}

/**
 * 뷰 옵션 목록을 칸 차례대로 편다 — 묶음(`type: 'group'`)은 그 안 칸을 차례대로 낸다(1.2 요구 29). 코어도 묶음의 `items` 를
 * 같은 렌더러로 돌리고 칸의 키로 읽고 쓴다(설치본 1.15.1 app.js 오프셋 2201251). 칸 하나를 키로 찾는 검사는 이것을 거친다.
 */
function flatOptions(list) {
	return list.flatMap((option) => (option && option.type === 'group' ? flatOptions(option.items || []) : [option]));
}

/**
 * 열 칸이 실제로 받는 폭 규칙 — 인라인 `flex`, 비었으면 채움 표식(`is-fill-width`)이 주는 `1 1 auto`(styles.css), 둘 다 없으면 ''.
 * 채움 열은 고정 값이라 인라인이 아니라 클래스로 받는다(공식 lint `no-static-styles-assignment`). 클래스가 실제로 그 값을
 * 주는지는 실브라우저 `lint-style-classes` 가 계산된 값으로 본다.
 */
/** styles.css 원문 — CSS 규칙이 있는지 소스로 본다(하네스는 CSS 를 적용하지 않는다). */
function readStyles() {
	return require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
}

function columnFlexOf(el) {
	return el.style.flex || (el.hasClass('is-fill-width') ? '1 1 auto' : '');
}

function makeApp(configValue, vaultConfig, propertyTypes) {
	const opened = { tabs: [], popouts: [] };
	const handlers = {};
	/** 파일별 프론트매터 — 인라인 편집이 실제로 무엇을 쓰는지 본다. */
	const frontmatter = {};
	const types = propertyTypes || {};
	const app = {
		renderContext: {},
		/**
		 * 비공개 표면이지만 실물이 늘 있는 객체다. 계약도 실물과 같게 둔다 — 이름을 소문자로 낮춰 찾고
		 * **못 찾으면 null 이 아니라 `{ widget: 'text' }`** 를 돌려준다(1.13.4 app.js `getPropertyInfo`).
		 */
		metadataTypeManager: {
			getPropertyInfo: (key) => ({
				name: key,
				widget: types[String(key).toLowerCase()] || 'text',
				occurrences: 0,
			}),
		},
		/**
		 * 연관 파일이 쓰는 표면 — 전부 d.ts 공개다. 볼트는 테스트가 `vault.files` 에 채워 넣고,
		 * 링크 캐시는 `metadataCache.caches[경로]` 에 넣는다. `resolvedLinks` 는 백링크 역인덱스의 원본이다.
		 */
		metadataCache: {
			caches: {},
			resolvedLinks: {},
			getFileCache(file) { return this.caches[file?.path] || null; },
			getFirstLinkpathDest(linkpath, sourcePath) {
				const files = app.vault.files;
				return (
					files[linkpath] ||
					files[linkpath + '.md'] ||
					files['notes/' + linkpath + '.md'] ||
					null
				);
			},
			fileToLinktext(file) { return file.basename; },
			on(name, cb) { (handlers[name] = handlers[name] || []).push(cb); return { name, cb }; },
			offref() {},
			trigger(name, ...args) { (handlers[name] || []).forEach((cb) => cb(...args)); },
		},
		vault: {
			files: {},
			/** 노트 본문 — 달력 태스크가 이 자리를 읽는다. 테스트가 경로별로 채워 넣는다. */
			contents: {},
			/** 실제로 읽은 파일 경로. **몇 번 읽었는지**가 성능 판정의 근거다(성1). */
			reads: [],
			/** 읽은 키를 남긴다 — 비공개 지점이 **없어졌다**는 것은 "안 부른다"로만 증명된다(0828 모달 개정). */
			configReads: [],
			getConfig(key) {
				this.configReads.push(key);
				if (key === 'propertiesInDocument') return configValue;
				return (vaultConfig || {})[key];
			},
			getFileByPath(path) { return this.files[path] || null; },
			/** 볼트의 마크다운 노트 전부(d.ts 공개) — 표 알약 칸의 볼트 값 후보가 이것을 훑는다(1.2 요구 8). */
			getMarkdownFiles() { return Object.values(this.files).filter((file) => file.extension === 'md'); },
			/** 파일이든 폴더든 그 경로의 것을 준다(d.ts 공개) — 이름이 비었는지 볼 때 쓴다. */
			getAbstractFileByPath(path) { return this.files[path] || this.folders[path] || null; },
			/**
			 * 파일을 만든다(d.ts 공개). 실물처럼 **내용을 그대로 담고 `create` 이벤트를 쏜다** —
			 * 이벤트를 안 쏘면 새 파일을 기다리는 감시가 하네스에서만 안 도는 가지를 탄다.
			 */
			async create(path, data) {
				if (this.files[path]) throw new Error('File already exists.');

				const at = path.lastIndexOf('/');
				const parent = at === -1 ? '' : path.slice(0, at);
				if (parent !== '' && !this.folders[parent]) throw new Error(`ENOENT: ${parent}`);

				const name = path.slice(at + 1);
				const file = Object.assign(new stub.TFile(), {
					path,
					name,
					basename: name.replace(/\.[^.]*$/, ''),
					extension: name.slice(name.lastIndexOf('.') + 1),
				});
				this.files[path] = file;
				this.contents[path] = data;
				this.trigger('create', file);

				return file;
			},
			/** 폴더는 파일과 다른 자리에 산다(d.ts 공개 `getFolderByPath`·`createFolder`). */
			folders: {},
			getFolderByPath(path) { return this.folders[path] || null; },
			/**
			 * 실물은 이미 있으면 던진다 — 1.13.7 "Folder already exists.". 부르는 쪽이 먼저 확인해야 한다.
			 * **빈 이름·`/` 는 볼트 최상위라 늘 있다** — 실물은 경로를 정규화한 뒤(빈 이름 → `/`) 있는지 보고 던진다
			 * (1.15.0 app.js 오프셋 1285369). 받아 주면 최상위 폴더 경로 `/` 를 잘못 다룬 코드가 하네스만 통과한다(공통-6).
			 */
			async createFolder(path) {
				if (String(path).replace(/^\/+|\/+$/g, '') === '') throw new Error('Folder already exists.');
				if (this.folders[path]) throw new Error('Folder already exists.');
				this.folders[path] = new stub.TFolder(path);
				this.trigger('create', this.folders[path]);
				return this.folders[path];
			},
			/** d.ts 공개(`@since 0.9.7`). 실물처럼 Promise 를 돌려준다 — 동기로 두면 2단 구조가 안 드러난다. */
			async cachedRead(file) {
				this.reads.push(file.path);
				return this.contents[file.path] || '';
			},
			on(name, cb) { (handlers[name] = handlers[name] || []).push(cb); return { name, cb }; },
			/**
			 * **실제로 뗀다.** 아무것도 안 하는 offref 는 "감시를 먼저 풀어 버리는" 결함을 통째로 가린다 —
			 * 해제된 뒤 온 이벤트까지 하네스에서만 처리돼 초록이 됐다(공통-5 케이스 3).
			 */
			offref(ref) {
				if (!ref || !handlers[ref.name]) return;
				handlers[ref.name] = handlers[ref.name].filter((cb) => cb !== ref.cb);
			},
			trigger(name, ...args) { (handlers[name] || []).slice().forEach((cb) => cb(...args)); },
		},
		fileManager: {
			async processFrontMatter(file, fn) {
				const current = frontmatter[file.path] || (frontmatter[file.path] = {});
				fn(current);
			},
			/**
			 * **없는 폴더로는 못 옮긴다.** 실물은 어댑터가 ENOENT 로 던지는 자리라, 관대하게 두면
			 * "폴더 틀이 가리킨 자리가 아직 없는" 경우가 하네스에서만 성공한다(공통-5 케이스 6).
			 */
			async renameFile(file, path) {
				const at = path.lastIndexOf('/');
				const parent = at === -1 ? '' : path.slice(0, at);
				if (parent !== '' && !app.vault.folders[parent]) throw new Error(`ENOENT: ${parent}`);
				/*
				 * **이미 있는 자리로는 못 옮긴다.** 실물 어댑터는 그때 던진다(1.15.0 app.js 오프셋 521994 rename —
				 * "Destination file already exists!", 대소문자를 가리지 않는 파일 시스템이면 대소문자만 다른 이름도).
				 * 관대하게 두면 그룹 `+` 로 만든 "무제 1" 이 같은 이름이 있는 폴더로 못 가던 결함이 하네스를 통과한다.
				 */
				const clash = Object.keys(app.vault.files).find((key) => key.toLowerCase() === path.toLowerCase() && app.vault.files[key] !== file);
				if (clash) throw new Error('Destination file already exists!');

				opened.renamed = { file, path };
				if (app.vault.files[file.path] === file) delete app.vault.files[file.path];
				app.vault.files[path] = file;
				file.path = path;
			},
			/**
			 * 새 파일 자리(d.ts 공개 `getNewFileParent(sourcePath, newFilePath?)`). 실물은 늘 폴더를 주고,
			 * **볼트 최상위 폴더의 경로는 `/` 다**(app.js 오프셋 1278616 `isRoot(){return this.path==="/"}`).
			 * 두 번째 인자의 확장자로 규칙이 갈린다 — 캔버스는 캔버스 플러그인의 자리 설정을 탄다. 무엇을 물었는지 남긴다.
			 */
			newFileParent: null,
			parentRequests: [],
			getNewFileParent(sourcePath, newFilePath) {
				this.parentRequests.push({ sourcePath, newFilePath });
				return this.newFileParent || new stub.TFolder('/');
			},
		},
		workspace: {
			/**
			 * 실물은 접근자다(app.js 오프셋 2861716). 두 성질이 이 기능의 전부라 그대로 흉내 낸다.
			 *   get — 우리가 심은 값이 없으면 **활성 탭의 편집기**로 떨어진다. 그래서 null 로 되돌리면 배경 탭이 되살아난다
			 *   set — `MarkdownView` 인스턴스면 조용히 버린다. 우리가 어댑터를 따로 두는 이유가 이 한 줄이다
			 * 평범한 속성으로 두면 "되돌리기를 빠뜨려 배경 탭 커맨드가 죽는" 사고를 검사가 못 잡는다.
			 */
			_activeEditor: null,
			/** 활성 탭의 편집기 자리 — 테스트가 심어 두고 되돌리기가 여기로 돌아오는지 본다. */
			backgroundEditor: null,
			get activeEditor() { return this._activeEditor ?? this.backgroundEditor; },
			set activeEditor(value) { if (!(value instanceof MarkdownView)) this._activeEditor = value; },
			on(name, cb) { (handlers[name] = handlers[name] || []).push(cb); return { name, cb }; },
			/** 실물 `Workspace` 는 `Events` 를 상속해 늘 갖고 있다 — 없는 것으로 두면 unload 가 스텁에서만 터진다. */
			offref(ref) {
				if (!ref || !handlers[ref.name]) return;
				handlers[ref.name] = handlers[ref.name].filter((cb) => cb !== ref.cb);
			},
			trigger(name, ...args) { (handlers[name] || []).forEach((cb) => cb(...args)); },
			getLeaf(kind) { return { kind, openFile: async (file, state) => { opened.tabs.push({ kind, file, state }); } }; },
			/** 활성 파일(d.ts 공개). 테스트가 심는다 — 표가 탭으로 열려 있으면 그 `.base` 파일이다. */
			activeFile: null,
			getActiveFile() { return this.activeFile; },
			openPopoutLeaf() { return { openFile: async (file) => { opened.popouts.push(file); } }; },
			/** 속성 설정 화면으로 보내는 경로 — 전부 공개 API 다(getRightLeaf·setViewState·revealLeaf). */
			getRightLeaf(split) {
				if (opened.noRightLeaf) return null;
				opened.rightLeaf = { split, setViewState: async (state) => { opened.viewState = state; } };
				return opened.rightLeaf;
			},
			async revealLeaf(leaf) { opened.revealed = leaf; },
		},
	};
	return { app, opened, handlers, frontmatter };
}

function makeFile(name) {
	const file = new TFile();
	file.basename = name;
	file.name = name + '.md';
	file.path = 'notes/' + name + '.md';
	file.extension = 'md';
	return file;
}

/**
 * 값 스텁 — 실물 `Value` 처럼 renderTo 로 마크업을 남기고, 생성자의 static `type` 이 값 타입이 된다
 * (셀의 data-value-type 이 이 값을 읽는다).
 */
class StubValue {
	constructor(render) { this.render = render; }
	renderTo(el, ctx) { this.render(el, ctx); }
}
class StringValue extends StubValue {}
StringValue.type = 'String';
class NumberValue extends StubValue {}
NumberValue.type = 'Number';
class FileValue extends StubValue {}
FileValue.type = 'File';

class NullValueStub extends StubValue {}
NullValueStub.type = 'Null';
class DateValueStub extends StubValue {}
DateValueStub.type = 'Date';
class ListValueStub extends StubValue {}
ListValueStub.type = 'List';
class LinkValueStub extends StubValue {}
LinkValueStub.type = 'Link';
class BooleanValueStub extends StubValue {}
BooleanValueStub.type = 'Boolean';

// 실물 Value 는 전부 toString() 을 갖는다 — 편집기가 화면 글자가 아니라 값에서 현재 값을 읽으므로 스텁도 같아야 한다.
const textValue = (text) => Object.assign(new StringValue((el) => el.setText(text)), { toString: () => text });
/** 빈 값 — 실물 NullValue 는 toString() 이 문자열 "null" 이고 renderTo 가 아무것도 안 그린다. */
const nullValue = () => Object.assign(new NullValueStub(() => {}), { toString: () => 'null' });
/** 실물 DateValue 처럼 비활성 입력으로 그린다 — 화면 텍스트가 비어 값 읽기 경로가 드러난다. */
const dateValue = (iso) =>
	Object.assign(
		new DateValueStub((el) => el.createEl('input', { attr: { type: 'date', value: iso, disabled: true } })),
		{ toString: () => iso }
	);
/** 실물 ListValue 는 항목을 하나씩 내주고(`length()`·`get()` — 둘 다 d.ts 공개) toString() 은 ", " 로 잇는다. */
const listValue = (items) =>
	Object.assign(new ListValueStub((el) => el.setText(items.join(', '))), {
		toString: () => items.join(', '),
		length: () => items.length,
		get: (index) => items[index],
	});
/**
 * 코어가 `note.tags` 에 주는 값 그대로다(1.15.0 app.js `fromFrontMatter` → `jg` 태그 목록 → 항목마다 `tu` 태그 값).
 * **항목마다 `#` 이 붙는다** — `Uce`: `o.charAt(0)==="#"?o:"#"+o`. 원문이 `검토` 여도 값은 `#검토` 다.
 * `listValue` 로 태그를 흉내 내면 이 `#` 이 없어, 원문에 없는 `#` 을 그리고 저장하던 결함(발견 1)이 하네스를 통과한다.
 * 태그 값의 static type 은 따로 없어 문자열(`te`)의 것을 물려받는다 — 목록 자체는 `List` 다.
 */
const tagListValue = (raws) => {
	const tags = raws.map((raw) => (String(raw).charAt(0) === '#' ? String(raw) : `#${raw}`));

	return Object.assign(new ListValueStub((el) => tags.forEach((tag) => el.createEl('a', { cls: 'tag', text: tag }))), {
		toString: () => tags.join(', '),
		length: () => tags.length,
		get: (index) => ({ toString: () => tags[index] }),
	});
};
/**
 * 프론트매터 원문을 메타데이터 캐시에 심는다 — 실물에서 `BasesEntry` 의 값과 코어 표의 위젯이 둘 다 이 자리를 읽는다
 * (app.js 오프셋 2093868 `getFileCache(e)?.frontmatter`). 하네스의 쓰기 자리(`frontmatter[경로]`)와 **같은 객체**로 두어
 * 저장한 뒤 다시 읽으면 저장된 원문이 보이게 한다(실물도 쓰고 나면 캐시가 그 값으로 바뀐다).
 */
const seedFrontmatter = (app, frontmatter, entry, fields) => {
	const front = (frontmatter[entry.file.path] = Object.assign({}, fields));
	app.metadataCache.caches[entry.file.path] = { frontmatter: front };
	return front;
};
/**
 * base 노트를 볼트에도 둔다 — 실물에서 base 결과는 볼트 노트의 일부다. 태그 칸 후보는 볼트 태그만 보므로(1.2 재검토 R1)
 * 이게 없으면 그 base 노트가 쓴 태그가 하네스에서만 후보에서 빠진다.
 */
const putInVault = (app, ...entries) => entries.forEach((entry) => { app.vault.files[entry.file.path] = entry.file; });

/**
 * 실물 마우스 클릭(한 번 또는 더블클릭) — 크로미움이 내는 순서 그대로다(chrome-headless-shell 149 CDP 실측):
 *   pointerdown → mousedown → pointerup → mouseup → click(detail 1) → (더블클릭이면 같은 순서 한 번 더 → dblclick)
 * 스텁 `dispatch` 는 그 요소의 리스너만 부르므로 **조상까지 전파하는 `bubble`** 로 쏜다. 실물 규칙 둘을 지킨다.
 * - pointerdown 을 preventDefault 하면 mousedown·mouseup(호환 마우스 이벤트)이 안 나간다
 * - 포인터를 누가 캡처했으면 pointerup 은 그 요소로 가고, click·dblclick 은 누른 요소와 그 요소의 **공통 조상**으로
 *   간다 — 실측에서 루트가 캡처하자 click·dblclick 이 모두 루트로 갔고 알약의 dblclick 은 한 번도 안 불렸다(표-4)
 * `pillEl.dispatch('dblclick')` 로 바로 쏘는 검사는 이 둘을 건너뛰어, 실물에서 안 되던 더블클릭을 초록으로 통과시켰다.
 */
function realClicks(target, pointerId, count) {
	// 누를 것이 없으면 아무 일도 없다 — 검사가 여기서 죽지 않고 "입력이 안 떴다" 로 빨개지게 한다.
	if (!target) return;
	const at = { pointerId, clientX: 0, clientY: 0 };

	let clickAt = target;
	for (let detail = 1; detail <= count; detail++) {
		const down = target.bubble('pointerdown', Object.assign({ detail }, at));
		if (!down.defaultPrevented) target.bubble('mousedown', Object.assign({ buttons: 1, detail }, at));

		const upAt = capturerOf(target, pointerId) || target;
		upAt.bubble('pointerup', Object.assign({ detail }, at));
		if (!down.defaultPrevented) upAt.bubble('mouseup', Object.assign({ detail }, at));

		clickAt = commonAncestor(target, upAt);
		clickAt.bubble('click', Object.assign({ detail }, at));
	}
	if (count === 2) clickAt.bubble('dblclick', Object.assign({ detail: 2 }, at));
}

const realDoubleClick = (target, pointerId) => realClicks(target, pointerId, 2);

/**
 * 실물 순서의 포인터 끌기 — pointerdown → mousedown → (문턱 전) pointermove → … → pointerup → mouseup → click.
 * 캡처가 잡히기 전의 이동은 누른 요소에서, 잡힌 뒤의 이동·놓기는 캡처한 요소에서 쏜다(실물과 같은 대상).
 * `xs` 는 이동마다의 clientX 다. click 은 누른 요소와 뗀 요소의 공통 조상으로 간다.
 */
function realPointerDrag(target, pointerId, xs) {
	if (!target) return;
	const at = (x) => ({ pointerId, clientX: x, clientY: 10 });

	const down = target.bubble('pointerdown', at(xs[0]));
	if (!down.defaultPrevented) target.bubble('mousedown', Object.assign({ buttons: 1 }, at(xs[0])));
	for (const x of xs.slice(1)) (capturerOf(target, pointerId) || target).bubble('pointermove', at(x));

	const last = xs[xs.length - 1];
	const upAt = capturerOf(target, pointerId) || target;
	upAt.bubble('pointerup', at(last));
	if (!down.defaultPrevented) upAt.bubble('mouseup', at(last));
	commonAncestor(target, upAt).bubble('click', at(last));
}

/** 그 포인터를 쥔 요소 — 누른 요소가 속한 트리 전체에서 찾는다. */
function capturerOf(el, pointerId) {
	let top = el;
	while (top.parent) top = top.parent;
	const find = (node) => (node.captured === pointerId ? node : node.children.reduce((hit, child) => hit || find(child), null));
	return find(top);
}

function commonAncestor(a, b) {
	const chain = [];
	for (let at = b; at; at = at.parent) chain.push(at);
	for (let at = a; at; at = at.parent) if (chain.indexOf(at) !== -1) return at;
	return a;
}

/** 항목을 못 세는 목록 — `toString()` 을 쉼표로 나누는 대비 경로를 태운다. */
const opaqueListValue = (text) =>
	Object.assign(new ListValueStub((el) => el.setText(text)), { toString: () => text });
/** 링크는 화면에 별칭이 보이고 저장 원문은 `[[...]]` 다. */
const linkValue = (raw, display) =>
	Object.assign(new LinkValueStub((el) => el.createSpan({ cls: 'internal-link', text: display })), {
		toString: () => raw,
	});
const numberValue = (n) => Object.assign(new NumberValue((el) => el.setText(String(n))), { toString: () => String(n) });
/** 실물 BooleanValue 는 체크박스 입력으로 그려진다 — 화면 텍스트가 비어 값 읽기 경로가 드러난다. */
const boolValue = (on) =>
	Object.assign(
		new BooleanValueStub((el) => el.createEl('input', { attr: { type: 'checkbox', checked: on, disabled: true } })),
		{ toString: () => String(on) }
	);
/** 네이티브 file.file 렌더와 같은 산출물 — 파일 링크 스팬. */
const fileValue = (name) => new FileValue((el) => el.createSpan({ cls: 'internal-link', text: name }));

function makeEntry(name, values) {
	const map = values || {};
	return {
		file: makeFile(name),
		getValue: (prop) => (Object.prototype.hasOwnProperty.call(map, prop) ? map[prop] : null),
	};
}

function makeEntryWithValue(name) {
	return makeEntry(name, { 'file.file': fileValue(name) });
}

function resetStubs() {
	Modal.instances.length = 0;
	Menu.instances.length = 0;
	stub.AbstractInputSuggest.instances.length = 0;
	stub.resetScopes();
	WorkspaceLeaf.instances.length = 0;
	Notice.messages.length = 0;
	Setting.built.length = 0;
	BasesView.created.length = 0;
	WorkspaceLeaf.constructorThrows = false;
	WorkspaceLeaf.openFileThrows = false;
	Platform.isDesktopApp = true;
	stub.resetPointers();
	global.document = makeDoc();
	// 화면 언어는 구획마다 영어로 되돌린다 — 한 구획의 한국어가 다음 구획의 문구 단언을 깨뜨리지 않게.
	stub.setLanguage('en');
}

/**
 * 값 고르기(카드의 값 알약·목록 속성 줄)의 제안 창 — 1.2 팀 결정 3 으로 코어 메뉴 자리에 **새 값 칸 + 이 base 의 값 목록**이
 * 섰다. 메뉴 시절 단언을 그대로 읽게 메뉴 모양(`items[].title·checked·click()`)으로 돌려준다. 열린 것이 없으면 null.
 */
function valuePicker() {
	const list = stub.AbstractInputSuggest.instances;
	const suggest = list[list.length - 1];
	if (!suggest || !suggest.textInputEl || !suggest.textInputEl.hasClass('bases-plus-value-input')) return null;
	const inputEl = suggest.textInputEl;

	return {
		suggest,
		inputEl,
		// 입력칸이 화면에 붙어 있는 동안이 "열려 있다" 다.
		get shown() { return !!inputEl.parent; },
		get items() {
			return suggest.getSuggestions(inputEl.value).map((choice) => ({
				title: choice.kind === 'keep' ? null : choice.value,
				kind: choice.kind,
				isNew: choice.isNew,
				checked: choice.kind !== 'keep' && (suggest.input ? suggest.input.checked.indexOf(choice.value) !== -1 : choice.value === suggest.current),
				click: () => suggest.selectSuggestion(choice),
			}));
		},
		/** 글자를 친다 — 실물처럼 input 이벤트를 내 제안 창이 다시 거른다. */
		type(text) { inputEl.value = text; inputEl.dispatch('input'); },
		/** 키를 누른다 — **코어 키맵 순서로**: 열린 제안 창의 스코프가 먼저 받고, 가져가면 칸에는 오지 않는다. */
		key(key, extra) { return stub.pressKey(inputEl, Object.assign({ key }, extra || {})); },
		/** 지금 강조된 줄(Enter 가 고를 줄) — 제안 창이 닫혀 있으면 null. */
		get highlighted() { return suggest.isOpen ? (suggest.suggestions.values[suggest.suggestions.selectedItem] || null) : null; },
	};
}

/** 표시 속성을 안 넘기면 파일 이름 한 열 — 네이티브 getOrder() 기본값과 같다. */
const DEFAULT_PROPS = ['file.name'];

async function mount(app, entries, viewConfig, settings, properties) {
	const exported = require(BUNDLE);
	const PluginClass = exported.default || exported;
	const plugin = new PluginClass(app, { id: 'bases-plus' });
	if (settings) plugin.loadData = async () => settings;
	await plugin.onload();

	const registration = plugin.basesViews[0].registration;
	const containerEl = new FakeEl('div', 'bases-view');
	containerEl.addClass('is-loading');
	const config = makeConfig(viewConfig);

	// 실물 순서 그대로다(app.js 오프셋 2500709·2502560): 팩토리에는 컨트롤러만 넘어가고 config 는 그 **뒤에** 붙는다.
	// 그다음 갱신마다 allProperties·data 를 세우고 onDataUpdated 를 부른다. 순서를 바꾸면 T27 같은 결함을 놓친다.
	const view = registration.factory({ app }, containerEl);
	view.config = config;
	view.allProperties = properties || DEFAULT_PROPS;
	view.data = new BasesQueryResult(entries, properties || DEFAULT_PROPS);
	view.onDataUpdated();
	return { plugin, view, containerEl, registration, config };
}

/**
 * `.base` 뷰 설정 — 실물처럼 값을 실제로 담아 둔다(열 폭·접힘·순서 저장 검증에 쓴다). null 저장은 삭제다.
 *
 * `overrides.stored` 로 초기값을 심으면 **읽기와 쓰기가 같은 자리를 본다** — 접힘·수동 순서처럼
 * 우리가 쓴 값을 곧바로 다시 읽는 기능은 이 방식이라야 실물과 같은 경로를 탄다.
 * (`overrides.get` 을 직접 넘기면 그 자리만 갈아 끼우므로 읽기 전용 시나리오에만 쓴다.)
 */
function makeConfig(overrides) {
	const stored = Object.assign({}, (overrides || {}).stored);
	const config = {
		get: (key) => stored[key],
		set: (key, value) => { if (value === null) delete stored[key]; else stored[key] = value; },
		// 실물은 base 에서 바꾼 이름을 돌려준다 — 여기선 접두사만 뗀다.
		getDisplayName: (prop) => prop.slice(prop.indexOf('.') + 1),
		/** 실물처럼 문자열일 때만 속성 id 로 돌려주고 아니면 null 이다(타임라인 날짜·색 옵션이 이 경로다). */
		getAsPropertyId: (key) => (typeof stored[key] === 'string' && stored[key] !== '' ? stored[key] : null),
	};
	return Object.assign(config, overrides || {}, { stored });
}

const wait = () => new Promise((resolve) => setImmediate(resolve));
/**
 * 감췄는가 — **실물 기준**이다. 옵시디언 `hide()` 는 `style.display = 'none'` 만 세우고 `el.hidden` 은 건드리지
 * 않는다(1.15.0 enhance.js · 스텁도 그대로 따른다). 그래서 검사는 `.hidden` 이 아니라 이 값을 본다 —
 * `.hidden` 을 보면 실물에서 늘 거짓인 값을 재는 셈이다. 요소가 없으면 예전 `.hidden` 처럼 그대로 터진다.
 */
const isHidden = (el) => el.style.display === 'none';
const rowEl = (containerEl, i) => containerEl.findAll('bases-plus-row')[i || 0];
const cellEls = (rowEl) => rowEl.findAll('bases-plus-cell').filter((el) => !isHidden(el));
const headerEls = (containerEl) => containerEl.findAll('bases-plus-th').filter((el) => !isHidden(el));
const resizerEl = (containerEl, i) => headerEls(containerEl)[i || 0].find('bases-plus-th-resizer');
/** 코어가 그린 파일 링크 위를 눌렀을 때의 이벤트 대상. `closest` 로 링크 안인지 판별한다. */
const linkTarget = { closest: (sel) => (sel.indexOf('internal-link') !== -1 ? {} : null) };
const plainTarget = { closest: () => null };
/** 이름 열 링크 클릭 — 이 뷰의 열기 진입점(네이티브 표와 같은 자리). */
const clickName = (containerEl, i, evt) =>
	cellEls(rowEl(containerEl, i || 0))[0].dispatch('click', Object.assign({ target: linkTarget }, evt || {}));
const valueEl = (rowEl, i) => cellEls(rowEl)[i].children[0];
/** 값 요소는 평문일 수도(setText) 마크업일 수도(renderTo) 있다 — 둘 다 훑는다. */
const textOf = (el) => el.text || el.children.map(textOf).join('');
const cellText = (rowEl, i) => textOf(valueEl(rowEl, i));
/** 헤더 문구는 라벨 안의 이름 조각이 갖는다 — 라벨에는 유형 아이콘도 함께 들어 있다. */
const headerTexts = (containerEl) =>
	headerEls(containerEl).map((el) => el.find('bases-plus-th-name').text);
const headerIcons = (containerEl) =>
	headerEls(containerEl).map((el) => el.find('bases-plus-th-icon').iconName);
/** 목록 편집기의 알약 문구. */
const pillTexts = (cellEl) =>
	cellEl.findAll('multi-select-pill').map((el) => el.find('multi-select-pill-content').text);

/** 뷰 푸터 — 넘길 것이 없으면 요소 자체가 붙어 있지 않다(빈 30px 띠를 남기지 않는다). */
const footerOf = (containerEl) => containerEl.find('bases-plus-footer');
const pagerTextOf = (barEl) => (barEl ? barEl.find('bases-plus-pager-page').text : null);
const viewPagerText = (containerEl) => pagerTextOf(footerOf(containerEl));
/**
 * 페이저의 `‹`·`›`. 뷰 푸터를 넘기면 그 안의 페이저 줄에서 찾는다 — 1.2 요구 1 때는 같은 바닥줄 맨 왼쪽에 같은 모양의
 * 그룹 모두 접기 단추가 섰다(3차에 머리줄로 옮겼다). 그룹 푸터는 페이저 줄이 곧 그 줄이다.
 */
const pagerButtons = (barEl) => (barEl.find('bases-plus-footer-bar') || barEl).findAll('bases-plus-pager-button');
const visibleRowEls = (containerEl) => containerEl.findAll('bases-plus-row').filter((el) => !isHidden(el));
const headingEls = (containerEl) =>
	containerEl.findAll('bases-plus-group-heading').filter((el) => !isHidden(el));
const groupFooterEls = (containerEl) =>
	containerEl.findAll('bases-plus-group-footer').filter((el) => !isHidden(el));
/** 순서 손잡이는 절대 배치라 셀들 **뒤**에 있다 — 자리를 이 헬퍼로 확인한다. */
const handleOf = (el) => el.find('bases-plus-order-handle');
/**
 * 순서 드래그의 **이동·놓기·취소를 받는 요소**. 시작(pointerdown)만 손잡이가 받고 나머지는 뷰 루트다
 * (표-9 — 손잡이는 갱신마다 부모에 다시 붙어 실물 DOM 이 포인터 캡처를 암묵 해제한다).
 * 손잡이로 보내는 검사는 실물에서 이미 끊긴 경로를 흉내 내는 것이라 거짓 초록이 된다.
 */
const dragRootOf = (containerEl) => containerEl.find('bases-plus-view');
/** 레이아웃이 없는 하네스에 세로 좌표를 심는다 — 드래그가 드롭 자리를 이 값으로 잡는다. */
const layoutRows = (els, height) => {
	els.forEach((el, i) => {
		el.offsetTop = i * (height || 30);
		el.offsetHeight = height || 30;
	});
};

async function main() {
	console.log('\n[1] 플러그인 등록·렌더');
	resetStubs();
	{
		const { app } = makeApp('visible');
		const { plugin, view, containerEl, registration } = await mount(app, [makeEntry('Note A'), makeEntry('Note B')]);

		check('진입점이 default export 로 나온다', typeof (require(BUNDLE).default) === 'function');
		check('registerBasesView 가 bases-plus-table 로 불린다', plugin.basesViews[0].id === 'bases-plus-table');
		check('is-loading 이 onDataUpdated 에서 벗겨진다', !containerEl.hasClass('is-loading'));
		check('컨테이너 자식 노드가 0 이 아니다', containerEl.countNodes() > 0, 'nodes=' + containerEl.countNodes());
		check('행이 항목 수만큼 생긴다', containerEl.findAll('bases-plus-row').length === 2);

		const options = flatOptions(registration.options(makeConfig()));
		const dropdown = options.find((o) => o.key === 'openMode');
		check('뷰 옵션에 openMode 드롭다운이 있다', !!dropdown && dropdown.type === 'dropdown');
		check('openMode 기본값이 modal 이다', dropdown.default === 'modal');
		check('openMode 선택지가 3개다', Object.keys(dropdown.options).join(',') === 'modal,tab,window');
		check('pageSize 는 직접 입력칸이다 (슬라이더 아님)', options.find((o) => o.key === 'pageSize').type === 'text');

		// 행 제한은 **드롭다운 하나**다 — F3(전체 페이징)·F10(그룹 페이징) 배타가 UI 구조 자체가 되어
		// 잘못된 조합이 표현조차 안 된다(디자인 B1 · 확정 1).
		const rowLimit = options.find((o) => o.key === 'rowLimit');
		check('행 제한이 드롭다운 하나다', !!rowLimit && rowLimit.type === 'dropdown');
		check('행 제한 선택지가 4종이다', Object.keys(rowLimit.options).join(',') === 'all,pages,group-top,group-pages', Object.keys(rowLimit.options).join(','));
		check('선택지 문구가 명세 그대로다', Object.values(rowLimit.options).join('|') === 'Show all|Pages|Top rows per group|Pages per group', Object.values(rowLimit.options).join('|'));
		check('기본이 Show all 이다 (예전 켜짐에서 바뀐다)', rowLimit.default === 'all');
		check('예전 limitRows 토글은 옵션에서 빠졌다', options.find((o) => o.key === 'limitRows') === undefined);
		check('그룹 계열이 쓰는 숫자 칸이 따로 있다', options.find((o) => o.key === 'groupSize').type === 'text');

		const manual = options.find((o) => o.key === 'manualOrderEnabled');
		check('수동 순서 토글이 있고 기본이 꺼짐이다', !!manual && manual.type === 'toggle' && manual.default === false);
		// 공통-1 — 그룹 넣기 옵션이 표에도 실린다(그룹 이동·그룹 + 가 읽는다). 1.2 3차에 묶으며 열기 방식 바로 뒤로 올라왔다(G1).
		check('옵션 순서가 명세 G1 그대로다', options.map((o) => o.key).join(',') === 'openMode,groupValueProperty,rowLimit,pageSize,groupSize,manualOrderEnabled,groupOrderEnabled', options.map((o) => o.key).join(','));
		view.unload();
	}

	console.log('\n[2] 갱신 시 DOM·리스너 재사용');
	resetStubs();
	{
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A'), makeEntry('Note B')]);
		const firstRows = containerEl.findAll('bases-plus-row');
		const firstCells = cellEls(firstRows[0]);
		const before = firstRows[0].listeners.length;

		view.data = { data: [makeEntry('Note A2'), makeEntry('Note B2'), makeEntry('Note C2')], properties: DEFAULT_PROPS };
		view.onDataUpdated();
		const secondRows = containerEl.findAll('bases-plus-row');
		const after = secondRows[0].listeners.length;

		check('기존 행 요소를 재사용한다', secondRows[0] === firstRows[0] && secondRows[1] === firstRows[1]);
		check('기존 셀 요소를 재사용한다', cellEls(secondRows[0])[0] === firstCells[0]);
		check('늘어난 만큼만 행을 새로 만든다', secondRows.length === 3);
		check('갱신해도 리스너가 누적되지 않는다', after === before, `${before} -> ${after}`);
		check('값 셀만 다시 그린다', cellText(secondRows[0], 0) === 'Note A2');

		view.data = { data: [makeEntry('Note A3')], properties: DEFAULT_PROPS };
		view.onDataUpdated();
		check('남는 행은 감춘다', isHidden(containerEl.findAll('bases-plus-row')[1]) === true);
		view.unload();
	}

	console.log('\n[3] renderTo 경로');
	resetStubs();
	{
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntryWithValue('Linked')]);
		const valueEl = containerEl.find('bases-plus-value');
		check('값이 있으면 renderTo 산출물을 쓴다', valueEl.children.length === 1 && valueEl.children[0].hasClass('internal-link'));
		check('값 요소에 bases-rendered-value 를 붙인다', valueEl.hasClass('bases-rendered-value'));
		check('file.name 열은 파일 링크(file.file)로 그린다', containerEl.find('bases-plus-cell').attrs['data-property'] === 'file.name');
		view.unload();
	}

	console.log('\n[4] 뷰 옵션이 진입점을 지배한다 (D21)');
	resetStubs();
	{
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')]);
		clickName(containerEl);
		await wait();
		check('기본값이면 행 클릭 한 번에 모달이 뜬다', Modal.instances.length === 1 && Modal.instances[0].isOpen);
		Modal.instances[0].close();
		view.unload();
	}

	resetStubs();
	{
		const { app, opened } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')], { get: (k) => (k === 'openMode' ? 'tab' : undefined) });

		clickName(containerEl);
		await wait();
		check('openMode=tab 이면 모달 대신 탭을 연다', Modal.instances.length === 0 && opened.tabs.length === 1);
		view.unload();
	}

	resetStubs();
	{
		const { app, opened } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')], { get: (k) => (k === 'openMode' ? 'window' : undefined) });
		clickName(containerEl);
		await wait();
		check('openMode=window 면 팝아웃을 연다', opened.popouts.length === 1 && opened.tabs.length === 0);
		view.unload();
	}

	resetStubs();
	{
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')], { get: (k) => (k === 'openMode' ? 'garbage' : undefined) });
		clickName(containerEl);
		await wait();
		check('모르는 값이면 기본값(modal)으로 되돌린다', Modal.instances.length === 1);
		Modal.instances[0].close();
		view.unload();
	}

	console.log('\n[5] 모달 — 리프 임베드');
	resetStubs();
	{
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')]);
		clickName(containerEl);
		await wait();

		check('분리된 leaf 를 만든다', WorkspaceLeaf.instances.length === 1);
		check('그 leaf 로 파일을 연다', WorkspaceLeaf.instances[0].opened[0].state.active === false);
		check('모달이 열린다', Modal.instances.length === 1 && Modal.instances[0].isOpen);
		// 0828 개정 — 편집기 머리띠를 그대로 쓴다. 우리 머리띠는 **요소 자체가 없어야** 한다.
		check('우리 머리띠를 그리지 않는다', Modal.instances[0].contentEl.find('bases-plus-modal-header') === null);
		check('코어 제목 칸도 쓰지 않는다', Modal.instances[0].titleEl.text === '');
		check('제목이 없어도 접근성 이름은 남긴다', Modal.instances[0].modalEl.attrs['aria-label'] === 'Note A');
		check('모달에 bases-plus-note-modal 클래스가 붙는다', Modal.instances[0].modalEl.hasClass('bases-plus-note-modal'));
		check('편집기 컨테이너가 모달 안으로 옮겨진다', Modal.instances[0].contentEl.find('bases-plus-modal-leaf').children[0] === WorkspaceLeaf.instances[0].view.containerEl);
		check('편집기 머리띠가 모달 안에 따라 들어온다', Modal.instances[0].contentEl.find('view-header') !== null);
		check('고칠 수 있는 제목이 그 안에 있다', Modal.instances[0].contentEl.find('view-header-title').attrs.contenteditable === 'true');
		check('속성 안내는 visible 일 때 안 뜬다', Modal.instances[0].contentEl.find('bases-plus-modal-notice') === null);

		// 승격 버튼은 코어 액션 묶음 **안에** 선다 — 읽기 전환·더보기와 같은 줄이다.
		const actions = WorkspaceLeaf.instances[0].view.actionsEl;
		check('승격 버튼이 코어 액션 묶음 안에 선다', actions.children.length === 3, String(actions.children.length));
		check('탭·새 창이 코어 버튼보다 앞에 선다', actions.children.map((el) => el.attrs['aria-label']).join('|') === 'Open in new tab|Open in new window|', actions.children.map((el) => el.attrs['aria-label']).join('|'));
		check('아이콘은 코어 메뉴와 같은 것을 쓴다', actions.children.slice(0, 2).map((el) => el.iconName).join('|') === 'file-plus|picture-in-picture-2');
		check('툴팁도 전체 문구다', actions.children[0].tooltip === 'Open in new tab');

		Modal.instances[0].close();
		check('모달을 닫으면 leaf 를 뗀다', WorkspaceLeaf.instances[0].detached === true);
		// 참조 구현과 같은 순서 — 편집기가 **모달에 매달린 채로** 정리된다. 상자를 먼저 비우면
		// 그 컨테이너가 모달에서 끊긴 뒤에 뷰가 unload 되고, 팝업을 띄운 채 닫을 때 그 자리에서 터진다.
		check('상자를 비우기 전에 leaf 를 뗀다', WorkspaceLeaf.instances[0].detachedFromRoot === Modal.instances[0].containerEl);
		check('모달을 닫으면 내용을 비운다', Modal.instances[0].contentEl.children.length === 0);
		view.unload();
	}

	resetStubs();
	{
		const { app, opened } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')]);
		clickName(containerEl);
		await wait();
		WorkspaceLeaf.instances[0].view.actionsEl.children[0].dispatch('click');
		await wait();
		check('모달의 새 탭 버튼이 모달을 닫고 탭을 연다', Modal.instances[0].isOpen === false && opened.tabs.length === 1);
		view.unload();
	}

	console.log('\n[6] 모달 폴백');
	resetStubs();
	{
		WorkspaceLeaf.constructorThrows = true;
		const { app, opened } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')]);
		clickName(containerEl);
		await wait();

		check('생성자가 막히면 모달을 띄우지 않는다', Modal.instances.length === 0);
		check('새 탭으로 폴백한다', opened.tabs.length === 1 && opened.tabs[0].kind === 'tab');
		check('폴백을 사용자에게 알린다', Notice.messages.length === 1);
		view.unload();
	}

	resetStubs();
	{
		WorkspaceLeaf.openFileThrows = true;
		const { app, opened } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')]);
		clickName(containerEl);
		await wait();
		check('openFile 이 실패해도 폴백한다', Modal.instances.length === 0 && opened.tabs.length === 1);
		check('실패한 leaf 를 정리한다', WorkspaceLeaf.instances[0].detached === true);
		view.unload();
	}

	console.log('\n[7] 속성 편집 안내');
	for (const setting of ['hidden', 'source']) {
		resetStubs();
		const { app } = makeApp(setting);
		const { view, containerEl } = await mount(app, [makeEntry('Note A')]);
		clickName(containerEl);
		await wait();
		const notice = Modal.instances[0].contentEl.find('bases-plus-modal-notice');
		// 안내는 설정 값(hidden)이 아니라 **설정 화면에 뜨는 이름**(Hidden)을 말한다 — 한글에서는 숨김·원본이 된다.
		const shown = setting === 'hidden' ? 'Hidden' : 'Source';
		check(`propertiesInDocument=${setting} 이면 안내가 뜬다`, notice !== null && notice.text.indexOf(shown) !== -1, notice && notice.text);
		view.unload();
	}

	resetStubs();
	{
		const { app } = makeApp('visible');
		delete app.vault.getConfig;
		const { view, containerEl } = await mount(app, [makeEntry('Note A')]);
		clickName(containerEl);
		await wait();
		check('getConfig 이 없어도 모달은 열린다', Modal.instances.length === 1 && Modal.instances[0].isOpen);
		check('그때 안내는 생략된다', Modal.instances[0].contentEl.find('bases-plus-modal-notice') === null);
		view.unload();
	}

	console.log('\n[8] 우리 뷰 행 우클릭 — 1항목 (D21)');
	resetStubs();
	{
		const { app, opened } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')], { get: (k) => (k === 'openMode' ? 'tab' : undefined) });
		const row = containerEl.findAll('bases-plus-row')[0];

		row.dispatch('contextmenu');
		check('메뉴가 뜬다', Menu.instances.length === 1 && Menu.instances[0].shown);
		check('항목이 1개다', Menu.instances[0].items.length === 1);
		check('제목이 Open with Bases Plus 다', Menu.instances[0].items[0].title === 'Open with Bases Plus');
		check('open 섹션에 붙는다', Menu.instances[0].items[0].section === 'open');
		check('아이콘이 뷰 옵션 방식을 따른다', Menu.instances[0].items[0].icon === 'file-plus');

		Menu.instances[0].items[0].click();
		await wait();
		check('누르면 뷰 옵션 방식으로 연다', opened.tabs.length === 1);

		Menu.instances.length = 0;
		row.dispatch('contextmenu', { defaultPrevented: true });
		check('링크 위 우클릭(defaultPrevented)엔 메뉴를 겹치지 않는다', Menu.instances.length === 0);
		view.unload();
	}

	console.log('\n[9] 네이티브 뷰 우클릭 부착 (D21 · N1)');
	resetStubs();
	{
		const { app, opened } = makeApp('visible');
		const { view } = await mount(app, [makeEntry('Note A')]);
		const file = makeFile('Native');

		let menu = new Menu();
		app.workspace.trigger('file-menu', menu, file, 'bases-context-menu');
		check('내장 표 셀 우클릭에 1항목이 붙는다', menu.items.length === 1 && menu.items[0].title === 'Open with Bases Plus');
		check('아이콘이 설정 기본값(modal)을 따른다', menu.items[0].icon === 'maximize');

		menu = new Menu();
		app.workspace.trigger('file-menu', menu, file, 'link-context-menu');
		check('Bases 밖 링크 우클릭엔 붙지 않는다', menu.items.length === 0);

		global.document.rightClick(targetInBasesView('cards'));
		menu = new Menu();
		app.workspace.trigger('file-menu', menu, file, 'link-context-menu');
		check('내장 카드 뷰 안 링크엔 붙는다', menu.items.length === 1);

		global.document.rightClick(targetInBasesView('list'));
		menu = new Menu();
		app.workspace.trigger('file-menu', menu, file, 'link-context-menu');
		check('내장 목록 뷰 안 링크엔 붙는다', menu.items.length === 1);

		global.document.rightClick(targetInBasesView('bases-plus-table'));
		menu = new Menu();
		app.workspace.trigger('file-menu', menu, file, 'link-context-menu');
		check('우리 뷰 안에서는 붙지 않는다 (중복 방지)', menu.items.length === 0);

		global.document.rightClick(targetOutside);
		menu = new Menu();
		app.workspace.trigger('file-menu', menu, file, 'link-context-menu');
		check('.bases-view 밖이면 붙지 않는다', menu.items.length === 0);

		menu = new Menu();
		app.workspace.trigger('file-menu', menu, file, 'file-explorer-context-menu');
		check('파일탐색기 메뉴엔 붙지 않는다', menu.items.length === 0);

		menu = new Menu();
		app.workspace.trigger('file-menu', menu, { path: 'notes' }, 'bases-context-menu');
		check('TFile 이 아니면 붙지 않는다', menu.items.length === 0);

		menu = new Menu();
		app.workspace.trigger('files-menu', menu, [file, makeFile('B')], 'bases-context-menu');
		check('복수 선택(files-menu)엔 붙지 않는다', menu.items.length === 0);

		menu = new Menu();
		app.workspace.trigger('file-menu', menu, file, 'bases-context-menu');
		menu.items[0].click();
		await wait();
		check('누르면 설정 기본값(modal)으로 연다', Modal.instances.length === 1);
		Modal.instances[0].close();
		view.unload();
	}

	resetStubs();
	{
		const { app } = makeApp('visible');
		const { view } = await mount(app, [makeEntry('Note A')], null, { nativeMenuEnabled: false });
		const menu = new Menu();
		app.workspace.trigger('file-menu', menu, makeFile('Native'), 'bases-context-menu');
		check('설정 토글을 끄면 항목이 사라진다', menu.items.length === 0);
		view.unload();
	}

	resetStubs();
	{
		const { app, opened } = makeApp('visible');
		const { view } = await mount(app, [makeEntry('Note A')], null, { nativeOpenMode: 'window' });
		const menu = new Menu();
		app.workspace.trigger('file-menu', menu, makeFile('Native'), 'bases-context-menu');
		check('설정 방식이 아이콘에 반영된다', menu.items[0].icon === 'picture-in-picture-2');
		menu.items[0].click();
		await wait();
		check('설정 방식대로 새 창을 연다', opened.popouts.length === 1);
		view.unload();
	}

	resetStubs();
	{
		const { app } = makeApp('visible');
		const { plugin, view } = await mount(app, [makeEntry('Note A')]);
		const popoutDoc = makeDoc();
		app.workspace.trigger('window-open', {}, { document: popoutDoc });
		popoutDoc.rightClick(targetInBasesView('table'));

		const menu = new Menu();
		app.workspace.trigger('file-menu', menu, makeFile('Native'), 'link-context-menu');
		check('새 창(팝아웃)에서도 우클릭 대상을 추적한다', menu.items.length === 1);
		check('window-open 구독을 registerEvent 로 건다', plugin._registered.length > 0);
		view.unload();
	}

	console.log('\n[10] 모바일 — 새 창 없음');
	resetStubs();
	{
		Platform.isDesktopApp = false;
		const { app, opened } = makeApp('visible');
		const { view, containerEl, registration } = await mount(app, [makeEntry('Note A')], { get: (k) => (k === 'openMode' ? 'window' : undefined) });

		check('뷰 옵션 선택지에서 새 창을 뺀다', Object.keys(registration.options(makeConfig()).find((o) => o.key === 'openMode').options).join(',') === 'modal,tab');

		clickName(containerEl);
		await wait();
		check('저장된 window 값은 기본값(modal)으로 되돌린다', Modal.instances.length === 1);
		// 승격 버튼 하나 + 코어 읽기 전환 하나 = 둘. 새 창은 모바일에서 아예 안 만든다.
		check('모달 액션이 새 탭 1개만 남는다', WorkspaceLeaf.instances[0].view.actionsEl.children.map((el) => el.attrs['aria-label']).join('|') === 'Open in new tab|', WorkspaceLeaf.instances[0].view.actionsEl.children.map((el) => el.attrs['aria-label']).join('|'));
		check('팝아웃을 부르지 않는다', opened.popouts.length === 0);
		view.unload();
	}

	console.log('\n[11] 설정 탭 — 선언형 정의 (설정 검색에 오른다)');
	resetStubs();
	{
		/*
		 * 설정 탭은 1.13 의 선언형 API 다 — 코어가 정의 배열로 그리고 이름·설명을 설정 검색에 올린다.
		 * 손으로 그리던 `display()` 는 검색에 안 잡혀 제출 검사가 경고했다. 문구·키·기본값은 그때와 같다.
		 */
		const { app } = makeApp('visible');
		const { plugin } = await mount(app, [makeEntry('Note A')]);
		const tab = plugin.settingTabs[0];
		const defs = tab.settingItems;
		const kinds = defs.map((def) => (def.control ? def.control.type : 'info')).join(',');

		check('탭을 붙일 때 정의를 읽는다 (검색 색인)', Array.isArray(defs) && defs.length === 4, String(defs && defs.length));
		check('설정 넷이 토글·드롭다운·숫자·설명이다', kinds === 'toggle,dropdown,number,info', kinds);
		check('손으로 그리던 display() 를 두지 않는다 (있으면 코어가 정의 대신 그것을 따를 여지가 남는다)', !Object.prototype.hasOwnProperty.call(Object.getPrototypeOf(tab), 'display'));
		check('모든 줄이 검색용 이름·설명을 갖는다', defs.every((def) => typeof def.name === 'string' && def.name !== '' && typeof def.desc === 'string' && def.desc !== ''));
		check('저장 키가 data.json 키 그대로다', defs.filter((def) => def.control).map((def) => def.control.key).join(',') === 'nativeMenuEnabled,nativeOpenMode,defaultPageSize');
		check('기본값이 그대로다', defs.filter((def) => def.control).map((def) => def.control.defaultValue).join(',') === 'true,modal,50');
		check('드롭다운 선택지가 열기 방식 3종이다', Object.keys(defs[1].control.options).join(',') === 'modal,tab,window');
		check('기본 행 수는 1 단위·하한 1 의 숫자 칸이다', defs[2].control.min === 1 && defs[2].control.step === 1);
		check('현재 값은 코어 기본 경로로 읽힌다 (plugin.settings)', tab.getControlValue('nativeOpenMode') === 'modal' && tab.getControlValue('defaultPageSize') === 50);

		// 쓰기 — 정규화한 뒤 saveSettings() 를 거친다. 코어 기본 setControlValue 는 saveData 만 불러 열린 뷰에 안 알린다.
		let notified = 0;
		let saved = 0;
		const saveData = plugin.saveData.bind(plugin);
		plugin.saveData = async (data) => { saved++; return saveData(data); };
		plugin.settingsListeners.add(() => notified++);

		await tab.setControlValue('defaultPageSize', 7);
		check('숫자를 저장한다', plugin.settings.defaultPageSize === 7);
		check('저장하면 열린 뷰에 알린다 (saveSettings 경로)', notified === 1 && saved === 1, `알림 ${notified} · 저장 ${saved}`);
		await tab.setControlValue('defaultPageSize', 2.5);
		check('소수는 내려 저장한다 (뷰 옵션과 같은 정규화)', plugin.settings.defaultPageSize === 2, String(plugin.settings.defaultPageSize));
		await tab.setControlValue('defaultPageSize', 0);
		check('하한보다 작으면 기본값(50)으로 되돌린다', plugin.settings.defaultPageSize === 50, String(plugin.settings.defaultPageSize));
		await tab.setControlValue('nativeOpenMode', 'tab');
		check('열기 방식을 저장한다', plugin.settings.nativeOpenMode === 'tab');
		await tab.setControlValue('nativeOpenMode', 'nonsense');
		check('모르는 열기 방식은 기본값으로 되돌린다', plugin.settings.nativeOpenMode === 'modal', plugin.settings.nativeOpenMode);
		await tab.setControlValue('nativeMenuEnabled', false);
		check('토글을 저장한다', plugin.settings.nativeMenuEnabled === false);
		const before = notified;
		await tab.setControlValue('somethingElse', 1);
		check('모르는 키는 쓰지 않는다', !('somethingElse' in plugin.settings) && notified === before);
	}

	console.log('\n[12] 표 형태 — 열 헤더·속성 열 (네이티브 패리티)');
	resetStubs();
	{
		const props = ['file.name', 'note.status', 'note.priority'];
		const entries = [
			makeEntry('Note A', { 'file.file': fileValue('Note A'), 'note.status': textValue('진행중'), 'note.priority': numberValue(2) }),
			makeEntry('Note B', { 'file.file': fileValue('Note B'), 'note.status': textValue('대기') }),
		];
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, entries, null, null, props);

		check('열 헤더가 표시 속성 수만큼 생긴다', headerTexts(containerEl).length === 3);
		check('헤더 문구가 config.getDisplayName 이다', headerTexts(containerEl).join('|') === 'name|status|priority', headerTexts(containerEl).join('|'));
		check('헤더에 data-property 를 심는다', containerEl.findAll('bases-plus-th')[1].attrs['data-property'] === 'note.status');

		const first = rowEl(containerEl, 0);
		check('행이 열 수만큼 셀을 갖는다', cellEls(first).length === 3);
		check('셀 값이 속성 순서대로 들어간다', [cellText(first, 0), cellText(first, 1), cellText(first, 2)].join('|') === 'Note A|진행중|2');
		check('셀마다 data-property 를 심는다', cellEls(first)[2].attrs['data-property'] === 'note.priority');
		check('숫자 셀에 값 타입을 심는다 (우측 정렬용)', cellEls(first)[2].attrs['data-value-type'] === 'number');
		check('파일 이름 셀은 링크로 그린다', cellEls(first)[0].children[0].children[0].hasClass('internal-link'));

		const second = rowEl(containerEl, 1);
		check('값이 없는 셀은 비워 둔다', cellText(second, 2) === '' && valueEl(second, 2).children.length === 0);

		// 사용자가 속성 툴바에서 열을 지우면 열 수가 줄어든다.
		view.data = { data: entries, properties: ['file.name', 'note.status'] };
		view.onDataUpdated();
		check('열이 줄면 헤더도 줄어든다', headerTexts(containerEl).length === 2);
		check('열이 줄면 남는 셀은 감춘다', cellEls(rowEl(containerEl, 0)).length === 2);

		view.data = { data: entries, properties: props };
		view.onDataUpdated();
		check('열이 다시 늘면 감췄던 셀을 되살린다', cellEls(rowEl(containerEl, 0)).length === 3);
		view.unload();
	}

	resetStubs();
	{
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')], null, null, []);
		check('표시 속성이 비면 파일 이름 한 열로 떨어진다', headerTexts(containerEl).length === 1 && containerEl.find('bases-plus-th').attrs['data-property'] === 'file.name');
		view.unload();
	}

	console.log('\n[13] 이름 클릭 — 열기 진입점 (설계 정정 2 · 2026-08-02 밤)');
	resetStubs();
	{
		const props = ['file.name', 'note.status'];
		const entries = [
			makeEntry('Note A', { 'file.file': fileValue('Note A'), 'note.status': textValue('진행중') }),
			makeEntry('Note B', { 'file.file': fileValue('Note B'), 'note.status': textValue('대기') }),
		];
		const { app, opened } = makeApp('visible');
		const { view, containerEl } = await mount(app, entries, null, null, props);

		const evt = clickName(containerEl, 1);
		await wait();
		check('이름 링크를 누르면 그 행의 파일을 연다', Modal.instances.length === 1 && WorkspaceLeaf.instances[0].opened[0].file.basename === 'Note B');
		// 코어가 링크에 직접 건 리스너는 defaultPrevented 를 보지 않는다 — 전파를 끊지 않으면 한 번 클릭에 두 번 열린다.
		check('링크 리스너에 닿지 않게 전파를 끊는다', evt.propagationStopped === true && evt.defaultPrevented === true);
		Modal.instances[0].close();
		Modal.instances.length = 0;

		// 네이티브 표도 링크 밖(셀 여백)을 누르면 열지 않는다.
		const plain = cellEls(rowEl(containerEl, 0))[0].dispatch('click', { target: plainTarget });
		await wait();
		check('이름 셀이라도 링크 밖을 누르면 열지 않는다', Modal.instances.length === 0 && plain.propagationStopped === false);

		// 다른 열의 링크는 그 링크의 목적지로 가야 한다 — 우리가 가로채면 안 된다.
		cellEls(rowEl(containerEl, 0))[1].dispatch('click', { target: linkTarget });
		await wait();
		check('다른 열의 링크는 가로채지 않는다', Modal.instances.length === 0);

		const modified = clickName(containerEl, 0, { metaKey: true });
		await wait();
		check('수식어 클릭은 코어 링크 동작에 넘긴다', Modal.instances.length === 0 && opened.tabs.length === 0 && modified.propagationStopped === false);

		clickName(containerEl, 0, { button: 2 });
		await wait();
		check('보조 버튼 클릭은 열지 않는다', Modal.instances.length === 0);

		// 네이티브 표의 행도 포커스를 받지 않는다 — T25 의 행 tabindex·Enter 는 이 모델과 맞지 않아 걷어냈다.
		check('행에 tabindex 를 두지 않는다 (네이티브 패리티)', rowEl(containerEl, 0).attrs.tabindex === undefined);
		check('행 우측 액션 아이콘은 두지 않는다 (네이티브 표에 없다)', containerEl.findAll('bases-plus-row-actions').length === 0);
		view.unload();
	}

	resetStubs();
	{
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')], { get: (k) => (k === 'pageSize' ? 10 : undefined) });
		view.data = { data: Array.from({ length: 25 }, (_, i) => makeEntry('Note ' + i)), properties: DEFAULT_PROPS };
		view.onDataUpdated();

		check('페이지 크기까지만 그린다', visibleRowEls(containerEl).length === 10);
		// 예전의 "Showing 10 of 25 rows." 는 잘려서 못 보는 행이 있다는 **사과**였다. 페이징이 들어와
		// 잘린 행에 손이 닿으므로 사과할 일이 사라졌다 — 그 자리에 페이저가 선다(A1).
		check('잘리면 넘길 페이저가 선다', viewPagerText(containerEl) === '1 / 3', String(viewPagerText(containerEl)));
		check('사과하던 상태 줄은 없어졌다', containerEl.find('bases-plus-status') === null);

		view.data = { data: [makeEntry('Note A')], properties: DEFAULT_PROPS };
		view.onDataUpdated();
		check('안 잘렸으면 푸터 요소 자체가 없다 (빈 띠를 남기지 않는다)', footerOf(containerEl) === null);
		view.unload();
	}

	console.log('\n[14] 열 폭 조절 — 드래그·저장');
	resetStubs();
	{
		const props = ['file.name', 'note.status', 'note.priority'];
		const entries = [makeEntry('Note A'), makeEntry('Note B')];
		const { app } = makeApp('visible');
		const { view, containerEl, config } = await mount(app, entries, null, null, props);

		const headers = headerEls(containerEl);
		check('열마다 폭 조절 손잡이가 있다', headers.every((el) => el.find('bases-plus-th-resizer') !== null));
		// 8차 4번 — 폭을 안 정한 열은 유동 배분이 아니라 **내용 맞춤**이다(`1 0 Npx`: 남는 자리는 나눠 갖고 내용 아래로는 안 줄어든다).
		// 하네스에는 레이아웃이 없어 잰 값이 0 이라 하한 40px 으로 떨어진다.
		// 1.1(표-6)부터 비마지막 열은 **내용에 맞춘 고정 폭**이고(C2) 마지막 열이 남는 자리를 채운다(C3).
		// 레이아웃이 없는 하네스에서는 잰 값이 0 이라 하한(40)으로 떨어진다.
		check('폭을 안 정한 열은 내용 맞춤 폭이 된다', headers[0].style.flex === '0 0 40px', headers[0].style.flex);
		check('마지막 열은 남는 자리를 채운다', columnFlexOf(headers[headers.length - 1]) === '1 1 auto', columnFlexOf(headers[headers.length - 1]));
		check('채움은 인라인이 아니라 표식이다(고정 값 — 공식 lint)', headers[headers.length - 1].style.flex === '' && headers[headers.length - 1].hasClass('is-fill-width'));

		// 레이아웃이 없는 하네스라 현재 폭을 직접 넣어 준다 — 실제로는 화면에 그려진 폭이다.
		headers.forEach((el, i) => { el.offsetWidth = [200, 100, 100][i]; });

		const handle = resizerEl(containerEl, 1);
		handle.dispatch('pointerdown', { pointerId: 7, clientX: 300 });
		check('끄는 동안 손잡이에 is-active 가 붙는다', handle.hasClass('is-active'));
		check('포인터를 캡처한다 (창 밖으로 나가도 이어지게)', handle.captured === 7);
		check('끄기 시작하면 모든 열 폭을 굳힌다', headers.map((el) => el.style.flex).join('|') === '0 0 200px|0 0 100px|0 0 100px', headers.map((el) => el.style.flex).join('|'));

		handle.dispatch('pointermove', { pointerId: 7, clientX: 340 });
		check('끈 만큼 그 열이 넓어진다', headers[1].style.flex === '0 0 140px', headers[1].style.flex);
		check('본문 셀도 같은 폭을 따라간다', cellEls(rowEl(containerEl, 0))[1].style.flex === '0 0 140px');
		check('끄는 중에는 옆 열이 움직이지 않는다', headers[0].style.flex === '0 0 200px' && headers[2].style.flex === '0 0 100px');
		check('끄는 중에는 아직 저장하지 않는다', config.stored.columnSize === undefined);

		handle.dispatch('pointermove', { pointerId: 7, clientX: 0 });
		check('최소 폭 아래로는 줄지 않는다', headers[1].style.flex === '0 0 40px', headers[1].style.flex);

		handle.dispatch('pointermove', { pointerId: 99, clientX: 500 });
		check('다른 포인터의 이동은 무시한다', headers[1].style.flex === '0 0 40px');

		handle.dispatch('pointermove', { pointerId: 7, clientX: 340 });
		handle.dispatch('pointerup', { pointerId: 7 });
		check('놓으면 is-active 를 뗀다', handle.hasClass('is-active') === false);
		check('놓으면 포인터 캡처를 푼다', handle.captured === null);
		check('놓을 때 네이티브와 같은 키에 저장한다', !!config.stored.columnSize && config.stored.columnSize['note.status'] === 140, JSON.stringify(config.stored.columnSize));
		check('저장 형태가 속성 id → 픽셀 수다', config.stored.columnSize['file.name'] === 200 && config.stored.columnSize['note.priority'] === 100);

		// 다시 그려도 저장된 폭이 남아야 한다.
		view.data = { data: entries, properties: props };
		view.onDataUpdated();
		check('다시 그려도 폭이 유지된다', headerEls(containerEl)[1].style.flex === '0 0 140px');
		view.unload();
	}

	resetStubs();
	{
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')], {
			get: (k) => (k === 'columnSize' ? { 'file.name': 260, 'note.bogus': 'wide', 'note.tiny': 5 } : undefined),
		}, null, ['file.name', 'note.tiny']);

		check('저장된 폭을 그대로 복원한다', headerEls(containerEl)[0].style.flex === '0 0 260px');
		// 버려진 열은 자동 폭으로 돌아간다 — 그 열이 마지막이라 남는 자리를 채우는 쪽이다(C3).
		check('숫자가 아니거나 최소 폭 미만인 값은 버린다', columnFlexOf(headerEls(containerEl)[1]) === '1 1 auto', columnFlexOf(headerEls(containerEl)[1]));
		view.unload();
	}

	console.log('\n[15] 열 헤더 우클릭 — 메뉴 없음');
	resetStubs();
	{
		// 폭 되돌리기 2항목은 **경계 더블클릭**이 대신한다(8차 4번) — 메뉴가 빌 바에는 메뉴 자체를 없앤다.
		const props = ['file.name', 'note.status'];
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')], null, null, props);

		headerEls(containerEl)[0].dispatch('contextmenu');
		check('헤더 우클릭에 메뉴가 뜨지 않는다', Menu.instances.length === 0, String(Menu.instances.length));

		resizerEl(containerEl, 0).dispatch('contextmenu');
		check('손잡이 우클릭에도 메뉴가 없다', Menu.instances.length === 0);

		// 행 우클릭(열기 메뉴)은 그대로 살아 있어야 한다 — 없앤 것은 헤더 쪽뿐이다.
		rowEl(containerEl).dispatch('contextmenu');
		check('행 우클릭 메뉴는 그대로다', Menu.instances.length === 1 && Menu.instances[0].items.length === 1, String(Menu.instances.length));
		view.unload();
	}

	console.log('\n[16] 페이지 크기 — 직접 입력·구버전 호환·Row limit 통합');
	const manyEntries = Array.from({ length: 25 }, (_, i) => makeEntry('Note ' + i));
	const visibleRows = (containerEl) => visibleRowEls(containerEl).length;

	for (const [label, stored, expected] of [
		['입력칸 값(문자열)이 그대로 먹는다', { rowLimit: 'pages', pageSize: '7' }, 7],
		['1 단위 값도 먹는다', { rowLimit: 'pages', pageSize: '13' }, 13],
		['구버전 슬라이더 값(숫자)도 그대로 먹는다', { rowLimit: 'pages', pageSize: 10 }, 10],
		['비어 있으면 기본값 50', { rowLimit: 'pages', pageSize: '' }, 25],
		['공백만 있어도 기본값', { rowLimit: 'pages', pageSize: '   ' }, 25],
		['숫자가 아니면 기본값', { rowLimit: 'pages', pageSize: 'abc' }, 25],
		['0 이나 음수는 기본값', { rowLimit: 'pages', pageSize: '0' }, 25],
		['소수는 내림한다', { rowLimit: 'pages', pageSize: '4.9' }, 4],
		['값이 없으면 기본값 50', { rowLimit: 'pages' }, 25],
	]) {
		resetStubs();
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, manyEntries, { get: (k) => stored[k] });
		check(label, visibleRows(containerEl) === expected, 'rows=' + visibleRows(containerEl));
		view.unload();
	}

	console.log('\n[16-0] Row limit — 기존 .base 읽기 호환 (디자인 B1 · 확정 1)');
	// 기본이 `Show all` 로 바뀌었으므로, 예전 뷰가 **조용히 제한을 잃지 않게** 세 갈래로 받는다.
	for (const [label, stored, expected] of [
		['새 키가 있으면 그 값이 이긴다', { rowLimit: 'all', limitRows: true, pageSize: '5' }, 25],
		['limitRows:false 는 Show all 로 읽는다', { limitRows: false, pageSize: '5' }, 25],
		['limitRows:true 는 Pages 로 읽는다 (명시적으로 켠 제한을 풀지 않는다)', { limitRows: true, pageSize: '5' }, 5],
		['limitRows 없이 pageSize 만 있어도 Pages 다', { pageSize: '6' }, 6],
		['아무것도 없으면 Show all — 아무것도 안 만진 뷰가 조용히 잘리지 않는다', {}, 25],
		['빈 pageSize 는 설정이 없는 것으로 본다', { pageSize: '  ' }, 25],
		['모르는 값이면 기본값으로 떨어진다', { rowLimit: 'bogus' }, 25],
	]) {
		resetStubs();
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, manyEntries, { get: (k) => stored[k] });
		check(label, visibleRows(containerEl) === expected, 'rows=' + visibleRows(containerEl));
		view.unload();
	}

	resetStubs();
	{
		// 입력칸은 문자열만 표시하므로(코어 제약) 예전 숫자 값은 칸이 비어 보인다 — 자리표시자가 실제 적용값을 말해야
		// 화면과 동작이 어긋나지 않는다.
		const { app } = makeApp('visible');
		const { registration, view } = await mount(app, [makeEntry('Note A')]);

		const legacy = flatOptions(registration.options(makeConfig({ get: (k) => (k === 'pageSize' ? 30 : undefined) })));
		check('구버전 숫자 값이 자리표시자로 보인다', legacy.find((o) => o.key === 'pageSize').placeholder === '30');

		const fresh = flatOptions(registration.options(makeConfig()));
		check('설정이 없으면 자리표시자가 기본값이다', fresh.find((o) => o.key === 'pageSize').placeholder === '50');

		// 숫자 칸은 자기 방식일 때만 보인다 — 안 쓰이는 칸을 남겨 두면 그 값이 먹는 줄로 읽힌다(G1).
		const showAll = flatOptions(registration.options(makeConfig()));
		check('Show all 이면 두 숫자 칸을 모두 감춘다', showAll.find((o) => o.key === 'pageSize').shouldHide() === true && showAll.find((o) => o.key === 'groupSize').shouldHide() === true);

		const pages = flatOptions(registration.options(makeConfig({ get: (k) => (k === 'rowLimit' ? 'pages' : undefined) })));
		check('Pages 면 Rows per page 만 보인다', pages.find((o) => o.key === 'pageSize').shouldHide() === false && pages.find((o) => o.key === 'groupSize').shouldHide() === true);

		for (const mode of ['group-top', 'group-pages']) {
			const grouped = flatOptions(registration.options(makeConfig({ get: (k) => (k === 'rowLimit' ? mode : undefined) })));
			check(`${mode} 면 Rows per group 만 보인다`, grouped.find((o) => o.key === 'groupSize').shouldHide() === false && grouped.find((o) => o.key === 'pageSize').shouldHide() === true);
		}

		const legacyOff = flatOptions(registration.options(makeConfig({ get: (k) => (k === 'limitRows' ? false : undefined) })));
		check('예전 뷰의 감추기 판정도 새 규칙을 탄다', legacyOff.find((o) => o.key === 'pageSize').shouldHide() === true);
		view.unload();
	}

	console.log('\n[16-1] 페이지 크기 — 설정 기본값 연동');
	resetStubs();
	{
		const many = Array.from({ length: 25 }, (_, i) => makeEntry('Note ' + i));
		const { app } = makeApp('visible');
		// 설정 기본값 8 · 뷰 옵션은 비워 둔다.
		const { plugin, view, containerEl, registration } = await mount(app, many, { get: (k) => (k === 'rowLimit' ? 'pages' : undefined) }, { defaultPageSize: 8 });

		check('뷰가 비어 있으면 설정 기본값을 쓴다', visibleRows(containerEl) === 8, 'rows=' + visibleRows(containerEl));
		check('자리표시자도 설정 기본값을 따른다', flatOptions(registration.options(makeConfig())).find((o) => o.key === 'pageSize').placeholder === '8');

		// 설정을 바꾸면 이미 열려 있는 뷰가 곧바로 따라와야 한다.
		plugin.settings.defaultPageSize = 3;
		await plugin.saveSettings();
		check('설정을 바꾸면 열려 있는 뷰가 즉시 다시 그린다', visibleRows(containerEl) === 3, 'rows=' + visibleRows(containerEl));
		check('페이저도 새 기본값으로 다시 센다', viewPagerText(containerEl) === '1 / 9', String(viewPagerText(containerEl)));
		// 떨어진 뷰의 뿌리를 붙들고 있다가, 설정을 바꿔도 그쪽이 다시 그려지지 않는지 본다(구독이 진짜 풀렸는지).
		const detachedRoot = containerEl.find('bases-plus-view');
		const rowsBefore = detachedRoot.findAll('bases-plus-row').filter((el) => !isHidden(el)).length;
		view.unload();

		plugin.settings.defaultPageSize = 9;
		await plugin.saveSettings();
		const rowsAfter = detachedRoot.findAll('bases-plus-row').filter((el) => !isHidden(el)).length;
		check('unload 하면 설정 알림 구독을 푼다', rowsAfter === rowsBefore, `${rowsBefore} -> ${rowsAfter}`);
		check('뷰 뿌리도 컨테이너에서 떨어진다', containerEl.find('bases-plus-view') === null);
	}

	resetStubs();
	{
		const many = Array.from({ length: 25 }, (_, i) => makeEntry('Note ' + i));
		const { app } = makeApp('visible');
		// 뷰에 값이 있으면 설정과 무관하게 그 값이 이긴다.
		const { plugin, view, containerEl } = await mount(app, many, { get: (k) => ({ rowLimit: 'pages', pageSize: '4' })[k] }, { defaultPageSize: 8 });

		check('뷰에 넣은 값이 설정보다 우선한다', visibleRows(containerEl) === 4);

		plugin.settings.defaultPageSize = 20;
		await plugin.saveSettings();
		check('설정을 바꿔도 뷰 명시값은 그대로다', visibleRows(containerEl) === 4);
		view.unload();
	}

	console.log('\n[17] 뷰 수명주기 — 실물 순서');
	resetStubs();
	{
		// 실앱은 팩토리를 부를 때 config 를 아직 안 붙인다(app.js 오프셋 2500709). 생성자가 config 를 만지면
		// 탭에서는 빈 화면, 임베드에서는 코드블록 오류 토스트가 된다 — 실기동 2차에서 실제로 그렇게 깨졌다.
		const { app } = makeApp('visible');
		const exported = require(BUNDLE);
		const PluginClass = exported.default || exported;
		const plugin = new PluginClass(app, { id: 'bases-plus' });
		await plugin.onload();

		const containerEl = new FakeEl('div', 'bases-view');
		let constructed = null;
		let threw = null;
		try {
			constructed = plugin.basesViews[0].registration.factory({ app }, containerEl);
		} catch (error) {
			threw = error;
		}
		check('config 없이 만들어도 생성자가 안 터진다', threw === null, threw && threw.message);
		check('생성만 해도 컨테이너에 뷰 뼈대가 선다', containerEl.find('bases-plus-view') !== null);

		// config 는 그다음에 붙고, 저장된 폭은 첫 갱신 때 읽혀야 한다.
		constructed.config = makeConfig({ get: (k) => (k === 'columnSize' ? { 'file.name': 210 } : undefined) });
		constructed.allProperties = DEFAULT_PROPS;
		constructed.data = { data: [makeEntry('Note A')], properties: DEFAULT_PROPS };
		constructed.onDataUpdated();
		check('저장된 폭은 첫 갱신 때 읽는다', headerEls(containerEl)[0].style.flex === '0 0 210px', headerEls(containerEl)[0].style.flex);
		check('첫 갱신에서 행이 그려진다', containerEl.findAll('bases-plus-row').length === 1);
		constructed.unload();
	}

	resetStubs();
	{
		// 렌더가 터져도 화면이 그냥 비면 원인을 못 찾는다 — 콘솔에 남기고 화면에도 한 줄 띄운다.
		const { app } = makeApp('visible');
		const errors = [];
		const originalError = console.error;
		console.error = (...args) => { errors.push(args[0]); };

		let view, containerEl;
		try {
			const mounted = await mount(app, [makeEntry('Note A')], {
				getDisplayName: () => { throw new Error('stub: getDisplayName failed'); },
			});
			view = mounted.view;
			containerEl = mounted.containerEl;
		} finally {
			console.error = originalError;
		}

		const errorEl = containerEl.find('bases-plus-error');
		check('렌더가 터져도 예외를 밖으로 던지지 않는다', view !== undefined);
		check('실패를 콘솔에 남긴다', errors.some((m) => String(m).indexOf('Bases Plus') === 0), errors.join('|'));
		check('실패를 화면에도 알린다', errorEl !== null && isHidden(errorEl) === false && errorEl.text.indexOf('console') !== -1);
		check('is-loading 은 실패해도 벗긴다', !containerEl.hasClass('is-loading'));
		view.unload();
	}

	console.log('\n[18] 모달 — 파일 종류·설정과 무관하게 한 형태 (0828 개정)');
	resetStubs();
	{
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')]);
		clickName(containerEl);
		await wait();

		// 제목은 이제 전부 편집기 머리띠가 그린다 — 우리는 어느 경우에도 제목을 넣지 않는다.
		check('우리 제목 요소가 없다', Modal.instances[0].contentEl.find('bases-plus-modal-title') === null);
		check('코어 제목 칸도 비어 있다', Modal.instances[0].titleEl.text === '');
		// 비공개 지점이 하나 없어졌다는 것은 "부르지 않는다"로만 증명된다.
		check('showInlineTitle 을 더는 읽지 않는다', app.vault.configReads.indexOf('showInlineTitle') === -1, app.vault.configReads.join('|'));
		Modal.instances[0].close();
		view.unload();
	}

	resetStubs();
	{
		// `.base` 도 같다 — 코어 머리띠가 그 파일 이름을 그리므로 우리가 따로 넣을 것이 없다.
		const { app } = makeApp('visible');
		const entry = makeEntry('Demo');
		entry.file.extension = 'base';
		entry.file.name = 'Demo.base';

		const { view, containerEl } = await mount(app, [entry]);
		clickName(containerEl);
		await wait();
		check('.base 도 우리 제목을 넣지 않는다', Modal.instances[0].contentEl.find('bases-plus-modal-title') === null);
		check('제목은 편집기 머리띠가 그린다', Modal.instances[0].contentEl.find('view-header-title').text === 'Demo');
		check('제목이 없어도 접근성 이름은 남긴다', Modal.instances[0].modalEl.attrs['aria-label'] === 'Demo');
		Modal.instances[0].close();
		view.unload();
	}

	resetStubs();
	{
		// 예전에는 이 설정으로 모양이 갈렸다. 이제는 설정을 보지 않으므로 갈릴 수 없다.
		const { app } = makeApp('visible', { showInlineTitle: false });
		const { view, containerEl } = await mount(app, [makeEntry('Note A')]);
		clickName(containerEl);
		await wait();
		check('인라인 제목을 꺼도 모양이 같다', Modal.instances[0].contentEl.find('bases-plus-modal-title') === null);
		Modal.instances[0].close();
		view.unload();
	}

	resetStubs();
	{
		// 통일 규칙의 핵심은 그대로 살아 있다 — 다만 이제는 **차이가 아예 없다**(제목 유무조차 갈리지 않는다).
		const shapeOf = async (file) => {
			resetStubs();
			const { app } = makeApp('visible');
			const entry = makeEntry('Note A');
			if (file) Object.assign(entry.file, file);
			const mounted = await mount(app, [entry]);
			clickName(mounted.containerEl);
			await wait();
			const contentEl = Modal.instances[0].contentEl;
			const shape = {
				children: contentEl.children.map((el) => Array.from(el.classes).join(' ')),
				leafIsFirst: contentEl.children[0] === contentEl.find('bases-plus-modal-leaf'),
				headerIsFirstInLeaf: contentEl.find('workspace-leaf-content').children[0] === contentEl.find('view-header'),
				actions: WorkspaceLeaf.instances[0].view.actionsEl.children.map((el) => el.attrs['aria-label']).join('|'),
			};
			Modal.instances[0].close();
			mounted.view.unload();
			return shape;
		};

		const markdown = await shapeOf(null);
		const base = await shapeOf({ extension: 'base', name: 'Demo.base' });

		check('본문은 편집기 하나뿐이다', markdown.children.join('|') === 'bases-plus-modal-leaf', markdown.children.join('|'));
		check('편집기가 본문 맨 앞에 온다', markdown.leafIsFirst && base.leafIsFirst);
		// 닫기 X 가 절대 배치라 첫 줄과 높이를 맞춘다 — 첫 줄이 머리띠가 아니면 X 가 글자 위에 앉는다.
		check('머리띠가 편집기의 첫 줄이다', markdown.headerIsFirstInLeaf && base.headerIsFirstInLeaf);
		check('두 경우의 형태가 완전히 같다', base.children.join('|') === markdown.children.join('|'), base.children.join('|'));
		check('승격 버튼도 두 경우가 같다', base.actions === markdown.actions, base.actions);
	}

	console.log('\n[19] 그룹 분할');
	resetStubs();
	{
		const props = ['file.name', 'note.status'];
		const a = makeEntry('A', { 'note.status': textValue('진행중') });
		const b = makeEntry('B', { 'note.status': textValue('진행중') });
		const c = makeEntry('C', { 'note.status': textValue('완료') });
		const d = makeEntry('D');
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [a, b, c, d], null, null, props);

		check('그룹이 없으면 헤딩을 그리지 않는다', containerEl.findAll('bases-plus-group-heading').length === 0);

		view.data = {
			data: [a, b, c, d],
			properties: props,
			groupedData: [
				{ key: textValue('진행중'), hasKey: () => true, entries: [a, b] },
				{ key: textValue('완료'), hasKey: () => true, entries: [c] },
				{ key: textValue(''), hasKey: () => false, entries: [d] },
			],
		};
		view.onDataUpdated();

		const headings = headingEls(containerEl);
		const headingValue = (el) => el.find('bases-plus-group-value').textContent;
		check('그룹 수만큼 헤딩이 생긴다', headings.length === 3, 'headings=' + headings.length);
		check('헤딩에 그룹 값이 그려진다', headings.slice(0, 2).map(headingValue).join('|') === '진행중|완료');
		// 네이티브 문구는 `labelGroupKeyNone` = `None` 이다. 우리가 쓰던 `No value` 는 네이티브에 없는 말이었다.
		check('값이 없는 묶음은 네이티브와 같은 None 이다', headingValue(headings[2]) === 'None', headingValue(headings[2]));
		// 첫 그룹만 표시가 다르다(위 선 제거). 재사용 풀 때문에 :first-child 로는 못 잡는다.
		check('첫 그룹에만 is-first-group 이 붙는다', headings[0].hasClass('is-first-group') && !headings[1].hasClass('is-first-group'));
		check('그룹 기준을 못 읽으면 속성명 자리를 감춘다', isHidden(headings[0].find('bases-plus-group-property')) === true);
		check('행은 그대로 4개다', containerEl.findAll('bases-plus-row').filter((el) => !isHidden(el)).length === 4);

		// 헤딩과 행이 그룹 순서대로 섞여 있어야 한다.
		const layoutOf = (containerEl) => containerEl.find('bases-plus-rows').children
			.filter((el) => !isHidden(el) && !el.hasClass('bases-plus-drop-indicator'))
			.map((el) =>
				el.hasClass('bases-plus-group-heading')
					? 'H:' + el.find('bases-plus-group-value').textContent
					: el.hasClass('bases-plus-group-footer')
						? 'F'
						: 'R:' + textOf(el.children[0].children[0])
			);
		check('헤딩 뒤에 그 그룹의 행이 온다', layoutOf(containerEl).join(' ') === 'H:진행중 R:A R:B H:완료 R:C H:None R:D', layoutOf(containerEl).join(' '));
		check('그룹 개수를 헤딩에 늘 표시한다', headings.map((el) => el.find('bases-plus-group-count').text).join('|') === '2|1|1', headings.map((el) => el.find('bases-plus-group-count').text).join('|'));

		// 페이징이 걸리면 네이티브처럼 "정렬된 전체에서 앞 N개"만 남고, 그 행이 속한 그룹만 남는다.
		view.data = {
			data: [a, b, c, d],
			properties: props,
			groupedData: [
				{ key: textValue('진행중'), hasKey: () => true, entries: [a, b] },
				{ key: textValue('완료'), hasKey: () => true, entries: [c] },
			],
		};
		view.config.stored.pageSize = '2';
		view.onDataUpdated();
		check('페이징이 걸리면 남은 행이 있는 그룹만 그린다', layoutOf(containerEl).join(' ') === 'H:진행중 R:A R:B', layoutOf(containerEl).join(' '));
		// 전체 4행을 2씩 끊는다 — 그룹으로 나누기 **전에** 자르는 네이티브 순서를 페이저 수가 증언한다(B4).
		check('페이지 수는 전체 기준으로 센다', viewPagerText(containerEl) === '1 / 2', String(viewPagerText(containerEl)));

		view.config.stored.pageSize = '';
		view.data = { data: [a, b, c, d], properties: props };
		view.onDataUpdated();
		check('그룹이 사라지면 헤딩을 감춘다', headingEls(containerEl).length === 0);
		view.unload();
	}

	resetStubs();
	{
		// 그룹 기준 속성명을 네이티브처럼 값 앞에 붙인다(비공개 필드 읽기 1지점).
		const props = ['file.name', 'note.status'];
		const a = makeEntry('A', { 'note.status': textValue('진행중') });
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [a], null, null, props);

		view.config.groupBy = { property: 'note.status', direction: 'ASC' };
		view.data = {
			data: [a],
			properties: props,
			groupedData: [{ key: textValue('진행중'), hasKey: () => true, entries: [a] }],
		};
		view.onDataUpdated();

		const heading = containerEl.find('bases-plus-group-heading');
		check('그룹 기준 속성명을 값 앞에 붙인다', heading.find('bases-plus-group-property').text === 'status', heading.find('bases-plus-group-property').text);
		check('속성명 자리가 보인다', isHidden(heading.find('bases-plus-group-property')) === false);
		// 자식이 늘었다(접기 화살표·개수·손잡이) — 자리는 인덱스로 확인한다.
		const partAt = (cls) => heading.children.findIndex((el) => el.hasClass(cls));
		check('속성명이 값보다 앞에 온다', partAt('bases-plus-group-property') < partAt('bases-plus-group-value'));
		check('접기 화살표가 맨 앞이다', partAt('bases-plus-group-toggle') === 0);
		check('개수는 값 뒤에 온다', partAt('bases-plus-group-count') > partAt('bases-plus-group-value'));
		// 손잡이는 절대 배치라 어디 둬도 같은 자리에 그려진다 — 행과 같은 순서(맨 뒤)로 통일한다(C2 함정).
		check('손잡이는 맨 뒤다 (행과 같은 순서)', partAt('bases-plus-order-handle') === heading.children.length - 1);

		// 옵시디언이 groupBy 를 바꾸거나 없애면 속성명만 사라지고 값은 그대로여야 한다.
		delete view.config.groupBy;
		view.onDataUpdated();
		check('그룹 기준을 못 읽어도 값은 그대로 그린다', isHidden(heading.find('bases-plus-group-property')) === true && heading.find('bases-plus-group-value').textContent === '진행중');
		view.unload();
	}

	console.log('\n[20] 셀 인라인 편집');
	resetStubs();
	{
		const props = ['file.name', 'note.status', 'note.priority', 'formula.calc'];
		const entry = makeEntry('Note A', {
			'note.status': textValue('진행중'),
			'note.priority': numberValue(2),
			'formula.calc': textValue('계산값'),
		});
		const { app, frontmatter } = makeApp('visible');
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cells = cellEls(rowEl(containerEl));

		check('프론트매터 열만 편집 대상 표시가 붙는다', cells.map((el) => el.hasClass('is-editable')).join(',') === 'false,true,true,false');

		// 텍스트 값 편집
		cells[1].dispatch('click', { target: plainTarget });
		const input = cells[1].find('bases-plus-cell-input');
		// 텍스트는 여러 줄이 되어야 해서 textarea 다(7차 3번) — type 속성이 없는 대신 태그가 다르다.
		check('클릭하면 입력칸이 뜬다', input !== null && input.tag === 'textarea', input && input.tag);
		check('현재 값이 입력칸 초기값이다', input.value === '진행중');
		check('입력칸에 포커스를 준다', input.focused === true);

		input.value = '완료';
		input.dispatch('keydown', { key: 'Enter' });
		await wait();
		check('Enter 면 프론트매터에 저장한다', frontmatter['notes/Note A.md'].status === '완료', JSON.stringify(frontmatter));

		// 숫자 값은 숫자로 저장한다
		cells[2].dispatch('click', { target: plainTarget });
		const numberInput = cells[2].find('bases-plus-cell-input');
		check('숫자 열은 숫자 입력칸이다', numberInput.attrs.type === 'number');
		numberInput.value = '5';
		numberInput.dispatch('keydown', { key: 'Enter' });
		await wait();
		check('숫자로 저장한다 (문자열 아님)', frontmatter['notes/Note A.md'].priority === 5);

		// Escape 는 저장하지 않는다
		cells[1].dispatch('click', { target: plainTarget });
		const cancelled = cells[1].find('bases-plus-cell-input');
		cancelled.value = '버림';
		cancelled.dispatch('keydown', { key: 'Escape' });
		await wait();
		check('Escape 면 저장하지 않는다', frontmatter['notes/Note A.md'].status === '완료');
		check('Escape 뒤에는 입력칸이 사라진다', cells[1].find('bases-plus-cell-input') === null);

		// 비우면 속성을 지운다
		cells[1].dispatch('click', { target: plainTarget });
		const cleared = cells[1].find('bases-plus-cell-input');
		cleared.value = '   ';
		cleared.dispatch('blur');
		await wait();
		check('비우고 나가면 속성을 지운다', !('status' in frontmatter['notes/Note A.md']));

		// 수식·파일 열은 편집하지 않는다
		cells[3].dispatch('click', { target: plainTarget });
		check('수식 열은 편집칸이 안 뜬다', cells[3].find('bases-plus-cell-input') === null);
		cells[0].dispatch('click', { target: plainTarget });
		check('파일 이름 열도 편집칸이 안 뜬다', cells[0].find('bases-plus-cell-input') === null);
		view.unload();
	}

	resetStubs();
	{
		// 편집 중에 데이터 갱신이 와도 입력칸이 사라지면 안 된다.
		const props = ['file.name', 'note.status'];
		const entry = makeEntry('Note A', { 'note.status': textValue('진행중') });
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];

		cell.dispatch('click', { target: plainTarget });
		cell.find('bases-plus-cell-input').value = '입력 중';
		view.data = { data: [entry], properties: props };
		view.onDataUpdated();

		const stillThere = cell.find('bases-plus-cell-input');
		check('갱신이 와도 편집 중인 칸은 유지된다', stillThere !== null && stillThere.value === '입력 중');
		check('편집 중 표시가 붙는다', cell.hasClass('is-editing'));
		view.unload();
	}

	console.log('\n[21] 인라인 편집 — 기본 뷰 패리티');
	resetStubs();
	{
		// 빈 값은 NullValue 로 온다 — toString() 이 문자열 "null" 이고 타입도 'null' 이다.
		// 이것을 편집 불가로 걸러 내던 것이 "빈 칸은 수정이 안 된다" 의 원인이었다.
		const props = ['file.name', 'note.status', 'note.due', 'note.tags'];
		const entry = makeEntry('Note A', {
			'note.status': nullValue(),
			'note.due': dateValue('2026-08-10'),
			'note.tags': listValue(['a', 'b']),
		});
		const { app, frontmatter } = makeApp('visible');
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cells = cellEls(rowEl(containerEl));

		check('빈 값 칸도 편집 대상이다', cells[1].hasClass('is-editable'));
		cells[1].dispatch('click', { target: plainTarget });
		const empty = cells[1].find('bases-plus-cell-input');
		check('빈 값 칸을 누르면 입력칸이 뜬다', empty !== null);
		check('빈 값이 "null" 글자로 채워지지 않는다', empty.value === '', JSON.stringify(empty.value));
		empty.value = '진행중';
		empty.dispatch('keydown', { key: 'Enter' });
		await wait();
		check('빈 칸에 새 값을 넣을 수 있다', frontmatter['notes/Note A.md'].status === '진행중');

		// 날짜 — 1.1(표-1)부터 **표시 상태부터 살아 있는 입력**이다. 클릭으로 편집기를 띄우지 않는다.
		// 값은 화면 텍스트가 아니라 값 객체에서 읽어야 기존 값이 살아 있다.
		const due = cells[2].find('bases-plus-date-input');
		check('날짜 칸은 날짜 입력이다', due !== null && due.attrs.type === 'date');
		check('날짜의 기존 값이 지워지지 않는다', due.value === '2026-08-10', JSON.stringify(due.value));
		due.dispatch('change');
		await wait();
		check('값이 그대로면 파일을 덧쓰지 않는다', frontmatter['notes/Note A.md'].due === undefined);
		due.value = '2026-08-12';
		due.dispatch('change');
		await wait();
		check('날짜를 고치면 그 자리에서 저장한다', frontmatter['notes/Note A.md'].due === '2026-08-12', JSON.stringify(frontmatter['notes/Note A.md']));
		// 셀의 빈자리를 누르면 그 입력으로 포커스가 가고 달력이 뜬다 — 전에 클릭으로 얻던 동작이다.
		cells[2].dispatch('click', { target: plainTarget });
		check('셀을 누르면 달력을 바로 띄운다', due.pickerShown === true);

		// 목록(태그·별칭 등) — 7차부터 **클릭 없이** 알약이 떠 있고 입력칸도 상시다. 저장 형태는 배열 그대로다.
		const tags = cells[3].find('bases-plus-chip-input');
		check('목록 값은 클릭 없이도 알약으로 보인다', pillTexts(cells[3]).join('|') === 'a|b', pillTexts(cells[3]).join('|'));
		check('추가 입력칸이 상시로 있다', tags !== null);
		tags.value = 'c';
		tags.dispatch('keydown', { key: 'Enter' });
		await wait();
		check('목록은 배열로 저장한다', Array.isArray(frontmatter['notes/Note A.md'].tags) && frontmatter['notes/Note A.md'].tags.join('|') === 'a|b|c');

		// 강조 테두리는 입력칸이 아니라 셀이 갖는다(네이티브 `.bases-td:focus-within` 과 같은 자리).
		cells[1].dispatch('click', { target: plainTarget });
		check('편집 중에는 셀에 강조 표시가 붙는다', cells[1].hasClass('is-editing'));
		cells[1].find('bases-plus-cell-input').dispatch('keydown', { key: 'Escape' });
		await wait();
		check('편집이 끝나면 강조 표시를 뗀다', cells[1].hasClass('is-editing') === false);
		view.unload();
	}

	resetStubs();
	{
		// 링크 값은 화면 글자(별칭)와 저장 원문이 다르다 — 원문을 고쳐야 링크가 깨지지 않는다.
		const props = ['file.name', 'note.ref', 'note.when'];
		const entry = makeEntry('Note A', {
			'note.ref': linkValue('[[Note B|별칭]]', '별칭'),
			'note.when': dateValue('2026-08-10T09:30'),
		});
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cells = cellEls(rowEl(containerEl));

		cells[1].dispatch('click', { target: plainTarget });
		const ref = cells[1].find('bases-plus-cell-input');
		check('링크는 저장 원문을 보여 준다 (별칭 아님)', ref.value === '[[Note B|별칭]]', JSON.stringify(ref.value));

		// 시각이 있는 날짜도 표시 상태부터 살아 있는 입력이다(표-1).
		const when = cells[2].find('bases-plus-date-input');
		check('시각이 있는 값은 datetime 입력이다', when.attrs.type === 'datetime-local', when.attrs.type);
		check('시각까지 그대로 들어온다', when.value === '2026-08-10T09:30', JSON.stringify(when.value));
		view.unload();
	}

	console.log('\n[23] 실기동 6차 피드백 — 유형 아이콘·목록 편집·빈 날짜·정렬·폭 리셋');
	resetStubs();
	{
		// 1. 열 헤더 속성 유형 아이콘 — 네이티브 헤더와 같은 갈래(note=위젯 아이콘 · formula·file=고정).
		const props = ['file.name', 'note.due', 'note.tags', 'note.priority', 'note.무엇', 'formula.calc'];
		const { app } = makeApp('visible', null, {
			due: 'date',
			tags: 'tags',
			priority: 'number',
			무엇: 'bogus-widget',
		});
		const { view, containerEl } = await mount(app, [makeEntry('Note A')], null, null, props);

		check(
			'헤더에 속성 유형 아이콘이 붙는다',
			headerIcons(containerEl).join('|') ===
				'lucide-info|lucide-calendar|lucide-tags|lucide-binary|lucide-file-question|lucide-square-function',
			headerIcons(containerEl).join('|')
		);
		check('아이콘이 붙어도 헤더 문구는 그대로다', headerTexts(containerEl).join('|') === 'name|due|tags|priority|무엇|calc', headerTexts(containerEl).join('|'));
		check('아이콘과 이름은 라벨 안 별개 조각이다', headerEls(containerEl)[0].find('bases-plus-th-label').children.length === 2);

		// 다시 그려도 조각이 늘지 않아야 한다 — 갱신마다 아이콘을 새로 붙이면 svg 가 쌓인다(성2).
		view.onDataUpdated();
		check('다시 그려도 라벨 조각이 늘지 않는다', headerEls(containerEl)[0].find('bases-plus-th-label').children.length === 2);
		view.unload();
	}

	resetStubs();
	{
		// 3(7차 1번). 목록·태그는 **클릭 없이** 알약으로 보이고, x 로 즉시 지우고, 바로 추가한다.
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['설계', 'Hello, world']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];

		check('클릭 전부터 알약으로 보인다', pillTexts(cell).join('|') === '설계|Hello, world', pillTexts(cell).join('|'));
		check('한 줄 텍스트 입력이 아니다', cell.find('bases-plus-cell-input') === null);
		check('코어 알약 어휘를 쓴다', cell.find('multi-select-container') !== null);
		check('항목 안 쉼표가 살아 있다 (toString 을 쪼개지 않는다)', pillTexts(cell)[1] === 'Hello, world');

		// 추가 — 모드 전환 없이 상시 입력칸에 치고 Enter.
		const input = cell.find('bases-plus-chip-input');
		check('추가 입력칸이 상시로 떠 있다', input !== null);
		input.value = '검수';
		input.dispatch('keydown', { key: 'Enter' });
		await wait();
		check('Enter 로 항목이 알약으로 들어간다', pillTexts(cell).join('|') === '설계|Hello, world|검수', pillTexts(cell).join('|'));
		check('항목을 넣으면 입력칸이 비워진다', input.value === '');
		check('추가는 바로 저장된다 (모드 전환 없음)', frontmatter['notes/Note A.md'].tags.join('|') === '설계|Hello, world|검수', JSON.stringify(frontmatter));

		// 제거 — x 를 누르면 그 자리에서 지워지고 바로 저장된다.
		cell.findAll('multi-select-pill')[1].find('multi-select-pill-remove-button').dispatch('click');
		await wait();
		check('x 가 그 항목만 뺀다', pillTexts(cell).join('|') === '설계|검수', pillTexts(cell).join('|'));
		check('제거도 바로 저장된다', frontmatter['notes/Note A.md'].tags.join('|') === '설계|검수');
		check('알약 셀은 편집 모드로 들어가지 않는다', cell.hasClass('is-editing') === false);

		// 조합 중 Enter 는 항목을 넣지 않는다(6차 가드 유지).
		input.value = '한글';
		input.dispatch('keydown', { key: 'Enter', isComposing: true });
		check('조합 중 Enter 는 항목을 안 넣는다', pillTexts(cell).join('|') === '설계|검수');
		view.unload();
	}

	resetStubs();
	{
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['a']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];
		const input = cell.find('bases-plus-chip-input');

		// 치다 만 글자도 버리지 않는다 — 셀을 떠나는 순간 항목으로 굳는다.
		input.value = '남은 글자';
		input.dispatch('blur');
		await wait();
		check('입력칸에 남은 글자도 항목으로 저장한다', frontmatter['notes/Note A.md'].tags.join('|') === 'a|남은 글자', JSON.stringify(frontmatter));

		// 빈 입력칸 Backspace 로 마지막 항목을 뺀다 — 전부 빠지면 속성 자체를 지운다.
		const live = cell.find('bases-plus-chip-input');
		live.dispatch('keydown', { key: 'Backspace' });
		live.dispatch('keydown', { key: 'Backspace' });
		await wait();
		check('빈 입력칸의 Backspace 가 마지막 항목을 뺀다', pillTexts(cell).length === 0, String(pillTexts(cell).length));
		check('항목이 하나도 없으면 속성을 지운다', !('tags' in frontmatter['notes/Note A.md']), JSON.stringify(frontmatter));
		view.unload();
	}

	resetStubs();
	{
		// 값이 비어 있어도 등록 유형이 목록이면 알약 칸이다 — 빈 태그 칸에도 바로 추가할 수 있어야 한다.
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': nullValue() });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];

		check('빈 목록 칸도 알약 칸이다', cell.find('multi-select-container') !== null);
		check('빈 목록 칸에는 알약이 없다', pillTexts(cell).length === 0);
		const input = cell.find('bases-plus-chip-input');
		input.value = '새 항목';
		input.dispatch('keydown', { key: 'Enter' });
		await wait();
		check('빈 칸에 바로 항목을 넣을 수 있다', frontmatter['notes/Note A.md'].tags.join('|') === '새 항목', JSON.stringify(frontmatter));
		view.unload();
	}

	resetStubs();
	{
		// 항목을 못 세는 목록은 toString() 을 쉼표로 나눠 떨어진다.
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': opaqueListValue('a, b') });
		const { app } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];

		check('항목을 못 세면 쉼표로 나눠 떨어진다', pillTexts(cell).join('|') === 'a|b', pillTexts(cell).join('|'));
		view.unload();
	}

	resetStubs();
	{
		// 3(버그). 조합(IME) 중의 Enter 는 한글을 확정하는 키다 — 가로채면 방금 친 글자가 사라진다.
		const props = ['file.name', 'note.status', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.status': textValue('진행'), 'note.tags': listValue(['a']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cells = cellEls(rowEl(containerEl));

		cells[1].dispatch('click', { target: plainTarget });
		const input = cells[1].find('bases-plus-cell-input');
		input.value = '진행중';
		input.dispatch('keydown', { key: 'Enter', isComposing: true });
		await wait();
		check('조합 중 Enter 는 저장하지 않는다', frontmatter['notes/Note A.md'] === undefined);
		check('조합 중 Enter 뒤에도 편집이 살아 있다', cells[1].find('bases-plus-cell-input') !== null);

		// 조합이 끝난 뒤의 Enter 가 진짜 저장이다.
		input.dispatch('keydown', { key: 'Enter' });
		await wait();
		check('조합이 끝난 Enter 는 저장한다', frontmatter['notes/Note A.md'].status === '진행중');

		cells[2].dispatch('click', { target: plainTarget });
		const listInput = cells[2].find('bases-plus-cell-multi-input');
		listInput.value = '검수';
		listInput.dispatch('keydown', { key: 'Enter', isComposing: true });
		check('조합 중 Enter 는 항목을 넣지 않는다', pillTexts(cells[2]).join('|') === 'a', pillTexts(cells[2]).join('|'));
		listInput.dispatch('keydown', { key: 'Enter' });
		check('조합이 끝난 Enter 는 항목을 넣는다', pillTexts(cells[2]).join('|') === 'a|검수');
		view.unload();
	}

	resetStubs();
	{
		// 4. 빈 값 칸은 등록된 속성 유형을 따라간다. 빈 값은 NullValue 라 타입이 문자열 'null' 로 온다 —
		// 이것을 빈 값으로 안 보면 전부 텍스트 입력으로 떨어졌다(마스터 6차 4번).
		const props = ['file.name', 'note.due', 'note.when', 'note.count', 'note.그냥', 'note.목록'];
		const entry = makeEntry('Note A', {
			'note.due': nullValue(),
			'note.when': nullValue(),
			'note.count': nullValue(),
			'note.그냥': nullValue(),
			'note.목록': nullValue(),
		});
		const { app } = makeApp('visible', null, {
			due: 'date',
			when: 'datetime',
			count: 'number',
			목록: 'multitext',
		});
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cells = cellEls(rowEl(containerEl));
		const typeOf = (cell) => (cell.find('bases-plus-cell-input') || {}).attrs?.type ?? null;

		check('빈 값 셀의 값 타입은 문자열 null 이다', cells[1].attrs['data-value-type'] === 'null', cells[1].attrs['data-value-type']);

		// 빈 날짜 칸은 1.1(표-1)부터 클릭 없이 살아 있는 날짜 입력이다 — 누르면 그 입력에 포커스가 간다.
		const dateTypeOf = (cell) => (cell.find('bases-plus-date-input') || {}).attrs?.type ?? null;

		cells[1].dispatch('click', { target: plainTarget });
		check('빈 날짜 칸은 날짜 입력이다 (텍스트 아님)', dateTypeOf(cells[1]) === 'date', dateTypeOf(cells[1]));
		check('빈 날짜 칸도 달력을 바로 띄운다', cells[1].find('bases-plus-date-input').pickerShown === true);

		cells[2].dispatch('click', { target: plainTarget });
		check('빈 날짜+시각 칸은 datetime 입력이다', dateTypeOf(cells[2]) === 'datetime-local', dateTypeOf(cells[2]));

		cells[3].dispatch('click', { target: plainTarget });
		check('빈 숫자 칸은 숫자 입력이다', typeOf(cells[3]) === 'number', typeOf(cells[3]));
		cells[3].find('bases-plus-cell-input').dispatch('keydown', { key: 'Escape' });

		cells[4].dispatch('click', { target: plainTarget });
		// 텍스트는 textarea 라 type 속성이 없다(7차 3번) — 태그로 확인한다.
		check('등록 유형이 없으면 텍스트 입력이다', cells[4].find('bases-plus-cell-input').tag === 'textarea', cells[4].find('bases-plus-cell-input').tag);
		cells[4].find('bases-plus-cell-input').dispatch('keydown', { key: 'Escape' });

		cells[5].dispatch('click', { target: plainTarget });
		check('빈 목록 칸은 알약 편집기다', cells[5].find('multi-select-container') !== null);
		check('빈 목록 칸에는 알약이 없다', pillTexts(cells[5]).length === 0);
		view.unload();
	}

	{
		// 5·6. 입력칸 리셋은 **명시도 싸움**이라 DOM 으로는 안 잡힌다 — 코어 `input[type='text']`(0,1,1)를
		// 못 이기면 선언이 통째로 죽어 셀 안에 둥근 입력칸이 겹쳐 보인다. 규칙 모양을 직접 읽어 지킨다.
		// (프리뷰 실측: 고치기 전 border-radius 8px → 고친 뒤 0px · 숫자 정렬 start → right)
		const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
		const hasRule = (selector) => css.indexOf(selector) !== -1;

		check('입력칸 리셋이 한 단짜리 클래스가 아니다', hasRule('.bases-plus-cell .bases-plus-cell-input {'));
		check('입력칸 포커스 링 제거도 두 단이다', hasRule('.bases-plus-cell .bases-plus-cell-input:focus'));
		check('숫자 입력은 편집 중에도 우측 정렬이다', hasRule('.bases-plus-cell .bases-plus-cell-input[type="number"]'));
		check('목록 입력칸 리셋도 두 단이다', hasRule('.bases-plus-cell .bases-plus-cell-multi-input {'));
		check('한 단짜리 옛 리셋은 남아 있지 않다', !/\n\.bases-plus-cell-input[\s,{:]/.test(css));
	}

	resetStubs();
	{
		// 7(8차 4번). 열 경계 더블클릭 = **columnSize 에서 그 열 키를 지운다**. 잰 값을 설정으로 다시 박지 않는다
		// (네이티브 saveColumnSizes 도 customWidth 가 0 이면 키를 안 쓴다 — app.js 오프셋 3139304).
		const props = ['file.name', 'note.status', 'note.priority'];
		const { app } = makeApp('visible');
		const { view, containerEl, config } = await mount(app, [makeEntry('Note A')], null, null, props);
		const headers = headerEls(containerEl);
		headers.forEach((el, i) => { el.offsetWidth = [200, 100, 100][i]; });

		// 레이아웃이 없는 하네스라 폭을 직접 넣어 준다 — 재는 동안에는 셀 상자가 곧 내용 폭이다(`is-measuring`).

		// 먼저 한 열을 실제로 끌어 폭을 만든다.
		const handle = resizerEl(containerEl, 1);
		handle.dispatch('pointerdown', { pointerId: 3, clientX: 300 });
		handle.dispatch('pointermove', { pointerId: 3, clientX: 360 });
		handle.dispatch('pointerup', { pointerId: 3 });
		check('끌어서 만든 폭이 저장된다', config.stored.columnSize['note.status'] === 160, JSON.stringify(config.stored.columnSize));

		const dbl = handle.dispatch('dblclick', { button: 0 });
		check('더블클릭이 그 열 키를 설정에서 지운다', config.stored.columnSize['note.status'] === undefined, JSON.stringify(config.stored.columnSize));
		check('잰 값을 설정으로 다시 박지 않는다', JSON.stringify(config.stored.columnSize).indexOf('note.status') === -1);
		// C5 — 푼 열이 자동 폭으로 돌아간다. 마지막 열이라 화면 기준(채움)이고, 아니면 내용 기준이다.
		// C5 — 푼 열이 자동 폭으로 돌아간다. 비마지막 열이라 내용 기준이다(마지막 열이면 화면 기준).
		check('지운 열은 내용 기준 자동 폭으로 돌아간다', headerEls(containerEl)[1].style.flex === '0 0 100px', headerEls(containerEl)[1].style.flex);
		check('옆 열의 설정은 건드리지 않는다', config.stored.columnSize['file.name'] === 200);
		check('기본 동작·전파를 막는다 (헤더 메뉴로 새지 않게)', dbl.defaultPrevented === true && dbl.propagationStopped === true);

		// 내용이 아주 좁거나 아주 넓어도 네이티브와 같은 상·하한 안에 든다.
		// 보조 버튼 더블클릭은 무시한다 — 네이티브도 주 버튼만 본다.
		resizerEl(containerEl, 0).dispatch('dblclick', { button: 2 });
		check('보조 버튼 더블클릭은 무시한다', config.stored.columnSize['file.name'] === 200, JSON.stringify(config.stored.columnSize));
		view.unload();
	}

	resetStubs();
	{
		// 더블클릭은 pointerdown·up 을 두 번 태운다 — 안 끌고 놓았을 때 폭 굳히기가 저장되면
		// 되돌리려던 순간에 오히려 폭이 `.base` 에 박힌다.
		const props = ['file.name', 'note.status'];
		const { app } = makeApp('visible');
		const { view, containerEl, config } = await mount(app, [makeEntry('Note A')], null, null, props);
		headerEls(containerEl).forEach((el, i) => { el.offsetWidth = [200, 100][i]; });

		const handle = resizerEl(containerEl, 0);
		handle.dispatch('pointerdown', { pointerId: 5, clientX: 200 });
		check('누르는 동안에는 폭이 굳는다', headerEls(containerEl)[0].style.flex === '0 0 200px');

		handle.dispatch('pointerup', { pointerId: 5 });
		// 굳히기를 되돌리면 설정이 없는 상태로 가고, 그 상태의 화면 폭은 내용 맞춤이다(8차 4번).
		check('안 끌고 놓으면 굳히기를 되돌린다', headerEls(containerEl)[0].style.flex === '0 0 200px', headerEls(containerEl)[0].style.flex);
		check('안 끌고 놓으면 저장하지 않는다', config.stored.columnSize === undefined, JSON.stringify(config.stored));
		view.unload();
	}

	console.log('\n[24] 실기동 7차 피드백 — 텍스트 줄내림·호버 라인·속성 설정 항목');
	resetStubs();
	{
		// 3. 텍스트는 여러 줄이 된다 — Shift+Enter 는 줄바꿈, 그냥 Enter 는 저장(코어 속성 편집기와 같은 규칙).
		const props = ['file.name', 'note.memo'];
		const entry = makeEntry('Note A', { 'note.memo': textValue('첫 줄') });
		const { app, frontmatter } = makeApp('visible', null, { memo: 'text' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];

		cell.dispatch('click', { target: plainTarget });
		const editor = cell.find('bases-plus-cell-input');
		check('텍스트 편집기는 여러 줄 요소다', editor.tag === 'textarea', editor.tag);
		check('여러 줄 표시용 클래스가 붙는다', editor.hasClass('bases-plus-cell-textarea'));

		// Shift+Enter 는 우리가 가로채지 않는다 — 브라우저 기본 동작(줄바꿈)이 그대로 살아야 한다.
		const shift = editor.dispatch('keydown', { key: 'Enter', shiftKey: true });
		check('Shift+Enter 는 기본 동작을 막지 않는다', shift.defaultPrevented === false);
		check('Shift+Enter 로는 편집이 끝나지 않는다', cell.find('bases-plus-cell-input') !== null);
		check('Shift+Enter 로는 저장하지 않는다', frontmatter['notes/Note A.md'] === undefined);

		// 줄바꿈이 든 값을 그냥 Enter 로 저장한다.
		editor.value = '첫 줄\n둘째 줄';
		editor.dispatch('keydown', { key: 'Enter' });
		await wait();
		check('그냥 Enter 는 저장한다', frontmatter['notes/Note A.md'].memo === '첫 줄\n둘째 줄', JSON.stringify(frontmatter));
		check('저장 뒤 편집기가 사라진다', cell.find('bases-plus-cell-input') === null);
		view.unload();
	}

	resetStubs();
	{
		// 숫자·날짜는 줄바꿈이 값으로 성립하지 않는다 — 한 줄 입력 그대로다.
		const props = ['file.name', 'note.priority', 'note.due'];
		const entry = makeEntry('Note A', { 'note.priority': numberValue(3), 'note.due': dateValue('2026-08-10') });
		const { app } = makeApp('visible', null, { priority: 'number', due: 'date' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cells = cellEls(rowEl(containerEl));

		cells[1].dispatch('click', { target: plainTarget });
		check('숫자는 한 줄 입력 그대로다', cells[1].find('bases-plus-cell-input').tag === 'input');
		cells[1].find('bases-plus-cell-input').dispatch('keydown', { key: 'Escape' });

		// 날짜는 편집 모드가 없어졌다(표-1) — 표시 상태의 그 입력이 한 줄 입력인지 본다.
		check('날짜도 한 줄 입력 그대로다', cells[2].find('bases-plus-date-input').tag === 'input');
		view.unload();
	}

	resetStubs();
	{
		// 5(8차). "Open property settings" 는 없어야 한다(D5-ⓑ 롤백). 10차에서 헤더 메뉴 자체가 사라져
		// 이제는 메뉴가 아예 안 뜨는 것으로 확인한다.
		const props = ['file.name', 'note.status'];
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')], null, null, props);

		headerEls(containerEl)[1].dispatch('contextmenu');
		check('헤더 메뉴가 아예 없다 (속성 설정 항목 포함)', Menu.instances.length === 0, String(Menu.instances.length));
		view.unload();
	}

	resetStubs();
	{
		// 2(8차). 빈 날짜 칸도 표시 상태에서 네이티브처럼 날짜 입력을 세운다.
		// 값이 없어 아무것도 안 그려지던 것이 6차 "뜨지 않음" 의 실체였다.
		// 1.1(표-1)에서 그 입력이 **표시 전용 잠긴 입력 → 살아 있는 입력**으로 바뀌었다.
		const props = ['file.name', 'note.due', 'note.when', 'note.status', 'note.count'];
		const entry = makeEntry('Note A', {
			'note.due': nullValue(),
			'note.when': nullValue(),
			'note.status': nullValue(),
			'note.count': nullValue(),
		});
		const { app } = makeApp('visible', null, { due: 'date', when: 'datetime', count: 'number' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cells = cellEls(rowEl(containerEl));
		const dateInput = (cell) => cell.find('bases-plus-date-input');

		check('빈 날짜 칸에 날짜 입력이 선다', dateInput(cells[1]) !== null);
		check('네이티브와 같은 클래스를 쓴다', dateInput(cells[1]).hasClass('metadata-input') && dateInput(cells[1]).hasClass('mod-date'));
		check('비어 있음 표시를 붙인다', dateInput(cells[1]).hasClass('is-empty'));
		/*
		 * 표-1 의 핵심 — **잠그지 않는다.** 잠긴 입력은 코어가 반투명으로 칠해(app.css:8258
		 * `input[type='date']:disabled { opacity: 0.5 }`) 값이 있어도 흐리게 보였다.
		 */
		check('잠기지 않는다 (코어가 잠긴 입력을 반투명으로 칠한다)', dateInput(cells[1]).attrs.disabled === undefined, JSON.stringify(dateInput(cells[1]).attrs));
		check('연도 상한이 네이티브와 같다', dateInput(cells[1]).attrs.max === '9999-12-31', dateInput(cells[1]).attrs.max);
		check('빈 datetime 은 시각 입력 모양이다', dateInput(cells[2]).attrs.type === 'datetime-local', dateInput(cells[2]).attrs.type);
		check('빈 datetime 의 상한도 네이티브와 같다', dateInput(cells[2]).attrs.max === '9999-12-31T23:59', dateInput(cells[2]).attrs.max);
		check('날짜가 아닌 빈 칸에는 세우지 않는다', dateInput(cells[3]) === null && dateInput(cells[4]) === null);

		// 값이 있는 날짜 칸도 같은 입력이다 — 비어 있음 표시만 떨어지고 값이 실린다.
		view.data = { data: [makeEntry('Note B', { 'note.due': dateValue('2026-08-10') })], properties: props };
		view.onDataUpdated();
		const filled = dateInput(cellEls(rowEl(containerEl))[1]);
		check('값이 있으면 비어 있음 표시가 없다', filled !== null && filled.hasClass('is-empty') === false);
		check('값이 입력칸에 실린다', filled.value === '2026-08-10', JSON.stringify(filled.value));
		check('입력이 하나만 선다 (겹쳐 그리지 않는다)', cellEls(rowEl(containerEl))[1].findAll('metadata-input').length === 1);
		view.unload();
	}

	{
		// 1·3(8차). 셀 밖으로 새는 것을 막는 규칙 — 명시도·박스 계산이라 DOM 으로는 안 잡힌다.
		// 알약 컨테이너는 코어가 폼 필드로 칠하는 클래스(.multi-select-container)를 빌려 쓰므로 리셋이 필수다.
		const raw = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
		// 주석은 걷어낸다 — 설명문이 안티패턴을 그대로 인용하고 있어 선언과 구분되지 않는다.
		const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
		const block = (selector) => {
			const at = css.indexOf(selector);
			return at === -1 ? '' : css.slice(at, css.indexOf('}', at));
		};
		const chips = block('.bases-plus-cell .bases-plus-chips,');
		const textarea = block('.bases-plus-cell .bases-plus-cell-textarea {');
		const editing = block('.bases-plus-row > .bases-plus-cell.is-editing {');

		check('알약 칸이 코어 폼 필드 배경을 지운다', chips.indexOf('background: transparent') !== -1);
		check('알약 칸이 코어 테두리·모서리를 지운다', chips.indexOf('border: none') !== -1 && chips.indexOf('border-radius: 0') !== -1);
		check('알약 칸이 코어 여백을 지운다', chips.indexOf('padding: 0') !== -1);
		check('알약 칸이 셀 폭을 넘지 않는다', chips.indexOf('max-width: 100%') !== -1);
		check('여러 줄 편집기가 셀 폭을 넘지 않는다', textarea.indexOf('max-width: 100%') !== -1 && textarea.indexOf('box-sizing: border-box') !== -1);
		check('편집 중 칸은 가로로 새지 않는다 (높이만 자란다)', editing.indexOf('overflow: hidden') !== -1 && editing.indexOf('overflow: visible') === -1);
		// 날짜 입력(표-1) — 빈 값은 네이티브와 같은 조건으로 숨고, 코어 호버 배경에 지지 않아야 한다.
		const dateInputCss = block('.bases-plus-cell .bases-plus-value input.bases-plus-date-input {');

		check('빈 날짜는 평시에 숨는다 (네이티브와 같은 조건)', block('.bases-plus-cell .bases-plus-value input.bases-plus-date-input.is-empty {').indexOf('opacity: 0') !== -1);
		check('빈 날짜는 호버에서 드러난다', css.indexOf('.bases-plus-cell:hover .bases-plus-value input.bases-plus-date-input.is-empty') !== -1);
		// 코어 `.metadata-input-text` 의 min-height 는 행 높이와 같아 셀 안쪽(22px)을 넘긴다 — 이것만 우리가 끈다.
		// 배경·호버는 `.bases-plus-cell` 의 폼 필드 변수 끄기가 이미 맡는다(위 [24] 의 그 검사).
		check('날짜 입력이 코어 min-height(30px)를 지운다', dateInputCss.indexOf('min-height: 0') !== -1, dateInputCss.trim());
	}

	{
		// 5. 셀 호버 배경이 **불투명하면** 행 구분선을 덮는다 — 셀은 flex 항목이라 블록 배경보다 나중에
		// 칠해지기 때문이다. 프리뷰 픽셀 실측으로 잡았고(호버 열 y=60 이 rgb(255,255,255)), 반투명 색으로 고쳤다.
		const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
		const hoverRule = css.slice(css.indexOf('.bases-plus-cell.is-editable:hover'));
		const hoverBody = hoverRule.slice(0, hoverRule.indexOf('}'));

		check('셀 호버는 반투명 색을 쓴다', hoverBody.indexOf('--background-modifier-hover') !== -1, hoverBody.trim());
		check('셀 호버에 불투명 배경을 쓰지 않는다', hoverBody.indexOf('--bases-table-cell-background-active') === -1);
		check('편집 중 칸은 높이를 푼다 (여러 줄 편집기가 자랄 자리)', css.indexOf('.bases-plus-row > .bases-plus-cell.is-editing') !== -1);
		check('여러 줄 편집기 스타일이 있다', css.indexOf('.bases-plus-cell .bases-plus-cell-textarea') !== -1);
		check('알약 칸 스타일이 표시 상태용으로 있다', css.indexOf('.bases-plus-cell .bases-plus-chips') !== -1);
	}

	console.log('\n[25] 실기동 9차 피드백 — 편집 칸 불투명·표 라인·알약 자동 폭');
	resetStubs();
	{
		// 3(9차). 알약 칸의 자동 폭 — 안쪽 컨테이너가 스크롤 컨테이너라 값 요소의 scrollWidth 만 보면
		// 넘침이 거기서 끊긴다(프리뷰 실측: 값 요소 147 대 실제 필요 186). 자식의 넘침까지 봐야 한다.
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['설계', '검수 대기']) });
		const { app } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];
		const valueEl = cell.find('bases-plus-value');

		// 프리뷰에서 실제로 나온 값을 그대로 넣는다. 알약 컨테이너는 다시 그릴 때마다 새로 만들어지므로
		// (`valueEl.empty()`), 생성 시점에 치수를 심어 "브라우저가 131 폭에 170 내용을 깔았다" 를 흉내 낸다.
		valueEl.scrollWidth = 147;
		valueEl.clientWidth = 147;
		/*
		 * 1.1(표-6)부터 재는 방식이 바뀌어 이 결함이 **원천적으로** 없다 — 재는 동안 `is-measuring` 이
		 * 안쪽 컨테이너의 `overflow` 까지 풀어(styles.css) 넘침이 끊기지 않는다. 여기서는 그 규칙이
		 * 알약 칸을 포함하는지만 본다. 실제 폭은 프리뷰 `--measure` 가 브라우저에서 잰다.
		 */
		const measuringCss = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
		const at = measuringCss.indexOf('.bases-plus-table.is-measuring .bases-plus-th-label');
		const rule = at === -1 ? '' : measuringCss.slice(at, measuringCss.indexOf('}', at));

		check('재는 규칙이 알약 칸까지 푼다', measuringCss.indexOf('.bases-plus-table.is-measuring .bases-plus-chips') !== -1);
		check('재는 동안 넘침을 푼다', rule.indexOf('overflow: visible') !== -1, rule.trim());
		view.unload();
	}

	resetStubs();
	{
		// 안쪽에 스크롤 컨테이너가 없는 평범한 칸은 값 요소의 scrollWidth 그대로다 — 회귀 방지.
		const props = ['file.name', 'note.status'];
		const entry = makeEntry('Note A', { 'note.status': textValue('진행중') });
		const { app } = makeApp('visible', null, { status: 'text' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);

		// 재는 동안에는 셀 상자가 곧 내용 + 여백이라 셀 폭이 그대로 열 폭이 된다.
		cellEls(rowEl(containerEl))[0].offsetWidth = 120;
		view.onDataUpdated();
		check('평범한 칸은 셀 폭 그대로다', headerEls(containerEl)[0].style.flex === '0 0 120px', headerEls(containerEl)[0].style.flex);
		view.unload();
	}

	{
		// 1·2(9차). 둘 다 명시도·박스 계산이라 DOM 으로는 안 잡힌다 — 규칙 모양을 직접 읽어 지킨다.
		const raw = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
		const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
		const block = (selector) => {
			const at = css.indexOf(selector);
			return at === -1 ? '' : css.slice(at, css.indexOf('}', at));
		};

		// 1. 편집 칸 위 호버가 불투명 배경을 반투명으로 덮으면 아래 행이 비친다.
		check('호버 규칙이 편집 중인 칸을 제외한다', css.indexOf('.bases-plus-cell.is-editable:not(.is-editing):hover') !== -1);
		check('편집 칸을 안 빼는 옛 호버 규칙은 없다', css.indexOf('.bases-plus-cell.is-editable:hover') === -1);
		check('편집 칸 배경은 여전히 불투명 토큰이다', block('.bases-plus-cell.is-editing {').indexOf('--bases-table-cell-background-active') !== -1);

		// 2. 열 합이 화면보다 넓으면 행 상자가 화면에서 끝나 구분선이 잘린다.
		const table = block('.bases-plus-table {');
		check('표가 늘 내용 폭으로 선다', table.indexOf('width: max-content') !== -1, table.trim());
		check('좁을 때는 화면을 채운다', table.indexOf('min-width: 100%') !== -1);
		check('조건부 is-sized 규칙은 없어졌다', css.indexOf('.bases-plus-table.is-sized') === -1);
	}

	resetStubs();
	{
		// is-sized 클래스는 더 이상 붙이지 않는다 — CSS 에서 없어졌으므로 표식만 남으면 오해를 부른다.
		const props = ['file.name', 'note.status'];
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')], {
			get: (k) => (k === 'columnSize' ? { 'file.name': 260, 'note.status': 120 } : undefined),
		}, null, props);

		check('죽은 is-sized 표식을 붙이지 않는다', containerEl.find('bases-plus-table').hasClass('is-sized') === false);
		view.unload();
	}

	console.log('\n[26] 실기동 10차 — 입력칸 배경·커서·헤더 메뉴 제거');
	resetStubs();
	{
		// 2(10차 → T7 재작업). **글자를 치는 칸**에만 텍스트 커서를 준다. 10차에는 체크박스만 빼는 부정형이라
		// 날짜·시각이 텍스트 커서로 남아 "정리가 안 됐다" 로 보였다 — 긍정형(`is-typing`)으로 뒤집었다.
		// 프리뷰 실측(호버 시 커서): 이름 default · 텍스트 text · 날짜 default · 숫자 text · 목록 text ·
		//                          빈날짜 default · 체크박스 default · 빈체크박스 default · 수식 default
		const props = ['file.name', 'note.status', 'note.due', 'note.count', 'note.tags', 'note.done', 'note.빈체크', 'note.빈날짜', 'formula.calc'];
		const entry = makeEntry('Note A', {
			'note.status': textValue('진행중'),
			'note.due': dateValue('2026-08-10'),
			'note.count': numberValue(3),
			'note.tags': listValue(['a']),
			'note.done': boolValue(true),
			'note.빈체크': nullValue(),
			'note.빈날짜': nullValue(),
			'formula.calc': textValue('계산값'),
		});
		const { app } = makeApp('visible', null, {
			status: 'text', due: 'date', count: 'number', tags: 'tags',
			done: 'checkbox', 빈체크: 'checkbox', 빈날짜: 'date',
		});
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const typing = cellEls(rowEl(containerEl)).map((el) => el.hasClass('is-typing'));

		check('텍스트 칸은 치는 칸이다', typing[1] === true);
		check('숫자 칸은 치는 칸이다', typing[3] === true);
		check('목록 칸은 치는 칸이다', typing[4] === true);
		check('날짜 칸은 치는 칸이 아니다 (달력으로 고른다)', typing[2] === false, String(typing[2]));
		check('빈 날짜 칸도 치는 칸이 아니다', typing[7] === false, String(typing[7]));
		check('체크박스 칸은 치는 칸이 아니다', typing[5] === false);
		check('빈 체크박스 칸도 치는 칸이 아니다', typing[6] === false, String(typing[6]));
		check('이름·수식 칸에는 안 붙는다', typing[0] === false && typing[8] === false, typing.join('|'));
		view.unload();
	}

	{
		// 1·2(10차). 둘 다 상태(:hover)와 변수라 DOM 으로는 안 잡힌다 — 규칙을 직접 읽어 지킨다.
		const raw = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
		const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
		const block = (selector) => {
			const at = css.indexOf(selector);
			return at === -1 ? '' : css.slice(at, css.indexOf('}', at));
		};
		const cell = block('.bases-plus-cell {');

		// 1. 코어 `input[type=...]:hover`(0,2,1)가 우리 리셋(0,2,0)을 이겨 흰 배경이 돌아온다.
		//    상태마다 싸우는 대신 변수를 꺼서 모든 상태를 한 번에 잡는다(네이티브 `.bases-search-row` 와 같은 방식).
		check('셀 안에서 폼 필드 배경 변수를 끈다', cell.indexOf('--background-modifier-form-field: transparent') !== -1, cell.trim());
		check('그 호버 변수까지 함께 끈다', cell.indexOf('--background-modifier-form-field-hover: transparent') !== -1);
		check('입력 테두리 변수도 끈다', cell.indexOf('--input-border-width: 0') !== -1);

		// 2. 텍스트 커서는 타이핑하는 자리에만.
		check('텍스트 커서는 치는 칸에만 건다', css.indexOf('.bases-plus-cell.is-typing:not(.is-editing):hover') !== -1);
		check('편집 가능 칸 전체에 텍스트 커서를 걸던 옛 규칙은 없다', block('.bases-plus-cell.is-editable:not(.is-editing):hover').indexOf('cursor: text') === -1);
		// `--cursor` 를 정의하지 않는 테마에서 선언이 통째로 무효가 되면 커서가 상속(auto)으로 떨어진다.
		check('커서 토큰에 폴백을 둔다', css.indexOf('var(--cursor)') === -1 && css.indexOf('var(--cursor, default)') !== -1);

		// 3. 헤더 메뉴 모듈이 통째로 없어졌다.
		check('columnMenu 모듈이 남아 있지 않다', require('fs').existsSync(require('path').join(__dirname, '..', 'src', 'views', 'columnMenu.ts')) === false);

		/*
		 * 마무리 요구 — **알약은 말줄임하지 않는다.** 줄어들던 경로가 둘이라 둘 다 막혔는지 본다.
		 * ① 코어 `.multi-select-pill { max-width: calc(100% - …) }` 가 알약을 칸 폭에 묶는다
		 * ② 우리가 6차에 넣은 `text-overflow: ellipsis` 가 그 넘침을 …로 그렸다
		 * 프리뷰 실측 — 고치기 전: 알약 141px · 내용 109/162 잘림 · text-overflow ellipsis
		 *              고친 뒤:   알약 194px · 내용 162/162 · text-overflow clip · max-width none
		 */
		const pill = block('.bases-plus-cell .multi-select-pill {');
		const pillContent = block('.bases-plus-cell .multi-select-pill-content');

		check('알약이 칸 폭에 묶이지 않는다', pill.indexOf('max-width: none') !== -1, pill.trim());
		check('알약은 줄어들지 않는다', pill.indexOf('flex: 0 0 auto') !== -1);
		check('알약 내용에 말줄임을 걸지 않는다', pillContent.indexOf('text-overflow: ellipsis') === -1, pillContent.trim());
		check('알약 내용을 잘라 감추지도 않는다', pillContent.indexOf('overflow: hidden') === -1);
		// 한 줄 유지는 남겨야 한다 — 없으면 코어 word-break 가 알약을 여러 줄로 접어 행 높이를 넘긴다.
		check('알약은 한 줄로 유지한다', pillContent.indexOf('white-space: nowrap') !== -1);
		// 넘칠 때는 알약이 아니라 컨테이너가 가로로 흐른다(현행 구조 유지).
		check('넘치면 컨테이너가 가로로 흐른다', block('.bases-plus-cell .bases-plus-chips,').indexOf('overflow-x: auto') !== -1);
	}

	console.log('\n[27] 페이징 — 푸터 바·페이저 (디자인 B)');
	resetStubs();
	{
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, manyEntries, { stored: { rowLimit: 'pages', pageSize: '10' } });
		const bar = footerOf(containerEl);

		check('넘길 것이 있으면 푸터 바가 선다', bar !== null);
		check('푸터는 표 아래·오류 줄 위다', containerEl.find('bases-plus-view').children.map((el) => Array.from(el.classes)[0]).join('|') === 'bases-plus-notice|bases-plus-table|bases-plus-footer|bases-plus-error', containerEl.find('bases-plus-view').children.map((el) => Array.from(el.classes)[0]).join('|'));
		check('담는 것은 페이저 하나뿐이다 (총 개수를 또 쓰지 않는다)', bar.find('bases-plus-footer-bar').children.length === 3);
		check('첫 페이지에서는 이전 버튼이 눌리지 않는다', pagerButtons(bar)[0].disabled === true);
		check('넘길 페이지가 남아 있으면 다음 버튼은 살아 있다', pagerButtons(bar)[1].disabled === false);
		check('페이지 표시는 접근성 이름을 갖는다', bar.find('bases-plus-pager-page').attrs['aria-label'] === 'Page 1 of 3');
		check('버튼에도 접근성 이름이 있다', pagerButtons(bar).map((el) => el.attrs['aria-label']).join('|') === 'Previous page|Next page');
		check('페이지 표시는 키보드로도 닿는다', bar.find('bases-plus-pager-page').attrs.role === 'button' && bar.find('bases-plus-pager-page').attrs.tabindex === '0');

		pagerButtons(footerOf(containerEl))[1].dispatch('click');
		check('다음을 누르면 한 페이지 넘어간다', viewPagerText(containerEl) === '2 / 3', String(viewPagerText(containerEl)));
		check('그 페이지의 행이 나온다', cellText(visibleRowEls(containerEl)[0], 0) === 'Note 10', cellText(visibleRowEls(containerEl)[0], 0));

		pagerButtons(footerOf(containerEl))[1].dispatch('click');
		check('마지막 페이지에서는 다음 버튼이 눌리지 않는다', pagerButtons(footerOf(containerEl))[1].disabled === true);
		check('마지막 페이지는 남은 행만 그린다', visibleRowEls(containerEl).length === 5, String(visibleRowEls(containerEl).length));

		pagerButtons(footerOf(containerEl))[0].dispatch('click');
		check('이전을 누르면 되돌아간다', viewPagerText(containerEl) === '2 / 3');

		// 페이지는 보는 위치이지 뷰 설정이 아니다 — 저장하지 않는다(B4).
		check('현재 페이지를 .base 에 쓰지 않는다', JSON.stringify(view.config.stored) === '{"rowLimit":"pages","pageSize":"10"}', JSON.stringify(view.config.stored));
		view.unload();
	}

	resetStubs();
	{
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, manyEntries, { stored: { rowLimit: 'pages', pageSize: '5' } });

		// 페이지 표시를 누르면 그 자리가 입력칸이 된다 — 셀과 같은 편집 계약이다(B3).
		footerOf(containerEl).find('bases-plus-pager-page').dispatch('click');
		let input = footerOf(containerEl).find('bases-plus-pager-input');
		check('페이지 표시를 누르면 입력칸이 된다', input !== null && input.focused === true);
		check('현재 번호가 초기값이다', input.value === '1');

		input.value = '4';
		input.dispatch('keydown', { key: 'Enter' });
		check('Enter 면 그 페이지로 간다', viewPagerText(containerEl) === '4 / 5', String(viewPagerText(containerEl)));

		footerOf(containerEl).find('bases-plus-pager-page').dispatch('click');
		input = footerOf(containerEl).find('bases-plus-pager-input');
		input.value = '99';
		input.dispatch('keydown', { key: 'Enter' });
		check('범위 밖 숫자는 가장 가까운 페이지로 당긴다', viewPagerText(containerEl) === '5 / 5', String(viewPagerText(containerEl)));

		footerOf(containerEl).find('bases-plus-pager-page').dispatch('click');
		input = footerOf(containerEl).find('bases-plus-pager-input');
		input.value = '1';
		input.dispatch('keydown', { key: 'Escape' });
		check('Escape 면 취소하고 표시로 돌아간다', viewPagerText(containerEl) === '5 / 5' && footerOf(containerEl).find('bases-plus-pager-input') === null);

		// 조합 중 Enter 는 글자를 확정하는 키다 — 셀 편집기와 같은 가드(6차 3번).
		footerOf(containerEl).find('bases-plus-pager-page').dispatch('click');
		input = footerOf(containerEl).find('bases-plus-pager-input');
		input.value = '2';
		input.dispatch('keydown', { key: 'Enter', isComposing: true });
		check('조합 중 Enter 는 입력칸을 닫지 않는다', footerOf(containerEl).find('bases-plus-pager-input') !== null);
		check('조합 중 Enter 로는 이동하지 않는다', cellText(visibleRowEls(containerEl)[0], 0) === 'Note 20', cellText(visibleRowEls(containerEl)[0], 0));
		input.dispatch('keydown', { key: 'Enter' });
		check('조합이 끝난 Enter 는 이동한다', viewPagerText(containerEl) === '2 / 5', String(viewPagerText(containerEl)));

		// 포커스 이탈은 Enter 와 같다 — 셀 편집과 같은 규칙.
		footerOf(containerEl).find('bases-plus-pager-page').dispatch('click');
		input = footerOf(containerEl).find('bases-plus-pager-input');
		input.value = '3';
		input.dispatch('blur');
		check('포커스 이탈은 Enter 와 같다', viewPagerText(containerEl) === '3 / 5', String(viewPagerText(containerEl)));

		// 페이지 크기를 키우면 현재 페이지가 범위를 넘는다 — 빈 페이지 대신 마지막으로 당긴다(B4).
		view.config.stored.pageSize = '20';
		view.onDataUpdated();
		check('페이지 크기를 키우면 마지막 페이지로 당긴다', viewPagerText(containerEl) === '2 / 2', String(viewPagerText(containerEl)));

		view.config.stored.rowLimit = 'all';
		view.onDataUpdated();
		check('Show all 로 바꾸면 푸터가 사라진다', footerOf(containerEl) === null);
		check('그때는 전체 행이 나온다', visibleRowEls(containerEl).length === 25);
		view.unload();
	}

	console.log('\n[28] 그룹 조작 — 접기·그룹당 최대·그룹 페이징 (디자인 D)');
	/** 그룹 3개(2·1·1행)를 세운다 — 그룹 기준 속성명까지 보이도록 config.groupBy 도 함께 붙인다. */
	async function mountGrouped(stored, types) {
		const props = ['file.name', 'note.status'];
		const a = makeEntry('A', { 'note.status': textValue('진행중') });
		const b = makeEntry('B', { 'note.status': textValue('진행중') });
		const c = makeEntry('C', { 'note.status': textValue('완료') });
		const { app, frontmatter } = makeApp('visible', null, types);
		const mounted = await mount(app, [a, b, c], { stored: Object.assign({}, stored) }, null, props);

		mounted.view.config.groupBy = { property: 'note.status', direction: 'ASC' };
		mounted.view.data = {
			data: [a, b, c],
			properties: props,
			groupedData: [
				{ key: textValue('진행중'), hasKey: () => true, entries: [a, b] },
				{ key: textValue('완료'), hasKey: () => true, entries: [c] },
			],
		};
		mounted.view.onDataUpdated();

		return Object.assign(mounted, { app, frontmatter, entries: [a, b, c] });
	}

	resetStubs();
	{
		const { view, containerEl, config } = await mountGrouped();
		const headings = headingEls(containerEl);

		check('헤딩에 접기 화살표가 붙는다', headings[0].find('bases-plus-group-toggle') !== null);
		check('코어와 같은 글리프를 쓴다', headings[0].find('bases-plus-group-toggle').iconName === 'right-triangle');
		check('헤딩이 누르는 자리가 된다', headings[0].attrs.role === 'button' && headings[0].attrs.tabindex === '0');
		check('펴진 상태를 보조기술에 알린다', headings[0].attrs['aria-expanded'] === 'true');

		headings[0].dispatch('click');
		const collapsed = headingEls(containerEl);
		check('헤딩을 누르면 접힌다', collapsed[0].hasClass('is-collapsed'));
		check('접힌 상태를 보조기술에 알린다', collapsed[0].attrs['aria-expanded'] === 'false');
		check('접힘을 .base 에 저장한다 (다시 열어도 접힌 채)', JSON.stringify(config.stored.collapsedGroups) === '["진행중"]', JSON.stringify(config.stored.collapsedGroups));
		check('그 그룹 행만 감춘다', visibleRowEls(containerEl).length === 1, String(visibleRowEls(containerEl).length));
		// 요소 풀 재사용 구조를 깨지 않는다 — 지우는 것이 아니라 감춘다(성2 · D2).
		check('접힌 행을 DOM 에서 지우지 않는다', containerEl.findAll('bases-plus-row').length === 3);
		check('다른 그룹은 그대로다', collapsed[1].hasClass('is-collapsed') === false);

		collapsed[0].dispatch('keydown', { key: 'Enter' });
		check('Enter 로도 편다', headingEls(containerEl)[0].hasClass('is-collapsed') === false);
		check('전부 펴면 설정 키를 지운다', config.stored.collapsedGroups === undefined, JSON.stringify(config.stored));

		headingEls(containerEl)[0].dispatch('keydown', { key: ' ' });
		check('Space 로도 접는다', headingEls(containerEl)[0].hasClass('is-collapsed'));
		view.unload();
	}

	resetStubs();
	{
		// 저장된 접힘은 처음 그릴 때부터 먹는다.
		const { view, containerEl } = await mountGrouped({ collapsedGroups: ['완료'] });
		check('저장된 접힘을 그대로 복원한다', headingEls(containerEl)[1].hasClass('is-collapsed'));
		check('복원된 접힘도 행을 감춘다', visibleRowEls(containerEl).length === 2);
		view.unload();
	}

	console.log('\n[28b] 1.2 요구 1 — 머리줄 단추 하나로 그룹을 모두 접고 모두 편다 (팀 결정 2 · 3차에 바닥줄에서 옮김)');
	/**
	 * 그룹 모두 접기 단추 — 표는 머리줄, 타임라인은 왼쪽 판 머리(코너)에 선다(1.2 3차 마스터 요청 "버튼 위치만 위쪽에").
	 * 자리·겹침·sticky 는 CSS 라 실브라우저 `head-collapse` 가 잰다. 여기서는 어느 줄의 자식인지와 동작을 본다.
	 */
	const collapseAllOf = (containerEl) => containerEl.find('bases-plus-head-collapse');
	/*
	 * 단추가 안 서는 회귀에서도 던지지 않고 **실패로 센다** — 빈 요소로 바꿔 뒤 단언이 하나씩 실패하게 둔다.
	 * 던지면 첫 실패 뒤 검사 약 1,700건이 안 돈다(교차 검토 지적 4).
	 */
	const orBlank = (el, tag) => el || new FakeEl(tag || 'div');
	resetStubs();
	{
		const { view, containerEl, config } = await mountGrouped({ collapsedGroups: ['옛값'] });
		const button = orBlank(collapseAllOf(containerEl), 'button');
		const firstHeadFlagged = () => headerEls(containerEl).map((el) => el.hasClass('has-collapse-all')).join(',');

		check('단추가 머리줄의 자식이다 (붙박이 머리줄 — 내려가도 그 자리)', !!collapseAllOf(containerEl) && button.parent === containerEl.find('bases-plus-thead') && !isHidden(button));
		check('열 칸 안이 아니다 (열 끌기·폭 조절·열 메뉴에 걸리지 않는다)', headerEls(containerEl).every((el) => el.find('bases-plus-head-collapse') === null));
		check('페이저 버튼과 같은 모양의 단추다', !!button && button.tag === 'button' && button.hasClass('bases-plus-pager-button') && button.attrs.type === 'button');
		check('펴진 그룹이 있으면 "모두 접기" 다 — 코어 파일 탐색기 단추의 글리프', button.iconName === 'lucide-chevrons-down-up' && button.attrs['aria-label'] === 'Collapse all', `${button.iconName} ${button.attrs['aria-label']}`);
		check('첫 열 머리만 단추만큼 비켜 선다 (표식)', firstHeadFlagged() === 'true,false', firstHeadFlagged());
		check('넘길 페이지가 없으면 바닥줄이 없다 (단추가 위로 갔다 — 빈 30px 띠를 남기지 않는다)', footerOf(containerEl) === null);

		button.dispatch('click');
		check('누르면 그룹이 모두 접힌다', headingEls(containerEl).every((el) => el.hasClass('is-collapsed')) && visibleRowEls(containerEl).length === 0);
		check(
			'접힘은 그룹 하나를 접을 때와 같은 자리에 쓴다 — 없는 그룹의 기록은 그대로 둔다',
			JSON.stringify(config.stored.collapsedGroups) === '["옛값","진행중","완료"]',
			JSON.stringify(config.stored.collapsedGroups)
		);
		check('전부 접히면 "모두 펼치기" 로 바뀐다', orBlank(collapseAllOf(containerEl)).iconName === 'lucide-chevrons-up-down' && orBlank(collapseAllOf(containerEl)).attrs['aria-label'] === 'Expand all');
		check('다시 그려도 같은 단추다 (머리줄을 새로 만들지 않는다)', collapseAllOf(containerEl) === button);

		button.dispatch('click');
		check('다시 누르면 모두 펴진다', headingEls(containerEl).every((el) => !el.hasClass('is-collapsed')) && visibleRowEls(containerEl).length === 3);
		check('편 그룹만 기록에서 빠진다', JSON.stringify(config.stored.collapsedGroups) === '["옛값"]', JSON.stringify(config.stored.collapsedGroups));

		// 하나만 접힌 상태 — 하나라도 펴져 있으면 단추는 "모두 접기" 다(코어와 같은 판정).
		headingEls(containerEl)[1].dispatch('click');
		check('(전제) 한 그룹만 접혔다', headingEls(containerEl)[1].hasClass('is-collapsed') && !headingEls(containerEl)[0].hasClass('is-collapsed'));
		check('섞여 있으면 여전히 "모두 접기" 다', button.attrs['aria-label'] === 'Collapse all');
		button.dispatch('click');
		check('섞여 있을 때 누르면 나머지도 접힌다', headingEls(containerEl).every((el) => el.hasClass('is-collapsed')));

		// 그룹 기준을 빼면 단추가 물러나고 첫 열 머리도 제자리로 돌아온다. 넘길 것이 없으니 바닥줄도 없다(B2).
		view.config.groupBy = undefined;
		view.data = { data: view.data.data, properties: view.data.properties, groupedData: [{ key: null, hasKey: () => false, entries: view.data.data }] };
		view.onDataUpdated();
		check('그룹이 없으면 단추가 물러난다', isHidden(button));
		check('그룹이 없으면 첫 열 머리 표식도 걷힌다', firstHeadFlagged() === 'false,false', firstHeadFlagged());
		check('그룹이 없으면 바닥줄도 없다', footerOf(containerEl) === null);
		view.unload();
	}

	resetStubs();
	{
		// 페이지로 자른 표 — 다른 페이지에 있는 그룹까지 "모두" 다. 페이저는 바닥줄 그대로, 단추는 머리줄이다.
		const { view, containerEl, config } = await mountGrouped({ rowLimit: 'pages', pageSize: '2' });
		const footer = orBlank(footerOf(containerEl));

		check('(전제) 이 페이지에는 한 그룹만 보인다', headingEls(containerEl).filter((el) => !isHidden(el)).length === 1, String(headingEls(containerEl).filter((el) => !isHidden(el)).length));
		check('페이저는 바닥줄에, 단추는 머리줄에 선다', !!footer.find('bases-plus-footer-bar') && !isHidden(footer.find('bases-plus-footer-bar')) && !!collapseAllOf(containerEl) && !isHidden(collapseAllOf(containerEl)) && collapseAllOf(containerEl).parent === containerEl.find('bases-plus-thead'));
		check('바닥줄에는 페이저 버튼 둘뿐이다', footer.findAll('bases-plus-pager-button').length === 2 && footer.find('bases-plus-head-collapse') === null);
		orBlank(collapseAllOf(containerEl), 'button').dispatch('click');
		check('다른 페이지의 그룹도 함께 접힌다', JSON.stringify(config.stored.collapsedGroups) === '["진행중","완료"]', JSON.stringify(config.stored.collapsedGroups));
		check('접어도 페이지 수는 그대로다 (단추가 비켜나지 않는다)', viewPagerText(containerEl) === '1 / 2', String(viewPagerText(containerEl)));
		view.unload();
	}

	resetStubs();
	{
		stub.setLanguage('ko');
		const { view, containerEl } = await mountGrouped();
		const label = () => orBlank(collapseAllOf(containerEl), 'button').attrs['aria-label'];
		check('한국어 이름은 코어 파일 탐색기 단추의 말이다', label() === '모두 접기', String(label()));
		orBlank(collapseAllOf(containerEl), 'button').dispatch('click');
		check('펼치기 쪽도 코어 말이다', label() === '모두 펼치기', String(label()));
		view.unload();
	}

	resetStubs();
	{
		// 타임라인 — 왼쪽 판 머리(코너)의 열 이름 줄 맨 왼쪽에 선다. 바닥줄에는 줌·오늘 도구만 남는다.
		const a = tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중');
		const b = tlEntry('Note B', '2026-08-14', '2026-08-15', '완료');
		const groupBy = { property: 'note.status', direction: 'ASC' };
		const groupedData = [
			{ key: textValue('진행중'), hasKey: () => true, entries: [a] },
			{ key: textValue('완료'), hasKey: () => true, entries: [b] },
		];
		const tl = await mountTimeline([a, b], {}, { groupBy, data: { groupedData } });
		const footer = orBlank(footerOf(tl.containerEl));
		const button = orBlank(collapseAllOf(tl.containerEl), 'button');

		const tlFirstHead = () => tl.containerEl.find('bases-plus-tl-corner-cols').children.filter((el) => el.hasClass('bases-plus-th') && !isHidden(el)).map((el) => el.hasClass('has-collapse-all')).join(',');
		check('타임라인은 왼쪽 판 머리(코너)에 단추가 선다', !!collapseAllOf(tl.containerEl) && button.parent === tl.containerEl.find('bases-plus-tl-corner') && !isHidden(button));
		check('열 이름 줄의 자식이 아니다 (판 안 가로 스크롤이 단추를 밀지 않는다)', button.parent !== tl.containerEl.find('bases-plus-tl-corner-cols'));
		check('타임라인도 첫 열 머리만 비켜 선다 (표식)', /^true(,false)*$/.test(tlFirstHead()), tlFirstHead());
		check('타임라인 바닥줄에는 도구만 남는다 (단추가 빠졌다)', footer.find('bases-plus-head-collapse') === null && !!footer.find('bases-plus-tl-tools'));
		button.dispatch('click');
		check('타임라인 그룹도 모두 접힌다', headingEls(tl.containerEl).every((el) => el.hasClass('is-collapsed')) && JSON.stringify(tl.config.stored.collapsedGroups) === '["진행중","완료"]', JSON.stringify(tl.config.stored.collapsedGroups));
		check('접힌 그룹의 막대도 감춘다', tlBars(tl.containerEl).every((el) => isHidden(el) || isHidden(el.parent) || el.parent.parent && isHidden(el.parent.parent)));
		button.dispatch('click');
		check('타임라인 그룹도 다시 모두 펴진다', headingEls(tl.containerEl).every((el) => !el.hasClass('is-collapsed')) && tl.config.stored.collapsedGroups === undefined);
		tl.view.unload();

		const plain = await mountTimeline([a, b]);
		check('그룹이 없는 타임라인에는 단추가 없다 (바닥줄 도구는 그대로)', (collapseAllOf(plain.containerEl) === null || isHidden(collapseAllOf(plain.containerEl))) && !!orBlank(footerOf(plain.containerEl)).find('bases-plus-tl-tools'));
		plain.view.unload();
	}

	resetStubs();
	{
		// F9 — 그룹마다 N개까지만. 나머지는 `Show all (N)` 로 편다.
		const { view, containerEl } = await mountGrouped({ rowLimit: 'group-top', groupSize: '1' });

		check('그룹마다 지정한 수만큼만 그린다', visibleRowEls(containerEl).length === 2, String(visibleRowEls(containerEl).length));
		const footers = groupFooterEls(containerEl);
		check('잘린 그룹에만 푸터 줄이 생긴다', footers.length === 1);
		// 괄호 안은 **그 그룹의 전체 행 수**다. 네이티브 buttonShowAllCount 를 빌린 우리 컨트롤 이름이라 영어다.
		check('문구가 Show all (전체 행 수) 다', footers[0].find('bases-plus-group-more').text === 'Show all (2)', footers[0].find('bases-plus-group-more').text);
		check('잘려도 헤딩 숫자는 그룹의 실제 크기다', headingEls(containerEl)[0].find('bases-plus-group-count').text === '2');

		footers[0].find('bases-plus-group-more').dispatch('click');
		check('누르면 그 그룹만 전부 펴진다', visibleRowEls(containerEl).length === 3);
		check('펴진 그룹에는 푸터가 없다', groupFooterEls(containerEl).length === 0);
		// 이번에 더 보려는 것이지 설정을 바꾸는 것이 아니다(D3).
		check('펼침은 저장하지 않는다', JSON.stringify(view.config.stored).indexOf('expand') === -1, JSON.stringify(view.config.stored));
		view.unload();
	}

	resetStubs();
	{
		// F10 — 그룹 안에서 넘긴다. 자리는 F9 의 그 줄이고 컨트롤만 페이저다.
		const { view, containerEl } = await mountGrouped({ rowLimit: 'group-pages', groupSize: '1' });
		const footers = groupFooterEls(containerEl);

		check('한 페이지에 다 들어가는 그룹에는 페이저를 안 만든다', footers.length === 1);
		check('그룹 페이저가 그 그룹만 센다', pagerTextOf(footers[0]) === '1 / 2', String(pagerTextOf(footers[0])));
		check('그룹 페이저는 뷰 푸터와 같은 컨트롤이다', footers[0].findAll('bases-plus-pager-button').length === 2);
		// 넘길 뷰 페이지가 없으니 바닥줄이 없다 — 그룹 모두 접기 단추는 머리줄에 있다(1.2 3차).
		check('그룹 페이징일 때 뷰 페이저는 서지 않는다 (F3 와 배타)', footerOf(containerEl) === null || isHidden(footerOf(containerEl).find('bases-plus-footer-bar')));

		footers[0].findAll('bases-plus-pager-button')[1].dispatch('click');
		check('그룹 안에서 넘어간다', cellText(visibleRowEls(containerEl)[0], 0) === 'B', cellText(visibleRowEls(containerEl)[0], 0));
		check('다른 그룹 페이지는 그대로다', visibleRowEls(containerEl).length === 2);

		headingEls(containerEl)[0].dispatch('click');
		check('접으면 그룹 페이저도 함께 감춘다', groupFooterEls(containerEl).length === 0);
		view.unload();
	}

	resetStubs();
	{
		// 그룹 기준이 없는데 그룹 페이징을 고르면 안내 띠가 뜬다(A4).
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, manyEntries, { stored: { rowLimit: 'group-pages', groupSize: '5' } });
		const notice = containerEl.find('bases-plus-notice');

		check('그룹 없이 그룹 페이징을 고르면 안내가 뜬다', isHidden(notice) === false && notice.text === 'Group paging needs a group. Choose Group by in the toolbar.', notice.text);
		check('안내는 표보다 앞에 온다', containerEl.find('bases-plus-view').children[0] === notice);

		view.config.stored.rowLimit = 'all';
		view.onDataUpdated();
		check('조건이 풀리면 안내를 감춘다', isHidden(containerEl.find('bases-plus-notice')) === true);
		view.unload();
	}

	console.log('\n[29] 수동 순서 — 행·그룹 드래그 (디자인 C·D5)');
	resetStubs();
	{
		const { app } = makeApp('visible');
		const entries = ['A', 'B', 'C'].map((name) => makeEntry(name));
		const { view, containerEl, config } = await mount(app, entries, { stored: { manualOrderEnabled: true } });
		const rows = visibleRowEls(containerEl);

		check('순서 모드면 뷰에 표식이 붙는다 (표 전체가 같이 민다)', containerEl.find('bases-plus-view').hasClass('is-ordering'));
		check('행마다 손잡이가 생긴다', rows.every((el) => handleOf(el) !== null));
		check('코어가 같은 목적에 쓰는 글리프다', handleOf(rows[0]).iconName === 'lucide-grip-vertical');
		check('손잡이는 키보드로도 닿는다', handleOf(rows[0]).attrs.role === 'button' && handleOf(rows[0]).attrs['aria-label'] === 'Reorder row');
		// 손잡이를 행 맨 앞에 넣으면 첫 셀이 `:first-child` 를 잃어 헤더와 본문 열이 갈라진다(C2 함정).
		check('손잡이는 셀들 뒤에 붙는다', rows[0].children[rows[0].children.length - 1] === handleOf(rows[0]));
		check('첫 셀이 여전히 첫 자식이다', rows[0].children[0].hasClass('bases-plus-cell'));
		check('안내 띠는 뜨지 않는다 (정렬이 없다)', isHidden(containerEl.find('bases-plus-notice')) === true);

		layoutRows(rows, 30);
		const handle = handleOf(rows[2]);
		const dragRoot = dragRootOf(containerEl);
		handle.dispatch('pointerdown', { pointerId: 4, button: 0 });
		check('끄는 동안 손잡이가 강조된다', handle.hasClass('is-active'));
		check('잡힌 행에 표식이 붙는다', rows[2].hasClass('is-being-dragged'));
		// 캡처는 **루트**가 쥔다 — 손잡이가 쥐면 갱신에서 다시 붙는 순간 캡처가 풀린다(표-9).
		check('루트가 포인터를 캡처한다 (갱신에도 안 풀리게)', dragRoot.captured === 4, String(dragRoot.captured));
		check('드롭 표시자가 켜진다', containerEl.find('bases-plus-drop-indicator').hasClass('is-active'));
		check('끄는 중에는 아직 저장하지 않는다', config.stored.manualOrder === undefined);

		dragRoot.dispatch('pointermove', { pointerId: 4, clientY: 5 });
		check('표시자가 포인터가 지나는 경계로 간다', containerEl.find('bases-plus-drop-indicator').style.top === '0px', containerEl.find('bases-plus-drop-indicator').style.top);

		dragRoot.dispatch('pointerup', { pointerId: 4 });
		// 저장은 놓을 때 한 번뿐이다 — 끄는 동안 저장하면 `.base`(임베드에서는 노트)를 그만큼 다시 쓴다.
		check('놓을 때 한 번 저장한다', JSON.stringify(config.stored.manualOrder) === '["notes/C.md","notes/A.md","notes/B.md"]', JSON.stringify(config.stored.manualOrder));
		check('화면 순서도 그대로 따라간다', visibleRowEls(containerEl).map((el) => cellText(el, 0)).join('') === 'CAB', visibleRowEls(containerEl).map((el) => cellText(el, 0)).join(''));
		check('놓으면 표시자를 끈다', containerEl.find('bases-plus-drop-indicator').hasClass('is-active') === false);
		check('놓으면 포인터 캡처를 푼다', dragRoot.captured === null, String(dragRoot.captured));

		// 손잡이에 포커스를 두고 화살표 키로도 한 칸씩 옮긴다(C3).
		const moved = visibleRowEls(containerEl);
		layoutRows(moved, 30);
		handleOf(moved[0]).dispatch('keydown', { key: 'ArrowDown' });
		check('화살표 키로 한 칸 옮기고 즉시 저장한다', JSON.stringify(view.config.stored.manualOrder) === '["notes/A.md","notes/C.md","notes/B.md"]', JSON.stringify(view.config.stored.manualOrder));

		// 저장된 순서는 다시 그려도 남는다.
		view.data = { data: entries, properties: DEFAULT_PROPS };
		view.onDataUpdated();
		check('다시 그려도 저장된 순서로 선다', visibleRowEls(containerEl).map((el) => cellText(el, 0)).join('') === 'ACB');

		// 저장된 순서에 없는 새 행은 뒤에 쿼리 순서대로 붙는다(C4).
		view.data = { data: entries.concat([makeEntry('D')]), properties: DEFAULT_PROPS };
		view.onDataUpdated();
		check('새 행은 저장된 것들 뒤에 붙는다', visibleRowEls(containerEl).map((el) => cellText(el, 0)).join('') === 'ACBD');
		view.unload();
	}

	resetStubs();
	{
		// 끄는 중 Escape 는 원위치다. 저장하지 않는다(C3).
		const { app } = makeApp('visible');
		const { view, containerEl, config } = await mount(app, ['A', 'B'].map((n) => makeEntry(n)), { stored: { manualOrderEnabled: true } });
		const rows = visibleRowEls(containerEl);
		layoutRows(rows, 30);

		const handle = handleOf(rows[1]);
		const dragRoot = dragRootOf(containerEl);
		handle.dispatch('pointerdown', { pointerId: 2, button: 0 });
		dragRoot.dispatch('pointermove', { pointerId: 2, clientY: 1 });
		dragRoot.dispatch('pointercancel', { pointerId: 2 });
		check('취소하면 저장하지 않는다', config.stored.manualOrder === undefined, JSON.stringify(config.stored));
		check('취소하면 표시자를 끈다', containerEl.find('bases-plus-drop-indicator').hasClass('is-active') === false);
		check('취소하면 잡힌 표식도 뗀다', rows[1].hasClass('is-being-dragged') === false);

		// 누르기만 하고 제자리에 놓으면 아무 일도 없다.
		handle.dispatch('pointerdown', { pointerId: 3, button: 0 });
		dragRoot.dispatch('pointerup', { pointerId: 3 });
		check('제자리에 놓으면 저장하지 않는다', config.stored.manualOrder === undefined, JSON.stringify(config.stored));
		view.unload();
	}

	resetStubs();
	{
		// 정렬이 걸리면 손잡이가 사라지고 왜 지금 안 되는지 화면이 말한다(C1 · 확정 6).
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, ['A', 'B'].map((n) => makeEntry(n)), {
			stored: { manualOrderEnabled: true, manualOrder: ['notes/B.md'] },
			getSort: () => [{ property: 'file.name', direction: 'ASC' }],
		});

		check('정렬이 있으면 순서 모드가 살지 않는다', containerEl.find('bases-plus-view').hasClass('is-ordering') === false);
		check('왜 안 되는지 화면이 말한다', containerEl.find('bases-plus-notice').text === 'Manual order is paused while a sort is active. Clear the sort to reorder rows.', containerEl.find('bases-plus-notice').text);
		check('그동안 저장된 순서는 지우지 않는다', JSON.stringify(view.config.get('manualOrder')) === '["notes/B.md"]');
		check('정렬 중에는 쿼리 순서 그대로다', visibleRowEls(containerEl).map((el) => cellText(el, 0)).join('') === 'AB');

		// 정렬을 지우면 저장된 순서가 그대로 돌아온다.
		view.config.getSort = () => [];
		view.onDataUpdated();
		check('정렬을 지우면 저장된 순서가 돌아온다', visibleRowEls(containerEl).map((el) => cellText(el, 0)).join('') === 'BA');
		check('그때 안내도 사라진다', isHidden(containerEl.find('bases-plus-notice')) === true);
		view.unload();
	}

	resetStubs();
	{
		// 드래그는 자기 그룹 안에서만이다 — 그룹을 넘기면 순서 변경이 아니라 값 편집이 된다(C4).
		// 행·그룹 순서는 이제 옵션이 따로다 — 이 절은 둘 다 켠 상태를 본다.
		const { view, containerEl, config } = await mountGrouped({ manualOrderEnabled: true, groupOrderEnabled: true });
		const rows = visibleRowEls(containerEl);
		layoutRows(rows, 30);

		const handle = handleOf(rows[2]);
		handle.dispatch('pointerdown', { pointerId: 8, button: 0 });
		// 슬롯은 여전히 자기 그룹뿐이다(C4). 다만 1.1(공통-1)부터 **그룹이 둘 이상이면 혼자라도 시작한다** —
		// 그 제스처로 다른 그룹에 놓기 때문이다. 순서는 바뀔 자리가 없어 저장되지 않는다.
		check('다른 그룹 행은 옮길 후보에 들지 않는다 (슬롯은 자기 그룹뿐)', view.plan === undefined || handle.hasClass('is-active'));
		dragRootOf(containerEl).dispatch('pointercancel', { pointerId: 8 });
		check('취소하면 제스처가 남지 않는다', handle.hasClass('is-active') === false);

		const dragRoot = dragRootOf(containerEl);
		const inGroup = handleOf(rows[1]);
		inGroup.dispatch('pointerdown', { pointerId: 9, button: 0 });
		dragRoot.dispatch('pointermove', { pointerId: 9, clientY: 1 });
		dragRoot.dispatch('pointerup', { pointerId: 9 });
		check('같은 그룹 안에서는 옮겨진다', JSON.stringify(config.stored.manualOrder) === '["notes/B.md","notes/A.md","notes/C.md"]', JSON.stringify(config.stored.manualOrder));

		// 그룹 손잡이는 헤딩 + 그 그룹의 행 전부를 옮긴다(D5).
		const headings = headingEls(containerEl);
		layoutRows(headings, 40);
		const groupHandle = handleOf(headings[1]);
		groupHandle.dispatch('pointerdown', { pointerId: 10, button: 0 });
		dragRoot.dispatch('pointermove', { pointerId: 10, clientY: 1 });
		dragRoot.dispatch('pointerup', { pointerId: 10 });
		check('그룹 순서는 다른 키에 저장한다', JSON.stringify(config.stored.groupOrder) === '["완료","진행중"]', JSON.stringify(config.stored.groupOrder));
		check('그룹이 통째로 움직인다', headingEls(containerEl).map((el) => el.find('bases-plus-group-value').textContent).join('|') === '완료|진행중');
		check('그 그룹의 행도 따라온다', visibleRowEls(containerEl).map((el) => cellText(el, 0)).join('') === 'CBA', visibleRowEls(containerEl).map((el) => cellText(el, 0)).join(''));
		view.unload();
	}

	console.log('\n[30] 타입별 정렬 — 등록된 속성 타입 (디자인 E5)');
	resetStubs();
	{
		// 지금까지는 **그린 값**의 타입으로 정렬을 정해서 값이 빈 숫자 칸이 좌측에 남았다(명세가 지목한 결함 2번).
		const props = ['file.name', 'note.count', 'note.빈수', 'note.done', 'note.빈체크', 'formula.calc'];
		const entry = makeEntry('Note A', {
			'note.count': numberValue(3),
			'note.빈수': nullValue(),
			'note.done': boolValue(true),
			'note.빈체크': nullValue(),
			'formula.calc': numberValue(9),
		});
		const { app } = makeApp('visible', null, { count: 'number', 빈수: 'number', done: 'checkbox', 빈체크: 'checkbox' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cells = cellEls(rowEl(containerEl));
		const typeOf = (i) => cells[i].attrs['data-property-type'];

		check('셀에 등록된 속성 타입을 심는다', typeOf(1) === 'number', String(typeOf(1)));
		check('값이 비어도 등록 타입은 그대로다', typeOf(2) === 'number', String(typeOf(2)));
		check('체크박스 열도 등록 타입으로 잡힌다', typeOf(4) === 'checkbox', String(typeOf(4)));
		// file.*·formula.* 는 등록된 위젯이 없다 — 그 열은 값 타입이 정렬을 잡는다.
		check('수식 열에는 등록 타입이 없다', typeOf(5) === null, String(typeOf(5)));
		check('수식 열은 값 타입으로 잡힌다', cells[5].attrs['data-value-type'] === 'number');
		check('이름 열에도 등록 타입이 없다', typeOf(0) === null, String(typeOf(0)));
		view.unload();
	}

	console.log('\n[31] 목록값 순서 — 열 메뉴·대화상자·적용 (디자인 F)');
	/** 목록 타입 열 하나를 가진 표. 값은 셋이고 한 노트가 값 하나씩만 갖는다(F5 가 깔끔하다고 한 그 사용). */
	async function mountList(stored) {
		const props = ['file.name', 'note.stage'];
		const entries = [
			makeEntry('A', { 'note.stage': listValue(['검수']) }),
			makeEntry('B', { 'note.stage': listValue(['기획']) }),
			makeEntry('C', { 'note.stage': listValue(['진행']) }),
		];
		const { app } = makeApp('visible', null, { stage: 'multitext' });
		const mounted = await mount(app, entries, { stored: Object.assign({}, stored) }, null, props);

		return Object.assign(mounted, { app, entries, props });
	}

	resetStubs();
	{
		const { view, containerEl } = await mountList();

		headerEls(containerEl)[1].dispatch('contextmenu');
		check('목록 타입 열에는 메뉴가 뜬다', Menu.instances.length === 1 && Menu.instances[0].items.length === 1);
		check('항목 문구가 명세 그대로다', Menu.instances[0].items[0].title === 'Set value order...');
		check('아이콘이 번호 매긴 목록이다', Menu.instances[0].items[0].icon === 'lucide-list-ordered');
		check('네이티브 열 메뉴와 같은 섹션이다', Menu.instances[0].items[0].section === 'action');

		Menu.instances.length = 0;
		// 흐리게 남겨 두면 "왜 안 되지"를 묻게 만든다 — 항목이 없으면 메뉴 자체를 만들지 않는다(F2).
		headerEls(containerEl)[0].dispatch('contextmenu');
		check('목록 타입이 아닌 열에는 메뉴 자체가 없다', Menu.instances.length === 0, String(Menu.instances.length));
		view.unload();
	}

	resetStubs();
	{
		const { view, containerEl, config } = await mountList();

		headerEls(containerEl)[1].dispatch('contextmenu');
		Menu.instances[0].items[0].click();
		const modal = Modal.instances[Modal.instances.length - 1];
		const items = modal.contentEl.findAll('bases-plus-value-order-item');

		check('대화상자가 뜬다', modal.isOpen);
		check('껍데기를 노트 모달과 공유한다', modal.modalEl.hasClass('bases-plus-modal'));
		check('제목이 그 열 이름이다', modal.contentEl.find('bases-plus-modal-title').text === 'stage');
		check('되돌리기 버튼이 확정분 액션 버튼이다', modal.contentEl.find('bases-plus-modal-action').textContent === 'Reset order');
		// 후보는 지금 쿼리 결과에 실제로 나타난 값뿐이고, 저장 전에는 사전순이다(F3).
		check('쿼리에 나온 값만 사전순으로 모은다', items.map((el) => el.attrs['data-value']).join('|') === '검수|기획|진행', items.map((el) => el.attrs['data-value']).join('|'));
		check('줄마다 손잡이가 있다', items.every((el) => handleOf(el) !== null));
		check('손잡이는 행 순서와 같은 어휘다', handleOf(items[0]).iconName === 'lucide-grip-vertical');
		// 저장·확인 버튼이 없다 — 이 플러그인에 확인 버튼이 있는 화면은 하나도 없다(F3).
		check('확인 버튼이 없다', modal.contentEl.findAll('bases-plus-modal-action').length === 1);

		layoutRows(items, 30);
		handleOf(items[2]).dispatch('keydown', { key: 'ArrowUp' });
		check('순서를 바꾸면 그 자리에서 저장한다', JSON.stringify(config.stored.listValueOrder) === '{"note.stage":["검수","진행","기획"]}', JSON.stringify(config.stored.listValueOrder));
		check('저장 키가 listValueOrder 다 (예약 이름과 겹치면 base 가 안 열린다)', Object.keys(config.stored).indexOf('order') === -1 && 'listValueOrder' in config.stored);

		modal.contentEl.find('bases-plus-modal-action').dispatch('click');
		check('되돌리면 저장된 순서를 지운다', config.stored.listValueOrder === undefined, JSON.stringify(config.stored));
		check('되돌리면 사전순으로 돌아간다', modal.contentEl.findAll('bases-plus-value-order-item').map((el) => el.attrs['data-value']).join('|') === '검수|기획|진행');

		modal.close();
		view.unload();
	}

	resetStubs();
	{
		// 값이 하나뿐이면 순서를 정할 것이 없다 — 손잡이를 감춘다(F3). 값이 없으면 사과가 아니라 안내다.
		const props = ['file.name', 'note.stage'];
		const { app } = makeApp('visible', null, { stage: 'multitext' });
		const { view, containerEl } = await mount(app, [makeEntry('A', { 'note.stage': nullValue() })], null, null, props);

		headerEls(containerEl)[1].dispatch('contextmenu');
		Menu.instances[0].items[0].click();
		const modal = Modal.instances[Modal.instances.length - 1];
		check('값이 없으면 안내 한 줄만 남는다', modal.contentEl.find('bases-plus-value-order-empty') !== null);
		check('값이 없으면 줄도 없다', modal.contentEl.findAll('bases-plus-value-order-item').length === 0);
		modal.close();
		view.unload();
	}

	resetStubs();
	{
		// 그 열이 **정렬 열일 때만** 행 정렬에 걸린다. 정렬 열이 아니면 아무 일도 없다(F4).
		const order = { 'note.stage': ['진행', '검수', '기획'] };
		const { view, containerEl } = await mountList({ listValueOrder: order });
		const names = () => visibleRowEls(containerEl).map((el) => cellText(el, 0)).join('');

		check('정렬 열이 아니면 화면이 저절로 바뀌지 않는다', names() === 'ABC', names());

		view.config.getSort = () => [{ property: 'note.stage', direction: 'ASC' }];
		view.onDataUpdated();
		check('그 열로 정렬하면 정한 순서대로 선다', names() === 'CAB', names());

		view.config.getSort = () => [{ property: 'note.stage', direction: 'DESC' }];
		view.onDataUpdated();
		// 툴바의 오름·내림 표시가 그 열에 남아 있다 — DESC 가 아무 일도 안 하면 화면 표시가 거짓말이 된다(F4).
		check('내림차순은 뒤집는다', names() === 'BAC', names());

		view.config.getSort = () => [{ property: 'file.name', direction: 'ASC' }];
		view.onDataUpdated();
		check('다른 열로 정렬하면 걸리지 않는다', names() === 'ABC', names());
		view.unload();
	}

	resetStubs();
	{
		// 순서 목록에 없는 값은 맨 뒤에 사전순이다 — 나중에 생긴 값이 조용히 맨 앞에 끼어들지 않게(F5).
		const { view, containerEl } = await mountList({ listValueOrder: { 'note.stage': ['진행'] } });
		view.config.getSort = () => [{ property: 'note.stage', direction: 'ASC' }];
		view.onDataUpdated();
		check('정한 값이 앞, 나머지는 사전순으로 뒤', visibleRowEls(containerEl).map((el) => cellText(el, 0)).join('') === 'CAB', visibleRowEls(containerEl).map((el) => cellText(el, 0)).join(''));

		view.config.stored.listValueOrder = { 'note.stage': 'not-an-array' };
		view.onDataUpdated();
		check('형태가 깨지면 없는 것으로 보고 떨어진다', visibleRowEls(containerEl).map((el) => cellText(el, 0)).join('') === 'ABC');
		view.unload();
	}

	resetStubs();
	{
		// 그룹 헤딩 순서에도 적용된다(F4). 그룹 키는 목록 전체가 조합 하나라 값 하나짜리에서만 깔끔하다(F5).
		const props = ['file.name', 'note.stage'];
		const a = makeEntry('A', { 'note.stage': listValue(['검수']) });
		const b = makeEntry('B', { 'note.stage': listValue(['기획']) });
		const { app } = makeApp('visible', null, { stage: 'multitext' });
		const { view, containerEl } = await mount(app, [a, b], {
			stored: { listValueOrder: { 'note.stage': ['기획', '검수'] } },
		}, null, props);

		view.config.groupBy = { property: 'note.stage', direction: 'ASC' };
		view.data = {
			data: [a, b],
			properties: props,
			groupedData: [
				{ key: listValue(['검수']), hasKey: () => true, entries: [a] },
				{ key: listValue(['기획']), hasKey: () => true, entries: [b] },
			],
		};
		view.onDataUpdated();
		const headingNames = () => headingEls(containerEl).map((el) => el.find('bases-plus-group-value').textContent).join('|');

		check('그룹 헤딩이 정한 순서대로 선다', headingNames() === '기획|검수', headingNames());
		check('그룹의 행도 함께 따라온다', visibleRowEls(containerEl).map((el) => cellText(el, 0)).join('') === 'BA');
		view.unload();
	}

	console.log('\n[32] 새 컨트롤의 CSS — 명시도·변수·축 (규칙 모양으로 지킨다)');
	{
		// 아래 항목은 전부 computed 값이거나 상태(:hover·:disabled)라 DOM 으로는 안 잡힌다.
		const raw = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
		const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
		const block = (selector) => {
			const at = css.indexOf(selector);
			return at === -1 ? '' : css.slice(at, css.indexOf('}', at));
		};

		// 축은 상자가 아니라 잉크다 — 줄마다 lead 가 다른 이유가 이것이다(A2·A3).
		const gutterRule = block('.bases-plus-thead,\n.bases-plus-row,\n.bases-plus-group-heading,');
		check('여백 열을 변수 하나로 잡는다', block('.bases-plus-view {').indexOf('--bases-plus-order-gutter: 0px') !== -1);
		check('순서 모드에서만 여백 열이 생긴다', block('.bases-plus-view.is-ordering {').indexOf('--bases-plus-order-gutter: var(--table-drag-handle-size, var(--size-4-4))') !== -1);
		// `--table-drag-handle-size` 는 `.cm-table-widget` 안에서만 정의돼 있다 — 폴백이 없으면 선언이 통째로 죽는다.
		check('없는 토큰에 폴백을 둔다', css.indexOf('var(--table-drag-handle-size)') === -1);
		check('다섯 줄이 같은 여백을 함께 받는다', gutterRule.indexOf('padding-inline-start: calc(var(--bases-plus-order-gutter) + var(--bases-plus-lead, 0px))') !== -1, gutterRule.trim());
		// `.bases-plus-footer-bar {` 는 위 여백 규칙의 셀렉터 목록 끝에도 나온다 — 선언까지 함께 본다.
		check('줄마다 자기 lead 를 정의한다', /\.bases-plus-footer-bar \{\s*--bases-plus-lead: var\(--size-2-1\)/.test(css) && block('.bases-plus-group-footer {').indexOf('--bases-plus-lead: var(--size-2-2)') !== -1);
		check('그룹 푸터는 들어가는 컨트롤에 따라 lead 가 갈린다', block('.bases-plus-group-footer.is-paged {').indexOf('--bases-plus-lead: var(--size-2-1)') !== -1);
		check('그룹 헤딩의 8px 이 lead 로 옮겨 갔다', block('.bases-plus-group-heading {').indexOf('--bases-plus-lead: var(--size-4-2)') !== -1);

		// 절대 배치 손잡이·드롭 표시자는 기준이 될 조상이 있어야 선다.
		check('행이 손잡이의 기준이 된다', block('.bases-plus-row {').indexOf('position: relative') !== -1);
		check('행 컨테이너가 드롭 표시자의 기준이 된다', block('.bases-plus-rows {').indexOf('position: relative') !== -1);
		check('순서 모드가 아니면 손잡이를 아예 안 그린다', css.indexOf('.bases-plus-view:not(.is-ordering) .bases-plus-order-handle') !== -1);
		check('손잡이는 터치로 끌 때 표를 같이 스크롤하지 않는다', block('.bases-plus-order-handle {').indexOf('touch-action: none') !== -1);
		check('드롭 표시자는 평시에 숨는다', block('.bases-plus-drop-indicator:not(.is-active)').indexOf('display: none') !== -1);

		// 페이저는 네이티브 어휘를 토큰째 옮긴 것이다.
		const footer = block('.bases-plus-footer {');
		check('푸터가 바닥에 고정된다', footer.indexOf('position: sticky') !== -1 && footer.indexOf('bottom: 0') !== -1);
		check('푸터 배경·선이 네이티브 바닥 줄과 같다', footer.indexOf('--bases-table-summary-background') !== -1 && footer.indexOf('--bases-table-border-color') !== -1);
		check('페이저 입력칸 리셋이 두 단이다 (코어 input[type=text] 를 이겨야 한다)', css.indexOf('.bases-plus-pager-page .bases-plus-pager-input {') !== -1);
		check('비활성 버튼은 흐려진다', block('.bases-plus-pager-button:disabled').indexOf('--text-faint') !== -1);
		check('모바일에서 아이콘 척도를 코어와 같이 올린다', css.indexOf('.is-mobile .bases-plus-footer') !== -1);

		// 접기 화살표 — 코어 collapse-icon 의 선언을 옮겼다.
		const toggle = block('.bases-plus-group-toggle svg {');
		check('화살표 크기·굵기가 코어와 같다', toggle.indexOf('width: 10px') !== -1 && toggle.indexOf('stroke-width: 4px') !== -1);
		// zero-width space 는 장식이 아니다 — 헤딩이 baseline 정렬이라 svg 만 있는 항목은 기준선이 없어 튄다.
		check('기준선을 만드는 zero-width space 가 있다', block('.bases-plus-group-toggle:before').indexOf('\\200B') !== -1);
		check('접히면 화살표가 돈다', css.indexOf('.bases-plus-group-heading.is-collapsed .bases-plus-group-toggle svg') !== -1);
		check('모션을 줄인 환경에서는 회전을 끈다', css.indexOf('@media (prefers-reduced-motion: reduce)') !== -1);

		// 그룹 개수는 빌려 온 원본(--text-faint)에서 한 단계 올렸다 — 대비 2.20:1 로는 읽히지 않는다(I3).
		check('그룹 개수는 읽히는 색을 쓴다', block('.bases-plus-group-count {').indexOf('color: var(--text-muted)') !== -1);
		check('Show all 버튼 리셋도 두 단이다', css.indexOf('.bases-plus-group-footer .bases-plus-group-more {') !== -1);

		// 빈 숫자 칸이 좌측에 남던 결함 — 등록 타입과 값 타입을 함께 잡아야 고쳐진다(E5).
		check('정렬을 등록된 속성 타입으로도 잡는다', css.indexOf('.bases-plus-cell[data-property-type="number"] .bases-plus-value') !== -1);
		check('체크박스 가운데 정렬도 등록 타입을 본다', css.indexOf('.bases-plus-cell[data-property-type="checkbox"] .bases-plus-value') !== -1);

		// 모달 껍데기는 노트 모달과 값 순서 대화상자가 공유한다 — 크롬을 다시 짜면 중복이 된다.
		check('모달 껍데기가 공유 클래스로 선다', css.indexOf('.modal.bases-plus-modal {') !== -1);
		check('노트 모달은 크기만 따로 정한다', block('.modal.bases-plus-note-modal {').indexOf('--bases-plus-modal-inset') === -1);
		check('액션 버튼 규칙도 공유한다', css.indexOf('.bases-plus-modal .bases-plus-modal-action {') !== -1);
		// 코어가 쓰는 `:first-of-type:last-of-type` 은 여기서 못 쓴다 — 목록 안에 드롭 표시자 div 가 함께 있어
		// 항목이 하나여도 그 짝이 성립하지 않는다(규칙이 조용히 죽는다). 갯수는 목록이 클래스로 말한다.
		check('값 하나뿐이면 손잡이를 감춘다', css.indexOf('.bases-plus-value-order-list.is-single .bases-plus-order-handle') !== -1);
		check('요소 종류로 갯수를 세는 옛 규칙은 없다', css.indexOf(':first-of-type:last-of-type') === -1);

		// 사과하던 상태 줄은 규칙까지 없앤다 — 죽은 선언이 남으면 다음 사람이 살아 있는 줄 안다.
		check('.bases-plus-status 규칙이 남아 있지 않다', css.indexOf('.bases-plus-status') === -1);
	}

	console.log('\n[33] 실기동 1차 피드백 — 입력칸 배경·드롭 표시자 스크롤·그룹 순서 분리');
	resetStubs();
	{
		// 3(24번 + 추가 요구). 그룹 수동 순서를 **행과 독립된 옵션**으로 분리한다.
		const { view, containerEl, config, registration } = await mountGrouped();
		const options = flatOptions(registration.options(makeConfig()));

		const groupToggle = options.find((o) => o.key === 'groupOrderEnabled');
		check('그룹 수동 순서 토글이 따로 있다', !!groupToggle && groupToggle.type === 'toggle');
		check('기본이 꺼짐이다', groupToggle.default === false);
		check('문구가 영어 컨트롤 이름이다 (D3-B)', groupToggle.displayName === 'Group manual order');
		/*
		 * 1.2 3차 — 묶음에 나눠 담았다. 그룹 대상 속성은 보일 때 이것 없이 행을 못 옮겨 묶지 않고 열기 방식 바로 뒤다(칸반과 같은 자리).
		 * 두 순서 토글은 `Order` 묶음 안에서 이웃한다(행과 그룹은 서로 다른 축).
		 */
		check('칸 차례 — 열기 방식·그룹 대상 속성, 표시 묶음, 순서 묶음', options.map((o) => o.key).join(',') === 'openMode,groupValueProperty,rowLimit,pageSize,groupSize,manualOrderEnabled,groupOrderEnabled', options.map((o) => o.key).join(','));

		// 꺼져 있으면 그룹 손잡이가 뜨지 않는다.
		check('꺼져 있으면 그룹 순서 표식이 없다', containerEl.find('bases-plus-view').hasClass('is-group-ordering') === false);
		view.unload();
	}

	resetStubs();
	{
		// 행만 켜면 여백 열은 생기되 **행 손잡이만** 드러난다 — 축이 갈라지지 않게 열은 함께 밀린다.
		const { view, containerEl } = await mountGrouped({ manualOrderEnabled: true });
		const root = containerEl.find('bases-plus-view');

		check('행만 켜도 여백 열은 생긴다', root.hasClass('is-ordering'));
		check('행 손잡이 표식이 붙는다', root.hasClass('is-row-ordering'));
		check('그룹 손잡이 표식은 안 붙는다', root.hasClass('is-group-ordering') === false);
		view.unload();
	}

	resetStubs();
	{
		// 그룹만 켜도 마찬가지다 — 여백 열은 생기고 그룹 손잡이만 산다.
		const { view, containerEl } = await mountGrouped({ groupOrderEnabled: true });
		const root = containerEl.find('bases-plus-view');

		check('그룹만 켜도 여백 열은 생긴다', root.hasClass('is-ordering'));
		check('그룹 손잡이 표식이 붙는다', root.hasClass('is-group-ordering'));
		check('행 손잡이 표식은 안 붙는다', root.hasClass('is-row-ordering') === false);
		view.unload();
	}

	resetStubs();
	{
		/*
		 * 24번의 핵심 — **꺼져 있으면 저장된 groupOrder 를 읽지 않는다.** 예전 그룹 기준에서 끌어 둔 순서가
		 * 살아남아 새 기준의 값 순서를 덮는 상태를 구조에서 없앤다. 지우지는 않으므로 다시 켜면 돌아온다.
		 */
		const props = ['file.name', 'note.stage'];
		const a = makeEntry('A', { 'note.stage': listValue(['검수']) });
		const b = makeEntry('B', { 'note.stage': listValue(['기획']) });
		const { app } = makeApp('visible', null, { stage: 'multitext' });
		const { view, containerEl } = await mount(app, [a, b], {
			stored: {
				listValueOrder: { 'note.stage': ['기획', '검수'] },
				// 예전 그룹 기준(status)에서 끌어 저장된 순서가 남아 있는 상태를 그대로 만든다.
				groupOrder: ['검수', '기획'],
			},
		}, null, props);

		view.config.groupBy = { property: 'note.stage', direction: 'ASC' };
		view.data = {
			data: [a, b],
			properties: props,
			groupedData: [
				{ key: listValue(['검수']), hasKey: () => true, entries: [a] },
				{ key: listValue(['기획']), hasKey: () => true, entries: [b] },
			],
		};
		view.onDataUpdated();
		const headingNames = () => headingEls(containerEl).map((el) => el.find('bases-plus-group-value').textContent).join('|');

		check('꺼져 있으면 값 순서가 그룹에 그대로 보인다', headingNames() === '기획|검수', headingNames());
		check('저장된 groupOrder 를 지우지는 않는다', JSON.stringify(view.config.get('groupOrder')) === '["검수","기획"]');

		view.config.stored.groupOrderEnabled = true;
		view.onDataUpdated();
		check('켜면 저장해 둔 수동 순서가 돌아온다', headingNames() === '검수|기획', headingNames());
		view.unload();
	}

	resetStubs();
	{
		// 2(22번). 스크롤된 목록 위에서 드롭 표시자가 `scrollTop` 만큼 위에 그려지던 것을 고쳤다.
		// 브라우저 실측 — 스크롤 60 일 때 계산 60 · 실제 0(60px 어긋남). 그래서 오프셋을 더한다.
		const { view, containerEl, config } = await mountList();

		headerEls(containerEl)[1].dispatch('contextmenu');
		Menu.instances[0].items[0].click();
		const modal = Modal.instances[Modal.instances.length - 1];
		const listEl = modal.contentEl.find('bases-plus-value-order-list');
		const items = modal.contentEl.findAll('bases-plus-value-order-item');

		// 목록을 60px 만큼 스크롤한 상태를 만든다 — 그러면 브라우저가 주는 rect 는 그만큼 위로 올라간다.
		listEl.scrollTop = 60;
		items.forEach((el, i) => { el.offsetTop = i * 30 - 60; el.offsetHeight = 30; });

		const handle = handleOf(items[2]);
		handle.dispatch('pointerdown', { pointerId: 11, button: 0 });
		// 맨 위 경계로 끈다. 그 자리는 **내용 좌표 0** 이고 화면상으로는 -60 이다 —
		// 스크롤을 안 세면 표시자가 -60px 에 그려져 목록 밖으로 사라진다(마스터가 본 "잘못된 위치").
		handle.dispatch('pointermove', { pointerId: 11, clientY: -100 });
		const indicator = modal.contentEl.find('bases-plus-drop-indicator');
		check('스크롤 오프셋을 더해 제자리에 그린다', indicator.style.top === '0px', String(indicator.style.top));

		handle.dispatch('pointerup', { pointerId: 11 });
		check('이동 자체는 그대로 동작한다 (마스터도 여기는 정상이라 했다)', JSON.stringify(config.stored.listValueOrder) === '{"note.stage":["진행","검수","기획"]}', JSON.stringify(config.stored.listValueOrder));
		modal.close();
		view.unload();
	}

	resetStubs();
	{
		// 4(15번). 키보드로 옮기면 곧바로 다시 그리는데 요소 풀은 **자리 기준**이라 같은 요소가 다른 행을
		// 맡는다 — 옮긴 항목을 다시 찾아 포커스를 넘겨야 다음 화살표가 같은 행을 옮긴다.
		const { app } = makeApp('visible');
		const entries = ['A', 'B', 'C'].map((n) => makeEntry(n));
		const { view, containerEl, config } = await mount(app, entries, { stored: { manualOrderEnabled: true } });
		const names = () => visibleRowEls(containerEl).map((el) => cellText(el, 0)).join('');

		let rows = visibleRowEls(containerEl);
		layoutRows(rows, 30);
		handleOf(rows[0]).dispatch('keydown', { key: 'ArrowDown' });
		check('한 칸 내려간다', names() === 'BAC', names());
		check('옮긴 행의 손잡이로 포커스가 따라간다', handleOf(visibleRowEls(containerEl)[1]).focused === true);

		// 같은 손잡이를 다시 눌러도 **같은 행**이 계속 내려가야 한다(예전에는 자리 기준이라 다른 행이 움직였다).
		layoutRows(visibleRowEls(containerEl), 30);
		handleOf(visibleRowEls(containerEl)[1]).dispatch('keydown', { key: 'ArrowDown' });
		check('같은 행이 이어서 내려간다', names() === 'BCA', names());
		check('끝에서는 더 내려가지 않는다', (() => {
			layoutRows(visibleRowEls(containerEl), 30);
			handleOf(visibleRowEls(containerEl)[2]).dispatch('keydown', { key: 'ArrowDown' });
			return names() === 'BCA';
		})(), names());
		check('키보드 이동도 바로 저장된다', JSON.stringify(config.stored.manualOrder) === '["notes/B.md","notes/C.md","notes/A.md"]', JSON.stringify(config.stored.manualOrder));
		view.unload();
	}

	{
		// 1(4번). 입력칸 배경은 상태·변수라 DOM 으로는 안 잡힌다 — 규칙 모양을 직접 읽어 지킨다.
		// 프리뷰 실측 — 고치기 전: 높이 30 = 푸터 30 · 위 간격 0 · 폼필드 변수 #ffffff(호버에서 흰 네모)
		//              고친 뒤:   높이 24 · 위 간격 3 · 변수 transparent
		const raw = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
		const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
		const block = (selector) => {
			const at = css.indexOf(selector);
			return at === -1 ? '' : css.slice(at, css.indexOf('}', at));
		};
		const page = block('.bases-plus-pager-page {');
		const input = block('.bases-plus-pager-page .bases-plus-pager-input {');

		check('페이지 칸 안에서 폼 필드 배경 변수를 끈다', page.indexOf('--background-modifier-form-field: transparent') !== -1, page.trim());
		check('그 호버 변수까지 함께 끈다', page.indexOf('--background-modifier-form-field-hover: transparent') !== -1);
		check('입력칸이 푸터 높이를 다 쓰지 않는다', input.indexOf('height: var(--input-height)') === -1 && input.indexOf('--icon-s') !== -1, input.trim());
		check('편집 중임은 배경이 아니라 링으로 말한다', block('.bases-plus-pager-page .bases-plus-pager-input:focus').indexOf('--background-modifier-border-focus') !== -1);

		// 행·그룹 손잡이가 각자 표식으로 갈린다.
		check('행 손잡이는 행 표식이 없으면 안 그린다', css.indexOf('.bases-plus-view:not(.is-row-ordering) .bases-plus-row > .bases-plus-order-handle') !== -1);
		check('그룹 손잡이는 그룹 표식이 없으면 안 그린다', css.indexOf('.bases-plus-view:not(.is-group-ordering) .bases-plus-group-heading > .bases-plus-order-handle') !== -1);
	}

	console.log('\n[34] 그룹 값 순서 — 툴바 방향 반영');
	/**
	 * 마스터 실기동과 같은 모양을 세운다 — 값 하나짜리 그룹과 **조합 키**(값 여러 개)가 섞인 tags 열.
	 * 조합 키는 값 순서 목록에 없으므로 순위가 없다(F5).
	 */
	async function mountTagGroups(stored) {
		const props = ['file.name', 'note.tags'];
		const keys = [['a'], ['기획'], ['표'], ['기획', '표'], ['검토', 'a']];
		const { app } = makeApp('visible', null, { tags: 'tags' });
		const entries = keys.map((items, i) => makeEntry('N' + i, { 'note.tags': listValue(items) }));
		const mounted = await mount(app, entries, { stored: Object.assign({}, stored) }, null, props);

		mounted.render = (direction) => {
			// Bases 는 방향대로 정렬해 groupedData 를 준다 — 우리 계층은 그 위에 자기 규칙을 얹는다.
			const ordered = keys.slice().sort((x, y) => {
				const c = x.join(', ').localeCompare(y.join(', '));
				return direction === 'DESC' ? -c : c;
			});
			mounted.view.config.groupBy = { property: 'note.tags', direction };
			mounted.view.data = {
				data: entries,
				properties: props,
				groupedData: ordered.map((items) => ({
					key: listValue(items),
					hasKey: () => true,
					entries: [entries[keys.findIndex((k) => k.join() === items.join())]],
				})),
			};
			mounted.view.onDataUpdated();

			return headingEls(mounted.containerEl).map((el) => el.find('bases-plus-group-value').textContent);
		};

		return mounted;
	}

	resetStubs();
	{
		// 값 순서를 정해 두고 툴바 방향만 뒤집는다 — 마스터가 한 그 조작이다.
		const { view, render } = await mountTagGroups({
			listValueOrder: { 'note.tags': ['표', '기획', 'a'] },
		});

		const asc = render('ASC');
		check('A-Z 는 정한 값 순서대로 선다', asc.slice(0, 3).join('|') === '표|기획|a', asc.join('|'));
		// 순위가 없는 조합 키는 맨 뒤에 **사전순**이다(F5) — 쿼리 순서로 두면 방향에 따라 저 혼자 뒤집힌다.
		check('조합 키는 맨 뒤에 사전순으로 붙는다', asc.slice(3).join('|') === '검토, a|기획, 표', asc.join('|'));

		const desc = render('DESC');
		/*
		 * 2차 C 의 실체 — 예전에는 방향을 바꿔도 **순위가 있는 그룹은 그대로**였고 조합 키만 움직여
		 * "부분 반영" 으로 보였다(재현: 단일 14칸 고정 · 조합 6칸만 이동). 이제 통째로 뒤집힌다.
		 * 툴바에 오름·내림 표시가 남아 있는데 아무 일도 없으면 화면의 표시가 거짓말이 된다(F4).
		 */
		check('Z-A 는 정확한 역순이다', desc.join('|') === asc.slice().reverse().join('|'), desc.join('|'));
		// 가운데 항목은 뒤집어도 제자리라 판정에 못 쓴다 — 순위가 있는 그룹 중 끝쪽을 본다.
		check('순위가 있는 그룹도 함께 움직인다', asc.indexOf('표') !== desc.indexOf('표'), `${asc.indexOf('표')} -> ${desc.indexOf('표')}`);
		check('맨 앞이 실제로 바뀐다', asc[0] !== desc[0], `${asc[0]} -> ${desc[0]}`);
		view.unload();
	}

	resetStubs();
	{
		// 값 순서가 없으면 방향은 쿼리 순서 그대로다 — 우리가 끼어들 이유가 없다.
		const { view, render } = await mountTagGroups();
		const asc = render('ASC');
		const desc = render('DESC');

		check('값 순서가 없으면 쿼리 순서를 그대로 쓴다', asc.join('|') === desc.slice().reverse().join('|'), asc.join('|'));
		view.unload();
	}

	resetStubs();
	{
		/*
		 * 수동으로 끌어 둔 그룹 순서는 방향이 뒤집지 않는다 — `groupOrder` 는 사용자가 만든 **최종 배치**라
		 * 방향으로 다시 뒤집으면 방금 놓은 자리와 싸운다. 뒤집고 싶으면 끌면 된다.
		 */
		const { view, render } = await mountTagGroups({
			groupOrderEnabled: true,
			groupOrder: ['a', '표', '기획'],
			listValueOrder: { 'note.tags': ['표', '기획', 'a'] },
		});

		const asc = render('ASC');
		const desc = render('DESC');
		check('수동 순서가 값 순서를 이긴다', asc.slice(0, 3).join('|') === 'a|표|기획', asc.join('|'));
		check('수동 순서는 방향에 뒤집히지 않는다', desc.slice(0, 3).join('|') === 'a|표|기획', desc.join('|'));
		view.unload();
	}

	console.log('\n[22] unload 정리');
	resetStubs();
	{
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')]);
		const row = containerEl.findAll('bases-plus-row')[0];
		view.unload();

		check('뷰 루트를 컨테이너에서 뗀다', containerEl.find('bases-plus-view') === null);
		check('행 리스너를 푼다', row.listeners.length === 0);
	}

	await timelineTests();
	await calendarTests();
	await graphTests();
	await groupAddTests();
	await bundle1CalendarTests();
	await bundle4CalendarTests();
	await calendarTaskSpanTests();
	await calendarDoneOrderTests();
	await calendarTaskNoteTests();
	await calendarOverdueTests();
	await calendarTitleMoveTests();
	await tableFixTests();
	await colorTests();
	await bundle4Tests();
	await outlinkTests();
	await bundle5Tests();
	await columnWidthTests();
	await kanbanTests();
	await kanbanInlineEditTests();
	await kanbanBoardTests();
	await dragFixTests();
	await hiddenPoolTests();
	await i18nTests();
	await tableFix11Tests();
	await rootFolderGroupTests();
	await kanbanAddTests();
	await chipQaTests();
	await nameDropPropagationTests();
	await chipReeditTests();
	await groupSeedOptionTests();
	await listGroupSeedTests();
	await kanbanLineTests();
	await tableLineTests();
	await linkedEditTests();
	await kanbanRegroupTests();
	await nullItemSeedTests();
	await linkedAxisTests();
	await linkedOpenTests();
	await scorecardTests();
	await formulaFolderGroupTests();
	await groupByFirstTests();
	await reviewGroupTests();
	await beforeTitleTests();
	await editSurvivesUpdateTests();
	await calendarTaskOpenTests();
	await linkedNameWidthTests();
	await valueMenuTests();
	await nonNoteDateWriteTests();
	await lockedDateGestureTests();
	await extendedBarGestureTests();
	await writeGuardDirectTests();
	await optionGroupTests();
	await lintStyleTests();

	console.log(`\n결과 — 통과 ${pass} / 실패 ${failures.length}`);
	if (failures.length) { failures.forEach((f) => console.log('  - ' + f)); process.exit(1); }
}

// ── 타임라인 (2단계) ──────────────────────────────────────────────────────────────────
/** 왼쪽 판은 표 그 자체라 열 구성도 표와 같은 모양으로 둔다. */
const TL_PROPS = ['file.name', 'note.status'];
const TL_TYPES = { start: 'date', end: 'date', status: 'text' };
const UNIT_PX = 32;

/** `note.start`·`note.end` 는 날짜 값이다 — 뷰가 화면 글자가 아니라 값에서 날짜를 읽는 경로를 태운다. */
function tlEntry(name, start, end, status) {
	const values = { 'file.file': fileValue(name), 'note.status': textValue(status || '진행중') };
	if (start) values['note.start'] = dateValue(start);
	if (end) values['note.end'] = dateValue(end);
	return makeEntry(name, values);
}

async function mountTimeline(entries, stored, options) {
	const opts = options || {};
	const made = makeApp('visible', null, opts.types || TL_TYPES);
	const exported = require(BUNDLE);
	const PluginClass = exported.default || exported;
	const plugin = new PluginClass(made.app, { id: 'bases-plus' });
	await plugin.onload();

	const registration = plugin.basesViews.find((item) => item.id === 'bases-plus-timeline').registration;
	const containerEl = new FakeEl('div', 'bases-view');
	containerEl.addClass('is-loading');
	const properties = opts.properties || TL_PROPS;
	const config = makeConfig({ stored: Object.assign({ startDate: 'note.start', endDate: 'note.end' }, stored) });

	const view = registration.factory({ app: made.app }, containerEl);
	view.config = config;
	if (opts.groupBy) config.groupBy = opts.groupBy;
	view.allProperties = properties;
	view.data = new BasesQueryResult(entries, properties, (opts.data || {}).groupedData);
	// 첫 그리기 **전에** 치수를 심는 자리 — 하네스에는 레이아웃이 없어, 처음부터 화면 폭이 있는 뷰는 이것으로 흉내 낸다.
	if (opts.beforeRender) opts.beforeRender(containerEl);
	view.onDataUpdated();

	return Object.assign({ plugin, view, containerEl, config, registration, properties }, made);
}

const tlTracks = (containerEl) => containerEl.findAll('bases-plus-tl-track');
const tlBars = (containerEl) => containerEl.findAll('bases-plus-tl-bar');
const px = (el, name) => Math.round(parseFloat(el.style[name] || '0'));
const lastTierSeg = (containerEl) =>
	containerEl.findAll('bases-plus-tl-tier').filter((el) => el.hasClass('is-last'))[0].find('bases-plus-tl-seg');

async function timelineTests() {
	console.log('\n[37] 타임라인 — 등록·골격·옵션');
	resetStubs();
	{
		const { plugin, view, containerEl, registration } = await mountTimeline([
			tlEntry('Note A', '2026-08-10', '2026-08-12'),
			tlEntry('Note B', '2026-08-14', '2026-08-14'),
		]);

		check('registerBasesView 가 bases-plus-timeline 로 불린다', !!plugin.basesViews.find((v) => v.id === 'bases-plus-timeline'));
		check('is-loading 이 벗겨진다', !containerEl.hasClass('is-loading'));
		check('가로·세로 스크롤 주체가 하나다', !!containerEl.find('bases-plus-timeline'));
		check('머리에 코너와 축이 선다', !!containerEl.find('bases-plus-tl-corner') && !!containerEl.find('bases-plus-tl-axis'));
		check('열 헤더가 코너 바닥 줄에 들어간다', containerEl.find('bases-plus-th').parent.hasClass('bases-plus-tl-corner-cols'));
		check('행마다 왼쪽 판과 트랙이 한 쌍이다', containerEl.findAll('bases-plus-tl-label').length === containerEl.findAll('bases-plus-tl-track').length);
		check('셀은 왼쪽 판 안에 들어간다', containerEl.find('bases-plus-cell').parent.hasClass('bases-plus-tl-label'));
		check('판 경계 손잡이가 코너에 있다', containerEl.find('bases-plus-tl-divider').parent.hasClass('bases-plus-tl-corner'));

		const options = registration.options(makeConfig());
		const shape = options.map((o) => (o.type === 'group' ? `[${o.displayName}]` : o.key)).join(',');
		check(
			// 1.2 3차 — 묶음에 나눠 담았다. 묶지 않는 칸은 날짜 둘과 표의 열기 방식·그룹 대상 속성뿐이다(명세 H).
			'최상위 모양이 명세 H 그대로다',
			shape === 'startDate,endDate,openMode,groupValueProperty,[Display],[Items],[Order],[Links],[In progress]',
			shape
		);
		check(
			'칸 차례가 명세 H 그대로다',
			flatOptions(options).map((o) => o.key).join(',') ===
				'startDate,endDate,openMode,groupValueProperty,rowLimit,pageSize,groupSize,colorBy,barLabel1,barLabel2,barLabel3,barLabel,manualOrderEnabled,groupOrderEnabled,showOutlinks,showBacklinks,inProgressProperty,inProgressValue',
			flatOptions(options).map((o) => o.key).join(',')
		);
		check('날짜 속성 둘이 맨 위다', options[0].type === 'property' && options[1].type === 'property');
		view.unload();
	}

	console.log('\n[38] 시작 날짜 속성은 화면이 성립하는 조건이다');
	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10')], { startDate: '', endDate: '' });
		const noticeEl = containerEl.find('bases-plus-notice');

		check('둘 다 비면 안내 띠가 뜬다', !isHidden(noticeEl) && noticeEl.text === 'Choose a start date property to draw the timeline.', noticeEl.text);
		check('막대는 그리지 않는다', tlBars(containerEl).every((el) => isHidden(el)));
		view.unload();
	}

	console.log('\n[39] 축 — 층 구성과 눈금');
	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const tiers = containerEl.findAll('bases-plus-tl-tier').filter((el) => !isHidden(el));

		check('일 배율은 년·월·일 3층이다', tiers.length === 3, String(tiers.length));
		check('맨 아래 층만 is-last 다', tiers.filter((el) => el.hasClass('is-last')).length === 1);
		check('맨 아래 층 칸 폭이 32px 이다', px(tiers[2].find('bases-plus-tl-seg'), 'width') === UNIT_PX);
		check('위 층은 아래 칸을 묶어 넓다', px(tiers[1].find('bases-plus-tl-seg'), 'width') > UNIT_PX);
		check('오늘 칸 글자가 축에서 올라간다', containerEl.findAll('bases-plus-tl-seg-label').some((el) => el.hasClass('is-today')));
		view.unload();
	}

	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')], { timelineUnit: 'year' });
		const tiers = containerEl.findAll('bases-plus-tl-tier').filter((el) => !isHidden(el));

		check('년 배율은 1층이다', tiers.length === 1, String(tiers.length));
		check('년 배율 눈금은 96px 이다', px(tiers[0].find('bases-plus-tl-seg'), 'width') === 96);
		view.unload();
	}

	console.log('\n[40] 막대 — 기간·점 항목·빈 날짜');
	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([
			tlEntry('세 칸', '2026-08-10', '2026-08-12'),
			tlEntry('점 항목', '2026-08-14'),
			tlEntry('날짜 없음', null, null),
		]);
		const bars = tlBars(containerEl);
		const points = containerEl.findAll('bases-plus-tl-point');

		check('기간 막대 폭이 (일수 + 1) × 눈금이다', px(bars[0], 'width') === UNIT_PX * 3, bars[0].style.width);
		check('시작만 있으면 다이아몬드다', isHidden(bars[1]) && !isHidden(points[1]));
		check('기간 항목은 다이아몬드를 안 쓴다', isHidden(points[0]) && !isHidden(bars[0]));
		check('날짜가 없으면 트랙이 빈다', isHidden(bars[2]) && isHidden(points[2]));
		check('막대 하나가 손잡이 둘을 갖는다', bars[0].findAll('bases-plus-tl-bar-handle').length === 2);
		view.unload();
	}

	console.log('\n[41] 라벨 정박 — 보이는 구간 왼쪽 + 8px (확정 7)');
	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([tlEntry('아주 긴 항목 이름이라 막대를 넘친다', '2026-08-10', '2026-08-11')]);
		const scrollEl = containerEl.find('bases-plus-timeline');
		const barEl = tlBars(containerEl)[0];
		const labelEls = containerEl.findAll('bases-plus-tl-bar-label');

		check('라벨 요소는 행마다 1개다', labelEls.length === containerEl.findAll('bases-plus-tl-track').length);
		check('라벨이 막대 왼쪽 + 8px 에 선다', px(labelEls[0], 'left') === px(barEl, 'left') + 8, labelEls[0].style.left);

		// 가로로 스크롤해 막대 왼쪽이 판 밑으로 들어간 상태 — 이름은 **보이는 구간** 왼쪽에서 다시 시작한다.
		const barLeft = px(barEl, 'left');
		scrollEl.scrollLeft = barLeft + 40;
		scrollEl.clientWidth = 900;
		scrollEl.dispatch('scroll');
		check('스크롤하면 보이는 구간 왼쪽으로 붙는다', px(labelEls[0], 'left') === barLeft + 40 + 8, labelEls[0].style.left);

		// 막대가 통째로 화면 밖 — 이름도 함께 사라진다.
		scrollEl.scrollLeft = barLeft + 5000;
		scrollEl.dispatch('scroll');
		check('막대가 화면 밖이면 이름이 없다', isHidden(labelEls[0]));
		view.unload();
	}

	console.log('\n[42] 오늘 — 칸 배경 틴트 (트랙 배경 · 3차 4·6번 이후)');
	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const scrollEl = containerEl.find('bases-plus-timeline');

		// 오늘은 이제 **트랙의 배경**이다 — 자리만 변수로 알려 주고 그리는 것은 CSS 다.
		check('오늘 칸 자리를 변수로 알린다', /^-?\d+px$/.test(String(scrollEl.style['--bases-plus-tl-today-left'])), String(scrollEl.style['--bases-plus-tl-today-left']));
		// 행 전체를 덮는 요소는 없어졌다 — 그룹 헤딩 줄을 가로지를 수 있는 통로 자체를 없앴다.
		check('행을 가로지르는 틴트 요소가 없다', containerEl.find('bases-plus-tl-today') === null);
		view.unload();
	}

	console.log('\n[43] 끝단 드래그로 날짜 고치기');
	resetStubs();
	{
		const { view, containerEl, frontmatter } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const handleEl = containerEl.findAll('bases-plus-tl-bar-handle').filter((el) => el.hasClass('mod-end'))[0];

		handleEl.dispatch('pointerdown', { pointerId: 1, clientX: 100 });
		handleEl.dispatch('pointermove', { pointerId: 1, clientX: 100 + UNIT_PX * 2 });
		handleEl.dispatch('pointerup', { pointerId: 1, clientX: 100 + UNIT_PX * 2 });
		await wait();

		check('끝단을 두 칸 끌면 종료가 이틀 뒤다', frontmatter['notes/Note A.md'].end === '2026-08-14', JSON.stringify(frontmatter));
		check('시작은 건드리지 않는다', frontmatter['notes/Note A.md'].start === '2026-08-10');
		view.unload();
	}

	resetStubs();
	{
		const { view, containerEl, frontmatter } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const handleEl = containerEl.findAll('bases-plus-tl-bar-handle').filter((el) => el.hasClass('mod-end'))[0];

		handleEl.dispatch('pointerdown', { pointerId: 2, clientX: 200 });
		handleEl.dispatch('pointermove', { pointerId: 2, clientX: 200 - UNIT_PX * 9 });
		handleEl.dispatch('pointerup', { pointerId: 2, clientX: 200 - UNIT_PX * 9 });
		await wait();

		check('끝을 시작보다 앞으로 끌면 시작에서 멈춘다', frontmatter['notes/Note A.md'].end === '2026-08-10', JSON.stringify(frontmatter));
		view.unload();
	}

	resetStubs();
	{
		const { view, containerEl, frontmatter } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const barEl = tlBars(containerEl)[0];

		barEl.dispatch('pointerdown', { pointerId: 3, clientX: 100 });
		barEl.dispatch('pointermove', { pointerId: 3, clientX: 100 + UNIT_PX * 2 });
		barEl.dispatch('pointerup', { pointerId: 3, clientX: 100 + UNIT_PX * 2 });
		await wait();

		check('가운데를 끌면 기간을 유지한 채 통째로 이동한다', frontmatter['notes/Note A.md'].start === '2026-08-12' && frontmatter['notes/Note A.md'].end === '2026-08-14', JSON.stringify(frontmatter));
		view.unload();
	}

	resetStubs();
	{
		const { view, containerEl, frontmatter } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const barEl = tlBars(containerEl)[0];

		barEl.dispatch('pointerdown', { pointerId: 4, clientX: 100 });
		barEl.dispatch('pointermove', { pointerId: 4, clientX: 102 });
		barEl.dispatch('pointerup', { pointerId: 4, clientX: 102 });
		await wait();

		check('3px 미만이면 클릭이라 노트를 연다', Modal.instances.length === 1);
		check('클릭은 날짜를 쓰지 않는다', frontmatter['notes/Note A.md'] === undefined);
		if (Modal.instances[0]) Modal.instances[0].close();
		view.unload();
	}

	console.log('\n[44] 판 경계 폭 조절');
	resetStubs();
	{
		const { view, containerEl, config } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const dividerEl = containerEl.find('bases-plus-tl-divider');

		dividerEl.dispatch('pointerdown', { pointerId: 5, clientX: 320 });
		dividerEl.dispatch('pointerup', { pointerId: 5, clientX: 320 });
		check('끌지 않고 놓으면 저장하지 않는다', config.stored.timelineLabelWidth === undefined);

		dividerEl.dispatch('pointerdown', { pointerId: 6, clientX: 320 });
		dividerEl.dispatch('pointermove', { pointerId: 6, clientX: 420 });
		check('끄는 동안에는 저장하지 않는다', config.stored.timelineLabelWidth === undefined);
		dividerEl.dispatch('pointerup', { pointerId: 6, clientX: 420 });
		check('놓을 때 한 번 저장한다', config.stored.timelineLabelWidth === 420, String(config.stored.timelineLabelWidth));

		dividerEl.dispatch('pointerdown', { pointerId: 7, clientX: 420 });
		dividerEl.dispatch('pointermove', { pointerId: 7, clientX: 0 });
		dividerEl.dispatch('pointerup', { pointerId: 7, clientX: 0 });
		check('하한 아래로는 안 줄어든다', config.stored.timelineLabelWidth === 40, String(config.stored.timelineLabelWidth));
		view.unload();
	}

	console.log('\n[45] 줌 — 배율 전환');
	resetStubs();
	{
		const { view, containerEl, config } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const tools = containerEl.findAll('bases-plus-tl-tool');
		const zoomOut = tools[0];
		const zoomIn = tools[1];

		check('푸터에 줌·오늘 컨트롤이 선다', tools.length >= 4);
		check('지금 배율을 글자로 알린다', containerEl.find('bases-plus-tl-unit').text === 'Day');

		// 주와 달 사이가 3배 넘게 벌어져 중간이 없던 것이 1차 15번이다 — 같은 단위에 넓은 단계를 하나씩 더 뒀다.
		zoomOut.dispatch('click');
		check('한 단계 줌 아웃하면 넓은 주 배율이다', config.stored.timelineUnit === 'week-wide', String(config.stored.timelineUnit));
		check('배율 글자가 넓은 단계임을 알린다', containerEl.find('bases-plus-tl-unit').text === 'Week +');
		check('넓은 주 눈금은 64px 이다', px(lastTierSeg(containerEl), 'width') === 64);

		zoomOut.dispatch('click');
		check('한 단계 더 줄이면 기본 주 배율이다', config.stored.timelineUnit === 'week');
		check('기본 주 눈금은 명세 폭 40px 그대로다', px(lastTierSeg(containerEl), 'width') === 40);

		zoomIn.dispatch('click');
		zoomIn.dispatch('click');
		check('줌 인하면 일 배율로 돌아온다', config.stored.timelineUnit === 'day');

		// 단계 사다리가 하루당 px 기준으로 단조 감소해야 확대·축소가 뒤집히지 않는다.
		const ladder = ['day', 'week-wide', 'week', 'month-wide', 'month', 'quarter', 'year'];
		const seen = [];
		for (const id of ladder) {
			view.config.set('timelineUnit', id);
			view.onDataUpdated();
			seen.push(px(lastTierSeg(containerEl), 'width'));
		}
		check('줌 단계가 7개다 (주·달에 하나씩 더)', seen.length === 7);
		check('단계 폭이 명세값을 지킨다', seen.join(',') === '32,64,40,96,56,72,96', seen.join(','));
		view.unload();
	}

	resetStubs();
	{
		// 주 배율에서 `8월 3일` 같은 라벨이 40px 칸을 넘어 겹쳤다(마스터 1차 15번).
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')], { timelineUnit: 'week' });
		const labels = containerEl.findAll('bases-plus-tl-tier').filter((el) => el.hasClass('is-last'))[0].findAll('bases-plus-tl-seg-label');
		const filled = labels.filter((el) => el.text !== '');

		check('좁은 칸에서는 글자를 솎아 낸다', filled.length < labels.length, `${filled.length}/${labels.length}`);
		check('솎아 내도 칸(격자)은 그대로다', labels.length >= 14);
		view.unload();
	}

	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')], { timelineUnit: 'week-wide' });
		const labels = containerEl.findAll('bases-plus-tl-tier').filter((el) => el.hasClass('is-last'))[0].findAll('bases-plus-tl-seg-label');

		check('넓은 주 배율에서는 전부 글자가 선다', labels.every((el) => el.text !== ''));
		view.unload();
	}

	resetStubs();
	{
		const { view, containerEl, config } = await mountTimeline([tlEntry('Note A', '2026-08-10')], { timelineUnit: 'year' });
		containerEl.findAll('bases-plus-tl-tool')[0].dispatch('click');
		check('가장 성긴 배율에서는 더 줌 아웃되지 않는다', config.stored.timelineUnit === 'year');
		view.unload();
	}

	console.log('\n[46] 상태·태그별 막대 색 (확정 8)');
	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const paletteEl = containerEl.findAll('bases-plus-tl-tool')[2];

		// 2026-08-28 개정 — 기본 색을 고를 자리가 이 대화상자뿐이라 `Color by` 가 비어도 단추는 선다(공통-2).
		check('Color by 가 비어도 색 버튼은 선다', !isHidden(paletteEl));
		check('색을 안 켠 막대에는 색 표식이 없다', !tlBars(containerEl)[0].hasClass('is-tinted'));
		check('색을 안 켠 막대는 색 변수도 비어 있다', !tlBars(containerEl)[0].style['--bases-plus-tl-color'], String(tlBars(containerEl)[0].style['--bases-plus-tl-color']));

		paletteEl.dispatch('click');
		const emptyModal = Modal.instances[Modal.instances.length - 1];
		check('Color by 가 비면 기본 색 줄만 있다', emptyModal.contentEl.findAll('bases-plus-bar-color-item').length === 1, String(emptyModal.contentEl.findAll('bases-plus-bar-color-item').length));
		check('값 목록 자리에는 Color by 안내가 뜬다', emptyModal.contentEl.find('bases-plus-bar-color-empty').text.indexOf('Color by') !== -1, emptyModal.contentEl.find('bases-plus-bar-color-empty').text);
		view.unload();
	}

	resetStubs();
	{
		const { view, containerEl } = await mountTimeline(
			[
				tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중'),
				tlEntry('Note B', '2026-08-13', '2026-08-14', '완료'),
			],
			{ colorBy: 'note.status' }
		);
		const bars = tlBars(containerEl);
		const paletteEl = containerEl.findAll('bases-plus-tl-tool')[2];

		check('Color by 를 켜면 색 버튼이 뜬다', !isHidden(paletteEl));
		check('색을 켠 막대는 채움이 바뀐다', bars[0].hasClass('is-tinted') && bars[1].hasClass('is-tinted'));
		check('값마다 팔레트 자리가 다르다', bars[0].style['--bases-plus-tl-color'] !== bars[1].style['--bases-plus-tl-color'], `${bars[0].style['--bases-plus-tl-color']} / ${bars[1].style['--bases-plus-tl-color']}`);
		check('색표는 그래프 뷰와 같은 변수를 쓴다', String(bars[0].style['--bases-plus-tl-color']).indexOf('--bases-plus-series-') !== -1);

		paletteEl.dispatch('click');
		const modal = Modal.instances[Modal.instances.length - 1];
		check('색 대화상자가 열린다', !!modal && modal.isOpen);
		// 2026-08-28 개정 — 팔레트가 아홉 칸이다(1.1 타임라인-4). 값 줄은 목록 안에서 센다(맨 위 기본 색 줄과 구분).
		check('값마다 9색 스와치가 선다', modal.contentEl.find('bases-plus-bar-color-list').findAll('bases-plus-bar-color-item')[0].findAll('bases-plus-bar-color-swatch').length === 9,
			String(modal.contentEl.find('bases-plus-bar-color-list').findAll('bases-plus-bar-color-item')[0].findAll('bases-plus-bar-color-swatch').length));
		view.unload();
	}

	resetStubs();
	{
		const { view, containerEl } = await mountTimeline(
			[tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중')],
			{ colorBy: 'note.status', barColors: { 진행중: 5 } }
		);

		check('저장된 매핑이 자동 배정을 이긴다', tlBars(containerEl)[0].style['--bases-plus-tl-color'] === 'var(--bases-plus-series-5)', String(tlBars(containerEl)[0].style['--bases-plus-tl-color']));
		view.unload();
	}

	console.log('\n[48] 항목 추가');
	resetStubs();
	{
		const entries = [tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중')];
		const mounted = await mountTimeline(entries, {}, {
			groupBy: { property: 'note.status', direction: 'ASC' },
			data: { groupedData: [{ key: textValue('진행중'), hasKey: () => true, entries }] },
		});
		const addEl = mounted.containerEl.find('bases-plus-group-add');

		check('그룹 헤딩 오른쪽 끝에 + 가 있다', !!addEl);
		check('그룹이 있으면 푸터 + 는 감춘다', isHidden(mounted.containerEl.findAll('bases-plus-tl-tool')[3]));

		addEl.dispatch('click');
		// `+` 는 만들 종류 메뉴를 띄운다(공통-6) — 마크다운을 고른다.
		chooseAddKind(0);
		await wait();
		check('그 그룹의 값을 심어 만든다', BasesView.created.length === 1 && BasesView.created[0].frontmatter.status === '진행중', JSON.stringify(BasesView.created));
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		check('그룹이 없으면 푸터 왼쪽 끝에 하나 둔다', !isHidden(mounted.containerEl.findAll('bases-plus-tl-tool')[3]));

		mounted.containerEl.findAll('bases-plus-tl-tool')[3].dispatch('click');
		await wait();
		check('그룹이 없으면 값을 심지 않는다', BasesView.created.length === 1 && Object.keys(BasesView.created[0].frontmatter).length === 0);
		mounted.view.unload();
	}

	console.log('\n[49] 계승 — 표의 기능이 그대로 산다');
	resetStubs();
	{
		const entries = [
			tlEntry('Note A', '2026-08-10', '2026-08-12'),
			tlEntry('Note B', '2026-08-13', '2026-08-14'),
			tlEntry('Note C', '2026-08-15', '2026-08-16'),
		];
		const { view, containerEl } = await mountTimeline(entries, { rowLimit: 'pages', pageSize: '2' });

		check('페이징이 그대로 선다', visibleRowEls(containerEl).length === 2);
		check('푸터 페이저가 있다', pagerTextOf(containerEl.find('bases-plus-footer-bar')) === '1 / 2');
		check('푸터는 페이저가 없어도 붙어 있다 (줌 컨트롤 때문)', !!containerEl.find('bases-plus-tl-tools'));
		view.unload();
	}

	resetStubs();
	{
		const entries = [tlEntry('Note A', '2026-08-10', '2026-08-12'), tlEntry('Note B', '2026-08-13', '2026-08-14')];
		const { view, containerEl } = await mountTimeline(entries, { manualOrderEnabled: true });

		check('수동 순서 손잡이가 그대로 있다', containerEl.findAll('bases-plus-order-handle').length >= 2);
		// 자리는 CSS `order` 가 잡는다 — DOM 에서는 표와 같이 **내용 뒤**에 붙는다(C2 함정과 같은 규칙).
		const rowChildren = containerEl.find('bases-plus-row').children;
		check('손잡이는 DOM 상 내용 뒤에 붙는다', rowChildren[rowChildren.length - 1].hasClass('bases-plus-order-handle'));
		view.unload();
	}

	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		clickName(containerEl);
		await wait();
		check('이름 링크로 여는 경로가 그대로다', Modal.instances.length === 1);
		if (Modal.instances[0]) Modal.instances[0].close();
		view.unload();
	}

	console.log('\n[52] 실기동 1차 요청 — 빈 트랙 클릭·점 항목 드래그·막대 글자');
	resetStubs();
	{
		// 날짜가 없는 행의 빈 트랙을 누르면 그 자리 날짜로 시작이 잡힌다(요청 1번).
		const { view, containerEl, frontmatter } = await mountTimeline([tlEntry('빈 행', null, null)]);
		const trackEl = tlTracks(containerEl)[0];

		trackEl.dispatch('click', { button: 0, clientX: 32 * 3 });
		await wait();
		const written = frontmatter['notes/빈 행.md'];
		check('빈 트랙을 누르면 시작이 잡힌다', !!written && /^\d{4}-\d{2}-\d{2}$/.test(written.start), JSON.stringify(written));
		check('말하지 않은 종료는 만들지 않는다', !!written && written.end === undefined);
		view.unload();
	}

	resetStubs();
	{
		// 막대가 있는 트랙에서는 막대가 클릭을 받는다 — 빈자리 클릭이 날짜를 덮어쓰지 않는다.
		const { view, containerEl, frontmatter } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		tlTracks(containerEl)[0].dispatch('click', { button: 0, clientX: 400 });
		await wait();
		check('막대가 있는 트랙은 클릭으로 날짜를 덮지 않는다', frontmatter['notes/Note A.md'] === undefined);
		view.unload();
	}

	resetStubs();
	{
		// 시작=종료(다이아몬드)도 끝을 끌어 기간으로 늘릴 수 있어야 한다(요청 2번).
		const { view, containerEl, frontmatter } = await mountTimeline([tlEntry('점', '2026-08-10', '2026-08-10')]);
		const handleEl = containerEl.findAll('bases-plus-tl-point-handle').filter((el) => el.hasClass('mod-end'))[0];

		check('점 항목에 끝단 손잡이가 있다', !!handleEl);
		handleEl.dispatch('pointerdown', { pointerId: 11, clientX: 100 });
		handleEl.dispatch('pointermove', { pointerId: 11, clientX: 100 + UNIT_PX * 3 });
		handleEl.dispatch('pointerup', { pointerId: 11, clientX: 100 + UNIT_PX * 3 });
		await wait();
		check('점의 끝을 끌면 기간이 된다', frontmatter['notes/점.md'].end === '2026-08-13', JSON.stringify(frontmatter));
		view.unload();
	}

	resetStubs();
	{
		// 시작만 있는 항목을 통째로 옮겼다고 종료를 새로 만들지는 않는다.
		const { view, containerEl, frontmatter } = await mountTimeline([tlEntry('시작만', '2026-08-10', null)]);
		const pointEl = containerEl.findAll('bases-plus-tl-point')[0];

		pointEl.dispatch('pointerdown', { pointerId: 12, clientX: 100 });
		pointEl.dispatch('pointermove', { pointerId: 12, clientX: 100 + UNIT_PX * 2 });
		pointEl.dispatch('pointerup', { pointerId: 12, clientX: 100 + UNIT_PX * 2 });
		await wait();
		check('점을 옮기면 시작만 바뀐다', frontmatter['notes/시작만.md'].start === '2026-08-12');
		check('없던 종료가 생기지 않는다', frontmatter['notes/시작만.md'].end === undefined, JSON.stringify(frontmatter));
		view.unload();
	}

	resetStubs();
	{
		// 막대 글자를 파일 이름 대신 다른 속성으로 — 이제 **여러 개**를 받는다(3차 요청).
		const label = (containerEl) => containerEl.find('bases-plus-tl-bar-label').text;
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중')], {
			barLabel: ['note.status'],
		});
		check('Bar label 을 정하면 그 속성 값이 막대 글자다', label(containerEl) === '진행중');

		view.config.set('barLabel', ['note.status', 'note.start']);
		view.onDataUpdated();
		check('여러 속성을 이어 붙인다', label(containerEl) === '진행중 · 2026-08-10', label(containerEl));

		view.config.set('barLabel', ['note.없는속성', 'note.status']);
		view.onDataUpdated();
		check('빈 값은 건너뛰고 구분자도 안 남긴다', label(containerEl) === '진행중', label(containerEl));

		view.config.set('barLabel', null);
		view.onDataUpdated();
		check('비우면 파일 이름으로 돌아온다', label(containerEl) === 'Note A');

		view.config.set('barLabel', ['note.없는속성']);
		view.onDataUpdated();
		check('전부 비면 파일 이름으로 떨어진다', label(containerEl) === 'Note A');

		// 예전 단일 저장값(문자열)도 그대로 읽는다 — `property` 옵션으로 저장된 `.base` 가 조용히 안 꺼지게.
		view.config.set('barLabel', 'note.status');
		view.onDataUpdated();
		check('예전 문자열 저장값도 읽는다', label(containerEl) === '진행중', label(containerEl));
		view.unload();
	}

	resetStubs();
	{
		const { view, registration } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const option = flatOptions(registration.options(makeConfig())).find((o) => o.key === 'barLabel');
		check('Bar label 은 여러 줄을 받는 종류다', option.type === 'multitext', option.type);
		view.unload();
	}

	console.log('\n[52b] 막대 글자 고르기 칸 셋 — 예전 글자 칸 값도 그대로 읽는다 (1.2 요구 34)');
	resetStubs();
	{
		const { view, registration, config } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const options = flatOptions(registration.options(config));
		const picks = ['barLabel1', 'barLabel2', 'barLabel3'].map((key) => options.find((o) => o.key === key));
		check('고르기 칸이 셋이다', picks.every((o) => !!o && o.type === 'property'), JSON.stringify(picks.map((o) => o && o.type)));
		check('이름은 Bar label 1·2·3 이다', picks.map((o) => o && o.displayName).join('|') === 'Bar label 1|Bar label 2|Bar label 3', picks.map((o) => o && o.displayName).join('|'));
		const legacy = options.find((o) => o.key === 'barLabel');
		check('예전 글자 칸은 값이 없으면 감춘다', !!legacy && typeof legacy.shouldHide === 'function' && legacy.shouldHide() === true);
		config.set('barLabel', ['note.status']);
		const hidden = () => (legacy && typeof legacy.shouldHide === 'function' ? legacy.shouldHide() : null);
		check('예전 칸에 값이 있고 고르기 칸이 비면 보인다(그 값이 쓰이는 중이다)', hidden() === false);
		config.set('barLabel2', 'note.start');
		check('고르기 칸을 하나라도 정하면 예전 칸은 다시 감춘다(쓰이지 않는다)', hidden() === true);
		view.unload();
	}

	resetStubs();
	{
		stub.setLanguage('ko');
		const { view, registration, config } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const names = flatOptions(registration.options(config)).filter((o) => /^barLabel/.test(o.key)).map((o) => o.displayName);
		check('한국어 이름', names.join('|') === '막대 글자 1|막대 글자 2|막대 글자 3|막대 글자 (예전 글자 칸)', names.join('|'));
		view.unload();
	}

	resetStubs();
	{
		const label = (containerEl) => containerEl.find('bases-plus-tl-bar-label').text;
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중')], {
			barLabel1: 'note.status',
		});
		check('고른 속성의 값이 막대 글자다', label(containerEl) === '진행중', label(containerEl));

		view.config.set('barLabel2', 'note.start');
		view.onDataUpdated();
		check('셋까지 차례대로 이어 붙인다', label(containerEl) === '진행중 · 2026-08-10', label(containerEl));

		view.config.set('barLabel1', null);
		view.onDataUpdated();
		check('빈 칸은 건너뛴다(둘째만 정해도 된다)', label(containerEl) === '2026-08-10', label(containerEl));

		view.config.set('barLabel', ['note.status']);
		view.onDataUpdated();
		check('고르기 칸이 예전 글자 칸을 이긴다', label(containerEl) === '2026-08-10', label(containerEl));

		view.config.set('barLabel2', null);
		view.onDataUpdated();
		check('고르기 칸을 모두 비우면 예전 글자 칸 값으로 돌아간다(쓰던 base 그대로)', label(containerEl) === '진행중', label(containerEl));
		view.unload();
	}

	console.log('\n[52c] 왼쪽 판 안 가로 스크롤 — 넘칠 때만 띠가 서고, 판 위 가로 휠이 판만 민다 (1.2 요구 32)');
	resetStubs();
	{
		// 하네스에는 레이아웃이 없다 — 열 머리 칸의 폭과 머리 줄 폭을 실물처럼 심는다(열 둘 × 150 = 300, 판 안 200 → 100 넘침).
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const strip = containerEl.find('bases-plus-tl-pane-scroll');
		const scrollEl = containerEl.find('bases-plus-timeline');
		check('넘치지 않으면 띠가 없다(지금 화면 그대로)', !!strip && isHidden(strip));
		check('넘치지 않으면 밀기 표식도 없다', !scrollEl.hasClass('is-pane-scrolled'));
		// 띠가 없는 코드(고치기 전)로 대조할 때 예외로 터지지 않고 빨개지게 한다.
		if (!strip) { view.unload(); } else {

		const cols = containerEl.find('bases-plus-tl-corner-cols');
		cols.clientWidth = 200;
		cols.children.filter((el) => el.hasClass('bases-plus-th')).forEach((el) => { el.offsetWidth = 150; });
		strip.scrollLeft = 0;
		view.onDataUpdated();
		check('넘치면 띠가 선다', !isHidden(strip));
		check('띠 안쪽 폭은 판 폭 + 넘친 만큼이다', strip.find('bases-plus-tl-pane-spacer').style.width === '420px', String(strip.find('bases-plus-tl-pane-spacer').style.width));

		const cellEl = containerEl.find('bases-plus-tl-label').find('bases-plus-cell');
		const wheel = scrollEl.dispatch('wheel', { deltaX: 30, deltaY: 0, target: cellEl });
		check('판 위 가로 휠은 판을 민다', scrollEl.style['--bases-plus-tl-pane-scroll'] === '30px' && scrollEl.hasClass('is-pane-scrolled'), String(scrollEl.style['--bases-plus-tl-pane-scroll']));
		check('그 휠은 우리가 받는다(타임라인으로 안 간다)', wheel.defaultPrevented === true);
		check('띠도 같은 자리다(띠가 정본)', strip.scrollLeft === 30, String(strip.scrollLeft));

		const atEnd = scrollEl.dispatch('wheel', { deltaX: 500, deltaY: 0, target: cellEl });
		check('넘친 만큼에서 멈춘다', scrollEl.style['--bases-plus-tl-pane-scroll'] === '100px', String(scrollEl.style['--bases-plus-tl-pane-scroll']));
		check('(그 휠도 받았다)', atEnd.defaultPrevented === true);
		/*
		 * 1.2 2차 확인 — "왼쪽 판 아래 가 스크롤이 끝까지 가면 타임라인도 같이 움직인다 → 왼쪽 판 스크롤은 거기서만". 전에는 끝에서
		 * 바깥으로 넘겼다(겹친 스크롤의 기본 동작). 이제 판 위 가로 몸짓은 끝에서도 판이 갖는다 — 넘기지 않고 받아서 버린다.
		 */
		const chained = scrollEl.dispatch('wheel', { deltaX: 40, deltaY: 0, target: cellEl });
		check('끝에서 더 굴려도 바깥(날짜 트랙)으로 넘기지 않는다 — 판이 받는다', chained.defaultPrevented === true && scrollEl.style['--bases-plus-tl-pane-scroll'] === '100px', String(scrollEl.style['--bases-plus-tl-pane-scroll']));

		/*
		 * 세로만인 휠은 손대지 않는다(브라우저 그대로). 세로가 주인인 비스듬한 휠(트랙패드)은 가로 몫을 날짜 트랙에 안 보내려고 막고,
		 * 세로 몫만 우리가 굴린다 — 판도 안 민다(리드 결정 — 판 위 가로 몫은 언제나 판의 것, 교차 검토 팀 기본값 4).
		 */
		const vertical = scrollEl.dispatch('wheel', { deltaX: 0, deltaY: 30, target: cellEl });
		check('판 위 세로 휠은 막지 않는다', vertical.defaultPrevented !== true);
		scrollEl.scrollHeight = 1000;
		scrollEl.clientHeight = 200;
		scrollEl.scrollTop = 0;
		scrollEl.scrollLeft = 300;
		const diagonal = scrollEl.dispatch('wheel', { deltaX: -3, deltaY: 30, target: cellEl });
		check('세로가 주인인 비스듬한 휠 — 막아서 가로 몫이 날짜 트랙으로 안 간다, 판도 안 민다', diagonal.defaultPrevented === true && scrollEl.scrollLeft === 300 && scrollEl.style['--bases-plus-tl-pane-scroll'] === '100px', `${diagonal.defaultPrevented} / ${scrollEl.scrollLeft} / ${scrollEl.style['--bases-plus-tl-pane-scroll']}`);
		check('그 휠의 세로 몫은 우리가 굴린다', scrollEl.scrollTop === 30, String(scrollEl.scrollTop));

		const trackEl = containerEl.find('bases-plus-tl-track');
		strip.scrollLeft = 0;
		strip.dispatch('scroll');
		const before = scrollEl.dispatch('wheel', { deltaX: -40, deltaY: 0, target: cellEl });
		check('앞 끝에서 더 굴려도 넘기지 않는다', before.defaultPrevented === true && scrollEl.style['--bases-plus-tl-pane-scroll'] === '0px', String(scrollEl.style['--bases-plus-tl-pane-scroll']));
		const shifted = scrollEl.dispatch('wheel', { deltaX: 0, deltaY: 30, shiftKey: true, target: cellEl });
		check('Shift+휠(세로 값)은 가로로 읽어 판을 민다', shifted.defaultPrevented === true && scrollEl.style['--bases-plus-tl-pane-scroll'] === '30px', String(scrollEl.style['--bases-plus-tl-pane-scroll']));
		strip.scrollLeft = 0;
		strip.dispatch('scroll');
		const onTrack = scrollEl.dispatch('wheel', { deltaX: 30, deltaY: 0, target: trackEl });
		check('트랙 위 가로 휠은 지금처럼 타임라인 몫이다', onTrack.defaultPrevented !== true && scrollEl.style['--bases-plus-tl-pane-scroll'] === '0px', String(scrollEl.style['--bases-plus-tl-pane-scroll']));

		cols.clientWidth = 400;
		view.onDataUpdated();
		check('넘침이 없어지면 띠가 사라지고 밀기가 0 이다', isHidden(strip) && scrollEl.style['--bases-plus-tl-pane-scroll'] === '0px' && !scrollEl.hasClass('is-pane-scrolled'));
		// 리드 결정 — 띠가 없어 밀 판이 없어도 판 위 가로 몸짓은 판의 것이다(받아서 버린다). 머리의 왼쪽 위 칸·손잡이 열도 판이다.
		const unscrollable = scrollEl.dispatch('wheel', { deltaX: 30, deltaY: 0, target: cellEl });
		check('판이 넘치지 않아도 판 위 가로 휠은 날짜 트랙으로 안 간다', unscrollable.defaultPrevented === true && scrollEl.style['--bases-plus-tl-pane-scroll'] === '0px', String(scrollEl.style['--bases-plus-tl-pane-scroll']));
		const corner = scrollEl.dispatch('wheel', { deltaX: 30, deltaY: 0, target: containerEl.find('bases-plus-tl-corner') });
		check('머리의 왼쪽 위 칸에서도 같다', corner.defaultPrevented === true);
		const afterAll = scrollEl.dispatch('wheel', { deltaX: 30, deltaY: 0, target: trackEl });
		check('(그대로) 날짜 트랙 위 가로 휠은 지금처럼 날짜 트랙 몫이다', afterAll.defaultPrevented !== true);
		view.unload();
		}
	}

	console.log('\n[52d] 판 위 느린 가로 몸짓 — 판이 정수 px 로만 밀려도 못 민 나머지를 모아 값만큼 쌓는다(쉬거나 방향이 바뀌면 버린다)');
	resetStubs();
	{
		/*
		 * 판은 정수 px 로 민다. 느린 몸짓(한 번 1 미만 — 맥 트랙패드의 느린 끝)을 그대로 반올림하면 0.4 는 멎고 0.75 는 1 로 부풀었다.
		 * 알약 칸·세로 굴리기의 같은 꼴(브라우저가 넣는 값을 기기 픽셀로 맞춘다)은 레이아웃이 있어야 보여 실브라우저 `timeline-pane-slow-swipe`.
		 */
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const scrollEl = containerEl.find('bases-plus-timeline');
		const strip = containerEl.find('bases-plus-tl-pane-scroll');
		const cols = containerEl.find('bases-plus-tl-corner-cols');
		cols.clientWidth = 200;
		cols.children.filter((el) => el.hasClass('bases-plus-th')).forEach((el) => { el.offsetWidth = 150; });
		strip.scrollLeft = 0;
		view.onDataUpdated();
		const cellEl = containerEl.find('bases-plus-tl-label').find('bases-plus-cell');
		const pane = () => scrollEl.style['--bases-plus-tl-pane-scroll'];
		let at = 1000;
		const wheel = (dx, gap) => { at += gap === undefined ? 10 : gap; return scrollEl.dispatch('wheel', { deltaX: dx, deltaY: 0, target: cellEl, timeStamp: at }); };

		for (let i = 0; i < 20; i++) wheel(0.4);
		check('한 번 0.4 를 스무 번 — 판이 8px 밀린다(반올림으로 멎지 않는다)', pane() === '8px', String(pane()));
		for (let i = 0; i < 20; i++) wheel(0.75);
		check('한 번 0.75 를 스무 번 — 판이 15px 더 밀린다(1 로 부풀지 않는다)', pane() === '23px', String(pane()));

		// 잠시 멈추면 새 몸짓이다 — 모아 둔 나머지를 버린다. 방향이 바뀌어도 버린다.
		wheel(0.4);
		wheel(0.4, 500);
		check('쉬었다 온 몸짓은 앞 나머지를 더하지 않는다(0.4 둘 — 그대로)', pane() === '23px', String(pane()));
		// 지금 나머지는 +0.4 다. 버리면 −0.4 둘이 −0.8 이라 한 칸 뒤로, 안 버리면 +0.4 에 먹혀 그대로다.
		wheel(-0.4);
		wheel(-0.4);
		check('방향이 바뀌면 앞 나머지를 버린다(−0.4 둘 — 한 칸 뒤로)', pane() === '22px', String(pane()));
		view.unload();
	}

	console.log('\n[53] 축이 화면을 채운다 (1차 요청 3번 — base 직접 열기의 빈 띠)');
	resetStubs();
	{
		/*
		 * 표본은 **오늘 근처 사흘**이라야 한다. 축은 데이터 범위와 오늘을 함께 덮으므로, 고정 날짜를 쓰면
		 * 오늘이 그 자리에서 멀어질수록 데이터만으로 잡는 폭이 저절로 넓어진다 — 화면을 넓혀도 더 안
		 * 길어지는 날이 오고 검사의 뜻이 죽는다(2026-08-10 표본은 2026-09-17 부터 그랬다).
		 */
		const isoFromToday = (n) => { const at = todayDate(); at.setDate(at.getDate() + n); return isoOf(at); };
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', isoFromToday(0), isoFromToday(2))]);
		const scrollEl = containerEl.find('bases-plus-timeline');
		const narrow = Math.round(parseFloat(scrollEl.style['--bases-plus-tl-axis-width']));

		scrollEl.clientWidth = 1600;
		view.onDataUpdated();
		const wide = Math.round(parseFloat(scrollEl.style['--bases-plus-tl-axis-width']));

		check('화면이 넓어지면 축도 그만큼 길어진다', wide >= 1600 - 320, String(wide));
		check('데이터만으로 잡던 폭보다 길다', wide > narrow, `${narrow} -> ${wide}`);
		view.unload();
	}

	console.log('\n[53b] 축 끝 뒤에 화면 한 폭, 끝에 닿으면 한 폭 더 (1.2 요구 33 — 무한 스크롤)');
	resetStubs();
	{
		/*
		 * 표본은 **오늘보다 한 달 앞**이다 — 축은 데이터와 오늘을 함께 덮어, 데이터가 오늘 근처면 길이가 최소 눈금(14)에 걸려
		 * 여유가 그만큼 가려진다. 한 달 앞이면 데이터 길이가 늘 최소보다 길어 날짜가 바뀌어도 뜻이 같다.
		 */
		const isoFromToday = (n) => { const at = todayDate(); at.setDate(at.getDate() + n); return isoOf(at); };
		const { view, containerEl, config } = await mountTimeline([tlEntry('Note A', isoFromToday(-30), isoFromToday(-28))]);
		const scrollEl = containerEl.find('bases-plus-timeline');
		const axis = () => Math.round(parseFloat(scrollEl.style['--bases-plus-tl-axis-width']));
		const todayLeft = () => scrollEl.style['--bases-plus-tl-today-left'];
		const bare = axis();
		const bareToday = parseFloat(todayLeft());

		// 판 320 + 트랙 640 — 화면 한 폭은 일 배율(32px)로 20칸이다.
		scrollEl.clientWidth = 320 + 640;
		view.onDataUpdated();
		const padded = axis();
		/*
		 * 1.2 2차 확인부터 **앞쪽에도** 같은 한 폭이 붙는다("왼쪽으로도 무한으로" — [53e]). 앞에 붙은 폭은 원점을 그만큼 당겨 오늘 자리가
		 * 그만큼 밀리는 것으로 재고, 뒤에 붙은 폭은 늘어난 전체에서 그것을 뺀 나머지로 잰다.
		 */
		const head = parseFloat(todayLeft()) - bareToday;
		check('축 앞에 화면 한 폭(20칸)이 붙는다 — 원점이 그만큼 당겨진다', head === 640, `오늘 자리 ${bareToday} -> ${todayLeft()}`);
		check('축 끝 뒤에 화면 한 폭(20칸)이 붙는다', padded - bare - head === 640, `${bare} -> ${padded} (앞 ${head})`);
		const today = todayLeft();

		// 오른쪽 끝까지 민다 → 한 폭 더.
		scrollEl.scrollWidth = 320 + padded;
		scrollEl.scrollLeft = scrollEl.scrollWidth - scrollEl.clientWidth;
		scrollEl.dispatch('scroll');
		check('끝에 닿으면 한 폭 더 늘어난다', axis() - padded === 640, `${padded} -> ${axis()}`);
		check('원점은 그대로다(오늘 자리가 같다 — 보던 화면이 안 밀린다)', todayLeft() === today, `${today} -> ${todayLeft()}`);

		// 끝이 아니면 늘지 않는다.
		const grown = axis();
		scrollEl.scrollWidth = 320 + grown;
		scrollEl.scrollLeft = 100;
		scrollEl.dispatch('scroll');
		check('끝이 아니면 늘지 않는다', axis() === grown, `${grown} -> ${axis()}`);
		check('늘린 만큼은 저장하지 않는다(보는 자리)', Object.keys(config.stored).every((key) => !/tail|screen/i.test(key)), Object.keys(config.stored).join(','));
		view.unload();
	}

	console.log('\n[53c] 트랙이 눈금 하나도 안 보이면 늘리지 않고, 늘리기는 열 번까지 (교차 검토 지적 1·3)');
	resetStubs();
	{
		const isoFromToday = (n) => { const at = todayDate(); at.setDate(at.getDate() + n); return isoOf(at); };
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', isoFromToday(-30), isoFromToday(-28))]);
		const scrollEl = containerEl.find('bases-plus-timeline');
		const axis = () => Math.round(parseFloat(scrollEl.style['--bases-plus-tl-axis-width']));
		let renders = 0;
		const original = view.onDataUpdated.bind(view);
		view.onDataUpdated = () => { renders++; return original(); };
		// 끝에 둔 채 스크롤 이벤트를 n 번 — 세로 굴리기도 같은 이벤트다. 늘면 끝도 따라 옮긴다(보던 자리 그대로).
		const scrollAtEnd = (times) => {
			for (let i = 0; i < times; i++) {
				scrollEl.scrollWidth = 320 + axis();
				scrollEl.dispatch('scroll');
			}
		};

		for (const width of [300, 340]) {
			// 판 320 보다 좁은 뷰(트랙 0), 트랙 20px(눈금 32px 하나도 안 된다) — 좁은 분할 창·임베드에서 저장된 판 폭이 넓을 때다.
			scrollEl.clientWidth = width;
			view.onDataUpdated();
			renders = 0;
			const before = axis();
			scrollEl.scrollWidth = 320 + before;
			scrollEl.scrollLeft = scrollEl.scrollWidth - width;
			scrollAtEnd(10);
			check(`뷰 폭 ${width} — 끝에서 굴려도 다시 그리지 않는다`, renders === 0, String(renders));
			check(`뷰 폭 ${width} — 축도 그대로다`, axis() === before, `${before} -> ${axis()}`);
		}

		// 트랙이 눈금 하나 남짓(40px)이면 늘리되, 늘린 자리에 머문 채로는 다시 안 는다(한 번에 눈금 둘 이상).
		scrollEl.clientWidth = 360;
		view.onDataUpdated();
		renders = 0;
		scrollEl.scrollWidth = 320 + axis();
		scrollEl.scrollLeft = scrollEl.scrollWidth - 360;
		const narrow = axis();
		scrollAtEnd(10);
		check('트랙이 좁아도 한 번 늘고, 같은 자리에서 다시 안 는다', renders === 1 && axis() - narrow >= 2 * 32, `${renders}회, ${narrow} -> ${axis()}`);

		// 상한 — 트랙 640px 에서 끝까지 미는 것을 열다섯 번. 열 번까지만 는다(바로 위에서 한 번 늘어 남은 것은 아홉 번).
		scrollEl.clientWidth = 320 + 640;
		view.onDataUpdated();
		renders = 0;
		const grownSteps = [];
		for (let i = 0; i < 15; i++) {
			const at = axis();
			scrollEl.scrollWidth = 320 + at;
			scrollEl.scrollLeft = scrollEl.scrollWidth - scrollEl.clientWidth;
			scrollEl.dispatch('scroll');
			grownSteps.push(axis() - at);
		}
		check('늘리기는 열 번까지다(그 뒤로는 축이 그대로)', grownSteps.filter((d) => d > 0).length === 9 && grownSteps.slice(9).every((d) => d === 0), grownSteps.join(','));
		view.unload();
	}

	console.log('\n[53d] 처음 열면 오늘 자리 — 오늘 단추와 같은 자리, 그 뒤 다시 그리기는 보던 자리 (1.2 2차 확인)');
	resetStubs();
	{
		/*
		 * 원문 "처음 화면이 열리면 오늘 기준으로 해야 한다". 표본은 오늘보다 넉 달 앞·일곱 달 뒤 — 처음 자리(예전에는 축 맨 앞)와
		 * 오늘 자리가 화면 한 폭 넘게 떨어져야 둘이 갈린다. 날짜가 바뀌어도 오늘에서 센 거리라 뜻이 같다.
		 * 하네스에는 레이아웃이 없다 — 판 320 + 트랙 640 을 첫 그리기 **전에** 심는다(`beforeRender`). 스텁 요소는 `scrollLeft` 가
		 * 없어(실물은 늘 0 이다) 같이 심는다.
		 */
		const isoFromToday = (n) => { const at = todayDate(); at.setDate(at.getDate() + n); return isoOf(at); };
		const laidOut = (el) => { const scrollEl = el.find('bases-plus-timeline'); scrollEl.clientWidth = 320 + 640; scrollEl.scrollLeft = 0; };

		for (const [name, from] of [['지난 데이터', -120], ['앞날 데이터', 200]]) {
			const { view, containerEl } = await mountTimeline([tlEntry('Note A', isoFromToday(from), isoFromToday(from + 2))], null, { beforeRender: laidOut });
			const scrollEl = containerEl.find('bases-plus-timeline');
			const todayAt = parseFloat(scrollEl.style['--bases-plus-tl-today-left']);
			const axis = parseFloat(scrollEl.style['--bases-plus-tl-axis-width']);
			const opened = scrollEl.scrollLeft;

			check(`${name} — 축이 오늘을 품는다`, todayAt >= 0 && todayAt + 32 <= axis, `오늘 ${todayAt} / 축 ${axis}`);
			// 오늘 단추는 오늘 칸 앞머리를 트랙 가운데(640 / 2)에 둔다.
			check(`${name} — 처음 그리기는 오늘 칸을 트랙 가운데에 두고 연다`, opened === todayAt - 320, `${opened} / 오늘 ${todayAt}`);
			scrollEl.scrollLeft = 0;
			containerEl.find('bases-plus-tl-today-button').dispatch('click');
			check(`${name} — 오늘 단추와 같은 자리다`, scrollEl.scrollLeft === opened, `${opened} / 단추 ${scrollEl.scrollLeft}`);

			// 그 뒤는 보던 자리 — 다시 그리기·옵션 바꾸기가 오늘로 되돌리지 않는다.
			scrollEl.scrollLeft = 1000;
			view.onDataUpdated();
			check(`${name} — 다시 그려도 보던 자리 그대로다`, scrollEl.scrollLeft === 1000, String(scrollEl.scrollLeft));
			view.config.set('barLabel1', 'note.status');
			view.onDataUpdated();
			check(`${name} — 옵션을 바꿔 다시 그려도 그대로다`, scrollEl.scrollLeft === 1000, String(scrollEl.scrollLeft));
			view.unload();
		}

		// 처음 그릴 때 화면 폭이 없었으면(숨은 칸·아직 안 붙은 임베드) 그때는 못 간다 — 폭이 생긴 첫 그리기에서 간다.
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', isoFromToday(-120), isoFromToday(-118))]);
		const scrollEl = containerEl.find('bases-plus-timeline');
		check('(전제) 첫 그리기에는 화면 폭이 없다', scrollEl.clientWidth === 0);
		laidOut(containerEl);
		view.onDataUpdated();
		const todayAt = parseFloat(scrollEl.style['--bases-plus-tl-today-left']);
		check('폭이 생긴 첫 그리기에서 오늘로 간다', scrollEl.scrollLeft === todayAt - 320, `${scrollEl.scrollLeft} / 오늘 ${todayAt}`);
		scrollEl.scrollLeft = 500;
		view.onDataUpdated();
		check('한 번 간 뒤로는 다시 그려도 보던 자리다', scrollEl.scrollLeft === 500, String(scrollEl.scrollLeft));
		view.unload();
	}

	console.log('\n[53e] 축 앞에도 화면 한 폭, 왼쪽 끝에 닿으면 한 폭 더 — 보던 자리 그대로, 열 번까지 (1.2 2차 확인)');
	resetStubs();
	{
		/*
		 * 원문 "날짜 트랙은 왼쪽으로도 무한으로 늘어나야 한다". 오른쪽([53b]·[53c])과 같은 규칙이다 — 늘 한 폭, 끝에 닿으면 한 폭씩,
		 * 열 번까지, 저장하지 않는다. 다른 점은 원점이 당겨진다는 것 — 그만큼 스크롤을 밀어 보던 날짜를 제자리에 둔다.
		 */
		const isoFromToday = (n) => { const at = todayDate(); at.setDate(at.getDate() + n); return isoOf(at); };
		const laidOut = (el) => { const scrollEl = el.find('bases-plus-timeline'); scrollEl.clientWidth = 320 + 640; scrollEl.scrollLeft = 0; };
		const { view, containerEl, config } = await mountTimeline([tlEntry('Note A', isoFromToday(-30), isoFromToday(-28))], null, { beforeRender: laidOut });
		const scrollEl = containerEl.find('bases-plus-timeline');
		const axis = () => Math.round(parseFloat(scrollEl.style['--bases-plus-tl-axis-width']));
		const todayAt = () => parseFloat(scrollEl.style['--bases-plus-tl-today-left']);
		const barLeft = () => px(tlBars(containerEl)[0], 'left');
		let renders = 0;
		const original = view.onDataUpdated.bind(view);
		view.onDataUpdated = () => { renders++; return original(); };
		const scrollTo = (left) => {
			scrollEl.scrollWidth = 320 + axis();
			scrollEl.scrollLeft = left;
			scrollEl.dispatch('scroll');
		};

		const before = { axis: axis(), today: todayAt(), bar: barLeft() };
		scrollTo(0);
		check('왼쪽 끝에 닿으면 축 앞이 한 폭(20칸) 는다', axis() - before.axis === 640, `${before.axis} -> ${axis()}`);
		check('원점이 그만큼 당겨진다 — 막대와 오늘 칸이 함께 옮겨진다', barLeft() - before.bar === 640 && todayAt() - before.today === 640, `막대 ${before.bar} -> ${barLeft()}, 오늘 ${before.today} -> ${todayAt()}`);
		check('보던 자리 그대로다 — 스크롤이 붙인 폭만큼 밀린다', scrollEl.scrollLeft === 640, String(scrollEl.scrollLeft));

		// 늘린 자리에 머문 채로는 다시 안 는다(세로 굴리기도 같은 스크롤 이벤트다). 끝이 아니면 늘지 않는다.
		renders = 0;
		for (let i = 0; i < 10; i++) scrollEl.dispatch('scroll');
		check('늘린 자리에 머문 채로는 다시 그리지 않는다', renders === 0, String(renders));
		scrollTo(100);
		check('끝이 아니면 늘지 않는다', renders === 0 && axis() - before.axis === 640, `${renders}회`);

		// 트랙이 눈금 하나도 안 보이면(좁은 분할 창·임베드) 늘리지 않는다 — 오른쪽과 같은 막기.
		scrollEl.clientWidth = 340;
		view.onDataUpdated();
		renders = 0;
		const narrow = axis();
		for (let i = 0; i < 5; i++) scrollTo(0);
		check('트랙이 눈금 하나도 안 되면 왼쪽 끝에서 굴려도 다시 그리지 않는다', renders === 0 && axis() === narrow, `${renders}회, ${narrow} -> ${axis()}`);

		// 상한 — 끝까지 미는 것을 열다섯 번. 열 번까지만 는다(맨 위에서 한 번 늘어 남은 것은 아홉 번).
		scrollEl.clientWidth = 320 + 640;
		view.onDataUpdated();
		const grownSteps = [];
		for (let i = 0; i < 15; i++) {
			const at = axis();
			scrollTo(0);
			grownSteps.push(axis() - at);
		}
		check('앞으로 늘리기도 열 번까지다(그 뒤로는 축이 그대로)', grownSteps.filter((d) => d > 0).length === 9 && grownSteps.slice(9).every((d) => d === 0), grownSteps.join(','));
		check('앞으로 늘려도 뒤쪽 횟수는 그대로다 — 오른쪽 끝에서는 아직 는다', (() => { const at = axis(); scrollTo(320 + at - scrollEl.clientWidth); return axis() > at; })(), String(axis()));
		check('늘린 만큼은 저장하지 않는다(보는 자리)', Object.keys(config.stored).every((key) => !/head|tail|screen|step/i.test(key)), Object.keys(config.stored).join(','));
		view.unload();
	}

	console.log('\n[53f] 숨은 칸(폭 0)에서 다시 그려도 축 원점·길이와 판 띠가 그대로다 (교차 검토 지적 2)');
	resetStubs();
	{
		/*
		 * 코어는 안 보이는 탭을 `display: none` 으로 감추고(폭 0) 그 동안에도 링크 알림 같은 길로 다시 그려진다. 앞뒤 한 폭이 트랙 폭에서
		 * 나와, 폭 0 이면 원점이 한 폭 뒤로 갔다 — 크로미움은 다시 보일 때 옛 스크롤을 되살려 날짜 트랙이 한 폭 밀린 채 굳었다.
		 * 숨은 칸은 판 넘침도 0 으로 읽어 띠가 사라지고 판 밀기가 풀렸다. 보일 때의 다시 재기는 실브라우저 `timeline-hidden-redraw`.
		 */
		const isoFromToday = (n) => { const at = todayDate(); at.setDate(at.getDate() + n); return isoOf(at); };
		const laidOut = (el) => { const scrollEl = el.find('bases-plus-timeline'); scrollEl.clientWidth = 320 + 640; scrollEl.scrollLeft = 0; };
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', isoFromToday(-30), isoFromToday(-28))], null, { beforeRender: laidOut });
		const scrollEl = containerEl.find('bases-plus-timeline');
		const strip = containerEl.find('bases-plus-tl-pane-scroll');
		const cols = containerEl.find('bases-plus-tl-corner-cols');
		cols.clientWidth = 200;
		cols.children.filter((el) => el.hasClass('bases-plus-th')).forEach((el) => { el.offsetWidth = 150; });
		view.onDataUpdated();
		strip.scrollLeft = 30;
		strip.dispatch('scroll');
		const shown = () => ({
			today: scrollEl.style['--bases-plus-tl-today-left'],
			axis: scrollEl.style['--bases-plus-tl-axis-width'],
			pane: scrollEl.style['--bases-plus-tl-pane-scroll'],
			strip: !isHidden(strip),
		});
		const before = shown();
		check('(전제) 판이 넘쳐 띠가 서고 30px 밀렸다', before.strip && before.pane === '30px', JSON.stringify(before));

		scrollEl.clientWidth = 0;
		cols.clientWidth = 0;
		cols.children.forEach((el) => { el.offsetWidth = 0; });
		view.onDataUpdated();
		const hidden = shown();
		check('숨은 칸에서 다시 그려도 원점(오늘 자리)이 그대로다', hidden.today === before.today, `${before.today} -> ${hidden.today}`);
		check('숨은 칸에서 다시 그려도 축 길이가 그대로다(앞뒤 한 폭을 마지막으로 보인 폭으로 센다)', hidden.axis === before.axis, `${before.axis} -> ${hidden.axis}`);
		check('숨은 칸에서 다시 그려도 띠와 판 밀기가 그대로다', hidden.strip && hidden.pane === '30px', JSON.stringify(hidden));

		// 보이는 좁은 칸(트랙 0 — 판이 뷰보다 넓다)은 숨은 칸이 아니다 — 그 폭 그대로 센다(늘리지 않는 막기가 기댄다).
		scrollEl.clientWidth = 300;
		view.onDataUpdated();
		check('(그대로) 보이는 좁은 칸은 그 폭으로 센다 — 앞 한 폭이 빠진다', scrollEl.style['--bases-plus-tl-today-left'] !== before.today, `${before.today} -> ${scrollEl.style['--bases-plus-tl-today-left']}`);
		view.unload();
	}

	console.log('\n[53g] 같은 base 의 같은 종류 뷰 둘 사이를 오가면 처음 여는 것으로 친다 — 오늘에서, 늘린 횟수 처음으로 (교차 검토 지적 3)');
	resetStubs();
	{
		/*
		 * 코어는 뷰 종류가 같으면 인스턴스를 그대로 두고 config 만 갈아 끼운다(1.15.0 app.js 오프셋 2231575 `update`). 그린 뷰 이름(공개
		 * `config.name`)이 바뀌면 처음 여는 것으로 친다. 이름이 같은 다시 그리기는 보던 자리다.
		 */
		const isoFromToday = (n) => { const at = todayDate(); at.setDate(at.getDate() + n); return isoOf(at); };
		const laidOut = (el) => { const scrollEl = el.find('bases-plus-timeline'); scrollEl.clientWidth = 320 + 640; scrollEl.scrollLeft = 0; };
		const { view, containerEl, config } = await mountTimeline([tlEntry('Note A', isoFromToday(-120), isoFromToday(-118))], null, { beforeRender: laidOut });
		const scrollEl = containerEl.find('bases-plus-timeline');
		const todayAt = () => parseFloat(scrollEl.style['--bases-plus-tl-today-left']);
		const axis = () => Math.round(parseFloat(scrollEl.style['--bases-plus-tl-axis-width']));
		config.name = '타임라인 1';
		view.onDataUpdated();

		// 첫 뷰에서 왼쪽 끝까지 밀어 앞을 한 번 늘리고, 보던 자리를 오늘에서 떼어 둔다.
		const bare = axis();
		scrollEl.scrollWidth = 320 + axis();
		scrollEl.scrollLeft = 0;
		scrollEl.dispatch('scroll');
		check('(전제) 첫 뷰에서 앞을 한 번 늘렸다', axis() - bare === 640, `${bare} -> ${axis()}`);
		scrollEl.scrollLeft = 1000;
		view.onDataUpdated();
		check('(전제) 이름이 같은 다시 그리기는 보던 자리다', scrollEl.scrollLeft === 1000, String(scrollEl.scrollLeft));

		// 둘째 뷰로 — 코어처럼 같은 인스턴스에 다른 config(다른 이름)를 넣고 다시 그린다.
		const second = makeConfig({ stored: { startDate: 'note.start', endDate: 'note.end' } });
		second.name = '타임라인 2';
		view.config = second;
		view.onDataUpdated();
		check('같은 종류 둘째 뷰로 오면 오늘에서 연다', scrollEl.scrollLeft === todayAt() - 320, `${scrollEl.scrollLeft} / 오늘 ${todayAt()}`);
		check('늘린 횟수는 처음으로 돌아온다(축이 처음 길이)', axis() === bare, `${bare} / ${axis()}`);
		scrollEl.scrollLeft = 800;
		view.onDataUpdated();
		check('그 뒤 같은 뷰의 다시 그리기는 보던 자리다', scrollEl.scrollLeft === 800, String(scrollEl.scrollLeft));

		view.config = config;
		view.onDataUpdated();
		check('첫 뷰로 돌아와도 처음 여는 것이다(오늘에서)', scrollEl.scrollLeft === todayAt() - 320, `${scrollEl.scrollLeft} / 오늘 ${todayAt()}`);
		view.unload();
	}

	console.log('\n[54] 2차 피드백 — 줌 메뉴·헤딩 정박');
	resetStubs();
	{
		// 배율 이름을 눌러 단계를 바로 고른다(2차 2번).
		const { view, containerEl, config } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const unitEl = containerEl.find('bases-plus-tl-unit');

		unitEl.dispatch('click', { button: 0, clientX: 10, clientY: 10 });
		const menu = Menu.instances[Menu.instances.length - 1];
		check('배율 이름을 누르면 메뉴가 뜬다', !!menu && menu.shown);
		check('사다리 7단이 그대로 항목이다', menu.items.map((i) => i.title).join(',') === 'Day,Week +,Week,Month +,Month,Quarter,Year', menu.items.map((i) => i.title).join(','));
		check('지금 단계에 체크가 있다', menu.items[0].checked === true && menu.items[3].checked === false);

		menu.items[4].click();
		check('고른 단계로 바로 뛴다', config.stored.timelineUnit === 'month', String(config.stored.timelineUnit));
		view.unload();
	}

	resetStubs();
	{
		// 개수와 `+` 가 한 상자에 묶여 오른쪽에 정박한다(2차 8번).
		const entries = [tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중')];
		const mounted = await mountTimeline(entries, {}, {
			groupBy: { property: 'note.status', direction: 'ASC' },
			data: { groupedData: [{ key: textValue('진행중'), hasKey: () => true, entries }] },
		});
		const tailEl = mounted.containerEl.find('bases-plus-tl-group-tail');

		check('개수와 + 가 한 상자에 있다', !!tailEl && !!tailEl.find('bases-plus-group-count') && !!tailEl.find('bases-plus-group-add'));
		check('그 상자가 헤딩 직속이다', tailEl.parent.hasClass('bases-plus-group-heading'));
		mounted.view.unload();
	}

	console.log('\n[57] 회귀 — 그룹이 사라진다 · 3차 확인');
	resetStubs();
	{
		const entries = [
			tlEntry('부모', '2026-08-10', '2026-08-12', '진행중'),
			tlEntry('자식', '2026-08-11', '2026-08-11', '진행중'),
			tlEntry('딴것', '2026-08-13', '2026-08-14', '완료'),
		];
		// 캡처 당시 조건에서 그룹이 통째로 사라졌다 — 원인이던 경로는 제거됐고 이 테스트가 그 자리를 지킨다.
		const mounted = await mountTimeline(entries, {}, {
			groupBy: { property: 'note.status', direction: 'ASC' },
			data: {
				groupedData: [
					{ key: textValue('진행중'), hasKey: () => true, entries: [entries[0], entries[1]] },
					{ key: textValue('완료'), hasKey: () => true, entries: [entries[2]] },
				],
			},
		});
		const headings = () => headingEls(mounted.containerEl).length;
		check('그룹 헤딩이 계획대로 선다', headings() === 2, String(headings()));
		for (let i = 0; i < 4; i++) mounted.view.onDataUpdated();
		check('되풀이 갱신에도 그룹이 유지된다', headings() === 2, String(headings()));
		mounted.view.unload();
	}

	resetStubs();
	{
		/*
		 * 행과 트랙의 짝 — **보이는 행마다 트랙이 정확히 하나**여야 한다. 어긋나면 몇 행만 격자·막대가
		 * 통째로 빠진 화면이 된다(3차 회귀 2번의 증상). 그룹·연관·페이지를 겹쳐 놓고 되풀이해 갱신한다.
		 */
		const entries = Array.from({ length: 9 }, (_, i) =>
			tlEntry(`행 ${i}`, `2026-08-${10 + (i % 5)}`, `2026-08-${12 + (i % 5)}`, i % 3 === 0 ? '진행중' : '대기')
		);
		const mounted = await mountTimeline(entries, {}, {
			groupBy: { property: 'note.status', direction: 'ASC' },
			data: {
				groupedData: [
					{ key: textValue('진행중'), hasKey: () => true, entries: entries.filter((_, i) => i % 3 === 0) },
					{ key: textValue('대기'), hasKey: () => true, entries: entries.filter((_, i) => i % 3 !== 0) },
				],
			},
		});
		for (let i = 0; i < 4; i++) mounted.view.onDataUpdated();

		const rows = visibleRowEls(mounted.containerEl);
		const tracks = rows.map((el) => el.findAll('bases-plus-tl-track').length);
		check('보이는 행마다 트랙이 정확히 하나다', tracks.every((n) => n === 1), tracks.join(','));
		check('그룹 헤딩에는 트랙이 없다', headingEls(mounted.containerEl).every((el) => el.findAll('bases-plus-tl-track').length === 0));
		check('되풀이 갱신에도 그룹이 유지된다', headingEls(mounted.containerEl).length === 2, String(headingEls(mounted.containerEl).length));
		mounted.view.unload();
	}

	console.log('\n[50] 요소 재사용 — 갱신마다 다시 만들지 않는다 (성2)');
	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([
			tlEntry('Note A', '2026-08-10', '2026-08-12'),
			tlEntry('Note B', '2026-08-13', '2026-08-14'),
		]);
		const firstTrack = tlTracks(containerEl)[0];
		const firstBar = tlBars(containerEl)[0];
		const before = containerEl.countNodes();
		const listeners = firstBar.listeners.length;

		for (let i = 0; i < 5; i++) view.onDataUpdated();

		check('트랙 요소를 재사용한다', tlTracks(containerEl)[0] === firstTrack);
		check('막대 요소를 재사용한다', tlBars(containerEl)[0] === firstBar);
		check('갱신해도 노드가 늘지 않는다', containerEl.countNodes() === before, `${before} -> ${containerEl.countNodes()}`);
		check('갱신해도 막대 리스너가 누적되지 않는다', firstBar.listeners.length === listeners);

		// 축은 층마다 칸을 다시 만들지만 층 요소 자체는 풀에서 재사용한다.
		const tierCount = containerEl.findAll('bases-plus-tl-tier').length;
		view.config.set('timelineUnit', 'year');
		view.onDataUpdated();
		check('배율을 바꿔도 층 요소를 재사용한다', containerEl.findAll('bases-plus-tl-tier').length === tierCount);
		check('안 쓰는 층은 감춘다', containerEl.findAll('bases-plus-tl-tier').filter((el) => isHidden(el)).length === tierCount - 1);
		view.unload();
	}
}

main().catch((error) => { console.error(error); process.exit(1); });

// ── 달력 (3단계) ────────────────────────────────────────────────────────────────────
/** 달력도 왼쪽 표가 없을 뿐 같은 값 모양을 쓴다 — 날짜는 값에서 읽는 경로를 태운다. */
const CAL_PROPS = ['file.name', 'note.status'];
const CAL_TYPES = { start: 'date', end: 'date', status: 'text', priority: 'number', 완료: 'checkbox' };

function calEntry(name, start, end, status, done) {
	const values = { 'file.file': fileValue(name), 'note.status': textValue(status || '진행중') };
	if (start) values['note.start'] = dateValue(start);
	if (end) values['note.end'] = dateValue(end);
	if (done !== undefined) values['note.완료'] = boolValue(done);
	return makeEntry(name, values);
}

async function mountCalendar(entries, stored, options) {
	const opts = options || {};
	const made = makeApp('visible', null, opts.types || CAL_TYPES);
	const exported = require(BUNDLE);
	const PluginClass = exported.default || exported;
	const plugin = new PluginClass(made.app, { id: 'bases-plus' });
	await plugin.onload();

	const registration = plugin.basesViews.find((item) => item.id === 'bases-plus-calendar').registration;
	const containerEl = new FakeEl('div', 'bases-view');
	containerEl.addClass('is-loading');
	const properties = opts.properties || CAL_PROPS;
	const config = makeConfig({ stored: Object.assign({ startDate: 'note.start', endDate: 'note.end' }, stored) });

	// 쿼리 결과의 파일을 볼트에도 세운다 — 태스크 수집이 실물처럼 캐시·본문을 그 경로로 찾는다.
	for (const entry of entries) made.app.vault.files[entry.file.path] = entry.file;

	const view = registration.factory({ app: made.app }, containerEl);
	view.config = config;
	view.allProperties = properties;
	view.data = new BasesQueryResult(entries, properties);
	view.onDataUpdated();

	return Object.assign({ plugin, view, containerEl, config, registration, properties }, made);
}

const pad2 = (n) => (n < 10 ? `0${n}` : String(n));
const isoOf = (date) => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
const todayDate = () => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth(), now.getDate()); };
/**
 * 이번 달 n 일. 오늘과 무관하게 같은 달 안에서 자리를 잡는다 — **다만 요일은 달마다 밀린다.**
 * 두 날짜가 같은 주에 든다는 뜻은 없다(그게 필요하면 `weekSafeFrom`).
 */
const dayOfMonth = (n) => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth(), n); };
/**
 * 이번 달 첫 화요일. **주 경계를 밟으면 안 되는 표본**의 기준점이다 — 화·수·목 사흘은 일요일도
 * 월요일도 아니라 주 시작이 0(일)이든 1(월)이든 한 주 안에 온전히 들어간다(`getWeekStart` 는 이 둘만
 * 쓴다 — 저장값 0·1 아니면 `weekStartFor(locale)`, 하네스 언어 en 에서 0). 첫 화요일은 1~7 일이라
 * 사흘을 더해도 달을 넘지 않는다.
 */
const weekSafeFrom = () => dayOfMonth(1 + ((2 - dayOfMonth(1).getDay() + 7) % 7));

/**
 * 그리드의 단위는 **주**다 — 칸은 배경만 지고 항목은 주의 자식이라 칸 경계를 가로지른다(1차 16·22번).
 * 그래서 헬퍼도 주에서 출발한다.
 */
const calWeeks = (containerEl) => containerEl.findAll('bases-plus-cal-week').filter((el) => !isHidden(el));
const calDayBgs = (weekEl) => weekEl.findAll('bases-plus-cal-day');
const calHeads = (weekEl) => weekEl.findAll('bases-plus-cal-dayhead');
const dayNumOf = (headEl) => Number(headEl.find('bases-plus-cal-daynum').text);
const calSlots = (weekEl) => weekEl.findAll('bases-plus-cal-slot').filter((el) => !isHidden(el));
const calMores = (weekEl) => weekEl.findAll('bases-plus-cal-more').filter((el) => !isHidden(el));
const calItemEl = (slotEl) => { const el = slotEl.find('bases-plus-cal-item'); return el && !isHidden(el) ? el : null; };
const calTaskEl = (slotEl) => { const el = slotEl.find('bases-plus-cal-task'); return el && !isHidden(el) ? el : null; };
/** 슬롯이 잡은 자리 — `grid-column: from+1 / to+2` · `grid-row: lane+2` 를 되읽는다. */
const slotAt = (slotEl) => {
	const column = String(slotEl.style.gridColumn || '');
	const [from, to] = column.split('/').map((part) => Number(part.trim()));
	return { from: from - 1, to: (to || from + 1) - 2, lane: Number(slotEl.style.gridRow) - 2 };
};
/** 이번 달의 그 날짜가 몇 번째 주·몇 번째 칸인지. 달 밖 칸에도 같은 숫자가 있어 표식을 함께 본다. */
const findDay = (containerEl, date) => {
	const weeks = calWeeks(containerEl);
	for (let w = 0; w < weeks.length; w++) {
		const heads = calHeads(weeks[w]);
		for (let c = 0; c < heads.length; c++) {
			if (dayNumOf(heads[c]) === date.getDate() && !heads[c].hasClass('is-outside')) {
				return { week: weeks[w], weekIndex: w, col: c, head: heads[c], bg: calDayBgs(weeks[w])[c] };
			}
		}
	}
	return null;
};
/** 그 칸에 실제로 걸린 항목들(자리를 함께 돌려준다). */
const itemsOn = (containerEl, date) => {
	const at = findDay(containerEl, date);
	if (!at) return [];
	return calSlots(at.week)
		.map((el) => ({ el, itemEl: calItemEl(el), taskEl: calTaskEl(el), weekIndex: at.weekIndex, ...slotAt(el) }))
		.filter((slot) => slot.from <= at.col && at.col <= slot.to);
};
/** 두 조각이 같은 자리인지. `itemsOn` 은 부를 때마다 새 객체를 지어 `===` 로는 늘 다르게 나온다. */
const sameSlot = (a, b) => !!a && !!b && a.weekIndex === b.weekIndex && a.from === b.from && a.to === b.to && a.lane === b.lane;
/**
 * 이 블록 동안 **오늘을 그 달 n 일로** 둔다. 오늘에 매인 그림(늘어난 막대 등)은 오늘이 그 달 어디에
 * 서느냐로 조각 수가 갈려, **어느 달에 돌리느냐가 검사의 뜻을 바꾼다.** 얼리지 않고 상수만큼 미는
 * 방식이라 `Date.now()` 차이를 보는 코드(끈 뒤 클릭 억제 창 등)는 그대로 산다.
 */
const withToday = async (dayNumber, body) => {
	const Real = Date;
	const offset = (dayNumber - new Real().getDate()) * 86400000;
	class Shifted extends Real {
		constructor(...args) { if (args.length === 0) super(Real.now() + offset); else super(...args); }
		static now() { return Real.now() + offset; }
	}

	globalThis.Date = Shifted;
	try { return await body(); } finally { globalThis.Date = Real; }
};
/** 그리드에 걸린 항목 조각 전부. 기간 하나가 주 경계마다 조각나므로 "마지막 조각에만" 류 판정에 쓴다. */
const itemPieces = (containerEl) =>
	calWeeks(containerEl).flatMap((weekEl, weekIndex) =>
		calSlots(weekEl)
			.map((el) => ({ el, itemEl: calItemEl(el), weekIndex, ...slotAt(el) }))
			.filter((piece) => piece.itemEl));
const moreOn = (containerEl, date) => {
	const at = findDay(containerEl, date);
	if (!at) return null;
	return calMores(at.week).find((el) => Number(el.style.gridColumn) === at.col + 1) || null;
};
const itemTextOf = (slot) => (slot.itemEl ? slot.itemEl.find('bases-plus-cal-item-text').text : null);
/**
 * 레이아웃이 없는 하네스에 **달력의 기하**를 심는다. 드래그는 포인터가 선 칸을 날짜로 되돌리므로
 * (주 경계를 넘는 이동이 그래야 된다) 자리 없이는 실물과 다른 가지를 탄다.
 */
const CAL_WEEK_WIDTH = 700;
const CAL_WEEK_HEIGHT = 90;
const layoutCalendar = (containerEl) => {
	calWeeks(containerEl).forEach((weekEl, index) => {
		weekEl.offsetTop = index * CAL_WEEK_HEIGHT;
		weekEl.offsetHeight = CAL_WEEK_HEIGHT;
		weekEl.offsetWidth = CAL_WEEK_WIDTH;
		calDayBgs(weekEl).forEach((el) => { el.offsetWidth = CAL_WEEK_WIDTH / 7; });
	});
};
/** 그 주·그 칸 한가운데를 가리키는 포인터 좌표. */
const pointAt = (weekIndex, col) => ({
	clientX: (CAL_WEEK_WIDTH / 7) * col + CAL_WEEK_WIDTH / 14,
	clientY: weekIndex * CAL_WEEK_HEIGHT + CAL_WEEK_HEIGHT / 2,
});
/** 그 날짜가 선 주·칸의 포인터 좌표. */
const pointOn = (containerEl, date) => {
	const at = findDay(containerEl, date);
	return pointAt(at.weekIndex, at.col);
};
/**
 * 드래그 제스처. **누르기는 손잡이가, 이동·놓기는 뷰 루트가 받는다** — 실물에서도 캡처를 쥔 요소로
 * 이벤트가 재타깃되기 때문이다. 손잡이에 계속 보내면 실물과 다른 경로를 흉내 내게 된다.
 */
const grabAt = (containerEl, handleEl, date, pointerId) =>
	handleEl.dispatch('pointerdown', Object.assign({ button: 0, pointerId, target: handleEl }, pointOn(containerEl, date)));
const dragTo = (containerEl, date, pointerId) => {
	const rootEl = containerEl.find('bases-plus-view');
	rootEl.dispatch('pointermove', Object.assign({ pointerId, target: rootEl }, pointOn(containerEl, date)));
};
const dropAt = (containerEl, date, pointerId) => {
	const rootEl = containerEl.find('bases-plus-view');
	rootEl.dispatch('pointerup', Object.assign({ pointerId, target: rootEl }, pointOn(containerEl, date)));
};
const taskTextOf = (slot) => (slot.taskEl ? slot.taskEl.find('bases-plus-cal-task-text').text : null);

async function calendarTests() {
	console.log('\n[60] 달력 — 등록·골격·옵션');
	resetStubs();
	{
		const { plugin, view, containerEl, registration } = await mountCalendar([
			calEntry('Note A', isoOf(dayOfMonth(10)), isoOf(dayOfMonth(12))),
		]);

		check('registerBasesView 가 bases-plus-calendar 로 불린다', !!plugin.basesViews.find((v) => v.id === 'bases-plus-calendar'));
		check('is-loading 이 벗겨진다', !containerEl.hasClass('is-loading'));
		check('머리·요일 줄·그리드가 선다',
			!!containerEl.find('bases-plus-cal-head') && !!containerEl.find('bases-plus-cal-weekdays') && !!containerEl.find('bases-plus-cal-grid'));
		check('요일 머리가 7칸이다', containerEl.findAll('bases-plus-cal-weekday').length === 7);
		check('주마다 배경 칸이 7개다', calWeeks(containerEl).every((el) => calDayBgs(el).length === 7));
		check('주마다 날짜 줄이 7개다', calWeeks(containerEl).every((el) => calHeads(el).length === 7));
		// 줄 전체(`grid-row: 1 / -1`)는 고정 값이라 클래스가 준다 — 인라인에는 칸마다 다른 열만 선다(공식 lint).
		// 클래스가 실제로 줄 전체를 덮는지는 실브라우저 `lint-style-classes` 가 계산된 값으로 본다.
		check('배경 칸이 줄 전체를 덮는다(클래스 규칙)', calDayBgs(calWeeks(containerEl)[0])[0].style.gridRow === undefined || calDayBgs(calWeeks(containerEl)[0])[0].style.gridRow === '',
			String(calDayBgs(calWeeks(containerEl)[0])[0].style.gridRow));
		check('styles.css 의 배경 칸·날짜 줄 규칙이 줄을 정한다', /\.bases-plus-cal-day \{[^}]*grid-row: 1 \/ -1;/.test(readStyles()) && /\.bases-plus-cal-dayhead \{[^}]*grid-row: 1;/.test(readStyles()));
		check('이동 버튼이 표 페이저 버튼 어휘다', containerEl.find('bases-plus-cal-nav').findAll('bases-plus-pager-button').length === 2);
		check('오늘 버튼이 확정분 문구 버튼 어휘다', !!containerEl.find('bases-plus-cal-today').hasClass('bases-plus-group-more'));
		check('월·주 세그먼트가 둘이다', containerEl.findAll('bases-plus-cal-mode').length === 2);
		check('그룹·페이징 요소가 없다',
			containerEl.findAll('bases-plus-group-heading').length === 0 && containerEl.findAll('bases-plus-footer').length === 0);

		const options = flatOptions(registration.options(makeConfig()));
		check(
			// 1.2 요구 29 — 날짜 둘·열기 방식은 묶지 않고, 나머지는 묶음 차례(표시·항목·편집·태스크·진행중)로 선다.
			// 태스크 칩의 노트 이름(1.2 요구 28)은 `Items shown` 바로 뒤 — 태스크를 보일 때만 뜻이 있는 옵션이다.
			'옵션 순서가 명세 F 그대로다(묶음을 편 차례)',
			options.map((o) => o.key).join(',') ===
				'startDate,endDate,openMode,calendarView,itemsPerDay,weekStart,colorBy,wrapItems,propertyDisplay,showEmptyProperties,checkboxProperty,checkboxWhenMissing,listProperty,showTasks,taskNoteName,inProgressProperty,inProgressValue',
			options.map((o) => o.key).join(',')
		);
		check('날짜 속성 둘이 맨 위다', options[0].type === 'property' && options[1].type === 'property');
		check('날짜가 될 수 없는 속성은 뺀다', options[0].filter('note.priority') === false && options[0].filter('note.start') === true);
		check('등록 위젯이 없는 파일 날짜는 남긴다', options[0].filter('file.ctime') === true);
		const optionOf = (key) => options.find((o) => o.key === key);
		// 1.1 달력-5 로 제목 앞자리가 일반화됐다 — 체크박스 전용 필터가 없어졌다.
		// 타입은 거르지 않는다 — 글·체크박스 어느 노트 속성이나 받는다. 노트 속성이 아닌 것만 뺀다(1.2 D21 — 알약은 그 자리에 쓴다).
		// 필터가 없는 번들(대조 실행)에서도 던지지 않고 실패로 남게 null 을 낸다.
		const pillPicks = (key) => ['note.status', 'note.완료', 'note.due', 'file.folder', 'file.ctime', 'formula.score'].map((p) => (optionOf(key).filter ? optionOf(key).filter(p) : null));
		check('제목 앞자리는 노트 속성이면 타입을 가리지 않고 받는다', JSON.stringify(pillPicks('checkboxProperty').slice(0, 3)) === '[true,true,true]', JSON.stringify(pillPicks('checkboxProperty')));
		check('제목 앞자리·값 알약은 파일 속성·수식을 목록에 안 낸다 (1.2 D21)',
			JSON.stringify(pillPicks('checkboxProperty').slice(3)) === '[false,false,false]' && JSON.stringify(pillPicks('listProperty')) === '[true,true,true,false,false,false]',
			JSON.stringify({ checkbox: pillPicks('checkboxProperty'), list: pillPicks('listProperty') }));
		// 색 규칙은 타임라인과 **같은 키**를 쓴다 — 한 base 에서 같은 값이 두 색이면 안 된다(2차 8번).
		check('Color by 가 타임라인과 같은 키다', !!optionOf('colorBy'));
		check('속성 표시 방식이 두 선택지다',
			JSON.stringify(optionOf('propertyDisplay').options) === JSON.stringify({ names: 'Name and value', values: 'Values only' }));
		// 두 표시 방식 모두에서 살아야 한다 — 감추면 값만 보기에서 안 먹는 것으로 보인다(3차 6번).
		check('빈 값 옵션은 어느 방식에서도 감춰지지 않는다', optionOf('showEmptyProperties').shouldHide === undefined);
		check('체크박스 하위 옵션은 속성을 안 고르면 감춰진다', optionOf('checkboxWhenMissing').shouldHide.call(null) === true);
		check('Items per day 기본값이 3 이다', optionOf('itemsPerDay').placeholder === '3');
		view.unload();
	}

	console.log('\n[61] 시작 날짜 속성은 화면이 성립하는 조건이다');
	resetStubs();
	{
		const { view, containerEl } = await mountCalendar([calEntry('Note A', isoOf(dayOfMonth(10)))], { startDate: '', endDate: '' });
		const notice = containerEl.find('bases-plus-notice');

		check('안내 띠가 뜬다', !isHidden(notice) && notice.text === 'Choose a start date property to draw the calendar.');
		check('그리드는 그대로 선다', calWeeks(containerEl).length >= 4);
		check('항목은 하나도 안 그려진다', calWeeks(containerEl).every((el) => calSlots(el).length === 0));
		view.unload();
	}

	console.log('\n[62] 날짜 칸 — 오늘·주말·이번 달 밖 (명세 B1)');
	resetStubs();
	{
		const { view, containerEl } = await mountCalendar([calEntry('Note A', isoOf(dayOfMonth(10)))]);
		const weeks = calWeeks(containerEl);
		const bgs = weeks.flatMap(calDayBgs);
		const heads = weeks.flatMap(calHeads);
		const todays = bgs.filter((el) => el.hasClass('is-today'));

		check('오늘 칸이 정확히 하나다', todays.length === 1, String(todays.length));
		check('오늘 표식이 날짜 줄에도 붙는다', heads.filter((el) => el.hasClass('is-today')).length === 1);
		check('주말 칸이 주 수의 두 배다', bgs.filter((el) => el.hasClass('is-weekend')).length === weeks.length * 2);
		check('첫 칸은 일요일에서 시작한다(로케일 파생 en)', calDayBgs(weeks[0])[0].hasClass('is-weekend'));
		check('이번 달 밖 칸은 숫자도 흐리다',
			heads.filter((el) => el.hasClass('is-outside')).length === bgs.filter((el) => el.hasClass('is-outside')).length);
		view.unload();
	}

	console.log('\n[63] 첫 요일 옵션 — 로케일 파생값을 덮는다 (명세 B3)');
	resetStubs();
	{
		const { view, containerEl } = await mountCalendar([calEntry('Note A', isoOf(dayOfMonth(10)))], { weekStart: '1' });
		const bgs = calDayBgs(calWeeks(containerEl)[0]);

		check('월요일 시작이면 첫 칸이 주말이 아니다', !bgs[0].hasClass('is-weekend'));
		check('마지막 칸은 일요일이다', bgs[6].hasClass('is-weekend'));
		view.unload();
	}

	console.log('\n[64] 항목 막대 — 한 주에서 한 요소로 걸친다 (1차 16번 · 명세 C1)');
	resetStubs();
	{
		// 9일짜리라 반드시 줄을 넘는다 — 어느 요일에서 시작하든 두 줄 이상에 걸친다.
		const { view, containerEl } = await mountCalendar([
			calEntry('긴 일', isoOf(dayOfMonth(1)), isoOf(dayOfMonth(9))),
			calEntry('하루 일', isoOf(dayOfMonth(3))),
		]);

		const spans = calWeeks(containerEl)
			.map((weekEl) => calSlots(weekEl).map((el) => ({ el, ...slotAt(el) })).filter((s) => itemTextOf({ itemEl: calItemEl(s.el) }) === '긴 일'))
			.filter((list) => list.length > 0);

		check('주마다 조각이 하나씩이다', spans.every((list) => list.length === 1), spans.map((l) => l.length).join(','));
		check('여러 날은 칸을 가로지르는 한 요소다', spans.some(([slot]) => slot.to > slot.from), spans.map(([s]) => `${s.from}-${s.to}`).join(' '));
		check('조각 길이의 합이 9일이다', spans.reduce((sum, [slot]) => sum + (slot.to - slot.from + 1), 0) === 9);
		check('이름은 조각마다 쓴다', spans.every(([slot]) => calItemEl(slot.el).find('bases-plus-cal-item-text').text === '긴 일'));

		const first = spans[0][0];
		const last = spans[spans.length - 1][0];
		check('첫 조각은 왼쪽 모서리가 살아 있다', !calItemEl(first.el).hasClass('is-clipped-start'));
		check('마지막 조각은 오른쪽 모서리가 살아 있다', !calItemEl(last.el).hasClass('is-clipped-end'));
		check('주 경계에서 끊긴 쪽은 각지다',
			calItemEl(first.el).hasClass('is-clipped-end') && calItemEl(last.el).hasClass('is-clipped-start'));

		// 하루짜리는 막대가 잡은 줄을 피한다 — 줄이 그리드 행이라 자리를 나눠 갖는다(C3-2).
		const third = itemsOn(containerEl, dayOfMonth(3));
		const single = third.find((slot) => itemTextOf(slot) === '하루 일');
		const bar = third.find((slot) => itemTextOf(slot) === '긴 일');
		check('하루짜리는 그 칸에 함께 선다', !!single && !!bar);
		check('하루짜리는 막대 아래 줄이다', single.lane === bar.lane + 1, `${single.lane} / ${bar.lane}`);
		check('하루짜리는 한 칸만 차지한다', single.from === single.to);
		check('하루짜리는 모서리가 온전하다',
			!calItemEl(single.el).hasClass('is-clipped-start') && !calItemEl(single.el).hasClass('is-clipped-end'));
		view.unload();
	}

	console.log('\n[65] +N 접기와 펼침 — 되접기 없음·여러 줄 동시 (1차 8·9번)');
	resetStubs();
	{
		const at = dayOfMonth(12);
		const other = dayOfMonth(20);
		const entries = [];
		for (let i = 0; i < 5; i++) entries.push(calEntry(`항목 ${i}`, isoOf(at)));
		for (let i = 0; i < 4; i++) entries.push(calEntry(`다른 줄 ${i}`, isoOf(other)));

		const { view, containerEl, config } = await mountCalendar(entries);

		check('기본은 세 개만 보인다', itemsOn(containerEl, at).length === 3, String(itemsOn(containerEl, at).length));
		check('넘친 수가 +N 으로 선다', moreOn(containerEl, at).text === '+2', moreOn(containerEl, at).text);
		check('+N 은 마지막 줄 자리에 선다', Number(moreOn(containerEl, at).style.gridRow) === 5);

		moreOn(containerEl, at).dispatch('click');
		check('누르면 그 칸의 항목이 전부 보인다', itemsOn(containerEl, at).length === 5, String(itemsOn(containerEl, at).length));
		// 되접는 단추를 두지 않는다 — 초기화는 기간 이동으로 충분하다(마스터 1차 8번).
		check('되접는 단추를 두지 않는다', moreOn(containerEl, at) === null);
		check('펼친 줄에 표식이 붙는다', findDay(containerEl, at).week.hasClass('is-expanded'));
		check('다른 줄은 접힌 채다', !findDay(containerEl, other).week.hasClass('is-expanded'));

		moreOn(containerEl, other).dispatch('click');
		// 앞서 펼친 줄이 접힐 필요는 없다(마스터 1차 9번).
		check('여러 줄을 함께 펼친다',
			findDay(containerEl, at).week.hasClass('is-expanded') && findDay(containerEl, other).week.hasClass('is-expanded'));
		check('두 줄 모두 전부 보인다', itemsOn(containerEl, at).length === 5 && itemsOn(containerEl, other).length === 4);

		containerEl.find('bases-plus-cal-nav').findAll('bases-plus-pager-button')[1].dispatch('click');
		check('기간을 옮기면 펼침이 풀린다', calWeeks(containerEl).every((el) => !el.hasClass('is-expanded')));
		check('펼침을 저장하지 않는다', Object.keys(config.stored).every((key) => key.indexOf('expand') === -1));

		containerEl.find('bases-plus-cal-nav').findAll('bases-plus-pager-button')[0].dispatch('click');
		view.config.set('itemsPerDay', '5');
		view.onDataUpdated();
		check('Items per day 를 올리면 접히지 않는다', itemsOn(containerEl, at).length === 5 && moreOn(containerEl, at) === null);
		view.unload();
	}

	console.log('\n[66] 기간 이동·주 보기 — 최소 7줄·+N 없음 (1차 요청)');
	resetStubs();
	{
		const entries = [];
		for (let i = 0; i < 5; i++) entries.push(calEntry(`항목 ${i}`, isoOf(todayDate())));

		const { view, containerEl, config } = await mountCalendar(entries);
		const periodEl = containerEl.find('bases-plus-cal-period');
		const buttons = containerEl.find('bases-plus-cal-nav').findAll('bases-plus-pager-button');
		const monthWeeks = calWeeks(containerEl).length;
		const title = periodEl.text;

		check('기간 이름이 화면 언어로 선다', /\d{4}/.test(title), title);
		buttons[1].dispatch('click');
		check('다음 달로 넘어간다', periodEl.text !== title);
		buttons[0].dispatch('click');
		check('이전 버튼이 되돌린다', periodEl.text === title);
		buttons[0].dispatch('click');
		containerEl.find('bases-plus-cal-today').dispatch('click');
		check('오늘 버튼이 이번 달로 돌아온다', periodEl.text === title && calWeeks(containerEl).length === monthWeeks);
		check('보는 기간을 저장하지 않는다', config.stored.anchor === undefined);

		const modes = containerEl.findAll('bases-plus-cal-mode');
		check('월이 기본으로 눌려 있다', modes[0].hasClass('is-active') && !modes[1].hasClass('is-active'));
		modes[1].dispatch('click');
		check('주 보기는 한 줄이다', calWeeks(containerEl).length === 1);
		check('주 보기 표식이 붙는다', containerEl.find('bases-plus-calendar').hasClass('is-week'));
		check('주 보기는 이번 달 밖 개념이 없다', calDayBgs(calWeeks(containerEl)[0]).every((el) => !el.hasClass('is-outside')));
		check('주 보기는 오늘이 든 주를 연다', calDayBgs(calWeeks(containerEl)[0]).some((el) => el.hasClass('is-today')));
		// 주 보기는 `+N` 없이 전부 보여 주고 줄을 최소 7개 잡는다(마스터 1차 요청).
		check('주 보기는 +N 이 없다', calMores(calWeeks(containerEl)[0]).length === 0);
		check('주 보기는 항목을 전부 보여준다', itemsOn(containerEl, todayDate()).length === 5);
		const rows = String(calWeeks(containerEl)[0].style.gridTemplateRows || '');
		check('주 보기는 줄을 최소 7개 잡는다', rows.indexOf('repeat(7,') !== -1, rows);
		check('보기 종류는 저장한다', config.stored.calendarView === 'week');

		modes[0].dispatch('click');
		check('월로 되돌아온다', calWeeks(containerEl).length === monthWeeks && config.stored.calendarView === 'month');
		check('되돌아온 달이 같은 달이다', periodEl.text === title, periodEl.text);
		view.unload();
	}

	console.log('\n[67] tasks — 자체 파서 (명세 D · 함정 A~D)');
	resetStubs();
	{
		const at = dayOfMonth(14);
		const entry = calEntry('업무 노트', isoOf(dayOfMonth(2)), isoOf(dayOfMonth(4)));
		const { view, containerEl, app } = await mountCalendar([entry], { showTasks: true, itemsPerDay: '6' });

		app.vault.contents[entry.file.path] = [
			'# 제목',
			`- [ ] 측정 기준 정리 📅 ${isoOf(at)}`,
			`- [x] 코워크 이관 📅 ${isoOf(at)} ✅ ${isoOf(at)}`,
			`- [-] 취소된 일 📅 ${isoOf(at)} ❌ ${isoOf(at)}`,
			'- [ ] 기한 없는 일',
			`- [ ] dataview 형식 [due:: ${isoOf(at)}]`,
			'평범한 줄',
		].join('\n');
		app.metadataCache.caches[entry.file.path] = {
			listItems: [
				{ task: ' ', position: { start: { line: 1 } } },
				{ task: 'x', position: { start: { line: 2 } } },
				{ task: '-', position: { start: { line: 3 } } },
				{ task: ' ', position: { start: { line: 4 } } },
				{ task: ' ', position: { start: { line: 5 } } },
			],
		};

		// 첫 렌더는 파일 칩만이다 — 아직 모르는 것을 없다고 말하지 않는다(D3).
		check('태스크 수집 전에는 태스크 줄이 없다', containerEl.findAll('bases-plus-cal-task').filter((el) => !isHidden(el)).length === 0);
		check('"태스크 없음" 문구를 만들지 않는다', isHidden(containerEl.find('bases-plus-notice')));

		view.data = new BasesQueryResult([entry], CAL_PROPS);
		view.onDataUpdated();
		await new Promise((resolve) => setTimeout(resolve, 260));

		const tasks = itemsOn(containerEl, at).filter((slot) => slot.taskEl);
		const taskOf = (text) => tasks.find((slot) => taskTextOf(slot) === text);
		const texts = tasks.map(taskTextOf);

		check('태스크가 자기 기한 칸에 선다', tasks.length === 3, String(tasks.length));
		check('미완은 빈 네모다', !!taskOf('측정 기준 정리') && taskOf('측정 기준 정리').taskEl.find('bases-plus-cal-check').text === '☐');
		check('완료는 취소선이 붙는다', !!taskOf('코워크 이관') && taskOf('코워크 이관').taskEl.hasClass('is-done'));
		check('취소는 완료와 다른 표식이다',
			!!taskOf('취소된 일') && taskOf('취소된 일').taskEl.hasClass('is-cancelled') && !taskOf('취소된 일').taskEl.hasClass('is-done'));
		check('완료·취소 글리프가 갈린다',
			taskOf('코워크 이관').taskEl.find('bases-plus-cal-check').text === '☑' &&
			taskOf('취소된 일').taskEl.find('bases-plus-cal-check').text === '☒');
		// 할 일이 위, 끝난 것(완료·취소)이 아래다(1.2 요구 27). 각 묶음 안은 이름순이다.
		const byName = (list) => list.slice().sort((a, b) => a.localeCompare(b));
		check('할 일이 위, 끝난 것이 아래 — 각 묶음 안은 이름순이다 (1.2 요구 27)',
			texts.join(',') === byName(['측정 기준 정리']).concat(byName(['코워크 이관', '취소된 일'])).join(','), texts.join(','));
		check('기한 없는 태스크는 안 나온다', texts.indexOf('기한 없는 일') === -1);
		check('dataview 형식은 안 잡힌다(알려진 한계)', texts.every((text) => text.indexOf('dataview') === -1));
		check('설명에서 이모지·날짜를 뗀다', texts.indexOf('코워크 이관') !== -1, texts.join(','));
		check('파일 칩은 자기 날짜 칸에 그대로 있다', itemsOn(containerEl, dayOfMonth(2)).some((slot) => slot.itemEl));
		check('본문을 읽은 파일은 태스크가 있는 파일뿐이다', new Set(app.vault.reads).size === 1, app.vault.reads.join(','));

		const before = app.vault.reads.length;
		view.data = new BasesQueryResult([entry], CAL_PROPS);
		view.onDataUpdated();
		await new Promise((resolve) => setTimeout(resolve, 20));
		check('수정 시각이 같으면 본문을 다시 읽지 않는다', app.vault.reads.length === before, String(app.vault.reads.length));

		entry.file.stat.mtime = 5;
		view.data = new BasesQueryResult([entry], CAL_PROPS);
		view.onDataUpdated();
		await new Promise((resolve) => setTimeout(resolve, 20));
		check('파일이 바뀌면 다시 읽는다', app.vault.reads.length === before + 1);
		view.unload();
	}

	console.log('\n[68] tasks — Tasks 플러그인 경로 (판정 ③)');
	resetStubs();
	{
		const at = dayOfMonth(16);
		const entry = calEntry('업무 노트', isoOf(dayOfMonth(2)));
		const made = makeApp('visible', null, CAL_TYPES);
		// Tasks 가 듣고 있는 상황 — 요청을 받으면 그 자리에서 스냅숏을 돌려준다.
		made.app.workspace.on('obsidian-tasks-plugin:request-cache-update', (callback) => {
			callback({
				tasks: [
					{
						description: 'Tasks 가 해석한 일',
						status: { symbol: ' ', type: 'TODO' },
						dueDate: { format: () => isoOf(at) },
						taskLocation: { path: entry.file.path, lineNumber: 3 },
					},
				],
				state: 'Warm',
			});
		});

		const exported = require(BUNDLE);
		const PluginClass = exported.default || exported;
		const plugin = new PluginClass(made.app, { id: 'bases-plus' });
		await plugin.onload();
		const registration = plugin.basesViews.find((item) => item.id === 'bases-plus-calendar').registration;
		const containerEl = new FakeEl('div', 'bases-view');
		const view = registration.factory({ app: made.app }, containerEl);
		view.config = makeConfig({ stored: { startDate: 'note.start', endDate: 'note.end', showTasks: true } });
		view.allProperties = CAL_PROPS;
		view.data = new BasesQueryResult([entry], CAL_PROPS);
		made.app.vault.files[entry.file.path] = entry.file;
		view.onDataUpdated();
		await new Promise((resolve) => setTimeout(resolve, 20));

		const tasks = itemsOn(containerEl, at).filter((slot) => slot.taskEl);
		check('Tasks 가 준 태스크가 선다', tasks.length === 1 && taskTextOf(tasks[0]) === 'Tasks 가 해석한 일');
		check('본문을 읽지 않는다', made.app.vault.reads.length === 0, made.app.vault.reads.join(','));
		check('app.plugins 를 보지 않는다', made.app.plugins === undefined);

		made.app.workspace.trigger('obsidian-tasks-plugin:cache-update', {
			tasks: [
				{
					description: '갱신된 일',
					status: { symbol: 'x' },
					dueDate: { format: () => isoOf(at) },
					taskLocation: { path: entry.file.path, lineNumber: 3 },
				},
			],
			state: 'Warm',
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		const after = itemsOn(containerEl, at).filter((slot) => slot.taskEl);
		check('캐시 갱신이 화면에 반영된다', after.length === 1 && taskTextOf(after[0]) === '갱신된 일');
		check('완료 상태가 넘어온다', after[0].taskEl.hasClass('is-done'));
		view.unload();
	}

	console.log('\n[69] 열기·우클릭·추가 버튼 (명세 C4·E · 1차 19번)');
	resetStubs();
	{
		const at = dayOfMonth(11);
		const { view, containerEl, opened } = await mountCalendar([calEntry('Note A', isoOf(at))], { openMode: 'tab' });
		const slot = itemsOn(containerEl, at)[0];

		slot.el.dispatch('click', { button: 0 });
		await wait();
		check('항목을 누르면 설정된 방식으로 연다', opened.tabs.length === 1 && opened.tabs[0].file.basename === 'Note A');

		slot.el.dispatch('contextmenu');
		check('우클릭 메뉴가 한 항목이다', Menu.instances.length === 1 && Menu.instances[0].items.length === 1);
		check('메뉴 문구가 확정분과 같다', Menu.instances[0].items[0].title === 'Open with Bases Plus');

		// `+` 는 날짜 옆에 있고 **항목이 있든 없든** 같은 자리다(마스터 1차 19번).
		const busy = findDay(containerEl, at);
		const empty = findDay(containerEl, dayOfMonth(at.getDate() === 1 ? 2 : 1));
		check('추가 버튼이 날짜 줄 안에 있다', !!busy.head.find('bases-plus-cal-add'));
		check('항목이 있는 칸에도 추가 버튼이 있다', !!empty.head.find('bases-plus-cal-add') && !!busy.head.find('bases-plus-cal-add'));

		empty.head.find('bases-plus-cal-add').dispatch('click');
		await wait();
		check('추가 버튼이 그 날짜로 항목을 만든다',
			BasesView.created.length === 1 && BasesView.created[0].frontmatter.start === isoOf(dayOfMonth(at.getDate() === 1 ? 2 : 1)),
			JSON.stringify(BasesView.created));

		busy.head.find('bases-plus-cal-add').dispatch('click');
		await wait();
		check('항목이 있는 칸에서도 만들어진다', BasesView.created.length === 2 && BasesView.created[1].frontmatter.start === isoOf(at));
		view.unload();
	}

	console.log('\n[70] 속성 표시 — 칩 안에 "이름: 값" 목록 (1차 22번 수정)');
	resetStubs();
	{
		const at = dayOfMonth(9);
		const { view, containerEl } = await mountCalendar([calEntry('Note A', isoOf(at), null, '진행중')]);
		const slot = itemsOn(containerEl, at)[0];
		const propsEl = slot.el.find('bases-plus-cal-item-props');

		check('속성 목록이 칩 안에 있다', !isHidden(propsEl) && propsEl.parent.hasClass('bases-plus-cal-item'));
		check('속성 한 줄이 이름과 값이다',
			propsEl.children.length === 1 &&
			propsEl.children[0].find('bases-plus-cal-prop-name').text === 'status' &&
			propsEl.children[0].find('bases-plus-cal-prop-value').text === '진행중');
		check('값은 renderTo 로 그린다', propsEl.children[0].find('bases-plus-cal-prop-value').hasClass('bases-rendered-value'));
		check('이름은 다시 그리지 않는다', propsEl.textContent.indexOf('Note A') === -1);

		view.data = new BasesQueryResult([calEntry('Note A', isoOf(at))], ['file.name']);
		view.onDataUpdated();
		const after = itemsOn(containerEl, at)[0].el.find('bases-plus-cal-item-props');
		// 줄은 풀에서 재사용하므로 요소가 남는다 — **보이는 줄이 없어야** 한다(성2와 같은 규칙).
		check('속성을 끄면 목록이 사라진다',
			isHidden(after) && after.findAll('bases-plus-cal-item-prop').every((el) => isHidden(el)));
		view.unload();
	}

	console.log('\n[71] 임베드에서 잘리면 주 보기를 권한다 (명세 A4)');
	resetStubs();
	{
		const { view, containerEl } = await mountCalendar([calEntry('Note A', isoOf(dayOfMonth(10)))]);
		const notice = containerEl.find('bases-plus-notice');

		check('잘리지 않으면 띠가 없다', isHidden(notice));

		const embedEl = { clientHeight: 200 };
		containerEl.closest = (selector) => (selector === '.bases-embed' ? embedEl : null);
		containerEl.find('bases-plus-view').scrollHeight = 610;
		view.onDataUpdated();
		check('잘리면 주 보기를 권한다',
			!isHidden(containerEl.find('bases-plus-notice')) &&
			containerEl.find('bases-plus-notice').text === 'This calendar is taller than the embed. Set a height on the embed or use week view.');

		containerEl.find('bases-plus-view').scrollHeight = 180;
		view.onDataUpdated();
		check('들어가면 띠가 사라진다', isHidden(containerEl.find('bases-plus-notice')));
		view.unload();
	}

	console.log('\n[74] 년·월 선택 창 (1차 요청)');
	resetStubs();
	{
		const { view, containerEl } = await mountCalendar([calEntry('Note A', isoOf(dayOfMonth(10)))]);
		const periodEl = containerEl.find('bases-plus-cal-period');
		const title = periodEl.text;

		periodEl.dispatch('click');
		const modal = Modal.instances[Modal.instances.length - 1];
		check('기간 이름을 누르면 창이 뜬다', !!modal && modal.isOpen);
		check('확정분 대화상자 어휘를 쓴다', modal.modalEl.hasClass('bases-plus-modal'));
		check('월 12칸이 선다', modal.contentEl.findAll('bases-plus-period-month').length === 12);
		check('지금 달에 표식이 있다', modal.contentEl.findAll('bases-plus-period-month').filter((el) => el.hasClass('is-current')).length === 1);
		check('년 이동이 표 페이저 버튼 어휘다', modal.contentEl.findAll('bases-plus-pager-button').length === 2);

		const year = modal.contentEl.find('bases-plus-period-year').text;
		modal.contentEl.findAll('bases-plus-pager-button')[1].dispatch('click');
		check('년을 넘길 수 있다', modal.contentEl.find('bases-plus-period-year').text !== year);
		check('년만 넘겨서는 달력이 안 바뀐다', periodEl.text === title);

		modal.contentEl.findAll('bases-plus-period-month')[0].dispatch('click');
		check('월을 고르면 그 기간으로 간다', periodEl.text !== title, periodEl.text);
		check('고르면 창이 닫힌다', !modal.isOpen);
		view.unload();
	}

	console.log('\n[75] 칩 안 조작 — 체크박스·목록 속성 골격 (1차 요청)');
	resetStubs();
	{
		const at = dayOfMonth(18);
		const entry = calEntry('Note A', isoOf(at), null, '진행중', false);
		const { view, containerEl, frontmatter } = await mountCalendar([entry], {
			checkboxProperty: 'note.완료',
			listProperty: 'note.status',
		});
		const slot = itemsOn(containerEl, at)[0];
		const checkEl = slot.el.find('bases-plus-cal-check-box');
		const pillEl = slot.el.find('bases-plus-cal-item-pill');

		check('체크박스가 제목 앞에 선다', !isHidden(checkEl) && checkEl.parent.hasClass('bases-plus-cal-item-head'));
		check('꺼진 체크박스는 빈 네모다', checkEl.text === '☐' && !checkEl.hasClass('is-checked'));
		check('목록 값이 칩에 보인다', !isHidden(pillEl) && pillEl.text === '진행중');

		checkEl.dispatch('click');
		await wait();
		check('체크박스를 누르면 프론트매터가 바뀐다', frontmatter[entry.file.path]?.완료 === true, JSON.stringify(frontmatter));

		pillEl.dispatch('click');
		const menu = valuePicker();
		check('값을 누르면 후보가 메뉴로 뜬다', !!menu && menu.items.length >= 1, String(menu && menu.items.length));
		check('지금 값에 표시가 있다', menu.items.some((item) => item.title === '진행중' && item.checked === true));

		// 1.2 팀 결정 3 — 메뉴 맨 위가 새 값 칸이다. 지금 값을 다시 고르면 쓰지 않으므로 새 값을 쳐서 확인한다.
		menu.type('대기');
		menu.key('Enter');
		await wait();
		check('메뉴에서 고르면 프론트매터가 바뀐다', frontmatter[entry.file.path]?.status === '대기', JSON.stringify(frontmatter));

		// 옵션을 안 고르면 칩은 이름만 갖는다 — 최소 골격이라 조건부로만 선다.
		view.config.set('checkboxProperty', null);
		view.config.set('listProperty', null);
		view.onDataUpdated();
		const bare = itemsOn(containerEl, at)[0];
		check('안 고르면 체크박스·알약이 없다',
			isHidden(bare.el.find('bases-plus-cal-check-box')) && isHidden(bare.el.find('bases-plus-cal-item-pill')));
		view.unload();
	}

	console.log('\n[76] 호버 — 같은 항목의 조각 전체가 물든다 (1차 요청)');
	resetStubs();
	{
		const { view, containerEl } = await mountCalendar([
			calEntry('긴 일', isoOf(dayOfMonth(1)), isoOf(dayOfMonth(12))),
			calEntry('다른 일', isoOf(dayOfMonth(3))),
		]);
		const slots = calWeeks(containerEl).flatMap(calSlots);
		const longOnes = slots.filter((el) => el.getAttr('data-item') === 'notes/긴 일.md');

		check('주를 넘긴 조각이 둘 이상이다', longOnes.length >= 2, String(longOnes.length));
		check('조각마다 항목 표식이 붙는다', longOnes.every((el) => el.getAttr('data-item') === 'notes/긴 일.md'));

		longOnes[0].dispatch('pointerenter');
		check('같은 항목의 조각이 전부 물든다', longOnes.every((el) => el.hasClass('is-hovered')));
		check('다른 항목은 그대로다', slots.filter((el) => el.getAttr('data-item') === 'notes/다른 일.md').every((el) => !el.hasClass('is-hovered')));

		longOnes[0].dispatch('pointerleave');
		check('벗어나면 풀린다', slots.every((el) => !el.hasClass('is-hovered')));
		view.unload();
	}

	console.log('\n[77] 칩 색 — 기본은 거의 없고 Color by 로 들어온다 (2차 8번)');
	resetStubs();
	{
		const at = dayOfMonth(6);
		const entries = [
			calEntry('진행 노트', isoOf(at), null, '진행중'),
			calEntry('완료 노트', isoOf(at), null, '완료'),
			calEntry('긴 일', isoOf(dayOfMonth(2)), isoOf(dayOfMonth(9)), '진행중'),
		];
		const { view, containerEl, config } = await mountCalendar(entries);
		const itemOf = (text) => itemsOn(containerEl, at).find((slot) => itemTextOf(slot) === text).itemEl;

		check('색을 안 켜면 칩에 색 표식이 없다', !itemOf('진행 노트').hasClass('is-tinted'));
		// 2026-08-28 개정 — 기본 색 자리가 이 대화상자뿐이라 단추는 늘 선다(1.1 공통-2).
		check('머리 팔레트 버튼은 늘 서 있다', !isHidden(containerEl.find('bases-plus-cal-tool')));

		view.config.set('colorBy', 'note.status');
		view.onDataUpdated();
		check('색을 켜면 칩에 표식이 붙는다', itemOf('진행 노트').hasClass('is-tinted'));
		check('값이 다르면 색이 갈린다',
			itemOf('진행 노트').style['--bases-plus-cal-color'] !== itemOf('완료 노트').style['--bases-plus-cal-color'],
			`${itemOf('진행 노트').style['--bases-plus-cal-color']} / ${itemOf('완료 노트').style['--bases-plus-cal-color']}`);
		// 색은 커스텀 속성으로만 들어간다 — setCssStyles 는 `--x` 를 조용히 버린다(타임라인 실측).
		check('색이 커스텀 속성으로 들어간다', /^var\(--bases-plus-series-\d\)$/.test(itemOf('진행 노트').style['--bases-plus-cal-color']));
		check('팔레트 버튼이 드러난다', !isHidden(containerEl.find('bases-plus-cal-tool')));

		// 왼쪽 띠는 기간이 **실제로 시작하는 조각에만** 선다.
		const pieces = calWeeks(containerEl)
			.flatMap(calSlots)
			.filter((el) => el.getAttr('data-item') === 'notes/긴 일.md')
			.map((el) => el.find('bases-plus-cal-item'));
		check('띠는 시작 조각에만 붙는다',
			pieces.filter((el) => el.hasClass('is-band')).length === 1,
			pieces.map((el) => (el.hasClass('is-band') ? 'band' : '-')).join(','));

		containerEl.find('bases-plus-cal-tool').dispatch('click');
		const modal = Modal.instances[Modal.instances.length - 1];
		check('팔레트가 타임라인과 같은 대화상자다', !!modal && modal.modalEl.hasClass('bases-plus-bar-color-modal'));
		// 값 줄의 스와치는 **목록 안**에서 집는다 — 맨 위 기본 색 줄의 것을 누르면 다른 키에 저장된다(공통-2).
		modal.contentEl.find('bases-plus-bar-color-list').findAll('bases-plus-bar-color-swatch')[2].dispatch('click');
		check('고른 색이 타임라인과 같은 키에 저장된다', !!config.stored.barColors, JSON.stringify(config.stored.barColors));
		check('기본 색 키는 건드리지 않는다', config.stored.defaultColor === undefined, JSON.stringify(config.stored.defaultColor));
		view.unload();
	}

	console.log('\n[78] 속성 줄 — 정렬·표시 방식·빈 값 (2차 10번)');
	resetStubs();
	{
		const at = dayOfMonth(7);
		const entry = makeEntry('Note A', {
			'file.file': fileValue('Note A'),
			'note.start': dateValue(isoOf(at)),
			'note.status': textValue('진행중'),
			'note.due': nullValue(),
		});
		const { view, containerEl } = await mountCalendar([entry], {}, { properties: ['file.name', 'note.status', 'note.due'] });
		const rowsOf = () => itemsOn(containerEl, at)[0].el.findAll('bases-plus-cal-item-prop').filter((el) => !isHidden(el));

		// 이름과 값이 **두 열 그리드**라 줄마다 값이 같은 x 에서 시작한다(캡처 지적).
		check('이름과 값이 한 줄의 두 조각이다',
			rowsOf()[0].children.length === 2 &&
			rowsOf()[0].children[0].hasClass('bases-plus-cal-prop-name') &&
			rowsOf()[0].children[1].hasClass('bases-plus-cal-prop-value'));
		check('빈 값 줄은 기본으로 접힌다', rowsOf().length === 1, String(rowsOf().length));

		view.config.set('showEmptyProperties', true);
		view.onDataUpdated();
		check('켜면 빈 값도 줄을 세운다', rowsOf().length === 2, String(rowsOf().length));
		check('빈 값은 자리표시자를 세운다', !!rowsOf()[1].find('bases-plus-cal-prop-empty'));

		view.config.set('propertyDisplay', 'values');
		view.onDataUpdated();
		check('값만 보기에서는 이름을 감춘다', rowsOf().every((el) => isHidden(el.find('bases-plus-cal-prop-name'))));
		check('값만 보기 표식이 붙는다', itemsOn(containerEl, at)[0].el.find('bases-plus-cal-item-props').hasClass('is-values-only'));
		// 두 옵션은 **조합으로** 동작한다(3차 6번 — 값만 보기에서 빈 값 옵션이 안 먹는 것으로 보였다).
		check('값만 보기에서도 빈 값 줄이 선다', rowsOf().length === 2, String(rowsOf().length));
		check('빈 값은 여기서도 자리표시자를 세운다', !!rowsOf()[1].find('bases-plus-cal-prop-empty'));
		// 이름이 없으니 **툴팁이 어떤 속성인지 답한다**(모호함 처리).
		check('값에 속성 이름이 툴팁으로 붙는다',
			rowsOf()[0].find('bases-plus-cal-prop-value').getAttr('aria-label') === 'status',
			String(rowsOf()[0].find('bases-plus-cal-prop-value').getAttr('aria-label')));

		view.config.set('showEmptyProperties', false);
		view.onDataUpdated();
		check('값만 보기에서 끄면 빈 줄이 사라진다', rowsOf().length === 1, String(rowsOf().length));
		view.unload();
	}

	console.log('\n[79] 칩 안 바로 수정 — 목록형·날짜·체크박스 (2차 10번)');
	resetStubs();
	{
		const at = dayOfMonth(8);
		const entry = makeEntry('Note A', {
			'file.file': fileValue('Note A'),
			'note.start': dateValue(isoOf(at)),
			'note.status': textValue('진행중'),
			'note.due': dateValue(isoOf(dayOfMonth(20))),
			'note.완료': boolValue(false),
			'note.priority': numberValue(3),
		});
		const { view, containerEl, frontmatter, opened } = await mountCalendar([entry], {}, {
			properties: ['file.name', 'note.status', 'note.due', 'note.완료', 'note.priority'],
			types: Object.assign({}, CAL_TYPES, { due: 'date', 테스트: 'multitext' }),
		});
		const rows = () => itemsOn(containerEl, at)[0].el.findAll('bases-plus-cal-item-prop').filter((el) => !isHidden(el));
		const rowFor = (name) => rows().find((el) => el.find('bases-plus-cal-prop-name').text === name);

		// 1.2 요구 12(팀 결정 3) — 글·숫자 줄도 그 자리에서 고친다. 1.1 까지는 숫자·글 줄에 표식이 없었다.
		check('노트 속성 줄은 글·숫자까지 전부 고치는 줄이다 (1.2 요구 12)',
			['status', 'due', '완료', 'priority'].every((name) => rowFor(name).hasClass('is-editable')),
			rows().map((el) => `${el.find('bases-plus-cal-prop-name').text}:${el.hasClass('is-editable')}`).join(' '));

		rowFor('완료').find('bases-plus-cal-prop-value').dispatch('click');
		await wait();
		check('체크박스 값을 누르면 뒤집힌다', frontmatter[entry.file.path]?.완료 === true, JSON.stringify(frontmatter));

		rowFor('due').find('bases-plus-cal-prop-value').dispatch('click');
		check('날짜 값을 누르면 그 자리에 입력칸이 뜬다', !!rowFor('due').find('bases-plus-cal-cell-input') || !!rowFor('due').find('bases-plus-cell-input'));
		check('수정 클릭이 열기로 새지 않는다', opened.tabs.length === 0 && Modal.instances.length === 0);
		view.unload();
	}

	console.log('\n[80] 체크박스 — 속성이 없는 노트 (2차 11번 하위)');
	resetStubs();
	{
		const at = dayOfMonth(5);
		const has = calEntry('있는 노트', isoOf(at), null, '진행중', false);
		const missing = calEntry('없는 노트', isoOf(at), null, '진행중');
		const { view, containerEl } = await mountCalendar([has, missing], { checkboxProperty: 'note.완료' });
		const boxOf = (name) => itemsOn(containerEl, at).find((slot) => itemTextOf(slot) === name).el.find('bases-plus-cal-check-box');

		check('속성이 있는 노트에는 체크박스가 선다', !isHidden(boxOf('있는 노트')));
		// 없는 속성 자리에 컨트롤을 세우면 눌렀을 때 없던 키가 생긴다 — 기본은 안 세운다.
		check('속성이 없는 노트에는 기본으로 안 세운다', isHidden(boxOf('없는 노트')));

		view.config.set('checkboxWhenMissing', true);
		view.onDataUpdated();
		check('옵션을 켜면 없는 노트에도 세운다', !isHidden(boxOf('없는 노트')));
		check('그 체크박스는 꺼진 상태다', boxOf('없는 노트').text === '☐');
		view.unload();
	}

	console.log('\n[81] 끝단 드래그 — 포인터가 선 칸이 목표 날짜다 (2·3차 요청)');
	resetStubs();
	{
		// 한 주 안에 온전히 드는 표본이라야 시작 조각에 끝 손잡이가 선다 — 12·14 일은 달에 따라 갈라진다.
		const from = weekSafeFrom();
		const to = dayOfMonth(from.getDate() + 2);
		const entry = calEntry('기간 일', isoOf(from), isoOf(to));
		const single = calEntry('하루 일', isoOf(dayOfMonth(16)));
		const { view, containerEl, frontmatter } = await mountCalendar([entry, single]);
		layoutCalendar(containerEl);

		const rootEl = containerEl.find('bases-plus-view');
		const slotOf = (name, date) => itemsOn(containerEl, date).find((slot) => itemTextOf(slot) === name);
		const span = slotOf('기간 일', from);
		check('기간 항목에 양 끝 손잡이가 선다',
			!isHidden(span.el.find('bases-plus-cal-handle')) && !isHidden(span.el.findAll('bases-plus-cal-handle')[1]));

		const endHandle = span.el.findAll('bases-plus-cal-handle')[1];
		const target = dayOfMonth(17);
		const columnBefore = span.el.style.gridColumn;
		grabAt(containerEl, endHandle, to, 1);
		dragTo(containerEl, to, 1);
		// 같은 칸 안에서는 날짜가 안 바뀌므로 자리도 그대로다 — 클릭과 드래그를 가르는 경계(확정 5).
		check('같은 칸 안에서는 자리를 안 바꾼다', span.el.style.gridColumn === columnBefore, `${columnBefore} -> ${span.el.style.gridColumn}`);

		dragTo(containerEl, target, 1);
		dropAt(containerEl, target, 1);
		await wait();
		check('끝을 끌면 포인터가 선 칸의 날짜가 종료가 된다',
			frontmatter[entry.file.path]?.end === isoOf(target), JSON.stringify(frontmatter[entry.file.path]));
		check('시작은 건드리지 않는다', frontmatter[entry.file.path]?.start === undefined);
		check('놓으면 드래그가 끝난다', !containerEl.findAll('bases-plus-cal-item').some((el) => el.hasClass('is-dragging')));
		check('놓으면 루트가 캡처를 놓는다', rootEl.captured === null);

		// 하루짜리를 끌면 **기간이 된다** — 없던 종료가 이때 생긴다.
		const one = slotOf('하루 일', dayOfMonth(16));
		grabAt(containerEl, one.el.findAll('bases-plus-cal-handle')[1], dayOfMonth(16), 2);
		dragTo(containerEl, dayOfMonth(18), 2);
		dropAt(containerEl, dayOfMonth(18), 2);
		await wait();
		check('하루짜리를 끌면 기간이 된다', frontmatter[single.file.path]?.end === isoOf(dayOfMonth(18)), JSON.stringify(frontmatter[single.file.path]));

		// 뒤집힌 기간을 만들지 않는다 — 시작을 종료 뒤로 끌면 종료에서 멈춘다.
		const span2 = slotOf('기간 일', from);
		grabAt(containerEl, span2.el.find('bases-plus-cal-handle'), from, 3);
		dragTo(containerEl, dayOfMonth(20), 3);
		dropAt(containerEl, dayOfMonth(20), 3);
		await wait();
		check('시작을 종료 뒤로 끌면 종료에서 멈춘다',
			frontmatter[entry.file.path]?.start === isoOf(to), JSON.stringify(frontmatter[entry.file.path]));
		check('손잡이 클릭은 열기로 새지 않는다', Modal.instances.length === 0);

		/*
		 * 끈 직후의 클릭은 삼키고 **그 뒤의 클릭은 산다.** 표식으로 두면 그 클릭이 우리 슬롯이 아니라
		 * 캡처를 쥔 루트로 갈 때 표식이 남아 다음 진짜 클릭까지 삼킨다 — 열기가 조용히 죽는 종류다.
		 */
		const opener = slotOf('기간 일', from);
		opener.el.dispatch('click', { button: 0 });
		await wait();
		check('끈 직후의 클릭은 열지 않는다', Modal.instances.length === 0);
		await new Promise((resolve) => setTimeout(resolve, 260));
		opener.el.dispatch('click', { button: 0 });
		await wait();
		check('그 뒤의 클릭은 평소대로 연다', Modal.instances.length === 1, String(Modal.instances.length));
		view.unload();
	}

	console.log('\n[83] 드래그 — 캡처가 재배치를 견딘다 (4차 4·5번의 원인)');
	resetStubs();
	{
		const a = calEntry('A 일정', isoOf(dayOfMonth(10)), isoOf(dayOfMonth(12)));
		const b = calEntry('B 일정', isoOf(dayOfMonth(13)), isoOf(dayOfMonth(14)));
		const { view, containerEl, frontmatter } = await mountCalendar([a, b]);
		layoutCalendar(containerEl);

		const rootEl = containerEl.find('bases-plus-view');
		const slotOf = (name, date) => itemsOn(containerEl, date).find((slot) => itemTextOf(slot) === name);
		const aEnd = slotOf('A 일정', dayOfMonth(10)).el.findAll('bases-plus-cal-handle')[1];

		grabAt(containerEl, aEnd, dayOfMonth(12), 1);
		/*
		 * **캡처는 뷰 루트가 쥔다.** 손잡이에 쥐게 하면 미리보기가 그리드를 다시 배치하는 순간 그 요소가
		 * 부모에 다시 붙어 실물 DOM 이 캡처를 암묵 해제한다 — 그 뒤로는 떼도 드래그가 안 끝난다(4차 4번).
		 */
		check('캡처를 루트가 쥔다', rootEl.captured === 1 && aEnd.captured === null);

		dragTo(containerEl, dayOfMonth(14), 1);
		check('미리보기로 다시 배치해도 캡처가 남는다', rootEl.captured === 1);

		// 미리보기는 **끝난 뒤와 같은 모습**이어야 한다 — 끌던 칩만 옮기면 이웃 위에 겹쳐 그려진다.
		const bDuring = slotOf('B 일정', dayOfMonth(13));
		const aDuring = slotOf('A 일정', dayOfMonth(10));
		check('미리보기에서 이웃이 다른 줄로 밀린다', slotAt(bDuring.el).lane !== slotAt(aDuring.el).lane,
			`A lane ${slotAt(aDuring.el).lane} / B lane ${slotAt(bDuring.el).lane}`);

		dropAt(containerEl, dayOfMonth(14), 1);
		await wait();
		check('끈 항목만 저장된다', !!frontmatter[a.file.path] && !frontmatter[b.file.path], JSON.stringify(frontmatter));
		check('놓으면 드래그가 끝난다', !containerEl.findAll('bases-plus-cal-item').some((el) => el.hasClass('is-dragging')));

		/*
		 * 갇힌 드래그가 없어야 **다음 제스처가 자기 항목에 간다.** 예전에는 앞 드래그가 안 끝나 이웃을
		 * 잡아도 앞 항목이 바뀌었다 — 마스터가 "옆 일정이 같이 변한다"로 본 경로다(4차 4번 재현으로 확정).
		 */
		layoutCalendar(containerEl);
		const bStart = slotOf('B 일정', dayOfMonth(13)).el.find('bases-plus-cal-handle');
		grabAt(containerEl, bStart, dayOfMonth(13), 1);
		dragTo(containerEl, dayOfMonth(11), 1);
		dropAt(containerEl, dayOfMonth(11), 1);
		await wait();
		check('다음 제스처는 자기 항목에 간다', frontmatter[b.file.path]?.start === isoOf(dayOfMonth(11)), JSON.stringify(frontmatter));

		// 주를 넘는 드래그 — 위 줄의 날짜로 올라간다(3차 11번 ⓑ).
		const long = calEntry('두 주 일', isoOf(dayOfMonth(3)), isoOf(dayOfMonth(17)));
		view.data = new BasesQueryResult([long], CAL_PROPS);
		view.onDataUpdated();
		layoutCalendar(containerEl);

		const pieces = calWeeks(containerEl).flatMap(calSlots).filter((el) => el.getAttr('data-item') === 'notes/두 주 일.md');
		const endOfLast = pieces[pieces.length - 1].findAll('bases-plus-cal-handle')[1];
		const upper = dayOfMonth(11);
		grabAt(containerEl, endOfLast, dayOfMonth(17), 4);
		dragTo(containerEl, upper, 4);
		dropAt(containerEl, upper, 4);
		await wait();
		check('위 줄의 날짜로 올라간다', frontmatter[long.file.path]?.end === isoOf(upper), JSON.stringify(frontmatter[long.file.path]));

		// Esc 로 멈추면 저장하지 않는다.
		layoutCalendar(containerEl);
		const again = calWeeks(containerEl).flatMap(calSlots).filter((el) => el.getAttr('data-item') === 'notes/두 주 일.md')[0];
		const before = JSON.stringify(frontmatter[long.file.path]);
		grabAt(containerEl, again.find('bases-plus-cal-handle'), dayOfMonth(3), 5);
		dragTo(containerEl, dayOfMonth(5), 5);
		global.document.listeners
			.filter((l) => l.type === 'keydown')
			.forEach((l) => l.cb({ key: 'Escape', preventDefault() {} }));
		await wait();
		check('Esc 로 멈추면 저장하지 않는다', JSON.stringify(frontmatter[long.file.path]) === before, before);
		check('Esc 뒤에는 드래그가 남지 않는다', containerEl.find('bases-plus-view').captured === null);
		view.unload();
	}

	console.log('\n[84] 몸통 드래그 — 기능 취소분 잔존 0 (마스터 4차 6·7번)');
	resetStubs();
	{
		const at = dayOfMonth(9);
		const entry = calEntry('이동 일', isoOf(at), isoOf(dayOfMonth(11)));
		const { view, containerEl, frontmatter, opened } = await mountCalendar([entry], { openMode: 'tab' });
		layoutCalendar(containerEl);

		const slot = itemsOn(containerEl, at)[0];
		const body = slot.el.find('bases-plus-cal-item');
		const before = JSON.stringify(frontmatter[entry.file.path] ?? null);

		// 몸통을 눌러 끌어도 아무 일도 없다 — 취소된 기능이라 경로가 없어야 한다.
		body.dispatch('pointerdown', Object.assign({ button: 0, pointerId: 1, target: body }, pointOn(containerEl, at)));
		check('몸통을 눌러도 드래그가 시작되지 않는다', containerEl.find('bases-plus-view').captured === null);
		dragTo(containerEl, dayOfMonth(13), 1);
		dropAt(containerEl, dayOfMonth(13), 1);
		await wait();
		check('몸통을 끌어도 날짜가 안 바뀐다', JSON.stringify(frontmatter[entry.file.path] ?? null) === before, before);
		check('몸통에 드래그 표식이 안 붙는다', !body.hasClass('is-dragging'));

		// 칩 클릭 열기는 그대로 산다(8번 성공분).
		slot.el.dispatch('click', { button: 0 });
		await wait();
		check('칩을 누르면 그대로 열린다', opened.tabs.length === 1, String(opened.tabs.length));
		view.unload();
	}

	console.log('\n[72] 요소 재사용 — 갱신마다 다시 만들지 않는다 (성2)');
	resetStubs();
	{
		const at = dayOfMonth(10);
		const entries = [calEntry('Note A', isoOf(at), isoOf(dayOfMonth(13))), calEntry('Note B', isoOf(at))];
		const { view, containerEl } = await mountCalendar(entries);
		const firstWeek = calWeeks(containerEl)[0];
		const firstSlot = calSlots(findDay(containerEl, at).week)[0];
		const before = containerEl.countNodes();
		const listeners = firstSlot.listeners.length;

		for (let i = 0; i < 5; i++) view.onDataUpdated();

		check('주 요소를 재사용한다', calWeeks(containerEl)[0] === firstWeek);
		check('슬롯 요소를 재사용한다', calSlots(findDay(containerEl, at).week)[0] === firstSlot);
		check('갱신해도 노드가 늘지 않는다', containerEl.countNodes() === before, `${before} -> ${containerEl.countNodes()}`);
		check('갱신해도 슬롯 리스너가 누적되지 않는다', firstSlot.listeners.length === listeners);

		/*
		 * 주 요소는 **풀**이다 — 6줄짜리 달을 밟으면 여섯 번째 주가 생기고, 5줄 달로 돌아와도 지우지 않고
		 * 숨겨 둔다(`calendarView.ts` 의 `getWeek` 과 남는 주 `hide()`). 그러니 기대값은 "옮겨도 안 는다"가
		 * 아니라 **"한 바퀴 돌고 나면 더는 안 는다"** 다. 옛 기대값은 이번 달이 5줄이고 다음 달이 6줄인
		 * 달에만 빨개졌다(왕복을 여섯 번 해도 252 -> 288 뒤로는 288 고정 — 쌓이지 않는다).
		 */
		const navButton = (index) => containerEl.find('bases-plus-cal-nav').findAll('bases-plus-pager-button')[index];
		const roundTrip = () => {
			const seen = [];
			for (let i = 0; i < 12; i++) { navButton(1).dispatch('click'); seen.push(calWeeks(containerEl).length); }
			for (let i = 0; i < 12; i++) navButton(0).dispatch('click');
			return seen;
		};

		const weeksAtStart = calWeeks(containerEl).length;
		const seen = roundTrip();
		const pooled = containerEl.countNodes();

		// 열두 달을 훑으면 어느 달에서 시작해도 5줄 달과 6줄 달을 둘 다 밟는다(2024~2040 창 408개 실측).
		check('오가는 동안 5줄 달과 6줄 달을 모두 밟는다', seen.includes(5) && seen.includes(6), seen.join(''));
		check('돌아오면 처음과 같은 줄 수다', calWeeks(containerEl).length === weeksAtStart, `${weeksAtStart} -> ${calWeeks(containerEl).length}`);

		roundTrip();
		check('한 바퀴 더 돌아도 요소가 쌓이지 않는다', containerEl.countNodes() === pooled, `${pooled} -> ${containerEl.countNodes()}`);

		view.unload();
		check('뷰 루트를 컨테이너에서 뗀다', containerEl.find('bases-plus-view') === null);
		check('슬롯 리스너를 푼다', firstSlot.listeners.length === 0);
	}

	console.log('\n[73] 렌더가 실패해도 루트를 지우지 않는다 (임베드 함정 B)');
	resetStubs();
	{
		const { view, containerEl } = await mountCalendar([calEntry('Note A', isoOf(dayOfMonth(10)))]);

		view.data = { get data() { throw new Error('boom'); } };
		view.onDataUpdated();

		check('루트가 남는다', !!containerEl.find('bases-plus-view'));
		check('오류 줄이 뜬다', !isHidden(containerEl.find('bases-plus-error')));
		check('문구가 확정분과 같다', containerEl.find('bases-plus-error').text === 'Bases Plus could not render this view. Open the developer console for the reason.');
		view.unload();
	}
}

// ── 그래프 (4단계) ──────────────────────────────────────────────────────────────────
/** x 하나·y 여럿. 값은 전부 **값 객체에서** 읽는 경로를 태운다(숫자·날짜는 화면 글자가 비어 있다). */
const GRAPH_PROPS = ['file.name', 'note.date', 'note.sales'];
/** 두 시리즈가 필요한 자리 — 표시 속성에 숫자 속성을 하나 더 얹는다. */
const GRAPH_TWO = { properties: ['file.name', 'note.date', 'note.sales', 'note.visits'] };
const GRAPH_TYPES = { date: 'date', sales: 'number', visits: 'number', stage: 'text' };
/**
 * 하네스에는 레이아웃이 없어 플롯 상자를 심는다 — 좌표가 서야 축·선·점을 실측할 수 있다.
 * 여백은 뷰가 아는 값과 같다(왼쪽 36 · 오른쪽 8 · 위 8 · 아래 30).
 */
const GRAPH_WIDTH = 640;
const GRAPH_HEIGHT = 240;
const G_LEFT = 36;
const G_RIGHT = GRAPH_WIDTH - 8;
const G_TOP = 8;
const G_BOTTOM = GRAPH_HEIGHT - 30;

function gEntry(name, date, sales, visits, stage) {
	const values = { 'file.file': fileValue(name) };
	if (date !== null && date !== undefined) values['note.date'] = typeof date === 'string' && /^\d{4}-/.test(date) ? dateValue(date) : textValue(String(date));
	if (sales !== null && sales !== undefined) values['note.sales'] = typeof sales === 'number' ? numberValue(sales) : textValue(sales);
	if (visits !== null && visits !== undefined) values['note.visits'] = numberValue(visits);
	if (stage !== undefined) values['note.stage'] = textValue(stage);
	return makeEntry(name, values);
}

async function mountGraph(entries, stored, options) {
	const opts = options || {};
	const made = makeApp('visible', null, opts.types || GRAPH_TYPES);
	const exported = require(BUNDLE);
	const PluginClass = exported.default || exported;
	const plugin = new PluginClass(made.app, { id: 'bases-plus' });
	await plugin.onload();

	const registration = plugin.basesViews.find((item) => item.id === 'bases-plus-graph').registration;
	const containerEl = new FakeEl('div', 'bases-view');
	containerEl.addClass('is-loading');
	const properties = opts.properties || GRAPH_PROPS;
	const config = makeConfig({
		stored: Object.assign({ xProperty: 'note.date' }, stored),
	});

	const view = registration.factory({ app: made.app }, containerEl);
	view.config = config;
	view.allProperties = properties;
	view.data = new BasesQueryResult(entries, properties);
	view.onDataUpdated();

	// 상자를 심고 한 번 더 그린다 — 실물에서는 첫 렌더에 이미 레이아웃이 있다.
	const plotEl = containerEl.find('bases-plus-graph-plot');
	if (plotEl) {
		plotEl.clientWidth = opts.width || GRAPH_WIDTH;
		plotEl.clientHeight = opts.height || GRAPH_HEIGHT;
		view.onDataUpdated();
	}

	return Object.assign({ plugin, view, containerEl, config, registration, properties, plotEl }, made);
}

const gTagged = (el, tag) => (el ? el.children.filter((child) => child.tag === tag) : []);
const gCanvas = (containerEl) => containerEl.find('bases-plus-graph-canvas');
const gGridLines = (containerEl) => gTagged(containerEl.find('bases-plus-graph-grid'), 'line');
const gGridTexts = (containerEl) => gTagged(containerEl.find('bases-plus-graph-grid'), 'text').map((el) => el.text);
const gAxisTexts = (containerEl) => gTagged(containerEl.find('bases-plus-graph-axis'), 'text').map((el) => el.text);
const gAxisLine = (containerEl) => gTagged(containerEl.find('bases-plus-graph-axis'), 'line')[0];
const gPaths = (containerEl) => containerEl.findAll('bases-plus-graph-line');
const gDots = (containerEl) => containerEl.findAll('bases-plus-graph-dot').filter((el) => !isHidden(el));
const gLegend = (containerEl) => containerEl.findAll('bases-plus-graph-legend-item').filter((el) => !isHidden(el));
/** `M12,34 L56,78` → [[12,34],[56,78]] */
const gPoints = (pathEl) => String(pathEl.attrs.d).split(' ').map((seg) => seg.slice(1).split(',').map(Number));
const gDotAt = (el) => ({ x: parseFloat(el.style.left), y: parseFloat(el.style.top) });
const gColorOf = (el) => el.style['--bases-plus-graph-color'];
const gNotice = (containerEl) => { const el = containerEl.find('bases-plus-notice'); return el && !isHidden(el) ? el.text : null; };
const gRail = (containerEl) => containerEl.find('bases-plus-graph-rail');
const gRailTrack = (containerEl) => containerEl.find('bases-plus-graph-rail-track');
/**
 * 띠의 치수를 심는다 — 브라우저가 하는 일(스타일 폭 → 실제 폭)을 하네스가 대신한다.
 * 이걸 안 하면 스크롤 계산이 전부 0 대 0 이라 **끌어도 아무 일도 안 일어나는 것을 통과시킨다.**
 */
const seedRail = (containerEl, view) => {
	const rail = gRail(containerEl);
	rail.clientWidth = G_RIGHT - G_LEFT;
	gRailTrack(containerEl).offsetWidth = Math.round(parseFloat(gRailTrack(containerEl).style.width || '0'));
	view.onDataUpdated();
	gRailTrack(containerEl).offsetWidth = Math.round(parseFloat(gRailTrack(containerEl).style.width || '0'));
};
/** 띠를 그 자리로 끈다 — 실물처럼 위치를 바꾸고 scroll 이벤트를 낸다. */
const scrollRail = (containerEl, at) => {
	const rail = gRail(containerEl);
	rail.scrollLeft = at;
	rail.dispatch('scroll');
};

async function graphTests() {
	console.log('\n[74] 그래프 — 등록·골격');
	resetStubs();
	{
		const { view, containerEl, registration } = await mountGraph([
			gEntry('Note A', '2026-08-01', 40),
			gEntry('Note B', '2026-08-05', 55),
		]);

		check('뷰가 등록된다', !!registration);
		check('표시 이름에 Bases 단독이 없다', registration.name === 'Plus graph', registration.name);
		check('아이콘은 코어 선형 차트 글리프', registration.icon === 'line-chart', registration.icon);
		check('뷰 타입이 .base 계약 그대로', view.type === 'bases-plus-graph', view.type);
		check('is-loading 을 뗀다', !containerEl.hasClass('is-loading'));
		check('루트가 그래프 표식을 갖는다', containerEl.find('bases-plus-view').hasClass('is-graph'));

		const graphEl = containerEl.find('bases-plus-graph');
		const order = graphEl.children.map((el) => Array.from(el.classes)[0]);
		check('범례가 플롯 위에 온다', order.indexOf('bases-plus-graph-legend') < order.indexOf('bases-plus-graph-plot'), order.join('|'));
		check('안내 띠가 맨 위', order[0] === 'bases-plus-notice', order.join('|'));

		check('플롯은 SVG 캔버스를 갖는다', gCanvas(containerEl).svg === true && gCanvas(containerEl).tag === 'svg');
		check('격자·축·선이 캔버스 안', !!gCanvas(containerEl).find('bases-plus-graph-grid') && !!gCanvas(containerEl).find('bases-plus-graph-lines'));
		// 점은 HTML 이라야 옵시디언 툴팁이 뜬다 — 스텁이 SVG 툴팁을 거부하므로 이 줄이 회귀 감시선이다.
		check('점 층은 HTML 이다', containerEl.find('bases-plus-graph-dots').svg !== true);
		check('점도 HTML 이다', gDots(containerEl)[0].svg !== true);
		check('렌더 오류가 없다', isHidden(containerEl.find('bases-plus-error')));
		view.unload();
	}

	console.log('\n[75] 속성 미지정 — 빈 좌표축을 남기지 않는다 (D)');
	resetStubs();
	{
		const both = await mountGraph([gEntry('Note A', '2026-08-01', 40)], { xProperty: null, yProperties: null });
		check('안내 문구가 명세 그대로', gNotice(both.containerEl) === 'Choose an X and Y property to draw the graph.', String(gNotice(both.containerEl)));
		check('플롯을 그리지 않는다', isHidden(both.containerEl.find('bases-plus-graph-plot')));
		check('범례도 없다', isHidden(both.containerEl.find('bases-plus-graph-legend')));
		check('축도 안 그린다', gGridLines(both.containerEl).length === 0);
		both.view.unload();

		const onlyX = await mountGraph([gEntry('Note A', '2026-08-01', 40)], null, { properties: [] });
		check('표시 속성이 비어도 같은 안내', gNotice(onlyX.containerEl) === 'Choose an X and Y property to draw the graph.', String(gNotice(onlyX.containerEl)));
		onlyX.view.unload();
	}

	console.log('\n[76] 범례 — 이름(단위) · 선과 같은 색 변수 (C2·B2)');
	resetStubs();
	{
		const { view, containerEl } = await mountGraph(
			[gEntry('Note A', '2026-08-01', 40, 70), gEntry('Note B', '2026-08-05', 55, 62)],
			{ yUnits: ['만원', '명'] },
			GRAPH_TWO
		);

		const legend = gLegend(containerEl);
		check('시리즈마다 한 줄', legend.length === 2, String(legend.length));
		check('단위가 이름 뒤 괄호에 붙는다', legend[0].find('bases-plus-graph-legend-name').text === 'sales(만원)', legend[0].find('bases-plus-graph-legend-name').text);
		check('단위가 없으면 이름만', (await mountGraph([gEntry('Note A', '2026-08-01', 40)])).containerEl.find('bases-plus-graph-legend-name').text === 'sales');

		const swatches = containerEl.findAll('bases-plus-graph-swatch');
		const paths = gPaths(containerEl);
		check('첫 시리즈는 blue 자리', gColorOf(swatches[0]) === 'var(--bases-plus-series-1)', gColorOf(swatches[0]));
		check('둘째 시리즈는 orange 자리', gColorOf(swatches[1]) === 'var(--bases-plus-series-2)', gColorOf(swatches[1]));
		check('범례 점과 선이 같은 변수', gColorOf(swatches[0]) === gColorOf(paths[0]) && gColorOf(swatches[1]) === gColorOf(paths[1]));
		check('점도 같은 변수', gColorOf(gDots(containerEl)[0]) === gColorOf(paths[0]));
		view.unload();
	}

	console.log('\n[77] y 축 — 1·2·5 눈금 · 맨 위 눈금이 플롯 안 (B2·H)');
	resetStubs();
	{
		const { view, containerEl } = await mountGraph([
			gEntry('Note A', '2026-08-01', 40),
			gEntry('Note B', '2026-08-05', 88),
			gEntry('Note C', '2026-08-09', 134),
		]);

		check('사람이 읽는 수로 떨어진다', gGridTexts(containerEl).join('|') === '0|50|100|150', gGridTexts(containerEl).join('|'));
		const ys = gGridLines(containerEl).map((el) => Number(el.attrs.y1));
		check('맨 위 눈금이 플롯 안에 있다(음수 좌표 0건)', ys.every((y) => y >= 0), ys.join('|'));
		check('맨 위 눈금이 위 여백 위에 선다', Math.min.apply(null, ys) === G_TOP, String(Math.min.apply(null, ys)));
		check('0 눈금이 축 선 자리', Math.max.apply(null, ys) === G_BOTTOM, String(Math.max.apply(null, ys)));
		check('격자가 플롯 폭을 가로지른다', gGridLines(containerEl).every((el) => Number(el.attrs.x1) === G_LEFT && Number(el.attrs.x2) === G_RIGHT));
		check('x 축 선이 바닥에 선다', Number(gAxisLine(containerEl).attrs.y1) === G_BOTTOM);

		// 최대값 134 가 맨 위 눈금(150)보다 아래에 있어야 점이 축 밖으로 안 나간다.
		const top = Math.min.apply(null, gDots(containerEl).map((el) => gDotAt(el).y));
		check('가장 큰 값도 맨 위 눈금 아래', top > G_TOP, String(top));
		view.unload();
	}

	console.log('\n[78] 값이 없는 구간 — 기본은 끊고, 고르면 잇는다 (확정 4·F1)');
	resetStubs();
	{
		const entries = [
			gEntry('Note A', '2026-08-01', 40),
			gEntry('Note B', '2026-08-05', 55),
			gEntry('Note C', '2026-08-09', null, 80),
			gEntry('Note D', '2026-08-13', 88),
			gEntry('Note E', '2026-08-17', 96),
		];
		const broken = await mountGraph(entries);

		check('기본은 선이 끊어진다', gPaths(broken.containerEl).length === 2, String(gPaths(broken.containerEl).length));
		check('빈 자리에는 점이 없다', gDots(broken.containerEl).length === 4, String(gDots(broken.containerEl).length));
		broken.view.unload();

		const joined = await mountGraph(entries, { missingValues: 'connect' });
		check('Connect 면 한 조각', gPaths(joined.containerEl).length === 1, String(gPaths(joined.containerEl).length));
		check('이어도 없는 자리에 점은 안 찍는다', gDots(joined.containerEl).length === 4, String(gDots(joined.containerEl).length));
		joined.view.unload();

		// 끊긴 뒤 값이 하나뿐인 조각은 선이 아니라 점이다(D — "점이 하나뿐인 시리즈").
		const lonely = await mountGraph([
			gEntry('Note A', '2026-08-01', 40),
			gEntry('Note B', '2026-08-05', 55),
			gEntry('Note C', '2026-08-09', null, 80),
			gEntry('Note D', '2026-08-13', 88),
		]);
		check('혼자 남은 값은 선 없이 점만', gPaths(lonely.containerEl).length === 1 && gDots(lonely.containerEl).length === 3, `${gPaths(lonely.containerEl).length}/${gDots(lonely.containerEl).length}`);
		lonely.view.unload();
	}

	console.log('\n[79] 숫자가 아닌 값 — 그 점만 건너뛰고 행은 버리지 않는다 (D)');
	resetStubs();
	{
		const { view, containerEl } = await mountGraph(
			[
				gEntry('Note A', '2026-08-01', 40, 70),
				gEntry('Note B', '2026-08-05', 55, 62),
				gEntry('Note C', '2026-08-09', '미정', 80),
				gEntry('Note D', '2026-08-13', 88, 85),
				gEntry('Note E', '2026-08-17', 96, 91),
			],
			null,
			GRAPH_TWO
		);

		const paths = gPaths(containerEl);
		const sales = paths.filter((el) => gColorOf(el) === 'var(--bases-plus-series-1)');
		const visits = paths.filter((el) => gColorOf(el) === 'var(--bases-plus-series-2)');
		check('숫자가 아닌 자리에서 그 시리즈만 끊긴다', sales.length === 2, String(sales.length));
		check('다른 시리즈는 그 행을 그대로 그린다', visits.length === 1 && gPoints(visits[0]).length === 5, String(gPoints(visits[0]).length));
		check('안내 띠를 세우지 않는다', gNotice(containerEl) === null, String(gNotice(containerEl)));
		view.unload();
	}

	console.log('\n[80] x 값이 없는 행 — 빠지고 개수를 알린다 (D)');
	resetStubs();
	{
		const one = await mountGraph([
			gEntry('Note A', '2026-08-01', 40),
			gEntry('Note B', null, 55),
		]);
		check('한 행이면 단수 문구', gNotice(one.containerEl) === '1 row has no X value and is not drawn.', String(gNotice(one.containerEl)));
		check('그 행은 점이 없다', gDots(one.containerEl).length === 1, String(gDots(one.containerEl).length));
		one.view.unload();

		const many = await mountGraph([
			gEntry('Note A', '2026-08-01', 40),
			gEntry('Note B', null, 55),
			gEntry('Note C', null, 60),
		]);
		check('여러 행이면 복수 문구', gNotice(many.containerEl) === '2 rows have no X value and are not drawn.', String(gNotice(many.containerEl)));
		many.view.unload();
	}

	console.log('\n[81] 모든 시리즈가 빈 값 — 축은 그리고 안내 띠 (D)');
	resetStubs();
	{
		const { view, containerEl } = await mountGraph([gEntry('Note A', '2026-08-01'), gEntry('Note B', '2026-08-05')]);

		check('빈 화면을 남기지 않는다', gNotice(containerEl) === 'No numeric values to plot in the selected Y properties.', String(gNotice(containerEl)));
		check('축은 선다', gGridLines(containerEl).length > 0 && gAxisTexts(containerEl).length > 0);
		check('선도 점도 없다', gPaths(containerEl).length === 0 && gDots(containerEl).length === 0);
		check('범례도 비어 있다', gLegend(containerEl).length === 0);
		view.unload();
	}

	console.log('\n[82] x 오름차순 — 툴바 정렬과 무관하다 (B1)');
	resetStubs();
	{
		const { view, containerEl } = await mountGraph([
			gEntry('Note C', '2026-08-09', 88),
			gEntry('Note A', '2026-08-01', 40),
			gEntry('Note B', '2026-08-05', 55),
		]);

		const points = gPoints(gPaths(containerEl)[0]);
		check('선이 x 오름차순으로 이어진다', points[0][0] < points[1][0] && points[1][0] < points[2][0], points.map((p) => p[0]).join('|'));
		check('첫 점이 y 축 위에 선다', points[0][0] === G_LEFT, String(points[0][0]));
		check('마지막 점이 오른쪽 끝', points[2][0] === G_RIGHT, String(points[2][0]));
		check('가장 이른 날짜가 첫 점', gDots(containerEl)[0].tooltip.indexOf('2026-08-01') !== -1, gDots(containerEl)[0].tooltip);
		view.unload();
	}

	console.log('\n[83] 시간 비례 — 값의 간격이 화면 간격이 된다 (B1)');
	resetStubs();
	{
		const { view, containerEl } = await mountGraph([
			gEntry('Note A', '2026-08-01', 10),
			gEntry('Note B', '2026-08-02', 20),
			gEntry('Note C', '2026-08-10', 30),
		]);

		const xs = gPoints(gPaths(containerEl)[0]).map((point) => point[0]);
		check('하루 간격이 여드레 간격보다 좁다', xs[1] - xs[0] < xs[2] - xs[1], xs.join('|'));
		check('간격 비가 날짜 비와 같다', Math.abs((xs[1] - xs[0]) / (xs[2] - xs[1]) - 1 / 8) < 0.01, String((xs[1] - xs[0]) / (xs[2] - xs[1])));
		view.unload();
	}

	console.log('\n[84] 날짜+시각 · 숫자 · 범주 x (B1·확정 5)');
	resetStubs();
	{
		const clock = await mountGraph([
			gEntry('Note A', '2026-08-01T09:00', 10),
			gEntry('Note B', '2026-08-01T12:00', 20),
			gEntry('Note C', '2026-08-01T21:00', 30),
		]);
		const clockXs = gPoints(gPaths(clock.containerEl)[0]).map((point) => point[0]);
		check('하루 안에서도 시각이 자리를 가른다', clockXs[0] < clockXs[1] && clockXs[1] < clockXs[2], clockXs.join('|'));
		check('시각 축은 눈금도 시각', /\d/.test(gAxisTexts(clock.containerEl)[0]) && gAxisTexts(clock.containerEl)[0].indexOf(':') !== -1, gAxisTexts(clock.containerEl).join('|'));
		clock.view.unload();

		const numeric = await mountGraph(
			[gEntry('Note A', 1, 10), gEntry('Note B', 2, 20), gEntry('Note C', 10, 30)],
			{ xProperty: 'note.date' }
		);
		const numXs = gPoints(gPaths(numeric.containerEl)[0]).map((point) => point[0]);
		check('숫자 x 는 값 비례', numXs[1] - numXs[0] < numXs[2] - numXs[1], numXs.join('|'));
		numeric.view.unload();

		const category = await mountGraph([
			gEntry('Note A', '진행중', 10),
			gEntry('Note B', '대기', 20),
			gEntry('Note C', '완료', 30),
		]);
		const catXs = gPoints(gPaths(category.containerEl)[0]).map((point) => point[0]);
		check('범주는 균등 배치', Math.abs((catXs[1] - catXs[0]) - (catXs[2] - catXs[1])) < 0.5, catXs.join('|'));
		check('등장 순서대로 선다', gAxisTexts(category.containerEl).join('|') === '진행중|대기|완료', gAxisTexts(category.containerEl).join('|'));
		category.view.unload();
	}

	// 2026-08-28 개정 — 팔레트가 아홉 칸이 되어(1.1 타임라인-4) 돌려 쓰기와 파선이 **열째부터**다.
	console.log('\n[85] 열째 시리즈 — 색은 첫째와 같고 선이 파선 (C2·H · 1.1 타임라인-4 개정)');
	resetStubs();
	{
		const values = { 'file.file': fileValue('Note A'), 'note.date': dateValue('2026-08-01') };
		const values2 = { 'file.file': fileValue('Note B'), 'note.date': dateValue('2026-08-05') };
		const keys = [];
		for (let i = 1; i <= 10; i++) {
			keys.push(`note.y${i}`);
			values[`note.y${i}`] = numberValue(i * 10);
			values2[`note.y${i}`] = numberValue(i * 10 + 5);
		}

		const { view, containerEl } = await mountGraph([makeEntry('Note A', values), makeEntry('Note B', values2)], null, {
			properties: ['note.date'].concat(keys),
		});

		const paths = gPaths(containerEl);
		check('시리즈 열 줄이 선다', paths.length === 10, String(paths.length));
		check('열째 색이 첫째와 같다', gColorOf(paths[9]) === gColorOf(paths[0]), `${gColorOf(paths[9])} vs ${gColorOf(paths[0])}`);
		check('열째만 파선', paths[9].hasClass('is-dashed') && !paths[0].hasClass('is-dashed'));
		check('아홉째는 아직 파선이 아니다', !paths[8].hasClass('is-dashed'));
		check('범례 표식도 파선 모양', containerEl.findAll('bases-plus-graph-swatch')[9].hasClass('is-dashed'));
		check('여덟째까지는 팔레트 순서', gColorOf(paths[7]) === 'var(--bases-plus-series-8)', gColorOf(paths[7]));
		check('아홉째는 새로 생긴 회색 자리', gColorOf(paths[8]) === 'var(--bases-plus-series-9)', gColorOf(paths[8]));
		view.unload();
	}

	console.log('\n[86] 값 툴팁 — 옵시디언 툴팁에 한 줄 (C3)');
	resetStubs();
	{
		const { view, containerEl } = await mountGraph(
			[gEntry('Note A', '2026-08-01', 40, 70), gEntry('Note B', '2026-08-05', 55, 62)],
			{ yUnits: ['만원', '명'] },
			GRAPH_TWO
		);

		const dots = gDots(containerEl);
		check('문구는 이름 · x값 · y값(단위)', dots[0].tooltip === 'Note A · 2026-08-01 · sales 40만원', dots[0].tooltip);
		check('다른 시리즈는 그 이름·단위', dots[2].tooltip === 'Note A · 2026-08-01 · visits 70명', dots[2].tooltip);
		check('우리가 툴팁 요소를 그리지 않는다', containerEl.find('tooltip') === null);
		view.unload();
	}

	console.log('\n[87] 점 클릭·우클릭 — 확정분 열기 계층 그대로 (E)');
	resetStubs();
	{
		const { view, containerEl, opened } = await mountGraph([gEntry('Note A', '2026-08-01', 40)]);
		const dot = gDots(containerEl)[0];

		dot.dispatch('click');
		await wait();
		check('점을 누르면 기본 방식(모달)으로 연다', Modal.instances.length === 1, String(Modal.instances.length));

		dot.dispatch('contextmenu');
		check('우클릭 메뉴가 뜬다', Menu.instances.length === 1);
		check('열기 항목 문구가 확정분과 같다', Menu.instances[0].items[0].title === 'Open with Bases Plus', String(Menu.instances[0].items[0].title));

		Modal.instances.length = 0;
		dot.dispatch('click', { metaKey: true });
		await wait();
		check('수식어 클릭은 코어에 넘긴다', Modal.instances.length === 0);
		view.unload();
	}

	console.log('\n[88] 점 표시 — Auto 는 뭉치면 솎고 감춘다 (확정 3)');
	resetStubs();
	{
		const sparse = await mountGraph([
			gEntry('Note A', '2026-08-01', 10),
			gEntry('Note B', '2026-08-05', 20),
			gEntry('Note C', '2026-08-09', 30),
		]);
		check('점이 성기면 그대로 보인다', !sparse.containerEl.find('bases-plus-graph-dots').hasClass('is-hover-only'));
		check('점을 다 그린다', gDots(sparse.containerEl).length === 3);
		sparse.view.unload();

		// 200 행이면 점 사이가 3px 이라 지름 6px 보다 좁다 — 솎이는 자리다.
		const many = [];
		for (let i = 0; i < 200; i++) many.push(gEntry(`Note ${i}`, `2026-08-01T${String(Math.floor(i / 10)).padStart(2, '0')}:${String((i % 10) * 6).padStart(2, '0')}`, i));
		const dense = await mountGraph(many);
		check('뭉치면 점을 솎는다', gDots(dense.containerEl).length < 200 && gDots(dense.containerEl).length > 0, String(gDots(dense.containerEl).length));
		check('솎은 점 사이가 지름 이상', gDots(dense.containerEl).map(gDotAt).every((at, i, all) => i === 0 || at.x - all[i - 1].x >= 6 - 0.01));
		check('Auto 는 그때 선만 남긴다', dense.containerEl.find('bases-plus-graph-dots').hasClass('is-hover-only'));
		check('선은 모든 값을 그대로 지난다', gPoints(gPaths(dense.containerEl)[0]).length === 200, String(gPoints(gPaths(dense.containerEl)[0]).length));
		dense.view.unload();

		const always = await mountGraph(many, { showDots: 'always' });
		check('Always 면 뭉쳐도 보인다', !always.containerEl.find('bases-plus-graph-dots').hasClass('is-hover-only'));
		always.view.unload();

		const hover = await mountGraph([gEntry('Note A', '2026-08-01', 10), gEntry('Note B', '2026-08-05', 20)], { showDots: 'hover' });
		check('On hover 면 성겨도 감춘다', hover.containerEl.find('bases-plus-graph-dots').hasClass('is-hover-only'));
		hover.view.unload();
	}

	console.log('\n[89] 폭이 좁아지면 눈금 개수가 준다 (B1·A3)');
	resetStubs();
	{
		const wide = await mountGraph(
			[gEntry('Note A', '2026-08-01', 10), gEntry('Note B', '2026-09-20', 20)],
			null,
			{ width: 900 }
		);
		const narrow = await mountGraph(
			[gEntry('Note A', '2026-08-01', 10), gEntry('Note B', '2026-09-20', 20)],
			null,
			{ width: 220 }
		);

		check('좁으면 눈금이 적다', gAxisTexts(narrow.containerEl).length < gAxisTexts(wide.containerEl).length, `${gAxisTexts(narrow.containerEl).length} < ${gAxisTexts(wide.containerEl).length}`);
		check('좁아도 최소 둘은 남는다', gAxisTexts(narrow.containerEl).length >= 2, String(gAxisTexts(narrow.containerEl).length));
		check('선이 좁은 폭 안에서 끝난다', gPoints(gPaths(narrow.containerEl)[0]).every((point) => point[0] <= 220 - 8 + 0.01));
		wide.view.unload();
		narrow.view.unload();
	}

	console.log('\n[90] 갱신 — 점 요소를 재사용한다 (성2)');
	resetStubs();
	{
		const { view, containerEl } = await mountGraph([
			gEntry('Note A', '2026-08-01', 40),
			gEntry('Note B', '2026-08-05', 55),
		]);

		const firstDot = gDots(containerEl)[0];
		const listeners = firstDot.listeners.length;
		const nodes = containerEl.countNodes();

		view.onDataUpdated();
		view.onDataUpdated();

		check('점 요소를 재사용한다', gDots(containerEl)[0] === firstDot);
		check('갱신해도 노드가 늘지 않는다', containerEl.countNodes() === nodes, `${nodes} -> ${containerEl.countNodes()}`);
		check('갱신해도 리스너가 누적되지 않는다', firstDot.listeners.length === listeners, `${listeners} -> ${firstDot.listeners.length}`);

		// 행이 줄면 남는 점은 감춰지고 다시 늘면 그 자리를 다시 쓴다.
		view.data = new BasesQueryResult([gEntry('Note A', '2026-08-01', 40)], GRAPH_PROPS);
		view.onDataUpdated();
		check('줄어든 점은 감춘다', gDots(containerEl).length === 1, String(gDots(containerEl).length));
		check('감춘 점 요소는 남겨 둔다', containerEl.findAll('bases-plus-graph-dot').length === 2);

		view.unload();
		check('뷰 루트를 컨테이너에서 뗀다', containerEl.find('bases-plus-view') === null);
		check('점 리스너를 푼다', firstDot.listeners.length === 0);
	}

	console.log('\n[91] 뷰 옵션 — 순서·키·기본값 (F)');
	resetStubs();
	{
		const { view, registration, config } = await mountGraph([gEntry('Note A', '2026-08-01', 40)]);
		const grouped = registration.options(config);
		const options = flatOptions(grouped);

		// 2026-08-28 개정 — y 범위 셋과 높이 하나가 붙어 열 줄이 됐다(1.1 그래프-1).
		const keyAt = (key) => options.findIndex((o) => o.key === key);
		const optionOf = (key) => options[keyAt(key)] || {};

		check('열 줄', options.length === 10, String(options.length));
		/*
		 * 1.2 3차 — 묶음에 나눠 담았다. 묶지 않는 칸은 X 속성(정하지 않으면 빈 화면)과 열기 방식(다른 네 뷰와 같은 자리)이다.
		 * `Display` 는 보이는 구간·높이·선 그리기, `Y axis` 는 세로축 범위와 단위다.
		 */
		const shape = grouped.map((o) => (o.type === 'group' ? `[${o.displayName}]` : o.key)).join(',');
		check('최상위 모양이 명세 그대로', shape === 'xProperty,openMode,[Display],[Y axis]', shape);
		check('순서가 명세 그대로', options.map((o) => o.key).join('|') === 'xProperty|openMode|xWindow|plotHeight|showDots|missingValues|yUnits|yRange|yMin|yMax', options.map((o) => o.key).join('|'));
		check('이름이 명세 그대로', options.map((o) => o.displayName).join('|') === 'X property|Open points with|X window|Plot height|Show dots|Missing values|Units|Y range|Y min|Y max', options.map((o) => o.displayName).join('|'));
		// y 속성 목록 옵션은 네이티브 속성 설정으로 대체됐다(마스터 요청 0812) — 손으로 적는 자리가 없어야 한다.
		check('y 속성 옵션이 없다', options.every((o) => o.key !== 'yProperties'), options.map((o) => o.key).join('|'));
		// 창은 값을 넣어야 생긴다 — 비면 전체라 지금까지의 화면 그대로다(골격 규약: 기본 = 현행).
		check('창 옵션은 한 칸짜리 값', optionOf('xWindow').type === 'text' && optionOf('xWindow').placeholder === 'All', String(optionOf('xWindow').placeholder));
		check('Units 는 한 줄에 하나', optionOf('yUnits').type === 'multitext');
		check('Show dots 기본은 Auto', optionOf('showDots').default === 'auto' && Object.keys(optionOf('showDots').options).join('|') === 'always|hover|auto');
		check('Missing values 기본은 Break line', optionOf('missingValues').default === 'break' && optionOf('missingValues').options.break === 'Break line');
		check('열기 방식은 표·달력과 같은 키', optionOf('openMode').default === 'modal' && grouped[1].key === 'openMode');
		view.unload();
	}

	console.log('\n[92] 렌더가 실패해도 루트를 지우지 않는다 (임베드 함정 B)');
	resetStubs();
	{
		const { view, containerEl } = await mountGraph([gEntry('Note A', '2026-08-01', 40)]);

		/*
		 * **결과 객체의 형상을 지킨 채** 값 읽기만 터뜨린다. 평범한 객체로 갈아 끼우면 `properties` 게터가
		 * 사라져 뷰가 "표시 속성이 없다"로 빠지고 오류 경로를 아예 안 탄다(시리즈 출처가 그 목록이라 그렇다).
		 */
		const broken = new BasesQueryResult([], GRAPH_PROPS);
		Object.defineProperty(broken, 'data', { get() { throw new Error('boom'); } });
		view.data = broken;
		view.onDataUpdated();

		check('루트가 남는다', !!containerEl.find('bases-plus-view'));
		check('오류 줄이 뜬다', !isHidden(containerEl.find('bases-plus-error')));
		check('문구가 확정분과 같다', containerEl.find('bases-plus-error').text === 'Bases Plus could not render this view. Open the developer console for the reason.');
		view.unload();
	}

	console.log('\n[93] 툴팁 — 사실상 즉시 · 점 위 (마스터 1·2차 실기동 코멘트)');
	resetStubs();
	{
		const { view, containerEl } = await mountGraph([gEntry('Note A', '2026-08-01', 40)]);
		const dot = gDots(containerEl)[0];

		/*
		 * 실물 `setTooltip` 은 옵션을 `data-*` 로 심는다(app.js `Yg`) — 코어가 hover 때 그 자리를 다시 읽는다.
		 *
		 * **0 을 넣으면 안 된다.** 코어는 참일 때만 속성을 쓰고 속성이 없으면 기본 1000ms 를 읽으므로,
		 * `delay: 0` 은 "제일 빠르게" 가 아니라 조용히 "제일 느리게" 가 된다. 그래서 속성의 **존재**부터 잰다.
		 */
		check('지연 속성이 실제로 심긴다', typeof dot.attrs['data-tooltip-delay'] === 'string' && dot.attrs['data-tooltip-delay'] !== '', String(dot.attrs['data-tooltip-delay']));
		check('사실상 즉시다', Number(dot.attrs['data-tooltip-delay']) > 0 && Number(dot.attrs['data-tooltip-delay']) <= 1, String(dot.attrs['data-tooltip-delay']));
		check('코어 기본(1000ms)보다 빠르다', Number(dot.attrs['data-tooltip-delay']) < 1000);
		// 기본 자리는 아래(bottom)라 마우스 포인터가 값을 가린다 — 위로 올린다(마스터 2차 실기동).
		check('점 위에 뜬다', dot.attrs['data-tooltip-position'] === 'top', String(dot.attrs['data-tooltip-position']));
		check('문구는 그대로다', dot.attrs['aria-label'] === dot.tooltip && dot.tooltip.indexOf('Note A') === 0, String(dot.tooltip));
		view.unload();
	}

	console.log('\n[94] 범례 클릭 — 시리즈 감추기·되살리기 (마스터 요청 0812)');
	resetStubs();
	{
		const { view, containerEl, config } = await mountGraph(
			[
				gEntry('Note A', '2026-08-01', 200, 20),
				gEntry('Note B', '2026-08-05', 900, 30),
				gEntry('Note C', '2026-08-09', 400, 25),
			],
			null,
			GRAPH_TWO
		);

		const legend = gLegend(containerEl);
		const storedKeys = Object.keys(config.stored).join('|');
		check('범례 줄이 누를 수 있는 것이다', legend[0].tag === 'button' && legend[0].attrs.type === 'button');
		check('켜져 있음이 표식으로 남는다', legend[0].attrs['aria-pressed'] === 'true');
		check('두 시리즈가 다 그려져 있다', gPaths(containerEl).length === 2 && gGridTexts(containerEl).join('|') === '0|500|1,000', gGridTexts(containerEl).join('|'));

		legend[0].dispatch('click');

		check('감춘 시리즈는 선이 사라진다', gPaths(containerEl).length === 1, String(gPaths(containerEl).length));
		check('남은 선은 다른 시리즈다', gColorOf(gPaths(containerEl)[0]) === 'var(--bases-plus-series-2)', gColorOf(gPaths(containerEl)[0]));
		check('감춘 시리즈의 점도 사라진다', gDots(containerEl).length === 3, String(gDots(containerEl).length));
		check('범례 줄은 남는다', gLegend(containerEl).length === 2, String(gLegend(containerEl).length));
		check('감춘 줄이 흐려진다', legend[0].hasClass('is-off') && !legend[1].hasClass('is-off'));
		check('꺼져 있음이 표식으로 남는다', legend[0].attrs['aria-pressed'] === 'false');
		check('되살릴 수 있다고 말한다', String(legend[0].attrs['aria-label']).indexOf('Show ') === 0, String(legend[0].attrs['aria-label']));
		// 감추는 이유가 "큰 값이 작은 값을 눌렀다" 는 것이라(확정 2) 축이 비켜 주지 않으면 감춘 보람이 없다.
		check('y 축을 다시 계산한다', gGridTexts(containerEl).join('|') === '0|10|20|30', gGridTexts(containerEl).join('|'));
		check('저장하지 않는다', Object.keys(config.stored).join('|') === storedKeys, Object.keys(config.stored).join('|'));

		// 갱신은 감춤을 풀지 않는다 — 볼트가 바뀔 때마다 되살아나면 감추기가 쓸모없다.
		view.onDataUpdated();
		check('갱신을 넘어 감춤이 남는다', gPaths(containerEl).length === 1 && gLegend(containerEl)[0].hasClass('is-off'));

		gLegend(containerEl)[0].dispatch('click');
		check('다시 누르면 돌아온다', gPaths(containerEl).length === 2, String(gPaths(containerEl).length));
		check('색도 그대로다', gColorOf(gPaths(containerEl)[0]) === 'var(--bases-plus-series-1)', gColorOf(gPaths(containerEl)[0]));
		check('축도 돌아온다', gGridTexts(containerEl).join('|') === '0|500|1,000', gGridTexts(containerEl).join('|'));

		// 다 감춰도 범례는 남아야 되살릴 자리가 있다.
		gLegend(containerEl)[0].dispatch('click');
		gLegend(containerEl)[1].dispatch('click');
		check('전부 감춰도 범례가 남는다', gLegend(containerEl).length === 2);
		check('전부 감추면 축만 남는다', gPaths(containerEl).length === 0 && gGridLines(containerEl).length > 0);

		const listeners = legend[0].listeners.length;
		view.unload();
		check('범례 리스너를 푼다', legend[0].listeners.length === 0, `${listeners} -> ${legend[0].listeners.length}`);
	}

	console.log('\n[95] 시리즈 출처는 네이티브 속성 설정이다 (마스터 요청 0812)');
	resetStubs();
	{
		const entries = [gEntry('Note A', '2026-08-01', 40, 70), gEntry('Note B', '2026-08-05', 55, 62)];
		const one = await mountGraph(entries);
		check('표시 속성의 숫자 속성이 시리즈가 된다', gLegend(one.containerEl).length === 1 && gLegend(one.containerEl)[0].find('bases-plus-graph-legend-name').text === 'sales', String(gLegend(one.containerEl).length));

		// 같은 데이터에 속성 하나를 더 보이면 시리즈가 는다 — 툴바 Properties 메뉴가 하는 일이 이것이다.
		one.view.data = new BasesQueryResult(entries, GRAPH_TWO.properties);
		one.view.onDataUpdated();
		check('속성을 더 보이면 시리즈가 는다', gLegend(one.containerEl).length === 2, String(gLegend(one.containerEl).length));
		check('숫자가 아닌 속성은 빠진다', gLegend(one.containerEl).every((el) => el.find('bases-plus-graph-legend-name').text !== 'name'));
		// 이름 열이 앞에 있어도 **첫 선은 파랑**이다 — 색은 목록 자리가 아니라 그리는 순서로 매긴다.
		check('첫 선이 팔레트 첫 색', gColorOf(gPaths(one.containerEl)[0]) === 'var(--bases-plus-series-1)', gColorOf(gPaths(one.containerEl)[0]));

		// x 속성은 목록에 늘 있지만 시리즈가 되면 안 된다 — 가로축 값이 세로축에도 서면 무의미한 선이 하나 생긴다.
		check('x 속성은 시리즈가 아니다', gLegend(one.containerEl).every((el) => el.find('bases-plus-graph-legend-name').text !== 'date'), gLegend(one.containerEl).map((el) => el.find('bases-plus-graph-legend-name').text).join('|'));
		one.view.unload();

		// 예전 저장값은 아무 일도 하지 않는다 — 손으로 적던 목록이 화면을 다시 흔들지 않게.
		const legacy = await mountGraph(entries, { yProperties: ['note.visits'] });
		check('저장된 yProperties 는 무시된다', gLegend(legacy.containerEl).length === 1 && gLegend(legacy.containerEl)[0].find('bases-plus-graph-legend-name').text === 'sales', gLegend(legacy.containerEl).map((el) => el.find('bases-plus-graph-legend-name').text).join('|'));
		legacy.view.unload();

		/*
		 * `.base` 의 속성 목록은 노트 속성을 **접두사 없이** 적는다(Demo.base 실물: `시작`·`status`).
		 * 그 형태가 그대로 넘어와도 x 는 시리즈가 되면 안 된다 — 안 그러면 가로축 값이 세로축에도 선다.
		 */
		const bare = await mountGraph(entries, null, { properties: ['file.name', '날짜', 'sales'] });
		check('접두사 없는 목록에서도 x 를 뺀다', gLegend(bare.containerEl).every((el) => el.find('bases-plus-graph-legend-name').text !== '날짜'), gLegend(bare.containerEl).map((el) => el.find('bases-plus-graph-legend-name').text).join('|'));
		bare.view.unload();

		// 단위는 **그리는 시리즈와 같은 순서**다(F) — 목록 자리가 아니라 그리는 자리에 붙는다.
		const units = await mountGraph(entries, { yUnits: ['만원', '명'] }, GRAPH_TWO);
		check('단위가 그리는 순서대로 붙는다', gLegend(units.containerEl).map((el) => el.find('bases-plus-graph-legend-name').text).join('|') === 'sales(만원)|visits(명)', gLegend(units.containerEl).map((el) => el.find('bases-plus-graph-legend-name').text).join('|'));
		units.view.unload();
	}

	console.log('\n[96] x 창 — 보이는 구간을 잡고 스크롤로 옮긴다 (마스터 요청 0812 · 골격)');
	resetStubs();
	{
		// 8/1 부터 닷새 간격 다섯 점 = 스무 날 구간. 창을 열흘로 잡으면 절반만 보인다.
		const spread = [
			gEntry('Note A', '2026-08-01', 10),
			gEntry('Note B', '2026-08-06', 20),
			gEntry('Note C', '2026-08-11', 30),
			gEntry('Note D', '2026-08-16', 40),
			gEntry('Note E', '2026-08-21', 50),
		];

		// 대조군 — 창을 안 잡으면 지금까지의 화면 그대로다(골격 규약: 기본 = 현행).
		const all = await mountGraph(spread);
		check('기본은 전체다', gDots(all.containerEl).length === 5, String(gDots(all.containerEl).length));
		check('띠가 없다', isHidden(gRail(all.containerEl)));
		const allPoints = gPoints(gPaths(all.containerEl)[0]);
		check('첫 점이 y 축 위, 마지막 점이 오른쪽 끝', allPoints[0][0] === G_LEFT && allPoints[4][0] === G_RIGHT, `${allPoints[0][0]}|${allPoints[4][0]}`);
		all.view.unload();

		const win = await mountGraph(spread, { xWindow: '10' });
		seedRail(win.containerEl, win.view);

		// 창은 처음에 **오른쪽 끝**에 붙는다 — 날짜 축에서 사람이 먼저 보는 것은 최근이다.
		check('창 밖의 점은 안 그린다', gDots(win.containerEl).length === 3, String(gDots(win.containerEl).length));
		check('보이는 것이 최근 쪽이다', gDots(win.containerEl)[0].tooltip.indexOf('2026-08-11') !== -1, gDots(win.containerEl)[0].tooltip);
		check('마지막 값이 오른쪽 끝에 선다', gPoints(gPaths(win.containerEl)[0]).slice(-1)[0][0] === G_RIGHT);
		// 선은 경계에서 잘린다 — 창 밖으로 뻗으면 y 눈금 글자와 뷰 바깥까지 덧칠한다.
		check('선이 창 왼쪽 경계에서 시작한다', gPoints(gPaths(win.containerEl)[0])[0][0] === G_LEFT, String(gPoints(gPaths(win.containerEl)[0])[0][0]));
		check('축 눈금도 창 구간이다', gAxisTexts(win.containerEl)[0] === '8/11', gAxisTexts(win.containerEl).join('|'));

		// 띠 — 안쪽 폭이 `플롯 폭 × (전체 / 창)` 이라 손잡이 길이가 곧 "얼마를 보고 있나" 가 된다.
		check('띠가 선다', !isHidden(gRail(win.containerEl)));
		check('띠 폭이 전체 대 창의 비다', Math.round(parseFloat(gRailTrack(win.containerEl).style.width)) === (G_RIGHT - G_LEFT) * 2, `${gRailTrack(win.containerEl).style.width} vs ${(G_RIGHT - G_LEFT) * 2}`);

		const beforeTicks = gGridTexts(win.containerEl).join('|');

		// 띠를 왼쪽 끝까지 끌면 가장 이른 구간이 보인다.
		scrollRail(win.containerEl, 0);
		check('끌면 창이 옮겨진다', gDots(win.containerEl)[0].tooltip.indexOf('2026-08-01') !== -1, gDots(win.containerEl)[0].tooltip);
		check('그쪽 창 밖도 안 그린다', gDots(win.containerEl).length === 3, String(gDots(win.containerEl).length));
		check('선이 오른쪽 경계에서 끝난다', gPoints(gPaths(win.containerEl)[0]).slice(-1)[0][0] === G_RIGHT);
		// 스크롤 중에 축이 뛰면 어디를 보고 있는지 놓친다 — y 는 전체 값으로 고정이다(골격 판단).
		check('스크롤해도 y 축은 그대로다', gGridTexts(win.containerEl).join('|') === beforeTicks, `${beforeTicks} -> ${gGridTexts(win.containerEl).join('|')}`);
		check('창 자리를 저장하지 않는다', win.config.stored.xWindow === '10' && Object.keys(win.config.stored).indexOf('xWindowAt') === -1, Object.keys(win.config.stored).join('|'));

		// Shift+휠도 같은 조작이다 — 가로 뜻이 분명할 때만 가로챈다.
		const wheel = win.containerEl.find('bases-plus-graph-plot').dispatch('wheel', { deltaY: 600, deltaX: 0, shiftKey: true, preventDefault() { this.defaultPrevented = true; } });
		check('Shift+휠이 창을 옮긴다', gDots(win.containerEl)[0].tooltip.indexOf('2026-08-01') === -1, gDots(win.containerEl)[0].tooltip);
		check('그때만 기본 스크롤을 막는다', wheel.defaultPrevented === true);

		const plain = win.containerEl.find('bases-plus-graph-plot').dispatch('wheel', { deltaY: 600, deltaX: 0, shiftKey: false, preventDefault() { this.defaultPrevented = true; } });
		check('세로 휠은 그대로 넘긴다', plain.defaultPrevented === false);
		win.view.unload();
	}

	console.log('\n[97] x 창 — 안 걸리는 자리 (범주형·이상한 값·데이터보다 넓은 창)');
	resetStubs();
	{
		const category = await mountGraph(
			[gEntry('Note A', '진행중', 10), gEntry('Note B', '대기', 20), gEntry('Note C', '완료', 30)],
			{ xWindow: '1' }
		);
		// 범주 축은 칸 수가 곧 폭이라 자를 자리가 없다.
		check('범주형은 창을 무시한다', gDots(category.containerEl).length === 3 && isHidden(gRail(category.containerEl)), String(gDots(category.containerEl).length));
		category.view.unload();

		const entries = [gEntry('Note A', '2026-08-01', 10), gEntry('Note B', '2026-08-21', 50)];

		for (const value of ['', '0', '-5', 'abc']) {
			const odd = await mountGraph(entries, { xWindow: value });
			check(`이상한 값(${value || '빈칸'})이면 전체다`, gDots(odd.containerEl).length === 2 && isHidden(gRail(odd.containerEl)), String(gDots(odd.containerEl).length));
			odd.view.unload();
		}

		// 창이 데이터보다 넓으면 움직일 것이 없다 — 띠를 세우지 않는다.
		const wide = await mountGraph(entries, { xWindow: '100' });
		check('창이 데이터보다 넓으면 전체다', gDots(wide.containerEl).length === 2, String(gDots(wide.containerEl).length));
		check('그때는 띠도 없다', isHidden(gRail(wide.containerEl)));
		wide.view.unload();

		// 속성을 지우면 플롯이 사라진다 — 띠만 남으면 아무 데도 닿지 않는 컨트롤이 선다.
		const dropped = await mountGraph(
			[gEntry('Note A', '2026-08-01', 10), gEntry('Note B', '2026-08-21', 50)],
			{ xWindow: '5' }
		);
		check('창을 잡으면 띠가 있다', !isHidden(gRail(dropped.containerEl)));
		dropped.view.data = new BasesQueryResult([], []);
		dropped.view.onDataUpdated();
		check('플롯이 없어지면 띠도 없어진다', isHidden(gRail(dropped.containerEl)));
		dropped.view.unload();

		// 숫자 x 는 단위가 **값 폭**이다 — 날짜의 "일" 과 같은 자리에서 축 종류가 뜻을 정한다.
		const numeric = await mountGraph(
			[gEntry('Note A', 0, 10), gEntry('Note B', 50, 20), gEntry('Note C', 100, 30)],
			{ xWindow: '40' }
		);
		check('숫자 x 도 창이 걸린다', !isHidden(gRail(numeric.containerEl)) && gDots(numeric.containerEl).length < 3, String(gDots(numeric.containerEl).length));
		numeric.view.unload();
	}
}

// ── 그룹 더하기 (1.1 공통-5) ──────────────────────────────────────────────────────────
/**
 * 그룹 헤딩의 `+`. 그룹 기준과 그룹 값을 주고 누른다.
 *
 * `plan` 은 **코어가 정한 새 파일 자리**다 — 스텁 `createFileForView` 가 그 자리를 실물 순서대로 밟으며
 * (폴더가 없으면 폴더 `create` → 파일 `create`) 이벤트를 쏜다. `folders` 는 이미 있는 폴더 목록이다.
 */
async function mountGroupAdd(property, groupValue, options) {
	const opts = options || {};
	const entries = [tlEntry('Note A', '2026-08-10', '2026-08-12')];
	// 그 묶음 노트가 사는 자리 — 수식 그룹의 대상 폴더는 이 자리를 따른다.
	if (opts.path) entries[0].file.path = opts.path;
	const key = textValue(groupValue);
	const mounted = await mountTimeline(entries, opts.stored || {}, {
		groupBy: { property, direction: 'ASC' },
		data: { groupedData: [{ key, hasKey: () => true, entries }] },
	});

	mounted.app.newFilePlan = opts.plan || { folder: 'notes' };
	mounted.app.vault.folders = {};
	(opts.folders || []).forEach((path) => { mounted.app.vault.folders[path] = new stub.TFolder(path); });

	// 이벤트가 온 차례 — 폴더가 파일보다 먼저 오는 그 순서가 공통-5 의 회귀선이다.
	mounted.creates = [];
	mounted.app.vault.on('create', (file) => mounted.creates.push(file instanceof TFile ? 'file' : 'folder'));

	return mounted;
}

const groupAddEl = (mounted) => mounted.containerEl.find('bases-plus-group-add');
/**
 * 그룹 `+` 를 눌러 **만들 종류를 고른다**(공통-6). 1.1 부터 `+` 는 곧바로 만들지 않고 메뉴를 띄운다 —
 * 0 번이 마크다운, 1 번이 캔버스다.
 */
const clickGroupAdd = async (mounted, kind) => {
	groupAddEl(mounted).dispatch('click');
	chooseAddKind(kind);
	await wait();
};
/** 방금 뜬 종류 메뉴에서 고른다. 메뉴가 없으면(못 쓰는 `+`) 아무 일도 하지 않는다. */
const chooseAddKind = (kind) => {
	const menu = Menu.instances[Menu.instances.length - 1];
	const item = menu && menu.items[kind || 0];
	if (item && !item.disabled && item.click) item.click();

	return menu;
};
const renamedPath = (mounted) => (mounted.opened.renamed ? mounted.opened.renamed.path : null);

async function groupAddTests() {
	console.log('\n[110] 하네스 — 새 파일 만들기가 실물 순서를 밟는다 (추가 조사 2-6)');
	resetStubs();
	{
		const mounted = await mountGroupAdd('note.status', '진행중', {
			plan: { folder: 'Inbox', derived: { status: '대기', priority: 3 } },
		});
		await clickGroupAdd(mounted);

		check('폴더가 없으면 폴더 create 가 파일 create 보다 먼저다', mounted.creates.join(',') === 'folder,file', mounted.creates.join(','));
		check('파일은 코어가 정한 폴더에 생긴다', !!mounted.app.vault.files['Inbox/Untitled.md']);
		check('코어가 유도한 값이 먼저 들어간다', BasesView.created[0].frontmatter.priority === 3, JSON.stringify(BasesView.created[0].frontmatter));
		check('우리 콜백이 코어 값을 덮는다', BasesView.created[0].frontmatter.status === '진행중', JSON.stringify(BasesView.created[0].frontmatter));
		mounted.view.unload();
	}

	console.log('\n[111] 그룹 더하기 케이스 1 — 속성 그룹은 그 값을 심는다');
	resetStubs();
	{
		const mounted = await mountGroupAdd('note.status', '진행중', { folders: ['notes'] });
		await clickGroupAdd(mounted);

		check('그 그룹의 값을 심어 만든다', BasesView.created[0].frontmatter.status === '진행중', JSON.stringify(BasesView.created));
		check('속성 그룹은 파일을 옮기지 않는다', renamedPath(mounted) === null, String(renamedPath(mounted)));
		check('폴더가 이미 있으면 폴더 create 는 없다', mounted.creates.join(',') === 'file', mounted.creates.join(','));
		mounted.view.unload();
	}

	console.log('\n[112] 그룹 더하기 케이스 2 — 폴더 그룹, 그 폴더가 이미 있다');
	resetStubs();
	{
		const mounted = await mountGroupAdd('file.folder', 'Archive', { folders: ['notes', 'Archive'] });
		await clickGroupAdd(mounted);

		check('그 그룹 폴더로 옮긴다', renamedPath(mounted) === 'Archive/Untitled.md', String(renamedPath(mounted)));
		check('폴더 그룹은 프론트매터를 건드리지 않는다', Object.keys(BasesView.created[0].frontmatter).length === 0, JSON.stringify(BasesView.created[0].frontmatter));
		check('옮긴 자리를 안내로 알린다', Notice.messages.length === 1 && Notice.messages[0].indexOf('Archive') !== -1, Notice.messages.join(' | '));
		mounted.view.unload();
	}

	console.log('\n[113] 그룹 더하기 케이스 3 — 폴더 그룹, 코어가 폴더를 그때 만든다');
	resetStubs();
	{
		const mounted = await mountGroupAdd('file.folder', 'Archive', { plan: { folder: 'Inbox' }, folders: ['Archive'] });
		await clickGroupAdd(mounted);

		check('폴더 create 가 파일보다 먼저 온다 (상황 성립)', mounted.creates.join(',') === 'folder,file', mounted.creates.join(','));
		check('폴더 이벤트가 먼저 와도 그 그룹으로 옮긴다', renamedPath(mounted) === 'Archive/Untitled.md', String(renamedPath(mounted)));
		mounted.view.unload();
	}

	console.log('\n[114] 그룹 더하기 케이스 4 — 폴더 그룹, 볼트 최상위');
	resetStubs();
	{
		const mounted = await mountGroupAdd('file.folder', '', { folders: ['notes'] });
		await clickGroupAdd(mounted);

		check('그룹 값이 빈 문자열이어도 최상위로 옮긴다', renamedPath(mounted) === 'Untitled.md', String(renamedPath(mounted)));
		mounted.view.unload();
	}

	console.log('\n[115] 그룹 더하기 케이스 5 — 수식 그룹, 대상을 못 정했다');
	resetStubs();
	{
		const mounted = await mountGroupAdd('formula.구분', '기획', { folders: ['notes'] });
		const addEl = groupAddEl(mounted);

		check('대상을 못 정하면 + 가 비활성이다', addEl.hasClass('is-disabled') && addEl.attrs['aria-disabled'] === 'true', String(addEl.attrs['aria-disabled']));
		check('키보드 차례에서도 빠진다', addEl.attrs.tabindex === '-1', String(addEl.attrs.tabindex));
		check('이유를 툴팁으로 보인다', typeof addEl.tooltip === 'string' && addEl.tooltip.length > 0, String(addEl.tooltip));

		await clickGroupAdd(mounted);
		check('눌러도 파일이 생기지 않는다', BasesView.created.length === 0, JSON.stringify(BasesView.created));
		mounted.view.unload();
	}

	console.log('\n[116] 그룹 더하기 케이스 6 — 수식 그룹, 그룹 대상 속성(폴더·노트 속성)을 정했다');
	resetStubs();
	{
		/*
		 * 대상이 폴더면 **그 묶음 노트가 사는 폴더**로 간다 — 수식이 마지막 단만 내는 보드에서 그룹 값
		 * `마일스톤` 을 최상위 경로로 쓰면 엉뚱한 최상위 폴더가 생긴다. 노트 A 는 Projects/기획/마일스톤 에 산다.
		 */
		const mounted = await mountGroupAdd('formula.구분', '마일스톤', {
			stored: { groupValueProperty: 'file.folder' },
			folders: ['notes'],
			path: 'Projects/기획/마일스톤/Note A.md',
		});

		check('대상을 정하면 + 가 산다', !groupAddEl(mounted).hasClass('is-disabled'));
		await clickGroupAdd(mounted);
		check('대상이 폴더면 그 묶음 노트가 사는 폴더로 간다', renamedPath(mounted) === 'Projects/기획/마일스톤/Untitled.md', String(renamedPath(mounted)));
		check('그룹 값으로 최상위 폴더를 만들지 않는다', !mounted.app.vault.folders['마일스톤'], Object.keys(mounted.app.vault.folders).join(' | '));
		// 그 자리가 하네스 볼트에 없으면 단마다 만든다 — 옮기기 전에 폴더를 세우는 길(코어의 getOrCreateFolder 와 같은 일).
		check(
			'없는 폴더는 단마다 만든다',
			['Projects', 'Projects/기획', 'Projects/기획/마일스톤'].every((path) => !!mounted.app.vault.folders[path]),
			Object.keys(mounted.app.vault.folders).join(' | ')
		);
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountGroupAdd('formula.구분', '기획', {
			stored: { groupValueProperty: 'note.구분' },
			folders: ['notes'],
		});
		await clickGroupAdd(mounted);

		check('정한 속성에 그룹 값을 쓴다', BasesView.created[0].frontmatter.구분 === '기획', JSON.stringify(BasesView.created));
		check('값만 쓰고 파일은 안 옮긴다', renamedPath(mounted) === null, String(renamedPath(mounted)));
		mounted.view.unload();
	}
}

// ── 달력 (1.1 달력-2·달력-4) ──────────────────────────────────────────────────────────
async function bundle1CalendarTests() {
	console.log('\n[117] 달력 — 하루짜리는 파일이 먼저다 (마스터 결정 0828 · 확정 4 개정)');
	resetStubs();
	{
		const at = dayOfMonth(14);
		const entry = calEntry('힘든 노트', isoOf(at), isoOf(at));
		const { view, containerEl, app } = await mountCalendar([entry], { showTasks: true, itemsPerDay: '6' });

		app.vault.contents[entry.file.path] = `- [ ] 가나다 정리 📅 ${isoOf(at)}`;
		app.metadataCache.caches[entry.file.path] = { listItems: [{ task: ' ', position: { start: { line: 0 } } }] };

		view.data = new BasesQueryResult([entry], CAL_PROPS);
		view.onDataUpdated();
		await new Promise((resolve) => setTimeout(resolve, 260));

		const slots = itemsOn(containerEl, at);
		const file = slots.find((slot) => slot.itemEl);
		const task = slots.find((slot) => slot.taskEl);

		// 이름순이면 태스크가 앞서는 자리를 일부러 만든다 — 종류 비교가 없으면 이 검사가 뒤집힌다.
		check('이름 차례로는 태스크가 앞서는 상황이다', '가나다 정리'.localeCompare('힘든 노트') < 0);
		check('그래도 파일이 위 줄이다', !!file && !!task && file.lane < task.lane, `${file && file.lane} / ${task && task.lane}`);
		view.unload();
	}

	console.log('\n[118] 달력 — 값 알약은 왼쪽 정렬·말줄임이다 (달력-4)');
	resetStubs();
	{
		/*
		 * 알약은 `<button>` 이라 코어가 `display:inline-flex; justify-content:center` 를 준다. 그러면 글자가
		 * 익명 flex 항목이 되어 `text-overflow: ellipsis` 가 **아무 일도 하지 않고** 가운데로 몰린다
		 * (0828 추가 조사 실측). 하네스에는 CSS 가 없으므로 **규칙 자체**를 되읽어 그 처방이 남아 있는지 본다.
		 *
		 * 실제 computed 값은 프리뷰가 잰다 — `npm run preview -- calendarStates --probe` 의
		 * `calendar.controls.pill` 이 `display`·`textAlign`·`clipped` 를 낸다. 둘은 서로를 대신하지 못한다:
		 * 이 검사는 규칙이 지워지는 것을, probe 는 그 규칙이 실제로 이기는지를 잡는다.
		 */
		const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
		// 알약에 걸리는 규칙은 여럿이다(공통 골격 + 알약 전용) — 실제로 먹는 것은 그 합이라 전부 모아 본다.
		const rules = css
			.split('}')
			.filter((block) => block.slice(0, block.indexOf('{')).indexOf('.bases-plus-cal-item-pill') !== -1)
			.map((block) => block.slice(block.indexOf('{')))
			.join('\n');

		check('알약 규칙이 있다', rules !== '');
		check('코어의 inline-flex 를 덮는다', /display:\s*block/.test(rules), rules);
		check('왼쪽 정렬을 되돌린다', /text-align:\s*start/.test(rules), rules);
		check('말줄임은 그대로 걸려 있다', /text-overflow:\s*ellipsis/.test(rules), rules);
	}
}

// ── 달력 (1.1 묶음 4 — 달력-1·3·5·6·7) ────────────────────────────────────────────────
/** 태스크가 든 노트 하나로 달력을 띄운다. 본문과 메타데이터 캐시를 함께 심어 자체 파서 경로를 태운다. */
async function mountCalendarTasks(lines, stored) {
	const entry = calEntry('업무 노트', isoOf(dayOfMonth(2)));
	const mounted = await mountCalendar([entry], Object.assign({ showTasks: 'both', itemsPerDay: '6' }, stored));

	mounted.app.vault.contents[entry.file.path] = lines.join('\n');
	mounted.app.metadataCache.caches[entry.file.path] = {
		listItems: lines.map((line, at) => ({ task: ' ', position: { start: { line: at } } })),
	};

	mounted.view.data = new BasesQueryResult([entry], CAL_PROPS);
	mounted.view.onDataUpdated();
	await new Promise((resolve) => setTimeout(resolve, 260));

	return Object.assign({ entry }, mounted);
}

/** 그 날 칸에 선 태스크 글자들. */
const tasksOn = (containerEl, date) =>
	itemsOn(containerEl, date)
		.filter((slot) => slot.taskEl)
		.map(taskTextOf);
/** 화면 전체의 태스크 줄 수 — 어디에도 안 선 태스크를 세는 데 쓴다. */
const taskCount = (containerEl) => containerEl.findAll('bases-plus-cal-task').filter((el) => !isHidden(el)).length;
const fileChipCount = (containerEl) => containerEl.findAll('bases-plus-cal-item').filter((el) => !isHidden(el)).length;

async function bundle4CalendarTests() {
	console.log('\n[140] 달력-1 — 태스크가 설 칸을 상태가 정한다');
	resetStubs();
	{
		const due = dayOfMonth(10);
		const doneAt = dayOfMonth(14);
		const cancelledAt = dayOfMonth(15);
		const onlyDone = dayOfMonth(16);
		const { view, containerEl } = await mountCalendarTasks([
			`- [x] 완료한 일 📅 ${isoOf(due)} ✅ ${isoOf(doneAt)}`,
			`- [-] 취소한 일 📅 ${isoOf(due)} ❌ ${isoOf(cancelledAt)}`,
			`- [ ] 남은 일 📅 ${isoOf(due)}`,
			`- [x] 완료일만 적은 일 ✅ ${isoOf(onlyDone)}`,
			`- [x] 완료일이 없는 완료 📅 ${isoOf(due)}`,
			'- [x] 날짜가 아예 없는 완료',
		]);

		check('완료한 일은 완료일 칸에 선다', tasksOn(containerEl, doneAt).indexOf('완료한 일') !== -1, tasksOn(containerEl, doneAt).join(' | '));
		check('완료한 일은 기한 칸에 없다', tasksOn(containerEl, due).indexOf('완료한 일') === -1, tasksOn(containerEl, due).join(' | '));
		check('취소한 일은 취소일 칸에 선다', tasksOn(containerEl, cancelledAt).indexOf('취소한 일') !== -1, tasksOn(containerEl, cancelledAt).join(' | '));
		check('남은 일은 기한 칸 그대로다', tasksOn(containerEl, due).indexOf('남은 일') !== -1, tasksOn(containerEl, due).join(' | '));
		check('기한이 없어도 완료일이 있으면 선다', tasksOn(containerEl, onlyDone).indexOf('완료일만 적은 일') !== -1);
		// 완료했는데 ✅ 를 안 적는 표기가 흔하다 — 그때는 기한으로 물러난다(추가 조사 추천).
		check('완료일이 없으면 기한으로 물러난다', tasksOn(containerEl, due).indexOf('완료일이 없는 완료') !== -1, tasksOn(containerEl, due).join(' | '));
		check('날짜가 하나도 없으면 그리지 않는다', taskCount(containerEl) === 5, String(taskCount(containerEl)));
		view.unload();
	}

	console.log('\n[141] 달력-1 — Tasks 플러그인 캐시도 같은 규칙을 탄다');
	resetStubs();
	{
		const due = dayOfMonth(9);
		const doneAt = dayOfMonth(12);
		const cancelledAt = dayOfMonth(13);
		const entry = calEntry('업무 노트', isoOf(dayOfMonth(2)));
		const made = makeApp('visible', null, CAL_TYPES);
		made.app.workspace.on('obsidian-tasks-plugin:request-cache-update', (callback) => {
			callback({
				tasks: [
					{
						description: 'Tasks 가 준 완료',
						status: { symbol: 'x' },
						dueDate: { format: () => isoOf(due) },
						doneDate: { format: () => isoOf(doneAt) },
						taskLocation: { path: entry.file.path, lineNumber: 3 },
					},
					{
						description: 'Tasks 가 준 취소',
						status: { symbol: '-' },
						dueDate: { format: () => isoOf(due) },
						cancelledDate: { format: () => isoOf(cancelledAt) },
						taskLocation: { path: entry.file.path, lineNumber: 4 },
					},
				],
				state: 'Warm',
			});
		});

		const exported = require(BUNDLE);
		const PluginClass = exported.default || exported;
		const plugin = new PluginClass(made.app, { id: 'bases-plus' });
		await plugin.onload();
		const registration = plugin.basesViews.find((item) => item.id === 'bases-plus-calendar').registration;
		const containerEl = new FakeEl('div', 'bases-view');
		const view = registration.factory({ app: made.app }, containerEl);
		view.config = makeConfig({ stored: { startDate: 'note.start', endDate: 'note.end', showTasks: 'both' } });
		view.allProperties = CAL_PROPS;
		view.data = new BasesQueryResult([entry], CAL_PROPS);
		made.app.vault.files[entry.file.path] = entry.file;
		view.onDataUpdated();
		await new Promise((resolve) => setTimeout(resolve, 20));

		check('완료는 완료일 칸이다', tasksOn(containerEl, doneAt).indexOf('Tasks 가 준 완료') !== -1, tasksOn(containerEl, doneAt).join(' | '));
		check('취소는 취소일 칸이다', tasksOn(containerEl, cancelledAt).indexOf('Tasks 가 준 취소') !== -1, tasksOn(containerEl, cancelledAt).join(' | '));
		check('둘 다 기한 칸에는 없다', tasksOn(containerEl, due).length === 0, tasksOn(containerEl, due).join(' | '));
		view.unload();
	}

	console.log('\n[142] 달력-3 — 무엇을 보일지 3택');
	resetStubs();
	{
		const lines = [`- [ ] 남은 일 📅 ${isoOf(dayOfMonth(10))}`];

		const files = await mountCalendarTasks(lines, { showTasks: 'files' });
		check('파일만: 태스크가 없다', taskCount(files.containerEl) === 0);
		check('파일만: 파일 칩은 선다', fileChipCount(files.containerEl) === 1, String(fileChipCount(files.containerEl)));
		files.view.unload();

		const tasksOnly = await mountCalendarTasks(lines, { showTasks: 'tasks' });
		check('태스크만: 태스크가 선다', taskCount(tasksOnly.containerEl) === 1);
		check('태스크만: 파일 칩이 없다', fileChipCount(tasksOnly.containerEl) === 0, String(fileChipCount(tasksOnly.containerEl)));
		tasksOnly.view.unload();

		const both = await mountCalendarTasks(lines, { showTasks: 'both' });
		check('둘 다: 함께 선다', taskCount(both.containerEl) === 1 && fileChipCount(both.containerEl) === 1);
		both.view.unload();

		// 예전 토글이 남긴 `true` 는 "둘 다"로 읽는다 — 켜 두고 쓰던 base 가 조용히 바뀌면 안 된다.
		const legacy = await mountCalendarTasks(lines, { showTasks: true });
		check('예전 토글의 켬은 둘 다로 읽는다', taskCount(legacy.containerEl) === 1 && fileChipCount(legacy.containerEl) === 1);
		legacy.view.unload();

		const off = await mountCalendarTasks(lines, { showTasks: false });
		check('예전 토글의 끔은 파일만이다', taskCount(off.containerEl) === 0 && fileChipCount(off.containerEl) === 1);
		off.view.unload();
	}

	console.log('\n[143] 달력-5 — 제목 앞자리는 체크박스 아니면 알약이다');
	resetStubs();
	{
		const at = dayOfMonth(18);
		const entry = calEntry('Note A', isoOf(at), null, '진행중', false);
		const { view, containerEl } = await mountCalendar([entry], { checkboxProperty: 'note.완료' });
		const slot = itemsOn(containerEl, at)[0];

		check('체크박스 타입이면 글리프다', !isHidden(slot.el.find('bases-plus-cal-check-box')));
		check('그때 알약은 안 선다', isHidden(slot.el.find('bases-plus-cal-lead-pill')));
		view.unload();
	}

	resetStubs();
	{
		const at = dayOfMonth(18);
		const entry = calEntry('Note A', isoOf(at), null, '진행중', false);
		const { view, containerEl, frontmatter } = await mountCalendar([entry], { checkboxProperty: 'note.status' });
		const slot = itemsOn(containerEl, at)[0];
		const leadEl = slot.el.find('bases-plus-cal-lead-pill');

		check('체크박스가 아니면 알약이 선다', !isHidden(leadEl) && leadEl.text === '진행중', leadEl.text);
		check('그때 글리프는 안 선다', isHidden(slot.el.find('bases-plus-cal-check-box')));
		check('제목 앞자리가 제목보다 앞이다', leadEl.parent.children.indexOf(leadEl) < leadEl.parent.children.indexOf(slot.el.find('bases-plus-cal-item-text')));

		leadEl.dispatch('click');
		const menu = valuePicker();
		check('누르면 값 메뉴가 뜬다', !!menu && menu.items.length >= 1);

		menu.type('대기');
		menu.items[0].click();
		await wait();
		check('고른 값이 그 속성에 써진다', frontmatter[entry.file.path]?.status === '대기', JSON.stringify(frontmatter));
		view.unload();
	}

	console.log('\n[144] 달력-6 — 진행중이면 오늘까지');
	resetStubs();
	{
		/*
		 * 늘어난 막대는 **오늘에서 끝난다** — 그래서 오늘이 그 달 첫 줄에 들면 조각이 하나뿐이라
		 * "중간 조각" 이 아예 안 생기고 아래 판정이 빈 채로 통과한다(2026~2027 730일 중 103일).
		 * 오늘을 그 달 15일로 두면 `floor((lead + 14) / 7)` 이 lead 0~6 어디서나 2 라 **늘 셋째 줄**이고,
		 * 1일에서 시작한 막대가 어느 달에도 세 조각으로 끊긴다.
		 */
		await withToday(15, async () => {
			const from = dayOfMonth(1);
			const entry = calEntry('진행중 노트', isoOf(from), null, '진행중');
			const { view, containerEl } = await mountCalendar([entry], {
				inProgressProperty: 'note.status',
				inProgressValue: '진행중',
			});
			// 늘어난 막대는 주마다 조각이 난다 — 점선은 **마지막 조각**(오늘이 있는 주)에만 붙는다.
			const last = itemsOn(containerEl, todayDate()).filter((each) => each.itemEl)[0];

			check('오늘 칸까지 이어진다', !!last);
			check('늘린 끝에 점선 표식이 붙는다', last.itemEl.hasClass('is-open-ended'));
			// 늘린 끝은 값이 아니다 — 끌면 사용자가 정하지 않은 종료일이 써진다.
			check(
				'늘린 끝에는 손잡이가 없다',
				last.el.findAll('bases-plus-cal-handle').filter((el) => !isHidden(el) && el.hasClass('mod-end')).length === 0
			);

			/*
			 * 주 경계에서 끊긴 조각은 그 기간의 끝이 아니다 — 거기에 점선을 붙이면 매주 끝나는 것으로
			 * 읽힌다. 조각이 실제로 여럿인지부터 못 박는다 — 하나뿐이면 다음 줄은 빈 통과다.
			 */
			const pieces = itemPieces(containerEl);
			const opened = pieces.filter((piece) => piece.itemEl.hasClass('is-open-ended'));

			check('막대가 주 경계에서 세 조각으로 끊긴다', pieces.length === 3, `조각 ${pieces.length}`);
			check('점선은 마지막 조각에만 붙는다', opened.length === 1 && sameSlot(opened[0], last),
				`조각 ${pieces.length} 중 점선 ${opened.length}`);
			view.unload();
		});
	}

	resetStubs();
	{
		const from = dayOfMonth(1);
		const entry = calEntry('완료 노트', isoOf(from), null, '완료');
		const { view, containerEl } = await mountCalendar([entry], {
			inProgressProperty: 'note.status',
			inProgressValue: '진행중',
		});

		check('값이 다르면 안 늘린다', !itemsOn(containerEl, from)[0].itemEl.hasClass('is-open-ended'));
		view.unload();
	}

	resetStubs();
	{
		const from = dayOfMonth(1);
		const entry = calEntry('진행중 노트', isoOf(from), null, '진행중');
		const { view, containerEl } = await mountCalendar([entry], {});

		check('규칙을 안 정하면 안 늘린다', !itemsOn(containerEl, from)[0].itemEl.hasClass('is-open-ended'));
		view.unload();
	}

	resetStubs();
	{
		const from = dayOfMonth(1);
		const to = dayOfMonth(2);
		const entry = calEntry('진행중 노트', isoOf(from), isoOf(to), '진행중');
		const { view, containerEl } = await mountCalendar([entry], {
			inProgressProperty: 'note.status',
			inProgressValue: '진행중',
		});

		// 실제 종료 값이 있으면 그것이 이긴다 — 늘리는 것은 값이 없을 때의 대체다.
		check('종료 값이 있으면 그대로다', !itemsOn(containerEl, from)[0].itemEl.hasClass('is-open-ended'));
		view.unload();
	}

	console.log('\n[145] 달력-6 — 타임라인도 같은 규칙이다');
	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-01-05', null, '진행중')], {
			inProgressProperty: 'note.status',
			inProgressValue: '진행중',
		});
		const bar = tlBars(containerEl)[0];

		check('막대가 오늘까지 늘어난다', !isHidden(bar) && px(bar, 'width') > 0, String(bar.style.width));
		check('늘린 막대에 점선 표식이 붙는다', bar.hasClass('is-open-ended'));
		check('늘린 끝에는 손잡이가 없다', bar.findAll('bases-plus-tl-bar-handle').filter((el) => el.hasClass('mod-end') && !isHidden(el)).length === 0);
		view.unload();
	}

	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-01-05', null, '완료')], {
			inProgressProperty: 'note.status',
			inProgressValue: '진행중',
		});

		check('값이 다르면 점 그대로다', isHidden(tlBars(containerEl)[0]));
		view.unload();
	}

	console.log('\n[146] 달력-7 — 년월과 이동 버튼이 함께 오른쪽으로');
	resetStubs();
	{
		const { view, containerEl } = await mountCalendar([calEntry('Note A', isoOf(dayOfMonth(10)))], {});
		const toolsEl = containerEl.find('bases-plus-cal-tools');
		// 지난 미완료 버튼(1.2 요구 30)은 태스크를 안 보이면 감춰진다 — 보이는 것만 센다.
		const order = toolsEl.children.filter((el) => !isHidden(el)).map((el) => Array.from(el.classes)[0]);

		check('년월이 오른쪽 묶음 안이다', containerEl.find('bases-plus-cal-period').parent === toolsEl);
		check('이동 버튼도 같은 묶음이다', containerEl.find('bases-plus-cal-nav').parent === toolsEl);
		// 확정 1 은 지켜진다 — 둘을 떼지 않고 묶음째 옮겼다.
		check('년월 바로 뒤에 이동 버튼이 온다', order.indexOf('bases-plus-cal-nav') === order.indexOf('bases-plus-cal-period') + 1, order.join(','));
		check('오른쪽 묶음이 넷이다', order.length === 4, order.join(','));
		view.unload();
	}

	console.log('\n[147] 달력 옵션 — 저장 값과 두 뷰의 공용 키');
	resetStubs();
	{
		const { app } = makeApp('visible', null, CAL_TYPES);
		const calendar = await mountCalendar([calEntry('Note A', isoOf(dayOfMonth(10)))], {});
		const options = flatOptions(calendar.registration.options(makeConfig()));
		const optionOf = (key) => options.find((option) => option.key === key);

		check('보이는 항목이 3택이다', Object.keys(optionOf('showTasks').options).join('|') === 'files|tasks|both', Object.keys(optionOf('showTasks').options).join('|'));
		check('기본은 파일만이다', optionOf('showTasks').default === 'files');
		check('제목 앞자리 옵션 이름이 일반화됐다', optionOf('checkboxProperty').displayName === 'Before title', optionOf('checkboxProperty').displayName);
		check('진행중 값 칸에 자리표시자가 있다', optionOf('inProgressValue').placeholder === 'In progress');

		const timeline = await mountTimeline([tlEntry('Note A', '2026-08-10')]);
		const timelineKeys = flatOptions(timeline.registration.options(makeConfig())).map((option) => option.key);

		// 같은 base 에서 두 뷰가 같은 항목을 다른 길이로 그리면 안 된다 — 그래서 키가 같아야 한다.
		check('진행중 키를 타임라인도 그대로 쓴다', timelineKeys.indexOf('inProgressProperty') !== -1 && timelineKeys.indexOf('inProgressValue') !== -1, timelineKeys.join(','));
		check('앱 스텁이 살아 있다', !!app);
		calendar.view.unload();
		timeline.view.unload();
	}
}

// ── 1.2 달력 묶음 — 요구 26·27·28·30 과 확인 시트의 "제목을 잡고 옮기기" ─────────────────────
/** 태스크 줄과 파일 여럿으로 달력을 띄운다. 본문·메타데이터 캐시를 함께 심어 자체 파서 경로를 태운다. */
async function mountCalendar12(entries, lines, stored, hostIndex) {
	const host = entries[hostIndex || 0];
	const mounted = await mountCalendar(entries, Object.assign({ showTasks: 'both', itemsPerDay: '8' }, stored));

	mounted.app.vault.contents[host.file.path] = lines.join('\n');
	mounted.app.metadataCache.caches[host.file.path] = {
		listItems: lines.map((line, at) => ({ task: ' ', position: { start: { line: at } } })),
	};

	mounted.view.data = new BasesQueryResult(entries, CAL_PROPS);
	mounted.view.onDataUpdated();
	await new Promise((resolve) => setTimeout(resolve, 260));
	layoutCalendar(mounted.containerEl);

	return Object.assign({ host }, mounted);
}

const shiftDay = (date, n) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
/** 그 태스크 글자의 조각들(주마다 하나). */
const taskPieces = (containerEl, text) =>
	calWeeks(containerEl).flatMap((weekEl, weekIndex) =>
		calSlots(weekEl)
			.map((el) => ({ el, taskEl: calTaskEl(el), weekIndex, ...slotAt(el) }))
			.filter((piece) => piece.taskEl && taskTextOf(piece) === text));

async function calendarTaskSpanTests() {
	console.log('\n[400] 1.2 요구 26 — 미완 태스크의 시작(🛫)부터 기한(📅)까지 막대');
	resetStubs();
	{
		const tue = weekSafeFrom();
		const { view, containerEl } = await mountCalendar12([calEntry('업무 노트', isoOf(dayOfMonth(2)))], [
			`- [ ] 이어진 일 🛫 ${isoOf(tue)} 📅 ${isoOf(shiftDay(tue, 2))}`,
			`- [x] 끝난 막대 🛫 ${isoOf(tue)} 📅 ${isoOf(shiftDay(tue, 2))} ✅ ${isoOf(shiftDay(tue, 1))}`,
			`- [ ] 시작만 있는 일 🛫 ${isoOf(tue)}`,
			`- [ ] 거꾸로 적은 일 🛫 ${isoOf(shiftDay(tue, 2))} 📅 ${isoOf(tue)}`,
		]);

		const bar = taskPieces(containerEl, '이어진 일');
		check('시작부터 기한까지 한 요소가 걸친다', bar.length === 1 && bar[0].to - bar[0].from === 2, JSON.stringify(bar.map((p) => [p.from, p.to])));
		check('막대 표식이 붙는다', bar.length === 1 && bar[0].taskEl.hasClass('is-span'));
		check('완료 태스크는 시작이 있어도 완료일 칸 하나다(마스터 답 12 ⓐ)',
			tasksOn(containerEl, shiftDay(tue, 1)).indexOf('끝난 막대') !== -1 && taskPieces(containerEl, '끝난 막대').every((p) => p.from === p.to && !p.taskEl.hasClass('is-span')));
		check('시작만 있고 기한이 없으면 안 그린다', taskPieces(containerEl, '시작만 있는 일').length === 0);
		check('시작이 기한보다 늦으면 기한 칸 하나다', tasksOn(containerEl, tue).indexOf('거꾸로 적은 일') !== -1 && taskPieces(containerEl, '거꾸로 적은 일').every((p) => p.from === p.to));
		check('하루짜리 태스크에는 막대 표식이 없다', taskPieces(containerEl, '거꾸로 적은 일').every((p) => !p.taskEl.hasClass('is-span')));
		// 손잡이는 파일 칩 안에 있다 — 태스크 줄에서는 칩째 감춰져 잡을 것이 없다.
		check('태스크 막대에는 끝단 손잡이가 없다(팀 결정 9)', bar.length === 1 && calItemEl(bar[0].el) === null);
		view.unload();
	}

	resetStubs();
	{
		// 주 경계를 넘는 막대 — 두 조각이고 끊긴 쪽이 각지다.
		const tue = weekSafeFrom();
		const { view, containerEl } = await mountCalendar12([calEntry('업무 노트', isoOf(dayOfMonth(2)))], [
			`- [ ] 두 주 걸친 일 🛫 ${isoOf(tue)} 📅 ${isoOf(shiftDay(tue, 7))}`,
		]);
		const pieces = taskPieces(containerEl, '두 주 걸친 일');
		check('주 경계에서 두 조각이 된다', pieces.length === 2, String(pieces.length));
		check('앞 조각은 끝이, 뒤 조각은 시작이 끊겼다',
			pieces.length === 2 && pieces[0].taskEl.hasClass('is-clipped-end') && !pieces[0].taskEl.hasClass('is-clipped-start') &&
			pieces[1].taskEl.hasClass('is-clipped-start') && !pieces[1].taskEl.hasClass('is-clipped-end'));
		view.unload();
	}

	resetStubs();
	{
		// Tasks 캐시 경로 — 실물(8.6.0)은 날짜를 **프로토타입 getter** 로 준다. 평범한 객체보다 엄격한 형상으로 흉내 낸다.
		const tue = weekSafeFrom();
		const entry = calEntry('업무 노트', isoOf(dayOfMonth(2)));
		const made = makeApp('visible', null, CAL_TYPES);
		const moment = (date) => ({ format: () => isoOf(date) });
		class PluginTask {
			constructor(description, symbol, start, due, line) {
				this.description = description;
				this.status = { symbol };
				this._startDate = start;
				this._dueDate = due;
				this.taskLocation = { path: entry.file.path, lineNumber: line };
			}
			get startDate() { return this._startDate ? moment(this._startDate) : null; }
			get dueDate() { return this._dueDate ? moment(this._dueDate) : null; }
			get doneDate() { return null; }
			get cancelledDate() { return null; }
		}
		made.app.workspace.on('obsidian-tasks-plugin:request-cache-update', (callback) => {
			callback({ tasks: [new PluginTask('Tasks 가 준 막대', ' ', tue, shiftDay(tue, 2), 3)], state: 'Warm' });
		});
		const exported = require(BUNDLE);
		const PluginClass = exported.default || exported;
		const plugin = new PluginClass(made.app, { id: 'bases-plus' });
		await plugin.onload();
		const registration = plugin.basesViews.find((item) => item.id === 'bases-plus-calendar').registration;
		const containerEl = new FakeEl('div', 'bases-view');
		const view = registration.factory({ app: made.app }, containerEl);
		view.config = makeConfig({ stored: { startDate: 'note.start', endDate: 'note.end', showTasks: 'both' } });
		view.allProperties = CAL_PROPS;
		view.data = new BasesQueryResult([entry], CAL_PROPS);
		made.app.vault.files[entry.file.path] = entry.file;
		view.onDataUpdated();
		await new Promise((resolve) => setTimeout(resolve, 20));

		const bar = taskPieces(containerEl, 'Tasks 가 준 막대');
		check('Tasks 캐시의 시작일(getter)로도 막대가 선다', bar.length === 1 && bar[0].to - bar[0].from === 2, JSON.stringify(bar.map((p) => [p.from, p.to])));
		view.unload();
	}

}

async function calendarDoneOrderTests() {
	console.log('\n[401] 1.2 요구 27 — 할 일이 위, 끝난 것이 아래 · 이어진 막대는 끊기지 않는다');
	resetStubs();
	{
		const tue = weekSafeFrom();
		const wed = shiftDay(tue, 1);
		const thu = shiftDay(tue, 2);
		const later = shiftDay(tue, 14);
		/*
		 * 목요일 — 앞 막대(화–수)가 0 줄, 뒤 막대(수–목)가 1 줄을 잡아 **목요일 0 줄이 비어 있다**. 할 일만 아래로 보내는 규칙이
		 * 없으면 끝난 파일이 그 빈 줄로 올라가 할 일 막대 위에 선다(바닥 규칙을 지우면 이 검사가 뒤집힌다 — 대조 실행으로 확인).
		 * 둘째 칸(later)은 이름순이면 끝난 파일이 위로 오는 자리다.
		 */
		const entries = [
			calEntry('업무 노트', isoOf(dayOfMonth(2))),
			calEntry('가 끝난 노트', isoOf(thu), null, '진행중', true),
			calEntry('가 끝난 노트 둘', isoOf(later), null, '진행중', true),
			calEntry('하 남은 노트 둘', isoOf(later), null, '진행중', false),
		];
		const { view, containerEl } = await mountCalendar12(entries, [
			`- [ ] 앞 막대 🛫 ${isoOf(tue)} 📅 ${isoOf(wed)}`,
			`- [ ] 뒤 막대 🛫 ${isoOf(wed)} 📅 ${isoOf(thu)}`,
			`- [x] 가 끝난 일 📅 ${isoOf(thu)}`,
		], { checkboxProperty: 'note.완료' });

		const laneOn = (date, pred) => { const found = itemsOn(containerEl, date).find(pred); return found ? found.lane : -1; };
		const doneFile = laneOn(thu, (slot) => itemTextOf(slot) === '가 끝난 노트');
		const doneTask = laneOn(thu, (slot) => taskTextOf(slot) === '가 끝난 일');
		const backBar = laneOn(thu, (slot) => taskTextOf(slot) === '뒤 막대');
		const doneLater = laneOn(later, (slot) => itemTextOf(slot) === '가 끝난 노트 둘');
		const openLater = laneOn(later, (slot) => itemTextOf(slot) === '하 남은 노트 둘');
		check('(전제) 항목이 다 선다', [doneFile, doneTask, backBar, doneLater, openLater].every((lane) => lane >= 0), JSON.stringify({ doneFile, doneTask, backBar, doneLater, openLater }));
		check('(전제) 목요일 0 줄은 할 일이 비워 둔 자리다', backBar === 1, String(backBar));
		check('남은 파일이 끝난 파일보다 위다 — 이름순과 반대여도', openLater < doneLater, `${openLater} / ${doneLater}`);
		check('끝난 것은 할 일 막대보다도 아래다 — 막대가 남긴 빈 줄에 끼어 올라가지 않는다', doneFile > backBar && doneTask > backBar, JSON.stringify({ backBar, doneFile, doneTask }));
		check('끝난 묶음 안에서도 파일이 먼저다', doneFile < doneTask, `${doneFile} / ${doneTask}`);
		const back = taskPieces(containerEl, '뒤 막대');
		check('차례를 바꿔도 막대는 한 요소로 이어진다', back.length === 1 && back[0].to - back[0].from === 1);
		view.unload();
	}

	resetStubs();
	{
		// `Before title` 이 체크박스가 아니면 파일은 전부 할 일이다(마스터 답 13 ⓐ) — 이름순 그대로.
		const at = dayOfMonth(14);
		const entries = [calEntry('나 노트', isoOf(at), null, '진행중', true), calEntry('가 노트', isoOf(at), null, '진행중', false)];
		const { view, containerEl } = await mountCalendar(entries, { checkboxProperty: 'note.status' });
		const names = itemsOn(containerEl, at).sort((a, b) => a.lane - b.lane).map(itemTextOf);
		check('제목 앞이 체크박스가 아니면 파일 차례는 이름순 그대로다', names.join(',') === '가 노트,나 노트', names.join(','));
		view.unload();
	}

}

async function calendarTaskNoteTests() {
	console.log('\n[402] 1.2 요구 28 — 태스크 칩에 노트 이름(옵션, 기본 끔)');
	resetStubs();
	{
		const at = dayOfMonth(14);
		const line = `- [ ] 할 일 하나 📅 ${isoOf(at)}`;
		const off = await mountCalendar12([calEntry('업무 노트', isoOf(dayOfMonth(2)))], [line]);
		const offTask = itemsOn(off.containerEl, at).find((slot) => slot.taskEl);
		check('기본은 노트 이름이 없다(지금 화면)', !!offTask && isHidden(offTask.taskEl.find('bases-plus-cal-task-note')));
		off.view.unload();

		resetStubs();
		const on = await mountCalendar12([calEntry('업무 노트', isoOf(dayOfMonth(2)))], [line], { taskNoteName: true });
		const onTask = itemsOn(on.containerEl, at).find((slot) => slot.taskEl);
		const noteEl = onTask && onTask.taskEl.find('bases-plus-cal-task-note');
		check('켜면 그 태스크가 든 노트 이름이 붙는다', !!noteEl && !isHidden(noteEl) && noteEl.text === '업무 노트', noteEl && noteEl.text);
		check('할 일 글은 그대로다', taskTextOf(onTask) === '할 일 하나');

		const options = flatOptions(on.registration.options(makeConfig({ stored: { showTasks: 'files' } })));
		const option = options.find((o) => o.key === 'taskNoteName');
		check('옵션 기본값은 끔이다', !!option && option.type === 'toggle' && option.default === false);
		check('파일만 보일 때는 옵션이 감춰진다', !!option && option.shouldHide() === true);
		const shown = flatOptions(on.registration.options(makeConfig({ stored: { showTasks: 'both' } }))).find((o) => o.key === 'taskNoteName');
		check('태스크를 보일 때는 옵션이 보인다', !!shown && shown.shouldHide() === false);
		const legacy = flatOptions(on.registration.options(makeConfig({ stored: { showTasks: true } }))).find((o) => o.key === 'taskNoteName');
		check('예전 토글의 켬(true)도 태스크를 보이는 것으로 읽는다', !!legacy && legacy.shouldHide() === false);
		on.view.unload();
	}

}

async function calendarOverdueTests() {
	console.log('\n[403] 1.2 요구 30 — 지난 미완료 태스크 점 버튼과 목록');
	resetStubs();
	{
		const today = todayDate();
		const files = await mountCalendar([calEntry('Note A', isoOf(dayOfMonth(10)))], {});
		const filesButton = files.containerEl.find('bases-plus-cal-overdue');
		check('파일만 보일 때는 버튼이 감춰진다', !!filesButton && isHidden(filesButton));
		files.view.unload();

		resetStubs();
		const entries = [calEntry('업무 노트', isoOf(dayOfMonth(2))), calEntry('다른 노트', isoOf(dayOfMonth(3)))];
		const mounted = await mountCalendar12(entries, [
			`- [ ] 어제 기한 📅 ${isoOf(shiftDay(today, -1))}`,
			`- [ ] 오늘 기한 📅 ${isoOf(today)}`,
			`- [x] 끝낸 지난 일 📅 ${isoOf(shiftDay(today, -3))} ✅ ${isoOf(shiftDay(today, -2))}`,
			`- [-] 취소한 지난 일 📅 ${isoOf(shiftDay(today, -5))}`,
			`- [ ] 지난달 막대 🛫 ${isoOf(shiftDay(today, -40))} 📅 ${isoOf(shiftDay(today, -35))}`,
		], { openMode: 'tab' });
		const button = mounted.containerEl.find('bases-plus-cal-overdue');
		check('태스크를 보이면 버튼이 선다', !!button && !isHidden(button));
		check('지난 미완료가 있으면 점이 붙는다', !!button && button.hasClass('has-overdue'));
		check('툴팁에 개수가 실린다', !!button && button.attrs['aria-label'] === 'Overdue tasks (2)', button && button.attrs['aria-label']);
		check('오른쪽 묶음 맨 끝이다', mounted.containerEl.find('bases-plus-cal-tools').children.slice(-1)[0] === button);

		const before = Modal.instances.length;
		button.dispatch('click');
		const modal = Modal.instances[Modal.instances.length - 1];
		check('누르면 목록 창이 뜬다', Modal.instances.length === before + 1 && modal.isOpen);
		const rows = modal.contentEl.findAll('bases-plus-overdue-item');
		const rowTexts = rows.map((row) => row.find('bases-plus-overdue-text').text);
		check('목록은 지난 미완료 둘 — 오래된 것이 위다', rowTexts.join(',') === '지난달 막대,어제 기한', rowTexts.join(','));
		check('줄마다 노트 이름이 있다', rows.every((row) => row.find('bases-plus-overdue-note').text === '업무 노트'));
		rows[1].dispatch('click');
		await new Promise((resolve) => setTimeout(resolve, 10));
		check('줄을 누르면 창이 닫히고 그 노트를 뷰의 열기 방식으로 연다',
			!modal.isOpen && mounted.opened.tabs.length === 1 && mounted.opened.tabs[0].file.path === 'notes/업무 노트.md',
			JSON.stringify(mounted.opened.tabs));
		mounted.view.unload();
	}

	resetStubs();
	{
		const today = todayDate();
		const mounted = await mountCalendar12([calEntry('업무 노트', isoOf(dayOfMonth(2)))], [
			`- [ ] 오늘 기한 📅 ${isoOf(today)}`,
		]);
		const button = mounted.containerEl.find('bases-plus-cal-overdue');
		check('지난 미완료가 없으면 점이 없다', !!button && !isHidden(button) && !button.hasClass('has-overdue'));
		button.dispatch('click');
		const modal = Modal.instances[Modal.instances.length - 1];
		check('비어 있으면 그렇다고 말한다', !!modal.contentEl.find('bases-plus-overdue-empty'));
		mounted.view.unload();
	}

}

async function calendarTitleMoveTests() {
	console.log('\n[404] 확인 시트 요청 — 제목을 잡고 끌면 통째로 옮긴다');
	resetStubs();
	{
		const tue = weekSafeFrom();
		const entry = calEntry('옮길 일', isoOf(tue), isoOf(shiftDay(tue, 1)));
		const { view, containerEl, frontmatter } = await mountCalendar([entry], {});
		layoutCalendar(containerEl);
		const rootEl = containerEl.find('bases-plus-view');
		const title = itemsOn(containerEl, tue)[0].el.find('bases-plus-cal-item-text');

		check('옮길 수 있는 제목은 손 모양 표식이다', title.hasClass('is-movable'));
		title.dispatch('pointerdown', Object.assign({ button: 0, pointerId: 7, target: title }, pointOn(containerEl, tue)));
		check('누르는 순간에는 캡처하지 않는다 — 클릭이 칩으로 가야 열린다', rootEl.captured === null);
		dragTo(containerEl, shiftDay(tue, 2), 7);
		check('날짜가 바뀌는 첫 이동에서 루트가 캡처한다', rootEl.captured === 7);
		dropAt(containerEl, shiftDay(tue, 2), 7);
		await new Promise((resolve) => setTimeout(resolve, 10));
		const written = frontmatter[entry.file.path] || {};
		check('시작이 옮긴 만큼 간다', written.start === isoOf(shiftDay(tue, 2)), JSON.stringify(written));
		check('종료도 같은 만큼 간다', written.end === isoOf(shiftDay(tue, 3)), JSON.stringify(written));
		check('놓으면 캡처가 풀린다', rootEl.captured === null);
		view.unload();
	}

	resetStubs();
	{
		// 누르고 떼기만 하면 클릭이다 — 노트가 열리고 아무것도 안 쓴다.
		const at = dayOfMonth(10);
		const entry = calEntry('누르기만', isoOf(at));
		const { view, containerEl, frontmatter, opened } = await mountCalendar([entry], { openMode: 'tab' });
		layoutCalendar(containerEl);
		const slot = itemsOn(containerEl, at)[0];
		const title = slot.el.find('bases-plus-cal-item-text');
		title.dispatch('pointerdown', Object.assign({ button: 0, pointerId: 8, target: title }, pointOn(containerEl, at)));
		dragTo(containerEl, at, 8);
		dropAt(containerEl, at, 8);
		slot.el.dispatch('click', { button: 0 });
		await new Promise((resolve) => setTimeout(resolve, 10));
		check('제목을 누르기만 하면 열린다', opened.tabs.length === 1, String(opened.tabs.length));
		check('누르기만 하면 쓰지 않는다', frontmatter[entry.file.path] === undefined, JSON.stringify(frontmatter[entry.file.path]));
		check('끌기가 남지 않는다', view.drag === null);
		view.unload();
	}

	resetStubs();
	{
		// 종료 값이 없는 하루짜리 — 시작만 쓴다. 정하지 않은 종료를 만들지 않는다.
		const tue = weekSafeFrom();
		const entry = calEntry('하루 일', isoOf(tue));
		const { view, containerEl, frontmatter } = await mountCalendar([entry], {});
		layoutCalendar(containerEl);
		const title = itemsOn(containerEl, tue)[0].el.find('bases-plus-cal-item-text');
		title.dispatch('pointerdown', Object.assign({ button: 0, pointerId: 9, target: title }, pointOn(containerEl, tue)));
		dragTo(containerEl, shiftDay(tue, 1), 9);
		dropAt(containerEl, shiftDay(tue, 1), 9);
		await new Promise((resolve) => setTimeout(resolve, 10));
		const written = frontmatter[entry.file.path] || {};
		check('하루짜리는 시작만 옮긴다', written.start === isoOf(shiftDay(tue, 1)) && !('end' in written), JSON.stringify(written));
		view.unload();
	}

	resetStubs();
	{
		// 주 경계에서 이어진 둘째 조각의 제목을 잡아도 같은 규칙 — 잡은 칸에서 간 만큼 민다.
		const tue = weekSafeFrom();
		const entry = calEntry('두 주 일', isoOf(tue), isoOf(shiftDay(tue, 7)));
		const { view, containerEl, frontmatter } = await mountCalendar([entry], {});
		layoutCalendar(containerEl);
		const second = itemsOn(containerEl, shiftDay(tue, 7)).find((slot) => slot.itemEl);
		const title = second.el.find('bases-plus-cal-item-text');
		title.dispatch('pointerdown', Object.assign({ button: 0, pointerId: 10, target: title }, pointOn(containerEl, shiftDay(tue, 7))));
		dragTo(containerEl, shiftDay(tue, 8), 10);
		dropAt(containerEl, shiftDay(tue, 8), 10);
		await new Promise((resolve) => setTimeout(resolve, 10));
		const written = frontmatter[entry.file.path] || {};
		check('이어진 조각을 잡아도 하루만큼 함께 민다', written.start === isoOf(shiftDay(tue, 1)) && written.end === isoOf(shiftDay(tue, 8)), JSON.stringify(written));
		view.unload();
	}

	resetStubs();
	{
		// Esc 로 멈추면 저장하지 않는다 · 뷰 밖에서 뗀 누름은 다시 들어와도 끌지 않는다.
		const tue = weekSafeFrom();
		const entry = calEntry('멈출 일', isoOf(tue), isoOf(shiftDay(tue, 1)));
		const { view, containerEl, frontmatter } = await mountCalendar([entry], {});
		layoutCalendar(containerEl);
		const title = () => itemsOn(containerEl, tue)[0].el.find('bases-plus-cal-item-text');
		const t1 = title();
		t1.dispatch('pointerdown', Object.assign({ button: 0, pointerId: 11, target: t1 }, pointOn(containerEl, tue)));
		dragTo(containerEl, shiftDay(tue, 2), 11);
		document.listeners.filter((l) => l.type === 'keydown').forEach((l) => l.cb({ key: 'Escape', preventDefault() {} }));
		dropAt(containerEl, shiftDay(tue, 2), 11);
		await new Promise((resolve) => setTimeout(resolve, 10));
		check('Esc 로 멈추면 쓰지 않는다', frontmatter[entry.file.path] === undefined, JSON.stringify(frontmatter[entry.file.path]));

		const t2 = title();
		t2.dispatch('pointerdown', Object.assign({ button: 0, pointerId: 12, target: t2 }, pointOn(containerEl, tue)));
		const rootEl = containerEl.find('bases-plus-view');
		rootEl.dispatch('pointermove', Object.assign({ pointerId: 12, target: rootEl, buttons: 0 }, pointOn(containerEl, shiftDay(tue, 2))));
		check('버튼이 떨어진 이동이 오면 옮기기를 버린다(갇힌 끌기 없음)', view.drag === null && rootEl.captured === null);
		view.unload();
	}

	resetStubs();
	{
		// 시작이 노트 속성이 아니면 옮길 수 없다(D24) — 손 모양도 없고 눌러도 끌기가 안 선다.
		const at = dayOfMonth(10);
		const entry = makeEntry('A', { 'file.file': fileValue('A'), 'file.ctime': dateValue(isoOf(at)), 'note.status': textValue('진행중') });
		const { view, containerEl } = await mountCalendar([entry], { startDate: 'file.ctime', endDate: '' });
		layoutCalendar(containerEl);
		const title = itemsOn(containerEl, at)[0].el.find('bases-plus-cal-item-text');
		check('쓸 수 없는 시작이면 손 모양 표식이 없다', !title.hasClass('is-movable'));
		title.dispatch('pointerdown', Object.assign({ button: 0, pointerId: 13, target: title }, pointOn(containerEl, at)));
		check('눌러도 옮기기가 시작되지 않는다', view.drag === null);
		view.unload();
	}

	console.log('\n[405] 제목 옮기기 보정 — 교차 검토 지적 1·2·3·6');
	const grabTitleAt = (containerEl, date, pointerId, clientX) => {
		const at = findDay(containerEl, date);
		const slot = itemsOn(containerEl, date).find((s) => s.itemEl);
		const title = slot.el.find('bases-plus-cal-item-text');
		const point = pointOn(containerEl, date);
		title.dispatch('pointerdown', { button: 0, pointerId, target: title, clientX: clientX === undefined ? point.clientX : clientX, clientY: point.clientY });
		return { at, slot, title, y: point.clientY };
	};
	const moveRoot = (containerEl, pointerId, clientX, clientY) => {
		const rootEl = containerEl.find('bases-plus-view');
		rootEl.dispatch('pointermove', { pointerId, target: rootEl, clientX, clientY });
	};
	const upRoot = (containerEl, pointerId, clientX, clientY) => {
		const rootEl = containerEl.find('bases-plus-view');
		rootEl.dispatch('pointerup', { pointerId, target: rootEl, clientX, clientY });
	};
	resetStubs();
	{
		// 지적 1 — 칸 경계 1px 왼쪽에서 누르고 2px 오른쪽에서 뗀다(손 떨림). 칸은 바뀌지만 3px 문턱 안이라 클릭이다.
		const tue = weekSafeFrom();
		const entry = calEntry('경계 떨림', isoOf(tue), isoOf(shiftDay(tue, 2)));
		const { view, containerEl, frontmatter, opened } = await mountCalendar([entry], { openMode: 'tab' });
		layoutCalendar(containerEl);
		const edge = (CAL_WEEK_WIDTH / 7) * (findDay(containerEl, tue).col + 1);
		const { slot, y } = grabTitleAt(containerEl, tue, 41, edge - 1);
		moveRoot(containerEl, 41, edge + 1, y);
		check('2px 떨림으로는 캡처하지 않는다', containerEl.find('bases-plus-view').captured === null);
		upRoot(containerEl, 41, edge + 1, y);
		slot.el.dispatch('click', { button: 0 });
		await new Promise((resolve) => setTimeout(resolve, 10));
		check('칸 경계 위 2px 떨림은 클릭이다 — 쓰지 않는다', frontmatter[entry.file.path] === undefined, JSON.stringify(frontmatter[entry.file.path]));
		check('칸 경계 위 2px 떨림은 클릭이다 — 노트가 열린다', opened.tabs.length === 1, String(opened.tabs.length));
		view.unload();
	}

	resetStubs();
	{
		// 대조군 — 같은 자리에서 4px 가면 문턱을 넘어 하루 옮긴다.
		const tue = weekSafeFrom();
		const entry = calEntry('경계 넘기', isoOf(tue), isoOf(shiftDay(tue, 2)));
		const { view, containerEl, frontmatter } = await mountCalendar([entry], {});
		layoutCalendar(containerEl);
		const edge = (CAL_WEEK_WIDTH / 7) * (findDay(containerEl, tue).col + 1);
		const { y } = grabTitleAt(containerEl, tue, 42, edge - 1);
		moveRoot(containerEl, 42, edge + 3, y);
		upRoot(containerEl, 42, edge + 3, y);
		await new Promise((resolve) => setTimeout(resolve, 10));
		const written = frontmatter[entry.file.path] || {};
		check('문턱을 넘으면 하루 옮긴다(대조군)', written.start === isoOf(shiftDay(tue, 1)) && written.end === isoOf(shiftDay(tue, 3)), JSON.stringify(written));
		view.unload();
	}

	resetStubs();
	{
		// 지적 2 — 종료가 시작보다 앞서 적힌 노트는 하루짜리로 그려진다. 옮기면 시작만 쓰고 종료는 그대로 둔다(그리는 쪽과 같은 판정).
		const tue = weekSafeFrom();
		const entry = calEntry('거꾸로 적힌 종료', isoOf(shiftDay(tue, 1)), isoOf(tue));
		const { view, containerEl, frontmatter } = await mountCalendar([entry], {});
		layoutCalendar(containerEl);
		grabTitleAt(containerEl, shiftDay(tue, 1), 43);
		dragTo(containerEl, shiftDay(tue, 2), 43);
		dropAt(containerEl, shiftDay(tue, 2), 43);
		await new Promise((resolve) => setTimeout(resolve, 10));
		const written = frontmatter[entry.file.path] || {};
		check('거꾸로 적힌 종료는 덮지 않는다 — 시작만 옮긴다', written.start === isoOf(shiftDay(tue, 2)) && !('end' in written), JSON.stringify(written));
		view.unload();
	}

	resetStubs();
	{
		// 지적 3 — 종료가 수식이고 그 노트에 값이 있으면 옮길 수 없다(시작만 옮기면 기간이 바뀐다). 이 막기를 지우면 실패한다.
		const tue = weekSafeFrom();
		const entry = makeEntry('수식 종료', {
			'file.file': fileValue('수식 종료'),
			'note.status': textValue('진행중'),
			'note.start': dateValue(isoOf(tue)),
			'formula.fin': dateValue(isoOf(shiftDay(tue, 1))),
		});
		const { view, containerEl, frontmatter } = await mountCalendar([entry], { endDate: 'formula.fin' });
		layoutCalendar(containerEl);
		const { title } = grabTitleAt(containerEl, tue, 44);
		check('수식 종료에 값이 있으면 손 모양이 없다', !title.hasClass('is-movable'));
		check('수식 종료에 값이 있으면 눌러도 옮기기가 안 선다', view.drag === null);
		dragTo(containerEl, shiftDay(tue, 2), 44);
		dropAt(containerEl, shiftDay(tue, 2), 44);
		await new Promise((resolve) => setTimeout(resolve, 10));
		check('수식 종료에 값이 있으면 아무것도 안 쓴다', frontmatter[entry.file.path] === undefined, JSON.stringify(frontmatter[entry.file.path]));
		view.unload();
	}

	for (const via of ['title', 'end handle']) {
		resetStubs();
		// 지적 6 — 끌다가 그리드 밖에서 놓으면 쓰지 않고 제자리로 되돌려 그린다(1.1 부터의 성질 — 끝단 손잡이도 같다).
		const tue = weekSafeFrom();
		const entry = calEntry(`밖에 놓기 ${via}`, isoOf(tue), isoOf(shiftDay(tue, 1)));
		const { view, containerEl, frontmatter } = await mountCalendar([entry], {});
		layoutCalendar(containerEl);
		const before = itemPieces(containerEl).map((p) => [p.weekIndex, p.from, p.to]);
		if (via === 'title') {
			grabTitleAt(containerEl, tue, 45);
		} else {
			const slot = itemsOn(containerEl, shiftDay(tue, 1)).find((s) => s.itemEl);
			const handle = slot.el.findAll('bases-plus-cal-handle').find((el) => el.hasClass('mod-end'));
			handle.dispatch('pointerdown', Object.assign({ button: 0, pointerId: 45, target: handle }, pointOn(containerEl, shiftDay(tue, 1))));
		}
		dragTo(containerEl, shiftDay(tue, 3), 45);
		check(`(전제) ${via} — 끄는 동안 미리보기가 옮겨 그린다`, JSON.stringify(itemPieces(containerEl).map((p) => [p.weekIndex, p.from, p.to])) !== JSON.stringify(before));
		upRoot(containerEl, 45, 100, 99999);
		await new Promise((resolve) => setTimeout(resolve, 10));
		check(`${via} — 그리드 밖에서 놓으면 쓰지 않는다`, frontmatter[entry.file.path] === undefined, JSON.stringify(frontmatter[entry.file.path]));
		const after = itemPieces(containerEl).map((p) => [p.weekIndex, p.from, p.to]);
		check(`${via} — 그리드 밖에서 놓으면 제자리로 돌아온다`, JSON.stringify(after) === JSON.stringify(before), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
		check(`${via} — 놓은 뒤 끌기가 남지 않는다`, view.drag === null && containerEl.find('bases-plus-view').captured === null);
		view.unload();
	}
}

// ── 1.1 묶음 1 — 표 계열 (표-1 · 표-7 · 타임라인-2) ────────────────────────────────────
async function tableFixTests() {
	console.log('\n[102] 표-1 날짜 셀 — 살아 있는 입력의 저장·되돌리기·떨어지기');
	resetStubs();
	{
		const props = ['file.name', 'note.due', 'note.when', 'note.말일'];
		const entry = makeEntry('Note A', {
			'note.due': dateValue('2026-08-10'),
			'note.when': dateValue('2026-08-10T09:30'),
			// 날짜 값인데 저장 원문이 날짜 형식이 아니다 — 입력칸에 넣으면 조용히 빈 칸이 된다.
			'note.말일': dateValue('언젠가'),
		});
		const { app, frontmatter } = makeApp('visible', null, { due: 'date', when: 'datetime' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cells = cellEls(rowEl(containerEl));
		const dateInput = (cell) => cell.find('bases-plus-date-input');

		// 비우면 속성을 지운다 — 빈 문자열로 남기면 프론트매터에 껍데기가 쌓인다(셀 편집과 같은 규칙).
		dateInput(cells[1]).value = '';
		dateInput(cells[1]).dispatch('change');
		await wait();
		check('비우면 속성을 지운다', 'due' in (frontmatter['notes/Note A.md'] || {}) === false, JSON.stringify(frontmatter['notes/Note A.md']));

		// 시각은 네이티브 format(`YYYY-MM-DD[T]HH:mm:ss`)과 같은 모양으로 적는다(app.js 오프셋 1861714 부근).
		dateInput(cells[2]).value = '2026-09-01T08:05';
		dateInput(cells[2]).dispatch('change');
		await wait();
		check('시각은 초까지 적는다 (네이티브 format)', frontmatter['notes/Note A.md'].when === '2026-09-01T08:05:00', JSON.stringify(frontmatter['notes/Note A.md']));

		// 형식이 안 맞는 값은 입력칸이 못 받는다 — 값 렌더로 떨어져 **화면에서 값이 사라지지 않는다**.
		check('형식이 안 맞는 값은 값 렌더로 떨어진다', dateInput(cells[3]) === null && cells[3].find('bases-plus-value').children.length > 0);
		view.unload();
	}

	resetStubs();
	{
		const props = ['file.name', 'note.due'];
		const entry = makeEntry('Note A', { 'note.due': dateValue('2026-08-10') });
		const { app, frontmatter } = makeApp('visible', null, { due: 'date' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const input = cellEls(rowEl(containerEl))[1].find('bases-plus-date-input');

		// Escape — 코어 날짜 편집기와 같은 규칙: 마지막 값으로 되돌리고 포커스를 뺀다.
		input.value = '2026-12-25';
		input.dispatch('keydown', { key: 'Escape' });
		await wait();
		check('Escape 는 되돌린다', input.value === '2026-08-10', JSON.stringify(input.value));
		check('Escape 는 저장하지 않는다', frontmatter['notes/Note A.md'] === undefined, JSON.stringify(frontmatter));

		// 조합(IME) 중 Enter 는 한글을 확정하는 키다 — 가로채면 방금 친 글자를 잃는다(6차 3번과 같은 가드).
		input.focus();
		input.value = '2026-11-11';
		input.dispatch('keydown', { key: 'Enter', isComposing: true });
		check('조합 중 Enter 는 우리 것이 아니다', input.focused === true);
		input.dispatch('keydown', { key: 'Enter' });
		check('조합이 끝난 Enter 는 포커스를 뺀다 (blur 가 확정한다)', input.focused === false);

		// 빈 값 표시는 입력마다 다시 잡는다 — 코어도 `input` 이벤트에서 같은 토글을 한다.
		input.value = '';
		input.dispatch('input');
		check('비면 비어 있음 표시가 붙는다', input.hasClass('is-empty'));
		input.value = '2026-08-10';
		input.dispatch('input');
		check('값이 들어오면 표시가 떨어진다', input.hasClass('is-empty') === false);
		view.unload();
	}

	resetStubs();
	{
		// 프론트매터 속성이 아닌 열은 네이티브도 읽기 전용이다 — 살아 있는 입력을 세우지 않는다.
		const props = ['file.name', 'file.ctime', 'formula.calc'];
		const entry = makeEntry('Note A', { 'file.ctime': dateValue('2026-08-10'), 'formula.calc': dateValue('2026-08-11') });
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cells = cellEls(rowEl(containerEl));

		check('파일 날짜 열은 살아 있는 입력이 아니다', cells[1].find('bases-plus-date-input') === null);
		check('수식 날짜 열도 살아 있는 입력이 아니다', cells[2].find('bases-plus-date-input') === null);
		view.unload();
	}

	console.log('\n[103] 표-7 태그 x — 한 번에 지운다 (mousedown 이 칸을 밀지 않는다)');
	resetStubs();
	{
		/*
		 * 원인(프리뷰 실측) — 알약 칸은 `overflow-x: auto` 이고 입력칸이 알약들 **뒤**에 있다. x 를 누르면
		 * mousedown 이 입력칸에 포커스를 주고, 브라우저가 그 입력을 보이게 하려고 컨테이너를 스크롤한다
		 * (넘치는 칸에서 scrollLeft 0→31 · x 가 31px 왼쪽으로). x 는 20px 도 안 되므로 커서 밑에서 사라지고
		 * click 이 성립하지 않는다. 여기서는 **이벤트 경로**를 보고, 실제 이동량은 `--probe` 가 잰다.
		 */
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['아주 긴 알약 내용이라 칸을 넘긴다', '검수 대기']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];
		const chips = cell.find('bases-plus-chips');
		const input = cell.find('bases-plus-chip-input');
		const removeEl = cell.findAll('multi-select-pill-remove-button')[0];
		// 실물 이벤트의 target 은 x 버튼(또는 그 안 svg)이다 — 링크 판정과 같은 방식으로 흉내 낸다.
		const onRemoveButton = { closest: (sel) => (sel.indexOf('multi-select-pill-remove-button') !== -1 ? {} : null) };

		const down = chips.dispatch('mousedown', { target: onRemoveButton });
		check('x 위 mousedown 은 입력칸에 포커스를 주지 않는다', input.focused !== true, String(input.focused));
		check('x 위 mousedown 은 기본 동작을 막지 않는다', down.defaultPrevented === false);

		removeEl.dispatch('click');
		await wait();
		check('한 번의 클릭으로 지워진다', pillTexts(cell).join('|') === '검수 대기', pillTexts(cell).join('|'));
		check('지운 결과가 바로 저장된다', (frontmatter['notes/Note A.md'].tags || []).join('|') === '검수 대기', JSON.stringify(frontmatter['notes/Note A.md']));

		// 빈자리 클릭은 그대로 입력칸으로 간다 — 알약이 넘치든 안 넘치든 같은 경로다.
		const blank = chips.dispatch('mousedown', { target: plainTarget });
		check('빈자리 mousedown 은 입력칸으로 간다', input.focused === true);
		check('빈자리 mousedown 은 기본 동작을 막는다', blank.defaultPrevented === true);

		// 스크롤 막기는 옵션 인자라 스텁으로는 안 보인다 — 소스로 지킨다(실측값은 결과 문서에).
		const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'views', 'cellEditor.ts'), 'utf8');
		check('포커스가 칸을 스크롤하지 않는다 (preventScroll)', /focus\(\{ preventScroll: true \}\)/.test(src));
		view.unload();
	}

	resetStubs();
	{
		// 알약이 하나뿐이라 칸을 안 넘치는 경우 — 같은 한 번의 클릭으로 지워지고 값이 비면 속성을 지운다.
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['검수']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];

		cell.findAll('multi-select-pill-remove-button')[0].dispatch('click');
		await wait();
		check('넘치지 않는 칸도 한 번에 지워진다', pillTexts(cell).length === 0, pillTexts(cell).join('|'));
		check('마지막 항목을 지우면 속성을 지운다', 'tags' in (frontmatter['notes/Note A.md'] || {}) === false, JSON.stringify(frontmatter['notes/Note A.md']));
		view.unload();
	}

	console.log('\n[104] 타임라인-2 — 편집 중이어도 대상이 바뀌면 다시 그린다');
	resetStubs();
	{
		/*
		 * 행 요소는 **자리 기준 풀**이라 정렬·그룹이 바뀌면 같은 요소가 다른 파일을 맡는다. 그런데 편집 중인
		 * 칸을 통째로 건너뛰던 규칙 때문에 그 칸만 이전 파일의 알약을 계속 보여 줬다 — 마스터가 본
		 * "값이 다른 행으로 옮겨간 것처럼 보인다" 가 이것이다. 건너뛰기를 "같은 파일·같은 속성일 때"로 좁힌다.
		 */
		const props = ['file.name', 'note.tags'];
		const a = makeEntry('Note A', { 'note.tags': listValue(['가']) });
		const b = makeEntry('Note B', { 'note.tags': listValue(['나']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [a, b], null, null, props);
		const tagCell = () => cellEls(rowEl(containerEl))[1];
		const chipInput = () => tagCell().find('bases-plus-chip-input');

		const editing = chipInput();
		editing.focus();
		editing.value = '치는 중';

		// 같은 대상이면 갱신이 와도 그 칸은 그대로다 — 치던 글자가 사라지지 않는다(원래 가드가 지키던 것).
		view.data = { data: [a, b], properties: props };
		view.onDataUpdated();
		check('대상이 그대로면 입력칸이 살아 있다', chipInput() === editing && editing.value === '치는 중', JSON.stringify(editing.value));
		check('대상이 그대로면 알약도 그대로다', pillTexts(tagCell()).join('|') === '가', pillTexts(tagCell()).join('|'));

		// 순서가 바뀌어 그 요소가 다른 파일을 맡으면 편집을 끝내고 다시 그린다.
		view.data = { data: [b, a], properties: props };
		view.onDataUpdated();
		await wait();
		check('대상이 바뀌면 새 파일의 값으로 다시 그린다', pillTexts(tagCell()).join('|') === '나', pillTexts(tagCell()).join('|'));
		check('치던 글자는 원래 파일에 저장된다', (frontmatter['notes/Note A.md'].tags || []).join('|') === '가|치는 중', JSON.stringify(frontmatter['notes/Note A.md']));
		view.unload();
	}

	resetStubs();
	{
		// 텍스트 편집기도 같다 — 대상이 바뀌면 저장하고 닫는다. 열이 바뀐 경우도 대상이 바뀐 것이다.
		const props = ['file.name', 'note.memo'];
		const a = makeEntry('Note A', { 'note.memo': textValue('가') });
		const b = makeEntry('Note B', { 'note.memo': textValue('나') });
		const { app, frontmatter } = makeApp('visible');
		const { view, containerEl } = await mount(app, [a, b], null, null, props);
		const memoCell = () => cellEls(rowEl(containerEl))[1];

		memoCell().dispatch('click', { target: plainTarget });
		const editor = memoCell().find('bases-plus-cell-input');
		editor.value = '고치는 중';
		check('편집기가 떴다', editor !== null && memoCell().hasClass('is-editing'));

		view.data = { data: [a, b], properties: props };
		view.onDataUpdated();
		check('대상이 그대로면 편집기가 살아 있다', memoCell().find('bases-plus-cell-input') === editor);

		view.data = { data: [b, a], properties: props };
		view.onDataUpdated();
		await wait();
		check('대상이 바뀌면 편집기를 닫는다', memoCell().find('bases-plus-cell-input') === null);
		check('대상이 바뀌면 편집 표시도 뗀다', memoCell().hasClass('is-editing') === false);
		check('닫으면서 원래 파일에 저장한다', frontmatter['notes/Note A.md'].memo === '고치는 중', JSON.stringify(frontmatter));
		check('새 파일의 값이 보인다', cellText(rowEl(containerEl), 1) === '나', cellText(rowEl(containerEl), 1));
		view.unload();
	}

	resetStubs();
	{
		// 날짜 입력도 같은 규칙을 탄다 — 달력을 열어 둔 채 갱신이 와도 그 입력이 사라지면 안 된다(표-1 딸린 확인).
		const props = ['file.name', 'note.due'];
		const a = makeEntry('Note A', { 'note.due': dateValue('2026-08-10') });
		const b = makeEntry('Note B', { 'note.due': dateValue('2026-09-01') });
		const { app } = makeApp('visible', null, { due: 'date' });
		const { view, containerEl } = await mount(app, [a, b], null, null, props);
		const dueCell = () => cellEls(rowEl(containerEl))[1];

		const input = dueCell().find('bases-plus-date-input');
		input.focus();

		view.data = { data: [a, b], properties: props };
		view.onDataUpdated();
		check('포커스 중이면 날짜 입력이 그대로 있다', dueCell().find('bases-plus-date-input') === input);

		view.data = { data: [b, a], properties: props };
		view.onDataUpdated();
		const swapped = dueCell().find('bases-plus-date-input');
		check('대상이 바뀌면 날짜 입력을 새로 그린다', swapped !== input && swapped.value === '2026-09-01', JSON.stringify(swapped.value));
		view.unload();
	}

	console.log('\n[120] 모달-2 — 슬래시 커맨드가 모달 안 편집기를 대상으로 잡는다');
	resetStubs();
	{
		/**
		 * 코어 커맨드 래퍼를 그대로 흉내 낸다(1.13.7 app.js 오프셋 3048288). **대상을 고르는 규칙이
		 * 검증 대상**이므로 우리 코드가 아니라 코어 쪽을 재현해야 의미가 있다.
		 *   - 대상은 오직 `workspace.activeEditor` 에서 나온다
		 *   - 없으면 커맨드가 아예 안 돈다
		 *   - `allowPreview` 가 아니면 읽기 모드에서 물러난다
		 */
		const runEditorCommand = (app, command) => {
			const info = app.workspace.activeEditor;
			if (!info) return { ran: false, why: 'no-target' };
			if (!command.allowPreview && info.getMode() === 'preview') return { ran: false, why: 'preview' };
			return { ran: true, ctx: info, editor: info.editor, file: info.file };
		};

		const openModal = async () => {
			const { app, opened } = makeApp('visible');
			const mounted = await mount(app, [makeEntry('Note A')]);
			clickName(mounted.containerEl);
			await wait();
			const leaf = WorkspaceLeaf.instances[0];
			return { app, opened, mounted, leaf, viewEl: leaf.view.containerEl, modal: Modal.instances[0] };
		};

		const bodyEl = (viewEl) => viewEl.find('view-content');
		/**
		 * 배경 탭의 편집기 자리. 실물은 `MarkdownView` 라 `getMode`·`editor`·`file` 을 갖는다 —
		 * 평범한 객체로 두면 래퍼가 그 자리에서 터져 "되돌아왔는지"를 못 잰다.
		 */
		const backgroundEditor = () => ({ name: '배경 탭', editor: { stub: 'background' }, file: null, getMode: () => 'source' });

		{
			const { app, mounted, leaf, viewEl, modal } = await openModal();

			// 아직 아무 데도 포커스가 없다 — 배경 탭의 편집기가 그대로 대상이다.
			app.workspace.backgroundEditor = backgroundEditor();
			check('열자마자 대상을 가로채지 않는다', runEditorCommand(app, {}).ctx.name === '배경 탭');

			viewEl.dispatch('focusin', { target: bodyEl(viewEl) });
			const hit = runEditorCommand(app, {});
			check('편집기에 포커스가 가면 커맨드가 모달을 대상으로 잡는다', hit.ran && hit.ctx !== null && hit.ctx.name !== '배경 탭');
			check('커맨드가 받는 editor 는 모달 편집기의 것이다', hit.editor === leaf.view.editor);
			check('커맨드가 받는 file 은 모달이 연 파일이다', hit.file === leaf.view.file);

			// 실물 setter 는 MarkdownView 를 조용히 버린다 — 어댑터라서 통과했다는 것이 이 검사의 요지다.
			app.workspace.activeEditor = new MarkdownView();
			check('MarkdownView 였다면 대입이 버려진다', app.workspace.activeEditor === hit.ctx);

			modal.close();
			mounted.view.unload();
		}

		resetStubs();
		{
			const { app, mounted, viewEl, modal } = await openModal();
			app.workspace.backgroundEditor = backgroundEditor();

			viewEl.dispatch('focusin', { target: bodyEl(viewEl) });
			viewEl.dispatch('focusout', { target: bodyEl(viewEl), relatedTarget: null });
			check('포커스가 나가면 배경 탭이 되살아난다', runEditorCommand(app, {}).ctx.name === '배경 탭');

			// 편집기 안에서 안으로 옮기는 중이면 놓지 않는다 — 곧 focusin 이 뒤따른다.
			viewEl.dispatch('focusin', { target: bodyEl(viewEl) });
			viewEl.dispatch('focusout', { target: bodyEl(viewEl), relatedTarget: bodyEl(viewEl) });
			check('편집기 안에서 옮겨 다닐 때는 놓지 않는다', runEditorCommand(app, {}).ctx.name !== '배경 탭');

			modal.close();
			mounted.view.unload();
		}

		resetStubs();
		{
			// **되돌리기를 빠뜨리면 모달을 닫은 뒤 배경 탭의 커맨드가 죽는다.** 그 사고를 여기서 못 박는다.
			const { app, mounted, viewEl, modal } = await openModal();
			app.workspace.backgroundEditor = backgroundEditor();

			viewEl.dispatch('focusin', { target: bodyEl(viewEl) });
			modal.close();
			check('모달을 닫으면 대상을 되돌린다', runEditorCommand(app, {}).ctx.name === '배경 탭');
			check('배경 편집기가 없으면 커맨드가 안 돈다', (app.workspace.backgroundEditor = null) === null && runEditorCommand(app, {}).why === 'no-target');
			mounted.view.unload();
		}

		resetStubs();
		{
			// 코어는 제목·속성 칸에 포커스가 있으면 커맨드를 물린다. 그 판정이 `instanceof MarkdownView`
			// 안에 있어 우리 어댑터는 통과해 버리므로, 같은 자리를 우리가 막는다.
			const { app, mounted, viewEl, modal } = await openModal();
			app.workspace.backgroundEditor = backgroundEditor();

			viewEl.dispatch('focusin', { target: viewEl.find('view-header-title') });
			check('제목을 고치는 중에는 대상을 넘기지 않는다', runEditorCommand(app, {}).ctx.name === '배경 탭');

			viewEl.dispatch('focusin', { target: bodyEl(viewEl) });
			check('본문으로 돌아오면 다시 넘긴다', runEditorCommand(app, {}).ctx.name !== '배경 탭');

			const metadataEl = bodyEl(viewEl).createDiv({ cls: 'metadata-container' }).createEl('input');
			viewEl.dispatch('focusin', { target: metadataEl });
			check('속성 칸을 고치는 중에도 넘기지 않는다', runEditorCommand(app, {}).ctx.name === '배경 탭');

			modal.close();
			mounted.view.unload();
		}

		resetStubs();
		{
			// 읽기 모드 — `allowPreview` 없는 커맨드는 물러나야 한다. 어댑터가 getMode 를 그대로 전한다.
			const { app, mounted, leaf, viewEl, modal } = await openModal();
			leaf.view.mode = 'preview';
			viewEl.dispatch('focusin', { target: bodyEl(viewEl) });

			check('읽기 모드에서는 보통 커맨드가 물러난다', runEditorCommand(app, {}).why === 'preview');
			check('allowPreview 커맨드는 그대로 돈다', runEditorCommand(app, { allowPreview: true }).ran === true);

			leaf.view.mode = 'source';
			check('편집 모드로 돌아오면 다시 돈다', runEditorCommand(app, {}).ran === true);
			modal.close();
			mounted.view.unload();
		}

		resetStubs();
		{
			// 능력 확인 — 대입이 먹지 않는 빌드에서도 모달은 그대로 살아 있어야 한다(그 기능만 꺼진다).
			const { app, mounted, viewEl, modal } = await openModal();
			Object.defineProperty(app.workspace, 'activeEditor', {
				configurable: true,
				get: () => null,
				set: () => {},
			});

			let threw = null;
			try {
				viewEl.dispatch('focusin', { target: bodyEl(viewEl) });
				modal.close();
			} catch (error) {
				threw = error;
			}

			check('대입이 막혀도 예외가 나지 않는다', threw === null, String(threw));
			check('그때도 모달은 정상으로 닫힌다', modal.isOpen === false);
			mounted.view.unload();
		}
	}

	console.log('\n[121] 모달-3 — 닫는 길이 어떤 순서로도 안 무너진다');
	resetStubs();
	{
		/*
		 * 마스터의 "모달에서 다른 기능을 쓰면 죽는다"는 재현 절차가 없어 **원인을 못 박지 못했다.**
		 * 여기서는 죽을 수 있는 자리(닫는 길)를 조합으로 훑어 무너지지 않는 것만 못 박는다.
		 * 원인 자체는 실기동에서 다시 봐야 한다 — 추정으로 적지 않는다.
		 */
		const openModal = async () => {
			const { app, opened } = makeApp('visible');
			const mounted = await mount(app, [makeEntry('Note A')]);
			clickName(mounted.containerEl);
			await wait();
			const leaf = WorkspaceLeaf.instances[WorkspaceLeaf.instances.length - 1];
			return { app, opened, mounted, leaf, viewEl: leaf.view.containerEl, modal: Modal.instances[Modal.instances.length - 1] };
		};
		const closeSafely = (modal) => {
			try {
				modal.close();
				return null;
			} catch (error) {
				return error;
			}
		};

		{
			// 편집기에 포커스가 있는 채로 닫는다 — 커맨드를 쓰다 Esc 로 닫는 흔한 경로다.
			const { app, mounted, viewEl, modal } = await openModal();
			viewEl.dispatch('focusin', { target: viewEl.find('view-content') });
			check('포커스를 쥔 채 닫아도 예외가 없다', closeSafely(modal) === null);
			check('그래도 대상은 되돌아간다', app.workspace.activeEditor === null);
			mounted.view.unload();
		}

		resetStubs();
		{
			// 두 번 닫기 — 코어가 Esc 와 배경 클릭을 겹쳐 보낼 수 있다.
			const { mounted, modal, leaf } = await openModal();
			closeSafely(modal);
			check('두 번 닫아도 예외가 없다', closeSafely(modal) === null);
			check('leaf 를 두 번 떼도 표시가 그대로다', leaf.detached === true);
			mounted.view.unload();
		}

		resetStubs();
		{
			// 여닫기를 되풀이해도 leaf 와 리스너가 쌓이지 않는다.
			const { app } = makeApp('visible');
			const mounted = await mount(app, [makeEntry('Note A')]);
			for (let i = 0; i < 3; i++) {
				clickName(mounted.containerEl);
				await wait();
				const leaf = WorkspaceLeaf.instances[WorkspaceLeaf.instances.length - 1];
				leaf.view.containerEl.dispatch('focusin', { target: leaf.view.containerEl.find('view-content') });
				Modal.instances[Modal.instances.length - 1].close();
			}

			check('연 만큼만 leaf 를 만든다', WorkspaceLeaf.instances.length === 3, String(WorkspaceLeaf.instances.length));
			check('전부 떼어졌다', WorkspaceLeaf.instances.every((leaf) => leaf.detached));
			// 리스너를 안 떼면 뗀 편집기가 계속 커맨드 대상을 가로챈다.
			check('닫은 편집기에는 포커스 리스너가 남지 않는다', WorkspaceLeaf.instances.every((leaf) => leaf.view.containerEl.listeners.length === 0), WorkspaceLeaf.instances.map((l) => l.view.containerEl.listeners.length).join('|'));
			check('마지막까지 대상이 남지 않는다', app.workspace.activeEditor === null);
			mounted.view.unload();
		}

		resetStubs();
		{
			// 승격 버튼으로 닫는 길 — 닫기와 새 탭 열기가 한 번에 일어난다.
			const { app, opened, mounted, leaf, viewEl } = await openModal();
			viewEl.dispatch('focusin', { target: viewEl.find('view-content') });

			let threw = null;
			try {
				leaf.view.actionsEl.children[0].dispatch('click');
				await wait();
			} catch (error) {
				threw = error;
			}

			check('승격 버튼으로 닫아도 예외가 없다', threw === null, String(threw));
			check('그 길에서도 대상이 되돌아간다', app.workspace.activeEditor === null);
			check('새 탭은 정상으로 열린다', opened.tabs.length === 1);
			mounted.view.unload();
		}
	}

	console.log('\n[121-1] 모달 — 남이 쏜 가짜 Esc 로는 닫히지 않는다 (1.2 항목 2·3)');
	resetStubs();
	{
		/*
		 * 마스터 실볼트의 Datepicker 플러그인(0.3.25)은 날짜 위에 커서가 서거나 떠날 때마다 50ms 뒤
		 * `activeDocument` 에 **가짜 Esc keydown** 을 쏜다(그 플러그인 main.js 의 `_Datepicker.close()` — 생성자도 부른다).
		 * 코어 키맵은 window 캡처로 받아 진짜인지 보지 않고 맨 위 스코프에 넘긴다(1.15.1 app.js 오프셋 1129724·1130669).
		 * 모달이 맨 위면 `onEscapeKey` 가 닫는다 — "아무것도 안 했는데 닫힌다" 의 길이다.
		 *
		 * 여기서는 코어 키맵이 하는 일(지금 스코프의 handleKey)을 그대로 부른다. 스텁 Modal 의 Esc 등록이 실물과 같다.
		 */
		const openModal = async () => {
			const { app, opened } = makeApp('visible');
			const mounted = await mount(app, [makeEntry('Note A')]);
			clickName(mounted.containerEl);
			await wait();
			return { app, opened, mounted, leaf: WorkspaceLeaf.instances[0], modal: Modal.instances[0] };
		};
		const escape = (isTrusted, extra) => Object.assign({
			type: 'keydown', key: 'Escape', code: 'Escape', isTrusted,
			ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
			defaultPrevented: false,
			preventDefault() { this.defaultPrevented = true; },
		}, extra || {});
		/** 코어 키맵의 `onKeyEvent` — 지금 스코프의 handleKey 가 false 면 기본 동작과 전파를 막는다. */
		const pressKey = (modal, evt) => modal.scope.handleKey(evt, { modifiers: stub.Scope.getModifiers(evt), key: evt.key, vkey: evt.key });

		{
			const { mounted, leaf, modal } = await openModal();
			check('(전제) 모달이 열렸다', modal !== undefined && modal.isOpen);

			const fake = escape(false);
			pressKey(modal, fake);
			check('가짜 Esc(isTrusted 거짓)로는 닫히지 않는다', modal.isOpen === true);
			check('가짜 Esc 의 기본 동작을 막지 않는다 — 그 Esc 를 기다리는 다른 쪽이 그대로 받는다', fake.defaultPrevented === false);
			check('편집기 leaf 도 그대로 붙어 있다', leaf.detached === false);

			const real = escape(true);
			pressKey(modal, real);
			check('사람이 누른 Esc 로는 닫힌다', modal.isOpen === false);
			check('그때 기본 동작을 막는다(코어와 같다)', real.defaultPrevented === true);
			check('닫으면 leaf 를 뗀다', leaf.detached === true);
			mounted.view.unload();
		}

		resetStubs();
		{
			/*
			 * 진짜 Esc 는 코어 `onEscapeKey` 를 그대로 탄다 — 그 안의 `defaultPrevented` 판정도 같이 산다.
			 * (편집기 안 제안 목록이 떠 있을 때의 Esc 는 이 길이 아니다. 제안 목록이 자기 스코프를 맨 위에 올리고
			 * Esc 에 false 를 돌려줘 키맵이 거기서 멈춘다 — 1.15.1 app.js 오프셋 1599528·1599141.)
			 */
			const { mounted, modal } = await openModal();
			pressKey(modal, escape(true, { defaultPrevented: true }));
			check('기본 동작이 이미 막힌 진짜 Esc 로는 닫히지 않는다(코어 onEscapeKey 판정을 그대로 탄다)', modal.isOpen === true);
			modal.close();
			mounted.view.unload();
		}

		resetStubs();
		{
			// 코어 키맵은 `func(evt, ctx)` 로 부르고 반환값이 false 면 기본 동작과 전파를 막는다 — 둘 다 그대로 잇는다.
			const { mounted, modal } = await openModal();
			const original = Modal.prototype.onEscapeKey;
			const calls = [];
			Modal.prototype.onEscapeKey = function (...args) { calls.push(args); return false; };
			let result;
			try {
				const evt = escape(true);
				const ctx = { modifiers: stub.Scope.getModifiers(evt), key: evt.key, vkey: evt.key };
				result = modal.scope.handleKey(evt, ctx);
				check('코어 onEscapeKey 에 키맵 문맥(둘째 인자)까지 넘긴다', calls.length === 1 && calls[0][1] === ctx, JSON.stringify(calls.map((c) => c.length)));
			} finally {
				Modal.prototype.onEscapeKey = original;
			}
			check('코어가 돌려준 값을 키맵에 그대로 돌려준다', result === false, String(result));
			modal.close();
			mounted.view.unload();
		}
	}

	console.log('\n[122] 모달-1 후속 — 모달 안에서 연 층이 모달 뒤로 숨지 않는다');
	resetStubs();
	{
		/*
		 * 마스터 확인: base 를 모달로 열고 툴바 "속성"을 누르면 그 목록이 모달 밑에 깔렸다.
		 * 코어는 툴바 메뉴·새 항목 팝오버·링크 미리보기·새 항목 안내를 body 직속에 붙이고 `--layer-popover`(30)로
		 * 세운다. 모달 컨테이너는 같은 body 직속에 50 이다(1.15.0 app.css·app.js 실측).
		 *
		 * 화면 승패(맨 위가 누구인가)는 여기서 못 잰다 — 프리뷰 `modalLayers --probe` 가 실물 CSS 로 잰다.
		 * 여기서는 그 승패를 만드는 **두 짝**이 어긋나지 않는지만 못 박는다: 번들이 다는 표식과 CSS 가 잡는 표식.
		 */
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('Note A')]);
		clickName(containerEl);
		await wait();
		const modal = Modal.instances[0];
		const mark = 'bases-plus-note-modal-container';

		// body 직속은 `.modal-container` 다(코어 Modal.open 이 containerEl 을 붙인다). 본체에 달면 형제가 아니다.
		check('표식이 body 직속인 모달 컨테이너에 붙는다', modal.containerEl.hasClass('modal-container') && modal.containerEl.hasClass(mark));
		check('모달 본체에는 붙지 않는다', !modal.modalEl.hasClass(mark));
		modal.close();
		view.unload();

		const css = require('fs')
			.readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8')
			.replace(/\/\*[\s\S]*?\*\//g, '');
		// 표식을 형제 결합자로 쓰는 규칙을 전부 모은다 — 셀렉터 목록과 선언을 짝으로.
		const rules = [];
		css.replace(/([^{}]+)\{([^{}]*)\}/g, (_, selectors, body) => {
			if (selectors.indexOf(mark) !== -1) rules.push({ selectors: selectors.split(',').map((s) => s.trim()), body });
			return '';
		});
		const lifted = rules.filter((r) => /z-index\s*:/.test(r.body));
		const selectors = [].concat(...lifted.map((r) => r.selectors));

		/*
		 * 코어가 30 으로 세우는 층 — 클래스는 설치본 app.js 가 만드는 그대로다(포함 목록으로 센다).
		 *   툴바 메뉴 `menu bases-toolbar-menu`(1.15.0 오프셋 2112504) · 팝오버 `popover hover-popover`(2150989)
		 *   · 새 항목 안내 `tooltip bases-filter-query-message`(2208412)
		 */
		for (const layer of ['.menu.bases-toolbar-menu', '.popover.hover-popover', '.tooltip.bases-filter-query-message']) {
			check(`${layer} 를 우리 모달 뒤 형제로 잡는다`, selectors.indexOf(`.modal-container.${mark} ~ ${layer}`) !== -1, selectors.join(' | '));
		}
		// 넓은 규칙은 다른 모달·탭의 메뉴에 번진다 — 셀렉터마다 우리 표식 뒤의 형제여야 한다.
		check('전부 우리 모달 뒤의 형제로 좁혀져 있다', selectors.length > 0 && selectors.every((s) => s.indexOf(`.modal-container.${mark} ~ `) === 0), selectors.join(' | '));
		/*
		 * **모달과 같은 층이어야 한다.** 한 단 높이면 그 위에 나중에 열린 모달까지 덮는다 — 프리뷰에서
		 * `calc(var(--layer-modal) + 1)` 로 바꿔 보면 나중 모달이 메뉴·팝오버·안내 셋 다에 진다(대조 실측).
		 */
		check('올리는 값은 모달과 같은 층이다', lifted.length === 1 && /z-index\s*:\s*var\(--layer-modal\)\s*;/.test(lifted[0].body), lifted.map((r) => r.body.trim()).join(' / '));
	}
}

// ── 1.1 묶음 5 — 드래그와 그룹 ──────────────────────────────────────────────────────────
/** 그룹 둘(진행중 A·B / 완료 C)짜리 표. 묶음 5 의 드래그·그룹 이동이 전부 이 모양 위에서 돈다. */
async function mountGroups5(stored, types) {
	const props = ['file.name', 'note.status'];
	const a = makeEntry('A', { 'note.status': textValue('진행중') });
	const b = makeEntry('B', { 'note.status': textValue('진행중') });
	const c = makeEntry('C', { 'note.status': textValue('완료') });
	const { app, frontmatter, opened } = makeApp('visible', null, types || { status: 'text' });
	const mounted = await mount(app, [a, b, c], { stored: Object.assign({}, stored) }, null, props);

	mounted.view.config.groupBy = { property: 'note.status', direction: 'ASC' };
	mounted.view.data = {
		data: [a, b, c],
		properties: props,
		groupedData: [
			{ key: textValue('진행중'), hasKey: () => true, entries: [a, b] },
			{ key: textValue('완료'), hasKey: () => true, entries: [c] },
		],
	};
	mounted.view.onDataUpdated();

	return Object.assign(mounted, { app, frontmatter, opened, entries: [a, b, c] });
}

/**
 * 행 컨테이너의 **화면 순서대로** 세로 좌표를 심는다 — 헤딩·행·그룹 푸터가 섞여 있어 종류별로 심으면
 * 실제 배치와 어긋난다. 드롭 표시자는 늘 첫 자식이라 뺀다.
 */
function layoutRowsArea(containerEl, height) {
	const els = containerEl
		.find('bases-plus-rows')
		.children.filter((el) => !isHidden(el) && !el.hasClass('bases-plus-drop-indicator'));

	els.forEach((el, i) => {
		el.offsetTop = i * (height || 30);
		el.offsetHeight = height || 30;
	});

	return els;
}

async function bundle5Tests() {
	console.log('\n[160] 표-9 그룹 놓기 — 다시 그려도 드래그가 살아 있다 (마스터 액션 4)');
	resetStubs();
	{
		/*
		 * 원인 — 손잡이가 포인터 캡처를 쥐면, 갱신이 그 요소를 부모에 다시 붙이는 순간 실물 DOM 이
		 * 캡처를 암묵 해제한다(스텁도 `appendChild` 에서 같은 일을 한다). 그 뒤 이동·놓기가 손잡이로
		 * 오지 않아 `end()` 가 안 돌고, 제스처가 남아 **Esc 전에는 다시 못 끈다**.
		 * 컨트롤러는 볼트·설정이 바뀔 때마다 `onDataUpdated()` 를 부르므로 간헐적으로 났다.
		 */
		const { view, containerEl, config } = await mountGroups5({ groupOrderEnabled: true });
		const dragRoot = dragRootOf(containerEl);
		layoutRowsArea(containerEl, 30);

		const headings = headingEls(containerEl);
		handleOf(headings[0]).dispatch('pointerdown', { pointerId: 21, button: 0 });
		check('루트가 캡처를 쥔다', dragRoot.captured === 21, String(dragRoot.captured));

		// 끄는 도중에 갱신이 온다 — 여기서 캡처가 풀리면 그 뒤 놓기가 통째로 사라진다.
		view.onDataUpdated();
		check('다시 그려도 캡처가 살아 있다', dragRoot.captured === 21, String(dragRoot.captured));
		check('다시 그려도 잡힌 표식이 남는다', headingEls(containerEl)[0].hasClass('is-being-dragged'));

		layoutRowsArea(containerEl, 30);
		dragRoot.dispatch('pointermove', { pointerId: 21, clientY: 200 });
		dragRoot.dispatch('pointerup', { pointerId: 21 });
		check('다시 그린 뒤에 놓아도 저장된다', JSON.stringify(config.stored.groupOrder) === '["완료","진행중"]', JSON.stringify(config.stored.groupOrder));
		check('놓으면 캡처를 푼다', dragRoot.captured === null, String(dragRoot.captured));

		// 두 번째 증상 — 실패한 제스처가 남으면 Esc 를 누르기 전에는 다시 끌 수 없다.
		layoutRowsArea(containerEl, 30);
		const again = handleOf(headingEls(containerEl)[0]);
		again.dispatch('pointerdown', { pointerId: 22, button: 0 });
		check('Esc 없이 곧바로 다시 끌 수 있다', again.hasClass('is-active'));
		dragRoot.dispatch('pointercancel', { pointerId: 22 });
		view.unload();
	}

	resetStubs();
	{
		// 표시자 자리 — "마지막 그룹 뒤"는 그 그룹의 **마지막 행 아래**다. 헤딩만 재면 행들 위에 선다
		// (마스터 액션 4 의 "표 맨 아래로 갔는데 이동선이 안 그려진다").
		const { view, containerEl } = await mountGroups5({ groupOrderEnabled: true });
		const dragRoot = dragRootOf(containerEl);
		const els = layoutRowsArea(containerEl, 30);
		const indicator = containerEl.find('bases-plus-drop-indicator');

		// 화면 순서: 헤딩(진행중) 0 · A 30 · B 60 · 헤딩(완료) 90 · C 120 → 표의 끝은 150 이다.
		check('화면 순서대로 좌표가 심겼다', els.length === 5, String(els.length));

		handleOf(headingEls(containerEl)[0]).dispatch('pointerdown', { pointerId: 23, button: 0 });
		dragRoot.dispatch('pointermove', { pointerId: 23, clientY: 200 });
		check('마지막 그룹 뒤 표시자는 마지막 행 아래에 선다', indicator.style.top === '150px', indicator.style.top);

		/*
		 * 가운데 판정도 그룹 **전체 높이** 기준이다. 첫 그룹은 0~90 이라 20px 은 아직 위쪽 절반이고
		 * 표시자가 맨 위(0)에 선다 — 헤딩만 재면 그 그룹이 0~30 짜리로 보여 20px 이 이미 아래쪽 절반이 되고
		 * 표시자가 90 으로 튄다(돌연변이로 확인한 차이).
		 */
		dragRoot.dispatch('pointermove', { pointerId: 23, clientY: 20 });
		check('그룹 가운데는 그 그룹 전체의 가운데다', indicator.style.top === '0px', indicator.style.top);
		dragRoot.dispatch('pointercancel', { pointerId: 23 });
		view.unload();
	}

	console.log('\n[161] 표-3·표-8 값 차례 — 알약을 끌어 바꾼다 (같은 모듈을 가로로)');
	resetStubs();
	{
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['가', '나', '다']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];
		const chips = cell.find('bases-plus-chips');
		const indicator = chips.find('bases-plus-chip-drop');
		const pills = () => cell.findAll('multi-select-pill');
		// 알약을 가로로 세운다 — 0~50 · 60~110 · 120~170(사이 간격 10).
		const layoutPills = () =>
			pills().forEach((el, i) => {
				el.offsetLeft = i * 60;
				el.offsetWidth = 50;
			});

		layoutPills();
		check('알약이 셋이다', pills().length === 3, String(pills().length));
		check('알약 사이 표시자가 있다', indicator !== null);

		// 리스너는 알약 칸에 걸려 있다(알약은 다시 그릴 때마다 새 요소다) — 스텁에는 버블링이 없어
		// 실물처럼 **칸에 보내고 target 으로 알약을 준다**.
		const dragRoot = dragRootOf(containerEl);
		chips.dispatch('pointerdown', { pointerId: 31, button: 0, buttons: 1, clientX: 25, clientY: 10, target: pills()[0] });
		// 누르기만 해서는 시작하지 않는다(표-4) — 누르는 순간 캡처를 쥐면 실물은 dblclick 을 루트로 보낸다.
		check('누르기만 해서는 끌기가 아니다', !pills()[0].hasClass('is-being-dragged') && dragRoot.captured === null, String(dragRoot.captured));
		// 실물의 이동 이벤트는 `button` 이 -1 이다(버튼 상태가 안 바뀐 이동 — 크로미움 실측). 스텁 기본값 0 을 덮는다.
		chips.dispatch('pointermove', { pointerId: 31, button: -1, buttons: 1, clientX: 27, clientY: 10 });
		check('문턱(3px) 안의 흔들림은 끌기가 아니다', dragRoot.captured === null, String(dragRoot.captured));
		chips.dispatch('pointermove', { pointerId: 31, button: -1, buttons: 1, clientX: 30, clientY: 10 });
		check('알약을 끌면 끌기가 시작된다', pills()[0].hasClass('is-being-dragged'));
		// 캡처는 **루트**가 쥔다 — 알약 칸이 쥐면 행이 다시 붙는 순간 그 서브트리째 캡처가 풀린다(표-9).
		check('루트가 캡처를 쥔다', dragRoot.captured === 31, String(dragRoot.captured));

		dragRoot.dispatch('pointermove', { pointerId: 31, button: -1, buttons: 1, clientX: 200, clientY: 10 });
		// 맨 뒤 경계는 마지막 알약의 오른쪽 끝이다 — 세로 표시자라 자리는 left 로 잡힌다.
		check('표시자가 맨 뒤 경계에 선다', indicator.style.left === '170px', JSON.stringify(indicator.style));

		dragRoot.dispatch('pointerup', { pointerId: 31 });
		await wait();
		check('끌어 놓은 차례로 저장된다', (frontmatter['notes/Note A.md'].tags || []).join('|') === '나|다|가', JSON.stringify(frontmatter['notes/Note A.md']));
		check('화면 알약도 그 차례다', pills().map((el) => el.find('multi-select-pill-content').text).join('|') === '나|다|가');
		check('놓으면 캡처를 푼다', dragRoot.captured === null, String(dragRoot.captured));
		view.unload();
	}

	resetStubs();
	{
		// 지우기 x 와 입력칸은 끌기가 아니다 — 표-7 의 한 번 클릭과 상시 입력이 그대로 살아 있어야 한다.
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['가', '나']) });
		const { app } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];
		const chips = cell.find('bases-plus-chips');
		const input = cell.find('bases-plus-chip-input');
		const removeEl = cell.findAll('multi-select-pill-remove-button')[0];

		const dragRoot = dragRootOf(containerEl);
		// 끌어도(문턱을 넘겨도) 시작하지 않아야 한다 — 누름 자체를 잡지 않는다.
		chips.dispatch('pointerdown', { pointerId: 32, button: 0, buttons: 1, clientX: 0, clientY: 10, target: removeEl });
		chips.dispatch('pointermove', { pointerId: 32, button: -1, buttons: 1, clientX: 40, clientY: 10 });
		check('x 위에서는 끌기가 시작되지 않는다', dragRoot.captured === null, String(dragRoot.captured));

		chips.dispatch('pointerdown', { pointerId: 33, button: 0, buttons: 1, clientX: 0, clientY: 10, target: input });
		chips.dispatch('pointermove', { pointerId: 33, button: -1, buttons: 1, clientX: 40, clientY: 10 });
		check('입력칸 위에서도 시작되지 않는다', dragRoot.captured === null, String(dragRoot.captured));
		view.unload();
	}

	resetStubs();
	{
		// 끄는 도중에 갱신이 와도 그 칸은 다시 그리지 않는다 — 알약이 새 요소가 되면 캡처가 풀린다.
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['가', '나', '다']) });
		const { app } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];
		const chips = cell.find('bases-plus-chips');
		const firstPill = cell.findAll('multi-select-pill')[0];

		const dragRoot = dragRootOf(containerEl);
		chips.dispatch('pointerdown', { pointerId: 34, button: 0, buttons: 1, clientX: 0, clientY: 10, target: firstPill });
		chips.dispatch('pointermove', { pointerId: 34, button: -1, buttons: 1, clientX: 10, clientY: 10 });
		view.data = { data: [entry], properties: props };
		view.onDataUpdated();
		check('끄는 중에는 알약이 새로 그려지지 않는다', cell.findAll('multi-select-pill')[0] === firstPill);
		// 행이 다시 붙어도 캡처는 루트에 있어 살아 있다 — 알약 칸이 쥐었다면 여기서 풀렸다.
		check('그래서 캡처도 살아 있다', dragRoot.captured === 34, String(dragRoot.captured));

		dragRoot.dispatch('pointercancel', { pointerId: 34 });
		view.data = { data: [entry], properties: props };
		view.onDataUpdated();
		check('끝나면 다시 그려진다', cell.findAll('multi-select-pill')[0] !== firstPill);
		view.unload();
	}

	console.log('\n[162] 표-2 목록 값 제안 — 이 base 가 쓴 값을 보며 고른다 (공개 경로)');
	resetStubs();
	{
		/*
		 * 태그 칸이라 후보는 볼트 태그다(1.2 요구 8 · 재검토 R1 — [162c]). 이 구획의 볼트에는 이 base 의 두 노트만 있다.
		 * 목록 칸의 "이 base 안 값 + 볼트 값" 은 [162b].
		 * 팝업은 공개 `AbstractInputSuggest` 라 코어 제안과 같은 모습·같은 키보드 조작이다.
		 */
		const props = ['file.name', 'note.tags'];
		const a = makeEntry('A', { 'note.tags': listValue(['기획', '검수']) });
		const b = makeEntry('B', { 'note.tags': listValue(['배포']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		seedFrontmatter(app, frontmatter, a, { tags: ['기획', '검수'] });
		seedFrontmatter(app, frontmatter, b, { tags: ['배포'] });
		putInVault(app, a, b);
		const { view, containerEl } = await mount(app, [a, b], null, null, props);
		const suggest = stub.AbstractInputSuggest.instances[0];

		check('입력칸에 제안이 붙는다', suggest !== undefined);
		check('그 입력칸이 알약 칸의 것이다', suggest.textInputEl.hasClass('bases-plus-chip-input'));
		// 첫 행(A)의 칸이라 그 행에 이미 붙은 값(기획·검수)은 빠지고 다른 행이 쓴 값만 남는다.
		check('빈 질의는 아직 안 붙은 값을 준다', suggest.getSuggestions('').join('|') === '배포', suggest.getSuggestions('').join('|'));
		check('질의로 걸러 준다', suggest.getSuggestions('배').join('|') === '배포', suggest.getSuggestions('배').join('|'));
		check('없는 값은 안 준다', suggest.getSuggestions('없는값').length === 0);
		check('이미 붙은 값은 후보가 아니다', suggest.getSuggestions('기획').length === 0, suggest.getSuggestions('기획').join('|'));

		// 둘째 행의 칸에서는 반대로 기획·검수가 후보다 — 후보는 칸마다 그 행의 값을 뺀 나머지다.
		const second = stub.AbstractInputSuggest.instances[1];
		// 차례는 코어 후보와 같은 정렬이다(`vaultValues.ts` `compareValues`).
		check('칸마다 후보가 다르다', second.getSuggestions('').join('|') === '검수|기획', second.getSuggestions('').join('|'));

		// 고르면 그 자리에서 알약이 되고 바로 저장된다.
		suggest.selectSuggestion('배포', {});
		await wait();
		check('고른 값이 알약으로 들어간다', pillTexts(cellEls(rowEl(containerEl))[1]).join('|') === '기획|검수|배포', pillTexts(cellEls(rowEl(containerEl))[1]).join('|'));
		check('고르면 바로 저장된다', (frontmatter['notes/A.md'].tags || []).join('|') === '기획|검수|배포', JSON.stringify(frontmatter['notes/A.md']));
		check('입력칸은 비워 둔다', suggest.textInputEl.value === '', JSON.stringify(suggest.textInputEl.value));

		const renderedEl = new FakeEl('div');
		suggest.renderSuggestion('배포', renderedEl);
		check('제안 줄에 값만 그린다', renderedEl.text === '배포', renderedEl.text);
		view.unload();
	}

	console.log('\n[162b] 1.2 요구 8 — 목록 칸 값 후보를 볼트 노트들이 쓴 값까지 넓힌다 (공개 경로)');
	resetStubs();
	{
		/*
		 * 공개 `vault.getMarkdownFiles()` + `metadataCache.getFileCache().frontmatter` 로 훑는다 — 비공개 지점이 늘지 않는다.
		 * 목록(multitext) 칸 — 거르기와 차례는 코어 목록 위젯의 후보(`getFrontmatterPropertyValuesForKey`, 1.15.0 app.js
		 * 오프셋 1594043)와 같다. 태그 칸은 제안기가 달라 [162c] 가 본다.
		 * 글자 칠 때마다 볼트를 훑지 않는다 — 한 번 훑어 두고 메타데이터 캐시 이벤트가 오면 버린다.
		 */
		const props = ['file.name', 'note.phase'];
		const a = makeEntry('A', { 'note.phase': listValue(['기획']) });
		const b = makeEntry('B', { 'note.phase': listValue(['배포']) });
		const { app, frontmatter } = makeApp('visible', null, { phase: 'multitext' });
		seedFrontmatter(app, frontmatter, a, { phase: ['기획'] });
		seedFrontmatter(app, frontmatter, b, { phase: ['배포'] });
		const note = (name, front, extension) => {
			const file = makeFile(name);
			if (extension) {
				file.extension = extension;
				file.path = 'notes/' + name + '.' + extension;
			}
			app.vault.files[file.path] = file;
			if (front) app.metadataCache.caches[file.path] = { frontmatter: front };
			return file;
		};
		// base 의 두 노트도 볼트에 있다 — 실물에서 base 결과는 볼트 노트의 일부다.
		app.vault.files[a.file.path] = a.file;
		app.vault.files[b.file.path] = b.file;
		note('밖1', { phase: ['외부', '기획', 'v10', 'v2'] });
		note('밖2', { Phase: ['대문자키'] });
		note('밖3', { phase: '글자하나' });
		note('밖4', { phase: [2024, true, '   ', '두 줄\n값', 'x '.repeat(60)] });
		note('밖5', { status: ['다른속성'] });
		note('밖6', null);
		note('그림판', { phase: ['캔버스값'] }, 'canvas');
		// 코어와 다른 점(주석·디자인 기준에 적음) — 글자 아닌 항목이 섞인 목록에서 코어는 노트 값을 통째로 버리고(`Eo`) 우리는 건진다.
		note('밖8', { phase: ['섞인목록', 3, null] });
		let scans = 0;
		const getMarkdownFiles = app.vault.getMarkdownFiles.bind(app.vault);
		app.vault.getMarkdownFiles = () => { scans++; return getMarkdownFiles(); };

		const { view } = await mount(app, [a, b], null, null, props);
		const registeredBefore = view._registered.length;
		check('후보를 열기 전에는 볼트를 훑지 않는다', scans === 0, String(scans));

		const suggest = stub.AbstractInputSuggest.instances[0];
		const offered = suggest.getSuggestions('');
		check('다른 노트가 쓴 값이 후보로 나온다', offered.indexOf('외부') !== -1, offered.join('|'));
		check('이 base 안 값도 그대로 나온다', offered.indexOf('배포') !== -1, offered.join('|'));
		check('그 칸에 이미 붙은 값은 여전히 빠진다', offered.indexOf('기획') === -1, offered.join('|'));
		check('같은 값은 한 번만 나온다', offered.filter((value) => value === '배포').length === 1, offered.join('|'));
		check('글자 하나로 적힌 값도 후보다', offered.indexOf('글자하나') !== -1, offered.join('|'));
		check('대소문자만 다른 속성 이름도 본다 (알약이 원문을 읽는 규칙과 같다)', offered.indexOf('대문자키') !== -1, offered.join('|'));
		check(
			'코어처럼 숫자·참거짓·빈 글자·두 줄 글자·긴 문장은 후보가 아니다',
			['2024', 'true', '   ', '두 줄\n값'].every((value) => offered.indexOf(value) === -1) && offered.every((value) => value.length <= 100),
			JSON.stringify(offered)
		);
		check('다른 속성의 값은 섞이지 않는다', offered.indexOf('다른속성') === -1);
		check('(코어와 다른 점) 섞인 목록에서도 글자 항목은 건진다', offered.indexOf('섞인목록') !== -1, offered.join('|'));
		check('마크다운 노트가 아닌 파일은 훑지 않는다', offered.indexOf('캔버스값') === -1);
		check(
			'차례가 코어 후보와 같다 — 숫자는 수로 읽는다 (v2 가 v10 앞)',
			offered.indexOf('v2') !== -1 && offered.indexOf('v2') < offered.indexOf('v10'),
			offered.join('|')
		);
		check('한 번 훑었다', scans === 1, String(scans));

		suggest.getSuggestions('외');
		suggest.getSuggestions('외부');
		stub.AbstractInputSuggest.instances[1].getSuggestions('');
		check('글자를 더 쳐도, 다른 칸이 열어도 다시 훑지 않는다', scans === 1, String(scans));
		check('메타데이터 캐시 구독 셋을 이 뷰 수명에 묶는다 (뷰가 닫히면 풀린다)', view._registered.length === registeredBefore + 3, String(view._registered.length - registeredBefore));

		note('밖7', { phase: ['새값'] });
		app.metadataCache.trigger('changed', app.vault.files['notes/밖7.md']);
		check('노트가 바뀐다는 알림에는 버리기만 한다 (훑지 않는다)', scans === 1, String(scans));
		check('다음에 후보를 열면 새 값이 보인다', suggest.getSuggestions('').indexOf('새값') !== -1 && scans === 2, String(scans));

		delete app.vault.files['notes/밖7.md'];
		app.metadataCache.trigger('deleted', null);
		check('노트가 지워지면 그 값이 빠진다', suggest.getSuggestions('').indexOf('새값') === -1 && scans === 3, String(scans));
		view.unload();
	}

	resetStubs();
	{
		// 타임라인 왼쪽 판도 같은 칸이다(팀 결정 10 — 표 칸에만 넓힌다. 칸반·달력 값 메뉴는 그대로).
		const entry = tlEntry('Note A', '2026-08-10', '2026-08-12');
		entry.getValue = ((get) => (prop) => (prop === 'note.phase' ? listValue(['기획']) : get(prop)))(entry.getValue);
		const mounted = await mountTimeline([entry], {}, { types: Object.assign({}, TL_TYPES, { phase: 'multitext' }), properties: ['file.name', 'note.phase'] });
		mounted.app.vault.files['notes/밖.md'] = makeFile('밖');
		mounted.app.metadataCache.caches['notes/밖.md'] = { frontmatter: { phase: ['외부'] } };
		const suggest = stub.AbstractInputSuggest.instances[0];
		const offered = suggest ? suggest.getSuggestions('') : [];
		check('타임라인 왼쪽 판의 목록 칸도 볼트 값을 후보로 낸다', offered.indexOf('외부') !== -1, offered.join('|'));
		mounted.view.unload();
	}

	console.log('\n[162c] 1.2 보정 — 태그 칸 후보는 코어 태그 위젯처럼 볼트 태그(본문 인라인·상위 태그)다');
	resetStubs();
	{
		/*
		 * 코어 표의 태그 칸은 목록 칸과 제안기가 다르다 — 태그 위젯 `ZH` → `RH` → `metadataCache.getTags()`(1.15.0 app.js
		 * 오프셋 1695834·1643831). 우리는 노트마다 공개 `getAllTags` 로 모아 같은 규칙(끝 `/` 떼기, 태그 꼴·숫자뿐 거르기,
		 * 상위 태그, 대소문자 합치기)을 건다. 비공개 지점은 늘지 않는다(위젯 판정은 열 아이콘이 쓰던 그 자리).
		 */
		const props = ['file.name', 'note.tags'];
		const a = makeEntry('A', { 'note.tags': listValue(['기획']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		seedFrontmatter(app, frontmatter, a, { tags: ['기획'] });
		app.vault.files[a.file.path] = a.file;
		const note = (name, cache) => {
			const file = makeFile(name);
			app.vault.files[file.path] = file;
			app.metadataCache.caches[file.path] = cache;
		};
		note('본문만', { tags: [{ tag: '#본문태그' }, { tag: '#프로젝트/설계' }] });
		note('앞뒤', { frontmatter: { tags: ['#샵붙은', '공백 든 값', '끝슬래시/', '2024', 'a.b'] }, tags: [{ tag: '#123' }] });
		// 적게 쓴 꼴을 먼저 둔다 — 처음 본 꼴이 많이 쓴 꼴이면 "많이 쓴 꼴 고르기" 가 잠기지 않는다(재검토 R2).
		note('대소2', { tags: [{ tag: '#alpha' }] });
		note('대소1', { tags: [{ tag: '#Alpha' }, { tag: '#Alpha' }] });
		note('글자', { frontmatter: { Tags: '하나뿐' } });
		let scans = 0;
		const getMarkdownFiles = app.vault.getMarkdownFiles.bind(app.vault);
		app.vault.getMarkdownFiles = () => { scans++; return getMarkdownFiles(); };

		const { view } = await mount(app, [a], null, null, props);
		const suggest = stub.AbstractInputSuggest.instances[0];
		const offered = suggest.getSuggestions('');

		check('본문에만 쓴 인라인 태그가 후보로 나온다', offered.indexOf('본문태그') !== -1, offered.join('|'));
		check('상위 태그도 나온다 (#프로젝트/설계 → 프로젝트)', offered.indexOf('프로젝트') !== -1 && offered.indexOf('프로젝트/설계') !== -1, offered.join('|'));
		check('`#` 을 뗀 이름이다', offered.indexOf('샵붙은') !== -1 && offered.every((value) => value.charAt(0) !== '#'), offered.join('|'));
		check('끝의 `/` 는 뗀다', offered.indexOf('끝슬래시') !== -1, offered.join('|'));
		check('끝에 `/` 가 붙은 꼴은 후보에 없다', offered.indexOf('끝슬래시/') === -1, offered.join('|'));
		check('태그 꼴이 아닌 값(`a.b`)은 후보에 없다', offered.indexOf('a.b') === -1, offered.join('|'));
		check('공백이 든 값과 숫자뿐인 태그는 태그가 아니다', ['공백 든 값', '2024', '123'].every((value) => offered.indexOf(value) === -1), offered.join('|'));
		check('대소문자만 다른 태그는 하나로 — 많이 쓴 꼴', offered.filter((value) => value.toLowerCase() === 'alpha').join('|') === 'Alpha', offered.join('|'));
		check('글자 하나로 적힌 tags 도 (대소문자 키 포함)', offered.indexOf('하나뿐') !== -1, offered.join('|'));
		check('그 칸에 이미 붙은 태그는 빠진다', offered.indexOf('기획') === -1, offered.join('|'));
		check('태그 칸도 한 번만 훑는다', scans === 1, String(scans));
		suggest.getSuggestions('본');
		check('글자를 더 쳐도 다시 훑지 않는다', scans === 1, String(scans));

		note('새노트', { tags: [{ tag: '#새태그' }] });
		app.metadataCache.trigger('changed', null);
		check('노트가 바뀌면 다음에 열 때 새 태그가 보인다', suggest.getSuggestions('').indexOf('새태그') !== -1 && scans === 2, String(scans));
		view.unload();
	}

	resetStubs();
	{
		/*
		 * 재검토 R1 — 태그 칸은 볼트 태그**만**이다. 이 base 노트의 원문(`Foo`, `#bar`, `a.b`)을 따로 섞으면 태그 규칙을
		 * 안 거친 값이 끼어 코어에 없는 후보가 뜬다. base 노트도 볼트 노트라 그 태그는 이미 볼트 태그에 들어 있다.
		 * 코어 태그 위젯이라면 `bar`, `foo` 둘이다 — `Foo` 1번·`foo` 3번이라 많이 쓴 꼴, `a.b` 는 태그 꼴이 아니다.
		 */
		const props = ['file.name', 'note.tags'];
		const a = makeEntry('A', { 'note.tags': listValue(['Foo', '#bar', 'a.b']) });
		const b = makeEntry('B', { 'note.tags': listValue([]) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		seedFrontmatter(app, frontmatter, a, { tags: ['Foo', '#bar', 'a.b'] });
		seedFrontmatter(app, frontmatter, b, { tags: [] });
		putInVault(app, a, b);
		for (const name of ['본문1', '본문2', '본문3']) {
			const file = makeFile(name);
			app.vault.files[file.path] = file;
			app.metadataCache.caches[file.path] = { tags: [{ tag: '#foo' }] };
		}
		const { view } = await mount(app, [a, b], null, null, props);
		const offered = stub.AbstractInputSuggest.instances[1].getSuggestions('');
		check('태그 칸 후보는 볼트 태그뿐이다 — 이 base 노트의 원문을 따로 섞지 않는다', offered.join('|') === 'bar|foo', offered.join('|'));
		view.unload();
	}

	console.log('\n[162d] 1.2 2차 확인 — 값을 고르거나 쳐서 붙인 뒤 알약 칸을 브라우저가 밀지 않는다, 칸을 떠나면 처음 모습');
	resetStubs();
	{
		/*
		 * 원문 "상태를 선택시 알약이 잘 안보인다 … 스크롤 하면 알약이 이동되어 올바로 보인다". 그냥 `focus()` 는 브라우저가 입력칸을
		 * 보이게 하려고 칸을 가로로 민다 — 크로미움 실측 80px 칸 scrollLeft 0 → 25(알약 앞 25px 가 칸 밖). 하네스에는 레이아웃이 없어
		 * 밀기를 흉내 내지 못하므로 ① 포커스에 `preventScroll` 을 줬는지 ② 브라우저가 민 자리(심은 25)를 우리가 되돌렸는지로 본다.
		 * 실제 픽셀은 실브라우저 `timeline-chip-pick` 이 잰다.
		 */
		const props = ['file.name', 'note.tags'];
		const a = makeEntry('A', { 'note.tags': listValue(['기획']) });
		const b = makeEntry('B', { 'note.tags': listValue(['배포']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		seedFrontmatter(app, frontmatter, a, { tags: ['기획'] });
		seedFrontmatter(app, frontmatter, b, { tags: ['배포'] });
		putInVault(app, a, b);
		const { view, containerEl } = await mount(app, [a, b], null, null, props);
		const cell = () => cellEls(rowEl(containerEl))[1];
		const chips = () => cell().find('bases-plus-chips');
		const input = () => cell().find('bases-plus-chip-input');

		// 고르기(제안) — 브라우저가 칸을 민 상태를 심고 고른다.
		input().focus();
		chips().scrollLeft = 25;
		stub.AbstractInputSuggest.instances[0].selectSuggestion('배포', {});
		await wait();
		check('(전제) 고른 값이 알약으로 붙었다', pillTexts(cell()).join('|') === '기획|배포', pillTexts(cell()).join('|'));
		check('고른 뒤 입력칸으로 돌아가는 포커스는 칸을 밀지 않는다(preventScroll)', !!input().focusOptions && input().focusOptions.preventScroll === true, JSON.stringify(input().focusOptions));
		check('고른 뒤 알약 칸이 알약 첫머리에 선다(브라우저가 민 25 를 되돌린다)', chips().scrollLeft === 0, String(chips().scrollLeft));
		check('포커스는 입력칸에 남는다(이어서 칠 수 있다)', global.document.activeElement === input());

		// Enter 로 붙이기도 같은 길이다.
		chips().scrollLeft = 25;
		input().value = '검수';
		input().dispatch('keydown', { key: 'Enter' });
		await wait();
		check('Enter 로 붙인 뒤에도 칸을 밀지 않는다', input().focusOptions && input().focusOptions.preventScroll === true && chips().scrollLeft === 0, `${JSON.stringify(input().focusOptions)} / ${chips().scrollLeft}`);

		/*
		 * 칸을 떠나면 쉬는 모습 — 치느라 민 자리가 남지 않는다. 판정은 칸 단위 focusout 이다(실물은 blur 뒤에 focusout 이 거품으로 올라온다 —
		 * 스텁 blur 는 focusout 을 안 내 같은 차례로 쏜다).
		 */
		chips().scrollLeft = 30;
		input().blur();
		input().bubble('focusout', { relatedTarget: null });
		await wait();
		check('칸을 떠나면 알약 칸이 처음 모습(scrollLeft 0)으로 돌아온다', chips().scrollLeft === 0, String(chips().scrollLeft));
		const left = chips();
		view.onDataUpdated();
		check('(그대로) 떠난 칸은 편집 막기가 풀려 다시 그려진다', chips() !== left);

		/*
		 * 교차 검토 지적 1 — x 를 누르면 mousedown 기본 동작이 포커스를 알약(tabindex 0)으로 옮긴다. 그것은 칸을 떠난 것이 아니다 —
		 * 그때 되돌리면 x 가 누름과 뗌 사이에 커서 밑에서 빠져 click 이 x 에 안 갔다. focusout 은 옮겨 갈 곳(relatedTarget)을 싣는다.
		 */
		input().focus();
		chips().scrollLeft = 51;
		const pill = cell().findAll('multi-select-pill')[0];
		input().dispatch('blur', { relatedTarget: pill });
		input().bubble('focusout', { relatedTarget: pill });
		check('포커스가 같은 칸 안(알약)으로 옮겨 가면 칸 스크롤을 되돌리지 않는다', chips().scrollLeft === 51, String(chips().scrollLeft));
		// 재검토 지적 2 — 알약에서 칸 밖으로 나가는 것도 떠난 것이다(Shift+Tab 으로 알약에 간 뒤, x 를 누른 채 끌어 뺀 뒤 칸 밖을 누름).
		pill.bubble('focusout', { relatedTarget: null });
		check('알약에서 칸 밖으로 나가도 칸을 떠난 것이다 — 처음 모습(scrollLeft 0)', chips().scrollLeft === 0, String(chips().scrollLeft));
		chips().scrollLeft = 51;
		pill.find('multi-select-pill-remove-button').dispatch('click');
		await wait();
		check('(그대로) 그 x 누름이 알약을 지운다', (frontmatter['notes/A.md'].tags || []).indexOf('기획') === -1, JSON.stringify(frontmatter['notes/A.md']));
		check('x 로 지운 뒤 칸이 쉬면 처음 모습(scrollLeft 0)이다', chips().scrollLeft === 0, String(chips().scrollLeft));
		view.unload();
	}

	console.log('\n[163] 표-4 목록 값 편집 — 알약을 그 자리에서 고친다');
	resetStubs();
	{
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['기획', '검수']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];
		const pills = () => cell.findAll('multi-select-pill');
		const editInput = () => cell.find('bases-plus-pill-input');

		check('알약이 키보드로 닿는다', pills()[0].attrs.tabindex === '0' && pills()[0].attrs.role === 'button');

		pills()[0].dispatch('dblclick');
		check('더블클릭하면 그 자리에 입력이 뜬다', editInput() !== null);
		check('현재 값이 들어 있다', editInput().value === '기획', JSON.stringify(editInput().value));
		check('고치는 중인 알약이 표시된다', pills()[0].hasClass('is-editing'));

		// 조합 중 Enter 는 한글 확정 키다 — 여기서 끝내면 방금 친 글자를 잃는다.
		editInput().value = '기획서';
		editInput().dispatch('keydown', { key: 'Enter', isComposing: true });
		check('조합 중 Enter 는 확정하지 않는다', editInput() !== null);

		editInput().dispatch('keydown', { key: 'Enter' });
		await wait();
		check('Enter 로 확정한다', pillTexts(cell).join('|') === '기획서|검수', pillTexts(cell).join('|'));
		check('확정하면 바로 저장한다', (frontmatter['notes/Note A.md'].tags || []).join('|') === '기획서|검수', JSON.stringify(frontmatter['notes/Note A.md']));

		// Escape 는 되돌린다 — 저장하지 않는다.
		pills()[1].dispatch('dblclick');
		editInput().value = '버릴 값';
		editInput().dispatch('keydown', { key: 'Escape' });
		await wait();
		check('Escape 는 되돌린다', pillTexts(cell).join('|') === '기획서|검수', pillTexts(cell).join('|'));
		check('Escape 는 저장하지 않는다', (frontmatter['notes/Note A.md'].tags || []).join('|') === '기획서|검수');

		// 키보드만으로도 들어간다(Enter). 그리고 비우면 그 항목이 사라진다.
		// 포커스가 알약 자신에 있을 때의 Enter 다 — 실물 이벤트는 늘 대상을 갖는다(`bubble` 이 target 을 심는다).
		pills()[1].bubble('keydown', { key: 'Enter' });
		check('Enter 로도 편집에 들어간다', editInput() !== null);
		editInput().value = '   ';
		editInput().dispatch('keydown', { key: 'Enter' });
		await wait();
		check('비우면 그 항목을 지운다', pillTexts(cell).join('|') === '기획서', pillTexts(cell).join('|'));
		view.unload();
	}

	resetStubs();
	{
		// 고치는 도중에는 끌기도, 다시 그리기도 하지 않는다 — 둘 다 치던 값을 날린다.
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['가', '나']) });
		const { app } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];
		const chips = cell.find('bases-plus-chips');
		const dragRoot = dragRootOf(containerEl);

		cell.findAll('multi-select-pill')[0].dispatch('dblclick');
		const editEl = cell.find('bases-plus-pill-input');
		editEl.value = '치는 중';

		chips.dispatch('pointerdown', { pointerId: 41, button: 0, buttons: 1, clientX: 0, clientY: 10, target: cell.findAll('multi-select-pill')[1] });
		chips.dispatch('pointermove', { pointerId: 41, button: -1, buttons: 1, clientX: 40, clientY: 10 });
		check('고치는 중에는 끌기가 시작되지 않는다', dragRoot.captured === null, String(dragRoot.captured));

		view.data = { data: [entry], properties: props };
		view.onDataUpdated();
		check('고치는 중에는 다시 그리지 않는다', cell.find('bases-plus-pill-input') === editEl && editEl.value === '치는 중');
		view.unload();
	}

	console.log('\n[164] 표-5 열 이동 — 헤더를 끌어 차례를 바꾼다');
	resetStubs();
	{
		const props = ['file.name', 'note.status', 'note.due'];
		const entry = makeEntry('A', { 'note.status': textValue('진행중'), 'note.due': dateValue('2026-08-10') });
		const { app } = makeApp('visible', null, { status: 'text', due: 'date' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const dragRoot = dragRootOf(containerEl);
		const indicator = containerEl.find('bases-plus-column-drop');
		const heads = () => headerEls(containerEl);
		// 헤더를 가로로 세운다 — 0~100 · 110~210 · 220~320.
		heads().forEach((el, i) => {
			el.offsetLeft = i * 110;
			el.offsetWidth = 100;
		});

		// 비공개 `setOrder` 는 능력 확인으로 부른다 — 런타임에 없으면 아무 일도 일어나지 않아야 한다.
		let saved = null;
		view.config.setOrder = (ids) => {
			saved = ids.slice();
		};

		check('열 표시자가 머리 줄에 있다', indicator !== null);
		check('열 표시자는 표의 드롭 표시자와 구분된다', containerEl.find('bases-plus-drop-indicator') !== indicator);

		heads()[0].dispatch('pointerdown', { pointerId: 51, button: 0, target: heads()[0] });
		check('헤더를 누르면 열 끌기가 시작된다', dragRoot.captured === 51, String(dragRoot.captured));

		dragRoot.dispatch('pointermove', { pointerId: 51, clientX: 400 });
		check('표시자가 맨 뒤 경계에 선다', indicator.style.left === '320px', JSON.stringify(indicator.style));

		dragRoot.dispatch('pointerup', { pointerId: 51 });
		check('열 차례를 setOrder 로 저장한다', JSON.stringify(saved) === '["note.status","note.due","file.name"]', JSON.stringify(saved));
		view.unload();
	}

	resetStubs();
	{
		// 경계 손잡이는 폭 조절 자리다 — 같은 자리에서 두 제스처가 겹치면 폭을 줄이려다 열이 옮겨진다.
		const props = ['file.name', 'note.status'];
		const { app } = makeApp('visible');
		const { view, containerEl, config } = await mount(app, [makeEntry('A')], null, null, props);
		const dragRoot = dragRootOf(containerEl);
		const resizer = resizerEl(containerEl, 0);

		headerEls(containerEl)[0].dispatch('pointerdown', {
			pointerId: 52,
			button: 0,
			target: { closest: (sel) => (sel.indexOf('bases-plus-th-resizer') !== -1 ? {} : null) },
		});
		check('경계에서는 열 끌기가 시작되지 않는다', dragRoot.captured === null, String(dragRoot.captured));

		// 폭 조절은 그대로 살아 있다.
		resizer.dispatch('pointerdown', { pointerId: 53, button: 0, clientX: 100 });
		resizer.dispatch('pointermove', { pointerId: 53, clientX: 160 });
		resizer.dispatch('pointerup', { pointerId: 53 });
		check('폭 조절은 그대로 동작한다', config.stored.columnSize !== undefined, JSON.stringify(config.stored.columnSize));
		view.unload();
	}

	resetStubs();
	{
		// 런타임에 setOrder 가 없으면 그 기능만 조용히 꺼진다 — 예외로 표가 멈추지 않는다.
		const props = ['file.name', 'note.status'];
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('A')], null, null, props);
		const dragRoot = dragRootOf(containerEl);
		const heads = headerEls(containerEl);
		heads.forEach((el, i) => {
			el.offsetLeft = i * 110;
			el.offsetWidth = 100;
		});

		delete view.config.setOrder;
		let threw = null;
		try {
			heads[0].dispatch('pointerdown', { pointerId: 54, button: 0, target: heads[0] });
			dragRoot.dispatch('pointermove', { pointerId: 54, clientX: 400 });
			dragRoot.dispatch('pointerup', { pointerId: 54 });
		} catch (error) {
			threw = error;
		}

		check('setOrder 가 없어도 예외가 없다', threw === null, String(threw));
		check('그때는 화면도 그대로다', headerEls(containerEl).length === 2);
		view.unload();
	}

	console.log('\n[165] 공통-1 항목의 그룹 이동 — 끌어 놓으면 값·자리가 실제로 바뀐다');
	resetStubs();
	{
		// 속성 그룹 — 다른 그룹 헤딩 위에 놓으면 그 속성 값이 바뀐다.
		const { view, containerEl, frontmatter, config } = await mountGroups5({ manualOrderEnabled: true });
		const dragRoot = dragRootOf(containerEl);
		layoutRowsArea(containerEl, 30);

		// 화면 순서: 헤딩(진행중) 0 · A 30 · B 60 · 헤딩(완료) 90 · C 120.
		const rows = visibleRowEls(containerEl);
		handleOf(rows[0]).dispatch('pointerdown', { pointerId: 61, button: 0 });
		dragRoot.dispatch('pointermove', { pointerId: 61, clientY: 100 });
		check('다른 그룹 위에서는 그 헤딩이 대상으로 잡힌다', headingEls(containerEl)[1].hasClass('is-drop-target'));

		dragRoot.dispatch('pointerup', { pointerId: 61 });
		await wait();
		check('그 그룹의 값으로 바뀐다', frontmatter['notes/A.md'].status === '완료', JSON.stringify(frontmatter['notes/A.md']));
		check('옮긴 자리를 안내로 알린다', Notice.messages.join('|').indexOf('완료') !== -1, Notice.messages.join('|'));
		check('확인 창은 없다', Modal.instances.length === 0, String(Modal.instances.length));
		check('그룹 이동은 수동 순서를 건드리지 않는다', config.stored.manualOrder === undefined, JSON.stringify(config.stored.manualOrder));
		check('놓고 나면 대상 표시가 사라진다', headingEls(containerEl).every((el) => !el.hasClass('is-drop-target')));
		view.unload();
	}

	resetStubs();
	{
		// 자기 그룹 안에서는 그냥 순서 바꾸기다 — 값은 안 건드린다.
		const { view, containerEl, frontmatter, config } = await mountGroups5({ manualOrderEnabled: true });
		const dragRoot = dragRootOf(containerEl);
		layoutRowsArea(containerEl, 30);

		const rows = visibleRowEls(containerEl);
		handleOf(rows[0]).dispatch('pointerdown', { pointerId: 62, button: 0 });
		// B(30~60)의 가운데를 넘겨야 자리가 바뀐다. 70 은 아직 B 앞이라 순서가 그대로다.
		dragRoot.dispatch('pointermove', { pointerId: 62, clientY: 85 });
		check('자기 그룹 위에서는 대상이 잡히지 않는다', headingEls(containerEl).every((el) => !el.hasClass('is-drop-target')));

		dragRoot.dispatch('pointerup', { pointerId: 62 });
		await wait();
		check('값은 그대로다', frontmatter['notes/A.md'] === undefined, JSON.stringify(frontmatter));
		check('순서만 저장된다', config.stored.manualOrder !== undefined, JSON.stringify(config.stored.manualOrder));
		view.unload();
	}

	resetStubs();
	{
		// 폴더 그룹 — 파일이 그 폴더로 실제로 옮겨진다. 없는 폴더는 만든다.
		const props = ['file.name'];
		const a = makeEntry('A');
		const b = makeEntry('B');
		const { app, opened } = makeApp('visible');
		const mounted = await mount(app, [a, b], { stored: { manualOrderEnabled: true } }, null, props);

		mounted.view.config.groupBy = { property: 'file.folder', direction: 'ASC' };
		mounted.view.data = {
			data: [a, b],
			properties: props,
			groupedData: [
				{ key: textValue('notes'), hasKey: () => true, entries: [a] },
				{ key: textValue('보관/2026'), hasKey: () => true, entries: [b] },
			],
		};
		mounted.view.onDataUpdated();

		const dragRoot = dragRootOf(mounted.containerEl);
		layoutRowsArea(mounted.containerEl, 30);
		// 화면 순서: 헤딩(notes) 0 · A 30 · 헤딩(보관/2026) 60 · B 90.
		handleOf(visibleRowEls(mounted.containerEl)[0]).dispatch('pointerdown', { pointerId: 63, button: 0 });
		dragRoot.dispatch('pointermove', { pointerId: 63, clientY: 70 });
		dragRoot.dispatch('pointerup', { pointerId: 63 });
		await wait();

		// 실물은 없는 폴더로 옮기면 던진다 — 단마다 만든 뒤 옮겨야 한다(하네스도 그렇게 엄격하다).
		check('없는 폴더를 단마다 만든다', Object.keys(app.vault.folders).join('|') === '보관|보관/2026', Object.keys(app.vault.folders).join('|'));
		check('그 폴더로 파일을 옮긴다', opened.renamed?.path === '보관/2026/A.md', JSON.stringify(opened.renamed?.path));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 수식 그룹에 대상을 못 정했으면 아예 놓을 수 없다.
		const props = ['file.name'];
		const a = makeEntry('A');
		const b = makeEntry('B');
		const { app, frontmatter } = makeApp('visible');
		const mounted = await mount(app, [a, b], { stored: { manualOrderEnabled: true } }, null, props);

		mounted.view.config.groupBy = { property: 'formula.구분', direction: 'ASC' };
		mounted.view.data = {
			data: [a, b],
			properties: props,
			groupedData: [
				{ key: textValue('가'), hasKey: () => true, entries: [a] },
				{ key: textValue('나'), hasKey: () => true, entries: [b] },
			],
		};
		mounted.view.onDataUpdated();

		const dragRoot = dragRootOf(mounted.containerEl);
		layoutRowsArea(mounted.containerEl, 30);
		handleOf(visibleRowEls(mounted.containerEl)[0]).dispatch('pointerdown', { pointerId: 64, button: 0 });
		dragRoot.dispatch('pointermove', { pointerId: 64, clientY: 70 });
		check('넣을 방법이 없으면 대상으로 잡지 않는다', headingEls(mounted.containerEl).every((el) => !el.hasClass('is-drop-target')));

		dragRoot.dispatch('pointerup', { pointerId: 64 });
		await wait();
		check('그때는 아무것도 쓰지 않는다', Object.keys(frontmatter).length === 0, JSON.stringify(frontmatter));

		// 값 속성을 정하면 그 자리로 옮겨진다 — 그룹 `+` 와 같은 옵션이다.
		mounted.view.config.stored.groupValueProperty = 'note.구분';
		mounted.view.onDataUpdated();
		layoutRowsArea(mounted.containerEl, 30);
		handleOf(visibleRowEls(mounted.containerEl)[0]).dispatch('pointerdown', { pointerId: 65, button: 0 });
		dragRoot.dispatch('pointermove', { pointerId: 65, clientY: 70 });
		dragRoot.dispatch('pointerup', { pointerId: 65 });
		await wait();
		check('정한 속성에 그룹 값을 쓴다', frontmatter['notes/A.md']?.구분 === '나', JSON.stringify(frontmatter));
		mounted.view.unload();
	}

	console.log('\n[166] 공통-4 표의 그룹 더하기 — 타임라인의 + 를 그대로 쓴다');
	resetStubs();
	{
		/*
		 * 재구현이 아니라 **이동**이다 — `+` 만들기·상태 갱신·항목 추가가 표(부모)로 올라갔고 타임라인은
		 * 그 요소를 자기 오른쪽 상자로 옮겨 붙이기만 한다. 그래서 타임라인 쪽 검사([110]~)가 그대로 통과한다.
		 */
		const { view, containerEl } = await mountGroups5({});
		const headings = headingEls(containerEl);
		const addOf = (headingEl) => headingEl.find('bases-plus-group-add');

		check('표 헤딩에도 + 가 선다', headings.every((el) => addOf(el) !== null));
		check('코어와 같은 글리프다', addOf(headings[0]).iconName === 'lucide-plus');
		check('키보드로 닿는다', addOf(headings[0]).attrs.role === 'button' && addOf(headings[0]).attrs.tabindex === '0');
		check('쓸 수 있으면 툴팁이 항목 추가다', addOf(headings[0]).tooltip === 'New item', addOf(headings[0]).tooltip);

		addOf(headings[1]).dispatch('click');
		chooseAddKind(0);
		await wait();
		check('누르면 그 그룹 값으로 파일을 만든다', BasesView.created.length === 1, String(BasesView.created.length));
		check('그룹 값이 프론트매터에 심긴다', BasesView.created[0].frontmatter.status === '완료', JSON.stringify(BasesView.created[0].frontmatter));
		view.unload();
	}

	resetStubs();
	{
		// 넣을 방법이 없는 그룹(수식 · 옵션 미지정)에서는 비활성이고 이유를 툴팁이 말한다.
		const props = ['file.name'];
		const a = makeEntry('A');
		const { app } = makeApp('visible');
		const mounted = await mount(app, [a], null, null, props);

		mounted.view.config.groupBy = { property: 'formula.구분', direction: 'ASC' };
		mounted.view.data = {
			data: [a],
			properties: props,
			groupedData: [{ key: textValue('가'), hasKey: () => true, entries: [a] }],
		};
		mounted.view.onDataUpdated();

		const addEl = headingEls(mounted.containerEl)[0].find('bases-plus-group-add');
		check('못 쓰는 + 는 비활성이다', addEl.hasClass('is-disabled') && addEl.attrs['aria-disabled'] === 'true');
		check('키보드 차례에서도 빠진다', addEl.attrs.tabindex === '-1', addEl.attrs.tabindex);
		check('이유를 툴팁으로 말한다', (addEl.tooltip || '').indexOf('group target property') !== -1, addEl.tooltip);

		addEl.dispatch('click');
		check('못 쓰는 + 는 메뉴도 안 띄운다', Menu.instances.length === 0, String(Menu.instances.length));
		await wait();
		check('눌러도 파일이 생기지 않는다', BasesView.created.length === 0, JSON.stringify(BasesView.created));
		mounted.view.unload();
	}

	console.log('\n[167] 공통-6 만들 종류 — 마크다운은 코어 경로, 캔버스만 우리 경로');
	resetStubs();
	{
		/*
		 * 캔버스 초기 내용은 **빈 문자열**이다(실측). 코어도 새 캔버스에 데이터를 안 넘기고
		 * (1.13.7 app.js 오프셋 3338514 `createNewCanvasFile` → `createNewFile(folder, name, "canvas", data)`
		 * 의 data 가 늘 undefined), 캔버스 뷰가 빈 내용을 그대로 받는다(오프셋 3341210 `setViewData`).
		 * `{"nodes":[],"edges":[]}` 로 채우면 코어가 안 만드는 모양을 우리가 짓는 것이다.
		 */
		// 수식으로 묶고 그룹 대상 속성을 폴더로 고른 보드 — 그 묶음 노트(A)가 사는 `보관/가` 가 그 폴더다.
		const props = ['file.name'];
		const a = makeEntry('A');
		a.file.path = '보관/가/A.md';
		const { app, opened } = makeApp('visible');
		const mounted = await mount(app, [a], { stored: { groupValueProperty: 'file.folder' } }, null, props);

		mounted.view.config.groupBy = { property: 'formula.구분', direction: 'ASC' };
		mounted.view.data = {
			data: [a],
			properties: props,
			groupedData: [{ key: textValue('보관/가'), hasKey: () => true, entries: [a] }],
		};
		mounted.view.onDataUpdated();

		const addEl = headingEls(mounted.containerEl)[0].find('bases-plus-group-add');
		addEl.dispatch('click');
		// `+` 가 막혀 메뉴가 안 뜨면 실패로 남긴다 — 예외로 터지면 뒤 검사가 전부 안 돈다.
		const menu = Menu.instances[Menu.instances.length - 1] || { items: [{}, { click: () => {} }] };

		check('종류 메뉴가 둘이다', menu.items.length === 2 && Menu.instances.length > 0, String(Menu.instances.length));
		check('첫째가 마크다운이다', menu.items[0].title === 'New note', menu.items[0].title);
		check('둘째가 캔버스다', menu.items[1].title === 'New canvas', menu.items[1].title);
		check('캔버스 아이콘은 코어 것이다', menu.items[1].icon === 'lucide-layout-dashboard', menu.items[1].icon);

		menu.items[1].click();
		await wait();
		const created = Object.keys(app.vault.files).filter((path) => path.endsWith('.canvas'));
		check('캔버스는 그 묶음 노트가 사는 폴더에 생긴다', created.join('|') === '보관/가/Untitled.canvas', created.join('|'));
		check('그 폴더를 단마다 만든다', Object.keys(app.vault.folders).join('|') === '보관|보관/가', Object.keys(app.vault.folders).join('|'));
		check('초기 내용은 빈 문자열이다 (코어와 같다)', app.vault.contents['보관/가/Untitled.canvas'] === '', JSON.stringify(app.vault.contents['보관/가/Untitled.canvas']));
		check('만든 캔버스를 연다', opened.tabs.length === 1, String(opened.tabs.length));
		check('캔버스는 코어 파일 생성 경로를 타지 않는다', BasesView.created.length === 0, JSON.stringify(BasesView.created));

		// 같은 자리에 또 만들면 이름이 겹치지 않는다 — 코어처럼 숫자를 붙인다.
		addEl.dispatch('click');
		(Menu.instances[Menu.instances.length - 1] || { items: [{}, { click: () => {} }] }).items[1].click();
		await wait();
		check('이름이 겹치면 숫자를 붙인다', app.vault.files['보관/가/Untitled 1.canvas'] !== undefined, Object.keys(app.vault.files).join('|'));
		mounted.view.unload();
	}

	resetStubs();
	{
		/*
		 * 속성으로만 그룹을 맞추는 자리에서도 캔버스를 **만들고 연다**(공통-6 — 마스터 "캔버스를 누르면
		 * 동작하지 않는다. 기본 base 의 '+ 추가' 처럼"). 전에는 흐리게 막아 눌러도 아무 일이 없었다.
		 * 캔버스는 프론트매터가 없어 그 그룹에 못 들어가므로, 만든 자리와 그 사실을 안내로 알린다.
		 */
		const { view, containerEl, app, opened } = await mountGroups5({});
		const addEl = headingEls(containerEl)[0].find('bases-plus-group-add');

		addEl.dispatch('click');
		const menu = Menu.instances[Menu.instances.length - 1];
		check('속성 그룹에서도 마크다운은 살아 있다', menu.items[0].disabled !== true);
		check('속성 그룹에서도 캔버스를 고를 수 있다', menu.items[1].disabled !== true, String(menu.items[1].disabled));
		check('캔버스 항목 이름은 그대로다', menu.items[1].title === 'New canvas', menu.items[1].title);

		menu.items[1].click();
		await wait();
		const created = Object.keys(app.vault.files).filter((path) => path.endsWith('.canvas'));
		check('캔버스가 만들어진다', created.join('|') === 'Untitled.canvas', created.join('|'));
		check('만든 캔버스가 열린다', opened.tabs.length === 1 && opened.tabs[0].file === app.vault.files['Untitled.canvas'], String(opened.tabs.length));
		/*
		 * **새 탭**이다 — `getLeaf()` 는 지금 탭을 갈아 끼워 base 가 사라진다. 코어 '+ 추가' 가 편집 창을 못 띄우는
		 * 자리(폰)에서 여는 방식 그대로다(1.15.0 app.js 오프셋 2209739 `getLeaf("tab")`).
		 */
		check('새 탭으로 연다 (base 를 갈아 끼우지 않는다)', opened.tabs[0] && opened.tabs[0].kind === 'tab', String(opened.tabs[0] && opened.tabs[0].kind));
		check('이 그룹에 못 들어간 것을 알린다', Notice.messages.some((text) => text.indexOf('Untitled.canvas') !== -1 && text.indexOf('not in this group') !== -1), JSON.stringify(Notice.messages));
		check('캔버스는 코어 파일 생성 경로를 타지 않는다', BasesView.created.length === 0, JSON.stringify(BasesView.created));
		view.unload();
	}

	resetStubs();
	{
		// 폴더로 맞추는 자리는 이미 그 그룹이다 — 안내를 띄우지 않는다(조용히 그 자리에 생긴다).
		const props = ['file.name'];
		const a = makeEntry('A');
		a.file.path = '보관/가/A.md';
		const { app, opened } = makeApp('visible');
		const mounted = await mount(app, [a], { stored: { groupValueProperty: 'file.folder' } }, null, props);

		mounted.view.config.groupBy = { property: 'formula.구분', direction: 'ASC' };
		mounted.view.data = {
			data: [a],
			properties: props,
			groupedData: [{ key: textValue('보관/가'), hasKey: () => true, entries: [a] }],
		};
		mounted.view.onDataUpdated();

		headingEls(mounted.containerEl)[0].find('bases-plus-group-add').dispatch('click');
		(Menu.instances[Menu.instances.length - 1] || { items: [{}, { click: () => {} }] }).items[1].click();
		await wait();
		check('그 묶음 노트가 사는 폴더에 생긴다', app.vault.files['보관/가/Untitled.canvas'] !== undefined, Object.keys(app.vault.files).join('|'));
		check('폴더로 맞춘 자리는 안내가 없다', Notice.messages.length === 0, JSON.stringify(Notice.messages));
		check('여기서도 새 탭이다', opened.tabs[0] && opened.tabs[0].kind === 'tab', String(opened.tabs[0] && opened.tabs[0].kind));
		mounted.view.unload();
	}

	console.log('\n[168] 그룹의 끝 — 행 뒤에 붙은 것 중 행만 센다 (타임라인 연관 행)');
	resetStubs();
	{
		/*
		 * 타임라인은 `afterRowAppended` 에서 연관 행을 부모 행 **뒤에** 끼운다(묶음 6). 그룹의 끝을 부모
		 * 행으로 잡으면 그 아래 연관 행이 그룹 밖으로 남아, 거기 놓았을 때 그룹 이동이 안 되고
		 * "마지막 그룹 뒤" 표시자도 연관 행 위에 선다. 여기서는 그 끼워 넣기를 표 뷰로 흉내 낸다.
		 */
		const { view, containerEl } = await mountGroups5({ groupOrderEnabled: true, manualOrderEnabled: true });
		const rowsEl = containerEl.find('bases-plus-rows');

		// 행마다 뒤에 한 줄을 더 세우는 하위 클래스처럼 군다 — 타임라인처럼 표의 세우기(`placeRowEl`)로 세운다.
		view.afterRowAppended = (row) => {
			const extra = rowsEl.createDiv({ cls: 'bases-plus-row is-linked' });
			extra.setAttr('data-linked-id', `${row.entry?.file?.path}::linked`);
			view.placeRowEl(extra);
		};
		view.onDataUpdated();

		const els = layoutRowsArea(containerEl, 30);
		check('연관 행까지 화면에 선다', els.length === 8, String(els.length));

		// 화면 순서: 헤딩 0 · A 30 · A연관 60 · B 90 · B연관 120 · 헤딩 150 · C 180 · C연관 210.
		const dragRoot = dragRootOf(containerEl);
		const indicator = containerEl.find('bases-plus-drop-indicator');
		handleOf(headingEls(containerEl)[0]).dispatch('pointerdown', { pointerId: 71, button: 0 });
		dragRoot.dispatch('pointermove', { pointerId: 71, clientY: 400 });
		check('마지막 그룹 뒤 표시자가 연관 행 아래에 선다', indicator.style.top === '240px', indicator.style.top);
		dragRoot.dispatch('pointercancel', { pointerId: 71 });

		// 연관 행 위에 놓아도 그 그룹으로 옮겨진다 — 그룹 범위가 연관 행까지이기 때문이다.
		const rows = visibleRowEls(containerEl).filter((el) => !el.hasClass('is-linked'));
		handleOf(rows[0]).dispatch('pointerdown', { pointerId: 72, button: 0 });
		dragRoot.dispatch('pointermove', { pointerId: 72, clientY: 215 });
		check('연관 행 위도 그 그룹으로 친다', headingEls(containerEl)[1].hasClass('is-drop-target'));
		dragRoot.dispatch('pointercancel', { pointerId: 72 });
		view.unload();
	}

	resetStubs();
	{
		/*
		 * 행 상자에는 **행 아닌 것도 산다** — 드롭 표시자·그룹 헤딩·그룹 푸터다. 지금은 표시자가 맨 앞이라
		 * "마지막 자식"으로 잡아도 우연히 맞지만, 끝에 무엇이든 하나 붙는 순간 그룹의 끝이 그것을 집는다
		 * (묶음 6 담당이 실물 교차 확인에서 짚어 준 자리). 그래서 **행만** 센다 — 그 계약을 여기서 못 박는다.
		 */
		const { view, containerEl } = await mountGroups5({ groupOrderEnabled: true });
		const rowsEl = containerEl.find('bases-plus-rows');

		// 행 **뒤에 행이 아닌 것**이 서는 상황을 만든다 — 렌더 중에 표의 세우기로 세워야 그 자리에 선다.
		view.afterRowAppended = () => {
			view.placeRowEl(rowsEl.createDiv({ cls: 'bases-plus-some-future-thing' }));
		};
		view.onDataUpdated();

		const els = layoutRowsArea(containerEl, 30);
		const rows = visibleRowEls(containerEl);
		const dragRoot = dragRootOf(containerEl);
		const indicator = containerEl.find('bases-plus-drop-indicator');

		check('행이 아닌 것도 상자에 있다', els.length > rows.length + headingEls(containerEl).length, String(els.length));
		check('행 뒤에 행 아닌 것이 붙었다', els[els.length - 1].hasClass('bases-plus-some-future-thing'), els.map((el) => [...el.classes].join('.')).join(' | '));

		/*
		 * 화면 순서: 헤딩 0 · A 30 · 미래 60 · B 90 · 미래 120 · 헤딩 150 · C 180 · 미래 210.
		 * 마지막 그룹의 끝은 **C 의 아래(210)** 다. 마지막 자식을 세면 미래 요소의 아래(240)로 밀린다.
		 */
		handleOf(headingEls(containerEl)[0]).dispatch('pointerdown', { pointerId: 73, button: 0 });
		dragRoot.dispatch('pointermove', { pointerId: 73, clientY: 500 });
		check('그룹의 끝은 마지막 행이다 (뒤에 붙은 것이 아니다)', indicator.style.top === '210px', indicator.style.top);
		dragRoot.dispatch('pointercancel', { pointerId: 73 });
		view.unload();
	}
}

// ── 1.1 묶음 6 — 표 열 폭 (표-6 · C1~C7) ───────────────────────────────────────────────
/**
 * 열마다 "재는 동안의 셀 폭"을 심는다. 레이아웃이 없는 하네스에서 폭 계산 경로를 태우는 방법이고,
 * 실물에서는 `is-measuring` 이 켜진 순간 브라우저가 그 값을 준다.
 */
function seedWidths(containerEl, widths) {
	headerEls(containerEl).forEach((el, i) => {
		if (widths[i] !== undefined) el.offsetWidth = widths[i];
	});

	for (const row of visibleRowEls(containerEl)) {
		cellEls(row).forEach((el, i) => {
			if (widths[i] !== undefined) el.offsetWidth = widths[i];
		});
	}
}

const flexOf = (containerEl, index) => columnFlexOf(headerEls(containerEl)[index]);

async function columnWidthTests() {
	console.log('\n[190] 표-6 열 폭 — 마스터 사양 C1~C7');
	resetStubs();
	{
		// C2·C3 — 비마지막 열은 내용에 맞고, 마지막 열이 남는 자리를 채운다.
		const props = ['file.name', 'note.status', 'note.priority'];
		const entry = makeEntry('A', { 'note.status': textValue('진행중'), 'note.priority': numberValue(2) });
		const { app } = makeApp('visible', null, { status: 'text', priority: 'number' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);

		seedWidths(containerEl, [230, 74, 78]);
		view.onDataUpdated();

		check('C2 — 첫 열은 내용 폭 고정이다', flexOf(containerEl, 0) === '0 0 230px', flexOf(containerEl, 0));
		check('C2 — 가운데 열도 제 내용 폭이다', flexOf(containerEl, 1) === '0 0 74px', flexOf(containerEl, 1));
		check('C2 — 열마다 폭이 다르다 (균등 분배가 아니다)', flexOf(containerEl, 0) !== flexOf(containerEl, 1));
		check('C3 — 마지막 열은 남는 자리를 채운다', flexOf(containerEl, 2) === '1 1 auto', flexOf(containerEl, 2));
		check('본문 칸도 헤더와 같은 규칙이다', cellEls(rowEl(containerEl))[0].style.flex === '0 0 230px', cellEls(rowEl(containerEl))[0].style.flex);
		view.unload();
	}

	resetStubs();
	{
		// C1 — 열이 하나면 그 열이 곧 마지막 열이라 화면을 꽉 채운다.
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('A')], null, null, ['file.name']);

		seedWidths(containerEl, [230]);
		view.onDataUpdated();
		check('C1 — 열이 하나면 화면을 채운다', flexOf(containerEl, 0) === '1 1 auto', flexOf(containerEl, 0));
		view.unload();
	}

	resetStubs();
	{
		// C4 — 상·하한. 기본값(상한 300 유지·하한 40)이고 마스터가 뒤집을 수 있는 값이다.
		const props = ['file.name', 'note.status'];
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('A')], null, null, props);

		seedWidths(containerEl, [5, 0]);
		view.onDataUpdated();
		check('C4 — 하한 40px 아래로 안 내려간다', flexOf(containerEl, 0) === '0 0 40px', flexOf(containerEl, 0));

		seedWidths(containerEl, [4000, 0]);
		view.onDataUpdated();
		check('C4 — 상한 300px 위로 안 올라간다', flexOf(containerEl, 0) === '0 0 300px', flexOf(containerEl, 0));
		view.unload();
	}

	resetStubs();
	{
		// C6 · C5 — 끌어 정한 폭은 그대로고, 더블클릭으로 풀면 자동 폭으로 돌아간다.
		const props = ['file.name', 'note.status', 'note.priority'];
		const columnSize = { 'file.name': 400, 'note.priority': 150 };
		const { app } = makeApp('visible');
		const { view, containerEl, config } = await mount(app, [makeEntry('A')], { stored: { columnSize } }, null, props);

		seedWidths(containerEl, [230, 74, 78]);
		view.onDataUpdated();
		check('C6 — 정한 폭은 그대로다', flexOf(containerEl, 0) === '0 0 400px', flexOf(containerEl, 0));
		check('C6 — 마지막 열도 정한 폭이면 그것을 따른다', flexOf(containerEl, 2) === '0 0 150px', flexOf(containerEl, 2));

		// 마지막 열을 풀면 화면 기준(채움)으로, 첫 열을 풀면 내용 기준으로 돌아간다.
		resizerEl(containerEl, 2).dispatch('dblclick', { button: 0 });
		check('C5 — 푼 마지막 열은 화면 기준이다', flexOf(containerEl, 2) === '1 1 auto', flexOf(containerEl, 2));

		resizerEl(containerEl, 0).dispatch('dblclick', { button: 0 });
		check('C5 — 푼 비마지막 열은 내용 기준이다', flexOf(containerEl, 0) === '0 0 230px', flexOf(containerEl, 0));
		check('C5 — 푼 열은 설정에서도 빠진다', config.stored.columnSize === undefined || Object.keys(config.stored.columnSize).length === 0, JSON.stringify(config.stored.columnSize));
		view.unload();
	}

	resetStubs();
	{
		/*
		 * C7 — 합이 화면보다 넓으면 가로로 스크롤한다. 스크롤 자체는 브라우저 몫이라(프리뷰 `--measure` 의
		 * `뷰가로스크롤` 이 잰다) 여기서는 **비마지막 열이 제 폭을 지키는지**만 본다. 그 열들이 줄어 버리면
		 * 스크롤 대신 내용이 잘린다.
		 */
		const props = ['file.name', 'note.status', 'note.priority'];
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('A')], null, null, props);

		seedWidths(containerEl, [300, 300, 300]);
		view.onDataUpdated();
		check('C7 — 비마지막 열은 줄지 않는다 (shrink 0)', flexOf(containerEl, 0) === '0 0 300px' && flexOf(containerEl, 1) === '0 0 300px');
		view.unload();
	}

	resetStubs();
	{
		// 재는 동안에만 상자를 푼다 — 그리고 나면 흔적이 남지 않아야 한다(성능·화면 둘 다).
		const props = ['file.name', 'note.status'];
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('A')], null, null, props);

		check('재기가 끝나면 표식이 남지 않는다', containerEl.find('bases-plus-table').hasClass('is-measuring') === false);

		// 폭을 다 정해 둔 표에서는 아예 재지 않는다 — 강제 리플로우를 만들지 않는다.
		let measured = false;
		const table = containerEl.find('bases-plus-table');
		const addClass = table.addClass.bind(table);
		table.addClass = (...cls) => {
			if (cls.indexOf('is-measuring') !== -1) measured = true;
			addClass(...cls);
		};

		view.config.stored.columnSize = { 'file.name': 120, 'note.status': 130 };
		view.onDataUpdated();
		check('폭을 다 정한 표에서는 재지 않는다', measured === false);

		// 마지막 열은 채우는 쪽이라 잴 필요가 없다 — **비마지막** 열이 비어 있을 때만 잰다.
		view.config.stored.columnSize = { 'note.status': 130 };
		view.onDataUpdated();
		check('안 정한 비마지막 열이 있으면 잰다', measured === true);
		view.unload();
	}
}

// ── 칸반 (1.1 신규-1 골격) ──────────────────────────────────────────────────────────
const KB_PROPS = ['file.name', 'note.status', 'note.due'];
const KB_TYPES = { status: 'text', due: 'date', 완료: 'checkbox' };

/** 카드 하나가 될 행. 상태·기한·체크박스는 카드 안에서 그대로 보인다. */
function kbEntry(name, status, due, done) {
	const values = { 'file.file': fileValue(name), 'note.status': textValue(status) };
	if (due) values['note.due'] = dateValue(due);
	if (done !== undefined) values['note.완료'] = boolValue(done);

	return makeEntry(name, values);
}

/** 그룹 하나 = 열 하나. 값 문자열이 곧 열 이름이다. */
function kbGroup(value, entries) {
	return { key: textValue(value), hasKey: () => true, entries };
}

async function mountKanban(entries, groups, stored, options) {
	const opts = options || {};
	const made = makeApp('visible', null, opts.types || KB_TYPES);
	const exported = require(BUNDLE);
	const PluginClass = exported.default || exported;
	const plugin = new PluginClass(made.app, { id: 'bases-plus' });
	await plugin.onload();

	const registration = plugin.basesViews.find((item) => item.id === 'bases-plus-kanban').registration;
	const containerEl = new FakeEl('div', 'bases-view');
	containerEl.addClass('is-loading');
	const properties = opts.properties || KB_PROPS;
	const config = makeConfig({ stored: Object.assign({}, stored) });

	const view = registration.factory({ app: made.app }, containerEl);
	view.config = config;
	config.groupBy = opts.groupBy || { property: 'note.status', direction: 'ASC' };
	view.allProperties = properties;
	view.data = new BasesQueryResult(entries, properties, groups);
	view.onDataUpdated();

	for (const entry of entries) made.app.vault.files[entry.file.path] = entry.file;

	return Object.assign({ plugin, view, containerEl, config, registration, properties }, made);
}

const kbColumns = (containerEl) => containerEl.findAll('bases-plus-kb-column').filter((el) => !isHidden(el));
const kbCards = (columnEl) => columnEl.findAll('bases-plus-kb-card').filter((el) => !isHidden(el));
const kbTitles = (columnEl) => kbCards(columnEl).map((el) => el.find('bases-plus-kb-card-title').text);
const kbColumnName = (columnEl) => columnEl.find('bases-plus-group-value').textContent;
const kbCount = (columnEl) => columnEl.find('bases-plus-group-count').text;
/** 보드에 좌표를 심는다 — 열 사이 이동은 포인터가 선 열을 상자로 판정한다. */
const layoutBoard = (containerEl, width) => {
	kbColumns(containerEl).forEach((el, index) => {
		const left = index * (width || 240);
		el.getBoundingClientRect = () => ({ left, right: left + (width || 240) - 20, top: 0, bottom: 400 });
		const cardsEl = el.find('bases-plus-kb-cards');
		cardsEl.getBoundingClientRect = () => ({ left: left + 8, right: left + (width || 240) - 28, top: 40, bottom: 400 });
	});
	containerEl.find('bases-plus-kb-board').getBoundingClientRect = () => ({ left: 0, right: 900, top: 0, bottom: 400 });
};

async function kanbanTests() {
	console.log('\n[200] 칸반 — 등록·골격 (디자인 A1)');
	resetStubs();
	{
		const a = kbEntry('A', '진행중', '2026-09-05');
		const b = kbEntry('B', '진행중');
		const c = kbEntry('C', '완료');
		const { plugin, view, containerEl } = await mountKanban(
			[a, b, c],
			[kbGroup('진행중', [a, b]), kbGroup('완료', [c])]
		);

		check('registerBasesView 가 bases-plus-kanban 로 불린다', !!plugin.basesViews.find((item) => item.id === 'bases-plus-kanban'));
		check('is-loading 이 벗겨진다', !containerEl.hasClass('is-loading'));
		check('그룹 수만큼 열이 선다', kbColumns(containerEl).length === 2, String(kbColumns(containerEl).length));
		check('열 이름이 그룹 값이다', kbColumns(containerEl).map(kbColumnName).join('|') === '진행중|완료', kbColumns(containerEl).map(kbColumnName).join('|'));
		check('개수가 값 옆에 선다', kbCount(kbColumns(containerEl)[0]) === '2', kbCount(kbColumns(containerEl)[0]));
		check('그룹 속성명은 열 머리에 없다', containerEl.findAll('bases-plus-group-property').length === 0);
		check('카드가 그 열에 담긴다', kbTitles(kbColumns(containerEl)[0]).join('|') === 'A|B', kbTitles(kbColumns(containerEl)[0]).join('|'));
		check('+ 가 열마다 있다', kbColumns(containerEl).every((el) => !isHidden(el.find('bases-plus-group-add'))));
		view.unload();
	}

	console.log('\n[201] 칸반 — 그룹이 없으면 화면이 성립하지 않는다');
	resetStubs();
	{
		const a = kbEntry('A', '진행중');
		const { view, containerEl } = await mountKanban([a], undefined, {}, { groupBy: undefined });
		const noticeEl = containerEl.find('bases-plus-notice');

		check('안내 띠가 뜬다', !isHidden(noticeEl) && noticeEl.text === 'Kanban needs a group. Choose Group by in the toolbar.', noticeEl.text);
		check('열을 그리지 않는다', kbColumns(containerEl).length === 0);
		view.unload();
	}

	console.log('\n[202] 칸반 — 카드 내용은 달력 칩과 같은 모듈이다 (C2)');
	resetStubs();
	{
		const a = kbEntry('A', '진행중', '2026-09-05', false);
		const { view, containerEl } = await mountKanban([a], [kbGroup('진행중', [a])], {
			checkboxProperty: 'note.완료',
			listProperty: 'note.status',
		});
		const card = kbCards(kbColumns(containerEl)[0])[0];

		check('제목이 파일 이름이다', card.find('bases-plus-kb-card-title').text === 'A');
		check('제목 앞 체크박스가 선다', !isHidden(card.find('bases-plus-cal-check-box')));
		check('값 알약이 선다', !isHidden(card.find('bases-plus-cal-item-pill')) && card.find('bases-plus-cal-item-pill').text === '진행중');
		// 속성 상자는 달력 칩과 **같은 클래스**를 함께 단다 — 두 열 그리드 규칙이 하나다.
		check('속성 상자가 달력과 같은 클래스다', card.find('bases-plus-cal-item-props') !== null);
		check('속성 줄이 두 열이다', card.findAll('bases-plus-cal-item-prop').filter((el) => !isHidden(el)).length >= 1);
		check('파일 이름은 속성 줄에 없다', card.findAll('bases-plus-cal-prop-name').every((el) => el.text !== 'name'));
		view.unload();
	}

	console.log('\n[203] 칸반 — 열마다 페이징이 기본이다 (B4)');
	resetStubs();
	{
		const many = Array.from({ length: 12 }, (_, i) => kbEntry(`N${i}`, '진행중'));
		const { view, containerEl, config } = await mountKanban(many, [kbGroup('진행중', many)], { cardsPerColumn: '5' });
		const column = kbColumns(containerEl)[0];

		check('기본이 열마다 페이지다', config.stored.cardLimit === undefined && kbCards(column).length === 5, String(kbCards(column).length));
		check('머리의 개수는 전체 수다', kbCount(column) === '12', kbCount(column));
		check('열 바닥에 페이저가 선다', !isHidden(column.find('bases-plus-kb-colfoot')) && pagerTextOf(column.find('bases-plus-kb-colfoot')) === '1 / 3', pagerTextOf(column.find('bases-plus-kb-colfoot')));
		view.unload();
	}

	resetStubs();
	{
		const many = Array.from({ length: 4 }, (_, i) => kbEntry(`N${i}`, '진행중'));
		const { view, containerEl } = await mountKanban(many, [kbGroup('진행중', many)], { cardLimit: 'group-top', cardsPerColumn: '2' });
		const column = kbColumns(containerEl)[0];

		check('위에서 몇 장 모드는 Show all 이 뜬다', column.find('bases-plus-group-more').text === 'Show all (4)', column.find('bases-plus-group-more').text);
		column.find('bases-plus-group-more').dispatch('click');
		check('누르면 그 열이 펼쳐진다', kbCards(kbColumns(containerEl)[0]).length === 4, String(kbCards(kbColumns(containerEl)[0]).length));
		view.unload();
	}

	resetStubs();
	{
		const few = [kbEntry('A', '진행중')];
		const { view, containerEl } = await mountKanban(few, [kbGroup('진행중', few)], { cardLimit: 'all' });

		check('제한이 없으면 바닥 줄이 없다', isHidden(kbColumns(containerEl)[0].find('bases-plus-kb-colfoot')));
		view.unload();
	}

	console.log('\n[204] 칸반 — 빈 열이 사라지지 않는다 (B3)');
	resetStubs();
	{
		const a = kbEntry('A', '진행중');
		const c = kbEntry('C', '완료');
		const mounted = await mountKanban([a, c], [kbGroup('진행중', [a]), kbGroup('완료', [c])]);

		check('처음에는 두 열이다', kbColumns(mounted.containerEl).length === 2);

		// 진행중의 마지막 카드가 완료로 갔다 — 그래도 진행중 열이 남아야 되돌릴 길이 있다.
		mounted.view.data = new BasesQueryResult([a, c], mounted.properties, [kbGroup('완료', [a, c])]);
		mounted.view.onDataUpdated();

		const names = kbColumns(mounted.containerEl).map(kbColumnName);
		check('카드를 다 옮겨도 열이 남는다', names.indexOf('진행중') !== -1, names.join('|'));
		check('빈 열의 개수는 0 이다', kbCount(kbColumns(mounted.containerEl).find((el) => kbColumnName(el) === '진행중')) === '0');
		check('빈 열에 문구를 넣지 않는다', kbColumns(mounted.containerEl).every((el) => el.find('bases-plus-kb-empty') === null));
		mounted.view.unload();
	}

	console.log('\n[205] 칸반 — 열 사이 이동은 값을 쓴다 (D1)');
	resetStubs();
	{
		const a = kbEntry('A', '진행중');
		const c = kbEntry('C', '완료');
		const mounted = await mountKanban([a, c], [kbGroup('진행중', [a]), kbGroup('완료', [c])]);
		layoutBoard(mounted.containerEl);

		const rootEl = mounted.containerEl.find('bases-plus-view');
		const card = kbCards(kbColumns(mounted.containerEl)[0])[0];

		card.dispatch('pointerdown', { pointerId: 3, button: 0, clientX: 10, clientY: 60 });
		// 3px 을 넘겨야 드래그다(D4) — 넘긴 뒤 다른 열 위로 간다.
		rootEl.dispatch('pointermove', { pointerId: 3, clientX: 260, clientY: 60 });
		check('다른 열이 물든다', kbColumns(mounted.containerEl)[1].hasClass('is-drop-target'));

		rootEl.dispatch('pointerup', { pointerId: 3, clientX: 260, clientY: 60 });
		await wait();

		check('그 열의 값이 써진다', mounted.frontmatter[a.file.path]?.status === '완료', JSON.stringify(mounted.frontmatter));
		check('간 자리를 안내로 알린다', Notice.messages.length === 1 && Notice.messages[0].indexOf('완료') !== -1, Notice.messages.join(' | '));
		check('물듦 표시가 남지 않는다', kbColumns(mounted.containerEl).every((el) => !el.hasClass('is-drop-target')));
		mounted.view.unload();
	}

	console.log('\n[206] 칸반 — 열 안 차례는 순서만 저장한다 (D1)');
	resetStubs();
	{
		const a = kbEntry('A', '진행중');
		const b = kbEntry('B', '진행중');
		const mounted = await mountKanban([a, b], [kbGroup('진행중', [a, b])]);
		layoutBoard(mounted.containerEl);

		const rootEl = mounted.containerEl.find('bases-plus-view');
		const cards = kbCards(kbColumns(mounted.containerEl)[0]);
		layoutRows(cards, 60);

		cards[1].dispatch('pointerdown', { pointerId: 4, button: 0, clientX: 10, clientY: 120 });
		rootEl.dispatch('pointermove', { pointerId: 4, clientX: 10, clientY: 20 });
		rootEl.dispatch('pointerup', { pointerId: 4, clientX: 10, clientY: 20 });
		await wait();

		check('같은 열 안에서는 순서만 저장한다', JSON.stringify(mounted.config.stored.manualOrder) === '["notes/B.md","notes/A.md"]', JSON.stringify(mounted.config.stored.manualOrder));
		check('값은 건드리지 않는다', mounted.frontmatter[b.file.path] === undefined, JSON.stringify(mounted.frontmatter));
		check('같은 열 안에서는 물들지 않는다', kbColumns(mounted.containerEl).every((el) => !el.hasClass('is-drop-target')));
		mounted.view.unload();
	}

	console.log('\n[207] 칸반 — 넣을 방법이 없으면 잠근다 (D3)');
	resetStubs();
	{
		const a = kbEntry('A', '기획');
		const b = kbEntry('B', '개발');
		const mounted = await mountKanban(
			[a, b],
			[kbGroup('기획', [a]), kbGroup('개발', [b])],
			{},
			{ groupBy: { property: 'formula.구분', direction: 'ASC' } }
		);
		const noticeEl = mounted.containerEl.find('bases-plus-notice');

		check('안내 띠가 이유를 말한다', !isHidden(noticeEl) && noticeEl.text === 'Set a group target property to move cards.', noticeEl.text);
		check('카드가 잠긴다', kbCards(kbColumns(mounted.containerEl)[0])[0].hasClass('is-locked'));
		check('열 머리의 + 를 그리지 않는다', isHidden(kbColumns(mounted.containerEl)[0].find('bases-plus-group-add')));

		layoutBoard(mounted.containerEl);
		const rootEl = mounted.containerEl.find('bases-plus-view');
		const card = kbCards(kbColumns(mounted.containerEl)[0])[0];
		card.dispatch('pointerdown', { pointerId: 5, button: 0, clientX: 10, clientY: 60 });
		rootEl.dispatch('pointermove', { pointerId: 5, clientX: 260, clientY: 60 });
		rootEl.dispatch('pointerup', { pointerId: 5, clientX: 260, clientY: 60 });
		await wait();

		check('끌어도 아무 일도 없다', mounted.frontmatter[a.file.path] === undefined, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}

	resetStubs();
	{
		const a = kbEntry('A', '기획');
		const b = kbEntry('B', '개발');
		const mounted = await mountKanban(
			[a, b],
			[kbGroup('기획', [a]), kbGroup('개발', [b])],
			{ groupValueProperty: 'note.구분' },
			{ groupBy: { property: 'formula.구분', direction: 'ASC' } }
		);

		// 옵션을 정하면 잠금이 풀린다 — 판정은 표·타임라인과 **같은 함수**(planGroupSeed)다.
		check('옵션을 정하면 안내 띠가 사라진다', isHidden(mounted.containerEl.find('bases-plus-notice')));
		check('카드 잠금이 풀린다', !kbCards(kbColumns(mounted.containerEl)[0])[0].hasClass('is-locked'));
		check('+ 가 다시 선다', !isHidden(kbColumns(mounted.containerEl)[0].find('bases-plus-group-add')));
		mounted.view.unload();
	}

	console.log('\n[208] 칸반 — 열 머리의 + 는 그 열의 값을 심는다 (공통-4 재사용)');
	resetStubs();
	{
		const a = kbEntry('A', '진행중');
		const mounted = await mountKanban([a], [kbGroup('진행중', [a])]);

		mounted.containerEl.find('bases-plus-group-add').dispatch('click');
		await wait();

		check('그 열의 값을 심어 만든다', BasesView.created.length === 1 && BasesView.created[0].frontmatter.status === '진행중', JSON.stringify(BasesView.created));
		mounted.view.unload();
	}

	console.log('\n[209] 칸반 — 뷰 옵션과 열기 (F · E)');
	resetStubs();
	{
		const a = kbEntry('A', '진행중');
		const mounted = await mountKanban([a], [kbGroup('진행중', [a])]);
		const options = flatOptions(mounted.registration.options(makeConfig()));
		const optionOf = (key) => options.find((option) => option.key === key);

		check(
			// 1.2 요구 29 — 열기 방식과 그룹 대상 속성(공통-1, 수식으로 묶은 보드의 카드 끌기·열 + 가 읽는다)은 묶지 않고,
			// 나머지는 달력과 같은 묶음 차례(표시·항목·편집)로 선다.
			'옵션 순서가 명세 F 그대로다(묶음을 편 차례)',
			options.map((option) => option.key).join(',') ===
				'openMode,groupValueProperty,cardLimit,cardsPerColumn,titleLines,cardHeight,propertyDisplay,showEmptyProperties,checkboxProperty,checkboxWhenMissing,listProperty',
			options.map((option) => option.key).join(',')
		);
		check('열 제한이 3택이다', Object.keys(optionOf('cardLimit').options).join('|') === 'all|group-top|group-pages', Object.keys(optionOf('cardLimit').options).join('|'));
		check('기본은 열마다 페이지다', optionOf('cardLimit').default === 'group-pages');
		check('열당 카드 수 기본은 10 이다', optionOf('cardsPerColumn').placeholder === '10');
		check('열기 방식이 표·달력과 같은 키다', !!optionOf('openMode'));
		// 1.2 요구 18 — 제목 줄내림 세 갈래, 기본은 지금 화면(두 줄 · 팀 결정 1).
		check('제목 줄내림이 세 갈래다 (1.2 요구 18)', Object.keys(optionOf('titleLines').options).join('|') === 'one|two|all', Object.keys(optionOf('titleLines').options).join('|'));
		check('제목 줄내림 기본은 두 줄이다', optionOf('titleLines').default === 'two');
		const rootEl = mounted.containerEl.find('bases-plus-view');
		check('기본에는 줄내림 클래스가 없다(1.1 의 두 줄 규칙 그대로)', !rootEl.hasClass('is-title-one') && !rootEl.hasClass('is-title-all'));
		for (const [stored, one, all] of [['one', true, false], ['all', false, true], ['모르는 값', false, false], ['two', false, false]]) {
			mounted.config.set('titleLines', stored);
			mounted.view.onDataUpdated();
			check(`제목 줄내림 ${stored} — 한 줄 ${one} · 전부 ${all}`, rootEl.hasClass('is-title-one') === one && rootEl.hasClass('is-title-all') === all);
		}

		const card = kbCards(kbColumns(mounted.containerEl)[0])[0];
		card.dispatch('click', { target: plainTarget });
		await wait();
		check('카드를 누르면 열린다', Modal.instances.length + mounted.opened.tabs.length > 0);
		mounted.view.unload();
	}
}

// ── 1.2 칸반 다듬기 — 카드에서 바로 고치기 (요구 12 · 팀 결정 3 · 확인 시트 "수정할 속성도 값의 형태대로") ──────
/**
 * 칸반 카드와 달력 칩이 **같은 조건으로** 서게 세운다 — 두 뷰가 같은 카드 모듈(`shared/cardBody`)을 쓰므로 기대값을 뷰마다
 * 따로 적지 않고 한 도우미로 두 뷰를 돌린다. `rows` 는 [이름, 값 객체 맵] 이고 첫 행이 시험 대상이다.
 */
async function mountCardBoth(view, rows, stored, options) {
	const opts = options || {};
	const types = Object.assign({}, view === '칸반' ? KB_TYPES : CAL_TYPES, opts.types || {});
	const entries = rows.map(([name, values], index) => makeEntry(name, Object.assign(
		{ 'file.file': fileValue(name), 'note.status': textValue('진행중') },
		view === '달력' ? { 'note.start': dateValue(isoOf(dayOfMonth(9 + index))) } : {},
		values
	)));
	const properties = opts.properties || ['file.name'];
	const mounted = view === '칸반'
		? await mountKanban(entries, [kbGroup('진행중', entries)], stored, { properties, types })
		: await mountCalendar(entries, stored, { properties: ['file.name', 'note.start', ...properties.filter((p) => p !== 'file.name')], types });
	const cardEl = (index) => view === '칸반'
		? kbCards(kbColumns(mounted.containerEl)[0])[index || 0]
		: (itemsOn(mounted.containerEl, dayOfMonth(9 + (index || 0)))[0] || { el: null }).el;

	return Object.assign(mounted, { entries, cardEl });
}

async function kanbanInlineEditTests() {
	const shownEl = (el) => !!el && !isHidden(el);
	const goneEl = (el) => !el || isHidden(el);
	const VIEWS = ['칸반', '달력'];

	console.log('\n[320] 값 알약(`Editable property`)도 그 노트의 값 형태대로 — 참거짓이면 체크박스 글리프 (1.2 확인 시트 마스터 요청)');
	for (const view of VIEWS) {
		resetStubs();
		{
			const mounted = await mountCardBoth(view, [
				['M', { 'note.완료': boolValue(false) }],
				['E', {}],
				['T', { 'note.완료': textValue('나중에') }],
			], { listProperty: 'note.완료' });
			mounted.frontmatter[mounted.entries[0].file.path] = { 완료: false };
			const card = mounted.cardEl(0);
			const glyph = card.find('bases-plus-cal-pill-check');

			check(`${view} — 참거짓 값이면 알약이 아니라 체크박스 글리프다`, shownEl(glyph) && goneEl(card.find('bases-plus-cal-item-pill')) && glyph.text === '☐',
				JSON.stringify([shownEl(glyph), glyph && glyph.text]));
			check(`${view} — 글리프는 알약 바로 뒤 같은 자리다`, !!glyph && glyph.parent === card.find('bases-plus-cal-item-pill').parent &&
				glyph.parent.children.indexOf(glyph) === glyph.parent.children.indexOf(card.find('bases-plus-cal-item-pill')) + 1);
			check(`${view} — 제목 앞 체크박스와 클래스가 다르다`, !!glyph && !glyph.hasClass('bases-plus-cal-check-box'));
			check(`${view} — 빈 값(체크박스로 등록)도 글리프다 — 고칠 속성으로 고른 자리라 1.1 의 "—" 알약처럼 선다`,
				shownEl(mounted.cardEl(1).find('bases-plus-cal-pill-check')) && goneEl(mounted.cardEl(1).find('bases-plus-cal-item-pill')));
			check(`${view} — 글이 적힌 노트는 알약이다(D18 같은 판정)`,
				shownEl(mounted.cardEl(2).find('bases-plus-cal-item-pill')) && goneEl(mounted.cardEl(2).find('bases-plus-cal-pill-check')));

			glyph.bubble('click', { target: glyph, button: 0 });
			await wait();
			check(`${view} — 누르면 그 자리에서 뒤집힌다(true/false 를 고르는 메뉴가 아니다)`,
				mounted.frontmatter[mounted.entries[0].file.path].완료 === true && valuePicker() === null && Menu.instances.length === 0,
				JSON.stringify(mounted.frontmatter[mounted.entries[0].file.path]));
			check(`${view} — 누름이 열기로 새지 않는다`, Modal.instances.length === 0 && mounted.opened.tabs.length === 0);
			mounted.view.unload();
		}
	}

	resetStubs();
	{
		// 칸반 — 글리프에서 시작한 누름은 카드 끌기가 아니다(D4). 끊지 않으면 3px 넘는 손떨림이 카드를 다른 열로 옮긴다.
		const a = kbEntry('A', '진행중', null, false);
		const b = kbEntry('B', '완료');
		const mounted = await mountKanban([a, b], [kbGroup('진행중', [a]), kbGroup('완료', [b])], { listProperty: 'note.완료' });
		layoutBoard(mounted.containerEl);
		const glyph = kbCards(kbColumns(mounted.containerEl)[0])[0].find('bases-plus-cal-pill-check');
		const rootEl = mounted.containerEl.find('bases-plus-view');
		glyph.bubble('pointerdown', { pointerId: 3201, button: 0, clientX: 10, clientY: 60 });
		rootEl.dispatch('pointermove', { pointerId: 3201, clientX: 260, clientY: 60 });
		rootEl.dispatch('pointerup', { pointerId: 3201, clientX: 260, clientY: 60 });
		await wait();
		check('칸반 — 글리프에서 시작한 누름은 끌기가 아니다', mounted.frontmatter[a.file.path] === undefined, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}

	console.log('\n[321] 값 알약 — 누르면 맨 위에 새 값 칸, 그 아래 이 base 의 값 (팀 결정 3 · "입력이 text 면 text 도 입력")');
	for (const view of VIEWS) {
		const setup = async () => {
			resetStubs();
			const mounted = await mountCardBoth(view, [
				['M', { 'note.완료': textValue('나중에') }],
				['P', { 'note.완료': textValue('진행중') }],
				['Q', { 'note.완료': textValue('다음 주') }],
			], { listProperty: 'note.완료' });
			mounted.frontmatter[mounted.entries[0].file.path] = { 완료: '나중에' };
			const pill = mounted.cardEl(0).find('bases-plus-cal-item-pill');
			pill.bubble('click', { target: pill, button: 0 });

			return { mounted, pill, picker: valuePicker(), written: () => mounted.frontmatter[mounted.entries[0].file.path].완료 };
		};

		{
			const { mounted, pill, picker } = await setup();
			check(`${view} — 알약 자리에 새 값 칸이 서고 알약은 감춘다`, !!picker && picker.shown && isHidden(pill) &&
				picker.inputEl.parent === pill.parent && picker.inputEl.parent.children.indexOf(picker.inputEl) === pill.parent.children.indexOf(pill) + 1,
				JSON.stringify([!!picker, picker && picker.shown, isHidden(pill)]));
			check(`${view} — 칸에는 지금 값이 들어 있고 전부 골라져 있다(바로 치면 바뀐다)`, !!picker && picker.inputEl.value === '나중에' && picker.inputEl.selected === true);
			check(`${view} — 손대기 전 목록은 지금 값부터 이 base 의 값 전부다`, !!picker && picker.items.map((it) => it.title).join('|') === '나중에|다음 주|진행중',
				picker && picker.items.map((it) => it.title).join('|'));
			check(`${view} — 지금 값에 체크가 있다`, !!picker && picker.items[0].checked === true && !picker.items[0].isNew);
			check(`${view} — 누름이 열기로 새지 않는다`, Modal.instances.length === 0 && mounted.opened.tabs.length === 0);
			picker.key('Enter');
			await wait();
			check(`${view} — 손대지 않고 Enter 면 쓰지 않는다`, mounted.frontmatter[mounted.entries[0].file.path].완료 === '나중에' && !picker.shown);
			mounted.view.unload();
		}

		{
			const { mounted, picker, written } = await setup();
			picker.type('검토 중');
			check(`${view} — 친 글자가 목록 첫 줄이다(코어 제안 창은 첫 줄을 Enter 로 고른다)`, picker.items[0].title === '검토 중' && picker.items[0].isNew === true,
				JSON.stringify(picker.items.map((it) => [it.title, it.isNew])));
			picker.key('Enter');
			await wait();
			check(`${view} — 새 글을 쳐서 Enter 면 그 글로 쓴다`, written() === '검토 중', JSON.stringify(written()));
			mounted.view.unload();
		}

		{
			// 있는 값의 앞부분만 쳐도 친 글자가 이긴다 — "진" 을 치고 Enter 면 "진행중" 이 아니라 "진" 이다.
			const { mounted, picker, written } = await setup();
			picker.type('진');
			const items = picker.items;
			check(`${view} — 앞부분이 맞는 값은 친 글자 아래에 남는다`, items.map((it) => it.title).join('|') === '진|진행중', items.map((it) => it.title).join('|'));
			items[0].click();
			await wait();
			check(`${view} — 첫 줄(친 글자)을 고르면 친 글자로 쓴다`, written() === '진', JSON.stringify(written()));
			mounted.view.unload();
		}

		{
			const { mounted, picker, written } = await setup();
			picker.type('진');
			picker.items[1].click();
			await wait();
			check(`${view} — 아래 값을 고르면 그 값으로 쓴다`, written() === '진행중', JSON.stringify(written()));
			mounted.view.unload();
		}

		{
			const { mounted, pill, picker, written } = await setup();
			picker.type('버릴 글');
			picker.key('Escape');
			await wait();
			check(`${view} — Esc 는 취소다 — 쓰지 않고 알약이 돌아온다`, written() === '나중에' && !picker.shown && !isHidden(pill), JSON.stringify(written()));
			mounted.view.unload();
		}

		{
			const { mounted, picker, written } = await setup();
			picker.type('한글');
			picker.key('Enter', { isComposing: true });
			await wait();
			check(`${view} — 조합 중 Enter 는 글자 확정이다(쓰지 않는다)`, written() === '나중에' && picker.shown, JSON.stringify(written()));
			picker.inputEl.blur();
			await wait();
			check(`${view} — 칸을 떠나면 친 글자를 쓴다`, written() === '한글' && !picker.shown, JSON.stringify(written()));
			mounted.view.unload();
		}

		{
			const { mounted, picker, written } = await setup();
			picker.type('   ');
			picker.key('Enter');
			await wait();
			check(`${view} — 비운 채 Enter 는 지우지 않는다(지우는 길이 아니다)`, written() === '나중에', JSON.stringify(written()));
			mounted.view.unload();
		}
	}

	console.log('\n[326] 값 고르기 — 코어 키맵 순서에서도 Enter 는 친 글, Esc 는 취소다');
	/*
	 * 실물은 칸에 포커스가 오면 제안 창이 열리고, 열린 동안 Enter·Esc 는 코어 키맵이 window 캡처에서 그 창의 스코프로 넘기고
	 * 전파를 끊는다(1.15.0 app.js `onKeyEvent` · `Sl` · `yd`). 칸의 keydown 처리기에는 오지 않는다. 검사 도우미 `key()` 가 그
	 * 순서로 누른다 — 전에는 칸에 바로 보내 아래 결함이 모두 초록이었다.
	 */
	for (const view of VIEWS) {
		const open = async (rows, index) => {
			resetStubs();
			const mounted = await mountCardBoth(view, rows, { listProperty: 'note.완료' });
			mounted.entries.forEach((entry, i) => {
				const raw = rows[i][1]['note.완료'];
				mounted.frontmatter[entry.file.path] = raw ? { 완료: raw.toString() } : {};
			});
			const pill = mounted.cardEl(index || 0).find('bases-plus-cal-item-pill');
			pill.bubble('click', { target: pill, button: 0 });
			const path = mounted.entries[index || 0].file.path;
			return { mounted, pill, picker: valuePicker(), written: () => mounted.frontmatter[path].완료 };
		};
		const ROWS = [
			['M', { 'note.완료': textValue('나중에') }],
			['P', { 'note.완료': textValue('미진행') }],
			['Q', { 'note.완료': textValue('진행') }],
			['E', {}],
		];

		{
			const { mounted, picker, written } = await open(ROWS);
			check(`${view} — (전제) 칸에 포커스가 오면 제안 창이 열린다(코어와 같다)`, !!picker && picker.suggest.isOpen);
			picker.type('버릴 글');
			picker.key('Escape');
			await wait();
			check(`${view} — 글을 치고 Esc 면 칸까지 닫히고 쓰지 않는다`, !picker.shown && written() === '나중에', JSON.stringify([picker.shown, written()]));
			picker.inputEl.blur();
			await wait();
			check(`${view} — Esc 뒤 다른 곳을 눌러도 버리려던 글을 쓰지 않는다`, written() === '나중에', JSON.stringify(written()));
			mounted.view.unload();
		}

		{
			const { mounted, picker, written } = await open(ROWS, 3);
			check(`${view} — 빈 값 알약을 열면 강조된 첫 줄은 "쓰지 않음" 이다`, !!picker.highlighted && picker.highlighted.kind === 'keep', JSON.stringify(picker.highlighted));
			picker.key('Enter');
			await wait();
			check(`${view} — 빈 값 알약에서 손대지 않고 Enter 면 아무것도 쓰지 않는다`, written() === undefined, JSON.stringify(written()));
			mounted.view.unload();
		}

		{
			// 지금 값이 목록 첫 값이 아닌 노트(Q · 진행)라야 "첫 값을 쓴다" 가 드러난다 — 첫 값이 지금 값이면 우연히 안 쓴다.
			const { mounted, picker, written } = await open(ROWS, 2);
			picker.type('');
			picker.key('Enter');
			await wait();
			check(`${view} — 칸을 비우고 Enter 면 아무것도 쓰지 않는다(첫 값을 쓰지 않는다)`, written() === '진행', JSON.stringify(written()));
			mounted.view.unload();
		}

		{
			const { mounted, picker, written } = await open(ROWS);
			picker.type('진행');
			check(`${view} — 있는 값과 똑같이 치면 그 값이 첫 줄이다("미진행" 이 아니다)`, !!picker.highlighted && picker.highlighted.value === '진행', JSON.stringify(picker.highlighted));
			picker.key('Enter');
			await wait();
			check(`${view} — "진행" 을 치고 Enter 면 "진행" 을 쓴다`, written() === '진행', JSON.stringify(written()));
			mounted.view.unload();
		}

		{
			const { mounted, picker, written } = await open(ROWS);
			picker.type('진');
			picker.key('ArrowDown');
			const second = picker.highlighted;
			picker.key('Enter');
			await wait();
			check(`${view} — 화살표로 아래 값을 골라 Enter 면 그 값이다`, !!second && written() === second.value && second.value !== '진', JSON.stringify([second, written()]));
			mounted.view.unload();
		}

		{
			const { mounted, picker, written } = await open(ROWS);
			picker.key('Enter');
			await wait();
			check(`${view} — 손대지 않고 Enter 면 쓰지 않는다(지금 값이 첫 줄)`, written() === '나중에' && !picker.shown, JSON.stringify(written()));
			mounted.view.unload();
		}
	}

	console.log('\n[327] 값 고르기 — 칸이 열린 채 다시 그려도 칸은 그 노트에 묶인다');
	for (const view of VIEWS) {
		resetStubs();
		{
			// QA-7 — A 에 치고 B 알약을 누르면 A 가 떠나며 저장되고, 그 다시 그리기는 B 칸이 열린 뒤에 온다.
			const mounted = await mountCardBoth(view, [['A', { 'note.완료': textValue('가') }], ['B', { 'note.완료': textValue('나') }]], { listProperty: 'note.완료' });
			mounted.entries.forEach((entry, i) => { mounted.frontmatter[entry.file.path] = { 완료: ['가', '나'][i] }; });
			const pillOf = (i) => mounted.cardEl(i).find('bases-plus-cal-item-pill');
			pillOf(0).bubble('click', { target: pillOf(0), button: 0 });
			valuePicker().type('다');
			pillOf(1).bubble('click', { target: pillOf(1), button: 0 });
			const pickerB = valuePicker();
			await wait();
			mounted.view.onDataUpdated();
			check(`${view} — 다시 그려도 B 칸이 남고 B 알약은 감춘 채다(나란히 서지 않는다)`, pickerB.shown && isHidden(pillOf(1)) && pickerB.inputEl.parent === pillOf(1).parent,
				JSON.stringify([pickerB.shown, isHidden(pillOf(1))]));
			check(`${view} — 떠난 A 는 친 값으로 저장됐다`, mounted.frontmatter[mounted.entries[0].file.path].완료 === '다', JSON.stringify(mounted.frontmatter));
			pickerB.type('라');
			pickerB.key('Enter');
			await wait();
			check(`${view} — 남은 B 칸의 Enter 는 B 에 쓴다`, mounted.frontmatter[mounted.entries[1].file.path].완료 === '라', JSON.stringify(mounted.frontmatter));
			mounted.view.unload();
		}

		resetStubs();
		{
			// QA-5 — A 칸을 연 채 그 카드 자리에 새 노트 N 이 오도록 다시 그린다. 옛 칸은 쓰지 않고 닫혀야 한다.
			const rows = [['M', { 'note.완료': textValue('가') }], ['P', { 'note.완료': textValue('나') }]];
			const mounted = await mountCardBoth(view, rows, { listProperty: 'note.완료' });
			const [m, p] = mounted.entries;
			mounted.frontmatter[m.file.path] = { 완료: '가' };
			const pill = mounted.cardEl(0).find('bases-plus-cal-item-pill');
			pill.bubble('click', { target: pill, button: 0 });
			const picker = valuePicker();
			picker.type('옛 노트에 쓰면 안 됨');

			// N 은 M 과 같은 열·같은 날, 차례는 M 보다 앞이다 — 그 카드(칩) 요소를 N 이 맡는다.
			const n = makeEntry('A', Object.assign({ 'file.file': fileValue('A'), 'note.status': textValue('진행중'), 'note.완료': textValue('새') },
				view === '달력' ? { 'note.start': dateValue(isoOf(dayOfMonth(9))) } : {}));
			const entries = [n, m, p];
			mounted.view.data = view === '칸반'
				? new BasesQueryResult(entries, mounted.properties, [kbGroup('진행중', entries)])
				: new BasesQueryResult(entries, mounted.properties);
			mounted.view.onDataUpdated();
			const first = mounted.cardEl(0);
			const titleOf = (el) => (el.find('bases-plus-kb-card-title') || el.find('bases-plus-cal-item-text')).text;
			check(`${view} — (전제) 그 카드 자리를 새 노트가 맡았다`, titleOf(first) === 'A', titleOf(first));
			check(`${view} — 옛 칸은 닫히고 새 노트의 알약이 선다`, !picker.shown && !isHidden(first.find('bases-plus-cal-item-pill')) && first.find('bases-plus-cal-item-pill').text === '새',
				JSON.stringify([picker.shown, first.find('bases-plus-cal-item-pill').text]));
			picker.key('Enter');
			await wait();
			check(`${view} — 옛 노트에도 새 노트에도 쓰지 않는다`, mounted.frontmatter[m.file.path].완료 === '가' && !mounted.frontmatter[n.file.path], JSON.stringify(mounted.frontmatter));
			mounted.view.unload();
		}
	}

	console.log('\n[329] 값 고르기 — 목록 값은 칸을 비운 채 열고, 친 값 하나로 목록을 바꾼다');
	for (const view of VIEWS) {
		for (const where of ['알약', '속성 줄']) {
			resetStubs();
			const mounted = await mountCardBoth(view, [['M', { 'note.labels': listValue(['a', 'b']) }], ['P', { 'note.labels': listValue(['z']) }]],
				where === '알약' ? { listProperty: 'note.labels' } : {},
				{ types: { labels: 'multitext' }, properties: where === '알약' ? ['file.name'] : ['file.name', 'note.labels'] });
			const path = mounted.entries[0].file.path;
			mounted.frontmatter[path] = { labels: ['a', 'b'] };
			const target = where === '알약'
				? mounted.cardEl(0).find('bases-plus-cal-item-pill')
				: mounted.cardEl(0).findAll('bases-plus-cal-item-prop').filter((el) => !isHidden(el)).find((el) => el.find('bases-plus-cal-prop-name').text === 'labels').find('bases-plus-cal-prop-value');
			target.bubble('click', { target, button: 0 });
			const picker = valuePicker();
			check(`${view} ${where} — 칸이 비어 있다(지금 항목을 글로 채우지 않는다)`, !!picker && picker.inputEl.value === '', picker && JSON.stringify(picker.inputEl.value));
			check(`${view} ${where} — 첫 줄은 "그대로 두기", 지금 항목은 체크로 보인다`, !!picker && picker.highlighted.kind === 'keep' &&
				['a', 'b'].every((v) => picker.items.some((item) => item.title === v && item.checked)) && picker.items.some((item) => item.title === 'z' && !item.checked),
				picker && JSON.stringify(picker.items.map((item) => [item.title, item.checked])));
			picker.type('c');
			picker.key('Enter');
			await wait();
			check(`${view} ${where} — 친 값 하나로 목록을 바꾼다`, JSON.stringify(mounted.frontmatter[path].labels) === '["c"]', JSON.stringify(mounted.frontmatter[path]));
			mounted.view.unload();
		}
	}

	// ── [327] 이어서 — 재검토 탐침 R1–R4 를 옮겼다(제목 앞 알약·속성 줄 묶기, 감춘 카드, 창 전환) ──
	{
		const swap = (mounted, view, entries, groups) => {
			mounted.view.data = view === '칸반'
				? new BasesQueryResult(entries, mounted.properties, groups || [kbGroup('진행중', entries)])
				: new BasesQueryResult(entries, mounted.properties);
			mounted.view.onDataUpdated();
		};
		const newEntry = (view, name, values) => makeEntry(name, Object.assign({ 'file.file': fileValue(name), 'note.status': textValue('진행중') },
			view === '달력' ? { 'note.start': dateValue(isoOf(dayOfMonth(9))) } : {}, values));

		for (const view of VIEWS) {
			resetStubs();
			{
				// R1 — 제목 앞 알약(`Before title` 이 글 속성). 같은 노트로 다시 그리면 칸을 지키고, 다른 노트가 오면 쓰지 않고 닫는다.
				const mounted = await mountCardBoth(view, [['M', { 'note.memo': textValue('가') }], ['P', { 'note.memo': textValue('나') }]],
					{ checkboxProperty: 'note.memo' }, { types: { memo: 'text' } });
				const [m] = mounted.entries;
				mounted.frontmatter[m.file.path] = { memo: '가' };
				const lead = mounted.cardEl(0).find('bases-plus-cal-lead-pill');
				lead.bubble('click', { target: lead, button: 0 });
				const picker = valuePicker();
				picker.type('옛 노트');
				mounted.view.onDataUpdated();
				check(`${view} 제목 앞 알약 — 같은 노트로 다시 그리면 칸을 지키고 앞 알약은 감춘 채다`, picker.shown && isHidden(mounted.cardEl(0).find('bases-plus-cal-lead-pill')));
				const n = newEntry(view, 'A', { 'note.memo': textValue('새') });
				swap(mounted, view, [n].concat(mounted.entries));
				picker.key('Enter');
				await wait();
				check(`${view} 제목 앞 알약 — 다른 노트가 오면 칸이 닫히고 새 노트의 앞 알약이 선다`, !picker.shown && !isHidden(mounted.cardEl(0).find('bases-plus-cal-lead-pill')));
				check(`${view} 제목 앞 알약 — 옛 노트에도 새 노트에도 쓰지 않는다`, mounted.frontmatter[m.file.path].memo === '가' && !mounted.frontmatter[n.file.path], JSON.stringify(mounted.frontmatter));
				mounted.view.unload();
			}

			resetStubs();
			{
				// R2 — 목록 속성 줄. 다른 노트가 오면 줄의 칸이 닫히고 쓰지 않는다.
				const mounted = await mountCardBoth(view, [['M', { 'note.tg': listValue(['a', 'b']) }], ['P', { 'note.tg': listValue(['c']) }]], {},
					{ properties: ['file.name', 'note.tg'], types: { tg: 'multitext' } });
				const [m] = mounted.entries;
				mounted.frontmatter[m.file.path] = { tg: ['a', 'b'] };
				const valueEl = mounted.cardEl(0).findAll('bases-plus-cal-prop-value').find((el) => !isHidden(el) && el.textContent.indexOf('a') !== -1);
				valueEl.bubble('click', { target: valueEl, button: 0 });
				const picker = valuePicker();
				check(`${view} 목록 속성 줄 — (전제) 줄에 칸이 섰다`, !!picker && picker.shown);
				picker.type('z');
				const n = newEntry(view, 'A', { 'note.tg': listValue(['q']) });
				swap(mounted, view, [n].concat(mounted.entries));
				picker.key('Enter');
				await wait();
				check(`${view} 목록 속성 줄 — 다른 노트가 오면 줄의 칸이 닫히고 쓰지 않는다`, !picker.shown && JSON.stringify(mounted.frontmatter[m.file.path].tg) === '["a","b"]' && !mounted.frontmatter[n.file.path],
					JSON.stringify([picker.shown, mounted.frontmatter]));
				mounted.view.unload();
			}

			resetStubs();
			{
				// 줄이 줄어든다 — 같은 노트인데 그 속성이 비어 줄이 접힌다(`clearCardProps`). 칸은 쓰지 않고 닫힌다.
				const mounted = await mountCardBoth(view, [['M', { 'note.tg': listValue(['a', 'b']) }]], {},
					{ properties: ['file.name', 'note.tg'], types: { tg: 'multitext' } });
				const [m] = mounted.entries;
				mounted.frontmatter[m.file.path] = { tg: ['a', 'b'] };
				// 달력 칩에는 시작 날짜 줄이 먼저 선다 — 목록 값이 든 줄을 고른다.
				const valueEl = mounted.cardEl(0).findAll('bases-plus-cal-prop-value').find((el) => !isHidden(el) && el.textContent.indexOf('a') !== -1);
				valueEl.bubble('click', { target: valueEl, button: 0 });
				const picker = valuePicker();
				picker.type('z');
				const emptied = newEntry(view, 'M', {});
				mounted.frontmatter[m.file.path] = {};
				swap(mounted, view, [emptied]);
				picker.key('Enter');
				await wait();
				check(`${view} 줄이 접히면 그 줄의 칸은 쓰지 않고 닫힌다`, !picker.shown && JSON.stringify(mounted.frontmatter[m.file.path]) === '{}', JSON.stringify([picker.shown, mounted.frontmatter]));
				mounted.view.unload();
			}

			resetStubs();
			{
				/*
				 * R4 — 창 전환. 창이 포커스를 잃으면 칸에 blur 가 오지만 `activeElement` 는 칸 그대로다(브라우저 성질) — 문서의
				 * `hasFocus()` 가 거짓이다. Esc 로 읽으면 친 글이 버려졌다. 팀 기본값: 표 칸 편집기처럼 떠남으로 보고 친 값을 쓴다(Esc 만 취소).
				 */
				const mounted = await mountCardBoth(view, [['M', { 'note.memo': textValue('가') }], ['P', { 'note.memo': textValue('나') }]],
					{ listProperty: 'note.memo' }, { types: { memo: 'text' } });
				const [m] = mounted.entries;
				mounted.frontmatter[m.file.path] = { memo: '가' };
				const pill = mounted.cardEl(0).find('bases-plus-cal-item-pill');
				pill.bubble('click', { target: pill, button: 0 });
				const picker = valuePicker();
				picker.type('치던 글');
				global.document.hasFocus = () => false;
				picker.inputEl.dispatch('blur');
				await wait();
				delete global.document.hasFocus;
				check(`${view} 창 전환 — 칸을 떠난 것으로 보고 친 글을 쓴다(Esc 만 취소)`, !picker.shown && mounted.frontmatter[m.file.path].memo === '치던 글', JSON.stringify([picker.shown, mounted.frontmatter[m.file.path]]));
				mounted.view.unload();
			}
		}

		resetStubs();
		{
			// R3 — 칸이 열린 카드의 노트가 다른 곳에서 바뀌어 열을 떠난다. 카드는 감춰지고 칸은 쓰지 않고 닫혀야 한다.
			const a = kbEntry('A', '진행중');
			const b = kbEntry('B', '진행중');
			const mounted = await mountKanban([a, b], [kbGroup('진행중', [a, b])], { listProperty: 'note.status' });
			mounted.frontmatter[a.file.path] = { status: '진행중' };
			mounted.frontmatter[b.file.path] = { status: '진행중' };
			const card1 = kbCards(kbColumns(mounted.containerEl)[0])[1];
			const pill = card1.find('bases-plus-cal-item-pill');
			pill.bubble('click', { target: pill });
			const picker = valuePicker();
			picker.type('감춘 카드');
			// 다른 곳에서 B 가 완료로 바뀌었다 — 그 값이 노트에 이미 적혀 있다.
			mounted.frontmatter[b.file.path] = { status: '완료' };
			mounted.view.data = new BasesQueryResult([a, b], mounted.properties, [kbGroup('진행중', [a]), kbGroup('완료', [b])]);
			mounted.view.onDataUpdated();
			check('칸반 감춘 카드 — (전제) 그 카드 요소가 감춰졌다', isHidden(card1));
			check('칸반 감춘 카드 — 칸이 쓰지 않고 닫힌다', !picker.shown);
			picker.key('Enter');
			picker.inputEl.blur();
			await wait();
			check('칸반 감춘 카드 — 다른 곳에서 바뀐 값을 친 글로 덮지 않는다', mounted.frontmatter[b.file.path].status === '완료' && mounted.frontmatter[a.file.path].status === '진행중',
				JSON.stringify(mounted.frontmatter));
			mounted.view.unload();
		}
	}

	console.log('\n[328] 값 고르기 — 태그는 `#` 없이 쓴다');
	for (const view of VIEWS) {
		resetStubs();
		const mounted = await mountCardBoth(view, [['M', { 'note.tags': listValue(['#할일']) }], ['P', { 'note.tags': listValue(['#완료']) }]],
			{ listProperty: 'note.tags' }, { types: { tags: 'tags' } });
		const path = mounted.entries[0].file.path;
		mounted.frontmatter[path] = { tags: ['할일'] };
		const pill = mounted.cardEl(0).find('bases-plus-cal-item-pill');
		pill.bubble('click', { target: pill, button: 0 });
		const picker = valuePicker();
		const done = picker.items.find((item) => item.title === '#완료');
		check(`${view} — (전제) 후보는 코어처럼 # 이 붙어 온다`, !!done, JSON.stringify(picker.items.map((item) => item.title)));
		if (done) done.click();
		await wait();
		check(`${view} — 고른 태그를 # 없이 쓴다`, JSON.stringify(mounted.frontmatter[path].tags) === '["완료"]', JSON.stringify(mounted.frontmatter[path]));
		pill.bubble('click', { target: pill, button: 0 });
		const typing = valuePicker();
		typing.type('#새태그');
		typing.key('Enter');
		await wait();
		check(`${view} — 친 태그의 # 도 뗀다`, JSON.stringify(mounted.frontmatter[path].tags) === '["새태그"]', JSON.stringify(mounted.frontmatter[path]));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 숫자로 적힌 노트에 친 숫자는 숫자로 쓴다(D18 — 값의 형태). 목록이면 배열이다.
		for (const [label, value, raw, typed, want] of [['숫자', numberValue(1), 1, '7', 7], ['목록', listValue(['a']), ['a'], 'c', ['c']]]) {
			for (const view of VIEWS) {
				resetStubs();
				const mounted = await mountCardBoth(view, [['M', { 'note.완료': value }]], { listProperty: 'note.완료' });
				mounted.frontmatter[mounted.entries[0].file.path] = { 완료: raw };
				const pill = mounted.cardEl(0).find('bases-plus-cal-item-pill');
				pill.bubble('click', { target: pill, button: 0 });
				const picker = valuePicker();
				picker.type(typed);
				picker.key('Enter');
				await wait();
				const got = mounted.frontmatter[mounted.entries[0].file.path].완료;
				check(`${view} · ${label} — 친 값을 ${label} 형태로 쓴다`, JSON.stringify(got) === JSON.stringify(want) && typeof got === typeof want, `${JSON.stringify(got)} (${typeof got})`);
				mounted.view.unload();
			}
		}
	}

	resetStubs();
	{
		// 칸반 — 칸 안의 누름은 카드 끌기가 아니다. 글자를 끌어 고르는 손짓이 카드를 다른 열로 옮기면 안 된다.
		const a = kbEntry('A', '진행중');
		const b = kbEntry('B', '완료');
		const mounted = await mountKanban([a, b], [kbGroup('진행중', [a]), kbGroup('완료', [b])], { listProperty: 'note.status' });
		layoutBoard(mounted.containerEl);
		const pill = kbCards(kbColumns(mounted.containerEl)[0])[0].find('bases-plus-cal-item-pill');
		pill.bubble('click', { target: pill });
		const picker = valuePicker();
		const rootEl = mounted.containerEl.find('bases-plus-view');
		picker.inputEl.bubble('pointerdown', { pointerId: 3202, button: 0, clientX: 10, clientY: 60 });
		rootEl.dispatch('pointermove', { pointerId: 3202, clientX: 260, clientY: 60 });
		rootEl.dispatch('pointerup', { pointerId: 3202, clientX: 260, clientY: 60 });
		await wait();
		check('칸반 — 새 값 칸 안의 누름은 카드 끌기가 아니다', mounted.frontmatter[a.file.path] === undefined, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}

	console.log('\n[322] 카드 속성 줄 — 글·숫자도 그 자리 입력으로 고친다 (요구 12 · 팀 결정 3)');
	for (const view of VIEWS) {
		resetStubs();
		{
			const mounted = await mountCardBoth(view, [['M', {
				'note.memo': textValue('처음 글'),
				'note.priority': numberValue(3),
				'note.ref': linkValue('[[다른 노트]]', '다른 노트'),
			}]], {}, { properties: ['file.name', 'note.memo', 'note.priority', 'note.ref'], types: { memo: 'text', priority: 'number', ref: 'text' } });
			const path = mounted.entries[0].file.path;
			mounted.frontmatter[path] = { memo: '처음 글', priority: 3, ref: '[[다른 노트]]' };
			const rowFor = (name) => mounted.cardEl(0).findAll('bases-plus-cal-item-prop').filter((el) => !isHidden(el))
				.find((el) => el.find('bases-plus-cal-prop-name').text === name);

			check(`${view} — 글·숫자 줄에 고치는 표식이 붙는다`, rowFor('memo').hasClass('is-editable') && rowFor('priority').hasClass('is-editable'));

			const modalsBefore = Modal.instances.length;
			rowFor('memo').find('bases-plus-cal-prop-value').bubble('click', { target: rowFor('memo').find('bases-plus-cal-prop-value'), button: 0 });
			const memoEditor = rowFor('memo').find('bases-plus-cell-textarea');
			check(`${view} — 글 줄을 누르면 그 자리에 글 입력이 뜬다(지금 값이 들어 있다)`, !!memoEditor && memoEditor.value === '처음 글');
			// 달력은 세울 때 이미 모달 하나를 만들어 둔다 — 누름 전후의 수로 본다.
			check(`${view} — 고치는 누름이 열기로 새지 않는다`, Modal.instances.length === modalsBefore && mounted.opened.tabs.length === 0, JSON.stringify([modalsBefore, Modal.instances.length, mounted.opened.tabs.length]));
			memoEditor.value = '고친 글';
			memoEditor.dispatch('keydown', { key: 'Enter' });
			await wait();
			check(`${view} — Enter 로 글이 저장된다`, mounted.frontmatter[path].memo === '고친 글', JSON.stringify(mounted.frontmatter[path]));

			rowFor('priority').find('bases-plus-cal-prop-value').bubble('click', { target: rowFor('priority').find('bases-plus-cal-prop-value'), button: 0 });
			const numberEditor = rowFor('priority').find('bases-plus-cell-input');
			check(`${view} — 숫자 줄은 숫자 입력이다`, !!numberEditor && numberEditor.attrs.type === 'number', numberEditor && numberEditor.attrs.type);
			numberEditor.value = '8';
			numberEditor.dispatch('blur');
			await wait();
			check(`${view} — 숫자로 저장된다`, mounted.frontmatter[path].priority === 8, JSON.stringify(mounted.frontmatter[path]));

			// 링크 글자 위 누름은 링크를 따라간다 — 고치기로 새면 카드 안 링크가 안 열린다(표 칸과 같은 규칙).
			const linkEl = rowFor('ref').find('internal-link');
			linkEl.bubble('click', { target: linkEl, button: 0 });
			check(`${view} — 링크 글자를 누르면 편집기가 뜨지 않는다`, !rowFor('ref').find('bases-plus-cell-textarea') && !rowFor('ref').find('bases-plus-cell-input'));
			mounted.view.unload();
		}
	}

	resetStubs();
	{
		// 칸반 — 편집기 안의 누름은 카드 끌기가 아니다.
		const a = makeEntry('A', { 'file.file': fileValue('A'), 'note.status': textValue('진행중'), 'note.memo': textValue('글') });
		const b = kbEntry('B', '완료');
		const mounted = await mountKanban([a, b], [kbGroup('진행중', [a]), kbGroup('완료', [b])], {}, { properties: ['file.name', 'note.memo'], types: Object.assign({}, KB_TYPES, { memo: 'text' }) });
		layoutBoard(mounted.containerEl);
		const valueEl = kbCards(kbColumns(mounted.containerEl)[0])[0].find('bases-plus-cal-prop-value');
		valueEl.bubble('click', { target: valueEl });
		const editor = valueEl.find('bases-plus-cell-textarea');
		const rootEl = mounted.containerEl.find('bases-plus-view');
		editor.bubble('pointerdown', { pointerId: 3203, button: 0, clientX: 10, clientY: 60 });
		rootEl.dispatch('pointermove', { pointerId: 3203, clientX: 260, clientY: 60 });
		rootEl.dispatch('pointerup', { pointerId: 3203, clientX: 260, clientY: 60 });
		await wait();
		check('칸반 — 글 편집기 안의 누름은 카드 끌기가 아니다', mounted.frontmatter[a.file.path] === undefined || mounted.frontmatter[a.file.path].status === undefined, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}
}

// ── 1.2 칸반 다듬기 — 보드 (요구 13 열 폭 · 17 열 차례 · 15·20 열 색) ─────────────────────────────
async function kanbanBoardTests() {
	console.log('\n[323] 칸반 — 열 경계를 끌어 모든 열을 같은 폭으로 정하고 base 에 저장한다 (1.2 요구 13 · 마스터 답 5번 ⓐ)');
	resetStubs();
	{
		const a = kbEntry('A', '진행중');
		const b = kbEntry('B', '완료');
		const mounted = await mountKanban([a, b], [kbGroup('진행중', [a]), kbGroup('완료', [b])]);
		layoutBoard(mounted.containerEl);
		const rootEl = mounted.containerEl.find('bases-plus-view');
		const widthVar = () => rootEl.style['--bases-plus-kb-col-width'];
		const handles = kbColumns(mounted.containerEl).map((el) => el.find('bases-plus-kb-col-resizer'));

		check('열마다 폭 손잡이가 있고 표 열 폭 손잡이와 같은 클래스다', handles.length === 2 && handles.every((el) => !!el && el.hasClass('bases-plus-th-resizer')));
		check('기본은 저장값도 폭 변수도 없다(CSS 기본 그대로 · 팀 결정 1)', mounted.config.stored.columnWidth === undefined && !widthVar(), String(widthVar()));

		// layoutBoard 의 열 상자 폭은 220 이다(left..right-20). 첫 열 경계를 오른쪽으로 80 끈다.
		// 누르고 떼기만 한 손잡이는 저장하지 않는다 — 한 번 누른 base 가 그 폭으로 굳으면 팀 결정 1 위반이다.
		handles[0].bubble('pointerdown', { pointerId: 3300, button: 0, clientX: 220, clientY: 20 });
		rootEl.dispatch('pointerup', { pointerId: 3300, clientX: 220, clientY: 20 });
		check('움직이지 않고 떼면 저장값이 없다', mounted.config.stored.columnWidth === undefined && !widthVar(), JSON.stringify([mounted.config.stored.columnWidth, widthVar()]));
		// config.set 을 부르는 것만으로 `.base`(임베드면 호스트 노트)가 다시 쓰일 수 있다 — 부른 횟수를 센다.
		let sets = 0;
		const realSet = mounted.config.set;
		mounted.config.set = (key, value) => { sets++; return realSet(key, value); };
		handles[0].dispatch('dblclick');
		mounted.config.set = realSet;
		check('저장값이 없을 때 두 번 눌러도 base 를 쓰지 않는다', mounted.config.stored.columnWidth === undefined && sets === 0, String(sets));

		handles[0].bubble('pointerdown', { pointerId: 3301, button: 0, clientX: 220, clientY: 20 });
		check('누르면 손잡이가 활성이고 뷰 루트가 캡처를 쥔다', handles[0].hasClass('is-active') && rootEl.captured === 3301);
		rootEl.dispatch('pointermove', { pointerId: 3301, clientX: 300, clientY: 20 });
		check('끄는 동안 모든 열의 폭 변수가 함께 바뀐다(저장은 아직)', widthVar() === '300px' && mounted.config.stored.columnWidth === undefined, String(widthVar()));
		rootEl.dispatch('pointerup', { pointerId: 3301, clientX: 300, clientY: 20 });
		check('놓으면 한 번 저장한다', mounted.config.stored.columnWidth === 300, JSON.stringify(mounted.config.stored.columnWidth));
		check('놓으면 손잡이가 꺼지고 캡처를 놓는다', !handles[0].hasClass('is-active') && rootEl.captured === null);
		mounted.view.onDataUpdated();
		check('다시 그려도 저장한 폭이다', widthVar() === '300px');
		check('폭 끌기는 카드도 열 차례도 건드리지 않는다', mounted.config.stored.manualOrder === undefined && mounted.config.stored.groupOrder === undefined && Object.keys(mounted.frontmatter).length === 0);

		handles[1].bubble('pointerdown', { pointerId: 3302, button: 0, clientX: 500, clientY: 20 });
		rootEl.dispatch('pointermove', { pointerId: 3302, clientX: -900, clientY: 20 });
		check('좁히면 하한(160)에서 멈춘다', widthVar() === '160px', String(widthVar()));
		rootEl.dispatch('pointermove', { pointerId: 3302, clientX: 5000, clientY: 20 });
		check('넓히면 상한(640)에서 멈춘다', widthVar() === '640px', String(widthVar()));
		rootEl.dispatch('pointercancel', { pointerId: 3302 });
		check('끊기면 저장하지 않고 저장된 폭으로 돌아간다', widthVar() === '300px' && mounted.config.stored.columnWidth === 300, String(widthVar()));

		handles[0].dispatch('dblclick');
		check('두 번 누르면 기본 폭으로 — 저장값을 지운다', (mounted.config.stored.columnWidth === null || mounted.config.stored.columnWidth === undefined) && !widthVar(), JSON.stringify([mounted.config.stored.columnWidth, widthVar()]));

		mounted.config.set('columnWidth', 'abc');
		mounted.view.onDataUpdated();
		check('손으로 고친 이상한 값은 기본으로 읽는다', !widthVar(), String(widthVar()));
		mounted.config.set('columnWidth', 9999);
		mounted.view.onDataUpdated();
		check('범위 밖 값은 범위 안으로 읽는다', widthVar() === '640px', String(widthVar()));
		mounted.view.unload();
	}

	console.log('\n[324] 칸반 — 열 머리를 끌면 옵션 없이 바로 열 차례가 바뀌고 저장된다 (1.2 요구 17 · 팀 결정 5)');
	resetStubs();
	{
		const a = kbEntry('A', '진행중');
		const b = kbEntry('B', '대기');
		const c = kbEntry('C', '완료');
		// 열 셋 + 카드가 없는 원본 그룹(보류) — 빈 열도 끌어 놓은 자리를 지켜야 한다.
		const mounted = await mountKanban([a, b, c], [kbGroup('진행중', [a]), kbGroup('대기', [b]), kbGroup('완료', [c]), kbGroup('보류', [])]);
		layoutBoard(mounted.containerEl);
		const rootEl = mounted.containerEl.find('bases-plus-view');
		const names = () => kbColumns(mounted.containerEl).map(kbColumnName).join('|');
		const headOf = (i) => kbColumns(mounted.containerEl)[i].find('bases-plus-kb-colhead');

		check('(전제) 툴바 차례다', names() === '진행중|대기|완료|보류', names());

		headOf(0).bubble('pointerdown', { pointerId: 3401, button: 0, clientX: 40, clientY: 20 });
		rootEl.dispatch('pointermove', { pointerId: 3401, clientX: 41, clientY: 20 });
		rootEl.dispatch('pointerup', { pointerId: 3401, clientX: 41, clientY: 20 });
		check('3px 안의 누름은 끌기가 아니다 — 저장하지 않는다', mounted.config.stored.groupOrder === undefined && mounted.config.stored.groupOrderEnabled === undefined);

		// 첫 열(진행중)을 셋째 열 가운데 너머(x 600)로 끈다 — 완료 뒤로 간다.
		headOf(0).bubble('pointerdown', { pointerId: 3402, button: 0, clientX: 40, clientY: 20 });
		rootEl.dispatch('pointermove', { pointerId: 3402, clientX: 300, clientY: 20 });
		const indicator = mounted.containerEl.find('bases-plus-kb-col-drop');
		check('끄는 동안 세로 표시자가 선다(표 열 머리 표시자와 같은 클래스)', !!indicator && indicator.hasClass('is-active') && indicator.hasClass('bases-plus-column-drop'));
		check('끄는 열이 물든다', kbColumns(mounted.containerEl)[0].hasClass('is-being-dragged'));
		rootEl.dispatch('pointermove', { pointerId: 3402, clientX: 600, clientY: 20 });
		rootEl.dispatch('pointerup', { pointerId: 3402, clientX: 600, clientY: 20 });
		await wait();
		check('놓으면 그 차례로 선다', names() === '대기|완료|진행중|보류', names());
		check('보이는 열 전부의 차례를 저장하고 수동 차례를 켠다(표의 그룹 수동 순서와 같은 키)',
			JSON.stringify(mounted.config.stored.groupOrder) === '["대기","완료","진행중","보류"]' && mounted.config.stored.groupOrderEnabled === true,
			JSON.stringify([mounted.config.stored.groupOrder, mounted.config.stored.groupOrderEnabled]));
		check('열 끌기는 노트를 건드리지 않는다', Object.keys(mounted.frontmatter).length === 0, JSON.stringify(mounted.frontmatter));

		// 빈 열(보류)을 맨 앞으로 — 계획 층이 빈 그룹을 지워도 끌어 놓은 자리에 선다.
		layoutBoard(mounted.containerEl);
		headOf(3).bubble('pointerdown', { pointerId: 3403, button: 0, clientX: 760, clientY: 20 });
		rootEl.dispatch('pointermove', { pointerId: 3403, clientX: 700, clientY: 20 });
		rootEl.dispatch('pointermove', { pointerId: 3403, clientX: 5, clientY: 20 });
		rootEl.dispatch('pointerup', { pointerId: 3403, clientX: 5, clientY: 20 });
		await wait();
		check('카드가 없는 열도 끌어 놓은 자리에 선다', names() === '보류|대기|완료|진행중', names());
		mounted.view.onDataUpdated();
		check('다시 그려도 그 차례다', names() === '보류|대기|완료|진행중', names());

		// + 위의 누름은 열 끌기가 아니다 — 그 열에 새 노트를 만든다.
		layoutBoard(mounted.containerEl);
		const addEl = kbColumns(mounted.containerEl)[1].find('bases-plus-group-add');
		addEl.bubble('pointerdown', { pointerId: 3404, button: 0, clientX: 450, clientY: 20 });
		rootEl.dispatch('pointermove', { pointerId: 3404, clientX: 900, clientY: 20 });
		rootEl.dispatch('pointerup', { pointerId: 3404, clientX: 900, clientY: 20 });
		check('+ 에서 시작한 누름은 열을 옮기지 않는다', names() === '보류|대기|완료|진행중', names());

		const before = Menu.instances.length;
		headOf(0).dispatch('contextmenu');
		const menu = Menu.instances[before];
		check('열 머리 우클릭에 "툴바 정렬 차례로 되돌리기" 가 있다', !!menu && menu.items.length === 1 && menu.items[0].title === 'Reset to toolbar order' && !menu.items[0].disabled,
			JSON.stringify(menu && menu.items.map((item) => [item.title, item.disabled])));
		menu.items[0].click();
		await wait();
		check('누르면 툴바 차례로 돌아가고 저장값을 지운다', names() === '진행중|대기|완료|보류' && mounted.config.stored.groupOrderEnabled === false && mounted.config.stored.groupOrder == null,
			JSON.stringify([names(), mounted.config.stored.groupOrderEnabled, mounted.config.stored.groupOrder]));
		headOf(0).dispatch('contextmenu');
		const idle = Menu.instances[Menu.instances.length - 1];
		check('끌어 정한 차례가 없으면 그 항목은 흐리다', !!idle && idle.items[0].disabled === true);

		// Esc 는 원위치 — 저장하지 않는다.
		layoutBoard(mounted.containerEl);
		headOf(0).bubble('pointerdown', { pointerId: 3405, button: 0, clientX: 40, clientY: 20 });
		rootEl.dispatch('pointermove', { pointerId: 3405, clientX: 600, clientY: 20 });
		rootEl.dispatch('pointercancel', { pointerId: 3405 });
		rootEl.dispatch('pointerup', { pointerId: 3405, clientX: 600, clientY: 20 });
		check('끊긴 끌기는 저장하지 않는다', names() === '진행중|대기|완료|보류' && mounted.config.stored.groupOrderEnabled === false);
		mounted.view.unload();
	}

	console.log('\n[325] 칸반 — 열 머리 팔레트 단추로 그 열 값의 색을 고르고 열 배경을 옅게 칠한다 (1.2 요구 15·20 · 리드 추천안)');
	resetStubs();
	{
		const a = kbEntry('A', '진행중');
		const b = kbEntry('B', '완료');
		const mounted = await mountKanban([a, b], [kbGroup('진행중', [a]), kbGroup('완료', [b])]);
		layoutBoard(mounted.containerEl);
		const rootEl = mounted.containerEl.find('bases-plus-view');
		const col = (i) => kbColumns(mounted.containerEl)[i];
		const palette = (i) => col(i).find('bases-plus-kb-palette');
		const strip = (i) => col(i).find('bases-plus-kb-swatches');
		const swatches = (i) => strip(i).children;

		check('열마다 색 단추가 머리 안 + 앞에 있다', [0, 1].every((i) => !!palette(i) && palette(i).parent === col(i).find('bases-plus-kb-colhead') &&
			palette(i).parent.children.indexOf(palette(i)) < palette(i).parent.children.indexOf(col(i).find('bases-plus-group-add'))));
		check('기본은 칠하지 않고 색 줄도 접혀 있다(팀 결정 1)', [0, 1].every((i) => !col(i).hasClass('is-colored') && isHidden(strip(i))) && mounted.config.stored.columnColors === undefined);
		check('색 줄은 머리 바로 아래 카드 자리 위에 있다', col(0).children.indexOf(strip(0)) < col(0).children.indexOf(col(0).find('bases-plus-kb-cards')) &&
			col(0).children.indexOf(strip(0)) > col(0).children.indexOf(col(0).find('bases-plus-kb-colhead')));

		// 색 단추의 누름은 열 끌기가 아니다.
		palette(0).bubble('pointerdown', { pointerId: 3501, button: 0, clientX: 180, clientY: 20 });
		rootEl.dispatch('pointermove', { pointerId: 3501, clientX: 600, clientY: 20 });
		rootEl.dispatch('pointerup', { pointerId: 3501, clientX: 600, clientY: 20 });
		check('색 단추의 누름은 열을 옮기지 않는다', mounted.config.stored.groupOrder === undefined);

		palette(0).bubble('click', { target: palette(0) });
		// 색 줄은 "색 없음" + 막대 색 대화상자와 같은 고르기(팔레트 아홉 + 직접 고르기 줄)다.
		check('누르면 그 열에만 색 줄이 펼쳐진다 — 색 없음 + 팔레트 아홉 + 직접 고르기 줄', !isHidden(strip(0)) && isHidden(strip(1)) && swatches(0).length === 11 &&
			swatches(0)[0].getAttr('data-slot') === 'none' && swatches(0)[9].getAttr('data-slot') === '9' && swatches(0)[10].hasClass('bases-plus-kb-swatch-custom') &&
			!!swatches(0)[10].find('bases-plus-bar-color-custom'), String(swatches(0).length));
		check('지금은 "색 없음" 이 골라져 있다', swatches(0)[0].hasClass('is-selected') && !swatches(0)[2].hasClass('is-selected'));
		check('스와치 색은 팔레트 변수다(막대 색 대화상자와 같은 그리기)', swatches(0)[2].style.backgroundColor === 'var(--bases-plus-series-2)', String(swatches(0)[2].style.backgroundColor));
		check('누름이 열기로 새지 않는다', Modal.instances.length === 0 && mounted.opened.tabs.length === 0);

		swatches(0)[2].bubble('click', { target: swatches(0)[2] });
		check('고르면 저장하고 색 줄을 접는다', JSON.stringify(mounted.config.stored.columnColors) === '{"진행중":2}' && isHidden(strip(0)), JSON.stringify(mounted.config.stored.columnColors));
		check('그 열의 배경을 그 색으로 칠한다(다른 열은 그대로)', col(0).hasClass('is-colored') && col(0).style['--bases-plus-kb-col-color'] === 'var(--bases-plus-series-2)' && !col(1).hasClass('is-colored'),
			String(col(0).style['--bases-plus-kb-col-color']));
		check('노트는 건드리지 않는다(색은 base 에 저장된다)', Object.keys(mounted.frontmatter).length === 0);

		palette(0).bubble('click', { target: palette(0) });
		check('다시 펼치면 고른 색이 골라져 있다', swatches(0)[2].hasClass('is-selected') && !swatches(0)[0].hasClass('is-selected'));
		palette(0).bubble('click', { target: palette(0) });
		check('단추를 다시 누르면 접힌다', isHidden(strip(0)));

		palette(0).bubble('click', { target: palette(0) });
		swatches(0)[0].bubble('click', { target: swatches(0)[0] });
		check('"색 없음" 을 고르면 칠을 거두고 저장값을 지운다', !col(0).hasClass('is-colored') && mounted.config.stored.columnColors == null, JSON.stringify(mounted.config.stored.columnColors));

		mounted.config.set('columnColors', { 완료: '#ABC', 진행중: 99 });
		mounted.view.onDataUpdated();
		check('손으로 고친 값 — hex 는 펴서 쓰고 범위 밖 번호는 버린다', col(1).style['--bases-plus-kb-col-color'] === '#aabbcc' && !col(0).hasClass('is-colored'), String(col(1).style['--bases-plus-kb-col-color']));

		// 직접 고르기 — 막대 색 대화상자와 같은 `ColorComponent` 칸. 고른 hex 를 그 열의 색으로 저장한다.
		palette(1).bubble('click', { target: palette(1) });
		const custom = strip(1).find('bases-plus-bar-color-custom');
		const colorInput = custom ? custom.children.find((el) => el.tag === 'input') : null;
		check('직접 고르기 칸이 있고 지금 고른 hex 가 골라져 있다', !!colorInput && custom.hasClass('is-selected') && colorInput.value === '#aabbcc', colorInput && colorInput.value);
		colorInput.value = '#336699';
		colorInput.dispatch('change');
		check('직접 고른 색을 그 열의 색으로 저장하고 칠한다', mounted.config.stored.columnColors.완료 === '#336699' && col(1).style['--bases-plus-kb-col-color'] === '#336699' && isHidden(strip(1)),
			JSON.stringify(mounted.config.stored.columnColors));
		mounted.view.unload();
	}

	console.log('\n[330] 칸반 — 카드 색은 열 색을 따르고 `Color by` 는 칸반에 없다');
	resetStubs();
	{
		const a = kbEntry('A', '진행중');
		const b = kbEntry('B', '완료');
		// 1.2 까지 저장된 카드 색 설정이 있는 base — 칸반은 읽지도 쓰지도 않는다.
		const stored = { colorBy: 'note.status', barColors: { 진행중: 5 }, defaultColor: 3, columnColors: { 진행중: 1 } };
		const mounted = await mountKanban([a, b], [kbGroup('진행중', [a]), kbGroup('완료', [b])], stored);
		let sets = 0;
		const realSet = mounted.config.set;
		mounted.config.set = (key, value) => { sets++; return realSet(key, value); };
		mounted.view.onDataUpdated();
		const cards = kbColumns(mounted.containerEl).map((el) => kbCards(el)[0]);
		// 옵션은 묶음(1.2 요구 29)으로 서므로 펴서 본다 — 묶음 안에 숨은 `Color by` 도 잡게.
		const options = flatOptions(mounted.registration.options(makeConfig()));

		check('뷰 옵션에 Color by 가 없다', !options.some((option) => option.key === 'colorBy'), options.map((option) => option.key).join(','));
		check('카드는 따로 칠하지 않는다 — 저장된 Color by·기본 색이 있어도 카드 색 클래스·변수가 없다',
			cards.every((card) => !card.hasClass('is-tinted') && !card.hasClass('is-band') && !card.style['--bases-plus-kb-color']),
			JSON.stringify(cards.map((card) => [card.hasClass('is-tinted'), card.style['--bases-plus-kb-color']])));
		check('카드는 열 색을 물려받는다 — 칠한 열만 색 변수를 갖는다', kbColumns(mounted.containerEl)[0].hasClass('is-colored') &&
			kbColumns(mounted.containerEl)[0].style['--bases-plus-kb-col-color'] === 'var(--bases-plus-series-1)' && !kbColumns(mounted.containerEl)[1].hasClass('is-colored'));
		check('쓰던 저장값은 그대로 두고 쓰지 않는다', sets === 0 && mounted.config.stored.colorBy === 'note.status' && mounted.config.stored.defaultColor === 3, String(sets));
		mounted.config.set = realSet;
		mounted.view.unload();
	}

	console.log('\n[331] 칸반 — 카드 높이 옵션: 좁게 · 보통(기본, 새 여유 값) · 넓게');
	resetStubs();
	{
		const a = kbEntry('A', '진행중');
		const mounted = await mountKanban([a], [kbGroup('진행중', [a])]);
		const option = flatOptions(mounted.registration.options(makeConfig())).find((item) => item.key === 'cardHeight');
		const rootEl = mounted.containerEl.find('bases-plus-view');

		check('세 갈래이고 기본은 보통이다', !!option && Object.keys(option.options).join('|') === 'compact|medium|large' && option.default === 'medium',
			option && JSON.stringify([Object.keys(option.options), option.default]));
		check('제목 줄 바로 뒤에 선다', (() => { const keys = flatOptions(mounted.registration.options(makeConfig())).map((item) => item.key); return keys.indexOf('cardHeight') === keys.indexOf('titleLines') + 1; })());
		check('기본(저장값 없음)은 보통 — 좁게·넓게 클래스가 없다', !rootEl.hasClass('is-card-compact') && !rootEl.hasClass('is-card-large'));
		for (const [value, compact, large] of [['compact', true, false], ['large', false, true], ['모르는 값', false, false], ['medium', false, false]]) {
			mounted.config.set('cardHeight', value);
			mounted.view.onDataUpdated();
			check(`카드 높이 ${value} — 좁게 ${compact} · 넓게 ${large}`, rootEl.hasClass('is-card-compact') === compact && rootEl.hasClass('is-card-large') === large);
		}
		/*
		 * 단계는 **여백과 간격으로만** 나눈다 — 최소 높이를 걸면 내용이 위에 붙고 아래만 비었다. 노드 검사에는
		 * 레이아웃이 없어 styles.css 의 선언을 읽어 잠근다(단계별 변수와 카드 규칙이 그 변수를 쓰는지).
		 */
		const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
		const block = (selector) => { const at = css.indexOf(`${selector} {`); return at === -1 ? '' : css.slice(at, css.indexOf('}', at)); };
		const vars = (text) => ['pad-y', 'pad-x', 'gap', 'row-gap'].map((name) => (text.match(new RegExp(`--bases-plus-kb-card-${name}:\\s*([^;]+);`)) || [])[1] || null);
		check('카드 높이 단계에 최소 높이가 없다', css.indexOf('--bases-plus-kb-card-min') === -1 && block('.bases-plus-kb-card').indexOf('min-height') === -1);
		check('보통(기본) — 여백 12 · 제목–속성 6 · 속성 줄 사이 4', JSON.stringify(vars(block('.bases-plus-view.is-kanban'))) === JSON.stringify(['var(--size-4-3)', 'var(--size-4-3)', 'var(--size-2-3)', 'var(--size-2-2)']),
			JSON.stringify(vars(block('.bases-plus-view.is-kanban'))));
		check('좁게 — 여백 8 · 4 · 2', JSON.stringify(vars(block('.bases-plus-view.is-kanban.is-card-compact'))) === JSON.stringify(['var(--size-4-2)', 'var(--size-4-2)', 'var(--size-2-2)', 'var(--size-2-1)']),
			JSON.stringify(vars(block('.bases-plus-view.is-kanban.is-card-compact'))));
		check('넓게 — 위아래 16 · 8 · 6(좌우는 보통 그대로)', JSON.stringify(vars(block('.bases-plus-view.is-kanban.is-card-large'))) === JSON.stringify(['var(--size-4-4)', null, 'var(--size-4-2)', 'var(--size-2-3)']),
			JSON.stringify(vars(block('.bases-plus-view.is-kanban.is-card-large'))));
		// 열 색 비율 · 끌리는 카드는 열보다 한 단 진하게.
		check('칠한 열은 열 색 18% · 칠한 열의 끌리는 카드는 30%', /--bases-plus-kb-col-color\) 18%, var\(--background-primary-alt\)/.test(block('.bases-plus-kb-column.is-colored,\n.bases-plus-kb-column.is-colored > .bases-plus-kb-colhead')) &&
			/--bases-plus-kb-col-color\) 30%/.test(block('.bases-plus-kb-column.is-colored .bases-plus-kb-card.is-being-dragged')));
		check('카드와 속성 목록이 그 변수를 쓴다', /gap:\s*var\(--bases-plus-kb-card-gap\)/.test(block('.bases-plus-kb-card')) && /row-gap:\s*var\(--bases-plus-kb-card-row-gap\)/.test(block('.bases-plus-kb-card-props')));
		mounted.view.unload();
	}
}

// ── 한글화 (i18n) ───────────────────────────────────────────────────────────────
const SRC_DIR = require('path').join(__dirname, '..', 'src');

/** `src` 아래 모든 `.ts` 를 읽는다 — 사전과 호출부를 소스에서 직접 대조한다. */
function srcFiles(dir) {
	const fs = require('fs');
	const path = require('path');
	const out = [];
	for (const name of fs.readdirSync(dir || SRC_DIR)) {
		const at = path.join(dir || SRC_DIR, name);
		if (fs.statSync(at).isDirectory()) out.push(...srcFiles(at));
		else if (name.endsWith('.ts')) out.push(at);
	}
	return out;
}

const readSrc = (file) => require('fs').readFileSync(file, 'utf8');
const QUOTED = /'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g;

/** `t(...)` 에 넘긴 원문들. 삼항(`t(a ? 'A' : 'B')`)도 양쪽을 다 걷는다. */
function translatedLiterals(text) {
	const out = [];
	const calls = /(^|[^A-Za-z0-9_$.])t\(([^)]{0,400}?)\)/g;
	let call;
	while ((call = calls.exec(text)) !== null) {
		let quoted;
		QUOTED.lastIndex = 0;
		while ((quoted = QUOTED.exec(call[2])) !== null) out.push(quoted[1] !== undefined ? quoted[1] : quoted[2]);
	}
	return out;
}

/** 사전에 실린 원문 키. `'긴 키': 값` 과 `Key: 값` 두 형태를 다 읽는다. */
function dictionaryKeys() {
	const text = readSrc(require('path').join(SRC_DIR, 'shared', 'i18n.ts'));
	const block = text.slice(text.indexOf('const KO: Record<string, string> = {'), text.indexOf('\nDICTIONARIES.ko = KO;'));
	const keys = [];
	for (const line of block.split('\n')) {
		const match = /^\t(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|([A-Za-z][A-Za-z0-9]*)):/.exec(line);
		if (match) keys.push((match[1] !== undefined ? match[1] : match[2] !== undefined ? match[2] : match[3]).replace(/\\'/g, "'"));
	}
	return keys;
}

async function i18nTests() {
	console.log('\n[98] 한글화 — 사전 커버리지 (소스 대조)');
	resetStubs();
	{
		const files = srcFiles();
		const keys = dictionaryKeys();
		const sources = files.map(readSrc);
		const all = sources.join('\n');

		check('사전이 실려 있다', keys.length > 80, String(keys.length));

		// ① 옮기라고 부른 원문은 전부 사전에 있어야 한다 — 없으면 그 자리만 조용히 영어로 남는다.
		const missing = [];
		files.forEach((file, index) => {
			for (const literal of translatedLiterals(sources[index])) {
				if (keys.indexOf(literal) === -1) missing.push(`${require('path').basename(file)}: ${literal}`);
			}
		});
		check('사전에 없는 원문 0건', missing.length === 0, missing.slice(0, 4).join(' | '));

		/*
		 * ② 죽은 사전 항목 0건. 선택지·안내처럼 **변수를 거쳐 옮겨지는 원문**은 ①이 못 잡는데,
		 * 이 검사가 그 자리를 대신 지킨다 — 사전 키의 글자가 소스와 한 자라도 다르면 여기서 걸린다.
		 */
		const dead = keys.filter((key) => all.indexOf(key) === -1);
		check('소스에 없는 사전 항목 0건', dead.length === 0, dead.slice(0, 4).join(' | '));

		/*
		 * ③ **빠뜨린 문구 0건.** ①은 옮기라고 부른 자리만 본다 — 새 문구를 쓰면서 `t()` 를 아예 안 부르면
		 * ①·②가 못 잡는다(실제로 모달 안내 한 줄이 그렇게 남아 있었다). 화면에 글자를 붙이는 자리에
		 * 영어 원문이 바로 들어가 있으면 여기서 걸린다.
		 */
		const SINKS = /(?:\btext:|\.setText\(|'aria-label':|\.setName\(|\.setDesc\(|\.setTitle\(|new Notice\(|\bdisplayName:|\bplaceholder:)\s*('((?:[^'\\]|\\.)*)')/g;
		const bare = [];
		files.forEach((file, index) => {
			let hit;
			SINKS.lastIndex = 0;
			while ((hit = SINKS.exec(sources[index])) !== null) {
				// 글자가 없는 값(기호·빈 문자열)은 옮길 것이 없다.
				// 아이콘 이름은 화면 글자가 아니다 — 속성 유형 표의 `text: 'lucide-text'` 가 그 자리다.
				if (/[A-Za-z]/.test(hit[2]) && hit[2].indexOf('lucide-') !== 0) bare.push(`${require('path').basename(file)}: ${hit[2].slice(0, 40)}`);
			}
		});
		check('옮기지 않고 박아 넣은 문구 0건', bare.length === 0, bare.slice(0, 4).join(' | '));

		// ④ 저장 값은 번역하지 않는다 — 사전에 실린 것은 화면 글자뿐이어야 한다.
		const storedValues = ['always', 'hover', 'auto', 'break', 'connect', 'month', 'week', 'names', 'values', 'modal', 'tab', 'window', 'pages', 'group-top', 'group-pages'];
		check('저장 값이 사전에 없다', storedValues.every((value) => keys.indexOf(value) === -1));
	}

	console.log('\n[99] 한글화 — 한국어 화면 (표본 렌더)');
	resetStubs();
	{
		stub.setLanguage('ko');

		const { app } = makeApp('visible');
		const table = await mount(app, [makeEntry('Note A')]);
		const grouped = table.registration.options(table.config);
		const options = flatOptions(grouped);
		const names = options.map((option) => option.displayName);

		check('뷰 이름이 한글이다', table.registration.name === '플러스 표', table.registration.name);
		check('뷰 옵션 이름이 한글이다', names.join('|') === '행 열기 방식|그룹 대상 속성|행 제한|페이지당 행 수|그룹당 행 수|수동 순서|그룹 수동 순서', names.join('|'));
		check('묶음 이름도 한글이다', grouped.filter((o) => o.type === 'group').map((o) => o.displayName).join('|') === '표시|순서', grouped.filter((o) => o.type === 'group').map((o) => o.displayName).join('|'));

		const rowLimit = options.find((option) => option.key === 'rowLimit');
		check('선택지 글자가 한글이다', rowLimit.options.all === '모두 표시하기' && rowLimit.options.pages === '페이지', JSON.stringify(rowLimit.options));
		// **저장 값은 그대로다** — 키를 번역하면 언어를 바꾼 순간 `.base` 설정이 깨진다.
		check('선택지 키는 영어 그대로다', Object.keys(rowLimit.options).join('|') === 'all|pages|group-top|group-pages', Object.keys(rowLimit.options).join('|'));

		const openMode = options.find((option) => option.key === 'openMode');
		check('열기 방식도 한글이다', openMode.options.modal === '모달' && openMode.options.tab === '새 탭', JSON.stringify(openMode.options));
		table.view.unload();
	}

	console.log('\n[100] 한글화 — 뷰별 문구·안내 띠·페이저');
	resetStubs();
	{
		stub.setLanguage('ko');

		// 안내 띠 — 문구를 만드는 층은 계산 전용이라 화면에 붙는 자리에서 옮겨진다.
		const timeline = await mountTimeline([tlEntry('Note A', null)], { startDate: null });
		check('타임라인 안내 띠가 한글이다', timeline.containerEl.find('bases-plus-notice').text === '타임라인을 그리려면 시작 날짜 속성을 정하세요.', timeline.containerEl.find('bases-plus-notice').text);
		check('타임라인 도구가 한글이다', timeline.containerEl.findAll('bases-plus-tl-tool')[0].attrs['aria-label'] === '축소', String(timeline.containerEl.findAll('bases-plus-tl-tool')[0].attrs['aria-label']));
		timeline.view.unload();

		const calendar = await mountCalendar([calEntry('Note A', isoOf(dayOfMonth(10)))], { startDate: null });
		check('달력 안내 띠가 한글이다', calendar.containerEl.find('bases-plus-notice').text === '달력을 그리려면 시작 날짜 속성을 정하세요.', calendar.containerEl.find('bases-plus-notice').text);
		check('달력 오늘 버튼이 한글이다', calendar.containerEl.find('bases-plus-cal-today').text === '오늘', calendar.containerEl.find('bases-plus-cal-today').text);
		calendar.view.unload();

		const graph = await mountGraph([gEntry('Note A', '2026-08-01', 40)], { xProperty: null });
		check('그래프 안내 띠가 한글이다', gNotice(graph.containerEl) === '그래프를 그리려면 X 속성과 Y 속성을 정하세요.', String(gNotice(graph.containerEl)));
		graph.view.unload();

		// 빠진 행 수는 **자리 표시자**로 끼운다 — 한국어는 수 뒤에 단위가 붙어 영어와 어순이 다르다.
		const skipped = await mountGraph([
			gEntry('Note A', '2026-08-01', 40),
			gEntry('Note B', null, 55),
			gEntry('Note C', null, 60),
		]);
		check('빠진 행 안내가 한글 어순이다', gNotice(skipped.containerEl) === 'X 값이 없는 행 2개는 그리지 않았습니다.', String(gNotice(skipped.containerEl)));
		skipped.view.unload();

		// 페이저 — 숫자 자리가 한국어 어순으로 뒤바뀐다.
		const { app } = makeApp('visible');
		const paged = await mount(app, [makeEntry('A'), makeEntry('B'), makeEntry('C')], { stored: { rowLimit: 'pages', pageSize: '1' } });
		const pageEl = footerOf(paged.containerEl).find('bases-plus-pager-page');
		check('페이저 문구가 한글 어순이다', pageEl.attrs['aria-label'] === '3 페이지 중 1', String(pageEl.attrs['aria-label']));
		check('페이저 버튼이 한글이다', pagerButtons(footerOf(paged.containerEl))[0].attrs['aria-label'] === '이전 페이지', String(pagerButtons(footerOf(paged.containerEl))[0].attrs['aria-label']));
		paged.view.unload();
	}

	console.log('\n[101] 한글화 — 사전에 없는 언어는 영어 그대로');
	resetStubs();
	{
		const { app } = makeApp('visible');

		// 기본(영어)
		const en = await mount(app, [makeEntry('Note A')]);
		check('영어에서는 그대로다', en.registration.name === 'Plus table' && en.registration.options(en.config)[0].displayName === 'Open rows with');
		en.view.unload();

		// 사전이 없는 언어도 영어로 떨어진다 — 반쯤 번역된 화면을 만들지 않는다.
		stub.setLanguage('ja');
		const ja = await mount(app, [makeEntry('Note A')]);
		check('사전 없는 언어도 영어다', ja.registration.name === 'Plus table', ja.registration.name);
		ja.view.unload();

		stub.setLanguage('ko');
		const ko = await mount(app, [makeEntry('Note A')]);
		check('한국어면 한글이다', ko.registration.name === '플러스 표', ko.registration.name);
		ko.view.unload();

		// 설정 탭도 같은 사전을 쓴다 — 정의는 읽을 때마다 지금 언어로 다시 만든다.
		stub.setLanguage('ko');
		const plugin = ko.plugin;
		const names = plugin.settingTabs[0].getSettingDefinitions().map((def) => def.name);
		check('설정 탭이 한글이다', names.length === 4 && names.every((name) => /[가-힣]/.test(name)), names.join(' | '));
	}
}

// ── 색 (1.1 묶음 3 — 공통-2 · 공통-3 · 타임라인-4) ─────────────────────────────────────
/**
 * 색 대화상자에서 값 줄과 기본 색 줄은 **자리가 다르다** — 기본 색 줄은 목록 밖(스크롤해도 남는다)이라
 * 목록 안에서 집지 않으면 둘이 섞인다. 실제로 기존 블록이 이 자리에서 다른 키를 눌렀다.
 */
const colorModal = () => Modal.instances[Modal.instances.length - 1];
const colorDefaultRow = (modal) => modal.contentEl.find('bases-plus-bar-color-default');
const colorValueRows = (modal) => modal.contentEl.find('bases-plus-bar-color-list').findAll('bases-plus-bar-color-item');
const colorSwatches = (rowEl) => rowEl.findAll('bases-plus-bar-color-swatch');
const colorCustomEl = (rowEl) => rowEl.find('bases-plus-bar-color-custom');
/** 색 입력에 값을 넣고 실물처럼 `change` 를 낸다 — `input` 으로는 코어도 콜백을 안 부른다. */
const pickCustom = (rowEl, hex) => {
	const inputEl = colorCustomEl(rowEl).children[0];
	inputEl.value = hex;
	inputEl.dispatch('change');
	return inputEl;
};
const openTimelineColors = (containerEl) => {
	containerEl.findAll('bases-plus-tl-tool')[2].dispatch('click');
	return colorModal();
};

async function colorTests() {
	console.log('\n[130] 팔레트 아홉째 — 회색은 우리가 지은 색이 아니다 (타임라인-4)');
	resetStubs();
	{
		const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
		const ninth = /--bases-plus-series-9:\s*([^;]+);/.exec(css);

		check('아홉째 색 변수가 선언돼 있다', !!ninth, String(ninth));
		// 원칙 — 색을 코드에 박지 않는다. 의미 토큰이면 테마·라이트/다크를 그대로 따라간다.
		check('아홉째는 hex 가 아니라 의미 토큰이다', /^var\(--[a-z-]+\)$/.test(ninth[1].trim()), ninth[1].trim());
		check('빌린 토큰이 흐린 글자색이다', ninth[1].trim() === 'var(--text-muted)', ninth[1].trim());
		check('여덟째까지는 팔레트 그대로다', css.indexOf('--bases-plus-series-8: var(--color-yellow);') !== -1);
	}

	resetStubs();
	{
		const { view, containerEl } = await mountTimeline(
			[tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중')],
			{ colorBy: 'note.status', barColors: { 진행중: 9 } }
		);

		check('막대가 아홉째 자리를 쓴다', tlBars(containerEl)[0].style['--bases-plus-tl-color'] === 'var(--bases-plus-series-9)', String(tlBars(containerEl)[0].style['--bases-plus-tl-color']));

		const modal = openTimelineColors(containerEl);
		check('스와치가 아홉 칸이다', colorSwatches(colorValueRows(modal)[0]).length === 9, String(colorSwatches(colorValueRows(modal)[0]).length));
		check('아홉째가 고른 것으로 표시된다', colorSwatches(colorValueRows(modal)[0])[8].hasClass('is-selected'));
		view.unload();
	}

	console.log('\n[131] 자동 배정 차례 — 회색·주황·초록으로 시작한다');
	resetStubs();
	{
		const { view, containerEl } = await mountTimeline(
			[
				tlEntry('Note A', '2026-08-10', '2026-08-12', '대기'),
				tlEntry('Note B', '2026-08-13', '2026-08-14', '진행중'),
				tlEntry('Note C', '2026-08-15', '2026-08-16', '완료'),
			],
			{ colorBy: 'note.status' }
		);
		const paint = (i) => tlBars(containerEl)[i].style['--bases-plus-tl-color'];

		/*
		 * **자리는 가나다순이다**(`collectValues` 가 저장 안 된 값을 `localeCompare` 로 세운다).
		 * 그래서 한국어 상태값은 대기 → 완료 → 진행중 순으로 자리를 받는다 — 우리가 정하는 것은
		 * "그 자리에 어떤 색이 오는가" 뿐이고, 값의 차례까지 뜻대로 세우지는 못한다.
		 */
		check('첫 자리(대기)는 회색', paint(0) === 'var(--bases-plus-series-9)', String(paint(0)));
		check('둘째 자리(완료)는 주황', paint(2) === 'var(--bases-plus-series-2)', String(paint(2)));
		check('셋째 자리(진행중)는 초록', paint(1) === 'var(--bases-plus-series-3)', String(paint(1)));

		const modal = openTimelineColors(containerEl);
		check('대화상자 목록도 가나다순이다', colorValueRows(modal).map((el) => el.getAttr('data-value')).join('|') === '대기|완료|진행중', colorValueRows(modal).map((el) => el.getAttr('data-value')).join('|'));
		view.unload();
	}

	resetStubs();
	{
		// 팔레트 번호의 뜻은 그대로다 — 저장된 `.base` 의 번호가 다른 색이 되면 안 된다.
		const { view, containerEl } = await mountTimeline(
			[tlEntry('Note A', '2026-08-10', '2026-08-12', '대기')],
			{ colorBy: 'note.status', barColors: { 대기: 1 } }
		);

		check('저장된 1번은 여전히 1번 색이다', tlBars(containerEl)[0].style['--bases-plus-tl-color'] === 'var(--bases-plus-series-1)', String(tlBars(containerEl)[0].style['--bases-plus-tl-color']));
		view.unload();
	}

	console.log('\n[132] 기본 막대 색 — 타임라인 (공통-2)');
	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const barEl = tlBars(containerEl)[0];

		// 기본 색을 안 정하면 CSS 의 강조색 선언으로 떨어진다 — 커스텀 속성은 비어 있어야 한다.
		check('기본 색이 없으면 색 표식이 없다', !barEl.hasClass('is-tinted'));
		check('기본 색이 없으면 변수도 비어 있다', !barEl.style['--bases-plus-tl-color'], String(barEl.style['--bases-plus-tl-color']));
		view.unload();
	}

	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')], { defaultColor: 5 });
		const barEl = tlBars(containerEl)[0];

		check('기본 색을 정하면 그 색이 막대에 온다', barEl.style['--bases-plus-tl-color'] === 'var(--bases-plus-series-5)', String(barEl.style['--bases-plus-tl-color']));
		check('색 지정 막대와 같은 모양을 탄다', barEl.hasClass('is-tinted'));
		view.unload();
	}

	resetStubs();
	{
		// 점 항목(시작만 있는 것)도 같은 통로다.
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10')], { defaultColor: 4 });
		const pointEl = containerEl.findAll('bases-plus-tl-point')[0];

		check('점 항목에도 기본 색이 온다', pointEl.style['--bases-plus-tl-color'] === 'var(--bases-plus-series-4)', String(pointEl.style['--bases-plus-tl-color']));
		check('점 항목도 색 표식을 받는다', pointEl.hasClass('is-tinted'));
		view.unload();
	}

	resetStubs();
	{
		// 값에 색이 있으면 그것이 이기고, **색 속성이 빈 행**만 기본 색으로 떨어진다.
		const blank = makeEntry('Note B', {
			'file.file': fileValue('Note B'),
			'note.start': dateValue('2026-08-13'),
			'note.end': dateValue('2026-08-14'),
			'note.status': nullValue(),
		});
		const { view, containerEl } = await mountTimeline(
			[tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중'), blank],
			{ colorBy: 'note.status', barColors: { 진행중: 5 }, defaultColor: 7 }
		);
		const bars = tlBars(containerEl);

		check('값 색이 기본 색을 이긴다', bars[0].style['--bases-plus-tl-color'] === 'var(--bases-plus-series-5)', String(bars[0].style['--bases-plus-tl-color']));
		check('값이 빈 행은 기본 색으로 떨어진다', bars[1].style['--bases-plus-tl-color'] === 'var(--bases-plus-series-7)', String(bars[1].style['--bases-plus-tl-color']));
		view.unload();
	}

	console.log('\n[133] 기본 칩 색 — 달력도 같은 키를 본다 (공통-2)');
	resetStubs();
	{
		const at = dayOfMonth(6);
		const { view, containerEl, config } = await mountCalendar([calEntry('기본 노트', isoOf(at), null)]);
		const itemOf = () => itemsOn(containerEl, at).find((slot) => itemTextOf(slot) === '기본 노트').itemEl;

		check('기본 색이 없으면 칩도 그대로다', !itemOf().hasClass('is-tinted'));

		view.config.set('defaultColor', 5);
		view.onDataUpdated();
		check('기본 색을 정하면 칩이 물든다', itemOf().hasClass('is-tinted'));
		check('타임라인과 같은 색 변수가 온다', itemOf().style['--bases-plus-cal-color'] === 'var(--bases-plus-series-5)', String(itemOf().style['--bases-plus-cal-color']));
		check('왼쪽 띠도 함께 선다', itemOf().hasClass('is-band'));
		check('저장 키가 타임라인과 같다', config.stored.defaultColor === 5, JSON.stringify(config.stored.defaultColor));
		view.unload();
	}

	console.log('\n[134] 직접 고른 색 — hex 를 그대로 쓴다 (공통-3)');
	resetStubs();
	{
		const { view, containerEl } = await mountTimeline(
			[tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중')],
			{ colorBy: 'note.status', barColors: { 진행중: '#3B82F6' } }
		);

		// 팔레트 번호가 아니면 변수로 감싸지 않는다 — 그 값이 그대로 커스텀 속성에 들어간다.
		check('hex 는 변수 없이 그대로 들어간다', tlBars(containerEl)[0].style['--bases-plus-tl-color'] === '#3b82f6', String(tlBars(containerEl)[0].style['--bases-plus-tl-color']));
		check('hex 도 색 표식을 받는다', tlBars(containerEl)[0].hasClass('is-tinted'));
		view.unload();
	}

	resetStubs();
	{
		// 손으로 고친 `.base` 에서 오는 형태들 — 세 자리 hex 는 펴고, 색이 아닌 값은 버린다.
		const { view, containerEl } = await mountTimeline(
			[
				tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중'),
				tlEntry('Note B', '2026-08-13', '2026-08-14', '완료'),
			],
			{ colorBy: 'note.status', barColors: { 진행중: '#0f0', 완료: 'red' } }
		);
		const bars = tlBars(containerEl);

		check('세 자리 hex 를 여섯 자리로 편다', bars[0].style['--bases-plus-tl-color'] === '#00ff00', String(bars[0].style['--bases-plus-tl-color']));
		// 버려진 값은 자동 배정으로 떨어진다(둘째 자리 = 주황).
		check('색 이름 같은 값은 버리고 자동 배정으로 떨어진다', bars[1].style['--bases-plus-tl-color'] === 'var(--bases-plus-series-2)', String(bars[1].style['--bases-plus-tl-color']));
		view.unload();
	}

	resetStubs();
	{
		const { view, containerEl, config } = await mountTimeline(
			[tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중')],
			{ colorBy: 'note.status' }
		);
		const modal = openTimelineColors(containerEl);
		const rowEl = colorValueRows(modal)[0];

		check('값 줄에도 색 선택기가 있다', !!colorCustomEl(rowEl));
		check('색 선택기는 색 입력이다', colorCustomEl(rowEl).children[0].attrs.type === 'color', String(colorCustomEl(rowEl).children[0].attrs.type));
		check('아직 고른 색이 없으면 표시가 없다', !colorCustomEl(rowEl).hasClass('is-selected'));

		pickCustom(rowEl, '#abcdef');
		check('고른 hex 가 값 색으로 저장된다', config.stored.barColors['진행중'] === '#abcdef', JSON.stringify(config.stored.barColors));
		check('그 자리에서 막대에도 반영된다', tlBars(containerEl)[0].style['--bases-plus-tl-color'] === '#abcdef', String(tlBars(containerEl)[0].style['--bases-plus-tl-color']));
		check('고른 뒤에는 선택기에 표시가 붙는다', colorCustomEl(colorValueRows(colorModal())[0]).hasClass('is-selected'));
		view.unload();
	}

	console.log('\n[135] 색 대화상자 — 기본 색 줄 (공통-2 · 공통-3)');
	resetStubs();
	{
		const { view, containerEl, config } = await mountTimeline(
			[tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중')],
			{ colorBy: 'note.status' }
		);
		const modal = openTimelineColors(containerEl);
		const defaultRow = colorDefaultRow(modal);

		check('맨 위에 기본 색 줄이 있다', !!defaultRow);
		check('기본 색 줄은 값 목록 밖이다', modal.contentEl.find('bases-plus-bar-color-list').find('bases-plus-bar-color-default') === null);
		// 강조색 칸 + 팔레트 9 = 10. 강조색 칸이 "정하지 않음" 으로 돌아가는 길이다.
		check('강조색 칸 + 팔레트 아홉 칸이다', colorSwatches(defaultRow).length === 10, String(colorSwatches(defaultRow).length));
		check('안 정했으면 강조색 칸이 골라져 있다', colorSwatches(defaultRow)[0].hasClass('is-selected'));
		check('기본 색 줄에도 색 선택기가 있다', !!colorCustomEl(defaultRow));

		colorSwatches(colorDefaultRow(colorModal()))[3].dispatch('click');
		check('기본 색이 그 번호로 저장된다', config.stored.defaultColor === 3, JSON.stringify(config.stored.defaultColor));
		check('값 매핑은 건드리지 않는다', config.stored.barColors === undefined, JSON.stringify(config.stored.barColors));

		colorSwatches(colorDefaultRow(colorModal()))[0].dispatch('click');
		check('강조색 칸을 누르면 기본 색이 지워진다', config.stored.defaultColor === undefined, JSON.stringify(config.stored.defaultColor));

		pickCustom(colorDefaultRow(colorModal()), '#123456');
		check('기본 색도 직접 고를 수 있다', config.stored.defaultColor === '#123456', JSON.stringify(config.stored.defaultColor));
		view.unload();
	}

	resetStubs();
	{
		const { view, containerEl, config } = await mountTimeline(
			[tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중')],
			{ colorBy: 'note.status', barColors: { 진행중: 5 }, defaultColor: 7 }
		);
		const modal = openTimelineColors(containerEl);

		modal.contentEl.find('bases-plus-modal-action').dispatch('click');
		check('재설정이 값 매핑을 지운다', config.stored.barColors === undefined, JSON.stringify(config.stored.barColors));
		check('재설정이 기본 색도 지운다', config.stored.defaultColor === undefined, JSON.stringify(config.stored.defaultColor));
		check('지운 뒤 강조색 칸이 다시 골라진다', colorSwatches(colorDefaultRow(colorModal()))[0].hasClass('is-selected'));
		view.unload();
	}

	console.log('\n[136] 색 선택기 — 실물처럼 change 에서만 값을 낸다 (공통-3)');
	resetStubs();
	{
		const { view, containerEl, config } = await mountTimeline(
			[tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중')],
			{ colorBy: 'note.status' }
		);
		const modal = openTimelineColors(containerEl);
		const inputEl = colorCustomEl(colorValueRows(modal)[0]).children[0];

		inputEl.value = '#ff0000';
		inputEl.dispatch('input');
		check('input 만으로는 저장하지 않는다', config.stored.barColors === undefined, JSON.stringify(config.stored.barColors));

		inputEl.dispatch('change');
		check('change 에서 저장한다', config.stored.barColors['진행중'] === '#ff0000', JSON.stringify(config.stored.barColors));
		view.unload();
	}
}

// ── y 범위·플롯 높이·주말 띠·오늘 버튼 (1.1 묶음 4 — 그래프-1 · 타임라인-3 · 타임라인-5) ──────────
/** y 눈금 글자를 숫자로. 축이 어디서 어디까지인지는 맨 아래·맨 위 눈금이 말한다. */
const gTickValues = (containerEl) => gGridTexts(containerEl).map((text) => Number(String(text).replace(/,/g, '')));
const gTickRange = (containerEl) => {
	const values = gTickValues(containerEl);
	return values.length === 0 ? null : [values[0], values[values.length - 1]];
};
/** 좁은 값 구간 — 0 을 강제로 포함하면 변화가 눌려 평평해지는 그 데이터다(마스터 카드 문면). */
const narrowEntries = () => [
	gEntry('Note A', '2026-08-01', 70),
	gEntry('Note B', '2026-08-02', 73),
	gEntry('Note C', '2026-08-03', 71),
	gEntry('Note D', '2026-08-04', 75),
];

async function bundle4Tests() {
	console.log('\n[150] Y 범위 — 세 갈래 (그래프-1)');
	resetStubs();
	{
		// 안 정하면 지금 동작 그대로다 — 쓰던 base 가 바뀌지 않는 것이 이 옵션의 첫 계약이다.
		const auto = await mountGraph(narrowEntries());
		check('안 정하면 축이 0 을 포함한다', gTickRange(auto.containerEl)[0] === 0, JSON.stringify(gTickRange(auto.containerEl)));
		auto.view.unload();

		const zero = await mountGraph(narrowEntries(), { yRange: 'zero' });
		check('From zero 는 그 동작과 같다', gTickRange(zero.containerEl)[0] === 0, JSON.stringify(gTickRange(zero.containerEl)));
		zero.view.unload();

		const fit = await mountGraph(narrowEntries(), { yRange: 'data' });
		const fitRange = gTickRange(fit.containerEl);
		check('Fit to data 는 0 을 끌어오지 않는다', fitRange[0] > 0, JSON.stringify(fitRange));
		check('값 구간을 감싼다', fitRange[0] <= 70 && fitRange[1] >= 75, JSON.stringify(fitRange));
		fit.view.unload();
	}

	console.log('\n[151] Y 범위 — 직접 지정 (그래프-1)');
	resetStubs();
	{
		const both = await mountGraph(narrowEntries(), { yRange: 'manual', yMin: '70', yMax: '76' });
		check('적은 값이 그대로 축의 끝이다', JSON.stringify(gTickRange(both.containerEl)) === '[70,76]', JSON.stringify(gTickRange(both.containerEl)));
		both.view.unload();

		// 한쪽만 적어도 된다 — 나머지 끝은 데이터가 정한다.
		const low = await mountGraph(narrowEntries(), { yRange: 'manual', yMin: '60' });
		check('아래만 적으면 그쪽만 고정된다', gTickRange(low.containerEl)[0] === 60, JSON.stringify(gTickRange(low.containerEl)));
		low.view.unload();

		// 뒤집어 적어도 축이 거꾸로 서지 않는다.
		const swapped = await mountGraph(narrowEntries(), { yRange: 'manual', yMin: '76', yMax: '70' });
		check('뒤집힌 값은 바로잡는다', JSON.stringify(gTickRange(swapped.containerEl)) === '[70,76]', JSON.stringify(gTickRange(swapped.containerEl)));
		swapped.view.unload();

		/*
		 * 숫자가 아닌 값은 **안 적은 것과 같다** — 옵션 칸은 사람이 손으로 친다. 둘 다 비면 두 끝이 다
		 * 자동이라 결과가 `Fit to data` 와 같아진다(0 을 끌어오지 않는다). 한쪽만 적었을 때와 같은 규칙이라
		 * 따로 외울 것이 없다.
		 */
		const junk = await mountGraph(narrowEntries(), { yRange: 'manual', yMin: 'abc', yMax: '' });
		const fitted = await mountGraph(narrowEntries(), { yRange: 'data' });
		check('숫자가 아니면 안 적은 것과 같다', gTickRange(junk.containerEl)[0] > 0, JSON.stringify(gTickRange(junk.containerEl)));
		check('둘 다 비면 데이터에 맞춘 것과 같다', JSON.stringify(gTickRange(junk.containerEl)) === JSON.stringify(gTickRange(fitted.containerEl)),
			`${JSON.stringify(gTickRange(junk.containerEl))} vs ${JSON.stringify(gTickRange(fitted.containerEl))}`);
		junk.view.unload();
		fitted.view.unload();

		// 범위를 안 켜면 min·max 를 적어 두어도 무시한다 — 드롭다운이 켜고 끄는 스위치다.
		const off = await mountGraph(narrowEntries(), { yMin: '70', yMax: '76' });
		check('Y range 를 안 켜면 적은 값을 안 쓴다', gTickRange(off.containerEl)[0] === 0, JSON.stringify(gTickRange(off.containerEl)));
		off.view.unload();
	}

	console.log('\n[152] 범위 밖 값 — 잘라 그리고 몇 개인지 알린다');
	resetStubs();
	{
		const entries = narrowEntries().concat([gEntry('Note E', '2026-08-05', 200), gEntry('Note F', '2026-08-06', 5)]);
		const { view, containerEl } = await mountGraph(entries, { yRange: 'manual', yMin: '70', yMax: '76' });

		// 점에는 선과 달리 클립이 없다 — 걸러 내지 않으면 눈금 글자 위에 찍힌다.
		const dots = gDots(containerEl).map(gDotAt);
		check('범위 밖 점은 안 그린다', dots.every((dot) => dot.y >= G_TOP - 0.5 && dot.y <= G_BOTTOM + 0.5), JSON.stringify(dots.map((d) => Math.round(d.y))));
		check('범위 안 점은 남는다', dots.length === 4, String(dots.length));
		// 선은 경계에서 끊긴다 — 그냥 두면 플롯 밖으로 뻗어 뷰 바깥까지 덧칠한다.
		const ys = gPaths(containerEl).flatMap(gPoints).map((point) => point[1]);
		check('선도 상자 안에서만 그려진다', ys.every((y) => y >= G_TOP - 0.5 && y <= G_BOTTOM + 0.5), JSON.stringify(ys.map(Math.round)));
		check('몇 개가 빠졌는지 알린다', String(gNotice(containerEl)).indexOf('2 values are outside') !== -1, String(gNotice(containerEl)));
		view.unload();
	}

	resetStubs();
	{
		// 하나면 단수 문구다 — 기존 "X 값이 없는 행" 안내와 같은 결이다.
		const entries = narrowEntries().concat([gEntry('Note E', '2026-08-05', 200)]);
		const { view, containerEl } = await mountGraph(entries, { yRange: 'manual', yMin: '70', yMax: '76' });

		check('하나면 단수로 알린다', String(gNotice(containerEl)).indexOf('1 value is outside') !== -1, String(gNotice(containerEl)));
		view.unload();
	}

	resetStubs();
	{
		// 자를 것이 없으면 띠도 없다 — 늘 떠 있으면 안내가 배경이 된다.
		const { view, containerEl } = await mountGraph(narrowEntries(), { yRange: 'data' });

		check('자를 값이 없으면 띠가 없다', gNotice(containerEl) === null, String(gNotice(containerEl)));
		view.unload();
	}

	console.log('\n[153] 플롯 높이 — 비우면 CSS 가 정한다 (마스터 의견)');
	resetStubs();
	{
		const auto = await mountGraph(narrowEntries());
		check('안 정하면 표식이 없다', !auto.plotEl.hasClass('is-sized'));
		check('안 정하면 변수도 비어 있다', !auto.plotEl.style['--bases-plus-graph-height'], String(auto.plotEl.style['--bases-plus-graph-height']));
		auto.view.unload();

		const sized = await mountGraph(narrowEntries(), { plotHeight: '400' });
		check('정하면 표식이 붙는다', sized.plotEl.hasClass('is-sized'));
		// 커스텀 속성으로만 들어간다 — setCssStyles 는 `--x` 를 조용히 버린다.
		check('높이가 커스텀 속성으로 들어간다', sized.plotEl.style['--bases-plus-graph-height'] === '400px', String(sized.plotEl.style['--bases-plus-graph-height']));
		sized.view.unload();

		const junk = await mountGraph(narrowEntries(), { plotHeight: '0' });
		check('0 이나 이상한 값은 없는 것과 같다', !junk.plotEl.hasClass('is-sized'));
		junk.view.unload();
	}

	resetStubs();
	{
		const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
		const sized = /\.bases-plus-graph-plot\.is-sized\s*\{([^}]+)\}/.exec(css);

		check('높이 선언이 있다', !!sized, String(sized));
		// `height` 만으로는 안 된다 — 세로 flex 항목이라 flex-grow 가 남는 자리를 도로 먹는다.
		check('자람을 끈다', sized[1].indexOf('flex: 0 0 auto') !== -1, sized[1]);
		check('기본 하한도 함께 푼다', sized[1].indexOf('min-height: 0') !== -1, sized[1]);

		/*
		 * 1.2 요구 39 — 비웠을 때의 기본 크기 500px. `height` 가 아니라 flex 기본 크기라야 탭(높이가 정해진 판)에서는
		 * 지금처럼 남는 자리를 채우고, 높이가 auto 인 노트 임베드에서만 500px 로 선다(프리뷰 실측 — 탭 224 → 224,
		 * 임베드 180 → 500, 직접 정한 120 → 120). 적어 둔 높이는 `is-sized` 가 이긴다.
		 */
		const plot = /\.bases-plus-graph-plot\s*\{([^}]+)\}/.exec(css.replace(/\/\*[\s\S]*?\*\//g, ''));
		check('(1.2 요구 39) 비우면 기본 크기 500px 에서 늘고 준다', !!plot && /flex:\s*1 1 500px/.test(plot[1]), plot && plot[1]);
		check('(1.2 요구 39) 눈금이 겹치는 하한은 그대로다', !!plot && plot[1].indexOf('min-height: calc(var(--bases-table-row-height) * 6)') !== -1, plot && plot[1]);
		check('(1.2 요구 39) 기본값은 높이가 아니라 기본 크기다 — 탭에서 자람을 막지 않는다', !!plot && !/(^|[^-])height:/.test(plot[1].replace(/min-height:[^;]*;/, '')), plot && plot[1]);
		const mounted = await mountGraph(narrowEntries());
		const option = flatOptions(mounted.registration.options(mounted.config)).find((o) => o.key === 'plotHeight');
		check('(1.2 요구 39) 옵션 칸은 그대로 비어 있다 — 쓰던 base 에 값을 적어 넣지 않는다', !!option && option.default === undefined && option.placeholder === 'Auto', JSON.stringify(option));
		check('(1.2 요구 39) 비운 base 에 높이를 써 넣지 않는다', mounted.config.stored.plotHeight === undefined && !mounted.plotEl.hasClass('is-sized'), JSON.stringify(mounted.config.stored));
		mounted.view.unload();
	}

	console.log('\n[154] 주말 띠·주 경계 — 자리 계산 (타임라인-3)');
	resetStubs();
	{
		/*
		 * 자리는 **오늘 칸을 자로 삼아** 잰다. 축 원점은 뷰 안에 있어 밖에서 못 읽지만, 오늘 칸의 자리는
		 * 이미 변수로 나와 있고 오늘이 무슨 요일인지는 여기서도 안다 — 두 자리의 칸 수 차이가 곧 요일 차다.
		 */
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const scrollEl = containerEl.find('bases-plus-timeline');
		const px = (name) => parseFloat(String(scrollEl.style[name]));
		const unit = px('--bases-plus-tl-unit-width');
		const gap = (name) => (((px('--bases-plus-tl-today-left') - px(name)) / unit) % 7 + 7) % 7;
		const todayDay = new Date().getDay();

		check('일 배율에서 표식이 붙는다', scrollEl.hasClass('is-week-bands'));
		// 6 = 토요일. 오늘 칸에서 토요일 칸까지의 거리가 요일 차와 같아야 그 자리가 정말 토요일이다.
		check('주말 자리가 토요일이다', gap('--bases-plus-tl-weekend-left') === ((todayDay - 6 + 7) % 7), `${gap('--bases-plus-tl-weekend-left')} vs ${(todayDay - 6 + 7) % 7}`);
		check('주 시작 자리가 첫 요일이다', gap('--bases-plus-tl-week-left') === ((todayDay - 0 + 7) % 7), `${gap('--bases-plus-tl-week-left')} vs ${todayDay % 7}`);
		check('자리는 한 주 안이다', px('--bases-plus-tl-weekend-left') < unit * 7 && px('--bases-plus-tl-week-left') < unit * 7, `${px('--bases-plus-tl-weekend-left')}/${px('--bases-plus-tl-week-left')}`);
		view.unload();
	}

	resetStubs();
	{
		/*
		 * **타임라인의 첫 요일은 화면 언어가 정한다**(`weekStartFor(locale)`) — 달력과 달리 뷰 옵션이 없다.
		 * 주 배율의 칸 경계가 이미 그 값으로 서 있어서 주 경계선도 같은 값을 따르는 것이 뷰 안에서 일관된다.
		 * 달력의 `Week starts on` 을 바꿔도 타임라인은 안 움직인다는 것이 지금의 계약이고, 여기서 못 박아 둔다
		 * (두 뷰가 어긋나는 자리라 결과 문서에 남긴 확인 항목이다).
		 */
		const plain = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const withOption = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')], { weekStart: '1' });
		const at = (mounted, name) => String(mounted.containerEl.find('bases-plus-timeline').style[name]);

		check('달력 옵션은 타임라인 주말을 안 움직인다', at(plain, '--bases-plus-tl-weekend-left') === at(withOption, '--bases-plus-tl-weekend-left'),
			`${at(plain, '--bases-plus-tl-weekend-left')} vs ${at(withOption, '--bases-plus-tl-weekend-left')}`);
		check('주 시작도 안 움직인다 (언어가 정한다)', at(plain, '--bases-plus-tl-week-left') === at(withOption, '--bases-plus-tl-week-left'),
			`${at(plain, '--bases-plus-tl-week-left')} vs ${at(withOption, '--bases-plus-tl-week-left')}`);
		plain.view.unload();
		withOption.view.unload();
	}

	console.log('\n[155] 주말 띠 — 넓은 배율에서는 꺼진다 (성능 규정)');
	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);

		// 행마다 요소를 늘리지 않는다 — 주말은 7일에 두 개씩이라 요소로 두면 행 수만큼 곱해진다.
		check('주말 요소를 만들지 않는다', containerEl.findAll('bases-plus-tl-weekend').length === 0);
		view.unload();
	}

	resetStubs();
	{
		for (const unit of ['week', 'month', 'quarter', 'year']) {
			const mounted = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')], { timelineUnit: unit });
			const scrollEl = mounted.containerEl.find('bases-plus-timeline');

			// 한 칸이 여러 날이라 그 안의 토·일만 칠할 수 없다.
			check(`${unit} 배율에서는 꺼진다`, !scrollEl.hasClass('is-week-bands'));
			// 값은 그대로 남는다 — 지우면 트랙 배경 선언이 통째로 무효가 되어 격자까지 사라진다.
			check(`${unit} 배율에서도 자리 변수는 남는다`, /^-?\d+px$/.test(String(scrollEl.style['--bases-plus-tl-weekend-left'])), String(scrollEl.style['--bases-plus-tl-weekend-left']));
			mounted.view.unload();
		}
	}

	console.log('\n[156] 트랙 배경 — 주말이 격자를 죽이지 않는다 (마스터 4차 2번의 재발선)');
	resetStubs();
	{
		const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
		const track = /\.bases-plus-tl-track\s*\{([\s\S]*?)\n\}/.exec(css);
		const declaration = track[1];

		check('격자와 띠가 한 선언 안에 있다', declaration.indexOf('repeating-linear-gradient') !== -1 && declaration.indexOf('--bases-plus-tl-weekend') !== -1);
		/*
		 * 그래서 **모든 `var()` 에 폴백이 있어야 한다.** 하나라도 없는 값이 되면 `background-image` 가
		 * 통째로 무효가 되어 격자까지 사라진다 — 화면에서는 몇 행만 격자가 빈 것으로 보이고 원인은 안 보인다.
		 */
		const painted = /background-image:([\s\S]*?);\n/.exec(declaration)[1];
		const bare = (painted.match(/var\(--[a-z0-9-]+\)/g) || []).filter((one) => one.indexOf(',') === -1);
		check('폴백 없는 var 가 없다', bare.length === 0, bare.join(' '));
		// 켜고 끄는 것은 선언 교체가 아니라 색 변수다 — 선언을 갈아 끼우면 격자가 함께 흔들린다.
		const bands = /\.bases-plus-timeline\.is-week-bands\s*\{([^}]+)\}/.exec(css);
		check('켜는 규칙은 색만 바꾼다', !!bands && bands[1].indexOf('background-image') === -1, String(bands && bands[1]));
		check('주말 칠은 달력과 같은 토큰이다', bands[1].indexOf('--background-primary-alt') !== -1, bands[1]);
	}

	console.log('\n[157] 오늘 — 달력과 같은 글자 버튼 (타임라인-5)');
	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const todayEl = containerEl.find('bases-plus-tl-today-button');

		check('푸터에 오늘 버튼이 있다', !!todayEl);
		check('아이콘이 아니라 글자다', todayEl.text === 'Today', String(todayEl.text));
		check('달력과 같은 어휘를 쓴다', todayEl.hasClass('bases-plus-group-more'));
		// 예전 십자선 도구는 없어졌다 — 두 자리에 같은 기능이 남으면 어느 것이 정본인지 모른다.
		check('십자선 도구가 사라졌다', containerEl.findAll('bases-plus-tl-tool').every((el) => el.iconName !== 'lucide-crosshair'),
			containerEl.findAll('bases-plus-tl-tool').map((el) => el.iconName).join('|'));
		// 없앤 이름을 되쓰지 않는다 — 예전 오늘 틴트 요소가 그 이름이었다([42] 가 그것을 지킨다).
		check('예전 틴트 요소 이름과 겹치지 않는다', containerEl.find('bases-plus-tl-today') === null);
		view.unload();
	}

	resetStubs();
	{
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const scrollEl = containerEl.find('bases-plus-timeline');
		scrollEl.clientWidth = 400;
		scrollEl.scrollLeft = 0;

		containerEl.find('bases-plus-tl-today-button').dispatch('click');
		check('누르면 오늘로 옮긴다', scrollEl.scrollLeft > 0, String(scrollEl.scrollLeft));
		view.unload();
	}

	resetStubs();
	{
		stub.setLanguage('ko');
		const { view, containerEl } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);

		check('한국어에서는 오늘이다', containerEl.find('bases-plus-tl-today-button').text === '오늘', String(containerEl.find('bases-plus-tl-today-button').text));
		view.unload();
		stub.setLanguage('en');
	}
}

// ── 연관 파일 골격 (1.1 묶음 6 — 타임라인-1) ────────────────────────────────────────────
/**
 * 링크 그래프를 심는다. `resolvedLinks` 는 **해석에 성공한 링크만** 담는 표라(공개), 여기 있는 경로는
 * 곧 "실제로 있는 파일" 이다 — 실물과 같은 계약으로 두어야 존재 확인이 하네스에서만 다른 가지를 안 탄다.
 */
function linkVault(mounted, graph, dates) {
	Object.keys(graph).forEach((from) => {
		const links = {};
		graph[from].forEach((to) => {
			links[to] = 1;
			if (!mounted.app.vault.files[to]) mounted.app.vault.files[to] = new TFile(to);
		});
		mounted.app.metadataCache.resolvedLinks[from] = links;
	});
	Object.keys(dates || {}).forEach((path) => {
		mounted.app.metadataCache.caches[path] = { frontmatter: dates[path] };
	});
}

const tlLinkedRows = (containerEl) => containerEl.findAll('is-linked').filter((el) => !isHidden(el));
const tlLinkedIds = (containerEl) => tlLinkedRows(containerEl).map((el) => el.getAttr('data-linked-id'));
const tlLinkToggle = (containerEl) => containerEl.find('bases-plus-tl-link-toggle');
/** 뒤에서부터 훑어 만나는 첫 행. 묶음 5 의 `lastRowOf` 와 같은 규칙으로 재야 대조가 성립한다. */
const lastRow = (rowsEl) => {
	const kids = rowsEl.children.filter((el) => !isHidden(el));
	for (let i = kids.length - 1; i >= 0; i--) {
		if (kids[i].hasClass('bases-plus-row')) return kids[i];
	}
	return null;
};
const tlLinkNames = (containerEl) =>
	tlLinkedRows(containerEl).map((el) => {
		const value = el.find('bases-plus-value');
		return value ? value.textContent : null;
	});
/** 부모 하나 + 아웃링크 둘. 부모는 쿼리 행이고 자식 둘은 쿼리 밖 파일이다. */
async function mountOutlinks(stored, graph, dates) {
	const mounted = await mountTimeline(
		[tlEntry('Note A', '2026-08-10', '2026-08-12')],
		Object.assign({ showOutlinks: true }, stored)
	);

	linkVault(mounted, graph || { 'notes/Note A.md': ['notes/Child B.md', 'notes/Child A.md'] }, dates);
	mounted.view.onDataUpdated();

	return mounted;
}

async function outlinkTests() {
	console.log('\n[180] 연관 파일 옵션 — 기본은 꺼짐이다 (타임라인-1 골격)');
	resetStubs();
	{
		const { view, registration, config } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const option = flatOptions(registration.options(config)).find((one) => one.key === 'showOutlinks');

		check('옵션이 있다', !!option, JSON.stringify(option));
		check('토글이다', option.type === 'toggle', String(option.type));
		// 기본값을 안 두는 것이 곧 꺼짐이다 — 쓰던 base 가 안 바뀐다.
		check('켜짐이 기본이 아니다', option.default !== true, String(option.default));
		check('이름이 사전을 탄다', option.displayName === 'Show outlinks', String(option.displayName));
		view.unload();
	}

	resetStubs();
	{
		const mounted = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		linkVault(mounted, { 'notes/Note A.md': ['notes/Child A.md'] });
		mounted.view.onDataUpdated();

		check('안 켜면 연관 행이 없다', tlLinkedRows(mounted.containerEl).length === 0);
		check('안 켜면 화살표도 없다', tlLinkToggle(mounted.containerEl) === null);
		mounted.view.unload();
	}

	console.log('\n[181] 수집 — 아웃링크만·자기 제외·중복 허용 (카드 개정 두 곳)');
	resetStubs();
	{
		const mounted = await mountOutlinks();

		// 기본은 접힘이다 — 펴는 것은 사용자가 그 행을 파고들 때다(F1).
		check('켜도 기본은 접힘이다', tlLinkedRows(mounted.containerEl).length === 0);
		check('연관이 있으면 화살표가 선다', !!tlLinkToggle(mounted.containerEl) && !tlLinkToggle(mounted.containerEl).hasClass('is-empty'));

		tlLinkToggle(mounted.containerEl).dispatch('click');
		check('펴면 연관 행이 뜬다', tlLinkedRows(mounted.containerEl).length === 2, String(tlLinkedRows(mounted.containerEl).length));
		// 연관끼리는 이름순이다 — 부모의 정렬·수동 순서는 부모 행에만 걸린다(F2).
		check('이름순으로 선다', tlLinkNames(mounted.containerEl).join('|') === 'Child A|Child B', tlLinkNames(mounted.containerEl).join('|'));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 자기 자신을 자기 하위로 그리면 무한이다 — 중복 허용과 무관하게 이것만 뺀다.
		const mounted = await mountOutlinks({}, { 'notes/Note A.md': ['notes/Note A.md', 'notes/Child A.md'] });
		tlLinkToggle(mounted.containerEl).dispatch('click');

		check('자기 자신은 뺀다', tlLinkNames(mounted.containerEl).join('|') === 'Child A', tlLinkNames(mounted.containerEl).join('|'));
		mounted.view.unload();
	}

	resetStubs();
	{
		/*
		 * **중복을 거르지 않는다**(F2 확정과 정반대). 쿼리 행으로 이미 있는
		 * 파일도 연관으로 또 나온다. 여기서는 부모 자신이 아닌 다른 쿼리 행을 가리키게 해서 본다.
		 */
		const mounted = await mountTimeline(
			[tlEntry('Note A', '2026-08-10', '2026-08-12'), tlEntry('Note B', '2026-08-13', '2026-08-14')],
			{ showOutlinks: true }
		);
		linkVault(mounted, { 'notes/Note A.md': ['notes/Note B.md'] });
		mounted.view.onDataUpdated();
		tlLinkToggle(mounted.containerEl).dispatch('click');

		check('쿼리에 이미 있는 파일도 연관으로 뜬다', tlLinkNames(mounted.containerEl).join('|') === 'Note B', tlLinkNames(mounted.containerEl).join('|'));
		check('쿼리 행은 그대로 둘이다', mounted.containerEl.findAll('bases-plus-row').filter((el) => !el.hasClass('is-linked') && !isHidden(el)).length === 2);
		mounted.view.unload();
	}

	console.log('\n[182] 연관 행 id — 중복 허용이라 경로 하나로는 못 가린다');
	resetStubs();
	{
		// 같은 자식을 두 부모가 가리키면 화면에 두 줄이다. 그 둘이 서로 다른 id 를 가져야 편집 대상이 갈린다.
		const mounted = await mountTimeline(
			[tlEntry('Note A', '2026-08-10', '2026-08-12'), tlEntry('Note B', '2026-08-13', '2026-08-14')],
			{ showOutlinks: true }
		);
		linkVault(mounted, { 'notes/Note A.md': ['notes/Shared.md'], 'notes/Note B.md': ['notes/Shared.md'] });
		mounted.view.onDataUpdated();
		mounted.containerEl.findAll('bases-plus-tl-link-toggle').forEach((el) => el.dispatch('click'));

		const ids = tlLinkedIds(mounted.containerEl);
		check('같은 파일이 두 줄로 뜬다', ids.length === 2, String(ids.length));
		check('두 줄의 id 가 다르다', ids[0] !== ids[1], ids.join(' vs '));
		check('id 가 부모 경로 + 자식 경로다', ids.every((id) => id.indexOf('notes/Shared.md') !== -1 && id.indexOf('\n') !== -1), ids.join(' | '));
		mounted.view.unload();
	}

	console.log('\n[183] 임베드 게이트 — 접고 펴는 것이 호스트 노트를 고치지 않는다');
	resetStubs();
	{
		/*
		 * **2026-08-08 취소의 유력한 원인이 이 자리다.** 그때 설계(F3)는 펼침을 뷰 설정에 저장했는데,
		 * 임베드에서 뷰 설정 저장은 **호스트 노트의 코드블록 텍스트를 고치는 일**이다(1.13.4 실측) —
		 * 화살표를 누를 때마다 노트가 바뀌고 그 코드블록이 다시 그려져 접기가 "동작하지 않는" 것으로 보인다.
		 * 펼침을 메모리에 두면 그 통로 자체가 없다. 이 검사가 그 규칙을 지킨다.
		 */
		const mounted = await mountOutlinks();
		const writes = [];
		const original = mounted.config.set;
		mounted.config.set = function (key, value) { writes.push(key); return original.call(this, key, value); };

		tlLinkToggle(mounted.containerEl).dispatch('click');
		check('펴도 뷰 설정을 쓰지 않는다', writes.length === 0, writes.join('|'));
		check('그래도 실제로 펴진다', tlLinkedRows(mounted.containerEl).length === 2, String(tlLinkedRows(mounted.containerEl).length));

		tlLinkToggle(mounted.containerEl).dispatch('click');
		check('접어도 뷰 설정을 쓰지 않는다', writes.length === 0, writes.join('|'));
		check('접으면 연관 행이 사라진다', tlLinkedRows(mounted.containerEl).length === 0, String(tlLinkedRows(mounted.containerEl).length));
		check('펼침 키가 저장되지 않는다', mounted.config.stored.expandedLinks === undefined, JSON.stringify(mounted.config.stored.expandedLinks));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 갱신이 밖에서 와도(임베드는 호스트 노트가 바뀔 때마다 다시 그린다) 펼침이 살아 있어야 한다.
		const mounted = await mountOutlinks();
		tlLinkToggle(mounted.containerEl).dispatch('click');
		mounted.view.onDataUpdated();

		check('다시 그려도 펼침이 남는다', tlLinkedRows(mounted.containerEl).length === 2, String(tlLinkedRows(mounted.containerEl).length));
		// 요소를 매번 새로 만들지 않는다(성2) — 같은 id 는 같은 요소를 다시 쓴다.
		const before = tlLinkedRows(mounted.containerEl)[0];
		mounted.view.onDataUpdated();
		check('연관 행 요소를 재사용한다', tlLinkedRows(mounted.containerEl)[0] === before);
		mounted.view.unload();
	}

	console.log('\n[184] 순서·그룹에서 제외 — 구조로 성립한다 (골격 단계)');
	resetStubs();
	{
		const mounted = await mountOutlinks();
		tlLinkToggle(mounted.containerEl).dispatch('click');
		const linked = tlLinkedRows(mounted.containerEl)[0];

		// 손잡이가 없으면 드래그가 걸릴 자리가 없다 — 코드로 막는 것이 아니라 구조로 빠진다.
		check('연관 행에는 순서 손잡이가 없다', linked.find('bases-plus-order-handle') === null);
		check('연관 행은 트랙을 갖는다', !!linked.find('bases-plus-tl-track'));
		check('연관 행임을 클래스로 알린다', linked.hasClass('is-linked'));
		mounted.view.unload();
	}

	console.log('\n[185] 연관 행 막대 — 날짜가 있으면 그리고 없으면 트랙만 빈다 (F3)');
	resetStubs();
	{
		const mounted = await mountOutlinks({}, { 'notes/Note A.md': ['notes/Child A.md', 'notes/Child B.md'] }, {
			// 키는 뷰 옵션이 가리키는 속성에서 접두사를 뗀 것이다 — 여기서는 `note.start` → `start`.
			'notes/Child A.md': { start: '2026-08-11', end: '2026-08-13' },
		});
		tlLinkToggle(mounted.containerEl).dispatch('click');
		const barOf = (name) => {
			const row = tlLinkedRows(mounted.containerEl).find((el) => el.find('bases-plus-value').textContent === name);
			return row ? row.find('bases-plus-tl-bar') : null;
		};

		check('날짜가 있으면 막대를 그린다', !isHidden(barOf('Child A')));
		check('막대가 자리를 갖는다', /^\d+px$/.test(String(barOf('Child A').style.left)), String(barOf('Child A').style.left));
		// 날짜가 없으면 트랙은 비고 왼쪽 이름은 그대로 남는다 — 쿼리 행의 날짜 없는 경우와 같은 규칙이다.
		check('날짜가 없으면 막대가 없다', isHidden(barOf('Child B')));
		check('그래도 줄은 남는다', tlLinkedRows(mounted.containerEl).length === 2, String(tlLinkedRows(mounted.containerEl).length));
		mounted.view.unload();
	}

	console.log('\n[186] 링크 캐시가 아직 없을 때 — 없다고 말하지 않는다 (F3)');
	resetStubs();
	{
		const mounted = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')], { showOutlinks: true });

		/*
		 * 볼트를 막 열어 캐시가 비면 화살표를 **그리지 않는다.** "연관 없음" 을 보여 주면 거짓이 된다.
		 * 다만 **자리는 남긴다** — 빼면 링크가 있는 행과 없는 행의 이름이 서로 다른 x 에서 시작한다.
		 */
		check('캐시가 비면 화살표를 안 그린다', tlLinkToggle(mounted.containerEl).hasClass('is-empty'));
		check('그래도 자리는 남는다', !isHidden(tlLinkToggle(mounted.containerEl)));
		check('연관 행도 없다', tlLinkedRows(mounted.containerEl).length === 0);

		linkVault(mounted, { 'notes/Note A.md': ['notes/Child A.md'] });
		mounted.view.onDataUpdated();
		check('캐시가 들어오면 화살표가 선다', !tlLinkToggle(mounted.containerEl).hasClass('is-empty'));
		mounted.view.unload();
	}

	console.log('\n[187] 그룹의 끝과 맞물리는 자리 — 실물 타임라인으로 교차 확인 (묶음 5 [168] 대조군)');
	resetStubs();
	{
		/*
		 * 묶음 5 가 그룹의 끝을 "그 시점의 마지막 요소" 로 고쳤다(`986949e`). 그쪽 검사 [168] 은 표 뷰에서
		 * `afterRowAppended` 를 갈아 끼워 **흉내 낸** 하위 클래스로 재현한다 — 흉내가 실물보다 관대하면
		 * 거짓 초록이 된다. 여기서는 **진짜 타임라인**으로 같은 자리를 본다: 그룹의 마지막 부모 행을 펴면
		 * 그 아래 연관 행들이 그룹 **안**에 남아 있어야 한다.
		 */
		const entries = [tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중')];
		const mounted = await mountTimeline(entries, { showOutlinks: true }, {
			groupBy: { property: 'note.status', direction: 'ASC' },
			data: { groupedData: [{ key: textValue('진행중'), hasKey: () => true, entries }] },
		});
		linkVault(mounted, { 'notes/Note A.md': ['notes/Child A.md', 'notes/Child B.md'] });
		mounted.view.onDataUpdated();
		tlLinkToggle(mounted.containerEl).dispatch('click');

		const rowsEl = mounted.containerEl.find('bases-plus-rows');
		const kids = rowsEl.children.filter((el) => !isHidden(el));
		const last = kids[kids.length - 1];

		check('연관 행이 실제로 붙었다', tlLinkedRows(mounted.containerEl).length === 2, String(tlLinkedRows(mounted.containerEl).length));
		/*
		 * 묶음 5 의 `lastRowOf(rowsEl)` 가 읽는 바로 그 자리다 — 부모 행이면 그룹 끝이 어긋난다.
		 * **마지막 자식이 아니라 마지막 행**을 본다: 행 상자에는 행 아닌 것도 살고(드롭 표시자·헤딩·푸터)
		 * 그쪽 계약이 그것을 건너뛰는 쪽으로 좁혀졌다. 자식으로 재면 표시자가 뒤로 가는 날 헛경보가 난다.
		 */
		check('마지막 행은 연관 행이다', lastRow(rowsEl).hasClass('is-linked'), Array.from(lastRow(rowsEl).classes).join(' '));
		check('마지막 자식이 곧 마지막 행은 아니다 (지금은 우연히 같다)', last === lastRow(rowsEl));
		/*
		 * 부모 바로 뒤에 붙는다 — 떨어지면 그룹 끝 계산이 다시 어긋난다(묶음 5 계약의 전제다).
		 * **행만 센다**: 행 상자에는 드롭 표시자 같은 행 아닌 요소도 산다(첫 판정에서 그것을 부모로 셌다).
		 */
		const rows = kids.filter((el) => el.hasClass('bases-plus-row'));
		check('연관 행은 부모 바로 뒤다', !rows[0].hasClass('is-linked') && rows[1].hasClass('is-linked') && rows[2].hasClass('is-linked'),
			rows.map((el) => (el.hasClass('is-linked') ? 'L' : 'P')).join(''));
		/*
		 * 행 뒤에 **행 아닌** 요소가 붙어도 마지막 행은 그대로여야 한다 — 묶음 5 [168] 이 흉내로 보는 자리를
		 * 실물 타임라인에서 한 번 더 본다. 표시자를 뒤로 옮기는 날의 회귀선이다.
		 */
		rowsEl.createDiv({ cls: 'bases-plus-drop-indicator' });
		check('행 아닌 것이 뒤에 붙어도 마지막 행은 연관 행이다', lastRow(rowsEl).hasClass('is-linked'), Array.from(lastRow(rowsEl).classes).join(' '));
		check('그때는 마지막 자식과 갈린다', rowsEl.children[rowsEl.children.length - 1] !== lastRow(rowsEl));

		// 접으면 마지막 행이 다시 부모 행이다 — 그룹 끝도 함께 돌아온다.
		tlLinkToggle(mounted.containerEl).dispatch('click');
		check('접으면 마지막 행이 다시 부모다', !lastRow(rowsEl).hasClass('is-linked'), Array.from(lastRow(rowsEl).classes).join(' '));
		mounted.view.unload();
	}

	console.log('\n[230] 연관 행의 칸 — 윗줄과 같은 개수·같은 폭이다 (1.1 확인 발견 2)');
	resetStubs();
	{
		/*
		 * 마스터 확인 화면에서 연관 행만 왼쪽 속성 칸(시작·status·tags)이 비고 **칸 경계선이 없었다**.
		 * 이름 칸 하나가 판 전체를 차지했기 때문이다. 연관 행은 행 풀 밖이라 표가 열 폭을 칠할 때 닿지 않는다 —
		 * 그래서 폭을 칠하는 **모든 길**(처음 그리기·정한 폭·끄는 중·되돌리기·열 수 변화)에서 윗줄과 같은지 본다.
		 */
		const props = ['file.name', 'note.status', 'note.start', 'note.end'];
		const mounted = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')], { showOutlinks: true }, { properties: props });
		linkVault(mounted, { 'notes/Note A.md': ['notes/Child A.md'] });
		mounted.view.onDataUpdated();
		tlLinkToggle(mounted.containerEl).dispatch('click');

		const parent = () => mounted.containerEl.findAll('bases-plus-row').find((el) => !el.hasClass('is-linked') && !isHidden(el));
		const linked = () => tlLinkedRows(mounted.containerEl)[0];
		const flexes = (el) => cellEls(el).map((cell) => columnFlexOf(cell)).join('|');
		const same = () => flexes(linked()) === flexes(parent());
		// 칸이 모자라면 실패로 남아야 한다 — 예외로 터지면 뒤 검사가 전부 안 돈다(고치기 전 코드로 대조해 잡았다).
		const flexAt = (i) => (cellEls(linked())[i] ? columnFlexOf(cellEls(linked())[i]) : '(칸 없음)');

		check('칸 수가 윗줄과 같다', cellEls(linked()).length === 4 && cellEls(parent()).length === 4,
			`${cellEls(linked()).length} vs ${cellEls(parent()).length}`);
		check('칸마다 폭 규칙이 윗줄과 같다', same(), `${flexes(linked())} vs ${flexes(parent())}`);
		// 비면 `.bases-plus-cell` 기본(`flex: 1 1 0`)으로 떨어져 판을 균등 분배한다 — 윗줄과 어긋난다.
		check('폭이 비어 있지 않다', cellEls(linked()).every((cell) => !!columnFlexOf(cell)), flexes(linked()));
		check('이름은 첫 칸이다', cellEls(linked())[0].textContent === 'Child A', cellEls(linked())[0].textContent);
		check('나머지 칸은 빈 칸이다', cellEls(linked()).slice(1).every((cell) => cell.textContent === ''));

		// 정한 폭(`columnSize`) — 다시 그릴 때 부모 칸이 받는 그 값을 그대로 받는다.
		mounted.config.stored.columnSize = { 'note.status': 150 };
		mounted.view.onDataUpdated();
		check('정한 폭도 같다', flexAt(1) === '0 0 150px' && same(), `${flexes(linked())} vs ${flexes(parent())}`);
		delete mounted.config.stored.columnSize;
		mounted.view.onDataUpdated();

		// 끄는 중 — 표는 **다시 그리지 않고** 바뀐 열만 칠한다. 그 길에서도 연관 행이 따라와야 한다.
		const headers = headerEls(mounted.containerEl);
		headers.forEach((el, i) => { el.offsetWidth = [200, 100, 100, 100][i]; });
		const handle = resizerEl(mounted.containerEl, 1);
		handle.dispatch('pointerdown', { pointerId: 7, clientX: 300 });
		handle.dispatch('pointermove', { pointerId: 7, clientX: 340 });
		check('끄는 중에도 따라간다', flexAt(1) === '0 0 140px' && same(), `${flexes(linked())} vs ${flexes(parent())}`);
		handle.dispatch('pointerup', { pointerId: 7 });
		check('놓은 뒤에도 같다', same(), `${flexes(linked())} vs ${flexes(parent())}`);

		// 되돌리기(더블클릭) — 저장된 폭을 지우고 내용 맞춤으로 돌아가는 길이다. 이것도 다시 그리지 않는다.
		resizerEl(mounted.containerEl, 1).dispatch('dblclick', { button: 0 });
		check('되돌려도 같다', same(), `${flexes(linked())} vs ${flexes(parent())}`);

		// 열 수가 바뀌면 칸 수도 바뀐다 — 남는 칸은 지우지 않고 감춘다(요소 재사용).
		mounted.view.data = new BasesQueryResult(mounted.view.data.data, props.slice(0, 2));
		mounted.view.onDataUpdated();
		check('열을 줄이면 칸도 준다', cellEls(linked()).length === 2 && same(), `${cellEls(linked()).length} · ${flexes(linked())} vs ${flexes(parent())}`);
		mounted.view.data = new BasesQueryResult(mounted.view.data.data, props);
		mounted.view.onDataUpdated();
		check('다시 늘리면 칸도 는다', cellEls(linked()).length === 4 && same(), `${cellEls(linked()).length} · ${flexes(linked())} vs ${flexes(parent())}`);

		// 접고 다시 펴도 — 같은 id 의 요소를 다시 쓰므로 칸도 그대로 맞아야 한다.
		tlLinkToggle(mounted.containerEl).dispatch('click');
		tlLinkToggle(mounted.containerEl).dispatch('click');
		check('접었다 펴도 같다', cellEls(linked()).length === 4 && same(), `${flexes(linked())} vs ${flexes(parent())}`);
		mounted.view.unload();
	}

	console.log('\n[231] 여백 열 — 연관 행은 행 순서를 켜도 자리채움을 받는다 (1.1 확인 발견 2)');
	{
		/*
		 * 행 순서를 켜면 쿼리 행에는 16px 손잡이가 서는데 연관 행에는 없다(순서 대상이 아니다 — [184]).
		 * 자리채움이 없으면 그 줄만 16px 짧게 시작해 **트랙과 오늘 칸이 윗줄보다 왼쪽으로 밀리고**, 빈 여백 열
		 * 사이로 자기 트랙이 비쳐 **세로선이 한 줄 더** 생긴다(캡처의 세 증상 중 둘). 픽셀 판정은 프리뷰
		 * `timelineOutlinksGrid` 의 `outlinkGrid.aligned` 가 맡고, 여기서는 그 규칙이 살아 있는지를 지킨다.
		 */
		const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
		const at = css.indexOf('.bases-plus-row.is-linked::before');
		const open = css.indexOf('{', at);
		const selectorText = at === -1 ? '' : css.slice(css.lastIndexOf('}', at) + 1, open);
		const body = at === -1 ? '' : css.slice(open, css.indexOf('}', open));
		const item = selectorText.split(',').map((s) => s.trim()).find((s) => s.indexOf('is-linked::before') !== -1) || '';

		check('연관 행 자리채움 규칙이 있다', at !== -1);
		check('타임라인 순서 모드에 걸린다', item.indexOf('.bases-plus-view.is-timeline.is-ordering') === 0, item);
		check('행 순서를 켠 경우를 빼지 않는다', item.indexOf('is-row-ordering') === -1, item);
		check('여백 열 폭을 차지한다', /flex:\s*0 0 var\(--bases-plus-order-gutter\)/.test(body), body.replace(/\s+/g, ' '));
		check('가로 스크롤에도 남는다', /position:\s*sticky/.test(body) && /inset-inline-start:\s*0/.test(body));
		check('불투명하게 덮는다', /background-color:\s*var\(--background-primary\)/.test(body));
	}

	console.log('\n[232] 접힌 그룹 — 부모가 감춰지면 연관 행도 붙지 않는다 (발견 2 조사 중 발견)');
	resetStubs();
	{
		/*
		 * 그룹을 접으면 부모 행은 감춰지는데 연관 행은 그대로 붙어 **접힌 헤딩 아래에 떠 있는 줄**이 됐다
		 * (`afterRowAppended` 가 부모가 감춰졌는지 안 봤다). 펼침은 그대로 기억해야 그룹을 다시 펴면 돌아온다.
		 */
		const entries = [tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중'), tlEntry('Note B', '2026-08-13', '2026-08-14', '완료')];
		const mounted = await mountTimeline(entries, { showOutlinks: true }, {
			groupBy: { property: 'note.status', direction: 'ASC' },
			data: {
				groupedData: [
					{ key: textValue('진행중'), hasKey: () => true, entries: [entries[0]] },
					{ key: textValue('완료'), hasKey: () => true, entries: [entries[1]] },
				],
			},
		});
		linkVault(mounted, { 'notes/Note A.md': ['notes/Child A.md', 'notes/Child B.md'] });
		mounted.view.onDataUpdated();
		tlLinkToggle(mounted.containerEl).dispatch('click');
		check('펴면 연관 행이 있다', tlLinkedRows(mounted.containerEl).length === 2, String(tlLinkedRows(mounted.containerEl).length));

		const heading = () => mounted.containerEl.findAll('bases-plus-group-heading').filter((el) => !isHidden(el))[0];
		heading().dispatch('click');
		check('그룹이 접혔다', heading().hasClass('is-collapsed'));
		check('접힌 그룹 아래에 연관 행이 남지 않는다', tlLinkedRows(mounted.containerEl).length === 0, String(tlLinkedRows(mounted.containerEl).length));

		heading().dispatch('click');
		check('그룹을 다시 펴면 연관 행이 돌아온다', tlLinkedRows(mounted.containerEl).length === 2, String(tlLinkedRows(mounted.containerEl).length));
		mounted.view.unload();
	}
}

// ── 1.1 확인 후 수정 — 표-4 목록 값 편집 · 발견 1 태그의 `#` ───────────────────────────────────────
async function tableFix11Tests() {
	console.log('\n[220] 표-4 — 값이 둘 이상인 칸도 실물 더블클릭으로 고친다');
	resetStubs();
	{
		/*
		 * 마스터 확인: "하나만 들어가 있다면 정상으로 수정 되었다. 두개 이상부터 더블클릭해도 아무런 반응이 없다".
		 * 알약이 둘 이상이면 누르는 순간 순서 끌기가 시작돼 뷰 루트가 포인터 캡처를 쥐었고, 실물은 그 뒤의
		 * click·dblclick 을 루트로 보낸다(크로미움 149 CDP 실측). 이 검사는 그 이벤트 순서를 그대로 흉내 낸다.
		 */
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['기획', '검수']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];
		const pills = () => cell.findAll('multi-select-pill');
		const editInput = () => cell.find('bases-plus-pill-input');
		const dragRoot = dragRootOf(containerEl);

		/*
		 * 상시 입력칸에서 치던 중에 알약을 더블클릭한다. 알약 누름은 포커스를 옮기지 않으므로 포커스는 입력칸에
		 * 남아 있다가 알약 입력으로 옮겨 가며 blur 가 난다 — 아래 "재그리기 금지가 안 풀린다" 를 보려면 이 순서가 필요하다.
		 */
		cell.find('bases-plus-chip-input').focus();
		realDoubleClick(pills()[1], 61);
		check('알약이 둘이어도 더블클릭하면 입력이 뜬다', editInput() !== null);
		check('누른 그 알약을 고친다', editInput() !== null && editInput().value === '검수', JSON.stringify(editInput() && editInput().value));
		check('제자리 더블클릭은 끌기가 아니다 (캡처가 없다)', dragRoot.captured === null, String(dragRoot.captured));

		/*
		 * 고치러 들어가면 포커스가 상시 입력칸에서 알약 입력으로 옮겨 가며 상시 입력칸이 blur 된다(실물은 늘 그렇다).
		 * 그 blur 가 재그리기 금지를 풀면 고치는 도중 갱신이 칸을 새로 그려 치던 값이 사라진다.
		 *
		 * 예전에는 스텁 한정 단언이었다 — 실물은 갱신 때 표가 행을 다시 붙여(`syncGroups` 의 appendChild) 행 안의
		 * 포커스가 빠지고 알약 입력이 blur 로 확정됐는데, 스텁은 그 blur 를 "알려진 빈틈"으로 막아 뒀다. 1.2 요구 11 에서
		 * 행 세우기를 "제자리면 옮기지 않는다"로 고치고 스텁도 옮기기 blur 를 실물대로 낸다 — 이제 실물에서도 성립하는 단언이다.
		 */
		// 대조군(고치기 전 번들)에서도 뒤의 검사가 돌아 빨개지도록 빈 입력으로 받친다 — 여기서 멈추면 결함 수를 못 센다.
		const editing = editInput() || new FakeEl('input');
		editing.value = '검수 완료';
		view.data = { data: [entry], properties: props };
		view.onDataUpdated();
		check('고치는 도중 갱신이 와도 입력이 산다', editInput() === editing && editing.value === '검수 완료', String(editInput() === editing));

		editing.dispatch('keydown', { key: 'Enter' });
		await wait();
		check('Enter 로 확정해 저장한다', ((frontmatter['notes/Note A.md'] || {}).tags || []).join('|') === '기획|검수 완료', JSON.stringify(frontmatter['notes/Note A.md']));
		view.unload();
	}

	resetStubs();
	{
		// 대조 — 알약이 하나인 칸은 전에도 됐다(슬롯이 하나라 끌기가 시작되지 않았다). 지금도 그대로다.
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['기획']) });
		const { app } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];

		realDoubleClick(cell.findAll('multi-select-pill')[0], 62);
		check('알약이 하나인 칸도 그대로 된다', cell.find('bases-plus-pill-input') !== null);
		view.unload();
	}

	resetStubs();
	{
		// 끌기는 그대로 산다 — 누른 채 문턱을 넘겨 움직이면 시작하고, 그때부터 캡처는 루트가 쥔다.
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['가', '나']) });
		const { app } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];
		const chips = cell.find('bases-plus-chips');
		const dragRoot = dragRootOf(containerEl);
		const first = cell.findAll('multi-select-pill')[0];

		chips.dispatch('pointerdown', { pointerId: 63, button: 0, buttons: 1, clientX: 5, clientY: 5, target: first });
		// 칸 밖에서 버튼을 떼면 칸은 pointerup 을 못 받는다 — 그다음 이동은 버튼이 없는 이동이다.
		chips.dispatch('pointermove', { pointerId: 63, button: -1, buttons: 0, clientX: 40, clientY: 5 });
		check('버튼을 뗀 뒤의 이동으로는 시작하지 않는다', dragRoot.captured === null, String(dragRoot.captured));

		chips.dispatch('pointerdown', { pointerId: 64, button: 0, buttons: 1, clientX: 5, clientY: 5, target: first });
		chips.dispatch('pointermove', { pointerId: 64, button: -1, buttons: 1, clientX: 5, clientY: 9 });
		check('세로로 문턱을 넘겨도 끌기다 (가로+세로 이동량)', dragRoot.captured === 64, String(dragRoot.captured));
		dragRoot.dispatch('pointercancel', { pointerId: 64 });
		view.unload();
	}

	console.log('\n[221] 표-4 — 목록 속성에 글자로 적힌 값도 알약 하나다 (코어 `Gp`)');
	resetStubs();
	{
		/*
		 * 마스터 확인: "텍스트 형태로 입력된 값은 수정이 안되었다. 텍스트 형태로 나열된 값을 실제 문서를 열었을때
		 * 하나로 보였다". 실제 볼트에서 `status`(multitext)가 노트마다 `status: 진행중`(글자)과 `- 완료`(목록)로
		 * 섞여 있다. 글자 쪽은 값이 문자열로 와서 평문으로 그려졌고, 눌러도 편집이 목록 종류라 막혀 반응이 없었다.
		 * 코어는 그 글자를 알약 하나로 감싼다 — 문서 속성에서 "하나로" 보인 것이 그것이다.
		 */
		const props = ['file.name', 'note.status'];
		const entry = makeEntry('Note A', { 'note.status': textValue('진행중') });
		const { app, frontmatter } = makeApp('visible', null, { status: 'multitext' });
		seedFrontmatter(app, frontmatter, entry, { status: '진행중' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];

		check('글자 값이 알약 하나로 선다', pillTexts(cell).join('|') === '진행중', JSON.stringify(pillTexts(cell)));
		check('치는 칸이다 (텍스트 커서)', cell.hasClass('is-typing'));

		realDoubleClick(cell.findAll('multi-select-pill')[0], 71);
		const editEl = cell.find('bases-plus-pill-input') || new FakeEl('input');
		check('더블클릭으로 고칠 수 있다', editEl.parent !== null && editEl.value === '진행중', JSON.stringify(editEl.value));
		editEl.value = '보류';
		editEl.dispatch('keydown', { key: 'Enter' });
		await wait();
		// 코어 위젯도 고치면 목록으로 쓴다(알약 편집기의 onChange 가 배열을 넘긴다).
		check('고치면 목록으로 저장한다 (코어 위젯과 같다)', JSON.stringify((frontmatter['notes/Note A.md'] || {}).status) === '["보류"]', JSON.stringify((frontmatter['notes/Note A.md'] || {}).status));
		view.unload();
	}

	resetStubs();
	{
		// 쉼표가 든 글자는 **나누지 않는다** — 원문이 값 하나면 알약도 하나다(코어 `Gp` 는 글자를 나누지 않는다).
		const props = ['file.name', 'note.status', 'note.since'];
		const entry = makeEntry('Note A', { 'note.status': textValue('대기, 보류'), 'note.since': dateValue('2026-08-01') });
		const { app, frontmatter } = makeApp('visible', null, { status: 'multitext', since: 'multitext' });
		seedFrontmatter(app, frontmatter, entry, { status: '대기, 보류', since: '2026-08-01' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cells = cellEls(rowEl(containerEl));

		check('쉼표가 든 글자도 알약 하나다', pillTexts(cells[1]).join('|') === '대기, 보류', JSON.stringify(pillTexts(cells[1])));
		// 날짜 모양 글자는 값이 날짜로 온다 — 목록 속성이면 날짜 입력이 아니라 알약이다(코어 위젯과 같다).
		check('날짜 모양 글자도 목록 속성이면 알약이다', pillTexts(cells[2]).join('|') === '2026-08-01' && cells[2].find('bases-plus-date-input') === null, JSON.stringify(pillTexts(cells[2])));

		// 글자 하나에 항목을 더하면 목록이 된다 — 원래 글자는 그대로 첫 항목이다.
		const input = cells[1].find('bases-plus-chip-input') || new FakeEl('input');
		input.value = '진행';
		input.dispatch('keydown', { key: 'Enter' });
		await wait();
		check('항목을 더하면 원래 글자 뒤에 붙는다', JSON.stringify((frontmatter['notes/Note A.md'] || {}).status) === '["대기, 보류","진행"]', JSON.stringify((frontmatter['notes/Note A.md'] || {}).status));
		view.unload();
	}

	resetStubs();
	{
		// 텍스트로 등록된 속성의 글자는 그대로 평문 편집이다 — 알약으로 바뀌는 것은 목록 속성뿐이다(긍정형).
		const props = ['file.name', 'note.memo'];
		const entry = makeEntry('Note A', { 'note.memo': textValue('가, 나') });
		const { app, frontmatter } = makeApp('visible', null, { memo: 'text' });
		seedFrontmatter(app, frontmatter, entry, { memo: '가, 나' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];

		check('텍스트 속성은 알약이 아니다', cell.findAll('multi-select-pill').length === 0);
		cell.dispatch('click', { target: plainTarget });
		check('텍스트 속성은 눌러서 평문 편집이다', cell.find('bases-plus-cell-input') !== null);
		view.unload();
	}

	console.log('\n[222] 발견 1 — 태그는 적힌 그대로 보이고, 고쳐도 `#` 이 붙지 않는다');
	resetStubs();
	{
		/*
		 * 코어는 `note.tags` 의 항목마다 `#` 을 붙인 값을 준다. 그 값으로 그리고 저장하던 탓에 원문에 없는 `#` 이
		 * 보였고, 알약 하나를 고치거나 더하면 **손대지 않은 항목까지** `#` 이 붙어 써졌다 — 한 노트에
		 * `"#검토"`·`검토` 가 섞여 쌓인 것이 이것이다. 이제 프론트매터 원문을 읽고 원문을 그대로 쓴다(코어 표·문서 속성과 같은 자리).
		 */
		const props = ['file.name', 'note.tags'];
		const a = makeEntry('Note A', { 'note.tags': tagListValue(['검토', '#기획']) });
		const b = makeEntry('Note B', { 'note.tags': tagListValue(['자료']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		seedFrontmatter(app, frontmatter, a, { tags: ['검토', '#기획'] });
		seedFrontmatter(app, frontmatter, b, { tags: ['자료'] });
		putInVault(app, a, b);
		const { view, containerEl } = await mount(app, [a, b], null, null, props);
		const cell = () => cellEls(rowEl(containerEl))[1];

		check('적힌 그대로 보인다 (`#` 을 붙이지 않는다)', pillTexts(cell()).join('|') === '검토|#기획', pillTexts(cell()).join('|'));

		const input = cell().find('bases-plus-chip-input');
		input.value = '배포';
		input.dispatch('keydown', { key: 'Enter' });
		await wait();
		check('더해도 다른 항목은 원문 그대로 저장된다', JSON.stringify((frontmatter['notes/Note A.md'] || {}).tags) === '["검토","#기획","배포"]', JSON.stringify((frontmatter['notes/Note A.md'] || {}).tags));

		realDoubleClick(cell().findAll('multi-select-pill')[0], 81);
		const editEl = cell().find('bases-plus-pill-input') || new FakeEl('input');
		check('고칠 때 입력에도 `#` 이 없다', editEl.parent !== null && editEl.value === '검토', JSON.stringify(editEl.value));
		editEl.value = '검토 끝';
		editEl.dispatch('keydown', { key: 'Enter' });
		await wait();
		check('고쳐도 다른 항목에 `#` 이 붙지 않는다', JSON.stringify((frontmatter['notes/Note A.md'] || {}).tags) === '["검토 끝","#기획","배포"]', JSON.stringify((frontmatter['notes/Note A.md'] || {}).tags));

		// 제안 후보도 원문이다 — 고르면 그 글자가 그대로 저장되므로 `#` 붙은 후보를 내면 `#` 이 저장된다.
		const suggest = stub.AbstractInputSuggest.instances[0];
		const offered = suggest ? suggest.getSuggestions('') : [];
		check('제안 후보에 `#` 이 붙지 않는다', offered.indexOf('자료') !== -1 && offered.indexOf('#자료') === -1, offered.join('|'));
		view.unload();
	}

	resetStubs();
	{
		// 캐시가 없으면(마크다운이 아닌 파일 등) 값 객체로 떨어진다 — 알약이 비지 않는다.
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['가', '나']) });
		const { app } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);

		check('캐시가 없으면 값 객체로 읽는다', pillTexts(cellEls(rowEl(containerEl))[1]).join('|') === '가|나', pillTexts(cellEls(rowEl(containerEl))[1]).join('|'));
		view.unload();
	}

	resetStubs();
	{
		// 타임라인은 표의 칸을 그대로 물려받는다 — 같은 원문 읽기라 여기서도 `#` 이 안 붙는다(발견 1 — 표·타임라인).
		const entry = tlEntry('Note A', '2026-08-10', '2026-08-12');
		const base = entry.getValue;
		entry.getValue = (prop) => (prop === 'note.tags' ? tagListValue(['검토', '기획']) : base(prop));
		const mounted = await mountTimeline([entry], null, {
			properties: ['file.name', 'note.tags'],
			types: Object.assign({}, TL_TYPES, { tags: 'tags' }),
		});
		seedFrontmatter(mounted.app, mounted.frontmatter, entry, { tags: ['검토', '기획'] });
		mounted.view.onDataUpdated();

		const tagCell = mounted.containerEl.findAll('bases-plus-chips')[0];
		check('타임라인 왼쪽 표에서도 `#` 없이 보인다', !!tagCell && pillTexts(tagCell.parent).join('|') === '검토|기획', tagCell ? pillTexts(tagCell.parent).join('|') : '(알약 칸 없음)');

		const input = tagCell ? tagCell.find('bases-plus-chip-input') : new FakeEl('input');
		input.value = '배포';
		input.dispatch('keydown', { key: 'Enter' });
		await wait();
		check('타임라인에서 더해도 `#` 이 안 붙는다', JSON.stringify((mounted.frontmatter['notes/Note A.md'] || {}).tags) === '["검토","기획","배포"]', JSON.stringify((mounted.frontmatter['notes/Note A.md'] || {}).tags));
		mounted.view.unload();
	}

	console.log('\n[223] 공통-6 — 캔버스는 볼트 최상위에서도 만들어지고 새 탭으로 열린다');
	resetStubs();
	{
		/*
		 * 그룹이 자리를 정하지 않는 묶음("없음")에서는 새 파일 위치 설정을 따른다. 기본값은 볼트 최상위이고 그 폴더의
		 * 경로는 `/` 다 — 전에는 그 `/` 로 폴더를 만들려다 코어가 "Folder already exists." 로 던져 **아무 일도 없었다**.
		 */
		const props = ['file.name', 'note.status'];
		const a = makeEntry('A', { 'note.status': textValue('진행중') });
		const b = makeEntry('B', { 'note.status': nullValue() });
		const { app, opened } = makeApp('visible', null, { status: 'text' });
		app.workspace.activeFile = Object.assign(new TFile('Demo.base'), {});
		const mounted = await mount(app, [a, b], null, null, props);

		mounted.view.config.groupBy = { property: 'note.status', direction: 'ASC' };
		mounted.view.data = {
			data: [a, b],
			properties: props,
			groupedData: [
				{ key: textValue('진행중'), hasKey: () => true, entries: [a] },
				{ key: nullValue(), hasKey: () => false, entries: [b] },
			],
		};
		mounted.view.onDataUpdated();

		const heads = headingEls(mounted.containerEl);
		heads[heads.length - 1].find('bases-plus-group-add').dispatch('click');
		Menu.instances[Menu.instances.length - 1].items[1].click();
		await wait();

		const created = Object.keys(app.vault.files).filter((path) => path.endsWith('.canvas'));
		check('최상위 폴더(`/`)에서도 캔버스가 만들어진다', created.join('|') === 'Untitled.canvas', created.join('|') || '(없음)');
		check('만든 캔버스를 새 탭으로 연다', opened.tabs.length === 1 && opened.tabs[0].kind === 'tab', JSON.stringify(opened.tabs.map((tab) => tab.kind)));
		check('이름부터 고치게 연다 (코어와 같은 상태)', !!opened.tabs[0] && opened.tabs[0].state.eState.rename === 'all', JSON.stringify(opened.tabs[0] && opened.tabs[0].state));
		// 자리 규칙은 **캔버스의 것**을 묻는다 — 두 번째 인자의 확장자로 코어가 캔버스 플러그인의 설정을 고른다.
		const asked = app.fileManager.parentRequests[0] || {};
		check('캔버스 자리 규칙을 묻는다', String(asked.newFilePath).endsWith('.canvas') && asked.sourcePath === 'Demo.base', JSON.stringify(asked));
		check('"없음" 묶음은 그 그룹 자체라 안내가 없다', Notice.messages.length === 0, JSON.stringify(Notice.messages));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 새 캔버스 위치가 폴더로 정해져 있으면 그 폴더다 — 캔버스 플러그인 설정이 그 자리를 준다.
		const props = ['file.name', 'note.status'];
		const a = makeEntry('A', { 'note.status': textValue('진행중') });
		const { app } = makeApp('visible', null, { status: 'text' });
		app.vault.folders['캔버스'] = new stub.TFolder('캔버스');
		app.fileManager.newFileParent = app.vault.folders['캔버스'];
		const { view, containerEl } = await mountGroups5Like(app, [a], props);

		headingEls(containerEl)[0].find('bases-plus-group-add').dispatch('click');
		Menu.instances[Menu.instances.length - 1].items[1].click();
		await wait();
		check('정해진 폴더에 만든다', app.vault.files['캔버스/Untitled.canvas'] !== undefined, Object.keys(app.vault.files).join('|'));
		check('속성 그룹이라 그 폴더에 만들었다고 알린다', Notice.messages.some((text) => text.indexOf('캔버스') !== -1), JSON.stringify(Notice.messages));
		view.unload();
	}

	resetStubs();
	{
		// 폴더 그룹의 최상위 묶음 값은 `/` 다(코어 `file.folder` = `parent.path`) — 거기서도 만들어진다.
		const props = ['file.name'];
		const a = makeEntry('A');
		const { app, opened } = makeApp('visible');
		const mounted = await mount(app, [a], null, null, props);

		mounted.view.config.groupBy = { property: 'file.folder', direction: 'ASC' };
		mounted.view.data = {
			data: [a],
			properties: props,
			groupedData: [{ key: textValue('/'), hasKey: () => true, entries: [a] }],
		};
		mounted.view.onDataUpdated();

		headingEls(mounted.containerEl)[0].find('bases-plus-group-add').dispatch('click');
		Menu.instances[Menu.instances.length - 1].items[1].click();
		await wait();
		check('최상위 폴더 묶음(`/`)에서도 만들어진다', app.vault.files['Untitled.canvas'] !== undefined, Object.keys(app.vault.files).join('|') || '(없음)');
		check('그 캔버스를 연다', opened.tabs.length === 1, String(opened.tabs.length));
		mounted.view.unload();
	}

}

// ── 공용 — 폴더 그룹의 최상위 묶음 `/` (공통-1·4·5 · 신규-1) ──────────────────────────────────
/**
 * `file.folder` 로 묶은 표 — 최상위 파일들의 묶음 값은 실물에서 **`/`** 다(1.15.0 app.js 오프셋 1978451
 * `case"folder":return new te(i.parent.path)`, 최상위 폴더는 `isRoot(){return this.path==="/"}`).
 * 기존 검사는 최상위 묶음을 빈 문자열로 흉내 내 이 경로를 한 번도 안 탔다([114]).
 * 이름 칸은 실물처럼 파일 링크다 — 이름 끌기가 그 링크를 잡는다.
 */
async function mountRootFolderGroups(stored) {
	const props = ['file.name'];
	const a = makeEntry('A', { 'file.file': fileValue('A') });
	const b = makeEntry('B', { 'file.file': fileValue('B') });
	const { app, opened, frontmatter } = makeApp('visible');
	app.vault.folders.notes = new stub.TFolder('notes');
	const mounted = await mount(app, [a, b], { stored: Object.assign({}, stored) }, null, props);

	mounted.view.config.groupBy = { property: 'file.folder', direction: 'ASC' };
	mounted.view.data = {
		data: [a, b],
		properties: props,
		groupedData: [
			{ key: textValue('notes'), hasKey: () => true, entries: [a] },
			{ key: textValue('/'), hasKey: () => true, entries: [b] },
		],
	};
	mounted.view.onDataUpdated();
	layoutRowsArea(mounted.containerEl, 30);

	return Object.assign(mounted, { app, opened, frontmatter, entries: [a, b] });
}

async function rootFolderGroupTests() {
	console.log('\n[224] 폴더 그룹의 최상위 묶음 `/` — 옮기기·더하기가 볼트 최상위로 간다');
	/*
	 * 묶음 값 `/` 를 폴더로 그대로 쓰면 폴더 만들기가 `'/'.split('/')` = ['', ''] 를 돌아 `createFolder('')` 를 부르고,
	 * 실물은 그것을 `/` 로 정규화해 "Folder already exists." 로 던진다(오프셋 1285369) — 옮기기가 조용히 실패한다.
	 * 하네스의 createFolder 는 실물처럼 빈 이름·`/` 에 던진다. 네 경로를 모두 본다.
	 */
	resetStubs();
	{
		// ① 그룹 `+` (공통-4·5) — 코어가 notes/ 에 만든 새 노트를 최상위로 옮긴다.
		const mounted = await mountGroupAdd('file.folder', '/', { folders: ['notes'] });
		await clickGroupAdd(mounted);

		check('그룹 + — 최상위 묶음이면 최상위로 옮긴다', renamedPath(mounted) === 'Untitled.md', String(renamedPath(mounted)));
		check('그룹 + — 폴더를 만들지 않는다', Object.keys(mounted.app.vault.folders).join('|') === 'notes', Object.keys(mounted.app.vault.folders).join('|'));
		check('그룹 + — 안내는 "볼트 최상위"라고 부른다', Notice.messages.some((text) => text.indexOf('the vault folder') !== -1), Notice.messages.join(' | '));
		mounted.view.unload();
	}

	resetStubs();
	{
		// ② 행 손잡이 끌기 (공통-1) — notes/A 를 최상위 묶음 헤딩 위에 놓는다.
		const mounted = await mountRootFolderGroups({ manualOrderEnabled: true });
		const dragRoot = dragRootOf(mounted.containerEl);
		// 화면 순서: 헤딩(notes) 0 · A 30 · 헤딩(/) 60 · B 90.
		handleOf(visibleRowEls(mounted.containerEl)[0]).dispatch('pointerdown', { pointerId: 101, button: 0, clientY: 35 });
		dragRoot.dispatch('pointermove', { pointerId: 101, clientY: 70 });
		dragRoot.dispatch('pointerup', { pointerId: 101, clientY: 70 });
		await wait();

		check('손잡이 끌기 — 최상위로 옮긴다', mounted.opened.renamed?.path === 'A.md', JSON.stringify(mounted.opened.renamed?.path));
		mounted.view.unload();
	}

	resetStubs();
	{
		// ③ 이름 끌기 (공통-1 · 수동 순서 없이) — 링크를 잡아 최상위 묶음 헤딩에 놓는다.
		const mounted = await mountRootFolderGroups({});
		armCoreBasesDrop(mounted.containerEl);
		const linkEl = cellEls(visibleRowEls(mounted.containerEl)[0])[0].find('internal-link');
		const heading = headingEls(mounted.containerEl)[1];
		const { dataTransfer } = nameDragTo(mounted, linkEl, heading, 70, 102);
		heading.bubble('drop', { dataTransfer, clientY: 70 });
		linkEl.bubble('dragend', {});
		await wait();

		check('이름 끌기 — 최상위로 옮긴다', mounted.opened.renamed?.path === 'A.md', JSON.stringify(mounted.opened.renamed?.path));
		mounted.view.unload();
	}

	resetStubs();
	{
		// ④ 칸반 카드 끌기 (신규-1) — 폴더로 묶은 보드에서 notes 열의 카드를 최상위 열로 옮긴다.
		const a = kbEntry('A', '진행중');
		const c = kbEntry('C', '완료');
		const mounted = await mountKanban([a, c], [kbGroup('notes', [a]), kbGroup('/', [c])], {}, {
			groupBy: { property: 'file.folder', direction: 'ASC' },
		});
		mounted.app.vault.folders.notes = new stub.TFolder('notes');
		layoutBoard(mounted.containerEl);
		const rootEl = mounted.containerEl.find('bases-plus-view');
		const card = kbCards(kbColumns(mounted.containerEl)[0])[0];

		card.bubble('pointerdown', { pointerId: 103, clientX: 10, clientY: 60 });
		rootEl.dispatch('pointermove', { pointerId: 103, clientX: 260, clientY: 60 });
		rootEl.dispatch('pointerup', { pointerId: 103, clientX: 260, clientY: 60 });
		await wait();

		check('칸반 끌기 — 최상위로 옮긴다', mounted.opened.renamed?.path === 'A.md', JSON.stringify(mounted.opened.renamed?.path));
		mounted.view.unload();
	}

}

/** 속성(`note.status`) 그룹 하나로 표를 세운다 — 캔버스 자리 검사가 앱을 먼저 꾸민 뒤 붙인다. */
async function mountGroups5Like(app, entries, props) {
	const mounted = await mount(app, entries, null, null, props);

	mounted.view.config.groupBy = { property: 'note.status', direction: 'ASC' };
	mounted.view.data = {
		data: entries,
		properties: props,
		groupedData: [{ key: textValue('진행중'), hasKey: () => true, entries }],
	};
	mounted.view.onDataUpdated();

	return mounted;
}

// ── 1.1 수정 — 끌기 (공통-1 이름 끌기 · 신규-1 칸반 끌기·페이저) ─────────────────────────
/**
 * 그룹 둘(진행중 A·B / 완료 C)짜리 표 — **이름 칸이 실물처럼 파일 링크다**(`file.file` 값). mountGroups5 는
 * 이 값이 없어 이름이 평문으로 그려지므로, 링크를 잡고 끄는 이 경로를 태울 수 없다.
 */
async function mountNameDrag(stored, groupedValues) {
	const props = ['file.name', 'note.status'];
	const groups = groupedValues || { 진행중: ['A', 'B'], 완료: ['C'] };
	const entries = [];
	const groupedData = Object.keys(groups).map((value) => {
		const list = groups[value].map((name) =>
			makeEntry(name, { 'file.file': fileValue(name), 'note.status': textValue(value) })
		);
		entries.push(...list);
		return { key: textValue(value), hasKey: () => true, entries: list };
	});
	const { app, frontmatter } = makeApp('visible', null, { status: 'text' });
	const mounted = await mount(app, entries, { stored: Object.assign({}, stored) }, null, props);

	mounted.view.config.groupBy = { property: 'note.status', direction: 'ASC' };
	mounted.view.data = { data: entries, properties: props, groupedData };
	mounted.view.onDataUpdated();
	layoutRowsArea(mounted.containerEl, 30);

	return Object.assign(mounted, { app, frontmatter, entries, core: armCoreBasesDrop(mounted.containerEl) });
}

/**
 * 코어 Bases 컨트롤러가 `.bases-view` 에 거는 드롭 처리를 **같은 계약으로** 세운다(1.15.0 app.js 오프셋 2227683 이
 * 부르는 dragManager.handleDrop, 오프셋 1570724): dragenter·dragover 에서 `defaultPrevented` 가 아니면 가로채
 * 뷰 전체를 `is-being-dragged-over` 로 칠하고, drop 에서도 `defaultPrevented` 가 아니면 "base 에 넣기"를 한다.
 * 이것이 없으면 우리 루트가 먼저 받아 코어를 물러서게 하는지 — 마스터가 본 그림의 반대편 — 를 잴 수 없다.
 */
function armCoreBasesDrop(containerEl) {
	const core = { hovered: false, drops: 0 };
	const over = (evt) => {
		if (evt.defaultPrevented) return;
		evt.preventDefault();
		core.hovered = true;
	};
	containerEl.addEventListener('dragenter', over);
	containerEl.addEventListener('dragover', over);
	containerEl.addEventListener('drop', (evt) => {
		if (evt.defaultPrevented) return;
		evt.preventDefault();
		core.drops++;
	});
	return core;
}

/**
 * 실물 순서 그대로 이름 링크를 끈다 — 실브라우저 실측 로그:
 *   pointerdown → pointermove → **dragstart → pointercancel** → dragenter → dragover… → drop → dragend
 * pointercancel 이 dragstart **뒤**에 온다는 것이 걸린다 — 끊긴 포인터 정리가 막 시작한 이름 끌기를 지우면 안 된다.
 * 대상 위 이벤트는 그 자리의 요소에서 쏘아 위로 전파한다(우리 루트 → 코어 `.bases-view` 차례).
 */
function nameDragTo(mounted, linkEl, overEl, clientY, pointerId) {
	const dataTransfer = { dropEffect: 'none', effectAllowed: 'all' };
	linkEl.bubble('pointerdown', { pointerId, clientY: 35 });
	linkEl.bubble('pointermove', { pointerId, clientY: 38 });
	linkEl.bubble('dragstart', { dataTransfer, clientY: 38 });
	linkEl.bubble('pointercancel', { pointerId });
	overEl.bubble('dragenter', { dataTransfer, clientY });
	const over = overEl.bubble('dragover', { dataTransfer, clientY });
	return { dataTransfer, over };
}

async function dragFixTests() {
	console.log('\n[215] 공통-1 이름을 끌어 다른 그룹으로 — 실물 드래그 순서 (마스터 "base 전체가 활성화되고 이동 안 됨")');
	resetStubs();
	{
		// 마스터 기본 상태 — 수동 순서를 안 켰다. 행 손잡이는 그려지지 않고, 잡을 수 있는 것은 이름 링크뿐이다.
		const mounted = await mountNameDrag({});
		const rows = visibleRowEls(mounted.containerEl);
		const headings = headingEls(mounted.containerEl);
		const linkEl = cellEls(rows[0])[0].find('internal-link');

		check('이름 칸이 파일 링크다(실물 renderFileLink 자리)', linkEl !== null);

		// 화면 순서: 헤딩(진행중) 0 · A 30 · B 60 · 헤딩(완료) 90 · C 120.
		const { dataTransfer, over } = nameDragTo(mounted, linkEl, headings[1], 100, 81);
		check('다른 그룹 위에서 그 헤딩이 대상으로 잡힌다', headings[1].hasClass('is-drop-target'));
		check('놓을 수 있다고 알린다(move)', over.defaultPrevented && dataTransfer.dropEffect === 'move', dataTransfer.dropEffect);
		check('코어가 뷰 전체를 칠하지 않는다', mounted.core.hovered === false);

		const drop = headings[1].bubble('drop', { dataTransfer, clientY: 100 });
		linkEl.bubble('dragend', {});
		await wait();

		check('놓으면 그 그룹의 값으로 바뀐다', mounted.frontmatter['notes/A.md']?.status === '완료', JSON.stringify(mounted.frontmatter));
		check('옮긴 자리를 안내로 알린다', Notice.messages.join('|').indexOf('완료') !== -1, Notice.messages.join('|'));
		check('코어의 "base 에 넣기"는 돌지 않는다', mounted.core.drops === 0 && drop.defaultPrevented);
		check('놓고 나면 대상 표시가 사라진다', headings.every((el) => !el.hasClass('is-drop-target')));
		check('수동 순서는 건드리지 않는다', mounted.config.stored.manualOrder === undefined, JSON.stringify(mounted.config.stored.manualOrder));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 자기 그룹 위 — 옮길 곳이 아니다. 이 표에서 시작한 끌기라 표 위에서는 우리가 받고 "놓을 수 없음"이다.
		const mounted = await mountNameDrag({});
		const rows = visibleRowEls(mounted.containerEl);
		const linkEl = cellEls(rows[0])[0].find('internal-link');
		const { dataTransfer, over } = nameDragTo(mounted, linkEl, rows[1], 70, 82);

		check('자기 그룹 위에서는 대상이 없다', headingEls(mounted.containerEl).every((el) => !el.hasClass('is-drop-target')));
		check('놓을 수 없다고 알린다(none)', over.defaultPrevented && dataTransfer.dropEffect === 'none', dataTransfer.dropEffect);
		check('그때도 코어가 뷰 전체를 칠하지 않는다', mounted.core.hovered === false);

		// 표 밖으로 나가면 강조를 지운다 — 다른 그룹 위에 잡았다가 창 밖으로 나간 경우다.
		headingEls(mounted.containerEl)[1].bubble('dragover', { dataTransfer, clientY: 100 });
		check('(다른 그룹 위로 가면 다시 잡힌다)', headingEls(mounted.containerEl)[1].hasClass('is-drop-target'));
		dragRootOf(mounted.containerEl).bubble('dragleave', { relatedTarget: null });
		check('표 밖으로 나가면 강조가 사라진다', headingEls(mounted.containerEl).every((el) => !el.hasClass('is-drop-target')));
		linkEl.bubble('dragend', {});
		check('값은 그대로다', Object.keys(mounted.frontmatter).length === 0, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 우리 이름 링크가 아닌 드래그는 코어 것이다 — 다른 칸에서 시작했거나 표 밖(파일 탐색기 등)에서 온 것.
		const mounted = await mountNameDrag({});
		const rows = visibleRowEls(mounted.containerEl);
		const statusEl = cellEls(rows[0])[1];
		const dataTransfer = { dropEffect: 'none', effectAllowed: 'all' };

		statusEl.bubble('dragstart', { dataTransfer });
		const over = headingEls(mounted.containerEl)[1].bubble('dragover', { dataTransfer, clientY: 100 });
		check('다른 칸에서 시작한 드래그는 받지 않는다', mounted.core.hovered === true && over.defaultPrevented && headingEls(mounted.containerEl).every((el) => !el.hasClass('is-drop-target')));

		headingEls(mounted.containerEl)[1].bubble('drop', { dataTransfer, clientY: 100 });
		await wait();
		check('그때 놓기는 코어 것이다', mounted.core.drops === 1 && Object.keys(mounted.frontmatter).length === 0, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}

	resetStubs();
	{
		/*
		 * 표 밖(노트 편집기)에 놓았고, 그사이 다시 그려져 시작한 링크가 표에서 떨어졌다 — dragend 는 그 떨어진 노드에만
		 * 온다(실브라우저 실측). 그것을 놓치면 이름 끌기 상태가 남아 **다음에 파일 탐색기에서 끌어 온 파일**을
		 * 이 행으로 읽고 가로챈다.
		 */
		const mounted = await mountNameDrag({});
		const linkEl = cellEls(visibleRowEls(mounted.containerEl)[0])[0].find('internal-link');
		nameDragTo(mounted, linkEl, headingEls(mounted.containerEl)[1], 100, 85);
		dragRootOf(mounted.containerEl).bubble('dragleave', { relatedTarget: null });
		mounted.view.onDataUpdated();
		check('(다시 그리면 시작한 링크가 표에서 떨어진다)', linkEl.parent === null);
		linkEl.bubble('dragend', {});

		const dataTransfer = { dropEffect: 'none', effectAllowed: 'all' };
		headingEls(mounted.containerEl)[1].bubble('dragover', { dataTransfer, clientY: 100 });
		check('떨어진 링크의 dragend 로도 이름 끌기가 끝난다', mounted.core.hovered === true && headingEls(mounted.containerEl).every((el) => !el.hasClass('is-drop-target')));
		headingEls(mounted.containerEl)[1].bubble('drop', { dataTransfer, clientY: 100 });
		await wait();
		check('다음 드래그를 그 행으로 읽지 않는다', Object.keys(mounted.frontmatter).length === 0, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountNameDrag({}, { 진행중: ['A', 'B'] });
		const linkEl = cellEls(visibleRowEls(mounted.containerEl)[0])[0].find('internal-link');
		nameDragTo(mounted, linkEl, visibleRowEls(mounted.containerEl)[1], 70, 83);
		check('그룹이 하나뿐이면 코어 드래그 그대로다', mounted.core.hovered === true);
		mounted.view.unload();
	}

	resetStubs();
	{
		// 수식 그룹에 옵션을 안 정했으면 넣을 방법이 없다 — 대상으로 잡지 않는다.
		const props = ['file.name'];
		const a = makeEntry('A', { 'file.file': fileValue('A') });
		const b = makeEntry('B', { 'file.file': fileValue('B') });
		const { app, frontmatter } = makeApp('visible');
		const mounted = await mount(app, [a, b], { stored: {} }, null, props);
		mounted.view.config.groupBy = { property: 'formula.구분', direction: 'ASC' };
		mounted.view.data = {
			data: [a, b],
			properties: props,
			groupedData: [
				{ key: textValue('가'), hasKey: () => true, entries: [a] },
				{ key: textValue('나'), hasKey: () => true, entries: [b] },
			],
		};
		mounted.view.onDataUpdated();
		layoutRowsArea(mounted.containerEl, 30);
		armCoreBasesDrop(mounted.containerEl);

		const linkEl = cellEls(visibleRowEls(mounted.containerEl)[0])[0].find('internal-link');
		const { dataTransfer } = nameDragTo(mounted, linkEl, headingEls(mounted.containerEl)[1], 70, 84);
		check('넣을 방법이 없으면 대상으로 잡지 않는다', headingEls(mounted.containerEl).every((el) => !el.hasClass('is-drop-target')) && dataTransfer.dropEffect === 'none');
		headingEls(mounted.containerEl)[1].bubble('drop', { dataTransfer, clientY: 70 });
		await wait();
		check('그때는 아무것도 쓰지 않는다', Object.keys(frontmatter).length === 0, JSON.stringify(frontmatter));
		mounted.view.unload();
	}

	console.log('\n[216] 칸반 — 실물 포인터 형상으로 열 사이 이동 (마스터 "동작하지 않음")');
	resetStubs();
	{
		// 스텁 자체가 실물 형상인지부터 — pointermove 의 button 은 -1 이다. 여기가 0 이면 아래 검사가 무의미해진다.
		const probe = new FakeEl('div');
		probe.dispatch('pointerdown', { pointerId: 90 });
		const moved = probe.dispatch('pointermove', { pointerId: 90 });
		probe.dispatch('pointerup', { pointerId: 90 });
		const hovered = probe.dispatch('pointermove', { pointerId: 90 });
		check('하네스의 pointermove 는 실물처럼 button -1 이다', moved.button === -1 && moved.buttons === 1, `${moved.button}/${moved.buttons}`);
		check('떼고 움직이면 buttons 0 이다', hovered.buttons === 0, String(hovered.buttons));

		const a = kbEntry('A', '진행중');
		const c = kbEntry('C', '완료');
		const mounted = await mountKanban([a, c], [kbGroup('진행중', [a]), kbGroup('완료', [c])]);
		layoutBoard(mounted.containerEl);
		const rootEl = mounted.containerEl.find('bases-plus-view');
		const card = kbCards(kbColumns(mounted.containerEl)[0])[0];

		// 실물 순서 — pointerdown(b0/bs1) → pointermove…(b-1/bs1) → pointerup(b0/bs0).
		card.bubble('pointerdown', { pointerId: 91, clientX: 10, clientY: 60 });
		rootEl.dispatch('pointermove', { pointerId: 91, clientX: 12, clientY: 60 });
		check('3px 안에서는 아직 끌지 않는다', !card.hasClass('is-being-dragged'));
		rootEl.dispatch('pointermove', { pointerId: 91, clientX: 260, clientY: 60 });
		check('문턱을 넘기면 카드가 잡힌다', card.hasClass('is-being-dragged'));
		check('다른 열이 물든다', kbColumns(mounted.containerEl)[1].hasClass('is-drop-target'));
		rootEl.dispatch('pointerup', { pointerId: 91, clientX: 260, clientY: 60 });
		await wait();
		check('그 열의 값이 써진다', mounted.frontmatter[a.file.path]?.status === '완료', JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}

	resetStubs();
	{
		const a = kbEntry('A', '진행중');
		const c = kbEntry('C', '완료');
		const mounted = await mountKanban([a, c], [kbGroup('진행중', [a]), kbGroup('완료', [c])]);
		layoutBoard(mounted.containerEl);
		const rootEl = mounted.containerEl.find('bases-plus-view');
		const card = kbCards(kbColumns(mounted.containerEl)[0])[0];

		/*
		 * 문턱 전에는 캡처가 없어 뷰 밖에서 뗀 pointerup 이 루트에 안 온다. 그 뒤 버튼 없이 돌아와 움직이고,
		 * 빈자리를 눌러 끌면 — 옛 카드가 끌려 나오면 안 된다(마우스 pointerId 는 늘 같다).
		 */
		card.bubble('pointerdown', { pointerId: 92, clientX: 10, clientY: 60 });
		rootEl.dispatch('pointermove', { pointerId: 92, clientX: 11, clientY: 60, buttons: 0 });
		rootEl.dispatch('pointermove', { pointerId: 92, clientX: 260, clientY: 60, buttons: 1 });
		check('뷰 밖에서 뗀 카드가 다음 끌기에 딸려 오지 않는다', !card.hasClass('is-being-dragged'));
		rootEl.dispatch('pointerup', { pointerId: 92, clientX: 260, clientY: 60 });
		await wait();
		check('값도 그대로다', mounted.frontmatter[a.file.path] === undefined, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}

	console.log('\n[217] 칸반 — 열 페이저는 표 페이저와 같은 한 줄이다 (마스터 캡처 "세로로 쌓임")');
	{
		const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
		// `display: flex` 를 거는 규칙의 셀렉터 목록 — 한 규칙이면 세 페이저가 같은 모양을 벗어날 수 없다.
		const rule = /([^{}]+)\{([^}]*)\}/g;
		let row = null;
		for (let m; (m = rule.exec(css)); ) {
			const selectors = m[1].split(',').map((s) => s.trim());
			if (selectors.indexOf('.bases-plus-group-pager') !== -1 && /display:\s*flex/.test(m[2])) row = selectors;
		}
		check('그룹 페이저를 한 줄로 세우는 규칙이 있다', row !== null);
		check('칸반 열 페이저가 그 규칙에 든다', row !== null && row.indexOf('.bases-plus-kb-pager') !== -1, JSON.stringify(row));
		check('뷰 페이저도 그대로 든다', row !== null && row.indexOf('.bases-plus-footer-bar') !== -1, JSON.stringify(row));

		const a = kbEntry('A', '진행중');
		const many = Array.from({ length: 5 }, (_, i) => kbEntry(`N${i}`, '진행중'));
		const mounted = await mountKanban([a, ...many], [kbGroup('진행중', [a, ...many])], { cardsPerColumn: '2' });
		const pager = kbColumns(mounted.containerEl)[0].find('bases-plus-kb-pager');
		check('칸반 열 페이저가 그 클래스로 그려진다', pager !== null && !isHidden(pager));
		mounted.view.unload();
	}
}

/**
 * 감춘 요소의 **상자를 실물처럼 0 으로** 둔다. 실물 `display: none` 요소는 rect 가 전부 0 이다 — 레이아웃이 없는
 * 하네스는 심은 좌표를 그대로 돌려주므로 여기서 지운다. `.hidden` 은 스텁 `hide()` 가 이미 실물대로 거짓으로
 * 둔다(1.15.0 enhance.js — `style.display` 만 바꾼다). 예전에는 이 함수가 `.hidden` 까지 되돌렸다.
 */
function asRealHidden(el) {
	el.offsetLeft = 0;
	el.offsetWidth = 0;
	el.offsetTop = 0;
	el.offsetHeight = 0;
}

async function hiddenPoolTests() {
	console.log('\n[218] 표-5 열 숨긴 뒤 열 끌기 — 감춘 헤더가 차례에 섞이지 않는다 (실물 hide 형상)');
	resetStubs();
	{
		const entry = makeEntry('A', { 'note.status': textValue('진행중'), 'note.due': dateValue('2026-08-10') });
		const { app } = makeApp('visible', null, { status: 'text', due: 'date' });
		const { view, containerEl } = await mount(app, [entry], null, null, ['file.name', 'note.status', 'note.due']);
		const dragRoot = dragRootOf(containerEl);
		let saved = null;
		view.config.setOrder = (ids) => {
			saved = ids.slice();
		};

		// 툴바에서 `due` 를 숨겼다 — 셋째 헤더가 풀에 감춰진다.
		view.data = new BasesQueryResult([entry], ['file.name', 'note.status']);
		view.onDataUpdated();
		const all = containerEl.findAll('bases-plus-th');
		const shown = all.filter((el) => !isHidden(el));
		// 실물 형상 — 감춘 헤더는 `display: none` 이고 `.hidden` 은 거짓이다(스텁이 그대로 따른다).
		check('(실물 형상) 감춘 헤더는 display:none 이고 .hidden 은 거짓이다', all.length === 3 && shown.length === 2 && all[2].hidden === false);
		check('감춘 헤더는 옛 속성 표식을 그대로 든다(실물과 같다)', all[2].attrs['data-property'] === 'note.due', String(all[2].attrs['data-property']));

		// 실물 모양으로 — 감춘 헤더는 상자 0. 보이는 둘은 0~100 · 110~210.
		asRealHidden(all[2]);
		shown.forEach((el, i) => {
			el.offsetLeft = i * 110;
			el.offsetWidth = 100;
		});

		shown[0].dispatch('pointerdown', { pointerId: 95, target: shown[0] });
		dragRoot.dispatch('pointermove', { pointerId: 95, clientX: 400 });
		dragRoot.dispatch('pointerup', { pointerId: 95 });
		check('숨긴 열이 차례에 다시 섞이지 않는다', JSON.stringify(saved) === '["note.status","file.name"]', JSON.stringify(saved));
		view.unload();
	}

	console.log('\n[240] 타임라인 접힌 그룹 — 감춘 행의 날짜는 축을 늘리지 않고 막대도 안 그린다 (실물 hide 형상)');
	resetStubs();
	{
		/*
		 * 막대를 모을 때 **감춘 행은 건너뛴다**(`collectBars`). 예전 판정은 `row.el.hidden` 이었는데 실물 `hide()` 는
		 * `style.display` 만 바꿔 `.hidden` 이 늘 거짓이다 — 실물에서는 접힌 그룹의 날짜까지 축 범위에 들어가
		 * 보이지도 않는 항목 때문에 축이 몇 달씩 늘어났다. 예전 스텁은 `.hidden` 을 세워 이것을 가렸다.
		 * 오래된 항목 하나를 접힌 그룹에 넣고, 그 항목이 없는 화면과 축 폭이 같은지 본다.
		 */
		const axisWidth = (mounted) => mounted.containerEl.find('bases-plus-timeline').style['--bases-plus-tl-axis-width'];
		const fresh = tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중');
		const old = tlEntry('Old', '2025-03-03', '2025-03-04', '완료');
		const groupBy = { property: 'note.status', direction: 'ASC' };
		const groups = (entries) => [
			{ key: textValue('진행중'), hasKey: () => true, entries: entries.filter((e) => e === fresh) },
			{ key: textValue('완료'), hasKey: () => true, entries: entries.filter((e) => e === old) },
		];

		const alone = await mountTimeline([fresh], {}, { groupBy, data: { groupedData: [groups([fresh])[0]] } });
		const folded = await mountTimeline([fresh, old], { collapsedGroups: ['완료'] }, { groupBy, data: { groupedData: groups([fresh, old]) } });
		const oldRow = folded.containerEl.findAll('bases-plus-row').find((el) => el.find('bases-plus-value') && el.find('bases-plus-value').textContent === 'Old');

		check('접힌 그룹의 행은 감춰져 있다', !!oldRow && isHidden(oldRow));
		check('(실물 형상) 감춘 행의 .hidden 은 거짓이다', !!oldRow && oldRow.hidden === false);
		check('접힌 항목의 날짜는 축을 늘리지 않는다', axisWidth(folded) === axisWidth(alone), `${axisWidth(folded)} vs ${axisWidth(alone)}`);
		check('접힌 항목의 막대는 그리지 않는다', !!oldRow && isHidden(oldRow.find('bases-plus-tl-bar')) && isHidden(oldRow.find('bases-plus-tl-point')));

		// 대조군 — 그룹을 펴면 그 날짜가 축에 든다. 이게 안 늘면 위 검사는 아무것도 안 잰 것이다.
		delete folded.config.stored.collapsedGroups;
		folded.view.onDataUpdated();
		check('펴면 그 날짜가 축에 든다', parseFloat(axisWidth(folded)) > parseFloat(axisWidth(alone)), `${axisWidth(folded)} vs ${axisWidth(alone)}`);
		alone.view.unload();
		folded.view.unload();
	}

	console.log('\n[241] 그래프 창이 없을 때 — 가로 휠을 가로채지 않는다 (실물 hide 형상)');
	resetStubs();
	{
		/*
		 * 휠은 **창 띠가 서 있을 때만** 가로챈다. 예전 판정은 `railEl.hidden` 이었는데 실물에서 늘 거짓이라 창이 없는
		 * 그래프에서도 가로 휠·Shift+휠을 막아(`preventDefault`) 노트와 뷰의 가로 스크롤이 그래프 위에서 멈췄다.
		 * 창이 있을 때 가로채는 쪽은 [96] 이 본다.
		 */
		const spread = [gEntry('Note A', '2026-08-01', 10), gEntry('Note B', '2026-08-06', 20), gEntry('Note C', '2026-08-11', 30)];
		const all = await mountGraph(spread);
		const wheel = (evt) => all.containerEl.find('bases-plus-graph-plot').dispatch('wheel', Object.assign({ preventDefault() { this.defaultPrevented = true; } }, evt));

		check('창이 없으면 띠가 감춰져 있다', isHidden(gRail(all.containerEl)));
		check('(실물 형상) 감춘 띠의 .hidden 은 거짓이다', gRail(all.containerEl).hidden === false);
		check('가로 휠을 막지 않는다', wheel({ deltaX: 120, deltaY: 0, shiftKey: false }).defaultPrevented !== true);
		check('Shift+휠도 막지 않는다', wheel({ deltaX: 0, deltaY: 600, shiftKey: true }).defaultPrevented !== true);
		all.view.unload();

		// 대조군 — 창을 잡으면 같은 휠을 가로챈다(띠가 선 상태).
		const win = await mountGraph(spread, { xWindow: '5' });
		seedRail(win.containerEl, win.view);
		const caught = win.containerEl.find('bases-plus-graph-plot').dispatch('wheel', { deltaX: 0, deltaY: 600, shiftKey: true, preventDefault() { this.defaultPrevented = true; } });
		check('창이 있으면 같은 휠을 가로챈다', !isHidden(gRail(win.containerEl)) && caught.defaultPrevented === true);
		win.view.unload();
	}

	console.log('\n[242] 감춤 판정 재발 방지 — 요소의 .hidden 을 읽지 않는다 (src·검사·프리뷰·실브라우저 정적 훑기)');
	{
		/*
		 * 실물에서 요소의 `.hidden` 은 `hide()` 뒤에도 거짓이다 — 읽으면 늘 거짓을 받는다. 스텁이 실물대로 바뀌어
		 * 그런 판정은 **조용히 늘 참/거짓**이 되므로(빨개지지 않는다) 글자로 막는다. 병행 브랜치가 옛 스텁 기준으로
		 * 쓴 판정·검사가 합쳐질 때 여기서 걸린다.
		 *   - 읽는 꼴 넷을 다 본다: `x.hidden` · `x?.hidden` · `x['hidden']` · `x?.['hidden']`(따옴표 종류 무관).
		 *     점 꼴만 보던 판은 나머지 셋을 통과시켰다
		 *   - src: 허용은 **파일과 소유자를 함께** 적은 긍정 목록뿐이다 — graphView 의 `this.hidden`(감춘 시리즈
		 *     집합)·calendarView 의 `layout.hidden`(`+N` 수). 소유자 이름만 보던 판은 아무 파일의 `this.hidden` 도
		 *     통과시켰다(G1 ③)
		 *   - 검사: **`(실물 형상)` 이름표가 붙은 check** 의 `… === false` 만 허용한다. 이 꼴은 이제 스텁·실물 모두
		 *     늘 참이라, 이름표 없이 허용하면 동어반복 단언이 그대로 통과한다(G1 ②). 이름표는 "스텁이 실물 형상을
		 *     지킨다"는 뜻을 밝힌 단언에만 붙인다. 감춤 여부는 `isHidden` 으로 본다
		 *   - 프리뷰 `render.cjs` 도 같은 스텁으로 DOM 을 만들어 같은 함정에 든다 — 허용 없이 훑는다
		 *   - 실브라우저 하네스(`realbrowser/*.js·*.cjs`)도 실물 `hide()` 라 `.hidden` 이 늘 거짓이다. 읽기는 페이지 안
		 *     (`boot.js`)에서, 단언은 Node(`scenarios.cjs`)에서 하므로 이름표를 check 에 둘 수 없다 — 같은 원칙
		 *     (`(실물 형상)` 표식 + `… === false`)을 **읽는 줄의 표식**으로 적용한다
		 */
		const fs = require('fs');
		const path = require('path');
		const word = 'hid' + 'den';
		const access = new RegExp(
			'(?<=[\\w$)\\]])(?:\\?\\.|\\.)' + word + '\\b' +
			'|(?<=[\\w$)\\]])(?:\\?\\.)?\\[\\s*([\'"`])' + word + '\\1\\s*\\]',
			'g'
		);
		const reads = (text) => {
			const out = [];
			let m;
			access.lastIndex = 0;
			while ((m = access.exec(text))) out.push({ at: m.index, end: m.index + m[0].length });
			return out;
		};
		const ownerOf = (text, at) => (text.slice(0, at).match(/[\w$]+$/) || [''])[0];

		// 정규식이 살아 있는지부터 — 깨지면 아래 두 검사가 아무것도 안 보고 통과한다.
		const q = "'";
		const samples = ['a.' + word, 'a?.' + word, 'a[' + q + word + q + ']', 'a?.["' + word + '"]', 'f(a).' + word, 'a[0]?.' + word];
		check('네 꼴(점·?.·대괄호·?.대괄호)을 다 잡는다', samples.every((t) => reads(t).length === 1), samples.filter((t) => reads(t).length !== 1).join(' | '));
		check('글 속의 낱말은 잡지 않는다', reads("'요소의 ." + word + " 을'").length === 0 && reads('a.' + word + 'Foo').length === 0);

		const codeLines = (file) => fs.readFileSync(file, 'utf8').split('\n')
			.map((text, i) => ({ text, line: i + 1 }))
			.filter(({ text }) => !/^\s*(\*|\/\/|\/\*)/.test(text));
		const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
			d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.ts') ? [path.join(dir, d.name)] : []);
		const srcDir = path.join(__dirname, '..', 'src');
		/** 요소가 아닌 `.hidden` — 파일과 소유자를 함께 적는다. 새 자리는 여기에 이유와 함께 더한다. */
		const allowed = {
			[path.join('views', 'graphView.ts')]: ['this'],
			[path.join('views', 'calendarView.ts')]: ['layout'],
		};
		const srcHits = [];
		for (const file of walk(srcDir)) {
			const rel = path.relative(srcDir, file);
			for (const { text, line } of codeLines(file)) {
				for (const { at } of reads(text)) {
					if ((allowed[rel] || []).indexOf(ownerOf(text, at)) === -1) srcHits.push(`${rel}:${line} ${text.trim()}`);
				}
			}
		}
		check('src 가 요소의 .hidden 으로 감춤을 판정하지 않는다', srcHits.length === 0, srcHits.join(' | '));

		const label = "check('(실물 형상)";
		const testHits = [];
		let realShape = 0;
		for (const { text, line } of codeLines(__filename)) {
			for (const { end } of reads(text)) {
				const tautology = /^\s*===\s*false/.test(text.slice(end));
				if (tautology && text.indexOf(label) !== -1) realShape++;
				else testHits.push(`${line} ${text.trim()}`);
			}
		}
		check('검사가 .hidden 으로 감춤을 재지 않는다', testHits.length === 0, testHits.join(' | '));
		// 예외 길이 실제로 쓰인다 — 0 이면 이름표 판정이 죽어 위 검사가 예외를 하나도 못 알아본 것이다.
		check('실물 형상 단언이 예외로 잡힌다', realShape > 0, String(realShape));

		const realDir = path.join(__dirname, 'realbrowser');
		const realHits = [];
		let realShapeInPage = 0;
		for (const name of fs.readdirSync(realDir).filter((n) => /\.c?js$/.test(n))) {
			for (const { text, line } of codeLines(path.join(realDir, name))) {
				for (const { end } of reads(text)) {
					const tautology = /^\s*===\s*false/.test(text.slice(end));
					if (tautology && text.indexOf('(실물 형상)') !== -1) realShapeInPage++;
					else realHits.push(`${name}:${line} ${text.trim()}`);
				}
			}
		}
		check('실브라우저 하네스가 .hidden 으로 감춤을 재지 않는다', realHits.length === 0, realHits.join(' | '));
		check('실브라우저의 실물 형상 읽기가 예외로 잡힌다', realShapeInPage > 0, String(realShapeInPage));

		const previewFile = path.join(__dirname, 'preview', 'render.cjs');
		const previewHits = codeLines(previewFile).flatMap(({ text, line }) => reads(text).map(() => `${line} ${text.trim()}`));
		check('프리뷰가 .hidden 으로 감춤을 재지 않는다', previewHits.length === 0, previewHits.join(' | '));
	}

	console.log('\n[243] 달력 — 주 수가 줄어든 달로 옮긴 뒤 끌어도 감춘 풀 주의 칸을 돌려주지 않는다 (실물 hide 형상)');
	resetStubs();
	{
		/*
		 * 풀에 남은 주는 감출 때 **첫 날짜와 칸의 항목을 비운다**(`syncGrid`). 끄는 중 항목의 칸을 다시 찾는
		 * `slotFor` 는 이 비우기에 기댄다 — 실물 `hide()` 는 `.hidden` 을 안 세워 요소로는 감춘 주를 못 가린다.
		 * 비우기가 빠지면, 끄는 항목이 미리보기에서 `+N` 으로 접혀 보이는 칸이 없을 때 **지난 달 화면의
		 * 여섯째 주에 남은 같은 항목의 칸**을 돌려준다(두 줄을 지운 사본이 전건 통과했다).
		 *
		 * 날짜는 고정이다(실행 날짜에 기대지 않는다): 일요일 시작으로 2026-08 은 여섯 주(7/26~9/5),
		 * 2026-09 는 다섯 주(8/30~10/3)다. 보는 달은 뷰의 `anchor` 를 직접 둔다 — 이동 단추로 가면 오늘에 기댄다.
		 */
		const moved = calEntry('Moved', '2026-09-02', '2026-09-04');
		// 여러 날 항목이 먼저 줄을 잡는다 — 끈 항목이 하루짜리가 되면 이 아래 둘째 줄로 밀려 접힌다.
		const blocker = calEntry('Blocker', '2026-09-04', '2026-09-05');
		const { view, containerEl } = await mountCalendar([moved, blocker], { weekStart: 0, itemsPerDay: '1' });
		const allWeeks = () => containerEl.findAll('bases-plus-cal-week');
		const draggingIn = (weekEls) => weekEls.filter((weekEl) => weekEl.findAll('bases-plus-cal-item').some((el) => el.hasClass('is-dragging')));

		view.anchor = new Date(2026, 7, 15);
		view.onDataUpdated();
		check('8월은 여섯 주다', calWeeks(containerEl).length === 6, String(calWeeks(containerEl).length));

		view.anchor = new Date(2026, 8, 15);
		view.onDataUpdated();
		check('9월은 다섯 주다 — 여섯째 주가 풀에 감춰진다', calWeeks(containerEl).length === 5 && allWeeks().filter(isHidden).length === 1,
			`${calWeeks(containerEl).length} / ${allWeeks().length}`);
		layoutCalendar(containerEl);

		const slot = itemsOn(containerEl, new Date(2026, 8, 2)).find((one) => itemTextOf(one) === 'Moved');
		// 보이는 칸에 그 항목이 있는가 — 아래 "접혔다" 판정과 같은 식으로 끌기 전에 먼저 참임을 본다(빈 판정 방지).
		const shownMoved = () => calWeeks(containerEl).some((weekEl) => calSlots(weekEl).some((one) => itemTextOf({ itemEl: calItemEl(one) }) === 'Moved'));
		check('끌 항목이 보인다', !!slot && shownMoved());
		const handle = slot ? slot.el.findAll('bases-plus-cal-handle')[0] : null;
		if (handle) {
			grabAt(containerEl, handle, new Date(2026, 8, 2), 31);
			// 시작을 9/4 로 — 하루짜리가 되어 Blocker 아래로 밀리고 `Items per day` 1 에 접힌다.
			dragTo(containerEl, new Date(2026, 8, 4), 31);
		}
		check('끄는 항목이 미리보기에서 접혔다(보이는 칸이 없다)', !shownMoved());
		check('감춘 풀 주의 칸을 끄는 중으로 칠하지 않는다', draggingIn(allWeeks().filter(isHidden)).length === 0);
		if (handle) dropAt(containerEl, new Date(2026, 8, 4), 31);
		await wait();
		view.unload();
	}

	console.log('\n[244] 그래프 — 띠가 섰다가 감춰지면 다시 가로 휠을 놓아 준다 (실물 hide 형상)');
	resetStubs();
	{
		/*
		 * 휠을 가로챌지는 띠를 세우고 감추는 자리에서 함께 정한다(`railShown`). [241] 은 처음부터 창이 없는 경우만
		 * 본다 — **섰다가 감춰지는 전환**에서 값을 되돌리지 않으면 창을 풀어도 휠을 계속 막는다(
		 * `hideRail` 에서 되돌리기를 지운 사본이 전건 통과했다).
		 */
		const spread = [gEntry('Note A', '2026-08-01', 10), gEntry('Note B', '2026-08-06', 20), gEntry('Note C', '2026-08-11', 30)];
		const mounted = await mountGraph(spread, { xWindow: '5' });
		seedRail(mounted.containerEl, mounted.view);
		const wheel = (evt) => mounted.containerEl.find('bases-plus-graph-plot').dispatch('wheel', Object.assign({ preventDefault() { this.defaultPrevented = true; } }, evt));

		check('창이 있으면 띠가 서고 Shift+휠을 가로챈다',
			!isHidden(gRail(mounted.containerEl)) && wheel({ deltaX: 0, deltaY: 600, shiftKey: true }).defaultPrevented === true);

		delete mounted.config.stored.xWindow;
		mounted.view.onDataUpdated();
		check('창을 풀면 띠가 감춰진다', isHidden(gRail(mounted.containerEl)));
		check('그 뒤 가로 휠을 막지 않는다', wheel({ deltaX: 120, deltaY: 0, shiftKey: false }).defaultPrevented !== true);
		check('그 뒤 Shift+휠도 막지 않는다', wheel({ deltaX: 0, deltaY: 600, shiftKey: true }).defaultPrevented !== true);
		mounted.view.unload();
	}
}

// ── 1.1 수정 — 칸반 열의 `+` 가 표의 그룹 `+` 와 같은 자리에 만든다 ─────────────────────
/**
 * 그룹 하나짜리 화면에서 그 그룹의 `+` 로 새 노트를 만들고 결과를 모은다 — 표와 칸반을 **같은 조건으로** 돌려
 * 결과를 맞대 보려는 것이다. 코어는 새 노트를 `notes/` 에 만든다(`newFilePlan` — 필터 유도 자리 흉내).
 * 하네스의 createFolder·renameFile 은 실물처럼 엄격하다(빈 이름·`/`·없는 폴더에 던진다).
 */
async function addThroughGroup(kind, groupBy, groupValue, stored, folders, entryPath) {
	resetStubs();
	const entry = kbEntry('A', groupValue === '/' ? '진행중' : groupValue);
	if (entryPath) entry.file.path = entryPath;
	const group = { key: textValue(groupValue), hasKey: () => true, entries: [entry] };
	let mounted;

	if (kind === 'kanban') {
		mounted = await mountKanban([entry], [group], stored, { groupBy });
	} else {
		const made = makeApp('visible', null, KB_TYPES);
		mounted = Object.assign(await mount(made.app, [entry], { stored: Object.assign({}, stored) }, null, KB_PROPS), made);
		mounted.view.config.groupBy = groupBy;
		mounted.view.data = { data: [entry], properties: KB_PROPS, groupedData: [group] };
		mounted.view.onDataUpdated();
	}

	mounted.app.newFilePlan = { folder: 'notes' };
	mounted.app.vault.folders = {};
	(folders || ['notes']).forEach((path) => { mounted.app.vault.folders[path] = new stub.TFolder(path); });

	mounted.containerEl.find('bases-plus-group-add').dispatch('click');
	// 표의 `+` 는 만들 종류 메뉴를 띄운다(공통-6) — 0 번이 새 노트다. 칸반은 곧바로 만든다.
	if (kind === 'table') chooseAddKind(0);
	await wait();

	const result = {
		renamed: mounted.opened.renamed ? mounted.opened.renamed.path : null,
		frontmatter: BasesView.created[0] ? BasesView.created[0].frontmatter : null,
		notices: Notice.messages.slice(),
		folders: Object.keys(mounted.app.vault.folders).sort(),
	};
	mounted.view.unload();

	return result;
}

async function kanbanAddTests() {
	console.log('\n[225] 칸반 열의 + — 폴더로 묶은 보드에서 그 열(폴더)에 만든다 (표의 그룹 + 와 같은 결과)');
	/*
	 * 칸반의 `+` 는 그룹 값만 심고 폴더 옮기기가 없었다. 폴더로 묶은 보드에서는 심을 값이 없으니 코어가 정한
	 * 자리(여기서는 notes/)에 그대로 남아 **다른 열에 나타난다** — 누른 열에는 안 들어간다.
	 * 표·타임라인의 그룹 `+` 는 같은 계획(planGroupSeed)으로 만든 뒤 그 폴더로 옮긴다(공통-5).
	 */
	const FOLDER = { property: 'file.folder', direction: 'ASC' };
	const STATUS = { property: 'note.status', direction: 'ASC' };
	const cases = [
		{ name: '하위 폴더 열', groupBy: FOLDER, value: '보관', folders: ['notes', '보관'], renamed: '보관/Untitled.md', notice: '보관' },
		{ name: '최상위 "/" 열', groupBy: FOLDER, value: '/', folders: ['notes'], renamed: 'Untitled.md', notice: 'the vault folder' },
		// 수식이 폴더의 마지막 단만 내는 보드 — 그 열 노트가 사는 graph/category 로 간다(그룹 값으로 최상위 category 를 만들지 않는다).
		{ name: '수식 그룹 + 대상 폴더', groupBy: { property: 'formula.구분', direction: 'ASC' }, value: 'category', stored: { groupValueProperty: 'file.folder' }, folders: ['notes'], path: 'graph/category/A.md', renamed: 'graph/category/Untitled.md', notice: 'graph/category' },
		{ name: '속성 그룹(대상 없음)', groupBy: STATUS, value: '진행중', folders: ['notes'], renamed: null, notice: null },
	];

	for (const one of cases) {
		const kanban = await addThroughGroup('kanban', one.groupBy, one.value, one.stored, one.folders, one.path);
		const table = await addThroughGroup('table', one.groupBy, one.value, one.stored, one.folders, one.path);

		check(`${one.name} — 칸반: 그 자리로 옮긴다`, kanban.renamed === one.renamed, String(kanban.renamed));
		check(`${one.name} — 칸반: 안내가 표와 같다`, JSON.stringify(kanban.notices) === JSON.stringify(table.notices) &&
			(one.notice === null ? kanban.notices.length === 0 : kanban.notices.some((text) => text.indexOf(one.notice) !== -1)),
			`칸반 ${JSON.stringify(kanban.notices)} · 표 ${JSON.stringify(table.notices)}`);
		check(`${one.name} — 표와 같은 결과다 (옮긴 자리·심은 값·만든 폴더)`,
			JSON.stringify([kanban.renamed, kanban.frontmatter, kanban.folders]) === JSON.stringify([table.renamed, table.frontmatter, table.folders]),
			`칸반 ${JSON.stringify([kanban.renamed, kanban.frontmatter, kanban.folders])} · 표 ${JSON.stringify([table.renamed, table.frontmatter, table.folders])}`);
	}

	/*
	 * 감시는 새 파일 하나를 위한 것이다 — 만들기가 실패하거나 뷰가 내려가면 풀어야 한다(관2). 남으면 나중에 볼트에
	 * 생기는 **아무 파일**이나 그 열의 폴더로 끌려간다.
	 */
	const strayCreate = (mounted) => {
		const stray = Object.assign(new TFile(), { path: 'elsewhere/Stray.md', name: 'Stray.md', basename: 'Stray', extension: 'md' });
		mounted.app.vault.trigger('create', stray);
		return wait();
	};

	resetStubs();
	{
		const a = kbEntry('A', '진행중');
		const mounted = await mountKanban([a], [kbGroup('보관', [a])], {}, { groupBy: { property: 'file.folder', direction: 'ASC' } });
		mounted.app.vault.folders['보관'] = new stub.TFolder('보관');
		mounted.view.createFileForView = async () => { throw new Error('stub: core failed'); };
		mounted.containerEl.find('bases-plus-group-add').dispatch('click');
		await wait();
		await strayCreate(mounted);
		check('만들기가 실패하면 감시를 푼다 (다른 파일을 끌고 가지 않는다)', !mounted.opened.renamed, JSON.stringify(mounted.opened.renamed && mounted.opened.renamed.path));
		mounted.view.unload();
	}

	resetStubs();
	{
		const a = kbEntry('A', '진행중');
		const mounted = await mountKanban([a], [kbGroup('보관', [a])], {}, { groupBy: { property: 'file.folder', direction: 'ASC' } });
		mounted.app.vault.folders['보관'] = new stub.TFolder('보관');
		// 코어가 아직 만들지 않은 사이에 뷰가 내려간다.
		mounted.view.createFileForView = async () => {};
		mounted.containerEl.find('bases-plus-group-add').dispatch('click');
		await wait();
		mounted.view.unload();
		await strayCreate(mounted);
		check('뷰가 내려가면 감시를 푼다', !mounted.opened.renamed, JSON.stringify(mounted.opened.renamed && mounted.opened.renamed.path));
	}
}

// ── 알약 칸의 포커스와 제안 후보 ──────────────────────────────
async function chipQaTests() {
	console.log('\n[226] 알약 클릭·차례 끌기는 상시 입력칸에 포커스를 주지 않는다');
	/*
	 * 알약을 누르면 컨테이너 mousedown 처리기가 상시 입력칸에 포커스를 줬고, 코어 제안 상자는 포커스에 열린다
	 * (1.15.0 app.js 오프셋 1626007). 끌기 문턱을 넣으며 pointerdown 을 막지 않게 되자 그 mousedown 이 다시 와서,
	 * 알약 셋 칸에서 클릭·차례 끌기 뒤 activeElement 가 상시 입력칸이었다(크로미움 149 실측).
	 * 실물 순서(pointerdown → mousedown → … → click)로 흉내 낸다 — 스텁의 포커스는 문서에 하나다.
	 */
	resetStubs();
	{
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['가', '나', '다']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];
		const input = cell.find('bases-plus-chip-input');
		const pills = () => cell.findAll('multi-select-pill');
		// 알약을 가로로 세운다 — 0~50 · 60~110 · 120~170.
		const layout = () => pills().forEach((el, i) => { el.offsetLeft = i * 60; el.offsetWidth = 50; });
		const inputFocused = () => global.document.activeElement === input;

		layout();
		realClicks(pills()[0], 111, 1);
		check('알약 클릭 뒤 상시 입력칸에 포커스가 없다', !inputFocused(), String(global.document.activeElement && Array.from(global.document.activeElement.classes).join(' ')));

		/*
		 * 끄는 **동안** 입력칸이 포커스를 받았는지 센다. 놓은 뒤에는 다시 그리기가 입력칸을 떼었다 붙여 포커스가
		 * 빠지므로(실물도 그렇다) 끝 상태만 보면 놓친다 — 제안 상자는 그 사이에 이미 열린다.
		 */
		let focusedDuringDrag = 0;
		input.addEventListener('focus', () => focusedDuringDrag++);
		realPointerDrag(pills()[0], 112, [25, 30, 200]);
		await wait();
		check('차례 끄는 동안 상시 입력칸이 포커스를 받지 않는다', focusedDuringDrag === 0, String(focusedDuringDrag));
		check('차례 끌기 뒤에도 상시 입력칸에 포커스가 없다', !inputFocused(), String(global.document.activeElement && Array.from(global.document.activeElement.classes).join(' ')));
		check('차례 끌기는 그대로 저장된다', ((frontmatter['notes/Note A.md'] || {}).tags || []).join('|') === '나|다|가', JSON.stringify(frontmatter['notes/Note A.md']));

		// 대조 — 칸의 빈자리를 누르면 여전히 바로 칠 수 있다.
		realClicks(cell.find('bases-plus-chips'), 113, 1);
		check('빈자리 클릭은 여전히 입력칸으로 간다', inputFocused());

		// 더블클릭 편집도 그대로다 — 포커스는 알약 입력으로 간다.
		layout();
		realDoubleClick(pills()[1], 114);
		const editEl = cell.find('bases-plus-pill-input');
		check('더블클릭은 그대로 알약을 고친다', editEl !== null && global.document.activeElement === editEl);
		view.unload();
	}

	console.log('\n[227] 제안 후보에 빈 값이 끼지 않는다 — 알약은 원문 그대로');
	resetStubs();
	{
		/*
		 * 원문 읽기는 목록 안의 `""` 를 그대로 남긴다 — 알약은 코어처럼 빈 알약으로 보이는 것이 맞다(`Gp`).
		 * 하지만 그것을 제안 줄로 내면 빈 줄이 생기고, 고르면 `""` 가 저장된다. 제안에서만 거른다.
		 */
		const props = ['file.name', 'note.tags'];
		const a = makeEntry('A', { 'note.tags': listValue(['기획']) });
		const b = makeEntry('B', { 'note.tags': listValue(['', '배포', '  ']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		seedFrontmatter(app, frontmatter, a, { tags: ['기획'] });
		seedFrontmatter(app, frontmatter, b, { tags: ['', '배포', '  '] });
		putInVault(app, a, b);
		const { view, containerEl } = await mount(app, [a, b], null, null, props);
		const suggest = stub.AbstractInputSuggest.instances[0];
		const offered = suggest ? suggest.getSuggestions('') : [];

		check('빈 값은 제안에 없다', offered.every((value) => value.trim() !== ''), JSON.stringify(offered));
		check('다른 값은 그대로 제안된다', offered.indexOf('배포') !== -1, JSON.stringify(offered));
		check('알약은 원문 그대로 빈 알약까지 보인다 (코어 규칙)', pillTexts(cellEls(rowEl(containerEl, 1))[1]).length === 3, JSON.stringify(pillTexts(cellEls(rowEl(containerEl, 1))[1])));
		view.unload();
	}

	console.log('\n[228] 알약 칸의 셀 여백을 누르면 상시 입력칸이 열린다 — 좁은 칸에서 닿는 길');
	/*
	 * 알약 누름이 입력칸을 열지 않게 된 뒤로, 알약이 칸을 채우면 마우스로 입력칸을 여는 자리가 알약 사이 틈(3px)뿐이었다
	 * (실브라우저 120px 열 실측). 셀 상자·값 상자 자체를 누르면 빈자리로 본다. 알약 클릭은 여전히 포커스를 주지 않는다.
	 * 실물에서 셀의 클릭 처리기는 **캡처 단계**라 알약 클릭도 먼저 보는데, 스텁 전파는 버블만 흉내 낸다 —
	 * 그 순서에서의 "알약 클릭은 안 연다" 는 실브라우저 [chip-cell-gutter] 가 지킨다.
	 */
	resetStubs();
	{
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['가', '나', '다']) });
		const { app } = makeApp('visible', null, { tags: 'tags' });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = cellEls(rowEl(containerEl))[1];
		const input = cell.find('bases-plus-chip-input');
		const focused = () => global.document.activeElement === input;
		const blurAll = () => { if (global.document.activeElement) global.document.activeElement.blur(); };

		realClicks(cell, 121, 1);
		check('셀 여백을 누르면 상시 입력칸이 열린다', focused());

		blurAll();
		realClicks(cell.find('bases-plus-value'), 122, 1);
		check('값 상자(칸 안쪽 상자)를 눌러도 열린다', focused());

		blurAll();
		realClicks(cell.findAll('multi-select-pill')[0], 123, 1);
		check('(대조) 알약 클릭은 여전히 열지 않는다', !focused());
		view.unload();
	}

	resetStubs();
	{
		// 타임라인 왼쪽 표도 표의 칸을 그대로 쓴다 — 같은 처리기다.
		const entry = tlEntry('Note A', '2026-08-10', '2026-08-12');
		const base = entry.getValue;
		entry.getValue = (prop) => (prop === 'note.tags' ? listValue(['가', '나', '다']) : base(prop));
		const mounted = await mountTimeline([entry], null, {
			properties: ['file.name', 'note.tags'],
			types: Object.assign({}, TL_TYPES, { tags: 'tags' }),
		});
		const chips = mounted.containerEl.findAll('bases-plus-chips')[0];
		const cell = chips ? chips.parent.parent : null;
		const input = chips ? chips.find('bases-plus-chip-input') : null;

		check('(전제) 타임라인에 알약 칸이 있다', !!cell && cell.hasClass('bases-plus-cell'), cell ? Array.from(cell.classes).join(' ') : '(없음)');
		realClicks(cell, 124, 1);
		check('타임라인 왼쪽 표에서도 셀 여백을 누르면 열린다', !!input && global.document.activeElement === input);
		mounted.view.unload();
	}
}

// ── 이름 놓기의 전파 — 우리가 받은 놓기는 뷰 밖으로 올라가지 않는다 ─────────────────────────────
/**
 * 노트에 임베드한 base 는 편집기 안에 산다. 편집기는 `defaultPrevented` 를 보지 않고 놓기를 **글 삽입**으로 받을 수
 * 있어, 우리가 그룹 이동으로 처리한 놓기는 거기서 끝나야 한다(`onNameDrop` 의 stopPropagation). 코어 `.bases-view`
 * 흉내는 `defaultPrevented` 를 보고 물러나므로 그것만으로는 전파가 끊겼는지 드러나지 않는다 — 뷰를 품는 부모를
 * 하나 더 세워, `defaultPrevented` 와 무관하게 놓기가 거기 닿았는지를 센다.
 */
function wrapInEditor(containerEl) {
	const editorEl = new FakeEl('div', 'cm-content');
	containerEl.parent = editorEl;
	editorEl.children.push(containerEl);
	const reached = { drops: 0 };
	editorEl.addEventListener('drop', () => reached.drops++);
	return reached;
}

async function nameDropPropagationTests() {
	console.log('\n[250] 이름 놓기 — 우리가 받은 놓기는 뷰를 품은 편집기까지 올라가지 않는다');
	resetStubs();
	{
		const mounted = await mountNameDrag({});
		const editor = wrapInEditor(mounted.containerEl);
		const headings = headingEls(mounted.containerEl);
		const linkEl = cellEls(visibleRowEls(mounted.containerEl)[0])[0].find('internal-link');

		const { dataTransfer } = nameDragTo(mounted, linkEl, headings[1], 100, 87);
		const drop = headings[1].bubble('drop', { dataTransfer, clientY: 100 });
		linkEl.bubble('dragend', {});
		await wait();

		check('(그룹 이동은 됐다)', mounted.frontmatter['notes/A.md']?.status === '완료', JSON.stringify(mounted.frontmatter));
		check('놓기가 뷰 밖(편집기)으로 전파되지 않는다', editor.drops === 0 && drop.propagationStopped === true, `편집기에 닿은 놓기 ${editor.drops}`);
		mounted.view.unload();
	}

	resetStubs();
	{
		// 대조군 — 우리 것이 아닌 놓기(다른 칸에서 시작한 드래그)는 끊지 않는다. 이 배치에서 전파가 실제로 일어남을 보인다.
		const mounted = await mountNameDrag({});
		const editor = wrapInEditor(mounted.containerEl);
		const statusEl = cellEls(visibleRowEls(mounted.containerEl)[0])[1];
		const dataTransfer = { dropEffect: 'none', effectAllowed: 'all' };

		statusEl.bubble('dragstart', { dataTransfer });
		headingEls(mounted.containerEl)[1].bubble('drop', { dataTransfer, clientY: 100 });
		check('(대조) 우리 것이 아닌 놓기는 편집기까지 올라간다', editor.drops === 1, `편집기에 닿은 놓기 ${editor.drops}`);
		mounted.view.unload();
	}
}

// ── 한 행의 알약을 고친 뒤 같은 행을 다시 고친다 ─────────────────────────
async function chipReeditTests() {
	console.log('\n[229] 한 행의 알약을 고쳐 확정한 뒤 같은 행 알약을 다시 고친다');
	/*
	 * 알약을 고치는 입력은 그 알약 **안에** 선다. 거기서 친 확정 Enter 가 알약의 keydown 처리기(Enter = 편집 열기)까지
	 * 올라가, 확정이 새로 그려 이미 떨어진 알약에서 편집을 다시 열었다 — 떨어진 입력에는 blur 가 안 와 "고치는 중" 이
	 * 풀리지 않고, 뷰는 그 칸을 편집 중으로 보고 다시 그리지 않았다. 그래서 그 행 알약이 더는 안 열렸다.
	 * Enter 는 `bubble` 로 쏜다 — 요소 하나에만 쏘는 `dispatch` 는 이 전파를 건너뛰어 결함을 통과시켰다.
	 * 저장 뒤에는 실물처럼 갱신이 돌아와 다시 그린다(onDataUpdated).
	 */
	resetStubs();
	{
		const props = ['file.name', 'note.tags'];
		const entry = makeEntry('Note A', { 'note.tags': listValue(['가', '나', '다']) });
		const { app, frontmatter } = makeApp('visible', null, { tags: 'tags' });
		seedFrontmatter(app, frontmatter, entry, { tags: ['가', '나', '다'] });
		const { view, containerEl } = await mount(app, [entry], null, null, props);
		const cell = () => cellEls(rowEl(containerEl))[1];
		const editInput = () => cell().find('bases-plus-pill-input');
		const saved = () => JSON.stringify((frontmatter['notes/Note A.md'] || {}).tags);
		let pointer = 130;

		const commit = async (index, text) => {
			realDoubleClick(cell().findAll('multi-select-pill')[index], ++pointer);
			const editEl = editInput();
			if (!editEl) return false;
			editEl.value = text;
			editEl.bubble('keydown', { key: 'Enter' });
			await wait();
			view.data = { data: [entry], properties: props };
			view.onDataUpdated();
			return true;
		};

		check('첫 편집이 열린다', await commit(0, '하나'));
		check('첫 편집이 저장된다', saved() === '["하나","나","다"]', saved());
		check('확정 뒤 열린 편집이 남지 않는다', editInput() === null && cell().findAll('is-editing').length === 0);
		check('같은 행의 같은 알약을 다시 고칠 수 있다', await commit(0, '둘'));
		check('같은 행의 다른 알약도 고칠 수 있다', await commit(1, '셋'));
		check('다시 고친 값도 저장된다', saved() === '["둘","셋","다"]', saved());

		// 대조 — 포커스가 알약 자신에 있을 때의 Enter 는 그대로 편집을 연다.
		cell().findAll('multi-select-pill')[2].bubble('keydown', { key: 'Enter' });
		check('(대조) 알약에서 친 Enter 는 그대로 편집을 연다', editInput() !== null);
		view.unload();
	}
}

// ── 공통-1 — 그룹 넣기 옵션을 표·칸반에도 ──────────────────────────────
/**
 * 마스터 확인(표에서 이름을 끌어 다른 그룹으로 옮기기를 보던 중): "수식으로 나눈 그룹에 대해 어떤 값을
 * 기준으로 하면 되는지 설정 하는 옵션 추가(보이지 않음)". 그룹에 넣는 옵션이 타임라인에만 실려 있었고, 같은
 * 판정(planGroupSeed)을 쓰는 표·칸반에서는 수식 그룹의 옮기기·`+` 가 막힌 채 풀 옵션이 안 보였다.
 * 그 뒤 폴더 틀(글 칸)과 값 속성(고르기)은 고르기 하나 — 그룹 대상 속성 — 로 합쳤다(1.1 결정).
 */
const FORMULA_GROUP = { property: 'formula.구분', direction: 'ASC' };
const SEED_STATES = [
	{ name: '비움', stored: {} },
	{ name: '대상 폴더', stored: { groupValueProperty: 'file.folder' } },
	{ name: '대상 노트 속성', stored: { groupValueProperty: 'note.구분' } },
];

/** 수식(`formula.구분`)으로 묶은 표 — 그룹 가(A)·나(B). 이름 칸은 실물처럼 파일 링크다. */
async function mountFormulaTable(stored) {
	const props = ['file.name'];
	const a = makeEntry('A', { 'file.file': fileValue('A') });
	const b = makeEntry('B', { 'file.file': fileValue('B') });
	// 묶음 '나' 의 노트는 graph/나 에 산다 — 대상이 폴더면 그 자리로 간다(그룹 값으로 최상위 '나' 를 만들지 않는다).
	b.file.path = 'graph/나/B.md';
	const { app, opened, frontmatter } = makeApp('visible', null, { 구분: 'text' });
	app.vault.folders.notes = new stub.TFolder('notes');
	app.newFilePlan = { folder: 'notes' };
	const mounted = await mount(app, [a, b], { stored: Object.assign({}, stored) }, null, props);

	mounted.view.config.groupBy = FORMULA_GROUP;
	mounted.view.data = {
		data: [a, b],
		properties: props,
		groupedData: [
			{ key: textValue('가'), hasKey: () => true, entries: [a] },
			{ key: textValue('나'), hasKey: () => true, entries: [b] },
		],
	};
	mounted.view.onDataUpdated();
	// 화면 순서: 헤딩(가) 0 · A 30 · 헤딩(나) 60 · B 90.
	layoutRowsArea(mounted.containerEl, 30);

	return Object.assign(mounted, { app, opened, frontmatter });
}

/** 한 제스처의 결과 — 옮겼는가·무엇을 썼는가·무엇을 만들었는가. */
const seedOutcome = (mounted) => ({
	renamed: mounted.opened.renamed ? mounted.opened.renamed.path : null,
	written: mounted.frontmatter['notes/A.md'] ? mounted.frontmatter['notes/A.md'].구분 : undefined,
	created: BasesView.created[0] ? BasesView.created[0].frontmatter.구분 : undefined,
});

async function groupSeedOptionTests() {
	console.log('\n[260] 그룹 넣기 옵션 — 표·칸반·타임라인에 한 정의로 한 번씩 실린다 (공통-1)');
	resetStubs();
	{
		const { app } = makeApp('visible');
		const table = await mount(app, [makeEntry('Note A')]);
		const kanban = await mountKanban([kbEntry('A', '진행중')], [kbGroup('진행중', [kbEntry('A', '진행중')])]);
		const timeline = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const lists = {
			table: flatOptions(table.registration.options(table.config)),
			kanban: flatOptions(kanban.registration.options(makeConfig())),
			timeline: flatOptions(timeline.registration.options(timeline.config)),
		};
		const pick = (list, key) => list.filter((option) => option.key === key);

		const key = 'groupValueProperty';
		for (const view of Object.keys(lists)) {
			check(`${view} 에 ${key} 가 한 번 실린다`, pick(lists[view], key).length === 1, String(pick(lists[view], key).length));
			// 폴더 틀(글 칸)은 고르기 하나로 합쳐져 없다(1.1 결정).
			check(`${view} 에 폴더 틀 옵션이 없다`, pick(lists[view], 'groupFolderPattern').length === 0);
		}
		// 같은 정의에서 나온다 — 종류·이름·고르기 거르개까지 셋이 같다.
		const shapes = Object.keys(lists).map((view) => JSON.stringify(pick(lists[view], key)[0] || null));
		check(`${key} 의 모양이 세 뷰에서 같다`, shapes.every((shape) => shape === shapes[0]), shapes.join(' | '));
		const filters = Object.keys(lists).map((view) => (pick(lists[view], key)[0] || {}).filter);
		check(`${key} 의 거르개가 세 뷰에서 같다`, typeof filters[0] === 'function' && filters.every((filter) => filter === filters[0]));

		// 없으면 실패로 남아야 한다 — 예외로 터지면 뒤 검사가 전부 안 돈다(옵션을 뺀 대조 사본에서 잡았다).
		const target = pick(lists.table, key)[0] || {};
		check('그룹 대상 속성은 속성 고르기 하나다', target.type === 'property' && target.displayName === 'Group target property', JSON.stringify(target));
		// 고르기에는 넣을 수 있는 것만 — 노트 속성 · 폴더 · 태그. 수식과 다른 file.* 은 쓸 자리가 없다.
		const filter = typeof target.filter === 'function' ? target.filter : () => null;
		const listed = ['note.구분', 'file.folder', 'file.tags', 'formula.구분', 'file.name', 'file.ctime'].filter((id) => filter(id) === true);
		check('고르기에 노트 속성·폴더·태그만 보인다', listed.join('|') === 'note.구분|file.folder|file.tags', listed.join('|'));
		table.view.unload();
		kanban.view.unload();
		timeline.view.unload();
	}

	console.log('\n[261] 수식으로 묶은 표 — 옵션을 채우면 이름 끌기·손잡이 끌기·그룹 + 가 그 폴더나 속성으로, 비우면 지금처럼 막힌다');
	/*
	 * 옵션을 `.base` 에 적은 그대로(뷰 설정 키) 세우고 세 제스처를 돌린다. 기대는 셋 다 같은 판정에서 나온다:
	 * 비우면 넣을 방법이 없어 아무것도 안 하고, 대상이 폴더면 묶음 `나` 의 노트(B)가 사는 `graph/나/` 로 옮기고(만들고),
	 * 대상이 노트 속성이면 `구분: 나` 를 쓴다.
	 */
	const expected = {
		비움: { renamed: null, written: undefined, created: undefined },
		'대상 폴더': { renamed: 'graph/나/A.md', written: undefined, created: undefined },
		'대상 노트 속성': { renamed: null, written: '나', created: undefined },
	};
	const expectedAdd = {
		비움: { renamed: null, created: undefined },
		'대상 폴더': { renamed: 'graph/나/Untitled.md', created: undefined },
		'대상 노트 속성': { renamed: null, created: '나' },
	};

	for (const state of SEED_STATES) {
		// ① 이름 끌기 — 수동 순서 없이. A 의 링크를 그룹 '나' 헤딩에 놓는다.
		resetStubs();
		{
			const mounted = await mountFormulaTable(state.stored);
			armCoreBasesDrop(mounted.containerEl);
			const linkEl = cellEls(visibleRowEls(mounted.containerEl)[0])[0].find('internal-link');
			const heading = headingEls(mounted.containerEl)[1];
			const { dataTransfer } = nameDragTo(mounted, linkEl, heading, 70, 261);
			const targeted = heading.hasClass('is-drop-target');
			heading.bubble('drop', { dataTransfer, clientY: 70 });
			linkEl.bubble('dragend', {});
			await wait();

			const got = seedOutcome(mounted);
			check(`표 이름 끌기 · ${state.name} — 대상 ${state.name === '비움' ? '안 잡음' : '잡음'}`, targeted === (state.name !== '비움'));
			check(`표 이름 끌기 · ${state.name} — 결과`, JSON.stringify(got) === JSON.stringify(expected[state.name]), JSON.stringify(got));
			mounted.view.unload();
		}

		// ② 손잡이 끌기 — 수동 순서를 켜야 손잡이가 선다.
		resetStubs();
		{
			const mounted = await mountFormulaTable(Object.assign({ manualOrderEnabled: true }, state.stored));
			const dragRoot = dragRootOf(mounted.containerEl);
			handleOf(visibleRowEls(mounted.containerEl)[0]).dispatch('pointerdown', { pointerId: 262, button: 0, clientY: 35 });
			dragRoot.dispatch('pointermove', { pointerId: 262, clientY: 70 });
			const targeted = headingEls(mounted.containerEl)[1].hasClass('is-drop-target');
			dragRoot.dispatch('pointerup', { pointerId: 262, clientY: 70 });
			await wait();

			const got = seedOutcome(mounted);
			check(`표 손잡이 끌기 · ${state.name} — 대상 ${state.name === '비움' ? '안 잡음' : '잡음'}`, targeted === (state.name !== '비움'));
			check(`표 손잡이 끌기 · ${state.name} — 결과`, JSON.stringify(got) === JSON.stringify(expected[state.name]), JSON.stringify(got));
			mounted.view.unload();
		}

		// ③ 그룹 + — 그룹 '나' 의 + 로 새 노트(메뉴 0 번).
		resetStubs();
		{
			const mounted = await mountFormulaTable(state.stored);
			const addEl = headingEls(mounted.containerEl)[1].find('bases-plus-group-add');
			const disabled = addEl.hasClass('is-disabled');
			addEl.dispatch('click');
			if (!disabled) chooseAddKind(0);
			await wait();

			const got = seedOutcome(mounted);
			check(`표 그룹 + · ${state.name} — ${state.name === '비움' ? '비활성' : '쓸 수 있다'}`, disabled === (state.name === '비움'));
			check(`표 그룹 + · ${state.name} — 결과`,
				JSON.stringify({ renamed: got.renamed, created: got.created }) === JSON.stringify(expectedAdd[state.name]),
				JSON.stringify(got));
			if (state.name === '비움') check('표 그룹 + · 비움 — 아무것도 안 만든다', BasesView.created.length === 0, String(BasesView.created.length));
			mounted.view.unload();
		}
	}

	console.log('\n[262] 수식으로 묶은 칸반 — 옵션을 채우면 카드 끌기·열 + 가 그 폴더나 속성으로, 비우면 지금처럼 막힌다');
	const boardOutcome = (mounted, a) => ({
		renamed: mounted.opened.renamed ? mounted.opened.renamed.path : null,
		written: mounted.frontmatter[a.file.path] ? mounted.frontmatter[a.file.path].구분 : undefined,
		created: BasesView.created[0] ? BasesView.created[0].frontmatter.구분 : undefined,
	});
	const mountFormulaBoard = async (stored) => {
		const a = kbEntry('A', '기획');
		const b = kbEntry('B', '개발');
		// 개발 열의 노트는 graph/개발 에 산다 — 대상이 폴더면 그 자리로 간다.
		b.file.path = 'graph/개발/B.md';
		const mounted = await mountKanban([a, b], [kbGroup('기획', [a]), kbGroup('개발', [b])], stored, {
			groupBy: FORMULA_GROUP,
			types: Object.assign({ 구분: 'text' }, KB_TYPES),
		});
		mounted.app.vault.folders.notes = new stub.TFolder('notes');
		mounted.app.newFilePlan = { folder: 'notes' };
		layoutBoard(mounted.containerEl);
		return Object.assign(mounted, { a });
	};
	const boardExpected = {
		비움: { renamed: null, written: undefined, created: undefined },
		'대상 폴더': { renamed: 'graph/개발/A.md', written: undefined, created: undefined },
		'대상 노트 속성': { renamed: null, written: '개발', created: undefined },
	};
	const boardAddExpected = {
		'대상 폴더': { renamed: 'graph/개발/Untitled.md', created: undefined },
		'대상 노트 속성': { renamed: null, created: '개발' },
	};

	for (const state of SEED_STATES) {
		// ① 카드 끌기 — 기획 열의 A 를 개발 열로.
		resetStubs();
		{
			const mounted = await mountFormulaBoard(state.stored);
			const rootEl = mounted.containerEl.find('bases-plus-view');
			const card = kbCards(kbColumns(mounted.containerEl)[0])[0];
			const locked = card.hasClass('is-locked');
			card.bubble('pointerdown', { pointerId: 263, clientX: 10, clientY: 60 });
			rootEl.dispatch('pointermove', { pointerId: 263, clientX: 260, clientY: 60 });
			rootEl.dispatch('pointerup', { pointerId: 263, clientX: 260, clientY: 60 });
			await wait();

			const got = boardOutcome(mounted, mounted.a);
			check(`칸반 카드 끌기 · ${state.name} — ${state.name === '비움' ? '잠김' : '잠금 풀림'}`, locked === (state.name === '비움'));
			check(`칸반 카드 끌기 · ${state.name} — 결과`, JSON.stringify(got) === JSON.stringify(boardExpected[state.name]), JSON.stringify(got));
			mounted.view.unload();
		}

		// ② 열 + — 개발 열의 + 로 만든다(칸반은 메뉴 없이 곧바로 만든다).
		resetStubs();
		{
			const mounted = await mountFormulaBoard(state.stored);
			const addEl = kbColumns(mounted.containerEl)[1].find('bases-plus-group-add');
			const shown = !isHidden(addEl);
			check(`칸반 열 + · ${state.name} — ${state.name === '비움' ? '서지 않는다' : '선다'}`, shown === (state.name !== '비움'));
			if (shown) {
				addEl.dispatch('click');
				await wait();
				const got = boardOutcome(mounted, mounted.a);
				check(`칸반 열 + · ${state.name} — 결과`,
					JSON.stringify({ renamed: got.renamed, created: got.created }) === JSON.stringify(boardAddExpected[state.name]),
					JSON.stringify(got));
			}
			mounted.view.unload();
		}
	}
}

// ── 목록으로 묶은 그룹으로 옮기기·더하기 — 그룹 값의 항목을 하나씩 심는다 ──────────────────────────
/**
 * 코어는 목록 속성(태그·multitext)으로 묶을 때 노트의 목록 값 **통째**를 그룹 키로 쓴다(1.15.0 app.js 오프셋 2190558
 * `gV`). 그래서 태그가 둘인 노트들의 그룹 id 는 `#검토, #긴급` 처럼 이은 글자이고, 그것을 그대로 심으면 잘못된 태그
 * 하나(`검토, #긴급`)가 생겼다. 키 값은 실물 형상(`tagListValue` — 항목마다 `#`)으로 세운다.
 *
 * @param groups [{ items: 그룹 키의 항목, names: 그 그룹의 파일 }]
 */
async function mountListGroups(kind, groupBy, groups, options) {
	const opts = options || {};
	const property = groupBy.property;
	const keyOf = opts.keyOf || tagListValue;
	const entries = [];
	const groupedData = groups.map((group) => {
		const list = group.names.map((name) =>
			makeEntry(name, { 'file.file': fileValue(name), [property]: keyOf(group.items), 'note.status': textValue('진행중') })
		);
		entries.push(...list);
		return { key: keyOf(group.items), hasKey: () => true, entries: list };
	});
	const types = opts.types || { tags: 'tags', status: 'text' };

	if (kind === 'kanban') {
		const mounted = await mountKanban(entries, groupedData, opts.stored || {}, { groupBy, types, properties: ['file.name', property] });
		layoutBoard(mounted.containerEl);
		return Object.assign(mounted, { entries });
	}

	const props = ['file.name', property];
	const made = makeApp('visible', null, types);
	const mounted = Object.assign(await mount(made.app, entries, { stored: Object.assign({}, opts.stored) }, null, props), made);
	mounted.view.config.groupBy = groupBy;
	mounted.view.data = { data: entries, properties: props, groupedData };
	mounted.view.onDataUpdated();
	layoutRowsArea(mounted.containerEl, 30);
	return Object.assign(mounted, { entries });
}

/** 표에서 첫 행(A)의 이름을 끌어 둘째 그룹에 놓는다. 화면 순서: 헤딩 0 · A 30 · 헤딩 60 · B 90. */
async function nameDropIntoSecond(mounted, pointerId) {
	const linkEl = cellEls(visibleRowEls(mounted.containerEl)[0])[0].find('internal-link');
	const target = headingEls(mounted.containerEl)[1];
	const { dataTransfer } = nameDragTo(mounted, linkEl, target, 70, pointerId);
	target.bubble('drop', { dataTransfer, clientY: 70 });
	linkEl.bubble('dragend', {});
	await wait();
}

/** 칸반에서 첫 열의 첫 카드를 둘째 열로 끈다. */
async function cardIntoSecond(mounted, pointerId) {
	const rootEl = mounted.containerEl.find('bases-plus-view');
	const card = kbCards(kbColumns(mounted.containerEl)[0])[0];
	card.bubble('pointerdown', { pointerId, clientX: 10, clientY: 60 });
	rootEl.dispatch('pointermove', { pointerId, clientX: 260, clientY: 60 });
	rootEl.dispatch('pointerup', { pointerId, clientX: 260, clientY: 60 });
	await wait();
}

async function listGroupSeedTests() {
	console.log('\n[252] 태그가 둘인 그룹으로 옮기기·더하기 — 그 그룹과 같은 태그 목록이 된다');
	const TAGS = { property: 'note.tags', direction: 'ASC' };
	const TWO = [{ items: ['검토'], names: ['A'] }, { items: ['검토', '긴급'], names: ['B'] }];
	const want = '["검토","긴급"]';

	resetStubs();
	{
		const mounted = await mountListGroups('table', TAGS, TWO);
		await nameDropIntoSecond(mounted, 101);
		check('표 이름 끌기 — 태그 둘이 따로 들어간다', JSON.stringify(mounted.frontmatter['notes/A.md']?.tags) === want, JSON.stringify(mounted.frontmatter['notes/A.md']));
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountListGroups('table', TAGS, TWO, { stored: { manualOrderEnabled: true } });
		const dragRoot = dragRootOf(mounted.containerEl);
		handleOf(visibleRowEls(mounted.containerEl)[0]).dispatch('pointerdown', { pointerId: 102, button: 0 });
		dragRoot.dispatch('pointermove', { pointerId: 102, clientY: 70 });
		dragRoot.dispatch('pointerup', { pointerId: 102 });
		await wait();
		check('표 손잡이 끌기 — 태그 둘이 따로 들어간다', JSON.stringify(mounted.frontmatter['notes/A.md']?.tags) === want, JSON.stringify(mounted.frontmatter['notes/A.md']));
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountListGroups('table', TAGS, TWO);
		headingEls(mounted.containerEl)[1].find('bases-plus-group-add').dispatch('click');
		chooseAddKind(0);
		await wait();
		const seeded = BasesView.created[0] ? BasesView.created[0].frontmatter.tags : null;
		check('표 그룹 + — 새 노트에 태그 둘이 따로 들어간다', JSON.stringify(seeded) === want, JSON.stringify(seeded));
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountListGroups('kanban', TAGS, TWO);
		await cardIntoSecond(mounted, 103);
		check('칸반 카드 끌기 — 태그 둘이 따로 들어간다', JSON.stringify(mounted.frontmatter['notes/A.md']?.tags) === want, JSON.stringify(mounted.frontmatter['notes/A.md']));
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountListGroups('kanban', TAGS, TWO);
		kbColumns(mounted.containerEl)[1].find('bases-plus-group-add').dispatch('click');
		await wait();
		const seeded = BasesView.created[0] ? BasesView.created[0].frontmatter.tags : null;
		check('칸반 열 + — 새 노트에 태그 둘이 따로 들어간다', JSON.stringify(seeded) === want, JSON.stringify(seeded));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 카드를 다 옮겨 빈 열이 되어도(세션 기억으로 남은 열) 그 열의 키를 기억해 둔다.
		const mounted = await mountListGroups('kanban', TAGS, TWO);
		const a = mounted.entries[0];
		const b = mounted.entries[1];
		mounted.view.data = new BasesQueryResult([a, b], mounted.properties, [{ key: tagListValue(['검토']), hasKey: () => true, entries: [a, b] }]);
		mounted.view.onDataUpdated();
		const names = kbColumns(mounted.containerEl).map(kbColumnName);
		const second = kbColumns(mounted.containerEl).find((el) => kbColumnName(el) !== '#검토');
		check('(빈 열이 남는다)', names.length === 2 && !!second, names.join('|'));
		second.find('bases-plus-group-add').dispatch('click');
		await wait();
		const seeded = BasesView.created[0] ? BasesView.created[0].frontmatter.tags : null;
		check('칸반 빈 열 + — 기억해 둔 키로 태그 둘이 따로 들어간다', JSON.stringify(seeded) === want, JSON.stringify(seeded));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 둘인 그룹에서 하나인 그룹으로 — 지금까지처럼 그 하나로 바뀐다.
		const mounted = await mountListGroups('table', TAGS, [{ items: ['검토', '긴급'], names: ['A'] }, { items: ['검토'], names: ['B'] }]);
		await nameDropIntoSecond(mounted, 104);
		check('하나인 그룹으로 옮기면 그 하나다', JSON.stringify(mounted.frontmatter['notes/A.md']?.tags) === '["검토"]', JSON.stringify(mounted.frontmatter['notes/A.md']));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 파일 태그(file.tags)로 묶어도 같은 자리(frontmatter.tags)에 같은 모양으로 심는다.
		const mounted = await mountListGroups('table', { property: 'file.tags', direction: 'ASC' }, TWO);
		await nameDropIntoSecond(mounted, 105);
		check('file.tags 그룹 — 태그 둘이 # 없이 따로 들어간다', JSON.stringify(mounted.frontmatter['notes/A.md']?.tags) === want, JSON.stringify(mounted.frontmatter['notes/A.md']));
		mounted.view.unload();
	}

	console.log('\n[253] 값이 둘인 목록(multitext) 그룹으로 옮기기 — 항목을 글자로 다시 쪼개지 않는다');
	resetStubs();
	{
		// 항목 안에 쉼표가 든 값 — 그룹 id 는 `a, b, c` 라 쉼표로 쪼개면 셋이 되고, 그대로 쓰면 하나로 붙는다.
		const LABELS = { property: 'note.labels', direction: 'ASC' };
		const groups = [{ items: ['x'], names: ['A'] }, { items: ['a, b', 'c'], names: ['B'] }];
		const mounted = await mountListGroups('table', LABELS, groups, { keyOf: listValue, types: { labels: 'multitext' } });
		await nameDropIntoSecond(mounted, 106);
		check('그 그룹과 같은 두 항목이 된다(쉼표가 든 항목은 하나로)', JSON.stringify(mounted.frontmatter['notes/A.md']?.labels) === '["a, b","c"]', JSON.stringify(mounted.frontmatter['notes/A.md']));
		mounted.view.unload();
	}

	resetStubs();
	{
		const LABELS = { property: 'note.labels', direction: 'ASC' };
		const groups = [{ items: ['x'], names: ['A'] }, { items: ['a, b', 'c'], names: ['B'] }];
		const mounted = await mountListGroups('kanban', LABELS, groups, { keyOf: listValue, types: { labels: 'multitext' } });
		await cardIntoSecond(mounted, 107);
		check('칸반에서도 같다', JSON.stringify(mounted.frontmatter['notes/A.md']?.labels) === '["a, b","c"]', JSON.stringify(mounted.frontmatter['notes/A.md']));
		mounted.view.unload();
	}
}

// ── 칸반 이동선 — 다른 열 위에서는 원래 열에 선이 남지 않는다 ─────────────────────────────────
async function kanbanLineTests() {
	console.log('\n[254] 칸반 — 다른 열 위로 끄는 동안 이동선은 원래 열에도 다른 열에도 서지 않는다');
	resetStubs();
	{
		/*
		 * 다른 열에 놓으면 값만 바뀌고 그 열 안의 자리는 저장되지 않는다(놓는 순간 순서 저장을 취소한다). 그런데 선은
		 * 순서 드래그가 그려 늘 **원래 열** 안에 섰다 — 다른 열이 물든 채 원래 열의 카드 사이에 보라 선이 남았다.
		 */
		const a = kbEntry('A', '진행중');
		const b = kbEntry('B', '진행중');
		const c = kbEntry('C', '완료');
		const mounted = await mountKanban([a, b, c], [kbGroup('진행중', [a, b]), kbGroup('완료', [c])]);
		layoutBoard(mounted.containerEl);
		layoutRows(kbCards(kbColumns(mounted.containerEl)[0]), 60);
		const rootEl = mounted.containerEl.find('bases-plus-view');
		const indicator = mounted.containerEl.find('bases-plus-kb-board').find('bases-plus-drop-indicator');
		const card = kbCards(kbColumns(mounted.containerEl)[0])[0];

		card.bubble('pointerdown', { pointerId: 111, clientX: 10, clientY: 20 });
		rootEl.dispatch('pointermove', { pointerId: 111, clientX: 10, clientY: 100 });
		check('(원래 열 안에서는 선이 선다)', indicator.hasClass('is-active'));

		// 같은 높이로 옆 열에 간다 — 순서 드래그가 보는 경계는 그대로라 선을 다시 그리지 않는다.
		rootEl.dispatch('pointermove', { pointerId: 111, clientX: 260, clientY: 100 });
		check('(다른 열이 물든다)', kbColumns(mounted.containerEl)[1].hasClass('is-drop-target'));
		check('다른 열 위에서는 이동선이 없다', !indicator.hasClass('is-active'));

		// 같은 경계에 그대로 돌아와도 선이 다시 서야 한다 — 순서 드래그는 경계가 바뀔 때만 선을 다시 그린다.
		rootEl.dispatch('pointermove', { pointerId: 111, clientX: 10, clientY: 100 });
		check('원래 열로 돌아오면 선이 다시 선다', indicator.hasClass('is-active'));

		rootEl.dispatch('pointerup', { pointerId: 111, clientX: 10, clientY: 100 });
		await wait();
		check('놓고 나면 선이 남지 않는다', !indicator.hasClass('is-active'));
		mounted.view.unload();
	}
}

// ── 표 손잡이 이동선 — 다른 그룹 머리 위에서는 원래 그룹에 선이 남지 않는다 ─────────────────────────
/** 행 컨테이너의 드롭 표시자 — 알약 칸에도 같은 공통 클래스의 표시자가 있어 행 상자 직속만 본다. */
const rowLineOf = (containerEl) =>
	containerEl.find('bases-plus-rows').children.find((el) => el.hasClass('bases-plus-drop-indicator'));

async function tableLineTests() {
	console.log('\n[255] 표·타임라인 손잡이 끌기 — 다른 그룹 머리 위로 끄는 동안 행 이동선이 원래 그룹에 남지 않는다');
	/*
	 * 다른 그룹에 놓으면 값만 바뀌고 그룹 안의 자리는 저장되지 않는다(놓는 순간 순서 저장을 취소한다). 그런데 선은
	 * 순서 드래그가 그려 늘 **원래 그룹** 안에 섰다 — 대상 헤딩이 강조된 채 원래 그룹 끝에 선이 남았다(칸반 [254] 와 같은 결함).
	 * 같은 높이 경계를 유지한 채 다른 그룹에 갔다 돌아온다 — 순서 드래그는 경계가 바뀔 때만 선을 다시 그리므로,
	 * 감추기만 하고 되살리지 않는 수정도 여기서 잡힌다.
	 */
	const cases = [
		{
			name: '표',
			mount: () => mountGroups5({ manualOrderEnabled: true }),
		},
		{
			name: '타임라인',
			mount: async () => {
				const a = tlEntry('A', '2026-09-01', '2026-09-03', '진행중');
				const b = tlEntry('B', '2026-09-02', '2026-09-04', '진행중');
				const c = tlEntry('C', '2026-09-03', '2026-09-05', '완료');
				const groupedData = [
					{ key: textValue('진행중'), hasKey: () => true, entries: [a, b] },
					{ key: textValue('완료'), hasKey: () => true, entries: [c] },
				];
				return mountTimeline([a, b, c], { manualOrderEnabled: true }, {
					groupBy: { property: 'note.status', direction: 'ASC' },
					data: { groupedData },
				});
			},
		},
	];

	for (const one of cases) {
		resetStubs();
		const mounted = await one.mount();
		const { containerEl } = mounted;
		const dragRoot = dragRootOf(containerEl);
		layoutRowsArea(containerEl, 30);
		const line = rowLineOf(containerEl);
		const headings = headingEls(containerEl);

		// 화면 순서: 헤딩(진행중) 0 · A 30 · B 60 · 헤딩(완료) 90 · C 120.
		handleOf(visibleRowEls(containerEl)[0]).dispatch('pointerdown', { pointerId: 121, button: 0 });
		dragRoot.dispatch('pointermove', { pointerId: 121, clientY: 85 });
		check(`${one.name} — (원래 그룹 안에서는 선이 선다)`, !!line && line.hasClass('is-active'));

		dragRoot.dispatch('pointermove', { pointerId: 121, clientY: 100 });
		check(`${one.name} — (다른 그룹 헤딩이 대상으로 잡힌다)`, headings[1].hasClass('is-drop-target'));
		check(`${one.name} — 다른 그룹 머리 위에서는 행 이동선이 없다`, !line.hasClass('is-active'));

		dragRoot.dispatch('pointermove', { pointerId: 121, clientY: 85 });
		check(`${one.name} — 원래 그룹으로 돌아오면 선이 다시 선다`, line.hasClass('is-active'));

		dragRoot.dispatch('pointerup', { pointerId: 121 });
		await wait();
		check(`${one.name} — 놓고 나면 선이 남지 않는다`, !line.hasClass('is-active'));
		const order = JSON.stringify(mounted.view.config.stored.manualOrder);
		check(`${one.name} — 원래 그룹에 놓으면 차례만 바뀐다`, order === '["notes/B.md","notes/A.md","notes/C.md"]', order);
		mounted.view.unload();
	}
}

// ── 타임라인 발견 2 후속 — 연관 행에서 날짜를 바로 고친다 (A+B) ──────────
/**
 * 마스터: "연관파일도 기존 동작처럼 바로 날짜등을 수정 할 수 있음 좋겠다". 이번 판은 날짜만이다 —
 * A 막대 끌기·양끝 늘이기(쿼리 행과 같은 트랙), B 날짜·날짜시각 칸 상시 입력(표와 같은 `renderDateCell`).
 * 연관 파일은 쿼리 밖이라 값은 프론트매터 원문에서 읽고 `processFrontMatter` 로 쓴다(공개 API 만).
 */
const LINKED_PROPS = ['file.name', 'note.start', 'note.end', 'note.status'];

/**
 * 프론트매터를 **쓰기 자리와 같은 객체로** 캐시에 심는다 — 저장한 뒤 다시 그리면 새 원문이 보인다(실물도 쓰고 나면
 * 캐시가 그 값으로 바뀐다). `linkVault` 의 날짜 심기는 캐시만 채워 쓰기가 다시 읽히지 않는다.
 */
function seedLinkedFront(mounted, path, fields) {
	const front = (mounted.frontmatter[path] = Object.assign({}, fields));
	mounted.app.metadataCache.caches[path] = { frontmatter: front };
	return front;
}

/** 부모 Note A + 연관 셋(기간 · 날짜시각 점 · 날짜 없음). 펼친 상태로 돌려준다. */
async function mountLinkedEdit(extra) {
	const opts = extra || {};
	const mounted = await mountTimeline(
		opts.entries || [tlEntry('Note A', '2026-08-10', '2026-08-12')],
		Object.assign({ showOutlinks: true }, opts.stored || {}),
		Object.assign({ properties: LINKED_PROPS }, opts.mount || {})
	);
	linkVault(mounted, opts.graph || { 'notes/Note A.md': ['notes/Child A.md', 'notes/Child B.md', 'notes/Child C.md'] });
	seedLinkedFront(mounted, 'notes/Child A.md', { start: '2026-08-11', end: '2026-08-13' });
	// 날짜시각 · 종료 없음 — 점(다이아몬드)으로 서고, 늘려도 시각이 지워지면 안 된다.
	seedLinkedFront(mounted, 'notes/Child B.md', { start: '2026-08-12T10:30' });
	seedLinkedFront(mounted, 'notes/Child C.md', {});
	(opts.seed || []).forEach(([path, fields]) => seedLinkedFront(mounted, path, fields));
	mounted.view.onDataUpdated();
	if (opts.expand !== false) tlLinkToggle(mounted.containerEl).dispatch('click');
	return mounted;
}

const linkedRowOf = (mounted, name) =>
	tlLinkedRows(mounted.containerEl).find((el) => el.find('bases-plus-value') && el.find('bases-plus-value').textContent === name) || null;
const linkedInput = (rowEl, property) => {
	const cell = rowEl ? rowEl.findAll('bases-plus-cell').find((el) => el.getAttr('data-property') === property) : null;
	return cell ? cell.find('bases-plus-date-input') : null;
};
const fmOf = (mounted, name) => mounted.frontmatter[`notes/${name}.md`] || {};
/**
 * 끈다 — 요소가 없으면 아무것도 안 하고 false. 고치기 전 코드(연관 행에 손잡이·점이 없다)로 대조할 때
 * 예외로 터지면 뒤 검사가 전부 안 돈다 — 실패로 남게 한다.
 */
const dragBy = (el, pointerId, fromX, dx, end) => {
	if (!el) return false;
	el.dispatch('pointerdown', { pointerId, clientX: fromX });
	el.dispatch('pointermove', { pointerId, clientX: fromX + dx });
	el.dispatch(end || 'pointerup', { pointerId, clientX: fromX + dx });
	return true;
};

async function linkedEditTests() {
	console.log('\n[270] 연관 행 막대 — 쿼리 행과 같은 트랙으로 끌어 옮기고 양끝을 늘인다');
	resetStubs();
	{
		const mounted = await mountLinkedEdit();
		const rowA = linkedRowOf(mounted, 'Child A');
		const barA = rowA ? rowA.find('bases-plus-tl-bar') : null;

		check('기간 연관 행에 막대가 선다', !!barA && !isHidden(barA));
		check('막대에 양끝 손잡이가 있다', !!barA && barA.findAll('bases-plus-tl-bar-handle').length === 2);

		if (barA) {
			barA.dispatch('pointerdown', { pointerId: 70, clientX: 100 });
			barA.dispatch('pointermove', { pointerId: 70, clientX: 100 + UNIT_PX * 2 });
		}
		check('끄는 중 표식이 붙는다', !!barA && barA.hasClass('is-dragging'));
		if (barA) barA.dispatch('pointerup', { pointerId: 70, clientX: 100 + UNIT_PX * 2 });
		await wait();
		check('가운데를 끌면 기간째 옮긴다(연관 파일에 쓴다)', fmOf(mounted, 'Child A').start === '2026-08-13' && fmOf(mounted, 'Child A').end === '2026-08-15', JSON.stringify(fmOf(mounted, 'Child A')));
		check('부모 파일은 건드리지 않는다', mounted.frontmatter['notes/Note A.md'] === undefined, JSON.stringify(mounted.frontmatter['notes/Note A.md']));

		// 다시 그린 뒤의 막대로 끝 손잡이를 늘인다 — 저장 원문이 캐시와 같은 객체라 새 자리에서 시작한다.
		const endHandle = linkedRowOf(mounted, 'Child A').findAll('bases-plus-tl-bar-handle').find((el) => el.hasClass('mod-end'));
		dragBy(endHandle, 71, 300, UNIT_PX);
		await wait();
		check('끝을 끌면 종료만 늘어난다', fmOf(mounted, 'Child A').start === '2026-08-13' && fmOf(mounted, 'Child A').end === '2026-08-16', JSON.stringify(fmOf(mounted, 'Child A')));

		// 날짜시각 점 — 끝을 끌어 기간으로 늘린다. 시작은 다시 쓰이되 **시각을 지킨다**(원문을 프론트매터에서 읽는다).
		const rowB = linkedRowOf(mounted, 'Child B');
		const pointB = rowB ? rowB.find('bases-plus-tl-point') : null;
		check('시작만 있으면 다이아몬드다', !!pointB && !isHidden(pointB) && isHidden(rowB.find('bases-plus-tl-bar')));
		const pointEnd = pointB ? pointB.findAll('bases-plus-tl-point-handle').find((el) => el.hasClass('mod-end')) : null;
		dragBy(pointEnd, 72, 200, UNIT_PX * 2);
		await wait();
		check('점을 늘이면 종료가 생긴다', fmOf(mounted, 'Child B').end === '2026-08-14', JSON.stringify(fmOf(mounted, 'Child B')));
		check('날짜시각의 시각이 지워지지 않는다', fmOf(mounted, 'Child B').start === '2026-08-12T10:30', JSON.stringify(fmOf(mounted, 'Child B')));

		// Escape 로 끄기를 취소하면 쓰지 않는다 — 쿼리 행과 같은 끝맺음이다.
		const before = JSON.stringify(fmOf(mounted, 'Child A'));
		const barAgain = linkedRowOf(mounted, 'Child A').find('bases-plus-tl-bar');
		const dragged = dragBy(barAgain, 73, 100, UNIT_PX * 3, 'pointercancel');
		await wait();
		check('취소하면 쓰지 않는다', dragged && JSON.stringify(fmOf(mounted, 'Child A')) === before, JSON.stringify(fmOf(mounted, 'Child A')));
		check('취소하면 끄는 중 표식이 빠진다', dragged && !barAgain.hasClass('is-dragging'));
		mounted.view.unload();
	}

	resetStubs();
	{
		/*
		 * 날짜가 없는 연관 행 — 빈 트랙을 한 번 누르면 **그 자리 날짜로 시작을 잡는다**. 쿼리 행과 같다(마스터
		 * 결정 — 전에는 연관 행만 막았다). 그 연관 노트에 뷰의 시작 속성으로 쓰고, 없던 키는 새로 생긴다.
		 * 누를 자리는 부모 막대의 왼쪽 끝 칸(2026-08-10)이다 — 두 트랙의 원점이 같아 같은 x 가 같은 날짜다.
		 */
		const mounted = await mountLinkedEdit();
		const parent = mounted.containerEl.findAll('bases-plus-row').find((el) => !el.hasClass('is-linked') && !isHidden(el));
		const parentLeft = px(parent.find('bases-plus-tl-bar'), 'left');
		const rowC = linkedRowOf(mounted, 'Child C');
		const trackC = rowC ? rowC.find('bases-plus-tl-track') : null;
		let evt = null;
		if (trackC) {
			trackC.getBoundingClientRect = () => ({ left: 0, right: 4000, top: 0, bottom: 30, width: 4000, height: 30 });
			evt = trackC.dispatch('click', { button: 0, clientX: parentLeft + UNIT_PX / 2, target: trackC });
		}
		await wait();
		check('연관 행 빈 트랙을 누르면 그 날짜로 시작을 잡는다', fmOf(mounted, 'Child C').start === '2026-08-10', JSON.stringify(fmOf(mounted, 'Child C')));
		check('시작만 쓴다(종료는 만들지 않는다)', fmOf(mounted, 'Child C').end === undefined, JSON.stringify(fmOf(mounted, 'Child C')));
		check('부모 노트는 건드리지 않는다', mounted.frontmatter['notes/Note A.md'] === undefined);
		check('그 클릭은 우리가 받는다(기본 동작 막음)', !!evt && evt.defaultPrevented === true);
		// 다시 그린 뒤 — 그 연관 줄에 점이 서고 날짜 칸도 같은 값이다. 이름 링크(모달)는 열리지 않는다.
		const rowAfter = linkedRowOf(mounted, 'Child C');
		check('다시 그리면 그 줄에 점이 선다', !!rowAfter && !isHidden(rowAfter.find('bases-plus-tl-point')));
		check('날짜 칸도 같은 값이다', !!linkedInput(rowAfter, 'note.start') && linkedInput(rowAfter, 'note.start').value === '2026-08-10');
		check('트랙 클릭은 이름 링크를 열지 않는다', Modal.instances.length === 0, String(Modal.instances.length));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 막대가 있는 연관 트랙의 빈자리는 아무것도 안 한다 — 쿼리 행과 같다(막대가 클릭을 받는다).
		const mounted = await mountLinkedEdit();
		const trackA = linkedRowOf(mounted, 'Child A').find('bases-plus-tl-track');
		trackA.getBoundingClientRect = () => ({ left: 0, right: 4000, top: 0, bottom: 30, width: 4000, height: 30 });
		const before = JSON.stringify(fmOf(mounted, 'Child A'));
		trackA.dispatch('click', { button: 0, clientX: 40, target: trackA });
		await wait();
		check('막대가 있는 연관 트랙의 빈자리 클릭은 쓰지 않는다', JSON.stringify(fmOf(mounted, 'Child A')) === before, JSON.stringify(fmOf(mounted, 'Child A')));

		// 막대를 끈 뒤 따라오는 클릭도 트랙에서 다시 쓰지 않는다 — 끈 결과 하나만 남는다.
		const barA = linkedRowOf(mounted, 'Child A').find('bases-plus-tl-bar');
		dragBy(barA, 75, 100, UNIT_PX * 2);
		await wait();
		const dragged = JSON.stringify(fmOf(mounted, 'Child A'));
		const trackAfter = linkedRowOf(mounted, 'Child A').find('bases-plus-tl-track');
		trackAfter.getBoundingClientRect = () => ({ left: 0, right: 4000, top: 0, bottom: 30, width: 4000, height: 30 });
		trackAfter.dispatch('click', { button: 0, clientX: 140, target: barA });
		await wait();
		check('끈 뒤 따라오는 클릭은 끈 결과를 바꾸지 않는다', dragged === JSON.stringify(fmOf(mounted, 'Child A')) && fmOf(mounted, 'Child A').start === '2026-08-13', JSON.stringify(fmOf(mounted, 'Child A')));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 스크롤 라벨 갱신 — 연관 트랙도 같은 갱신을 탄다(빠지면 연관 막대의 이름 자리가 스크롤에 안 따라온다).
		const mounted = await mountLinkedEdit();
		const scrollEl = mounted.containerEl.find('bases-plus-timeline');
		const label = linkedRowOf(mounted, 'Child A').find('bases-plus-tl-bar-label') || { style: {} };
		label.style.left = '';
		scrollEl.scrollLeft = 64;
		scrollEl.clientWidth = 1200;
		scrollEl.dispatch('scroll');
		check('스크롤하면 연관 트랙의 라벨 자리도 다시 잡는다', /^\d+px$/.test(String(label.style.left)), String(label.style.left));
		mounted.view.unload();
	}

	console.log('\n[271] 연관 행 날짜 칸 — 표와 같은 상시 입력으로 고친다');
	resetStubs();
	{
		const mounted = await mountLinkedEdit();
		const rowA = linkedRowOf(mounted, 'Child A');
		const startA = linkedInput(rowA, 'note.start');
		const endA = linkedInput(rowA, 'note.end');

		check('날짜 칸이 상시 입력이다', !!startA && startA.attrs.type === 'date' && startA.value === '2026-08-11', startA ? `${startA.attrs.type} ${startA.value}` : 'null');
		check('종료 칸도 같다', !!endA && endA.value === '2026-08-13', endA ? endA.value : 'null');
		const statusCell = rowA.findAll('bases-plus-cell').find((el) => el.getAttr('data-property') === 'note.status');
		// 1.2 — 날짜 밖 칸도 표와 같은 칸이다(요구 36 · 시트 192행). 빈 글 칸이라도 고칠 수 있는 칸으로 선다.
		check('글 칸(status)도 표와 같이 고칠 수 있는 칸이다', !!statusCell && statusCell.hasClass('is-editable') && statusCell.hasClass('is-typing'));
		check('이름 칸은 그대로 링크다', rowA.findAll('bases-plus-cell')[0].textContent === 'Child A');

		const startB = linkedInput(linkedRowOf(mounted, 'Child B'), 'note.start');
		check('날짜시각이면 시각 입력이다', !!startB && startB.attrs.type === 'datetime-local' && startB.value === '2026-08-12T10:30', startB ? `${startB.attrs.type} ${startB.value}` : 'null');

		if (startA) {
			startA.value = '2026-08-20';
			startA.dispatch('change');
		}
		await wait();
		check('값을 바꾸면 연관 파일에 쓴다', fmOf(mounted, 'Child A').start === '2026-08-20', JSON.stringify(fmOf(mounted, 'Child A')));
		check('다른 속성은 건드리지 않는다', fmOf(mounted, 'Child A').end === '2026-08-13');

		// 비어 있는 날짜 칸 — 표와 같이 값을 넣을 수 있다(등록된 속성 유형이 날짜다).
		const startC = linkedInput(linkedRowOf(mounted, 'Child C'), 'note.start');
		check('빈 날짜 칸도 입력이다(표와 같은 자리)', !!startC && startC.value === '' && startC.hasClass('is-empty'));

		// 칸 빈자리를 누르면 그 입력에 포커스 — 표의 날짜 칸과 같은 동작이다.
		const endCell = rowA.findAll('bases-plus-cell').find((el) => el.getAttr('data-property') === 'note.end') || null;
		// 1.2 — 칸 클릭은 표의 칸 처리기(`onCellClick`)가 받는다. 그 처리기는 칸 요소에 걸려 있다.
		if (endCell) endCell.dispatch('click', { button: 0, target: endCell });
		check('칸 빈자리를 누르면 입력에 포커스가 간다', !!linkedInput(rowA, 'note.end') && linkedInput(rowA, 'note.end').focused === true);
		if (linkedInput(rowA, 'note.end')) linkedInput(rowA, 'note.end').blur();
		mounted.view.unload();
	}

	resetStubs();
	{
		// 포커스가 든 칸은 갱신이 와도 다시 그리지 않는다 — 치던 값·열어 둔 달력이 사라지지 않게.
		const mounted = await mountLinkedEdit();
		const startA = linkedInput(linkedRowOf(mounted, 'Child A'), 'note.start');
		if (startA) startA.focus();
		mounted.view.onDataUpdated();
		check('포커스 동안 같은 입력이 남는다', !!startA && linkedInput(linkedRowOf(mounted, 'Child A'), 'note.start') === startA);
		if (startA) startA.blur();
		mounted.view.onDataUpdated();
		check('포커스가 빠지면 다시 그린다', !!startA && linkedInput(linkedRowOf(mounted, 'Child A'), 'note.start') !== startA);
		mounted.view.unload();
	}

	console.log('\n[272] 같은 파일이 쿼리 행과 연관 행에 함께 — 한쪽을 고치면 다른 쪽도 그 값이다 (위험 ⑥)');
	resetStubs();
	{
		/*
		 * Note B 는 쿼리 행이면서 Note A 의 연관 행이다. 코어는 볼트의 어느 파일이 바뀌어도 뷰를 다시 알린다
		 * (1.15.0 app.js — Bases 컨트롤러의 큐가 metadataCache 'changed' 를 받아 stopLoader → requestNotifyView).
		 * 하네스에서는 그 알림을 **쓰기 뒤 캐시 갱신 + 쿼리 값 갈아 끼우기 + onDataUpdated** 로 흉내 낸다.
		 */
		const noteB = (start) => tlEntry('Note B', start, null);
		const mounted = await mountLinkedEdit({
			entries: [tlEntry('Note A', '2026-08-10', '2026-08-12'), noteB('2026-08-13')],
			graph: { 'notes/Note A.md': ['notes/Note B.md'] },
			seed: [['notes/Note B.md', { start: '2026-08-13' }]],
		});
		const requery = (start) => {
			mounted.view.data = new BasesQueryResult([mounted.view.data.data[0], noteB(start)], LINKED_PROPS);
			mounted.view.onDataUpdated();
		};
		const queryRowB = () => mounted.containerEl.findAll('bases-plus-row').find((el) => !el.hasClass('is-linked') && !isHidden(el) && el.textContent.indexOf('Note B') !== -1);
		const queryStart = () => { const input = queryRowB().findAll('bases-plus-date-input')[0]; return input ? input.value : null; };
		const linkedStart = () => { const input = linkedInput(linkedRowOf(mounted, 'Note B'), 'note.start'); return input ? input.value : null; };

		check('(전제) 두 자리에 같은 값이다', queryStart() === '2026-08-13' && linkedStart() === '2026-08-13', `${queryStart()} / ${linkedStart()}`);

		// 연관 행에서 고친다 → 코어 알림 → 쿼리 행도 그 값이다.
		const input = linkedInput(linkedRowOf(mounted, 'Note B'), 'note.start');
		if (input) {
			input.value = '2026-08-20';
			input.dispatch('change');
		}
		await wait();
		requery(fmOf(mounted, 'Note B').start);
		check('연관 행에서 고치면 쿼리 행도 새 값이다', queryStart() === '2026-08-20' && linkedStart() === '2026-08-20', `${queryStart()} / ${linkedStart()}`);

		// 쿼리 행 막대를 끈다 → 같은 파일에 쓴다 → 연관 행도 새 값이다.
		dragBy(queryRowB().find('bases-plus-tl-point'), 74, 100, UNIT_PX);
		await wait();
		requery(fmOf(mounted, 'Note B').start);
		check('쿼리 행에서 고치면 연관 행도 새 값이다', queryStart() === '2026-08-21' && linkedStart() === '2026-08-21', `${queryStart()} / ${linkedStart()}`);
		mounted.view.unload();
	}

	console.log('\n[273] 편집 중 부모·그룹을 접어도 엉뚱하게 저장되지 않는다 (위험 ⑤)');
	resetStubs();
	{
		const mounted = await mountLinkedEdit();
		const startA = linkedInput(linkedRowOf(mounted, 'Child A'), 'note.start') || new FakeEl('input');
		startA.focus();
		startA.value = '2026-08-2';

		// 치는 도중 부모를 접는다 — 줄이 떼어진다. 바뀐 값이 확정(change)되지 않았으니 아무것도 안 쓴다.
		tlLinkToggle(mounted.containerEl).dispatch('click');
		await wait();
		check('접으면 그 줄이 떼어진다', linkedRowOf(mounted, 'Child A') === null);
		check('접는 것으로는 아무것도 쓰지 않는다', fmOf(mounted, 'Child A').start === '2026-08-11', JSON.stringify(fmOf(mounted, 'Child A')));

		// 떼어진 입력이 뒤늦게 확정돼도 **그 입력의 파일·속성**에만 쓴다 — 다른 줄·다른 파일로 새지 않는다.
		const snapshot = JSON.stringify(mounted.frontmatter);
		startA.value = '2026-08-25';
		startA.dispatch('change');
		await wait();
		const after = Object.assign({}, mounted.frontmatter);
		const changed = Object.keys(after).filter((path) => JSON.stringify(after[path]) !== JSON.stringify(JSON.parse(snapshot)[path]));
		check('뒤늦은 확정은 그 파일 하나에만 쓴다', changed.join('|') === 'notes/Child A.md', changed.join('|'));
		check('그 속성에만 쓴다', fmOf(mounted, 'Child A').start === '2026-08-25' && fmOf(mounted, 'Child A').end === '2026-08-13', JSON.stringify(fmOf(mounted, 'Child A')));

		// 다시 펴면 새로 그린다 — 떼어질 때 포커스 표식을 지웠으니 옛 입력이 남지 않는다.
		tlLinkToggle(mounted.containerEl).dispatch('click');
		const fresh = linkedInput(linkedRowOf(mounted, 'Child A'), 'note.start');
		check('다시 펴면 새 입력이 저장된 값이다', !!fresh && fresh !== startA && fresh.value === '2026-08-25', fresh ? fresh.value : 'null');
		mounted.view.unload();
	}

	resetStubs();
	{
		// 그룹을 접어도 같다 — 부모가 감춰지면 연관 행이 붙지 않는다([232]). 접는 것 자체는 쓰지 않는다.
		const entries = [tlEntry('Note A', '2026-08-10', '2026-08-12', '진행중')];
		const mounted = await mountLinkedEdit({
			entries,
			mount: { groupBy: { property: 'note.status', direction: 'ASC' }, data: { groupedData: [{ key: textValue('진행중'), hasKey: () => true, entries }] } },
		});
		const startA = linkedInput(linkedRowOf(mounted, 'Child A'), 'note.start');
		if (startA) startA.focus();
		mounted.containerEl.findAll('bases-plus-group-heading').filter((el) => !isHidden(el))[0].dispatch('click');
		await wait();
		check('그룹을 접으면 연관 행이 떼어진다', linkedRowOf(mounted, 'Child A') === null);
		check('그룹을 접는 것으로는 아무것도 쓰지 않는다', fmOf(mounted, 'Child A').start === '2026-08-11' && mounted.frontmatter['notes/Note A.md'] === undefined, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}

	console.log('\n[274] 연관 행을 보통 행처럼 — 날짜 밖 칸을 고친다 (1.2 요구 36 · 시트 192행 "좌측 … 속성이 수정 되지 않고")');
	resetStubs();
	{
		const props = ['file.name', 'note.start', 'note.end', 'note.status', 'note.priority', 'note.done', 'note.tags', 'formula.calc'];
		const mounted = await mountLinkedEdit({
			mount: { properties: props, types: Object.assign({}, TL_TYPES, { priority: 'number', done: 'checkbox', tags: 'tags' }) },
			seed: [['notes/Child A.md', { start: '2026-08-11', end: '2026-08-13', status: '검토', priority: 2, done: false, tags: ['a', 'b'] }]],
		});
		const cellOf = (property) => {
			const rowA = linkedRowOf(mounted, 'Child A');
			return rowA ? rowA.findAll('bases-plus-cell').find((el) => el.getAttr('data-property') === property) || null : null;
		};

		check('글 칸에 그 노트의 값이 보인다', !!cellOf('note.status') && textOf(cellOf('note.status')) === '검토', cellOf('note.status') ? textOf(cellOf('note.status')) : 'null');
		check('숫자 칸도 보인다', !!cellOf('note.priority') && textOf(cellOf('note.priority')) === '2');
		check('목록 칸은 표처럼 알약이다', !!cellOf('note.tags') && pillTexts(cellOf('note.tags')).join('|') === 'a|b', cellOf('note.tags') ? pillTexts(cellOf('note.tags')).join('|') : 'null');
		check('수식 칸은 빈 칸이고 고칠 수 없다', !!cellOf('formula.calc') && textOf(cellOf('formula.calc')) === '' && !cellOf('formula.calc').hasClass('is-editable'));
		const firstChild = (el) => (el && el.children[0]) || null;
		check('이름 칸은 링크로 칠해지는 상자다(markdown-rendered)', !!firstChild(cellOf('file.name')) && firstChild(cellOf('file.name')).hasClass('markdown-rendered'));
		check('다른 칸에는 그 표식이 없다', !!firstChild(cellOf('note.status')) && !firstChild(cellOf('note.status')).hasClass('markdown-rendered'));

		// 글 — 표와 같은 편집기, 그 연관 노트에 쓴다.
		if (cellOf('note.status')) cellOf('note.status').dispatch('click', { target: plainTarget });
		const textInput = cellOf('note.status') ? cellOf('note.status').find('bases-plus-cell-input') : null;
		check('글 칸을 누르면 편집기가 뜬다', !!textInput && textInput.value === '검토', textInput ? textInput.value : 'null');
		if (textInput) {
			textInput.value = '완료';
			textInput.dispatch('keydown', { key: 'Enter' });
		}
		await wait();
		check('Enter 면 그 연관 노트에 쓴다', fmOf(mounted, 'Child A').status === '완료', JSON.stringify(fmOf(mounted, 'Child A')));
		check('부모 노트는 건드리지 않는다', mounted.frontmatter['notes/Note A.md'] === undefined, JSON.stringify(mounted.frontmatter['notes/Note A.md']));

		// 숫자 — 숫자로 쓴다.
		if (cellOf('note.priority')) cellOf('note.priority').dispatch('click', { target: plainTarget });
		const numberInput = cellOf('note.priority') ? cellOf('note.priority').find('bases-plus-cell-input') : null;
		check('숫자 칸은 숫자 입력이다', !!numberInput && numberInput.attrs.type === 'number');
		if (numberInput) {
			numberInput.value = '5';
			numberInput.dispatch('keydown', { key: 'Enter' });
		}
		await wait();
		check('숫자로 쓴다', fmOf(mounted, 'Child A').priority === 5, JSON.stringify(fmOf(mounted, 'Child A')));

		// 체크박스 — 누르면 그 자리에서 뒤집는다.
		if (cellOf('note.done')) cellOf('note.done').dispatch('click', { target: plainTarget });
		await wait();
		check('체크박스 칸을 누르면 뒤집어 쓴다', fmOf(mounted, 'Child A').done === true, JSON.stringify(fmOf(mounted, 'Child A')));

		// 목록 — 알약 입력칸에 치고 Enter.
		const chipInput = cellOf('note.tags') ? cellOf('note.tags').find('bases-plus-chip-input') : null;
		if (chipInput) {
			chipInput.focus();
			chipInput.value = 'c';
			chipInput.dispatch('keydown', { key: 'Enter' });
			chipInput.blur();
		}
		await wait();
		check('목록 칸에 더하면 목록으로 쓴다', JSON.stringify(fmOf(mounted, 'Child A').tags) === '["a","b","c"]', JSON.stringify(fmOf(mounted, 'Child A').tags));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 객체 값은 표처럼 고칠 수 없다 — 글자로 다루면 고치는 순간 객체가 글자로 덮인다.
		const props = ['file.name', 'note.meta'];
		const mounted = await mountLinkedEdit({
			mount: { properties: props },
			seed: [['notes/Child A.md', { meta: { a: 1 } }]],
		});
		const metaRow = linkedRowOf(mounted, 'Child A');
		const metaCell = metaRow && metaRow.findAll('bases-plus-cell').find((el) => el.getAttr('data-property') === 'note.meta');
		check('객체 값 칸은 고칠 수 없는 칸이다', !!metaCell && !metaCell.hasClass('is-editable') && metaCell.getAttr('data-value-type') === 'object', metaCell ? String(metaCell.getAttr('data-value-type')) : 'null');
		if (metaCell) metaCell.dispatch('click', { target: plainTarget });
		check('눌러도 편집기가 안 뜬다', !!metaCell && metaCell.find('bases-plus-cell-input') === null);
		mounted.view.unload();
	}

	resetStubs();
	{
		/*
		 * 대소문자만 다른 키(`Status` 에 열은 `note.status`) — 그 값을 보이고, 고치면 **있던 키에** 쓴다(새 `status` 를 만들지 않는다).
		 * 코어도 대소문자를 가리지 않고 찾는다(app.js `vr`). 이 줄이 빠져도 검사가 다 통과하던 공백을 잠근다(교차 검토 지적 6).
		 */
		const mounted = await mountLinkedEdit({
			mount: { properties: ['file.name', 'note.status'] },
			seed: [['notes/Child A.md', { Status: '검토' }]],
		});
		const rowA = linkedRowOf(mounted, 'Child A');
		const cell = rowA ? rowA.findAll('bases-plus-cell').find((el) => el.getAttr('data-property') === 'note.status') : null;
		check('대소문자만 다른 키의 값이 보인다', !!cell && textOf(cell) === '검토', cell ? textOf(cell) : 'null');
		if (cell) cell.dispatch('click', { target: plainTarget });
		const input = cell ? cell.find('bases-plus-cell-input') : null;
		if (input) {
			input.value = '완료';
			input.dispatch('keydown', { key: 'Enter' });
		}
		await wait();
		check('고치면 있던 키에 쓴다(새 키를 안 만든다)', fmOf(mounted, 'Child A').Status === '완료' && !('status' in fmOf(mounted, 'Child A')), JSON.stringify(fmOf(mounted, 'Child A')));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 링크 값은 저장 원문(`[[노트|별칭]]`)으로 고친다 — 실물 `LinkValue.toString` 이 원문을 낸다(app.js 오프셋 1979198).
		const mounted = await mountLinkedEdit({
			mount: { properties: ['file.name', 'note.관련'] },
			seed: [['notes/Child A.md', { 관련: '[[Note B|비]]' }]],
		});
		const rowA = linkedRowOf(mounted, 'Child A');
		const cell = rowA ? rowA.findAll('bases-plus-cell').find((el) => el.getAttr('data-property') === 'note.관련') : null;
		check('링크 칸은 링크 값으로 선다', !!cell && cell.getAttr('data-value-type') === 'link', cell ? String(cell.getAttr('data-value-type')) : 'null');
		if (cell) cell.dispatch('click', { target: plainTarget });
		const input = cell ? cell.find('bases-plus-cell-input') : null;
		check('편집기에는 저장 원문이 든다(별칭까지)', !!input && input.value === '[[Note B|비]]', input ? input.value : 'null');
		if (input) input.dispatch('keydown', { key: 'Escape' });
		mounted.view.unload();
	}

	resetStubs();
	{
		/*
		 * 접두 없는 속성 id(`시작`, `status`) — 실물 코어는 노트 속성으로 읽는다(app.js 오프셋 2093303 `parsePropertyId`).
		 * 1.2 전 예전 글자 칸에 그렇게 적은 base(시험 볼트의 Demo1)가 있다. 연관 막대도 같은 값을 잇는다.
		 */
		const mounted = await mountLinkedEdit({
			stored: { barLabel: ['start', 'status', 'file.name'] },
			seed: [['notes/Child A.md', { start: '2026-08-11', end: '2026-08-13', status: '검토' }]],
		});
		const label = linkedRowOf(mounted, 'Child A') ? linkedRowOf(mounted, 'Child A').find('bases-plus-tl-bar-label') : null;
		check('접두 없는 줄도 노트 속성으로 읽어 잇는다', !!label && label.text === '2026-08-11 · 검토 · Child A', label ? label.text : 'null');
		mounted.view.unload();
	}

	console.log('\n[275] 연관 막대 — 막대 글자·색·진행중이 보통 막대와 같다 (시트 192행 "색상이 반영되지 않는다 … 제목이라던지")');
	resetStubs();
	{
		const mounted = await mountLinkedEdit({ seed: [['notes/Child A.md', { start: '2026-08-11', end: '2026-08-13', status: '검토' }]] });
		const labelOf = (name) => {
			const row = linkedRowOf(mounted, name);
			const el = row ? row.find('bases-plus-tl-bar-label') : null;
			return el ? el.text : null;
		};

		check('막대 글자 기본은 파일 이름이다', labelOf('Child A') === 'Child A', String(labelOf('Child A')));
		mounted.config.set('barLabel', ['note.status']);
		mounted.view.onDataUpdated();
		check('Bar label 을 정하면 그 속성 값이다', labelOf('Child A') === '검토', String(labelOf('Child A')));
		check('값이 없으면 파일 이름으로 떨어진다(보통 막대와 같은 규칙)', labelOf('Child B') === 'Child B', String(labelOf('Child B')));
		// 파일 속성은 코어와 같은 값이다 — `file.name` 은 짧은 이름(확장자 없이), `file.fullname` 이 확장자까지다.
		mounted.config.set('barLabel', ['file.name']);
		mounted.view.onDataUpdated();
		check('file.name 은 확장자 없는 이름이다(코어 getShortName 과 같다)', labelOf('Child A') === 'Child A', String(labelOf('Child A')));
		mounted.config.set('barLabel', ['file.fullname', 'file.ext']);
		mounted.view.onDataUpdated();
		check('file.fullname 은 확장자까지, file.ext 는 확장자다', labelOf('Child A') === 'Child A.md · md', String(labelOf('Child A')));
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountLinkedEdit({ stored: { defaultColor: 3 } });
		const barA = linkedRowOf(mounted, 'Child A').find('bases-plus-tl-bar');
		const pointB = linkedRowOf(mounted, 'Child B').find('bases-plus-tl-point');
		check('기본 색을 고르면 연관 막대도 그 색이다', barA.hasClass('is-tinted') && barA.style['--bases-plus-tl-color'] === 'var(--bases-plus-series-3)', String(barA.style['--bases-plus-tl-color']));
		check('연관 점도 그 색이다', pointB.hasClass('is-tinted') && pointB.style['--bases-plus-tl-color'] === 'var(--bases-plus-series-3)', String(pointB.style['--bases-plus-tl-color']));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 값별 색 — 연관 노트의 값도 보통 행과 같은 매핑을 본다.
		const mounted = await mountLinkedEdit({
			stored: { colorBy: 'note.status', barColors: { 검토: 5 } },
			seed: [['notes/Child A.md', { start: '2026-08-11', end: '2026-08-13', status: '검토' }]],
		});
		const barA = linkedRowOf(mounted, 'Child A').find('bases-plus-tl-bar');
		check('값에 정한 색이 연관 막대에도 걸린다', barA.style['--bases-plus-tl-color'] === 'var(--bases-plus-series-5)', String(barA.style['--bases-plus-tl-color']));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 진행중 — 종료가 비었고 상태가 진행중이면 오늘까지 늘린다(달력과 같은 규칙 함수).
		const mounted = await mountLinkedEdit({
			stored: { inProgressProperty: 'note.status', inProgressValue: '진행중' },
			seed: [['notes/Child B.md', { start: '2026-08-12', status: '진행중' }]],
		});
		const rowB = linkedRowOf(mounted, 'Child B');
		const barB = rowB ? rowB.find('bases-plus-tl-bar') : null;
		check('진행중 연관 노트는 오늘까지 늘린 막대다', !!barB && !isHidden(barB) && barB.hasClass('is-open-ended'));
		mounted.view.unload();
	}

	console.log('\n[276] 연관 행에 백링크 — 이 노트를 가리키는 노트도 편다 (1.2 요구 37)');
	/** `linkVault` 는 링크 대상만 파일로 심는다 — 백링크는 **가리키는 쪽**이 파일이어야 뜬다(실물은 둘 다 볼트의 파일이다). */
	/** 링크 해석 알림 — 뷰는 알림을 모아(`RESOLVED_DELAY` 200ms) 한 번 본다. 실물처럼 쏘고 그만큼 기다린다. */
	const resolvedSettled = async (mounted) => {
		mounted.app.metadataCache.trigger('resolved');
		await new Promise((resolve) => setTimeout(resolve, 250));
	};
	const linkVaultBoth = (mounted, graph) => {
		linkVault(mounted, graph);
		Object.keys(graph).forEach((from) => {
			if (!mounted.app.vault.files[from]) mounted.app.vault.files[from] = new TFile(from);
		});
	};
	resetStubs();
	{
		const { view, registration, config } = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const options = flatOptions(registration.options(config));
		const option = options.find((one) => one.key === 'showBacklinks');
		check('백링크 토글이 있다', !!option && option.type === 'toggle', JSON.stringify(option));
		check('기본은 꺼짐이다', !!option && option.default !== true);
		check('아웃링크 토글 바로 뒤에 선다', options.findIndex((one) => one.key === 'showBacklinks') === options.findIndex((one) => one.key === 'showOutlinks') + 1);
		view.unload();
	}

	resetStubs();
	{
		// 백링크만 켰다 — 나가는 링크(Child A)는 안 뜨고 가리키는 노트(Source)만 뜬다.
		const mounted = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')], { showBacklinks: true });
		linkVaultBoth(mounted, { 'notes/Note A.md': ['notes/Child A.md'], 'notes/Source.md': ['notes/Note A.md'] });
		// 실물처럼 링크를 심은 뒤 해석 끝 알림을 보낸다 — 첫 그리기에서 만든 (빈) 역인덱스가 그때 버려진다.
		await resolvedSettled(mounted);
		check('백링크가 있으면 화살표가 선다', !!tlLinkToggle(mounted.containerEl) && !tlLinkToggle(mounted.containerEl).hasClass('is-empty'));
		if (tlLinkToggle(mounted.containerEl)) tlLinkToggle(mounted.containerEl).dispatch('click');
		check('펴면 가리키는 노트만 뜬다', tlLinkNames(mounted.containerEl).join('|') === 'Source', tlLinkNames(mounted.containerEl).join('|'));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 둘 다 켰다 — 서로 가리키는 노트(Both)는 한 번만, 자기 자신은 빼고, 이름순이다.
		const mounted = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')], { showOutlinks: true, showBacklinks: true });
		linkVaultBoth(mounted, {
			'notes/Note A.md': ['notes/Both.md', 'notes/Out.md', 'notes/Note A.md'],
			'notes/Both.md': ['notes/Note A.md'],
			'notes/Back.md': ['notes/Note A.md'],
		});
		await resolvedSettled(mounted);
		if (tlLinkToggle(mounted.containerEl)) tlLinkToggle(mounted.containerEl).dispatch('click');
		check('두 방향을 합쳐 한 번씩만 이름순으로 선다', tlLinkNames(mounted.containerEl).join('|') === 'Back|Both|Out', tlLinkNames(mounted.containerEl).join('|'));
		mounted.view.unload();
	}

	resetStubs();
	{
		/*
		 * 역인덱스는 **처음 쓸 때 한 번 만들고 `resolved` 때만 버린다**(J2). 링크 표만 바뀌고 `resolved` 가 안 오면 옛 목록이고,
		 * 오면 다시 그려 새 목록이다 — 컨트롤러의 갱신은 해석 전이라 그때 읽은 표가 한 박자 늦다.
		 */
		const mounted = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')], { showBacklinks: true });
		linkVaultBoth(mounted, { 'notes/Source.md': ['notes/Note A.md'] });
		await resolvedSettled(mounted);
		if (tlLinkToggle(mounted.containerEl)) tlLinkToggle(mounted.containerEl).dispatch('click');
		linkVaultBoth(mounted, { 'notes/Later.md': ['notes/Note A.md'] });
		mounted.view.onDataUpdated();
		check('resolved 전에는 다시 훑지 않는다(역인덱스 유지)', tlLinkNames(mounted.containerEl).join('|') === 'Source', tlLinkNames(mounted.containerEl).join('|'));
		await resolvedSettled(mounted);
		check('resolved 가 오면 새 백링크가 뜬다', tlLinkNames(mounted.containerEl).join('|') === 'Later|Source', tlLinkNames(mounted.containerEl).join('|'));
		mounted.view.unload();
	}

	resetStubs();
	{
		/*
		 * 알림은 파일이 바뀔 때마다 온다(d.ts) — 모아서 한 번 보고, 연관 목록이 그대로면 다시 그리지 않는다(교차 검토 지적 4).
		 */
		const mounted = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')], { showBacklinks: true });
		linkVaultBoth(mounted, { 'notes/Source.md': ['notes/Note A.md'] });
		await resolvedSettled(mounted);
		let renders = 0;
		const original = mounted.view.onDataUpdated.bind(mounted.view);
		mounted.view.onDataUpdated = () => { renders++; return original(); };

		for (let i = 0; i < 5; i++) mounted.app.metadataCache.trigger('resolved');
		await new Promise((resolve) => setTimeout(resolve, 250));
		check('링크가 그대로면 알림이 와도 다시 그리지 않는다', renders === 0, String(renders));

		linkVaultBoth(mounted, { 'notes/Later.md': ['notes/Note A.md'] });
		for (let i = 0; i < 5; i++) mounted.app.metadataCache.trigger('resolved');
		await new Promise((resolve) => setTimeout(resolve, 250));
		check('바뀌었으면 몰려온 알림을 묶어 한 번만 다시 그린다', renders === 1, String(renders));
		if (tlLinkToggle(mounted.containerEl)) tlLinkToggle(mounted.containerEl).dispatch('click');
		check('그 한 번에 새 백링크가 선다', tlLinkNames(mounted.containerEl).join('|') === 'Later|Source', tlLinkNames(mounted.containerEl).join('|'));
		mounted.view.unload();
	}
}

// ── 칸반 열 기억과 그룹 기준, 목록 키의 null 항목 ─────────────────────────
async function kanbanRegroupTests() {
	console.log('\n[280] 칸반 — 그룹 기준을 바꾸면 옛 기준의 열이 남지 않는다 (같은 기준의 빈 열 기억은 지킨다)');
	resetStubs();
	{
		/*
		 * 열 기억(seenColumns)과 열 키(groupKeys)는 세션 동안 남는다 — 카드를 다 옮긴 열로 되돌릴 길을 두려는 것이다.
		 * 그런데 그룹 기준을 status 에서 priority 로 바꾸면 옛 기준의 열("진행중"·"완료")이 새 열 옆에 그대로 섰고,
		 * 그 열에 놓으면 옛 기준의 키로 심었다(실측 — 열이 ["높음","낮음","진행중","완료"]).
		 */
		const a = kbEntry('A', '진행중');
		const b = kbEntry('B', '완료');
		const mounted = await mountKanban([a, b], [kbGroup('진행중', [a]), kbGroup('완료', [b])]);
		check('(처음에는 status 의 두 열이다)', kbColumns(mounted.containerEl).map(kbColumnName).join('|') === '진행중|완료');

		// 툴바에서 그룹 기준을 priority 로 바꿨다 — 같은 뷰가 새 데이터를 받는다.
		mounted.config.groupBy = { property: 'note.priority', direction: 'ASC' };
		mounted.view.data = new BasesQueryResult([a, b], mounted.properties, [kbGroup('높음', [a]), kbGroup('낮음', [b])]);
		mounted.view.onDataUpdated();
		const names = kbColumns(mounted.containerEl).map(kbColumnName);
		check('기준을 바꾸면 새 기준의 열만 선다', names.join('|') === '높음|낮음', names.join('|'));

		// 같은 기준 안에서는 기억을 지킨다 — 높음의 카드를 다 옮겨도 높음 열이 남는다.
		mounted.view.data = new BasesQueryResult([a, b], mounted.properties, [kbGroup('낮음', [a, b])]);
		mounted.view.onDataUpdated();
		const after = kbColumns(mounted.containerEl).map(kbColumnName);
		check('같은 기준에서 카드를 다 옮긴 열은 남는다', after.indexOf('높음') !== -1 && after.indexOf('진행중') === -1, after.join('|'));

		// 방향만 바꾼 것은 같은 기준이다.
		mounted.config.groupBy = { property: 'note.priority', direction: 'DESC' };
		mounted.view.onDataUpdated();
		check('방향만 바꾸면 기억을 지킨다', kbColumns(mounted.containerEl).map(kbColumnName).indexOf('높음') !== -1);
		mounted.view.unload();
	}

	resetStubs();
	{
		// 옛 기준의 키로 심지 않는다 — 기준을 바꾼 뒤 열 + 로 만든 노트는 새 기준의 값만 갖는다.
		const a = kbEntry('A', '진행중');
		const mounted = await mountKanban([a], [kbGroup('진행중', [a])]);
		mounted.config.groupBy = { property: 'note.priority', direction: 'ASC' };
		mounted.view.data = new BasesQueryResult([a], mounted.properties, [kbGroup('높음', [a])]);
		mounted.view.onDataUpdated();
		check('기준을 바꾼 뒤에는 옛 열의 + 가 없다', kbColumns(mounted.containerEl).length === 1, String(kbColumns(mounted.containerEl).length));
		kbColumns(mounted.containerEl)[0].find('bases-plus-group-add').dispatch('click');
		await wait();
		const seeded = BasesView.created[0] ? BasesView.created[0].frontmatter : null;
		check('새 기준의 값으로 심는다', !!seeded && seeded.priority === '높음' && seeded.status === undefined, JSON.stringify(seeded));
		mounted.view.unload();
	}
}

async function nullItemSeedTests() {
	console.log('\n[281] 목록 키에 빈(null) 항목이 있어도 "null" 을 심지 않는다');
	/*
	 * 프론트매터 목록에 빈 항목이 있으면(`tags: [검토, ]`·YAML null) 코어 목록 값의 그 자리는 NullValue 이고
	 * 글자로는 "null" 이다. 그룹 키에서 항목을 꺼낼 때(`groupValueItems`) 그것을 거르지 않으면 "null" 이라는 값이 저장된다.
	 */
	const withNull = (items) =>
		Object.assign(listValue(items.map((item) => (item === null ? 'null' : item))), {
			get: (index) => (items[index] === null ? nullValue() : { toString: () => items[index] }),
		});

	resetStubs();
	{
		const LABELS = { property: 'note.labels', direction: 'ASC' };
		const groups = [{ items: ['x'], names: ['A'] }, { items: ['a', null, 'c'], names: ['B'] }];
		const mounted = await mountListGroups('table', LABELS, groups, { keyOf: withNull, types: { labels: 'multitext' } });
		await nameDropIntoSecond(mounted, 131);
		check('목록 속성 — null 항목은 빠진다', JSON.stringify(mounted.frontmatter['notes/A.md']?.labels) === '["a","c"]', JSON.stringify(mounted.frontmatter['notes/A.md']));
		mounted.view.unload();
	}

	resetStubs();
	{
		const TAGS = { property: 'note.tags', direction: 'ASC' };
		const groups = [{ items: ['#x'], names: ['A'] }, { items: ['#검토', null], names: ['B'] }];
		const mounted = await mountListGroups('kanban', TAGS, groups, { keyOf: withNull });
		await cardIntoSecond(mounted, 132);
		check('태그 — null 항목은 빠진다(칸반)', JSON.stringify(mounted.frontmatter['notes/A.md']?.tags) === '["검토"]', JSON.stringify(mounted.frontmatter['notes/A.md']));
		mounted.view.unload();
	}
}

// ── 연관 행 축 범위·풀 보존 ──────────────────────────
async function linkedAxisTests() {
	const axisWidth = (mounted) => parseFloat(mounted.containerEl.find('bases-plus-timeline').style['--bases-plus-tl-axis-width']);
	const barBox = (rowEl) => {
		const bar = rowEl ? rowEl.find('bases-plus-tl-bar') : null;
		return bar && !isHidden(bar) ? { left: px(bar, 'left'), right: px(bar, 'left') + px(bar, 'width') } : null;
	};
	const parentRow = (mounted) => mounted.containerEl.findAll('bases-plus-row').find((el) => !el.hasClass('is-linked') && !isHidden(el));
	const farChildren = {
		expand: false,
		graph: { 'notes/Note A.md': ['notes/Early.md', 'notes/Late.md'] },
		seed: [
			['notes/Early.md', { start: '2025-03-03', end: '2025-03-05' }],
			['notes/Late.md', { start: '2027-06-01', end: '2027-06-03' }],
		],
	};

	console.log('\n[283] 연관 막대가 축 안에 선다 — 펼친 연관 행의 날짜를 축 범위에 넣는다');
	resetStubs();
	{
		/*
		 * 부모 2026-08 · 자식 2025-03 이면 축이 쿼리 행 날짜로만 잡혀 자식 막대가 left −16768px 에 섰고, 자식이 2027-06
		 * 이면 축 끝 밖으로 나갔다(검토 실측). 이제 지금 펼쳐져 붙은 연관 행의 날짜도 범위에 든다 — 접힌 부모의 연관
		 * 날짜는 넣지 않는다(접힌 그룹을 뺀 규칙과 같은 "보이는 줄만").
		 */
		const mounted = await mountLinkedEdit(farChildren);
		const folded = axisWidth(mounted);
		tlLinkToggle(mounted.containerEl).dispatch('click');

		const early = barBox(linkedRowOf(mounted, 'Early'));
		const late = barBox(linkedRowOf(mounted, 'Late'));
		const width = axisWidth(mounted);
		check('이른 연관 막대가 축 안에서 시작한다', !!early && early.left >= 0, JSON.stringify(early));
		check('늦은 연관 막대가 축 안에서 끝난다', !!late && late.right <= width, `${JSON.stringify(late)} · 축 ${width}`);
		check('펼치면 축이 그만큼 늘어난다', width > folded, `${folded} → ${width}`);

		tlLinkToggle(mounted.containerEl).dispatch('click');
		check('접으면 축이 쿼리 행 범위로 돌아온다(보이는 줄만)', axisWidth(mounted) === folded, `${folded} vs ${axisWidth(mounted)}`);
		mounted.view.unload();
	}

	resetStubs();
	{
		/*
		 * 원점이 옮겨져도 **보던 날짜는 그 자리**다. 이른 연관 날짜가 들어오면 원점이 1년 넘게 당겨지는데, 스크롤을
		 * 그대로 두면 같은 화면 자리에 엉뚱한 날짜가 와서 화면이 통째로 밀린다. 부모 막대의 화면 자리(left − scrollLeft)로 잰다.
		 */
		const mounted = await mountLinkedEdit(farChildren);
		const scrollEl = mounted.containerEl.find('bases-plus-timeline');
		scrollEl.scrollLeft = 200;
		mounted.view.onDataUpdated();
		const onScreen = () => barBox(parentRow(mounted)).left - scrollEl.scrollLeft;
		const before = onScreen();

		tlLinkToggle(mounted.containerEl).dispatch('click');
		check('펼쳐 원점이 당겨져도 부모 막대가 화면 같은 자리다', onScreen() === before, `${before} → ${onScreen()} (scrollLeft ${scrollEl.scrollLeft})`);
		tlLinkToggle(mounted.containerEl).dispatch('click');
		check('접어 원점이 돌아가도 같은 자리다', onScreen() === before && scrollEl.scrollLeft === 200, `${before} → ${onScreen()} (scrollLeft ${scrollEl.scrollLeft})`);
		mounted.view.unload();
	}

	console.log('\n[284] 연관 행 풀 — 접고 펴도 같은 요소이고 리스너가 늘지 않는다');
	resetStubs();
	{
		/*
		 * 연관 행은 막대 트랙의 끌기 리스너를 뷰 수명으로 건다(registerDomEvent). 접을 때 풀에서 지우고 펼 때 새로
		 * 만들면 그때마다 리스너가 쌓인다 — 그래서 떼어 내기만 한다. 지우는 쪽으로 되돌리면 여기서 걸린다.
		 */
		const mounted = await mountLinkedEdit();
		const first = linkedRowOf(mounted, 'Child A');
		const registered = mounted.view._domEvents.length;

		for (let i = 0; i < 3; i++) {
			tlLinkToggle(mounted.containerEl).dispatch('click');
			tlLinkToggle(mounted.containerEl).dispatch('click');
		}
		check('접고 펴도 같은 연관 행 요소다', !!first && linkedRowOf(mounted, 'Child A') === first);
		check('뷰에 건 리스너 수가 늘지 않는다', mounted.view._domEvents.length === registered, `${registered} → ${mounted.view._domEvents.length}`);
		mounted.view.unload();
	}

	console.log('\n[285] 연관 트랙의 세로 자리 — 스크롤 라벨 창에 같은 기준으로 든다');
	resetStubs();
	{
		/*
		 * 라벨 갱신은 세로로 보이는 줄만 돈다(`track.top` 기준). 연관 트랙의 top 을 안 재면 0 에 머물러, 아래로 스크롤하면
		 * 화면 안의 연관 줄을 밖으로 셈한다. 지금은 연관 라벨이 비어 있어 눈에 안 띄지만 라벨이 들어오는 날의 회귀선이다.
		 */
		const mounted = await mountLinkedEdit();
		const scrollEl = mounted.containerEl.find('bases-plus-timeline');
		const rowA = linkedRowOf(mounted, 'Child A');
		rowA.offsetTop = 500;
		mounted.view.onDataUpdated();
		const label = rowA.find('bases-plus-tl-bar-label');
		label.style.left = '';
		scrollEl.scrollLeft = 0;
		scrollEl.scrollTop = 450;
		scrollEl.clientHeight = 200;
		scrollEl.clientWidth = 1200;
		scrollEl.dispatch('scroll');
		check('화면 안(450~650)의 연관 줄은 라벨 자리를 다시 잡는다', /^\d+px$/.test(String(label.style.left)), String(label.style.left));
		mounted.view.unload();
	}
}

// ── 1.1 제출 검사(scorecard) 경고 — 설정 검색·CSS 지원 ─────────────────────────────
async function scorecardTests() {
	console.log('\n[286] 제출 검사 — 부분 지원으로 잡히는 CSS 를 쓰지 않는다');
	{
		/*
		 * 옵시디언 제출 검사가 `display: contents` 를 "Obsidian 1.11.4 에서 부분 지원" 으로 경고했다 — caniuse 가
		 * 크로미움 전 판을 partial(접근성 트리 결함)로 적어 판이 올라가도 사라지지 않는다. 속성 줄은 subgrid 로 바꿨다.
		 * 주석은 빼고 선언만 본다.
		 */
		const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'styles.css'), 'utf8');
		const declarations = css.replace(/\/\*[\s\S]*?\*\//g, '');
		check('display: contents 선언이 없다', !/display\s*:\s*contents/.test(declarations));
		check('속성 줄은 바깥 그리드의 열을 물려받는 subgrid 다', /\.bases-plus-cal-item-prop\s*\{[^}]*grid-template-columns:\s*subgrid/.test(declarations));
	}
}

// ── 연관 행 이름이 옵션의 열기 방식대로 열린다 ──────────────────────────
/**
 * 마스터: "연관파일을 열때 옵션에서 선택된 방식(모달)으로 열리지 않음". 연관 행 이름은 코어 링크
 * (`LinkValue.renderTo`)라 클릭을 코어가 받아 현재 탭에 열었다. 쿼리 행 이름 칸과 **같은 규칙**
 * (`openFromNameLink` — 캡처 단계에서 받아 뷰의 열기 방식으로)을 쓰게 했다.
 */
const linkedNameLink = (rowEl) => (rowEl ? rowEl.findAll('bases-plus-cell')[0].find('internal-link') : null);
/** 이름 칸에서 클릭을 쏜다 — 우리 리스너가 그 칸에 캡처로 걸려 있다(하네스는 캡처 단계를 따로 흉내 내지 않는다). */
const clickLinkedName = (rowEl, extra) => {
	const cell = rowEl ? rowEl.findAll('bases-plus-cell')[0] : null;
	if (!cell) return null;
	return cell.dispatch('click', Object.assign({ button: 0, target: linkedNameLink(rowEl) }, extra || {}));
};

async function linkedOpenTests() {
	console.log('\n[290] 연관 행 이름 — 쿼리 행 이름과 같은 열기 방식으로 연다');
	resetStubs();
	{
		const mounted = await mountLinkedEdit();
		const rowA = linkedRowOf(mounted, 'Child A');
		check('(전제) 연관 행 이름이 링크다', !!linkedNameLink(rowA));

		const evt = clickLinkedName(rowA);
		await wait();
		check('기본(모달)이면 연관 파일이 모달로 열린다', Modal.instances.length === 1 && Modal.instances[0].isOpen, String(Modal.instances.length));
		check('그 모달이 연관 파일이다', !!Modal.instances[0] && Modal.instances[0].file && Modal.instances[0].file.path === 'notes/Child A.md',
			Modal.instances[0] && Modal.instances[0].file ? Modal.instances[0].file.path : 'null');
		check('코어 링크 동작은 막는다(기본 동작 막음·전파 끊음)', !!evt && evt.defaultPrevented === true && evt.propagationStopped === true);
		if (Modal.instances[0]) Modal.instances[0].close();

		// 대조군 — 같은 뷰의 쿼리 행 이름도 같은 결과다(한 규칙).
		const parent = mounted.containerEl.findAll('bases-plus-row').find((el) => !el.hasClass('is-linked') && !isHidden(el));
		cellEls(parent)[0].dispatch('click', { button: 0, target: linkTarget });
		await wait();
		const last = Modal.instances[Modal.instances.length - 1];
		check('(대조) 쿼리 행 이름도 모달로 열린다', !!last && last.isOpen && !!last.file && last.file.path === 'notes/Note A.md',
			last && last.file ? last.file.path : 'null');
		if (last) last.close();
		mounted.view.unload();
	}

	resetStubs();
	{
		// 옵션이 새 탭이면 새 탭이다 — 열기 방식은 누를 때 읽는다.
		const mounted = await mountLinkedEdit({ stored: { openMode: 'tab' } });
		clickLinkedName(linkedRowOf(mounted, 'Child A'));
		await wait();
		check('옵션이 새 탭이면 새 탭에 연다', mounted.opened.tabs.length === 1 && mounted.opened.tabs[0].file.path === 'notes/Child A.md',
			JSON.stringify(mounted.opened.tabs.map((tab) => tab.file.path)));
		check('그때 모달은 안 뜬다', Modal.instances.length === 0);
		mounted.view.unload();
	}

	resetStubs();
	{
		// 수식어 클릭·링크 밖 클릭은 가로채지 않는다 — 쿼리 행 이름과 같다(Cmd 클릭은 코어가 새 탭으로).
		const mounted = await mountLinkedEdit();
		const rowA = linkedRowOf(mounted, 'Child A');
		const withMeta = clickLinkedName(rowA, { metaKey: true });
		const outside = rowA.findAll('bases-plus-cell')[0].dispatch('click', { button: 0, target: rowA.findAll('bases-plus-cell')[0] });
		await wait();
		check('Cmd 클릭은 코어에 넘긴다', !!withMeta && withMeta.defaultPrevented !== true && Modal.instances.length === 0);
		check('링크 밖 클릭은 가로채지 않는다', outside.defaultPrevented !== true && Modal.instances.length === 0);
		mounted.view.unload();
	}
}

// ── 수식 그룹 + 그룹 대상 속성(폴더) — 같은 이름이 있는 그룹 폴더로의 `+`·끌기, 값이 빈 묶음으로의 끌기 ─────
/**
 * 마스터 확인 때의 보드 모양이다 — 수식 `file.folder.split('/')[-1]` 로 묶고, 그룹 대상 속성을 폴더로 골랐다
 * (그 전에는 폴더 틀 `{group}` 이었다 — 같은 뜻이다). 묶음 둘: 값이 빈 묶음(볼트 최상위의 A) · 두 번째 묶음
 * (기본 달력테스트 — 달력테스트/B). `existing` 은 미리 있는 파일 경로들이다.
 */
async function mountFolderFormula(kind, options) {
	const opts = options || {};
	const FORMULA = { property: 'formula.폴더수식', direction: 'ASC' };
	const a = makeEntry('A', { 'file.file': fileValue('A'), 'formula.폴더수식': textValue('') });
	const second = opts.second || '달력테스트';
	const b = makeEntry('B', { 'file.file': fileValue('B'), 'formula.폴더수식': textValue(second) });
	a.file.path = 'A.md';
	b.file.path = `${second}/B.md`;
	const groups = [
		{ key: textValue(''), hasKey: () => true, entries: [a] },
		{ key: textValue(second), hasKey: () => true, entries: [b] },
	];
	const stored = Object.assign({ groupValueProperty: 'file.folder' }, opts.stored);
	let mounted;

	if (kind === 'kanban') {
		mounted = await mountKanban([a, b], groups, stored, { groupBy: FORMULA, properties: ['file.name'] });
		layoutBoard(mounted.containerEl);
	} else {
		const made = makeApp('visible');
		mounted = Object.assign(await mount(made.app, [a, b], { stored }, null, ['file.name']), made);
		mounted.view.config.groupBy = FORMULA;
		mounted.view.data = { data: [a, b], properties: ['file.name'], groupedData: groups };
		mounted.view.onDataUpdated();
		layoutRowsArea(mounted.containerEl, 30);
	}

	const vault = mounted.app.vault;
	vault.folders = Object.assign(vault.folders || {}, { 달력테스트: new stub.TFolder('달력테스트') });
	vault.files['A.md'] = a.file;
	vault.files['달력테스트/B.md'] = b.file;
	for (const path of opts.existing || []) vault.files[path] = new TFile(path);
	// 코어가 새 노트를 만드는 자리·이름 — 볼트 최상위에 "무제" 가 있고 "무제 1" 이 비어 있다.
	mounted.app.newFilePlan = { folder: '', name: '무제 1' };

	return Object.assign(mounted, { a, b });
}

/** 비동기 사슬(만들기 → create 이벤트 → 폴더 확인 → 옮기기)이 다 돌 때까지. */
const settle = async () => {
	for (let i = 0; i < 5; i++) await wait();
};

/** 표에서 행 하나의 이름을 끌어 그 헤딩에 놓는다(화면 순서: 헤딩 0 · A 30 · 헤딩 60 · B 90). */
async function nameDropOnto(mounted, rowIndex, headingIndex, clientY, pointerId) {
	const linkEl = cellEls(visibleRowEls(mounted.containerEl)[rowIndex])[0].find('internal-link');
	const target = headingEls(mounted.containerEl)[headingIndex];
	const { dataTransfer } = nameDragTo(mounted, linkEl, target, clientY, pointerId);
	target.bubble('drop', { dataTransfer, clientY });
	linkEl.bubble('dragend', {});
	await settle();
}

async function formulaFolderGroupTests() {
	console.log('\n[291] 수식 그룹 + 대상 폴더 — 그룹 폴더에 같은 이름이 있어도 + 로 만든 노트가 그 폴더로 간다');
	/*
	 * 원인(실측): 코어는 새 노트를 볼트 최상위에 "무제 1" 로 만들고(이름은 최상위에서 비어 있는 것을 고른다 —
	 * 1.15.0 app.js 오프셋 1287630 getAvailablePath), 우리가 그것을 그룹 폴더로 옮긴다. 그런데 달력테스트 폴더에는
	 * 이미 "무제 1.md" 가 있었다(시험용 볼트 실물). 같은 이름으로 옮기면 코어 어댑터가 던지고
	 * (오프셋 521994 "Destination file already exists!") 우리는 콘솔에만 남겨, 노트가 최상위에 남았다.
	 * 다른 그룹 폴더(한글폴더·category·daily)는 같은 이름이 없어 옮겨졌다 — 그날 볼트의 생성 시각 기록과 맞는다.
	 */
	for (const kind of ['table', 'kanban']) {
		resetStubs();
		const mounted = await mountFolderFormula(kind, { existing: ['달력테스트/무제 1.md'] });
		const addEl = kind === 'kanban'
			? kbColumns(mounted.containerEl)[1].find('bases-plus-group-add')
			: headingEls(mounted.containerEl)[1].find('bases-plus-group-add');
		addEl.dispatch('click');
		if (kind === 'table') chooseAddKind(0);
		await settle();

		const made = BasesView.created[0] ? BasesView.created[0].file.path : null;
		check(`${kind === 'kanban' ? '칸반 열' : '표 그룹'} + — 같은 이름이 있는 그룹 폴더로 이름을 비켜 옮긴다`, made === '달력테스트/무제 1 1.md', String(made));
		check(`${kind === 'kanban' ? '칸반 열' : '표 그룹'} + — 간 자리를 알린다`, Notice.messages.some((m) => m.indexOf('달력테스트') !== -1), Notice.messages.join(' | '));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 대조 — 캔버스는 처음부터 그 폴더 안에서 빈 이름을 골라 만든다(옮기지 않는다). 같은 이름이 있어도 그 폴더다.
		const mounted = await mountFolderFormula('table', { existing: ['달력테스트/Untitled.canvas'] });
		headingEls(mounted.containerEl)[1].find('bases-plus-group-add').dispatch('click');
		chooseAddKind(1);
		await settle();
		const canvas = Object.keys(mounted.app.vault.files).find((path) => path.endsWith('.canvas') && path !== '달력테스트/Untitled.canvas');
		check('(대조) 캔버스는 그 폴더 안에 빈 이름으로 만든다', canvas === '달력테스트/Untitled 1.canvas', String(canvas));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 끌어 옮기기도 같은 자리를 지난다 — 그룹 폴더에 같은 이름이 있으면 코어 파일 탐색기처럼 이름을 비켜 옮긴다.
		const mounted = await mountFolderFormula('table', { existing: ['달력테스트/A.md'] });
		await nameDropOnto(mounted, 0, 1, 70, 141);
		check('표 이름 끌기 — 같은 이름이 있는 그룹 폴더로 이름을 비켜 옮긴다', mounted.a.file.path === '달력테스트/A 1.md', mounted.a.file.path);
		mounted.view.unload();
	}

	console.log('\n[292] 수식 그룹 + 대상 폴더 — 값이 빈 묶음으로 옮기면 그 묶음의 폴더(볼트 최상위)로 간다');
	resetStubs();
	{
		const mounted = await mountFolderFormula('table');
		await nameDropOnto(mounted, 1, 0, 10, 142);
		check('표 이름 끌기 — 값이 빈 묶음으로 옮기면 볼트 최상위다', mounted.b.file.path === 'B.md', mounted.b.file.path);
		check('표 이름 끌기 — 간 자리를 그 묶음 이름으로 알린다', Notice.messages.some((m) => m.indexOf('None') !== -1), Notice.messages.join(' | '));
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountFolderFormula('table', { stored: { manualOrderEnabled: true } });
		const dragRoot = dragRootOf(mounted.containerEl);
		handleOf(visibleRowEls(mounted.containerEl)[1]).dispatch('pointerdown', { pointerId: 143, button: 0 });
		dragRoot.dispatch('pointermove', { pointerId: 143, clientY: 10 });
		check('표 손잡이 끌기 — 값이 빈 묶음 헤딩이 대상으로 잡힌다', headingEls(mounted.containerEl)[0].hasClass('is-drop-target'));
		dragRoot.dispatch('pointerup', { pointerId: 143 });
		await settle();
		check('표 손잡이 끌기 — 볼트 최상위로 간다', mounted.b.file.path === 'B.md', mounted.b.file.path);
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountFolderFormula('kanban');
		const rootEl = mounted.containerEl.find('bases-plus-view');
		const card = kbCards(kbColumns(mounted.containerEl)[1])[0];
		card.bubble('pointerdown', { pointerId: 144, clientX: 250, clientY: 60 });
		rootEl.dispatch('pointermove', { pointerId: 144, clientX: 10, clientY: 60 });
		rootEl.dispatch('pointerup', { pointerId: 144, clientX: 10, clientY: 60 });
		await settle();
		check('칸반 카드 끌기 — 값이 빈 열로 옮기면 볼트 최상위다', mounted.b.file.path === 'B.md', mounted.b.file.path);
		mounted.view.unload();
	}

	// 막는 경우 — 값을 지워야 들어가는 기준이거나, 넣을 방법이 없을 때.
	const refused = [
		{ name: '대상이 노트 속성인 수식 그룹(값을 지워야 들어간다)', stored: { groupValueProperty: 'note.구분' } },
		{ name: '대상을 비운 수식 그룹(넣을 방법이 없다)', stored: { groupValueProperty: null } },
	];
	for (const one of refused) {
		resetStubs();
		const mounted = await mountFolderFormula('table', { stored: one.stored });
		await nameDropOnto(mounted, 1, 0, 10, 145);
		check(`막는다 — ${one.name}`, mounted.b.file.path === '달력테스트/B.md' && Object.keys(mounted.frontmatter).length === 0,
			`${mounted.b.file.path} · ${JSON.stringify(mounted.frontmatter)}`);
		mounted.view.unload();
	}

	resetStubs();
	{
		// 대상이 폴더면 그 묶음 노트(B)가 사는 폴더다 — 여러 단이면 그 경로 그대로다(하네스 볼트에 없으면 단마다 만든다).
		const mounted = await mountFolderFormula('table', { second: 'Projects/진행' });
		await nameDropOnto(mounted, 0, 1, 70, 146);
		check('대상이 폴더면 그 묶음 노트가 사는 폴더다(여러 단)', mounted.a.file.path === 'Projects/진행/A.md', mounted.a.file.path);
		mounted.view.unload();
	}

	resetStubs();
	{
		// 값이 빈 묶음의 + — 코어가 다른 자리(notes/)에 만들어도 그 묶음의 폴더(최상위)로 옮긴다.
		const mounted = await mountFolderFormula('table');
		mounted.app.vault.folders.notes = new stub.TFolder('notes');
		mounted.app.newFilePlan = { folder: 'notes', name: '무제 1' };
		headingEls(mounted.containerEl)[0].find('bases-plus-group-add').dispatch('click');
		chooseAddKind(0);
		await settle();
		const made = BasesView.created[0] ? BasesView.created[0].file.path : null;
		check('값이 빈 묶음의 + — 볼트 최상위로 옮긴다', made === '무제 1.md', String(made));
		mounted.view.unload();
	}
}

// ── 공통-1 — 그룹 기준이 먼저 · 옵션은 필요할 때만 · 수식 보드의 대상 폴더는 노트가 사는 폴더 ─────
/**
 * 마스터: "그룹으로 지정한 사항이 첫번째, 그룹으로 지정한 사항으로 +와 그룹이동이 안되는 항목일때만
 * 수정가능하도록 해야 한다. 그룹은 태그로, 그룹 대상 속성은 폴더로 지정되니 폴더가 생성 되어 보이는 부분과 다르게 동작하는
 * 문제가 된다" · "graph/category 폴더라면 graph/category 갈 수 있도록 해야 한다".
 *
 * 수식 `file.folder.split('/')[-1]` 로 묶은 시험용 볼트 보드의 묶음 category 는 graph/category 에 6개, 최상위 category/ 에
 * 2개다(실측). 화면 순서는 file.folder 오름차순이라 category/ 쪽이 먼저 나온다 — 그대로 세운다.
 */
const CATEGORY_MEMBERS = [
	'category/123.md',
	'category/tlsr무제 1.md',
	'graph/category/무tt제.md',
	'graph/category/집계- 검증.md',
	'graph/category/집계- 구현.md',
	'graph/category/집계- 기획.md',
	'graph/category/집계- 디자인.md',
	'graph/category/집계- 배포.md',
];

/**
 * 수식으로 묶고 그룹 대상 속성을 폴더로 고른 보드 — 묶음 둘: 값이 빈 묶음(A 하나) · category(`members` 경로들).
 * 경로의 폴더는 모두 볼트에 있는 것으로 세운다. 코어는 새 노트를 볼트 최상위에 "무제 1" 로 만든다.
 */
async function mountCategoryFormula(kind, members, options) {
	const opts = options || {};
	const FORMULA = { property: 'formula.폴더수식', direction: 'ASC' };
	const entryAt = (path, value) => {
		const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '');
		const entry = makeEntry(name, { 'file.file': fileValue(name), 'formula.폴더수식': textValue(value) });
		entry.file.path = path;
		return entry;
	};
	const a = entryAt(opts.emptyPath || 'A.md', '');
	const inCategory = members.map((path) => entryAt(path, 'category'));
	const all = [a].concat(inCategory);
	const groups = [
		{ key: textValue(''), hasKey: () => true, entries: [a] },
		{ key: textValue('category'), hasKey: () => true, entries: inCategory },
	];
	const stored = Object.assign({ groupValueProperty: 'file.folder' }, opts.stored);
	let mounted;

	if (kind === 'kanban') {
		mounted = await mountKanban(all, groups, stored, { groupBy: FORMULA, properties: ['file.name'] });
		layoutBoard(mounted.containerEl);
	} else {
		const made = makeApp('visible');
		mounted = Object.assign(await mount(made.app, all, { stored }, null, ['file.name']), made);
		mounted.view.config.groupBy = FORMULA;
		mounted.view.data = { data: all, properties: ['file.name'], groupedData: groups };
		mounted.view.onDataUpdated();
		layoutRowsArea(mounted.containerEl, 30);
	}

	const vault = mounted.app.vault;
	for (const entry of all) {
		vault.files[entry.file.path] = entry.file;
		const parts = entry.file.path.split('/').slice(0, -1);
		parts.forEach((_, i) => {
			const folder = parts.slice(0, i + 1).join('/');
			if (!vault.folders[folder]) vault.folders[folder] = new stub.TFolder(folder);
		});
	}
	mounted.app.newFilePlan = { folder: '', name: '무제 1' };

	return Object.assign(mounted, { a, inCategory });
}

async function groupByFirstTests() {
	console.log('\n[293] 그룹 기준이 먼저다 — 기준에 쓸 수 있으면 그룹 대상 속성을 읽지 않는다 (공통-1)');
	const TAGS = { property: 'file.tags', direction: 'ASC' };
	const TWO = [{ items: ['검토'], names: ['A'] }, { items: ['검토', '긴급'], names: ['B'] }];
	const want = '["검토","긴급"]';
	const toFolder = { stored: { groupValueProperty: 'file.folder' } };

	resetStubs();
	{
		// 마스터가 본 보드 그대로 — 태그로 묶고 대상을 폴더로 골랐다. 옮기면 태그가 바뀌고 폴더는 그대로여야 한다.
		const mounted = await mountListGroups('table', TAGS, TWO, toFolder);
		await nameDropIntoSecond(mounted, 2931);
		check('태그로 묶은 표 이름 끌기 — 태그를 쓴다', JSON.stringify(mounted.frontmatter['notes/A.md']?.tags) === want, JSON.stringify(mounted.frontmatter['notes/A.md']));
		check('태그로 묶은 표 이름 끌기 — 파일은 옮기지 않는다', mounted.opened.renamed == null, JSON.stringify(mounted.opened.renamed && mounted.opened.renamed.path));
		check('태그로 묶은 표 이름 끌기 — 그룹 값으로 폴더를 만들지 않는다', Object.keys(mounted.app.vault.folders).length === 0, Object.keys(mounted.app.vault.folders).join(' | '));
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountListGroups('table', TAGS, TWO, toFolder);
		mounted.app.newFilePlan = { folder: '' };
		headingEls(mounted.containerEl)[1].find('bases-plus-group-add').dispatch('click');
		chooseAddKind(0);
		await settle();
		const made = BasesView.created[0];
		check('태그로 묶은 표 + — 그 묶음의 태그를 심는다', !!made && JSON.stringify(made.frontmatter.tags) === want, JSON.stringify(made && made.frontmatter));
		check('태그로 묶은 표 + — 파일은 옮기지 않는다', mounted.opened.renamed == null, JSON.stringify(mounted.opened.renamed && mounted.opened.renamed.path));
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountListGroups('kanban', TAGS, TWO, toFolder);
		await cardIntoSecond(mounted, 2932);
		check('태그로 묶은 칸반 카드 끌기 — 태그를 쓰고 옮기지 않는다',
			JSON.stringify(mounted.frontmatter['notes/A.md']?.tags) === want && mounted.opened.renamed == null,
			`${JSON.stringify(mounted.frontmatter['notes/A.md'])} · ${JSON.stringify(mounted.opened.renamed && mounted.opened.renamed.path)}`);
		mounted.view.unload();
	}

	resetStubs();
	{
		// 속성으로 묶은 보드도 같다 — 대상을 폴더로 골라 둬도 그 속성 값을 쓴다.
		const a = kbEntry('A', '진행중');
		const b = kbEntry('B', '완료');
		const mounted = await mountKanban([a, b], [kbGroup('진행중', [a]), kbGroup('완료', [b])], { groupValueProperty: 'file.folder' });
		layoutBoard(mounted.containerEl);
		await cardIntoSecond(mounted, 2933);
		check('속성으로 묶은 칸반 — 그 속성 값을 쓰고 옮기지 않는다',
			mounted.frontmatter['notes/A.md']?.status === '완료' && mounted.opened.renamed == null,
			`${JSON.stringify(mounted.frontmatter['notes/A.md'])} · ${JSON.stringify(mounted.opened.renamed && mounted.opened.renamed.path)}`);
		mounted.view.unload();
	}

	resetStubs();
	{
		// 폴더로 묶은 보드에 노트 속성을 골라 둬도 폴더로만 옮긴다 — 그 속성에 값을 쓰지 않는다.
		const a = kbEntry('A', '진행중');
		const b = kbEntry('B', '진행중');
		b.file.path = '보관/B.md';
		const mounted = await mountKanban([a, b], [kbGroup('notes', [a]), kbGroup('보관', [b])], { groupValueProperty: 'note.구분' }, {
			groupBy: { property: 'file.folder', direction: 'ASC' },
			types: Object.assign({ 구분: 'text' }, KB_TYPES),
		});
		mounted.app.vault.folders.notes = new stub.TFolder('notes');
		mounted.app.vault.folders['보관'] = new stub.TFolder('보관');
		layoutBoard(mounted.containerEl);
		await cardIntoSecond(mounted, 2934);
		check('폴더로 묶은 칸반 — 그 폴더로 옮긴다', a.file.path === '보관/A.md', a.file.path);
		check('폴더로 묶은 칸반 — 골라 둔 노트 속성에 쓰지 않는다', Object.keys(mounted.frontmatter).length === 0, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}

	console.log('\n[294] 그룹 대상 속성은 그룹 기준에 쓸 수 없을 때만 보인다 (shouldHide — 표·칸반·타임라인)');
	resetStubs();
	{
		const { app } = makeApp('visible');
		const table = await mount(app, [makeEntry('Note A')]);
		const kanban = await mountKanban([kbEntry('A', '진행중')], [kbGroup('진행중', [kbEntry('A', '진행중')])]);
		const timeline = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const registrations = { table: table.registration, kanban: kanban.registration, timeline: timeline.registration };
		/*
		 * 코어는 설정 화면을 만들 때 `options(config)` 를 부르고 칸마다 `shouldHide(config)` 를 묻는다(1.15.0 app.js 오프셋
		 * 2224512 → 2224586). 같은 config 로 다시 물으면 지금 기준이 나와야 한다 — 다시 열 때·다른 칸을 바꿀 때 그렇게 묻는다.
		 */
		const hiddenFor = (registration, groupBy) => {
			const config = makeConfig();
			if (groupBy) config.groupBy = { property: groupBy, direction: 'ASC' };
			const option = registration.options(config).find((item) => item.key === 'groupValueProperty');
			return { option, config, hides: !!option && typeof option.shouldHide === 'function' && option.shouldHide(config) === true };
		};
		const rows = [
			{ groupBy: null, hides: true, why: '그룹이 없다' },
			{ groupBy: 'note.status', hides: true, why: '노트 속성 기준' },
			{ groupBy: 'note.tags', hides: true, why: '노트 tags 기준(플러스표 tag)' },
			{ groupBy: 'file.tags', hides: true, why: '파일 태그 기준(플러스표)' },
			{ groupBy: 'file.folder', hides: true, why: '폴더 기준' },
			{ groupBy: 'formula.폴더수식', hides: false, why: '수식 기준' },
			{ groupBy: 'file.name', hides: false, why: '쓸 수 없는 file.* 기준' },
		];
		for (const view of Object.keys(registrations)) {
			for (const row of rows) {
				const got = hiddenFor(registrations[view], row.groupBy);
				check(`${view} — ${row.why}: ${row.hides ? '감춘다' : '보인다'}`, !!got.option && got.hides === row.hides, String(got.hides));
			}

			// 같은 설정 화면에서 기준이 바뀐 뒤 다시 물으면 새 기준으로 답한다.
			const live = hiddenFor(registrations[view], 'formula.폴더수식');
			live.config.groupBy = { property: 'file.tags', direction: 'ASC' };
			// 없으면 실패로 남긴다 — 예외로 터지면 뒤 검사가 전부 안 돈다(바꾸기 전 번들로 돌린 대조에서 잡았다).
			const asks = !!live.option && typeof live.option.shouldHide === 'function';
			check(`${view} — 기준을 태그로 바꾼 뒤 다시 물으면 감춘다`, asks && live.option.shouldHide(live.config) === true);
		}
		table.view.unload();
		kanban.view.unload();
		timeline.view.unload();
	}

	console.log('\n[295] 수식 그룹 + 대상 폴더 — 그 묶음 노트가 가장 많이 사는 폴더로 (마스터 사례 graph/category)');
	resetStubs();
	{
		const mounted = await mountCategoryFormula('table', CATEGORY_MEMBERS);
		await nameDropOnto(mounted, 0, 1, 70, 2951);
		check('표 이름 끌기 — graph/category 로 간다 (6 대 2)', mounted.a.file.path === 'graph/category/A.md', mounted.a.file.path);
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountCategoryFormula('table', CATEGORY_MEMBERS, { stored: { manualOrderEnabled: true } });
		const dragRoot = dragRootOf(mounted.containerEl);
		handleOf(visibleRowEls(mounted.containerEl)[0]).dispatch('pointerdown', { pointerId: 2952, button: 0, clientY: 35 });
		dragRoot.dispatch('pointermove', { pointerId: 2952, clientY: 70 });
		dragRoot.dispatch('pointerup', { pointerId: 2952, clientY: 70 });
		await settle();
		check('표 손잡이 끌기 — graph/category 로 간다', mounted.a.file.path === 'graph/category/A.md', mounted.a.file.path);
		mounted.view.unload();
	}

	for (const kind of ['table', 'kanban']) {
		resetStubs();
		const mounted = await mountCategoryFormula(kind, CATEGORY_MEMBERS);
		const addEl = kind === 'kanban'
			? kbColumns(mounted.containerEl)[1].find('bases-plus-group-add')
			: headingEls(mounted.containerEl)[1].find('bases-plus-group-add');
		addEl.dispatch('click');
		if (kind === 'table') chooseAddKind(0);
		await settle();
		const made = BasesView.created[0] ? BasesView.created[0].file.path : null;
		const label = kind === 'kanban' ? '칸반 열 +' : '표 그룹 +';
		check(`${label} — graph/category 에 만든다`, made === 'graph/category/무제 1.md', String(made));
		check(`${label} — 간 자리를 그 폴더로 알린다`, Notice.messages.some((m) => m.indexOf('graph/category') !== -1), Notice.messages.join(' | '));
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountCategoryFormula('kanban', CATEGORY_MEMBERS);
		await cardIntoSecond(mounted, 2953);
		check('칸반 카드 끌기 — graph/category 로 간다', mounted.a.file.path === 'graph/category/A.md', mounted.a.file.path);
		mounted.view.unload();
	}

	// 동률이면 화면에서 먼저 나오는 노트의 폴더다 — 순서를 뒤집으면 간 자리도 뒤집힌다.
	for (const order of [['x/category/P.md', 'category/Q.md'], ['category/Q.md', 'x/category/P.md']]) {
		resetStubs();
		const mounted = await mountCategoryFormula('table', order);
		await nameDropOnto(mounted, 0, 1, 70, 2954);
		const first = order[0].slice(0, order[0].lastIndexOf('/'));
		check(`동률(1 대 1) — 먼저 나오는 ${first} 로 간다`, mounted.a.file.path === `${first}/A.md`, mounted.a.file.path);
		mounted.view.unload();
	}

	resetStubs();
	{
		// 값이 빈 묶음도 같은 규칙이다 — 그 묶음 노트가 사는 폴더로 간다(수식 보드면 대개 최상위지만 여기서는 misc/).
		const mounted = await mountCategoryFormula('table', CATEGORY_MEMBERS, { emptyPath: 'misc/A.md' });
		await nameDropOnto(mounted, 1, 0, 10, 2955);
		const moved = mounted.inCategory[0];
		check('값이 빈 묶음 — 그 묶음 노트가 사는 폴더로 간다', moved.file.path === 'misc/123.md', moved.file.path);
		mounted.view.unload();
	}

	console.log('\n[296] 노트가 없는 칸반 열 — 기억해 둔 폴더로 넣고, 기억이 없으면 막는다 (그룹 값으로 최상위 폴더를 짓지 않는다)');
	/*
	 * 빈 열은 그룹 값을 최상위 경로로 썼다 — 마지막 카드를 graph/category 에서 다른 열로 뺐다가
	 * 다시 넣으면 graph/category 가 아니라 최상위 category 로 갔다(마스터가 지적한 것의 재발). 칸반은 열마다 마지막으로 본
	 * 노트 폴더를 열 기억과 같은 수명으로 쥐고, 그것도 없는 열은 막는다.
	 */
	const emptyCategory = async () => {
		const mounted = await mountCategoryFormula('kanban', ['graph/category/B.md']);
		const b = mounted.inCategory[0];
		// category 열의 마지막 카드가 다른 데로 갔다 — 열은 기억으로 남고(디자인 B3) 노트는 없다.
		b.file.path = 'B.md';
		mounted.view.data = new BasesQueryResult([mounted.a, b], mounted.properties, [{ key: textValue(''), hasKey: () => true, entries: [mounted.a, b] }]);
		mounted.view.onDataUpdated();
		layoutBoard(mounted.containerEl);
		return Object.assign(mounted, { column: kbColumns(mounted.containerEl)[1] });
	};

	resetStubs();
	{
		const mounted = await emptyCategory();
		const column = mounted.column;
		check('(전제) 빈 category 열이 남는다', !!column && kbCards(column).length === 0 && kbColumnName(column) === 'category', column ? kbColumnName(column) : 'none');
		column.find('bases-plus-group-add').dispatch('click');
		await settle();
		const made = BasesView.created[0] ? BasesView.created[0].file.path : null;
		check('빈 열의 + — 마지막으로 본 폴더 graph/category 에 만든다', made === 'graph/category/무제 1.md', String(made));
		check('빈 열의 + — 최상위에 category 폴더를 짓지 않는다', !mounted.app.vault.folders.category, Object.keys(mounted.app.vault.folders).join(' | '));
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await emptyCategory();
		await cardIntoSecond(mounted, 2961);
		check('빈 열에 카드를 놓으면 graph/category 로 간다', mounted.a.file.path === 'graph/category/A.md', mounted.a.file.path);
		check('놓아도 최상위에 category 폴더를 짓지 않는다', !mounted.app.vault.folders.category, Object.keys(mounted.app.vault.folders).join(' | '));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 기억이 없는 빈 열 — 처음부터 노트가 없는 묶음이다. 넣을 폴더를 모르니 + 는 흐리게, 놓기는 받지 않는다.
		const mounted = await mountCategoryFormula('kanban', []);
		const column = kbColumns(mounted.containerEl)[1];
		const addEl = column.find('bases-plus-group-add');
		check('(전제) 노트 없는 category 열이 선다', kbColumnName(column) === 'category' && kbCards(column).length === 0, kbColumnName(column));
		check('기억 없는 빈 열의 + 는 흐리게 선다', !isHidden(addEl) && addEl.hasClass('is-disabled') && addEl.attrs['aria-disabled'] === 'true', `${isHidden(addEl)} · ${addEl.attrs['aria-disabled']}`);
		check('키보드 차례에서도 빠진다', addEl.attrs.tabindex === '-1', String(addEl.attrs.tabindex));
		check('이유를 툴팁으로 말한다', addEl.tooltip === 'This column has no notes, so its folder is unknown.', String(addEl.tooltip));
		addEl.dispatch('click');
		await settle();
		check('눌러도 만들지 않는다', BasesView.created.length === 0, JSON.stringify(BasesView.created.map((item) => item.file.path)));

		const rootEl = mounted.containerEl.find('bases-plus-view');
		const card = kbCards(kbColumns(mounted.containerEl)[0])[0];
		card.bubble('pointerdown', { pointerId: 2962, clientX: 10, clientY: 60 });
		rootEl.dispatch('pointermove', { pointerId: 2962, clientX: 260, clientY: 60 });
		const targeted = column.hasClass('is-drop-target');
		rootEl.dispatch('pointerup', { pointerId: 2962, clientX: 260, clientY: 60 });
		await settle();
		check('그 열은 놓을 자리로 잡히지 않는다', !targeted);
		check('놓아도 옮기지 않는다', mounted.a.file.path === 'A.md', mounted.a.file.path);
		check('그룹 값으로 폴더를 짓지 않는다', !mounted.app.vault.folders.category, Object.keys(mounted.app.vault.folders).join(' | '));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 대조 — 노트 있는 열의 + 는 그대로 산다(흐림은 그 열만이다).
		const mounted = await mountCategoryFormula('kanban', []);
		const addEl = kbColumns(mounted.containerEl)[0].find('bases-plus-group-add');
		check('(대조) 값이 빈 열의 + 는 산다', !addEl.hasClass('is-disabled') && addEl.tooltip === 'New item', String(addEl.tooltip));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 값이 빈 묶음은 짐작이 아니라 규칙이다 — 노트가 없어도 볼트 최상위로 간다(그대로).
		const mounted = await mountCategoryFormula('kanban', ['graph/category/B.md']);
		mounted.view.data = new BasesQueryResult([mounted.a, mounted.inCategory[0]], mounted.properties, [
			{ key: textValue(''), hasKey: () => true, entries: [] },
			{ key: textValue('category'), hasKey: () => true, entries: [mounted.a, mounted.inCategory[0]] },
		]);
		mounted.view.onDataUpdated();
		mounted.app.vault.folders.notes = new stub.TFolder('notes');
		mounted.app.newFilePlan = { folder: 'notes', name: '무제 1' };
		const addEl = kbColumns(mounted.containerEl)[0].find('bases-plus-group-add');
		check('(전제) 값이 빈 열이 비어 있다', kbCards(kbColumns(mounted.containerEl)[0]).length === 0);
		addEl.dispatch('click');
		await settle();
		const made = BasesView.created[0] ? BasesView.created[0].file.path : null;
		check('값이 빈 빈 열의 + — 볼트 최상위로 간다', made === '무제 1.md', String(made));
		mounted.view.unload();
	}
}

// ── 그룹 넣기(공통-1) — 목록 대상은 더하기 · 이름이 바뀌면 알리기 · 같은 폴더 · 빈 묶음 ─────
/**
 * 수식(`formula.구분`)으로 묶은 표 — 그룹 가(A)·나(B). B 는 `bPath` 에 산다(기본 graph/나). 그룹 대상 속성과 속성 타입을 받는다.
 * 노트 파일은 볼트에 올린다 — 같은 이름 판정(`availablePathIn`)이 볼트를 본다.
 */
async function mountReviewTable(stored, options) {
	const opts = options || {};
	const a = makeEntry('A', { 'file.file': fileValue('A') });
	const b = makeEntry('B', { 'file.file': fileValue('B') });
	b.file.path = opts.bPath || 'graph/나/B.md';
	const made = makeApp('visible', null, opts.types || { 구분: 'text' });
	const mounted = Object.assign(await mount(made.app, [a, b], { stored: Object.assign({}, stored) }, null, ['file.name']), made);
	mounted.view.config.groupBy = { property: 'formula.구분', direction: 'ASC' };
	mounted.view.data = {
		data: [a, b],
		properties: ['file.name'],
		groupedData: [
			{ key: textValue('가'), hasKey: () => true, entries: [a] },
			{ key: textValue('나'), hasKey: () => true, entries: [b] },
		],
	};
	mounted.view.onDataUpdated();
	layoutRowsArea(mounted.containerEl, 30);

	const vault = mounted.app.vault;
	for (const entry of [a, b]) {
		vault.files[entry.file.path] = entry.file;
		const parts = entry.file.path.split('/').slice(0, -1);
		parts.forEach((_, i) => {
			const folder = parts.slice(0, i + 1).join('/');
			if (!vault.folders[folder]) vault.folders[folder] = new stub.TFolder(folder);
		});
	}
	mounted.app.newFilePlan = { folder: 'notes' };

	return Object.assign(mounted, { a, b });
}

/** 수식으로 묶은 칸반 — 열 기획(A)·개발(B). B 는 `bPath` 에 산다(기본 graph/개발). */
async function mountReviewBoard(stored, options) {
	const opts = options || {};
	const a = kbEntry('A', '기획');
	const b = kbEntry('B', '개발');
	b.file.path = opts.bPath || 'graph/개발/B.md';
	const mounted = await mountKanban([a, b], [kbGroup('기획', [a]), kbGroup('개발', [b])], stored, {
		groupBy: { property: 'formula.구분', direction: 'ASC' },
		types: Object.assign({ 구분: 'text' }, opts.types || {}, KB_TYPES),
	});
	for (const folder of ['notes', 'graph', 'graph/개발']) mounted.app.vault.folders[folder] = new stub.TFolder(folder);
	layoutBoard(mounted.containerEl);
	return Object.assign(mounted, { a, b });
}

async function reviewGroupTests() {
	console.log('\n[297] 수식 그룹 + 목록 대상 — 있던 값을 두고 그룹 값이 없을 때만 끝에 더한다 (공통-1)');
	const TAGS_TARGET = { groupValueProperty: 'file.tags' };

	resetStubs();
	{
		// 실측 그대로 — 태그 둘인 노트를 다른 묶음에 놓자 그룹 값 하나만 남았다.
		const mounted = await mountReviewTable(TAGS_TARGET);
		mounted.frontmatter['notes/A.md'] = { tags: ['프로젝트', '중요'] };
		await nameDropOnto(mounted, 0, 1, 70, 2971);
		check('표 이름 끌기 — 있던 태그를 두고 끝에 더한다', JSON.stringify(mounted.frontmatter['notes/A.md'].tags) === '["프로젝트","중요","나"]', JSON.stringify(mounted.frontmatter['notes/A.md']));
		check('표 이름 끌기 — 값을 썼으니 안내한다', Notice.messages.some((m) => m === 'Moved to 나.'), Notice.messages.join(' | '));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 이미 있으면 쓰지 않는다 — `#` 이 붙어 있든 대소문자가 다르든 같은 태그다. 아무것도 안 바뀌면 안내도 없다.
		const mounted = await mountReviewTable(TAGS_TARGET);
		mounted.frontmatter['notes/A.md'] = { tags: ['#나', '중요'] };
		await nameDropOnto(mounted, 0, 1, 70, 2972);
		check('이미 있으면 그대로다 (노트에 적힌 모양 그대로)', JSON.stringify(mounted.frontmatter['notes/A.md'].tags) === '["#나","중요"]', JSON.stringify(mounted.frontmatter['notes/A.md']));
		check('이미 있으면 안내하지 않는다', Notice.messages.length === 0, Notice.messages.join(' | '));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 목록이 아니던 값(글자 하나)은 그 하나를 첫 항목으로 둔다.
		const mounted = await mountReviewTable(TAGS_TARGET);
		mounted.frontmatter['notes/A.md'] = { tags: '프로젝트' };
		await nameDropOnto(mounted, 0, 1, 70, 2973);
		check('글자 하나였던 태그도 남기고 더한다', JSON.stringify(mounted.frontmatter['notes/A.md'].tags) === '["프로젝트","나"]', JSON.stringify(mounted.frontmatter['notes/A.md']));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 목록(multitext) 속성 대상도 같다.
		const mounted = await mountReviewTable({ groupValueProperty: 'note.labels' }, { types: { labels: 'multitext' } });
		mounted.frontmatter['notes/A.md'] = { labels: ['x'] };
		await nameDropOnto(mounted, 0, 1, 70, 2974);
		check('목록 속성 — 있던 항목을 두고 더한다', JSON.stringify(mounted.frontmatter['notes/A.md'].labels) === '["x","나"]', JSON.stringify(mounted.frontmatter['notes/A.md']));
		mounted.view.unload();
	}

	resetStubs();
	{
		// + 로 만든 새 노트 — 코어가 필터에서 유도한 태그를 지우지 않는다(지우면 그 노트가 base 밖으로 빠질 수 있다).
		const mounted = await mountReviewTable(TAGS_TARGET);
		mounted.app.newFilePlan = { folder: 'notes', derived: { tags: ['inbox'] } };
		headingEls(mounted.containerEl)[1].find('bases-plus-group-add').dispatch('click');
		chooseAddKind(0);
		await settle();
		const made = BasesView.created[0];
		check('표 그룹 + — 유도된 태그를 두고 그룹 값을 더한다', !!made && JSON.stringify(made.frontmatter.tags) === '["inbox","나"]', JSON.stringify(made && made.frontmatter));
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountReviewBoard(TAGS_TARGET);
		mounted.frontmatter[mounted.a.file.path] = { tags: ['x'] };
		await cardIntoSecond(mounted, 2975);
		check('칸반 카드 끌기 — 있던 태그를 두고 더한다', JSON.stringify(mounted.frontmatter[mounted.a.file.path].tags) === '["x","개발"]', JSON.stringify(mounted.frontmatter[mounted.a.file.path]));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 대조 — 태그로 묶은 보드는 지금처럼 그 묶음의 목록으로 갈아 끼운다(코어가 목록 통째를 묶음 키로 쓴다).
		const TAGS = { property: 'file.tags', direction: 'ASC' };
		const mounted = await mountListGroups('table', TAGS, [{ items: ['검토'], names: ['A'] }, { items: ['검토', '긴급'], names: ['B'] }]);
		mounted.frontmatter['notes/A.md'] = { tags: ['검토', '옛것'] };
		await nameDropIntoSecond(mounted, 2976);
		check('(대조) 태그로 묶은 보드는 그 묶음의 목록으로 갈아 끼운다', JSON.stringify(mounted.frontmatter['notes/A.md'].tags) === '["검토","긴급"]', JSON.stringify(mounted.frontmatter['notes/A.md']));
		mounted.view.unload();
	}

	console.log('\n[298] 같은 이름이 있는 폴더로 옮겨 이름이 바뀌면 안내에 새 이름을 적는다 (공통-1)');
	resetStubs();
	{
		const mounted = await mountFolderFormula('table', { existing: ['달력테스트/A.md'] });
		await nameDropOnto(mounted, 0, 1, 70, 2981);
		check('(전제) 이름을 비켜 옮겼다', mounted.a.file.path === '달력테스트/A 1.md', mounted.a.file.path);
		check('표 이름 끌기 — 안내에 새 이름이 있다', Notice.messages.some((m) => m === 'Moved to 달력테스트 and renamed to A 1.'), Notice.messages.join(' | '));
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountFolderFormula('kanban', { existing: ['달력테스트/A.md'] });
		await cardIntoSecond(mounted, 2982);
		check('칸반 카드 끌기 — 안내에 새 이름이 있다', mounted.a.file.path === '달력테스트/A 1.md' && Notice.messages.some((m) => m === 'Moved to 달력테스트 and renamed to A 1.'),
			`${mounted.a.file.path} · ${Notice.messages.join(' | ')}`);
		mounted.view.unload();
	}

	resetStubs();
	{
		// 대조 — 이름이 그대로면 예전 안내 그대로다. + 로 만든 새 노트는 이 안내를 쓰지 않는다(지금대로).
		const mounted = await mountFolderFormula('table');
		await nameDropOnto(mounted, 0, 1, 70, 2983);
		check('(대조) 이름이 그대로면 "Moved to" 만이다', Notice.messages.join(' | ') === 'Moved to 달력테스트.', Notice.messages.join(' | '));
		mounted.view.unload();
	}

	console.log('\n[299] 이미 그 폴더에 사는 노트를 놓으면 이름도 안 바뀌고 안내도 없다 (공통-1)');
	resetStubs();
	{
		// 수식이 폴더와 무관한 보드 — A 와 묶음 나의 노트가 같은 notes/ 에 산다.
		const mounted = await mountReviewTable({ groupValueProperty: 'file.folder' }, { bPath: 'notes/B.md' });
		await nameDropOnto(mounted, 0, 1, 70, 2991);
		check('표 이름 끌기 — 같은 폴더면 이름을 바꾸지 않는다', mounted.a.file.path === 'notes/A.md' && mounted.opened.renamed == null,
			`${mounted.a.file.path} · ${JSON.stringify(mounted.opened.renamed && mounted.opened.renamed.path)}`);
		check('표 이름 끌기 — 바뀐 것이 없으면 안내하지 않는다', Notice.messages.length === 0, Notice.messages.join(' | '));
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountReviewBoard({ groupValueProperty: 'file.folder' }, { bPath: 'notes/B.md' });
		await cardIntoSecond(mounted, 2992);
		check('칸반 카드 끌기 — 같은 폴더면 이름도 안내도 그대로다', mounted.a.file.path === 'notes/A.md' && Notice.messages.length === 0,
			`${mounted.a.file.path} · ${Notice.messages.join(' | ')}`);
		mounted.view.unload();
	}

	console.log('\n[300] 값을 써서 넣는 기준(태그·속성)의 값이 빈 묶음으로는 옮기지 않는다 (공통-1)');
	resetStubs();
	{
		const a = makeEntry('A', { 'file.file': fileValue('A') });
		const b = makeEntry('B', { 'file.file': fileValue('B') });
		const { app, frontmatter } = makeApp('visible');
		const mounted = await mount(app, [a, b], null, null, ['file.name']);
		mounted.view.config.groupBy = { property: 'note.status', direction: 'ASC' };
		mounted.view.data = {
			data: [a, b],
			properties: ['file.name'],
			groupedData: [
				{ key: null, hasKey: () => false, entries: [a] },
				{ key: textValue('진행중'), hasKey: () => true, entries: [b] },
			],
		};
		mounted.view.onDataUpdated();
		layoutRowsArea(mounted.containerEl, 30);
		armCoreBasesDrop(mounted.containerEl);

		// B(진행중)의 이름을 값이 빈 묶음 머리에 놓는다 — 화면 순서: 헤딩(없음) 0 · A 30 · 헤딩(진행중) 60 · B 90.
		const linkEl = cellEls(visibleRowEls(mounted.containerEl)[1])[0].find('internal-link');
		const heading = headingEls(mounted.containerEl)[0];
		const { dataTransfer } = nameDragTo(mounted, linkEl, heading, 10, 3001);
		const targeted = heading.hasClass('is-drop-target');
		heading.bubble('drop', { dataTransfer, clientY: 10 });
		linkEl.bubble('dragend', {});
		await settle();
		check('표 — 값이 빈 묶음은 놓을 자리로 잡히지 않는다', !targeted);
		check('표 — 값을 지우지 않는다', Object.keys(frontmatter).length === 0, JSON.stringify(frontmatter));
		check('표 — 안내도 없다', Notice.messages.length === 0, Notice.messages.join(' | '));
		mounted.view.unload();
	}

	resetStubs();
	{
		const a = kbEntry('A', '진행중');
		const b = kbEntry('B', '');
		const mounted = await mountKanban([a, b], [kbGroup('진행중', [a]), { key: null, hasKey: () => false, entries: [b] }], {});
		layoutBoard(mounted.containerEl);
		const rootEl = mounted.containerEl.find('bases-plus-view');
		const card = kbCards(kbColumns(mounted.containerEl)[0])[0];
		card.bubble('pointerdown', { pointerId: 3002, clientX: 10, clientY: 60 });
		rootEl.dispatch('pointermove', { pointerId: 3002, clientX: 260, clientY: 60 });
		const targeted = kbColumns(mounted.containerEl)[1].hasClass('is-drop-target');
		rootEl.dispatch('pointerup', { pointerId: 3002, clientX: 260, clientY: 60 });
		await settle();
		check('칸반 — 값이 빈 열은 놓을 자리로 잡히지 않는다', !targeted);
		check('칸반 — 값을 지우지 않는다', Object.keys(mounted.frontmatter).length === 0, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}
}

// ── 1.2 결함 묶음 ──────────────────────────────────────────────────────────
/**
 * 1.2 요구 14 · 칸반 기준 F 7·8번 — 칸반 제목 앞자리는 **달력과 같은 규칙**이다. 체크박스 타입이면 글리프,
 * 그 밖이면 값 알약. 1.1 칸반은 타입을 보지 않고 늘 글리프를 그려, 글 속성에서 누르면 값이 `true` 로 덮였다.
 */
async function beforeTitleTests() {
	// 고치기 전 번들에는 제목 앞 알약 요소가 아예 없다 — 대조 실행이 던지지 않고 실패로 남게 null 을 견딘다.
	const shown = (el) => !!el && !isHidden(el);
	const gone = (el) => !el || isHidden(el);

	console.log('\n[301] 칸반 — 제목 앞자리는 달력과 같은 규칙이다 (1.2 요구 14 · 칸반 기준 F 7번)');
	resetStubs();
	{
		const a = kbEntry('A', '진행중', null, false);
		const mounted = await mountKanban([a], [kbGroup('진행중', [a])], { checkboxProperty: 'note.status' });
		const card = kbCards(kbColumns(mounted.containerEl)[0])[0];
		const leadEl = card.find('bases-plus-cal-lead-pill');

		check('글 속성이면 제목 앞에 알약이 선다', shown(leadEl) && leadEl.text === '진행중', leadEl && leadEl.text);
		check('그때 글리프는 안 선다', gone(card.find('bases-plus-cal-check-box')));

		// 글리프에 클릭이 닿아도(감춰졌거나 화면을 잘못 그렸어도) 쓰지 않는다 — 1.1 은 여기서 `status: true` 가 됐다.
		mounted.frontmatter[a.file.path] = { status: '진행중' };
		card.find('bases-plus-cal-check-box').dispatch('click');
		await wait();
		check('글 속성은 뒤집지 않는다 (true 로 덮지 않는다)', mounted.frontmatter[a.file.path].status === '진행중', JSON.stringify(mounted.frontmatter));
		delete mounted.frontmatter[a.file.path];

		if (leadEl) {
			check('제목 앞 알약이 제목보다 앞이다', leadEl.parent.children.indexOf(leadEl) < leadEl.parent.children.indexOf(card.find('bases-plus-kb-card-title')));
			check('오른쪽 값 알약과 클래스가 다르다', !leadEl.hasClass('bases-plus-cal-item-pill'));

			// 알약에서 시작한 누름은 카드 끌기가 아니다(D4) — 끊지 않으면 3px 넘는 손떨림이 값을 옮긴다.
			layoutBoard(mounted.containerEl);
			const rootEl = mounted.containerEl.find('bases-plus-view');
			leadEl.bubble('pointerdown', { pointerId: 3101, button: 0, clientX: 10, clientY: 60 });
			rootEl.dispatch('pointermove', { pointerId: 3101, clientX: 260, clientY: 60 });
			rootEl.dispatch('pointerup', { pointerId: 3101, clientX: 260, clientY: 60 });
			await wait();
			check('알약에서 시작한 누름은 끌기가 아니다', mounted.frontmatter[a.file.path] === undefined, JSON.stringify(mounted.frontmatter));

			leadEl.bubble('click', { target: leadEl });
			const menu = valuePicker();
			check('누르면 값 메뉴가 뜬다', !!menu && menu.shown && menu.items.length >= 1);
			check('누름이 열기로 새지 않는다', Modal.instances.length === 0 && mounted.opened.tabs.length === 0);

			// 지금 값을 다시 고르면 쓰지 않는다 — 새 값 칸(맨 위)에 쳐서 고른다(1.2 팀 결정 3).
			if (menu) {
				menu.type('대기');
				menu.items[0].click();
			}
			await wait();
			check('고른 값이 그 속성에 글로 써진다', mounted.frontmatter[a.file.path]?.status === '대기', JSON.stringify(mounted.frontmatter));
		}
		mounted.view.unload();
	}

	resetStubs();
	{
		const a = kbEntry('A', '진행중', null, false);
		const mounted = await mountKanban([a], [kbGroup('진행중', [a])], { checkboxProperty: 'note.완료' });
		const card = kbCards(kbColumns(mounted.containerEl)[0])[0];

		check('체크박스 타입이면 글리프다', shown(card.find('bases-plus-cal-check-box')) && card.find('bases-plus-cal-check-box').text === '☐');
		check('그때 제목 앞 알약은 안 선다', gone(card.find('bases-plus-cal-lead-pill')));

		card.find('bases-plus-cal-check-box').bubble('click');
		await wait();
		check('글리프를 누르면 뒤집힌다 (대조군)', mounted.frontmatter[a.file.path]?.완료 === true, JSON.stringify(mounted.frontmatter));
		check('글리프 누름이 열기로 새지 않는다', Modal.instances.length === 0 && mounted.opened.tabs.length === 0);
		mounted.view.unload();
	}

	resetStubs();
	{
		// 글 속성이 빈 노트 — 알약 자리는 `—` 로 선다(달력과 같다). 체크박스 하위 옵션은 걸리지 않는다.
		const a = kbEntry('A', '진행중');
		const b = makeEntry('B', { 'file.file': fileValue('B') });
		const mounted = await mountKanban([a, b], [kbGroup('진행중', [a, b])], { checkboxProperty: 'note.status' });
		const leadOf = (i) => kbCards(kbColumns(mounted.containerEl)[0])[i].find('bases-plus-cal-lead-pill');

		check('값이 빈 노트에도 알약이 `—` 로 선다', shown(leadOf(1)) && leadOf(1).text === '—', leadOf(1) && leadOf(1).text);

		// 같은 카드가 체크박스 속성으로 바뀌면 알약이 물러난다 — 풀에서 재사용하는 요소라 감춤이 남아야 한다.
		mounted.view.config.set('checkboxProperty', 'note.완료');
		mounted.view.onDataUpdated();
		check('속성을 바꾸면 알약이 물러난다', gone(leadOf(0)) && gone(leadOf(1)));
		check('속성이 없는 노트에는 글리프를 기본으로 안 세운다', gone(kbCards(kbColumns(mounted.containerEl)[0])[1].find('bases-plus-cal-check-box')));
		mounted.view.unload();
	}

	console.log('\n[302] 칸반 — `Checkbox on notes without it` 은 체크박스 속성일 때만 보인다 (칸반 기준 F 8번)');
	resetStubs();
	{
		const mounted = await mountKanban([kbEntry('A', '진행중')], [kbGroup('진행중', [kbEntry('A', '진행중')])]);
		const hiddenFor = (stored) => {
			const options = flatOptions(mounted.registration.options(makeConfig({ stored })));
			return options.find((option) => option.key === 'checkboxWhenMissing').shouldHide();
		};
		const calendar = await mountCalendar([calEntry('Note A', isoOf(dayOfMonth(10)))], {}, { types: KB_TYPES });
		const calendarHiddenFor = (stored) => {
			const options = flatOptions(calendar.registration.options(makeConfig({ stored })));
			return options.find((option) => option.key === 'checkboxWhenMissing').shouldHide();
		};

		check('속성을 안 고르면 감춘다', hiddenFor({}) === true);
		check('글 속성이면 감춘다', hiddenFor({ checkboxProperty: 'note.status' }) === true);
		check('체크박스 속성이면 보인다', hiddenFor({ checkboxProperty: 'note.완료' }) === false);
		/*
		 * 알약 자리 둘(제목 앞자리·값 알약)은 노트 속성만 고르게 한다(1.2 마스터 결정 D21). 타입은 거르지 않는다 —
		 * 글이면 알약, 체크박스면 글리프로 서는 자리라서다. 두 뷰를 같은 후보로 돌려 결과를 맞댄다.
		 */
		const picks = ['note.status', 'note.완료', 'note.due', 'file.folder', 'file.name', 'formula.score'];
		const kanbanOptions = flatOptions(mounted.registration.options(makeConfig()));
		const calendarOptions = flatOptions(calendar.registration.options(makeConfig()));
		const filterOf = (options, key) => (options.find((option) => option.key === key) || {}).filter;
		for (const key of ['checkboxProperty', 'listProperty']) {
			const kanbanFilter = filterOf(kanbanOptions, key);
			const calendarFilter = filterOf(calendarOptions, key);
			const got = picks.map((p) => (kanbanFilter ? kanbanFilter(p) : null));
			check(`칸반 ${key} — 노트 속성만 목록에 낸다 (1.2 D21)`, JSON.stringify(got) === '[true,true,true,false,false,false]', JSON.stringify(got));
			// 어느 쪽 필터가 없는 번들(대조 실행)에서도 던지지 않고 실패로 남게 한다(2차 교차 검토 지적 C).
			check(`칸반 ${key} — 거르는 결과가 달력과 같다`, !!kanbanFilter && !!calendarFilter && picks.every((p) => kanbanFilter(p) === calendarFilter(p)),
				JSON.stringify(picks.map((p) => [p, kanbanFilter ? kanbanFilter(p) : null, calendarFilter ? calendarFilter(p) : null])));
		}
		// 두 뷰를 같은 조건으로 돌려 결과를 맞댄다 — 한쪽만 빠진 단계가 드러난다.
		const cases = [{}, { checkboxProperty: 'note.status' }, { checkboxProperty: 'note.완료' }, { checkboxProperty: 'note.due' }];
		check('감춤 조건이 달력과 같다', cases.every((stored) => hiddenFor(stored) === calendarHiddenFor(stored)),
			cases.map((stored) => `${stored.checkboxProperty || '-'}:${hiddenFor(stored)}/${calendarHiddenFor(stored)}`).join(' '));
		mounted.view.unload();
		calendar.view.unload();
	}

	console.log('\n[303] 체크박스로 등록된 속성 — 그 노트의 값 형태대로 그리고 고친다 (1.2 마스터 결정 D18)');
	/*
	 * 1.2 요구 14 의 가드가 막던 자리를 마스터가 정했다(D18 — "해당 속성 형태로. 목록형태면 그렇게, 텍스트 형태면 그렇게").
	 * 속성이 체크박스로 등록됐어도 그 노트에 글·목록·숫자가 적혀 있으면 **그 형태로 그리고 그 형태로 고친다**. 쓰는 값도
	 * 그 형태다(목록이면 배열, 글이면 글자). 표 칸·카드 속성 줄·칸반 제목 앞자리와 값 알약·달력 제목 앞자리 모두 같다.
	 */
	const D18_TYPES = { status: 'text', 완료: 'checkbox' };
	const formEntry = (name, value, extra) => makeEntry(name, Object.assign({ 'file.file': fileValue(name), 'note.status': textValue('진행중'), 'note.완료': value }, extra || {}));
	// [형태, 값 객체, 원문, 메뉴에서 고를 글자, 고른 뒤 원문]. 메뉴 후보는 같은 base 의 다른 노트(P·Q·R)가 낸다.
	const FORMS = [
		['글', textValue('나중에'), '나중에', '다음 주', '다음 주'],
		['목록', listValue(['a']), ['a'], 'b', ['b']],
		['숫자', numberValue(1), 1, '2', 2],
	];
	const donors = (extra) => [
		formEntry('P', textValue('다음 주'), extra && extra(20)),
		formEntry('Q', listValue(['b']), extra && extra(21)),
		formEntry('R', numberValue(2), extra && extra(22)),
	];
	const sameRaw = (got, want) => JSON.stringify(got) === JSON.stringify(want) && typeof got === typeof want;
	// 알약 글자는 뷰가 값 객체에서 읽는 그대로다(`readEditableValue` — toString).
	const readEditableText = (value) => value.toString();

	for (const [label, value, raw, pick, after] of FORMS) {
		for (const [slotKey, pillCls, slotLabel] of [['checkboxProperty', 'bases-plus-cal-lead-pill', '제목 앞자리'], ['listProperty', 'bases-plus-cal-item-pill', '값 알약']]) {
			resetStubs();
			{
				const m = formEntry('M', value);
				const others = donors();
				const mounted = await mountKanban([m, ...others], [kbGroup('진행중', [m, ...others])], { [slotKey]: 'note.완료' }, { properties: ['file.name'], types: D18_TYPES });
				mounted.frontmatter[m.file.path] = { 완료: raw };
				const card = kbCards(kbColumns(mounted.containerEl)[0])[0];
				const pill = card.find(pillCls);

				check(`칸반 ${slotLabel} · ${label} — 알약으로 선다(글리프 아님)`, shown(pill) && gone(card.find('bases-plus-cal-check-box')) && pill.text === readEditableText(value), pill && pill.text);
				if (pill) pill.bubble('click', { target: pill });
				const menu = valuePicker();
				const item = menu ? menu.items.find((it) => it.title === pick) : null;
				if (item) item.click();
				await wait();
				check(`칸반 ${slotLabel} · ${label} — 고른 값을 ${label} 형태로 쓴다`, !!item && sameRaw(mounted.frontmatter[m.file.path].완료, after), JSON.stringify(mounted.frontmatter[m.file.path]));
				mounted.view.unload();
			}
		}

		resetStubs();
		{
			const at = dayOfMonth(12);
			const m = formEntry('M', value, { 'note.start': dateValue(isoOf(at)) });
			const others = donors((day) => ({ 'note.start': dateValue(isoOf(dayOfMonth(day))) }));
			const mounted = await mountCalendar([m, ...others], { checkboxProperty: 'note.완료' }, { types: Object.assign({}, CAL_TYPES, D18_TYPES) });
			mounted.frontmatter[m.file.path] = { 완료: raw };
			const slot = itemsOn(mounted.containerEl, at)[0];
			const pill = slot ? slot.el.find('bases-plus-cal-lead-pill') : null;

			check(`달력 제목 앞자리 · ${label} — 알약으로 선다(글리프 아님)`, shown(pill) && gone(slot.el.find('bases-plus-cal-check-box')) && pill.text === readEditableText(value), pill && pill.text);
			if (pill) pill.bubble('click', { target: pill, button: 0 });
			const menu = valuePicker();
			const item = menu ? menu.items.find((it) => it.title === pick) : null;
			if (item) item.click();
			await wait();
			check(`달력 제목 앞자리 · ${label} — 고른 값을 ${label} 형태로 쓴다`, !!item && sameRaw(mounted.frontmatter[m.file.path].완료, after), JSON.stringify(mounted.frontmatter[m.file.path]));
			mounted.view.unload();
		}
	}

	resetStubs();
	{
		// 대조 — 값이 참거짓이면 글리프이고 뒤집힌다. 비었으면 등록 타입(체크박스)을 따라 옵션을 켤 때만 선다.
		const m = formEntry('M', boolValue(false));
		const e = makeEntry('E', { 'file.file': fileValue('E'), 'note.status': textValue('진행중') });
		const mounted = await mountKanban([m, e], [kbGroup('진행중', [m, e])], { checkboxProperty: 'note.완료' }, { types: D18_TYPES });
		const cards = () => kbCards(kbColumns(mounted.containerEl)[0]);
		check('칸반 제목 앞자리 · 참거짓 — 글리프다 (대조군)', shown(cards()[0].find('bases-plus-cal-check-box')) && gone(cards()[0].find('bases-plus-cal-lead-pill')));
		check('칸반 제목 앞자리 · 빈 값 — 기본으로 안 선다', gone(cards()[1].find('bases-plus-cal-check-box')) && gone(cards()[1].find('bases-plus-cal-lead-pill')));
		cards()[0].find('bases-plus-cal-check-box').bubble('click');
		await wait();
		check('칸반 제목 앞자리 · 참거짓 — 누르면 뒤집힌다 (대조군)', mounted.frontmatter[m.file.path]?.완료 === true, JSON.stringify(mounted.frontmatter));
		mounted.view.config.set('checkboxWhenMissing', true);
		mounted.view.onDataUpdated();
		check('칸반 제목 앞자리 · 빈 값 — 옵션을 켜면 글리프다', shown(cards()[1].find('bases-plus-cal-check-box')));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 같은 원리의 거꿀 쪽 — 글로 등록된 속성인데 그 노트의 값이 참거짓이면 체크박스 형태다(표 칸은 1.1 부터 그랬다).
		const m = makeEntry('M', { 'file.file': fileValue('M'), 'note.status': boolValue(false) });
		const mounted = await mountKanban([m], [kbGroup('진행중', [m])], { checkboxProperty: 'note.status' }, { types: D18_TYPES });
		const card = kbCards(kbColumns(mounted.containerEl)[0])[0];
		check('칸반 제목 앞자리 · 글 속성에 참거짓 값 — 글리프다', shown(card.find('bases-plus-cal-check-box')) && gone(card.find('bases-plus-cal-lead-pill')));
		mounted.frontmatter[m.file.path] = { status: false };
		card.find('bases-plus-cal-check-box').bubble('click');
		await wait();
		check('칸반 제목 앞자리 · 글 속성에 참거짓 값 — 뒤집힌다', mounted.frontmatter[m.file.path].status === true, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 카드 속성 줄 — 글은 글로 보인다(카드에서 글을 바로 고치는 것은 요구 12 몫이라 아직 고치는 줄이 아니다), 목록은 목록 메뉴다.
		const t = formEntry('T', textValue('나중에'));
		const l = formEntry('L', listValue(['a']));
		const q = formEntry('Q', listValue(['b']));
		const mounted = await mountKanban([t, l, q], [kbGroup('진행중', [t, l, q])], {}, { properties: ['file.name', 'note.완료'], types: D18_TYPES });
		const rowOf = (i) => kbCards(kbColumns(mounted.containerEl)[0])[i].findAll('bases-plus-cal-item-prop').filter((el) => !isHidden(el))[0];

		check('카드 속성 줄 · 글 — 글리프가 아니라 글로 보인다', gone(rowOf(0).find('bases-plus-cal-prop-check')) && rowOf(0).find('bases-plus-cal-prop-value').textContent === '나중에', rowOf(0).find('bases-plus-cal-prop-value').textContent);
		// 1.2 요구 12 — 글 줄도 고치는 줄이다. 체크박스로 뒤집지 않고 **글 입력**이 뜬다(D18 의 형태 판정 그대로).
		mounted.frontmatter[t.file.path] = { 완료: '나중에' };
		rowOf(0).find('bases-plus-cal-prop-value').bubble('click');
		const textEditor = rowOf(0).find('bases-plus-cell-textarea');
		check('카드 속성 줄 · 글 — 누르면 글 입력이 뜨고 체크박스로 뒤집지 않는다', rowOf(0).hasClass('is-editable') && !!textEditor && mounted.frontmatter[t.file.path].완료 === '나중에',
			JSON.stringify([rowOf(0).hasClass('is-editable'), !!textEditor, mounted.frontmatter[t.file.path]]));
		if (textEditor) textEditor.dispatch('keydown', { key: 'Escape' });
		await wait();
		mounted.frontmatter[l.file.path] = { 완료: ['a'] };
		rowOf(1).find('bases-plus-cal-prop-value').bubble('click');
		const menu = valuePicker();
		const item = menu ? menu.items.find((it) => it.title === 'b') : null;
		if (item) item.click();
		await wait();
		check('카드 속성 줄 · 목록 — 목록 메뉴로 고르고 배열로 쓴다', !!item && sameRaw(mounted.frontmatter[l.file.path].완료, ['b']), JSON.stringify(mounted.frontmatter[l.file.path]));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 표 칸 — 글은 글 편집기, 목록은 알약 칸, 숫자는 숫자 입력이다. 참거짓·빈 값은 대조군(뒤집힌다).
		const props = ['file.name', 'note.완료'];
		const rows = [
			['글', textValue('나중에'), '나중에'],
			['글자 true', textValue('true'), 'true'],
			['목록', listValue(['a']), ['a']],
			['숫자', numberValue(1), 1],
			['참거짓', boolValue(false), false],
			['키 없음', nullValue(), undefined],
		];
		const entries = rows.map(([name, value]) => makeEntry(name, { 'file.file': fileValue(name), 'note.완료': value }));
		const { app, frontmatter } = makeApp('visible', null, { 완료: 'checkbox' });
		rows.forEach(([, , raw], i) => { frontmatter[entries[i].file.path] = raw === undefined ? {} : { 완료: raw }; });
		const { view, containerEl } = await mount(app, entries, null, null, props);
		const cellOf = (i) => cellEls(rowEl(containerEl, i))[1];
		const fmOfRow = (i) => frontmatter[entries[i].file.path].완료;

		cellOf(0).dispatch('click', { target: plainTarget });
		const textEditor = cellOf(0).find('bases-plus-cell-input');
		check('표 칸 · 글 — 글 편집기가 뜨고 원문이 들어 있다', !!textEditor && textEditor.tag === 'textarea' && textEditor.value === '나중에', textEditor && `${textEditor.tag} ${textEditor.value}`);
		if (textEditor) {
			textEditor.value = '다음 주';
			textEditor.dispatch('keydown', { key: 'Enter' });
		}
		await wait();
		check('표 칸 · 글 — 친 글을 글로 쓴다', fmOfRow(0) === '다음 주', JSON.stringify(fmOfRow(0)));

		cellOf(1).dispatch('click', { target: plainTarget });
		const trueEditor = cellOf(1).find('bases-plus-cell-input');
		check('표 칸 · 글자 true — 뒤집지 않고 글 편집기다', !!trueEditor && trueEditor.tag === 'textarea' && fmOfRow(1) === 'true', JSON.stringify(fmOfRow(1)));
		if (trueEditor) trueEditor.dispatch('keydown', { key: 'Escape' });
		await wait();

		check('표 칸 · 목록 — 알약 칸이다', !!cellOf(2).find('bases-plus-chips'));

		cellOf(3).dispatch('click', { target: plainTarget });
		const numberEditor = cellOf(3).find('bases-plus-cell-input');
		check('표 칸 · 숫자 — 숫자 입력이다', !!numberEditor && numberEditor.attrs.type === 'number', numberEditor && JSON.stringify(numberEditor.attrs));
		if (numberEditor) {
			numberEditor.value = '3';
			numberEditor.dispatch('keydown', { key: 'Enter' });
		}
		await wait();
		check('표 칸 · 숫자 — 숫자로 쓴다', fmOfRow(3) === 3, JSON.stringify(fmOfRow(3)));

		cellOf(4).dispatch('click', { target: plainTarget });
		cellOf(5).dispatch('click', { target: plainTarget });
		await wait();
		check('표 칸 · 참거짓 — 뒤집힌다 (대조군)', fmOfRow(4) === true, JSON.stringify(fmOfRow(4)));
		check('표 칸 · 키 없음 — 등록 타입대로 뒤집힌다 (대조군)', fmOfRow(5) === true, JSON.stringify(fmOfRow(5)));
		view.unload();
	}

	console.log('\n[303-1] 체크박스 뒤집기의 막기는 그대로다 — 그린 뒤 원문이 바뀐 경우 (1.2 요구 14 · D18)');
	/*
	 * 이제 화면은 값의 형태대로 글리프를 세우므로, 글자가 적힌 노트에서 뒤집기가 불리는 길은 **그린 뒤 원문이 바뀐** 때다
	 * (다른 곳에서 고쳤는데 아직 다시 그리기 전). 막기는 쓰기 직전 원문을 본다 — 표 칸·카드 속성 줄·칸반·달력 앞자리 넷.
	 */
	for (const [label, raw] of [['글', '나중에'], ['숫자', 1], ['목록', ['a']]]) {
		resetStubs();
		{
			const m = formEntry('M', boolValue(false));
			const mounted = await mountKanban([m], [kbGroup('진행중', [m])], { checkboxProperty: 'note.완료' }, { properties: ['file.name', 'note.완료'], types: D18_TYPES });
			const card = kbCards(kbColumns(mounted.containerEl)[0])[0];
			check(`(전제) 칸반 앞자리 ${label} — 그릴 때는 참거짓이라 글리프다`, shown(card.find('bases-plus-cal-check-box')));

			mounted.frontmatter[m.file.path] = { 완료: raw };
			card.find('bases-plus-cal-check-box').bubble('click');
			await wait();
			check(`칸반 앞자리 — 그 뒤 ${label} 로 바뀐 원문을 덮지 않는다`, sameRaw(mounted.frontmatter[m.file.path].완료, raw), JSON.stringify(mounted.frontmatter));

			const row = card.findAll('bases-plus-cal-item-prop').filter((el) => !isHidden(el)).find((el) => el.find('bases-plus-cal-prop-name').text === '완료');
			if (row) row.find('bases-plus-cal-prop-value').bubble('click');
			await wait();
			check(`카드 속성 줄 — 그 뒤 ${label} 로 바뀐 원문을 덮지 않는다`, !!row && sameRaw(mounted.frontmatter[m.file.path].완료, raw), JSON.stringify(mounted.frontmatter));
			mounted.view.unload();
		}

		resetStubs();
		{
			const at = dayOfMonth(12);
			const m = formEntry('M', boolValue(false), { 'note.start': dateValue(isoOf(at)) });
			const mounted = await mountCalendar([m], { checkboxProperty: 'note.완료' }, { types: Object.assign({}, CAL_TYPES, D18_TYPES) });
			const slot = itemsOn(mounted.containerEl, at)[0];
			check(`(전제) 달력 앞자리 ${label} — 그릴 때는 참거짓이라 글리프다`, shown(slot.el.find('bases-plus-cal-check-box')));

			mounted.frontmatter[m.file.path] = { 완료: raw };
			slot.el.find('bases-plus-cal-check-box').bubble('click');
			await wait();
			check(`달력 앞자리 — 그 뒤 ${label} 로 바뀐 원문을 덮지 않는다`, sameRaw(mounted.frontmatter[m.file.path].완료, raw), JSON.stringify(mounted.frontmatter));
			mounted.view.unload();
		}

		resetStubs();
		{
			const m = makeEntry('M', { 'file.file': fileValue('M'), 'note.완료': boolValue(false) });
			const { app, frontmatter } = makeApp('visible', null, { 완료: 'checkbox' });
			const { view, containerEl } = await mount(app, [m], null, null, ['file.name', 'note.완료']);
			frontmatter[m.file.path] = { 완료: raw };
			cellEls(rowEl(containerEl))[1].dispatch('click', { target: plainTarget });
			await wait();
			check(`표 칸 — 그 뒤 ${label} 로 바뀐 원문을 덮지 않는다`, sameRaw(frontmatter[m.file.path].완료, raw), JSON.stringify(frontmatter));
			view.unload();
		}
	}

	console.log('\n[303-2] 숫자·날짜로 등록된 속성에 글이 적힌 칸 — 글로 고친다 (D18 같은 원리)');
	/*
	 * 같은 원리를 숫자·날짜 속성에 넓힌 자리다. 전에는 등록 타입의 숫자·날짜 입력이 떠 글자를 빈칸으로 비웠고, 그대로
	 * 나가면 빈 값 = 속성 삭제로 저장했다(크로미움 149 실측 — 실브라우저 `typed-text-value`). 이제 글 편집기다.
	 */
	resetStubs();
	{
		const props = ['file.name', 'note.count', 'note.due'];
		const m = makeEntry('M', { 'file.file': fileValue('M'), 'note.count': textValue('몇 개'), 'note.due': textValue('next week') });
		const { app, frontmatter } = makeApp('visible', null, { count: 'number', due: 'date' });
		frontmatter[m.file.path] = { count: '몇 개', due: 'next week' };
		const { view, containerEl } = await mount(app, [m], null, null, props);

		for (const [i, name, text] of [[1, 'count', '몇 개'], [2, 'due', 'next week']]) {
			const cell = cellEls(rowEl(containerEl))[i];
			cell.dispatch('click', { target: plainTarget });
			const editor = cell.find('bases-plus-cell-input');
			check(`${name} — 글 편집기가 뜨고 원문이 들어 있다`, !!editor && editor.tag === 'textarea' && editor.value === text, editor && `${editor.tag} ${JSON.stringify(editor.attrs)} ${editor.value}`);
			if (editor) editor.blur();
			await wait();
			check(`${name} — 그대로 나가도 원문이 남는다(지워지지 않는다)`, frontmatter[m.file.path][name] === text, JSON.stringify(frontmatter[m.file.path]));
		}
		view.unload();
	}
}

/**
 * 1.2 요구 11 — 칸에 치는 도중 그 노트가 다른 곳에서 바뀌어 다시 그려도 입력이 닫히지 않고 포커스가 남는다.
 * 1.1 은 갱신마다 행을 전부 다시 붙였고(appendChild), 포커스가 든 행을 옮기는 순간 실물이 blur 를 내 편집기가
 * 치던 값으로 확정되며 닫혔다. 스텁도 이제 옮기기 blur 를 실물대로 낸다 — 1.1 번들로 돌리면 아래가 빨개진다.
 */
async function editSurvivesUpdateTests() {
	const activeIs = (el) => !!el && global.document.activeElement === el && el.focused === true;

	console.log('\n[304] 표 — 치는 도중 다시 그려도 편집기가 산다 (1.2 요구 11)');
	resetStubs();
	{
		const props = ['file.name', 'note.memo', 'note.due'];
		const a = makeEntry('Note A', { 'note.memo': textValue('가'), 'note.due': dateValue('2026-08-10') });
		const b = makeEntry('Note B', { 'note.memo': textValue('나'), 'note.due': dateValue('2026-09-01') });
		const { app, frontmatter } = makeApp('visible', null, { due: 'date' });
		const { view, containerEl } = await mount(app, [a, b], null, null, props);
		const memoCell = () => cellEls(rowEl(containerEl, 1))[1];

		memoCell().dispatch('click', { target: plainTarget });
		const editor = memoCell().find('bases-plus-cell-input');
		check('(전제) 글 칸 편집기가 포커스를 쥐었다', activeIs(editor));
		if (editor) editor.value = '고치는 중';

		// 같은 노트의 새 값 객체가 온다 — 코어가 쿼리를 다시 돌린 것이다.
		const a2 = makeEntry('Note A', { 'note.memo': textValue('가'), 'note.due': dateValue('2026-08-11') });
		view.data = { data: [a2, b], properties: props };
		view.onDataUpdated();
		await wait();
		check('글 칸 — 다시 그려도 편집기가 그대로다', !!editor && memoCell().find('bases-plus-cell-input') === editor && editor.value === '고치는 중');
		check('글 칸 — 포커스가 남는다', activeIs(editor));
		check('글 칸 — 치던 값이 확정되지 않는다', frontmatter['notes/Note B.md'] === undefined, JSON.stringify(frontmatter));
		if (editor) editor.blur();
		view.unload();
	}

	resetStubs();
	{
		const props = ['file.name', 'note.due'];
		const a = makeEntry('Note A', { 'note.due': dateValue('2026-08-10') });
		const { app } = makeApp('visible', null, { due: 'date' });
		const { view, containerEl } = await mount(app, [a], null, null, props);
		const input = cellEls(rowEl(containerEl))[1].find('bases-plus-date-input');

		input.focus();
		view.data = { data: [makeEntry('Note A', { 'note.due': dateValue('2026-08-10') })], properties: props };
		view.onDataUpdated();
		check('날짜 칸 — 다시 그려도 그 입력에 포커스가 남는다', activeIs(input) && cellEls(rowEl(containerEl))[1].find('bases-plus-date-input') === input);
		input.blur();
		view.unload();
	}

	resetStubs();
	{
		/*
		 * 그 노트의 그룹 값이 다른 곳에서 바뀌었다 — 행 요소는 같은 자리(풀 번호)에 그 노트를 그대로 맡지만, 앞에 있던
		 * 그룹 헤딩이 빠지며 사이에 풀에 남은 헤딩이 낀다. 행을 옮겨 제자리를 맞추면 blur 가 난다 — 낀 것을 뒤로 보낸다.
		 */
		const props = ['file.name', 'note.memo'];
		const entryOf = (name, memo, status) => makeEntry(name, { 'note.memo': textValue(memo), 'note.status': textValue(status) });
		const a = entryOf('Note A', '가', '진행중');
		const b = entryOf('Note B', '나', '완료');
		const { app, frontmatter } = makeApp('visible');
		const mounted = await mount(app, [a, b], null, null, props);
		const { view, containerEl } = mounted;
		view.config.groupBy = { property: 'note.status', direction: 'ASC' };
		view.data = {
			data: [a, b],
			properties: props,
			groupedData: [
				{ key: textValue('진행중'), hasKey: () => true, entries: [a] },
				{ key: textValue('완료'), hasKey: () => true, entries: [b] },
			],
		};
		view.onDataUpdated();

		const memoCell = () => cellEls(containerEl.findAll('bases-plus-row')[1])[1];
		memoCell().dispatch('click', { target: plainTarget });
		const editor = memoCell().find('bases-plus-cell-input');
		if (editor) editor.value = '고치는 중';

		const b2 = entryOf('Note B', '나', '진행중');
		view.data = { data: [a, b2], properties: props, groupedData: [{ key: textValue('진행중'), hasKey: () => true, entries: [a, b2] }] };
		view.onDataUpdated();
		await wait();

		const order = containerEl.find('bases-plus-rows').children
			.filter((el) => !isHidden(el) && !el.hasClass('bases-plus-drop-indicator'))
			.map((el) => (el.hasClass('bases-plus-group-heading') ? 'H' : cellText(el, 0)));
		check('그룹이 바뀌어도 — 화면 순서가 맞다', order.join('|') === 'H|Note A|Note B', order.join('|'));
		check('그룹이 바뀌어도 — 편집기가 그대로이고 포커스가 남는다', !!editor && memoCell().find('bases-plus-cell-input') === editor && activeIs(editor));
		check('그룹이 바뀌어도 — 치던 값이 확정되지 않는다', frontmatter['notes/Note B.md'] === undefined, JSON.stringify(frontmatter));
		if (editor) editor.blur();
		view.unload();
	}

	console.log('\n[305] 타임라인 — 치는 도중 다시 그려도 편집기가 산다 (1.2 요구 11)');
	resetStubs();
	{
		const mounted = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12'), tlEntry('Note B', '2026-08-11')]);
		const statusCell = () => cellEls(mounted.containerEl.findAll('bases-plus-row').filter((el) => !isHidden(el))[1])[1];

		statusCell().dispatch('click', { target: plainTarget });
		const editor = statusCell().find('bases-plus-cell-input');
		check('(전제) 쿼리 행 글 칸 편집기가 포커스를 쥐었다', activeIs(editor));
		if (editor) editor.value = '고치는 중';
		mounted.view.onDataUpdated();
		await wait();
		check('쿼리 행 글 칸 — 다시 그려도 편집기와 포커스가 남는다', !!editor && statusCell().find('bases-plus-cell-input') === editor && activeIs(editor));
		check('쿼리 행 글 칸 — 치던 값이 확정되지 않는다', Object.keys(mounted.frontmatter).length === 0, JSON.stringify(mounted.frontmatter));
		if (editor) editor.blur();
		mounted.view.unload();
	}

	resetStubs();
	{
		/*
		 * 타임라인이 "사이에 낀 것을 뒤로 보내기" 에 기대는 자리(교차 검토 지적 3 · 낮음). 위쪽 부모 A 의 연관 행이 다른 곳의
		 * 변경으로 사라지면(A 의 링크가 지워짐) 그 줄은 떼기 전까지 A 와 B 사이에 남는다 — B 를 제자리에 맞추려고 옮기면
		 * B 에서 치던 편집기가 blur 로 확정된다. 낀 줄을 뒤로 보내야 B 가 안 움직인다.
		 */
		const mounted = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12'), tlEntry('Note B', '2026-08-11')], { showOutlinks: true });
		linkVault(mounted, { 'notes/Note A.md': ['notes/Child A.md'] });
		mounted.view.onDataUpdated();
		tlLinkToggle(mounted.containerEl).dispatch('click');
		const rowB = () => mounted.containerEl.findAll('bases-plus-row').filter((el) => !isHidden(el) && !el.hasClass('is-linked'))[1];
		check('(전제) A 의 연관 행이 A 와 B 사이에 펼쳐졌다', tlLinkedRows(mounted.containerEl).length === 1);

		cellEls(rowB())[1].dispatch('click', { target: plainTarget });
		const editor = cellEls(rowB())[1].find('bases-plus-cell-input');
		if (editor) editor.value = '고치는 중';
		mounted.app.metadataCache.resolvedLinks['notes/Note A.md'] = {};
		mounted.view.onDataUpdated();
		await wait();
		check('위쪽 부모의 연관 행이 사라지는 갱신 — B 의 편집기와 포커스가 남는다', !!editor && cellEls(rowB())[1].find('bases-plus-cell-input') === editor && activeIs(editor));
		check('위쪽 부모의 연관 행이 사라지는 갱신 — 치던 값이 확정되지 않는다', Object.keys(mounted.frontmatter).length === 0, JSON.stringify(mounted.frontmatter));
		check('연관 행은 사라졌다', tlLinkedRows(mounted.containerEl).length === 0);
		if (editor) editor.blur();
		mounted.view.unload();
	}

	resetStubs();
	{
		const mounted = await mountLinkedEdit();
		const input = linkedInput(linkedRowOf(mounted, 'Child A'), 'note.start');
		check('(전제) 연관 행 날짜 칸이 입력이다', !!input);
		if (input) {
			input.focus();
			const before = JSON.stringify(mounted.frontmatter);
			mounted.view.onDataUpdated();
			await wait();
			check('연관 행 날짜 칸 — 다시 그려도 그 입력에 포커스가 남는다', activeIs(input) && linkedInput(linkedRowOf(mounted, 'Child A'), 'note.start') === input);
			check('연관 행 날짜 칸 — 다시 그리기가 값을 쓰지 않는다', JSON.stringify(mounted.frontmatter) === before, JSON.stringify(mounted.frontmatter));
			input.blur();
		}
		mounted.view.unload();
	}
}

/**
 * 1.2 요구 24 — 달력 태스크를 눌러도 노트가 안 열린다. 원인 둘(실브라우저로 둘 다 재현):
 *   ① 태스크는 base 결과의 모든 노트에서 모으는데, 누를 때 파일을 찾는 표에는 시작 날짜가 있는 노트만 담았다
 *   ② 갱신마다 주·칩 요소를 다시 붙였다 — 누름과 뗌 사이에 다시 그리면 click 이 아예 오지 않았다(스텁은 click 을
 *      다시 겨누지 않아 여기서는 "다시 그려도 요소를 옮기지 않는다" 는 구조로 지킨다. 진짜 클릭은 실브라우저 `calendar-task-open`)
 * 끈 직후 250ms 클릭 삼키기는 원인이 아니다 — 파일 칩을 실제로 끈 뒤에만 서고(`finishDrag` 의 moved), 태스크는 끌기가 시작되지 않는다.
 */
async function calendarTaskOpenTests() {
	console.log('\n[306] 달력 — 시작 날짜가 없는 노트의 태스크도 눌러서 연다 (1.2 요구 24)');

	/** A 는 시작 날짜가 있고 B 는 없다. 둘 다 기한 태스크 하나씩. */
	async function mountTwo(stored) {
		const a = calEntry('A 노트', isoOf(dayOfMonth(2)));
		const b = makeEntry('B 노트', { 'file.file': fileValue('B 노트'), 'note.status': textValue('진행중') });
		const mounted = await mountCalendar([a, b], Object.assign({ showTasks: 'both', itemsPerDay: '6', openMode: 'tab' }, stored));
		const lines = { [a.file.path]: `- [ ] A 할 일 📅 ${isoOf(dayOfMonth(12))}`, [b.file.path]: `- [ ] B 할 일 📅 ${isoOf(dayOfMonth(13))}` };
		for (const path of Object.keys(lines)) {
			mounted.app.vault.contents[path] = lines[path];
			mounted.app.metadataCache.caches[path] = { listItems: [{ task: ' ', position: { start: { line: 0 } } }] };
		}
		mounted.view.data = new BasesQueryResult([a, b], CAL_PROPS);
		mounted.view.onDataUpdated();
		await new Promise((resolve) => setTimeout(resolve, 260));
		return Object.assign({ a, b }, mounted);
	}
	const taskSlot = (mounted, date) => itemsOn(mounted.containerEl, date).find((slot) => slot.taskEl) || null;

	for (const kinds of ['both', 'tasks']) {
		resetStubs();
		const mounted = await mountTwo({ showTasks: kinds });
		const slotA = taskSlot(mounted, dayOfMonth(12));
		const slotB = taskSlot(mounted, dayOfMonth(13));
		check(`(전제·${kinds}) 두 노트의 태스크가 선다`, !!slotA && !!slotB && taskTextOf(slotB) === 'B 할 일', JSON.stringify([slotA && taskTextOf(slotA), slotB && taskTextOf(slotB)]));
		if (!slotA || !slotB) { mounted.view.unload(); continue; }

		slotA.el.dispatch('click', { button: 0 });
		await wait();
		check(`${kinds} — 시작 날짜가 있는 노트의 태스크를 누르면 연다 (대조군)`, mounted.opened.tabs.length === 1 && mounted.opened.tabs[0].file.path === mounted.a.file.path, JSON.stringify(mounted.opened.tabs.map((tab) => tab.file.path)));

		slotB.el.dispatch('click', { button: 0 });
		await wait();
		check(`${kinds} — 시작 날짜가 없는 노트의 태스크를 누르면 연다`, mounted.opened.tabs.length === 2 && mounted.opened.tabs[1].file.path === mounted.b.file.path, JSON.stringify(mounted.opened.tabs.map((tab) => tab.file.path)));

		slotB.el.dispatch('contextmenu');
		const menu = Menu.instances[Menu.instances.length - 1];
		check(`${kinds} — 그 태스크의 우클릭 메뉴가 뜬다`, !!menu && menu.items.length === 1 && menu.items[0].title === 'Open with Bases Plus');
		// 날짜 없는 노트를 기억해도 파일 칩은 생기지 않는다 — 열 수 있게만 한다.
		check(`${kinds} — 시작 날짜가 없는 노트는 파일 칩으로 서지 않는다`, mounted.containerEl.findAll('bases-plus-cal-item-text').filter((el) => !isHidden(el) && el.text === 'B 노트').length === 0);
		mounted.view.unload();
	}

	console.log('\n[307] 달력 — 같은 데이터로 다시 그려도 주·칩 요소를 옮기지 않는다 (1.2 요구 24)');
	resetStubs();
	{
		const mounted = await mountTwo();
		const gridEl = mounted.containerEl.find('bases-plus-cal-grid');
		let moves = 0;
		const watch = (el) => {
			const original = el.insertBefore.bind(el);
			el.insertBefore = (child, ref) => { if (child.parent) moves++; return original(child, ref); };
		};
		watch(gridEl);
		calWeeks(mounted.containerEl).forEach(watch);

		mounted.view.onDataUpdated();
		check('다시 그려도 붙어 있는 주·칩을 다시 붙이지 않는다', moves === 0, `옮김 ${moves}`);
		const slot = taskSlot(mounted, dayOfMonth(13));
		check('(전제) 다시 그린 뒤에도 태스크가 그대로다', !!slot && taskTextOf(slot) === 'B 할 일');
		mounted.view.unload();
	}
}

/**
 * 1.2 요구 35 — 첫 열 자동 폭이 펼친 연관 행 이름을 재지 않아 긴 이름이 잘렸다. 연관 행은 행 풀 밖이라
 * 재는 자리(`intrinsicWidth`)가 `this.rows` 만 돌았다. 진짜 글자 폭은 실브라우저 `timeline-linked-width` 가 잰다.
 */
async function linkedNameWidthTests() {
	console.log('\n[308] 타임라인 — 펼친 연관 행의 이름도 첫 열 자동 폭이 잰다 (1.2 요구 35)');
	resetStubs();
	{
		const props = ['file.name', 'note.status', 'note.start'];
		const mounted = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')], { showOutlinks: true }, { properties: props });
		linkVault(mounted, { 'notes/Note A.md': ['notes/Child with a longer name.md'] });
		mounted.view.onDataUpdated();

		const parentRow = () => mounted.containerEl.findAll('bases-plus-row').find((el) => !el.hasClass('is-linked') && !isHidden(el));
		const linkedRow = () => tlLinkedRows(mounted.containerEl)[0] || null;
		const firstFlex = () => headerEls(mounted.containerEl)[0].style.flex;
		// 레이아웃이 없는 하네스라 "내용 폭" 을 심는다 — 머리 60 · 쿼리 이름 80 · 연관 이름(들여쓰기 포함) 180.
		const seed = () => {
			headerEls(mounted.containerEl)[0].offsetWidth = 60;
			cellEls(parentRow())[0].offsetWidth = 80;
			if (linkedRow()) cellEls(linkedRow())[0].offsetWidth = 180;
		};

		seed();
		mounted.view.onDataUpdated();
		check('(전제) 접혀 있으면 쿼리 이름 폭이다', firstFlex() === '0 0 80px', firstFlex());

		tlLinkToggle(mounted.containerEl).dispatch('click');
		seed();
		mounted.view.onDataUpdated();
		check('(전제) 연관 행이 펼쳐졌다', !!linkedRow());
		check('펼치면 첫 열이 연관 이름 폭까지 넓어진다', firstFlex() === '0 0 180px', firstFlex());
		check('쿼리 행·연관 행의 첫 칸이 같은 폭이다', !!linkedRow() && cellEls(parentRow())[0].style.flex === '0 0 180px' && cellEls(linkedRow())[0].style.flex === '0 0 180px',
			`${cellEls(parentRow())[0].style.flex} | ${linkedRow() && cellEls(linkedRow())[0].style.flex}`);

		// 접으면 — 그 줄은 이번 갱신에 안 쓰여(재기 뒤에 떼어 낸다) 재는 데서 빠진다.
		tlLinkToggle(mounted.containerEl).dispatch('click');
		check('접으면 쿼리 이름 폭으로 돌아온다', firstFlex() === '0 0 80px', firstFlex());

		/*
		 * 그리기 밖에서 다시 재는 길(교차 검토 지적 1) — 열 경계를 끌지 않고 눌렀다 떼면 굳혔던 폭을 되돌리고 내용 맞춤을
		 * 다시 얹는다(`onResizeEnd` → `applyWidths`). 더블클릭(폭 되돌리기)도 그 두 번 누름 뒤 `commitWidths` 로 다시 잰다.
		 * 그때 "이번 갱신에 세운 연관 행" 목록은 이미 비어 있어 연관 이름이 빠졌다(실브라우저 199 → 72px).
		 */
		tlLinkToggle(mounted.containerEl).dispatch('click');
		seed();
		mounted.view.onDataUpdated();
		check('(전제) 다시 펼쳐 연관 이름 폭이다', firstFlex() === '0 0 180px', firstFlex());
		const resizer = resizerEl(mounted.containerEl, 0);
		resizer.dispatch('pointerdown', { pointerId: 81, button: 0, clientX: 100 });
		resizer.dispatch('pointerup', { pointerId: 81, clientX: 100 });
		check('열 경계를 누르고 떼기만 해도 연관 이름 폭을 지킨다', firstFlex() === '0 0 180px', firstFlex());
		resizer.dispatch('dblclick', { button: 0 });
		check('폭을 되돌린(더블클릭) 뒤에도 연관 이름 폭이다', firstFlex() === '0 0 180px' && mounted.config.stored.columnSize === undefined,
			`${firstFlex()} · columnSize=${JSON.stringify(mounted.config.stored.columnSize)}`);
		// 그리기 밖에서도 접은 줄은 빠진다 — 떼어 낸 줄(attached 거짓)은 재지 않는다.
		tlLinkToggle(mounted.containerEl).dispatch('click');
		resizer.dispatch('pointerdown', { pointerId: 82, button: 0, clientX: 100 });
		resizer.dispatch('pointerup', { pointerId: 82, clientX: 100 });
		check('접은 뒤 누르고 떼면 쿼리 이름 폭이다', firstFlex() === '0 0 80px', firstFlex());

		// 이름 칸을 사용자가 정했으면 그 값이 먼저다 — 잰 값으로 덮지 않는다.
		tlLinkToggle(mounted.containerEl).dispatch('click');
		mounted.config.stored.columnSize = { 'file.name': 120 };
		mounted.view.onDataUpdated();
		check('정한 폭은 그대로다', firstFlex() === '0 0 120px', firstFlex());
		mounted.view.unload();
	}
}

/**
 * 교차 검토 지적 2 — 값 메뉴(제목 앞 알약·오른쪽 알약)가 노트 속성이 아닌 것에도 열려, 이름만 떼어 프론트매터에
 * 그 키를 새로 쓰거나 같은 이름의 노트 속성을 덮었다(1.1 부터). 딸린 것 — 고른 값이 늘 글자로 써졌다(`3` → `"5"`).
 */
async function valueMenuTests() {
	console.log('\n[309] 값 메뉴 — 노트 속성이 아닌 것(file.*·formula.*)에는 아무것도 쓰지 않는다 (교차 검토 지적 2)');
	const nonNote = [
		['file.folder', textValue('notes'), textValue('other'), 'folder'],
		['formula.status', textValue('계산 A'), textValue('계산 B'), 'status'],
	];

	for (const [property, valueA, valueB, bareKey] of nonNote) {
		for (const [slotKey, pillCls, label] of [['checkboxProperty', 'bases-plus-cal-lead-pill', '제목 앞'], ['listProperty', 'bases-plus-cal-item-pill', '오른쪽']]) {
			// 칸반
			resetStubs();
			{
				const a = makeEntry('A', { 'file.file': fileValue('A'), 'note.status': textValue('진행중'), [property]: valueA });
				const b = makeEntry('B', { 'file.file': fileValue('B'), 'note.status': textValue('진행중'), [property]: valueB });
				const mounted = await mountKanban([a, b], [kbGroup('진행중', [a, b])], { [slotKey]: property, openMode: 'tab' }, { properties: ['file.name', property] });
				mounted.frontmatter[a.file.path] = { status: '진행중' };
				const before = JSON.stringify(mounted.frontmatter);
				const pill = kbCards(kbColumns(mounted.containerEl)[0])[0].find(pillCls);
				const menusBefore = Menu.instances.length;

				if (pill) pill.bubble('click', { target: pill });
				await wait();
				check(`칸반 ${label} 알약 ${property} — 값 메뉴를 열지 않는다`, Menu.instances.length === menusBefore && valuePicker() === null, String(Menu.instances.length - menusBefore));
				// 뷰의 메뉴 통로를 바로 불러도(공용 모듈의 막기) 쓰지 않는다.
				mounted.view.openValueMenu(a, property, { type: 'click' });
				(Menu.instances.slice(menusBefore)[0] || { items: [] }).items.forEach((item) => item.click && item.click());
				await wait();
				check(`칸반 ${label} 알약 ${property} — 프론트매터를 건드리지 않는다(${bareKey} 키 없음)`, JSON.stringify(mounted.frontmatter) === before, JSON.stringify(mounted.frontmatter));
				check(`칸반 ${label} 알약 ${property} — 누름은 카드 열기로 간다`, mounted.opened.tabs.length === 1 && mounted.opened.tabs[0].file.path === a.file.path, JSON.stringify(mounted.opened.tabs.map((tab) => tab.file.path)));
				mounted.view.unload();
			}

			// 달력
			resetStubs();
			{
				const at = dayOfMonth(9);
				const a = makeEntry('A', { 'file.file': fileValue('A'), 'note.start': dateValue(isoOf(at)), 'note.status': textValue('진행중'), [property]: valueA });
				const b = makeEntry('B', { 'file.file': fileValue('B'), 'note.start': dateValue(isoOf(dayOfMonth(20))), 'note.status': textValue('진행중'), [property]: valueB });
				const mounted = await mountCalendar([a, b], { [slotKey]: property, openMode: 'tab' }, { properties: ['file.name', property] });
				mounted.frontmatter[a.file.path] = { status: '진행중' };
				const before = JSON.stringify(mounted.frontmatter);
				const slot = itemsOn(mounted.containerEl, at)[0];
				const pill = slot ? slot.el.find(pillCls) : null;
				const menusBefore = Menu.instances.length;

				if (pill) pill.bubble('click', { target: pill, button: 0 });
				await wait();
				check(`달력 ${label} 알약 ${property} — 값 메뉴를 열지 않는다`, Menu.instances.length === menusBefore && valuePicker() === null, String(Menu.instances.length - menusBefore));
				mounted.view.openValueMenu(a, property, { type: 'click' });
				(Menu.instances.slice(menusBefore)[0] || { items: [] }).items.forEach((item) => item.click && item.click());
				await wait();
				check(`달력 ${label} 알약 ${property} — 프론트매터를 건드리지 않는다(${bareKey} 키 없음)`, JSON.stringify(mounted.frontmatter) === before, JSON.stringify(mounted.frontmatter));
				check(`달력 ${label} 알약 ${property} — 누름은 칩 열기로 간다`, mounted.opened.tabs.length === 1 && mounted.opened.tabs[0].file.path === a.file.path, JSON.stringify(mounted.opened.tabs.map((tab) => tab.file.path)));
				mounted.view.unload();
			}
		}
	}

	console.log('\n[310] 값 메뉴 — 고른 값을 그 속성의 타입대로 쓴다 (교차 검토 지적 2 딸린 것)');
	const typed = [
		['숫자', 'note.priority', { priority: 'number' }, numberValue(3), numberValue(5), '5', 5],
		['체크박스', 'note.완료', { 완료: 'checkbox' }, boolValue(false), boolValue(true), 'true', true],
		['목록', 'note.tags', { tags: 'multitext' }, listValue(['a']), listValue(['b']), 'b', ['b']],
		['글', 'note.memo', { memo: 'text' }, textValue('12'), textValue('34'), '34', '34'],
		/*
		 * 목록으로 등록된 속성에 글자 하나(`stage: 진행중`)는 목록 형태다(표-4 · 1.2 마스터 결정 D23). 표 칸은 알약 판정이 먼저
		 * 잡아 이 예외(`resolveEditableKind` 의 `registered !== 'list'`)가 효력을 내는 곳은 값 메뉴와 카드 속성 줄뿐이다 —
		 * 그 줄을 지워도 다른 검사가 다 통과했다(2차 교차 검토 지적 B).
		 */
		['목록 등록 · 글자 하나', 'note.stage', { stage: 'multitext' }, textValue('진행중'), listValue(['완료']), '완료', ['완료']],
	];
	for (const [label, property, types, valueA, valueB, pick, expected] of typed) {
		const name = property.slice(5);
		for (const view of ['칸반', '달력']) {
			resetStubs();
			const a = makeEntry('A', { 'file.file': fileValue('A'), 'note.start': dateValue(isoOf(dayOfMonth(9))), 'note.status': textValue('진행중'), [property]: valueA });
			const b = makeEntry('B', { 'file.file': fileValue('B'), 'note.start': dateValue(isoOf(dayOfMonth(20))), 'note.status': textValue('진행중'), [property]: valueB });
			const mounted = view === '칸반'
				? await mountKanban([a, b], [kbGroup('진행중', [a, b])], { listProperty: property }, { properties: ['file.name'], types: Object.assign({}, KB_TYPES, types) })
				: await mountCalendar([a, b], { listProperty: property }, { properties: ['file.name'], types: Object.assign({}, CAL_TYPES, types) });
			const pill = view === '칸반'
				? kbCards(kbColumns(mounted.containerEl)[0])[0].find('bases-plus-cal-item-pill')
				: (itemsOn(mounted.containerEl, dayOfMonth(9))[0] || { el: { find: () => null } }).el.find('bases-plus-cal-item-pill');
			if (pill) pill.bubble('click', { target: pill, button: 0 });
			const menu = valuePicker();
			const item = menu ? menu.items.find((it) => it.title === pick) : null;
			if (item) item.click();
			await wait();
			const got = (mounted.frontmatter[a.file.path] || {})[name];
			check(`${view} ${label} 속성 — "${pick}" 을 고르면 ${JSON.stringify(expected)} 로 쓴다`, JSON.stringify(got) === JSON.stringify(expected) && typeof got === typeof expected,
				`${JSON.stringify(got)} (${typeof got})`);
			mounted.view.unload();
		}
	}
}

/**
 * 날짜를 끌거나 눌러 쓰는 길은 **노트 속성에만** 쓴다. 달력은 `Start date` 에
 * `file.ctime` 같은 파일 날짜를 일부러 남기고(달력 기준 564행), 타임라인 날짜 옵션은 거르지 않는다. 그 날짜를 끌면
 * `writeValue` 가 접두를 떼고 이름만 써 프론트매터에 `ctime` 키가 새로 생기거나, 수식 이름과 같은 노트 속성을 덮었다.
 * 한 몸짓이 바꾸는 값 중 하나라도 쓸 수 없으면 아무것도 쓰지 않는다 — 통째 이동에서 시작만 쓰면 기간이 바뀐다.
 */
async function nonNoteDateWriteTests() {
	console.log('\n[311] 달력 — 노트 속성이 아닌 시작·종료 날짜는 손잡이를 끌어도 쓰지 않는다');
	resetStubs();
	{
		const at = dayOfMonth(10);
		const entry = makeEntry('A', { 'file.file': fileValue('A'), 'file.ctime': dateValue(isoOf(at)), 'note.status': textValue('진행중') });
		const mounted = await mountCalendar([entry], { startDate: 'file.ctime', endDate: '' });
		layoutCalendar(mounted.containerEl);
		const slot = itemsOn(mounted.containerEl, at)[0];
		const handle = slot ? slot.el.findAll('bases-plus-cal-handle').find((el) => el.hasClass('mod-start')) : null;

		if (handle && !isHidden(handle)) {
			grabAt(mounted.containerEl, handle, at, 1);
			dragTo(mounted.containerEl, dayOfMonth(8), 1);
			dropAt(mounted.containerEl, dayOfMonth(8), 1);
			await wait();
		}
		check('시작이 file.ctime — 프론트매터에 ctime 을 쓰지 않는다', JSON.stringify(mounted.frontmatter) === '{}', JSON.stringify(mounted.frontmatter));
		const after = itemsOn(mounted.containerEl, at)[0];
		check('시작이 file.ctime — 칩은 원래 날짜에 남는다', !!after && itemTextOf(after) === 'A', JSON.stringify(itemsOn(mounted.containerEl, at).map(itemTextOf)));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 시작은 노트 속성, 종료가 수식(이름 end — 같은 이름의 노트 속성이 있다)이다. 끝을 끌면 그 노트의 end 를 덮었다.
		const from = weekSafeFrom();
		const to = dayOfMonth(from.getDate() + 2);
		const entry = makeEntry('A', { 'file.file': fileValue('A'), 'note.start': dateValue(isoOf(from)), 'formula.end': dateValue(isoOf(to)), 'note.status': textValue('진행중') });
		const mounted = await mountCalendar([entry], { startDate: 'note.start', endDate: 'formula.end' });
		mounted.frontmatter[entry.file.path] = { start: isoOf(from), end: '노트의 end' };
		layoutCalendar(mounted.containerEl);
		const slot = itemsOn(mounted.containerEl, from)[0];
		const handle = slot ? slot.el.findAll('bases-plus-cal-handle').find((el) => el.hasClass('mod-end')) : null;

		if (handle && !isHidden(handle)) {
			grabAt(mounted.containerEl, handle, to, 2);
			dragTo(mounted.containerEl, dayOfMonth(to.getDate() + 1), 2);
			dropAt(mounted.containerEl, dayOfMonth(to.getDate() + 1), 2);
			await wait();
		}
		check('종료가 수식 — 같은 이름의 노트 속성(end)을 덮지 않는다', mounted.frontmatter[entry.file.path].end === '노트의 end', JSON.stringify(mounted.frontmatter));

		// 대조 — 시작 손잡이는 노트 속성이라 쓴다. 하루 뒤로 — 표본(weekSafeFrom)은 시작부터 사흘이 한 주 안이라 어느 달에도 같다.
		const startHandle = itemsOn(mounted.containerEl, from)[0].el.findAll('bases-plus-cal-handle').find((el) => el.hasClass('mod-start'));
		const later = dayOfMonth(from.getDate() + 1);
		grabAt(mounted.containerEl, startHandle, from, 3);
		dragTo(mounted.containerEl, later, 3);
		dropAt(mounted.containerEl, later, 3);
		await wait();
		check('(대조) 노트 속성인 시작은 쓴다', mounted.frontmatter[entry.file.path].start === isoOf(later) && mounted.frontmatter[entry.file.path].end === '노트의 end', JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}

	console.log('\n[312] 타임라인 — 노트 속성이 아닌 시작·종료 날짜는 끌어도 눌러도 쓰지 않는다');
	const tlBarOf = (mounted, name) => {
		const row = mounted.containerEl.findAll('bases-plus-row').find((el) => !el.hasClass('is-linked') && !isHidden(el) && cellText(el, 0) === name);
		return row ? row.find('bases-plus-tl-bar') : null;
	};
	resetStubs();
	{
		const entry = makeEntry('A', { 'file.file': fileValue('A'), 'file.ctime': dateValue('2026-08-10'), 'note.end': dateValue('2026-08-12'), 'note.status': textValue('진행중') });
		const mounted = await mountTimeline([entry], { startDate: 'file.ctime', endDate: 'note.end' });
		mounted.frontmatter[entry.file.path] = { end: '2026-08-12' };
		const bar = tlBarOf(mounted, 'A');
		const leftBefore = bar ? px(bar, 'left') : null;
		check('(전제) 시작이 file.ctime 인 막대가 선다', !!bar && !isHidden(bar));

		// 통째 이동 — 시작(파일 날짜)과 종료(노트)를 함께 바꾸는 몸짓이라 하나라도 못 쓰면 아무것도 안 쓴다.
		if (bar) dragBy(bar, 91, 100, UNIT_PX * 2);
		await wait();
		check('통째 이동 — ctime 을 쓰지 않는다', mounted.frontmatter[entry.file.path].ctime === undefined, JSON.stringify(mounted.frontmatter));
		check('통째 이동 — 종료만 옮겨 기간을 바꾸지 않는다', mounted.frontmatter[entry.file.path].end === '2026-08-12', JSON.stringify(mounted.frontmatter));
		const barAfter = tlBarOf(mounted, 'A');
		check('통째 이동 — 막대가 원래 자리로 돌아온다', !!barAfter && px(barAfter, 'left') === leftBefore, `${leftBefore} → ${barAfter && px(barAfter, 'left')}`);

		// 시작 손잡이 — 시작만 바꾸는 몸짓이다.
		const startHandle = barAfter ? barAfter.findAll('bases-plus-tl-bar-handle').find((el) => el.hasClass('mod-start')) : null;
		if (startHandle) dragBy(startHandle, 92, 100, -UNIT_PX);
		await wait();
		check('시작 손잡이 — ctime 을 쓰지 않는다', mounted.frontmatter[entry.file.path].ctime === undefined, JSON.stringify(mounted.frontmatter));

		// 대조 — 끝 손잡이는 노트 속성(end)만 바꾸므로 쓴다. 바뀌지 않은 시작(파일 날짜)은 건드리지 않는다.
		const endHandle = tlBarOf(mounted, 'A').findAll('bases-plus-tl-bar-handle').find((el) => el.hasClass('mod-end'));
		dragBy(endHandle, 93, 300, UNIT_PX);
		await wait();
		check('(대조) 끝 손잡이 — 노트 속성인 종료는 쓴다', mounted.frontmatter[entry.file.path].end === '2026-08-13' && mounted.frontmatter[entry.file.path].ctime === undefined, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 시작이 수식(이름 start — 같은 이름의 노트 속성이 있다). 그 수식이 빈 노트의 빈 트랙을 누르면 노트의 start 를 덮었다.
		const entry = makeEntry('A', { 'file.file': fileValue('A'), 'note.status': textValue('진행중') });
		const mounted = await mountTimeline([entry], { startDate: 'formula.start', endDate: '' });
		mounted.frontmatter[entry.file.path] = { start: '노트의 start' };
		const trackEl = tlTracks(mounted.containerEl)[0];

		trackEl.dispatch('click', { button: 0, clientX: UNIT_PX * 3 });
		await wait();
		check('빈 트랙 클릭 — 시작이 수식이면 같은 이름의 노트 속성(start)을 덮지 않는다', mounted.frontmatter[entry.file.path].start === '노트의 start', JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}

	resetStubs();
	{
		// 연관 행 — 쿼리 밖 파일이라도 같은 쓰기 길이다. 시작이 file.ctime 이면 연관 막대를 끌어도 쓰지 않는다.
		const mounted = await mountLinkedEdit({ stored: { startDate: 'file.ctime', endDate: 'note.end' }, expand: false });
		const before = JSON.stringify(mounted.frontmatter);
		tlLinkToggle(mounted.containerEl).dispatch('click');
		const rowC = linkedRowOf(mounted, 'Child C');
		const trackC = rowC ? rowC.find('bases-plus-tl-track') : null;
		if (trackC) trackC.dispatch('click', { button: 0, clientX: UNIT_PX * 3 });
		await wait();
		check('연관 행 빈 트랙 — 시작이 file.ctime 이면 쓰지 않는다', JSON.stringify(mounted.frontmatter) === before, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}
}

/**
 * 1.2 마스터 결정 D24(물을 것 7 ⓐ) — 쓸 수 없는 값을 바꾸는 몸짓은 처음부터 막는다. 쓸 수 없는 손잡이는 세우지 않고,
 * 통째 이동을 못 하는 막대는 누르면 열리기만 하며, 빈 트랙 누르기도 받지 않는다. 종료가 노트 속성이면 끝 손잡이는 남는다.
 * 쓰기 쪽 막기([311]·[312])는 그대로 최후 방어다.
 */
async function lockedDateGestureTests() {
	const handleShown = (el, cls, mod) => {
		const handle = el ? el.findAll(cls).find((h) => h.hasClass(mod)) : null;
		return !!handle && !isHidden(handle);
	};

	console.log('\n[313] 달력 — 쓸 수 없는 시작·종료에는 손잡이를 세우지 않는다 (1.2 D24)');
	for (const [label, stored, values, expectStart, expectEnd] of [
		['시작 file.ctime · 종료 노트', { startDate: 'file.ctime', endDate: 'note.end' }, (from, to) => ({ 'file.ctime': dateValue(isoOf(from)), 'note.end': dateValue(isoOf(to)) }), false, true],
		['시작 노트 · 종료 수식', { startDate: 'note.start', endDate: 'formula.end' }, (from, to) => ({ 'note.start': dateValue(isoOf(from)), 'formula.end': dateValue(isoOf(to)) }), true, false],
		['시작 노트 · 종료 노트 (대조)', { startDate: 'note.start', endDate: 'note.end' }, (from, to) => ({ 'note.start': dateValue(isoOf(from)), 'note.end': dateValue(isoOf(to)) }), true, true],
	]) {
		resetStubs();
		const from = weekSafeFrom();
		const to = dayOfMonth(from.getDate() + 2);
		const entry = makeEntry('A', Object.assign({ 'file.file': fileValue('A'), 'note.status': textValue('진행중') }, values(from, to)));
		const mounted = await mountCalendar([entry], stored);
		const slot = itemsOn(mounted.containerEl, from)[0];
		const el = slot ? slot.el : null;
		check(`${label} — 시작 손잡이 ${expectStart ? '선다' : '없다'}`, handleShown(el, 'bases-plus-cal-handle', 'mod-start') === expectStart);
		check(`${label} — 끝 손잡이 ${expectEnd ? '선다' : '없다'}`, handleShown(el, 'bases-plus-cal-handle', 'mod-end') === expectEnd);
		mounted.view.unload();
	}

	console.log('\n[314] 타임라인 — 쓸 수 없는 몸짓은 처음부터 막는다 (1.2 D24)');
	const rowOf = (mounted, name) => mounted.containerEl.findAll('bases-plus-row').find((el) => !el.hasClass('is-linked') && !isHidden(el) && cellText(el, 0) === name);
	for (const [label, stored, values, expect] of [
		// expect: [시작 손잡이, 끝 손잡이, 옮길 수 있음]
		['시작 file.ctime · 종료 노트(기간)', { startDate: 'file.ctime', endDate: 'note.end' }, { 'file.ctime': dateValue('2026-08-10'), 'note.end': dateValue('2026-08-12') }, [false, true, false]],
		['시작 노트 · 종료 수식(기간)', { startDate: 'note.start', endDate: 'formula.end' }, { 'note.start': dateValue('2026-08-10'), 'formula.end': dateValue('2026-08-12') }, [true, false, false]],
		['시작 노트 · 종료 수식(점 — 종료 값 없음)', { startDate: 'note.start', endDate: 'formula.end' }, { 'note.start': dateValue('2026-08-10') }, [true, false, true]],
		['시작 노트 · 종료 안 정함', { startDate: 'note.start', endDate: '' }, { 'note.start': dateValue('2026-08-10') }, [false, false, true]],
		['시작 노트 · 종료 노트 (대조)', { startDate: 'note.start', endDate: 'note.end' }, { 'note.start': dateValue('2026-08-10'), 'note.end': dateValue('2026-08-12') }, [true, true, true]],
	]) {
		resetStubs();
		const entry = makeEntry('A', Object.assign({ 'file.file': fileValue('A'), 'note.status': textValue('진행중') }, values));
		const mounted = await mountTimeline([entry], stored);
		const row = rowOf(mounted, 'A');
		const point = !!row && !isHidden(row.find('bases-plus-tl-point'));
		const shape = point ? row.find('bases-plus-tl-point') : row && row.find('bases-plus-tl-bar');
		const handleCls = point ? 'bases-plus-tl-point-handle' : 'bases-plus-tl-bar-handle';
		const [expectStart, expectEnd, expectMove] = expect;

		check(`${label} — 시작 손잡이 ${expectStart ? '선다' : '없다'}`, handleShown(shape, handleCls, 'mod-start') === expectStart);
		check(`${label} — 끝 손잡이 ${expectEnd ? '선다' : '없다'}`, handleShown(shape, handleCls, 'mod-end') === expectEnd);
		check(`${label} — ${expectMove ? '옮길 수 있다' : '옮길 수 없다는 표식(커서)'}`, !!shape && shape.hasClass('is-locked') === !expectMove);

		if (!expectMove && shape) {
			// 끌어도 따라가지 않고 쓰지 않는다. 움직이지 않고 떼면 열린다.
			const leftBefore = px(shape, 'left');
			shape.dispatch('pointerdown', { pointerId: 95, clientX: 100 });
			shape.dispatch('pointermove', { pointerId: 95, clientX: 100 + UNIT_PX * 2 });
			const during = px(shape, 'left');
			shape.dispatch('pointerup', { pointerId: 95, clientX: 100 + UNIT_PX * 2 });
			await wait();
			check(`${label} — 끌어도 따라가지 않고 아무것도 안 쓴다`, during === leftBefore && Object.keys(mounted.frontmatter).length === 0 && Modal.instances.length === 0,
				`left ${leftBefore} → ${during} · ${JSON.stringify(mounted.frontmatter)} · 모달 ${Modal.instances.length}`);
			shape.dispatch('pointerdown', { pointerId: 96, clientX: 100 });
			shape.dispatch('pointerup', { pointerId: 96, clientX: 100 });
			await wait();
			check(`${label} — 누르면 열린다`, Modal.instances.length === 1);
		}
		mounted.view.unload();
	}

	resetStubs();
	{
		// 빈 트랙 — 시작이 노트 속성이 아니면 누르기를 받지 않는다(가로채지도 않는다).
		const entry = makeEntry('A', { 'file.file': fileValue('A'), 'note.status': textValue('진행중') });
		const mounted = await mountTimeline([entry], { startDate: 'formula.start', endDate: '' });
		const evt = tlTracks(mounted.containerEl)[0].dispatch('click', { button: 0, clientX: UNIT_PX * 3 });
		await wait();
		check('빈 트랙 — 시작이 수식이면 누르기를 받지 않는다', !evt.defaultPrevented && Object.keys(mounted.frontmatter).length === 0, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}
}

/**
 * 2차 교차 검토 지적 A(1.1 부터) — 진행중 규칙으로 오늘까지 늘린 막대는 **종료 값이 없다**(1.1 달력-6 "늘린 것은 실제 값이
 * 아니다"). 그런데 늘린 끝이 몸짓에서 실제 종료로 읽혀, 통째로 옮기거나 시작 손잡이를 끌면 사용자가 정한 적 없는 종료가
 * 써졌다. 종료가 수식이면 D24 판정이 그 막대를 잠갔다(시작만 옮기면 되는 막대인데). 타임라인 기준 C3 "통째로 옮겼을 때는
 * 종료를 만들지 않는다" · 403행 "종료 값이 있는 막대에서만".
 */
async function extendedBarGestureTests() {
	console.log('\n[316] 타임라인 — 오늘까지 늘린 막대는 종료가 없는 것으로 다룬다 (2차 교차 검토 지적 A)');
	// 오늘 기준 열흘 전 시작 — 실행 날짜가 바뀌어도 "오늘 전에 시작해 아직 진행중" 이라는 뜻이 같다.
	const now = new Date();
	const past = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 10);
	const shifted = (days) => new Date(past.getFullYear(), past.getMonth(), past.getDate() + days);
	const rowOf = (mounted) => mounted.containerEl.findAll('bases-plus-row').find((el) => !el.hasClass('is-linked') && !isHidden(el) && cellText(el, 0) === 'A');

	const mountExtended = async (endDate) => {
		const entry = makeEntry('A', { 'file.file': fileValue('A'), 'note.start': dateValue(isoOf(past)), 'note.status': textValue('진행중') });
		const mounted = await mountTimeline([entry], { startDate: 'note.start', endDate, inProgressProperty: 'note.status', inProgressValue: '진행중' });
		mounted.frontmatter[entry.file.path] = { start: isoOf(past), status: '진행중' };
		return Object.assign(mounted, { entry, bar: () => (rowOf(mounted) ? rowOf(mounted).find('bases-plus-tl-bar') : null) });
	};

	for (const [label, endDate] of [['종료 노트 속성', 'note.end'], ['종료 수식', 'formula.end']]) {
		resetStubs();
		{
			const mounted = await mountExtended(endDate);
			const bar = mounted.bar();
			check(`(전제) ${label} — 오늘까지 늘린 막대다`, !!bar && bar.hasClass('is-open-ended'));
			check(`${label} — 늘린 막대는 잠그지 않는다(시작만 옮기면 된다)`, !!bar && !bar.hasClass('is-locked'));

			if (bar) dragBy(bar, 97, 100, UNIT_PX * 2);
			await wait();
			const moved = mounted.frontmatter[mounted.entry.file.path];
			check(`${label} — 통째로 옮기면 시작만 옮기고 종료를 만들지 않는다`, moved.start === isoOf(shifted(2)) && moved.end === undefined, JSON.stringify(moved));
			mounted.view.unload();
		}

		resetStubs();
		{
			const mounted = await mountExtended(endDate);
			const startHandle = mounted.bar() ? mounted.bar().findAll('bases-plus-tl-bar-handle').find((el) => el.hasClass('mod-start')) : null;
			check(`(전제) ${label} — 늘린 막대에도 시작 손잡이는 선다`, !!startHandle && !isHidden(startHandle));
			if (startHandle) dragBy(startHandle, 98, 100, -UNIT_PX);
			await wait();
			const handled = mounted.frontmatter[mounted.entry.file.path];
			check(`${label} — 시작 손잡이를 끌면 시작만 쓰고 종료를 만들지 않는다`, handled.start === isoOf(shifted(-1)) && handled.end === undefined, JSON.stringify(handled));
			mounted.view.unload();
		}
	}
}

/**
 * 2차 교차 검토 지적 C — 쓰기 쪽 최후 방어 셋은 화면 막기(D24) 뒤라 화면 조작으로는 닿지 않는다. 그 방어선이 지워져도
 * 알 수 있게 뷰 메서드를 바로 부른다. 화면 막기가 미래에 새는 경우를 대비해 남겨 둔 줄들이다.
 */
async function writeGuardDirectTests() {
	console.log('\n[317] 쓰기 쪽 최후 방어 — 화면 막기 뒤를 바로 부른다 (2차 교차 검토 지적 C)');
	resetStubs();
	{
		// 타임라인 writeDates — 시작이 파일 날짜인 막대의 통째 이동을 바로 부른다. 막기가 없으면 종료만 옮겨 써진다.
		const entry = makeEntry('A', { 'file.file': fileValue('A'), 'file.ctime': dateValue('2026-08-10'), 'note.end': dateValue('2026-08-12'), 'note.status': textValue('진행중') });
		const mounted = await mountTimeline([entry], { startDate: 'file.ctime', endDate: 'note.end' });
		const track = mounted.view.tracks.find((item) => item.file && item.file.path === entry.file.path);
		check('(전제) 그 막대의 트랙이 있다', !!track && !!track.start && !!track.end);
		if (track) {
			const day = 86400000;
			await mounted.view.writeDates(track, new Date(track.start.getTime() + 2 * day), new Date(track.end.getTime() + 2 * day), true, { start: track.start, end: track.end });
		}
		check('타임라인 writeDates — 쓸 수 없는 시작을 바꾸는 이동은 아무것도 쓰지 않는다(종료만 옮기지 않는다)', Object.keys(mounted.frontmatter).length === 0, JSON.stringify(mounted.frontmatter));
		mounted.view.unload();
	}

	resetStubs();
	{
		const at = dayOfMonth(10);
		const entry = makeEntry('A', { 'file.file': fileValue('A'), 'file.ctime': dateValue(isoOf(at)), 'note.status': textValue('진행중') });
		const mounted = await mountCalendar([entry], { startDate: 'file.ctime', endDate: '' });
		layoutCalendar(mounted.containerEl);

		// 달력 writeDates — 시작 손잡이 몸짓의 결과를 바로 넘긴다.
		await mounted.view.writeDates({ itemId: entry.file.path, fromStart: at, fromEnd: at }, { start: dayOfMonth(8), end: at });
		check('달력 writeDates — 쓸 수 없는 시작은 쓰지 않는다', Object.keys(mounted.frontmatter).length === 0, JSON.stringify(mounted.frontmatter));

		// 달력 onDragStart — 감춘 시작 손잡이에 누름이 닿아도 끌기를 시작하지 않는다.
		const slot = itemsOn(mounted.containerEl, at)[0];
		const handle = slot ? slot.el.findAll('bases-plus-cal-handle').find((el) => el.hasClass('mod-start')) : null;
		check('(전제) 시작 손잡이는 감춰져 있다', !!handle && isHidden(handle));
		if (handle) handle.dispatch('pointerdown', { pointerId: 99, button: 0, clientX: 10, clientY: 10 });
		check('달력 onDragStart — 쓸 수 없는 시작의 손잡이로는 끌기가 시작되지 않는다', mounted.view.drag === null, JSON.stringify(mounted.view.drag && mounted.view.drag.kind));
		mounted.view.unload();
	}
}

async function optionGroupTests() {
	console.log('\n[406] 1.2 요구 29 · 3차 — 다섯 뷰 옵션 묶음: 같은 이름·같은 차례, 같은 칸은 같은 묶음, 저장 키는 그대로');
	resetStubs();
	{
		const { app } = makeApp('visible');
		const table = await mount(app, [makeEntry('Note A')]);
		const timeline = await mountTimeline([tlEntry('Note A', '2026-08-10', '2026-08-12')]);
		const graph = await mountGraph([gEntry('Note A', '2026-08-01', 40)]);
		const kanban = await mountKanban([kbEntry('A', '진행중')], [kbGroup('진행중', [kbEntry('A', '진행중')])]);
		const calendar = await mountCalendar([calEntry('Note A', isoOf(dayOfMonth(10)))], {});
		const registrations = {
			calendar: calendar.registration,
			kanban: kanban.registration,
			table: table.registration,
			timeline: timeline.registration,
			graph: graph.registration,
		};
		const views = Object.keys(registrations);
		const lists = {};
		for (const view of views) lists[view] = registrations[view].options(makeConfig());
		// 최상위 모양 — 칸은 키, 묶음은 `[이름]`. 코어는 묶음을 접은 채 세우므로 묶지 않은 칸만 바로 보인다.
		const shape = (list) => list.map((o) => (o.type === 'group' ? `[${o.displayName}]` : o.key)).join(',');
		check('달력 최상위 — 날짜 둘·열기 방식, 그다음 묶음 다섯', shape(lists.calendar) === 'startDate,endDate,openMode,[Display],[Items],[Editing],[Tasks],[In progress]', shape(lists.calendar));
		check('칸반 최상위 — 열기 방식·그룹 대상 속성, 그다음 묶음 셋', shape(lists.kanban) === 'openMode,groupValueProperty,[Display],[Items],[Editing]', shape(lists.kanban));
		check('표 최상위 — 열기 방식·그룹 대상 속성, 그다음 묶음 둘', shape(lists.table) === 'openMode,groupValueProperty,[Display],[Order]', shape(lists.table));
		check('타임라인 최상위 — 날짜 둘·열기 방식·그룹 대상 속성, 그다음 묶음 다섯', shape(lists.timeline) === 'startDate,endDate,openMode,groupValueProperty,[Display],[Items],[Order],[Links],[In progress]', shape(lists.timeline));
		check('그래프 최상위 — X 속성·열기 방식, 그다음 묶음 둘', shape(lists.graph) === 'xProperty,openMode,[Display],[Y axis]', shape(lists.graph));

		// 다섯 뷰를 맞댄다 — 같은 키의 칸은 어느 뷰에서나 같은 묶음에 선다(한쪽만 옮기면 여기서 갈린다, 팀 결정 7).
		const groupOf = (list) => {
			const out = {};
			for (const o of list) {
				if (o.type === 'group') for (const item of o.items) out[item.key] = o.displayName;
				else out[o.key] = '(묶지 않음)';
			}
			return out;
		};
		const maps = {};
		for (const view of views) maps[view] = groupOf(lists[view]);
		const shared = [];
		const conflicts = [];
		views.forEach((a, i) => views.slice(i + 1).forEach((b) => {
			for (const key of Object.keys(maps[a])) {
				if (!(key in maps[b])) continue;
				shared.push(`${key}@${a}/${b}`);
				if (maps[a][key] !== maps[b][key]) conflicts.push(`${key} ${a}=${maps[a][key]} ${b}=${maps[b][key]}`);
			}
		}));
		const sharedCalendarKanban = Object.keys(maps.kanban).filter((key) => key in maps.calendar);
		// 칸반에는 `Color by` 가 없다 — 달력과 같이 쓰는 칸은 여섯이다.
		check('(전제) 달력·칸반이 같이 쓰는 칸이 여섯이다', sharedCalendarKanban.length === 6, sharedCalendarKanban.join(','));
		// 표·타임라인(표의 칸 일곱), 달력·타임라인(날짜·색·진행중), 다섯 뷰의 열기 방식까지 — 맞댈 짝이 실제로 있다(지금 28쌍).
		check('(전제) 뷰끼리 같이 쓰는 칸이 스무 쌍 이상이다', shared.length >= 20, String(shared.length));
		check('같은 키의 칸은 다섯 뷰 어디서나 같은 묶음이다', conflicts.length === 0, conflicts.join(' | '));
		// 키는 달라도 같은 일(제목을 몇 줄로)을 하는 칸이다.
		check('달력 `Wrap item text` 와 칸반 `Title lines` 가 같은 묶음이다', maps.calendar.wrapItems === 'Items' && maps.kanban.titleLines === 'Items', `${maps.calendar.wrapItems}/${maps.kanban.titleLines}`);
		// 키는 달라도 같은 일(목록을 몇 개씩 끊을지)을 하는 칸이다.
		check('표 `Row limit` 과 칸반 `Card limit` 이 같은 묶음이다', maps.table.rowLimit === 'Display' && maps.kanban.cardLimit === 'Display', `${maps.table.rowLimit}/${maps.kanban.cardLimit}`);

		/*
		 * 묶음 차례는 다섯 뷰 공용 한 줄(`OPTION_GROUPS` 의 차례)이다 — 뷰는 그중 쓰는 것만 고른다. 그래서 어느 두 뷰를 놓고 봐도
		 * 같이 가진 묶음은 같은 차례로 선다. 여기 줄은 viewConfig.ts 의 차례 그대로다.
		 */
		const CANONICAL = ['Display', 'Items', 'Editing', 'Order', 'Y axis', 'Tasks', 'Links', 'In progress'];
		const names = (list) => list.filter((o) => o.type === 'group').map((o) => o.displayName);
		const disorder = views.filter((view) => {
			const at = names(lists[view]).map((name) => CANONICAL.indexOf(name));
			return at.some((index, i) => index === -1 || (i > 0 && index <= at[i - 1]));
		});
		check('묶음 이름은 정한 목록 안에 있고 다섯 뷰 모두 그 차례로 선다', disorder.length === 0, disorder.map((view) => `${view}: ${names(lists[view]).join('|')}`).join(' / '));

		/*
		 * 묶지 않는 칸은 그 뷰에서 꼭 먼저 봐야 하는 것만 — 정하지 않으면 빈 화면인 칸(날짜, X 속성), 가장 자주 바꾸는 칸(열기 방식),
		 * 보일 때는 그것 없이 못 옮기는 칸(그룹 대상 속성). 묶음은 그 뒤에 모인다(묶지 않은 칸 사이에 섞이지 않는다).
		 */
		const TOP = ['startDate', 'endDate', 'xProperty', 'openMode', 'groupValueProperty'];
		const strayTop = views.filter((view) => lists[view].some((o) => o.type !== 'group' && TOP.indexOf(o.key) === -1));
		check('묶지 않는 칸은 날짜·X 속성·열기 방식·그룹 대상 속성뿐이다', strayTop.length === 0, strayTop.map((view) => shape(lists[view])).join(' / '));
		const mixed = views.filter((view) => {
			const first = lists[view].findIndex((o) => o.type === 'group');
			return first !== -1 && lists[view].slice(first).some((o) => o.type !== 'group');
		});
		check('묶음은 묶지 않은 칸 뒤에 모인다', mixed.length === 0, mixed.join(','));
		const groups = views.flatMap((view) => lists[view]).filter((o) => o.type === 'group');
		check('빈 묶음이 없고 묶음 안에 묶음이 없다', groups.every((o) => o.items.length > 0 && o.items.every((item) => item.type !== 'group')));

		/*
		 * 저장 키는 정한 목록과 같다 — 키가 바뀌면 쓰던 base 의 설정이 안 읽힌다. 묶음은 키를 갖지 않는다.
		 * 칸반은 묶기 전(7ce2cd4) 목록에서 `colorBy` 를 빼고 `cardHeight` 를 더했다.
		 * 표·타임라인·그래프는 묶기 전(4242a29) 목록 그대로다.
		 */
		const before = {
			calendar: 'startDate,endDate,inProgressProperty,inProgressValue,calendarView,itemsPerDay,weekStart,wrapItems,showTasks,taskNoteName,colorBy,propertyDisplay,showEmptyProperties,checkboxProperty,checkboxWhenMissing,listProperty,openMode',
			kanban: 'openMode,cardLimit,cardsPerColumn,titleLines,cardHeight,propertyDisplay,showEmptyProperties,checkboxProperty,checkboxWhenMissing,listProperty,groupValueProperty',
			table: 'openMode,rowLimit,pageSize,groupSize,manualOrderEnabled,groupOrderEnabled,groupValueProperty',
			timeline: 'startDate,endDate,inProgressProperty,inProgressValue,openMode,rowLimit,pageSize,groupSize,manualOrderEnabled,groupOrderEnabled,groupValueProperty,colorBy,barLabel1,barLabel2,barLabel3,barLabel,showOutlinks,showBacklinks',
			graph: 'xProperty,xWindow,yUnits,yRange,yMin,yMax,plotHeight,showDots,missingValues,openMode',
		};
		for (const view of views) {
			const keys = flatOptions(lists[view]).map((o) => o.key);
			check(`${view} — 저장 키가 정한 목록과 같다`, keys.slice().sort().join(',') === before[view].split(',').sort().join(','), keys.join(','));
			check(`${view} — 키가 겹치지 않는다`, new Set(keys).size === keys.length, keys.join(','));
			check(`${view} — 묶음에는 키가 없다`, lists[view].every((o) => o.type !== 'group' || o.key === undefined));
		}
		/*
		 * 이번에 묶은 세 뷰는 칸의 종류·기본값까지 묶기 전과 같다 — 묶음은 그릇일 뿐 칸을 바꾸지 않는다.
		 * 서명은 묶기 전 번들(4242a29)에서 칸마다 `키:종류:기본값` 을 뽑아 적었다.
		 */
		const signatures = {
			table: 'groupOrderEnabled:toggle:false,groupSize:text:,groupValueProperty:property:,manualOrderEnabled:toggle:false,openMode:dropdown:"modal",pageSize:text:,rowLimit:dropdown:"all"',
			timeline: 'barLabel:multitext:,barLabel1:property:,barLabel2:property:,barLabel3:property:,colorBy:property:,endDate:property:,groupOrderEnabled:toggle:false,groupSize:text:,groupValueProperty:property:,inProgressProperty:property:,inProgressValue:text:,manualOrderEnabled:toggle:false,openMode:dropdown:"modal",pageSize:text:,rowLimit:dropdown:"all",showBacklinks:toggle:,showOutlinks:toggle:,startDate:property:',
			graph: 'missingValues:dropdown:"break",openMode:dropdown:"modal",plotHeight:text:,showDots:dropdown:"auto",xProperty:property:,xWindow:text:,yMax:text:,yMin:text:,yRange:dropdown:"zero",yUnits:multitext:',
		};
		for (const view of Object.keys(signatures)) {
			const signature = flatOptions(lists[view])
				.map((o) => `${o.key}:${o.type}:${o.default === undefined ? '' : JSON.stringify(o.default)}`)
				.sort()
				.join(',');
			check(`${view} — 칸의 종류·기본값이 묶기 전과 같다`, signature === signatures[view].split(',').sort().join(','), signature);
		}

		/*
		 * 코어 감춤 — 묶음은 자기 `shouldHide` 가 참이거나 안의 칸이 **모두** 감춰지면 통째로 감춰진다(설치본 1.15.1 app.js
		 * 오프셋 2203718 `updateHiddenOptions`). 감춤 조건이 걸린 칸(태스크 노트 이름, 체크박스 하위, 열당 카드 수, 행 수 칸 둘,
		 * 예전 막대 글자 칸)이 감춰져도 묶음은 남아야 한다 — 같은 묶음에 늘 보이는 칸이 있다.
		 */
		const coreHides = (o) => (o.type === 'group' ? !!(o.shouldHide && o.shouldHide()) || o.items.every((item) => !!(item.shouldHide && item.shouldHide())) : !!(o.shouldHide && o.shouldHide()));
		for (const [view, stored] of [
			['calendar', { showTasks: 'files' }],
			['kanban', { cardLimit: 'all' }],
			['table', { rowLimit: 'all' }],
			['timeline', { rowLimit: 'all' }],
			['graph', {}],
		]) {
			const list = registrations[view].options(makeConfig({ stored }));
			const hidden = list.filter((o) => o.type === 'group' && coreHides(o)).map((o) => o.displayName);
			check(`${view} — 감춤 칸이 감춰져도 묶음은 통째로 사라지지 않는다`, hidden.length === 0, hidden.join(','));
		}

		// 한국어 화면 — 묶음 이름이 옮겨진다(표시·항목·편집·링크는 코어 어휘, 순서·Y축은 묶음 안 칸 이름에서 — i18n.ts 의 근거 주석).
		stub.setLanguage('ko');
		const koNames = (registration) => names(registration.options(makeConfig())).join('|');
		check('한국어 묶음 이름 — 달력', koNames(calendar.registration) === '표시|항목|편집|태스크|진행중', koNames(calendar.registration));
		check('한국어 묶음 이름 — 칸반', koNames(kanban.registration) === '표시|항목|편집', koNames(kanban.registration));
		check('한국어 묶음 이름 — 표', koNames(table.registration) === '표시|순서', koNames(table.registration));
		check('한국어 묶음 이름 — 타임라인', koNames(timeline.registration) === '표시|항목|순서|링크|진행중', koNames(timeline.registration));
		check('한국어 묶음 이름 — 그래프', koNames(graph.registration) === '표시|Y축', koNames(graph.registration));
		stub.setLanguage('en');
		for (const view of [table, timeline, graph, kanban, calendar]) view.view.unload();
	}
}

async function lintStyleTests() {
	console.log('\n[407] 41 — 고정 값 인라인·!important 를 걷은 자리: 재는 동안만 인라인 폭을 걷고 되돌린다');
	resetStubs();
	{
		const props = ['file.name', 'note.status', 'note.due'];
		const { app } = makeApp('visible');
		const { view, containerEl } = await mount(app, [makeEntry('A')], null, null, props);
		seedWidths(containerEl, [120, 80, 60]);
		view.onDataUpdated();
		check('(전제) 첫 열에 내용 폭 인라인이 섰다', headerEls(containerEl)[0].style.flex === '0 0 120px', headerEls(containerEl)[0].style.flex);

		// 한 번 넓어진 열 — 인라인 400 이 남아 있다. 실물에서 인라인은 `is-measuring` 클래스 규칙을 늘 이긴다.
		headerEls(containerEl)[0].setCssStyles({ flex: '0 0 400px' });
		let during = null;
		const table = containerEl.find('bases-plus-table');
		const addClass = table.addClass.bind(table);
		table.addClass = (...cls) => {
			if (cls.indexOf('is-measuring') !== -1) during = headerEls(containerEl).map((el) => el.style.flex);
			addClass(...cls);
		};
		view.onDataUpdated();
		check('재는 순간 재는 칸의 인라인 폭이 비어 있다', !!during && during[0] === '' && during[1] === '', JSON.stringify(during));
		check('재고 나면 내용 폭으로 다시 선다', headerEls(containerEl)[0].style.flex === '0 0 120px', headerEls(containerEl)[0].style.flex);
		check('재기가 끝나면 표식이 남지 않는다', table.hasClass('is-measuring') === false);
		check('styles.css 에 !important 가 없다(공식 CSS lint)', readStyles().replace(/\/\*[\s\S]*?\*\//g, '').indexOf('!important') === -1);
		view.unload();
	}
}
