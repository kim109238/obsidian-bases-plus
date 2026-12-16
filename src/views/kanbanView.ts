import { BasesView, Menu, Notice, setIcon, setTooltip } from 'obsidian';
import type {
	App,
	BasesAllOptions,
	BasesEntry,
	BasesPropertyId,
	BasesViewConfig,
	BasesViewRegistration,
	Plugin,
	QueryController,
	Value,
} from 'obsidian';
import { appLanguage, t, translateChoices } from '../shared/i18n';
import { DEFAULT_OPEN_MODE, addOpenItem, openModeChoices, openTarget, resolveOpenMode } from '../shared/openTarget';
import type { OpenMode } from '../shared/openTarget';
import { OPTION_GROUPS, optionGroup, readConfigProperty } from '../shared/viewConfig';
import { CARD_GLYPHS, holdCardPick, pickCardValue, releaseCardPicks, renderCardPill, renderCardProps } from '../shared/cardBody';
import type { CardPropRow, CardPropsHost } from '../shared/cardBody';
import {
	NewItemFolderMove,
	applyGroupPlacement,
	canMoveToGroup,
	groupSeedOptions,
	homesOf,
	placementNotice,
	planGroupSeed,
	seedGroupValue,
} from '../shared/groupSeed';
import { isCheckboxForm, isCheckboxProperty, isEditableProperty, readEditableValue, toggleCheckbox } from './cellEditor';
import { barColorCss, readBarColor, renderCustomSwatch, renderPaletteSwatches, renderSwatch } from './barColors';
import type { BarColor } from './barColors';
import {
	GROUP_ORDER_ENABLED_KEY,
	GROUP_ORDER_KEY,
	MANUAL_ORDER_KEY,
	buildRowPlan,
	groupIdOf,
	groupMemberLists,
	readStringList,
	resolvePageSize,
} from './rowPlan';
import type { PlanGroup, RowLimitMode, RowPlan, SourceGroup } from './rowPlan';
import { OrderDrag } from './orderDrag';
import type { OrderSlot } from './orderDrag';
import { createPager } from './pager';
import type { PagerHandle } from './pager';
import { createErrorEl, createNoticeEl, showViewError, syncGroupAddEl, syncNoticeEl } from './viewShell';
import { CHECKBOX_KEY, CHECKBOX_MISSING_KEY, LIST_KEY, PROPERTY_DISPLAY_KEY, SHOW_EMPTY_KEY } from './calendarView';

export const PLUS_KANBAN_VIEW_TYPE = 'bases-plus-kanban';

const OPEN_MODE_KEY = 'openMode';
const CARD_LIMIT_KEY = 'cardLimit';
const CARDS_PER_COLUMN_KEY = 'cardsPerColumn';
const TITLE_LINES_KEY = 'titleLines';
type TitleLines = 'one' | 'two' | 'all';
const DEFAULT_TITLE_LINES: TitleLines = 'two';
const COLUMN_WIDTH_KEY = 'columnWidth';
const MIN_COLUMN_WIDTH = 160;
const MAX_COLUMN_WIDTH = 640;
const COLUMN_COLORS_KEY = 'columnColors';
const TITLE_LINES_CHOICES: Record<TitleLines, string> = {
	one: 'One line',
	two: 'Two lines',
	all: 'Full title',
};
const CARD_HEIGHT_KEY = 'cardHeight';
type CardHeight = 'compact' | 'medium' | 'large';
const DEFAULT_CARD_HEIGHT: CardHeight = 'medium';
const CARD_HEIGHT_CHOICES: Record<CardHeight, string> = {
	compact: 'Compact',
	medium: 'Medium',
	large: 'Large',
};

const CARD_LIMIT_CHOICES: Record<string, string> = {
	all: 'Show all',
	'group-top': 'Top cards per column',
	'group-pages': 'Pages per column',
};

const DEFAULT_CARD_LIMIT: RowLimitMode = 'group-pages';
const DEFAULT_CARDS_PER_COLUMN = 10;
const DRAG_THRESHOLD = 3;
const CLICK_AFTER_DRAG_MS = 250;

const NOTICE_NEEDS_GROUP = 'Kanban needs a group. Choose Group by in the toolbar.';
const NOTICE_LOCKED = 'Set a group target property to move cards.';
const NOTICE_NO_HOME = 'This column has no notes, so its folder is unknown.';

interface CardEl {
	el: HTMLElement;
	headEl: HTMLElement;
	checkEl: HTMLElement;
	leadPillEl: HTMLElement;
	titleEl: HTMLElement;
	pillEl: HTMLElement;
	propsEl: HTMLElement;
	propRows: CardPropRow[];
	entry: BasesEntry | null;
	id: string | null;
}

interface ColumnEl {
	el: HTMLElement;
	headEl: HTMLElement;
	resizerEl: HTMLElement;
	paletteEl: HTMLElement;
	swatchesEl: HTMLElement;
	swatchesFor: string | null;
	valueEl: HTMLElement;
	countEl: HTMLElement;
	addEl: HTMLElement;
	cardsEl: HTMLElement;
	footEl: HTMLElement;
	moreEl: HTMLElement;
	pager: PagerHandle;
	cards: CardEl[];
	groupId: string | null;
}

interface ColumnResize {
	pointerId: number;
	handleEl: HTMLElement;
	startX: number;
	startWidth: number;
	width: number;
}

interface PendingDrag {
	id: string;
	pointerId: number;
	el: HTMLElement;
	x: number;
	y: number;
}

export class PlusKanbanView extends BasesView {
	type = PLUS_KANBAN_VIEW_TYPE;

