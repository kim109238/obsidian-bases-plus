'use strict';
const Module = require('module');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PLUGIN_DIR = path.join(__dirname, '..', '..');
const ASSETS_DIR = path.join(__dirname, '.assets');
const OUT_DIR = path.join(__dirname, 'out');
const APP_CSS = path.join(ASSETS_DIR, 'app.css');
const OUR_CSS = path.join(PLUGIN_DIR, 'styles.css');
const BUNDLE = path.join(PLUGIN_DIR, 'main.js');

const stub = require(path.join(PLUGIN_DIR, 'test', 'obsidian-stub.cjs'));
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
	if (request === 'obsidian') return stub;
	return originalLoad.call(this, request, parent, isMain);
};

const { FakeEl, Modal, Menu } = stub;
global.document = { addEventListener() {}, removeEventListener() {} };
global.window = { setTimeout, clearTimeout, setInterval, clearInterval, document: global.document };

class StubValue {
	constructor(render) { this.render = render; }
	renderTo(el) { this.render(el); }
}
class StringValue extends StubValue {}
StringValue.type = 'String';
class NumberValue extends StubValue {}
NumberValue.type = 'Number';
class DateValue extends StubValue {}
DateValue.type = 'Date';
class FileValue extends StubValue {}
FileValue.type = 'File';
class ListValue extends StubValue {}
ListValue.type = 'List';
class NullValue extends StubValue {}
NullValue.type = 'Null';
class BooleanValue extends StubValue {}
BooleanValue.type = 'Boolean';

const text = (t) => Object.assign(new StringValue((el) => el.setText(t)), { toString: () => t });
const num = (n) => Object.assign(new NumberValue((el) => el.setText(String(n))), { toString: () => String(n) });
const date = (v) => Object.assign(
	new DateValue((el) => el.createEl('input', {
		cls: 'metadata-input metadata-input-text mod-date',
		attr: { type: 'date', value: v, step: 'any', disabled: true },
	})),
	{ toString: () => v }
);
const list = (items) =>
	Object.assign(
		new ListValue((el) => {
			const wrap = el.createDiv({ cls: 'value-list-container' });
			items.forEach((item, i) => {
				wrap.createSpan({ cls: 'value-list-element', text: item });
				if (i < items.length - 1) wrap.createSpan({ cls: 'value-list-gap', text: ', ' });
			});
		}),
		{ toString: () => items.join(', '), length: () => items.length, get: (i) => items[i] }
	);
const empty = () => Object.assign(new NullValue(() => {}), { toString: () => 'null' });
const bool = (on) => Object.assign(
  new BooleanValue((el) => el.createEl('input', { cls: 'metadata-input-checkbox', attr: { type: 'checkbox', checked: on, disabled: true } })),
  { toString: () => String(on) }
);
const link = (name) => new FileValue((el) => {
	el.addClass('markdown-rendered');
	el.createSpan({ cls: 'internal-link', text: name, attr: { 'data-href': name } });
});

const PROPS = ['file.name', 'note.status', 'note.due', 'note.priority'];
const DISPLAY = { 'note.매출': '매출', 'note.방문자': '방문자', 'note.날짜': '날짜', 'file.name': 'Name', 'note.status': 'Status', 'note.due': 'Due', 'note.priority': 'Priority', 'note.tags': 'Tags', 'note.시작': 'Start', 'note.종료': 'End' };
const ROWS = [
	['Note A', '진행중1', '2026-08-10', 2],
	['Note B', '대기2', '2026-08-21', 10],
	['Note C with a deliberately long title', '완료', '2026-09-01', 100],
];
const SPANS = [
	['2026-08-04', '2026-08-09'],
	['2026-08-07', '2026-08-08'],
	['2026-08-12', null],
];

function seedColumnWidths(containerEl, widths) {
	const heads = containerEl.findAll('bases-plus-th');
	widths.forEach((width, i) => {
		if (heads[i]) heads[i].offsetWidth = width;
	});

	for (const row of containerEl.findAll('bases-plus-row')) {
		const cells = row.findAll('bases-plus-cell');
		widths.forEach((width, i) => {
			if (cells[i]) cells[i].offsetWidth = width;
		});
	}
}

function makeEntries(count) {
	const rows = count
		? Array.from({ length: count }, (_, i) => {
				const row = ROWS[i % ROWS.length].slice();
				row[0] = `${row[0]} ${i + 1}`;
				return row;
		  })
		: ROWS;

	return rows.map(([name, status, due, priority], index) => ({
		file: { basename: name, name: `${name}.md`, path: `notes/${name}.md`, extension: 'md' },
		getValue: (prop) => ({
			'file.file': link(name),
			'note.시작': SPANS[index % SPANS.length][0] ? date(SPANS[index % SPANS.length][0]) : empty(),
			'note.종료': SPANS[index % SPANS.length][1] ? date(SPANS[index % SPANS.length][1]) : empty(),
			'note.status': text(status),
			'note.due': date(due),
			'note.priority': num(priority),
			'note.tags': list(['아주 긴 알약 내용이라 칸을 넘긴다', '검수 대기']),
			'note.짧은태그': list(['검수']),
			'note.빈날짜': empty(),
			'note.완료': bool(true),
			'note.빈체크': empty(),
		}[prop] || null),
	}));
}

function makeConfig(stored) {
	const data = Object.assign({}, stored);
	return {
		get: (key) => data[key],
		set: (key, value) => { if (value === null) delete data[key]; else data[key] = value; },
		getDisplayName: (prop) => DISPLAY[prop] || prop,
		getAsPropertyId: (key) => (typeof data[key] === 'string' && data[key] !== '' ? data[key] : null),
	};
}

async function mountView(stored, data, viewType, vault) {
	const exported = require(BUNDLE);
	const PluginClass = exported.default || exported;
	const app = {
		renderContext: {},
		vault: {
			getConfig: (k) => (k === 'propertiesInDocument' ? (vault && vault.propertiesInDocument) || 'visible' : undefined),
			getFileByPath: (path) => (vault ? vault.files[path] || null : null),
			cachedRead: async (file) => (vault && vault.contents ? vault.contents[file.path] || '' : ''),
			on: () => ({}),
			offref: () => {},
		},
		metadataTypeManager: {
			getPropertyInfo: (key) => ({
				name: key,
				widget: { 빈날짜: 'date', due: 'date', 시작: 'date', 종료: 'date', priority: 'number', tags: 'tags', 짧은태그: 'tags', status: 'text', 완료: 'checkbox', 빈체크: 'checkbox' }[key] || 'text',
			}),
		},
		fileManager: { async processFrontMatter() {}, async renameFile() {} },
		metadataCache: {
			resolvedLinks: (vault && vault.links) || {},
			getFileCache: (file) => (vault ? vault.caches[file?.path] || null : null),
			getFirstLinkpathDest: (link) => (vault ? vault.files['notes/' + link + '.md'] || vault.files[link] || null : null),
			fileToLinktext: (file) => file.basename,
			on: () => ({}),
			offref: () => {},
		},
		workspace: { on: () => ({}), offref: () => {}, trigger: () => {}, getLeaf: () => ({ openFile: async () => {} }) },
	};
	const plugin = new PluginClass(app, { id: 'bases-plus' });
	await plugin.onload();

	const containerEl = new FakeEl('div', 'bases-view');
	containerEl.setAttr('data-view-type', 'bases-plus-table');

	const registration = plugin.basesViews.find((item) => item.id === (viewType || 'bases-plus-table')).registration;
	if (viewType) containerEl.setAttr('data-view-type', viewType);

	const view = registration.factory({ app }, containerEl);
	view.config = makeConfig(stored);
	view.allProperties = PROPS;
	view.data = data;
	view.onDataUpdated();

	return { containerEl, view };
}

function kanbanEntries() {
	const rows = [
		['표 열 폭이 화면마다 어긋나는 것 고치기', '진행중', '2026-09-05', true],
		['모달에서 슬래시 커맨드가 새는 것', '진행중', '2026-09-08', false],
		['달력 태스크 날짜 규칙', '대기', '2026-09-12', false],
		['칸반 골격', '대기', null, false],
		['색표 아홉째', '완료', '2026-08-20', true],
	];

	return rows.map(([name, status, due, done]) => ({
		file: { basename: name, name: `${name}.md`, path: `notes/${name}.md`, extension: 'md', stat: { mtime: 0 } },
		getValue: (prop) =>
			({
				'file.file': link(name),
				'note.status': text(status),
				'note.due': due ? date(due) : empty(),
				'note.완료': bool(done),
			}[prop] || null),
	}));
}

const KANBAN_PROPS = ['file.name', 'note.due', 'note.완료'];

function kanbanGroups(entries) {
	const of = (status) => entries.filter((entry) => String(entry.getValue('note.status')) === status);

	return [
		{ key: text('진행중'), hasKey: () => true, entries: of('진행중') },
		{ key: text('대기'), hasKey: () => true, entries: of('대기') },
		{ key: text('완료'), hasKey: () => true, entries: of('완료') },
		{ key: text('보류'), hasKey: () => true, entries: [] },
	];
}

async function mountKanban(stored, groupBy) {
	const entries = kanbanEntries();
	const mounted = await mountView(
		Object.assign({ checkboxProperty: 'note.완료', listProperty: 'note.status' }, stored),
		{ data: entries, properties: KANBAN_PROPS, groupedData: kanbanGroups(entries) },
		'bases-plus-kanban'
	);

	mounted.view.config.groupBy = groupBy || { property: 'note.status', direction: 'ASC' };
	mounted.view.allProperties = KANBAN_PROPS;
	mounted.view.onDataUpdated();

	return mounted;
}

const TIMELINE_PROPS = ['file.name', 'note.status', 'note.시작', 'note.종료'];
const TIMELINE_STORED = { startDate: 'note.시작', endDate: 'note.종료' };

async function mountOutlinks(options) {
	const opts = options || {};
	const entries = makeEntries();
	const vault = {
		files: {
			'notes/코워크 이관 문서.md': { basename: '코워크 이관 문서', path: 'notes/코워크 이관 문서.md', extension: 'md' },
			'notes/측정 기준 정리.md': { basename: '측정 기준 정리', path: 'notes/측정 기준 정리.md', extension: 'md' },
			'notes/Note B.md': { basename: 'Note B', path: 'notes/Note B.md', extension: 'md' },
		},
		caches: {
			'notes/코워크 이관 문서.md': { frontmatter: { 시작: '2026-08-05', 종료: '2026-08-08' } },
			'notes/측정 기준 정리.md': { frontmatter: {} },
			'notes/Note B.md': { frontmatter: { 시작: '2026-08-12', 종료: '2026-08-14' } },
		},
		links: {
			'notes/Note A.md': {
				'notes/코워크 이관 문서.md': 1,
				'notes/측정 기준 정리.md': 1,
				'notes/Note B.md': 1,
			},
		},
	};

	if (opts.secondParent) vault.links['notes/Note C with a deliberately long title.md'] = { 'notes/Note B.md': 1 };

	const mounted = await mountView(
		Object.assign({ showOutlinks: true }, TIMELINE_STORED, opts.stored || {}),
		{ data: entries, properties: opts.properties || TIMELINE_PROPS, groupedData: opts.groupedData ? opts.groupedData(entries) : undefined },
		'bases-plus-timeline',
		vault
	);

	if (opts.groupBy) {
		mounted.view.config.groupBy = opts.groupBy;
		mounted.view.onDataUpdated();
	}

	if (opts.widths) {
		seedColumnWidths(mounted.containerEl, opts.widths);
		mounted.view.onDataUpdated();
	}

	if (opts.expand !== false) {
		const toggles = mounted.containerEl.findAll('bases-plus-tl-link-toggle').filter((el) => !el.hasClass('is-empty'));
		if (toggles.length === 0) throw new Error('연관 파일 화살표가 안 섰다 — 링크 그래프가 뷰에 안 닿았다');
		for (const toggleEl of opts.secondParent ? toggles : toggles.slice(0, 1)) toggleEl.dispatch('click', { button: 0 });
	}

	if (opts.scrollLeft) {
		const scrollEl = mounted.containerEl.find('bases-plus-timeline');
		scrollEl.scrollLeft = opts.scrollLeft;
		scrollEl.clientWidth = 883;
		scrollEl.dispatch('scroll');
		scrollEl.setAttr('data-scroll-left', String(opts.scrollLeft));
	}

	return mounted;
}

function outlinksGridOptions(extra) {
	return Object.assign({
		stored: { manualOrderEnabled: true, timelineLabelWidth: 520 },
		properties: ['file.name', 'note.시작', 'note.status', 'note.tags'],
		groupedData: (entries) => [
			{ key: text('진행중'), hasKey: () => true, entries: [entries[0], entries[1]] },
			{ key: text('완료'), hasKey: () => true, entries: [entries[2]] },
		],
		groupBy: { property: 'note.status', direction: 'ASC' },
		widths: [230, 125, 74, 78],
		secondParent: true,
	}, extra || {});
}

function wideEntries() {
	const spans = [['2026-06-02', '2026-06-20'], ['2026-08-04', '2026-09-12'], ['2026-10-05', null]];

	return makeEntries().map((entry, index) => {
		const span = spans[index % spans.length];
		const base = entry.getValue;
		entry.getValue = (prop) =>
			prop === 'note.시작'
				? span[0] ? date(span[0]) : empty()
				: prop === 'note.종료'
				? span[1] ? date(span[1]) : empty()
				: base(prop);
		return entry;
	});
}

const CALENDAR_PROPS = ['file.name'];
const CALENDAR_STORED = { startDate: 'note.시작', endDate: 'note.종료', itemsPerDay: '3' };

