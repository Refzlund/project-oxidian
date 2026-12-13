import { Component, FileView, MarkdownRenderer, Menu, Notice, Platform, Scope, setIcon, type TFile, type ViewStateResult, type WorkspaceLeaf } from 'obsidian'
import { mount, unmount } from 'svelte'
import type OxidianPlugin from '../../../main'
import type { PdfLayout, PdfThemeMode } from '../../../settings/settings'
import type { FallbackView } from '../../../shared/view-switch'
import { openLink } from '../../../shared/open-link'
import { syncOf, watchSync } from '../../../shared/sync-notice'
import { mountDrawing } from '../../drawings/mount'
import { DrawingSession, drawingOptions, registerShortcuts, type DrawingBackground, type DrawingHost } from '../../drawings/session.svelte'
import type { Tool } from '../../drawings/tools'
import { pdfPathForCompanion } from '../core/companion'
import { displaySize, rectToDisplay, toUser, type DisplayBox, type DisplayPoint } from '../core/coords'
import { parseTarget } from '../core/link'
import type { UserRect } from '../core/types'
import { PageLayer } from '../render/page-layer'
import { pageText, PageTexts } from '../render/page-text'
import { parseColour, type ThemeColours } from '../render/paper'
import { readOwnNotes, readPageLabels } from '../own/read'
import { acquireDocument, documentKey, loadPdfLib, openPdf, PdfPasswordCancelled, readGeometries, readMetadata, releaseDocument, resolveDestination } from '../render/pdfjs'
import type { PdfDocument, PdfJsLib } from '../render/pdfjs-types'
import { CompanionStore, type CompanionSource } from '../store/companion-store.svelte'
import { fingerprintOf } from '../store/fingerprint'
import { openCompanionAsMarkdown } from '../store/pair'
import { actualSize, CameraNav } from './camera-nav'
import { PdfControls } from './controls.svelte'
import { addExtensionItems, showDisplayMenu } from './display-menu'
import { EditorBridge } from './editor-bridge'
import { attachView, extensionTools, menuItemsFor, type PdfViewContext } from './extensions'
import { FindSearch } from './find-search'
import { Highlighter } from './highlighter'
import { markTools, selectsText, selectTextTool, ZoomArea } from './host-tools'
import { bareKey } from './keys'
import { KeyCapture } from './keys-capture'
import { LineBoxes } from './line-snap'
import { OpenedRef, type OpenedPdf } from './opened-pdf.svelte'
import { PagePointer } from './page-pointer'
import PdfControlsView from './PdfControls.svelte'
import PdfZoomLabelView from './PdfZoomLabel.svelte'
import { SidebarBridge } from './sidebar-bridge'
import { TextHover } from './text-hover'
import { loadMemory, pageTurnsFor, saveMemory, turnedPage, type PdfViewMemory } from './view-memory'
import { watch } from './watch.svelte'

