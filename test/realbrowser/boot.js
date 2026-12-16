/*
 * 실브라우저 검증 페이지의 부트 — 페이지 안에서 돈다(page.cjs 가 인라인한다).
 *
 * 스텁(`obsidian-stub.cjs`)을 `obsidian` 모듈로 쓰되 DOM 을 만지는 두 함수(setIcon·setTooltip)만 실물 DOM 용으로
 * 갈아 끼운다. 나머지 DOM 은 설치본 enhance.js(옵시디언의 실물 DOM 확장)가 준다 — `hide()` 가 `display` 만 바꾸는
 * 것까지 실물 그대로다.
 *
 * 코어 동작 둘은 **같은 계약으로 흉내 낸다**. 우리 번들 밖이라 페이지에 없는데, 끌기가 이 둘과 맞물린다:
 *   1. 이름 링크 — 코어 `renderFileLink` 가 `dragManager.handleDrag` 로 `draggable` 을 켜고 dragstart 를 받는다
 *      (1.15.0 app.js 오프셋 1962376 · 1569763)
 *   2. `.bases-view` 드롭 처리 — 코어 Bases 컨트롤러가 뷰 컨테이너 전체를 드롭 대상으로 건다(오프셋 2227683).
 *      dragenter·dragover·drop 에서 `defaultPrevented` 가 아니면 가로채 뷰 전체를 `is-being-dragged-over` 로 칠하고,
 *      window 캡처 dragover 가 "아무도 다시 칠하지 않으면 지운다"를 예약한다(오프셋 1570724 handleDrop)
 *   3. 키맵 — window 캡처 keydown 을 **진짜 입력인지(isTrusted) 보지 않고** 지금 스코프의 handleKey 에 넘기고,
 *      false 가 오면 기본 동작과 전파를 막는다(1.15.1 오프셋 1129724 · 1130669 onKeyEvent). 모달은 열 때 스코프를
 *      올리고 닫을 때 내린다(오프셋 1197936 — 스텁 Modal 이 `app.keymap` 으로 부른다)
 * 옵시디언이 올라가면 이 계약들을 설치본에서 다시 대조한다(README).
 */
