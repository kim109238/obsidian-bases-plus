'use strict';

let idSeq = 0;

const pressedPointers = new Set();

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
		this.offsetWidth = 0;
		this.scrollWidth = 0;
		this.clientWidth = 0;
		this.offsetTop = 0;
		this.offsetHeight = 0;
		this.offsetLeft = 0;
		this.scrollTop = 0;
		this.captured = null;
		if (tag === 'input' || tag === 'textarea') this.value = '';
		if (cls) String(cls).split(/\s+/).filter(Boolean).forEach((c) => this.classes.add(c));
	}

	_child(tag, arg) {
		let cls = '';
		let text = '';
		let attr = null;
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

	createSvg(tag, arg) {
		const el = this._child(tag, arg);
		el.svg = true;

		return el;
	}

	appendChild(el) {
		this.insertBefore(el, null);
		return el;
	}

	insertBefore(el, ref) {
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

	get parentNode() { return this.parent; }
	get firstChild() { return this.children[0] || null; }
	get nextSibling() {
		if (!this.parent) return null;
		const kids = this.parent.children;
		return kids[kids.indexOf(this) + 1] || null;
	}
	contains(other) {
		for (let el = other; el; el = el.parent) if (el === this) return true;
		return false;
	}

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

	releaseCaptureTree() {
		if (this.captured !== null) {
			const id = this.captured;
			this.captured = null;
			this.dispatch('lostpointercapture', { pointerId: id });
		}
		this.children.forEach((child) => child.releaseCaptureTree());
	}

	empty() {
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
	get textContent() { return this.text || this.children.map((c) => c.textContent).join(''); }
	focus(options) {
		const doc = global.document;
		const previous = doc && doc.activeElement;
		if (previous && previous !== this && previous.focused) previous.blur();
		if (doc) doc.activeElement = this;
		this.focused = true;
		this.focusOptions = options || null;
		this.dispatch('focus');
	}
	blur() {
		const doc = global.document;
		if (doc && doc.activeElement === this) doc.activeElement = null;
		this.focused = false;
		this.dispatch('blur');
	}
	select() { this.selected = true; }
	showPicker() { this.pickerShown = true; }
	setAttr(k, v) { this.attrs[k] = v; }
	getAttr(k) { return this.attrs[k]; }
	setAttribute(k, v) { this.attrs[k] = v; }
	getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
	removeAttribute(k) { delete this.attrs[k]; }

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
	setCssStyles(s) {
		Object.keys(s).forEach((name) => {
			if (name.startsWith('--')) return;
			this.style[name] = s[name];
		});
	}

	setCssProps(props) { Object.assign(this.style, props); }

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

	_htmlOnly(name) {
		if (this.svg) throw new TypeError(`stub: <${this.tag}> 는 SVG 라 ${name}() 이 없다 (HTMLElement.prototype 전용)`);
	}

	setPointerCapture(id) { this.captured = id; }
	releasePointerCapture(id) { if (this.captured === id) this.captured = null; }

	addEventListener(type, cb) { this.listeners.push({ type, cb }); }
	removeEventListener(type, cb) { this.listeners = this.listeners.filter((l) => !(l.type === type && l.cb === cb)); }

	dispatch(type, evt) {
		const event = makeEvent(type, evt);
		this.listeners.filter((l) => l.type === type).forEach((l) => l.cb(event));
		return event;
	}

	bubble(type, evt) {
		const event = makeEvent(type, Object.assign({ target: this }, evt || {}));
		for (let el = this; el && !event.propagationStopped; el = el.parent) {
			event.currentTarget = el;
			el.listeners.filter((l) => l.type === type).forEach((l) => l.cb(event));
		}
		return event;
	}

	get parentElement() { return this.parent; }
	get ownerDocument() { return global.document || null; }
	querySelector(selector) {
		const cls = String(selector).replace(/^\./, '');
		return this.children.reduce((hit, child) => hit || (child.classes.has(cls) ? child : child.querySelector(selector)), null);
	}

	closest(selector) {
		const wanted = String(selector).split(',').map((s) => s.trim().replace(/^\./, '')).filter(Boolean);
		for (let el = this; el; el = el.parent) {
			if (wanted.some((cls) => el.classes.has(cls))) return el;
		}
		return null;
	}

	prepend(el) {
		return this.insertBefore(el, this.firstChild);
	}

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
	registerDomEvent(el, type, cb, options) { this._domEvents.push({ el, type, cb, options }); el.addEventListener(type, cb, options); }
	addChild(c) { this._children.push(c); return c; }
	unload() {
		this._domEvents.forEach(({ el, type, cb, options }) => el.removeEventListener(type, cb, options));
		this._registered.forEach((cb) => cb());
		if (typeof this.onunload === 'function') this.onunload();
	}
}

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

class TFolder {
	constructor(path) {
		this.path = path || '';
		this.name = this.path.slice(this.path.lastIndexOf('/') + 1);
		this.children = [];
	}
	isRoot() { return this.path === '/'; }
}

class BasesView extends Component {
	constructor(controller) {
		super();
		this.queryController = controller;
		this.app = controller.app;
		this.allProperties = [];
	}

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

		const frontmatter = Object.assign({}, plan.derived);
		if (frontmatterProcessor) frontmatterProcessor(frontmatter);
		BasesView.created.push({ baseFileName, frontmatter, file });
	}
}
BasesView.created = [];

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
		return this._groupedData || [{ key: null, hasKey: () => false, entries: this.data }];
	},
	enumerable: false,
	configurable: true,
});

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
	static getModifiers(evt) {
		const list = [];
		if (evt.ctrlKey) list.push('Ctrl');
		if (evt.metaKey) list.push('Meta');
		if (evt.altKey) list.push('Alt');
		if (evt.shiftKey) list.push('Shift');
		return Scope.compileModifiers(list);
	}
}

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