/*
	──────────────────────────────
	          The PDF view
	──────────────────────────────
	Oxidian's view of a `.pdf` (`oxidian-pdf`): the drawing editor, with the PDF's pages as its background
	(`render/page-layer.ts`) and the PDF's companion note as its drawing (`store/companion-store.svelte.ts`).
	This file opens and closes PDFs and wires the parts, each in its own module:
	- `editor-bridge.ts`: the companion note ↔ the editor (ink in each page's user space, pages making room);
	- `camera-nav.ts`: the camera, fits, going to pages and links' places, the zoom menu;
	- `find-search.ts`, `display-menu.ts`, `sidebar-bridge.ts`: find, the display menu, the page sidebar;
	- `keys-capture.ts`, `page-pointer.ts`: keys and clicks heard before the editor;
	- `extensions.ts`: how later features add tools, pop-up items, menu items and the rest
	  (`registerPdfViewExtension`), without editing this file.
	Opening a PDF never writes anything.

	→ KEY: the editor's host contract (`DrawingHost.background`, `hostTools`, `hiddenTools`, `paperAt`,
	  `created`, `attachTargets`; the session's `setCamera`, `fitBox` and `activeTool`) is what puts the pages
	  under it and lets the view move its camera.
	→ GOTCHA: the page field and the display button are placed inside the editor's own top corners (found by
	  class), and the zoom label replaces the editor's own, as the editor has no slot for a host's controls.
	→ GOTCHA: closing the pane (or loading another PDF) ends any text being typed FIRST, while the PDF is still
	  open: the editor's last change has nowhere to go once `#close` has let go of it.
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

export class PdfView extends FileView implements FallbackView {
	releasedTo: string | null = null
	navigation = true
	#session: DrawingSession
	#status: HTMLElement
	#editor: HTMLElement
	#unmountEditor: (() => void) | null = null
	#unmountControls: (() => void) | null = null
	#detachExtensions: (() => void) | null = null
	#controls: PdfControls
	#zoomArea: ZoomArea
	#nav: CameraNav
	#find: FindSearch
	#bridge: EditorBridge
	#sidebar: SidebarBridge
	#pointer: PagePointer
	#keys: KeyCapture
	/** What the editor is given (its tools are set when it mounts). */
	#host: DrawingHost
	#highlighter: Highlighter
	#textHover: TextHover
	/** The pages' text lines, read ahead for highlighter strokes to snap to (`line-snap.ts`). */
	#lines = new LineBoxes()
	#opened = new OpenedRef()
	#context: PdfViewContext
	/** Counts loads, so a slow one that's been overtaken drops its result. */
	#loads = 0
	#memory: PdfViewMemory | null = null
	#backgroundEl: HTMLElement | null = null
	/** The read-only notice was shown for this PDF. */
	#saidReadOnly = false
	#sidebarEl: HTMLElement

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: OxidianPlugin,
		private modes: PdfViewModes
	) {
		super(leaf)
		const view = this
		const opened = () => this.#opened.current
		this.#controls = new PdfControls({
			goTo: (page) => this.#nav.goTo(page, null),
			search: (query) => void this.#find.search(query),
			step: (by) => this.#find.step(by),
			findClosed: () => void this.#find.search(''),
			actualSize: () => this.#nav.zoomTo(actualSize),
			zoomMenu: (e) => this.#nav.zoomMenu(e),
			back: () => this.#zoomArea.back(),
			showOriginals: (on) => this.#showOriginals(on)
		})
		this.#zoomArea = new ZoomArea({
			marquee: (box) => opened()?.layer.setMarquee(box),
			fit: (box) => this.#session.fitBox?.(box, 0),
			camera: () => this.#nav.camera,
			setCamera: (camera) => this.#nav.setCamera(camera),
			canGoBack: (can) => (this.#controls.canGoBack = can)
		})
		// The editor's background: the open document's pages, whichever that is (a pane shows one PDF after another).
		const background: DrawingBackground = {
			mount: (el) => {
				this.#backgroundEl = el
				opened()?.layer.mount(el)
			},
			view: (camera, size) => this.#nav.cameraMoved(camera, size),
			unmount: () => {
				opened()?.layer.unmount()
				this.#backgroundEl = null
			}
		}
		const host: DrawingHost = {
			renderText: (el, text) => this.#renderText(el, text),
			openLink: (href, newTab) => openLink(this.app, href, this.file?.path ?? '', newTab),
			loadView: () => this.#nav.savedView(),
			saveView: (saved) => this.#nav.remember(saved),
			background,
			hiddenTools,
			// (Reads `controls.paper`, so the elements take their colours again when the pages' paper changes.)
			paperAt: (x, y) => {
				void this.#controls.paper
				return opened()?.layer.paperAt(x, y) ?? null
			},
			// (A highlighter stroke held straight over a line of text snaps to it first, unless turned off.)
			created: (el) => this.#bridge.created(opened(), this.plugin.settings.data.pdf.snapToLines ? this.#lines.snap(opened(), el) : el),
			attachTargets: () => {
				// (Read so arrows are routed again when the pages move or the highlights change.)
				void this.#controls.paper
				return this.#bridge.attachTargets(opened())
			}
		}
		this.#session = new DrawingSession(host, (drawing) => {
			const now = opened()
			if (now) this.#bridge.changed(now, drawing)
		})
		this.#session.options = this.#options()
		this.#nav = new CameraNav({
			opened,
			session: this.#session,
			controls: this.#controls,
			memory: () => this.#memory,
			set: (change) => this.#set(change),
			backgroundEl: () => this.#backgroundEl
		})
		this.#find = new FindSearch({ opened, controls: this.#controls, nav: this.#nav })
		this.#bridge = new EditorBridge({
			session: this.#session,
			pagesChanged: () => this.#controls.paper++,
			coversChanged: (has) => (this.#controls.hasCovers = has),
			layoutOptions: () => ({ rotation: this.#turns(), mode: this.#layoutMode(), roomToWrite: this.#roomToWrite() }),
			deviceRoom: () => this.#memory?.roomToWrite,
			refused: (why) => {
				if (why === 'measuring') new Notice('This PDF’s page sizes are still being read. Draw again in a moment.')
				else this.#refused()
			}
		})
		this.#sidebar = new SidebarBridge({
			app: this.app,
			plugin,
			file: () => this.file,
			opened,
			nav: this.#nav,
			goToTarget: (target) => this.#nav.goToTarget(target)
		})
		this.#status = this.contentEl.createDiv({ cls: 'oxidian-pdf-status' })
		// (First in the row that holds the pages: the sidebar's column, or its drawer over them.)
		this.#sidebarEl = this.contentEl.createDiv()
		this.#editor = this.contentEl.createDiv({ cls: 'oxidian-pdf-editor' })
		this.#keys = new KeyCapture(this.#editor)
		this.#pointer = new PagePointer(this.#editor, (x, y) => this.#nav.worldAt(x, y))

		this.#context = {
			app: this.app,
			plugin,
			get file() {
				return view.file
			},
			get pdf() {
				return view.#opened.current
			},
			session: this.#session,
			el: this.#editor,
			worldAt: (x, y) => this.#nav.worldAt(x, y),
			pageAt: (world) => this.#pageAt(world),
			worldBox: (page, rect) => this.#worldBox(page, rect),
			goTo: (page, top) => this.#nav.goTo(page, top ?? null),
			selection: () => this.#highlighter.selection,
			onKey: (handler) => this.#keys.add(handler),
			onPagePointer: (handler) => this.#pointer.add(handler),
			copy: (text, what) => this.#copy(text, what),
			get password() {
				return view.file ? (passwords.get(view.file.path) ?? null) : null
			},
			pickArea: () => this.#pickArea(),
			zoomBack: () => this.#zoomArea.back()
		}
		this.#host = host

		this.scope = new Scope(this.app.scope)
		registerShortcuts(this.scope, this.#session, this.app.scope)
		this.scope.register(['Mod'], 'f', () => {
			this.#controls.openFind()
			return false
		})
		// Bookmark here (the design's Ctrl/Cmd+Shift+B).
		this.scope.register(['Mod', 'Shift'], 'b', () => {
			this.#sidebar.source.addBookmark()
			return false
		})
		// The view's bare keys: Z back to the zoom before a zoom to area, U held shows what cleared areas cover.
		this.#keys.add((e, down) => bareKey(e, 'z') && !e.shiftKey && down && !e.repeat && this.#zoomArea.back())
		this.#keys.add((e, down) => {
			if (!bareKey(e, 'u')) return false
			if (!e.repeat) opened()?.layer.setUncovered(down || this.#controls.uncovered)
			return true
		})
		this.#pointer.add({ hover: (e, world) => !!this.#linkAt(world), click: (e, world) => this.#followLink(world) })
		this.#highlighter = new Highlighter({
			app: this.app,
			opened,
			session: this.#session,
			el: this.#editor,
			context: this.#context,
			elements: () => this.#bridge.canvasElements(),
			refused: () => this.#refused()
		})
		this.#textHover = new TextHover(this.#editor, {
			opened,
			session: this.#session,
			worldAt: (x, y) => this.#nav.worldAt(x, y),
			pageAt: (world) => this.#pageAt(world),
			elements: () => this.#bridge.canvasElements()
		})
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
		// (Read once by the editor as it mounts: extensions' tools join the view's own. Made here, not when the view
		// is made, so extensions registered later in the plugin's start still make it.)
		this.#host.hostTools = [this.#zoomArea.tool, selectTextTool, ...markTools, ...extensionTools(this.#context)]
		this.#unmountEditor = mountDrawing(this.#editor, this.#session, 'edit')
		this.#placeControls()
		this.#sidebar.mount(this.#sidebarEl, this.contentEl)
		this.register(watchSync(syncOf(this.plugin), (notice) => (this.#session.syncNotice = notice)))
		// Text is selected everywhere with *Select text* and the text-marking tools: their presses reach the pages' text
		// layer. Leaving *Zoom to area* gives up waiting for an area (*Sign*).
		this.register(
			watch(
				() => this.#session.activeTool,
				(tool) => {
					this.#opened.current?.layer.setTextSelection(selectsText(tool))
					if (tool !== this.#zoomArea.tool.id) this.#zoomArea.cancelPick()
				}
			)
		)
		// A failed save of the companion note shows until a save works (the store tries again).
		this.register(watch(() => this.#opened.current?.store.error ?? null, (error) => (this.#controls.saveError = error)))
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
		this.#pointer.listen(this)
		this.#keys.listen(this)
		this.#highlighter.listen(this, this.#keys, this.#pointer)
		this.#textHover.listen(this)
		// A highlighter press reads its page's text lines, so the stroke can snap to one when it ends.
		this.registerDomEvent(this.#editor, 'pointerdown', (e) => this.#readLinesAt(e), { capture: true })
		this.registerDomEvent(window, 'blur', () => this.#opened.current?.layer.setUncovered(this.#controls.uncovered))
		this.#detachExtensions = attachView(this.#context)
	}

	async onClose(): Promise<void> {
		this.#detachExtensions?.()
		this.#detachExtensions = null
		// Text still being typed is part of the last save (`#close` does this too, but only while a PDF is open).
		this.#session.finishTyping?.()
		await this.#close()
		// (Obsidian's own close lets go of the file: `onUnloadFile`, which finds nothing left to do.)
		await super.onClose()
		this.#sidebar.destroy()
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
		this.#nav.goToTarget(target)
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
		addExtensionItems(menu, menuItemsFor('moreMenu', this.#context), this.#context)
		super.onPaneMenu(menu, source)
	}

	/** Shows or hides the page sidebar (the top-left button, the command), remembered on this device. */
	toggleSidebar(): void {
		this.#sidebar.toggle()
	}

	/* ── Opening ─────────────────────────────────────────────────────────── */

	/** Opens the file's PDF (again, when it changed), showing what's happening while it can't. */
	async #load(file: TFile): Promise<void> {
		const load = ++this.#loads
		const current = () => load === this.#loads && this.file === file
		const key = documentKey(file.path, file.stat.size, file.stat.mtime)
		if (this.#opened.current?.key === key) return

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
				this.#sidebar.source.currentPage = page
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
		const opened: OpenedPdf = { key, file, doc, layer, geometries: [], arrangement: { slots: [], matrices: [] }, stopGeometry: () => {}, texts, store, source, unfollow: () => {}, outline: null, meta: {} }
		this.#opened.current = opened
		try {
			const reading = await readGeometries(doc, (geometries) => {
				opened.geometries = geometries
				if (this.#opened.current === opened) this.#layout()
			})
			opened.stopGeometry = reading
			// (Read or failed: either way the sizes known are the ones the pages are shown with from now on.)
			opened.measuring = true
			void reading.measured.then(() => (opened.measuring = false))
			await store.ready
			// (A store another pane had open read the note before this PDF changed: it checks it again.)
			await store.pdfChanged()
		} catch (error) {
			console.error('[Oxidian] PDFs: the PDF or its annotations could not be read', error)
			if (this.#opened.current === opened) await this.#close()
			this.#showStatus(`This PDF couldn’t be opened: ${error instanceof Error ? error.message : String(error)}`)
			return
		}
		if (this.#opened.current !== opened) return
		const unfollowStore = store.subscribe((_companion, origin) => {
			if (origin !== opened && this.#opened.current === opened) this.#bridge.storeChanged(opened)
		})
		const unwatchStatus = watch(() => store.status, (status) => this.#statusChanged(status))
		opened.unfollow = () => {
			unfollowStore()
			unwatchStatus()
		}
		this.#controls.pages = doc.numPages
		this.#controls.page = 1
		const sidebar = this.#sidebar.source
		sidebar.store = store
		sidebar.pageCount = doc.numPages
		sidebar.currentPage = 1
		void readMetadata(doc).then(
			({ title, author }) => (opened.meta = { ...(title ? { title } : {}), ...(author ? { author } : {}) }),
			(error: unknown) => console.error('[Oxidian] PDFs: the PDF’s title and author could not be read', error)
		)
		this.#readOwn(opened)
		if (this.#backgroundEl) layer.mount(this.#backgroundEl)
		layer.setTextSelection(selectsText(this.#session.activeTool))
		this.#layout()
		// Shown to the editor only now that the pages are placed: it restores the view (`CameraNav.savedView`) when
		// the file changes, and a new file starts its own undo history.
		const path = this.file?.path ?? null
		this.#session.file = path
		this.#session.path = path
		this.#bridge.show(opened)
		this.#hideStatus()
		// The fit (when this device has no view of the PDF, or keeps one) and a link's place, now when the editor
		// has its size, else on its first `view()`.
		this.#nav.shown(opened)
	}

	/** Lets go of the open document, writing what's unsaved (text being typed included). */
	async #close(): Promise<void> {
		const opened = this.#opened.current
		if (!opened) return
		// (While the PDF is still open, so the editor's last change reaches its note.)
		this.#session.finishTyping?.()
		this.#highlighter.close()
		this.#opened.current = null
		opened.unfollow()
		opened.stopGeometry()
		opened.layer.unmount()
		releaseDocument(opened.key)
		this.#find.clear()
		this.#bridge.forget()
		this.#controls.saveError = null
		this.#sidebar.source.store = null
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

	/** A change to the annotations was refused: they wait for the PDF they belong to (said once per PDF). */
	#refused(): void {
		if (!this.#saidReadOnly) new Notice('These annotations wait for the new version of this PDF, and can’t be changed until it’s here.')
		this.#saidReadOnly = true
	}

	/**
	 * The PDF's own page labels and comments (`own/`), read in the background once it's open: the page field,
	 * the sidebar and source labels show the labels; the Notes tab lists the comments under *From the PDF*.
	 */
	#readOwn(opened: OpenedPdf): void {
		const current = () => this.#opened.current === opened
		const sidebar = this.#sidebar.source
		this.#controls.labels = null
		sidebar.labels = null
		sidebar.ownNotes = []
		void readPageLabels(opened.doc).then(
			(labels) => {
				opened.labels = labels
				if (!current()) return
				this.#controls.labels = labels
				sidebar.labels = labels
			},
			(error: unknown) => console.error('[Oxidian] PDFs: the PDF’s page labels could not be read', error)
		)
		void readOwnNotes(opened.doc, (notes) => (sidebar.ownNotes = notes), current).catch((error: unknown) =>
			console.error('[Oxidian] PDFs: the PDF’s own comments could not be read', error)
		)
	}

	/** The store's status changed: read-only while it waits for the PDF it belongs to. */
	#statusChanged(status: CompanionStore['status']): void {
		const waiting = status === 'waiting'
		this.#controls.waiting = waiting
		this.contentEl.toggleClass('is-read-only', waiting)
	}

	/** Reads the text lines of the page under a highlighter press (`line-snap.ts`), once per page. */
	#readLinesAt(e: PointerEvent): void {
		const opened = this.#opened.current
		if (!opened || this.#session.activeTool !== 'highlighter' || !this.plugin.settings.data.pdf.snapToLines) return
		const world = this.#nav.worldAt(e.clientX, e.clientY)
		const at = world ? this.#pageAt(world) : null
		if (at) this.#lines.warm(opened, at.page)
	}

	/* ── Layout and look ─────────────────────────────────────────────────── */

	#mode(): PdfThemeMode {
		const { darkMode, lightMode } = this.plugin.settings.data.pdf
		return this.#memory?.mode ?? (document.body.hasClass('theme-dark') ? darkMode : lightMode)
	}

	#layoutMode(): PdfLayout {
		return this.#memory?.layout ?? this.plugin.settings.data.pdf.layout
	}

	/** The view's turn of every page. */
	#rotation(): number {
		return this.#memory?.rotation ?? 0
	}

	/** Each page's turn as shown (index 0 = page 1): every page's, and its own (`view-memory.ts`). */
	#turns(): number[] {
		return pageTurnsFor(this.#memory, this.#opened.current?.geometries.length ?? 0)
	}

	/** *Room to write*: the companion note's, else this device's until the PDF has a note. */
	#roomToWrite(): number {
		return this.#opened.current?.store.companion.header.roomToWrite ?? this.#memory?.roomToWrite ?? 0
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
		this.#opened.current?.layer.setLook(this.#mode(), this.#theme())
		this.#controls.paper++
		this.#sidebar.source.look++
	}

	/**
	 * Places the pages again, the editor's elements with them.
	 * @param measured - the PDF's pages were (re)read; otherwise the layout, *Room to write* or the turn changed,
	 *   and the editor keeps its undo history where only the pages' places changed
	 */
	#layout(measured = true): void {
		const opened = this.#opened.current
		if (!opened) return
		const turns = this.#turns()
		this.#sidebar.source.aspects = opened.geometries.map((g, i) => {
			const { w, h } = displaySize(g, turns[i] ?? 0)
			return h / w
		})
		this.#sidebar.source.look++
		this.#bridge.layout(opened, measured)
	}

	/** Changes how this device shows this PDF, and remembers it. */
	#set(change: Partial<PdfViewMemory>): void {
		this.#memory = { ...(this.#memory ?? this.#nav.viewNow()), ...change }
		if (this.file) saveMemory(this.app, this.file.path, this.#memory)
	}

	/** *Room to write*: kept in the companion note once there is one, else on this device. */
	#setRoom(room: number): void {
		const opened = this.#opened.current
		if (opened?.store.exists) {
			if (!opened.store.change((c) => ({ ...c, header: { ...c.header, roomToWrite: room } }), opened)) return
		} else this.#set({ roomToWrite: room })
		this.#layout(false)
		this.#nav.refit()
	}

	/** Shows what cleared areas cover, or covers it again. */
	#showOriginals(on: boolean): void {
		this.#controls.uncovered = on
		this.#opened.current?.layer.setUncovered(on)
	}

	/* ── Pages and the PDF's own links ───────────────────────────────────── */

	/** The page whose box holds a world point, and the point in its user space. */
	#pageAt(world: DisplayPoint): { page: number; point: { x: number; y: number } } | null {
		const opened = this.#opened.current
		if (!opened) return null
		const { slots, matrices } = opened.arrangement
		const index = slots.findIndex(({ page: s }) => world.x >= s.x && world.x <= s.x + s.w && world.y >= s.y && world.y <= s.y + s.h)
		const slot = slots[index]?.page
		const matrix = matrices[index]
		if (!slot || !matrix) return null
		return { page: index + 1, point: toUser(matrix, { x: world.x - slot.x, y: world.y - slot.y }) }
	}

	/** A user-space rectangle on a page as a world box. */
	#worldBox(page: number, rect: UserRect): DisplayBox | null {
		const opened = this.#opened.current
		const slot = opened?.arrangement.slots[page - 1]?.page
		const matrix = opened?.arrangement.matrices[page - 1]
		if (!slot || !matrix) return null
		const box = rectToDisplay(matrix, rect)
		return { x: slot.x + box.x, y: slot.y + box.y, w: box.w, h: box.h }
	}

	/** The PDF link at a world point, while the pointer tools are in use. */
	#linkAt(world: DisplayPoint) {
		const tool = this.#session.activeTool
		if (tool !== 'select' && tool !== 'hand') return null
		return this.#opened.current?.layer.linkAt(world.x, world.y) ?? null
	}

	/** A click on a PDF link follows it: into the PDF, or out to a web or mail address. */
	#followLink(world: DisplayPoint): boolean {
		const under = this.#linkAt(world)
		const opened = this.#opened.current
		if (!under || !opened) return false
		const { target } = under.link
		if (target.kind === 'url') window.open(target.url)
		else if (target.kind === 'refused') new Notice(`This link wasn’t opened: ${target.url}\nLinks in PDFs may only open web and mail addresses.`)
		else
			void resolveDestination(opened.doc, target.dest).then(
				(to) => (to ? this.#nav.goTo(to.page, to.top, to.left) : new Notice('This link goes to a place the PDF doesn’t have.')),
				(error: unknown) => console.error('[Oxidian] PDFs: a link’s destination could not be read', error)
			)
		return true
	}

	/** *Zoom to area* until the person drags an area (or gives up), then the tool in use before (`PdfViewContext.pickArea`). */
	async #pickArea(): Promise<DisplayBox | null> {
		const before = this.#session.activeTool
		this.#session.setTool?.(this.#zoomArea.tool.id)
		const area = await this.#zoomArea.pick()
		if (this.#session.activeTool === this.#zoomArea.tool.id) this.#session.setTool?.(before)
		return area
	}

	/** Puts text on the clipboard and says so. */
	#copy(text: string, what: string): void {
		navigator.clipboard.writeText(text).then(
			() => new Notice(what),
			(error: unknown) => {
				console.error('[Oxidian] PDFs: the clipboard could not be written', error)
				new Notice('Couldn’t copy: the clipboard isn’t available.')
			}
		)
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
		const relayout = () => {
			this.#layout(false)
			this.#nav.refit()
		}
		showDisplayMenu(e, {
			layout: () => this.#layoutMode(),
			setLayout: (layout) => {
				this.#set({ layout })
				relayout()
			},
			fit: () => this.#nav.fit(),
			setFit: (fit) => {
				this.#set({ fit })
				this.#nav.applyFit()
			},
			mode: () => this.#mode(),
			setMode: (mode) => {
				this.#set({ mode })
				this.#applyLook()
			},
			room: () => this.#roomToWrite(),
			setRoom: (room) => this.#setRoom(room),
			turn: (by) => {
				this.#set({ rotation: (((this.#rotation() + by) % 360) + 360) % 360 })
				relayout()
			},
			page: () => this.#controls.page,
			turnPage: (by) => {
				this.#set({ pageTurns: turnedPage(this.#memory?.pageTurns, this.#controls.page, by) })
				relayout()
			},
			turned: () => this.#rotation() !== 0 || !!this.#memory?.pageTurns,
			turnUpright: () => {
				this.#set({ rotation: 0, pageTurns: undefined })
				relayout()
			},
			openOriginal: () => this.modes.openOriginal(this.leaf),
			openCompanion: () => this.file && openCompanionAsMarkdown(this.app, this.file),
			context: this.#context
		})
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

/** A byte count as megabytes, for the download message. */
function megabytes(bytes: number): string {
	return `${(bytes / 1_048_576).toFixed(bytes < 10_485_760 ? 1 : 0)} MB`
}
