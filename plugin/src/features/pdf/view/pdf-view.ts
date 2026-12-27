import { Component, FileView, Menu, Notice, Platform, Scope, setIcon, type App, type TFile, type ViewStateResult, type WorkspaceLeaf } from 'obsidian'
import { mount, unmount } from 'svelte'
import type OxidianPlugin from '../../../main'
import type { PdfLayout, PdfScrolling, PdfThemeMode } from '../../../settings/settings'
import { isModifierAlone } from '../../../shared/modifier-keys'
import type { FallbackView } from '../../../shared/view-switch'
import { openLink } from '../../../shared/open-link'
import { syncOf, watchSync } from '../../../shared/sync-notice'
import type { LiveHost, LiveLink } from '../../../shared/live-view'
import { registerScrollSurface } from '../../auto-scroll/surfaces'
import { elementAt } from '../../drawings/geometry'
import type { DrawingElement } from '../../drawings/model'
import type { PaperArea } from '../../drawings/paper-split'
import { askName, askWebAddress, pickEmbedTarget, renderVaultEmbed } from '../../drawings/embed-host'
import { imageUrl } from '../../drawings/media'
import { mountDrawing } from '../../drawings/mount'
import { renderDrawingText } from '../../drawings/text'
import { createTextEditor } from '../../drawings/markdown-editor'
import { plainFieldTyping, typingRulesOf } from '../../variables/plain-field-typing'
import type { VariablesService } from '../../variables/service'
import { DrawingSession, type DrawingBackground, type DrawingHost } from '../../drawings/session.svelte'
import type { Tool } from '../../drawings/tools'
import { companionPathFor, pdfPathForCompanion } from '../core/companion'
import { displaySize, rectToDisplay, toUser, type DisplayBox, type DisplayPoint } from '../core/coords'
import { layoutBounds } from '../core/layout'
import { parseTarget } from '../core/link'
import type { PdfTarget, UserRect } from '../core/types'
import { PageLayer } from '../render/page-layer'
import { pageText, PageTexts } from '../render/page-text'
import { parseColour, type ThemeColours } from '../render/paper'
import { readOwnNotes, readPageLabelsFor } from '../own/read'
import { showWhileDownloading, type DownloadStatus } from './download-status'
import { acquireDocument, documentKey, loadPdfLib, openPdf, PdfPasswordCancelled, readGeometries, readMetadata, releaseDocument, resolveDestination, TooManyPdfsOpen } from '../render/pdfjs'
import type { PdfDocument, PdfJsLib } from '../render/pdfjs-types'
import { CompanionStore, type CompanionSource } from '../store/companion-store.svelte'
import { fingerprintOf } from '../store/fingerprint'
import { openCompanionAsMarkdown } from '../store/pair'
import { actualSize, CameraNav, fitPadding } from './camera-nav'
import { PdfControls } from './controls.svelte'
import { addExtensionItems, showDisplayMenu } from './display-menu'
import { EditorBridge } from './editor-bridge'
import { attachView, extensionTargets, giveEditorComments, extensionTools, menuItemsFor, type PdfViewContext } from './extensions'
import { FindSearch } from './find-search'
import { canvasBox } from './handle-layer'
import { pdfEditorOptions, pdfHiddenFeatures } from './editor-options'
import { ClearedMarkers } from './cleared-markers'
import { Highlighter } from './highlighter'
import { RecognitionView } from './recognition-view'
import { markTools, selectsText, selectTextTool, ZoomArea } from './host-tools'
import { bareKey, registerViewKeys } from './keys'
import { KeyCapture } from './keys-capture'
import { drawnStroke, LineBoxes } from './line-snap'
import { HiddenMarks } from './hidden-marks.svelte'
import { OpenedRef, type OpenedPdf } from './opened-pdf.svelte'
import { followPieces, pdfPieces, withoutOpenPieces } from './pieces'
import { pagesBox, scrollRange } from './page-scroll'
import { PdfLive, pdfSharedSpace } from './pdf-live'
import { PagePointer } from './page-pointer'
import PdfControlsView from './PdfControls.svelte'
import PdfZoomLabelView from './PdfZoomLabel.svelte'
import { controlsPlace } from './controls-place'
import { SidebarBridge } from './sidebar-bridge'
import { forgetTextBoxes, pointsAtText, TextHover, type TextHoverHost } from './text-hover'
import { PenWatch } from './pen-watch'
import { TouchInput } from './touch-input'
import { TouchText } from './touch-text'
import { loadMemory, onModeChosen, saveMemory, shownTurns, turnedPage, type PdfViewMemory } from './view-memory'
import { PageLook } from './page-look'
import { watch } from './watch.svelte'
import { addressTitle, shownAddress, webLinkChoices } from './web-link'
import { pdfScrollSurface, pdfWheelScroll } from './reader-input'
import { WheelGlide } from './wheel-scroll'
import { pluginColorHost } from '../../../shared/color-host'

/*
	──────────────────────────────
	          The PDF view
	──────────────────────────────
	Oxidian's view of a `.pdf` (`oxidian-pdf`): the drawing editor, with the PDF's pages as its background
	(`render/page-layer.ts`) and the PDF's companion note as its drawing (`store/companion-store.svelte.ts`).
	The editor is `PdfEditor`, a component mounted in an element: the view's pane (`PdfView`), or an embed's
	place in a note while it's edited there (`mountPdfEditor`, limited to the embed's pages). This file opens
	and closes PDFs and wires the parts, each in its own module:
	- `editor-bridge.ts`: the companion note ↔ the editor (ink in each page's user space, pages making room);
	- `camera-nav.ts`: the camera, fits, going to pages and links' places, the zoom menu, and, with
	  `page-scroll.ts`, the pages kept centred as a reader scrolls; `wheel-scroll.ts`: the wheel, smoothly;
	- `find-search.ts`, `display-menu.ts`, `sidebar-bridge.ts`: find, the display menu, the page sidebar;
	- `keys-capture.ts`, `page-pointer.ts`: keys and clicks heard before the editor;
	- `extensions.ts`: how later features add tools, pop-up items, menu items and the rest
	  (`registerPdfViewExtension`), without editing this file.
	Opening a PDF never writes anything.

	→ KEY: the editor's host contract (`DrawingHost.background`, `hostTools`, `hiddenTools`, `paperAt`,
	  `highlightPaperAt`, `paperAreas`, `drawn`, `created`, `attachTargets`; the session's `setCamera`, `fitBox` and `activeTool`) is what puts the pages
	  under it and lets the view move its camera.
	→ KEY: an embed's editor and a view of the same PDF share one companion store (`CompanionStore.open`), so
	  what's drawn in one shows in the other. The embed has no sidebar, display menu, page field or find; its
	  camera is its own (never saved), its layout a column of its pages, and its look the view's for the PDF.
	→ KEY: the middle button is the auto-scroll feature's (`auto-scroll/surfaces.ts`): a drag pans, over the text
	  layer too (which a press reaches past the canvas, `text-hover.ts`), and a click or a hold auto-scrolls. It
	  and the wheel are `reader-input.ts`'s; `reader-input.test.ts` grades that they're connected here.
	→ GOTCHA: whether there are scrollbars (`DrawingHost.scrollBounds`) is read once, as the editor mounts: the
	  method is given in the constructor, never later.
	→ GOTCHA: the page field and the display button are placed inside the editor's own top corners (found by
	  class), the editor's zoom is moved under its top left's undo and redo (`controls-place.ts`), and the zoom
	  label replaces the editor's own, as the editor has no slot for a host's controls.
	→ GOTCHA: closing the pane (or loading another PDF) ends any text being typed FIRST, while the PDF is still
	  open: the editor's last change has nowhere to go once `#close` has let go of it.
*/

