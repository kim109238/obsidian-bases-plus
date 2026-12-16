import { ColorComponent, Modal, setIcon } from 'obsidian';
import type { App, BasesEntry, BasesPropertyId, BasesViewConfig } from 'obsidian';
import { readEditableValue, readListItems } from './cellEditor';
import { t } from '../shared/i18n';

/**
 * 상태·태그별 막대 색(디자인 확정 8). 색을 만들지 않는다 — **옵시디언 8색 팔레트**를
 * `--bases-plus-series-1`…`-8` 로 감싸 그래프 뷰와 같은 표를 쓴다(8-2). 한 플러그인 안에 색표가 둘이면
 * 같은 값이 뷰마다 다른 색이 된다. 아홉째 자리는 **의미 토큰**(`--text-muted`)이라 여기서도 색을 짓지 않는다
 * (1.1 타임라인-4).
 *
 * 저장 키는 `barColors` 다 — 뷰 config 예약 이름(`order`·`sort`·`limit`·`data`·`groupBy`)을 비껴간다.
 * 겹치면 `.base` 가 통째로 안 열린다(표 뷰 F5 에서 실측된 함정).
 */
export const BAR_COLORS_KEY = 'barColors';
export const COLOR_BY_KEY = 'colorBy';
/** 값에 색이 안 정해졌을 때 막대·칩이 쓰는 색(1.1 공통-2). 위 예약 이름을 비껴간다. */
export const DEFAULT_COLOR_KEY = 'defaultColor';

/** 팔레트 자리 수. 아홉째가 회색이고, 그래프의 파선은 **열째부터** 시작한다(1.1 타임라인-4). */
export const PALETTE_SIZE = 9;

/**
 * 자동 배정 차례 — **회색·주황·초록으로 시작한다**. 상태 이름과 색을 짝지어 두는 사전은
 * 만들지 않는다(볼트마다 상태 어휘가 다르다). 대기·진행·완료 순으로 값이 나오면 카드가 말한 색이 그대로 나온다.
 *
 * **팔레트 번호 자체는 바꾸지 않는다** — 저장된 `.base` 의 색 번호가 뜻을 바꾸면 안 된다. 차례만 다르다.
 */
const AUTO_ORDER = [9, 2, 3, 1, 4, 5, 6, 7, 8];

/**
 * 색 하나. **팔레트 번호(1~9) 또는 사용자가 직접 고른 hex** 다(1.1 공통-3).
 * hex 도 우리가 지은 색이 아니라 사용자가 고른 값이라 "색을 코드에 박지 않는다" 에 걸리지 않는다.
 */
export type BarColor = number | string;

const HEX_PATTERN = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** 목록 자리 → 팔레트 번호. */
export function autoSlot(index: number): number {
	return AUTO_ORDER[index % AUTO_ORDER.length];
}

/**
 * 손으로 고친 `.base` 에서 오므로 관대하게 읽는다(표 뷰 F5 선례). 세 자리 hex 는 여섯 자리로 편다 —
 * `ColorComponent` 뒤의 `input[type=color]` 이 여섯 자리만 받는다(안 펴면 색 선택기가 검정으로 떨어진다).
 */
export function readBarColor(raw: unknown): BarColor | null {
	if (typeof raw === 'string' && raw.charAt(0) === '#') {
		if (!HEX_PATTERN.test(raw)) return null;
		const hex = raw.toLowerCase();

		return hex.length === 4 ? `#${hex.charAt(1)}${hex.charAt(1)}${hex.charAt(2)}${hex.charAt(2)}${hex.charAt(3)}${hex.charAt(3)}` : hex;
	}

	const slot = typeof raw === 'number' ? raw : Number(raw);

	return Number.isFinite(slot) && slot >= 1 && slot <= PALETTE_SIZE ? Math.floor(slot) : null;
}

/** 색 → CSS 값. 팔레트 번호는 변수로, 직접 고른 색은 그 hex 그대로다. 색이 없으면 빈 문자열(선언 제거). */
export function barColorCss(color: BarColor | null): string {
	if (color === null) return '';

	return typeof color === 'number' ? `var(--bases-plus-series-${color})` : color;
}

