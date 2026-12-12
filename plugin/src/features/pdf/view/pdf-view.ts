import { Component, FileView, MarkdownRenderer, Menu, Notice, Platform, Scope, setIcon, type TFile, type ViewStateResult, type WorkspaceLeaf } from 'obsidian'
import { mount, unmount } from 'svelte'
import type OxidianPlugin from '../../../main'
import type { PdfLayout, PdfThemeMode } from '../../../settings/settings'
import type { FallbackView } from '../../../shared/view-switch'
import { openLink } from '../../../shared/open-link'
import { syncOf, watchSync } from '../../../shared/sync-notice'
import type { ParsedDrawing } from '../../drawings/format'
import type { DrawingElement } from '../../drawings/model'
import { mountDrawing } from '../../drawings/mount'
import { DrawingSession, drawingOptions, registerShortcuts, type DrawingBackground, type DrawingCamera, type DrawingHost } from '../../drawings/session.svelte'
import type { Tool } from '../../drawings/tools'
import { pdfPathForCompanion } from '../core/companion'
import { displaySize, elementToCanvas, rectToDisplay, toUser, visibleBox, type DisplayBox } from '../core/coords'
import { findInPages } from '../core/find'
import { parseTarget } from '../core/link'
import type { Companion, HighlightAnnotation, PageGeometry, PdfTarget, UserRect } from '../core/types'
import { PageLayer } from '../render/page-layer'
import { hasCovers } from '../render/page-marks'
import { matchRects, pageText, PageTexts, selectionRange } from '../render/page-text'
import { parseColour, type ThemeColours } from '../render/paper'
import { acquireDocument, documentKey, loadPdfLib, openPdf, PdfPasswordCancelled, readGeometries, readMetadata, readOutline, releaseDocument, resolveDestination, type OutlineEntry } from '../render/pdfjs'
import type { PdfDocument, PdfJsLib } from '../render/pdfjs-types'
import { CompanionStore, type CompanionSource } from '../store/companion-store.svelte'
import { fingerprintOf } from '../store/fingerprint'
import { openCompanionAsMarkdown } from '../store/pair'
import { arrange, inkOnCanvas, isInk, pageOfNew, samePages, storedFrom, type Arrangement, type Shown } from './canvas-elements'
import { PdfControls } from './controls.svelte'
import { selectTextTool, ZoomArea } from './host-tools'
import { bareKey } from './keys'
import { PdfSidebarSource } from './pdf-sidebar-source.svelte'
import { mountSidebar, type SidebarHandle } from './sidebar/mount'
import type { OutlineItem, SidebarBookmark } from './sidebar/source'
import PdfControlsView from './PdfControls.svelte'
import PdfZoomLabelView from './PdfZoomLabel.svelte'
import { boxAround, targetPlace, type TargetPlace } from './targets'
import { loadMemory, saveMemory, type PdfFit, type PdfViewMemory } from './view-memory'
import { watch } from './watch.svelte'

/*
	──────────────────────────────
	          The PDF view
	──────────────────────────────
	Oxidian's view of a `.pdf` (`oxidian-pdf`): the drawing editor, with the PDF's pages as its background
	(`render/page-layer.ts`) and the PDF's companion note as its drawing (`store/companion-store.svelte.ts`):
	ink is converted between each page's user space and the canvas (`canvas-elements.ts`), and the PDF's own
	kinds (highlights, cleared areas) are drawn by the page layer. The page field, zoom and find are at the top,
	and a display menu (layout, fit, the page look, the view's turn, *Room to write*); the page sidebar
	(`sidebar/`, fed by `pdf-sidebar-source.svelte.ts`) is the first item of the pane's row. Opening a PDF
	never writes anything.

	→ KEY: the editor's host contract (`DrawingHost.background`, `hostTools`, `hiddenTools`, `paperAt`,
	  `created`, `attachTargets`; the session's `setCamera`, `fitBox` and `activeTool`) is what puts the pages
	  under it and lets the view move its camera.
	→ GOTCHA: when writing beside a page grows its slot so far that pages MOVE (writing below a page in a
	  column, between two pages of a spread), the editor is given the drawing again with the pages' elements
	  in their new places, and that clears its undo history: the editor has no way yet to move elements
	  while keeping it. Writing in a column's side margins (the common case) moves no page and keeps it.
	→ GOTCHA: the page field and the display button are placed inside the editor's own top corners (found by
	  class), and the zoom label replaces the editor's own, as the editor has no slot for a host's controls.
*/

export const pdfViewType = 'oxidian-pdf'

/** What the view needs from the view switch. */
export interface PdfViewModes {
	/** Opens the leaf's PDF in Obsidian's own viewer, and remembers that for the pane. */
	openOriginal(leaf: WorkspaceLeaf): void
}

/** Drawing tools that have no place on a PDF (charts, plots, mind maps, tables, pictures, icons, frames). */
const hiddenTools: Tool[] = ['chart', 'plot', 'mindmap', 'table', 'image', 'icon', 'frame']

/** Passwords that opened PDFs this session, by path. Kept in memory only, never saved. */
const passwords = new Map<string, string>()

/** Points to world units at "actual size": 100% is 96 dpi, and a point is 1/72 inch. */
const actualSize = 96 / 72

/** The editor's own zoom limits (10–800% of a world unit per pixel), so a fit it clamps isn't taken for zooming by hand. */
const minZoom = 0.1
const maxZoom = 8

/** Room left around a page when fitting it (screen pixels). */
const fitPadding = 24

/** A PDF opened in the view. */
interface Opened {
	key: string
	file: TFile
	doc: PdfDocument
	layer: PageLayer
	geometries: PageGeometry[]
	/** Each page's slot and matrix, for the geometries, the view's turn and the writing beside the pages. */
	arrangement: Arrangement
	stopGeometry: () => void
	/** Each page's text, read once (find, links' `selection=`, quotes placed again). */
	texts: PageTexts
	store: CompanionStore
	source: CompanionSource
	/** Stops following the store. */
	unfollow: () => void
	/** The PDF's outline, read once when the sidebar or a bookmark first asks. */
	outline: Promise<OutlineItem[]> | null
	/** The PDF's title and author, for source labels. */
	meta: { title?: string; author?: string }
}

/** Where this device keeps the sidebar's width and whether it's shown (every PDF the same). */
const sidebarMemoryKey = 'oxidian-pdf-sidebar'

