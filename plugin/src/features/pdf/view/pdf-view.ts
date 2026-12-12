import { Component, FileView, MarkdownRenderer, Menu, Notice, Platform, Scope, setIcon, type TFile, type WorkspaceLeaf } from 'obsidian'
import { mount, unmount } from 'svelte'
import type OxidianPlugin from '../../../main'
import type { PdfLayout, PdfThemeMode } from '../../../settings/settings'
import type { FallbackView } from '../../../shared/view-switch'
import { openLink } from '../../../shared/open-link'
import { syncOf, watchSync } from '../../../shared/sync-notice'
import { mountDrawing } from '../../drawings/mount'
import { DrawingSession, drawingOptions, registerShortcuts, type DrawingHost } from '../../drawings/session.svelte'
import type { PageGeometry, UserRect } from '../core/types'
import { PageLayer, type BackgroundLayer } from '../render/page-layer'
import { parseColour, type Paper, type ThemeColours } from '../render/paper'
import { acquireDocument, displaySize, documentKey, loadPdfLib, openPdf, PdfPasswordCancelled, readGeometries, releaseDocument, resolveDestination } from '../render/pdfjs'
import type { PdfDocument, PdfJsLib } from '../render/pdfjs-types'
import type { Box, Camera } from '../render/visible'
import { PdfControls } from './controls.svelte'
import PdfControlsView from './PdfControls.svelte'
import { findInPages, matchRects, pageText, type PageText } from './temp-find'
import { layoutPages, type PageSlot } from './temp-layout'
import { loadMemory, pageOfSubpath, saveMemory, type PdfFit, type PdfViewMemory } from './view-memory'

/*
	──────────────────────────────
	          The PDF view
	──────────────────────────────
	Oxidian's view of a `.pdf` (`oxidian-pdf`): the drawing editor, with the PDF's pages as its background
	(`render/page-layer.ts`), the page field and find at the top, and a display menu (layout, fit, the page
	look, the view's turn). Opening a PDF never writes anything.

	→ KEY: written against pdf-editor's additions to the drawing editor (`DrawingHost.background`,
	  `hiddenTools`, `paperAt`; the session's `setCamera` and `fitBox`), typed here until they land. Without
	  them the editor shows no pages and the view can't move its camera.
	→ GOTCHA: annotations aren't saved yet (that's the companion note's task): a notice says so on the first change.
	→ GOTCHA: the page field and the display button are placed inside the editor's own top corners (found by
	  class), as the editor has no slot for a host's controls yet.
*/

export const pdfViewType = 'oxidian-pdf'

/** The parts of pdf-editor's `DrawingHost` contract this view provides (until they're in `session.svelte.ts`). */
interface PdfDrawingHost extends DrawingHost {
	background?: BackgroundLayer
	hiddenTools?: string[]
	paperAt?(x: number, y: number): Paper | null
}

/** The parts of pdf-editor's session contract this view calls; missing until they land. */
interface CameraControl {
	fitBox?(box: Box, padding?: number): void
	setCamera?(camera: Camera): void
	activeTool?: string
}

/** What the view needs from the view switch. */
export interface PdfViewModes {
	/** Opens the leaf's PDF in Obsidian's own viewer, and remembers that for the pane. */
	openOriginal(leaf: WorkspaceLeaf): void
}

/** Drawing tools that have no place on a PDF (charts, plots, mind maps, tables, pictures, icons, frames). */
const hiddenTools = ['chart', 'plot', 'mindmap', 'table', 'image', 'icon', 'frame']

/** Passwords that opened PDFs this session, by path. Kept in memory only, never saved. */
const passwords = new Map<string, string>()

/** Points to world units at "actual size": 100% is 96 dpi, and a point is 1/72 inch. */
const actualSize = 96 / 72

/** Room left around a page when fitting it (screen pixels). */
const fitPadding = 24

/** A PDF opened in the view. */
interface Opened {
	key: string
	doc: PdfDocument
	layer: PageLayer
	geometries: PageGeometry[]
	slots: PageSlot[]
	stopGeometry: () => void
	/** Each page's text, as read for find. */
	texts: Map<number, PageText>
}

export class PdfView extends FileView implements FallbackView {
	releasedTo: string | null = null
	navigation = true
	#session: DrawingSession
	#status: HTMLElement
	#editor: HTMLElement
	#unmountEditor: (() => void) | null = null
	#unmountControls: (() => void) | null = null
	#controls: PdfControls
	#opened: Opened | null = null
	/** Counts loads, so a slow one that's been overtaken drops its result. */
	#loads = 0
	#memory: PdfViewMemory | null = null
	/** A page asked for by a link before the pages were there. */
	#pendingPage: number | null = null
	#backgroundEl: HTMLElement | null = null
	#camera: Camera = { x: 0, y: 0, zoom: 1 }
	#size = { width: 0, height: 0 }
	/** The zoom the current fit set; a different zoom means the person zoomed by hand. */
	#fitZoom: number | null = null
	/** The fit still has to be applied once the editor has a size. */
	#fitPending = false
	#matches: { page: number; rects: UserRect[] }[] = []
	#searches = 0
	#press: { x: number; y: number } | null = null
	#warnedUnsaved = false