	private readonly containerEl: HTMLElement;
	private readonly rootEl: HTMLElement;
	private readonly noticeEl: HTMLElement;
	private readonly boardEl: HTMLElement;
	private readonly indicatorEl: HTMLElement;
	private readonly columnIndicatorEl: HTMLElement;
	private readonly errorEl: HTMLElement;
	private readonly columns: ColumnEl[] = [];
	private readonly cardProps: CardPropsHost;
	private readonly cardDrag: OrderDrag;
	private readonly columnDrag: OrderDrag;

	private readonly columnPages = new Map<string, number>();
	private readonly expanded = new Set<string>();
	private readonly seenColumns: string[] = [];
	private readonly groupKeys = new Map<string, unknown>();
	private rememberedFor: BasesPropertyId | null = null;
	private plan: RowPlan | null = null;
	private readonly groupHomes = new Map<string, string>();
	private pending: PendingDrag | null = null;
	private pendingColumn: PendingDrag | null = null;
	private swatchingColumn: string | null = null;
	private resize: ColumnResize | null = null;
	private dropColumn: ColumnEl | null = null;
	private dragEndedAt = 0;
	private readonly folderMove = new NewItemFolderMove(
		this.app,
		() => this.rootEl.ownerDocument?.defaultView
	);

	constructor(controller: QueryController, containerEl: HTMLElement) {
		super(controller);

		this.containerEl = containerEl;
		this.rootEl = containerEl.createDiv({ cls: 'bases-plus-view is-kanban' });
		this.noticeEl = createNoticeEl(this.rootEl);
		this.boardEl = this.rootEl.createDiv({ cls: 'bases-plus-kb-board' });
		this.indicatorEl = this.boardEl.createDiv({ cls: 'bases-plus-drop-indicator' });
		this.columnIndicatorEl = this.boardEl.createDiv({ cls: 'bases-plus-column-drop bases-plus-kb-col-drop' });
		this.errorEl = createErrorEl(this.rootEl);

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

		this.cardDrag = new OrderDrag({
			containerEl: this.boardEl,
			indicatorEl: this.indicatorEl,
			captureEl: this.rootEl,
			slots: (id) => this.cardSlots(id),
			commit: (ids) => this.commitCardOrder(ids),
			allowSingle: () => this.columns.filter((column) => column.groupId !== null).length > 1,
		});

		this.columnDrag = new OrderDrag({
			containerEl: this.boardEl,
			indicatorEl: this.columnIndicatorEl,
			captureEl: this.rootEl,
			axis: 'x',
			slots: () => this.columnSlots(),
			commit: (ids) => this.commitColumnOrder(ids),
		});

		this.registerDomEvent(this.rootEl, 'pointermove', (evt) => this.onPointerMove(evt));
		this.registerDomEvent(this.rootEl, 'pointerup', (evt) => this.onPointerUp(evt));
		this.registerDomEvent(this.rootEl, 'pointercancel', () => this.cancelDrag());
		this.registerDomEvent(this.rootEl, 'lostpointercapture', () => this.cancelDrag());
	}

	onunload(): void {
		this.cancelDrag();
		this.folderMove.disarm();
		this.rootEl.remove();
		this.columns.length = 0;
	}

	onDataUpdated(): void {
		this.containerEl.removeClass('is-loading');

		try {
			this.render();
			this.errorEl.hide();
		} catch (error) {
			console.error('Bases Plus: rendering the kanban failed.', error);
			showViewError(this.errorEl);
		}
	}

	private render(): void {
		const groups = this.sourceGroups();
		const property = this.getGroupProperty();
		this.forgetOtherGrouping(property);

		if (groups.length === 0) {
			syncNoticeEl(this.noticeEl, t(NOTICE_NEEDS_GROUP));
			this.hideColumnsFrom(0);
			this.plan = null;
			return;
		}

		const plan = buildRowPlan({
			entries: this.data?.data ?? [],
			groups,
			limit: this.getCardLimit(),
			pageSize: this.getCardsPerColumn(),
			groupSize: this.getCardsPerColumn(),
			page: 1,
			groupPages: this.columnPages,
			expandedGroups: this.expanded,
			collapsedGroups: new Set<string>(),
			manualOrder: true,
			groupManualOrder: this.config.get(GROUP_ORDER_ENABLED_KEY) === true,
			sorted: this.hasSort(),
			rowOrder: readStringList(this.config, MANUAL_ORDER_KEY),
			groupOrder: readStringList(this.config, GROUP_ORDER_KEY),
			rowRank: null,
			groupRank: null,
			groupDescending: this.getGroupDirection() === 'DESC',
			rankDescending: false,
		});

		this.plan = plan;
		for (const group of groups) {
			if (group.hasKey && group.key) this.groupKeys.set(groupIdOf(group), group.key);
		}
		for (const [id, home] of homesOf(groupMemberLists(groups, plan.order))) this.groupHomes.set(id, home);
		syncNoticeEl(this.noticeEl, this.isLocked(plan) ? t(NOTICE_LOCKED) : null);
		this.rootEl.toggleClass('is-locked', this.isLocked(plan));

		if (!this.resize) this.applyColumnWidth(this.readColumnWidth());
		const titleLines = this.getTitleLines();
		this.rootEl.toggleClass('is-title-one', titleLines === 'one');
		this.rootEl.toggleClass('is-title-all', titleLines === 'all');
		const cardHeight = this.getCardHeight();
		this.rootEl.toggleClass('is-card-compact', cardHeight === 'compact');
		this.rootEl.toggleClass('is-card-large', cardHeight === 'large');

		const columns = this.columnList(plan, groups);
		const properties = this.cardProperties();
		const context = this.cardContext();

		columns.forEach((group, index) => this.renderColumn(this.getColumn(index), group, properties, context));
		this.hideColumnsFrom(columns.length);
		this.cardDrag.refresh();
		this.columnDrag.refresh();
	}

	private forgetOtherGrouping(property: BasesPropertyId | null): void {
		if (property === this.rememberedFor) return;

		this.rememberedFor = property;
		this.seenColumns.length = 0;
		this.groupKeys.clear();
		this.groupHomes.clear();
	}

