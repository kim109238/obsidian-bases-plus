import {
	BooleanValue,
	DateValue,
	LinkValue,
	ListValue,
	Menu,
	NullValue,
	NumberValue,
	ObjectValue,
	StringValue,
	TFile,
	parsePropertyId,
	setIcon,
} from 'obsidian';
import type {
	App,
	BasesAllOptions,
	BasesEntry,
	BasesOptions,
	BasesPropertyId,
	BasesViewConfig,
	BasesViewRegistration,
	Plugin,
	QueryController,
	Value,
} from 'obsidian';
import { PlusTableView, copyColumnWidth, tableOptionParts } from './tableView';
import { formatLikeText as formatLike, parseDateText } from './dateText';
import type { PlusGroupHeading, PlusRow, PlusTableHost } from './tableView';
import type { PagerState, RowPlan } from './rowPlan';
import { addOpenItem, openTarget } from '../shared/openTarget';
import { isEditableProperty, readEditableValue, registeredPropertyType, writeValue } from './cellEditor';
import { collectValues } from './valueOrder';
import {
	IN_PROGRESS_PROPERTY_KEY,
	IN_PROGRESS_VALUE_KEY,
	readInProgressRule,
	resolveEnd,
} from '../shared/inProgress';
import {
	BAR_COLORS_KEY,
	COLOR_BY_KEY,
	DEFAULT_COLOR_KEY,
	barColorCss,
	barColorFor,
	openBarColorModal,
	readBarColors,
	readDefaultColor,
	resolveBarColors,
	saveBarColors,
	saveDefaultColor,
} from './barColors';
import type { BarColor } from './barColors';
import {
	ZOOM_LEVELS,
	addUnits,
	atMidnight,
	axisWidth,
	buildRange,
	buildTiers,
	dateAt,
	screenLanguage,
	startOfUnit,
	weekBandsOf,
	weekStartFor,
	xOf,
	zoomLevelOf,
} from './timelineAxis';
import type { AxisRange, AxisTier, TimelineUnit, ZoomLevel } from './timelineAxis';
import { t } from '../shared/i18n';
import { OPTION_GROUPS, optionGroup } from '../shared/viewConfig';

export const PLUS_TIMELINE_VIEW_TYPE = 'bases-plus-timeline';

const START_DATE_KEY = 'startDate';
const END_DATE_KEY = 'endDate';
const BAR_LABEL_KEY = 'barLabel';
const BAR_LABEL_PICK_KEYS = ['barLabel1', 'barLabel2', 'barLabel3'];
const SHOW_OUTLINKS_KEY = 'showOutlinks';
const SHOW_BACKLINKS_KEY = 'showBacklinks';
const BAR_LABEL_SEPARATOR = ' · ';
const UNIT_KEY = 'timelineUnit';
const LABEL_WIDTH_KEY = 'timelineLabelWidth';

const DEFAULT_LABEL_WIDTH = 320;
const MIN_EXTEND_STEP_UNITS = 2;
const MAX_EXTEND_STEPS = 10;
const RESOLVED_DELAY = 200;
const MIN_LABEL_WIDTH = 40;
const MIN_BAR_WIDTH = 6;
const LABEL_INSET = 8;
const DRAG_THRESHOLD = 3;

const NOTICE_NEEDS_START = 'Choose a start date property to draw the timeline.';

interface TimelineTrack {
	el: HTMLElement;
	barEl: HTMLElement;
	pointEl: HTMLElement;
	labelEl: HTMLElement;
	startHandleEl: HTMLElement;
	endHandleEl: HTMLElement;
	pointStartEl: HTMLElement;
	pointEndEl: HTMLElement;
	left: number;
	width: number;
	top: number;
	active: boolean;
	label: string;
	file: TFile | null;
	start: Date | null;
	end: Date | null;
	point: boolean;
	extended: boolean;
}

function hasEndValue(track: TimelineTrack): boolean {
	return track.end !== null && !track.extended;
}

interface BarRow {
	track: TimelineTrack;
	entry: BasesEntry | null;
	file: TFile | null;
	label: string;
	start: Date | null;
	end: Date | null;
	extended: boolean;
}

type GestureKind = 'move' | 'start' | 'end';

interface BarGesture {
	kind: GestureKind;
	pointerId: number;
	track: TimelineTrack;
	startX: number;
	fromStart: Date;
	fromEnd: Date;
	hadEnd: boolean;
	locked: boolean;
	moved: boolean;
	detachKeys: () => void;
}

interface DividerGesture {
	pointerId: number;
	startX: number;
	startWidth: number;
	moved: boolean;
}

interface LinkedRow {
	el: HTMLElement;
	row: PlusRow;
	track: TimelineTrack;
	attached: boolean;
	parent: PlusRow | null;
	id: string;
}

function linkedIdOf(parent: TFile, child: TFile): string {
	return `${parent.path}\n${child.path}`;
}

const FILE_NAME_PROPERTY = 'file.name';

function linkedEntryOf(app: App, file: TFile): BasesEntry {
	const entry: BasesEntry = {
		file,
		getValue: (property: BasesPropertyId): Value | null => linkedValueOf(app, file, property),
	};

	return entry;
}

