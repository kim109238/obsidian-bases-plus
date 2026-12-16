import { Notice, Platform } from 'obsidian';
import type { App, Menu, TFile } from 'obsidian';
import { openNoteModal } from './noteModal';
import { t } from './i18n';
import type { NoteModalAction } from './noteModal';

export type OpenMode = 'modal' | 'tab' | 'window';

export const DEFAULT_OPEN_MODE: OpenMode = 'modal';

export const OPEN_ITEM_TITLE = 'Open with Bases Plus';

interface OpenModeSpec {
	label: string;
	choice: string;
	icon: string;
}

const OPEN_MODES: Record<OpenMode, OpenModeSpec> = {
	modal: { label: 'Open in modal', choice: 'Modal', icon: 'maximize' },
	tab: { label: 'Open in new tab', choice: 'New tab', icon: 'file-plus' },
	window: { label: 'Open in new window', choice: 'New window', icon: 'picture-in-picture-2' },
};

const ALL_OPEN_MODES: OpenMode[] = ['modal', 'tab', 'window'];

export function isOpenModeAvailable(mode: OpenMode): boolean {
	return mode !== 'window' || Platform.isDesktopApp;
}

export function openModeLabel(mode: OpenMode): string {
	return t(OPEN_MODES[mode].label);
}

export function openModeIcon(mode: OpenMode): string {
	return OPEN_MODES[mode].icon;
}

export function resolveOpenMode(value: unknown, fallback: OpenMode = DEFAULT_OPEN_MODE): OpenMode {
	const mode = ALL_OPEN_MODES.find((candidate) => candidate === value);
	if (!mode || !isOpenModeAvailable(mode)) return fallback;

	return mode;
}

export function openModeChoices(): Record<string, string> {
	const choices: Record<string, string> = {};

	for (const mode of ALL_OPEN_MODES) {
		if (isOpenModeAvailable(mode)) choices[mode] = t(OPEN_MODES[mode].choice);
	}

	return choices;
}

export async function openTarget(app: App, file: TFile, mode: OpenMode): Promise<void> {
	if (mode === 'modal') {
		const opened = await openNoteModal(app, file, promotionActions(), (next) => {
			void openTarget(app, file, next);
		});
		if (opened) return;

		new Notice(t('Bases Plus could not open a modal. Opening a new tab instead.'));
		await openInTab(app, file);
		return;
	}

	if (mode === 'window' && Platform.isDesktopApp) {
		try {
			await app.workspace.openPopoutLeaf().openFile(file);
			return;
		} catch (error) {
			console.error('Bases Plus: opening a popout window failed.', error);
		}
	}

	await openInTab(app, file);
}

export function addOpenItem(menu: Menu, app: App, file: TFile, mode: OpenMode): void {
	const effective = resolveOpenMode(mode);

	menu.addItem((item) =>
		item
			.setSection('open')
			.setTitle(t(OPEN_ITEM_TITLE))
			.setIcon(OPEN_MODES[effective].icon)
			.onClick(() => {
				void openTarget(app, file, effective);
			})
	);
}

function promotionActions(): NoteModalAction[] {
	const actions: NoteModalAction[] = [];

	for (const mode of ALL_OPEN_MODES) {
		if (mode === 'modal' || !isOpenModeAvailable(mode)) continue;
		actions.push({
			mode,
			label: t(OPEN_MODES[mode].label),
			icon: OPEN_MODES[mode].icon,
		});
	}

	return actions;
}

async function openInTab(app: App, file: TFile): Promise<void> {
	await app.workspace.getLeaf('tab').openFile(file);
}