	/** What the editor is given as its background: the open document's pages, whichever that is. */
	#background: BackgroundLayer

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: OxidianPlugin,
		private modes: PdfViewModes
	) {
		super(leaf)
		const background: BackgroundLayer = (this.#background = {
			mount: (el) => {
				this.#backgroundEl = el
				this.#opened?.layer.mount(el)
			},
			view: (camera, size) => this.#cameraMoved(camera, size),
			unmount: () => {
				this.#opened?.layer.unmount()
				this.#backgroundEl = null
			}
		})
		const host: PdfDrawingHost = {
			renderText: (el, text) => this.#renderText(el, text),
			openLink: (href, newTab) => openLink(this.app, href, this.file?.path ?? '', newTab),
			loadView: () => this.#savedView(),
			saveView: (view) => this.#remember(view),
			background,
			hiddenTools,
			paperAt: (x, y) => this.#opened?.layer.paperAt(x, y) ?? null
		}
		this.#session = new DrawingSession(host, () => this.#changed())
		this.#session.options = this.#options()
		this.#controls = new PdfControls({
			goTo: (page) => this.#goTo(page, null),
			search: (query) => void this.#search(query),
			step: (by) => this.#step(by),
			findClosed: () => this.#search('')
		})
		this.scope = new Scope(this.app.scope)
		registerShortcuts(this.scope, this.#session, this.app.scope)
		this.scope.register(['Mod'], 'f', () => {
			this.#controls.openFind()
			return false
		})
		this.#status = this.contentEl.createDiv({ cls: 'oxidian-pdf-status' })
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

	async onOpen(): Promise<void> {
		// (The drawing view's class too: the same editor, so the same pane layout and phone spacing.)
		this.contentEl.addClass('oxidian-drawing-view', 'oxidian-pdf-view')
		this.#unmountEditor = mountDrawing(this.#editor, this.#session, 'edit')
		this.#standInBackground()
		this.#placeControls()
		this.register(watchSync(syncOf(this.plugin), (notice) => (this.#session.syncNotice = notice)))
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
	}

	async onClose(): Promise<void> {
		this.#close()
		this.#unmountControls?.()
		this.#unmountControls = null
		this.#unmountEditor?.()
		this.#unmountEditor = null
	}

	async onLoadFile(file: TFile): Promise<void> {
		await super.onLoadFile(file)
		this.#memory = loadMemory(this.app, file.path)
		await this.#load(file)
	}

	async onUnloadFile(file: TFile): Promise<void> {
		this.#close()
		await super.onUnloadFile(file)
	}

	async onRename(file: TFile): Promise<void> {
		await super.onRename(file)
		this.#session.path = file.path
	}

	/** A link's `#page=` moves the view there, over where this device last looked. */
	setEphemeralState(state: unknown): void {
		super.setEphemeralState(state)
		const subpath = (state as { subpath?: unknown } | null)?.subpath
		const page = typeof subpath === 'string' ? pageOfSubpath(subpath) : null
		if (page === null) return
		this.#pendingPage = page
		this.#applyPending()
	}

	onPaneMenu(menu: Menu, source: string): void {
		menu.addItem((item) =>
			item
				.setTitle('Open in Obsidian’s viewer')
				.setIcon('lucide-file-text')
				.setSection('pane')
				.onClick(() => this.modes.openOriginal(this.leaf))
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
		await this.#show(lib, doc, key)
	}

	/** Puts an opened document under the editor. */
	async #show(lib: PdfJsLib, doc: PdfDocument, key: string): Promise<void> {
		this.#close()
		const layer = new PageLayer(lib, doc, {
			mode: this.#mode(),
			theme: this.#theme(),
			keepPictures: this.plugin.settings.data.pdf.keepPictures,
			mobile: Platform.isMobile,
			onPage: (page) => (this.#controls.page = page)
		})
		const opened: Opened = { key, doc, layer, geometries: [], slots: [], stopGeometry: () => {}, texts: new Map() }
		this.#opened = opened
		try {
			opened.stopGeometry = await readGeometries(doc, (geometries) => {
				opened.geometries = geometries
				if (this.#opened === opened) this.#layout()
			})
		} catch (error) {
			console.error('[Oxidian] PDFs: the first page could not be read', error)
			this.#close()
			this.#showStatus(`This PDF couldn’t be opened: ${error instanceof Error ? error.message : String(error)}`)
			return
		}
		if (this.#opened !== opened) return
		this.#controls.pages = doc.numPages
		this.#controls.page = 1
		if (this.#backgroundEl) layer.mount(this.#backgroundEl)
		// Shown to the editor only now that the pages are placed: it restores the view (`#savedView`) when the
		// file changes, and a new file starts its own undo history.
		const path = this.file?.path ?? null
		this.#session.drawing = { version: 1, elements: [] }
		this.#session.file = path
		this.#session.path = path
		this.#fitPending = !this.#memory || (this.#memory.fit ?? 'width') !== 'free'
		this.#hideStatus()
		if (this.#size.width) layer.view(this.#camera, this.#size)
		this.#applyPending()
	}

	/** Lets go of the open document. */
	#close(): void {
		const opened = this.#opened
		if (!opened) return
		this.#opened = null
		opened.stopGeometry()
		opened.layer.unmount()
		releaseDocument(opened.key)
		this.#matches = []
		this.#controls.matches = 0
		this.#controls.current = -1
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
	}

	/** Places the pages for the layout and the view's turn. */
	#layout(): void {
		const opened = this.#opened
		if (!opened) return
		const rotation = this.#rotation()
		opened.slots = layoutPages(
			opened.geometries.map((g) => displaySize(g, rotation)),
			{ mode: this.#layoutMode(), roomToWrite: 0 }
		)
		opened.layer.setLayout(
			opened.slots.map((s) => s.page),
			opened.geometries.map(() => rotation)
		)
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

	/* ── The camera ──────────────────────────────────────────────────────── */

	#controlsOf(): CameraControl {
		return this.#session as unknown as CameraControl
	}

	/** The editor's camera moved (or it resized): the pages follow, and a fit is kept up. */
	#cameraMoved(camera: Camera, size: { width: number; height: number }): void {
		const resized = size.width !== this.#size.width || size.height !== this.#size.height
		this.#camera = { ...camera }
		this.#size = { ...size }
		this.#opened?.layer.view(camera, size)
		if (!this.#opened || !size.width) return
		if (this.#fitPending || (resized && this.#fit() !== 'free')) {
			this.#fitPending = false
			this.#applyFit()
		} else if (this.#fitZoom !== null && Math.abs(camera.zoom - this.#fitZoom) > 1e-6) {
			// Zoomed by hand: the fit lets go until it's chosen again.
			this.#fitZoom = null
			this.#set({ fit: 'free' })
		}
		this.#applyPending()
	}

	/** Moves the view to a page (its top, or a height on it in user space), keeping the zoom. */
	#goTo(page: number, top: number | null, left: number | null = null): void {
		const opened = this.#opened
		const slot = opened?.slots[page - 1]?.page
		if (!opened || !slot) return
		const zoom = this.#camera.zoom
		const spot = opened.layer.worldPoint(page, left, top) ?? { x: slot.x, y: slot.y }
		const y = top === null ? slot.y : spot.y
		this.#setCamera({ zoom, x: this.#size.width / 2 - (slot.x + slot.w / 2) * zoom, y: fitPadding - y * zoom })
	}

	#setCamera(camera: Camera): void {
		const control = this.#controlsOf()
		if (control.setCamera) control.setCamera(camera)
		else control.fitBox?.({ x: (0 - camera.x) / camera.zoom, y: (0 - camera.y) / camera.zoom, w: this.#size.width / camera.zoom, h: this.#size.height / camera.zoom }, 0)
	}

	/** Applies the fit to the page in view. */
	#applyFit(): void {
		const opened = this.#opened
		const fit = this.#fit()
		const slot = opened?.slots[this.#controls.page - 1]?.page
		if (!opened || !slot || fit === 'free' || !this.#size.width) return
		const { width, height } = this.#size
		// A spread's width is its row's: every page beside this one.
		const row = opened.slots.map((s) => s.page).filter((s) => s.y < slot.y + slot.h && slot.y < s.y + s.h)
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
		// (The editor's own zoom limits, so a fit it clamps isn't mistaken for zooming by hand.)
		const zoom = Math.min(8, Math.max(0.1, fitted))
		this.#fitZoom = zoom
		const x = width / 2 - (left + rowWidth / 2) * zoom
		const y = fit === 'page' || fit === 'height' ? height / 2 - (slot.y + slot.h / 2) * zoom : fitPadding - slot.y * zoom
		this.#setCamera({ x, y, zoom })
	}

	/**
	 * Goes to the page a link asked for, once the pages, the editor's size and its camera are there. Without the
	 * camera (until pdf-editor's `setCamera` lands) it waits for the editor to restore the view (`#savedView`).
	 */
	#applyPending(): void {
		const page = this.#pendingPage
		const control = this.#controlsOf()
		if (page === null || !this.#opened?.slots.length || !this.#size.width || !(control.setCamera || control.fitBox)) return
		this.#pendingPage = null
		this.#goTo(page, null)
	}

	/** What the editor restores when a PDF is shown: a link's page first, else where this device last looked. */
	#savedView(): { cx: number; cy: number; zoom: number } | null {
		const page = this.#pendingPage
		const slot = this.#opened?.slots[(page ?? 1) - 1]?.page
		if (page === null && this.#memory) return { cx: this.#memory.cx, cy: this.#memory.cy, zoom: this.#memory.zoom }
		if (!slot) return null
		this.#pendingPage = null
		return { cx: slot.x + slot.w / 2, cy: slot.y + slot.h / 2, zoom: this.#memory?.zoom ?? 1 }
	}

	/** The editor's camera came to rest: this device's view of the PDF is kept. */
	#remember(view: { cx: number; cy: number; zoom: number }): void {
		if (!this.#opened) return
		this.#set(view)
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
		const tool = this.#controlsOf().activeTool ?? 'select'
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
			let text = opened.texts.get(page)
			if (!text) {
				text = pageText(await opened.layer.textContent(page))
				opened.texts.set(page, text)
			}
			if (search !== this.#searches || this.#opened !== opened) return
			// → TODO(pdf-integration): pdf-core's `core/find.ts` findInPages (prepared pages, cached across keystrokes).
			for (const match of findInPages([text.text], query)) this.#matches.push({ page, rects: matchRects(text, match.start, match.end) })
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
		const slot = opened.slots[match.page - 1]?.page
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

	/** Puts the page field and find before the editor's zoom, and the display menu in its top right. */
	#placeControls(): void {
		const centre = this.#editor.querySelector<HTMLElement>('.oxidian-drawing-corner.is-top-center') ?? this.#editor.createDiv({ cls: 'oxidian-pdf-top' })
		const component = mount(PdfControlsView, { target: centre, anchor: centre.firstChild ?? undefined, props: { controls: this.#controls } })
		this.#unmountControls = () => void unmount(component)
		const right = this.#editor.querySelector<HTMLElement>('.oxidian-drawing-corner.is-top-right') ?? centre
		const button = createEl('button', { cls: 'clickable-icon oxidian-pdf-display', attr: { type: 'button', 'aria-label': 'Display: layout, fit, page colours, turn' } })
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
		menu.showAtMouseEvent(e)
	}

	/** After the pages moved: the fit again, or the page in view kept in view. */
	#refit(): void {
		if (this.#fit() !== 'free') this.#applyFit()
		else this.#goTo(this.#controls.page, null)
	}

	/**
	 * → TODO(pdf-integration): remove once the drawing editor mounts `DrawingHost.background` itself (pdf-editor).
	 *   Until then the pages are put under its canvas here, and follow the camera it writes on its world group.
	 *   Does nothing when the editor has mounted the background already.
	 */
	#standInBackground(): void {
		const root = this.#editor.querySelector<HTMLElement>('.oxidian-drawing-editor')
		const world = root?.querySelector('svg.oxidian-drawing-canvas > g[transform^="translate("]')
		if (this.#backgroundEl || !root || !world) return
		const el = root.createDiv({ cls: 'oxidian-pdf-stand-in' })
		root.prepend(el)
		this.#background.mount(el)
		const follow = () => {
			const camera = /translate\(([-\d.e]+)[ ,]+([-\d.e]+)\)\s*scale\(([-\d.e]+)\)/.exec(world.getAttribute('transform') ?? '')
			if (camera) this.#background.view({ x: Number(camera[1]), y: Number(camera[2]), zoom: Number(camera[3]) }, { width: el.clientWidth, height: el.clientHeight })
		}
		const moves = new MutationObserver(follow)
		moves.observe(world, { attributes: true, attributeFilter: ['transform'] })
		const resizes = new ResizeObserver(follow)
		resizes.observe(el)
		follow()
		this.register(() => {
			moves.disconnect()
			resizes.disconnect()
			this.#background.unmount()
			el.remove()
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

	#changed(): void {
		if (this.#warnedUnsaved) return
		this.#warnedUnsaved = true
		new Notice('Annotations on PDFs aren’t saved yet: they arrive with companion notes.')
	}
}

/** A byte count as megabytes, for the download message. */
function megabytes(bytes: number): string {
	return `${(bytes / 1_048_576).toFixed(bytes < 10_485_760 ? 1 : 0)} MB`
}
