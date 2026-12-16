import { App, PluginSettingTab } from 'obsidian';
import type { SettingDefinitionItem } from 'obsidian';
import type BasesPlusPlugin from './main';
import { DEFAULT_OPEN_MODE, openModeChoices, resolveOpenMode } from './shared/openTarget';
import { MIN_PAGE_SIZE, resolvePageSize } from './views/rowPlan';
import type { OpenMode } from './shared/openTarget';
import { t } from './shared/i18n';

export interface BasesPlusSettings {
	defaultPageSize: number;
	nativeMenuEnabled: boolean;
	nativeOpenMode: OpenMode;
}

export const DEFAULT_SETTINGS: BasesPlusSettings = {
	defaultPageSize: 50,
	nativeMenuEnabled: true,
	nativeOpenMode: DEFAULT_OPEN_MODE,
};

export class BasesPlusSettingTab extends PluginSettingTab {
	plugin: BasesPlusPlugin;

	constructor(app: App, plugin: BasesPlusPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				name: t("Add an open item to Obsidian's own Bases views"),
				desc: t('Shows a "Bases Plus" item when you right-click a row in the built-in table, cards, and list views.'),
				control: { type: 'toggle', key: settingKey('nativeMenuEnabled'), defaultValue: DEFAULT_SETTINGS.nativeMenuEnabled },
			},
			{
				name: t("Open mode for Obsidian's own Bases views"),
				desc: t(
					'How that item opens a note. Views added by this plugin ignore this and use their own view option in the Bases toolbar.'
				),
				control: {
					type: 'dropdown',
					key: settingKey('nativeOpenMode'),
					options: openModeChoices(),
					defaultValue: DEFAULT_SETTINGS.nativeOpenMode,
				},
			},
			{
				name: t('Default rows per page'),
				desc: t('Used by views that have no number of their own. Views with a number keep it.'),
				control: {
					type: 'number',
					key: settingKey('defaultPageSize'),
					min: MIN_PAGE_SIZE,
					step: 1,
					defaultValue: DEFAULT_SETTINGS.defaultPageSize,
				},
			},
			{
				name: t('Calendar tasks'),
				desc: t(
					'The calendar reads dates written with the Tasks emoji syntax: a done task uses its ✅ date, a cancelled task its ❌ date, and everything else the 📅 due date; an open task that also has a 🛫 start date spans from its start to its due date. Dates written as Dataview inline fields (due::) only show up when the Tasks plugin is installed.'
				),
			},
		];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		const settings = this.plugin.settings;

		switch (key) {
			case settingKey('nativeMenuEnabled'):
				settings.nativeMenuEnabled = value === true;
				break;
			case settingKey('nativeOpenMode'):
				settings.nativeOpenMode = resolveOpenMode(value);
				break;
			case settingKey('defaultPageSize'):
				settings.defaultPageSize = resolvePageSize(value, DEFAULT_SETTINGS.defaultPageSize);
				break;
			default:
				return;
		}

		await this.plugin.saveSettings();
	}
}

function settingKey<K extends keyof BasesPlusSettings>(key: K): K {
	return key;
}