	private columnList(plan: RowPlan, groups: SourceGroup[]): PlanGroup[] {
		const columns = plan.groups.slice();

		groups.forEach((group, index) => {
			const id = groupIdOf(group);
			if (columns.some((column) => column.id === id)) return;

			let at = 0;
			for (let before = index - 1; before >= 0; before--) {
				const found = columns.findIndex((column) => column.id === groupIdOf(groups[before]));
				if (found !== -1) {
					at = found + 1;
					break;
				}
			}

			columns.splice(at, 0, emptyColumn(id, group.key, group.hasKey));
		});

		for (const column of columns) {
			if (column.id !== null && this.seenColumns.indexOf(column.id) === -1) this.seenColumns.push(column.id);
		}

		for (const id of this.seenColumns) {
			if (columns.some((column) => column.id === id)) continue;

			columns.push(emptyColumn(id, null, id !== ''));
		}

		return this.inManualOrder(columns);
	}

	private inManualOrder(columns: PlanGroup[]): PlanGroup[] {
		if (this.config.get(GROUP_ORDER_ENABLED_KEY) !== true) return columns;

		const rank = new Map<string, number>();
		readStringList(this.config, GROUP_ORDER_KEY).forEach((id, index) => {
			if (!rank.has(id)) rank.set(id, index);
		});
		if (rank.size === 0) return columns;

		const at = (column: PlanGroup): number => (column.id === null ? -1 : rank.get(column.id) ?? -1);

		return columns
			.map((column, index) => ({ column, index }))
			.sort((a, b) => {
				const ra = at(a.column);
				const rb = at(b.column);
				if (ra !== -1 && rb !== -1) return ra - rb;
				if (ra !== -1) return -1;
				if (rb !== -1) return 1;

				return a.index - b.index;
			})
			.map((item) => item.column);
	}

	private renderColumn(
		column: ColumnEl,
		group: PlanGroup,
		properties: BasesPropertyId[],
		context: CardContext
	): void {
		column.el.show();
		column.groupId = group.id;

		column.valueEl.empty();
		if (group.key && group.hasKey) {
			group.key.renderTo(column.valueEl, this.app.renderContext);
		} else if (group.id) {
			column.valueEl.setText(group.id);
		} else {
			column.valueEl.setText(this.emptyGroupLabel(group.id));
		}

		column.countEl.setText(String(group.total));
		this.paintColumn(column, group.id);

		if (this.isLocked(this.plan)) {
			column.addEl.hide();
		} else {
			const plan = planGroupSeed(this.config, this.getGroupProperty(), group.id, this.homeOf(group.id));
			column.addEl.show();
			syncGroupAddEl(column.addEl, plan.canPlace ? null : t(NOTICE_NO_HOME));
		}

		group.entries.forEach((entry, index) => this.renderCard(column, this.getCard(column, index), entry, properties, context));
		this.hideCardsFrom(column, group.entries.length);
		this.renderColumnFoot(column, group);
	}

	private renderColumnFoot(column: ColumnEl, group: PlanGroup): void {
		if (group.truncated) {
			column.footEl.show();
			column.footEl.removeClass('is-paged');
			column.moreEl.show();
			column.moreEl.setText(t('Show all ({{count}})', { count: group.total }));
			column.pager.update(null);
			return;
		}

		column.moreEl.hide();

		if (group.pager) {
			column.footEl.show();
			column.footEl.addClass('is-paged');
			column.pager.update(group.pager);
			return;
		}

		column.pager.update(null);
		column.footEl.hide();
	}

	private renderCard(
		column: ColumnEl,
		card: CardEl,
		entry: BasesEntry,
		properties: BasesPropertyId[],
		context: CardContext
	): void {
		const file = entry.file;

		card.el.show();
		card.entry = entry;
		card.id = file?.path ?? null;
		card.el.setAttr('data-card', card.id ?? '');
		card.titleEl.setText(file?.basename ?? '');

		this.renderLead(card, entry, context);
		this.renderPill(card, entry, context);

		const used = renderCardProps(this.cardProps, card.propsEl, card.propRows, entry, properties, {
			namesShown: context.namesShown,
			showEmpty: context.showEmpty,
		});
		if (used === 0) card.propsEl.hide();
		else card.propsEl.show();

		card.el.toggleClass('is-locked', !context.canMove);
	}

	private renderLead(card: CardEl, entry: BasesEntry, context: CardContext): void {
		if (holdCardPick(card.leadPillEl, entry, context.lead)) {
			card.checkEl.hide();
			card.leadPillEl.hide();
			return;
		}

		if (!context.lead) {
			card.checkEl.hide();
			card.leadPillEl.hide();
			return;
		}

		const raw = readEditableValue(entry, context.lead);

		if (!isCheckboxForm(this.app, entry, context.lead)) {
			card.checkEl.hide();
			fillPill(card.leadPillEl, raw);
			return;
		}

		card.leadPillEl.hide();
		if (raw === '' && !context.checkboxWhenMissing) {
			card.checkEl.hide();
			return;
		}

		const checked = raw === 'true';

		card.checkEl.show();
		card.checkEl.setText(checked ? CARD_GLYPHS.done : CARD_GLYPHS.todo);
		card.checkEl.toggleClass('is-checked', checked);
	}

	private renderPill(card: CardEl, entry: BasesEntry, context: CardContext): void {
		renderCardPill(this.cardProps, card.pillEl, entry, context.list);
	}

	private getColumn(index: number): ColumnEl {
		while (this.columns.length <= index) this.columns.push(this.createColumn());

		return this.columns[index];
	}