/** 저장 형태는 `{ 값: 팔레트번호 | hex }`. */
export function readBarColors(config: BasesViewConfig | undefined): Map<string, BarColor> {
	const stored: unknown = config?.get(BAR_COLORS_KEY);
	const out = new Map<string, BarColor>();
	if (!stored || typeof stored !== 'object') return out;

	const record = stored as Record<string, unknown>;

	for (const value of Object.keys(record)) {
		const color = readBarColor(record[value]);
		if (color !== null) out.set(value, color);
	}

	return out;
}

export function saveBarColors(config: BasesViewConfig, colors: Map<string, BarColor>): void {
	const record: Record<string, BarColor> = {};
	colors.forEach((color, value) => {
		record[value] = color;
	});

	config.set(BAR_COLORS_KEY, Object.keys(record).length > 0 ? record : null);
}

/** 기본 색 — `Color by` 를 안 켰거나 값에 색이 없을 때 쓴다. 안 정했으면 `null`(강조색으로 남는다). */
export function readDefaultColor(config: BasesViewConfig | undefined): BarColor | null {
	return readBarColor(config?.get(DEFAULT_COLOR_KEY));
}

export function saveDefaultColor(config: BasesViewConfig, color: BarColor | null): void {
	config.set(DEFAULT_COLOR_KEY, color);
}

/**
 * 값 → 색. **저장된 매핑이 이기고, 없는 값은 목록 자리로 자동 배정한다**(확정 ⓑ — 자동 배정을
 * 초기값으로 깔고 대화상자에서 바꾼다). 켜자마자 색이 있어야 기능이 켜진 것으로 보인다.
 */
export function resolveBarColors(values: string[], saved: Map<string, BarColor>): Map<string, BarColor> {
	const out = new Map<string, BarColor>();

	values.forEach((value, index) => {
		out.set(value, saved.get(value) ?? autoSlot(index));
	});

	// 지금 쿼리에 없는 값도 저장돼 있으면 그대로 남긴다 — 필터를 좁혔다 넓혔을 때 색이 바뀌지 않게.
	saved.forEach((color, value) => {
		if (!out.has(value)) out.set(value, color);
	});

	return out;
}

/**
 * 그 행이 쓸 색. 값이 여럿인 경우(태그가 셋 붙은 노트)는 **목록 위에서부터 처음 일치하는 값**의 색이다 —
 * 목록 순서가 곧 우선순위라 따로 설명할 것이 없다(8-3).
 *
 * @returns 색. 색을 줄 값이 없으면 null 이고, 그때 막대는 기본 색으로 떨어진다(1.1 공통-2).
 */
export function barColorFor(
	entry: BasesEntry,
	property: BasesPropertyId,
	order: string[],
	colors: Map<string, BarColor>
): BarColor | null {
	const items = readListItems(entry, property, readEditableValue(entry, property));
	if (items.length === 0) return null;

	for (const value of order) {
		if (items.indexOf(value) !== -1) return colors.get(value) ?? null;
	}

	// 목록에 없는 값(갱신 직후 새로 생긴 값)은 저장 매핑만 본다 — 없으면 기본 색이다.
	for (const item of items) {
		const found = colors.get(item);
		if (found !== undefined) return found;
	}

	return null;
}

export interface BarColorRequest {
	app: App;
	/** 무엇의 색을 정하는 중인지가 제목이다 — 값 순서 대화상자와 같은 규칙. */
	title: string;
	values: string[];
	colors: Map<string, BarColor>;
	/** 기본 색(1.1 공통-2). 정하지 않았으면 null 이고 막대·칩은 강조색으로 남는다. */
	defaultColor: BarColor | null;
	/** `Color by` 를 켰는가 — 안 켰으면 값 목록이 아니라 그 안내를 낸다. */
	hasProperty: boolean;
	/** 스와치를 누르는 순간 저장한다. 확인 버튼이 있는 화면은 이 플러그인에 하나도 없다(F3). */
	onChange(colors: Map<string, BarColor>): void;
	onDefaultChange(color: BarColor | null): void;
}

