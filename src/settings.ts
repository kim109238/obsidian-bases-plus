import { App, PluginSettingTab } from 'obsidian';
import type { SettingDefinitionItem } from 'obsidian';
import type BasesPlusPlugin from './main';
import { DEFAULT_OPEN_MODE, openModeChoices, resolveOpenMode } from './shared/openTarget';
import { MIN_PAGE_SIZE, resolvePageSize } from './views/rowPlan';
import type { OpenMode } from './shared/openTarget';
import { t } from './shared/i18n';

export interface BasesPlusSettings {
	/** 뷰에 자체 pageSize 옵션이 없을 때 쓰는 기본 페이지 크기 (묶음 B/F3). */
	defaultPageSize: number;
	/** 내장 Bases 뷰 우클릭 메뉴에 열기 항목을 넣을지 (D21). */
	nativeMenuEnabled: boolean;
	/**
	 * 내장 Bases 뷰에서 열 때의 방식. 내장 뷰에는 우리 뷰 옵션이 없어 이 전역값을 따른다.
	 * 우리 뷰(Plus table)는 자기 뷰 옵션이 우선한다 — 여기 값을 보지 않는다.
	 */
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

	/**
	 * 설정 탭은 **선언형**이다(옵시디언 1.13 의 설정 정의 API). 코어가 이 배열로 화면을 그리고, 이름·설명을
	 * 설정 검색에도 올린다 — 손으로 그리던 `display()` 는 검색에 잡히지 않았다(제출 검사 경고).
	 * `minAppVersion` 이 1.13.4 라 옛 판을 위한 `display()` 는 두지 않는다.
	 *
	 * 문구·저장 키·기본값은 손으로 그리던 때와 글자 그대로다. 값을 읽는 쪽은 코어 기본값
	 * (`this.plugin.settings[키]`)이고, 쓰는 쪽은 아래 `setControlValue` 가 정규화하고 `saveSettings()` 를 거친다.
	 */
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
				/*
				 * 코어 숫자 컨트롤이다 — 뷰 옵션(`Rows per page`)과 같은 1 단위·하한 1 이다. 확정은 칸을 떠날 때·Enter 이고,
				 * 비우면 기본값(50)이 들어간다. 하한보다 작거나 숫자가 아니면 코어가 칸 아래에 알리고 저장하지 않는다.
				 */
				control: {
					type: 'number',
					key: settingKey('defaultPageSize'),
					min: MIN_PAGE_SIZE,
					step: 1,
					defaultValue: DEFAULT_SETTINGS.defaultPageSize,
				},
			},
			// 뷰 옵션에는 설명을 붙일 자리가 없다(공개 `BasesOption` 에 description 필드가 없다) — 한계는 여기 적는다.
			{
				name: t('Calendar tasks'),
				// 한 줄로 둔다 — 이어 붙이면 사전의 원문과 글자가 달라져 번역이 조용히 안 걸린다.
				desc: t(
					'The calendar reads dates written with the Tasks emoji syntax: a done task uses its ✅ date, a cancelled task its ❌ date, and everything else the 📅 due date; an open task that also has a 🛫 start date spans from its start to its due date. Dates written as Dataview inline fields (due::) only show up when the Tasks plugin is installed.'
				),
			},
		];
	}

	/**
	 * 값을 고친다. **코어 기본 구현을 쓰지 않는다** — 그것은 `plugin.saveData()` 를 바로 불러(1.15.0 app.js
	 * `PluginSettingTab.setControlValue`), 열린 뷰에 새 기본값을 알리는 `saveSettings()` 를 건너뛴다.
	 * 저장 전 정규화도 손으로 그리던 때와 같다. 모르는 키는 쓰지 않는다.
	 */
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

/** 설정 키 — `BasesPlusSettings` 의 이름만 받는다. 이름을 바꾸면 여기서 컴파일이 깨진다(저장 키가 곧 data.json 키다). */
function settingKey<K extends keyof BasesPlusSettings>(key: K): K {
	return key;
}