	private createColumn(): ColumnEl {
		const el = this.boardEl.createDiv({ cls: 'bases-plus-kb-column' });
		const headEl = el.createDiv({ cls: 'bases-plus-kb-colhead' });
		const resizerEl = el.createDiv({ cls: 'bases-plus-th-resizer bases-plus-kb-col-resizer' });
		const valueEl = headEl.createDiv({ cls: 'bases-plus-group-value' });
		const countEl = headEl.createDiv({ cls: 'bases-plus-group-count' });
		headEl.createDiv({ cls: 'bases-plus-kb-spacer' });
		const paletteEl = headEl.createDiv({ cls: 'bases-plus-kb-palette clickable-icon' });
		const addEl = headEl.createDiv({ cls: 'bases-plus-group-add clickable-icon' });
		const swatchesEl = el.createDiv({ cls: 'bases-plus-kb-swatches' });
		const cardsEl = el.createDiv({ cls: 'bases-plus-kb-cards' });
		const footEl = el.createDiv({ cls: 'bases-plus-kb-colfoot' });
		const moreEl = footEl.createEl('button', { cls: 'bases-plus-group-more', attr: { type: 'button' } });

		setIcon(paletteEl, 'lucide-palette');
		paletteEl.setAttr('role', 'button');
		paletteEl.setAttr('tabindex', '0');
		setTooltip(paletteEl, t('Column color'), { delay: 1 });
		swatchesEl.hide();

		setIcon(addEl, 'lucide-plus');
		addEl.setAttr('role', 'button');
		addEl.setAttr('tabindex', '0');
		setTooltip(addEl, t('New item'), { delay: 1 });

		const column: ColumnEl = {
			el,
			headEl,
			resizerEl,
			paletteEl,
			swatchesEl,
			swatchesFor: null,
			valueEl,
			countEl,
			addEl,
			cardsEl,
			footEl,
			moreEl,
			pager: createPager(
				footEl,
				{
					register: (target, type, handler) => this.registerDomEvent(target, type, handler),
					onGo: (page) => this.goColumnPage(column, page),
				},
				'bases-plus-kb-pager'
			),
			cards: [],
			groupId: null,
		};

		this.registerDomEvent(addEl, 'click', (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
			void this.addItem(column.groupId);
		});
		this.registerDomEvent(resizerEl, 'pointerdown', (evt) => this.onResizeStart(column, evt));
		this.registerDomEvent(headEl, 'pointerdown', (evt) => this.onHeadDown(column, evt));
		this.registerDomEvent(addEl, 'pointerdown', (evt) => evt.stopPropagation());
		this.registerDomEvent(paletteEl, 'pointerdown', (evt) => evt.stopPropagation());
		this.registerDomEvent(paletteEl, 'click', (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
			this.toggleSwatches(column);
		});
		this.registerDomEvent(headEl, 'contextmenu', (evt) => this.onHeadMenu(evt));
		this.registerDomEvent(resizerEl, 'dblclick', (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
			this.resetColumnWidth();
		});
		this.registerDomEvent(resizerEl, 'click', (evt) => evt.stopPropagation());
		this.registerDomEvent(moreEl, 'click', (evt) => {
			evt.preventDefault();
			if (column.groupId !== null) this.expanded.add(column.groupId);
			this.onDataUpdated();
		});

		return column;
	}

	private getCard(column: ColumnEl, index: number): CardEl {
		while (column.cards.length <= index) column.cards.push(this.createCard(column));

		return column.cards[index];
	}

	private createCard(column: ColumnEl): CardEl {
		const el = column.cardsEl.createDiv({ cls: 'bases-plus-kb-card' });
		const headEl = el.createDiv({ cls: 'bases-plus-kb-card-head' });
		const card: CardEl = {
			el,
			headEl,
			checkEl: headEl.createEl('button', {
				cls: 'bases-plus-cal-check-box',
				attr: { type: 'button', 'aria-label': t('Toggle checkbox') },
			}),
			leadPillEl: headEl.createEl('button', {
				cls: 'bases-plus-cal-lead-pill',
				attr: { type: 'button', 'aria-label': t('Change value') },
			}),
			titleEl: headEl.createDiv({ cls: 'bases-plus-kb-card-title' }),
			pillEl: headEl.createEl('button', {
				cls: 'bases-plus-cal-item-pill',
				attr: { type: 'button', 'aria-label': t('Change value') },
			}),
			propsEl: el.createDiv({ cls: 'bases-plus-cal-item-props bases-plus-kb-card-props' }),
			propRows: [],
			entry: null,
			id: null,
		};

		card.checkEl.hide();
		card.leadPillEl.hide();
		card.pillEl.hide();
		card.propsEl.hide();

		this.registerDomEvent(el, 'pointerdown', (evt) => this.onCardDown(card, evt));
		this.registerDomEvent(el, 'click', (evt) => this.onCardClick(card, evt));
		this.registerDomEvent(el, 'contextmenu', (evt) => this.onCardMenu(card, evt));

		this.registerDomEvent(card.checkEl, 'pointerdown', (evt) => evt.stopPropagation());
		this.registerDomEvent(card.leadPillEl, 'pointerdown', (evt) => evt.stopPropagation());
		this.registerDomEvent(card.pillEl, 'pointerdown', (evt) => evt.stopPropagation());
		this.registerDomEvent(card.checkEl, 'click', (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
			void this.toggleCheck(card);
		});
		this.registerDomEvent(card.leadPillEl, 'click', (evt) => this.pickPillValue(card, CHECKBOX_KEY, evt));
		this.registerDomEvent(card.pillEl, 'click', (evt) => this.pickPillValue(card, LIST_KEY, evt));

		return card;
	}

	private hideColumnsFrom(index: number): void {
		for (let i = index; i < this.columns.length; i++) {
			this.hideCardsFrom(this.columns[i], 0);
			this.columns[i].groupId = null;
			this.columns[i].el.hide();
		}
	}