const EMPTY_TEXT = 'No values yet. Values appear here once notes in this base use this property.';
const NO_PROPERTY_TEXT = 'Set Color by in view options to give each value its own color.';
/** 색 선택기의 첫 값 — 아직 직접 고른 색이 없을 때 보여 줄 것이 필요하다(코어 캔버스 색 선택기와 같은 값). */
const CUSTOM_SEED = '#000000';

/**
 * 색 대화상자. **표 뷰의 값 순서 대화상자와 같은 어휘**를 쓴다(`.bases-plus-modal-header` + 값 목록) —
 * 값마다 오른쪽에 팔레트 스와치를 놓고 고른 것에 테두리를 준다. 새 컴포넌트를 만들지 않는다(8-3).
 *
 * 맨 위 한 줄이 **기본 색**이다(1.1 공통-2). 색을 고를 자리를 여기 두는 것 말고는 길이 없다 —
 * `BasesOptions` 에 색 타입이 없다(dropdown·file·folder·formula·multitext·property·slider·text·toggle 뿐).
 */
export function openBarColorModal(request: BarColorRequest): Modal {
	const modal = new BarColorModal(request);
	modal.open();

	return modal;
}

class BarColorModal extends Modal {
	private readonly colors: Map<string, BarColor>;
	private defaultColor: BarColor | null;
	private defaultEl: HTMLElement | null = null;
	private listEl: HTMLElement | null = null;

	constructor(private readonly request: BarColorRequest) {
		super(request.app);
		this.colors = new Map(request.colors);
		this.defaultColor = request.defaultColor;
	}

