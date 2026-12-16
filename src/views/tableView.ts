import { BasesView, Menu, Notice, parsePropertyId, setIcon } from 'obsidian';
import type {
	BasesAllOptions,
	BasesOptions,
	BasesEntry,
	BasesPropertyId,
	BasesSortConfig,
	BasesViewConfig,
	BasesViewRegistration,
	Plugin,
	BasesEntryGroup,
	QueryController,
	TFile,
} from 'obsidian';
import { renderValue, valueTypeOf } from '../shared/renderValue';
import { placeAfter } from '../shared/placeChild';
import {
	DEFAULT_OPEN_MODE,
	addOpenItem,
	openModeChoices,
	openTarget,
	resolveOpenMode,
} from '../shared/openTarget';
import type { OpenMode } from '../shared/openTarget';
import { MIN_COLUMN_WIDTH, readColumnWidths, saveColumnWidths } from './columnWidths';
import {
	beginCellEdit,
	dateCellKind,
	focusDateInput,
	isChipProperty,
	isEditableProperty,
	isEditableValueType,
	isListProperty,
	propertyTypeIcon,
	readChipItems,
	readEditableValue,
	registeredPropertyType,
	renderChipCell,
	renderDateCell,
	isTypingProperty,
	resolveEditableKind,
	toggleCheckbox,
} from './cellEditor';
import {
	COLLAPSED_GROUPS_KEY,
	GROUP_ORDER_ENABLED_KEY,
	GROUP_ORDER_KEY,
	GROUP_SIZE_KEY,
	MANUAL_ORDER_ENABLED_KEY,
	MANUAL_ORDER_KEY,
	PAGE_SIZE_KEY,
	ROW_LIMIT_CHOICES,
	ROW_LIMIT_KEY,
	buildRowPlan,
	groupIdOf,
	groupMemberLists,
	readStringList,
	resolvePageSize,
	resolveRowLimit,
} from './rowPlan';
import type { PagerState, PlanGroup, RowPlan, SourceGroup } from './rowPlan';
import { createPager } from './pager';
import type { PagerHandle } from './pager';
import { createErrorEl, createNoticeEl, showViewError, syncGroupAddEl, syncNoticeEl } from './viewShell';
import { OrderDrag } from './orderDrag';
import type { OrderSlot } from './orderDrag';
import type { ChipOrderSession } from './cellEditor';
import { collectValues, openValueOrderModal, readValueOrder, saveValueOrder } from './valueOrder';
import { VaultValueIndex, mergeValueCandidates } from './vaultValues';
import {
	NewItemFolderMove,
	applyGroupPlacement,
	canMoveToGroup,
	ensureFolder,
	groupSeedOptions,
	homesOf,
	placementNotice,
	planGroupSeed,
	seedGroupValue,
} from '../shared/groupSeed';
import { appLanguage, t, translateChoices } from '../shared/i18n';
import { OPTION_GROUPS, optionGroup } from '../shared/viewConfig';

export const PLUS_TABLE_VIEW_TYPE = 'bases-plus-table';

const OPEN_MODE_KEY = 'openMode';

const FILE_NAME_PROPERTY: BasesPropertyId = 'file.name';
const FILE_LINK_PROPERTY: BasesPropertyId = 'file.file';

const LINK_SELECTOR = '.internal-link, a';
const HANDLE_SELECTOR = '.bases-plus-order-handle';
const RESIZER_SELECTOR = '.bases-plus-th-resizer';

export interface PlusCell {
	el: HTMLElement;
	valueEl: HTMLElement;
	property: BasesPropertyId | null;
	valueType: string | null;
	liveEl: HTMLElement | null;
	stopEdit: (() => void) | null;
	editKey: string | null;
}

export interface PlusRow {
	el: HTMLElement;
	cellsEl: HTMLElement;
	cells: PlusCell[];
	entry: BasesEntry | null;
	handleEl: HTMLElement;
	groupId: string | null;
}

interface PlusHeaderCell {
	el: HTMLElement;
	labelEl: HTMLElement;
	iconEl: HTMLElement;
	nameEl: HTMLElement;
	resizerEl: HTMLElement;
}

export interface PlusGroupHeading {
	el: HTMLElement;
	toggleEl: HTMLElement;
	propertyEl: HTMLElement;
	valueEl: HTMLElement;
	countEl: HTMLElement;
	handleEl: HTMLElement;
	groupId: string | null;
	addEl: HTMLElement;
	endEl: HTMLElement;
}

interface PlusGroupFooter {
	el: HTMLElement;
	moreEl: HTMLElement;
	pager: PagerHandle;
	groupId: string | null;
}

interface ColumnResize {
	property: BasesPropertyId;
	index: number;
	pointerId: number;
	startX: number;
	startWidth: number;
	direction: 1 | -1;
	frozen: BasesPropertyId[];
	moved: boolean;
}

export class PlusTableView extends BasesView {
	type = PLUS_TABLE_VIEW_TYPE;

	protected readonly containerEl: HTMLElement;
	protected readonly rootEl: HTMLElement;
	private readonly noticeEl: HTMLElement;
	protected readonly tableEl: HTMLElement;
	protected readonly headEl: HTMLElement;
	protected headCellsEl: HTMLElement;
	protected readonly rowsEl: HTMLElement;
	private readonly dropIndicatorEl: HTMLElement;
	protected readonly footerEl: HTMLElement;
	protected readonly collapseAllEl: HTMLElement;
	private collapseAllState: 'collapse' | 'expand' | null = null;
	private readonly footerPager: PagerHandle;
	protected readonly errorEl: HTMLElement;
	private readonly headerCells: PlusHeaderCell[] = [];
	protected readonly rows: PlusRow[] = [];
	protected readonly headings: PlusGroupHeading[] = [];
	private readonly groupFooters: PlusGroupFooter[] = [];
	private editing: PlusCell | null = null;
	private placedLast: HTMLElement | null = null;
	private placedLastRow: HTMLElement | null = null;
	private rendering = false;
	private widths: Map<BasesPropertyId, number>;
	private resize: ColumnResize | null = null;
	private page = 1;
	private readonly groupPages = new Map<string, number>();
	private readonly expandedGroups = new Set<string>();
	private plan: RowPlan | null = null;
	private groupHomes = new Map<string, string>();
	private readonly rowDrag: OrderDrag;
	private readonly groupDrag: OrderDrag;
	private readonly chipDrag: OrderDrag;
	private chipOrder: ChipOrderSession | null = null;
	private readonly columnDrag: OrderDrag;
	private readonly headerIndicatorEl: HTMLElement;
	private groupMove: { path: string; from: string | null; target: PlusGroupHeading } | null = null;
	private nameDrag: { path: string; from: string | null } | null = null;
	private readonly folderMove = new NewItemFolderMove(
		this.app,
		() => this.rootEl.ownerDocument?.defaultView
	);
	private footerMounted = false;
	private readonly lastAutoWidths = new Map<BasesPropertyId, number>();
	private remeasureOnShow = false;
	private vaultValues: VaultValueIndex | null = null;