(function () {
	const stub = window.__modules.obsidian;

	// 실물 setIcon 은 svg 를 심는다 — 글리프 크기가 상자 크기를 정하는 자리가 있어 비워 두지 않는다.
	stub.setIcon = function (el, icon) {
		el.iconName = icon;
		el.empty();
		const svg = el.createSvg('svg', { cls: 'svg-icon', attr: { width: 16, height: 16, viewBox: '0 0 24 24' } });
		svg.createSvg('rect', { attr: { x: 4, y: 4, width: 16, height: 16 } });
	};
	stub.setTooltip = function (el, tooltip) {
		el.setAttr('aria-label', tooltip);
	};

	// ── 이벤트 기록 — 실물 이벤트의 속성을 그대로 남긴다 ─────────────────────────────
	const log = (window.__log = []);
	const TYPES = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture', 'dragstart', 'dragenter', 'dragover', 'drop', 'dragend', 'click'];
	for (const type of TYPES) {
		document.addEventListener(
			type,
			(evt) => {
				// 연달아 오는 이동은 한 줄로 접는다 — 순서만 보면 된다.
				const last = log[log.length - 1];
				if ((type === 'pointermove' || type === 'dragover') && last && last.type === type) {
					last.count++;
					return;
				}
				log.push({ type, count: 1, button: evt.button, buttons: evt.buttons });
			},
			true
		);
	}

	// 포커스가 어디로 갔는지 — 알약 칸의 상시 입력칸이 포커스를 가져가는지 본다.
	const focusLog = (window.__focusLog = []);
	document.addEventListener('focusin', (evt) => focusLog.push(String(evt.target && evt.target.className)), true);

	// ── 코어 흉내 ─────────────────────────────────────────────────────────────────────
	const core = (window.__core = { draggable: null, drops: [] });
	window.addEventListener('dragend', () => { core.draggable = null; });

	const host = document.getElementById('host');
	let shouldClear = false;
	const claim = (evt) => {
		if (!core.draggable || evt.defaultPrevented) return;
		evt.preventDefault();
		evt.dataTransfer.dropEffect = 'copy';
		shouldClear = false;
		host.classList.add('is-being-dragged-over');
	};
	host.addEventListener('dragover', claim);
	host.addEventListener('dragenter', claim);
	host.addEventListener('drop', (evt) => {
		if (!core.draggable || evt.defaultPrevented) return;
		evt.preventDefault();
		core.drops.push(core.draggable);
	});
	window.addEventListener(
		'dragover',
		() => {
			shouldClear = true;
			setTimeout(() => { if (shouldClear) host.classList.remove('is-being-dragged-over'); });
		},
		{ capture: true }
	);
	window.addEventListener('dragend', () => host.classList.remove('is-being-dragged-over'));

	// 3. 키맵 — 스코프 더미와 window 캡처 keydown. 받은 키의 isTrusted 를 남긴다(가짜 Esc 와 진짜 Esc 를 가른다).
	const scopes = [];
	const keymap = (window.__keymap = {
		seen: [],
		pushScope(scope) { if (scopes[scopes.length - 1] !== scope) scopes.push(scope); },
		popScope(scope) { const at = scopes.lastIndexOf(scope); if (at !== -1) scopes.splice(at, 1); },
	});
	const MODIFIER_KEYS = ['Control', 'Alt', 'Shift', 'OS', 'Meta'];
	window.addEventListener(
		'keydown',
		(evt) => {
			keymap.seen.push({ key: evt.key, trusted: evt.isTrusted });
			const scope = scopes[scopes.length - 1];
			if (!scope || MODIFIER_KEYS.includes(evt.key)) return;
			const info = { modifiers: stub.Scope.getModifiers(evt), key: evt.key, vkey: evt.key };
			if (scope.handleKey(evt, info) === false) {
				evt.preventDefault();
				evt.stopPropagation();
			}
		},
		true
	);

	// ── 값 — 실물 Value 처럼 static type 과 renderTo(el, ctx) ───────────────────────────
	class StringValue {
		constructor(text) { this.text = text; }
		renderTo(el) { el.setText(this.text); }
		toString() { return this.text; }
	}
	StringValue.type = 'String';

	/** 코어 renderFileLink 의 산출물 — span.internal-link · data-href · 끌 수 있음. */
	class FileValue {
		constructor(file) { this.file = file; }
		renderTo(el) {
			el.addClass('markdown-rendered');
			const span = el.createSpan('internal-link');
			span.setText(this.file.basename);
			span.setAttr('data-href', this.file.path);
			span.draggable = true;
			span.addEventListener('dragstart', (evt) => {
				core.draggable = { type: 'link', path: this.file.path };
				// 코어처럼 **시작한 노드 자신**에 dragend 를 단다 — 놓은 뒤 다시 그려 노드가 떨어져도 여기는 온다.
				const node = evt.target;
				node.addEventListener('dragend', () => {
					log.push({ type: 'dragend@source', count: 1, connected: node.isConnected });
					core.draggable = null;
				}, { once: true });
				evt.dataTransfer.effectAllowed = 'all';
				evt.dataTransfer.setData('text/plain', 'obsidian://open?file=' + encodeURIComponent(this.file.path));
			});
		}
		toString() { return this.file.path; }
	}
	FileValue.type = 'File';

	/** 목록 값 — 실물 ListValue 처럼 항목을 하나씩 내준다(`length()`·`get()`). 알약 칸이 이 값을 그린다. */
	class ListValue {
		constructor(items) { this.items = items; }
		length() { return this.items.length; }
		get(index) { const text = this.items[index]; return { toString: () => text }; }
		renderTo(el) { el.setText(this.items.join(', ')); }
		toString() { return this.items.join(', '); }
	}
	ListValue.type = 'List';

	/** 날짜 값 — 표·타임라인은 값 타입(`Date`)과 원문(`toString`)으로 날짜 칸·막대를 고른다. */
	class DateValue {
		constructor(text) { this.text = text; }
		renderTo(el) { el.setText(this.text); }
		toString() { return this.text; }
	}
	DateValue.type = 'Date';

	function makeEntry(name, status, path) {
		const file = new stub.TFile(path || 'notes/' + name + '.md');
		const values = {
			'file.file': new FileValue(file),
			'note.status': new StringValue(status),
			'note.due': new StringValue('2026-11-0' + ((name.charCodeAt(0) % 9) + 1)),
		};
		// 목록 속성은 프론트매터에서 **그때그때** 읽는다 — 저장한 뒤 다시 그리면 새 값이 보여야 한다.
		const tags = () => {
			const fm = window.__fm && window.__fm[file.path];
			return fm && Array.isArray(fm.tags) ? new ListValue(fm.tags.map(String)) : null;
		};
		return { file, getValue: (prop) => (prop === 'note.tags' ? tags() : prop in values ? values[prop] : null) };
	}

	function makeApp() {
		const handlers = {};
		const frontmatter = (window.__fm = {});
		const on = (name, cb) => { (handlers[name] = handlers[name] || []).push(cb); return { name, cb }; };
		const offref = (ref) => { if (ref && handlers[ref.name]) handlers[ref.name] = handlers[ref.name].filter((cb) => cb !== ref.cb); };
		return {
			renderContext: {},
			keymap,
			metadataTypeManager: { getPropertyInfo: (key) => ({ name: key, widget: 'text', occurrences: 0 }) },
			metadataCache: { getFileCache: () => null, getFirstLinkpathDest: () => null, on, offref, resolvedLinks: {} },
			vault: {
				files: {}, folders: {}, contents: {},
				getConfig: (key) => (key === 'propertiesInDocument' ? 'visible' : undefined),
				getFileByPath(p) { return this.files[p] || null; },
				getAbstractFileByPath(p) { return this.files[p] || this.folders[p] || null; },
				getFolderByPath(p) { return this.folders[p] || null; },
				/*
				 * 실물처럼 폴더를 만든다(이미 있으면 던진다 — 1.13.7 "Folder already exists."). 없으면 옮기기 전 폴더 세우기가
				 * 예외로 끊겨, "그룹 값으로 폴더를 짓지 않는다" 같은 단언이 고치기 전 코드에서도 우연히 통과한다.
				 */
				async createFolder(p) {
					if (this.folders[p]) throw new Error('Folder already exists.');
					this.folders[p] = { path: p, name: p.slice(p.lastIndexOf('/') + 1), children: [] };
					return this.folders[p];
				},
				on, offref, trigger: () => {},
			},
			fileManager: {
				async processFrontMatter(file, fn) { fn(frontmatter[file.path] || (frontmatter[file.path] = {})); },
				async renameFile(file, p) { file.path = p; },
				getNewFileParent: () => ({ path: '' }),
			},
			workspace: {
				on, offref, trigger: () => {},
				getActiveFile: () => null,
				getLeaf: () => ({ openFile: async () => {} }),
			},
		};
	}

	function makeConfig(stored) {
		const s = Object.assign({}, stored);
		return {
			stored: s,
			get: (k) => s[k],
			set: (k, v) => { if (v === null) delete s[k]; else s[k] = v; },
			getDisplayName: (p) => p.slice(p.indexOf('.') + 1),
			getAsPropertyId: (k) => (typeof s[k] === 'string' && s[k] !== '' ? s[k] : null),
			getOrder: () => ['file.name', 'note.status'],
			// 열 차례 저장(비공개 setOrder) — 무엇이 나갔는지만 남긴다.
			setOrder: (ids) => { window.__order = ids.slice(); },
			groupBy: { property: 'note.status', direction: 'ASC' },
		};
	}

	function groupedData(groups, paths) {
		const entries = [];
		const grouped = Object.keys(groups).map((value) => {
			const list = groups[value].map((name) => makeEntry(name, value, paths && paths[name]));
			entries.push(...list);
			return { key: new StringValue(value), hasKey: () => true, entries: list };
		});
		return { entries, grouped };
	}

	/**
	 * 뷰를 붙인다 — 실물 순서(팩토리 → config → data → onDataUpdated).
	 * @param viewId 'bases-plus-table' | 'bases-plus-kanban'
	 * @param spec { groups: { [그룹 값]: [파일 이름…] }, stored: 뷰 설정, props: 표시 속성, tags: 목록 속성 `tags` 의 값,
	 *   groupBy: 그룹 기준(없으면 note.status) — 값이 빈 묶음은 그룹 값 '' 으로 준다,
	 *   paths: { [파일 이름]: 경로 } — 없으면 `notes/이름.md`. 수식 그룹의 대상 폴더는 그 묶음 노트가 사는 폴더라 그 자리를 세운다 }
	 */
	window.__mount = async function (viewId, spec) {
		const exported = window.__modules.bundle;
		const PluginClass = exported.default || exported;
		const app = makeApp();
		const plugin = new PluginClass(app, { id: 'bases-plus' });
		await plugin.onload();

		const registration = plugin.basesViews.find((item) => item.id === viewId).registration;
		host.empty();
		const view = registration.factory({ app }, host);
		view.config = makeConfig(spec.stored || {});
		if (spec.groupBy) view.config.groupBy = spec.groupBy;

		const props = spec.props || ['file.name', 'note.status'];
		const { entries, grouped } = groupedData(spec.groups, spec.paths);
		for (const entry of entries) app.vault.files[entry.file.path] = entry.file;

		/*
		 * `tags` 를 주면 그 목록을 모든 항목의 프론트매터 `tags` 로 심고, 속성 타입을 목록(multitext)으로,
		 * 프론트매터 캐시를 그 값으로 세운다 — 알약 칸은 현재 값을 캐시에서 읽는다(공개 getFileCache).
		 */
		if (spec.tags) {
			for (const entry of entries) window.__fm[entry.file.path] = { tags: spec.tags.slice() };
			app.metadataTypeManager.getPropertyInfo = (key) => ({ name: key, widget: key === 'tags' ? 'multitext' : 'text', occurrences: 0 });
			app.metadataCache.getFileCache = (file) => ({ frontmatter: window.__fm[file.path] || (window.__fm[file.path] = {}) });
		}

		view.allProperties = props;
		view.data = new stub.BasesQueryResult(entries, props, grouped);
		view.onDataUpdated();
		// 뷰가 스스로 다시 그리는 때를 기록에 남긴다(놓은 직후 다시 그림 → 시작 노드가 떨어지는 순서).
		const original = view.onDataUpdated.bind(view);
		view.onDataUpdated = function () { log.push({ type: 'render', count: 1 }); return original(); };
		window.__view = view;
		window.__order = null;
		return true;
	};

	/**
	 * 타임라인 + 연관 파일 — 부모 하나(쿼리 행)가 쿼리 밖 파일들을 가리킨다. 연관 파일의 날짜는
	 * **프론트매터**에만 있다(`window.__fm`) — 뷰가 `getFileCache` 로 읽고 `processFrontMatter` 로 쓴 값이
	 * 같은 객체라 다시 그리면 새 값이 보인다(실물도 쓰고 나면 캐시가 바뀐다).
	 * @param spec { parent: { start, end }, children: { [이름]: 프론트매터 } }
	 */
	window.__mountLinked = async function (spec) {
		const exported = window.__modules.bundle;
		const PluginClass = exported.default || exported;
		const app = makeApp();
		app.metadataTypeManager.getPropertyInfo = (key) => ({ name: key, widget: key === 'start' || key === 'end' ? 'date' : 'text', occurrences: 0 });
		app.metadataCache.getFileCache = (file) => ({ frontmatter: window.__fm[file.path] || (window.__fm[file.path] = {}) });
		app.metadataCache.fileToLinktext = (file) => file.basename;
		const plugin = new PluginClass(app, { id: 'bases-plus' });
		await plugin.onload();

		const registration = plugin.basesViews.find((item) => item.id === 'bases-plus-timeline').registration;
		host.empty();
		const view = registration.factory({ app }, host);
		view.config = makeConfig({ startDate: 'note.start', endDate: 'note.end', showOutlinks: true });
		delete view.config.groupBy;

		const parent = new stub.TFile('notes/Parent.md');
		app.vault.files[parent.path] = parent;
		const links = {};
		for (const name of Object.keys(spec.children)) {
			const file = new stub.TFile('notes/' + name + '.md');
			app.vault.files[file.path] = file;
			window.__fm[file.path] = Object.assign({}, spec.children[name]);
			links[file.path] = 1;
		}
		app.metadataCache.resolvedLinks[parent.path] = links;

		const values = {
			'file.file': new FileValue(parent),
			'note.start': new DateValue(spec.parent.start),
			'note.end': new DateValue(spec.parent.end),
		};
		const entry = { file: parent, getValue: (prop) => values[prop] || null };
		const props = ['file.name', 'note.start', 'note.end'];
		view.allProperties = props;
		view.data = new stub.BasesQueryResult([entry], props, null);
		view.onDataUpdated();
		const original = view.onDataUpdated.bind(view);
		view.onDataUpdated = function () { log.push({ type: 'render', count: 1 }); return original(); };
		window.__view = view;
		return true;
	};

	/** 같은 뷰에 데이터만 갈아 끼운다 — 풀에 남는 요소가 실물 hide()(display 만 바뀜)로 감춰진다. */
	window.__update = function (spec) {
		const view = window.__view;
		const props = spec.props || view.data.properties;
		const { entries, grouped } = groupedData(spec.groups, spec.paths);
		for (const entry of entries) view.app.vault.files[entry.file.path] = entry.file;
		view.allProperties = props;
		view.data = new stub.BasesQueryResult(entries, props, grouped);
		view.onDataUpdated();
		return true;
	};

	/**
	 * 풀에 감춘 요소 — `display: none` 으로 감춰진 것과, 그 `.hidden` 이 **거짓인지**(실물 형상).
	 * `.hidden` 은 이 자리에서만 읽는다 — 감춤 여부가 아니라 "실물 `hide()` 는 `.hidden` 을 안 세운다"는 사실을
	 * 재는 자리라서다. 정적 훑기 [242] 는 `(실물 형상)` 표식이 붙은 `… === false` 만 허용한다.
	 */
	window.__hiddenFacts = function () {
		const hidden = (sel) => Array.from(document.querySelectorAll(sel)).filter((el) => el.style.display === 'none');
		return {
			headers: hidden('.bases-plus-th').map((el) => ({ property: el.getAttribute('data-property'), hiddenIsFalse: el.hidden === false })), // (실물 형상)
			headings: hidden('.bases-plus-group-heading').length,
			cards: hidden('.bases-plus-kb-card').length,
		};
	};

	/** n 번째 **보이는** 요소의 상자. 풀에 감춘 요소가 DOM 앞쪽에 남을 수 있어 그것은 건너뛴다. */
	window.__rect = function (selector, index) {
		const el = Array.from(document.querySelectorAll(selector)).filter((item) => item.getClientRects().length > 0)[index || 0];
		if (!el) return null;
		const r = el.getBoundingClientRect();
		return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
	};

	window.__state = function () {
		return {
			fm: window.__fm,
			order: window.__order,
			notices: stub.Notice.messages.slice(),
			coreHover: host.classList.contains('is-being-dragged-over'),
			coreDrops: core.drops.slice(),
			dropTargets: Array.from(document.querySelectorAll('.is-drop-target')).map((el) => ({
				cls: String(el.className),
				text: (el.querySelector('.bases-plus-group-value') || el).textContent,
			})),
			dragging: document.querySelectorAll('.is-being-dragged').length,
			log: log.slice(),
		};
	};

	window.__resetLog = function () {
		log.length = 0;
		focusLog.length = 0;
		core.drops.length = 0;
		stub.Notice.messages.length = 0;
	};
})();