	onOpen(): void {
		this.modalEl.addClass('bases-plus-modal');
		this.modalEl.addClass('bases-plus-bar-color-modal');
		this.modalEl.setAttr('aria-label', this.request.title);

		const { contentEl } = this;
		contentEl.empty();

		const headerEl = contentEl.createDiv({ cls: 'bases-plus-modal-header' });
		headerEl.createDiv({ cls: 'bases-plus-modal-title', text: this.request.title });

		const actionsEl = headerEl.createDiv({ cls: 'bases-plus-modal-actions' });
		const resetEl = actionsEl.createEl('button', {
			cls: 'bases-plus-modal-action',
			attr: { type: 'button', 'aria-label': t('Reset colors') },
		});
		setIcon(resetEl.createSpan({ cls: 'bases-plus-modal-action-icon' }), 'lucide-rotate-ccw');
		resetEl.createSpan({ text: t('Reset colors') });
		resetEl.addEventListener('click', () => this.reset());

		// 기본 색은 값 목록 **밖**이다 — 목록이 길어 스크롤해도 이 줄은 남아야 한다.
		this.defaultEl = contentEl.createDiv({ cls: 'bases-plus-bar-color-default' });
		this.listEl = contentEl.createDiv({ cls: 'bases-plus-bar-color-list' });
		this.renderDefault();
		this.renderItems();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	/** 저장된 매핑과 기본 색을 지우고 자동 배정·강조색으로 돌아간다. */
	private reset(): void {
		this.colors.clear();
		this.defaultColor = null;
		this.request.onChange(new Map());
		this.request.onDefaultChange(null);
		this.renderDefault();
		this.renderItems();
	}

	private choose(value: string, color: BarColor): void {
		this.colors.set(value, color);
		this.request.onChange(new Map(this.colors));
		this.renderItems();
	}

	private chooseDefault(color: BarColor | null): void {
		this.defaultColor = color;
		this.request.onDefaultChange(color);
		this.renderDefault();
	}

	private renderDefault(): void {
		const rowEl = this.defaultEl;
		if (!rowEl) return;

		rowEl.empty();
		rowEl.addClass('bases-plus-bar-color-item');
		rowEl.createDiv({ cls: 'bases-plus-bar-color-label', text: t('Default color') });

		const swatchesEl = rowEl.createDiv({ cls: 'bases-plus-bar-color-swatches' });

		// 첫 칸은 "정하지 않음" 이다 — 누르면 지금까지처럼 강조색으로 돌아간다.
		const accentEl = this.swatch(swatchesEl, t('Accent color'), 'var(--color-accent)', this.defaultColor === null);
		accentEl.setAttr('data-slot', 'accent');
		accentEl.addEventListener('click', () => this.chooseDefault(null));

		this.palette(swatchesEl, this.defaultColor, (color) => this.chooseDefault(color));
		this.custom(swatchesEl, this.defaultColor, (color) => this.chooseDefault(color));
	}

	private renderItems(): void {
		const listEl = this.listEl;
		if (!listEl) return;

		listEl.empty();

		if (!this.request.hasProperty) {
			listEl.createDiv({ cls: 'bases-plus-bar-color-empty', text: t(NO_PROPERTY_TEXT) });
			return;
		}

		if (this.request.values.length === 0) {
			listEl.createDiv({ cls: 'bases-plus-bar-color-empty', text: t(EMPTY_TEXT) });
			return;
		}

		this.request.values.forEach((value, index) => {
			const itemEl = listEl.createDiv({ cls: 'bases-plus-bar-color-item' });
			itemEl.setAttr('data-value', value);
			itemEl.createDiv({ cls: 'bases-plus-bar-color-label', text: value });

			const swatchesEl = itemEl.createDiv({ cls: 'bases-plus-bar-color-swatches' });
			const current = this.colors.get(value) ?? autoSlot(index);

			this.palette(swatchesEl, current, (color) => this.choose(value, color));
			this.custom(swatchesEl, current, (color) => this.choose(value, color));
		});
	}

	private palette(swatchesEl: HTMLElement, current: BarColor | null, onPick: (color: BarColor) => void): void {
		renderPaletteSwatches(swatchesEl, current, onPick);
	}

	private custom(swatchesEl: HTMLElement, current: BarColor | null, onPick: (color: BarColor) => void): void {
		renderCustomSwatch(swatchesEl, current, onPick);
	}

	private swatch(swatchesEl: HTMLElement, label: string, paint: string, selected: boolean): HTMLElement {
		return renderSwatch(swatchesEl, label, paint, selected);
	}
}

/**
 * 색 고르기 한 줄 — **팔레트 아홉 + 직접 고르기**. 막대 색 대화상자(타임라인·달력)와 칸반 열 색 줄이 이 함수들을 함께 쓴다 —
 * 세 뷰의 색 고르기가 같은 모양·같은 저장 형태(팔레트 번호 또는 hex)다.
 */
export function renderPaletteSwatches(swatchesEl: HTMLElement, current: BarColor | null, onPick: (color: BarColor) => void): void {
	for (let slot = 1; slot <= PALETTE_SIZE; slot++) {
		const swatchEl = renderSwatch(swatchesEl, t('Color {{index}}', { index: slot }), barColorCss(slot), current === slot);
		swatchEl.setAttr('data-slot', String(slot));
		swatchEl.addEventListener('click', () => onPick(slot));
	}
}

/**
 * 직접 고르는 색(1.1 공통-3). `ColorComponent` 는 공개 클래스이고 그 안의 `input[type=color]` 은
 * **`change` 에서만** 값을 낸다(설치본 1.13.7 실측) — 색을 끄는 동안 `.base` 를 매번 쓰지 않는다.
 *
 * 아직 직접 고른 색이 없으면 검정을 씌워 둔다 — 코어 캔버스 색 선택기가 쓰는 방식 그대로다.
 */
export function renderCustomSwatch(swatchesEl: HTMLElement, current: BarColor | null, onPick: (color: BarColor) => void): HTMLElement {
	const hex = typeof current === 'string' ? current : null;
	const customEl = swatchesEl.createDiv({ cls: 'bases-plus-bar-color-custom' });
	customEl.setAttr('aria-label', t('Custom color'));
	customEl.toggleClass('is-selected', hex !== null);

	new ColorComponent(customEl).setValue(hex ?? CUSTOM_SEED).onChange((value) => {
		const color = readBarColor(value);
		if (color !== null) onPick(color);
	});

	return customEl;
}

export function renderSwatch(swatchesEl: HTMLElement, label: string, paint: string, selected: boolean): HTMLElement {
	const swatchEl = swatchesEl.createEl('button', {
		cls: 'bases-plus-bar-color-swatch',
		attr: { type: 'button', 'aria-label': label },
	});
	swatchEl.setCssStyles({ backgroundColor: paint });
	swatchEl.toggleClass('is-selected', selected);

	return swatchEl;
}
