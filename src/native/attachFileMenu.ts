import { TFile } from 'obsidian';
import type { Plugin } from 'obsidian';
import { addOpenItem } from '../shared/openTarget';
import type { OpenMode } from '../shared/openTarget';

const TABLE_SOURCE = 'bases-context-menu';
const LINK_SOURCE = 'link-context-menu';

export interface NativeOpenMenuOptions {
	isEnabled(): boolean;
	getOpenMode(): OpenMode;
	ownViewTypes: string[];
}

export function registerNativeOpenMenu(plugin: Plugin, options: NativeOpenMenuOptions): void {
	const tracker = new ContextTargetTracker(plugin);

	plugin.registerEvent(
		plugin.app.workspace.on('file-menu', (menu, file, source) => {
			if (!options.isEnabled()) return;
			if (!(file instanceof TFile)) return;
			if (!firedInNativeBasesView(source, tracker, options.ownViewTypes)) return;

			addOpenItem(menu, plugin.app, file, options.getOpenMode());
		})
	);
}

function firedInNativeBasesView(
	source: string,
	tracker: ContextTargetTracker,
	ownViewTypes: string[]
): boolean {
	if (source === TABLE_SOURCE) return true;
	if (source !== LINK_SOURCE) return false;

	const viewType = tracker.basesViewType();
	return viewType !== null && ownViewTypes.indexOf(viewType) === -1;
}

class ContextTargetTracker {
	private lastTarget: ClosestCapable | null = null;

	constructor(plugin: Plugin) {
		this.observe(plugin, window.document);

		plugin.registerEvent(
			plugin.app.workspace.on('window-open', (_workspaceWindow, win) => {
				this.observe(plugin, win.document);
			})
		);
	}

	basesViewType(): string | null {
		const target = this.lastTarget;
		if (!target || typeof target.closest !== 'function') return null;

		const viewEl = target.closest('.bases-view');
		return viewEl ? viewEl.getAttribute('data-view-type') : null;
	}

	private observe(plugin: Plugin, doc: Document): void {
		plugin.registerDomEvent(
			doc,
			'contextmenu',
			(evt) => {
				this.lastTarget = evt.target as ClosestCapable | null;
			},
			{ capture: true }
		);
	}
}

interface ClosestCapable {
	closest?(selector: string): Element | null;
}
