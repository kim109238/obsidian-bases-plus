import { Plugin } from 'obsidian';
import { BasesPlusSettingTab, DEFAULT_SETTINGS } from './settings';
import type { BasesPlusSettings } from './settings';
import { registerNativeOpenMenu } from './native/attachFileMenu';
import { resolveOpenMode } from './shared/openTarget';
import { PLUS_TABLE_VIEW_TYPE, registerPlusTableView } from './views/tableView';
import { PLUS_TIMELINE_VIEW_TYPE, registerPlusTimelineView } from './views/timelineView';
import { PLUS_CALENDAR_VIEW_TYPE, registerPlusCalendarView } from './views/calendarView';
import { PLUS_GRAPH_VIEW_TYPE, registerPlusGraphView } from './views/graphView';
import { PLUS_KANBAN_VIEW_TYPE, registerPlusKanbanView } from './views/kanbanView';

export default class BasesPlusPlugin extends Plugin {
	settings: BasesPlusSettings = { ...DEFAULT_SETTINGS };
	private readonly settingsListeners = new Set<() => void>();

	async onload(): Promise<void> {
		await this.loadSettings();

		const host = {
			getDefaultPageSize: () => this.settings.defaultPageSize,
			onSettingsChanged: (callback: () => void) => {
				this.settingsListeners.add(callback);
				return () => this.settingsListeners.delete(callback);
			},
		};

		if (
			!registerPlusTableView(this, host) ||
			!registerPlusTimelineView(this, host) ||
			!registerPlusCalendarView(this) ||
			!registerPlusGraphView(this) ||
			!registerPlusKanbanView(this)
		) {
			console.error('Bases Plus: view registration failed because the Bases core plugin is disabled.');
		}

		registerNativeOpenMenu(this, {
			isEnabled: () => this.settings.nativeMenuEnabled,
			getOpenMode: () => resolveOpenMode(this.settings.nativeOpenMode),
			ownViewTypes: [
				PLUS_TABLE_VIEW_TYPE,
				PLUS_TIMELINE_VIEW_TYPE,
				PLUS_CALENDAR_VIEW_TYPE,
				PLUS_GRAPH_VIEW_TYPE,
				PLUS_KANBAN_VIEW_TYPE,
			],
		});

		this.addSettingTab(new BasesPlusSettingTab(this.app, this));
	}

	async loadSettings(): Promise<void> {
		const stored = (await this.loadData()) as Partial<BasesPlusSettings> | null;

		this.settings = Object.assign({}, DEFAULT_SETTINGS, stored);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.settingsListeners.forEach((listener) => listener());
	}
}
