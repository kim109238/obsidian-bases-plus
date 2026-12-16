import { Modal, WorkspaceLeaf } from 'obsidian';
import type { App, Editor, HoverPopover, KeymapContext, MarkdownFileInfo, TFile } from 'obsidian';
import type { OpenMode } from './openTarget';
import { t } from './i18n';

/**
 * 모달 안에서 네이티브 편집기를 그대로 띄운다(D4 확정 — 리프 임베드 + 폴백).
 *
 * **편집기 머리띠(`.view-header`)를 감추지 않는다**(0828 개정). 그 안에 더보기 메뉴·고칠 수 있는 제목·
 * 읽기 전환이 들어 있고, 감추면 모달이 편집 화면과 달라진다. 우리 머리띠를 따로 그리던 것은 그래서 없앴다.
 * 근거는 [[디자인- 모달·테이블 UI 기준#A1. 통일 규칙]].
 *
 * **이 파일이 비공개 API 접근을 전부 격리한다. 다른 곳에 늘리지 않는다.**
 * 1. `createDetachedLeaf()` — `WorkspaceLeaf` 생성자가 `obsidian.d.ts` 에 없다. 캐스팅 1지점.
 * 2. `ModalEditorInfo.getMode()` — `MarkdownFileInfo`(d.ts:3954)에 없는데 코어 커맨드 래퍼가 부른다. 비공개 계약 1지점.
 * 3. `readPropertiesInDocument()` — `Vault.getConfig` 가 공개 타입이 아니다. 안내 문구용 읽기 전용.
 * 4. `NoteModal.onEscapeKey()` — 코어 `Modal` 이 생성자에서 Esc 를 묶는 메서드다. d.ts 에 없다. 덮어쓰기 1지점.
 *
 * 넷 다 실패해도 예외가 밖으로 나가지 않는다 — 1번이 실패하면 호출부가 새 탭으로 폴백하고,
 * 2번이 거절당하면 슬래시 커맨드만 예전처럼 동작하며, 3번이 실패하면 안내를 생략하고,
 * 4번 이름이 바뀌면 덮어쓰기가 안 불려 Esc 가 예전처럼(가짜 Esc 에도) 닫을 뿐이다.
 */
export interface NoteModalAction {
	mode: OpenMode;
	/** 툴팁·스크린리더용 전체 문구. 코어 `addAction` 이 이 값을 aria-label 로도 단다(app.js 오프셋 1056664). */
	label: string;
	icon: string;
}

type PropertiesInDocument = 'visible' | 'hidden' | 'source';

/**
 * 분리된 leaf 의 뷰에서 우리가 빌려 쓰는 것들. 전부 능력으로 확인한다 — `MarkdownView` 로 좁히면
 * `.base` 처럼 다른 뷰를 여는 경우가 통째로 막히고, 팝아웃 창에서는 `instanceof` 도 거짓이 된다.
 */
interface ModalLeafView {
	containerEl?: HTMLElement;
	addAction?(icon: string, title: string, callback: (evt: MouseEvent) => unknown): HTMLElement;
	editor?: Editor;
	file?: TFile | null;
	getMode?(): string;
}

/**
 * 포커스가 여기 있을 때는 커맨드 대상을 넘기지 않는다. 코어는 같은 판정을 커맨드 래퍼 안에서 하는데
 * (app.js 오프셋 3048288) 그 블록이 `instanceof MarkdownView` 로 감싸여 있어 **우리 어댑터는 그냥 통과한다**.
 * 그대로 두면 제목을 고치는 중에 슬래시 커맨드가 본문에 써진다.
 */
const COMMAND_GUARD_SELECTOR = '.inline-title, .view-header-title, .metadata-container';

