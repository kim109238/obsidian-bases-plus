(function () {
	const stub = window.__modules.obsidian;

	stub.setIcon = function (el, icon) {
		el.iconName = icon;
		el.empty();
		const svg = el.createSvg('svg', { cls: 'svg-icon', attr: { width: 16, height: 16, viewBox: '0 0 24 24' } });
		svg.createSvg('rect', { attr: { x: 4, y: 4, width: 16, height: 16 } });
	};
	stub.setTooltip = function (el, tooltip) {
		el.setAttr('aria-label', tooltip);
	};

	const log = (window.__log = []);
	const TYPES = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture', 'dragstart', 'dragenter', 'dragover', 'drop', 'dragend', 'click'];
	for (const type of TYPES) {
		document.addEventListener(
			type,
			(evt) => {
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

	const focusLog = (window.__focusLog = []);
	document.addEventListener('focusin', (evt) => focusLog.push(String(evt.target && evt.target.className)), true);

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

	class StringValue {
		constructor(text) { this.text = text; }
		renderTo(el) { el.setText(this.text); }
		toString() { return this.text; }
	}
	StringValue.type = 'String';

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

	class ListValue {
		constructor(items) { this.items = items; }
		length() { return this.items.length; }
		get(index) { const text = this.items[index]; return { toString: () => text }; }
		renderTo(el) { el.setText(this.items.join(', ')); }
		toString() { return this.items.join(', '); }
	}
	ListValue.type = 'List';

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

		if (spec.tags) {
			for (const entry of entries) window.__fm[entry.file.path] = { tags: spec.tags.slice() };
			app.metadataTypeManager.getPropertyInfo = (key) => ({ name: key, widget: key === 'tags' ? 'multitext' : 'text', occurrences: 0 });
			app.metadataCache.getFileCache = (file) => ({ frontmatter: window.__fm[file.path] || (window.__fm[file.path] = {}) });
		}

		view.allProperties = props;
		view.data = new stub.BasesQueryResult(entries, props, grouped);
		view.onDataUpdated();
		const original = view.onDataUpdated.bind(view);
		view.onDataUpdated = function () { log.push({ type: 'render', count: 1 }); return original(); };
		window.__view = view;
		window.__order = null;
		return true;
	};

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

	window.__hiddenFacts = function () {
		const hidden = (sel) => Array.from(document.querySelectorAll(sel)).filter((el) => el.style.display === 'none');
		return {
			headers: hidden('.bases-plus-th').map((el) => ({ property: el.getAttribute('data-property'), hiddenIsFalse: el.hidden === false })),
			headings: hidden('.bases-plus-group-heading').length,
			cards: hidden('.bases-plus-kb-card').length,
		};
	};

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