	private hideCardsFrom(column: ColumnEl, index: number): void {
		for (let i = index; i < column.cards.length; i++) {
			const card = column.cards[i];
			releaseCardPicks([card.pillEl, card.leadPillEl, ...card.propRows.map((row) => row.valueEl)]);
			card.entry = null;
			card.id = null;
			card.el.hide();
		}
	}

	private onCardDown(card: CardEl, evt: PointerEvent): void {
		if (evt.button !== 0 || card.id === null || !this.canMoveCards()) return;

		this.pending = { id: card.id, pointerId: evt.pointerId, el: card.el, x: evt.clientX, y: evt.clientY };
	}

	private onPointerMove(evt: PointerEvent): void {
		if (this.resize) {
			this.moveResize(evt);
			return;
		}

		if (this.moveColumnDrag(evt)) return;

		if (this.pending && (evt.buttons & 1) === 0) this.pending = null;

		const pending = this.pending;
		if (pending && pending.pointerId === evt.pointerId && !this.cardDrag.active) {
			const moved = Math.abs(evt.clientX - pending.x) + Math.abs(evt.clientY - pending.y);
			if (moved < DRAG_THRESHOLD) return;

			this.cardDrag.start(pending.id, pending.el, evt);
		}

		this.trackColumnMove(evt);
		this.cardDrag.move(evt);
		this.indicatorEl.toggleClass('is-active', this.cardDrag.active && this.dropColumn === null);
		this.syncIndicatorBox();
	}

	private syncIndicatorBox(): void {
		if (!this.cardDrag.active) return;

		const column = this.columnOfCard(this.draggingId());
		const cards = column ? boxOf(column.cardsEl) : null;
		const board = boxOf(this.boardEl);
		if (!cards || !board) return;

		this.indicatorEl.setCssProps({
			'--bases-plus-kb-drop-left': `${cards.left - board.left}px`,
			'--bases-plus-kb-drop-width': `${cards.right - cards.left}px`,
		});
	}

	private onPointerUp(evt: PointerEvent): void {
		this.pending = null;

		if (this.resize) {
			this.endResize(evt);
			return;
		}

		this.pendingColumn = null;
		if (this.columnDrag.active) {
			this.dragEndedAt = Date.now();
			this.columnDrag.end(evt);
			return;
		}

		const target = this.takeDropColumn();
		if (target && this.cardDrag.active) {
			const id = this.draggingId();
			this.cardDrag.cancel();
			this.dragEndedAt = Date.now();
			if (id !== null) void this.moveCardToColumn(id, target);
			return;
		}

		if (this.cardDrag.active) this.dragEndedAt = Date.now();
		this.cardDrag.end(evt);
	}

	private cancelDrag(): void {
		this.cancelResize();
		this.pendingColumn = null;
		this.columnDrag.cancel();
		this.pending = null;
		this.takeDropColumn();
		this.cardDrag.cancel();
	}

	private trackColumnMove(evt: PointerEvent): void {
		if (!this.cardDrag.active) return;

		const from = this.columnOfCard(this.draggingId());
		const over = this.columnAt(evt.clientX, evt.clientY);
		const next = over && over !== from && this.canDropInto(over) ? over : null;

		if (this.dropColumn === next) return;

		this.dropColumn?.el.removeClass('is-drop-target');
		this.dropColumn = next;
		next?.el.addClass('is-drop-target');
	}

	private takeDropColumn(): ColumnEl | null {
		const column = this.dropColumn;
		if (!column) return null;

		column.el.removeClass('is-drop-target');
		this.dropColumn = null;

		return column;
	}

	private columnAt(clientX: number, clientY: number): ColumnEl | null {
		for (const column of this.columns) {
			if (column.groupId === null) continue;

			const box = boxOf(column.el);
			if (!box) continue;

			if (clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom) return column;
		}

		return null;
	}

	private columnOfCard(id: string | null): ColumnEl | null {
		if (id === null) return null;

		return this.columns.find((column) => column.cards.some((card) => card.id === id)) ?? null;
	}

	private draggingId(): string | null {
		for (const column of this.columns) {
			for (const card of column.cards) {
				if (card.id !== null && card.el.hasClass('is-being-dragged')) return card.id;
			}
		}

		return null;
	}

	private cardSlots(id: string): OrderSlot[] {
		const column = this.columnOfCard(id);
		if (!column) return [];

		return column.cards
			.filter((card) => card.id !== null)
			.map((card) => ({ el: card.el, id: card.id as string }));
	}

	private commitCardOrder(ids: string[]): void {
		const plan = this.plan;
		if (!plan || !plan.ordering) return;

		const inColumn = new Set(ids);
		let next = 0;
		const order = plan.order.map((path) => (inColumn.has(path) ? ids[next++] : path));

		this.config.set(MANUAL_ORDER_KEY, order);
		this.onDataUpdated();
	}

	private async moveCardToColumn(id: string, column: ColumnEl): Promise<void> {
		const entry = (this.data?.data ?? []).find((item) => item.file?.path === id);
		const groupId = column.groupId;
		if (!entry?.file || groupId === null) return;

		const plan = planGroupSeed(this.config, this.getGroupProperty(), groupId, this.homeOf(groupId));
		if (!canMoveToGroup(plan, groupId)) return;

		try {
			const placed = await applyGroupPlacement(this.app, entry.file, plan, groupId, this.groupKeys.get(groupId) ?? null);
			const notice = placementNotice(placed, groupId || this.emptyGroupLabel(groupId));
			if (notice !== null) new Notice(notice);
		} catch (error) {
			console.error('Bases Plus: moving the card into that column failed.', error);
		}

		this.onDataUpdated();
	}

	private homeOf(groupId: string | null): string | null {
		return groupId === null ? null : this.groupHomes.get(groupId) ?? null;
	}