export const pdfViewType = 'oxidian-pdf'

/** What the view needs from the view switch. */
export interface PdfViewModes {
	/** Opens the leaf's PDF in Obsidian's own viewer, and remembers that for the pane. */
	openOriginal(leaf: WorkspaceLeaf): void
}

/**
 * Drawing tools that have no place on a PDF (charts, plots, mind maps, Mermaid diagrams, tables, pictures,
 * icons, frames): each makes a thing of its own rather than a mark on the page. A Mermaid diagram is a mind
 * map's kind: a block of shapes laid out in the view's middle, over the page's words.
 *
 * → NOTE: *Note, block or spreadsheet* (B) and *Website or video* (W) stay: an embed beside a passage (the
 *   note about it, the lecture that explains it) is an annotation. Neither can be drawn into a saved copy,
 *   which leaves them out and says so (`write/drawing-items.ts`), and a PDF embed in a note draws one as its box.
 */
const hiddenTools: Tool[] = ['chart', 'plot', 'mindmap', 'mermaid', 'table', 'image', 'icon', 'frame']

/** The pages' paper before a PDF has opened: none, and the same array each time (`DrawingHost.paperAreas`). */
const noAreas: readonly PaperArea[] = []

/** How near a shape a finger's tap selects it (screen pixels), as the editor picks one; a double-tap there doesn't zoom. */
const tapShapeReach = 6

/** Passwords that opened PDFs this session, by path. Kept in memory only, never saved. */
const passwords = new Map<string, string>()

/** An embed edited in place (`embed/pdf-embed.ts`): what the editor shows of the PDF, and how it's left. */
export interface PdfEditorEmbed {
	/** The pages shown, 1-based, in the embed's order; the others are kept out of sight (`LayoutOptions.only`). */
	pages: readonly number[]
	/** A region embed's part of its page: the fits frame it, and the page around it stays in reach. */
	region: { page: number; rect: UserRect } | null
	/** The editor's height, in pixels. */
	height: number
	/** *Done*, or Escape with nothing selected: the embed shows its picture again. */
	done(): void
}

/** Where the editor is shown, and what that place adds. */
export interface PdfEditorOptions {
	/** In the view: opens the PDF in Obsidian's own viewer (the display menu's item). */
	openOriginal?(): void
	/** In an embed: its pages, region and Done; absent in the view, which has the sidebar and display menu. */
	embed?: PdfEditorEmbed
}

/** The editor over a PDF's pages, mounted in `contentEl`: the PDF view's, or an embed's edited in place. */
export class PdfEditor extends Component {
	/** The PDF shown; null before one is. */
	file: TFile | null = null
	/** The editor's shortcuts: the view's scope, or pushed while an embed's editor has the focus. */
	readonly scope: Scope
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
	/** The others in the PDF, and (the view's) the companion note bound live (`pdf-live.ts`). */
	#live: PdfLive
	/** The page sidebar: the view's only. */
	#sidebar: SidebarBridge | null
	#pointer: PagePointer
	#keys: KeyCapture
	/** Offers to recognise the text of pages that have none, and gives those pages their words (`recognition.svelte.ts`). */
	#recognition: RecognitionView
	/** What the editor is given (its tools are set when it mounts). */
	#host: DrawingHost
	#highlighter: Highlighter
	#textHover: TextHover
	/** A finger's gestures that move the view: a fling, a pinch under the text tools, a double-tap (`touch-input.ts`). */
	#touch: TouchInput
	/** Text selected with a finger: a long-press, a text tool's drag, its handles (`touch-text.ts`). */
	#touchText: TouchText
	/** The pens on the view: palm rejection for both of the above (`pen-watch.ts`). */
	#pens = new PenWatch(() => this.#session.options.palmRejection)
	/** Notches of the wheel, gliding (`wheel-scroll.ts`). */
	#glide: WheelGlide
	/** The wheel the editor hands over (`DrawingHost.scrollWheel`, `reader-input.ts`). */
	#wheel: (e: WheelEvent) => boolean
	/** The pages' text lines, read ahead for highlighter strokes to snap to (`line-snap.ts`). */
	#lines = new LineBoxes()
	#opened = new OpenedRef()
	/** What extensions hide (`PdfViewContext.hide`): the editor, the clicks on the pages and hovers all leave it be. */
	#hidden = new HiddenMarks()
	#context: PdfViewContext
	/** Counts loads, so a slow one that's been overtaken drops its result. */
	#loads = 0
	#memory: PdfViewMemory | null = null
	/** The pages' look: chosen, kept and followed (`page-look.ts`). */
	#look: PageLook
	/**
	 * An embed's own camera and fit: none until the editor first comes to rest (so the fit goes first), then kept
	 * while it's edited, never saved (this device's view of the PDF is the view's).
	 */
	#embedView: PdfViewMemory | null = null
	#backgroundEl: HTMLElement | null = null
	/** The read-only notice was shown for this PDF. */
	#saidReadOnly = false
	#sidebarEl: HTMLElement | null
	#scopePushed = false