	constructor(
		controller: QueryController,
		containerEl: HTMLElement,
		private readonly host: PlusTableHost
	) {
		super(controller);

		this.register(
			host.onSettingsChanged(() => {
				if (this.data) this.onDataUpdated();
			})
		);

		this.containerEl = containerEl;
		this.rootEl = containerEl.createDiv({ cls: 'bases-plus-view' });
		this.noticeEl = createNoticeEl(this.rootEl);
		this.tableEl = this.rootEl.createDiv({ cls: 'bases-plus-table' });
		this.headEl = this.tableEl.createDiv({ cls: 'bases-plus-thead' });
		this.headCellsEl = this.headEl;
		this.rowsEl = this.tableEl.createDiv({ cls: 'bases-plus-rows' });
		this.dropIndicatorEl = this.rowsEl.createDiv({ cls: 'bases-plus-drop-indicator' });
		this.collapseAllEl = this.headEl.createEl('button', {
			cls: 'bases-plus-pager-button bases-plus-head-collapse',
			attr: { type: 'button' },
		});
		this.collapseAllEl.hide();
		this.registerDomEvent(this.collapseAllEl, 'click', () => this.toggleAllGroups());
		this.footerEl = this.rootEl.createDiv({ cls: 'bases-plus-footer' });
		this.footerPager = createPager(
			this.footerEl,
			{
				register: (el, type, handler) => this.registerDomEvent(el, type, handler),
				onGo: (page) => {
					this.page = page;
					this.onDataUpdated();
				},
			},
			'bases-plus-footer-bar'
		);
		this.footerEl.detach();
		this.errorEl = createErrorEl(this.rootEl);

		this.rowDrag = new OrderDrag({
			containerEl: this.rowsEl,
			indicatorEl: this.dropIndicatorEl,
			captureEl: this.rootEl,
			slots: (path) => this.rowSlots(path),
			commit: (paths) => this.commitRowOrder(paths),
			allowSingle: () => this.groupSlots().length > 1,
		});
		this.groupDrag = new OrderDrag({
			containerEl: this.rowsEl,
			indicatorEl: this.dropIndicatorEl,
			captureEl: this.rootEl,
			slots: () => this.groupSlots(),
			commit: (ids) => this.commitGroupOrder(ids),
		});

		this.headerIndicatorEl = this.headCellsEl.createDiv({ cls: 'bases-plus-column-drop' });

		const chipContainerEl = (): HTMLElement => this.chipOrder?.containerEl ?? this.rowsEl;
		const chipIndicatorEl = (): HTMLElement => this.chipOrder?.indicatorEl ?? this.dropIndicatorEl;
		this.columnDrag = new OrderDrag({
			containerEl: this.headCellsEl,
			indicatorEl: this.headerIndicatorEl,
			captureEl: this.rootEl,
			axis: 'x',
			slots: () => this.columnSlots(),
			commit: (ids) => this.commitColumnOrder(ids),
		});
		this.chipDrag = new OrderDrag({
			get containerEl() {
				return chipContainerEl();
			},
			get indicatorEl() {
				return chipIndicatorEl();
			},
			captureEl: this.rootEl,
			axis: 'x',
			slots: () => (this.chipOrder?.pillEls ?? []).map((el, index) => ({ el, id: String(index) })),
			commit: (order) => this.chipOrder?.commit(order.map((at) => Number(at))),
		});

		this.registerDomEvent(this.rootEl, 'pointermove', (evt) => this.onOrderMove(evt));
		this.registerDomEvent(this.rootEl, 'pointerup', (evt) => this.onOrderEnd(evt));
		this.registerDomEvent(this.rootEl, 'pointercancel', () => this.cancelOrderDrags());
		this.registerDomEvent(this.rootEl, 'lostpointercapture', () => this.cancelOrderDrags());

		this.registerDomEvent(this.rootEl, 'dragstart', (evt) => this.onNameDragStart(evt));
		this.registerDomEvent(this.rootEl, 'dragenter', (evt) => this.onNameDragOver(evt));
		this.registerDomEvent(this.rootEl, 'dragover', (evt) => this.onNameDragOver(evt));
		this.registerDomEvent(this.rootEl, 'dragleave', (evt) => this.onNameDragLeave(evt));
		this.registerDomEvent(this.rootEl, 'drop', (evt) => this.onNameDrop(evt));

		this.watchShow();

		this.widths = new Map();
	}

	private onOrderMove(evt: PointerEvent): void {
		this.trackGroupMove(evt);
		this.rowDrag.move(evt);
		if (this.rowDrag.active) this.dropIndicatorEl.toggleClass('is-active', this.groupMove === null);
		this.groupDrag.move(evt);
		this.chipDrag.move(evt);
		this.columnDrag.move(evt);
	}

	private onOrderEnd(evt: PointerEvent): void {
		const move = this.takeGroupMove();
		if (move) {
			this.rowDrag.cancel();
			void this.moveRowToGroup(move.path, move.target);
			this.groupDrag.end(evt);
			this.chipDrag.end(evt);
			this.columnDrag.end(evt);
			this.releaseChipOrder();
			return;
		}

		this.rowDrag.end(evt);
		this.groupDrag.end(evt);
		this.chipDrag.end(evt);
		this.columnDrag.end(evt);
		this.releaseChipOrder();
	}

	private cancelOrderDrags(): void {
		this.takeGroupMove();
		this.rowDrag.cancel();
		this.groupDrag.cancel();
		this.chipDrag.cancel();
		this.columnDrag.cancel();
		this.releaseChipOrder();
	}

	private releaseChipOrder(): void {
		if (!this.chipOrder || this.chipDrag.active) return;

		const session = this.chipOrder;
		this.chipOrder = null;
		session.done();
	}

	private trackGroupMove(evt: PointerEvent): void {
		if (!this.rowDrag.active) return;

		const row = this.rows.find((item) => item.el.hasClass('is-being-dragged') && item.entry);
		const path = row?.entry?.file?.path ?? null;
		if (!row || path === null) return;

		this.aimGroupMove(path, row.groupId, evt.clientY);
	}

	private aimGroupMove(path: string, from: string | null, clientY: number): PlusGroupHeading | null {
		const target = this.headingAt(clientY);
		const next = target && target.groupId !== from && this.canDropInto(target) ? target : null;

		if (this.groupMove?.target !== next) {
			this.groupMove?.target.el.removeClass('is-drop-target');
			this.groupMove = next ? { path, from, target: next } : null;
			next?.el.addClass('is-drop-target');
		}

		return next;
	}

	private onNameDragStart(evt: DragEvent): void {
		this.endNameDrag();

		const row = this.ownLinkRowOf(evt.target);
		const path = row?.entry?.file?.path ?? null;
		if (!row || path === null || this.groupSlots().length < 2) return;

		this.nameDrag = { path, from: row.groupId };
		evt.target?.addEventListener('dragend', () => this.endNameDrag(), { once: true });
	}

	private onNameDragOver(evt: DragEvent): void {
		const drag = this.nameDrag;
		if (!drag) return;

		const target = this.aimGroupMove(drag.path, drag.from, evt.clientY);
		evt.preventDefault();
		if (evt.dataTransfer) evt.dataTransfer.dropEffect = target ? 'move' : 'none';
	}

	private onNameDragLeave(evt: DragEvent): void {
		if (!this.nameDrag || isWithin(evt.relatedTarget, this.rootEl)) return;

		this.takeGroupMove();
	}

	private onNameDrop(evt: DragEvent): void {
		const drag = this.nameDrag;
		if (!drag) return;

		this.aimGroupMove(drag.path, drag.from, evt.clientY);
		const move = this.takeGroupMove();
		this.nameDrag = null;
		evt.preventDefault();
		evt.stopPropagation();

		if (move) void this.moveRowToGroup(move.path, move.target);
	}

	private endNameDrag(): void {
		this.nameDrag = null;
		this.takeGroupMove();
	}

	private ownLinkRowOf(target: EventTarget | null): PlusRow | null {
		for (let el = target as HTMLElement | null; el && el !== this.rootEl; el = el.parentElement) {
			for (const row of this.rows) {
				const cell = row.cells.find((item) => item.el === el);
				if (!cell) continue;

				const own = cell.property === FILE_NAME_PROPERTY || cell.property === FILE_LINK_PROPERTY;

				return own && row.entry ? row : null;
			}
		}

		return null;
	}

	private takeGroupMove(): { path: string; from: string | null; target: PlusGroupHeading } | null {
		const move = this.groupMove;
		if (!move) return null;

		move.target.el.removeClass('is-drop-target');
		this.groupMove = null;

		return move;
	}

	private headingAt(clientY: number): PlusGroupHeading | null {
		for (const heading of this.headings) {
			if (heading.groupId === null) continue;

			const top = boxOf(heading.el)?.top;
			const bottom = boxOf(heading.endEl)?.bottom;
			if (typeof top !== 'number' || typeof bottom !== 'number') continue;

			if (clientY >= top && clientY <= bottom) return heading;
		}

		return null;
	}