	private canDropInto(column: ColumnEl): boolean {
		return canMoveToGroup(planGroupSeed(this.config, this.getGroupProperty(), column.groupId, this.homeOf(column.groupId)), column.groupId);
	}

	private canMoveCards(): boolean {
		return !this.isLocked(this.plan);
	}

	private isLocked(plan: RowPlan | null): boolean {
		if (!plan) return false;

		const property = this.getGroupProperty();

		return plan.groups.every((group) => !planGroupSeed(this.config, property, group.id, this.homeOf(group.id)).canPlace);
	}

	private onHeadDown(column: ColumnEl, evt: PointerEvent): void {
		if (evt.button !== 0 || column.groupId === null || this.columnSlots().length < 2) return;

		this.pendingColumn = { id: column.groupId, pointerId: evt.pointerId, el: column.headEl, x: evt.clientX, y: evt.clientY };
	}

	private moveColumnDrag(evt: PointerEvent): boolean {
		if (this.pendingColumn && (evt.buttons & 1) === 0) this.pendingColumn = null;

		const pending = this.pendingColumn;
		if (pending && pending.pointerId === evt.pointerId && !this.columnDrag.active) {
			const moved = Math.abs(evt.clientX - pending.x) + Math.abs(evt.clientY - pending.y);
			if (moved < DRAG_THRESHOLD) return true;

			this.pendingColumn = null;
			this.columnDrag.start(pending.id, pending.el, evt);
		}

		if (!this.columnDrag.active) return false;

		this.columnDrag.move(evt);
		return true;
	}

	private columnSlots(): OrderSlot[] {
		return this.columns
			.filter((column) => column.groupId !== null)
			.map((column) => ({ el: column.el, id: column.groupId as string }));
	}

	private commitColumnOrder(ids: string[]): void {
		this.config.set(GROUP_ORDER_KEY, ids);
		this.config.set(GROUP_ORDER_ENABLED_KEY, true);
		this.onDataUpdated();
	}

	private onHeadMenu(evt: MouseEvent): void {
		evt.preventDefault();
		const manual = this.config.get(GROUP_ORDER_ENABLED_KEY) === true;
		const menu = new Menu();

		menu.addItem((item) =>
			item
				.setTitle(t('Reset to toolbar order'))
				.setIcon('lucide-rotate-ccw')
				.setDisabled(!manual)
				.onClick(() => this.resetColumnOrder())
		);
		menu.showAtMouseEvent(evt);
	}

	private resetColumnOrder(): void {
		this.config.set(GROUP_ORDER_ENABLED_KEY, false);
		this.config.set(GROUP_ORDER_KEY, null);
		this.onDataUpdated();
	}

	private buildSwatches(column: ColumnEl, current: BarColor | null): void {
		const pick = (color: BarColor | null): void => this.setColumnColor(column.groupId, color);
		const stripEl = column.swatchesEl;

		stripEl.empty();
		const noneEl = renderSwatch(stripEl, t('No color'), '', current === null);
		noneEl.addClass('is-none');
		noneEl.setAttr('data-slot', 'none');
		noneEl.addEventListener('click', () => pick(null));
		renderPaletteSwatches(stripEl, current, pick);
		const customRowEl = stripEl.createDiv({ cls: 'bases-plus-kb-swatch-custom' });
		customRowEl.createSpan({ cls: 'bases-plus-kb-swatch-custom-label', text: t('Custom color') });
		renderCustomSwatch(customRowEl, current, pick);
	}

	private toggleSwatches(column: ColumnEl): void {
		if (column.groupId === null) return;

		this.swatchingColumn = this.swatchingColumn === column.groupId ? null : column.groupId;
		this.onDataUpdated();
	}

	private paintColumn(column: ColumnEl, groupId: string | null): void {
		const color = groupId === null ? null : this.readColumnColors().get(groupId) ?? null;

		column.el.toggleClass('is-colored', color !== null);
		column.el.setCssProps({ '--bases-plus-kb-col-color': barColorCss(color) });

		const open = groupId !== null && this.swatchingColumn === groupId;
		column.el.toggleClass('is-swatching', open);
		if (open) {
			if (column.swatchesFor !== groupId) this.buildSwatches(column, color);
			column.swatchesFor = groupId;
			column.swatchesEl.show();
		} else {
			column.swatchesFor = null;
			column.swatchesEl.hide();
		}
	}

	private setColumnColor(groupId: string | null, color: BarColor | null): void {
		if (groupId === null) return;

		const colors = this.readColumnColors();
		if (color === null) colors.delete(groupId);
		else colors.set(groupId, color);

		const record: Record<string, number | string> = {};
		colors.forEach((color, id) => {
			record[id] = color;
		});

		this.swatchingColumn = null;
		this.config.set(COLUMN_COLORS_KEY, Object.keys(record).length > 0 ? record : null);
		this.onDataUpdated();
	}

	private readColumnColors(): Map<string, number | string> {
		const stored: unknown = this.config.get(COLUMN_COLORS_KEY);
		const out = new Map<string, number | string>();
		if (!stored || typeof stored !== 'object') return out;

		const record = stored as Record<string, unknown>;
		for (const id of Object.keys(record)) {
			const color = readBarColor(record[id]);
			if (color !== null) out.set(id, color);
		}

		return out;
	}

	private onResizeStart(column: ColumnEl, evt: PointerEvent): void {
		if (evt.button !== 0) return;

		evt.preventDefault();
		evt.stopPropagation();

		const box = boxOf(column.el);
		const startWidth = box && box.right > box.left ? Math.round(box.right - box.left) : this.readColumnWidth() ?? MIN_COLUMN_WIDTH;

		this.resize = { pointerId: evt.pointerId, handleEl: column.resizerEl, startX: evt.clientX, startWidth, width: startWidth };
		column.resizerEl.addClass('is-active');
		setCapture(this.rootEl, evt.pointerId);
	}