/**
 * @returns 모달을 실제로 띄웠으면 true. false 면 호출부가 폴백(새 탭)으로 내려가야 한다.
 *   실패를 모달을 연 뒤가 아니라 열기 전에 판정해, 깨진 모달이 잠깐 보이는 일이 없게 했다.
 */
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
		// 껍데기(닫기 X 자리)는 값 순서 대화상자와 공유한다 — 크기와 머리띠 처리만 이쪽이 따로 정한다.
		this.modalEl.addClass('bases-plus-modal');
		this.modalEl.addClass('bases-plus-note-modal');
		// 표식은 body 직속인 **컨테이너**에 단다 — 코어가 이 뒤에 붙이는 툴바 메뉴·팝오버를 CSS 가 형제로 잡아
		// 모달 위로 올린다(styles.css 의 `.bases-plus-note-modal-container ~` 규칙). 모달 본체에 달면 형제가 아니다.
		this.containerEl.addClass('bases-plus-note-modal-container');
		// `setTitle()` 은 쓰지 않는다 — 제목은 편집기 머리띠가 그린다. 그래도 접근성 이름은 남긴다.
		this.modalEl.setAttr('aria-label', this.file.basename);

		const { contentEl } = this;
		contentEl.empty();

		// 편집기는 그대로 옮겨 붙인다. 머리띠·본문·속성 편집기·단축키가 전부 따라온다.
		contentEl.createDiv({ cls: 'bases-plus-modal-leaf' }).appendChild(this.viewEl);
		// 안내는 편집기 **아래** 띠다. 위에 두면 첫 줄이 안내가 되어 닫기 X 가 그 글자 위에 앉는다.
		this.renderPropertiesNotice(contentEl);

		this.addPromotionActions();
		this.watchEditorFocus();
	}

	onClose(): void {
		this.releaseActiveEditor();
		this.unwatchEditorFocus();
		// **leaf 를 먼저 뗀다.** 상자를 먼저 비우면 편집기가 자기 DOM 이 사라진 뒤에 정리 코드를 돈다
		// (팝업이 떠 있을 때 그 자리에서 예외가 날 수 있다). 참조 구현도 이 순서다.
		detachQuietly(this.leaf);
		this.contentEl.empty();
	}

	/**
	 * **사람이 누른 Esc 로만 닫는다**(1.2 — 쓰는 중에 모달이 저절로 닫히던 결함).
	 *
	 * 코어 키맵은 window 캡처 keydown 을 진짜 입력인지 보지 않고 맨 위 스코프에 넘기고(1.15.1 app.js 오프셋
	 * 1129724·1130669), 코어 `Modal` 은 생성자에서 Esc 를 이 메서드에 묶는다(오프셋 1196606). 그래서 다른
	 * 플러그인이 자기 팝업을 닫으려고 문서에 쏜 가짜 Esc 가 이 모달을 닫았다 — Datepicker 는 커서가 날짜에
	 * 서거나 떠날 때, 자기 날짜 커맨드를 쓸 때마다 50ms 뒤 문서에 Esc 를 쏜다. 탭에서는 받을 모달이 없어 안 드러난다.
	 *
	 * 진짜 Esc 는 코어 처리에 그대로 넘긴다. 키맵이 부르는 모양(`func(evt, ctx)`)대로 인자를 다 넘기고 반환값을
	 * 돌려준다 — 키맵은 false 를 받으면 기본 동작과 전파를 막는다(오프셋 1130669).
	 * 편집기 안 제안 목록(`[[`·슬래시·날짜)이 떠 있을 때의 Esc 는 애초에 여기까지 오지 않는다 — 제안 목록은 열 때
	 * 자기 스코프를 키맵 맨 위에 올리고(오프셋 1599528) Esc 에 false 를 돌려줘 키맵이 거기서 멈춘다(오프셋 1599141).
	 * 이 메서드를 부르는 것은 코어뿐이라, 코어 쪽 이름이 바뀌면 여기는 아예 안 불린다(그때는 예전 동작).
	 */
	onEscapeKey(evt: KeyboardEvent, ctx: KeymapContext): unknown {
		if (!evt.isTrusted) return;

		const core = (Modal.prototype as unknown as { onEscapeKey?: (evt: KeyboardEvent, ctx: KeymapContext) => unknown }).onEscapeKey;
		return core?.call(this, evt, ctx);
	}

	/**
	 * 새 탭·새 창 승격(F6)을 **코어 액션 묶음 안에** 넣는다. 더보기 버튼 왼쪽에 코어 버튼과 같은 모양으로 선다.
	 * `addAction` 은 `prepend` 라(app.js 오프셋 1083488) 뒤에서부터 넣어야 화면 순서가 탭·새 창이 된다.
	 */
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

		// 설정 값 이름도 화면 언어를 따른다 — 사용자는 설정 화면에서 옮겨진 말(숨김·원본)을 봤다.
		const label = setting === 'hidden' ? t('Hidden') : t('Source');

		contentEl.createDiv({
			cls: 'bases-plus-modal-notice',
			text: t(
				'Property editing is unavailable here because "Properties in document" is set to "{{setting}}". Change it to "Visible" in Settings and then Editor.',
				{ setting: label }
			),
		});
	}

	// ── 커맨드 대상 넘기기(모달-2) ────────────────────────────────────────────────

	/**
	 * 코어는 편집기 커맨드의 대상을 **오직 `workspace.activeEditor` 한 곳에서** 구한다
	 * (app.js 오프셋 3048288 의 `addCommand`). 그 값은 접근자이고(오프셋 2861716) setter 가
	 * `MarkdownView` 인스턴스를 거부하므로, 우리 편집기 자신을 넣을 수는 없고 얇은 대리 객체를 넣는다.
	 * 코어 호버 팝오버가 같은 문제를 같은 방법으로 푼다.
	 *
	 * 붙였다 떼는 이유 — 계속 물고 있으면 모달에 포커스가 없을 때도 배경 탭의 커맨드가 모달로 샌다.
	 */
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
		// 편집기 안에서 안으로 옮겨 가는 중이면 곧 focusin 이 뒤따른다 — 그때 다시 판정한다.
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
			// 남의 것을 지우지 않는다. null 로 되돌리면 접근자가 다시 활성 탭의 편집기를 돌려준다.
			if (this.editorInfo && this.app.workspace.activeEditor === this.editorInfo) {
				this.app.workspace.activeEditor = null;
			}
		} catch (error) {
			console.error('Bases Plus: restoring the previous editor target failed.', error);
		}
	}
}