function linkedValueOf(app: App, file: TFile, property: BasesPropertyId): Value | null {
	const { type, name } = parsePropertyId(property);

	if (type === 'note') {
		const front = (app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as Record<string, unknown>;
		const key = frontmatterKey(front, name);

		return key === null ? NullValue.value : frontmatterValue(app, file, key, front[key]);
	}

	return type === 'file' ? fileValueOf(app, file, name) : null;
}

function frontmatterKey(front: Record<string, unknown>, name: string): string | null {
	if (Object.prototype.hasOwnProperty.call(front, name)) return name;

	const lowered = name.toLowerCase();

	return Object.keys(front).find((key) => key.toLowerCase() === lowered) ?? null;
}

function frontmatterValue(app: App, file: TFile, key: string, raw: unknown): Value {
	if (raw === null || raw === undefined) return NullValue.value;
	if (key.toLowerCase() === 'tags') return new ListValue(Array.isArray(raw) ? raw.slice() : [raw]);

	if (typeof raw === 'string') {
		return LinkValue.parseFromString(app, raw, file.path) ?? DateValue.parseFromString(raw) ?? new StringValue(raw);
	}
	if (typeof raw === 'number') return new NumberValue(raw);
	if (typeof raw === 'boolean') return new BooleanValue(raw);
	if (Array.isArray(raw)) return new ListValue(raw.slice());

	return new (ObjectValue as unknown as new (value: unknown) => Value)(Object.assign({}, raw));
}

function fileValueOf(app: App, file: TFile, name: string): Value | null {
	switch (name) {
		case 'file': {
			const linktext = app.metadataCache.fileToLinktext(file, '');
			return LinkValue.parseFromString(app, `[[${linktext}]]`, '') ?? new StringValue(file.basename);
		}
		case 'name':
			return new StringValue(file.extension === 'md' ? file.basename : file.name);
		case 'fullname':
			return new StringValue(file.name);
		case 'basename':
			return new StringValue(file.basename);
		case 'path':
			return new StringValue(file.path);
		case 'folder':
			return new StringValue(file.parent?.path ?? file.path.slice(0, Math.max(0, file.path.lastIndexOf('/'))));
		case 'ext':
			return new StringValue(file.extension);
		case 'size':
			return new NumberValue(file.stat.size);
		case 'ctime':
			return DateValue.parseFromString(localDateTime(file.stat.ctime));
		case 'mtime':
			return DateValue.parseFromString(localDateTime(file.stat.mtime));
		default:
			return null;
	}
}

function localDateTime(ms: number): string {
	const at = new Date(ms);
	const two = (n: number): string => (n < 10 ? '0' : '') + String(n);

	return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
}

function readFrontmatterText(front: Record<string, unknown>, property: BasesPropertyId | null): string {
	if (!property) return '';

	const key = property.slice(property.indexOf('.') + 1);
	const raw = front[key];

	return typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';
}

export class PlusTimelineView extends PlusTableView {
	type = PLUS_TIMELINE_VIEW_TYPE;

	private readonly scrollEl: HTMLElement;
	private readonly cornerEl: HTMLElement;
	private readonly dividerEl: HTMLElement;
	private readonly axisEl: HTMLElement;
	private readonly toolsEl: HTMLElement;
	private readonly unitLabelEl: HTMLElement;
	private readonly addButtonEl: HTMLElement;
	private readonly tierEls: HTMLElement[] = [];
	private readonly linkedRows = new Map<string, LinkedRow>();
	private readonly usedLinkIds = new Set<string>();
	private readonly linkToggles = new Map<PlusRow, HTMLElement>();
	private readonly expandedLinks = new Set<string>();
	private backlinkIndex: Map<string, string[]> | null = null;
	private readonly addEls = new Map<HTMLElement, HTMLElement>();
	private readonly tracks: TimelineTrack[] = [];
	private readonly paneScrollEl: HTMLElement;
	private readonly paneSpacerEl: HTMLElement;
	private paneScroll = 0;
	private paneOverflow = 0;
	private range: AxisRange | null = null;
	private tailSteps = 0;
	private headSteps = 0;
	private openAtToday = true;
	private drawnViewName: string | null | undefined = undefined;
	private shownTrackWidth = 0;
	private shownOnce = false;
	private relayoutOnShow = false;
	private shiftOnShow = 0;
	private linkSignature = '';
	private readonly drawnLinks: string[] = [];
	private resolvedTimer = 0;
	private labelWidth = DEFAULT_LABEL_WIDTH;
	private bar: BarGesture | null = null;
	private divider: DividerGesture | null = null;
	private scrollFrame = 0;

	constructor(controller: QueryController, containerEl: HTMLElement, host: PlusTableHost) {
		super(controller, containerEl, host);

		this.rootEl.addClass('is-timeline');

		this.scrollEl = this.rootEl.createDiv({ cls: 'bases-plus-timeline' });
		this.scrollEl.appendChild(this.tableEl);
		this.tableEl.addClass('bases-plus-tl-content');
		this.rootEl.appendChild(this.errorEl);

		this.paneScrollEl = this.tableEl.createDiv({ cls: 'bases-plus-tl-pane-scroll' });
		this.paneSpacerEl = this.paneScrollEl.createDiv({ cls: 'bases-plus-tl-pane-spacer' });
		this.paneScrollEl.hide();
		this.registerDomEvent(this.paneScrollEl, 'scroll', () => this.setPaneScroll(numberOf(this.paneScrollEl, 'scrollLeft')));

		this.headEl.addClass('bases-plus-tl-head');
		this.cornerEl = this.headEl.createDiv({ cls: 'bases-plus-tl-corner' });
		this.headCellsEl = this.cornerEl.createDiv({ cls: 'bases-plus-tl-corner-cols' });
		this.dividerEl = this.cornerEl.createDiv({ cls: 'bases-plus-tl-divider' });
		this.cornerEl.appendChild(this.collapseAllEl);
		const markCollapseHead = (on: boolean): void => this.cornerEl.toggleClass('is-collapse-head-hovered', on);
		this.registerDomEvent(this.headCellsEl, 'pointerover', (evt) => markCollapseHead(isInsideSelector(evt.target, '.bases-plus-th.has-collapse-all')));
		this.registerDomEvent(this.headCellsEl, 'pointerleave', () => markCollapseHead(false));
		this.axisEl = this.headEl.createDiv({ cls: 'bases-plus-tl-axis' });

		this.toolsEl = this.footerEl.createDiv({ cls: 'bases-plus-tl-tools' });
		this.createTool('lucide-zoom-out', t('Zoom out'), () => this.zoom(1));
		this.unitLabelEl = this.toolsEl.createDiv({ cls: 'bases-plus-tl-unit' });
		this.unitLabelEl.setAttr('role', 'button');
		this.unitLabelEl.setAttr('tabindex', '0');
		this.unitLabelEl.setAttr('aria-label', t('Zoom level'));
		this.registerDomEvent(this.unitLabelEl, 'click', (evt) => this.openZoomMenu(evt));
		this.registerDomEvent(this.unitLabelEl, 'keydown', (evt) => {
			if (evt.key !== 'Enter' && evt.key !== ' ') return;

			evt.preventDefault();
			this.openZoomMenu(evt);
		});
		this.createTool('lucide-zoom-in', t('Zoom in'), () => this.zoom(-1));
		const todayEl = this.toolsEl.createEl('button', {
			cls: 'bases-plus-group-more bases-plus-tl-today-button',
			text: t('Today'),
			attr: { type: 'button' },
		});
		this.registerDomEvent(todayEl, 'click', (evt) => {
			evt.preventDefault();
			this.scrollToToday();
		});
		this.createTool('lucide-palette', t('Bar colors'), () => this.openBarColors());
		this.addButtonEl = this.createTool('lucide-plus', t('New item'), () => void this.addItem(null));

		this.registerDomEvent(this.dividerEl, 'pointerdown', (evt) => this.onDividerStart(evt));
		this.registerDomEvent(this.dividerEl, 'pointermove', (evt) => this.onDividerMove(evt));
		this.registerDomEvent(this.dividerEl, 'pointerup', (evt) => this.onDividerEnd(evt));
		this.registerDomEvent(this.dividerEl, 'pointercancel', (evt) => this.onDividerEnd(evt));
		this.registerDomEvent(this.scrollEl, 'scroll', () => {
			this.queueLabels();
			this.extendAtEnd();
			this.extendAtStart();
		});
		this.watchLayout();
		this.registerEvent(
			this.app.metadataCache.on('resolved', () => {
				this.backlinkIndex = null;
				if (this.data && (this.config?.get(SHOW_OUTLINKS_KEY) === true || this.config?.get(SHOW_BACKLINKS_KEY) === true)) {
					this.queueLinkCheck();
				}
			})
		);
		this.registerDomEvent(this.scrollEl, 'wheel', (evt) => this.onWheel(evt), {
			passive: false,
		});
	}

	onunload(): void {
		this.cancelBar();
		if (this.resolvedTimer) timerHostOf(this.rootEl).clearTimeout?.(this.resolvedTimer);
		this.resolvedTimer = 0;
		super.onunload();
	}

	protected buildPlan(): RowPlan {
		this.drawnLinks.length = 0;
		const plan = super.buildPlan();

		if (plan.notice !== null || this.getStartProperty() !== null) return plan;

		return { ...plan, notice: NOTICE_NEEDS_START };
	}

	protected createRowCellsEl(rowEl: HTMLElement): HTMLElement {
		rowEl.addClass('bases-plus-tl-row');
		const labelEl = rowEl.createDiv({ cls: 'bases-plus-tl-label' });
		this.tracks.push(this.createTrack(rowEl));

		return labelEl;
	}

	protected createRow(): PlusRow {
		const row = super.createRow();
		return row;
	}

	protected createHeading(): PlusGroupHeading {
		const heading = super.createHeading();

		const innerEl = heading.el.createDiv({ cls: 'bases-plus-tl-group-inner' });
		innerEl.appendChild(heading.toggleEl);
		innerEl.appendChild(heading.propertyEl);
		innerEl.appendChild(heading.valueEl);

		const tailEl = heading.el.createDiv({ cls: 'bases-plus-tl-group-tail' });
		tailEl.appendChild(heading.countEl);

		tailEl.appendChild(heading.addEl);

		return heading;
	}

	protected afterRender(_plan: RowPlan, properties: BasesPropertyId[]): void {
		const startProperty = this.getStartProperty();
		const endProperty = this.getEndProperty();
		const today = atMidnight(new Date());
		const locale = screenLanguage();
		const level = this.getZoom();
		const weekStart = weekStartFor(locale);

		this.labelWidth = this.readLabelWidth();
		this.syncGroupAdd();

		const rows = this.collectBars(startProperty, endProperty);
		const linkedBars = this.collectLinkedBars(startProperty, endProperty);
		const viewName = typeof this.config?.name === 'string' ? this.config.name : null;
		const switched = this.drawnViewName !== undefined && viewName !== this.drawnViewName;
		this.drawnViewName = viewName;
		if (switched) {
			this.openAtToday = true;
			this.headSteps = 0;
			this.tailSteps = 0;
		}
		const previous = switched ? null : this.range;
		const clientWidth = numberOf(this.scrollEl, 'clientWidth');
		const trackWidth = Math.max(0, clientWidth - this.labelWidth);
		if (clientWidth > 0) this.shownTrackWidth = trackWidth;
		const axisTrack = clientWidth > 0 ? trackWidth : this.shownTrackWidth;
		const scrolledBefore = numberOf(this.scrollEl, 'scrollLeft');
		const fillUnits = axisTrack > 0 ? axisTrack / level.width + 1 : 0;
		const screenUnits = axisTrack > 0 ? Math.ceil(axisTrack / level.width) : 0;
		const tailUnits = screenUnits === 0 ? 0 : screenUnits + this.tailSteps * Math.max(MIN_EXTEND_STEP_UNITS, screenUnits);
		const headUnits = screenUnits === 0 ? 0 : screenUnits + this.headSteps * Math.max(MIN_EXTEND_STEP_UNITS, screenUnits);
		const range = buildRange(datesOf(rows.concat(linkedBars)), level, weekStart, today, fillUnits, tailUnits, headUnits);
		this.linkSignature = this.drawnLinks.join('\n\n');
		this.drawnLinks.length = 0;
		this.range = range;

		this.applyMetrics(range);
		this.syncAxis(buildTiers(range, today, locale));
		this.syncToday(range, today);
		this.syncWeekBands(range);
		this.sweepLinkedRows();
		this.syncBars(rows.concat(linkedBars), range, startProperty);
		this.syncTools(level);
		if (this.isHiddenAfterShown()) {
			this.relayoutOnShow = true;
			this.shiftOnShow += originShift(previous, range);
			return;
		}
		if (clientWidth > 0) this.shownOnce = true;
		this.relayoutOnShow = false;
		this.syncPaneScroll();
		this.measureRows();
		const shift = this.shiftOnShow + originShift(previous, range);
		this.shiftOnShow = 0;
		this.keepViewOnOriginShift(shift, scrolledBefore);
		if (this.openAtToday && trackWidth > 0) {
			this.openAtToday = false;
			this.scrollToToday();
		}
		this.updateLabels();
	}

	private keepViewOnOriginShift(shift: number, scrolledBefore: number): void {
		if (shift === 0) return;

		this.setScrollLeft(scrolledBefore + shift);
	}

	private isHiddenAfterShown(): boolean {
		return this.shownOnce && numberOf(this.scrollEl, 'clientWidth') === 0;
	}

	private relayoutAfterShow(): void {
		this.relayoutOnShow = false;
		this.syncPaneScroll();
		this.measureRows();

		const shift = this.shiftOnShow;
		this.shiftOnShow = 0;
		this.keepViewOnOriginShift(shift, numberOf(this.scrollEl, 'scrollLeft'));
		this.updateLabels();
	}

	protected syncFooter(pager: PagerState | null): void {
		super.syncFooter(pager);
		this.rootEl.appendChild(this.footerEl);
		this.rootEl.appendChild(this.errorEl);
	}

	private getStartProperty(): BasesPropertyId | null {
		return this.readProperty(START_DATE_KEY);
	}

	private getEndProperty(): BasesPropertyId | null {
		return this.readProperty(END_DATE_KEY);
	}

	private readProperty(key: string): BasesPropertyId | null {
		try {
			return this.config.getAsPropertyId(key);
		} catch {
			const raw = this.config.get(key);

			return typeof raw === 'string' && raw !== '' ? (raw as BasesPropertyId) : null;
		}
	}

	private getZoom(): ZoomLevel {
		return zoomLevelOf(this.config.get(UNIT_KEY));
	}

	private readBarLabelProperties(): BasesPropertyId[] {
		const picked = BAR_LABEL_PICK_KEYS.map((key) => this.readProperty(key)).filter(
			(property): property is BasesPropertyId => property !== null
		);

		return picked.length > 0 ? picked : readLegacyBarLabel(this.config);
	}

	private readLabelWidth(): number {
		const stored = Number(this.config.get(LABEL_WIDTH_KEY));

		return Number.isFinite(stored) && stored >= MIN_LABEL_WIDTH ? Math.round(stored) : DEFAULT_LABEL_WIDTH;
	}

	private collectBars(
		startProperty: BasesPropertyId | null,
		endProperty: BasesPropertyId | null
	): BarRow[] {
		const barOf = this.barBuilder(startProperty, endProperty);
		const out: BarRow[] = [];

		for (let i = 0; i < this.rows.length; i++) {
			const row = this.rows[i];
			const track = this.tracks[i];
			if (!track) continue;

			const entry = row.entry;
			if (!entry || this.inCollapsedGroup(row)) {
				out.push({ track, entry: null, file: null, label: '', start: null, end: null, extended: false });
				continue;
			}

			out.push(barOf(track, entry));
		}

		return out;
	}

	private barBuilder(
		startProperty: BasesPropertyId | null,
		endProperty: BasesPropertyId | null
	): (track: TimelineTrack, entry: BasesEntry) => BarRow {
		const labelProperties = this.readBarLabelProperties();
		const rule = readInProgressRule(this.config);
		const today = atMidnight(new Date());

		return (track, entry) => {
			const start = entryDate(entry, startProperty);
			const resolved = start
				? resolveEnd({ rule, entry, start, end: entryDate(entry, endProperty), today })
				: { end: null, extended: false };

			return {
				track,
				entry,
				file: entry.file,
				label: barLabelOf(entry.file, joinLabel(labelProperties.map((prop) => readEditableValue(entry, prop)))),
				start,
				end: resolved.end,
				extended: resolved.extended,
			};
		};
	}

	private syncBars(rows: BarRow[], range: AxisRange, startProperty: BasesPropertyId | null): void {
		const colorProperty = this.readProperty(COLOR_BY_KEY);
		const order = colorProperty ? this.colorValues(colorProperty) : [];
		const colors = colorProperty ? resolveBarColors(order, readBarColors(this.config)) : new Map<string, BarColor>();
		const fallback = readDefaultColor(this.config);

		for (const row of rows) {
			const { track } = row;
			track.file = row.file;
			track.label = row.label;
			track.start = row.start;
			track.end = row.end;

			if (!row.start || startProperty === null) {
				track.active = false;
				track.barEl.hide();
				track.pointEl.hide();
				track.labelEl.hide();
				continue;
			}

			const end = row.end && row.end >= row.start ? row.end : null;
			const point = end === null || end.getTime() === row.start.getTime();
			const left = xOf(range, row.start);
			const right = point ? left : xOf(range, addUnits(end, 'day', 1, range.weekStart));

			track.active = true;
			track.point = point;
			track.left = left;
			track.width = point ? 0 : Math.max(MIN_BAR_WIDTH, right - left);
			track.extended = row.extended;

			const slot = row.entry && colorProperty ? barColorFor(row.entry, colorProperty, order, colors) : null;

			this.paintBar(track, slot ?? fallback);
		}
	}

	private paintBar(track: TimelineTrack, color: BarColor | null): void {
		const name = track.label;

		if (track.point) {
			track.barEl.hide();
			track.pointEl.show();
			track.pointEl.setCssStyles({ left: `${track.left}px` });
		} else {
			track.pointEl.hide();
			track.barEl.show();
			track.barEl.setCssStyles({ left: `${track.left}px`, width: `${track.width}px` });
		}

		track.barEl.toggleClass('is-tinted', color !== null);
		track.pointEl.toggleClass('is-tinted', color !== null);
		track.barEl.toggleClass('is-open-ended', track.extended);
		this.syncBarGestures(track);
		const paint = barColorCss(color);
		track.barEl.setCssProps({ '--bases-plus-tl-color': paint });
		track.pointEl.setCssProps({ '--bases-plus-tl-color': paint });

		track.labelEl.setText(name);
	}

	private updateLabels(): void {
		const scrollLeft = numberOf(this.scrollEl, 'scrollLeft');
		const clientWidth = numberOf(this.scrollEl, 'clientWidth');
		const scrollTop = numberOf(this.scrollEl, 'scrollTop');
		const clientHeight = numberOf(this.scrollEl, 'clientHeight');
		const viewLeft = scrollLeft;
		const viewRight = scrollLeft + Math.max(0, clientWidth - this.labelWidth);
		const windowed = clientHeight > 0;

		for (const track of this.allTracks()) {
			if (!track.active) continue;
			if (windowed && (track.top + 60 < scrollTop || track.top > scrollTop + clientHeight)) continue;

			const width = track.point ? 12 : track.width;
			const visLeft = Math.max(track.left, viewLeft);
			const visRight = Math.min(track.left + width, viewRight);

			if (visRight - visLeft <= 0 && clientWidth > 0) {
				track.labelEl.hide();
				continue;
			}

			const left = Math.max(track.left, viewLeft) + LABEL_INSET;
			track.labelEl.show();
			track.labelEl.setCssStyles({ left: `${left}px` });

		}
	}

	private queueLabels(): void {
		const view = this.rootEl.ownerDocument?.defaultView as
			| { requestAnimationFrame?: (cb: () => void) => number; cancelAnimationFrame?: (id: number) => void }
			| undefined;

		if (typeof view?.requestAnimationFrame !== 'function') {
			this.updateLabels();
			return;
		}

		if (this.scrollFrame) return;

		this.scrollFrame = view.requestAnimationFrame(() => {
			this.scrollFrame = 0;
			this.updateLabels();
		});
	}

	private measureRows(): void {
		for (let i = 0; i < this.tracks.length; i++) {
			this.tracks[i].top = numberOf(this.rows[i]?.el, 'offsetTop');
		}

		this.linkedRows.forEach((linked) => {
			if (linked.attached) linked.track.top = numberOf(linked.el, 'offsetTop');
		});
	}

	private *allTracks(): Generator<TimelineTrack> {
		for (const track of this.tracks) yield track;
		for (const linked of this.linkedRows.values()) {
			if (linked.attached) yield linked.track;
		}
	}

	private applyMetrics(range: AxisRange): void {
		const width = axisWidth(range);

		this.scrollEl.setCssProps({
			'--bases-plus-tl-label-width': `${this.labelWidth}px`,
			'--bases-plus-tl-unit-width': `${range.width}px`,
			'--bases-plus-tl-axis-width': `${width}px`,
		});
	}

	private syncAxis(tiers: AxisTier[]): void {
		while (this.tierEls.length < tiers.length) {
			this.tierEls.push(this.axisEl.createDiv({ cls: 'bases-plus-tl-tier' }));
		}

		for (let i = 0; i < this.tierEls.length; i++) {
			const tierEl = this.tierEls[i];
			const tier = tiers[i];

			if (!tier) {
				tierEl.hide();
				continue;
			}

			tierEl.show();
			tierEl.toggleClass('is-last', tier.last);
			tierEl.empty();

			for (const segment of tier.segments) {
				const segEl = tierEl.createDiv({ cls: 'bases-plus-tl-seg' });
				segEl.setCssStyles({ left: `${segment.left}px`, width: `${segment.width}px` });
				const labelEl = segEl.createDiv({ cls: 'bases-plus-tl-seg-label', text: segment.label });
				labelEl.toggleClass('is-today', segment.today);
			}
		}
	}

	private outlinksOf(file: TFile | null): TFile[] {
		if (!file) return [];

		const links = this.app.metadataCache.resolvedLinks?.[file.path];
		if (!links) return [];

		const out: TFile[] = [];
		for (const path of Object.keys(links)) {
			if (path === file.path) continue;

			const target = this.app.vault.getFileByPath(path);
			if (target) out.push(target);
		}

		return out;
	}

	private queueLinkCheck(): void {
		const host = timerHostOf(this.rootEl);
		if (this.resolvedTimer || typeof host.setTimeout !== 'function') return;

		this.resolvedTimer = host.setTimeout(() => {
			this.resolvedTimer = 0;
			if (this.linkSignatureNow() !== this.linkSignature) this.onDataUpdated();
		}, RESOLVED_DELAY);
	}

	private linkSignatureNow(): string {
		const outlinks = this.config.get(SHOW_OUTLINKS_KEY) === true;
		const backlinks = this.config.get(SHOW_BACKLINKS_KEY) === true;
		if (!outlinks && !backlinks) return '';

		const parts: string[] = [];
		for (const row of this.rows) {
			const file = row.entry?.file;
			if (file) parts.push(linkSignatureOf(file, this.linkedFilesOf(file, outlinks, backlinks)));
		}

		return parts.join('\n\n');
	}

	private backlinksOf(file: TFile | null): TFile[] {
		if (!file) return [];

		const out: TFile[] = [];
		for (const path of this.getBacklinkIndex().get(file.path) ?? []) {
			if (path === file.path) continue;

			const source = this.app.vault.getFileByPath(path);
			if (source) out.push(source);
		}

		return out;
	}

	private getBacklinkIndex(): Map<string, string[]> {
		if (this.backlinkIndex) return this.backlinkIndex;

		const index = new Map<string, string[]>();
		const all = this.app.metadataCache.resolvedLinks ?? {};
		for (const source of Object.keys(all)) {
			for (const target of Object.keys(all[source] ?? {})) {
				const list = index.get(target);
				if (list) list.push(source);
				else index.set(target, [source]);
			}
		}
		this.backlinkIndex = index;

		return index;
	}

	private linkedFilesOf(file: TFile | null, outlinks: boolean, backlinks: boolean): TFile[] {
		const byPath = new Map<string, TFile>();

		if (outlinks) for (const one of this.outlinksOf(file)) byPath.set(one.path, one);
		if (backlinks) for (const one of this.backlinksOf(file)) byPath.set(one.path, one);

		return Array.from(byPath.values()).sort((a, b) => a.basename.localeCompare(b.basename));
	}

	protected afterRowAppended(row: PlusRow): void {
		const outlinks = this.config.get(SHOW_OUTLINKS_KEY) === true;
		const backlinks = this.config.get(SHOW_BACKLINKS_KEY) === true;
		const on = outlinks || backlinks;
		const file = row.entry?.file ?? null;
		const children = on ? this.linkedFilesOf(file, outlinks, backlinks) : [];

		if (on && file) this.drawnLinks.push(linkSignatureOf(file, children));
		this.syncLinkToggle(row, file, on, children.length > 0);
		if (!file || children.length === 0 || !this.expandedLinks.has(file.path)) return;
		if (this.inCollapsedGroup(row)) return;

		const properties = this.getColumns();
		const propertyTypes = properties.map((property) => registeredPropertyType(this.app, property));

		for (const child of children) {
			const linked = this.getLinkedRow(linkedIdOf(file, child));
			const entry = linkedEntryOf(this.app, child);
			linked.parent = row;
			linked.attached = true;
			linked.el.show();
			linked.row.entry = entry;
			this.syncCells(linked.row, entry, properties, propertyTypes);
			this.syncLinkedCells(linked);
			this.placeRowEl(linked.el);
		}
	}

	private syncLinkedCells(linked: LinkedRow): void {
		linked.row.cells.forEach((cell, i) => {
			copyColumnWidth(linked.parent?.cells[i]?.el, cell.el);
			cell.valueEl.toggleClass('markdown-rendered', cell.property === FILE_NAME_PROPERTY);
		});
	}

	protected afterColumnWidths(): void {
		this.linkedRows.forEach((linked) => this.syncLinkedCells(linked));
		this.syncPaneScroll();
	}

	protected extraMeasuredCells(index: number): HTMLElement[] {
		const out: HTMLElement[] = [];
		const rendering = this.isRendering();

		this.linkedRows.forEach((linked, id) => {
			const cellEl = linked.row.cells[index]?.el;
			const shown = rendering ? this.usedLinkIds.has(id) : linked.attached;
			if (shown && cellEl) out.push(cellEl);
		});

		return out;
	}

	private syncLinkToggle(row: PlusRow, file: TFile | null, on: boolean, has: boolean): void {
		const cell = row.cells[0];
		if (!cell) return;

		const existing = this.linkToggles.get(row);
		if (!on) {
			existing?.hide();
			return;
		}

		const toggleEl = existing ?? this.createLinkToggle(row);
		toggleEl.show();
		cell.el.prepend(toggleEl);
		toggleEl.toggleClass('is-empty', !has || !file);

		const expanded = has && !!file && this.expandedLinks.has(file.path);
		toggleEl.toggleClass('is-collapsed', !expanded);
		toggleEl.setAttr('aria-expanded', expanded ? 'true' : 'false');
	}

	private createLinkToggle(row: PlusRow): HTMLElement {
		const toggleEl = row.cells[0].el.createDiv({ cls: 'bases-plus-tl-link-toggle collapse-icon' });
		setIcon(toggleEl, 'right-triangle');
		toggleEl.setAttr('role', 'button');

		this.registerDomEvent(toggleEl, 'click', (evt) => {
			evt.preventDefault();
			evt.stopPropagation();

			const path = row.entry?.file?.path;
			if (!path) return;

			if (this.expandedLinks.has(path)) this.expandedLinks.delete(path);
			else this.expandedLinks.add(path);

			this.onDataUpdated();
		});
		this.linkToggles.set(row, toggleEl);

		return toggleEl;
	}

	private getLinkedRow(id: string): LinkedRow {
		const existing = this.linkedRows.get(id);
		this.usedLinkIds.add(id);
		if (existing) return existing;

		const el = this.rowsEl.createDiv({ cls: 'bases-plus-row bases-plus-tl-row is-linked' });
		el.setAttr('data-linked-id', id);
		const cellsEl = el.createDiv({ cls: 'bases-plus-tl-label' });
		const track = this.createTrack(el);
		const handleEl = el.createDiv();
		handleEl.hide();
		const row: PlusRow = { el, cellsEl, cells: [], entry: null, handleEl, groupId: null };
		const linked: LinkedRow = { el, row, track, attached: false, parent: null, id };

		this.registerDomEvent(el, 'contextmenu', (evt) => {
			if (evt.defaultPrevented || !row.entry) return;

			evt.preventDefault();
			const menu = new Menu();
			addOpenItem(menu, this.app, row.entry.file, this.getOpenMode());
			menu.showAtMouseEvent(evt);
		});

		this.linkedRows.set(id, linked);

		return linked;
	}

	private collectLinkedBars(startProperty: BasesPropertyId | null, endProperty: BasesPropertyId | null): BarRow[] {
		const barOf = this.barBuilder(startProperty, endProperty);
		const out: BarRow[] = [];

		this.linkedRows.forEach((linked, id) => {
			if (!this.usedLinkIds.has(id) || !linked.row.entry) return;

			out.push(barOf(linked.track, linked.row.entry));
		});

		return out;
	}

	private sweepLinkedRows(): void {
		this.linkedRows.forEach((linked, id) => {
			if (this.usedLinkIds.has(id)) return;

			for (const cell of linked.row.cells) cell.stopEdit?.();
			linked.el.remove();
			linked.attached = false;
		});
		this.usedLinkIds.clear();
	}

	private syncToday(range: AxisRange, today: Date): void {
		const at = startOfUnit(today, range.unit, range.weekStart);

		this.scrollEl.setCssProps({ '--bases-plus-tl-today-left': `${xOf(range, at)}px` });
	}

	private syncWeekBands(range: AxisRange): void {
		const bands = weekBandsOf(range);

		this.scrollEl.setCssProps({
			'--bases-plus-tl-weekend-left': `${bands.weekendLeft}px`,
			'--bases-plus-tl-week-left': `${bands.weekLeft}px`,
		});
		this.scrollEl.toggleClass('is-week-bands', bands.enabled);
	}

	private syncTools(level: ZoomLevel): void {
		this.unitLabelEl.setText(levelName(level));

		if (this.getGroupProperty() === null) this.addButtonEl.show();
		else this.addButtonEl.hide();
	}

	private zoom(step: number, anchorX?: number): void {
		const range = this.range;
		if (!range) return;

		const at = ZOOM_LEVELS.findIndex((level) => level.id === this.getZoom().id);
		const next = ZOOM_LEVELS[at + step];
		if (!next) return;

		const clientWidth = numberOf(this.scrollEl, 'clientWidth');
		const trackWidth = Math.max(0, clientWidth - this.labelWidth);
		const anchor = anchorX === undefined ? trackWidth / 2 : anchorX;
		const anchorDate = dateAt(range, numberOf(this.scrollEl, 'scrollLeft') + anchor);

		this.config.set(UNIT_KEY, next.id);
		this.onDataUpdated();

		const after = this.range;
		if (!after) return;

		this.setScrollLeft(xOf(after, anchorDate) - anchor);
	}

	private openZoomMenu(evt: Event): void {
		evt.preventDefault();

		const current = this.getZoom();
		const menu = new Menu();

		for (const level of ZOOM_LEVELS) {
			menu.addItem((item) =>
				item
					.setTitle(levelName(level))
					.setChecked(level.id === current.id)
					.onClick(() => this.zoomTo(level))
			);
		}

		const mouse = evt as MouseEvent;
		if (typeof mouse.clientX === 'number') {
			menu.showAtMouseEvent(mouse);
			return;
		}

		const box = this.unitLabelEl.getBoundingClientRect();
		menu.showAtPosition({ x: box.left, y: box.top });
	}

	private zoomTo(level: ZoomLevel): void {
		const at = ZOOM_LEVELS.findIndex((item) => item.id === this.getZoom().id);
		const to = ZOOM_LEVELS.findIndex((item) => item.id === level.id);
		if (at === -1 || to === -1 || at === to) return;

		this.zoom(to - at);
	}

	private onWheel(evt: WheelEvent): void {
		if (!evt.ctrlKey && !evt.metaKey) {
			this.onPaneWheel(evt);
			return;
		}

		evt.preventDefault();
		const box = rectOf(this.scrollEl);
		const anchor = box ? evt.clientX - box.left - this.labelWidth : undefined;

		this.zoom(evt.deltaY > 0 ? 1 : -1, anchor === undefined ? undefined : Math.max(0, anchor));
	}

	private syncPaneScroll(): void {
		if (this.isHiddenAfterShown()) {
			this.relayoutOnShow = true;
			return;
		}

		const columns = Array.from(this.headCellsEl.children as unknown as ArrayLike<HTMLElement>).filter((el) => el.hasClass('bases-plus-th'));
		const total = columns.reduce((sum, el) => sum + numberOf(el, 'offsetWidth'), 0);
		const overflow = Math.max(0, Math.round(total - numberOf(this.headCellsEl, 'clientWidth')));

		this.paneOverflow = overflow;
		if (overflow < 1) {
			this.paneScrollEl.hide();
			this.setPaneScroll(0);
			return;
		}

		this.paneScrollEl.show();
		this.paneSpacerEl.setCssStyles({ width: `${this.labelWidth + overflow}px` });

		const next = Math.min(this.paneScroll, overflow);
		setScrollLeftOf(this.paneScrollEl, next);
		this.setPaneScroll(next);
	}

	private setPaneScroll(value: number): void {
		const at = Math.max(0, Math.min(Math.round(value), this.paneOverflow));

		this.paneScroll = at;
		this.scrollEl.setCssProps({ '--bases-plus-tl-pane-scroll': `${at}px` });
		this.scrollEl.toggleClass('is-pane-scrolled', at > 0);
	}

	private onPaneWheel(evt: WheelEvent): void {
		if (!this.isOverPane(evt)) return;

		const shifted = evt.deltaX === 0 && evt.shiftKey;
		const dx = shifted ? evt.deltaY : evt.deltaX;
		const dy = shifted ? 0 : evt.deltaY;
		if (dx === 0) return;

		evt.preventDefault();
		if (Math.abs(dy) > Math.abs(dx)) {
			scrollVertically(this.scrollEl, dy, evt.timeStamp);
			return;
		}
		const outer = scrollInnerHorizontally(evt.target, this.scrollEl, dx, evt.timeStamp);
		if (outer === 0 || this.paneOverflow < 1) return;

		const want = takeScrollRest(this.paneScrollEl, outer, evt.timeStamp);
		const next = Math.max(0, Math.min(this.paneScroll + want, this.paneOverflow));
		const applied = Math.round(next) - this.paneScroll;
		keepScrollRest(this.paneScrollEl, outer, next === this.paneScroll + want ? want - applied : 0, evt.timeStamp);
		if (applied === 0) return;

		setScrollLeftOf(this.paneScrollEl, this.paneScroll + applied);
		this.setPaneScroll(this.paneScroll + applied);
	}

	private isOverPane(evt: WheelEvent): boolean {
		if (evt.target === this.scrollEl) return false;
		if (isInsideSelector(evt.target, '.bases-plus-tl-pane-scroll')) return false;
		if (isInsidePane(evt.target)) return true;

		const corner = boxOf(this.cornerEl);
		return !!corner && corner.right > corner.left && evt.clientX >= corner.left && evt.clientX < corner.right;
	}

	private extendAtEnd(): void {
		const clientWidth = numberOf(this.scrollEl, 'clientWidth');
		const scrollWidth = numberOf(this.scrollEl, 'scrollWidth');
		if (clientWidth <= 0 || scrollWidth <= clientWidth || !this.range) return;
		if (clientWidth - this.labelWidth < this.range.width || this.tailSteps >= MAX_EXTEND_STEPS) return;

		if (numberOf(this.scrollEl, 'scrollLeft') + clientWidth < scrollWidth - this.range.width) return;

		this.tailSteps++;
		this.onDataUpdated();
	}

	private extendAtStart(): void {
		const clientWidth = numberOf(this.scrollEl, 'clientWidth');
		const scrollWidth = numberOf(this.scrollEl, 'scrollWidth');
		if (clientWidth <= 0 || scrollWidth <= clientWidth || !this.range) return;
		if (clientWidth - this.labelWidth < this.range.width || this.headSteps >= MAX_EXTEND_STEPS) return;

		if (numberOf(this.scrollEl, 'scrollLeft') > this.range.width) return;

		this.headSteps++;
		this.onDataUpdated();
	}

	private watchLayout(): void {
		const view = this.scrollEl.ownerDocument?.defaultView as
			| { ResizeObserver?: new (callback: () => void) => { observe(el: HTMLElement): void; disconnect(): void } }
			| undefined;
		if (typeof view?.ResizeObserver !== 'function') return;

		const observer = new view.ResizeObserver(() => {
			const clientWidth = numberOf(this.scrollEl, 'clientWidth');
			if (!this.data || clientWidth <= 0) return;

			if (this.openAtToday) {
				if (clientWidth - this.labelWidth > 0) this.onDataUpdated();
				return;
			}
			if (this.relayoutOnShow) this.relayoutAfterShow();
		});

		observer.observe(this.scrollEl);
		this.register(() => observer.disconnect());
	}

	private scrollToToday(): void {
		const range = this.range;
		if (!range) return;

		const clientWidth = numberOf(this.scrollEl, 'clientWidth');
		const trackWidth = Math.max(0, clientWidth - this.labelWidth);
		const at = xOf(range, startOfUnit(atMidnight(new Date()), range.unit, range.weekStart));

		this.setScrollLeft(at - trackWidth / 2);
	}

	private setScrollLeft(value: number): void {
		const target = this.scrollEl as unknown as { scrollLeft?: number };
		if (typeof target.scrollLeft !== 'number') return;

		target.scrollLeft = Math.max(0, Math.round(value));
		this.updateLabels();
	}

	private onDividerStart(evt: PointerEvent): void {
		if (evt.button !== 0 || this.divider) return;

		evt.preventDefault();
		evt.stopPropagation();
		this.divider = {
			pointerId: evt.pointerId,
			startX: evt.clientX,
			startWidth: this.labelWidth,
			moved: false,
		};
		this.dividerEl.addClass('is-active');
		capturePointer(this.dividerEl, evt.pointerId);
	}

	private onDividerMove(evt: PointerEvent): void {
		const gesture = this.divider;
		if (!gesture || gesture.pointerId !== evt.pointerId) return;

		evt.preventDefault();
		const clientWidth = numberOf(this.scrollEl, 'clientWidth');
		const max = clientWidth > 0 ? Math.round(clientWidth / 2) : Number.MAX_SAFE_INTEGER;
		const width = Math.min(max, Math.max(MIN_LABEL_WIDTH, Math.round(gesture.startWidth + (evt.clientX - gesture.startX))));

		if (width === this.labelWidth) return;

		gesture.moved = true;
		this.labelWidth = width;
		this.scrollEl.setCssProps({ '--bases-plus-tl-label-width': `${width}px` });
		this.syncPaneScroll();
		this.updateLabels();
	}

	private onDividerEnd(evt: PointerEvent): void {
		const gesture = this.divider;
		if (!gesture || gesture.pointerId !== evt.pointerId) return;

		this.divider = null;
		this.dividerEl.removeClass('is-active');
		releasePointer(this.dividerEl, evt.pointerId);

		if (!gesture.moved) return;

		this.config.set(LABEL_WIDTH_KEY, this.labelWidth);
	}

	private createTrack(rowEl: HTMLElement): TimelineTrack {
		const el = rowEl.createDiv({ cls: 'bases-plus-tl-track' });
		const barEl = el.createDiv({ cls: 'bases-plus-tl-bar' });
		const pointEl = el.createDiv({ cls: 'bases-plus-tl-point' });
		const labelEl = el.createDiv({ cls: 'bases-plus-tl-bar-label' });
		const startHandleEl = barEl.createDiv({ cls: 'bases-plus-tl-bar-handle mod-start' });
		const endHandleEl = barEl.createDiv({ cls: 'bases-plus-tl-bar-handle mod-end' });
		const pointStartEl = pointEl.createDiv({ cls: 'bases-plus-tl-point-handle mod-start' });
		const pointEndEl = pointEl.createDiv({ cls: 'bases-plus-tl-point-handle mod-end' });

		const track: TimelineTrack = {
			el,
			barEl,
			pointEl,
			labelEl,
			startHandleEl,
			endHandleEl,
			pointStartEl,
			pointEndEl,
			left: 0,
			width: 0,
			top: 0,
			active: false,
			label: '',
			file: null,
			start: null,
			end: null,
			point: false,
			extended: false,
		};

		barEl.hide();
		pointEl.hide();
		labelEl.hide();

		this.bindBar(track, barEl, 'move');
		this.bindBar(track, startHandleEl, 'start');
		this.bindBar(track, endHandleEl, 'end');
		this.bindBar(track, pointEl, 'move');
		this.bindBar(track, pointStartEl, 'start');
		this.bindBar(track, pointEndEl, 'end');
		this.registerDomEvent(el, 'click', (evt) => this.onEmptyTrackClick(track, evt));

		return track;
	}

	private bindBar(track: TimelineTrack, el: HTMLElement, kind: GestureKind): void {
		this.registerDomEvent(el, 'pointerdown', (evt) => this.onBarStart(track, kind, evt));
		this.registerDomEvent(el, 'pointermove', (evt) => this.onBarMove(evt));
		this.registerDomEvent(el, 'pointerup', (evt) => this.onBarEnd(evt));
		this.registerDomEvent(el, 'pointercancel', () => this.cancelBar());
		this.registerDomEvent(el, 'contextmenu', (evt) => {
			if (evt.defaultPrevented || !track.file) return;

			evt.preventDefault();
			const menu = new Menu();
			addOpenItem(menu, this.app, track.file, this.getOpenMode());
			menu.showAtMouseEvent(evt);
		});
	}

	private barGestures(track: TimelineTrack): Record<GestureKind, boolean> {
		const startProperty = this.getStartProperty();
		const endProperty = this.getEndProperty();
		const startWritable = isEditableProperty(startProperty);
		const endWritable = isEditableProperty(endProperty);

		return {
			start: startWritable && endProperty !== null,
			end: endWritable && !track.extended,
			move: startWritable && (!hasEndValue(track) || endProperty === null || endWritable),
		};
	}

	private syncBarGestures(track: TimelineTrack): void {
		const allowed = this.barGestures(track);

		for (const el of [track.startHandleEl, track.pointStartEl]) {
			if (allowed.start) el.show();
			else el.hide();
		}
		for (const el of [track.endHandleEl, track.pointEndEl]) {
			if (allowed.end) el.show();
			else el.hide();
		}
		track.barEl.toggleClass('is-locked', !allowed.move);
		track.pointEl.toggleClass('is-locked', !allowed.move);
	}

	private onBarStart(track: TimelineTrack, kind: GestureKind, evt: PointerEvent): void {
		if (evt.button !== 0 || this.bar || !track.active || !track.start) return;

		const allowed = this.barGestures(track);
		if (kind !== 'move' && !allowed[kind]) return;

		evt.preventDefault();
		evt.stopPropagation();

		this.bar = {
			kind,
			pointerId: evt.pointerId,
			track,
			startX: evt.clientX,
			fromStart: track.start,
			fromEnd: track.end ?? track.start,
			hadEnd: hasEndValue(track),
			locked: kind === 'move' && !allowed.move,
			moved: false,
			detachKeys: this.watchEscape(),
		};

		if (!this.bar.locked) track.barEl.addClass('is-dragging');
		capturePointer(evt.target as HTMLElement, evt.pointerId);
	}

	private onBarMove(evt: PointerEvent): void {
		const gesture = this.bar;
		if (!gesture || gesture.pointerId !== evt.pointerId) return;

		const moved = Math.abs(evt.clientX - gesture.startX);
		if (!gesture.moved && moved < DRAG_THRESHOLD) return;

		evt.preventDefault();
		gesture.moved = true;
		if (gesture.locked) return;
		this.previewBar(gesture, evt.clientX - gesture.startX);
	}

	private onBarEnd(evt: PointerEvent): void {
		const gesture = this.bar;
		if (!gesture || gesture.pointerId !== evt.pointerId) return;

		const { track } = gesture;
		this.finishBar();

		if (!gesture.moved) {
			if (track.file) void openTarget(this.app, track.file, this.getOpenMode());
			return;
		}

		if (gesture.locked) return;

		const next = this.nextDates(gesture, evt.clientX - gesture.startX);
		void this.writeDates(track, next.start, next.end, gesture.hadEnd || gesture.kind === 'end', {
			start: gesture.fromStart,
			end: gesture.hadEnd ? gesture.fromEnd : null,
		});
	}

	private cancelBar(): void {
		const gesture = this.bar;
		if (!gesture) return;

		const { track } = gesture;
		this.finishBar();

		track.start = gesture.fromStart;
		track.end = gesture.fromEnd;
		if (this.range) this.layoutBar(track, this.range);
		this.updateLabels();
	}

	private finishBar(): void {
		const gesture = this.bar;
		if (!gesture) return;

		this.bar = null;
		gesture.detachKeys();
		gesture.track.barEl.removeClass('is-dragging');
	}

	private previewBar(gesture: BarGesture, deltaX: number): void {
		const range = this.range;
		if (!range) return;

		const next = this.nextDates(gesture, deltaX);
		gesture.track.start = next.start;
		gesture.track.end = next.end;
		this.layoutBar(gesture.track, range);
		this.updateLabels();
	}

	private nextDates(gesture: BarGesture, deltaX: number): { start: Date; end: Date } {
		const range = this.range;
		if (!range) return { start: gesture.fromStart, end: gesture.fromEnd };

		const steps = Math.round(deltaX / range.width);

		if (gesture.kind === 'move') {
			return {
				start: shiftDate(gesture.fromStart, range.unit, steps),
				end: shiftDate(gesture.fromEnd, range.unit, steps),
			};
		}

		if (gesture.kind === 'start') {
			const start = shiftDate(gesture.fromStart, range.unit, steps);

			return { start: start > gesture.fromEnd ? gesture.fromEnd : start, end: gesture.fromEnd };
		}

		const end = shiftDate(gesture.fromEnd, range.unit, steps);

		return { start: gesture.fromStart, end: end < gesture.fromStart ? gesture.fromStart : end };
	}

	private layoutBar(track: TimelineTrack, range: AxisRange): void {
		if (!track.start) return;

		const end = track.end && track.end >= track.start ? track.end : null;
		const point = end === null || end.getTime() === track.start.getTime();
		const left = xOf(range, track.start);
		const right = point ? left : xOf(range, addUnits(end, 'day', 1, range.weekStart));

		track.point = point;
		track.left = left;
		track.width = point ? 0 : Math.max(MIN_BAR_WIDTH, right - left);

		if (point) {
			track.barEl.hide();
			track.pointEl.show();
			track.pointEl.setCssStyles({ left: `${left}px` });
		} else {
			track.pointEl.hide();
			track.barEl.show();
			track.barEl.setCssStyles({ left: `${left}px`, width: `${track.width}px` });
		}
	}

	private async writeDates(
		track: TimelineTrack,
		start: Date,
		end: Date,
		writeEnd: boolean,
		from: { start: Date | null; end: Date | null }
	): Promise<void> {
		const file = track.file;
		const startProperty = this.getStartProperty();
		const endProperty = this.getEndProperty();
		if (!file || !startProperty) return;

		const startWritable = isEditableProperty(startProperty);
		const endWritable = isEditableProperty(endProperty);
		const startChanged = from.start === null || start.getTime() !== from.start.getTime();
		const endChanged = writeEnd && (from.end === null || end.getTime() !== from.end.getTime());

		if ((startChanged && !startWritable) || (endChanged && endProperty !== null && !endWritable)) {
			this.onDataUpdated();
			return;
		}

		if (startWritable) {
			const before = this.originalText(file, startProperty);
			await writeValue(this.app, file, startProperty, formatLike(before, start));
		}

		if (endProperty && writeEnd && endWritable) {
			const beforeEnd = this.originalText(file, endProperty);
			await writeValue(this.app, file, endProperty, formatLike(beforeEnd, end));
		}

		this.onDataUpdated();
	}

	private onEmptyTrackClick(track: TimelineTrack, evt: MouseEvent): void {
		const range = this.range;
		const startProperty = this.getStartProperty();
		if (!range || !startProperty || track.active || !track.file) return;
		if (evt.button !== 0 || evt.defaultPrevented || this.bar) return;
		if (!isEditableProperty(startProperty)) return;

		const box = rectOf(track.el);
		if (!box) return;

		evt.preventDefault();
		evt.stopPropagation();

		const at = startOfUnit(dateAt(range, evt.clientX - box.left), range.unit, range.weekStart);
		void this.writeDates(track, at, at, false, { start: null, end: null });
	}

	private originalText(file: TFile, property: BasesPropertyId): string {
		const entry = (this.data?.data ?? []).find((candidate) => candidate.file?.path === file.path);
		if (entry) return readEditableValue(entry, property);

		const front = this.app.metadataCache.getFileCache(file)?.frontmatter;

		return front ? readFrontmatterText(front, property) : '';
	}

	private watchEscape(): () => void {
		const doc = this.rootEl.ownerDocument as EscapeKeyHost | undefined;
		if (!doc || typeof doc.addEventListener !== 'function') return () => {};

		const onKey = (evt: KeyboardEvent): void => {
			if (evt.key !== 'Escape') return;

			evt.preventDefault();
			this.cancelBar();
		};

		doc.addEventListener('keydown', onKey, true);

		return () => {
			if (typeof doc.removeEventListener === 'function') doc.removeEventListener('keydown', onKey, true);
		};
	}

	private colorValues(property: BasesPropertyId): string[] {
		return collectValues(this.data?.data ?? [], property, Array.from(readBarColors(this.config).keys()));
	}

	private openBarColors(): void {
		const property = this.readProperty(COLOR_BY_KEY);

		openBarColorModal({
			app: this.app,
			title: property ? this.config.getDisplayName(property) : t('Bar colors'),
			values: property ? this.colorValues(property) : [],
			colors: readBarColors(this.config),
			defaultColor: readDefaultColor(this.config),
			hasProperty: property !== null,
			onChange: (colors) => {
				saveBarColors(this.config, colors);
				this.onDataUpdated();
			},
			onDefaultChange: (color) => {
				saveDefaultColor(this.config, color);
				this.onDataUpdated();
			},
		});
	}

	private createTool(icon: string, label: string, onClick: () => void): HTMLElement {
		const el = this.toolsEl.createEl('button', {
			cls: 'bases-plus-tl-tool clickable-icon',
			attr: { type: 'button', 'aria-label': label },
		});
		setIcon(el, icon);
		this.registerDomEvent(el, 'click', (evt) => {
			evt.preventDefault();
			onClick();
		});

		return el;
	}
}

function levelName(level: ZoomLevel): string {
	const base = t({ day: 'Day', week: 'Week', month: 'Month', quarter: 'Quarter', year: 'Year' }[level.unit]);

	return level.id.endsWith('-wide') ? `${base} +` : base;
}

function joinLabel(values: string[]): string {
	return values.map((value) => value.trim()).filter((value) => value !== '').join(BAR_LABEL_SEPARATOR);
}

function readLegacyBarLabel(config: BasesViewConfig): BasesPropertyId[] {
	const stored = config.get(BAR_LABEL_KEY);
	const lines = Array.isArray(stored) ? stored : typeof stored === 'string' ? [stored] : [];

	return lines
		.filter((line): line is string => typeof line === 'string')
		.map((line) => line.trim())
		.filter((line) => line !== '') as BasesPropertyId[];
}

function barLabelOf(file: TFile | null, text: string): string {
	const trimmed = text.trim();

	return trimmed !== '' ? trimmed : file?.basename ?? '';
}

function originShift(previous: AxisRange | null, range: AxisRange): number {
	if (!previous || previous.unit !== range.unit || previous.width !== range.width) return 0;

	return xOf(range, previous.origin);
}

function entryDate(entry: BasesEntry, property: BasesPropertyId | null): Date | null {
	if (!property) return null;

	return parseDateText(readEditableValue(entry, property));
}

function datesOf(
	rows: { start: Date | null; end: Date | null }[]
): Date[] {
	const out: Date[] = [];
	for (const row of rows) {
		if (row.start) out.push(row.start);
		if (row.end) out.push(row.end);
	}

	return out;
}

function shiftDate(date: Date, unit: TimelineUnit, steps: number): Date {
	switch (unit) {
		case 'day':
			return new Date(date.getFullYear(), date.getMonth(), date.getDate() + steps);
		case 'week':
			return new Date(date.getFullYear(), date.getMonth(), date.getDate() + steps * 7);
		case 'month':
			return new Date(date.getFullYear(), date.getMonth() + steps, date.getDate());
		case 'quarter':
			return new Date(date.getFullYear(), date.getMonth() + steps * 3, date.getDate());
		default:
			return new Date(date.getFullYear() + steps, date.getMonth(), date.getDate());
	}
}

function numberOf(el: HTMLElement | undefined, key: string): number {
	const value = (el as unknown as Record<string, unknown> | undefined)?.[key];

	return typeof value === 'number' ? value : 0;
}

function setScrollLeftOf(el: HTMLElement, value: number): void {
	const target = el as unknown as { scrollLeft?: number };
	if (typeof target.scrollLeft === 'number' && target.scrollLeft !== Math.round(value)) target.scrollLeft = Math.round(value);
}

function isInsidePane(target: EventTarget | null): boolean {
	return isInsideSelector(target, '.bases-plus-tl-label, .bases-plus-tl-corner, .bases-plus-order-handle');
}

function isInsideSelector(target: EventTarget | null, selector: string): boolean {
	const candidate = target as { closest?(selector: string): unknown } | null;

	return !!candidate && typeof candidate.closest === 'function' && !!candidate.closest(selector);
}

function boxOf(el: HTMLElement): { left: number; right: number } | null {
	const measurable = el as { getBoundingClientRect?: () => { left: number; right: number } };

	return typeof measurable.getBoundingClientRect === 'function' ? measurable.getBoundingClientRect() : null;
}

function scrollInnerHorizontally(target: EventTarget | null, stop: HTMLElement, dx: number, at: number): number {
	const view = stop.ownerDocument?.defaultView;
	let el = target as HTMLElement | null;
	if (!el || typeof view?.getComputedStyle !== 'function') return dx;

	let rest = dx;
	for (; el && el !== stop && rest !== 0; el = el.parentElement) {
		const max = numberOf(el, 'scrollWidth') - numberOf(el, 'clientWidth');
		if (max < 1) continue;

		const overflow = view.getComputedStyle(el).overflowX;
		if (overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay') continue;

		rest = nudgeScroll(el, 'scrollLeft', rest, at);
	}

	return rest;
}

function scrollVertically(from: HTMLElement, dy: number, at: number): void {
	let rest = dy;
	const doc = from.ownerDocument;
	const view = doc?.defaultView;

	for (let el: HTMLElement | null = from; el && el !== doc?.body && el !== doc?.documentElement; el = el.parentElement) {
		const max = numberOf(el, 'scrollHeight') - numberOf(el, 'clientHeight');
		if (max < 1) continue;
		if (el !== from) {
			const overflow = view?.getComputedStyle(el).overflowY;
			if (overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay') continue;
		}

		rest = nudgeScroll(el, 'scrollTop', rest, at);
		if (rest === 0) return;
	}
}

function nudgeScroll(el: HTMLElement, key: 'scrollLeft' | 'scrollTop', delta: number, at: number): number {
	const want = takeScrollRest(el, delta, at);
	const room = scrollRoom(el, key, want);

	if (room < 1) {
		keepScrollRest(el, delta, 0, at);
		return want;
	}

	const before = numberOf(el, key);
	el[key] = before + want;
	const moved = numberOf(el, key) - before;

	if (Math.abs(want) > room) {
		keepScrollRest(el, delta, 0, at);
		const over = want - moved;
		return Math.sign(over) === Math.sign(delta) ? over : 0;
	}

	keepScrollRest(el, delta, want - moved, at);
	return 0;
}

function scrollRoom(el: HTMLElement, key: 'scrollLeft' | 'scrollTop', delta: number): number {
	const now = numberOf(el, key);
	const max = key === 'scrollLeft' ? numberOf(el, 'scrollWidth') - numberOf(el, 'clientWidth') : numberOf(el, 'scrollHeight') - numberOf(el, 'clientHeight');
	const rtl = key === 'scrollLeft' && el.ownerDocument?.defaultView?.getComputedStyle(el).direction === 'rtl';
	const low = rtl ? -max : 0;
	const high = rtl ? 0 : max;

	return delta > 0 ? high - now : now - low;
}

const scrollRests = new WeakMap<object, { rest: number; sign: number; at: number }>();
const SCROLL_REST_PAUSE = 150;

function takeScrollRest(owner: object, delta: number, at: number): number {
	const kept = scrollRests.get(owner);
	if (!kept || kept.sign !== Math.sign(delta) || at - kept.at > SCROLL_REST_PAUSE) return delta;

	return delta + kept.rest;
}

function keepScrollRest(owner: object, delta: number, rest: number, at: number): void {
	scrollRests.set(owner, { rest: Math.abs(rest) < 0.001 ? 0 : rest, sign: Math.sign(delta), at });
}

function rectOf(el: HTMLElement): { left: number } | null {
	const measurable = el as { getBoundingClientRect?: () => { left: number } };

	return typeof measurable.getBoundingClientRect === 'function' ? measurable.getBoundingClientRect() : null;
}

type EscapeKeyHost = {
	addEventListener?: (type: 'keydown', listener: (evt: KeyboardEvent) => void, capture: boolean) => void;
	removeEventListener?: (type: 'keydown', listener: (evt: KeyboardEvent) => void, capture: boolean) => void;
};

type TimerHost = {
	setTimeout?: (handler: () => void, timeout: number) => number;
	clearTimeout?: (id: number) => void;
};

function timerHostOf(el: HTMLElement): TimerHost {
	return el.ownerDocument?.defaultView ?? window;
}

function linkSignatureOf(parent: TFile, children: TFile[]): string {
	return [parent.path].concat(children.map((child) => child.path)).join('\n');
}

function capturePointer(el: HTMLElement | undefined, pointerId: number): void {
	const target = el as { setPointerCapture?(id: number): void } | undefined;
	if (typeof target?.setPointerCapture === 'function') target.setPointerCapture(pointerId);
}

function releasePointer(el: HTMLElement | undefined, pointerId: number): void {
	const target = el as { releasePointerCapture?(id: number): void } | undefined;
	if (typeof target?.releasePointerCapture === 'function') target.releasePointerCapture(pointerId);
}

function timelineViewOptions(config: BasesViewConfig, host: PlusTableHost): BasesAllOptions[] {
	const table = tableOptionParts(config, host);

	return [
		{ type: 'property', key: START_DATE_KEY, displayName: t('Start date') },
		{ type: 'property', key: END_DATE_KEY, displayName: t('End date') },
		...table.top,
		optionGroup(OPTION_GROUPS.display, table.display),
		optionGroup(OPTION_GROUPS.items, [
			{ type: 'property', key: COLOR_BY_KEY, displayName: t('Color by') },
			...BAR_LABEL_PICK_KEYS.map((key, i): BasesOptions => ({ type: 'property', key, displayName: t('Bar label {{n}}', { n: String(i + 1) }) })),
			{
				type: 'multitext',
				key: BAR_LABEL_KEY,
				displayName: t('Bar label (old text field)'),
				shouldHide: () =>
					BAR_LABEL_PICK_KEYS.some((key) => typeof config.get(key) === 'string' && config.get(key) !== '') ||
					readLegacyBarLabel(config).length === 0,
			},
		]),
		optionGroup(OPTION_GROUPS.order, table.order),
		optionGroup(OPTION_GROUPS.links, [
			{ type: 'toggle', key: SHOW_OUTLINKS_KEY, displayName: t('Show outlinks') },
			{ type: 'toggle', key: SHOW_BACKLINKS_KEY, displayName: t('Show backlinks') },
		]),
		optionGroup(OPTION_GROUPS.inProgress, [
			{ type: 'property', key: IN_PROGRESS_PROPERTY_KEY, displayName: t('In progress property') },
			{
				type: 'text',
				key: IN_PROGRESS_VALUE_KEY,
				displayName: t('In progress value'),
				placeholder: t('In progress'),
			},
		]),
	];
}


export function createPlusTimelineRegistration(host: PlusTableHost): BasesViewRegistration {
	return {
		name: t('Plus timeline'),
		icon: 'gantt-chart',
		factory: (controller, containerEl) => new PlusTimelineView(controller, containerEl, host),
		options: (config) => timelineViewOptions(config, host),
	};
}

export function registerPlusTimelineView(plugin: Plugin, host: PlusTableHost): boolean {
	return plugin.registerBasesView(PLUS_TIMELINE_VIEW_TYPE, createPlusTimelineRegistration(host));
}

export { BAR_COLORS_KEY, DEFAULT_COLOR_KEY, LABEL_WIDTH_KEY, START_DATE_KEY, END_DATE_KEY, UNIT_KEY };