class StubLeafView {
	constructor(app) {
		this.app = app;
		this.file = null;
		this.editor = { stub: 'editor' };
		this.mode = 'source';
		const containerEl = (this.containerEl = new FakeEl('div', 'workspace-leaf-content'));
		const headerEl = (this.headerEl = containerEl.createDiv({ cls: 'view-header' }));
		headerEl.createDiv({ cls: 'view-header-nav-buttons' });
		this.titleEl = headerEl
			.createDiv({ cls: 'view-header-title-container' })
			.createDiv({ cls: 'view-header-title' });
		this.titleEl.setAttr('contenteditable', 'true');
		this.actionsEl = headerEl.createDiv({ cls: 'view-actions' });
		this.modeButtonEl = this.addAction('lucide-book-open', '', () => {});
		this.contentEl = containerEl.createDiv({ cls: 'view-content' });
	}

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
		this.view.file = file;
		this.view.titleEl.setText(file && file.basename ? file.basename : '');
	}
	detach() {
		this.detached = true;
		let root = this.view && this.view.containerEl;
		while (root && root.parent) root = root.parent;
		this.detachedFromRoot = root || null;
	}
}
WorkspaceLeaf.instances = [];
WorkspaceLeaf.constructorThrows = false;
WorkspaceLeaf.openFileThrows = false;

const fallbackScopes = [];

class PopoverSuggest {
	constructor(app, scope) {
		this.app = app;
		this.isOpen = false;
		this.scope = new Scope(scope);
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

function isActive(el) {
	const doc = (el && el.ownerDocument) || global.document;
	return !!doc && doc.activeElement === el;
}

class AbstractInputSuggest extends PopoverSuggest {
	constructor(app, textInputEl) {
		super(app);
		this.textInputEl = textInputEl;
		this.limit = 100;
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

function resetScopes() {
	fallbackScopes.length = 0;
}

class Notice {
	constructor(message) { this.message = message; Notice.messages.push(message); }
}
Notice.messages = [];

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
	addSettingTab(tab) { this.settingTabs.push(tab); if (typeof tab.update === 'function') tab.update(); }
	async loadData() { return null; }
	async saveData() {}
}

const Platform = { isDesktopApp: true, isMobile: false, isDesktop: true, isMobileApp: false };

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
	static parseFromString(input) {
		return /^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(String(input).trim()) ? new DateValue(String(input).trim()) : null;
	}
}
DateValue.type = 'Date';
class LinkValue extends StringValue {
	constructor(app, data, sourcePath, display) {
		super(data);
		this.app = app;
		this.sourcePath = sourcePath;
		this.display = display || null;
	}
	toString() { return `[[${this.data}${this.display ? '|' + this.display : ''}]]`; }
	renderTo(el) { el.createSpan({ cls: 'internal-link', text: this.display ? String(this.display) : String(this.data) }); }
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
class ObjectValue extends Value {
	constructor(data) { super(); this.data = data; }
	toString() { return JSON.stringify(this.data); }
}
ObjectValue.type = 'Object';
NullValue.type = 'Null';
NullValue.value = new NullValue();

function getLinkpath(linktext) {
	return String(linktext).split('|')[0].split('#')[0].trim();
}

let appLanguage = 'en';
function getLanguage() { return appLanguage; }
function setLanguage(code) { appLanguage = code || 'en'; }

function setIcon(el, icon) { el.iconName = icon; }
function setTooltip(el, tooltip, options) {
	if (el && el.svg) throw new TypeError('stub: SVG 요소에는 툴팁이 뜨지 않는다 (코어 툴팁이 isShown() 을 부른다)');

	el.tooltip = tooltip;
	el.attrs['aria-label'] = tooltip;

	const opts = options || {};
	if (opts.placement && opts.placement !== 'bottom') el.attrs['data-tooltip-position'] = opts.placement;
	if (opts.classes) el.attrs['data-tooltip-classes'] = opts.classes.join(' ');
	if (opts.delay) el.attrs['data-tooltip-delay'] = String(opts.delay);
	if (opts.gap) el.attrs['data-tooltip-gap'] = String(opts.gap);
}

function parsePropertyId(propertyId) {
	const id = String(propertyId);
	const at = id.indexOf('.');
	if (at === -1) return { type: 'note', name: id };

	const type = id.slice(0, at);
	return type !== 'note' && type !== 'formula' && type !== 'file' ? { type: 'note', name: id } : { type, name: id.slice(at + 1) };
}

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
