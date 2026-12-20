import { BasesView, Menu, setIcon } from 'obsidian';
import type {
	App,
	BasesAllOptions,
	BasesEntry,
	BasesPropertyId,
	BasesViewConfig,
	BasesViewRegistration,
	Plugin,
	QueryController,
	TFile,
} from 'obsidian';
import { placeAfter } from '../shared/placeChild';
import {
	DEFAULT_OPEN_MODE,
	addOpenItem,
	openModeChoices,
	openTarget,
	resolveOpenMode,
} from '../shared/openTarget';
import type { OpenMode } from '../shared/openTarget';
import {
	isCheckboxForm,
	isCheckboxProperty,
	isEditableProperty,
	readEditableValue,
	registeredPropertyType,
	toggleCheckbox,
	writeValue,
} from './cellEditor';
import { collectValues } from './valueOrder';
import {
	COLOR_BY_KEY,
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
import { createErrorEl, createNoticeEl, showViewError, syncNoticeEl } from './viewShell';
import { formatDateText, formatLikeText, parseDateText } from './dateText';
import { atMidnight, screenLanguage, weekStartFor } from './timelineAxis';
import {
	CALENDAR_ITEM_CHOICES,
	CALENDAR_MODE_CHOICES,
	WEEK_START_CHOICES,
	bucketByWeek,
	buildPeriod,
	dayDiff,
	layoutWeek,
	shiftPeriod,
	weekdayNames,
} from './calendarGrid';
import type {
	CalendarItem,
	CalendarItemKinds,
	CalendarMode,
	CalendarPeriod,
	CalendarPlacement,
} from './calendarGrid';
import {
	IN_PROGRESS_PROPERTY_KEY,
	IN_PROGRESS_VALUE_KEY,
	readInProgressRule,
	resolveEnd,
} from '../shared/inProgress';
import { OPTION_GROUPS, optionGroup, readConfigProperty } from '../shared/viewConfig';
import { CARD_GLYPHS, createCardPropRow, holdCardPick, pickCardValue, releaseCardPicks, renderCardPill, renderCardProps } from '../shared/cardBody';
import type { CardPropRow, CardPropsHost } from '../shared/cardBody';
import { CalendarTaskSource, taskSpanFor } from './calendarTasks';
import type { CalendarTask } from './calendarTasks';
import { openPeriodPicker } from './calendarPeriodPicker';
import { countOverdue, openOverdueList, overdueTasks } from './calendarOverdue';
import { t, translateChoices } from '../shared/i18n';

export const PLUS_CALENDAR_VIEW_TYPE = 'bases-plus-calendar';

const START_DATE_KEY = 'startDate';
const END_DATE_KEY = 'endDate';
const MODE_KEY = 'calendarView';
const ITEMS_PER_DAY_KEY = 'itemsPerDay';
const WEEK_START_KEY = 'weekStart';
const WRAP_KEY = 'wrapItems';
const SHOW_TASKS_KEY = 'showTasks';
const CHECKBOX_KEY = 'checkboxProperty';
const CHECKBOX_MISSING_KEY = 'checkboxWhenMissing';
const LIST_KEY = 'listProperty';
const PROPERTY_DISPLAY_KEY = 'propertyDisplay';
const SHOW_EMPTY_KEY = 'showEmptyProperties';
const OPEN_MODE_KEY = 'openMode';
const TASK_NOTE_KEY = 'taskNoteName';
const TASK_DONE_FROM_START_KEY = 'taskDoneFromStart';

const DEFAULT_ITEMS_PER_DAY = 3;
const CLICK_AFTER_DRAG_MS = 250;
const MOVE_THRESHOLD = 3;
const WEEK_MIN_LANES = 7;

const NOTICE_NEEDS_START = 'Choose a start date property to draw the calendar.';
const NOTICE_EMBED_TALLER =
	'This calendar is taller than the embed. Set a height on the embed or use week view.';

const TASK_GLYPHS = CARD_GLYPHS;

const PROPERTY_DISPLAY_CHOICES: Record<string, string> = {
	names: 'Name and value',
	values: 'Values only',
};

interface WeekEl {
	el: HTMLElement;
	days: HTMLElement[];
	heads: DayHead[];
	slots: SlotEl[];
	mores: HTMLElement[];
	index: number;
	firstDate: Date | null;
}

interface DayHead {
	el: HTMLElement;
	numEl: HTMLElement;
	addEl: HTMLElement;
	date: Date | null;
}

interface SlotEl {
	el: HTMLElement;
	itemEl: HTMLElement;
	headEl: HTMLElement;
	checkEl: HTMLElement;
	leadPillEl: HTMLElement;
	itemTextEl: HTMLElement;
	pillEl: HTMLElement;
	propsEl: HTMLElement;
	propRows: PropRow[];
	startHandleEl: HTMLElement;
	endHandleEl: HTMLElement;
	taskEl: HTMLElement;
	markEl: HTMLElement;
	taskTextEl: HTMLElement;
	taskNoteEl: HTMLElement;
	item: CalendarItem | null;
	placement: CalendarPlacement | null;
	weekStart: Date | null;
}

type PropRow = CardPropRow;

interface ItemDrag {
	itemId: string;
	kind: 'start' | 'end' | 'move';
	pointerId: number;
	fromStart: Date;
	fromEnd: Date;
	grabDay: Date | null;
	originX: number;
	originY: number;
	moveEnd: boolean;
	moved: boolean;
	detachKeys: () => void;
}

export class PlusCalendarView extends BasesView {
	type = PLUS_CALENDAR_VIEW_TYPE;

	private readonly containerEl: HTMLElement;
	private readonly rootEl: HTMLElement;
	private readonly calendarEl: HTMLElement;
	private readonly periodEl: HTMLElement;
	private readonly colorButtonEl: HTMLElement;
	private readonly overdueButtonEl: HTMLElement;
	private readonly modeEls = new Map<CalendarMode, HTMLElement>();
	private readonly noticeEl: HTMLElement;
	private readonly weekdaysEl: HTMLElement;
	private readonly gridEl: HTMLElement;
	private readonly errorEl: HTMLElement;
	private readonly weekdayEls: HTMLElement[] = [];
	private readonly weekEls: WeekEl[] = [];

	private anchor: Date | null = null;
	private readonly expandedWeeks = new Set<number>();

	private readonly cardProps: CardPropsHost;

	private readonly taskSource: CalendarTaskSource;
	private taskMap = new Map<string, CalendarTask[]>();
	private tasksLoaded = false;
	private taskData: unknown = null;
	private taskRun = 0;

	private drag: ItemDrag | null = null;
	private dragEndedAt = 0;
	private lastItems: CalendarItem[] = [];
	private lastPeriod: CalendarPeriod | null = null;
	private lastMode: CalendarMode = 'month';

	private readonly entries = new Map<string, BasesEntry>();
	private readonly taskFiles = new Map<string, string>();

	constructor(controller: QueryController, containerEl: HTMLElement) {
		super(controller);

		this.containerEl = containerEl;
		this.rootEl = containerEl.createDiv({ cls: 'bases-plus-view is-calendar' });
		this.calendarEl = this.rootEl.createDiv({ cls: 'bases-plus-calendar' });

		const headEl = this.calendarEl.createDiv({ cls: 'bases-plus-cal-head' });
		const toolsEl = headEl.createDiv({ cls: 'bases-plus-cal-tools' });
		this.periodEl = toolsEl.createEl('button', {
			cls: 'bases-plus-cal-period',
			attr: { type: 'button', 'aria-label': t('Choose month') },
		});
		this.registerDomEvent(this.periodEl, 'click', () => this.pickPeriod());

		const navEl = toolsEl.createDiv({ cls: 'bases-plus-cal-nav' });
		this.createNavButton(navEl, 'lucide-chevron-left', t('Previous period'), () => this.step(-1));
		const todayEl = navEl.createEl('button', {
			cls: 'bases-plus-group-more bases-plus-cal-today',
			text: t('Today'),
			attr: { type: 'button' },
		});
		this.registerDomEvent(todayEl, 'click', () => this.goToday());
		this.createNavButton(navEl, 'lucide-chevron-right', t('Next period'), () => this.step(1));

		this.colorButtonEl = toolsEl.createEl('button', {
			cls: 'bases-plus-cal-tool clickable-icon',
			attr: { type: 'button', 'aria-label': t('Item colors') },
		});
		setIcon(this.colorButtonEl, 'lucide-palette');
		this.registerDomEvent(this.colorButtonEl, 'click', (evt) => {
			evt.preventDefault();
			this.openItemColors();
		});

		const modesEl = toolsEl.createDiv({ cls: 'bases-plus-cal-modes' });
		for (const mode of ['month', 'week'] as CalendarMode[]) {
			const el = modesEl.createEl('button', {
				cls: 'bases-plus-cal-mode',
				text: t(CALENDAR_MODE_CHOICES[mode]),
				attr: { type: 'button' },
			});
			this.registerDomEvent(el, 'click', () => this.setMode(mode));
			this.modeEls.set(mode, el);
		}

		this.overdueButtonEl = toolsEl.createEl('button', {
			cls: 'bases-plus-cal-tool bases-plus-cal-overdue clickable-icon',
			attr: { type: 'button', 'aria-label': t('Overdue tasks') },
		});
		setIcon(this.overdueButtonEl, 'lucide-list-todo');
		this.overdueButtonEl.hide();
		this.registerDomEvent(this.overdueButtonEl, 'click', (evt) => {
			evt.preventDefault();
			this.openOverdue();
		});

		this.noticeEl = createNoticeEl(this.calendarEl);
		this.weekdaysEl = this.calendarEl.createDiv({ cls: 'bases-plus-cal-weekdays' });
		this.gridEl = this.calendarEl.createDiv({ cls: 'bases-plus-cal-grid' });
		this.errorEl = createErrorEl(this.rootEl);

		this.registerDomEvent(this.rootEl, 'pointermove', (evt) => this.onDragMove(evt));
		this.registerDomEvent(this.rootEl, 'pointerup', (evt) => this.onDragEnd(evt));
		this.registerDomEvent(this.rootEl, 'pointercancel', () => this.cancelDrag());
		this.registerDomEvent(this.rootEl, 'lostpointercapture', () => this.cancelDrag());

		this.taskSource = new CalendarTaskSource(this.app, () => {
			this.taskData = null;
			this.onDataUpdated();
		});

		const currentConfig = (): BasesViewConfig => this.config;

		this.cardProps = {
			app: this.app,
			get config() {
				return currentConfig();
			},
			refresh: () => this.onDataUpdated(),
			openValueMenu: (entry, property, el, replace) => this.openValueMenu(entry, property, el, replace),
			bind: (el, type, callback) => this.registerDomEvent(el, type, callback),
		};
	}

	onunload(): void {
		if (this.drag) this.finishDrag(false);
		this.taskSource.unload();
		this.rootEl.remove();
		this.weekEls.length = 0;
	}

	onDataUpdated(): void {
		this.containerEl.removeClass('is-loading');

		try {
			this.render();
			this.errorEl.hide();
		} catch (error) {
			console.error('Bases Plus: rendering the calendar failed.', error);
			showViewError(this.errorEl);
		}
	}

	private render(): void {
		const locale = screenLanguage();
		const weekStart = this.getWeekStart(locale);
		const today = atMidnight(new Date());
		const mode = this.getMode();
		const period = buildPeriod(this.anchor ?? today, mode, weekStart, today, locale);
		if (this.anchor === null) this.anchor = today;

		const startProperty = this.readProperty(START_DATE_KEY);
		const items = this.collectItems(startProperty, this.readProperty(END_DATE_KEY));

		this.lastItems = items;
		this.lastPeriod = period;
		this.lastMode = mode;

		this.syncHead(period, mode);
		this.syncWeekdays(weekStart, locale);
		this.syncGrid(period, items, mode);
		syncNoticeEl(this.noticeEl, startProperty === null ? NOTICE_NEEDS_START : this.embedNotice());
		this.ensureTasks();
	}

	private syncHead(period: CalendarPeriod, mode: CalendarMode): void {
		this.periodEl.setText(period.title);
		this.modeEls.forEach((el, key) => el.toggleClass('is-active', key === mode));
		this.calendarEl.toggleClass('is-week', mode === 'week');
		this.calendarEl.toggleClass('is-wrap', this.config.get(WRAP_KEY) === true);
		this.syncOverdue();
	}

	private syncOverdue(): void {
		if (!this.showTasks()) {
			this.overdueButtonEl.hide();
			this.overdueButtonEl.removeClass('has-overdue');
			return;
		}

		const count = this.tasksLoaded ? countOverdue(this.taskMap, atMidnight(new Date())) : 0;

		this.overdueButtonEl.show();
		this.overdueButtonEl.toggleClass('has-overdue', count > 0);
		this.overdueButtonEl.setAttr(
			'aria-label',
			count > 0 ? t('Overdue tasks ({{count}})', { count }) : t('Overdue tasks')
		);
	}

	private allTasks(): CalendarTask[] {
		const out: CalendarTask[] = [];
		this.taskMap.forEach((tasks) => out.push(...tasks));

		return out;
	}

	private openOverdue(): void {
		openOverdueList({
			app: this.app,
			locale: screenLanguage(),
			tasks: overdueTasks(this.allTasks(), atMidnight(new Date())),
			noteName: (task) => this.noteNameOf(task.path),
			onOpen: (task) => {
				const file = this.entries.get(task.path)?.file;
				if (file) void openTarget(this.app, file, this.getOpenMode());
			},
		});
	}

	private noteNameOf(path: string): string {
		const file = this.entries.get(path)?.file;
		if (file) return file.basename;

		const name = path.slice(path.lastIndexOf('/') + 1);

		return name.endsWith('.md') ? name.slice(0, -3) : name;
	}

	private syncWeekdays(weekStart: number, locale: string): void {
		const names = weekdayNames(weekStart, locale);

		while (this.weekdayEls.length < names.length) {
			this.weekdayEls.push(this.weekdaysEl.createDiv({ cls: 'bases-plus-cal-weekday' }));
		}

		this.weekdayEls.forEach((el, index) => el.setText(names[index] ?? ''));
	}

	private step(direction: number): void {
		const weekStart = this.getWeekStart(screenLanguage());

		this.anchor = shiftPeriod(this.anchor ?? new Date(), this.getMode(), direction, weekStart);
		this.expandedWeeks.clear();
		this.onDataUpdated();
	}

	private goToday(): void {
		this.anchor = atMidnight(new Date());
		this.expandedWeeks.clear();
		this.onDataUpdated();
	}

	private setMode(mode: CalendarMode): void {
		if (this.getMode() === mode) return;

		this.config.set(MODE_KEY, mode);
		this.expandedWeeks.clear();
		this.onDataUpdated();
	}

	private pickPeriod(): void {
		const at = this.anchor ?? atMidnight(new Date());

		openPeriodPicker({
			app: this.app,
			locale: screenLanguage(),
			current: at,
			onChoose: (date) => {
				this.anchor = date;
				this.expandedWeeks.clear();
				this.onDataUpdated();
			},
		});
	}

	private syncGrid(period: CalendarPeriod, items: CalendarItem[], mode: CalendarMode): void {
		const limit = mode === 'week' ? Number.POSITIVE_INFINITY : this.getItemsPerDay();
		const buckets = bucketByWeek(period.weeks, items);
		const properties = this.itemProperties();
		const context = this.slotContext();

		let prevWeek: HTMLElement | null = null;

		period.weeks.forEach((days, weekIndex) => {
			const weekEl = this.getWeek(weekIndex);

			this.renderWeek(weekEl, layoutWeek(days, buckets[weekIndex] ?? [], limit), weekIndex, limit, properties, context, mode);
			placeAfter(this.gridEl, weekEl.el, prevWeek);
			prevWeek = weekEl.el;
		});

		for (let i = period.weeks.length; i < this.weekEls.length; i++) {
			const week = this.weekEls[i];
			week.firstDate = null;
			for (const slot of week.slots) {
				releaseCardPicks([slot.pillEl, slot.leadPillEl, ...slot.propRows.map((row) => row.valueEl)]);
				slot.item = null;
			}
			week.el.hide();
		}
	}

	private renderWeek(
		week: WeekEl,
		layout: ReturnType<typeof layoutWeek>,
		index: number,
		limit: number,
		properties: BasesPropertyId[],
		context: SlotContext,
		mode: CalendarMode
	): void {
		const expanded = this.expandedWeeks.has(index);
		const visibleLanes = expanded ? layout.laneCount : Math.min(layout.laneCount, limit);
		const hasMore = !expanded && layout.hidden.some((count) => count > 0);
		const laneRows = mode === 'week' ? Math.max(WEEK_MIN_LANES, visibleLanes) : visibleLanes + (hasMore ? 1 : 0);

		week.el.show();
		week.index = index;
		week.firstDate = layout.days[0]?.date ?? null;
		week.el.toggleClass('is-expanded', expanded);
		week.el.setCssStyles({
			gridTemplateRows: `auto repeat(${Math.max(1, laneRows)}, ${laneTrack(mode)}) minmax(var(--size-2-2), 1fr)`,
		});

		for (let col = 0; col < week.days.length; col++) {
			const day = layout.days[col];

			week.days[col].toggleClass('is-today', !!day?.today);
			week.days[col].toggleClass('is-outside', !!day?.outside);
			week.days[col].toggleClass('is-weekend', !!day?.weekend);

			const head = week.heads[col];
			head.date = day?.date ?? null;
			head.numEl.setText(day ? String(day.date.getDate()) : '');
			head.el.toggleClass('is-today', !!day?.today);
			head.el.toggleClass('is-outside', !!day?.outside);
		}

		let used = 0;
		let prevSlot: HTMLElement = week.mores[week.mores.length - 1];
		for (const placement of layout.placements) {
			if (placement.lane >= visibleLanes) continue;

			const slot = this.getSlot(week, used++);

			this.renderSlot(slot, placement, properties, context, layout.days[0].date);
			placeAfter(week.el, slot.el, prevSlot);
			prevSlot = slot.el;
		}

		for (let i = used; i < week.slots.length; i++) {
			const hidden = week.slots[i];
			releaseCardPicks([hidden.pillEl, hidden.leadPillEl, ...hidden.propRows.map((row) => row.valueEl)]);
			week.slots[i].item = null;
			week.slots[i].el.hide();
		}

		for (let col = 0; col < week.mores.length; col++) {
			const count = layout.hidden[col] ?? 0;
			const moreEl = week.mores[col];

			if (!hasMore || count === 0) {
				moreEl.hide();
				continue;
			}

			moreEl.show();
			moreEl.setText(`+${count}`);
			moreEl.setCssStyles({ gridColumn: `${col + 1}`, gridRow: `${visibleLanes + 2}` });
		}
	}

	private getWeek(index: number): WeekEl {
		while (this.weekEls.length <= index) this.weekEls.push(this.createWeek(this.weekEls.length));

		this.weekEls[index].el.show();

		return this.weekEls[index];
	}

	private createWeek(index: number): WeekEl {
		const el = this.gridEl.createDiv({ cls: 'bases-plus-cal-week' });
		const week: WeekEl = { el, days: [], heads: [], slots: [], mores: [], index, firstDate: null };

		for (let col = 0; col < 7; col++) {
			const dayEl = el.createDiv({ cls: 'bases-plus-cal-day' });
			dayEl.setCssStyles({ gridColumn: `${col + 1}` });
			week.days.push(dayEl);
		}

		for (let col = 0; col < 7; col++) {
			const headEl = el.createDiv({ cls: 'bases-plus-cal-dayhead' });
			headEl.setCssStyles({ gridColumn: `${col + 1}` });

			const head: DayHead = {
				el: headEl,
				numEl: headEl.createDiv({ cls: 'bases-plus-cal-daynum' }),
				addEl: headEl.createEl('button', {
					cls: 'bases-plus-cal-add',
					attr: { type: 'button', 'aria-label': t('New item on this day') },
				}),
				date: null,
			};
			setIcon(head.addEl, 'lucide-plus');
			this.registerDomEvent(head.addEl, 'click', (evt) => {
				evt.preventDefault();
				evt.stopPropagation();
				if (head.date) void this.addItem(head.date);
			});

			week.heads.push(head);
		}

		for (let col = 0; col < 7; col++) {
			const moreEl = el.createEl('button', { cls: 'bases-plus-cal-more', attr: { type: 'button' } });
			moreEl.hide();
			this.registerDomEvent(moreEl, 'click', (evt) => {
				evt.preventDefault();
				evt.stopPropagation();
				this.expandedWeeks.add(week.index);
				this.onDataUpdated();
			});
			week.mores.push(moreEl);
		}

		return week;
	}

	private getSlot(week: WeekEl, index: number): SlotEl {
		while (week.slots.length <= index) week.slots.push(this.createSlot(week));

		return week.slots[index];
	}

	private createSlot(week: WeekEl): SlotEl {
		const el = week.el.createDiv({ cls: 'bases-plus-cal-slot' });
		const itemEl = el.createDiv({ cls: 'bases-plus-cal-item' });
		const headEl = itemEl.createDiv({ cls: 'bases-plus-cal-item-head' });
		const taskEl = el.createDiv({ cls: 'bases-plus-cal-task' });
		const slot: SlotEl = {
			el,
			itemEl,
			headEl,
			checkEl: headEl.createEl('button', {
				cls: 'bases-plus-cal-check-box',
				attr: { type: 'button', 'aria-label': t('Toggle checkbox') },
			}),
			leadPillEl: headEl.createEl('button', {
				cls: 'bases-plus-cal-lead-pill',
				attr: { type: 'button', 'aria-label': t('Change value') },
			}),
			itemTextEl: headEl.createSpan({ cls: 'bases-plus-cal-item-text' }),
			pillEl: headEl.createEl('button', {
				cls: 'bases-plus-cal-item-pill',
				attr: { type: 'button', 'aria-label': t('Change value') },
			}),
			propsEl: itemEl.createDiv({ cls: 'bases-plus-cal-item-props' }),
			propRows: [],
			startHandleEl: itemEl.createDiv({ cls: 'bases-plus-cal-handle mod-start' }),
			endHandleEl: itemEl.createDiv({ cls: 'bases-plus-cal-handle mod-end' }),
			taskEl,
			markEl: taskEl.createSpan({ cls: 'bases-plus-cal-check' }),
			taskTextEl: taskEl.createSpan({ cls: 'bases-plus-cal-task-text' }),
			taskNoteEl: taskEl.createSpan({ cls: 'bases-plus-cal-task-note' }),
			item: null,
			placement: null,
			weekStart: null,
		};

		taskEl.hide();
		slot.taskNoteEl.hide();
		slot.checkEl.hide();
		slot.leadPillEl.hide();
		slot.pillEl.hide();
		slot.propsEl.hide();
		slot.startHandleEl.hide();
		slot.endHandleEl.hide();

		this.bindHandle(slot, slot.startHandleEl, 'start');
		this.bindHandle(slot, slot.endHandleEl, 'end');
		this.registerDomEvent(slot.itemTextEl, 'pointerdown', (evt) => this.onMoveStart(slot, evt));

		this.registerDomEvent(el, 'click', (evt) => {
			if (Date.now() - this.dragEndedAt < CLICK_AFTER_DRAG_MS) return;

			const file = this.fileOf(slot.item);
			if (!file) return;
			if (evt.button !== 0 || evt.metaKey || evt.ctrlKey || evt.shiftKey || evt.altKey) return;

			evt.preventDefault();
			evt.stopPropagation();
			void openTarget(this.app, file, this.getOpenMode());
		});
		this.registerDomEvent(el, 'contextmenu', (evt) => {
			const file = this.fileOf(slot.item);
			if (evt.defaultPrevented || !file) return;

			evt.preventDefault();
			const menu = new Menu();
			addOpenItem(menu, this.app, file, this.getOpenMode());
			menu.showAtMouseEvent(evt);
		});
		this.registerDomEvent(el, 'pointerenter', () => this.highlight(slot.item?.id ?? null));
		this.registerDomEvent(el, 'pointerleave', () => this.highlight(null));

		this.registerDomEvent(slot.checkEl, 'click', (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
			void this.toggleCheck(slot.item);
		});
		this.registerDomEvent(slot.pillEl, 'click', (evt) => this.pickPillValue(slot, LIST_KEY, evt));
		this.registerDomEvent(slot.leadPillEl, 'click', (evt) => this.pickPillValue(slot, CHECKBOX_KEY, evt));

		return slot;
	}

	private bindHandle(slot: SlotEl, el: HTMLElement, kind: ItemDrag['kind']): void {
		this.registerDomEvent(el, 'pointerdown', (evt) => this.onDragStart(slot, kind, evt));
		this.registerDomEvent(el, 'click', (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
		});
	}

	private renderSlot(
		slot: SlotEl,
		placement: CalendarPlacement,
		properties: BasesPropertyId[],
		context: SlotContext,
		weekStart: Date
	): void {
		const { item } = placement;

		slot.item = item;
		slot.placement = placement;
		slot.weekStart = weekStart;
		slot.el.show();
		slot.el.setAttr('data-item', item.id);
		slot.el.setCssStyles({
			gridColumn: `${placement.from + 1} / ${placement.to + 2}`,
			gridRow: `${placement.lane + 2}`,
		});

		if (item.kind === 'task') {
			slot.itemEl.hide();
			slot.taskEl.show();
			slot.markEl.setText(TASK_GLYPHS[item.status ?? 'todo'] ?? TASK_GLYPHS.todo);
			slot.taskTextEl.setText(item.label);
			slot.taskEl.toggleClass('is-done', item.status === 'done');
			slot.taskEl.toggleClass('is-cancelled', item.status === 'cancelled');
			const span = placement.from !== placement.to || placement.clippedStart || placement.clippedEnd;
			slot.taskEl.toggleClass('is-span', span);
			slot.taskEl.toggleClass('is-clipped-start', span && placement.clippedStart);
			slot.taskEl.toggleClass('is-clipped-end', span && placement.clippedEnd);
			if (context.taskNoteName) {
				slot.taskNoteEl.show();
				slot.taskNoteEl.setText(this.noteNameOf(this.taskFiles.get(item.id) ?? ''));
			} else {
				slot.taskNoteEl.hide();
			}
			return;
		}

		slot.taskEl.hide();
		slot.itemEl.show();
		slot.itemTextEl.setText(item.label);
		slot.itemEl.toggleClass('is-clipped-start', placement.clippedStart);
		slot.itemEl.toggleClass('is-clipped-end', placement.clippedEnd);
		slot.itemEl.toggleClass('is-open-ended', item.extended && !placement.clippedEnd);

		const entry = this.entries.get(item.id) ?? null;

		slot.itemTextEl.toggleClass('is-movable', entry !== null && this.canMove(entry));
		this.paintItem(slot, entry, context);
		this.renderHandles(slot, placement);
		this.renderLead(slot, entry, context);
		this.renderPill(slot, entry, context);
		this.renderProperties(slot, entry, properties, context);
	}

	private paintItem(slot: SlotEl, entry: BasesEntry | null, context: SlotContext): void {
		const found =
			entry && context.colorProperty
				? barColorFor(entry, context.colorProperty, context.colorOrder, context.colors)
				: null;
		const color = found ?? context.defaultColor;

		slot.itemEl.toggleClass('is-tinted', color !== null);
		slot.itemEl.setCssProps({ '--bases-plus-cal-color': barColorCss(color) });
		slot.itemEl.toggleClass('is-band', color !== null && !slot.itemEl.hasClass('is-clipped-start'));
	}

	private renderHandles(slot: SlotEl, placement: CalendarPlacement): void {
		const fileItem = placement.item.kind === 'file';
		const startWritable = fileItem && isEditableProperty(this.readProperty(START_DATE_KEY));
		const endWritable = fileItem && isEditableProperty(this.readProperty(END_DATE_KEY));
		const openEnded = placement.item.extended;

		if (startWritable && !placement.clippedStart) slot.startHandleEl.show();
		else slot.startHandleEl.hide();

		if (endWritable && !openEnded && !placement.clippedEnd) slot.endHandleEl.show();
		else slot.endHandleEl.hide();
	}

	private renderProperties(
		slot: SlotEl,
		entry: BasesEntry | null,
		properties: BasesPropertyId[],
		context: SlotContext
	): void {
		const used = renderCardProps(this.cardProps, slot.propsEl, slot.propRows, entry, properties, {
			namesShown: context.namesShown,
			showEmpty: context.showEmpty,
		});

		if (used === 0) slot.propsEl.hide();
		else slot.propsEl.show();
	}

	private createRow(slot: SlotEl): PropRow {
		return createCardPropRow(this.cardProps, slot.propsEl);
	}

	private renderLead(slot: SlotEl, entry: BasesEntry | null, context: SlotContext): void {
		if (holdCardPick(slot.leadPillEl, entry, context.lead)) {
			slot.checkEl.hide();
			slot.leadPillEl.hide();
			return;
		}

		if (!entry || !context.lead) {
			slot.checkEl.hide();
			slot.leadPillEl.hide();
			return;
		}

		const raw = readEditableValue(entry, context.lead);

		if (!isCheckboxForm(this.app, entry, context.lead)) {
			slot.checkEl.hide();
			this.fillPill(slot.leadPillEl, raw);
			return;
		}

		slot.leadPillEl.hide();
		if (raw === '' && !context.checkboxWhenMissing) {
			slot.checkEl.hide();
			return;
		}

		const checked = raw === 'true';

		slot.checkEl.show();
		slot.checkEl.setText(checked ? TASK_GLYPHS.done : TASK_GLYPHS.todo);
		slot.checkEl.toggleClass('is-checked', checked);
	}

	private renderPill(slot: SlotEl, entry: BasesEntry | null, context: SlotContext): void {
		renderCardPill(this.cardProps, slot.pillEl, entry, context.list);
	}

	private fillPill(el: HTMLElement, text: string): void {
		el.show();
		el.setText(text === '' ? '—' : text);
	}

	private pickPillValue(slot: SlotEl, key: string, evt: MouseEvent): void {
		const property = this.readProperty(key);
		const entry = slot.item ? this.entries.get(slot.item.id) : null;
		if (!isEditableProperty(property) || !entry) return;

		evt.preventDefault();
		evt.stopPropagation();
		this.openValueMenu(entry, property, key === LIST_KEY ? slot.pillEl : slot.leadPillEl, true);
	}

	private slotContext(): SlotContext {
		const colorProperty = this.readProperty(COLOR_BY_KEY);
		const order = colorProperty ? collectValues(this.data?.data ?? [], colorProperty, Array.from(readBarColors(this.config).keys())) : [];

		return {
			lead: this.readProperty(CHECKBOX_KEY),
			checkboxWhenMissing: this.config.get(CHECKBOX_MISSING_KEY) === true,
			list: this.readProperty(LIST_KEY),
			colorProperty,
			colorOrder: order,
			colors: colorProperty ? resolveBarColors(order, readBarColors(this.config)) : new Map<string, BarColor>(),
			defaultColor: readDefaultColor(this.config),
			namesShown: this.config.get(PROPERTY_DISPLAY_KEY) !== 'values',
			showEmpty: this.config.get(SHOW_EMPTY_KEY) === true,
			taskNoteName: this.config.get(TASK_NOTE_KEY) === true,
		};
	}

	private openItemColors(): void {
		const property = this.readProperty(COLOR_BY_KEY);

		openBarColorModal({
			app: this.app,
			title: property ? this.config.getDisplayName(property) : t('Item colors'),
			values: property ? collectValues(this.data?.data ?? [], property, Array.from(readBarColors(this.config).keys())) : [],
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

	private highlight(id: string | null): void {
		for (const week of this.weekEls) {
			for (const slot of week.slots) {
				slot.el.toggleClass('is-hovered', id !== null && slot.item?.id === id);
			}
		}
	}

	private async toggleCheck(item: CalendarItem | null): Promise<void> {
		const property = this.readProperty(CHECKBOX_KEY);
		const entry = item ? this.entries.get(item.id) : null;
		if (!property || !entry?.file || !isCheckboxForm(this.app, entry, property)) return;

		await toggleCheckbox(this.app, entry.file, property, readEditableValue(entry, property) === 'true');
		this.onDataUpdated();
	}

	private openValueMenu(entry: BasesEntry, property: BasesPropertyId, el: HTMLElement, replace: boolean): void {
		pickCardValue({
			app: this.app,
			entries: this.data?.data ?? [],
			entry,
			property,
			el,
			replace,
			onDone: () => this.onDataUpdated(),
		});
	}

	private dayAt(clientX: number, clientY: number): Date | null {
		for (const week of this.weekEls) {
			if (!week.firstDate) continue;

			const box = rectOf(week.el);
			if (!box || box.width <= 0) continue;
			if (clientY < box.top || clientY > box.bottom) continue;

			const column = Math.floor((clientX - box.left) / (box.width / 7));

			return shiftDays(week.firstDate, Math.min(6, Math.max(0, column)));
		}

		return null;
	}

	private slotFor(itemId: string): SlotEl | null {
		for (const week of this.weekEls) {
			for (const slot of week.slots) {
				if (slot.item?.id === itemId) return slot;
			}
		}

		return null;
	}

	private onDragStart(slot: SlotEl, kind: ItemDrag['kind'], evt: PointerEvent): void {
		const item = slot.item;
		if (evt.button !== 0 || this.drag || !item || item.kind !== 'file') return;
		if (this.readProperty(START_DATE_KEY) === null) return;
		if (kind === 'start' && !isEditableProperty(this.readProperty(START_DATE_KEY))) return;
		if (kind === 'end' && !isEditableProperty(this.readProperty(END_DATE_KEY))) return;

		evt.preventDefault();
		evt.stopPropagation();

		this.drag = {
			itemId: item.id,
			kind,
			pointerId: evt.pointerId,
			fromStart: item.start,
			fromEnd: item.end,
			grabDay: null,
			originX: evt.clientX,
			originY: evt.clientY,
			moveEnd: false,
			moved: false,
			detachKeys: this.watchEscape(),
		};

		slot.itemEl.addClass('is-dragging');
		capturePointer(this.rootEl, evt.pointerId);
	}

	private onMoveStart(slot: SlotEl, evt: PointerEvent): void {
		const item = slot.item;
		if (evt.button !== 0 || this.drag || !item || item.kind !== 'file') return;

		const entry = this.entries.get(item.id);
		if (!entry || !this.canMove(entry)) return;

		const grabDay = this.dayAt(evt.clientX, evt.clientY);
		if (!grabDay) return;

		evt.preventDefault();

		this.drag = {
			itemId: item.id,
			kind: 'move',
			pointerId: evt.pointerId,
			fromStart: item.start,
			fromEnd: item.end,
			grabDay,
			originX: evt.clientX,
			originY: evt.clientY,
			moveEnd: this.movableEnd(entry) !== null,
			moved: false,
			detachKeys: this.watchEscape(),
		};
	}

	private canMove(entry: BasesEntry): boolean {
		const startProperty = this.readProperty(START_DATE_KEY);
		if (!isEditableProperty(startProperty)) return false;

		const endProperty = this.readProperty(END_DATE_KEY);
		if (endProperty === null || isEditableProperty(endProperty)) return true;

		return this.movableEnd(entry) === null;
	}

	private movableEnd(entry: BasesEntry): Date | null {
		const start = entryDate(entry, this.readProperty(START_DATE_KEY));
		if (!start) return null;

		return resolveEnd({
			rule: null,
			entry,
			start,
			end: entryDate(entry, this.readProperty(END_DATE_KEY)),
			today: atMidnight(new Date()),
		}).end;
	}

	private onDragMove(evt: PointerEvent): void {
		const drag = this.drag;
		if (!drag || drag.pointerId !== evt.pointerId) return;
		if (drag.kind === 'move' && !drag.moved && (evt.buttons & 1) === 0) {
			this.finishDrag(false);
			return;
		}
		if (
			drag.kind === 'move' &&
			!drag.moved &&
			Math.abs(evt.clientX - drag.originX) < MOVE_THRESHOLD &&
			Math.abs(evt.clientY - drag.originY) < MOVE_THRESHOLD
		) {
			return;
		}

		const next = this.nextDates(drag, evt.clientX, evt.clientY);
		if (!next) return;

		if (!drag.moved && next.start.getTime() === drag.fromStart.getTime() && next.end.getTime() === drag.fromEnd.getTime()) {
			return;
		}

		evt.preventDefault();
		if (!drag.moved && drag.kind === 'move') {
			capturePointer(this.rootEl, evt.pointerId);
		}
		drag.moved = true;
		this.preview(drag, next);
	}

	private onDragEnd(evt: PointerEvent): void {
		const drag = this.drag;
		if (!drag || drag.pointerId !== evt.pointerId) return;

		const next = drag.moved ? this.nextDates(drag, evt.clientX, evt.clientY) : null;

		this.finishDrag(drag.moved);
		if (next) {
			void this.writeDates(drag, next);
			return;
		}

		if (drag.moved) this.restoreItem(drag);
	}

	private nextDates(drag: ItemDrag, clientX: number, clientY: number): { start: Date; end: Date } | null {
		const target = this.dayAt(clientX, clientY);
		if (!target) return null;

		if (drag.kind === 'move') {
			const delta = drag.grabDay ? dayDiff(drag.grabDay, target) : 0;
			const start = shiftDays(drag.fromStart, delta);
			if (drag.moveEnd) return { start, end: shiftDays(drag.fromEnd, delta) };

			const single = drag.fromStart.getTime() === drag.fromEnd.getTime();

			return { start, end: single || drag.fromEnd < start ? start : drag.fromEnd };
		}

		if (drag.kind === 'start') {
			return { start: target > drag.fromEnd ? drag.fromEnd : target, end: drag.fromEnd };
		}

		return { start: drag.fromStart, end: target < drag.fromStart ? drag.fromStart : target };
	}

	private preview(drag: ItemDrag, next: { start: Date; end: Date }): void {
		const period = this.lastPeriod;
		if (!period) return;

		const item = this.lastItems.find((candidate) => candidate.id === drag.itemId);
		if (!item) return;

		item.start = next.start;
		item.end = next.end;

		try {
			this.syncGrid(period, this.lastItems, this.lastMode);
		} catch (error) {
			console.error('Bases Plus: previewing the drag failed.', error);
			return;
		}

		this.slotFor(drag.itemId)?.itemEl.addClass('is-dragging');
	}

	private async writeDates(drag: ItemDrag, next: { start: Date; end: Date }): Promise<void> {
		const startProperty = this.readProperty(START_DATE_KEY);
		const endProperty = this.readProperty(END_DATE_KEY);
		const entry = this.entries.get(drag.itemId);
		const file = entry?.file;
		if (!file || !entry || !startProperty) return;

		const startChanged = next.start.getTime() !== drag.fromStart.getTime();
		const endChanged =
			endProperty !== null &&
			next.end.getTime() !== drag.fromEnd.getTime() &&
			(drag.kind !== 'move' || drag.moveEnd);
		const blocked = (startChanged && !isEditableProperty(startProperty)) || (endChanged && !isEditableProperty(endProperty));

		if (!blocked && startChanged) {
			await writeValue(this.app, file, startProperty, formatLikeText(readEditableValue(entry, startProperty), next.start));
		}

		if (!blocked && endProperty && endChanged) {
			await writeValue(this.app, file, endProperty, formatLikeText(readEditableValue(entry, endProperty), next.end));
		}

		this.onDataUpdated();
	}

	private cancelDrag(): void {
		const drag = this.drag;
		if (!drag) return;

		this.finishDrag(false);
		this.restoreItem(drag);
	}

	private restoreItem(drag: ItemDrag): void {
		const item = this.lastItems.find((candidate) => candidate.id === drag.itemId);
		if (item) {
			item.start = drag.fromStart;
			item.end = drag.fromEnd;
		}

		this.onDataUpdated();
	}

	private finishDrag(moved: boolean): void {
		const drag = this.drag;
		if (!drag) return;

		this.drag = null;
		drag.detachKeys();
		releasePointer(this.rootEl, drag.pointerId);
		if (moved) this.dragEndedAt = Date.now();
		this.slotFor(drag.itemId)?.itemEl.removeClass('is-dragging');
	}

	private watchEscape(): () => void {
		const doc = this.rootEl.ownerDocument as EscapeKeyHost | undefined;
		if (!doc || typeof doc.addEventListener !== 'function') return () => {};

		const onKey = (evt: KeyboardEvent): void => {
			if (evt.key !== 'Escape') return;

			evt.preventDefault();
			this.cancelDrag();
		};

		doc.addEventListener('keydown', onKey, true);

		return () => {
			if (typeof doc.removeEventListener === 'function') doc.removeEventListener('keydown', onKey, true);
		};
	}

	private collectItems(
		startProperty: BasesPropertyId | null,
		endProperty: BasesPropertyId | null
	): CalendarItem[] {
		this.entries.clear();
		this.taskFiles.clear();

		const out: CalendarItem[] = [];
		if (startProperty === null) return out;

		const entries = this.data?.data ?? [];
		const kinds = this.getItemKinds();
		const rule = readInProgressRule(this.config);
		const today = atMidnight(new Date());
		const lead = this.readProperty(CHECKBOX_KEY);

		entries.forEach((entry, index) => {
			const file = entry.file;
			if (!file) return;

			this.entries.set(file.path, entry);

			const start = entryDate(entry, startProperty);
			if (!start || kinds === 'tasks') return;

			const { end, extended } = resolveEnd({
				rule,
				entry,
				start,
				end: entryDate(entry, endProperty),
				today,
			});

			out.push({
				id: file.path,
				kind: 'file',
				start,
				end: end ?? start,
				extended,
				label: file.basename,
				status: null,
				done: lead !== null && isCheckboxForm(this.app, entry, lead) && readEditableValue(entry, lead) === 'true',
				index,
			});
		});

		if (kinds === 'files') return out;

		let taskIndex = 0;
		const spanRule = { doneFromStart: this.config.get(TASK_DONE_FROM_START_KEY) === true };
		this.taskMap.forEach((tasks, path) => {
			for (const task of tasks) {
				const span = taskSpanFor(task.status, task, spanRule);
				if (!span) continue;

				const id = `${path}#${task.line}`;

				this.taskFiles.set(id, path);
				out.push({
					id,
					kind: 'task',
					start: span.start,
					end: span.end,
					extended: false,
					label: task.text,
					status: task.status,
					done: task.status !== 'todo',
					index: taskIndex++,
				});
			}
		});

		return out;
	}

	private itemProperties(): BasesPropertyId[] {
		const properties = this.data?.properties ?? [];

		return properties.filter((property) => property !== 'file.name');
	}

	private fileOf(item: CalendarItem | null): TFile | null {
		if (!item) return null;

		const path = item.kind === 'task' ? this.taskFiles.get(item.id) ?? null : item.id;
		if (path === null) return null;

		return this.entries.get(path)?.file ?? null;
	}

	private async addItem(date: Date): Promise<void> {
		const property = this.readProperty(START_DATE_KEY);
		if (!property || !String(property).startsWith('note.')) return;

		const name = String(property).slice(String(property).indexOf('.') + 1);

		try {
			await this.createFileForView(undefined, (frontmatter: Record<string, unknown>) => {
				frontmatter[name] = formatDateText(date);
			});
		} catch (error) {
			console.error('Bases Plus: creating the item failed.', error);
		}
	}

	private ensureTasks(): void {
		if (!this.showTasks()) {
			this.taskData = null;
			this.tasksLoaded = false;
			if (this.taskMap.size > 0) this.taskMap = new Map();
			return;
		}

		if (this.taskData === this.data) return;

		this.taskData = this.data;
		void this.loadTasks();
	}

	private async loadTasks(): Promise<void> {
		const run = ++this.taskRun;
		const files: TFile[] = [];

		for (const entry of this.data?.data ?? []) {
			if (entry.file) files.push(entry.file);
		}

		try {
			const tasks = await this.taskSource.collect(files);
			if (run !== this.taskRun) return;

			this.taskMap = tasks;
			this.tasksLoaded = true;
			this.onDataUpdated();
		} catch (error) {
			console.error('Bases Plus: collecting tasks failed.', error);
		}
	}

	private getMode(): CalendarMode {
		return this.config.get(MODE_KEY) === 'week' ? 'week' : 'month';
	}

	private getItemsPerDay(): number {
		const stored = Number(this.config.get(ITEMS_PER_DAY_KEY));

		return Number.isFinite(stored) && stored >= 1 ? Math.floor(stored) : DEFAULT_ITEMS_PER_DAY;
	}

	private getWeekStart(locale: string): number {
		const stored = this.config.get(WEEK_START_KEY);
		const value = Number(stored);

		return stored !== undefined && stored !== null && (value === 0 || value === 1)
			? value
			: weekStartFor(locale);
	}

	private getItemKinds(): CalendarItemKinds {
		const raw = this.config.get(SHOW_TASKS_KEY);
		if (raw === 'tasks') return 'tasks';

		return raw === 'both' || raw === true ? 'both' : 'files';
	}

	private showTasks(): boolean {
		return this.getItemKinds() !== 'files';
	}

	private getOpenMode(): OpenMode {
		return resolveOpenMode(this.config.get(OPEN_MODE_KEY));
	}

	private readProperty(key: string): BasesPropertyId | null {
		return readConfigProperty(this.config, key);
	}

	private embedNotice(): string | null {
		const host = closest(this.containerEl, '.bases-embed');
		if (!host) return null;

		const available = numberOf(host, 'clientHeight');
		const needed = numberOf(this.rootEl, 'scrollHeight');

		return available > 0 && needed > available + 1 ? NOTICE_EMBED_TALLER : null;
	}

	private createNavButton(parentEl: HTMLElement, icon: string, label: string, onClick: () => void): void {
		const el = parentEl.createEl('button', {
			cls: 'bases-plus-pager-button',
			attr: { type: 'button', 'aria-label': label },
		});
		setIcon(el, icon);
		this.registerDomEvent(el, 'click', (evt) => {
			evt.preventDefault();
			onClick();
		});
	}
}

interface SlotContext {
	lead: BasesPropertyId | null;
	checkboxWhenMissing: boolean;
	list: BasesPropertyId | null;
	colorProperty: BasesPropertyId | null;
	colorOrder: string[];
	colors: Map<string, BarColor>;
	defaultColor: BarColor | null;
	namesShown: boolean;
	showEmpty: boolean;
	taskNoteName: boolean;
}

function laneTrack(mode: CalendarMode): string {
	return mode === 'week' ? 'minmax(var(--bases-plus-cal-item-height), min-content)' : 'min-content';
}

type EscapeKeyHost = {
	addEventListener?: (type: 'keydown', listener: (evt: KeyboardEvent) => void, capture: boolean) => void;
	removeEventListener?: (type: 'keydown', listener: (evt: KeyboardEvent) => void, capture: boolean) => void;
};

function rectOf(el: HTMLElement | undefined): { top: number; bottom: number; left: number; width: number } | null {
	const measurable = el as { getBoundingClientRect?: () => DOMRect } | undefined;
	if (typeof measurable?.getBoundingClientRect !== 'function') return null;

	const box = measurable.getBoundingClientRect();

	return { top: box.top, bottom: box.bottom, left: box.left, width: box.width };
}

function shiftDays(date: Date, steps: number): Date {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate() + steps);
}

function capturePointer(el: HTMLElement | undefined, pointerId: number): void {
	const target = el as { setPointerCapture?(id: number): void } | undefined;
	if (typeof target?.setPointerCapture === 'function') target.setPointerCapture(pointerId);
}

function releasePointer(el: HTMLElement | undefined, pointerId: number): void {
	const target = el as { releasePointerCapture?(id: number): void } | undefined;
	if (typeof target?.releasePointerCapture === 'function') target.releasePointerCapture(pointerId);
}

function entryDate(entry: BasesEntry, property: BasesPropertyId | null): Date | null {
	if (!property) return null;

	return parseDateText(readEditableValue(entry, property));
}

function closest(el: HTMLElement, selector: string): HTMLElement | null {
	const candidate = el as unknown as { closest?(selector: string): HTMLElement | null };

	return typeof candidate.closest === 'function' ? candidate.closest(selector) : null;
}

function numberOf(el: HTMLElement | null, key: string): number {
	const value = (el as unknown as Record<string, unknown> | null)?.[key];

	return typeof value === 'number' ? value : 0;
}

function isDateCandidate(app: App, property: BasesPropertyId): boolean {
	const type = registeredPropertyType(app, property);

	return type !== 'checkbox' && type !== 'number' && type !== 'tags' && type !== 'multitext' && type !== 'aliases';
}

export function calendarViewOptions(app: App, config?: BasesViewConfig): BasesAllOptions[] {
	const tasksHidden = (): boolean => {
		const raw = config?.get(SHOW_TASKS_KEY);

		return !(raw === 'tasks' || raw === 'both' || raw === true);
	};

	return [
		{
			type: 'property',
			key: START_DATE_KEY,
			displayName: t('Start date'),
			filter: (property: BasesPropertyId) => isDateCandidate(app, property),
		},
		{
			type: 'property',
			key: END_DATE_KEY,
			displayName: t('End date'),
			filter: (property: BasesPropertyId) => isDateCandidate(app, property),
		},
		{
			type: 'dropdown',
			key: OPEN_MODE_KEY,
			displayName: t('Open items with'),
			default: DEFAULT_OPEN_MODE,
			options: openModeChoices(),
		},
		optionGroup(OPTION_GROUPS.display, [
			{
				type: 'dropdown',
				key: MODE_KEY,
				displayName: t('View'),
				default: 'month',
				options: translateChoices(CALENDAR_MODE_CHOICES),
			},
			{
				type: 'text',
				key: ITEMS_PER_DAY_KEY,
				displayName: t('Items per day'),
				placeholder: String(DEFAULT_ITEMS_PER_DAY),
				shouldHide: () => false,
			},
			{
				type: 'dropdown',
				key: WEEK_START_KEY,
				displayName: t('Week starts on'),
				default: String(weekStartFor(screenLanguage())),
				options: translateChoices(WEEK_START_CHOICES),
			},
		]),
		optionGroup(OPTION_GROUPS.items, [
			{
				type: 'property',
				key: COLOR_BY_KEY,
				displayName: t('Color by'),
			},
			{ type: 'toggle', key: WRAP_KEY, displayName: t('Wrap item text'), default: false },
			{
				type: 'dropdown',
				key: PROPERTY_DISPLAY_KEY,
				displayName: t('Properties in item'),
				default: 'names',
				options: translateChoices(PROPERTY_DISPLAY_CHOICES),
			},
			{
				type: 'toggle',
				key: SHOW_EMPTY_KEY,
				displayName: t('Show empty properties'),
				default: false,
			},
		]),
		optionGroup(OPTION_GROUPS.editing, [
			{
				type: 'property',
				key: CHECKBOX_KEY,
				displayName: t('Before title'),
				filter: isEditableProperty,
			},
			{
				type: 'toggle',
				key: CHECKBOX_MISSING_KEY,
				displayName: t('Checkbox on notes without it'),
				default: false,
				shouldHide: () => !isCheckboxProperty(app, readConfigProperty(config, CHECKBOX_KEY)),
			},
			{
				type: 'property',
				key: LIST_KEY,
				displayName: t('Editable property'),
				filter: isEditableProperty,
			},
		]),
		optionGroup(OPTION_GROUPS.tasks, [
			{
				type: 'dropdown',
				key: SHOW_TASKS_KEY,
				displayName: t('Items shown'),
				default: 'files',
				options: translateChoices(CALENDAR_ITEM_CHOICES),
			},
			{
				type: 'toggle',
				key: TASK_NOTE_KEY,
				displayName: t('Note name on tasks'),
				default: false,
				shouldHide: tasksHidden,
			},
			{
				type: 'toggle',
				key: TASK_DONE_FROM_START_KEY,
				displayName: t('Completed tasks from start'),
				default: false,
				shouldHide: tasksHidden,
			},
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

export function createPlusCalendarRegistration(app: App): BasesViewRegistration {
	return {
		name: t('Plus calendar'),
		icon: 'calendar',
		factory: (controller, containerEl) => new PlusCalendarView(controller, containerEl),
		options: (config: BasesViewConfig) => calendarViewOptions(app, config),
	};
}

export function registerPlusCalendarView(plugin: Plugin): boolean {
	return plugin.registerBasesView(PLUS_CALENDAR_VIEW_TYPE, createPlusCalendarRegistration(plugin.app));
}

export {
	MODE_KEY,
	ITEMS_PER_DAY_KEY,
	WEEK_START_KEY,
	WRAP_KEY,
	SHOW_TASKS_KEY,
	CHECKBOX_KEY,
	CHECKBOX_MISSING_KEY,
	LIST_KEY,
	PROPERTY_DISPLAY_KEY,
	SHOW_EMPTY_KEY,
	TASK_NOTE_KEY,
	TASK_DONE_FROM_START_KEY,
};