export class PdfView extends FileView implements FallbackView {
	releasedTo: string | null = null
	navigation = true
	#session: DrawingSession
	#status: HTMLElement
	#editor: HTMLElement
	#unmountEditor: (() => void) | null = null
	#unmountControls: (() => void) | null = null
	#controls: PdfControls
	#zoomArea: ZoomArea
	#opened: Opened | null = null
	/** Counts loads, so a slow one that's been overtaken drops its result. */
	#loads = 0
	#memory: PdfViewMemory | null = null
	/** A place asked for by a link before the pages were there. */
	#pendingTarget: PdfTarget | null = null
	#backgroundEl: HTMLElement | null = null
	#camera: DrawingCamera = { x: 0, y: 0, zoom: 1 }
	#size = { width: 0, height: 0 }
	/** The zoom the current fit set; a different zoom means the person zoomed by hand. */
	#fitZoom: number | null = null
	/** The fit still has to be applied once the editor has a size. */
	#fitPending = false
	#matches: { page: number; rects: UserRect[] }[] = []
	#searches = 0
	#press: { x: number; y: number } | null = null
	/** What the editor was given for each ink annotation (`canvas-elements.ts`). */
	#shown = new Map<string, Shown>()
	/** The read-only notice was shown for this PDF. */
	#saidReadOnly = false
	/** The page sidebar (pages, outline, bookmarks, notes), and what it reads. */
	#sidebarEl: HTMLElement
	#sidebar: SidebarHandle | null = null
	#sidebarSource: PdfSidebarSource

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: OxidianPlugin,
		private modes: PdfViewModes
	) {
		super(leaf)
		this.#controls = new PdfControls({
			goTo: (page) => this.#goTo(page, null),
			search: (query) => void this.#search(query),
			step: (by) => this.#step(by),
			findClosed: () => this.#search(''),
			actualSize: () => this.#zoomTo(actualSize),
			zoomMenu: (e) => this.#zoomMenu(e),
			back: () => this.#zoomArea.back(),
			showOriginals: (on) => this.#showOriginals(on)
		})
		this.#zoomArea = new ZoomArea({
			marquee: (box) => this.#opened?.layer.setMarquee(box),
			fit: (box) => this.#session.fitBox?.(box, 0),
			camera: () => this.#camera,
			setCamera: (camera) => this.#setCamera(camera),
			canGoBack: (can) => (this.#controls.canGoBack = can)
		})
		// The editor's background: the open document's pages, whichever that is (a pane shows one PDF after another).
		const background: DrawingBackground = {
			mount: (el) => {
				this.#backgroundEl = el
				this.#opened?.layer.mount(el)
			},
			view: (camera, size) => this.#cameraMoved(camera, size),
			unmount: () => {
				this.#opened?.layer.unmount()
				this.#backgroundEl = null
			}
		}
		const host: DrawingHost = {
			renderText: (el, text) => this.#renderText(el, text),
			openLink: (href, newTab) => openLink(this.app, href, this.file?.path ?? '', newTab),
			loadView: () => this.#savedView(),
			saveView: (view) => this.#remember(view),
			background,
			hostTools: [this.#zoomArea.tool, selectTextTool],
			hiddenTools,
			// (Reads `controls.paper`, so the elements take their colours again when the pages' paper changes.)
			paperAt: (x, y) => {
				void this.#controls.paper
				return this.#opened?.layer.paperAt(x, y) ?? null
			},
			created: (el) => this.#created(el),
			attachTargets: () => this.#attachTargets()
		}
		this.#session = new DrawingSession(host, (drawing) => this.#changed(drawing))
		this.#session.options = this.#options()
		this.scope = new Scope(this.app.scope)
		registerShortcuts(this.scope, this.#session, this.app.scope)
		this.scope.register(['Mod'], 'f', () => {
			this.#controls.openFind()
			return false
		})
		this.#sidebarSource = new PdfSidebarSource({
			goTo: (page, y) => this.#goTo(page, y ?? null),
			goToTarget: (note) => {
				this.#pendingTarget = note.target
				void this.#applyPending()
			},
			outline: () => this.#outline(),
			renderThumbnail: (page, canvas, width) => this.#renderThumbnail(page, canvas, width),
			placeInView: () => this.#placeInView(),
			pageTop: (page) => {
				const geometry = this.#opened?.geometries[page - 1]
				return geometry ? visibleBox(geometry)[3] : 0
			},
			topOf: (page, rect) => this.#topOf(page, rect),
			linkpath: () => (this.file ? this.app.metadataCache.fileToLinktext(this.file, '', false) : ''),
			labelMeta: () => ({ template: this.plugin.settings.data.pdf.sourceLabel, ...(this.#opened?.meta ?? {}), file: this.file?.name ?? '' }),
			coreBookmark: (change, bookmark) => this.#coreBookmark(change, bookmark)
		})
		// Bookmark here (the design's Ctrl/Cmd+Shift+B).
		this.scope.register(['Mod', 'Shift'], 'b', () => {
			this.#sidebarSource.addBookmark()
			return false
		})
		this.#status = this.contentEl.createDiv({ cls: 'oxidian-pdf-status' })
		// (First in the row that holds the pages: the sidebar's column, or its drawer over them.)
		this.#sidebarEl = this.contentEl.createDiv()
		this.#editor = this.contentEl.createDiv({ cls: 'oxidian-pdf-editor' })
	}

	getViewType(): string {
		return this.releasedTo ?? pdfViewType
	}

	getIcon(): string {
		return 'lucide-file-text'
	}

	getDisplayText(): string {
		return this.file?.basename ?? 'PDF'
	}

	canAcceptExtension(extension: string): boolean {
		return extension === 'pdf'
	}

	/** A companion note opened here (`store/pair.ts` sends it) shows its PDF. */
	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const path = (state as { file?: unknown } | null)?.file
		const pdf = typeof path === 'string' ? pdfPathForCompanion(path) : null
		if (pdf && this.app.vault.getFileByPath(pdf)) state = { ...(state as object), file: pdf }
		return super.setState(state, result)
	}

	async onOpen(): Promise<void> {
		// (The drawing view's class too: the same editor, so the same pane layout and phone spacing.)
		this.contentEl.addClass('oxidian-drawing-view', 'oxidian-pdf-view')
		this.#unmountEditor = mountDrawing(this.#editor, this.#session, 'edit')
		this.#placeControls()
		this.#mountSidebar()
		this.register(watchSync(syncOf(this.plugin), (notice) => (this.#session.syncNotice = notice)))
		// Text is selected only with *Select text*: its presses reach the pages' text layer.
		this.register(watch(() => this.#session.activeTool, (tool) => this.#opened?.layer.setTextSelection(tool === selectTextTool.id)))
		this.registerEvent(
			this.app.vault.on('modify', (file) => {
				if (file === this.file) void this.#load(this.file)
			})
		)
		this.registerEvent(this.app.workspace.on('css-change', () => this.#applyLook()))
		this.register(
			this.plugin.settings.onChange(() => {
				this.#session.options = this.#options()
				this.#applyLook()
			})
		)
		this.registerDomEvent(this.#editor, 'pointerdown', (e) => (this.#press = { x: e.clientX, y: e.clientY }), { capture: true })
		this.registerDomEvent(this.#editor, 'click', (e) => this.#clicked(e), { capture: true })
		this.registerDomEvent(this.#editor, 'pointermove', (e) => this.#editor.toggleClass('is-over-link', !!this.#linkUnder(e)))
		// The view's own keys, heard before the editor, which stops every key that reaches it.
		this.registerDomEvent(this.#editor, 'keydown', (e) => this.#key(e, true), { capture: true })
		this.registerDomEvent(this.#editor, 'keyup', (e) => this.#key(e, false), { capture: true })
		this.registerDomEvent(window, 'blur', () => this.#opened?.layer.setUncovered(this.#controls.uncovered))
	}

	async onClose(): Promise<void> {
		await this.#close()
		this.#sidebar?.destroy()
		this.#sidebar = null
		this.#unmountControls?.()
		this.#unmountControls = null
		this.#unmountEditor?.()
		this.#unmountEditor = null
	}

	async onLoadFile(file: TFile): Promise<void> {
		await super.onLoadFile(file)
		this.#memory = loadMemory(this.app, file.path)
		this.#zoomArea.clear()
		this.#saidReadOnly = false
		await this.#load(file)
	}

	async onUnloadFile(file: TFile): Promise<void> {
		// Text still being typed belongs in the save made now.
		this.#session.finishTyping?.()
		await this.#close()
		await super.onUnloadFile(file)
	}

	async onRename(file: TFile): Promise<void> {
		await super.onRename(file)
		if (file === this.file) this.#session.path = file.path
	}

	/** A link's place (`#page=`, `&rect=`, `&selection=`, `&id=`) moves the view there, over where this device last looked. */
	setEphemeralState(state: unknown): void {
		super.setEphemeralState(state)
		const subpath = (state as { subpath?: unknown } | null)?.subpath
		if (typeof subpath !== 'string' || !subpath.replace(/^#/, '')) return
		const target = parseTarget(subpath)
		if (target.page === undefined && !target.id) return
		this.#pendingTarget = target
		void this.#applyPending()
	}

	onPaneMenu(menu: Menu, source: string): void {
		menu.addItem((item) =>
			item
				.setTitle('Open in Obsidian’s viewer')
				.setIcon('lucide-file-text')
				.setSection('pane')
				.onClick(() => this.modes.openOriginal(this.leaf))
		)
		menu.addItem((item) =>
			item
				.setTitle('Open companion note as Markdown')
				.setIcon('lucide-file-pen-line')
				.setSection('pane')
				.onClick(() => this.file && openCompanionAsMarkdown(this.app, this.file))
		)
		super.onPaneMenu(menu, source)
	}

	/* ── Opening ─────────────────────────────────────────────────────────── */

	/** Opens the file's PDF (again, when it changed), showing what's happening while it can't. */
	async #load(file: TFile): Promise<void> {
		const load = ++this.#loads
		const current = () => load === this.#loads && this.file === file
		const key = documentKey(file.path, file.stat.size, file.stat.mtime)
		if (this.#opened?.key === key) return

		// A file on demand that isn't on this device yet: download it (sync asks the same way for embeds).
		const engine = this.plugin.sync?.engine
		const placeholder = engine?.placeholderOf(file.path)
		if (engine && placeholder) {
			this.#showStatus(`Downloading… (${megabytes(placeholder.size)})`)
			if (!(await engine.downloadNow(file.path))) {
				if (current()) this.#showStatus('This PDF isn’t on this device yet, and it couldn’t be downloaded. It downloads when you’re online again.', [['Try again', () => void this.#load(file)]])
				return
			}
			if (current()) await this.#load(file)
			return
		}

		let lib: PdfJsLib
		try {
			lib = await loadPdfLib()
		} catch (error) {
			this.#showStatus(error instanceof Error ? error.message : String(error))
			return
		}
		if (!current()) return
		this.#showStatus('Opening…')
		const bytes = new Uint8Array(await this.app.vault.readBinary(file))
		if (!current()) return
		if (!bytes.length) {
			this.#showStatus('This PDF is empty.')
			return
		}

		let doc: PdfDocument
		try {
			doc = await acquireDocument(key, () =>
				openPdf(lib, bytes, {
					known: passwords.get(file.path),
					password: (wrong) => this.#askPassword(wrong),
					unlocked: (password) => passwords.set(file.path, password)
				})
			)
		} catch (error) {
			if (!current()) return
			if (error instanceof PdfPasswordCancelled) this.#showStatus('This PDF is protected by a password.', [['Enter the password', () => void this.#load(file)]])
			else {
				console.error(`[Oxidian] PDFs: ${file.path} could not be opened`, error)
				this.#showStatus(`This PDF couldn’t be opened: ${error instanceof Error ? error.message : String(error)}`)
			}
			return
		}
		if (!current()) {
			releaseDocument(key)
			return
		}
		await this.#show(lib, doc, key, file)
	}

	/** Puts an opened document under the editor, and its companion note's annotations on it. */
	async #show(lib: PdfJsLib, doc: PdfDocument, key: string, file: TFile): Promise<void> {
		await this.#close()
		const layer = new PageLayer(lib, doc, {
			mode: this.#mode(),
			theme: this.#theme(),
			keepPictures: this.plugin.settings.data.pdf.keepPictures,
			mobile: Platform.isMobile,
			onPage: (page) => {
				this.#controls.page = page
				this.#sidebarSource.currentPage = page
			}
		})
		const texts = new PageTexts(doc.numPages, async (page) => pageText(await layer.textContent(page)))
		const source: CompanionSource = {
			fingerprint: () => this.#fingerprint(file),
			pageCount: () => doc.numPages,
			texts: () => texts,
			say: (message) => new Notice(message)
		}
		const store = CompanionStore.open(this.app, file, source)
		const opened: Opened = { key, file, doc, layer, geometries: [], arrangement: { slots: [], matrices: [] }, stopGeometry: () => {}, texts, store, source, unfollow: () => {}, outline: null, meta: {} }
		this.#opened = opened
		try {
			opened.stopGeometry = await readGeometries(doc, (geometries) => {
				opened.geometries = geometries
				if (this.#opened === opened) this.#layout()
			})
			await store.ready
			// (A store another pane had open read the note before this PDF changed: it checks it again.)
			await store.pdfChanged()
		} catch (error) {
			console.error('[Oxidian] PDFs: the PDF or its annotations could not be read', error)
			if (this.#opened === opened) await this.#close()
			this.#showStatus(`This PDF couldn’t be opened: ${error instanceof Error ? error.message : String(error)}`)
			return
		}
		if (this.#opened !== opened) return
		const unfollowStore = store.subscribe((_companion, origin) => {
			if (origin !== opened && this.#opened === opened) this.#storeChanged(opened)
		})
		const unwatchStatus = watch(() => store.status, (status) => this.#statusChanged(status))
		opened.unfollow = () => {
			unfollowStore()
			unwatchStatus()
		}
		this.#controls.pages = doc.numPages
		this.#controls.page = 1
		this.#sidebarSource.store = store
		this.#sidebarSource.pageCount = doc.numPages
		this.#sidebarSource.currentPage = 1
		void readMetadata(doc).then(
			({ title, author }) => (opened.meta = { ...(title ? { title } : {}), ...(author ? { author } : {}) }),
			(error: unknown) => console.error('[Oxidian] PDFs: the PDF’s title and author could not be read', error)
		)
		if (this.#backgroundEl) layer.mount(this.#backgroundEl)
		layer.setTextSelection(this.#session.activeTool === selectTextTool.id)
		this.#layout()
		// Shown to the editor only now that the pages are placed: it restores the view (`#savedView`) when the
		// file changes, and a new file starts its own undo history.
		const path = this.file?.path ?? null
		this.#session.file = path
		this.#session.path = path
		this.#showAnnotations(opened)
		this.#hideStatus()
		// The fit (when this device has no view of the PDF, or keeps one) and a link's place, now when the editor
		// has its size, else on its first `view()`.
		this.#fitPending = !this.#memory || (this.#memory.fit ?? 'width') !== 'free'
		if (!this.#size.width) return
		layer.view(this.#camera, this.#size)
		this.#settle()
	}

	/** Applies a fit and a link's place still waiting. */
	#settle(): void {
		if (this.#fitPending) {
			this.#fitPending = false
			this.#applyFit()
		}
		void this.#applyPending()
	}

	/** Lets go of the open document, writing what's unsaved. */
	async #close(): Promise<void> {
		const opened = this.#opened
		if (!opened) return
		this.#opened = null
		opened.unfollow()
		opened.stopGeometry()
		opened.layer.unmount()
		releaseDocument(opened.key)
		this.#matches = []
		this.#controls.matches = 0
		this.#controls.current = -1
		this.#shown = new Map()
		this.#sidebarSource.store = null
		await opened.store.close(opened.source)
	}

	/** The PDF's fingerprint, for its companion note; null when only a placeholder of it is here. */
	async #fingerprint(file: TFile) {
		if (this.plugin.sync?.engine?.placeholderOf(file.path)) return null
		return fingerprintOf(file, () => this.app.vault.readBinary(file))
	}

	/** Asks for the password in the pane (not a modal: the pane is what's locked). */
	#askPassword(wrong: boolean): Promise<string | null> {
		return new Promise((resolve) => {
			this.#status.empty()
			this.contentEl.addClass('is-waiting')
			const form = this.#status.createEl('form', { cls: 'oxidian-pdf-password' })
			form.createEl('p', { text: wrong ? 'That password isn’t right. Try again:' : 'This PDF is protected. Its password:' })
			const input = form.createEl('input', { type: 'password', attr: { 'aria-label': 'Password', autocomplete: 'off' } })
			const row = form.createDiv({ cls: 'oxidian-pdf-status-actions' })
			row.createEl('button', { text: 'Open', cls: 'mod-cta', attr: { type: 'submit' } })
			const cancel = row.createEl('button', { text: 'Cancel', attr: { type: 'button' } })
			form.addEventListener('submit', (e) => {
				e.preventDefault()
				this.#showStatus('Opening…')
				resolve(input.value)
			})
			cancel.addEventListener('click', () => resolve(null))
			window.setTimeout(() => input.focus(), 0)
		})
	}

	#showStatus(text: string, actions: [string, () => void][] = []): void {
		this.#status.empty()
		this.contentEl.addClass('is-waiting')
		this.#status.createEl('p', { text })
		if (!actions.length) return
		const row = this.#status.createDiv({ cls: 'oxidian-pdf-status-actions' })
		for (const [label, run] of actions) row.createEl('button', { text: label }).addEventListener('click', run)
	}

	#hideStatus(): void {
		this.#status.empty()
		this.contentEl.removeClass('is-waiting')
	}

	/* ── The annotations ─────────────────────────────────────────────────── */

	/** Gives the editor the companion's ink, and the page layer its highlights and cleared areas. */
	#showAnnotations(opened: Opened): void {
		const { companion } = opened.store
		const { elements, shown } = inkOnCanvas(companion.annotations, opened.arrangement)
		this.#shown = shown
		this.#session.drawing = { version: 1, elements }
		this.#showPageMarks(opened, companion)
	}

	#showPageMarks(opened: Opened, companion: Companion): void {
		opened.layer.setAnnotations(companion.annotations)
		this.#controls.hasCovers = hasCovers(companion.annotations)
		// (Highlights are arrows' targets: they're asked for again.)
		this.#controls.paper++
	}

	/** The companion changed elsewhere (on disk, another pane, a tool): the pages and the editor follow. */
	#storeChanged(opened: Opened): void {
		const { companion } = opened.store
		const moved = this.#arrange(opened)
		// Only when the ink itself changed (or the pages moved) is the editor given the drawing again, which
		// clears its undo history: a highlight added by a tool leaves the editor as it is.
		const ink = companion.annotations.filter((a) => isInk(a) && !a.unplaced && a.page <= opened.geometries.length)
		const sameInk = ink.length === this.#shown.size && ink.every((a) => sameStored(this.#shown.get(a.id)?.stored, a))
		if (moved || !sameInk) {
			this.#showAnnotations(opened)
			return
		}
		// (The note read again from disk has new objects for the same ink: they stand for it from now on.)
		for (const a of ink) this.#shown.get(a.id)!.stored = a as Shown['stored']
		this.#showPageMarks(opened, companion)
	}

	/** The editor changed its elements: back into the companion, in each page's user space. */
	#changed(drawing: ParsedDrawing): void {
		const opened = this.#opened
		if (!opened) return
		const { store } = opened
		const room = this.#memory?.roomToWrite
		const accepted = store.change((companion) => {
			const annotations = storedFrom(drawing.elements, companion.annotations, this.#shown, opened.arrangement, companion.header.pageMap)
			// *Room to write* moves from this device's memory into the note it now has (design → A PDF without a companion note).
			const header = !store.exists && room && companion.header.roomToWrite === undefined ? { ...companion.header, roomToWrite: room } : companion.header
			return { ...companion, header, annotations }
		}, opened)
		if (!accepted) {
			// Read-only (waiting for the PDF the note belongs to): the change is taken back.
			this.#showAnnotations(opened)
			if (!this.#saidReadOnly) new Notice('These annotations wait for the new version of this PDF, and can’t be changed until it’s here.')
			this.#saidReadOnly = true
			return
		}
		// Writing beside a page may have grown its slot: neighbours make room.
		if (this.#arrange(opened)) this.#showAnnotations(opened)
	}

	/** A new element belongs to the page nearest where it started, in the note's current numbering. */
	#created(el: DrawingElement): DrawingElement {
		const opened = this.#opened
		const page = opened ? pageOfNew(el, opened.arrangement.slots) : null
		if (!opened || page === null) return el
		return { ...el, page, map: opened.store.companion.header.pageMap } as DrawingElement
	}

	/** Highlights, as world boxes, for arrows to attach to. */
	#attachTargets(): { id: string; x: number; y: number; w: number; h: number }[] {
		// (Read so arrows are routed again when the pages move or the highlights change.)
		void this.#controls.paper
		const opened = this.#opened
		if (!opened) return []
		const { slots, matrices } = opened.arrangement
		const targets: { id: string; x: number; y: number; w: number; h: number }[] = []
		for (const annotation of opened.store.companion.annotations) {
			if (annotation.type !== 'highlight' || annotation.unplaced) continue
			const slot = slots[annotation.page - 1]
			const matrix = matrices[annotation.page - 1]
			const box = slot && matrix ? boxAround((annotation as HighlightAnnotation).quads.map((quad) => rectToDisplay(matrix, quad))) : null
			if (box) targets.push({ id: annotation.id, x: slot.page.x + box.x, y: slot.page.y + box.y, w: box.w, h: box.h })
		}
		return targets
	}

	/** The store's status changed: read-only while it waits for the PDF it belongs to. */
	#statusChanged(status: CompanionStore['status']): void {
		const waiting = status === 'waiting'
		this.#controls.waiting = waiting
		this.contentEl.toggleClass('is-read-only', waiting)
	}

	/* ── Layout and look ─────────────────────────────────────────────────── */

	#mode(): PdfThemeMode {
		const { darkMode, lightMode } = this.plugin.settings.data.pdf
		return this.#memory?.mode ?? (document.body.hasClass('theme-dark') ? darkMode : lightMode)
	}

	#layoutMode(): PdfLayout {
		return this.#memory?.layout ?? this.plugin.settings.data.pdf.layout
	}

	#fit(): PdfFit {
		return this.#memory?.fit ?? 'width'
	}

	#rotation(): number {
		return this.#memory?.rotation ?? 0
	}

	/** *Room to write*: the companion note's, else this device's until the PDF has a note. */
	#roomToWrite(): number {
		return this.#opened?.store.companion.header.roomToWrite ?? this.#memory?.roomToWrite ?? 0
	}

	/** The theme's colours, as concrete values (PDF.js and SVG filters can't read CSS variables). */
	#theme(): ThemeColours {
		const probe = this.contentEl.createDiv({ cls: 'oxidian-pdf-probe' })
		const read = (variable: string, fallback: [number, number, number]) => {
			probe.style.color = `var(${variable})`
			return parseColour(probe.ownerDocument.defaultView?.getComputedStyle(probe).color ?? '') ?? fallback
		}
		const theme: ThemeColours = { dark: document.body.hasClass('theme-dark'), background: read('--background-primary', [255, 255, 255]), text: read('--text-normal', [0, 0, 0]) }
		probe.remove()
		return theme
	}

	#applyLook(): void {
		this.#opened?.layer.setLook(this.#mode(), this.#theme())
		this.#controls.paper++
		this.#sidebarSource.look++
	}

	/**
	 * Places the pages for the layout, the view's turn, *Room to write* and the writing beside them.
	 * @returns whether any page moved (the editor's elements must move with them)
	 */
	#arrange(opened: Opened): boolean {
		if (!opened.geometries.length) return false
		const before = opened.arrangement
		const rotation = this.#rotation()
		// (The same geometries and turn keep their matrices, so the outside boxes measured with them are reused.)
		const reuse = opened.arrangement.matrices.length === opened.geometries.length && (opened as { rotation?: number }).rotation === rotation ? before.matrices : undefined
		opened.arrangement = arrange(opened.geometries, rotation, { mode: this.#layoutMode(), roomToWrite: this.#roomToWrite() }, opened.store.companion.annotations, reuse)
		;(opened as { rotation?: number }).rotation = rotation
		const moved = !samePages(before.slots, opened.arrangement.slots)
		if (moved) {
			opened.layer.setLayout(
				opened.arrangement.slots.map((s) => s.page),
				opened.geometries.map(() => rotation),
				opened.geometries
			)
			this.#controls.paper++
		}
		return moved
	}

	/** Places the pages again (the PDF's pages read, the layout or the turn changed), the editor's elements with them. */
	#layout(): void {
		const opened = this.#opened
		if (!opened) return
		// New page sizes may leave every page where it was but change a page's matrix: always set again.
		opened.arrangement = { slots: [], matrices: [] }
		const rotation = this.#rotation()
		this.#sidebarSource.aspects = opened.geometries.map((g) => {
			const { w, h } = displaySize(g, rotation)
			return h / w
		})
		this.#sidebarSource.look++
		if (this.#arrange(opened) && this.#session.file === opened.file.path) this.#showAnnotations(opened)
	}

	/** Changes how this device shows this PDF, and remembers it. */
	#set(change: Partial<PdfViewMemory>): void {
		this.#memory = { ...(this.#memory ?? this.#viewNow()), ...change }
		if (this.file) saveMemory(this.app, this.file.path, this.#memory)
	}

	/** The view now, as remembered. */
	#viewNow(): PdfViewMemory {
		const { x, y, zoom } = this.#camera
		return { cx: (this.#size.width / 2 - x) / zoom, cy: (this.#size.height / 2 - y) / zoom, zoom }
	}

	/** *Room to write*: kept in the companion note once there is one, else on this device. */
	#setRoom(room: number): void {
		const opened = this.#opened
		if (opened?.store.exists) {
			if (!opened.store.change((c) => ({ ...c, header: { ...c.header, roomToWrite: room } }), opened)) return
		} else this.#set({ roomToWrite: room })
		this.#layout()
		this.#refit()
	}

	/** Shows what cleared areas cover, or covers it again. */
	#showOriginals(on: boolean): void {
		this.#controls.uncovered = on
		this.#opened?.layer.setUncovered(on)
	}

	/** The view's keys: Z back to the zoom before a zoom to area, U held shows what cleared areas cover. */
	#key(e: KeyboardEvent, down: boolean): void {
		if (bareKey(e, 'z') && !e.shiftKey) {
			if (!down || e.repeat || !this.#zoomArea.back()) return
		} else if (bareKey(e, 'u')) {
			if (!e.repeat) this.#opened?.layer.setUncovered(down || this.#controls.uncovered)
		} else return
		e.preventDefault()
		e.stopPropagation()
	}

	/* ── The camera ──────────────────────────────────────────────────────── */

	/**
	 * The editor's camera moved (or it resized): the pages follow, and a fit is kept up.
	 * → GOTCHA: the camera is moved from here only when the size changed: moving it calls this again.
	 */
	#cameraMoved(camera: DrawingCamera, size: { width: number; height: number }): void {
		const resized = size.width !== this.#size.width || size.height !== this.#size.height
		this.#camera = { ...camera }
		this.#size = { ...size }
		this.#controls.zoom = camera.zoom / actualSize
		this.#opened?.layer.view(camera, size)
		if (!this.#opened || !size.width) return
		if (resized) {
			if (this.#fit() !== 'free') this.#fitPending = true
			this.#settle()
		} else if (this.#fitZoom !== null && Math.abs(camera.zoom - this.#fitZoom) > 1e-6) {
			// Zoomed by hand: the fit lets go until it's chosen again.
			this.#fitZoom = null
			this.#set({ fit: 'free' })
		}
	}

	/** Moves the view to a page (its top, or a height on it in user space), keeping the zoom. */
	#goTo(page: number, top: number | null, left: number | null = null): void {
		const opened = this.#opened
		const slot = opened?.arrangement.slots[page - 1]?.page
		if (!opened || !slot) return
		const zoom = this.#camera.zoom
		const spot = opened.layer.worldPoint(page, left, top) ?? { x: slot.x, y: slot.y }
		const y = top === null ? slot.y : spot.y
		this.#setCamera({ zoom, x: this.#size.width / 2 - (slot.x + slot.w / 2) * zoom, y: fitPadding - y * zoom })
	}

	#setCamera(camera: DrawingCamera): void {
		this.#session.setCamera?.(camera)
	}

	/** Zooms about the middle of the view. */
	#zoomTo(zoom: number): void {
		if (!this.#size.width) return
		const { x, y, zoom: from } = this.#camera
		const to = Math.min(maxZoom, Math.max(minZoom, zoom))
		const cx = (this.#size.width / 2 - x) / from
		const cy = (this.#size.height / 2 - y) / from
		this.#setCamera({ zoom: to, x: this.#size.width / 2 - cx * to, y: this.#size.height / 2 - cy * to })
	}

	/** Applies the fit to the page in view. */
	#applyFit(): void {
		const camera = this.#fitCamera()
		if (!camera) return
		this.#fitZoom = camera.zoom
		this.#setCamera(camera)
	}

	/** Where the fit puts the camera for the page in view; null without a fit, pages or a size. */
	#fitCamera(): DrawingCamera | null {
		const opened = this.#opened
		const fit = this.#fit()
		const slot = opened?.arrangement.slots[this.#controls.page - 1]?.page
		if (!opened || !slot || fit === 'free' || !this.#size.width) return null
		const { width, height } = this.#size
		// A spread's width is its row's: every page beside this one.
		const row = opened.arrangement.slots.map((s) => s.page).filter((s) => s.y < slot.y + slot.h && slot.y < s.y + s.h)
		const left = Math.min(...row.map((s) => s.x))
		const rowWidth = Math.max(...row.map((s) => s.x + s.w)) - left
		const fitted =
			fit === 'actual'
				? actualSize
				: fit === 'height'
					? (height - 2 * fitPadding) / slot.h
					: fit === 'page'
						? Math.min((width - 2 * fitPadding) / rowWidth, (height - 2 * fitPadding) / slot.h)
						: (width - 2 * fitPadding) / rowWidth
		const zoom = Math.min(maxZoom, Math.max(minZoom, fitted))
		const x = width / 2 - (left + rowWidth / 2) * zoom
		const y = fit === 'page' || fit === 'height' ? height / 2 - (slot.y + slot.h / 2) * zoom : fitPadding - slot.y * zoom
		return { x, y, zoom }
	}

	/** Goes to the place a link asked for, once the pages, the editor's size and its camera are there, and flashes it. */
	async #applyPending(): Promise<void> {
		const target = this.#pendingTarget
		const opened = this.#opened
		if (!target || !opened?.arrangement.slots.length || !this.#size.width || !this.#session.setCamera) return
		this.#pendingTarget = null
		let selection: UserRect[] | null = null
		const count = opened.geometries.length
		if (target.selection && target.page !== undefined) {
			const text = await opened.texts.text(Math.min(Math.max(1, target.page), count)).catch(() => null)
			const range = text ? selectionRange(text, target.selection) : null
			selection = text && range ? matchRects(text, range.start, range.end) : null
		}
		if (this.#opened !== opened) return
		const { matrices } = opened.arrangement
		const place = targetPlace(target, opened.store.companion.annotations, opened.geometries, (page) => matrices[page - 1] ?? null, selection)
		if (place) this.#goToPlace(opened, place)
	}

	/** Brings a place into view (at the zoom in use, unless it doesn't fit), and flashes it. */
	#goToPlace(opened: Opened, place: TargetPlace): void {
		const slot = opened.arrangement.slots[place.page - 1]?.page
		const box = boxAround(place.boxes)
		if (!slot || !box) {
			this.#goTo(place.page, null)
			return
		}
		const world: DisplayBox = { x: slot.x + box.x, y: slot.y + box.y, w: box.w, h: box.h }
		const { width, height } = this.#size
		const zoom = this.#camera.zoom
		if (world.w * zoom > width - 2 * fitPadding || world.h * zoom > height - 2 * fitPadding) this.#session.fitBox?.(world, fitPadding)
		else this.#setCamera({ zoom, x: width / 2 - (world.x + world.w / 2) * zoom, y: height / 3 - world.y * zoom })
		opened.layer.flash(place.page, place.boxes.length ? place.boxes : [box])
	}

	/**
	 * What the editor restores when a PDF is shown: a link's page first, else the fit (so the editor's restore
	 * doesn't undo it, and isn't taken for zooming by hand), else where this device last looked.
	 */
	#savedView(): { cx: number; cy: number; zoom: number } | null {
		const target = this.#pendingTarget
		const fitted = this.#fitCamera()
		if (fitted) this.#fitZoom = fitted.zoom
		const { width, height } = this.#size
		if (!target && fitted) return { cx: (width / 2 - fitted.x) / fitted.zoom, cy: (height / 2 - fitted.y) / fitted.zoom, zoom: fitted.zoom }
		if (!target && this.#memory) return { cx: this.#memory.cx, cy: this.#memory.cy, zoom: this.#memory.zoom }
		const page = target?.page ?? (target?.id ? this.#opened?.store.companion.annotations.find((a) => a.id === target.id)?.page : undefined)
		const slot = this.#opened?.arrangement.slots[(page ?? 1) - 1]?.page
		if (!slot) return null
		// (The link's exact place, and its flash, follow once the editor has its size: `#applyPending`.)
		return { cx: slot.x + slot.w / 2, cy: slot.y + slot.h / 2, zoom: fitted?.zoom ?? this.#memory?.zoom ?? actualSize }
	}

	/** The editor's camera came to rest: this device's view of the PDF is kept. */
	#remember(view: { cx: number; cy: number; zoom: number }): void {
		if (!this.#opened) return
		this.#set(view)
	}

	/** The zoom label's menu: steps, fits and fixed zooms (100% is actual size). */
	#zoomMenu(e: MouseEvent): void {
		e.preventDefault()
		e.stopPropagation()
		const menu = new Menu()
		const zoom = this.#camera.zoom
		menu.addItem((i) => i.setTitle('Zoom in').setIcon('lucide-zoom-in').onClick(() => this.#zoomTo(zoom * 1.2)))
		menu.addItem((i) => i.setTitle('Zoom out').setIcon('lucide-zoom-out').onClick(() => this.#zoomTo(zoom / 1.2)))
		const fits: [PdfFit, string][] = [
			['width', 'Fit width'],
			['page', 'Fit page'],
			['height', 'Fit height'],
			['actual', 'Actual size']
		]
		for (const [fit, title] of fits)
			menu.addItem((i) =>
				i
					.setSection('fit')
					.setTitle(title)
					.setChecked(this.#fit() === fit)
					.onClick(() => {
						this.#set({ fit })
						this.#applyFit()
					})
			)
		for (const percent of [50, 100, 200]) menu.addItem((i) => i.setSection('fixed').setTitle(`Zoom to ${percent}%`).setChecked(Math.abs(zoom / actualSize - percent / 100) < 0.005).onClick(() => this.#zoomTo((actualSize * percent) / 100)))
		// From the keyboard (Shift+F10, the Menu key) there's no pointer: under the label.
		const label = (e.target as HTMLElement | null)?.closest<HTMLElement>('.oxidian-pdf-zoom-level')
		if (!e.clientX && !e.clientY && label) {
			const r = label.getBoundingClientRect()
			menu.showAtPosition({ x: r.left, y: r.bottom + 4 }, label.ownerDocument)
		} else menu.showAtMouseEvent(e)
	}

	/* ── Links on the pages ──────────────────────────────────────────────── */

	/** The world point under a pointer event. */
	#worldAt(e: MouseEvent): { x: number; y: number } | null {
		const rect = this.#backgroundEl?.getBoundingClientRect()
		if (!rect) return null
		return { x: (e.clientX - rect.left - this.#camera.x) / this.#camera.zoom, y: (e.clientY - rect.top - this.#camera.y) / this.#camera.zoom }
	}

	/** The PDF link under the pointer, when the pointer tools are in use and it's over the pages themselves. */
	#linkUnder(e: MouseEvent) {
		const tool = this.#session.activeTool
		const target = e.target as HTMLElement | null
		if ((tool !== 'select' && tool !== 'hand') || target?.closest('button, input, textarea, select, [contenteditable], .oxidian-drawing-corner, .oxidian-format-bar, .oxidian-pdf-find')) return null
		const world = this.#worldAt(e)
		return world ? (this.#opened?.layer.linkAt(world.x, world.y) ?? null) : null
	}

	/** A click (not the end of a drag) on a PDF link follows it. */
	#clicked(e: MouseEvent): void {
		const press = this.#press
		if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) return
		const under = this.#linkUnder(e)
		const opened = this.#opened
		if (!under || !opened) return
		e.preventDefault()
		e.stopPropagation()
		const { target } = under.link
		if (target.kind === 'url') window.open(target.url)
		else if (target.kind === 'refused') new Notice(`This link wasn’t opened: ${target.url}\nLinks in PDFs may only open web and mail addresses.`)
		else
			void resolveDestination(opened.doc, target.dest).then(
				(to) => (to ? this.#goTo(to.page, to.top, to.left) : new Notice('This link goes to a place the PDF doesn’t have.')),
				(error: unknown) => console.error('[Oxidian] PDFs: a link’s destination could not be read', error)
			)
	}

	/* ── Find ───────────────────────────────────────────────────────────── */

	/** Searches every page, page by page, showing matches as they're found. */
	async #search(query: string): Promise<void> {
		const search = ++this.#searches
		const opened = this.#opened
		this.#controls.query = query
		this.#matches = []
		this.#controls.matches = 0
		this.#controls.current = -1
		opened?.layer.setMarks([])
		if (!opened || !query.trim()) {
			this.#controls.searching = false
			return
		}
		this.#controls.searching = true
		// Start at the page in view, so the first match is the nearest one ahead.
		const start = this.#controls.page
		const count = opened.doc.numPages
		for (let k = 0; k < count; k++) {
			const page = ((start - 1 + k) % count) + 1
			// (Each page's text and its prepared forms are kept, so typing on searches them again cheaply.)
			const [text, prepared] = await Promise.all([opened.texts.text(page), opened.texts.prepared(page)])
			if (search !== this.#searches || this.#opened !== opened) return
			for (const match of findInPages(prepared, query)) this.#matches.push({ page, rects: matchRects(text, match.start, match.end) })
			this.#controls.matches = this.#matches.length
			if (this.#controls.current < 0 && this.#matches.length) this.#select(0)
		}
		this.#controls.searching = false
		this.#markMatches()
	}

	#step(by: 1 | -1): void {
		if (!this.#matches.length) return
		this.#select((this.#controls.current + by + this.#matches.length) % this.#matches.length)
	}

	/** Makes a match current, and brings it into view. */
	#select(index: number): void {
		const match = this.#matches[index]
		const opened = this.#opened
		if (!match || !opened) return
		this.#controls.current = index
		this.#markMatches()
		const [left, , , top] = match.rects[0] ?? [0, 0, 0, 0]
		const spot = opened.layer.worldPoint(match.page, left, top)
		const slot = opened.arrangement.slots[match.page - 1]?.page
		if (!spot || !slot) return
		const { zoom } = this.#camera
		const screenY = spot.y * zoom + this.#camera.y
		// Already on screen: the view stays.
		if (screenY > fitPadding && screenY < this.#size.height - fitPadding) return
		this.#setCamera({ zoom, x: this.#camera.x, y: this.#size.height / 3 - spot.y * zoom })
	}

	#markMatches(): void {
		this.#opened?.layer.setMarks(this.#matches.map((m, i) => ({ page: m.page, rects: m.rects, current: i === this.#controls.current })))
	}

	/* ── The editor's chrome ─────────────────────────────────────────────── */

	/** Puts the page field and find before the editor's zoom, its own zoom label in place of the editor's, and the display menu in its top right. */
	#placeControls(): void {
		const centre = this.#editor.querySelector<HTMLElement>('.oxidian-drawing-corner.is-top-center') ?? this.#editor.createDiv({ cls: 'oxidian-pdf-top' })
		const controls = mount(PdfControlsView, { target: centre, anchor: centre.firstChild ?? undefined, props: { controls: this.#controls } })
		// The editor's label counts one world unit per pixel; a PDF's 100% is actual size (the editor's is hidden by CSS).
		const ownLabel = this.#editor.querySelector<HTMLElement>('.oxidian-drawing-zoom .oxidian-drawing-zoom-level')
		const zoom = ownLabel?.parentElement ? mount(PdfZoomLabelView, { target: ownLabel.parentElement, anchor: ownLabel, props: { controls: this.#controls } }) : null
		this.#unmountControls = () => {
			void unmount(controls)
			if (zoom) void unmount(zoom)
		}
		// (On the undo and redo bar, before them, as the design's top left has it.)
		const left = this.#editor.querySelector<HTMLElement>('.oxidian-drawing-corner.is-top-left .oxidian-drawing-bar') ?? this.#editor.querySelector<HTMLElement>('.oxidian-drawing-corner.is-top-left')
		if (left) {
			const toggle = createEl('button', { cls: 'clickable-icon oxidian-pdf-sidebar-toggle', attr: { type: 'button', 'aria-label': 'Show or hide the sidebar: pages, outline, bookmarks and notes' } })
			setIcon(toggle, 'lucide-panel-left')
			toggle.addEventListener('click', () => this.toggleSidebar())
			left.prepend(toggle)
			this.register(() => toggle.remove())
		}
		const right = this.#editor.querySelector<HTMLElement>('.oxidian-drawing-corner.is-top-right') ?? centre
		const button = createEl('button', { cls: 'clickable-icon oxidian-pdf-display', attr: { type: 'button', 'aria-label': 'Display: layout, fit, page colours, turn, room to write' } })
		setIcon(button, 'lucide-sliders-horizontal')
		button.addEventListener('click', (e) => this.#displayMenu(e))
		right.prepend(button)
		this.register(() => button.remove())
	}

	#displayMenu(e: MouseEvent): void {
		const menu = new Menu()
		const option = (section: string, title: string, checked: boolean, run: () => void) => menu.addItem((item) => item.setSection(section).setTitle(title).setChecked(checked).onClick(run))
		const layouts: [PdfLayout, string][] = [
			['column', 'One page at a time'],
			['spread', 'Two pages'],
			['spread-cover', 'Two pages, cover alone'],
			['row', 'One row'],
			['grid', 'Grid']
		]
		for (const [layout, title] of layouts)
			option('layout', title, this.#layoutMode() === layout, () => {
				this.#set({ layout })
				this.#layout()
				this.#refit()
			})
		const fits: [PdfFit, string][] = [
			['width', 'Fit width'],
			['page', 'Fit page'],
			['height', 'Fit height'],
			['actual', 'Actual size']
		]
		for (const [fit, title] of fits)
			option('fit', title, this.#fit() === fit, () => {
				this.#set({ fit })
				this.#applyFit()
			})
		const modes: [PdfThemeMode, string][] = [
			['theme', 'Theme colours'],
			['original', 'Original'],
			['sepia', 'Sepia']
		]
		for (const [mode, title] of modes)
			option('look', title, this.#mode() === mode, () => {
				this.#set({ mode })
				this.#applyLook()
			})
		const rooms: [number, string][] = [
			[0, 'No room to write'],
			[0.5, 'Room to write: half a page'],
			[1, 'Room to write: a page']
		]
		for (const [room, title] of rooms) option('room', title, this.#roomToWrite() === room, () => this.#setRoom(room))
		const turn = (by: number) => () => {
			this.#set({ rotation: (((this.#rotation() + by) % 360) + 360) % 360 })
			this.#layout()
			this.#refit()
		}
		menu.addItem((item) => item.setSection('turn').setTitle('Turn pages clockwise').setIcon('lucide-rotate-cw').onClick(turn(90)))
		menu.addItem((item) => item.setSection('turn').setTitle('Turn pages anticlockwise').setIcon('lucide-rotate-ccw').onClick(turn(-90)))
		menu.addItem((item) =>
			item
				.setSection('open')
				.setTitle('Open in Obsidian’s viewer')
				.setIcon('lucide-file-text')
				.onClick(() => this.modes.openOriginal(this.leaf))
		)
		menu.addItem((item) =>
			item
				.setSection('open')
				.setTitle('Open companion note as Markdown')
				.setIcon('lucide-file-pen-line')
				.onClick(() => this.file && openCompanionAsMarkdown(this.app, this.file))
		)
		menu.showAtMouseEvent(e)
	}

	/** After the pages moved: the fit again, or the page in view kept in view. */
	#refit(): void {
		if (this.#fit() !== 'free') this.#applyFit()
		else this.#goTo(this.#controls.page, null)
	}

	/* ── The sidebar ─────────────────────────────────────────────────────── */

	/** Shows or hides the page sidebar (the top-left button, the command), remembered on this device. */
	toggleSidebar(): void {
		const sidebar = this.#sidebar
		if (!sidebar) return
		sidebar.setOpen(!sidebar.open)
		this.#rememberSidebar({ open: sidebar.open })
	}

	#mountSidebar(): void {
		const saved = (this.app.loadLocalStorage(sidebarMemoryKey) ?? {}) as { width?: unknown; open?: unknown }
		this.#sidebar = mountSidebar(this.#sidebarEl, {
			source: this.#sidebarSource,
			width: typeof saved.width === 'number' ? saved.width : 220,
			open: typeof saved.open === 'boolean' ? saved.open : false,
			onWidthChange: (width) => this.#rememberSidebar({ width }),
			onOpenChange: (open) => this.#rememberSidebar({ open }),
			container: this.contentEl
		})
	}

	#rememberSidebar(change: { width?: number; open?: boolean }): void {
		const saved = (this.app.loadLocalStorage(sidebarMemoryKey) ?? {}) as object
		this.app.saveLocalStorage(sidebarMemoryKey, { ...saved, ...change })
	}

	/** The PDF's outline for the sidebar and bookmark names, destinations resolved; read once per PDF. */
	#outline(): Promise<OutlineItem[]> {
		const opened = this.#opened
		if (!opened) return Promise.resolve([])
		const item = (entry: OutlineEntry): OutlineItem => ({ title: entry.title, page: entry.target?.page ?? null, ...(entry.target?.top !== null && entry.target?.top !== undefined ? { y: entry.target.top } : {}), items: entry.children.map(item) })
		opened.outline ??= readOutline(opened.doc).then((entries) => entries.map(item))
		return opened.outline
	}

	/** A page's thumbnail for the sidebar: the page in its look, with its annotations. */
	async #renderThumbnail(page: number, canvas: HTMLCanvasElement, width: number): Promise<void> {
		const opened = this.#opened
		if (!opened) throw new Error('No PDF is open')
		const matrix = opened.arrangement.matrices[page - 1]
		const ink = matrix ? opened.store.companion.annotations.filter((a) => isInk(a) && a.page === page && !a.unplaced).map((a) => elementToCanvas(a as unknown as DrawingElement, { x: 0, y: 0 }, matrix)) : []
		await opened.layer.renderThumbnail(page, canvas, width, ink)
	}

	/** The page in view and the user-space height at the top of the view (where *Bookmark here* points). */
	#placeInView(): { page: number; y: number } {
		const page = this.#controls.page
		const opened = this.#opened
		const slot = opened?.arrangement.slots[page - 1]?.page
		const matrix = opened?.arrangement.matrices[page - 1]
		if (!opened || !slot || !matrix) return { page, y: 0 }
		const top = (fitPadding - this.#camera.y) / this.#camera.zoom - slot.y
		const shown = Math.min(Math.max(0, top), slot.h)
		return { page, y: Math.round(toUser(matrix, { x: slot.w / 2, y: shown }).y) }
	}

	/** How far down its page a user-space rectangle starts, 0 at the top to 1 at the bottom. */
	#topOf(page: number, rect: UserRect): number {
		const opened = this.#opened
		const matrix = opened?.arrangement.matrices[page - 1]
		const slot = opened?.arrangement.slots[page - 1]?.page
		if (!matrix || !slot?.h) return 0
		return rectToDisplay(matrix, rect).y / slot.h
	}

	/**
	 * A bookmark added or removed is added to or removed from Obsidian's core Bookmarks, when the settings ask
	 * (`pdf.coreBookmarks`). Internal API (`internalPlugins`'s `bookmarks`): left alone when it isn't there.
	 */
	#coreBookmark(change: 'add' | 'remove', bookmark: SidebarBookmark): void {
		const file = this.file
		if (!file || !this.plugin.settings.data.pdf.coreBookmarks) return
		type Item = { type?: string; path?: string; subpath?: string; title?: string }
		const core = (this.app as unknown as { internalPlugins?: { getPluginById?(id: string): { enabled?: boolean; instance?: { items?: Item[]; addItem?(item: Item): void; removeItem?(item: Item): void } } | null } }).internalPlugins?.getPluginById?.('bookmarks')
		const instance = core?.enabled ? core.instance : null
		if (!instance) return
		const subpath = `#page=${bookmark.page}&id=${bookmark.id}`
		try {
			if (change === 'add' && typeof instance.addItem === 'function') instance.addItem({ type: 'file', path: file.path, subpath, title: bookmark.name })
			const old = instance.items?.find((item) => item.path === file.path && item.subpath === subpath)
			if (change === 'remove' && old && typeof instance.removeItem === 'function') instance.removeItem(old)
		} catch (error) {
			// Obsidian's own Bookmarks changed shape: the PDF's bookmark stands without it.
			console.error('[Oxidian] PDFs: Obsidian’s Bookmarks could not be changed', error)
		}
	}

	/* ── The editor's host ───────────────────────────────────────────────── */

	/** A text box's Markdown, rendered as in notes. */
	#renderText(el: HTMLElement, text: string): () => void {
		const component = new Component()
		component.load()
		MarkdownRenderer.render(this.app, text, el, this.file?.path ?? '', component).catch((error: unknown) => console.error('[Oxidian] PDFs: a text box could not be shown', error))
		return () => component.unload()
	}

	/** The drawing settings, without the grid: a PDF's pages are its paper. */
	#options() {
		return { ...drawingOptions(this.plugin.settings.data), grid: false }
	}
}

/** Whether two stored annotations are the same: the same object, or the same JSON (the note read again). */
function sameStored(a: unknown, b: unknown): boolean {
	return a === b || (a !== undefined && JSON.stringify(a) === JSON.stringify(b))
}

/** A byte count as megabytes, for the download message. */
function megabytes(bytes: number): string {
	return `${(bytes / 1_048_576).toFixed(bytes < 10_485_760 ? 1 : 0)} MB`
}
