import { Modal, WorkspaceLeaf } from 'obsidian';
import type { App, Editor, HoverPopover, KeymapContext, MarkdownFileInfo, TFile } from 'obsidian';
import type { OpenMode } from './openTarget';
import { t } from './i18n';

export interface NoteModalAction {
	mode: OpenMode;
	label: string;
	icon: string;
}

type PropertiesInDocument = 'visible' | 'hidden' | 'source';

interface ModalLeafView {
	containerEl?: HTMLElement;
	addAction?(icon: string, title: string, callback: (evt: MouseEvent) => unknown): HTMLElement;
	editor?: Editor;
	file?: TFile | null;
	getMode?(): string;
}

const COMMAND_GUARD_SELECTOR = '.inline-title, .view-header-title, .metadata-container';

export async function openNoteModal(
	app: App,
	file: TFile,
	actions: NoteModalAction[],
	onAction: (mode: OpenMode) => void
): Promise<boolean> {
	const leaf = createDetachedLeaf(app);
	if (!leaf) return false;

	try {
		await leaf.openFile(file, { active: false });
	} catch (error) {
		console.error('Bases Plus: opening the note inside a detached leaf failed.', error);
		detachQuietly(leaf);
		return false;
	}

	const view = leaf.view as unknown as ModalLeafView | undefined;
	const viewEl = view?.containerEl;
	if (!view || !viewEl) {
		console.error('Bases Plus: the detached leaf produced no view container.');
		detachQuietly(leaf);
		return false;
	}

	new NoteModal(app, file, leaf, view, viewEl, actions, onAction).open();
	return true;
}

class NoteModal extends Modal {
	private editorInfo: ModalEditorInfo | null = null;
	private readonly onFocusIn = (evt: FocusEvent) => this.claimActiveEditor(evt.target);
	private readonly onFocusOut = (evt: FocusEvent) => this.handleFocusOut(evt);

	constructor(
		app: App,
		private readonly file: TFile,
		private readonly leaf: WorkspaceLeaf,
		private readonly view: ModalLeafView,
		private readonly viewEl: HTMLElement,
		private readonly actions: NoteModalAction[],
		private readonly onAction: (mode: OpenMode) => void
	) {
		super(app);
	}

	onOpen(): void {
		this.modalEl.addClass('bases-plus-modal');
		this.modalEl.addClass('bases-plus-note-modal');
		this.containerEl.addClass('bases-plus-note-modal-container');
		this.modalEl.setAttr('aria-label', this.file.basename);

		const { contentEl } = this;
		contentEl.empty();

		contentEl.createDiv({ cls: 'bases-plus-modal-leaf' }).appendChild(this.viewEl);
		this.renderPropertiesNotice(contentEl);

		this.addPromotionActions();
		this.watchEditorFocus();
	}

	onClose(): void {
		this.releaseActiveEditor();
		this.unwatchEditorFocus();
		detachQuietly(this.leaf);
		this.contentEl.empty();
	}

	onEscapeKey(evt: KeyboardEvent, ctx: KeymapContext): unknown {
		if (!evt.isTrusted) return;

		const core = (Modal.prototype as unknown as { onEscapeKey?: (evt: KeyboardEvent, ctx: KeymapContext) => unknown }).onEscapeKey;
		return core?.call(this, evt, ctx);
	}

	private addPromotionActions(): void {
		if (typeof this.view.addAction !== 'function') return;

		for (let index = this.actions.length - 1; index >= 0; index--) {
			const action = this.actions[index];
			this.view.addAction(action.icon, action.label, () => {
				this.close();
				this.onAction(action.mode);
			});
		}
	}

	private renderPropertiesNotice(contentEl: HTMLElement): void {
		const setting = readPropertiesInDocument(this.app);
		if (setting !== 'hidden' && setting !== 'source') return;

		const label = setting === 'hidden' ? t('Hidden') : t('Source');

		contentEl.createDiv({
			cls: 'bases-plus-modal-notice',
			text: t(
				'Property editing is unavailable here because "Properties in document" is set to "{{setting}}". Change it to "Visible" in Settings and then Editor.',
				{ setting: label }
			),
		});
	}

	private watchEditorFocus(): void {
		this.editorInfo = new ModalEditorInfo(this.app, this.view);
		this.viewEl.addEventListener('focusin', this.onFocusIn);
		this.viewEl.addEventListener('focusout', this.onFocusOut);
	}

	private unwatchEditorFocus(): void {
		this.viewEl.removeEventListener('focusin', this.onFocusIn);
		this.viewEl.removeEventListener('focusout', this.onFocusOut);
		this.editorInfo = null;
	}

	private handleFocusOut(evt: FocusEvent): void {
		if (isInside(evt.relatedTarget, '.bases-plus-modal-leaf')) return;

		this.releaseActiveEditor();
	}

	private claimActiveEditor(target: EventTarget | null): void {
		if (!this.editorInfo) return;
		if (isInside(target, COMMAND_GUARD_SELECTOR)) {
			this.releaseActiveEditor();
			return;
		}

		try {
			this.app.workspace.activeEditor = this.editorInfo;
		} catch (error) {
			console.error('Bases Plus: handing the modal editor to editor commands failed.', error);
		}
	}

	private releaseActiveEditor(): void {
		try {
			if (this.editorInfo && this.app.workspace.activeEditor === this.editorInfo) {
				this.app.workspace.activeEditor = null;
			}
		} catch (error) {
			console.error('Bases Plus: restoring the previous editor target failed.', error);
		}
	}
}

class ModalEditorInfo implements MarkdownFileInfo {
	hoverPopover: HoverPopover | null = null;

	constructor(
		readonly app: App,
		private readonly view: ModalLeafView
	) {}

	get file(): TFile | null {
		return this.view.file ?? null;
	}

	get editor(): Editor | undefined {
		return this.view.editor;
	}

	getMode(): string {
		return typeof this.view.getMode === 'function' ? this.view.getMode() : 'source';
	}
}

function createDetachedLeaf(app: App): WorkspaceLeaf | null {
	try {
		const LeafConstructor = WorkspaceLeaf as unknown as new (app: App) => WorkspaceLeaf;
		return new LeafConstructor(app);
	} catch (error) {
		console.error('Bases Plus: could not create a detached workspace leaf.', error);
		return null;
	}
}

function detachQuietly(leaf: WorkspaceLeaf): void {
	try {
		leaf.detach();
	} catch (error) {
		console.error('Bases Plus: detaching the modal leaf failed.', error);
	}
}

function isInside(target: EventTarget | null, selector: string): boolean {
	const candidate = target as { closest?(selector: string): unknown } | null;

	return !!candidate && typeof candidate.closest === 'function' && !!candidate.closest(selector);
}

function readPropertiesInDocument(app: App): PropertiesInDocument | null {
	try {
		const vault = app.vault as unknown as { getConfig?(key: string): unknown };
		const value = vault.getConfig ? vault.getConfig('propertiesInDocument') : null;

		return value === 'visible' || value === 'hidden' || value === 'source' ? value : null;
	} catch (error) {
		console.error('Bases Plus: could not read the "Properties in document" setting.', error);
		return null;
	}
}