	private moveResize(evt: PointerEvent): void {
		const resize = this.resize;
		if (!resize || resize.pointerId !== evt.pointerId) return;

		evt.preventDefault();
		resize.width = clampColumnWidth(resize.startWidth + evt.clientX - resize.startX);
		this.applyColumnWidth(resize.width);
	}

	private endResize(evt: PointerEvent): void {
		const resize = this.resize;
		if (!resize || resize.pointerId !== evt.pointerId) return;

		this.finishResize();
		if (resize.width !== resize.startWidth) this.config.set(COLUMN_WIDTH_KEY, resize.width);
	}

	private cancelResize(): void {
		if (!this.resize) return;

		this.finishResize();
		this.applyColumnWidth(this.readColumnWidth());
	}

	private finishResize(): void {
		const resize = this.resize;
		if (!resize) return;

		this.resize = null;
		resize.handleEl.removeClass('is-active');
		releaseCapture(this.rootEl, resize.pointerId);
	}

	private resetColumnWidth(): void {
		this.applyColumnWidth(null);
		if (this.config.get(COLUMN_WIDTH_KEY) === undefined || this.config.get(COLUMN_WIDTH_KEY) === null) return;

		this.config.set(COLUMN_WIDTH_KEY, null);
	}

	private applyColumnWidth(width: number | null): void {
		this.rootEl.setCssProps({ '--bases-plus-kb-col-width': width === null ? '' : `${width}px` });
	}

	private readColumnWidth(): number | null {
		const stored = Number(this.config.get(COLUMN_WIDTH_KEY));

		return Number.isFinite(stored) && stored > 0 ? clampColumnWidth(stored) : null;
	}

	private onCardClick(card: CardEl, evt: MouseEvent): void {
		if (Date.now() - this.dragEndedAt < CLICK_AFTER_DRAG_MS) return;

		const file = card.entry?.file;
		if (!file) return;

		evt.preventDefault();
		void openTarget(this.app, file, this.getOpenMode());
	}

	private onCardMenu(card: CardEl, evt: MouseEvent): void {
		const file = card.entry?.file;
		if (!file) return;

		evt.preventDefault();
		const menu = new Menu();
		addOpenItem(menu, this.app, file, this.getOpenMode());
		menu.showAtMouseEvent(evt);
	}

	private async toggleCheck(card: CardEl): Promise<void> {
		const property = this.readProperty(CHECKBOX_KEY);
		const file = card.entry?.file;
		if (!property || !card.entry || !file || !isCheckboxForm(this.app, card.entry, property)) return;

		await toggleCheckbox(this.app, file, property, readEditableValue(card.entry, property) === 'true');
		this.onDataUpdated();
	}

	private pickPillValue(card: CardEl, key: string, evt: MouseEvent): void {
		const property = this.readProperty(key);
		if (!card.entry || !isEditableProperty(property)) return;

		evt.preventDefault();
		evt.stopPropagation();
		this.openValueMenu(card.entry, property, key === LIST_KEY ? card.pillEl : card.leadPillEl, true);
	}

	private async addItem(groupId: string | null): Promise<void> {
		const plan = planGroupSeed(this.config, this.getGroupProperty(), groupId, this.homeOf(groupId));
		if (!plan.canPlace) return;

		if (plan.folder !== null) this.folderMove.arm(plan.folder);

		try {
			await this.createFileForView(undefined, (frontmatter: Record<string, unknown>) =>
				seedGroupValue(this.app, frontmatter, plan, groupId, groupId === null ? null : this.groupKeys.get(groupId) ?? null)
			);
		} catch (error) {
			console.error('Bases Plus: creating the card failed.', error);
			this.folderMove.disarm();
		}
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

	private goColumnPage(column: ColumnEl, page: number): void {
		if (column.groupId === null) return;

		this.columnPages.set(column.groupId, page);
		this.onDataUpdated();
	}

	private cardContext(): CardContext {
		return {
			lead: this.readProperty(CHECKBOX_KEY),
			checkboxWhenMissing: this.config.get(CHECKBOX_MISSING_KEY) === true,
			list: this.readProperty(LIST_KEY),
			namesShown: this.config.get(PROPERTY_DISPLAY_KEY) !== 'values',
			showEmpty: this.config.get(SHOW_EMPTY_KEY) === true,
			canMove: this.canMoveCards(),
		};
	}

	private cardProperties(): BasesPropertyId[] {
		return (this.data?.properties ?? []).filter((property) => property !== 'file.name');
	}

	private sourceGroups(): SourceGroup[] {
		const grouped = this.data?.groupedData ?? [];
		if (!grouped.some((group) => group.key != null)) return [];

		return grouped.map((group) => ({
			key: group.key ?? null,
			hasKey: hasGroupKey(group),
			entries: group.entries,
		}));
	}

	private getCardLimit(): RowLimitMode {
		const stored = this.config.get(CARD_LIMIT_KEY);

		return stored === 'all' || stored === 'group-top' || stored === 'group-pages' ? stored : DEFAULT_CARD_LIMIT;
	}

	private getCardsPerColumn(): number {
		return resolvePageSize(this.config.get(CARDS_PER_COLUMN_KEY), DEFAULT_CARDS_PER_COLUMN);
	}

	private getOpenMode(): OpenMode {
		return resolveOpenMode(this.config.get(OPEN_MODE_KEY));
	}

	private getCardHeight(): CardHeight {
		const stored = this.config.get(CARD_HEIGHT_KEY);

		return stored === 'compact' || stored === 'medium' || stored === 'large' ? stored : DEFAULT_CARD_HEIGHT;
	}

	private getTitleLines(): TitleLines {
		const stored = this.config.get(TITLE_LINES_KEY);

		return stored === 'one' || stored === 'two' || stored === 'all' ? stored : DEFAULT_TITLE_LINES;
	}

	private readProperty(key: string): BasesPropertyId | null {
		return readConfigProperty(this.config, key);
	}

	private getGroupProperty(): BasesPropertyId | null {
		const property = this.readGroupBy()?.property;

		return typeof property === 'string' ? (property as BasesPropertyId) : null;
	}

	private getGroupDirection(): string | null {
		const direction = this.readGroupBy()?.direction;

		return typeof direction === 'string' ? direction : null;
	}

	private readGroupBy(): { property?: unknown; direction?: unknown } | undefined {
		return (this.config as unknown as { groupBy?: { property?: unknown; direction?: unknown } })?.groupBy;
	}

	private hasSort(): boolean {
		try {
			const config = this.config as unknown as { getSort?: () => unknown[] };

			return typeof config.getSort === 'function' ? (config.getSort() ?? []).length > 0 : false;
		} catch {
			return false;
		}
	}

	private emptyGroupLabel(id: string | null): string {
		if (id === null) return '';

		return appLanguage() === 'ko' ? '없음' : 'None';
	}
}

function emptyColumn(id: string, key: Value | null, hasKey: boolean): PlanGroup {
	return { id, key, hasKey, entries: [], total: 0, collapsed: false, truncated: false, pager: null };
}

interface CardContext {
	lead: BasesPropertyId | null;
	checkboxWhenMissing: boolean;
	list: BasesPropertyId | null;
	namesShown: boolean;
	showEmpty: boolean;
	canMove: boolean;
}

function hasGroupKey(group: { hasKey?: unknown; key?: unknown }): boolean {
	if (typeof group.hasKey === 'function') return (group.hasKey as () => boolean)();
	if (typeof group.hasKey === 'boolean') return group.hasKey;

	return group.key != null;
}

interface Box {
	top: number;
	bottom: number;
	left: number;
	right: number;
}

function boxOf(el: HTMLElement): Box | null {
	const measurable = el as { getBoundingClientRect?: () => Box };

	return typeof measurable.getBoundingClientRect === 'function' ? measurable.getBoundingClientRect() : null;
}

function clampColumnWidth(width: number): number {
	return Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(width)));
}