function calDay(day) {
	const now = new Date();
	const pad = (n) => (n < 10 ? `0${n}` : String(n));

	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(day)}`;
}

function calendarEntries() {
	const rows = [
		['1차 계획 완료 하기', 4, 9],
		['기획 시나리오', 12, 13],
		['업무 준비', 10, null],
		['측정 기준 정리', 20, null],
		['코워크 이관', 20, null],
		['릴리스 준비', 20, null],
		['열 구성 검토', 20, null],
		['회고', 20, null],
		['날짜 없는 노트', null, null],
		['알약 말줄임 표본', 11, null, '검토 대기 — 2차 확인 필요'],
	];

	return rows.map(([name, from, to, status]) => ({
		file: { basename: name, name: `${name}.md`, path: `notes/${name}.md`, extension: 'md', stat: { mtime: 0 } },
		getValue: (prop) =>
			({
				'file.file': link(name),
				'note.시작': from ? date(calDay(from)) : empty(),
				'note.종료': to ? date(calDay(to)) : empty(),
				'note.status': text(status || '진행중'),
				'note.due': date(calDay(Math.min(28, (to || from || 1) + 2))),
				'note.완료': bool(name.length % 2 === 0),
			}[prop] || null),
	}));
}

function calendarVault(entries, ends, tasks) {
	const host = entries[0].file;
	const contents = {};
	const caches = {};
	const { done, cancelled } = ends || { done: 16, cancelled: 17 };

	if (tasks) {
		contents[host.path] = tasks.join('\n');
		caches[host.path] = {
			listItems: tasks.map((line, at) => ({ task: /\[(.)\]/.exec(line)[1], position: { start: { line: at } } })),
		};
		const files = {};
		for (const entry of entries) files[entry.file.path] = entry.file;

		return { files, caches, contents };
	}

	contents[host.path] = [
		'# 업무',
		`- [ ] 측정 기준 정리 📅 ${calDay(14)}`,
		`- [x] 코워크 이관 📅 ${calDay(14)} ✅ ${calDay(done)}`,
		`- [-] 취소된 일 📅 ${calDay(14)} ❌ ${calDay(cancelled)}`,
	].join('\n');
	caches[host.path] = {
		listItems: [
			{ task: ' ', position: { start: { line: 1 } } },
			{ task: 'x', position: { start: { line: 2 } } },
			{ task: '-', position: { start: { line: 3 } } },
		],
	};

	const files = {};
	for (const entry of entries) files[entry.file.path] = entry.file;

	return { files, caches, contents };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 320));

async function mountCalendar(stored, properties, sample) {
	const entries = sample ? sample.entries : calendarEntries();
	const vault = calendarVault(entries, sample && sample.ends, sample && sample.tasks);
	const mounted = await mountView(
		Object.assign({}, CALENDAR_STORED, stored),
		{ data: entries, properties: properties || CALENDAR_PROPS },
		'bases-plus-calendar',
		vault
	);

	await settle();

	return mounted;
}

const README_TODAY = new Date(2026, 7, 13, 12);

async function atToday(today, body) {
	const Real = Date;
	const offset = today.getTime() - Real.now();
	class Shifted extends Real {
		constructor(...args) { if (args.length === 0) super(Real.now() + offset); else super(...args); }
		static now() { return Real.now() + offset; }
		static [Symbol.hasInstance](value) { return value instanceof Real; }
	}

	global.Date = Shifted;
	try { return await body(); } finally { global.Date = Real; }
}

const GRAPH_PROPS = ['file.name', 'note.날짜', 'note.매출', 'note.방문자'];
const GRAPH_STORED = {
	xProperty: 'note.날짜',
	yUnits: ['만원', '명'],
};
const GRAPH_MANY_Y = ['note.y1', 'note.y2', 'note.y3', 'note.y4', 'note.y5', 'note.y6', 'note.y7', 'note.y8', 'note.y9', 'note.y10'];
const GRAPH_STAGE_PLOT_HEIGHT = 209;

function graphStageWidth() {
	const found = process.argv.find((arg) => arg.startsWith('--width='));
	const px = found ? parseInt(found.slice('--width='.length), 10) : 900;

	return Math.max(120, (Number.isFinite(px) ? px : 900) - 17);
}

function graphEntries(count, seriesCount) {
	const rows = count || 8;
	const out = [];

	for (let i = 0; i < rows; i++) {
		const at = new Date(2026, 7, 1 + i * (rows > 20 ? 1 : 4));
		const pad = (n) => (n < 10 ? `0${n}` : String(n));
		const name = `Note ${i + 1}`;
		const values = {
			'file.file': link(name),
			'note.날짜': date(`${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`),
			'note.매출': i === 2 ? empty() : num(40 + i * 13 + (i % 3) * 7),
			'note.방문자': num(70 + ((i * 17) % 40)),
		};

		for (let s = 1; s <= (seriesCount || 0); s++) values[`note.y${s}`] = num(s * 12 + i * (s % 3));

		out.push({
			file: { basename: name, name: `${name}.md`, path: `notes/${name}.md`, extension: 'md', stat: { mtime: 0 } },
			getValue: (prop) => values[prop] || null,
		});
	}

	return out;
}

function graphNarrow() {
	const values = [70, 73, 71, 75, 72, 74, 70, 73];

	return values.map((y, i) => {
		const at = new Date(2026, 7, 1 + i * 4);
		const pad = (n) => (n < 10 ? `0${n}` : String(n));
		const name = `Note ${i + 1}`;

		return {
			file: { basename: name, name: `${name}.md`, path: `notes/${name}.md`, extension: 'md' },
			getValue: (prop) => ({
				'file.file': link(name),
				'file.name': text(name),
				'note.날짜': date(`${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`),
				'note.매출': num(y),
			})[prop] || empty(),
		};
	});
}

function graphNarrowOutliers() {
	return [200, 5].map((y, i) => {
		const at = new Date(2026, 7, 33 + i * 4);
		const pad = (n) => (n < 10 ? `0${n}` : String(n));
		const name = `Out ${i + 1}`;

		return {
			file: { basename: name, name: `${name}.md`, path: `notes/${name}.md`, extension: 'md' },
			getValue: (prop) => ({
				'file.file': link(name),
				'file.name': text(name),
				'note.날짜': date(`${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`),
				'note.매출': num(y),
			})[prop] || empty(),
		};
	});
}

async function mountGraph(stored, entries, plotHeight, properties) {
	const mounted = await mountView(
		Object.assign({}, GRAPH_STORED, stored),
		{ data: entries || graphEntries(), properties: properties || GRAPH_PROPS },
		'bases-plus-graph'
	);

	const plotEl = mounted.containerEl.find('bases-plus-graph-plot');
	if (plotEl) {
		plotEl.clientWidth = graphStageWidth();
		plotEl.clientHeight = plotHeight || GRAPH_STAGE_PLOT_HEIGHT;
		mounted.view.onDataUpdated();
	}

	return mounted;
}

async function mountGroupedTable() {
	const entries = makeEntries();
	const mounted = await mountView(
		{ rowLimit: 'group-top', groupSize: '1', collapsedGroups: ['완료'] },
		{
			data: entries,
			properties: PROPS,
			groupedData: [
				{ key: text('진행중'), hasKey: () => true, entries: [entries[0], entries[1]] },
				{ key: text('완료'), hasKey: () => true, entries: [entries[2]] },
			],
		}
	);
	mounted.view.config.groupBy = { property: 'note.status', direction: 'ASC' };
	mounted.view.onDataUpdated();

	return mounted;
}

const README_TABLE_WIDTHS = [97, 74, 125];

const MODES = {
	async table() {
		const entries = makeEntries();
		const { containerEl } = await mountView({}, { data: entries, properties: PROPS });
		return serialize(containerEl);
	},

	async paged() {
		const entries = makeEntries(7);
		const { containerEl } = await mountView(
			{ rowLimit: 'pages', pageSize: '3' },
			{ data: entries, properties: PROPS }
		);
		return serialize(containerEl);
	},

	async pagerEdit() {
		const entries = makeEntries(7);
		const { containerEl } = await mountView(
			{ rowLimit: 'pages', pageSize: '3' },
			{ data: entries, properties: PROPS }
		);
		containerEl.find('bases-plus-pager-page').dispatch('click', { button: 0 });
		return serialize(containerEl);
	},

	async ordering() {
		const entries = makeEntries();
		const { containerEl } = await mountView(
			{ manualOrderEnabled: true },
			{ data: entries, properties: PROPS }
		);
		return serialize(containerEl);
	},

	async sized() {
		const entries = makeEntries();
		const columnSize = { 'file.name': 400, 'note.status': 300, 'note.due': 300, 'note.priority': 200 };
		const { containerEl } = await mountView({ columnSize }, { data: entries, properties: PROPS });
		return serialize(containerEl);
	},

	async sizedGap() {
		const entries = makeEntries();
		const columnSize = { 'file.name': 150, 'note.status': 100, 'note.due': 120, 'note.priority': 80 };
		const { containerEl } = await mountView({ columnSize }, { data: entries, properties: PROPS });
		return serialize(containerEl);
	},

	async editing() {
		const entries = makeEntries();
		const properties = PROPS.concat(['note.tags', 'note.빈날짜', 'note.완료', 'note.빈체크', 'formula.calc']);
		const { containerEl } = await mountView({}, { data: entries, properties });
		const rows = containerEl.findAll('bases-plus-row');
		const click = (row, col) =>
			rows[row].findAll('bases-plus-cell')[col].dispatch('click', { target: { closest: () => null }, button: 0 });

		click(0, 1);
		click(1, 3);
		click(2, 4);
		click(0, 5);

		return serialize(containerEl);
	},

	async autoWidth() {
		const entries = makeEntries();
		const { containerEl, view } = await mountView({}, { data: entries, properties: PROPS });
		seedColumnWidths(containerEl, [230, 74, 125, 78]);
		view.onDataUpdated();

		return serialize(containerEl);
	},

	async autoWidthSingle() {
		const entries = makeEntries();
		const { containerEl, view } = await mountView({}, { data: entries, properties: ['file.name'] });
		seedColumnWidths(containerEl, [230]);
		view.onDataUpdated();

		return serialize(containerEl);
	},

	async chips() {
		const entries = makeEntries();
		const { containerEl } = await mountView({}, {
			data: entries,
			properties: ['file.name', 'note.tags', 'note.짧은태그'],
		});
		return serialize(containerEl);
	},

	async chipsEditing() {
		const entries = makeEntries();
		const { containerEl } = await mountView({}, {
			data: entries,
			properties: ['file.name', 'note.tags', 'note.짧은태그'],
		});
		const cell = containerEl.findAll('bases-plus-row')[0].findAll('bases-plus-cell')[1];
		cell.findAll('multi-select-pill')[0].dispatch('dblclick');

		return serialize(containerEl);
	},

	async groupMove() {
		const entries = makeEntries();
		const { containerEl, view } = await mountView(
			{ manualOrderEnabled: true },
			{
				data: entries,
				properties: PROPS,
				groupedData: [
					{ key: text('진행중'), hasKey: () => true, entries: [entries[0], entries[1]] },
					{ key: text('완료'), hasKey: () => true, entries: [entries[2]] },
				],
			}
		);
		view.config.groupBy = { property: 'note.status', direction: 'ASC' };
		view.onDataUpdated();

		containerEl.findAll('bases-plus-row')[0].addClass('is-being-dragged');
		containerEl.findAll('bases-plus-group-heading')[1].addClass('is-drop-target');

		return serialize(containerEl);
	},

	async grouped() {
		const { containerEl } = await mountGroupedTable();
		return serialize(containerEl);
	},

	async tableReadme() {
		const { containerEl, view } = await mountGroupedTable();
		seedColumnWidths(containerEl, README_TABLE_WIDTHS);
		view.onDataUpdated();

		return serializeWithGlyphs(containerEl);
	},

	async groupedPaged() {
		const entries = makeEntries();
		const { containerEl, view } = await mountView(
			{ rowLimit: 'pages', pageSize: '2' },
			{
				data: entries,
				properties: PROPS,
				groupedData: [
					{ key: text('진행중'), hasKey: () => true, entries: [entries[0], entries[1]] },
					{ key: text('완료'), hasKey: () => true, entries: [entries[2]] },
				],
			}
		);
		view.config.groupBy = { property: 'note.status', direction: 'ASC' };
		view.onDataUpdated();
		return serialize(containerEl);
	},

	async groupOrdering() {
		const entries = makeEntries();
		const { containerEl, view } = await mountView(
			{ groupOrderEnabled: true },
			{
				data: entries,
				properties: PROPS,
				groupedData: [
					{ key: text('진행중'), hasKey: () => true, entries: [entries[0], entries[1]] },
					{ key: text('완료'), hasKey: () => true, entries: [entries[2]] },
				],
			}
		);
		view.config.groupBy = { property: 'note.status', direction: 'ASC' };
		view.onDataUpdated();
		return serialize(containerEl);
	},

	async valueOrder() {
		const entries = makeEntries();
		const properties = PROPS.concat(['note.tags']);
		const { containerEl } = await mountView({}, { data: entries, properties });

		const headerEl = containerEl.findAll('bases-plus-th')[properties.length - 1];
		headerEl.dispatch('contextmenu', { target: { closest: () => null }, button: 2 });

		const menu = Menu.instances[Menu.instances.length - 1];
		if (!menu || menu.items.length === 0) throw new Error('열 메뉴가 안 떴다 — 목록 타입 판정을 확인하라');
		menu.items[0].click();

		const modal = Modal.instances[Modal.instances.length - 1];
		if (!modal) throw new Error('값 순서 대화상자가 안 열렸다');

		modal.closeButtonEl.createSpan({ cls: 'mock-close-icon' });

		return serialize(modal.containerEl);
	},

	async _modalPage(setting) {
		const entries = makeEntries();
		entries[0].file = { basename: 'Demo', name: 'Demo.base', path: 'Demo.base', extension: 'base' };
		const vault = { files: {}, contents: {}, propertiesInDocument: setting || 'visible' };
		const { containerEl } = await mountView({}, { data: [entries[0]], properties: PROPS }, undefined, vault);

		containerEl.find('bases-plus-cell').dispatch('click', { target: { closest: () => ({}) }, button: 0 });
		await new Promise((resolve) => setImmediate(resolve));

		const modal = Modal.instances[Modal.instances.length - 1];
		if (!modal) throw new Error('모달이 안 열렸다 — 열기 경로를 확인하라');

		modal.closeButtonEl.createSpan({ cls: 'mock-close-icon' });
		const contentEl = modal.contentEl.find('view-content');
		if (contentEl) contentEl.createDiv({ cls: 'mock-editor', text: '(노트 편집기 자리)' });

		return serialize(modal.containerEl);
	},

	async modal() {
		return MODES._modalPage('visible');
	},

	async modalNotice() {
		return MODES._modalPage('hidden');
	},

	async modalLayers() {
		const modalHtml = await MODES._modalPage('visible');
		const box = (left, top, width, height) => `left:${left}px;top:${top}px;width:${width}px;height:${height}px;`;

		return [
			`<div class="menu bases-toolbar-menu" data-layer="menuBefore" style="${box(40, 120, 160, 120)}"><div class="menu-scroll">먼저 열린 메뉴</div></div>`,
			modalHtml,
			`<div class="menu bases-toolbar-menu" data-layer="toolbarMenu" style="${box(620, 90, 220, 260)}"><div class="menu-scroll">속성 · 정렬 · 필터</div></div>`,
			`<div class="popover hover-popover bases-new-item-popover" data-layer="newItemPopover" style="${box(260, 220, 240, 160)}"><div class="markdown-embed">새 항목</div></div>`,
			`<div class="tooltip bases-filter-query-message" data-layer="newItemMessage" style="${box(300, 420, 200, 40)}transform:none;">필터에 걸러졌다</div>`,
			`<div class="menu" data-layer="coreMenu" style="${box(90, 300, 140, 90)}"><div class="menu-scroll">코어 메뉴</div></div>`,
			`<div class="suggestion-container" data-layer="suggestion" style="${box(560, 400, 180, 80)}">제안 목록</div>`,
			`<div class="tooltip" data-layer="tooltip" style="${box(120, 470, 120, 30)}transform:none;">툴팁</div>`,
			`<div class="modal-container mod-dim" data-layer="laterModal"><div class="modal-bg"></div><div class="modal" style="width:300px;height:200px;"><div class="modal-content">나중에 열린 모달</div></div></div>`,
		].join('');
	},

	async embed() {
		const entries = makeEntries();
		const { containerEl } = await mountView({}, { data: entries, properties: PROPS });

		return `<div class="lab">NATIVE 임베드</div>` +
			`<div class="block-language-base">${nativeMock()}</div>` +
			`<div class="lab">OURS 임베드</div>` +
			`<div class="block-language-base">${serialize(containerEl)}</div>`;
	},

	async calendar() {
		const { containerEl } = await mountCalendar({ showTasks: true });
		return serialize(containerEl);
	},

	async calendarReadme() {
		return atToday(README_TODAY, async () => {
			const entries = calendarEntries().filter((entry) => entry.file.basename !== '알약 말줄임 표본');
			const { containerEl } = await mountCalendar({ showTasks: true }, undefined, { entries, ends: { done: 14, cancelled: 14 } });

			return serializeWithGlyphs(containerEl);
		});
	},

	async calendarPlain() {
		const { containerEl } = await mountCalendar({}, ['file.name']);
		return serialize(containerEl);
	},

	async calendarExpanded() {
		const { containerEl } = await mountCalendar({ showTasks: true });
		const more = containerEl
			.findAll('bases-plus-cal-more')
			.filter((el) => el.style.display !== 'none')[0];
		if (more) more.dispatch('click');

		return serialize(containerEl);
	},

	async calendarWeek() {
		const { containerEl } = await mountCalendar({ showTasks: true, calendarView: 'week' });
		return serialize(containerEl);
	},

	async calendarStates() {
		const { containerEl } = await mountCalendar(
			{
				showTasks: true,
				checkboxProperty: 'note.완료',
				listProperty: 'note.status',
				colorBy: 'note.status',
				showEmptyProperties: true,
			},
			['file.name', 'note.tags', 'note.status', 'note.완료', 'note.due', 'note.priority']
		);
		const today = containerEl.findAll('bases-plus-cal-day').filter((el) => el.hasClass('is-today'))[0];
		if (today) today.addClass('is-weekend');
		containerEl.find('bases-plus-calendar').addClass('is-wrap');

		return serialize(containerEl);
	},

	async calendarProgress() {
		const { containerEl } = await mountCalendar({
			showTasks: 'both',
			checkboxProperty: 'note.status',
			listProperty: 'note.due',
			inProgressProperty: 'note.status',
			inProgressValue: '진행중',
		});

		return serialize(containerEl);
	},

	async calendarTaskSpans() {
		return atToday(README_TODAY, async () => {
			const entries = calendarEntries().filter((entry) => entry.file.basename === '기획 시나리오');
			const tasks = [
				'# 업무',
				`- [ ] 이어진 할 일 🛫 ${calDay(10)} 📅 ${calDay(12)}`,
				`- [x] 끝낸 막대 🛫 ${calDay(10)} 📅 ${calDay(12)} ✅ ${calDay(12)}`,
				`- [x] 늦게 끝낸 일 🛫 ${calDay(11)} 📅 ${calDay(12)} ✅ ${calDay(14)}`,
				`- [-] 취소한 일 🛫 ${calDay(10)} ❌ ${calDay(12)}`,
				`- [x] 하루에 끝낸 일 ✅ ${calDay(13)}`,
				`- [x] 주를 넘긴 완료 🛫 ${calDay(13)} ✅ ${calDay(18)}`,
			].filter((line) => line.startsWith('- '));
			const stored = { showTasks: 'both', itemsPerDay: '8' };
			const off = await mountCalendar(stored, ['file.name'], { entries, tasks });
			const on = await mountCalendar(Object.assign({ taskDoneFromStart: true }, stored), ['file.name'], { entries, tasks });

			return `<div class="lab">Completed tasks from start — 끔(기본)</div>${serializeWithGlyphs(off.containerEl)}` +
				`<div class="lab">Completed tasks from start — 켬</div>${serializeWithGlyphs(on.containerEl)}`;
		});
	},

	async calendarTasksOnly() {
		const { containerEl } = await mountCalendar({ showTasks: 'tasks' });
		return serialize(containerEl);
	},

	async progressPair() {
		const stored = { inProgressProperty: 'note.status', inProgressValue: '진행중' };
		const entries = makeEntries().map((entry, index) =>
			index === 2
				? Object.assign({}, entry, {
						getValue: (prop) => (prop === 'note.status' ? text('진행중') : entry.getValue(prop)),
				  })
				: entry
		);
		const timeline = await mountView(
			Object.assign({ timelineUnit: 'week' }, TIMELINE_STORED, stored),
			{ data: entries, properties: TIMELINE_PROPS },
			'bases-plus-timeline'
		);
		const calendar = await mountCalendar(stored, ['file.name']);

		return `<div class="lab">타임라인 — 종료가 없는 진행중 항목이 오늘까지</div><div class="view-content stage">${serialize(timeline.containerEl)}</div>` +
			`<div class="lab">달력 — 같은 규칙·같은 키</div><div class="view-content stage mod-auto">${serialize(calendar.containerEl)}</div>`;
	},

	async kanban() {
		const { containerEl } = await mountKanban({});
		return serialize(containerEl);
	},

	async kanbanReadme() {
		const entries = kanbanEntries();
		const properties = ['file.name', 'note.due'];
		const mounted = await mountView({ checkboxProperty: 'note.완료' }, { data: entries, properties, groupedData: kanbanGroups(entries) }, 'bases-plus-kanban');
		mounted.view.config.groupBy = { property: 'note.status', direction: 'ASC' };
		mounted.view.allProperties = properties;
		mounted.view.onDataUpdated();

		const plus = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="svg-icon lucide-plus"><path d="M5 12h14"></path><path d="M12 5v14"></path></svg>';
		return serialize(mounted.containerEl).replace(/(class="bases-plus-group-add[^"]*"[^>]*>)<svg class="svg-icon"><\/svg>/g, `$1${plus}`);
	},

	async kanbanEditing() {
		const board = (label, html) =>
			`<div class="lab">${label}</div><div class="block-language-base"><div class="bases-embed" style="width:880px">${html}</div></div>`;
		const glyph = await mountKanban({ listProperty: 'note.완료', checkboxProperty: null });
		const glyphHtml = serialize(glyph.containerEl);
		const picking = await mountKanban({});
		picking.containerEl.findAll('bases-plus-kb-card')[0].find('bases-plus-cal-item-pill').dispatch('click');
		const pickingHtml = serialize(picking.containerEl);
		const typing = await mountKanban({});
		typing.containerEl.findAll('bases-plus-kb-card')[1].findAll('bases-plus-cal-prop-value')[0].dispatch('click');
		const typingHtml = serialize(typing.containerEl);

		return board('Editable property = 체크박스 속성 → 글리프', glyphHtml) +
			board('값 알약을 누름 → 알약 자리에 새 값 칸(목록은 코어 제안 창이라 여기 안 그려진다)', pickingHtml) +
			board('속성 줄(기한)을 누름 → 그 자리 입력', typingHtml);
	},

	async kanbanDragging() {
		const { containerEl } = await mountKanban({ columnColors: { 진행중: 1, 대기: 8, 완료: 4 } });
		for (const column of containerEl.findAll('bases-plus-kb-column')) {
			const card = column.find('bases-plus-kb-card');
			if (card && column.hasClass('is-colored')) card.addClass('is-being-dragged');
		}
		return serialize(containerEl);
	},

	async kanbanHeights() {
		const parts = [];
		for (const [height, label] of [['compact', 'Compact'], ['medium', 'Medium (default)'], ['large', 'Large']]) {
			const { containerEl } = await mountKanban({ cardHeight: height, columnColors: { 진행중: 1, 대기: 8, 완료: 4 } });
			parts.push(`<div class="lab">Card height — ${label}</div><div class="block-language-base"><div class="bases-embed" style="width:960px">${serialize(containerEl)}</div></div>`);
		}
		return parts.join('');
	},

	async kanbanLook() {
		const board = (label, html) =>
			`<div class="lab">${label}</div><div class="block-language-base"><div class="bases-embed" style="width:960px">${html}</div></div>`;
		const columnColors = { 진행중: 1, 대기: 8, 완료: 4 };
		const plain = await mountKanban({ columnColors });
		const plainHtml = serialize(plain.containerEl);
		const byStatus = await mountKanban({ columnColors, colorBy: 'note.status' });

		return board('열 색 — 파랑 · 노랑 · 보라 · 안 칠함', plainHtml) +
			board('같은 열 색 + 저장된 Color by(status)', serialize(byStatus.containerEl));
	},

	async kanbanColors() {
		const { containerEl } = await mountKanban({ columnColors: { 진행중: 2, 완료: 3 } });
		const columns = containerEl.findAll('bases-plus-kb-column');
		columns[1].find('bases-plus-kb-palette').dispatch('click');
		return serialize(containerEl);
	},

	async kanbanTitles() {
		const parts = [];
		for (const [lines, label] of [['one', 'One line'], ['two', 'Two lines (default)'], ['all', 'Full title']]) {
			const { containerEl } = await mountKanban({ titleLines: lines });
			parts.push(`<div class="lab">Title lines — ${label}</div><div class="block-language-base"><div class="bases-embed" style="width:880px">${serialize(containerEl)}</div></div>`);
		}
		return parts.join('');
	},

	async kanbanLocked() {
		const { containerEl } = await mountKanban({}, { property: 'formula.구분', direction: 'ASC' });
		return serialize(containerEl);
	},

	async kanbanEmbed() {
		const { containerEl } = await mountKanban({});

		return `<div class="lab">노트 임베드 — 본문 폭 700px</div>` +
			`<div class="block-language-base"><div class="bases-embed" style="width:700px">${serialize(containerEl)}</div></div>`;
	},

	async calendarPicker() {
		const { containerEl } = await mountCalendar({});
		containerEl.find('bases-plus-cal-period').dispatch('click');
		const modal = Modal.instances[Modal.instances.length - 1];

		return `<div class="modal-container mod-dim"><div class="modal-bg"></div>${serialize(modal.modalEl)}</div>`;
	},

	async calendarEmbed() {
		const { containerEl } = await mountCalendar({});

		return `<div class="lab">임베드 — 높이 260px</div>` +
			`<div class="block-language-base"><div class="bases-embed" style="height:260px">${serialize(containerEl)}</div></div>`;
	},

	async timelineOutlinks() {
		const { containerEl } = await mountOutlinks();
		return serialize(containerEl);
	},

	async timelineOutlinksEmbed() {
		const { containerEl } = await mountOutlinks();
		return `<div class="lab">OURS 임베드 — 연관 파일 펼침</div>` +
			`<div class="block-language-base">${serialize(containerEl)}</div>`;
	},

	async timelineOutlinksGrid() {
		const { containerEl } = await mountOutlinks(outlinksGridOptions());
		return serialize(containerEl);
	},

	async timelineOutlinksGridScrolled() {
		const { containerEl } = await mountOutlinks(outlinksGridOptions({ scrollLeft: 900 }));
		return serialize(containerEl);
	},

	async timelineOutlinksTinted() {
		const { containerEl } = await mountOutlinks({ stored: { defaultColor: 5 } });
		return serialize(containerEl);
	},

	async timelineOutlinksEmbedCollapsed() {
		const { containerEl } = await mountOutlinks({ expand: false });
		return `<div class="lab">OURS 임베드 — 접힘(기본)</div>` +
			`<div class="block-language-base">${serialize(containerEl)}</div>`;
	},

	async timeline() {
		const entries = makeEntries();
		const { containerEl } = await mountView(
			TIMELINE_STORED,
			{ data: entries, properties: TIMELINE_PROPS },
			'bases-plus-timeline'
		);
		return serialize(containerEl);
	},

	async timelineWide() {
		const entries = wideEntries();
		const { containerEl } = await mountView(
			TIMELINE_STORED,
			{ data: entries, properties: TIMELINE_PROPS },
			'bases-plus-timeline'
		);
		return serialize(containerEl);
	},

	async timelineScrolled() {
		const entries = wideEntries();
		const { containerEl } = await mountView(
			TIMELINE_STORED,
			{ data: entries, properties: TIMELINE_PROPS },
			'bases-plus-timeline'
		);

		const scrollEl = containerEl.find('bases-plus-timeline');
		scrollEl.scrollLeft = 400;
		scrollEl.clientWidth = 883;
		scrollEl.dispatch('scroll');
		scrollEl.setAttr('data-scroll-left', '400');

		return serialize(containerEl);
	},

	async timelineScrolledGroup() {
		const entries = wideEntries();
		const { containerEl, view } = await mountView(
			TIMELINE_STORED,
			{
				data: entries,
				properties: TIMELINE_PROPS,
				groupedData: [
					{ key: text('진행중'), hasKey: () => true, entries: [entries[0], entries[1]] },
					{ key: text('완료'), hasKey: () => true, entries: [entries[2]] },
				],
			},
			'bases-plus-timeline'
		);
		view.config.groupBy = { property: 'note.status', direction: 'ASC' };
		view.onDataUpdated();

		const scrollEl = containerEl.find('bases-plus-timeline');
		scrollEl.scrollLeft = 400;
		scrollEl.clientWidth = 883;
		scrollEl.dispatch('scroll');
		scrollEl.setAttr('data-scroll-left', '400');

		return serialize(containerEl);
	},

	async timelineRegression() {
		const entries = makeEntries(24);
		const { containerEl, view } = await mountView(
			Object.assign({ groupOrderEnabled: true }, TIMELINE_STORED),
			{
				data: entries,
				properties: TIMELINE_PROPS,
				groupedData: [
					{ key: text('진행중'), hasKey: () => true, entries: entries.filter((_, i) => i % 3 === 0) },
					{ key: text('대기'), hasKey: () => true, entries: entries.filter((_, i) => i % 3 === 1) },
					{ key: text('완료'), hasKey: () => true, entries: entries.filter((_, i) => i % 3 === 2) },
				],
			},
			'bases-plus-timeline'
		);
		view.config.groupBy = { property: 'note.status', direction: 'ASC' };
		view.onDataUpdated();
		view.onDataUpdated();
		view.onDataUpdated();

		return serialize(containerEl);
	},

	async timelineGroupOrder() {
		const entries = makeEntries();
		const { containerEl, view } = await mountView(
			Object.assign({ groupOrderEnabled: true }, TIMELINE_STORED),
			{
				data: entries,
				properties: TIMELINE_PROPS,
				groupedData: [
					{ key: text('진행중'), hasKey: () => true, entries: [entries[0], entries[1]] },
					{ key: text('완료'), hasKey: () => true, entries: [entries[2]] },
				],
			},
			'bases-plus-timeline'
		);
		view.config.groupBy = { property: 'note.status', direction: 'ASC' };
		view.onDataUpdated();

		const headings = containerEl.findAll('bases-plus-group-heading').filter((el) => el.style.display !== 'none');
		if (headings[1]) headings[1].addClass('is-being-dragged');

		return serialize(containerEl);
	},

	async timelineWeek() {
		const entries = wideEntries();
		const { containerEl } = await mountView(
			Object.assign({ timelineUnit: 'week' }, TIMELINE_STORED),
			{ data: entries, properties: TIMELINE_PROPS },
			'bases-plus-timeline'
		);
		return serialize(containerEl);
	},

	async timelineWeekWide() {
		const entries = wideEntries();
		const { containerEl } = await mountView(
			Object.assign({ timelineUnit: 'week-wide' }, TIMELINE_STORED),
			{ data: entries, properties: TIMELINE_PROPS },
			'bases-plus-timeline'
		);
		return serialize(containerEl);
	},

	async timelineFill() {
		const entries = makeEntries();
		const { containerEl, view } = await mountView(
			TIMELINE_STORED,
			{ data: entries, properties: TIMELINE_PROPS },
			'bases-plus-timeline'
		);

		containerEl.find('bases-plus-timeline').clientWidth = 1400;
		view.onDataUpdated();

		return serialize(containerEl);
	},

	async timelineOrdering() {
		const entries = wideEntries();
		const { containerEl } = await mountView(
			Object.assign({ manualOrderEnabled: true }, TIMELINE_STORED),
			{ data: entries, properties: TIMELINE_PROPS },
			'bases-plus-timeline'
		);

		const scrollEl = containerEl.find('bases-plus-timeline');
		scrollEl.scrollLeft = 400;
		scrollEl.clientWidth = 883;
		scrollEl.dispatch('scroll');
		scrollEl.setAttr('data-scroll-left', '400');

		return serialize(containerEl);
	},

	async timelineColorModal() {
		const entries = makeEntries();
		const { containerEl } = await mountView(
			Object.assign({ colorBy: 'note.status' }, TIMELINE_STORED),
			{ data: entries, properties: TIMELINE_PROPS },
			'bases-plus-timeline'
		);

		const toolEls = containerEl.findAll('bases-plus-tl-tool');
		toolEls[3].dispatch('click', { button: 0 });

		const modal = Modal.instances[Modal.instances.length - 1];
		if (!modal) throw new Error('색 대화상자가 안 열렸다');
		modal.closeButtonEl.createSpan({ cls: 'mock-close-icon' });

		return serialize(modal.containerEl);
	},

	async timelineColor() {
		const entries = makeEntries();
		const { containerEl } = await mountView(
			Object.assign({ colorBy: 'note.status' }, TIMELINE_STORED),
			{ data: entries, properties: TIMELINE_PROPS },
			'bases-plus-timeline'
		);
		return serialize(containerEl);
	},

	async timelineDefault() {
		const entries = makeEntries();
		const { containerEl } = await mountView(
			TIMELINE_STORED,
			{ data: entries, properties: TIMELINE_PROPS },
			'bases-plus-timeline'
		);
		return serialize(containerEl);
	},

	async timelineDefaultPicked() {
		const entries = makeEntries();
		const { containerEl } = await mountView(
			Object.assign({ defaultColor: '#8b5cf6' }, TIMELINE_STORED),
			{ data: entries, properties: TIMELINE_PROPS },
			'bases-plus-timeline'
		);
		return serialize(containerEl);
	},

	async colorPair() {
		const entries = makeEntries();
		const timeline = await mountView(
			Object.assign({ defaultColor: 5 }, TIMELINE_STORED),
			{ data: entries, properties: TIMELINE_PROPS },
			'bases-plus-timeline'
		);
		const calendar = await mountCalendar({ defaultColor: 5 }, ['file.name']);

		return `<div class="lab">타임라인 — 기본 색(팔레트 5)</div><div class="view-content stage">${serialize(timeline.containerEl)}</div>` +
			`<div class="lab">달력 — 같은 기본 색</div><div class="view-content stage mod-auto">${serialize(calendar.containerEl)}</div>`;
	},

	async timelineGrouped() {
		const entries = makeEntries();
		const { containerEl, view } = await mountView(
			TIMELINE_STORED,
			{
				data: entries,
				properties: TIMELINE_PROPS,
				groupedData: [
					{ key: text('진행중'), hasKey: () => true, entries: [entries[0], entries[1]] },
					{ key: text('완료'), hasKey: () => true, entries: [entries[2]] },
				],
			},
			'bases-plus-timeline'
		);
		view.config.groupBy = { property: 'note.status', direction: 'ASC' };
		view.onDataUpdated();
		return serialize(containerEl);
	},

	async graph() {
		const { containerEl } = await mountGraph({});
		return serialize(containerEl);
	},

	async graphRangeZero() {
		const { containerEl } = await mountGraph({}, graphNarrow());
		return serialize(containerEl);
	},

	async graphRangeData() {
		const { containerEl } = await mountGraph({ yRange: 'data' }, graphNarrow());
		return serialize(containerEl);
	},

	async graphRangeManual() {
		const entries = graphNarrow().concat(graphNarrowOutliers());
		const { containerEl } = await mountGraph({ yRange: 'manual', yMin: '68', yMax: '78' }, entries);
		return serialize(containerEl);
	},

	async graphSized() {
		const { containerEl } = await mountGraph({ plotHeight: '120' }, graphNarrow(), 120);
		return serialize(containerEl);
	},

	async graphDense() {
		const { containerEl } = await mountGraph({}, graphEntries(400));
		return serialize(containerEl);
	},

	async graphSeries() {
		const { containerEl } = await mountGraph(
			{ yUnits: [] },
			graphEntries(6, GRAPH_MANY_Y.length),
			null,
			['note.날짜'].concat(GRAPH_MANY_Y)
		);
		return serialize(containerEl);
	},

	async graphEmbed() {
		const { containerEl } = await mountGraph({}, graphEntries(6), 500);
		return `<div class="lab">OURS 임베드</div><div class="block-language-base bases-embed">${serialize(containerEl)}</div>`;
	},

	async graphWindow() {
		const { containerEl, view } = await mountGraph({ xWindow: '30' }, graphEntries(90));
		const rail = containerEl.find('bases-plus-graph-rail');
		const track = containerEl.find('bases-plus-graph-rail-track');

		rail.clientWidth = graphStageWidth() - 36 - 8;
		track.offsetWidth = Math.round(parseFloat(track.style.width || '0'));
		view.onDataUpdated();
		track.offsetWidth = Math.round(parseFloat(track.style.width || '0'));
		rail.setAttr('data-scroll-left', String(Math.max(0, track.offsetWidth - rail.clientWidth)));

		return serialize(containerEl);
	},

	async graphLegendOff() {
		const { containerEl } = await mountGraph({});
		containerEl.find('bases-plus-graph-legend-item').dispatch('click');
		return serialize(containerEl);
	},

	async graphEmpty() {
		const { containerEl } = await mountGraph({ xProperty: null }, null, null, []);
		return serialize(containerEl);
	},

	async compare() {
		return `<div class="lab">NATIVE (구조·좌표 재현)</div><div class="view-content stage">${nativeMock()}</div>` +
			`<div class="lab">OURS</div><div class="view-content stage">${await MODES.table()}</div>`;
	},
};

function nativeMock() {
	const widths = [353, 177, 177, 176];
	const xs = [];
	widths.reduce((acc, w) => (xs.push(acc), acc + w), 0);
	const total = widths.reduce((a, b) => a + b, 0);

	const head = widths.map((w, i) =>
		`<div class="bases-td" style="inset-inline-start:${xs[i]}px;width:${w}px">` +
		`<div class="bases-table-header"><div class="bases-table-header-label">` +
		`<div class="bases-table-header-icon"></div>` +
		`<div class="bases-table-header-name">${DISPLAY[PROPS[i]]}</div></div></div>` +
		`<div class="bases-table-header-resizer"></div></div>`
	).join('');

	const body = ROWS.map((row, r) =>
		`<div class="bases-tr" style="top:${r * 30}px;width:${total}px">` +
		row.map((cell, i) =>
			`<div class="bases-td" style="inset-inline-start:${xs[i]}px;width:${widths[i]}px">` +
			`<div class="bases-table-cell"><div class="bases-rendered-value">${
				i === 0 ? `<span class="internal-link">${cell}</span>` : cell
			}</div></div></div>`
		).join('') + `</div>`
	).join('');

	return `<div class="bases-view" data-view-type="table"><div class="bases-table-container">` +
		`<div class="bases-table" style="width:${total}px;height:${(ROWS.length + 1) * 30}px">` +
		`<div class="bases-thead">${head}</div>` +
		`<div class="bases-tbody" style="height:${ROWS.length * 30}px">${body}</div>` +
		`</div></div></div>`;
}

function buildPage(bodyHtml, opts) {
	const modalModes = opts.mode === 'modal' || opts.mode === 'valueOrder' || opts.mode === 'timelineColorModal' || opts.mode === 'calendarPicker';
	const bodyLevel = opts.mode === 'modalLayers';
	const stage = opts.mode === 'compare' || opts.mode === 'colorPair' || opts.mode === 'progressPair' || modalModes || bodyLevel || opts.mode === 'embed' ? '' :
		`<div class="view-content stage">${bodyHtml}</div>`;
	const inner = bodyLevel ? '' : stage || bodyHtml;

	return `<!doctype html>
<html><head><meta charset="utf-8">
<link rel="stylesheet" href="${path.relative(OUT_DIR, APP_CSS)}">
<link rel="stylesheet" href="${path.relative(OUT_DIR, OUR_CSS)}">
<style>
  html, body { margin: 0; height: 100%; }
  .stage { width: ${opts.width}; height: ${opts.mode.startsWith('calendar') || opts.mode.startsWith('timelineOutlinksGrid') || opts.mode === 'graphEmbed' || opts.mode.startsWith('kanban') ? 'auto' : '260px'}; display: flex; flex-direction: column; border: 1px solid #888; }
  /* 한 페이지에 성격이 다른 무대를 둘 세울 때 — 달력은 내용만큼 자라야 칸이 안 잘린다. */
  .stage.mod-auto { height: auto; }
  .lab { font: 12px system-ui; padding: 4px 8px; color: #666; }
  .block-language-base { width: ${opts.width}; margin: 0 8px 12px; }
  /* 네이티브 목업은 position:absolute 라 부모 높이가 없으면 접힌다 — 무대에서만 높이를 준다. */
  .block-language-base .bases-view[data-view-type="table"] { height: 122px; }
  .mock-editor { padding: 12px; color: #888; background: var(--background-secondary); height: 100%; }
  /* 코어는 여기에 lucide 아이콘 svg 를 넣는다 — 헤드리스에선 같은 크기의 자리만 채워 박스 치수를 맞춘다. */
  .mock-close-icon { display: block; width: var(--icon-m); height: var(--icon-m); }
  /* 스텁 setIcon 은 no-op 이라 아이콘 자리가 0px 이 된다 — 실물 svg 와 같은 폭의 덩어리로 자리를 잡아 준다. */
  .bases-plus-th-icon:empty:after, .bases-table-header-icon:empty:after, .multi-select-pill-remove-button:empty:after {
    content: ""; display: block; width: var(--icon-size); height: var(--icon-size);
    background: currentColor; opacity: 0.4; border-radius: 2px;
  }
  /* 편집기 머리띠의 액션 버튼도 같은 이유로 비어 있다 — 코어 아이콘과 같은 크기(--icon-s)로 자리를 잡는다. */
  .view-action:empty:after {
    content: ""; display: block; width: var(--icon-s); height: var(--icon-s);
    background: currentColor; opacity: 0.4; border-radius: 2px;
  }
  /*
   * 우리가 주입한 svg 는 코어 규칙으로 크기를 얻지만 path 가 없어 아무것도 안 보인다 —
   * 위 filler 와 같은 덩어리로 칠해 네이티브 목업과 나란히 놓았을 때 자리 비교가 성립하게 한다.
   */
  svg.svg-icon:empty { background: currentColor; opacity: 0.4; border-radius: 2px; }
  .mock-close-icon:after { content: "✕"; font-size: 14px; line-height: var(--icon-m); }
  #probe, #measure { display: none; }
  /* 순서 모드 손잡이는 평시 opacity 0 이다 — 헤드리스에서 호버를 못 만드니 강제로 드러낸다. */
  .sim .bases-plus-order-handle > svg { opacity: 1; }
  /*
   * 그룹 헤딩의 + 도 호버 전용이다. 우리 규칙에서 :hover 만 뗀 같은 셀렉터를 걸어야 의미가 있다 —
   * 결합자까지 그대로 베껴야 자식/자손이 바뀌었을 때 여기서 잡힌다(3차 2번이 그 종류였다).
   */
  .sim .bases-plus-group-heading .bases-plus-group-add { opacity: 1; }
  /*
   * 헤딩 호버 배경 — `+` 를 보려면 호버해야 하므로 **정박 상자·손잡이의 색은 늘 이 상태에서 봐야 한다**.
   * 우리 규칙에서 :hover 만 뗀 같은 선언을 걸어 실물과 같은 조건을 만든다(5차 2·3번).
   */
  .sim .bases-plus-group-heading.is-collapsible { background-color: var(--bases-table-header-background-hover); }
  /* 드롭 표시자는 실제 드래그 중에만 켜진다 — 첫 행 아래 경계에 세워 두께·색을 본다. */
  .sim .bases-plus-drop-indicator { display: block; top: 60px; }
  /* 알약 사이(표-3·표-8)와 열 사이(표-5)의 표시자는 세로 막대다 — 자리를 강제해 모양을 본다. */
  .sim .bases-plus-chip-drop { display: block; left: 150px; }
  .sim .bases-plus-column-drop { display: block; left: 221px; }
  /* 헤드리스에선 실제 hover·focus 를 못 만든다 — 같은 선언을 강제로 입혀 대비를 본다. */
  .sim .bases-plus-rows .bases-plus-row:nth-child(2) { background-color: var(--background-modifier-hover); }
  .sim .bases-plus-rows .bases-plus-row:nth-child(3) { outline: var(--border-width) solid var(--interactive-accent); outline-offset: calc(var(--border-width) * -1); }
  .sim .bases-plus-th:nth-child(1) .bases-plus-th-resizer { background-color: var(--divider-color-hover); }
  .sim .bases-plus-th:nth-child(2) .bases-plus-th-resizer { background-color: var(--color-accent); }
  /*
   * 셀 호버 — 하단 구분선이 배경에 먹히는지 본다(7차 5번). 실제 :hover 선언과 같은 값이고,
   * 첫 행 둘째 열에만 건다(다른 행에는 위의 legacy sim 이 걸려 있어 판정이 섞인다).
   */
  .sim .bases-plus-row:nth-child(1) .bases-plus-cell:nth-child(2) { background-color: var(--background-modifier-hover); }
  /* 커서 검증 — 헤드리스는 :hover 를 못 만든다. 우리 규칙에서 :hover 만 뗀 같은 선언을 걸어 승패를 본다. */
  .sim .bases-plus-cell.is-typing:not(.is-editing) { cursor: text; }
  /* 빈 날짜 칸의 호버 노출 — 네이티브처럼 평시 opacity:0, 호버에서 1 이다(8차 2번 · 표-1 이후 살아 있는 입력). */
  .sim .bases-plus-row:nth-child(2) .bases-plus-date-input.is-empty { opacity: 1; }
  /* 달력의 추가 버튼도 호버 전용이다 — 날짜 옆 자리와 크기를 보려면 드러내야 한다(1차 19번). */
  .sim .bases-plus-cal-add { opacity: 1; }
  /* 같은 항목의 조각 하이라이트는 pointerenter 로만 켜진다 — 첫 항목에 강제로 걸어 대비를 본다. */
  .sim .bases-plus-cal-week:nth-child(2) .bases-plus-cal-slot .bases-plus-cal-item { background-color: var(--interactive-accent-hover); }
  /*
   * 점 호버(반지름 3 → 5)는 헤드리스에서 못 만든다 — 우리 규칙에서 :hover 만 뗀 같은 선언을 둘째 점에 걸어
   * 커진 상자를 잰다. 상자는 반지름 × 2 + 테두리 라 3 → 7.5px · 5 → 11.5px 이 기대값이다(C1).
   */
  .sim .bases-plus-graph-dot:nth-child(2) { --bases-plus-graph-dot-radius: 5px; z-index: 1; }
</style></head>
<body class="${opts.dark ? 'theme-dark' : 'theme-light'} mod-macos is-focused show-view-header${opts.sim ? ' sim' : ''}">
<div class="app-container"><div class="workspace"><div class="workspace-leaf">
<div class="workspace-leaf-content" data-type="${opts.mode === 'embed' ? 'markdown' : 'bases'}">${inner}</div>
</div></div></div>
${bodyLevel ? bodyHtml : ''}
<pre id="probe"></pre>
<pre id="measure"></pre>
<script>${PROBE_SCRIPT}</script>
<script>${MEASURE_SCRIPT}</script>
</body></html>`;
}

const PROBE_SCRIPT = `
(function () {
  // 직렬화된 스크롤 위치를 되살린다 — 그 상태로 계산된 이름 좌표와 실제 레이아웃을 나란히 놓기 위해서다.
  document.querySelectorAll('[data-scroll-left]').forEach(function (el) {
    el.scrollLeft = Number(el.getAttribute('data-scroll-left')) || 0;
  });
  const css = (sel, props) => {
    const el = document.querySelector(sel);
    if (!el) return 'MISSING';
    const s = getComputedStyle(el);
    const out = {};
    props.forEach((p) => { out[p] = s.getPropertyValue(p); });
    return out;
  };
  const widths = (sel) => Array.from(document.querySelectorAll(sel)).map((el) => Math.round(el.getBoundingClientRect().width));
  const view = document.querySelector('.bases-view');
  // 행 상자가 **내용 폭 전체**를 덮어야 한다 — 화면 폭에서 끝나면 넘치는 구간에 구분선이 안 그려진다(9차 2번).
  const rowEl = document.querySelector('.bases-plus-row');
  const tableEl = document.querySelector('.bases-plus-table');
  const columnsTotal = Array.from(document.querySelectorAll('.bases-plus-thead .bases-plus-th'))
    .reduce((sum, el) => sum + el.getBoundingClientRect().width, 0);
  const result = {
    rowSpansContent: rowEl && tableEl
      ? {
          rowWidth: Math.round(rowEl.getBoundingClientRect().width),
          tableWidth: Math.round(tableEl.getBoundingClientRect().width),
          columnsTotal: Math.round(columnsTotal),
          covered: Math.round(rowEl.getBoundingClientRect().width) >= Math.round(columnsTotal) - 1,
        }
      : null,
    thead: css('.bases-plus-thead', ['position', 'height', 'background-color', 'box-shadow']),
    row: css('.bases-plus-row', ['height', 'box-shadow', 'cursor']),
    cell: css('.bases-plus-cell', ['flex', 'box-shadow', 'overflow']),
    rows: css('.bases-plus-rows', ['box-shadow', 'background-color']),
    value: css('.bases-plus-value', ['padding', 'font-size', 'text-overflow']),
    headerWidths: widths('.bases-plus-th'),
    // :first-of-type 은 쓸 수 없다 — 행 컨테이너의 첫 div 가 드롭 표시자라 아무것도 안 잡힌다.
    firstRowCellWidths: rowEl
      ? Array.from(rowEl.querySelectorAll('.bases-plus-cell')).map((el) => Math.round(el.getBoundingClientRect().width))
      : [],
    scroll: view ? { scrollWidth: view.scrollWidth, clientWidth: view.clientWidth } : null,
  };
  const nativeCell = document.querySelector('.bases-td');
  if (nativeCell) {
    result.nativeCell = css('.bases-td', ['box-shadow']);
    result.nativeTbody = css('.bases-tbody', ['box-shadow']);
    result.nativeThead = css('.bases-thead', ['box-shadow', 'height']);
    result.nativeRow = css('.bases-tr', ['box-shadow', 'height']);
  }
  const embeds = document.querySelectorAll('.block-language-base .bases-view');
  if (embeds.length) {
    result.embed = Array.from(embeds).map((el) => {
      const s = getComputedStyle(el);
      return { viewType: el.dataset.viewType || '', borderWidth: s.borderWidth, borderColor: s.borderColor, padding: s.padding };
    });
  }
  // 편집 중인 입력칸 — 셀을 꽉 채우는 평면인지(자기 테두리·모서리·포커스 링이 없는지) computed 로 본다.
  const input = document.querySelector('.bases-plus-cell-input');
  if (input) {
    const editingCell = input.closest('.bases-plus-cell');
    const cellBox = editingCell.getBoundingClientRect();
    const box = input.getBoundingClientRect();
    // 편집 전후로 글자가 튀지 않아야 한다 — 안 고치는 다른 행의 같은 열 값과 글자 시작 x·글꼴을 맞춰 본다.
    const rowsForRest = Array.from(document.querySelectorAll('.bases-plus-row')).filter((e) => e.offsetParent !== null);
    const restingRow = rowsForRest[rowsForRest.length - 1];
    const restingValue = restingRow && restingRow.querySelector('.bases-plus-cell:nth-child(2) .bases-plus-value');
    const numberInput = document.querySelector('.bases-plus-cell-input[type="number"]');
    // 포커스 링은 실제로 포커스를 줘야 계산된다 — 코어 input[type=text]:focus (0,2,1)를 이기는지가 이 값이다.
    input.focus();
    result.input = {
      text: css('.bases-plus-cell-input', ['border-radius', 'border-width', 'height', 'background-color', 'padding', 'text-align', 'font-size']),
      spansCellWidth: Math.round(cellBox.right - box.right) + Math.round(box.left - cellBox.left),
      textStartGap: restingValue
        ? Math.round(box.left + parseFloat(getComputedStyle(input).paddingLeft)) -
          Math.round(restingValue.getBoundingClientRect().left + parseFloat(getComputedStyle(restingValue).paddingLeft))
        : null,
      fontMatchesValue: restingValue
        ? getComputedStyle(input).fontSize === getComputedStyle(restingValue).fontSize
        : null,
      // 헤드리스 --dump-dom 은 문서에 포커스가 없어 :focus 가 매칭되지 않는다(항상 false).
      // 포커스 링은 이 도구로 못 잰다 — 명시도 계산으로 판정하고 여기서는 그 사실만 남긴다.
      focusMeasurable: input.matches(':focus'),
      number: numberInput ? { textAlign: getComputedStyle(numberInput).textAlign, borderRadius: getComputedStyle(numberInput).borderRadius } : null,
    };

    // 목록 편집기는 행 높이(30px) 안에 들어와야 한다 — 넘치면 아래 행을 덮는다.
    const pill = document.querySelector('.bases-plus-cell .multi-select-pill');
    if (pill) {
      const listCell = pill.closest('.bases-plus-cell').getBoundingClientRect();
      result.listEditor = {
        pillHeight: Math.round(pill.getBoundingClientRect().height),
        containerHeight: Math.round(pill.parentElement.getBoundingClientRect().height),
        cellHeight: Math.round(listCell.height),
        overflowsRow: Math.round(pill.parentElement.getBoundingClientRect().height) > Math.round(listCell.height),
      };
    }
  }

  /*
   * 날짜 칸 — **잠긴 입력은 코어가 반투명으로 칠한다**(app.css:8258 \`input[type='date']:disabled\`).
   * 마스터가 본 "값이 있는데도 흐린 날짜" 가 그것이라 opacity 를 대조군(텍스트 칸)과 나란히 잰다.
   * color 로는 절대 안 잡힌다 — 두 경우가 같은 rgb(34,34,34) 이고 차이는 투명도뿐이다(표-1 추가 조사 3-5).
   */
  const dateCells = Array.from(document.querySelectorAll('.bases-plus-cell[data-property$="due"]'));
  if (dateCells.length) {
    const box = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
    const textCell = document.querySelector('.bases-plus-cell[data-property$="status"]');
    const input = dateCells[0].querySelector('input');
    result.dateCell = {
      // 값 요소가 아니라 **글자를 실제로 그리는 요소**를 잰다 — 한 겹 위를 재면 늘 1 이 나온다.
      opacity: input ? getComputedStyle(input).opacity : 'MISSING',
      color: input ? getComputedStyle(input).color : null,
      cursor: input ? getComputedStyle(input).cursor : null,
      pointerEvents: input ? getComputedStyle(input).pointerEvents : null,
      disabled: input ? input.disabled : null,
      classes: input ? input.className : null,
      minHeight: input ? getComputedStyle(input).minHeight : null,
      fontSize: input ? getComputedStyle(input).fontSize : null,
      inputBox: input ? box(input) : null,
      cellBox: box(dateCells[0]),
      rowHeight: Math.round(document.querySelector('.bases-plus-row').getBoundingClientRect().height),
      // 대조군 — 같은 행의 텍스트 칸. 여기와 값이 갈리면 그 차이가 화면의 흐림이다.
      대조군_텍스트칸opacity: textCell ? getComputedStyle(textCell.querySelector('.bases-plus-value')).opacity : null,
      대조군_텍스트칸color: textCell ? getComputedStyle(textCell.querySelector('.bases-plus-value')).color : null,
    };
  }

  // 빈 날짜 칸 — 평시에는 숨고(opacity 0) 셀 안에 머물러야 한다. 살아 있는 입력이라 잠기지 않는다(표-1).
  const emptyDate = document.querySelector('.bases-plus-date-input.is-empty');
  if (emptyDate) {
    const cell = emptyDate.closest('.bases-plus-cell').getBoundingClientRect();
    const box = emptyDate.getBoundingClientRect();
    result.emptyDate = {
      opacity: getComputedStyle(emptyDate).opacity,
      disabled: emptyDate.disabled,
      withinCell: box.left >= cell.left - 0.5 && box.right <= cell.right + 0.5,
      // 행 높이를 밀지 않는가 — 코어 .metadata-input-text 의 min-height 는 행 높이와 같은 30px 이다.
      minHeight: getComputedStyle(emptyDate).minHeight,
      cellHeight: Math.round(cell.height),
    };
  }

  // 알약 칸의 내용 폭 측정 — 값 요소의 scrollWidth 만 보면 안쪽 스크롤 컨테이너에서 넘침이 끊긴다(9차 3번).
  const chips = document.querySelector('.bases-plus-chips');
  if (chips) {
    const valueEl = chips.parentElement;
    result.chipMeasure = {
      naive: valueEl.scrollWidth,
      childAware: chips.scrollWidth + (valueEl.clientWidth - chips.clientWidth),
      chipsScrollWidth: chips.scrollWidth,
      chipsClientWidth: chips.clientWidth,
      chipsOverflows: chips.scrollWidth > chips.clientWidth,
    };
  }

  // 알약 칸의 상시 입력칸 — 셀 배경과 어긋나면 흰 네모로 뜬다(10차 1번).
  const chipInput = document.querySelector('.bases-plus-chip-input');
  if (chipInput) {
    const cs = getComputedStyle(chipInput);
    result.chipInput = {
      backgroundColor: cs.backgroundColor,
      cursor: cs.cursor,
      colorScheme: cs.colorScheme,
      // 호버는 헤드리스에서 못 만든다 — 대신 코어 :hover 규칙이 읽는 **변수 값**을 확인한다(10차 1번).
      formFieldVar: cs.getPropertyValue('--background-modifier-form-field').trim(),
      formFieldHoverVar: cs.getPropertyValue('--background-modifier-form-field-hover').trim(),
    };
  }
  // 셀별 커서 — 편집 위치에서만 text 여야 한다(10차 2번).
  result.cursors = {
    editableCell: css('.bases-plus-cell.is-editable', ['cursor']),
    chips: css('.bases-plus-chips', ['cursor']),
  };

  // 알약은 줄지 않아야 한다 — 내용 폭보다 좁으면 잘린 것이다(마무리 요구).
  const pill = document.querySelector('.bases-plus-cell .multi-select-pill');
  if (pill) {
    const content = pill.querySelector('.multi-select-pill-content');
    const cs = getComputedStyle(content);
    result.pill = {
      pillWidth: Math.round(pill.getBoundingClientRect().width),
      contentClientWidth: content.clientWidth,
      contentScrollWidth: content.scrollWidth,
      clipped: content.scrollWidth > content.clientWidth,
      textOverflow: cs.textOverflow,
      maxWidth: getComputedStyle(pill).maxWidth,
    };
  }

  // 칸 유형별 커서 실측 — 표식이 붙는지, 규칙이 잡는지, 토큰이 풀리는지 한 번에 본다.
  const lastRow = Array.from(document.querySelectorAll('.bases-plus-row')).filter((e) => e.offsetParent !== null).pop();
  if (lastRow) {
    const labels = ['이름', '텍스트', '날짜', '숫자', '목록', '빈날짜', '체크박스', '빈체크박스', '수식'];
    result.cursorByCell = Array.from(lastRow.querySelectorAll('.bases-plus-cell')).map((el, i) => {
      const cs = getComputedStyle(el);
      return {
        칸: labels[i] || String(i),
        isEditable: el.classList.contains('is-editable'),
        isTyping: el.classList.contains('is-typing'),
        cursorToken: cs.getPropertyValue('--cursor').trim(),
        cursor: cs.cursor,
      };
    });
  }

  /*
   * 축은 상자가 아니라 잉크다(A2) — 컨트롤마다 안쪽 여백이 달라 상자를 맞추면 글자·글리프가 어긋난다.
   * 그래서 요소의 **실제 왼쪽 끝**을 표 왼쪽 끝 기준으로 잰다.
   */
  const axisOf = (sel) => {
    const el = document.querySelector(sel);
    const table = document.querySelector('.bases-plus-table');
    if (!el || !table) return null;
    return Math.round(el.getBoundingClientRect().left - table.getBoundingClientRect().left);
  };
  const boxOf = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return [Math.round(r.width), Math.round(r.height)];
  };

  // 헤더 열과 본문 열이 계속 맞는가 — 손잡이를 첫 자식으로 넣으면 여기서 깨진다(C2 함정).
  result.colAligned =
    result.headerWidths.length === result.firstRowCellWidths.length &&
    result.headerWidths.every((w, i) => Math.abs(w - result.firstRowCellWidths[i]) <= 1);

  // 순서 모드 — 여백 열 폭과 표 왼쪽 잉크 축(손잡이 16 + 값 여백 8 = 24).
  const viewEl = document.querySelector('.bases-plus-view');
  if (viewEl) {
    result.orderGutter = getComputedStyle(viewEl).getPropertyValue('--bases-plus-order-gutter').trim();
    result.ordering = {
      isOrdering: viewEl.classList.contains('is-ordering'),
      handleBox: boxOf('.bases-plus-row .bases-plus-order-handle'),
      // 두 옵션이 독립이라 한쪽만 켰을 때 다른 쪽 손잡이가 함께 죽지 않는지 computed 로 본다.
      rowHandleDisplay: css('.bases-plus-row .bases-plus-order-handle', ['display']),
      groupHandleDisplay: css('.bases-plus-group-heading .bases-plus-order-handle', ['display']),
      classes: viewEl.className,
      rowLeft: axisOf('.bases-plus-row'),
      // 값 요소가 8px 안쪽 여백을 가지므로 잉크는 여기에 8 을 더한 자리다.
      valueLeft: axisOf('.bases-plus-row .bases-plus-value'),
      headerLabelLeft: axisOf('.bases-plus-th-label'),
      rowHeight: boxOf('.bases-plus-row') && boxOf('.bases-plus-row')[1],
    };
    result.dropIndicator = css('.bases-plus-drop-indicator', ['border-width', 'border-style', 'border-color', 'height']);
  }

  // 페이지 번호 입력칸 — 배경이 불투명하면 푸터의 inset 위 선을 덮는다(1차 4번).
  const pagerInput = document.querySelector('.bases-plus-pager-input');
  if (pagerInput) {
    const footer = document.querySelector('.bases-plus-footer');
    const fb = footer.getBoundingClientRect();
    const ib = pagerInput.getBoundingClientRect();
    const cs = getComputedStyle(pagerInput);
    result.pagerInput = {
      background: cs.backgroundColor,
      formFieldVar: cs.getPropertyValue('--background-modifier-form-field').trim(),
      formFieldHoverVar: cs.getPropertyValue('--background-modifier-form-field-hover').trim(),
      height: Math.round(ib.height),
      footerHeight: Math.round(fb.height),
      // 위 선은 푸터의 inset box-shadow 라, 입력칸이 그 1px 위에 걸치면 불투명할 때 덮인다.
      topGap: Math.round(ib.top - fb.top),
      bottomGap: Math.round(fb.bottom - ib.bottom),
      coversLine: Math.round(ib.top - fb.top) < 1,
    };
  }

  // 페이저 — 자리·치수·글리프 축(B2 · I1).
  const footerEl = document.querySelector('.bases-plus-footer');
  result.footer = footerEl
    ? css('.bases-plus-footer', ['position', 'bottom', 'z-index', 'height', 'background-color', 'box-shadow'])
    : null;
  // 그룹 모두 접기 단추도 같은 아이콘 버튼 모양이지만 머리줄에 산다(1.2 3차) — 페이저 측정에서 뺀다.
  const PAGER_BUTTON = '.bases-plus-pager-button:not(.bases-plus-head-collapse)';
  const pagerButton = document.querySelector(PAGER_BUTTON);
  if (pagerButton) {
    result.pager = {
      button: css(PAGER_BUTTON, ['padding', 'border-radius', 'height', 'background-color', 'box-shadow', 'color']),
      disabledColor: (function () {
        const off = document.querySelector(PAGER_BUTTON + ':disabled');
        return off ? getComputedStyle(off).color : null;
      })(),
      // 아이콘 버튼의 안쪽 여백이 6px 이라 상자는 2px 에서 시작하고 글리프가 8px 축에 선다.
      glyphLeft: axisOf(PAGER_BUTTON + ' svg') ?? axisOf(PAGER_BUTTON),
      buttonLeft: axisOf(PAGER_BUTTON),
      boxes: Array.from(document.querySelectorAll(PAGER_BUTTON)).map((e) => {
        const r = e.getBoundingClientRect();
        return [Math.round(r.width), Math.round(r.height)];
      }),
      pageText: (document.querySelector('.bases-plus-pager-page') || {}).textContent,
      disabled: Array.from(document.querySelectorAll(PAGER_BUTTON)).map((e) => e.disabled),
      pageColor: css('.bases-plus-pager-page', ['color', 'font-size']),
    };
  }

  // 그룹 푸터 — "Show all (N)" 문구의 왼쪽 끝이 셀 값과 같은 8px 축에 서야 한다(A2).
  const groupMore = document.querySelector('.bases-plus-group-more');
  if (groupMore) {
    result.groupFooter = {
      height: boxOf('.bases-plus-group-footer') && boxOf('.bases-plus-group-footer')[1],
      // 문구 버튼의 안쪽 여백이 4px 이라 상자는 4px 에서 시작한다.
      buttonLeft: axisOf('.bases-plus-group-more'),
      text: groupMore.textContent,
      style: css('.bases-plus-group-more', ['font-size', 'color', 'background-color', 'border-radius']),
    };
  }

  const heading = document.querySelector('.bases-plus-group-heading');
  if (heading) {
    result.groupToggle = css('.bases-plus-group-toggle svg', ['width', 'height', 'stroke-width', 'transform', 'color']);
    result.groupCount = css('.bases-plus-group-count', ['font-size', 'color']);
    result.headingState = Array.from(document.querySelectorAll('.bases-plus-group-heading'))
      .filter((e) => e.offsetParent !== null)
      .map((e) => ({
        expanded: e.getAttribute('aria-expanded'),
        role: e.getAttribute('role'),
        collapsed: e.classList.contains('is-collapsed'),
        transform: getComputedStyle(e.querySelector('.bases-plus-group-toggle svg')).transform,
        count: e.querySelector('.bases-plus-group-count').textContent,
      }));
    // 접힌 그룹의 행은 **지우지 않고 감춘다** — 요소 풀 재사용 구조를 깨지 않기 위해서다(D2·성2).
    const rows = Array.from(document.querySelectorAll('.bases-plus-row'));
    result.collapsedRows = { total: rows.length, shown: rows.filter((e) => e.offsetParent !== null).length };
  }

  // 편집 중인 칸은 아래로 자란다 — 행 높이를 최소로 두고 내용만큼 커진다(E4).
  const editingCell = document.querySelector('.bases-plus-cell.is-editing');
  if (editingCell) {
    result.editingCell = Object.assign(
      css('.bases-plus-cell.is-editing', ['height', 'min-height', 'align-self', 'overflow', 'box-shadow']),
      { measuredHeight: Math.round(editingCell.getBoundingClientRect().height) }
    );
  }

  // 값 순서 대화상자 — 줄 높이·잉크 축이 표와 같아야 한다(F3).
  const orderItem = document.querySelector('.bases-plus-value-order-item');
  if (orderItem) {
    const modal = document.querySelector('.modal').getBoundingClientRect();
    const label = orderItem.querySelector('.bases-plus-value-order-label').getBoundingClientRect();
    result.valueOrder = {
      itemHeight: Math.round(orderItem.getBoundingClientRect().height),
      labelLeft: Math.round(label.left - orderItem.getBoundingClientRect().left),
      handleBox: boxOf('.bases-plus-value-order-item .bases-plus-order-handle'),
      titleLeft: Math.round(document.querySelector('.bases-plus-modal-title').getBoundingClientRect().left - modal.left),
      headerHeight: Math.round(document.querySelector('.bases-plus-modal-header').getBoundingClientRect().height),
      values: Array.from(document.querySelectorAll('.bases-plus-value-order-item')).map((e) => e.dataset.value),
      // 목록이 스스로 스크롤을 만들면 두 줄짜리 대화상자에도 스크롤바가 뜬다 — 눈으로만 잡히는 종류다.
      list: (function () {
        const el = document.querySelector('.bases-plus-value-order-list');
        const modal = document.querySelector('.modal');
        return {
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          scrolls: el.scrollHeight > el.clientHeight,
          modalHeight: Math.round(modal.getBoundingClientRect().height),
          modalWidth: Math.round(modal.getBoundingClientRect().width),
          contentHeight: Math.round(document.querySelector('.modal-content').getBoundingClientRect().height),
        };
      })(),
    };
  }

  if (heading) {
    result.heading = css('.bases-plus-group-heading', ['height', 'padding-block-start', 'background-color', 'box-shadow']);
    result.headingParts = {
      property: css('.bases-plus-group-property', ['font-size', 'font-weight', 'color']),
      value: css('.bases-plus-group-value', ['font-size', 'font-weight']),
    };
    result.headingHeights = Array.from(document.querySelectorAll('.bases-plus-group-heading'))
      .filter((e) => e.offsetParent !== null)
      .map((e) => Math.round(e.getBoundingClientRect().height));
  }

  // 겹침만 보면 부족하다 — 이번 규칙은 X 와 버튼의 **중심이 맞는 것**을 요구한다.
  const close = document.querySelector('.modal-header-button, .modal-close-button');
  if (close) {
    const modal = document.querySelector('.modal').getBoundingClientRect();
    const btn = close.getBoundingClientRect();
    const acts = Array.from(document.querySelectorAll('.bases-plus-modal-action')).map((e) => e.getBoundingClientRect());
    const last = acts[acts.length - 1];
    const headerEl = document.querySelector('.bases-plus-modal-header');
    const titleEl = document.querySelector('.bases-plus-modal-title');
    const round = (n) => Math.round(n * 100) / 100;

    result.modal = {
      headerHeight: headerEl ? Math.round(headerEl.getBoundingClientRect().height) : null,
      closeBox: { w: Math.round(btn.width), h: Math.round(btn.height), top: round(btn.top - modal.top), insetEnd: round(modal.right - btn.right) },
      closeCenterY: round(btn.top + btn.height / 2 - modal.top),
      lastActionCenterY: last ? round(last.top + last.height / 2 - modal.top) : null,
      centerYGap: last ? round(Math.abs(btn.top + btn.height / 2 - (last.top + last.height / 2))) : null,
      lastActionInsetEnd: last ? round(modal.right - last.right) : null,
      buttonToCloseGap: last ? round(btn.left - last.right) : null,
      actionHeight: last ? Math.round(last.height) : null,
      titleLeft: titleEl ? round(titleEl.getBoundingClientRect().left - modal.left) : null,
      actionsOverlapClose: acts.some((a) => a.right > btn.left && a.left < btn.right && a.bottom > btn.top && a.top < btn.bottom),
      coreTitleHidden: getComputedStyle(document.querySelector('.modal-header')).display === 'none',
      ourTitle: titleEl ? titleEl.textContent : null,
      headerChildren: headerEl ? Array.from(headerEl.children).map((e) => e.className) : null,
    };
  }

  // ── 노트 모달(0828 개정) — 편집기 머리띠를 그대로 쓰는 구조가 실제로 서는지 computed 로 본다.
  const noteModalEl = document.querySelector('.bases-plus-note-modal');
  if (noteModalEl) {
    const round = (n) => Math.round(n * 100) / 100;
    const modal = noteModalEl.getBoundingClientRect();
    const header = noteModalEl.querySelector('.view-header');
    const close = noteModalEl.querySelector('.modal-header-button, .modal-close-button');
    const btn = close.getBoundingClientRect();
    const acts = Array.from(noteModalEl.querySelectorAll('.view-action'));
    const boxes = acts.map((e) => e.getBoundingClientRect());
    const last = boxes[boxes.length - 1];
    const contentEl = noteModalEl.querySelector('.modal-content');
    const noticeEl = noteModalEl.querySelector('.bases-plus-modal-notice');
    const headerStyle = getComputedStyle(header);

    // **설정 하나로 이 줄이 통째로 꺼진다**(app.css:4314). 우리 규칙이 그것을 이기는지 실제로 껐다 켜 본다.
    const body = document.body;
    const hadClass = body.classList.contains('show-view-header');
    body.classList.remove('show-view-header');
    const displayWhenSettingOff = getComputedStyle(header).display;
    if (hadClass) body.classList.add('show-view-header');

    result.noteModal = {
      headerDisplay: headerStyle.display,
      headerDisplayWhenSettingOff: displayWhenSettingOff,
      headerHeight: Math.round(header.getBoundingClientRect().height),
      headerPadEnd: headerStyle.paddingInlineEnd,
      // 모달 맨 위에서 머리띠까지의 거리. 0 이어야 닫기 X 와 같은 줄에 선다.
      headerTop: round(header.getBoundingClientRect().top - modal.top),
      // 우리 머리띠는 없어야 한다 — 남아 있으면 머리가 두 줄이 된다.
      ourHeaderGone: noteModalEl.querySelector('.bases-plus-modal-header') === null,
      coreTitleHidden: getComputedStyle(noteModalEl.querySelector('.modal-header')).display === 'none',
      closeBox: { w: Math.round(btn.width), h: Math.round(btn.height), top: round(btn.top - modal.top), insetEnd: round(modal.right - btn.right) },
      closeCenterY: round(btn.top + btn.height / 2 - modal.top),
      actions: acts.map((e) => e.getAttribute('aria-label')),
      actionCenterY: last ? round(last.top + last.height / 2 - modal.top) : null,
      // 닫기 X 는 절대 배치라 여백을 안 주면 마지막 액션 위에 겹쳐 앉는다.
      actionsOverlapClose: boxes.some((a) => a.right > btn.left && a.left < btn.right && a.bottom > btn.top && a.top < btn.bottom),
      lastActionToCloseGap: last ? round(btn.left - last.right) : null,
      // 안내 띠는 편집기 아래여야 한다 — 위에 두면 X 가 그 글자 위에 앉는다.
      notice: noticeEl ? { isLastChild: contentEl.lastElementChild === noticeEl, top: round(noticeEl.getBoundingClientRect().top - modal.top) } : null,
      contentChildren: Array.from(contentEl.children).map((e) => e.className),
    };
  }

  // ── 모달 안에서 연 층(모달-1 후속) — 코어가 body 직속에 붙이는 층이 우리 모달 **위에** 서는가.
  // 판정은 computed z-index 가 아니라 **그 자리의 맨 위 요소**(elementFromPoint)다. 같은 z-index 끼리는
  // DOM 순서가 승패를 가르므로 숫자만 봐서는 누가 위인지 모른다.
  const layerEls = Array.from(document.querySelectorAll('body > [data-layer]'));
  if (layerEls.length) {
    const noteContainer = document.querySelector('.bases-plus-note-modal').closest('.modal-container');
    const laterModal = document.querySelector('body > [data-layer="laterModal"]');
    const others = layerEls.filter((el) => el !== laterModal);
    // 툴팁은 코어가 pointer-events:none 으로 둔다 — 칠하는 순서는 그 속성과 무관하니 잴 때만 맞힌다.
    others.forEach((el) => { el.style.pointerEvents = 'auto'; });
    const ownerAt = (el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const owner = hit && hit.closest('body > *');
      if (!owner) return null;
      return owner === noteContainer ? 'noteModal' : owner.getAttribute('data-layer') || owner.className;
    };
    const read = () => {
      const out = {};
      others.forEach((el) => { out[el.getAttribute('data-layer')] = { zIndex: getComputedStyle(el).zIndex, topmost: ownerAt(el) }; });
      return out;
    };

    laterModal.style.display = 'none';
    const asIs = read();
    // 대조군 — 우리 표식을 떼면 결함이 다시 보여야 한다. 안 보이면 이 측정이 헛도는 것이다.
    const marks = Array.from(noteContainer.classList).filter((c) => c.indexOf('bases-plus') === 0);
    marks.forEach((c) => noteContainer.classList.remove(c));
    const withoutMark = read();
    marks.forEach((c) => noteContainer.classList.add(c));
    // 나중에 열린 모달은 그 위의 층을 전부 덮어야 한다 — 우리 층을 모달보다 한 단 **높이** 세우면 여기서 깨진다.
    laterModal.style.display = '';
    const underLaterModal = {};
    others.forEach((el) => { underLaterModal[el.getAttribute('data-layer')] = ownerAt(el); });

    result.modalLayers = {
      containerClass: noteContainer.className,
      noteModalZIndex: getComputedStyle(noteContainer).zIndex,
      asIs,
      withoutMark,
      underLaterModal,
    };
  }
  // ── 타임라인 검수(명세 J1) — 두 판이 한 줄인지·머리가 한 y 에서 끝나는지·이름 자리를 computed 로 본다.
  const tlEl = document.querySelector('.bases-plus-timeline');
  if (tlEl) {
    const box = (sel, root) => {
      const el = (root || document).querySelector(sel);
      return el ? el.getBoundingClientRect() : null;
    };
    const rowEl2 = document.querySelector('.bases-plus-tl-row');
    const labelBox = box('.bases-plus-tl-label');
    const trackBox = box('.bases-plus-tl-track');
    const tiers = Array.from(document.querySelectorAll('.bases-plus-tl-tier'));
    const colsBox = box('.bases-plus-tl-corner-cols');
    const lastTier = tiers[tiers.length - 1];
    const barEl = document.querySelector('.bases-plus-tl-bar:not([style*="display:none"])');
    const barBox = barEl ? barEl.getBoundingClientRect() : null;
    const barLabelEl = barEl ? barEl.parentElement.querySelector('.bases-plus-tl-bar-label') : null;
    const barLabelBox = barLabelEl ? barLabelEl.getBoundingClientRect() : null;
    const handleEl = barEl ? barEl.querySelector('.bases-plus-tl-bar-handle.mod-end') : null;
    const trackStyle = trackBox ? getComputedStyle(document.querySelector('.bases-plus-tl-track')) : null;
    const pointEl = document.querySelector('.bases-plus-tl-point:not([style*="display:none"])');
    const dividerEl = document.querySelector('.bases-plus-tl-divider');
    const zAt = (el) => (el ? getComputedStyle(el).zIndex : null);

    /*
     * **이 페이지에서는 우리 JS 가 돌지 않는다** — 프리뷰는 뷰가 만든 DOM 을 정적으로 직렬화해 app.css 위에
     * 얹는 도구다. 그래서 스크롤 중의 이름 자리는 브라우저에서 스크롤해 재는 것이 아니라, **Node 쪽에서
     * 그 스크롤 상태로 갱신을 돌린 결과**를 직렬화해 오고 여기서는 그 좌표가 실제 레이아웃에서 맞는지 잰다
     * (timelineScrolled 모드). 스크롤 위치는 아래 data-scroll-left 가 페이지에 다시 적용한다.
     */
    const measureScroll = () => {
      if (!barEl || !barLabelEl) return;
      const paneEl = document.querySelector('.bases-plus-tl-label');
      const barLeft = barEl.getBoundingClientRect().left;
      const labelLeft = barLabelEl.getBoundingClientRect().left;
      const paneRight = paneEl.getBoundingClientRect().right;
      const hidden = Array.from(document.querySelectorAll('.bases-plus-tl-bar-label')).map(
        (el) => getComputedStyle(el).display === 'none'
      );

      result.timeline.scrolled = {
        scrollLeft: tlEl.scrollLeft,
        barLeft: Math.round(barLeft),
        labelLeft: Math.round(labelLeft),
        paneRight: Math.round(paneRight),
        // 확정 7-4 — 막대 왼쪽이 판 밑으로 들어갔으면 이름은 판 오른쪽 끝 + 8px 에 선다.
        insetFromPane: Math.round(labelLeft - paneRight),
        insetFromBar: Math.round(labelLeft - barLeft),
        labelsHidden: hidden,
      };
    };

    result.timeline = {
      rowHeight: rowEl2 ? Math.round(rowEl2.getBoundingClientRect().height) : null,
      labelSticky: css('.bases-plus-tl-label', ['position', 'inset-inline-start', 'overflow']),
      headSticky: css('.bases-plus-thead', ['position', 'top']),
      tierHeights: tiers.map((el) => Math.round(el.getBoundingClientRect().height)),
      // 열 이름 줄 바닥과 축 최하층 바닥이 같은 y 여야 두 판의 머리가 한 줄에서 끝난다(A3).
      headBottomsMatch:
        colsBox && lastTier
          ? Math.round(colsBox.bottom) === Math.round(lastTier.getBoundingClientRect().bottom)
          : null,
      headBottoms: colsBox && lastTier ? [Math.round(colsBox.bottom), Math.round(lastTier.getBoundingClientRect().bottom)] : null,
      barHeight: barBox ? Math.round(barBox.height) : null,
      barTop: barEl && trackBox ? Math.round(barBox.top - trackBox.top) : null,
      // 막대와 행의 세로 중앙이 같은지 — 차이 0 이어야 한다.
      barCenterDelta: barBox && rowEl2 ? Math.round(barBox.top + barBox.height / 2 - (rowEl2.getBoundingClientRect().top + rowEl2.getBoundingClientRect().height / 2)) : null,
      barLabelCount: document.querySelectorAll('.bases-plus-tl-row').length
        ? document.querySelector('.bases-plus-tl-track').querySelectorAll('.bases-plus-tl-bar-label').length
        : null,
      barLabelInset: barBox && barLabelBox ? Math.round(barLabelBox.left - barBox.left) : null,
      barLabelInk: barLabelEl ? getComputedStyle(barLabelEl).getPropertyValue('--bases-plus-tl-ink').trim() : null,
      barLabelClip: barLabelEl ? getComputedStyle(barLabelEl).webkitBackgroundClip || getComputedStyle(barLabelEl).backgroundClip : null,
      barLabelColor: barLabelEl ? getComputedStyle(barLabelEl).color : null,
      handleWidth: handleEl ? Math.round(handleEl.getBoundingClientRect().width) : null,
      handleCursor: handleEl ? getComputedStyle(handleEl).cursor : null,
      handleAboveLabel: handleEl && barLabelEl ? Number(zAt(handleEl)) > Number(zAt(barLabelEl) || 0) : null,
      unitWidth: Math.round(parseFloat(getComputedStyle(tlEl).getPropertyValue('--bases-plus-tl-unit-width'))),
      /*
       * 오늘은 트랙의 가상 요소다 — 격자와 분리돼 있어 한쪽이 죽어도 다른 쪽이 산다(4차 2번 처방).
       * 가상 요소는 선택자로 못 잡으므로 계산된 선언으로 확인한다.
       */
      todayLayer: (function () {
        const el = document.querySelector('.bases-plus-tl-track');
        if (!el) return null;
        const cs = getComputedStyle(el, '::before');
        return {
          content: cs.content,
          width: cs.width,
          left: cs.left,
          background: cs.backgroundColor,
          separateFromGrid: trackStyle ? trackStyle.backgroundImage.indexOf('linear-gradient') !== -1 : null,
        };
      })(),
      // **헤딩 줄에는 오늘도 격자도 칠해지지 않는다** — 트랙이 없으므로 구조적으로 불가능하다.
      headingHasTrack: !!document.querySelector('.bases-plus-group-heading .bases-plus-tl-track'),
      /*
       * 행과 트랙의 짝 — 보이는 행마다 트랙이 정확히 하나이고 폭이 모두 같아야 한다.
       * 어긋나면 몇 행만 격자·막대가 통째로 빠진 화면이 된다(3차 회귀 2번의 증상).
       */
      rowTrackPairing: (function () {
        const rows = Array.from(document.querySelectorAll('.bases-plus-row')).filter(
          (el) => getComputedStyle(el).display !== 'none'
        );
        const counts = rows.map((el) => el.querySelectorAll(':scope > .bases-plus-tl-track').length);
        const widths = rows
          .map((el) => el.querySelector(':scope > .bases-plus-tl-track'))
          .filter(Boolean)
          .map((el) => Math.round(el.getBoundingClientRect().width));
        return {
          rows: rows.length,
          everyRowHasOne: counts.every((n) => n === 1),
          widthsEqual: widths.length > 0 && widths.every((w) => w === widths[0]),
          width: widths[0] ?? null,
        };
      })(),
      dividerWidth: dividerEl ? Math.round(dividerEl.getBoundingClientRect().width) : null,
      dividerCursor: dividerEl ? getComputedStyle(dividerEl).cursor : null,
      pointSize: pointEl ? Math.round(pointEl.getBoundingClientRect().width) : null,
      overflowX: { scrollWidth: tlEl.scrollWidth, clientWidth: tlEl.clientWidth },
      tinted: barEl ? { isTinted: barEl.classList.contains('is-tinted'), background: getComputedStyle(barEl).backgroundColor, boxShadow: getComputedStyle(barEl).boxShadow, labelColor: barLabelEl ? getComputedStyle(barLabelEl).color : null } : null,
      colorButton: document.querySelectorAll('.bases-plus-tl-tool').length,
      groupHeadingSticky: css('.bases-plus-tl-group-inner', ['position', 'inset-inline-start']),
      footerHeight: box('.bases-plus-footer') ? Math.round(box('.bases-plus-footer').height) : null,
      headingHeight: box('.bases-plus-group-heading') ? Math.round(box('.bases-plus-group-heading').height) : null,
      countSize: css('.bases-plus-group-count', ['font-size']),
      // 격자는 요소가 아니라 배경이다 — 선언이 살아 있는지 computed 로만 확인된다.
      trackGrid: css('.bases-plus-tl-track', ['background-image']),
      /*
       * 연관 파일 게이트(1.1 타임라인-1). 2026-08-08 취소 사유가 "임베드에서 동작하지 않음" 이라
       * **임베드 안에서 줄이 실제로 그려졌는지**를 눈이 아니라 수치로 남긴다.
       *   - inEmbed: 이 화면이 노트 임베드 껍데기 안인가
       *   - rows: 보이는 연관 행 수. 임베드 껍데기는 빈 뷰를 감추므로 0 이면 게이트 실패다
       *   - indent: 부모 이름과 연관 이름의 x 차이(들여쓰기가 부속물임을 말한다)
       *   - linkStyled: 이름이 코어 링크로 칠해졌는가(markdown-rendered 밖이면 평문이 된다)
       */
      outlinks: (function () {
        const linkedEls = Array.from(document.querySelectorAll('.bases-plus-tl-row.is-linked'));
        const parentEl = document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-value');
        const firstName = linkedEls.length ? linkedEls[0].querySelector('.bases-plus-value') : null;
        const anchor = firstName ? firstName.querySelector('.internal-link') : null;
        const shown = linkedEls.filter((el) => el.getBoundingClientRect().height > 0);
        return {
          inEmbed: !!document.querySelector('.block-language-base .bases-plus-tl-row'),
          rows: linkedEls.length,
          drawn: shown.length,
          height: shown.length ? Math.round(shown[0].getBoundingClientRect().height) : 0,
          indent: firstName && parentEl
            ? Math.round(firstName.getBoundingClientRect().left - parentEl.getBoundingClientRect().left)
            : null,
          linkStyled: anchor ? getComputedStyle(anchor).color : null,
          parentLinkColor: parentEl && parentEl.querySelector('.internal-link')
            ? getComputedStyle(parentEl.querySelector('.internal-link')).color
            : null,
          bars: linkedEls.filter((el) => {
            const bar = el.querySelector('.bases-plus-tl-bar');
            return bar && bar.getBoundingClientRect().width > 0;
          }).length,
          ids: linkedEls.map((el) => el.getAttribute('data-linked-id')),
          // 1.2 — 연관 막대의 색·글자와 왼쪽 칸 값(시트 192행). 부모 막대와 나란히 찍어 색을 대조한다.
          barBg: (function () {
            const linkedBar = linkedEls.map((el) => el.querySelector('.bases-plus-tl-bar')).find((bar) => bar && bar.getBoundingClientRect().width > 0);
            const parentBar = document.querySelector('.bases-plus-tl-row:not(.is-linked) .bases-plus-tl-bar');
            const read = (bar) => (bar ? { bg: getComputedStyle(bar).backgroundColor, shadow: getComputedStyle(bar).boxShadow } : null);
            return { linked: read(linkedBar), parent: read(parentBar) };
          })(),
          barLabels: linkedEls.map((el) => {
            const label = el.querySelector('.bases-plus-tl-bar-label');
            return label && label.getBoundingClientRect().width > 0 ? label.textContent : null;
          }),
          cellTexts: linkedEls.map((el) => Array.from(el.querySelectorAll('.bases-plus-tl-label > .bases-plus-cell')).map((cell) => cell.textContent.trim() || (cell.querySelector('input') ? '[' + cell.querySelector('input').type + ':' + cell.querySelector('input').value + ']' : ''))),
          padStart: linkedEls.length ? getComputedStyle(linkedEls[0].querySelector('.bases-plus-cell')).paddingInlineStart : null,
          parentPadStart: parentEl ? getComputedStyle(parentEl.parentElement).paddingInlineStart : null,
        };
      })(),
      /*
       * 연관 행이 **윗줄과 같은 격자**에 서는가(마스터 1.1 확인 발견 2). 보이는 연관 행마다 바로 위의 쿼리 행과
       * 나란히 놓고 x 를 잰다 — 차이가 전부 0 이어야 한다.
       *   - trackDelta·labelDelta: 트랙·왼쪽 판의 왼쪽 끝 차이(여백 열이 비면 트랙이 그만큼 왼쪽으로 밀린다)
       *   - cellEdges: 보이는 칸의 왼쪽 끝들. 개수와 자리가 윗줄과 같아야 칸 경계선이 한 줄로 이어진다
       *   - gutterFilled: 여백 열 자리를 손잡이나 자리채움이 덮는가(안 덮으면 그 틈으로 자기 트랙이 비친다)
       *   - gutterHit: 여백 열 가운데 점에 실제로 무엇이 그려지는가 — 트랙이면 캡처의 그 세로선이다
       */
      outlinkGrid: (function () {
        const root = document.querySelector('.bases-plus-view');
        const gutter = root ? parseFloat(getComputedStyle(root).getPropertyValue('--bases-plus-order-gutter')) || 0 : 0;
        const shown = (el) => el.getBoundingClientRect().height > 0;
        const left = (el) => (el ? Math.round(el.getBoundingClientRect().left) : null);
        const edges = (rowEl) => Array.from(rowEl.querySelectorAll('.bases-plus-tl-label > .bases-plus-cell'))
          .filter(shown)
          .map((el) => left(el));
        const filled = (rowEl) => {
          const handle = rowEl.querySelector(':scope > .bases-plus-order-handle');
          if (handle && shown(handle) && Math.round(handle.getBoundingClientRect().width) === gutter) return 'handle';
          const before = getComputedStyle(rowEl, '::before');
          if (before.content !== 'none' && Math.round(parseFloat(before.width)) === gutter) return 'placeholder';
          return gutter === 0 ? 'no-gutter' : 'EMPTY';
        };
        const tl = document.querySelector('.bases-plus-timeline');
        const pairs = Array.from(document.querySelectorAll('.bases-plus-tl-row.is-linked')).filter(shown).map((linkedEl) => {
          let parentEl = linkedEl.previousElementSibling;
          while (parentEl && (parentEl.classList.contains('is-linked') || !parentEl.classList.contains('bases-plus-row') || !shown(parentEl))) {
            parentEl = parentEl.previousElementSibling;
          }
          const box = linkedEl.getBoundingClientRect();
          const hit = tl ? document.elementFromPoint(tl.getBoundingClientRect().left + gutter / 2, box.top + box.height / 2) : null;
          const parentEdges = parentEl ? edges(parentEl) : [];
          const linkedEdges = edges(linkedEl);
          return {
            id: (linkedEl.getAttribute('data-linked-id') || '').split(String.fromCharCode(10)).pop(),
            trackDelta: parentEl ? left(linkedEl.querySelector('.bases-plus-tl-track')) - left(parentEl.querySelector('.bases-plus-tl-track')) : null,
            labelDelta: parentEl ? left(linkedEl.querySelector('.bases-plus-tl-label')) - left(parentEl.querySelector('.bases-plus-tl-label')) : null,
            cells: linkedEdges.length + '/' + parentEdges.length,
            cellEdgesEqual: linkedEdges.length === parentEdges.length && linkedEdges.every((x, i) => x === parentEdges[i]),
            cellEdges: linkedEdges,
            parentEdges: parentEdges,
            gutterFilled: filled(linkedEl),
            parentGutterFilled: parentEl ? filled(parentEl) : null,
            gutterHit: hit ? hit.className : null,
          };
        });
        return {
          gutter: gutter,
          scrollLeft: tl ? tl.scrollLeft : null,
          rows: pairs.length,
          aligned: pairs.length > 0 && pairs.every((p) => p.trackDelta === 0 && p.labelDelta === 0 && p.cellEdgesEqual && p.gutterFilled !== 'EMPTY'),
          pairs: pairs,
        };
      })(),
      /*
       * 주말 띠·주 경계선(1.1 타임라인-3). 같은 선언 안에 격자와 함께 들어 있어 **하나가 무효면 셋이
       * 같이 죽는다** — 층 수와 자리·크기까지 재서 셋이 다 살아 있는지 본다. 색은 눈으로는 거의 안
       * 보일 만큼 옅어(달력과 같은 토큰) computed 로만 판정된다.
       */
      trackBands: (function () {
        const el = document.querySelector('.bases-plus-tl-track');
        const scroll = document.querySelector('.bases-plus-timeline');
        if (!el || !scroll) return null;
        const s = getComputedStyle(el);
        const v = (name) => getComputedStyle(scroll).getPropertyValue(name).trim();
        return {
          on: scroll.classList.contains('is-week-bands'),
          /*
           * 층 수는 gradient 라는 낱말을 세어 얻는다 — 정규식으로 쉼표를 가르려 하면 템플릿 리터럴이
           * 역슬래시를 먹어 다른 정규식이 된다. 이 안에서는 역슬래시도 백틱도 쓰지 않는다.
           */
          layers: s.backgroundImage.split('gradient(').length - 1,
          size: s.backgroundSize,
          position: s.backgroundPosition,
          weekend: v('--bases-plus-tl-weekend'),
          weekLine: v('--bases-plus-tl-week-line'),
          weekendLeft: v('--bases-plus-tl-weekend-left'),
          weekLeft: v('--bases-plus-tl-week-left'),
          // 배경과 띠의 실제 대비 — 토큰이 같아도 뷰가 다르면 읽히는 정도가 다르다.
          rowBackground: getComputedStyle(el).backgroundColor,
          viewBackground: getComputedStyle(document.querySelector('.bases-plus-view') || el).backgroundColor,
        };
      })(),
      // 그룹 수동 순서 — 헤딩 손잡이가 띠 안에서 어디에 서고, 띠가 내용 폭을 다 덮는지(2차 요청).
      groupOrder: (function () {
        const headings = Array.from(document.querySelectorAll('.bases-plus-group-heading'));
        const handle = document.querySelector('.bases-plus-group-heading > .bases-plus-order-handle');
        const rows = document.querySelector('.bases-plus-rows');
        if (!headings.length || !rows) return null;
        const first = headings[0].getBoundingClientRect();
        const dragged = document.querySelector('.bases-plus-group-heading.is-being-dragged');
        const hs = handle ? getComputedStyle(handle) : null;
        return {
          headingWidth: Math.round(first.width),
          rowsWidth: Math.round(rows.getBoundingClientRect().width),
          headingCoversRow: Math.round(first.width) >= Math.round(rows.getBoundingClientRect().width) - 1,
          handle: handle
            ? {
                left: Math.round(handle.getBoundingClientRect().left),
                top: Math.round(handle.getBoundingClientRect().top - first.top),
                height: Math.round(handle.getBoundingClientRect().height),
                opacity: hs.opacity,
                background: hs.backgroundColor,
              }
            : null,
          draggedWidth: dragged ? Math.round(dragged.getBoundingClientRect().width) : null,
          draggedBackground: dragged ? getComputedStyle(dragged).backgroundColor : null,
        };
      })(),
      // 머리(코너)와 본문 첫 열이 같은 x 에서 시작하는지 — 여백 열·화살표 자리를 더하며 어긋나기 쉬운 자리다.
      columnsAligned: (function () {
        const head = document.querySelector('.bases-plus-tl-corner-cols .bases-plus-th');
        const body = document.querySelector('.bases-plus-tl-label .bases-plus-cell');
        if (!head || !body) return null;
        const h = Math.round(head.getBoundingClientRect().left);
        const b = Math.round(body.getBoundingClientRect().left);
        return { head: h, body: b, aligned: h === b };
      })(),
      /*
       * 트랙 배경이 **모든 행에서 실제로 칠해지는지**. 요소가 있고 폭이 맞아도 배경이 죽어 있으면
       * 격자가 통째로 빈다 — T10 의 rowTrackPairing 은 존재·폭만 봐서 그 상태를 놓쳤다(4차 2번).
       */
      trackBackgrounds: (function () {
        const rows = Array.from(document.querySelectorAll('.bases-plus-row')).filter(
          (el) => getComputedStyle(el).display !== 'none'
        );
        const seen = rows.map((row) => {
          const track = row.querySelector(':scope > .bases-plus-tl-track');
          if (!track) return { ok: false, why: 'no-track' };
          const cs = getComputedStyle(track);
          return {
            ok: cs.backgroundImage !== 'none' && cs.backgroundImage.indexOf('repeating-linear-gradient') !== -1,
            width: Math.round(track.getBoundingClientRect().width),
          };
        });
        return {
          rows: seen.length,
          allPainted: seen.every((r) => r.ok),
          brokenAt: seen.map((r, i) => (r.ok ? -1 : i)).filter((i) => i >= 0),
          widths: Array.from(new Set(seen.map((r) => r.width))),
        };
      })(),
      // 연관 행 — 부속물로 보이는지(들여쓰기 16px · 낮은 채도)를 부모와 나란히 잰다(F1).
      /*
       * 헤딩 띠와 그 위의 정박 상자·손잡이가 **같은 색으로 보이는지**(5차 2·3번).
       * 자기 배경을 갖지 않아야 알파가 겹쳐 진해지지도, 옛 색으로 남아 밝아지지도 않는다.
       */
      headingPaint: (function () {
        const heading = document.querySelector('.bases-plus-group-heading');
        if (!heading) return null;
        const tail = heading.querySelector('.bases-plus-tl-group-tail');
        const handle = heading.querySelector('.bases-plus-order-handle');
        const own = (el) => (el ? getComputedStyle(el).backgroundColor : null);
        return {
          band: own(heading),
          tail: own(tail),
          handle: own(handle),
          // 둘 다 투명이어야 띠가 그대로 비쳐 같은 색이 된다.
          tailTransparent: tail ? own(tail) === 'rgba(0, 0, 0, 0)' : null,
          handleTransparent: handle ? own(handle) === 'rgba(0, 0, 0, 0)' : null,
        };
      })(),
      // 헤딩 글자가 가로 스크롤 뒤에도 화면 왼쪽에 남는지 — 선언이 아니라 **좌표**로 본다(1차 27번).
      groupHeadingInk: (function () {
        const el = document.querySelector('.bases-plus-tl-group-inner');
        const view = document.querySelector('.bases-plus-timeline');
        if (!el || !view) return null;
        const box = el.getBoundingClientRect();
        const property = el.querySelector('.bases-plus-group-property');
        const value = el.querySelector('.bases-plus-group-value');
        return {
          left: Math.round(box.left),
          viewLeft: Math.round(view.getBoundingClientRect().left),
          scrollLeft: view.scrollLeft,
          headingOverflow: getComputedStyle(el.closest('.bases-plus-group-heading')).overflow,
          // 속성명과 값이 겹치지 않는지 — 조각마다 sticky 를 걸면 같은 x 로 몰린다.
          // 개수·`+` 묶음이 오른쪽에 남는지 — 스크롤에도 화면 안에 있어야 한다(2차 8번).
          tail: (function () {
            const t = document.querySelector('.bases-plus-tl-group-tail');
            const v = document.querySelector('.bases-plus-timeline');
            if (!t || !v) return null;
            const tb = t.getBoundingClientRect();
            const vb = v.getBoundingClientRect();
            return {
              right: Math.round(tb.right),
              viewRight: Math.round(vb.right),
              inView: tb.right <= vb.right + 1 && tb.left >= vb.left,
              hasAdd: !!t.querySelector('.bases-plus-group-add'),
            };
          })(),
          piecesOverlap:
            property && value
              ? Math.round(property.getBoundingClientRect().right) > Math.round(value.getBoundingClientRect().left)
              : null,
        };
      })(),
      /*
       * 여백 열이 **비어 있지 않은지**. 그룹 순서만 켜면 행에는 손잡이가 안 그려지는데, 그래도 판은
       * 그만큼 안쪽에 붙으므로 그 자리가 비면 트랙이 판 왼쪽 바깥으로 비친다(5차 요청).
       */
      gutterFill: (function () {
        const row = document.querySelector('.bases-plus-row');
        const root = document.querySelector('.bases-plus-view');
        if (!row) return null;
        const cs = getComputedStyle(row, '::before');
        return {
          rootClasses: root ? root.className : null,
          content: cs.content,
          width: cs.width,
          background: cs.backgroundColor,
        };
      })(),
      // 여백 열이 가로 스크롤에도 남는지 — 손잡이와 판이 나란히 고정돼야 한다(1차 31번).
      gutter: (function () {
        const handle = document.querySelector('.bases-plus-row > .bases-plus-order-handle');
        const pane = document.querySelector('.bases-plus-tl-label');
        if (!handle || !pane) return null;
        const hs = getComputedStyle(handle);
        return {
          position: hs.position,
          width: Math.round(handle.getBoundingClientRect().width),
          left: Math.round(handle.getBoundingClientRect().left),
          paneLeft: Math.round(pane.getBoundingClientRect().left),
        };
      })(),
      // 위 층 글자가 가로 스크롤에도 왼쪽에 남는지(E1 과 같은 처리).
      topTierLabel: (function () {
        const el = document.querySelector('.bases-plus-tl-tier .bases-plus-tl-seg-label');
        if (!el) return null;
        const s2 = getComputedStyle(el);
        const box2 = el.getBoundingClientRect();
        return { text: el.textContent, position: s2.position, left: Math.round(box2.left), width: Math.round(box2.width) };
      })(),
    };
    measureScroll();
  }
  /*
   * 색 대화상자 — 팔레트 변수가 모달 안에서도 풀리는지(1차 21번)와, 2026-08-28 에 더한 것들(1.1 묶음 3).
   * 여기서 재는 셋은 전부 "선언은 썼는데 화면에서만 죽는" 계열이라 눈으로는 판정이 안 된다.
   *   - 아홉째 스와치 — 회색 자리가 값을 찾았는가(못 찾으면 빈 네모다)
   *   - 색 선택기 — 코어 --swatch-* 변수를 우리 값으로 덮는 것이 실제로 먹었는가
   *   - 구분선 — 아직 색을 안 고른 검정 칸이 "열째 색" 으로 읽히지 않게 하는 그 선
   * (이 안은 템플릿 리터럴이라 주석에도 백틱을 쓰지 않는다 — 문자열이 그 자리에서 끊긴다.)
   */
  const colorRowEl = document.querySelector('.bases-plus-bar-color-list .bases-plus-bar-color-item');
  const swatches = colorRowEl ? colorRowEl.querySelectorAll('.bases-plus-bar-color-swatch') : [];
  if (swatches.length) {
    const customEl = colorRowEl.querySelector('.bases-plus-bar-color-custom');
    const pickerEl = customEl ? customEl.querySelector('input[type=color]') : null;
    const widthOf = (el) => (el ? Math.round(el.getBoundingClientRect().width) : null);
    result.swatches = Array.from(swatches).map((el) => getComputedStyle(el).backgroundColor);
    result.swatchPainted = result.swatches.every((c) => c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent');
    result.colorModal = {
      기본색줄: !!document.querySelector('.bases-plus-bar-color-default'),
      값줄스와치수: swatches.length,
      스와치폭: widthOf(swatches[0]),
      선택기: pickerEl
        ? {
            폭: widthOf(pickerEl),
            높이: Math.round(pickerEl.getBoundingClientRect().height),
            swatchShadow: getComputedStyle(pickerEl).getPropertyValue('--swatch-shadow').trim(),
            swatchWidth: getComputedStyle(pickerEl).getPropertyValue('--swatch-width').trim(),
            구분선: getComputedStyle(customEl).borderInlineStartWidth,
            여백: getComputedStyle(customEl).marginInlineStart,
          }
        : null,
    };
  }
  // ── 달력 검수(명세 H + 마스터 1차 반영) — 그리드는 **주 단위**라 측정도 주에서 출발한다.
  const calEl = document.querySelector('.bases-plus-calendar');
  if (calEl) {
    const shown = (sel) => Array.from(document.querySelectorAll(sel)).filter((e) => e.offsetParent !== null);
    const boxOfEl = (el) => (el ? [Math.round(el.getBoundingClientRect().width), Math.round(el.getBoundingClientRect().height)] : null);
    const pick = (list) => (list.length ? list[0] : null);
    const weeks = shown('.bases-plus-cal-week');
    const days = shown('.bases-plus-cal-day');
    const heads = shown('.bases-plus-cal-dayhead');
    const todayEl = pick(days.filter((e) => e.classList.contains('is-today')));
    const outsideHead = pick(heads.filter((e) => e.classList.contains('is-outside')));
    const outsideEl = pick(days.filter((e) => e.classList.contains('is-outside')));
    /*
     * **이번 달 안의 주말**만 고른다. 이번 달 밖 칸은 주말이기도 해서(7월 26일은 일요일) 그걸 재면
     * 달 밖 칸이 칠한 배경을 주말 규칙의 것으로 착각한다 — 대조군 없는 측정의 함정이다.
     */
    const weekendEl = pick(days.filter((e) => e.classList.contains('is-weekend') && !e.classList.contains('is-today') && !e.classList.contains('is-outside')));
    const plainEl = pick(days.filter((e) => !e.classList.contains('is-today') && !e.classList.contains('is-outside') && !e.classList.contains('is-weekend')));
    const moreEl = pick(shown('.bases-plus-cal-more'));
    const itemEl = pick(shown('.bases-plus-cal-item'));
    const slotEl = itemEl ? itemEl.closest('.bases-plus-cal-slot') : null;
    const clippedStart = pick(shown('.bases-plus-cal-item.is-clipped-start'));
    const clippedEnd = pick(shown('.bases-plus-cal-item.is-clipped-end'));
    const roundEl = pick(shown('.bases-plus-cal-item').filter((e) => !e.classList.contains('is-clipped-start') && !e.classList.contains('is-clipped-end')));
    const taskEl = pick(shown('.bases-plus-cal-task'));
    const doneEl = pick(shown('.bases-plus-cal-task.is-done'));
    const cancelledEl = pick(shown('.bases-plus-cal-task.is-cancelled'));
    // 오늘 틴트는 **타임라인과 같은 산식**이어야 한다 — 같은 선언을 임시 요소에 얹어 계산값을 나란히 놓는다.
    const gauge = document.createElement('div');
    gauge.style.backgroundColor = 'color-mix(in oklch, var(--color-accent) 15%, transparent)';
    calEl.appendChild(gauge);
    const tintReference = getComputedStyle(gauge).backgroundColor;
    gauge.remove();

    /*
     * **같은 줄이면 같은 높이인가**(마스터 1차 16·22번). 줄이 그리드 행이라 구조적으로 보장되지만,
     * 칩이 그 높이를 채우지 않으면 화면에서는 어긋나 보인다 — 그래서 칩 상자를 줄별로 모아 잰다.
     */
    const laneHeights = weeks.map((weekEl) => {
      const byLane = {};
      Array.from(weekEl.querySelectorAll('.bases-plus-cal-slot')).forEach((el) => {
        if (el.offsetParent === null) return;
        const lane = String(getComputedStyle(el).gridRowStart);
        const height = Math.round(el.getBoundingClientRect().height);
        (byLane[lane] = byLane[lane] || []).push(height);
      });
      return byLane;
    });
    const laneEven = laneHeights.every((byLane) =>
      Object.keys(byLane).every((lane) => byLane[lane].every((h) => Math.abs(h - byLane[lane][0]) <= 1))
    );

    result.calendar = {
      weekCount: weeks.length,
      dayCount: days.length,
      columns: weeks.length ? Array.from(weeks[0].querySelectorAll('.bases-plus-cal-day')).map((e) => Math.round(e.getBoundingClientRect().width)) : [],
      columnsEqual: weeks.length
        ? Array.from(weeks[0].querySelectorAll('.bases-plus-cal-day')).every((e, i, all) => Math.abs(e.getBoundingClientRect().width - all[0].getBoundingClientRect().width) <= 1)
        : null,
      gridGap: getComputedStyle(document.querySelector('.bases-plus-cal-grid')).gap,
      weekGap: weeks.length ? getComputedStyle(weeks[0]).columnGap : null,
      // 격자선은 gap + 배경으로 만든다 — 칸에 테두리가 있으면 인접한 선이 2px 로 겹친다(A3).
      dayBorderWidth: plainEl ? getComputedStyle(plainEl).borderWidth : null,
      weekMinHeight: weeks.length ? getComputedStyle(weeks[0]).minHeight : null,
      rowHeights: weeks.map((e) => Math.round(e.getBoundingClientRect().height)),
      // 배경 칸이 주 바닥까지 닿는가 — 안 닿으면 격자색이 띠로 비친다.
      dayCoversWeek: weeks.every((weekEl) => {
        const day = weekEl.querySelector('.bases-plus-cal-day');
        return day && Math.abs(day.getBoundingClientRect().height - weekEl.getBoundingClientRect().height) <= 1;
      }),
      laneEven: laneEven,
      laneHeights: laneHeights,
      today: todayEl ? { background: getComputedStyle(todayEl).backgroundColor } : null,
      todayNum: pick(heads.filter((e) => e.classList.contains('is-today')))
        ? getComputedStyle(pick(heads.filter((e) => e.classList.contains('is-today'))).querySelector('.bases-plus-cal-daynum')).fontWeight
        : null,
      tintReference: tintReference,
      tintMatches: todayEl ? getComputedStyle(todayEl).backgroundColor === tintReference : null,
      outside: outsideEl ? { background: getComputedStyle(outsideEl).backgroundColor } : null,
      outsideNum: outsideHead ? getComputedStyle(outsideHead.querySelector('.bases-plus-cal-daynum')).color : null,
      weekend: weekendEl ? getComputedStyle(weekendEl).backgroundColor : null,
      // 주말이면서 오늘이면 **오늘이 이긴다** — 두 배경을 섞지 않는다(B1).
      weekendToday: todayEl && todayEl.classList.contains('is-weekend') ? getComputedStyle(todayEl).backgroundColor : null,
      altToken: plainEl ? getComputedStyle(plainEl).getPropertyValue('--background-primary-alt').trim() : null,
      faintToken: plainEl ? getComputedStyle(plainEl).getPropertyValue('--text-faint').trim() : null,
      item: itemEl
        ? Object.assign(css('.bases-plus-cal-item', ['min-height', 'background-color', 'border-radius', 'color', 'font-size', 'overflow', 'cursor']), {
            box: boxOfEl(itemEl),
            // 칩이 줄 높이를 채우는가 — 안 채우면 옆 칸의 큰 칩과 나란해 보이지 않는다.
            fillsSlot: slotEl ? Math.abs(itemEl.getBoundingClientRect().height - slotEl.getBoundingClientRect().height) <= 1 : null,
            // 배경이 **약간 투명**해야 한다(마스터 1차 요청) — 알파가 1 이면 요청이 안 먹은 것이다.
            translucent: getComputedStyle(itemEl).backgroundColor.indexOf('/') !== -1 || getComputedStyle(itemEl).backgroundColor.indexOf('rgba') === 0,
          })
        : null,
      // 여러 날 막대가 **칸을 가로지르는 한 요소**인가(1차 16번). 폭이 한 열보다 넓으면 걸친 것이다.
      spanning: (function () {
        const columnWidth = weeks.length ? weeks[0].querySelector('.bases-plus-cal-day').getBoundingClientRect().width : 0;
        const wide = shown('.bases-plus-cal-slot').filter((e) => e.getBoundingClientRect().width > columnWidth * 1.5);
        return { columnWidth: Math.round(columnWidth), count: wide.length, widest: wide.length ? Math.round(Math.max.apply(null, wide.map((e) => e.getBoundingClientRect().width))) : 0 };
      })(),
      clipped: {
        start: clippedStart ? getComputedStyle(clippedStart).borderRadius : null,
        end: clippedEnd ? getComputedStyle(clippedEnd).borderRadius : null,
        round: roundEl ? getComputedStyle(roundEl).borderRadius : null,
      },
      task: taskEl
        ? {
            background: getComputedStyle(taskEl).backgroundColor,
            minHeight: getComputedStyle(taskEl).minHeight,
            done: doneEl ? { color: getComputedStyle(doneEl).color, decoration: getComputedStyle(doneEl).textDecorationLine } : null,
            cancelled: cancelledEl ? { color: getComputedStyle(cancelledEl).color, decoration: getComputedStyle(cancelledEl).textDecorationLine } : null,
            glyphs: shown('.bases-plus-cal-check').map((e) => e.textContent),
          }
        : null,
      more: moreEl
        ? {
            text: moreEl.textContent,
            box: boxOfEl(moreEl),
            justifyContent: getComputedStyle(moreEl).justifyContent,
            textLeft: (function () {
              const r = document.createRange();
              r.selectNodeContents(moreEl);
              return Math.round(r.getBoundingClientRect().left - moreEl.closest('.bases-plus-cal-week').getBoundingClientRect().left);
            })(),
          }
        : null,
      head: Object.assign(css('.bases-plus-cal-head', ['position', 'top', 'height', 'background-color']), { box: boxOfEl(document.querySelector('.bases-plus-cal-head')) }),
      /*
       * 머리 한 줄이 **좁은 폭에서 감기는지**(1.1 달력-7). 년월과 이동 버튼이 오른쪽으로 오면서 그 묶음이
       * 넷이 됐다 — 컨트롤들의 세로 자리가 하나라도 다르면 줄이 넘어간 것이고 wrapped 가 그 판정이다.
       * 가로 넘침은 위 overflowX(documentElement 기준)가 함께 답한다.
       * (이 자리는 템플릿 리터럴 안이라 주석에도 백틱을 쓰지 않는다 — 문자열이 그 자리에서 끊긴다.)
       */
      headRow: (function () {
        const items = ['.bases-plus-cal-period', '.bases-plus-cal-nav', '.bases-plus-cal-tool', '.bases-plus-cal-modes']
          .map((sel) => document.querySelector(sel))
          .filter((el) => el && getComputedStyle(el).display !== 'none');
        if (items.length === 0) return null;
        // 높이가 제각각이라 top 으로는 못 잰다 — 한 줄인지는 **세로 중심**이 말한다.
        const centers = items.map((el) => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2));
        const toolsEl = document.querySelector('.bases-plus-cal-tools');
        const headEl = document.querySelector('.bases-plus-cal-head');
        const tools = toolsEl.getBoundingClientRect();
        const head = headEl.getBoundingClientRect();
        return {
          count: items.length,
          centers,
          wrapped: Math.max.apply(null, centers) - Math.min.apply(null, centers) > 2,
          headHeight: Math.round(head.height),
          toolsWidth: Math.round(tools.width),
          headWidth: Math.round(head.width),
          // 컨트롤이 상자를 넘겼는가 — 머리는 높이가 고정이라 감기는 대신 넘친다.
          toolsOverflow: toolsEl.scrollWidth - toolsEl.clientWidth,
          headOverflow: headEl.scrollWidth - headEl.clientWidth,
          /*
           * 가로 넘침은 **documentElement.clientWidth 기준**이다 — innerWidth 로 재면 헤드리스 스크롤바
           * 15px 이 포함돼 그만큼의 넘침을 통과로 오판한다.
           */
          docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          // 왼쪽으로 삐져나왔는가(머리 안쪽 여백 기준). 음수면 그만큼 밖이다.
          leftGap: Math.round(tools.left - head.left),
        };
      })(),
      // 기간 이름은 **누를 수 있는 것**이다(년·월 선택) — 버튼인데 글자가 가운데로 가지 않았는지 본다.
      period: (function () {
        const el = document.querySelector('.bases-plus-cal-period');
        if (!el) return null;
        const r = document.createRange();
        r.selectNodeContents(el);
        return { text: el.textContent, justifyContent: getComputedStyle(el).justifyContent, textLeft: Math.round(r.getBoundingClientRect().left - calEl.getBoundingClientRect().left) };
      })(),
      weekdays: Object.assign(css('.bases-plus-cal-weekdays', ['position', 'top']), {
        names: shown('.bases-plus-cal-weekday').map((e) => e.textContent),
        height: Math.round(document.querySelector('.bases-plus-cal-weekday').getBoundingClientRect().height),
      }),
      nav: shown('.bases-plus-cal-nav .bases-plus-pager-button').map(boxOfEl),
      modes: shown('.bases-plus-cal-mode').map((e) => ({ text: e.textContent, active: e.classList.contains('is-active') })),
      // 속성은 칩 **안에** 이름:값 한 줄씩 목록으로 선다(1차 22번 수정).
      props: (function () {
        const el = pick(shown('.bases-plus-cal-item-props'));
        if (!el) return null;
        const row = el.querySelector('.bases-plus-cal-item-prop');
        const valueInput = el.querySelector('.bases-plus-cal-prop-value input');
        return {
          insideChip: !!el.closest('.bases-plus-cal-item'),
          rows: el.querySelectorAll('.bases-plus-cal-item-prop').length,
          text: row ? row.textContent : null,
          nameAfter: row ? getComputedStyle(row.querySelector('.bases-plus-cal-prop-name'), '::after').content : null,
          // 코어가 날짜 값을 입력칸으로 그린다 — 강조색 위라 그 장식을 지웠는지 본다.
          valueInput: valueInput
            ? { background: getComputedStyle(valueInput).backgroundColor, border: getComputedStyle(valueInput).borderWidth, color: getComputedStyle(valueInput).color }
            : null,
        };
      })(),
      // 칩 안 조작 골격(1차 요청 ⑩).
      controls: {
        checkbox: pick(shown('.bases-plus-cal-check-box')) ? pick(shown('.bases-plus-cal-check-box')).textContent : null,
        /*
         * 값 알약(달력-4). 알약이 \`<button>\` 이라 코어가 \`display: inline-flex; justify-content: center\` 를
         * 주는데, 그러면 글자가 **익명 flex 항목**이 되어 \`text-overflow: ellipsis\` 가 아무 일도 하지 않고
         * 가운데로 몰린다(0828 추가 조사 실측). 고친 뒤 기대값은 \`display: block\` · \`textAlign: start\` 다.
         */
        pill: (function () {
          const measure = (el) => {
            if (!el) return null;
            const cs = getComputedStyle(el);
            return {
              text: el.textContent,
              background: cs.backgroundColor,
              display: cs.display,
              textAlign: cs.textAlign,
              // 말줄임이 실제로 걸렸는지 — 넘치는데 잘리지 않으면 글자가 그냥 잘려 나간 것이다.
              clipped: el.scrollWidth > el.clientWidth + 1,
              scrollWidth: el.scrollWidth,
              clientWidth: el.clientWidth,
              maxWidth: cs.maxWidth,
            };
          };
          const all = shown('.bases-plus-cal-item-pill');
          const first = measure(pick(all));
          if (!first) return null;
          /*
           * 첫 알약은 짧은 표본이라 \`clipped\` 가 늘 false 다. 말줄임이 실제로 걸리는지는 **가장 긴 알약**
           * (표본 \`검토 대기 — 2차 확인 필요\`, 11일 칸)에서만 드러나므로 그것을 따로 낸다.
           */
          const longest = all.reduce((best, el) => (best && best.scrollWidth >= el.scrollWidth ? best : el), null);
          first.가장긴알약 = longest === pick(all) ? '(첫 알약과 같다)' : measure(longest);
          return first;
        })(),
      },
      // 2차 8번 — 기본 칩은 배경이 거의 없어야 한다. 색을 켜면 타임라인 산식(20% 채움 + 3px 띠)이다.
      chipPaint: (function () {
        const el = itemEl;
        if (!el) return null;
        const band = document.querySelector('.bases-plus-cal-item.is-band');
        return {
          background: getComputedStyle(el).backgroundColor,
          color: getComputedStyle(el).color,
          tinted: el.classList.contains('is-tinted'),
          bandShadow: band ? getComputedStyle(band).boxShadow : null,
          bandCount: document.querySelectorAll('.bases-plus-cal-item.is-band').length,
          tintedCount: document.querySelectorAll('.bases-plus-cal-item.is-tinted').length,
        };
      })(),
      // 2차 10번 — 속성 줄은 두 열 그리드라 값이 같은 x 에서 시작하고 이름 크기가 값과 같아야 한다.
      propAlign: (function () {
        const listEl = Array.from(document.querySelectorAll('.bases-plus-cal-item-props')).filter((e) => e.offsetParent !== null)[0];
        if (!listEl) return null;
        const names = Array.from(listEl.querySelectorAll('.bases-plus-cal-prop-name'));
        const values = Array.from(listEl.querySelectorAll('.bases-plus-cal-prop-value'));
        const left = (el) => Math.round(el.getBoundingClientRect().left);
        return {
          columns: getComputedStyle(listEl).gridTemplateColumns,
          // 글자가 실제로 어디서 시작하는가 — 상자 왼쪽이 아니라 이름의 왼쪽을 잰다(패딩이 안쪽에 있다).
          indent: names.length
            ? Math.round(names[0].getBoundingClientRect().left - listEl.closest('.bases-plus-cal-item').getBoundingClientRect().left)
            : null,
          titleLeft: (function () {
            const t = listEl.closest('.bases-plus-cal-item').querySelector('.bases-plus-cal-item-text');
            return t ? Math.round(t.getBoundingClientRect().left - listEl.closest('.bases-plus-cal-item').getBoundingClientRect().left) : null;
          })(),
          nameFont: names.length ? getComputedStyle(names[0]).fontSize : null,
          valueFont: values.length ? getComputedStyle(values[0]).fontSize : null,
          fontMatches: names.length && values.length ? getComputedStyle(names[0]).fontSize === getComputedStyle(values[0]).fontSize : null,
          valueLefts: values.map(left),
          // 값의 시작 x 가 하나로 모여야 정렬된 것이다(캡처 지적의 판정선).
          valuesAligned: values.length ? values.every((el) => Math.abs(left(el) - left(values[0])) <= 1) : null,
        };
      })(),
      // 날짜 값은 코어가 **분절 입력칸**으로 그린다 — 칸이 좁으면 줄지 않고 잘린다(캡처: "08/22/:").
      dateValue: (function () {
        const all = Array.from(document.querySelectorAll('.bases-plus-cal-prop-value input[type="date"]'));
        if (!all.length) return null;
        const measured = all.map((el) => {
          const box = el.closest('.bases-plus-cal-prop-value');
          return {
            inputWidth: Math.round(el.getBoundingClientRect().width),
            boxWidth: Math.round(box.getBoundingClientRect().width),
            clipped: el.scrollWidth > Math.ceil(el.getBoundingClientRect().width) + 1,
          };
        });
        return { count: measured.length, clipped: measured.filter((m) => m.clipped).length, narrowest: measured.sort((a, b) => a.boxWidth - b.boxWidth)[0] };
      })(),
      // 4번 지적 — 이름과 값의 세로 정렬·행 간격·체크박스 값의 실물을 줄마다 잰다.
      propRows: (function () {
        // **보이는** 목록에서 잰다 — 첫 요소는 태스크 줄처럼 속성이 없는 슬롯의 빈 목록일 수 있다.
        const listEl = Array.from(document.querySelectorAll('.bases-plus-cal-item-props')).filter((e) => e.offsetParent !== null)[0];
        if (!listEl) return null;
        const rows = Array.from(listEl.querySelectorAll('.bases-plus-cal-item-prop'));
        return rows.map((row) => {
          const name = row.querySelector('.bases-plus-cal-prop-name');
          const value = row.querySelector('.bases-plus-cal-prop-value');
          const nb = name.getBoundingClientRect();
          const vb = value.getBoundingClientRect();
          const child = value.firstElementChild;
          return {
            name: name.textContent,
            nameTop: Math.round(nb.top),
            valueTop: Math.round(vb.top),
            // 두 글자 상자의 위 끝 차이 — 0 이 아니면 눈에 어긋나 보인다(캡처 지적).
            topGap: Math.round(vb.top - nb.top),
            nameHeight: Math.round(nb.height),
            valueHeight: Math.round(vb.height),
            valueFont: getComputedStyle(value).fontSize,
            nameLineHeight: getComputedStyle(name).lineHeight,
            valuePadding: getComputedStyle(value).padding,
            valueMinHeight: getComputedStyle(value).minHeight,
            valueDisplay: getComputedStyle(value).display,
            valueAlignSelf: getComputedStyle(value).alignSelf,
            valueLineHeight: getComputedStyle(value).lineHeight,
            rowGap: getComputedStyle(listEl).rowGap,
            alignItems: getComputedStyle(listEl).alignItems,
            tightToken: getComputedStyle(listEl).getPropertyValue('--line-height-tight').trim(),
            childTag: child ? child.tagName.toLowerCase() : null,
            childClass: child ? child.className : null,
            childHeight: child ? Math.round(child.getBoundingClientRect().height) : null,
            childWidth: child ? Math.round(child.getBoundingClientRect().width) : null,
          };
        });
      })(),
      handles: (function () {
        const el = document.querySelector('.bases-plus-cal-handle.mod-start');
        if (!el) return null;
        const item = el.closest('.bases-plus-cal-item');
        const itemBox = item.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return {
          width: getComputedStyle(el).width,
          cursor: getComputedStyle(el).cursor,
          starts: document.querySelectorAll('.bases-plus-cal-handle.mod-start:not([style*="display: none"])').length,
          ends: document.querySelectorAll('.bases-plus-cal-handle.mod-end:not([style*="display: none"])').length,
          // 손잡이가 칩 안에 온전히 들어와야 이웃의 손잡이와 겹치지 않는다(4차 4번의 가설 중 하나).
          insideItem: box.left >= itemBox.left - 0.5 && box.right <= itemBox.right + 0.5,
          zIndex: getComputedStyle(el).zIndex,
          // 이웃 칩의 손잡이와 얼마나 떨어져 있나 — 0 이하면 붙어 있어 잘못 잡힌다.
          neighbourGap: (function () {
            const ends = Array.from(document.querySelectorAll('.bases-plus-cal-handle.mod-end')).filter((e) => e.offsetParent !== null);
            const starts = Array.from(document.querySelectorAll('.bases-plus-cal-handle.mod-start')).filter((e) => e.offsetParent !== null);
            let closest = null;
            for (const endEl of ends) {
              for (const startEl of starts) {
                if (endEl.closest('.bases-plus-cal-slot') === startEl.closest('.bases-plus-cal-slot')) continue;
                const a = endEl.getBoundingClientRect();
                const b = startEl.getBoundingClientRect();
                if (Math.abs(a.top - b.top) > 2) continue;
                const gap = Math.round(b.left - a.right);
                if (gap >= 0 && (closest === null || gap < closest)) closest = gap;
              }
            }
            return closest;
          })(),
        };
      })(),
      ellipsis: (function () {
        const textEl = document.querySelector('.bases-plus-cal-item-text');
        if (!textEl) return null;
        return {
          textOverflow: getComputedStyle(textEl).textOverflow,
          clipped: Array.from(document.querySelectorAll('.bases-plus-cal-item-text')).some((e) => e.scrollWidth > e.clientWidth + 1),
          chipTextOverflow: getComputedStyle(textEl.closest('.bases-plus-cal-item')).textOverflow,
        };
      })(),
      // 뷰 안에 세로 스크롤을 만들지 않는다 — 임베드는 overflow:hidden 이라 통째로 잘린다(A4).
      viewHeight: Math.round(document.querySelector('.bases-plus-view').getBoundingClientRect().height),
      scrolls: calEl.scrollHeight > calEl.clientHeight,
      notice: (function () {
        const el = document.querySelector('.bases-plus-notice');
        return el ? { shown: getComputedStyle(el).display !== 'none', text: el.textContent } : null;
      })(),
      expandedWeeks: shown('.bases-plus-cal-week.is-expanded').length,
      wrap: calEl.classList.contains('is-wrap')
        ? { whiteSpace: getComputedStyle(document.querySelector('.bases-plus-cal-item-text')).whiteSpace }
        : null,
    };

    const embedEl = document.querySelector('.bases-embed');
    if (embedEl) {
      result.calendarEmbed = {
        embedHeight: Math.round(embedEl.getBoundingClientRect().height),
        contentHeight: Math.round(document.querySelector('.bases-plus-view').getBoundingClientRect().height),
        overflow: getComputedStyle(embedEl).overflow,
        clipped: document.querySelector('.bases-plus-view').getBoundingClientRect().height > embedEl.getBoundingClientRect().height + 1,
      };
    }
  }

  // ── 칸반 (1.1 신규-1) — 디자인 I1 의 기대값을 computed 로 되읽는다 ──────────────────
  if (document.querySelector('.bases-plus-kb-board')) {
    const columns = Array.from(document.querySelectorAll('.bases-plus-kb-column'));
    const board = document.querySelector('.bases-plus-kb-board').getBoundingClientRect();
    const firstCard = document.querySelector('.bases-plus-kb-card');
    const cardBox = firstCard ? firstCard.getBoundingClientRect() : null;
    const head = document.querySelector('.bases-plus-kb-colhead');
    const title = document.querySelector('.bases-plus-kb-card-title');
    const emptyCards = columns
      .map((el) => el.querySelector('.bases-plus-kb-cards'))
      .filter((el) => el && el.querySelectorAll('.bases-plus-kb-card').length === 0)[0];

    result.kanban = {
      columnCount: columns.length,
      // 열 폭은 전부 같아야 한다 — 화면에 맞춰 늘리면 같은 카드가 화면마다 다른 모습이 된다(B2).
      columnWidths: columns.map((el) => Math.round(el.getBoundingClientRect().width)),
      head: head
        ? {
            height: Math.round(head.getBoundingClientRect().height),
            position: getComputedStyle(head).position,
            top: getComputedStyle(head).top,
            // 값·개수의 잉크가 열 왼쪽에서 8px 에 선다(A2).
            valueLeft: Math.round(
              head.querySelector('.bases-plus-group-value').getBoundingClientRect().left -
                head.getBoundingClientRect().left
            ),
            countGap: (function () {
              const value = head.querySelector('.bases-plus-group-value').getBoundingClientRect();
              const count = head.querySelector('.bases-plus-group-count').getBoundingClientRect();
              return Math.round(count.left - value.right);
            })(),
            addShown: getComputedStyle(head.querySelector('.bases-plus-group-add')).opacity,
          }
        : null,
      card: cardBox
        ? {
            radius: getComputedStyle(firstCard).borderTopLeftRadius,
            padding: getComputedStyle(firstCard).paddingTop,
            // 테두리가 border 가 아니라 box-shadow 다(C1) — 네이티브 카드 뷰와 같은 토큰이다.
            border: getComputedStyle(firstCard).borderTopWidth,
            shadow: getComputedStyle(firstCard).boxShadow !== 'none',
            cursor: getComputedStyle(firstCard).cursor,
            // 카드 안 잉크 축 — 체크박스가 없을 때 제목과 속성 이름이 둘 다 카드에서 8px 이다.
            titleLeft: Math.round(title.getBoundingClientRect().left - cardBox.left),
            propLeft: (function () {
              const name = firstCard.querySelector('.bases-plus-cal-prop-name');
              return name ? Math.round(name.getBoundingClientRect().left - cardBox.left) : null;
            })(),
            titleSize: getComputedStyle(title).fontSize,
            titleClamp: getComputedStyle(title).webkitLineClamp,
            // 값 알약은 카드마다 오른쪽 끝이 같은 x 다(C2).
            pillRight: (function () {
              const rights = Array.from(document.querySelectorAll('.bases-plus-kb-card'))
                .map((el) => el.querySelector('.bases-plus-cal-item-pill'))
                .filter((el) => el && getComputedStyle(el).display !== 'none')
                .map((el) => Math.round(el.getBoundingClientRect().right - el.closest('.bases-plus-kb-card').getBoundingClientRect().right));
              return rights.length ? Array.from(new Set(rights)) : null;
            })(),
          }
        : null,
      cardGap: (function () {
        const cards = Array.from(document.querySelectorAll('.bases-plus-kb-cards')).map((el) =>
          Array.from(el.querySelectorAll('.bases-plus-kb-card'))
        );
        for (const list of cards) {
          if (list.length < 2) continue;
          return Math.round(list[1].getBoundingClientRect().top - list[0].getBoundingClientRect().bottom);
        }
        return null;
      })(),
      /* 빈 열도 카드 한 장 높이의 자리를 남긴다 — 문구는 넣지 않는다(B3). */
      emptyColumn: emptyCards
        ? { height: Math.round(emptyCards.getBoundingClientRect().height), children: emptyCards.children.length }
        : null,
      locked: {
        notice: (function () {
          const el = document.querySelector('.bases-plus-notice');
          return el && getComputedStyle(el).display !== 'none' ? el.textContent : null;
        })(),
        cardCursor: firstCard ? getComputedStyle(firstCard).cursor : null,
        addShown: Array.from(document.querySelectorAll('.bases-plus-group-add')).filter(
          (el) => getComputedStyle(el).display !== 'none'
        ).length,
      },
      /* 가로 넘침은 documentElement.clientWidth 기준이다 — innerWidth 는 헤드리스 스크롤바를 포함한다. */
      docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      boardWidth: Math.round(board.width),
      /* 뷰 안에 세로 스크롤을 만들지 않는다(A3) — 임베드가 통째로 잘린다. */
      viewScrollY: (function () {
        const el = document.querySelector('.bases-plus-view');
        return el.scrollHeight - el.clientHeight;
      })(),
    };
  }

  // ── 그래프 (4단계) — H 검수 기준을 computed 값으로 되읽는다 ────────────────────────
  const graphEl = document.querySelector('.bases-plus-graph');
  if (graphEl) {
    /*
     * 토큰이 실제로 무슨 색이 되는지는 **같은 식을 쓰는 요소를 세워** 확인한다. 커스텀 속성을 그대로 읽으면
     * var(--color-base-35) 처럼 치환 전 문자열이 나와 stroke 와 비교할 수 없다.
     */
    const resolve = (expr) => {
      const el = document.createElement('div');
      el.style.color = expr;
      document.body.appendChild(el);
      const value = getComputedStyle(el).color;
      el.remove();
      return value;
    };
    const nums = (sel, attrs) =>
      Array.from(document.querySelectorAll(sel)).reduce((acc, el) => {
        attrs.forEach((name) => acc.push(parseFloat(el.getAttribute(name))));
        return acc;
      }, []);
    const dotEl = document.querySelector('.bases-plus-graph-dot');
    const plotBox = document.querySelector('.bases-plus-graph-plot').getBoundingClientRect();
    const dashedEl = document.querySelector('.bases-plus-graph-line.is-dashed');
    const swatchEl = document.querySelector('.bases-plus-graph-swatch');
    // 세로 좌표가 음수면 그 요소는 플롯 위(범례 자리)에 그려진다 — 목업 첫 렌더가 그랬다(B2).
    const ys = nums('.bases-plus-graph-grid line, .bases-plus-graph-axis line', ['y1', 'y2'])
      .concat(nums('.bases-plus-graph-grid text, .bases-plus-graph-axis text', ['y']));

    result.graph = {
      plot: css('.bases-plus-graph-plot', ['min-height', 'position']),
      plotHeight: Math.round(plotBox.height),
      plotWidth: Math.round(plotBox.width),
      canvas: css('.bases-plus-graph-canvas', ['position', 'overflow-x']),
      grid: css('.bases-plus-graph-grid line', ['stroke', 'stroke-width']),
      graphLineToken: resolve('var(--graph-line)'),
      axisText: css('.bases-plus-graph-axis text', ['fill', 'font-size']),
      textMutedToken: resolve('var(--text-muted)'),
      line: css('.bases-plus-graph-line', ['stroke', 'stroke-width', 'stroke-linecap', 'fill']),
      series1Token: resolve('var(--color-blue)'),
      series2Token: resolve('var(--color-orange)'),
      lineColors: Array.from(document.querySelectorAll('.bases-plus-graph-line')).map((el) => getComputedStyle(el).stroke),
      dashed: dashedEl
        ? { stroke: getComputedStyle(dashedEl).stroke, dasharray: getComputedStyle(dashedEl).strokeDasharray }
        : null,
      dot: css('.bases-plus-graph-dot', ['width', 'height', 'border-width', 'border-color', 'background-color', 'cursor', 'border-radius']),
      backgroundPrimaryToken: resolve('var(--background-primary)'),
      // --cursor-link 가 죽어 있으면 점이 "눌러 열 수 있는 것"으로 안 읽힌다(C3).
      cursorLinkToken: (function () {
        const el = document.createElement('div');
        el.style.cursor = 'var(--cursor-link)';
        document.body.appendChild(el);
        const value = getComputedStyle(el).cursor;
        el.remove();
        return value;
      })(),
      dotHover: css('.sim .bases-plus-graph-dot:nth-child(2)', ['width', 'height']),
      legendSwatch: swatchEl
        ? { background: getComputedStyle(swatchEl).backgroundColor, width: getComputedStyle(swatchEl).width, borderRadius: getComputedStyle(swatchEl).borderRadius }
        : null,
      legendHeight: Math.round(document.querySelector('.bases-plus-graph-legend').getBoundingClientRect().height),
      /*
       * 범례는 이제 **누르는 자리**다 — 코어 button 선언(높이 30px·배경·테두리)을 되돌렸는지,
       * 감춘 줄이 자리를 지키며 흐려지는지는 computed 로만 확인된다.
       */
      legendItem: css('.bases-plus-graph-legend-item', ['height', 'background-color', 'border-width', 'cursor', 'opacity', 'font-size']),
      legendOff: (function () {
        const el = document.querySelector('.bases-plus-graph-legend-item.is-off');
        if (!el) return null;
        const style = getComputedStyle(el);
        return { opacity: style.opacity, display: style.display, pressed: el.getAttribute('aria-pressed'), label: el.getAttribute('aria-label') };
      })(),
      /*
       * 툴팁은 **코어가 띄운다.** 코어는 [aria-label] 위임으로 대상을 잡고 그 대상이 HTMLElement 일 때만
       * 그린다(1.13.6 app.js) — 점이 SVG 면 그 자리에서 죽는다. 그래서 두 조건을 함께 잰다.
       */
      tooltip: dotEl
        ? {
            hasAriaLabel: dotEl.hasAttribute('aria-label'),
            text: dotEl.getAttribute('aria-label'),
            isHtmlElement: dotEl instanceof HTMLElement,
            isSvgElement: dotEl instanceof SVGElement,
            // 코어는 이 둘을 hover 때 다시 읽어 지연과 자리를 정한다(app.js Yg → Ug → Kg).
            delay: dotEl.getAttribute('data-tooltip-delay'),
            placement: dotEl.getAttribute('data-tooltip-position'),
            ourTooltipEls: document.querySelectorAll('.tooltip').length,
          }
        : null,
      negativeYCount: ys.filter((y) => y < 0).length,
      /*
       * y 눈금 글자가 플롯 왼쪽 밖으로 나가면 앞자리가 뷰에 잘린다(400행 화면에서 6,000 이 그랬다).
       * 0 이상이면 글자가 상자 안에 온전히 들어온 것이다.
       */
      /*
       * x 눈금 글자가 서로 겹치는지 — 좁은 폭에서 개수를 줄이는 규칙(B1)이 실제로 먹었는지는
       * 글자 상자를 직접 재야 안다. 0 이하가 하나라도 있으면 두 글자가 붙어 한 덩어리로 읽힌다.
       */
      xLabelGap: (function () {
        const els = Array.from(document.querySelectorAll('.bases-plus-graph-axis text'));
        let min = null;
        for (let i = 1; i < els.length; i++) {
          const gap = Math.round(els[i].getBoundingClientRect().left - els[i - 1].getBoundingClientRect().right);
          if (min === null || gap < min) min = gap;
        }
        return min;
      })(),
      yLabelLeft: (function () {
        const plot = document.querySelector('.bases-plus-graph-plot').getBoundingClientRect();
        let min = null;
        document.querySelectorAll('.bases-plus-graph-grid text').forEach(function (el) {
          const at = Math.round(el.getBoundingClientRect().left - plot.left);
          if (min === null || at < min) min = at;
        });
        return min;
      })(),
      topTickY: Math.min.apply(null, ys),
      /*
       * 숨은 점은 세지 않는다 — 직렬화된 인라인 스타일은 공백 없는 display:none 이라 속성 선택자로는
       * 안 걸린다. 실제로 그려지는지는 computed 값이 답한다(범례로 감춘 시리즈가 여기서 드러난다).
       */
      dots: Array.from(document.querySelectorAll('.bases-plus-graph-dot')).filter(
        (el) => getComputedStyle(el).display !== 'none'
      ).length,
      paths: document.querySelectorAll('.bases-plus-graph-line').length,
      hoverOnly: document.querySelector('.bases-plus-graph-dots').classList.contains('is-hover-only'),
      /*
       * x 창의 스크롤 띠 — 여기서는 **진짜 스크롤 컨테이너**라 손잡이 비율까지 브라우저가 낸 값으로 잰다.
       * 창이 없으면 요소째 감춰야 한다(못 쓰는 컨트롤을 세워 두지 않는다).
       */
      rail: (function () {
        const el = document.querySelector('.bases-plus-graph-rail');
        if (!el) return null;
        const shown = getComputedStyle(el).display !== 'none';
        if (!shown) return { shown: false };
        return {
          shown: true,
          height: getComputedStyle(el).height,
          clientWidth: el.clientWidth,
          scrollWidth: el.scrollWidth,
          scrollLeft: Math.round(el.scrollLeft),
          scrollable: el.scrollWidth > el.clientWidth,
          // 손잡이가 전체의 얼마인가 = 지금 보고 있는 비율.
          thumbRatio: Math.round((el.clientWidth / el.scrollWidth) * 100) / 100,
          // 축과 나란한가 — 왼쪽 눈금 글자 폭만큼 안쪽에서 시작해야 한다.
          startsAtPlot: Math.round(el.getBoundingClientRect().left - document.querySelector('.bases-plus-graph-plot').getBoundingClientRect().left),
        };
      })(),
      notice: (function () {
        const el = document.querySelector('.bases-plus-notice');
        return el ? { shown: getComputedStyle(el).display !== 'none', text: el.textContent } : null;
      })(),
      // 가로 넘침은 clientWidth 로 잰다 — innerWidth 는 헤드리스 스크롤바를 포함해 넘침을 놓친다.
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      /*
       * 뷰가 스크롤바를 얻는지 — 캔버스가 상자보다 1px 만 넓어도 가로 스크롤바가 생기고, 그 15px 이
       * 플롯 높이에서 빠진다(무대 실측: 폭을 900 으로 심었을 때 209, 실제 폭 883 으로 심었을 때 224).
       */
      viewScroll: (function () {
        const el = document.querySelector('.bases-view');
        return { x: el.scrollWidth - el.clientWidth, y: el.scrollHeight - el.clientHeight };
      })(),
    };
  }

  /*
   * **표-7 의 원인을 브라우저에서 직접 잰다** — 알약 칸의 입력에 포커스를 주면 브라우저가 그 입력을 보이게
   * 하려고 컨테이너를 오른쪽으로 스크롤한다. 그러면 알약이 왼쪽으로 밀려 **x 가 커서 밑에서 사라지고**
   * mouseup 이 다른 요소에서 나 click 이 성립하지 않는다. 한 번에 안 지워지던 것이 이것이다.
   *
   * 재고 나서 스크롤·포커스를 되돌린다. 이 값은 **넘치는 칸에서만** 0 이 아니다 — 그래서 두 경우를 다 낸다.
   *
   * x 자리는 **셀 기준**으로 잰다 — 뷰포트 기준으로 재면 포커스가 페이지를 가로로 밀 때(무대가 화면보다
   * 넓은 프리뷰에서 실제로 82px 났다) 그 이동이 알약 이동으로 잘못 읽힌다.
   */
  const chipCells = Array.from(document.querySelectorAll('.bases-plus-chips'));
  if (chipCells.length) {
    result.chipFocusScroll = chipCells.slice(0, 2).map(function (box) {
      const input = box.querySelector('.bases-plus-chip-input');
      const removeEl = box.querySelector('.multi-select-pill-remove-button');
      const cellEl = box.closest('.bases-plus-cell');
      const at = () =>
        removeEl ? Math.round(removeEl.getBoundingClientRect().left - cellEl.getBoundingClientRect().left) : null;
      const overflows = box.scrollWidth > box.clientWidth;
      const before = { scrollLeft: Math.round(box.scrollLeft), xLeft: at() };

      input.focus();
      const plain = { scrollLeft: Math.round(box.scrollLeft), xLeft: at() };

      input.blur();
      box.scrollLeft = before.scrollLeft;
      input.focus({ preventScroll: true });
      const guarded = { scrollLeft: Math.round(box.scrollLeft), xLeft: at() };

      input.blur();
      box.scrollLeft = before.scrollLeft;

      return {
        열: cellEl.getAttribute('data-property'),
        넘침: overflows,
        평시: before,
        포커스: plain,
        // x 가 커서 밑에서 얼마나 달아나는가 — 알약 폭(약 20px)보다 크면 클릭이 성립하지 않는다.
        x이동: plain.xLeft === null ? null : plain.xLeft - before.xLeft,
        포커스_스크롤막음: guarded,
        x이동_스크롤막음: guarded.xLeft === null ? null : guarded.xLeft - before.xLeft,
      };
    });
  }

  /*
   * 막대 채움(1.1 공통-2) — **기본 막대가 정말 옅어졌는지는 computed 값으로만 판정된다.**
   * 강조색 100% 채움이면 rgb 가 진하게 나오고, 20% 섞임이면 배경 쪽으로 밀린 값이 나온다.
   */
  const paintedBarEl = document.querySelector('.bases-plus-tl-bar');
  if (paintedBarEl) {
    const labelEl = document.querySelector('.bases-plus-tl-bar-label');
    result.barPaint = {
      tinted: paintedBarEl.classList.contains('is-tinted'),
      color: getComputedStyle(paintedBarEl).getPropertyValue('--bases-plus-tl-color').trim(),
      background: getComputedStyle(paintedBarEl).backgroundColor,
      boxShadow: getComputedStyle(paintedBarEl).boxShadow,
      labelColor: labelEl ? getComputedStyle(labelEl).color : null,
    };
  }

  document.getElementById('probe').textContent = JSON.stringify(result, null, 1);
})();
`;

const MEASURE_SCRIPT = `
(function () {
  const out = document.getElementById('measure');
  const table = document.querySelector('.bases-plus-table');
  if (!table) { out.textContent = '(표가 없는 모드다 — table · sized · sizedGap · grouped 등에서 쓴다)'; return; }

  const MIN = 40;   // columnWidths.ts MIN_COLUMN_WIDTH
  const MAX = 300;  // tableView.ts MAX_AUTO_FIT_WIDTH
  const shown = (el) => !!el && getComputedStyle(el).display !== 'none';
  const round = (n) => Math.round(n * 100) / 100;

  // tableView.ts measureContent() 와 같은 규칙 — 자식의 넘침 + 부모 여백.
  const contentWidth = (el) => {
    if (!el) return 0;
    let widest = el.scrollWidth;
    for (const child of Array.from(el.children)) {
      widest = Math.max(widest, child.scrollWidth + (el.clientWidth - child.clientWidth));
    }
    return widest;
  };

  /*
   * **고유 폭** — 상자에 갇히지 않은 내용의 폭. \`scrollWidth\` 는 내용이 상자보다 좁으면 **상자 폭**을
   * 돌려주므로(넘칠 때만 내용 폭이다) 위 contentWidth 로는 "지금보다 좁아도 되는 열" 을 찾을 수 없다.
   * 그래서 코어가 열 폭을 잴 때 쓰는 기법을 그대로 빌린다 — app.css:15680-15685 의
   * \`.bases-td.is-measuring * { overflow: visible !important }\` +
   * \`.bases-td.is-measuring *:not(input, select, textarea) { width: max-content !important }\`.
   * 재고 나서 원래대로 되돌린다(스크린샷은 별도 실행이라 오염되지 않는다).
   *
   * \`flex: 0 0 auto\` 를 함께 준다 — 값 요소는 셀(flex 컨테이너)의 항목이라 \`width: max-content\` 만
   * 주면 flex-shrink 가 도로 상자 폭으로 줄여 **잰 값이 늘 배정폭과 같아진다**(실측: 230 이 나와야 할
   * 자리에서 220.75 가 나왔다).
   *
   * \`svg\` 도 뺀다 — 대체 요소라 \`width: max-content\` 가 **기본 치수 300px** 로 풀린다(실측: 헤더
   * 아이콘 하나가 열마다 300 을 얹어 모든 열이 345~364 로 똑같이 나왔다). 코어 규칙에는 없는 예외지만
   * 코어 아이콘은 치수를 갖고 우리 프리뷰의 아이콘 자리는 비어 있어서 여기서만 생기는 함정이다.
   */
  const measuringCss = document.createElement('style');
  measuringCss.textContent =
    '.bases-plus-measuring, .bases-plus-measuring * { overflow: visible !important; }' +
    '.bases-plus-measuring, .bases-plus-measuring *:not(input, select, textarea, svg) { width: max-content !important; max-width: none !important; flex: 0 0 auto !important; }';
  document.head.appendChild(measuringCss);

  const intrinsicWidth = (el) => {
    if (!el) return 0;
    el.classList.add('bases-plus-measuring');
    const width = el.getBoundingClientRect().width;
    el.classList.remove('bases-plus-measuring');
    return width;
  };

  const headers = Array.from(document.querySelectorAll('.bases-plus-thead .bases-plus-th')).filter(shown);
  const rows = Array.from(document.querySelectorAll('.bases-plus-rows .bases-plus-row')).filter(shown);
  const tableBox = table.getBoundingClientRect();
  const columns = headers.map((th, i) => {
    const cells = rows.map((row) => row.querySelectorAll('.bases-plus-cell')[i]).filter(shown);
    const values = cells.map((cell) => cell.querySelector('.bases-plus-value'));
    const label = th.querySelector('.bases-plus-th-label');
    const need = Math.max(contentWidth(label), ...values.map(contentWidth));
    const intrinsic = Math.max(intrinsicWidth(label), ...values.map(intrinsicWidth));
    const box = th.getBoundingClientRect();
    const bodyWidth = cells.length ? round(cells[0].getBoundingClientRect().width) : null;

    return {
      열: th.getAttribute('data-property'),
      // 직렬화된 인라인 flex — Node 가 정한 값이다. 자동 폭이면 \`1 0 <잰폭>px\`, 확정 폭이면 \`0 0 Npx\`.
      정한값: th.style.flex || '(없음)',
      배정폭: round(box.width),
      본문폭: bodyWidth,
      어긋남: bodyWidth === null ? null : round(Math.abs(box.width - bodyWidth)),
      // 브라우저가 본 "내용이 다 보이는 폭" — 코드의 measureContentWidth() 가 레이아웃을 볼 수 있었다면 낸 값.
      // **배정폭보다 작아지지 않는다** — scrollWidth 는 넘칠 때만 내용 폭이다. 그래서 고유폭을 함께 낸다.
      내용폭: Math.ceil(need),
      고유폭: Math.ceil(intrinsic),
      필요폭: Math.min(MAX, Math.max(MIN, Math.ceil(need))),
      필요폭_고유: Math.min(MAX, Math.max(MIN, Math.ceil(intrinsic))),
      상한에걸림: Math.ceil(intrinsic) > MAX,
      잘림: values.some((el) => el && el.scrollWidth > el.clientWidth + 1),
      왼쪽: round(box.left - tableBox.left),
      오른쪽: round(box.right - tableBox.left),
    };
  });

  measuringCss.remove();

  const last = columns[columns.length - 1] || null;
  const rowsEl = document.querySelector('.bases-plus-rows');
  const doc = document.documentElement;

  out.textContent = JSON.stringify({
    화면폭: doc.clientWidth,
    // 넘침은 clientWidth 로 잰다 — innerWidth 는 헤드리스 스크롤바(15px)를 포함해 넘침을 놓친다.
    가로넘침: doc.scrollWidth - doc.clientWidth,
    표: {
      폭: round(tableBox.width),
      clientWidth: table.clientWidth,
      scrollWidth: table.scrollWidth,
      가로스크롤: table.scrollWidth - table.clientWidth,
      // 표가 화면보다 넓으면 **뷰**가 스크롤을 흡수한다(C7) — 표 자신은 내용만큼 늘어나므로 0 이다.
      뷰가로스크롤: (function () {
        const view = document.querySelector('.bases-plus-view');
        return view ? view.scrollWidth - view.clientWidth : null;
      })(),
      행컨테이너폭: rowsEl ? round(rowsEl.getBoundingClientRect().width) : null,
    },
    열: columns,
    마지막열: last && {
      열: last.열,
      오른쪽: last.오른쪽,
      표끝: round(tableBox.width),
      // 0 이면 마지막 열이 표 오른쪽 끝에 닿는다. 양수면 빈 자리가 남고, 음수면 표 밖으로 넘친다.
      빈자리: round(tableBox.width - last.오른쪽),
      끝에닿음: Math.abs(round(tableBox.width - last.오른쪽)) <= 1,
    },
    열폭합: round(columns.reduce((sum, col) => sum + col.배정폭, 0)),
  }, null, 1);
})();
`;

function esc(value) {
	return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const SVG_ATTRS = 'xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
let appSource = null;
let glyphFor = null;

function coreGlyph(name) {
	if (appSource === null) appSource = fs.readFileSync(path.join(ASSETS_DIR, 'app.js'), 'utf8');
	const quoted = (id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

	if (!name.startsWith('lucide-')) {
		const own = appSource.match(new RegExp(`"${quoted(name)}":'([^']*)'`));
		if (own) return `<svg ${SVG_ATTRS} class="svg-icon ${name}">${own[1]}</svg>`;
	}

	const id = name.replace(/^lucide-/, '');
	const at = appSource.search(new RegExp(`(?:"${quoted(id)}"|[,{]${quoted(id)}):\\[\\[`));
	if (at === -1) return null;

	const open = appSource.indexOf('[[', at);
	let depth = 0;
	let close = open;
	for (; close < appSource.length; close++) {
		const c = appSource[close];
		if (c === '"') close = appSource.indexOf('"', close + 1);
		else if (c === '[') depth++;
		else if (c === ']' && --depth === 0) break;
	}
	const shapes = JSON.parse(appSource.slice(open, close + 1).replace(/!0/g, '1').replace(/!1/g, '0').replace(/([[,])(-?)\.(\d)/g, '$1$20.$3'));
	const shape = (s) => {
		switch (s[0]) {
			case 0: return `<line x1="${s[1]}" y1="${s[2]}" x2="${s[3]}" y2="${s[4]}"></line>`;
			case 1: return `<circle cx="${s[1]}" cy="${s[2]}" r="${s[3]}"${s[4] ? ' fill="currentColor"' : ''}></circle>`;
			case 2: return `<polyline points="${s[1]}"></polyline>`;
			case 3: return `<polygon points="${s[1]}"></polygon>`;
			case 4: return `<ellipse cx="${s[1]}" cy="${s[2]}" rx="${s[3]}" ry="${s[4]}"></ellipse>`;
			case 5: return `<rect x="${s[1]}" y="${s[2]}" width="${s[3]}" height="${s[4]}"${s[5] ? ` rx="${s[5]}"` : ''}${s[6] ? ` ry="${s[6]}"` : ''}${s[7] ? ` transform="${s[7]}"` : ''}></rect>`;
			default: return `<path d="${s[1]}"${s[2] ? ' fill="currentColor"' : ''}></path>`;
		}
	};

	return `<svg ${SVG_ATTRS} class="svg-icon lucide-${id}">${shapes.map(shape).join('')}</svg>`;
}

function serializeWithGlyphs(el) {
	glyphFor = coreGlyph;
	try { return serialize(el); } finally { glyphFor = null; }
}

function serialize(el) {
	const cls = Array.from(el.classes).join(' ');
	const attrs = Object.keys(el.attrs)
		.filter((k) => el.attrs[k] !== null && el.attrs[k] !== undefined)
		.map((k) => ` ${k}="${esc(el.attrs[k])}"`)
		.join('');
	const declarations = Object.keys(el.style)
		.filter((name) => el.style[name] !== '' && el.style[name] !== undefined)
		.map((name) => `${name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}:${el.style[name]}`);

	const style = declarations.length ? ` style="${esc(declarations.join(';'))}"` : '';
	const inner = el.tag === 'textarea'
		? esc(el.value || '')
		: el.text
			? esc(el.text)
			: el.children.length
				? el.children.map(serialize).join('')
				: el.iconName ? (glyphFor && glyphFor(el.iconName)) || '<svg class="svg-icon"></svg>' : '';
	const value = el.tag === 'input' && el.value ? ` value="${esc(el.value)}"` : '';
	const disabled = el.tag === 'button' && el.disabled ? ' disabled' : '';
	const open = `<${el.tag}${cls ? ` class="${esc(cls)}"` : ''}${attrs}${value}${disabled}${style}>`;

	return el.tag === 'input' ? open : `${open}${inner}</${el.tag}>`;
}

function findChrome() {
	if (process.env.CHROME) return process.env.CHROME;

	const cacheDir = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
	if (!fs.existsSync(cacheDir)) return null;

	const candidates = [
		['chromium_headless_shell-', ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell-mac'], 'chrome-headless-shell'],
		['chromium-', ['chrome-mac-arm64', 'chrome-mac'], path.join('Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing')],
	];

	for (const [prefix, arches, exeName] of candidates) {
		const builds = fs.readdirSync(cacheDir).filter((n) => n.startsWith(prefix)).sort().reverse();
		for (const build of builds) {
			for (const arch of arches) {
				const exe = path.join(cacheDir, build, arch, exeName);
				if (fs.existsSync(exe)) return exe;
			}
		}
	}

	return null;
}

function runChrome(args) {
	const chrome = findChrome();
	if (!chrome) throw new Error('크로미움을 못 찾았다 — CHROME 환경변수로 실행 파일 경로를 주거나 `npx playwright install chromium` 을 돌린다');

	return cp.execFileSync(chrome, ['--headless', '--disable-gpu', '--no-sandbox', '--virtual-time-budget=3000', ...args], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'ignore'],
	});
}

async function main() {
	const args = process.argv.slice(2);
	const mode = args.find((a) => !a.startsWith('--')) || 'table';
	const flag = (name) => args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
	const flagValue = (name, fallback) => {
		const found = flag(name);
		if (!found) return fallback;
		const at = found.indexOf('=');
		return at === -1 ? fallback : found.slice(at + 1);
	};

	if (!MODES[mode]) throw new Error(`모르는 모드: ${mode} (${Object.keys(MODES).join(' · ')})`);

	if (typeof stub.setLanguage === 'function') stub.setLanguage(flagValue('lang', 'en'));
	if (!fs.existsSync(APP_CSS)) throw new Error(`app.css 가 없다 — 먼저 돌린다: node ${path.relative(process.cwd(), path.join(__dirname, 'extract-app-assets.cjs'))}`);
	if (!fs.existsSync(BUNDLE)) throw new Error('main.js 가 없다 — 먼저 `npm run build`');

	fs.mkdirSync(OUT_DIR, { recursive: true });

	const html = buildPage(await MODES[mode](), {
		mode,
		dark: !!flag('dark'),
		sim: !!flag('sim'),
		width: flagValue('width', '900px'),
	});
	const pagePath = path.join(OUT_DIR, `${mode}.html`);
	fs.writeFileSync(pagePath, html);
	console.log('페이지:', pagePath);

	if (flag('probe') || flag('measure')) {
		const dom = runChrome(['--dump-dom', `file://${pagePath}`]);
		const dump = (id) => {
			const match = dom.match(new RegExp(`<pre id="${id}">([\\s\\S]*?)</pre>`));
			return match
				? match[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
				: `(${id} 결과 없음)`;
		};

		if (flag('probe')) console.log(dump('probe'));
		if (flag('measure')) console.log(dump('measure'));
	}

	if (flag('shot')) {
		const shotPath = path.resolve(OUT_DIR, flagValue('shot', `${mode}.png`));
		const height = { autoWidth: 240, autoWidthSingle: 200, chipsEditing: 240, groupMove: 300, chips: 240, compare: 330, modal: 620, modalNotice: 620, modalLayers: 620, embed: 380, paged: 220, ordering: 200, grouped: 240, groupedPaged: 240, tableReadme: 240, valueOrder: 320, timeline: 260, timelineWide: 260, timelineScrolled: 260, timelineScrolledGroup: 340, timelineOrdering: 260, timelineFill: 260, timelineWeek: 260, timelineGroupOrder: 340, timelineRegression: 900, timelineWeekWide: 260, timelineOutlinks: 320, timelineOutlinksEmbed: 340, timelineOutlinksEmbedCollapsed: 260, timelineColorModal: 440, timelineColor: 260, timelineDefault: 260, timelineDefaultPicked: 260, colorPair: 1000, timelineGrouped: 340, calendar: 700, calendarReadme: 700, calendarStates: 760, calendarExpanded: 740, calendarWeek: 340, calendarEmbed: 340, calendarPicker: 380, calendarPlain: 700, kanban: 560, kanbanLocked: 560, kanbanEmbed: 560, kanbanTitles: 1000, kanbanColors: 560, kanbanLook: 760, kanbanHeights: 1180, kanbanDragging: 560, kanbanEditing: 1060, kanbanReadme: 262, calendarProgress: 700, calendarTasksOnly: 700, calendarTaskSpans: 1350, progressPair: 1000, graph: 300, graphDense: 300, graphSeries: 320, graphRangeZero: 300, graphRangeData: 300, graphRangeManual: 320, graphSized: 240, graphEmpty: 120, graphEmbed: 620, graphLegendOff: 300, graphWindow: 300 }[mode] || 240;
		runChrome([`--window-size=${parseInt(flagValue('width', '900px'), 10) + 20},${height}`, `--screenshot=${shotPath}`, `file://${pagePath}`]);
		console.log('스크린샷:', shotPath);
	}
}

main().catch((error) => {
	console.error(error.message);
	process.exit(1);
});