/**
 * 코어 커맨드 래퍼가 대상에게 요구하는 최소 모양. `app`·`file`·`editor` 는 공개 인터페이스가 요구하고,
 * `getMode()` 는 **래퍼만 부르는 비공개 계약**이다(읽기 모드에서 안 도는 커맨드를 가르는 자리).
 */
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

	/** 못 읽으면 편집 모드로 본다 — 그래야 커맨드가 막히지 않는다(읽기 전용 뷰는 애초에 editor 가 없다). */
	getMode(): string {
		return typeof this.view.getMode === 'function' ? this.view.getMode() : 'source';
	}
}

/**
 * 워크스페이스에 붙지 않는 leaf 를 만든다. 공개 API 의 leaf 생성 메서드는 전부 워크스페이스에 붙어
 * 탭·창이 되므로 모달에는 쓸 수 없다(스파이크 판정 ③).
 */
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

/** 팝아웃 창은 realm 이 달라 `instanceof` 가 거짓이 된다 — 능력으로 판별한다(tableView 와 같은 이유). */
function isInside(target: EventTarget | null, selector: string): boolean {
	const candidate = target as { closest?(selector: string): unknown } | null;

	return !!candidate && typeof candidate.closest === 'function' && !!candidate.closest(selector);
}

/** 값을 못 읽으면 null — 안내를 띄우지 않을 뿐 모달은 정상 동작한다. 기본값은 'visible' 이다. */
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