	private canDropInto(heading: PlusGroupHeading): boolean {
		const property = this.getGroupProperty();

		return canMoveToGroup(planGroupSeed(this.config, property, heading.groupId, this.homeOf(heading.groupId)), heading.groupId);
	}

	private async moveRowToGroup(path: string, heading: PlusGroupHeading): Promise<void> {
		const entry = (this.data?.data ?? []).find((item) => item.file?.path === path);
		const groupId = heading.groupId;
		if (!entry || groupId === null) return;

		const plan = planGroupSeed(this.config, this.getGroupProperty(), groupId, this.homeOf(groupId));
		if (!canMoveToGroup(plan, groupId)) return;

		try {
			const placed = await applyGroupPlacement(this.app, entry.file, plan, groupId, this.groupKeyOf(groupId));
			const notice = placementNotice(placed, groupId || noValueLabel());
			if (notice !== null) new Notice(notice);
		} catch (error) {
			console.error('Bases Plus: moving the item into that group failed.', error);
		}

		this.onDataUpdated();
	}

	private groupKeyOf(groupId: string | null): unknown {
		if (groupId === null) return null;

		return this.plan?.groups.find((group) => group.id === groupId)?.key ?? null;
	}

	private homeOf(groupId: string | null): string | null {
		return groupId === null ? null : this.groupHomes.get(groupId) ?? null;
	}

	protected syncGroupAdd(): void {
		const property = this.getGroupProperty();

		for (const heading of this.headings) {
			const plan = planGroupSeed(this.config, property, heading.groupId, this.homeOf(heading.groupId));
			this.setGroupAddEnabled(heading.addEl, plan.canPlace);
		}
	}

	private setGroupAddEnabled(addEl: HTMLElement, enabled: boolean): void {
		syncGroupAddEl(addEl, enabled ? null : t('Set a group target property to add items to this group.'));
	}

	protected async addItem(groupId: string | null): Promise<void> {
		const plan = planGroupSeed(this.config, this.getGroupProperty(), groupId, this.homeOf(groupId));
		if (!plan.canPlace) return;

		if (plan.folder !== null) this.folderMove.arm(plan.folder);

		try {
			await this.createFileForView(undefined, (frontmatter: Record<string, unknown>) =>
				seedGroupValue(this.app, frontmatter, plan, groupId, this.groupKeyOf(groupId))
			);
		} catch (error) {
			console.error('Bases Plus: creating the item failed.', error);
			this.folderMove.disarm();
		}
	}

	private openAddMenu(evt: MouseEvent, heading: PlusGroupHeading): void {
		const plan = planGroupSeed(this.config, this.getGroupProperty(), heading.groupId, this.homeOf(heading.groupId));
		if (!plan.canPlace) return;

		const menu = new Menu();
		menu.addItem((item) =>
			item
				.setSection('action')
				.setTitle(t('New note'))
				.setIcon('lucide-file-text')
				.onClick(() => void this.addItem(heading.groupId))
		);
		menu.addItem((item) =>
			item
				.setSection('action')
				.setTitle(t('New canvas'))
				.setIcon('lucide-layout-dashboard')
				.onClick(() => void this.addCanvasItem(heading.groupId))
		);
		menu.showAtMouseEvent(evt);
	}

	private async addCanvasItem(groupId: string | null): Promise<void> {
		const plan = planGroupSeed(this.config, this.getGroupProperty(), groupId, this.homeOf(groupId));
		if (!plan.canPlace) return;

		try {
			const folder = plan.folder ?? this.newFileFolder();
			await ensureFolder(this.app, folder);

			const file = await this.app.vault.create(await this.freeCanvasPath(folder), '');
			await this.app.workspace.getLeaf('tab').openFile(file, { active: true, eState: { rename: 'all' } });

			if (plan.folder === null && groupId !== null && groupId !== '' && (plan.tags || plan.property !== null)) {
				const where = folder === '' ? t('the vault folder') : folder;

				new Notice(
					t('Created {{name}} in {{folder}}. Canvas files cannot carry properties, so it is not in this group.', {
						name: file.name,
						folder: where,
					})
				);
			}
		} catch (error) {
			console.error('Bases Plus: creating the canvas failed.', error);
		}
	}

	private newFileFolder(): string {
		try {
			const parent = this.app.fileManager.getNewFileParent(
				this.app.workspace.getActiveFile()?.path ?? '',
				'Untitled.canvas'
			);

			return !parent || parent.isRoot() ? '' : parent.path;
		} catch (error) {
			console.error('Bases Plus: could not read the new file location.', error);
			return '';
		}
	}

	private async freeCanvasPath(folder: string): Promise<string> {
		const at = (name: string): string => (folder === '' ? `${name}.canvas` : `${folder}/${name}.canvas`);

		if (!this.app.vault.getAbstractFileByPath(at('Untitled'))) return at('Untitled');

		for (let i = 1; i < 1000; i++) {
			if (!this.app.vault.getAbstractFileByPath(at(`Untitled ${i}`))) return at(`Untitled ${i}`);
		}

		return at(`Untitled ${Date.now()}`);
	}

	private beginChipOrder(evt: PointerEvent, session: ChipOrderSession): void {
		if (this.chipDrag.active) return;

		this.chipOrder = session;
		this.chipDrag.start(String(session.from), session.pillEls[session.from], evt);
		if (!this.chipDrag.active) this.releaseChipOrder();
	}

	onunload(): void {
		this.rowDrag.cancel();
		this.groupDrag.cancel();
		this.chipDrag.cancel();
		this.columnDrag.cancel();
		this.endNameDrag();
		this.folderMove.disarm();
		this.rootEl.remove();
		this.rows.length = 0;
		this.headerCells.length = 0;
		this.resize = null;
	}

	onDataUpdated(): void {
		this.containerEl.removeClass('is-loading');

		try {
			this.render();
			this.errorEl.hide();
		} catch (error) {
			console.error('Bases Plus: rendering the table failed.', error);
			this.showError();
		}
	}

	private render(): void {
		this.rendering = true;
		try {
			this.renderOnce();
		} finally {
			this.rendering = false;
		}
	}

	protected isRendering(): boolean {
		return this.rendering;
	}

	private renderOnce(): void {
		const properties = this.getColumns();

		if (!this.resize) this.widths = readColumnWidths(this.config);

		const plan = this.buildPlan();
		this.plan = plan;
		this.groupHomes = homesOf(groupMemberLists(this.sourceGroups(), plan.order));
		this.page = plan.page;

		this.rootEl.toggleClass('is-ordering', plan.ordering || plan.groupOrdering);
		this.rootEl.toggleClass('is-row-ordering', plan.ordering);
		this.rootEl.toggleClass('is-group-ordering', plan.groupOrdering);
		this.syncNotice(plan.notice);
		this.syncHeader(properties);
		this.syncCollapseAll();
		this.syncGroups(plan, properties);
		this.rowDrag.refresh();
		this.groupDrag.refresh();
		this.columnDrag.refresh();
		this.syncGroupAdd();
		if (!this.resize) this.applyAutoWidths(properties);
		this.syncFooter(plan.pager);
		this.afterRender(plan, properties);
	}

	protected afterRender(_plan: RowPlan, _properties: BasesPropertyId[]): void {}

	protected afterRowAppended(_row: PlusRow): void {}