function setCapture(el: HTMLElement, pointerId: number): void {
	const target = el as { setPointerCapture?(id: number): void };
	if (typeof target.setPointerCapture === 'function') target.setPointerCapture(pointerId);
}

function releaseCapture(el: HTMLElement, pointerId: number): void {
	const target = el as { releasePointerCapture?(id: number): void };
	if (typeof target.releasePointerCapture === 'function') target.releasePointerCapture(pointerId);
}

function fillPill(el: HTMLElement, text: string): void {
	el.show();
	el.setText(text === '' ? '—' : text);
}

export function kanbanViewOptions(app: App, config?: BasesViewConfig): BasesAllOptions[] {
	return [
		{
			type: 'dropdown',
			key: OPEN_MODE_KEY,
			displayName: t('Open items with'),
			default: DEFAULT_OPEN_MODE,
			options: openModeChoices(),
		},
		...groupSeedOptions(config),
		optionGroup(OPTION_GROUPS.display, [
			{
				type: 'dropdown',
				key: CARD_LIMIT_KEY,
				displayName: t('Card limit'),
				default: DEFAULT_CARD_LIMIT,
				options: translateChoices(CARD_LIMIT_CHOICES),
			},
			{
				type: 'text',
				key: CARDS_PER_COLUMN_KEY,
				displayName: t('Cards per column'),
				placeholder: String(DEFAULT_CARDS_PER_COLUMN),
				shouldHide: () => config?.get(CARD_LIMIT_KEY) === 'all',
			},
		]),
		optionGroup(OPTION_GROUPS.items, [
			{
				type: 'dropdown',
				key: TITLE_LINES_KEY,
				displayName: t('Title lines'),
				default: DEFAULT_TITLE_LINES,
				options: translateChoices(TITLE_LINES_CHOICES),
			},
			{
				type: 'dropdown',
				key: CARD_HEIGHT_KEY,
				displayName: t('Card height'),
				default: DEFAULT_CARD_HEIGHT,
				options: translateChoices(CARD_HEIGHT_CHOICES),
			},
			{
				type: 'dropdown',
				key: PROPERTY_DISPLAY_KEY,
				displayName: t('Properties in item'),
				default: 'names',
				options: translateChoices({ names: 'Name and value', values: 'Values only' }),
			},
			{ type: 'toggle', key: SHOW_EMPTY_KEY, displayName: t('Show empty properties'), default: false },
		]),
		optionGroup(OPTION_GROUPS.editing, [
			{ type: 'property', key: CHECKBOX_KEY, displayName: t('Before title'), filter: isEditableProperty },
			{
				type: 'toggle',
				key: CHECKBOX_MISSING_KEY,
				displayName: t('Checkbox on notes without it'),
				default: false,
				shouldHide: () => !isCheckboxProperty(app, readConfigProperty(config, CHECKBOX_KEY)),
			},
			{ type: 'property', key: LIST_KEY, displayName: t('Editable property'), filter: isEditableProperty },
		]),
	];
}

export function createPlusKanbanRegistration(app: App): BasesViewRegistration {
	return {
		name: t('Plus kanban'),
		icon: 'columns-3',
		factory: (controller, containerEl) => new PlusKanbanView(controller, containerEl),
		options: (config: BasesViewConfig) => kanbanViewOptions(app, config),
	};
}

export function registerPlusKanbanView(plugin: Plugin): boolean {
	return plugin.registerBasesView(PLUS_KANBAN_VIEW_TYPE, createPlusKanbanRegistration(plugin.app));
}

export { CARD_HEIGHT_KEY, CARD_LIMIT_KEY, CARDS_PER_COLUMN_KEY, COLUMN_COLORS_KEY, COLUMN_WIDTH_KEY, TITLE_LINES_KEY };