	/** @param service - the Variables feature's: the values text boxes show (`#renderText`), in the view and in an embed */
	constructor(
		readonly app: App,
		private plugin: OxidianPlugin,
		private service: VariablesService,
		readonly contentEl: HTMLElement,
		private options: PdfEditorOptions = {}
	) {
		super()
		const view = this
		const opened = () => this.#opened.current
		const embed = options.embed
		this.#controls = new PdfControls({
			goTo: (page) => this.#nav.goTo(page, null),
			search: (query) => void this.#find.search(query),
			step: (by) => this.#find.step(by),
			findClosed: () => void this.#find.search(''),
			actualSize: () => this.#nav.zoomTo(actualSize),
			zoomMenu: (e) => this.#nav.zoomMenu(e),
			back: () => this.#zoomArea.back(),
			showOriginals: (on) => this.#showOriginals(on),
			say: (message) => new Notice(message)
		})
		this.#look = new PageLook({
			store: () => this.#opened.current?.store ?? null,
			origin: () => this.#opened.current,
			memory: () => this.#memory,
			remember: (mode) => this.#set({ mode }),
			settings: () => this.plugin.settings.data.pdf,
			dark: () => document.body.hasClass('theme-dark'),
			shown: () => this.#opened.current?.layer.mode ?? null,
			show: () => this.#applyLook(),
			refused: () => this.#refused()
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
			renderText: (el, text, id, edit) => this.#renderText(el, text, id, edit),
			// Text boxes are typed in Obsidian's editor, as a drawing's are: maths, `{{` values and answers live as
			// they're typed. Its note is the companion note, as for `renderText`.
			createTextEditor: (el, options) => createTextEditor(this.app, el, { ...options, sourcePath: this.#notePath() }),
			plainFieldTyping: (before, typed) => plainFieldTyping(before, typed, typingRulesOf(this.plugin.settings.data)),
			// (A double-click that misses a word meant to be selected mustn't leave a text box: the Text tool places one.)
			textOnDoubleClick: false,
			// (Points, as a form's own text is: 8 to 12. A drawing's 20 stands out of the line it's written on.)
			newTextSize: 12,
			// (An element is in its page's user space in the note, and rounded there: `asWritten`.)
			ownCoordinates: true,
			// (Not an embed's: the active view is the note around it.)
			activeView: () => {
				const view = embed ? null : this.app.workspace.activeLeaf?.view.containerEl
				return view?.contains(this.contentEl) ? view : null
			},
			// The embed tools (B and W): links are read from the companion note, as text boxes' are.
			renderEmbed: (el, link) => renderVaultEmbed(this.app, el, link, this.#notePath()),
			pickEmbed: () => pickEmbedTarget(this.app, this.#notePath()),
			askWebAddress: (initial) => askWebAddress(this.app, initial),
			// An embed's caption, and a pen saved as a brush (brushes are the drawings' own, shared with them).
			askName: (title, initial, options) => askName(this.app, title, initial, options),
			saveBrushes: (brushes) => {
				this.plugin.settings.data.drawings.brushes = brushes
				this.plugin.settings.changed()
			},
			// The colour menus' tabs and My Palette, as a drawing's.
			colors: pluginColorHost(this.plugin),
			openLink: (href, newTab) => openLink(this.app, href, this.file?.path ?? '', newTab),
			// (Placed pictures: a photographed signature. Without it each is a "Missing image" box.)
			imageUrl: (src) => imageUrl(this.app, src, this.file?.path ?? ''),
			loadView: () => this.#nav.savedView(),
			saveView: (saved) => this.#nav.remember(saved),
			background,
			hiddenTools,
			hiddenFeatures: pdfHiddenFeatures,
			// (Reads `controls.paper`, so the elements take their colours again when the pages' paper changes.)
			paperAt: (x, y) => {
				void this.#controls.paper
				return opened()?.layer.paperAt(x, y) ?? null
			},
			highlightPaperAt: (x, y) => {
				void this.#controls.paper
				return opened()?.layer.highlightPaperAt(x, y) ?? null
			},
			// (Ink across a page's edge is drawn in each paper's colours, `drawings/paper-split.ts`.)
			paperAreas: () => {
				void this.#controls.paper
				return opened()?.layer.paperAreas() ?? noAreas
			},
			scrollWheel: (e) => this.#wheel(e),
			// A finger pans the pages with the pointer tool, as a phone's reader scrolls (design → Phones), and flings.
			fingerPans: true,
			panReleased: (e) => this.#touch.panReleased(e),
			// (A highlighter stroke held straight over a line of text snaps to it first, unless turned off.)
			drawn: (stroke) => drawnStroke(this.plugin.settings.data.pdf, this.#lines, opened(), stroke),
			created: (el) => this.#bridge.created(opened(), el),
			attachTargets: () => {
				// (Read so arrows are routed again when the pages move or the highlights change.)
				void this.#controls.paper
				return this.#bridge.attachTargets(opened())
			},
			hides: (el) => this.#hidden.hides(el),
			// Cleared areas, selected beside the elements (`highlighter.ts`).
			marks: {
				marqueed: (box, add) => {
					this.#highlighter.marqueed(box, add)
					this.#recognition.marqueed(box)
				},
				selected: () => this.#highlighter.areas.ids.length > 0,
				deleteSelected: () => this.#highlighter.deleteAreas()
			}
		}
		// (The editor shows *Done*, and takes Escape with nothing selected for it.)
		if (embed) host.done = () => embed.done()
		// Scrollbars over the pages, in the view (an embed's few pages show whole), with the room the limits keep
		// (`scrollRange`). Reads `controls.paper` and the camera, so they follow the pages placed again and the zoom.
		else
			host.scrollBounds = () => {
				void this.#controls.paper
				const now = opened()
				const pages = now ? pagesBox(now.arrangement.slots) : null
				return pages && scrollRange(pages, this.#session.camera.zoom, fitPadding)
			}
		// The others in the PDF see this person's pointer and what's in hand in each page's space, not this device's
		// layout (`pdf-live.ts`).
		host.shared = pdfSharedSpace(opened)
		this.#session = new DrawingSession(host, (drawing) => {
			const now = opened()
			if (now) this.#bridge.changed(now, drawing)
		})
		this.#live = new PdfLive(plugin, this.#session)
		this.#session.options = this.#options()
		this.#nav = new CameraNav({
			opened,
			session: this.#session,
			controls: this.#controls,
			memory: () => (embed ? this.#embedView : this.#memory),
			set: (change) => this.#set(change),
			backgroundEl: () => this.#backgroundEl,
			bounds: () => (embed ? this.#shownBounds() : null),
			focus: () => (embed?.region ? this.#worldBox(embed.region.page, embed.region.rect) : null),
			scrolling: embed ? undefined : () => this.#scrolling(),
			opensAsReader: !embed,
			jumped: () => {
				this.#glide.stop()
				this.#touch.fling.stop()
			}
		})
		this.#find = new FindSearch({ opened, controls: this.#controls, nav: this.#nav, foundTextless: (pages) => this.#recognition.foundTextless(pages) })
		this.#bridge = new EditorBridge({
			session: this.#session,
			pagesChanged: () => this.#controls.paper++,
			coversChanged: (has) => (this.#controls.hasCovers = has),
			layoutOptions: () => ({ rotation: this.#turns(), mode: this.#layoutMode(), roomToWrite: this.#roomToWrite(), only: embed?.pages }),
			refused: (why) => {
				if (why === 'measuring') new Notice('This PDF’s page sizes are still being read. Draw again in a moment.')
				else this.#refused()
			}
		})
		this.#sidebar = embed
			? null
			: new SidebarBridge({
					app: this.app,
					plugin,
					file: () => this.file,
					opened,
					nav: this.#nav,
					goToTarget: (target) => this.#nav.goToTarget(target),
					refused: () => this.#refused()
				})
		this.#status = this.contentEl.createDiv({ cls: 'oxidian-pdf-status' })
		// (First in the row that holds the pages: the sidebar's column, or its drawer over them.)
		this.#sidebarEl = embed ? null : this.contentEl.createDiv()
		this.#editor = this.contentEl.createDiv({ cls: 'oxidian-pdf-editor' })
		// A finger's drag on the pages is the view's (design → Phones): Obsidian's phone app would take a quick one as its
		// own swipe, pulling down its command palette or a side drawer, unless it starts in an element marked so. (Its
		// other way out, an inline `touch-action: none`, is never set here: the canvas's comes from the style sheet.)
		this.#editor.dataset.ignoreSwipe = 'true'
		this.#keys = new KeyCapture(this.#editor)
		this.#glide = new WheelGlide(
			() => this.#editor.ownerDocument.defaultView,
			(dx, dy) => this.#nav.glideBy(dx, dy)
		)
		this.#wheel = pdfWheelScroll({
			step: () => this.plugin.settings.data.pdf.wheelStep,
			view: () => this.#nav.size,
			readsNotches: !Platform.isMacOS,
			reducedMotion: () => !!this.#editor.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
			glide: this.#glide,
			scrollBy: (dx, dy) => this.#nav.scrollBy(dx, dy)
		})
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
			get pagesPlaced() {
				return view.#controls.paper
			},
			session: this.#session,
			el: this.#editor,
			embed: !!embed,
			worldAt: (x, y) => this.#nav.worldAt(x, y),
			pageAt: (world) => this.#pageAt(world),
			worldBox: (page, rect) => this.#worldBox(page, rect),
			goTo: (page, top) => this.#goTo(page, top ?? null),
			selection: () => this.#highlighter.selection,
			onKey: (handler) => this.#keys.add(handler),
			onPagePointer: (handler) => this.#pointer.add(handler),
			refused: () => this.#refused(),
			copy: (text, what) => this.#copy(text, what),
			get password() {
				return view.file ? (passwords.get(view.file.path) ?? null) : null
			},
			pickArea: () => this.#pickArea(),
			zoomBack: () => this.#zoomArea.back(),
			hide: (test) => this.#hidden.add(test)
		}
		this.#host = host

		this.scope = new Scope(this.app.scope)
		// (Find and the sidebar are the view's: an embed has neither, and its Ctrl/Cmd+F goes on to Obsidian.)
		registerViewKeys(this.scope, this.#session, this.app.scope, embed ? null : { find: () => this.#controls.openFind(), bookmark: () => this.#sidebar?.source.addBookmark() })
		// The view's bare keys: Z back to the zoom before a zoom to area, U held shows what cleared areas cover.
		this.#keys.add((e, down) => bareKey(e, 'z') && !e.shiftKey && down && !e.repeat && this.#zoomArea.back())
		this.#keys.add((e, down) => {
			if (!bareKey(e, 'u')) return false
			if (!e.repeat) opened()?.layer.setUncovered(down || this.#controls.uncovered)
			return true
		})
		this.#pointer.add({ hover: (e, world) => !!this.#linkAt(world), click: (e, world) => this.#followLink(e, world) })
		this.#highlighter = new Highlighter({
			app: this.app,
			opened,
			session: this.#session,
			el: this.#editor,
			context: this.#context,
			elements: () => this.#shownElements(),
			hides: (mark) => this.#hidden.hides(mark),
			refused: () => this.#refused()
		})
		this.#recognition = new RecognitionView({
			app: this.app,
			el: this.#editor,
			session: this.#session,
			opened,
			pageInView: () => this.#controls.page,
			worldAt: (x, y) => this.#nav.worldAt(x, y),
			pageAt: (world) => this.#pageAt(world),
			worldBox: (page, rect) => this.#worldBox(page, rect),
			elements: () => this.#shownElements(),
			fingersOnlyMove: () => this.#pens.fingersOnlyMove,
			textRead: (page) => {
				const now = opened()
				if (!now) return
				now.source.texts()?.forget(page)
				// (On each page showing them: its own, and those its parts were moved to.)
				for (const on of now.layer.pagesShowing(page)) this.#textChanged(now, on)
			}
		})
		const hover: TextHoverHost = {
			opened,
			session: this.#session,
			worldAt: (x, y) => this.#nav.worldAt(x, y),
			pageAt: (world) => this.#pageAt(world),
			elements: () => withoutOpenPieces(this.#shownElements(), this.#session.selectedIds)
		}
		this.#textHover = new TextHover(this.#editor, hover)
		this.#touchText = new TouchText({
			el: this.#editor,
			session: this.#session,
			opened,
			camera: () => this.#session.camera,
			pagesPlaced: () => this.#controls.paper,
			worldAt: (x, y) => this.#nav.worldAt(x, y),
			pageAt: (world) => this.#pageAt(world),
			onText: (e) => pointsAtText(hover, e),
			holdPopup: (on) => this.#highlighter.holdPopup(on),
			readSelection: () => this.#highlighter.readSelection(),
			pan: (dx, dy) => this.#nav.scrollBy(-dx, -dy),
			pens: this.#pens
		})
		this.#touch = new TouchInput({
			el: this.#editor,
			session: this.#session,
			camera: () => this.#nav.camera,
			setCamera: (camera) => this.#nav.setCamera(camera),
			carryBy: (dx, dy) => this.#nav.carryBy(dx, dy),
			viewBox: () => canvasBox(this.#editor),
			// (A link or a mark under it, or a shape, as the pages' clicks and the editor would take it.)
			tapTaken: (e) => {
				const world = this.#nav.worldAt(e.clientX, e.clientY)
				return this.#pointer.over(e) || (!!world && !!elementAt(this.#shownElements(), world, tapShapeReach / this.#session.camera.zoom))
			},
			pens: this.#pens
		})
	}

	/** The cleared areas' markers beside the pages (`cleared-markers.ts`), on the comments' side. */
	#clearedMarkers(): ClearedMarkers {
		return new ClearedMarkers({
			el: this.#editor,
			opened: () => {
				const now = this.#opened.current
				return now && { annotations: now.store.companion.annotations, slots: now.arrangement.slots }
			},
			camera: () => this.#session.camera,
			pagesPlaced: () => this.#controls.paper,
			worldBox: (page, rect) => this.#worldBox(page, rect),
			hides: (mark) => this.#hidden.hides(mark),
			side: () => this.plugin.settings.data.comments.side,
			areas: this.#highlighter.areas,
			hover: (id) => this.#opened.current?.layer.setHovered(id),
			select: (id) => this.#highlighter.selectArea(id),
			// (The view moves the opposite way to what comes into it.)
			pan: (dx, dy) => this.#nav.scrollBy(-dx, -dy)
		})
	}

	/** The editor's elements but those hidden (`#hidden`): a hidden shape over a highlight or text doesn't take its click. */
	#shownElements(): DrawingElement[] {
		return this.#bridge.canvasElements().filter((el) => !this.#hidden.hides(el))
	}

	/** What extensions are given (`extensions.ts`); the view's more menu reads its items with it. */
	get context(): PdfViewContext {
		return this.#context
	}

	onload(): void {
		const embed = this.options.embed
		// (The drawing view's class too, in the pane: the same editor, so the same pane layout and phone spacing.)
		if (embed) this.contentEl.addClass('oxidian-pdf-view', 'oxidian-pdf-embed-view')
		else this.contentEl.addClass('oxidian-drawing-view', 'oxidian-pdf-view')
		// (Read once by the editor as it mounts: extensions' tools join the view's own. Made here, not when the view
		// is made, so extensions registered later in the plugin's start still make it.)
		this.#host.hostTools = [this.#zoomArea.tool, selectTextTool, ...markTools, ...extensionTools(this.#context)]
		// (The comments adapter's: the editor's own Comment tool and Shift+C, and a layer over it for pins and cards.)
		giveEditorComments(this.#host, this.#context)
		this.#host.pieces = pdfPieces(this.#context)
		this.#unmountEditor = mountDrawing(this.#editor, this.#session, 'edit', embed ? { height: embed.height } : {})
		this.#placeControls()
		if (this.#sidebar && this.#sidebarEl) this.#sidebar.mount(this.#sidebarEl, this.contentEl)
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
		// Parts of the pages moved elsewhere: their originals covered, the pages' text with them.
		this.register(
			followPieces({
				opened: () => this.#opened.current,
				hides: (annotation) => this.#hidden.hides(annotation),
				textChanged: (opened, page) => this.#textChanged(opened, page)
			})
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
				// (The settings' scrolling, for a PDF with none chosen for it.)
				this.#nav.keepOnPages()
			})
		)
		// The middle button: a drag pans (over the text too), a click or a hold auto-scrolls the pages.
		this.register(registerScrollSurface(this.#editor, pdfScrollSurface(this.#nav, () => !!this.#opened.current)))
		this.register(() => this.#glide.stop())
		// (Before the pages' clicks: the lift after a long-press, and the tap that stops a fling, are nobody's.)
		this.#pens.listen(this, this.#editor)
		this.#touchText.listen(this)
		this.#touch.listen(this)
		this.#pointer.listen(this)
		this.#keys.listen(this)
		this.#highlighter.listen(this, this.#keys, this.#pointer)
		this.#textHover.listen(this)
		this.#recognition.listen(this)
		// Each cleared area's marker beside the pages (the view only: an embed has no gutter).
		if (!embed) this.#clearedMarkers().listen(this)
		// A highlighter press reads its page's text lines, so the stroke can snap to one when it ends.
		this.registerDomEvent(this.#editor, 'pointerdown', (e) => this.#readLinesAt(e), { capture: true })
		this.registerDomEvent(window, 'blur', () => this.#opened.current?.layer.setUncovered(this.#controls.uncovered))
		if (embed) this.#keepToItself()
		this.#detachExtensions = attachView(this.#context)
	}

	/**
	 * Lets go of the PDF, writing what's unsaved (text being typed included), then takes the editor out: what the
	 * view's `onClose` did, in its order. Call it before unloading.
	 *
	 * → GOTCHA: Obsidian unloads a view (and so this, its child) BEFORE its `onClose`: unmounting the editor in
	 *   `onunload` would end the typing (and the extensions' hold) after the editor had gone.
	 */
	async close(): Promise<void> {
		this.#detachExtensions?.()
		this.#detachExtensions = null
		// Text still being typed is part of the last save (`#close` does this too, but only while a PDF is open).
		this.#session.finishTyping?.()
		// (A load still on its way is dropped: there's nothing left to show it in.)
		this.#loads++
		await this.#close()
		this.#sidebar?.destroy()
		this.#unmountControls?.()
		this.#unmountControls = null
		this.#unmountEditor?.()
		this.#unmountEditor = null
	}

	onunload(): void {
		this.#popScope()
	}

	/** Shows a PDF (the one shown before, if any, was let go of with `unloadFile`). */
	async loadFile(file: TFile): Promise<void> {
		this.file = file
		this.#memory = loadMemory(this.app, file.path)
		this.#zoomArea.clear()
		this.#saidReadOnly = false
		await this.#load(file)
	}

	/** Lets go of the PDF shown, before another is loaded. */
	async unloadFile(): Promise<void> {
		await this.#close()
	}

	/** The PDF was renamed: the editor's undo history and links follow it. */
	renamed(file: TFile): void {
		if (file === this.file) this.#session.path = file.path
	}

	/** Moves the view to a link's place, over where this device last looked. */
	goToTarget(target: PdfTarget): void {
		this.#nav.goToTarget(target)
		// (A comment's pin: its card opens, `onTarget`.)
		extensionTargets(target, this.#context)
	}

	/** Shows or hides the page sidebar (the top-left button, the command), remembered on this device. */
	toggleSidebar(): void {
		this.#sidebar?.toggle()
	}

	/** Puts the keyboard in the editor (an embed's, once it's shown). */
	focus(): void {
		this.#editor.querySelector<HTMLElement>('.oxidian-drawing-editor')?.focus({ preventScroll: true })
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
			// Its size and what sync does first while the download waits, then a bar once sync downloads it
			// (`download-status.ts`).
			const show = (status: DownloadStatus) => {
				if (current()) this.#showDownload(status)
			}
			const progress = () => this.plugin.sync?.progress ?? null
			if (!(await showWhileDownloading(show, file.path, placeholder.size, progress, engine.downloadNow(file.path)))) {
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
			else if (error instanceof TooManyPdfsOpen) {
				new Notice(error.message)
				this.#showStatus(error.message, [['Try again', () => void this.#load(file)]])
			} else {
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
		// (A page with no text of its own gets the words this device recognised on it before, if any.)
		const recognition = this.#recognition.prepare(file, () => this.#fingerprint(file), passwords.has(file.path))
		const layer = new PageLayer(lib, doc, {
			mode: this.#mode(),
			theme: this.#theme(),
			keepPictures: this.plugin.settings.data.pdf.keepPictures,
			mobile: Platform.isMobile,
			onPage: (page) => {
				this.#controls.page = page
				if (this.#sidebar) this.#sidebar.source.currentPage = page
			},
			recognised: recognition.recognised
		})
		// The pages' text twice: the PDF's own, which the note's quotes are found in when the PDF changes and *Redact every
		// match* searches, and as it's shown, with the parts moved elsewhere where they are now (the same where none are).
		const ownTexts = new PageTexts(doc.numPages, async (page) => pageText(await layer.textContent(page)), (page) => layer.charEdges(page), (page) => layer.edgesIfRead(page))
		const texts = new PageTexts(
			doc.numPages,
			async (page) => {
				const shown = await layer.shownText(page)
				return shown === (await layer.textContent(page)) ? ownTexts.text(page) : pageText(shown)
			},
			(page) => layer.shownEdges(page),
			(page) => layer.shownEdgesIfRead(page)
		)
		const source: CompanionSource = {
			fingerprint: () => this.#fingerprint(file),
			pageCount: () => doc.numPages,
			texts: () => ownTexts,
			shownTexts: () => texts,
			say: (message) => new Notice(message),
			othersHere: () => this.#live.othersHere(),
			// What this device kept while the PDF had no note goes into the first one made (design → A PDF without a companion note).
			deviceChoices: () => ({ room: this.#memory?.roomToWrite, look: this.#memory?.mode })
		}
		const store = CompanionStore.open(this.app, file, source)
		const opened: OpenedPdf = { key, file, doc, layer, geometries: [], arrangement: { slots: [], matrices: [] }, stopGeometry: () => {}, texts, store, source, unfollow: () => {}, outline: null, meta: {} }
		this.#opened.current = opened
		try {
			const reading = await readGeometries(doc, (geometries) => {
				opened.geometries = geometries
				if (this.#opened.current !== opened) return
				this.#layout()
				this.#nav.pagesPlaced()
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
			if (origin !== opened && this.#opened.current === opened) {
				this.#bridge.storeChanged(opened)
				this.#followLook(opened)
			}
		})
		const unwatchStatus = watch(() => store.status, (status) => this.#statusChanged(status))
		// (The notice above the pages follows the store: why the annotations are read-only, and *Try again*.)
		this.#controls.store = store
		opened.unfollow = () => {
			unfollowStore()
			unwatchStatus()
			if (this.#controls.store === store) this.#controls.store = null
		}
		this.#controls.pages = doc.numPages
		// (An embed starts on its first page: the fit is the page in view's.)
		this.#controls.page = this.options.embed?.pages[0] ?? 1
		const sidebar = this.#sidebar?.source
		if (sidebar) {
			sidebar.store = store
			sidebar.pageCount = doc.numPages
			sidebar.currentPage = 1
		}
		void readMetadata(doc).then(
			({ title, author }) => (opened.meta = { ...(title ? { title } : {}), ...(author ? { author } : {}) }),
			(error: unknown) => console.error('[Oxidian] PDFs: the PDF’s title and author could not be read', error)
		)
		this.#readOwn(opened)
		if (this.#backgroundEl) layer.mount(this.#backgroundEl)
		layer.setTextSelection(selectsText(this.#session.activeTool))
		// (The layer was made before the note was read: the PDF's own look is known only now.)
		this.#followLook(opened)
		this.#layout()
		// Shown to the editor only now that the pages are placed: it restores the view (`CameraNav.savedView`) when
		// the file changes, and a new file starts its own undo history.
		const path = this.file?.path ?? null
		this.#session.file = path
		this.#session.path = path
		this.#bridge.show(opened)
		this.#live.shown(file, opened)
		this.#recognition.opened(opened, recognition)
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
		this.#recognition.closed()
		this.#opened.current = null
		opened.unfollow()
		opened.stopGeometry()
		opened.layer.unmount()
		releaseDocument(opened.key)
		this.#find.clear()
		this.#bridge.forget()
		this.#controls.saveError = null
		if (this.#sidebar) this.#sidebar.source.store = null
		// (Its last changes go live before the store lets the note go.)
		await this.#live.closed()
		await opened.store.close(opened.source)
	}

	/** The others in the PDF, and the companion note's binding (the view is sync's `LiveHost` through it). */
	get live(): PdfLive {
		return this.#live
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

	/** Says how a PDF's download is going (`download-status.ts`): its words, and a bar once sync downloads it. */
	#showDownload(status: DownloadStatus): void {
		this.#showStatus(status.text)
		if (status.fraction === null) return
		this.#status.createEl('progress', { cls: 'oxidian-pdf-download-progress', attr: { max: '1', value: String(status.fraction), 'aria-label': 'Download progress' } })
	}

	#hideStatus(): void {
		this.#status.empty()
		this.contentEl.removeClass('is-waiting')
	}

	/** A change to the annotations was refused: said once per PDF, with why (notes not here, or the PDF behind). */
	#refused(): void {
		if (this.#saidReadOnly) return
		this.#saidReadOnly = true
		new Notice(this.#controls.refusal)
	}

	/**
	 * The PDF's own page labels and comments (`own/`), read in the background once it's open: the page field,
	 * the sidebar and source labels show the labels, and its companion note keeps them for links
	 * (`readPageLabelsFor`); the Notes tab lists the comments under *From the PDF*.
	 */
	#readOwn(opened: OpenedPdf): void {
		const current = () => this.#opened.current === opened
		// An embed has no sidebar: the labels still reach its controls and source labels.
		const sidebar = this.#sidebar?.source
		this.#controls.labels = null
		if (sidebar) {
			sidebar.labels = null
			sidebar.ownNotes = []
		}
		// (Kept in the PDF's note, when it has one, so links show them without opening the PDF.)
		void readPageLabelsFor(opened).then(
			(labels) => {
				if (!current()) return
				this.#controls.labels = labels
				if (sidebar) sidebar.labels = labels
			},
			(error: unknown) => console.error('[Oxidian] PDFs: the PDF’s page labels could not be read', error)
		)
		if (sidebar) void readOwnNotes(opened.doc, (notes) => (sidebar.ownNotes = notes), current).catch((error: unknown) =>
			console.error('[Oxidian] PDFs: the PDF’s own comments could not be read', error)
		)
	}

	/** The store's status changed: the editor looks read-only while it waits (for the PDF, or for its notes). */
	#statusChanged(status: CompanionStore['status']): void {
		this.contentEl.toggleClass('is-read-only', status === 'waiting')
	}

	/** A page's text as it's shown changed: what was read of it is read again, and find marks what it holds now. */
	#textChanged(opened: OpenedPdf, page: number): void {
		opened.texts.forget(page)
		forgetTextBoxes(opened, page)
		this.#lines.forget(opened, page)
		this.#find.textChanged(page).catch((error: unknown) => console.error(`[Oxidian] PDFs: page ${page}’s text could not be searched again`, error))
	}

	/** Reads the text lines of the page under a highlighter press (`line-snap.ts`), once per page. */
	#readLinesAt(e: PointerEvent): void {
		const opened = this.#opened.current
		if (!opened || this.#session.activeTool !== 'highlighter' || !this.plugin.settings.data.pdf.snapToLines) return
		const world = this.#nav.worldAt(e.clientX, e.clientY)
		const at = world ? this.#pageAt(world) : null
		if (at) this.#lines.warm(opened, at.page)
	}

	/* ── An embed's editor ───────────────────────────────────────────────── */

	/**
	 * While an embed is edited, the note around it mustn't hear its clicks and keys (Live Preview would select
	 * the embed, or put the cursor in its line), and the editor's shortcuts apply while it has the focus — as
	 * a drawing edited in place does (`drawings/inline.ts`). A modifier alone goes on: Obsidian listens for
	 * Ctrl/Cmd over a hovered link to show its preview. Following the look chosen for the PDF in its view.
	 */
	#keepToItself(): void {
		for (const type of ['mousedown', 'pointerdown', 'click', 'dblclick', 'keydown', 'keyup', 'touchstart', 'contextmenu']) {
			this.registerDomEvent(this.contentEl, type as keyof HTMLElementEventMap, (e) => {
				if (!isModifierAlone(e)) e.stopPropagation()
			})
		}
		this.registerDomEvent(this.contentEl, 'focusin', () => this.#pushScope())
		this.registerDomEvent(this.contentEl, 'focusout', (e) => {
			const to = e.relatedTarget as Node | null
			if (!to || !this.contentEl.contains(to)) this.#popScope()
		})
		// The look chosen in the PDF's view follows here (the embed never chooses one of its own).
		this.register(
			onModeChosen((path) => {
				if (path !== this.file?.path) return
				this.#memory = loadMemory(this.app, path)
				this.#applyLook()
			})
		)
	}

	#pushScope(): void {
		if (this.#scopePushed) return
		this.#scopePushed = true
		this.app.keymap.pushScope(this.scope)
	}

	#popScope(): void {
		if (!this.#scopePushed) return
		this.#scopePushed = false
		this.app.keymap.popScope(this.scope)
	}

	/** The world box of an embed's pages (their slots, writing beside them included); null before they're placed. */
	#shownBounds(): DisplayBox | null {
		const slots = this.#opened.current?.arrangement.slots ?? []
		return layoutBounds(slots.filter((slot) => !slot.hidden))
	}

	/* ── Layout and look ─────────────────────────────────────────────────── */

	/** The pages' look: the PDF's own, else the settings' for the theme (`page-look.ts`). */
	#mode(): PdfThemeMode {
		return this.#look.mode()
	}

	/** Shows the pages in the PDF's look again when it changed: the note was read, or another device chose one. */
	#followLook(opened: OpenedPdf): void {
		if (this.#opened.current === opened) this.#look.follow()
	}

	/** How the view scrolls over the pages: as chosen for this PDF on this device, else the settings'. */
	#scrolling(): PdfScrolling {
		return this.#memory?.scrolling ?? this.plugin.settings.data.pdf.scrolling
	}

	/** The layout: an embed's pages in a column, as its picture shows them. */
	#layoutMode(): PdfLayout {
		if (this.options.embed) return 'column'
		return this.#memory?.layout ?? this.plugin.settings.data.pdf.layout
	}

	/** The view's turn of every page; none in an embed, as its picture has none. */
	#rotation(): number {
		if (this.options.embed) return 0
		return this.#memory?.rotation ?? 0
	}

	/** Each page's turn as shown (index 0 = page 1): the view memory's, none in an embed (`shownTurns`). */
	#turns(): number[] {
		return shownTurns(this.#memory, this.#opened.current?.geometries.length ?? 0, !!this.options.embed)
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
		if (this.#sidebar) this.#sidebar.source.look++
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
		if (this.#sidebar) {
			this.#sidebar.source.aspects = opened.geometries.map((g, i) => {
				const { w, h } = displaySize(g, turns[i] ?? 0)
				return h / w
			})
			this.#sidebar.source.look++
		}
		this.#bridge.layout(opened, measured)
	}

	/** Changes how this device shows this PDF, and remembers it (an embed's camera and fit only last while it's edited). */
	#set(change: Partial<PdfViewMemory>): void {
		if (this.options.embed) {
			this.#embedView = { ...(this.#embedView ?? this.#nav.viewNow()), ...change }
			return
		}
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

	/**
	 * Moves the view to a page (a link's, an extension's). In an embed, a page it doesn't show opens in the PDF
	 * view instead, in a new tab: the embed's view stays over its own pages.
	 */
	#goTo(page: number, top: number | null, left: number | null = null): void {
		const embed = this.options.embed
		if (!embed || embed.pages.includes(page) || !this.file) {
			this.#nav.goTo(page, top, left)
			return
		}
		void this.app.workspace.openLinkText(`${this.file.path}#page=${page}`, '', 'tab')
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

	/** A click on a PDF link follows it: into the PDF, or out to a web or mail address once the person chooses to (`web-link.ts`). */
	#followLink(e: MouseEvent, world: DisplayPoint): boolean {
		const under = this.#linkAt(world)
		const opened = this.#opened.current
		if (!under || !opened) return false
		const { target } = under.link
		if (target.kind === 'url') this.#askToOpen(e, target.url)
		else if (target.kind === 'refused') new Notice(`This link wasn’t opened: ${shownAddress(target.url)}\nLinks in PDFs may only open web and mail addresses, and none with a name before its site.`)
		else
			void resolveDestination(opened.doc, target.dest).then(
				(to) => (to ? this.#goTo(to.page, to.top, to.left) : new Notice('This link goes to a place the PDF doesn’t have.')),
				(error: unknown) => console.error('[Oxidian] PDFs: a link’s destination could not be read', error)
			)
		return true
	}

	/**
	 * One of the PDF's web or mail links, clicked: a menu at the pointer shows its address, and it opens only from
	 * there (a link can be invisible and cover the page, design → The PDF's own links).
	 */
	#askToOpen(e: MouseEvent, url: string): void {
		const choices = webLinkChoices(url)
		new Menu()
			.addItem((item) => item.setTitle(addressTitle(url)).setIcon('lucide-globe').setDisabled(true))
			.addItem((item) => item.setTitle(choices.open).setIcon('lucide-external-link').onClick(() => window.open(url)))
			.addItem((item) => item.setTitle('Copy address').setIcon('lucide-copy').onClick(() => this.#copy(url, 'Address copied')))
			.showAtMouseEvent(e)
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

	/**
	 * Puts the page field and find, then the editor's zoom, in a column under the top left's undo and redo
	 * (`controls-place.ts`), its own zoom label in place of the editor's, and the display menu in its top right.
	 * An embed's editor gets only the zoom label, its zoom staying in the top centre as a drawing's does.
	 */
	#placeControls(): void {
		const embed = this.options.embed
		const centre = this.#editor.querySelector<HTMLElement>('.oxidian-drawing-corner.is-top-center') ?? this.#editor.createDiv({ cls: 'oxidian-pdf-top' })
		const place = controlsPlace(this.#editor, centre, !!embed)
		const controls = place ? mount(PdfControlsView, { ...place, props: { controls: this.#controls } }) : null
		// The editor's label counts one world unit per pixel; a PDF's 100% is actual size (the editor's is hidden by CSS).
		const ownLabel = this.#editor.querySelector<HTMLElement>('.oxidian-drawing-zoom .oxidian-drawing-zoom-level')
		const zoom = ownLabel?.parentElement ? mount(PdfZoomLabelView, { target: ownLabel.parentElement, anchor: ownLabel, props: { controls: this.#controls } }) : null
		this.#unmountControls = () => {
			if (controls) void unmount(controls)
			if (zoom) void unmount(zoom)
		}
		if (embed) return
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
		const button = createEl('button', { cls: 'clickable-icon oxidian-pdf-display', attr: { type: 'button', 'aria-label': 'Display: layout, fit, scrolling, page colours, turn, room to write' } })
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
			scrolling: () => this.#scrolling(),
			setScrolling: (scrolling) => {
				this.#set({ scrolling })
				this.#nav.keepOnPages()
			},
			ownMode: () => this.#look.own(),
			settingMode: () => this.#look.setting(),
			setMode: (mode) => void this.#look.choose(mode),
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
			openOriginal: () => this.options.openOriginal?.(),
			openCompanion: () => this.file && openCompanionAsMarkdown(this.app, this.file),
			context: this.#context
		})
	}

	/* ── The editor's host ───────────────────────────────────────────────── */

	/**
	 * A text box's Markdown, rendered as in notes, with its `{{variables}}` and answers (`session.values`, kept by
	 * `text-values/extension.ts`). Its note is the companion note: links resolve from it, `{{prop}}` reads its
	 * properties. Returns the cleanup, which removes what it drew (the editor draws a text again into the same
	 * element whenever the text or its values change).
	 */
	#renderText(el: HTMLElement, text: string, id: string, edit?: (change: (text: string) => string | null) => void): () => void {
		return renderDrawingText(this.app, this.plugin, this.service, el, text, id, this.#notePath(), this.#session.values, edit)
	}

	/** The note the elements live in, which their links are read from: the open PDF's companion note. */
	#notePath(): string {
		return this.#opened.current?.store.path ?? (this.file ? companionPathFor(this.file.path) : '')
	}

	/** The drawing settings, without the grid: a PDF's pages are its paper. */
	#options() {
		return pdfEditorOptions(this.plugin.settings.data)
	}
}

/** The PDF view: a pane showing one PDF after another in the editor (`PdfEditor`). */
export class PdfView extends FileView implements FallbackView, LiveHost, Required<Pick<LiveHost, 'liveUnread'>> {
	releasedTo: string | null = null
	navigation = true
	#editor: PdfEditor

	/** @param service - the Variables feature's: the values text boxes show */
	constructor(
		leaf: WorkspaceLeaf,
		plugin: OxidianPlugin,
		private modes: PdfViewModes,
		service: VariablesService
	) {
		super(leaf)
		this.#editor = new PdfEditor(this.app, plugin, service, this.contentEl, { openOriginal: () => this.modes.openOriginal(this.leaf) })
		this.scope = this.#editor.scope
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
		this.addChild(this.#editor)
		// (Design → Opening PDFs: the way back to Obsidian’s viewer is a header action too, as on its view the way here is.
		// On the view, not the editor: an embed's editor has no header.)
		this.addAction('lucide-file-text', 'Open in Obsidian’s viewer', () => this.modes.openOriginal(this.leaf))
		// (Now, as the view's own set-up was, whether or not the view itself is loaded yet: loading twice does nothing.)
		this.#editor.load()
	}

	async onClose(): Promise<void> {
		await this.#editor.close()
		// (Obsidian's own close lets go of the file: `onUnloadFile`, which finds nothing left to do.)
		await super.onClose()
		this.removeChild(this.#editor)
	}

	async onLoadFile(file: TFile): Promise<void> {
		await super.onLoadFile(file)
		await this.#editor.loadFile(file)
	}

	async onUnloadFile(file: TFile): Promise<void> {
		await this.#editor.unloadFile()
		await super.onUnloadFile(file)
	}

	async onRename(file: TFile): Promise<void> {
		await super.onRename(file)
		this.#editor.renamed(file)
	}

	/** A link's place (`#page=`, `&rect=`, `&selection=`, `&id=`) moves the view there, over where this device last looked. */
	setEphemeralState(state: unknown): void {
		super.setEphemeralState(state)
		const subpath = (state as { subpath?: unknown } | null)?.subpath
		if (typeof subpath !== 'string' || !subpath.replace(/^#/, '')) return
		const target = parseTarget(subpath)
		if (target.page === undefined && !target.id) return
		this.#editor.goToTarget(target)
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
		addExtensionItems(menu, menuItemsFor('moreMenu', this.#editor.context), this.#editor.context)
		super.onPaneMenu(menu, source)
	}

	/** Shows or hides the page sidebar (the top-left button, the command), remembered on this device. */
	toggleSidebar(): void {
		this.#editor.toggleSidebar()
	}

	// ── Bound live to the companion's main note (`LiveHost`, `pdf-live.ts`) ──

	liveFile(): string | null {
		return this.#editor.live.liveFile()
	}

	liveText(): string {
		return this.#editor.live.liveText()
	}

	liveIncoming(text: string): boolean {
		return this.#editor.live.liveIncoming(text)
	}

	liveSent(text: string): void {
		this.#editor.live.liveSent(text)
	}

	liveUnread(): boolean {
		return this.#editor.live.liveUnread()
	}

	liveFailing(failing: boolean): void {
		this.#editor.live.liveFailing(failing)
	}

	liveAttach(link: LiveLink | null): void {
		this.#editor.live.liveAttach(link)
	}
}

/**
 * Puts the PDF editor in `el` in place of an embed's picture (`embed/pdf-embed.ts`), limited to the embed's
 * pages: the view's editor, tools and extensions, on the companion store a view of the PDF shares.
 * @param service - the Variables feature's: text boxes show their `{{variables}}` here as in the view
 * @returns `close`, which writes what's unsaved, lets go of the PDF and takes the editor out of `el`
 */
export function mountPdfEditor(plugin: OxidianPlugin, service: VariablesService, el: HTMLElement, file: TFile, embed: PdfEditorEmbed): { close(): Promise<void> } {
	const editor = new PdfEditor(plugin.app, plugin, service, el, { embed })
	editor.load()
	editor.focus()
	editor.loadFile(file).then(
		() => {
			// (The editor is hidden while the PDF opens, which takes the focus away: given back, unless the person
			// has gone elsewhere meanwhile.)
			const active = el.ownerDocument.activeElement
			if (!active || active === el.ownerDocument.body || el.contains(active)) editor.focus()
		},
		(error: unknown) => {
			// REPORT: the embed's pencil is a boundary. The editor stays (empty); Done still leaves it.
			console.error(`[Oxidian] PDFs: ${file.path} could not be opened to edit its embed`, error)
			new Notice('Oxidian: this PDF couldn’t be opened here. See the console for details.')
		}
	)
	return {
		close: async () => {
			// (Unloaded whatever happens, so its scope, listeners and store never outlive the embed.)
			try {
				await editor.close()
			} finally {
				editor.unload()
			}
		}
	}
}