	protected buildPlan(): RowPlan {
		const entries = this.data?.data ?? [];
		const groups = this.sourceGroups();
		const limit = resolveRowLimit(this.config);
		const sort = this.readSort();
		const groupProperty = this.getGroupProperty();
		const sortProperty = sort.length > 0 ? sort[0].property : null;

		return buildRowPlan({
			entries,
			groups,
			limit,
			pageSize: resolvePageSize(this.config.get(PAGE_SIZE_KEY), this.host.getDefaultPageSize()),
			groupSize: resolvePageSize(this.config.get(GROUP_SIZE_KEY), this.host.getDefaultPageSize()),
			page: this.page,
			groupPages: this.groupPages,
			expandedGroups: this.expandedGroups,
			collapsedGroups: new Set(readStringList(this.config, COLLAPSED_GROUPS_KEY)),
			manualOrder: this.config.get(MANUAL_ORDER_ENABLED_KEY) === true,
			groupManualOrder: this.config.get(GROUP_ORDER_ENABLED_KEY) === true,
			sorted: sort.length > 0,
			rowOrder: readStringList(this.config, MANUAL_ORDER_KEY),
			groupOrder: readStringList(this.config, GROUP_ORDER_KEY),
			rowRank: this.valueRankFor(sortProperty),
			groupRank: this.groupRankFor(groupProperty),
			rankDescending: sort.length > 0 && sort[0].direction === 'DESC',
			groupDescending: this.getGroupDirection() === 'DESC',
		});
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

	private readSort(): BasesSortConfig[] {
		try {
			const config = this.config as unknown as { getSort?: () => BasesSortConfig[] };
			const sort = typeof config.getSort === 'function' ? config.getSort() : null;

			return Array.isArray(sort) ? sort : [];
		} catch (error) {
			console.error('Bases Plus: could not read the sort config.', error);
			return [];
		}
	}

	private valueRankFor(property: BasesPropertyId | null) {
		if (!isListProperty(this.app, property)) return null;

		const order = readValueOrder(this.config, property);
		if (order.length === 0) return null;

		const rank = new Map<string, number>();
		order.forEach((value, index) => {
			if (!rank.has(value)) rank.set(value, index);
		});

		return (entry: BasesEntry) => {
			const text = readEditableValue(entry, property);

			return { rank: rank.get(text) ?? null, text };
		};
	}

	private groupRankFor(property: BasesPropertyId | null) {
		if (!isListProperty(this.app, property)) return null;

		const order = readValueOrder(this.config, property);
		if (order.length === 0) return null;

		const rank = new Map<string, number>();
		order.forEach((value, index) => {
			if (!rank.has(value)) rank.set(value, index);
		});

		return (id: string) => rank.get(id) ?? null;
	}

	protected showError(): void {
		showViewError(this.errorEl);
	}

	protected getColumns(): BasesPropertyId[] {
		const properties = this.data?.properties ?? [];

		return properties.length > 0 ? properties : [FILE_NAME_PROPERTY];
	}

	protected getOpenMode(): OpenMode {
		return resolveOpenMode(this.config.get(OPEN_MODE_KEY));
	}

	private syncNotice(notice: string | null): void {
		syncNoticeEl(this.noticeEl, notice);
	}

	private syncHeader(properties: BasesPropertyId[]): void {
		while (this.headerCells.length < properties.length) {
			this.headerCells.push(this.createHeaderCell());
		}

		for (let i = 0; i < this.headerCells.length; i++) {
			const header = this.headerCells[i];
			const property = properties[i] ?? null;

			if (!property) {
				header.el.hide();
				continue;
			}

			header.el.show();
			header.el.setAttr('data-property', property);
			header.nameEl.setText(this.config.getDisplayName(property));
			setIcon(header.iconEl, propertyTypeIcon(this.app, property));
			applyWidth(header.el, this.widths.get(property));
		}
	}

	private syncGroups(plan: RowPlan, properties: BasesPropertyId[]): void {
		const propertyTypes = properties.map((property) => registeredPropertyType(this.app, property));
		let rowIndex = 0;
		let headingIndex = 0;
		let footerIndex = 0;

		this.placedLast = null;
		this.placedLastRow = null;

		for (const group of plan.groups) {
			let heading: PlusGroupHeading | null = null;

			if (group.id !== null) {
				heading = this.getHeading(headingIndex);
				heading.el.toggleClass('is-first-group', headingIndex === 0);
				headingIndex++;
				this.renderGroupHeading(heading, group);
				this.placeRowEl(heading.el);
				heading.endEl = heading.el;
			}

			for (const entry of group.entries) {
				const row = this.getRow(rowIndex++);

				row.entry = entry;
				row.groupId = group.id;
				if (group.collapsed) row.el.hide();
				else row.el.show();
				this.syncCells(row, entry, properties, propertyTypes);
				this.placeRowEl(row.el);
				this.afterRowAppended(row);
				if (heading && !group.collapsed) heading.endEl = this.placedLastRow ?? row.el;
			}

			if (group.truncated || group.pager) {
				const footer = this.getGroupFooter(footerIndex++);
				this.renderGroupFooter(footer, group);
				this.placeRowEl(footer.el);
				if (heading && !group.collapsed) heading.endEl = footer.el;
			}
		}

		for (let i = rowIndex; i < this.rows.length; i++) {
			this.rows[i].entry = null;
			this.rows[i].groupId = null;
			this.rows[i].el.hide();
		}

		for (let i = headingIndex; i < this.headings.length; i++) {
			this.headings[i].groupId = null;
			this.headings[i].el.hide();
		}

		for (let i = footerIndex; i < this.groupFooters.length; i++) {
			this.groupFooters[i].groupId = null;
			this.groupFooters[i].el.hide();
		}
	}

	protected placeRowEl(el: HTMLElement): void {
		const prev = this.placedLast ?? this.dropIndicatorEl;

		if (prev.nextSibling !== el && holdsFocus(el)) moveBetweenToEnd(this.rowsEl, prev, el);
		placeAfter(this.rowsEl, el, prev);
		this.placedLast = el;
		if (el.hasClass('bases-plus-row')) this.placedLastRow = el;
	}

	private getRow(index: number): PlusRow {
		while (this.rows.length <= index) this.rows.push(this.createRow());

		return this.rows[index];
	}

	private getHeading(index: number): PlusGroupHeading {
		while (this.headings.length <= index) this.headings.push(this.createHeading());

		this.headings[index].el.show();

		return this.headings[index];
	}

	private getGroupFooter(index: number): PlusGroupFooter {
		while (this.groupFooters.length <= index) this.groupFooters.push(this.createGroupFooter());

		this.groupFooters[index].el.show();

		return this.groupFooters[index];
	}

	private renderGroupHeading(heading: PlusGroupHeading, group: PlanGroup): void {
		const propertyName = this.getGroupPropertyName();

		heading.groupId = group.id;

		if (propertyName === null) {
			heading.propertyEl.hide();
		} else {
			heading.propertyEl.show();
			heading.propertyEl.setText(propertyName);
		}

		heading.valueEl.empty();

		if (!group.key || !group.hasKey) heading.valueEl.setText(noValueLabel());
		else group.key.renderTo(heading.valueEl, this.app.renderContext);

		heading.countEl.setText(String(group.total));
		heading.el.addClass('is-collapsible');
		heading.el.toggleClass('is-collapsed', group.collapsed);
		heading.el.setAttr('aria-expanded', group.collapsed ? 'false' : 'true');
	}

	private renderGroupFooter(footer: PlusGroupFooter, group: PlanGroup): void {
		footer.groupId = group.id;
		if (group.collapsed) footer.el.hide();

		if (group.truncated) {
			footer.el.removeClass('is-paged');
			footer.moreEl.show();
			footer.moreEl.setText(t('Show all ({{count}})', { count: group.total }));
			footer.pager.update(null);
			return;
		}

		footer.el.addClass('is-paged');
		footer.moreEl.hide();
		footer.pager.update(group.pager);
	}

	private getGroupPropertyName(): string | null {
		const property = this.getGroupProperty();

		return property === null ? null : this.config.getDisplayName(property);
	}

	protected getGroupProperty(): BasesPropertyId | null {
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

	protected syncCells(
		row: PlusRow,
		entry: BasesEntry,
		properties: BasesPropertyId[],
		propertyTypes: (string | null)[]
	): void {
		if (row.cells.length < properties.length) {
			while (row.cells.length < properties.length) row.cells.push(this.createCell(row));
			row.el.appendChild(row.handleEl);
		}

		for (let i = 0; i < row.cells.length; i++) {
			const cell = row.cells[i];
			const property = properties[i] ?? null;

			if (this.editing === cell) {
				if (cell.editKey === editKeyOf(entry, property)) continue;

				this.endEdit(cell);
			}

			cell.property = property;

			if (!property) {
				cell.el.hide();
				continue;
			}

			cell.el.show();
			cell.el.setAttr('data-property', property);
			cell.el.setAttr('data-property-type', propertyTypes[i]);
			cell.valueEl.empty();
			cell.valueType = this.renderCell(cell, entry, property);
			cell.el.setAttr('data-value-type', cell.valueType);
			cell.el.toggleClass('is-editable', isEditableProperty(property) && isEditableValueType(cell.valueType));
			cell.el.toggleClass('is-typing', isTypingProperty(this.app, property, cell.valueType));
			applyWidth(cell.el, this.widths.get(property));
		}
	}

	private suggestionsOf(property: BasesPropertyId): string[] {
		if (!this.vaultValues) this.vaultValues = new VaultValueIndex(this.app, (ref) => this.registerEvent(ref));
		if (registeredPropertyType(this.app, property) === 'tags') return this.vaultValues.tags();

		return mergeValueCandidates(
			collectValues(this.data?.data ?? [], property, [], (item) => readChipItems(this.app, item, property)),
			this.vaultValues.values(parsePropertyId(property).name)
		);
	}

	private renderCell(cell: PlusCell, entry: BasesEntry, property: BasesPropertyId): string | null {
		const source = property === FILE_NAME_PROPERTY ? FILE_LINK_PROPERTY : property;

		cell.liveEl = null;

		if (source === property) {
			const valueType = valueTypeOf(entry, property);

			if (isChipProperty(this.app, property, valueType)) {
				cell.liveEl = renderChipCell({
					app: this.app,
					file: entry.file,
					property,
					entry,
					el: cell.valueEl,
					current: readEditableValue(entry, property),
					onFocusChange: (focused) => this.setEditing(cell, focused, entry, property),
					beginOrder: (evt, session) => this.beginChipOrder(evt, session),
					suggestValues: () => this.suggestionsOf(property),
				});

				return 'list';
			}

			const current = readEditableValue(entry, property);
			const kind = dateCellKind(this.app, property, valueType, current);

			if (kind !== null) {
				cell.liveEl = renderDateCell({
					app: this.app,
					file: entry.file,
					property,
					kind,
					el: cell.valueEl,
					current,
					onFocusChange: (focused) => this.setEditing(cell, focused, entry, property),
				});

				if (cell.liveEl) return valueType;
				cell.valueEl.empty();
			}
		}

		const type = renderValue(this.app, entry, source, cell.valueEl);

		if (type === null && source === FILE_LINK_PROPERTY) cell.valueEl.setText(entry.file.basename);

		return type;
	}

	private setEditing(cell: PlusCell, focused: boolean, entry: BasesEntry, property: BasesPropertyId): void {
		if (focused) {
			this.editing = cell;
			this.markEditing(cell, entry, property, () => cell.liveEl?.blur());
			return;
		}

		if (this.editing !== cell) return;

		this.editing = null;
		cell.stopEdit = null;
		cell.editKey = null;
	}

	private markEditing(cell: PlusCell, entry: BasesEntry, property: BasesPropertyId, stop: () => void): void {
		cell.stopEdit = stop;
		cell.editKey = editKeyOf(entry, property);
	}

	private endEdit(cell: PlusCell): void {
		const stop = cell.stopEdit;

		cell.stopEdit = null;
		cell.editKey = null;
		if (stop) stop();

		if (this.editing === cell) this.editing = null;
		cell.el.removeClass('is-editing');
	}

	private createHeaderCell(): PlusHeaderCell {
		const el = this.headCellsEl.createDiv({ cls: 'bases-plus-th' });
		const labelEl = el.createDiv({ cls: 'bases-plus-th-label' });
		const iconEl = labelEl.createDiv({ cls: 'bases-plus-th-icon' });
		const nameEl = labelEl.createDiv({ cls: 'bases-plus-th-name' });
		const resizerEl = el.createDiv({ cls: 'bases-plus-th-resizer' });
		const header: PlusHeaderCell = { el, labelEl, iconEl, nameEl, resizerEl };

		this.registerDomEvent(resizerEl, 'pointerdown', (evt) => this.onResizeStart(header, evt));
		this.registerDomEvent(resizerEl, 'pointermove', (evt) => this.onResizeMove(evt));
		this.registerDomEvent(resizerEl, 'pointerup', (evt) => this.onResizeEnd(evt));
		this.registerDomEvent(resizerEl, 'pointercancel', (evt) => this.onResizeEnd(evt));
		this.registerDomEvent(resizerEl, 'dblclick', (evt) => this.onResizerDoubleClick(header, evt));
		this.registerDomEvent(el, 'pointerdown', (evt) => {
			if (isInside(evt.target, RESIZER_SELECTOR)) return;

			const property = el.getAttr('data-property');
			if (property) this.columnDrag.start(property, labelEl, evt);
		});
		this.registerDomEvent(el, 'contextmenu', (evt) => this.onHeaderContextMenu(header, evt));

		return header;
	}

	protected createRow(): PlusRow {
		const el = this.rowsEl.createDiv({ cls: 'bases-plus-row' });
		const cellsEl = this.createRowCellsEl(el);
		const handleEl = this.createOrderHandle(el, 'Reorder row');
		const row: PlusRow = { el, cellsEl, cells: [], entry: null, handleEl, groupId: null };

		this.registerDomEvent(el, 'contextmenu', (evt) => {
			if (evt.defaultPrevented || !row.entry) return;

			evt.preventDefault();
			const menu = new Menu();
			addOpenItem(menu, this.app, row.entry.file, this.getOpenMode());
			menu.showAtMouseEvent(evt);
		});

		this.bindOrderHandle(
			handleEl,
			this.rowDrag,
			() => row.entry?.file?.path ?? null,
			(path) => focusHandle(this.rows.find((item) => item.entry?.file?.path === path)?.handleEl)
		);

		return row;
	}

	protected createRowCellsEl(rowEl: HTMLElement): HTMLElement {
		return rowEl;
	}

	protected createHeading(): PlusGroupHeading {
		const el = this.rowsEl.createDiv({ cls: 'bases-plus-group-heading' });
		const toggleEl = el.createDiv({ cls: 'bases-plus-group-toggle' });
		setIcon(toggleEl, 'right-triangle');

		const addEl = el.createDiv({ cls: 'bases-plus-group-add clickable-icon' });
		setIcon(addEl, 'lucide-plus');
		addEl.setAttr('role', 'button');

		const heading: PlusGroupHeading = {
			el,
			toggleEl,
			propertyEl: el.createDiv({ cls: 'bases-plus-group-property' }),
			valueEl: el.createDiv({ cls: 'bases-plus-group-value' }),
			countEl: el.createDiv({ cls: 'bases-plus-group-count' }),
			handleEl: this.createOrderHandle(el, 'Reorder group'),
			groupId: null,
			addEl,
			endEl: el,
		};

		el.setAttr('role', 'button');
		el.setAttr('tabindex', '0');

		this.registerDomEvent(el, 'click', (evt) => {
			if (isInside(evt.target, HANDLE_SELECTOR)) return;

			this.toggleGroup(heading.groupId);
		});
		this.registerDomEvent(el, 'keydown', (evt) => {
			if (evt.key !== 'Enter' && evt.key !== ' ') return;

			evt.preventDefault();
			this.toggleGroup(heading.groupId);
		});
		this.bindOrderHandle(
			heading.handleEl,
			this.groupDrag,
			() => heading.groupId,
			(id) => focusHandle(this.headings.find((item) => item.groupId === id)?.handleEl)
		);
		this.setGroupAddEnabled(addEl, true);
		this.registerDomEvent(addEl, 'click', (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
			this.openAddMenu(evt, heading);
		});

		return heading;
	}

	private createGroupFooter(): PlusGroupFooter {
		const el = this.rowsEl.createDiv({ cls: 'bases-plus-group-footer' });
		const footer: PlusGroupFooter = {
			el,
			moreEl: el.createEl('button', { cls: 'bases-plus-group-more', attr: { type: 'button' } }),
			pager: createPager(
				el,
				{
					register: (target, type, handler) => this.registerDomEvent(target, type, handler),
					onGo: (page) => {
						if (footer.groupId !== null) this.groupPages.set(footer.groupId, page);
						this.onDataUpdated();
					},
				},
				'bases-plus-group-pager'
			),
			groupId: null,
		};

		this.registerDomEvent(footer.moreEl, 'click', () => {
			if (footer.groupId === null) return;

			this.expandedGroups.add(footer.groupId);
			this.onDataUpdated();
		});

		return footer;
	}

	private createOrderHandle(parentEl: HTMLElement, label: string): HTMLElement {
		const el = parentEl.createDiv({ cls: 'bases-plus-order-handle' });
		setIcon(el, 'lucide-grip-vertical');
		el.setAttr('role', 'button');
		el.setAttr('tabindex', '0');
		el.setAttr('aria-label', label);

		return el;
	}

	private bindOrderHandle(
		el: HTMLElement,
		drag: OrderDrag,
		idOf: () => string | null,
		refocus: (id: string) => void
	): void {
		this.registerDomEvent(el, 'pointerdown', (evt) => {
			const id = idOf();
			if (id !== null) drag.start(id, el, evt);
		});
		this.registerDomEvent(el, 'keydown', (evt) => {
			const delta = evt.key === 'ArrowUp' ? -1 : evt.key === 'ArrowDown' ? 1 : 0;
			const id = idOf();
			if (delta === 0 || id === null) return;

			evt.preventDefault();
			if (drag.nudge(id, delta)) refocus(id);
		});
		this.registerDomEvent(el, 'click', (evt) => evt.stopPropagation());
	}

	private rowSlots(path: string): OrderSlot[] {
		const owner = this.rows.find((row) => row.entry?.file?.path === path);
		if (!owner) return [];

		return this.rows
			.filter((row) => row.entry !== null && row.groupId === owner.groupId)
			.map((row) => ({ el: row.el, id: row.entry?.file?.path ?? '' }));
	}

	private columnSlots(): OrderSlot[] {
		return this.headerCells
			.slice(0, this.getColumns().length)
			.map((header) => ({ el: header.el, id: header.el.getAttr('data-property') ?? '' }))
			.filter((slot) => slot.id !== '');
	}

	private commitColumnOrder(ids: string[]): void {
		const config = this.config as unknown as { setOrder?: (ids: string[]) => void };
		if (typeof config?.setOrder !== 'function') return;

		try {
			config.setOrder(ids);
		} catch (error) {
			console.error('Bases Plus: could not save the column order.', error);
			return;
		}

		this.onDataUpdated();
	}

	private groupSlots(): OrderSlot[] {
		return this.headings
			.filter((heading) => heading.groupId !== null)
			.map((heading) => ({ el: heading.el, id: heading.groupId ?? '', endEl: heading.endEl }));
	}

	private commitRowOrder(paths: string[]): void {
		const full = this.plan?.order.slice() ?? [];
		const slots: number[] = [];

		for (let i = 0; i < full.length; i++) {
			if (paths.indexOf(full[i]) !== -1) slots.push(i);
		}

		slots.forEach((at, index) => {
			full[at] = paths[index];
		});

		this.config.set(MANUAL_ORDER_KEY, full.length > 0 ? full : null);
		this.onDataUpdated();
	}

	private commitGroupOrder(ids: string[]): void {
		this.config.set(GROUP_ORDER_KEY, ids.length > 0 ? ids : null);
		this.onDataUpdated();
	}

	private toggleGroup(id: string | null): void {
		if (id === null) return;

		const collapsed = readStringList(this.config, COLLAPSED_GROUPS_KEY);
		const at = collapsed.indexOf(id);

		if (at === -1) collapsed.push(id);
		else collapsed.splice(at, 1);

		this.config.set(COLLAPSED_GROUPS_KEY, collapsed.length > 0 ? collapsed : null);
		this.onDataUpdated();
	}

	private toggleAllGroups(): void {
		const ids = this.allGroupIds();
		if (ids.length === 0) return;

		const collapsed = readStringList(this.config, COLLAPSED_GROUPS_KEY);
		const next = this.allCollapsed(ids, collapsed)
			? collapsed.filter((id) => ids.indexOf(id) === -1)
			: collapsed.concat(ids.filter((id) => collapsed.indexOf(id) === -1));

		this.config.set(COLLAPSED_GROUPS_KEY, next.length > 0 ? next : null);
		this.onDataUpdated();
	}

	private allGroupIds(): string[] {
		return Array.from(new Set(this.sourceGroups().map(groupIdOf)));
	}

	private allCollapsed(ids: string[], collapsed: string[]): boolean {
		return ids.every((id) => collapsed.indexOf(id) !== -1);
	}

	private syncCollapseAll(): void {
		const ids = this.allGroupIds();
		const state = ids.length === 0
			? null
			: this.allCollapsed(ids, readStringList(this.config, COLLAPSED_GROUPS_KEY)) ? 'expand' : 'collapse';

		this.headerCells.forEach((header, index) => header.el.toggleClass('has-collapse-all', index === 0 && state !== null));
		if (state === this.collapseAllState) return;

		this.collapseAllState = state;
		if (state === null) {
			this.collapseAllEl.hide();
			return;
		}

		this.collapseAllEl.show();
		setIcon(this.collapseAllEl, state === 'expand' ? 'lucide-chevrons-up-down' : 'lucide-chevrons-down-up');
		this.collapseAllEl.setAttr('aria-label', state === 'expand' ? t('Expand all') : t('Collapse all'));
	}

	private onHeaderContextMenu(header: PlusHeaderCell, evt: MouseEvent): void {
		const property = header.el.getAttr('data-property') as BasesPropertyId | null;
		if (evt.defaultPrevented || !isListProperty(this.app, property)) return;

		evt.preventDefault();

		const menu = new Menu();
		menu.addItem((item) =>
			item
				.setSection('action')
				.setTitle(t('Set value order...'))
				.setIcon('lucide-list-ordered')
				.onClick(() => this.openValueOrder(property))
		);
		menu.showAtMouseEvent(evt);
	}

	private openValueOrder(property: BasesPropertyId): void {
		openValueOrderModal({
			app: this.app,
			title: this.config.getDisplayName(property),
			values: collectValues(this.data?.data ?? [], property, readValueOrder(this.config, property)),
			onOrder: (order) => {
				saveValueOrder(this.config, property, order);
				this.onDataUpdated();
			},
		});
	}

	protected openFromNameLink(file: TFile, evt: MouseEvent): boolean {
		if (evt.button !== 0 || evt.metaKey || evt.ctrlKey || evt.shiftKey || evt.altKey) return false;
		if (!isInsideLink(evt.target)) return false;

		evt.preventDefault();
		evt.stopPropagation();
		void openTarget(this.app, file, this.getOpenMode());
		return true;
	}

	private onCellClick(row: PlusRow, cell: PlusCell, evt: MouseEvent): void {
		if (!row.entry) return;
		if (evt.button !== 0 || evt.metaKey || evt.ctrlKey || evt.shiftKey || evt.altKey) return;

		if (cell.property === FILE_NAME_PROPERTY) {
			this.openFromNameLink(row.entry.file, evt);
			return;
		}

		if (isInsideLink(evt.target)) return;
		if (this.editing === cell || !isEditableProperty(cell.property)) return;
		if (!isEditableValueType(cell.valueType)) return;
		if (isChipProperty(this.app, cell.property, cell.valueType)) {
			if (cell.liveEl && (evt.target === cell.el || evt.target === cell.valueEl)) {
				evt.preventDefault();
				evt.stopPropagation();
				cell.liveEl.focus();
			}
			return;
		}

		if (cell.liveEl) {
			if (evt.target === cell.liveEl) return;

			evt.preventDefault();
			evt.stopPropagation();
			focusDateInput(cell.liveEl);
			return;
		}

		evt.preventDefault();
		evt.stopPropagation();
		this.beginEdit(row, cell, cell.property);
	}

	private beginEdit(row: PlusRow, cell: PlusCell, property: BasesPropertyId): void {
		const entry = row.entry;
		if (!entry) return;

		const current = readEditableValue(entry, property);
		const kind = resolveEditableKind(this.app, property, cell.valueType, current);

		if (kind === 'checkbox') {
			void toggleCheckbox(this.app, entry.file, property, current === 'true');
			return;
		}

		if (kind === 'list') return;

		cell.el.addClass('is-editing');
		cell.valueEl.empty();
		this.editing = cell;

		const stop = beginCellEdit({
			app: this.app,
			file: entry.file,
			property,
			kind,
			el: cell.valueEl,
			current,
			entry,
			onDone: () => {
				this.editing = null;
				cell.stopEdit = null;
				cell.editKey = null;
				cell.el.removeClass('is-editing');
				if (!this.rendering) this.onDataUpdated();
			},
		});

		this.markEditing(cell, entry, property, stop);
	}

	protected createCell(row: PlusRow): PlusCell {
		const el = row.cellsEl.createDiv({ cls: 'bases-plus-cell' });
		const valueEl = el.createDiv({ cls: 'bases-plus-value bases-rendered-value' });
		const cell: PlusCell = {
			el,
			valueEl,
			property: null,
			valueType: null,
			liveEl: null,
			stopEdit: null,
			editKey: null,
		};

		this.registerDomEvent(el, 'click', (evt) => this.onCellClick(row, cell, evt), {
			capture: true,
		});

		return cell;
	}

	private onResizerDoubleClick(header: PlusHeaderCell, evt: MouseEvent): void {
		const property = header.el.getAttr('data-property') as BasesPropertyId | null;
		if (evt.button !== 0 || !property) return;

		evt.preventDefault();
		evt.stopPropagation();

		this.widths.delete(property);
		this.commitWidths();
	}

	private applyAutoWidths(properties: BasesPropertyId[]): void {
		const measurable = hasLayoutBox(this.tableEl);
		if (!measurable) this.remeasureOnShow = true;
		const needs = measurable
			? this.measureColumns(properties)
			: properties.map((property) => this.lastAutoWidths.get(property) ?? null);
		const last = properties.length - 1;

		for (let i = 0; i < properties.length; i++) {
			if (this.widths.has(properties[i])) continue;

			if (i === last) {
				applyFillWidth(this.headerCells[i]?.el);
				for (const row of this.rows) applyFillWidth(row.cells[i]?.el);
				continue;
			}

			const need = needs[i];
			if (need === null || need === undefined) continue;

			if (measurable) this.lastAutoWidths.set(properties[i], need);
			applyAutoWidth(this.headerCells[i]?.el, need);
			for (const row of this.rows) applyAutoWidth(row.cells[i]?.el, need);
		}

		this.afterColumnWidths();
	}

	private watchShow(): void {
		const view = this.rootEl.ownerDocument?.defaultView as
			| { ResizeObserver?: new (callback: () => void) => { observe(el: HTMLElement): void; disconnect(): void } }
			| null
			| undefined;
		if (typeof view?.ResizeObserver !== 'function') return;

		const observer = new view.ResizeObserver(() => {
			if (!this.remeasureOnShow || !this.data || this.resize || !hasLayoutBox(this.tableEl)) return;

			this.remeasureOnShow = false;
			this.applyAutoWidths(this.getColumns());
		});

		observer.observe(this.rootEl);
		this.register(() => observer.disconnect());
	}

	protected afterColumnWidths(): void {}

	private measureColumns(properties: BasesPropertyId[]): number[] {
		const needs = properties.map(() => MIN_COLUMN_WIDTH);
		const pending = properties.some((property, i) => !this.widths.has(property) && i !== properties.length - 1);
		if (!pending) return needs;

		const measured = properties.map((property, i) => (this.widths.has(property) ? [] : this.measuredCells(i)));
		const held = ([] as HTMLElement[]).concat(...measured).map((el) => ({ el, flex: el.style.flex }));
		for (const { el } of held) el.setCssStyles({ flex: '' });
		this.tableEl.addClass('is-measuring');
		try {
			measured.forEach((cells, i) => {
				if (!this.widths.has(properties[i])) needs[i] = this.intrinsicWidth(cells);
			});
		} finally {
			this.tableEl.removeClass('is-measuring');
			for (const { el, flex } of held) el.setCssStyles({ flex });
		}

		return needs;
	}

	protected inCollapsedGroup(row: PlusRow): boolean {
		if (row.groupId === null || !this.plan) return false;

		return this.plan.groups.some((group) => group.id === row.groupId && group.collapsed);
	}

	private intrinsicWidth(cells: HTMLElement[]): number {
		let widest = 0;

		for (const cellEl of cells) widest = Math.max(widest, measureWidth(cellEl));

		return Math.min(MAX_AUTO_FIT_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.ceil(widest)));
	}

	private measuredCells(index: number): HTMLElement[] {
		const cells: HTMLElement[] = [];
		const header = this.headerCells[index]?.el;
		if (header) cells.push(header);

		for (const row of this.rows) {
			if (!row.entry || this.inCollapsedGroup(row)) continue;

			const cellEl = row.cells[index]?.el;
			if (cellEl) cells.push(cellEl);
		}

		cells.push(...this.extraMeasuredCells(index));

		return cells;
	}

	protected extraMeasuredCells(_index: number): HTMLElement[] {
		return [];
	}

	private onResizeStart(header: PlusHeaderCell, evt: PointerEvent): void {
		const properties = this.getColumns();
		const index = this.headerCells.indexOf(header);
		const property = properties[index] ?? null;

		if (evt.button !== 0 || !property) return;

		evt.preventDefault();

		const frozen = this.freezeColumnWidths(properties);
		this.applyWidths(properties);

		this.resize = {
			property,
			index,
			pointerId: evt.pointerId,
			startX: evt.clientX,
			startWidth: this.widths.get(property) ?? MIN_COLUMN_WIDTH,
			direction: isRightToLeft(header.el) ? -1 : 1,
			frozen,
			moved: false,
		};

		header.resizerEl.addClass('is-active');
		capturePointer(header.resizerEl, evt.pointerId);
	}

	private onResizeMove(evt: PointerEvent): void {
		const resize = this.resize;
		if (!resize || resize.pointerId !== evt.pointerId) return;

		evt.preventDefault();

		const delta = (evt.clientX - resize.startX) * resize.direction;
		const width = Math.max(MIN_COLUMN_WIDTH, Math.round(resize.startWidth + delta));

		if (this.widths.get(resize.property) === width) return;

		resize.moved = true;
		this.widths.set(resize.property, width);
		this.applyColumnWidth(resize.index, width);
	}

	private onResizeEnd(evt: PointerEvent): void {
		const resize = this.resize;
		if (!resize || resize.pointerId !== evt.pointerId) return;

		const header = this.headerCells[resize.index];
		header?.resizerEl.removeClass('is-active');
		releasePointer(header?.resizerEl, evt.pointerId);
		this.resize = null;

		if (!resize.moved) {
			for (const property of resize.frozen) this.widths.delete(property);
			this.applyWidths(this.getColumns());
			return;
		}

		this.commitWidths();
	}

	private freezeColumnWidths(properties: BasesPropertyId[]): BasesPropertyId[] {
		const frozen: BasesPropertyId[] = [];

		for (let i = 0; i < properties.length; i++) {
			const property = properties[i];
			if (this.widths.has(property)) continue;

			this.widths.set(property, Math.max(MIN_COLUMN_WIDTH, measureWidth(this.headerCells[i]?.el)));
			frozen.push(property);
		}

		return frozen;
	}

	private applyColumnWidth(index: number, width: number | undefined): void {
		applyWidth(this.headerCells[index]?.el, width);

		for (const row of this.rows) {
			applyWidth(row.cells[index]?.el, width);
		}

		this.afterColumnWidths();
	}

	private applyWidths(properties: BasesPropertyId[]): void {
		for (let i = 0; i < properties.length; i++) {
			this.applyColumnWidth(i, this.widths.get(properties[i]));
		}

		this.applyAutoWidths(properties);
	}

	private commitWidths(): void {
		const properties = this.getColumns();

		this.widths.forEach((_width, property) => {
			if (properties.indexOf(property) === -1) this.widths.delete(property);
		});

		saveColumnWidths(this.config, this.widths);
		this.applyWidths(properties);
	}

	protected syncFooter(pager: PagerState | null): void {
		this.footerPager.update(pager);

		const needed = pager !== null;
		if (needed === this.footerMounted) return;

		this.footerMounted = needed;
		if (!needed) {
			this.footerEl.detach();
			return;
		}

		this.rootEl.appendChild(this.footerEl);
		this.rootEl.appendChild(this.errorEl);
	}
}

export const FILL_WIDTH_CLASS = 'is-fill-width';

function applyWidth(el: HTMLElement | undefined, width: number | undefined): void {
	if (!el) return;

	el.removeClass(FILL_WIDTH_CLASS);
	el.setCssStyles({ flex: typeof width === 'number' ? `0 0 ${width}px` : '' });
}

export function copyColumnWidth(source: HTMLElement | undefined, target: HTMLElement): void {
	target.setCssStyles({ flex: source?.style.flex ?? '' });
	target.toggleClass(FILL_WIDTH_CLASS, !!source && source.hasClass(FILL_WIDTH_CLASS));
}

function hasLayoutBox(el: HTMLElement): boolean {
	const measurable = el as { getClientRects?: () => { length: number } };

	return typeof measurable.getClientRects !== 'function' || measurable.getClientRects().length > 0;
}

function applyAutoWidth(el: HTMLElement | undefined, width: number): void {
	if (!el) return;

	el.removeClass(FILL_WIDTH_CLASS);
	el.setCssStyles({ flex: `0 0 ${width}px` });
}

function applyFillWidth(el: HTMLElement | undefined): void {
	if (!el) return;

	el.setCssStyles({ flex: '' });
	el.addClass(FILL_WIDTH_CLASS);
}

function noValueLabel(): string {
	return appLanguage() === 'ko' ? '없음' : 'None';
}

function hasGroupKey(group: BasesEntryGroup): boolean {
	const candidate = group as unknown as { hasKey?: unknown };

	return typeof candidate.hasKey === 'function' ? !!(candidate.hasKey as () => boolean)() : true;
}

function isInside(target: EventTarget | null, selector: string): boolean {
	const candidate = target as { closest?(selector: string): unknown } | null;

	return !!candidate && typeof candidate.closest === 'function' && !!candidate.closest(selector);
}

function isInsideLink(target: EventTarget | null): boolean {
	return isInside(target, LINK_SELECTOR);
}

function isWithin(target: EventTarget | null, root: HTMLElement): boolean {
	for (let el = target as HTMLElement | null; el; el = el.parentElement) {
		if (el === root) return true;
	}

	return false;
}

function editKeyOf(entry: BasesEntry, property: BasesPropertyId | null): string {
	return `${entry.file?.path ?? ''}\n${property ?? ''}`;
}

function holdsFocus(el: HTMLElement): boolean {
	const active = el.ownerDocument?.activeElement ?? null;

	return active !== null && el.contains(active);
}

function moveBetweenToEnd(parent: HTMLElement, prev: Node, el: HTMLElement): void {
	const between: ChildNode[] = [];
	for (let node = prev.nextSibling; node && node !== el; node = node.nextSibling) between.push(node);

	if (between.length === 0 || between[between.length - 1].nextSibling !== el) return;

	for (const node of between) parent.appendChild(node);
}

function boxOf(el: HTMLElement | undefined): { top: number; bottom: number } | null {
	const measurable = el as { getBoundingClientRect?: () => { top: number; bottom: number } } | undefined;
	if (typeof measurable?.getBoundingClientRect !== 'function') return null;

	const box = measurable.getBoundingClientRect();

	return typeof box?.top === 'number' ? box : null;
}

function measureWidth(el: HTMLElement | undefined): number {
	const measurable = el as { offsetWidth?: unknown } | undefined;

	return typeof measurable?.offsetWidth === 'number' ? Math.round(measurable.offsetWidth) : 0;
}

const MAX_AUTO_FIT_WIDTH = 300;


function isRightToLeft(el: HTMLElement): boolean {
	const view = el.ownerDocument?.defaultView;
	if (!view || typeof view.getComputedStyle !== 'function') return false;

	return view.getComputedStyle(el).direction === 'rtl';
}

function focusHandle(el: HTMLElement | undefined): void {
	const target = el as { focus?(): void } | undefined;
	if (typeof target?.focus === 'function') target.focus();
}

function capturePointer(el: HTMLElement | undefined, pointerId: number): void {
	const target = el as { setPointerCapture?(id: number): void } | undefined;
	if (typeof target?.setPointerCapture === 'function') target.setPointerCapture(pointerId);
}

function releasePointer(el: HTMLElement | undefined, pointerId: number): void {
	const target = el as { releasePointerCapture?(id: number): void } | undefined;
	if (typeof target?.releasePointerCapture === 'function') target.releasePointerCapture(pointerId);
}

export function tableOptionParts(
	config: BasesViewConfig,
	host: PlusTableHost
): { top: BasesAllOptions[]; display: BasesOptions[]; order: BasesOptions[] } {
	const placeholder = (key: string): string =>
		String(resolvePageSize(config?.get(key), host.getDefaultPageSize()));

	return {
		top: [
			{
				type: 'dropdown',
				key: OPEN_MODE_KEY,
				displayName: t('Open rows with'),
				default: DEFAULT_OPEN_MODE,
				options: openModeChoices(),
			},
			...groupSeedOptions(config),
		],
		display: [
			{
				type: 'dropdown',
				key: ROW_LIMIT_KEY,
				displayName: t('Row limit'),
				default: 'all',
				options: translateChoices(ROW_LIMIT_CHOICES),
			},
			{
				type: 'text',
				key: PAGE_SIZE_KEY,
				displayName: t('Rows per page'),
				placeholder: placeholder(PAGE_SIZE_KEY),
				shouldHide: () => resolveRowLimit(config) !== 'pages',
			},
			{
				type: 'text',
				key: GROUP_SIZE_KEY,
				displayName: t('Rows per group'),
				placeholder: placeholder(GROUP_SIZE_KEY),
				shouldHide: () => {
					const mode = resolveRowLimit(config);

					return mode !== 'group-top' && mode !== 'group-pages';
				},
			},
		],
		order: [
			{
				type: 'toggle',
				key: MANUAL_ORDER_ENABLED_KEY,
				displayName: t('Manual order'),
				default: false,
			},
			{
				type: 'toggle',
				key: GROUP_ORDER_ENABLED_KEY,
				displayName: t('Group manual order'),
				default: false,
			},
		],
	};
}

export function tableViewOptions(config: BasesViewConfig, host: PlusTableHost): BasesAllOptions[] {
	const parts = tableOptionParts(config, host);

	return [
		...parts.top,
		optionGroup(OPTION_GROUPS.display, parts.display),
		optionGroup(OPTION_GROUPS.order, parts.order),
	];
}

export interface PlusTableHost {
	getDefaultPageSize(): number;
	onSettingsChanged(callback: () => void): () => void;
}

export function createPlusTableRegistration(host: PlusTableHost): BasesViewRegistration {
	return {
		name: t('Plus table'),
		icon: 'table',
		factory: (controller, containerEl) => new PlusTableView(controller, containerEl, host),
		options: (config) => tableViewOptions(config, host),
	};
}

export function registerPlusTableView(plugin: Plugin, host: PlusTableHost): boolean {
	return plugin.registerBasesView(PLUS_TABLE_VIEW_TYPE, createPlusTableRegistration(host));
}
