import type { PdfThemeMode } from '../../../settings/settings'
import { strokeCss } from '../../../shared/colors'
import { highlightCss, type HighlightPaper } from '../../../shared/highlight-colors'
import { isPiece, type DrawingElement } from '../../drawings/model'
import type { DrawingBackground } from '../../drawings/session.svelte'
import type { PaperArea } from '../../drawings/paper-split'
import { displayMatrix, multiplyMatrix, rectToDisplay, toDisplay, toUser, type DisplayBox, type Matrix } from '../core/coords'
import { lookDpi, type DrawnPage } from '../core/drawn-page'
import { longestBar, type Shapes } from '../core/drawn-shapes'
import { isScannedPage, paperColour as borderColour, ringPixels, sampleRegion, type PixelBox } from '../core/paper'
import { mappedRect, pieceMatrix, placedPieces, placeShown, redactedInSource, takenFrom, type PieceAnnotation, type PieceSource } from '../core/pieces'
import type { Annotation, PageGeometry, UserRect } from '../core/types'
import { pageMarkShapes, quoteBadges, quoteMarks, redactionMarks, type HighlightMark } from './page-marks'
import { linkAt, linksOf, type PdfLink } from './pdf-links'
import { charsEdges, pageEdges, runBox, withoutChars } from './glyph-edges'
import type { PageEdges } from './page-text'
import type { RecognisedText } from '../ocr/text-content'
import { isTextItem, type PageViewport, type PdfDocument, type PdfJsLib, type PdfPage, type RenderTask, type TextContent, type TextLayerTask } from './pdfjs-types'
import { drawnOnPage } from './drawn-on-page'
import { ownShown } from './own-shown'
import { coveredShare, pictureRects, sizeOf } from './pictures'
import { canvasBox, placeExactly } from './exact-box'
import { pointViewport } from './point-viewport'
import { drawPictureMask, drawPicturesOver, redrawsPictures, viewportBox, type PictureMask } from './picture-outline'
import { fitLayer, fitRun, lettersFor } from './text-fit'
import { drawThumbnailMarks } from './thumbnail-marks'
import { drawPiecesOnto, partBudget, PiecePicture } from './piece-picture'
import { ShownText } from './piece-text'
import { cssColour, highlightPaperOf, paperColour, paperFilter, paperOf, type Paper, type ThemeColours } from './paper'
import { currentSlot, pagesIn, renderScale, slotAt, slotTransform, tileAboveZoom, tilesFor, viewRange, type Box, type Camera, type Tile } from './visible'

/*
	──────────────────────────────
	       Pages under the editor
	──────────────────────────────
	The drawing editor's background (its `DrawingHost.background`): the PDF's pages drawn at their places on
	the canvas, under the annotations, following the editor's camera. Only pages within a screen of the view
	exist at all; each is drawn at the zoom it's seen at (in tiles above 200%), and pages that leave give their
	canvases back. Each visible page also gets PDF.js's text layer (for native text selection and find).

	→ KEY: world units are PDF points (pdf-core's convention); the camera maps them to the screen as
	  screen = world · zoom + (x, y). One world div carries that transform, so panning never touches a page.
	→ KEY: everything on a page is placed by CSS transforms (`slotTransform`, and `placeExactly` in `exact-box.ts`),
	  never by left, top or a fraction of a point's size: the browser moves such a box to whole points BEFORE the
	  world's scale, so pages sat up to 2 px off the marks over them, by another amount at each zoom and in each tile.
	→ NOTE: a picture in the page can still sit up to 0.7 px off: PDF.js puts each on whole pixels of the canvas, at
	  least one thick (ruled lines made of thin pictures, as "Microsoft Print to PDF" writes them). Drawing twice as
	  fine and shrinking barely helped them (0.6 to 0.4 px) and put thin vector lines, exact now, 0.25 px off.
	→ KEY: pages are rendered in their original colours. The mode (Theme, Sepia) is one SVG filter on the
	  canvases (`paper.ts`): switching modes or themes never renders a page again. In Theme mode with photos
	  kept, pictures are also drawn again, unfiltered, over their areas (`picture-outline.ts`): made only then,
	  for the canvases already drawn too when Theme mode comes.
	→ GOTCHA: a render waits until the camera has been still for a moment; meanwhile the last drawing is
	  stretched. Rendering on every frame of a pinch would queue hundreds of renders.
	→ KEY: the companion note's highlights and cleared areas are drawn here, in each page's display space
	  (`core/coords.ts`), inside the world div with the canvases: one stacking context, so a highlight's blend
	  mixes with the page under it. Ink is the drawing editor's. Underlines, strikethroughs and squiggles are
	  SVG paths over a transparent box per line (the box takes the selected highlight's outline); passages
	  quoted in notes get a faint underline and a *quoted in* badge right of the page (`setQuoted`).
	→ KEY: areas marked for redaction are hatched outlines over everything else, the content under them still
	  readable: only a redacted copy removes it.
	→ KEY: the text layer's spans carry Obsidian's numbering (`data-idx`: their index among PDF.js's text
	  runs, empty runs counted though they have no span), so a selection reads as Obsidian's `selection=`.
	→ KEY: where parts of the pages were moved (`setPieces`, `core/pieces.ts`), the text layer has the text as it's
	  shown (`shownText`): a part's words are where it is now, and gone from its covered original. `textContent`
	  stays the PDF's own.
	→ KEY: once a page's glyphs are read for where its characters sit (`charEdges`, `glyph-edges.ts`), its text
	  layer is laid out again on those glyphs (`text-fit.ts`), so a selection covers the letters drawn.
*/

/** How the pages look and how much they may cost. */
export interface PageLayerOptions {
	mode: PdfThemeMode
	theme: ThemeColours
	/** Photos keep their colours in Theme mode. */
	keepPictures: boolean
	/** A phone: smaller canvases, released sooner. */
	mobile: boolean
	/** The page in view changed (1-based). */
	onPage?(page: number): void
	/**
	 * The words recognised on a page (1-based) that has no text of its own, when this device has them
	 * (`view/recognition.svelte.ts`): they become its text (`textContent`). Null when there are none; asked again
	 * after `textChanged`.
	 */
	recognised?(page: number, pdfPage: PdfPage): Promise<RecognisedText | null>
}

/** A find match to mark: a 1-based page and its rectangles in user space. */
export interface PageMark {
	page: number
	rects: UserRect[]
	current: boolean
}

/** A link on a page, and which page. */
export interface PageLink {
	page: number
	link: PdfLink
}

/** What one page shown in the DOM holds. */
interface ShownPage {
	el: HTMLDivElement
	/** Drawn canvases by `scale:tile`, each with its picture overlay when it has one. */
	canvases: Map<string, { canvas: HTMLCanvasElement; pictures: HTMLCanvasElement | null; scale: number; tile: Tile | null }>
	text: { el: HTMLDivElement; task: TextLayerTask } | null
	/** Counts the times its text layer was asked for, so one made from text since replaced is dropped (`#renewTextLayer`). */
	textReads: number
	/** The companion note's highlights and cleared areas, over the canvases. */
	annotations: HTMLDivElement
	/** Find's matches and a link's target flashing, over those. */
	marks: HTMLDivElement
}

/** A link's target, flashed on its page for a moment when the view goes there. */
interface Flash {
	page: number
	boxes: DisplayBox[]
	/** `performance.now()` when it stops being drawn. */
	until: number
}

/** How finely the paper around a cleared area is drawn to sample its colour (pixels a point), and the ring's width (pixels). */
const sampleScale = 2
const sampleRing = 3

/** How long a link's target flashes (ms); the CSS animation fades it over the same time. */
const flashFor = 1600

/** How long laying a text layer out on its glyphs may run before the browser draws a frame (ms, `#fitText`). */
const fitSlice = 4

/** Resolves when the browser is idle (or after a tenth of a second at most): between slices of work. */
const idle = (view: Window) => new Promise<void>((resolve) => (view.requestIdleCallback ? view.requestIdleCallback(() => resolve(), { timeout: 100 }) : view.setTimeout(resolve, 0)))

/** What's known about a page's content once it's been looked at. */
interface PageFacts {
	pictures: UserRect[]
	scanned: boolean
	/** How much of it pictures cover, black and white ones among them (`coveredShare`). */
	covered: number
}

const svgNs = 'http://www.w3.org/2000/svg'
let layers = 0

/** A canvas drawn and waiting for its place, or the job of drawing one. */
interface Job {
	index: number
	key: string
	scale: number
	tile: Tile | null
	distance: number
}

export class PageLayer implements DrawingBackground {
	#root: HTMLDivElement | null = null
	#world: HTMLDivElement | null = null
	#filter: SVGFilterElement | null = null
	#filterId = `oxidian-pdf-paper-${++layers}`
	#slots: Box[] = []
	#rotations: number[] = []
	/** Every page's paper (`paperAreas`), kept while the slots and the paper stay the same. */
	#areas: { slots: Box[]; paper: HighlightPaper; areas: PaperArea[] } | null = null
	#geometries: PageGeometry[] = []
	#annotations: readonly Annotation[] = []
	/** The highlight, cleared areas or redaction marks selected in the view (outlined). */
	#selected: ReadonlySet<string> = new Set()
	/** Marks drawn in place of the stored ones with their ids while their ends or sides are dragged (`setStandIn`). */
	#standIn: readonly Annotation[] = []
	/** The cleared area whose gutter marker is hovered (outlined), or null. */
	#hovered: string | null = null
	/** How many notes quote each annotation, by id (`setQuoted`). */
	#quoted: ReadonlyMap<string, number> = new Map()
	/** The cleared area shown uncovered while it's pressed and held, or null. */
	#revealed: string | null = null
	#flash: Flash | null = null
	#marquee: HTMLDivElement | null = null
	/** Other people's tools in hand (`setPeerMarks`). */
	#peerMarks: HTMLDivElement[] = []
	#camera: Camera = { x: 0, y: 0, zoom: 1 }
	#size = { width: 0, height: 0 }
	#shown = new Map<number, ShownPage>()
	#pages = new Map<number, Promise<PdfPage>>()
	/** Each page's text as the PDF has it, and as the view has it (its recognised words where it has none). */
	#ownTexts = new Map<number, Promise<TextContent>>()
	#texts = new Map<number, Promise<TextContent>>()
	/** Where each page's characters sit (`charEdges`), read once; and those read already, by page index. */
	#edges = new Map<number, Promise<PageEdges>>()
	#edgesRead = new Map<number, PageEdges>()
	/** The parts of the pages moved elsewhere, as shown (`setPieces`), and the pages' text with them. */
	#pieces: readonly PieceAnnotation[] = []
	/** The elements beside the pages' own that show a page's marks too (`marksOver`). */
	#over = new Set<{ page: number; el: HTMLElement }>()
	#shownText = new ShownText({ text: (page) => this.textContent(page), edges: (page) => this.charEdges(page) })
	#links = new Map<number, PdfLink[]>()
	#facts = new Map<number, Promise<PageFacts>>()
	/** Each shown page's picture mask (`picture-outline.ts`), by `index:rotation`; dropped when the page goes. */
	#masks = new Map<string, Promise<PictureMask | null>>()
	#marks: PageMark[] = []
	#running: { job: Job; task: RenderTask } | null = null
	/** A canvas is being drawn (from asking for the page to placing the canvas). */
	#drawing = false
	/** Canvases that failed to draw (`page:key`), not tried again until the layout changes. */
	#failed = new Set<string>()
	#timer: number | null = null
	#current = -1
	#textSelection = false

	constructor(
		private lib: PdfJsLib,
		private doc: PdfDocument,
		private options: PageLayerOptions
	) {}

	/**
	 * Places the pages: their slots (world, index i = page i + 1), each page's view rotation (degrees), and
	 * each page's boxes and `/Rotate` (for the annotations and marks drawn on it).
	 */
	setLayout(slots: Box[], rotations: number[], geometries: PageGeometry[]): void {
		const resized = slots.some((s, i) => {
			const old = this.#slots[i]
			return !old || old.w !== s.w || old.h !== s.h || (rotations[i] ?? 0) !== (this.#rotations[i] ?? 0)
		})
		this.#slots = slots
		this.#rotations = rotations
		this.#geometries = geometries
		this.#failed.clear()
		// A page that changed size or turn is drawn afresh; one that only moved keeps its canvases.
		if (resized) {
			for (const index of [...this.#shown.keys()]) this.#hide(index)
			this.#drawOver()
		}
		for (const [index, shown] of this.#shown) {
			const slot = this.#slots[index]
			if (slot) shown.el.style.transform = slotTransform(slot)
		}
		this.#update(true)
	}

	/** The companion note's annotations: highlights and cleared areas are drawn on their pages. */
	setAnnotations(annotations: readonly Annotation[]): void {
		this.#annotations = annotations
		this.#redrawAnnotations()
	}

	/**
	 * The parts of the pages moved elsewhere, as the view shows them (none while hidden): the pages' text and links
	 * follow them (`shownText`, `linkAt`). Their originals are covered with the cleared areas (`setAnnotations`), and
	 * the parts themselves are drawn by the editor (`view/pieces.ts`), over the marks, as every element of the person's.
	 * @param annotations - the companion's: the cleared areas within a part count for its text too
	 * @returns the pages (1-based) whose text changed: their text layers are made again from it
	 */
	setPieces(pieces: readonly PieceAnnotation[], annotations: readonly Annotation[]): number[] {
		this.#pieces = pieces
		const changed = this.#shownText.set(pieces, annotations)
		for (const page of changed) this.#renewTextLayer(page)
		return changed
	}

	/** The moved parts shown now, in the note's order (`setPieces`). */
	get pieces(): readonly PieceAnnotation[] {
		return this.#pieces
	}

	/**
	 * Draws a mark (or several: a text mark and those on exactly its words) in place of the stored one with the
	 * same id, on the same page, until set to null: a text mark's ends or an area's sides being dragged
	 * (`view/mark-handles.ts`, `view/rect-handles.ts`), shown as they move before the note is changed once, on
	 * release.
	 */
	setStandIn(marks: Annotation | readonly Annotation[] | null): void {
		const next = marks === null ? [] : Array.isArray(marks) ? (marks as readonly Annotation[]) : [marks as Annotation]
		const pages = new Set([...this.#standIn, ...next].map((mark) => mark.page))
		this.#standIn = next
		this.#redrawAnnotations(pages)
	}

	/** Outlines a highlight, cleared area or redaction mark (selected in the view), several cleared areas, or none. */
	setSelected(ids: string | readonly string[] | null): void {
		const next = new Set(ids === null ? [] : typeof ids === 'string' ? [ids] : ids)
		if (next.size === this.#selected.size && [...next].every((id) => this.#selected.has(id))) return
		this.#selected = next
		this.#redrawAnnotations()
	}

	/** Outlines a cleared area whose gutter marker is hovered, or none. */
	setHovered(id: string | null): void {
		if (id === this.#hovered) return
		this.#hovered = id
		this.#redrawAnnotations()
	}

	/** How many notes quote each annotation (by id): those quoted get a faint underline and a badge. */
	setQuoted(quoted: ReadonlyMap<string, number>): void {
		this.#quoted = quoted
		this.#redrawAnnotations()
	}

	/** Shows what cleared areas cover (held U, *Show originals*). */
	setUncovered(on: boolean): void {
		this.#root?.toggleClass('is-uncovered', on)
	}

	/** Shows what one cleared area covers, fully (pressed and held), or none. */
	revealCover(id: string | null): void {
		if (id === this.#revealed) return
		this.#revealed = id
		this.#redrawAnnotations()
	}

	/**
	 * The paper's colour just outside a rectangle on a page (*Clear area*): that part of the page drawn afresh in
	 * its own colours, and the middle value of the ring of pixels around the rectangle (`core/paper.ts`). White
	 * when no paper is left around it (the whole page).
	 *
	 * → NOTE: drawn afresh rather than read from the canvases shown: those may be tiles at several zooms, or a
	 *   drawing stretched while the view waits to render, and a page's look (Theme mode) is a filter over them.
	 */
	async paperAround(page: number, rect: UserRect): Promise<string> {
		const drawn = await this.#sample(page, rect)
		return drawn ? borderColour(ringPixels(drawn.image, drawn.inner, sampleRing)) : '#ffffff'
	}

	/**
	 * What of a rectangle on a page shows something of the page's own, given the parts moved from it (`own-shown.ts`).
	 * All of it when it can't be drawn now.
	 * @throws what PDF.js throws reading the page
	 */
	async ownShown(page: number, rect: UserRect): Promise<UserRect[]> {
		const taken = takenFrom(this.#pieces, page)
		const content = await this.textContent(page)
		// (As far around it as tells a ruled line or a shaded row from a letter's stroke.)
		const drawn = await this.drawnAround(page, rect, longestBar)
		return drawn ? ownShown(content, rect, taken, drawn) : [rect]
	}

	/** A page's own content in a rectangle on it and a ring around that, as pixels, and where in them the rectangle is. */
	async #sample(page: number, rect: UserRect): Promise<{ image: ImageData; inner: PixelBox } | null> {
		const matrix = this.matrixOf(page)
		const slot = this.#slots[page - 1]
		const doc = this.#root?.ownerDocument
		if (!matrix || !slot || !doc) return null
		const area = sampleRegion(rectToDisplay(matrix, rect), slot, sampleScale, sampleRing)
		if (!area) return null

		const pdfPage = await this.#page(page - 1)
		const viewport = pointViewport(pdfPage, { scale: sampleScale, rotation: this.#rotationOf(pdfPage, page - 1) })
		return { image: await drawAfresh(pdfPage, viewport, area.region, doc), inner: area.inner }
	}

	/**
	 * A page's own content in a rectangle on it and `more` points around that, the page unturned, as fine as a redacted
	 * copy has it: for what a part was cut through there (`core/drawn-past.ts`). Null when it can't be drawn now.
	 * @throws what PDF.js throws reading the page
	 */
	async drawnAround(page: number, [left, bottom, right, top]: UserRect, more: number): Promise<DrawnPage | null> {
		const doc = this.#root?.ownerDocument
		if (!doc) return null
		const pdfPage = await this.#page(page - 1)
		const scale = lookDpi / 72
		const [l, b, r, t] = pdfPage.view
		const [x, y] = [Math.floor(Math.max(0, left - more - l) * scale), Math.floor(Math.max(0, t - top - more) * scale)]
		const [w, h] = [Math.ceil(Math.min(r - l, right + more - l) * scale) - x, Math.ceil(Math.min(t - b, t - bottom + more) * scale) - y]
		if (w <= 0 || h <= 0) return null
		const { data } = await drawAfresh(pdfPage, pointViewport(pdfPage, { scale, rotation: 0 }), { x, y, w, h }, doc)
		return { width: w, height: h, data, box: [l + x / scale, t - (y + h) / scale, l + (x + w) / scale, t - y / scale] }
	}

	/** Flashes boxes on a page (display space of that page) for a moment: a link's target. */
	flash(page: number, boxes: DisplayBox[]): void {
		this.#flash = { page, boxes, until: performance.now() + flashFor }
		const shown = this.#shown.get(page - 1)
		if (shown) this.#drawMarks(page - 1, shown)
		this.#drawOver(new Set([page]))
	}

	/** The rectangle being dragged by *Zoom to area* (world units), or none. */
	setMarquee(box: DisplayBox | null): void {
		if (!box) {
			this.#marquee?.remove()
			this.#marquee = null
			return
		}
		if (!this.#world) return
		this.#marquee ??= this.#world.createDiv({ cls: 'oxidian-pdf-marquee' })
		at(this.#marquee, box)
	}

	/**
	 * What other people's PDF tools have in hand (world units: an area being dragged, text being selected to mark),
	 * outlined in their colour (`view/peer-drafts.ts`); none to take them away.
	 */
	setPeerMarks(marks: readonly { color: string; name: string; kind: string; boxes: readonly DisplayBox[] }[]): void {
		const world = this.#world
		// (Called on every frame while someone drags: the boxes already there are moved, not made again.)
		let used = 0
		if (world) {
			for (const mark of marks) {
				for (const box of mark.boxes) {
					const el = this.#peerMarks[used] ?? world.createDiv()
					this.#peerMarks[used++] = el
					el.className = `oxidian-pdf-peer-mark is-${mark.kind}`
					el.setAttribute('aria-label', `${mark.name} (in hand)`)
					el.style.setProperty('--oxidian-peer-color', mark.color)
					at(el, box)
				}
			}
		}
		for (const el of this.#peerMarks.splice(used)) el.remove()
	}

	/** A page's matrix from user space to its display space (y down, turned as shown); null before its boxes are known. */
	matrixOf(page: number): Matrix | null {
		const geometry = this.#geometries[page - 1]
		return geometry ? displayMatrix(geometry, this.#rotations[page - 1] ?? 0) : null
	}

	/** The look the pages are shown in now. */
	get mode(): PdfThemeMode {
		return this.options.mode
	}

	/** The mode or theme changed: only the filter and the paper colour change, nothing is rendered again. */
	setLook(mode: PdfThemeMode, theme: ThemeColours): void {
		const redrew = redrawsPictures(this.options.mode, this.options.keepPictures)
		this.options = { ...this.options, mode, theme }
		this.#applyLook()
		if (!redrew && redrawsPictures(mode, this.options.keepPictures))
			this.#addPictureOverlays().catch((error: unknown) => console.error('[Oxidian] PDFs: pictures could not be kept in colour', error))
	}

	/** The paper under a world point, for ink and highlights that follow it; null beside the pages. */
	paperAt(x: number, y: number): Paper | null {
		return slotAt(this.#slots, x, y) >= 0 ? paperOf(this.options.mode, this.options.theme.dark) : null
	}

	/** The paper under a world point as a highlight's palette has it (sepia apart from other light paper); null beside the pages. */
	highlightPaperAt(x: number, y: number): HighlightPaper | null {
		return slotAt(this.#slots, x, y) >= 0 ? highlightPaperOf(this.options.mode, this.options.theme.dark) : null
	}

	/**
	 * Every page's paper in world units, for ink that crosses a page's edge (`drawings/paper-split.ts`): the
	 * same array until the pages move or their paper changes. (Every page has the same paper now: the look is
	 * the PDF's; the areas carry it per page so pages with papers of their own need nothing more.)
	 */
	paperAreas(): readonly PaperArea[] {
		const paper = highlightPaperOf(this.options.mode, this.options.theme.dark)
		const kept = this.#areas?.slots === this.#slots && this.#areas.paper === paper
		if (!kept) this.#areas = { slots: this.#slots, paper, areas: this.#slots.map(({ x, y, w, h }) => ({ x, y, w, h, paper })) }
		return this.#areas!.areas
	}

	/**
	 * The PDF link under a world point, on a page whose links have been read (every page near the view): moved with the
	 * part of the page it's on (`setPieces`), and none where that covers it.
	 */
	linkAt(x: number, y: number): PageLink | null {
		const index = slotAt(this.#slots, x, y)
		const matrix = index >= 0 ? this.matrixOf(index + 1) : null
		if (!matrix) return null
		const slot = this.#slots[index]
		const shown = placeShown(this.#pieces, index + 1, toUser(matrix, { x: x - slot.x, y: y - slot.y }))
		const links = shown && this.#links.get(shown.page - 1)
		const link = links && linkAt(links, shown.point.x, shown.point.y)
		return link ? { page: shown.page, link } : null
	}

	/** A user-space point on a page, in world units (for moving the view to a destination). */
	worldPoint(page: number, x: number | null, y: number | null): { x: number; y: number } | null {
		const slot = this.#slots[page - 1]
		const matrix = this.matrixOf(page)
		if (!slot) return null
		if (!matrix) return { x: slot.x, y: slot.y }
		const shown = toDisplay(matrix, { x: x ?? 0, y: y ?? 0 })
		// Turned a quarter, a user height is a shown left-to-right place: each shown axis comes from the user
		// coordinate that sets it, and one not given (a height alone) leaves it at the page's edge, never at 0.
		const across = Math.abs(matrix.a) > 0.5 ? x : y
		const down = Math.abs(matrix.d) > 0.5 ? y : x
		return { x: across === null ? slot.x : slot.x + shown.x, y: down === null ? slot.y : slot.y + shown.y }
	}

	/**
	 * A page's text (read once, then kept): for find, and its text layer. Read with its glyphs' boxes where PDF.js
	 * gives them (Obsidian's, `glyph-edges.ts` `charsEdges`): its characters' places are taken from them at once,
	 * and the boxes dropped, so the text kept is as small as without them and its page's drawing is never read again.
	 *
	 * A page with no text of its own (a scan, letters drawn as shapes) gives the words recognised on it, once this
	 * device has them (`PageLayerOptions.recognised`): the same shape of content, marked `recognised`, its
	 * characters' places with it. Everything that reads a page's text reads it here, so nothing else tells them apart.
	 */
	textContent(page: number): Promise<TextContent> {
		const index = page - 1
		let text = this.#texts.get(index)
		if (!text) {
			text = this.#withRecognised(index)
			this.#texts.set(index, text)
		}
		return text
	}

	/** Whether a page has text of its own: words in the PDF, not ones recognised from its picture. */
	async hasOwnText(page: number): Promise<boolean> {
		return hasWords(await this.#ownText(page - 1))
	}

	/**
	 * A page's text changed under the view (its words were recognised): it's read again when next asked for, and the
	 * text layers of the pages it shows on (`pagesShowing`), when they're shown, are made again from it now.
	 */
	textChanged(page: number): void {
		const index = page - 1
		for (const kept of [this.#texts, this.#edges, this.#edgesRead]) kept.delete(index)
		for (const on of this.pagesShowing(page)) this.#renewTextLayer(on)
	}

	/** Makes a page's text layer again, when the page is shown, from the text it shows now. */
	#renewTextLayer(page: number): void {
		const shown = this.#shown.get(page - 1)
		if (!shown) return
		shown.text?.task.cancel()
		shown.text?.el.remove()
		shown.text = null
		this.#prepareShown(page - 1, shown)
	}

	/** A page's own text, or the words recognised on it when it has none. */
	async #withRecognised(index: number): Promise<TextContent> {
		const own = await this.#ownText(index)
		if (!this.options.recognised || hasWords(own)) return own
		let found: RecognisedText | null
		try {
			found = await this.options.recognised(index + 1, await this.#page(index))
		} catch (error) {
			// (Recovered: the page has no text, as before it was recognised.)
			console.error(`[Oxidian] PDFs: the words recognised on page ${index + 1} couldn't be read`, error)
			return own
		}
		if (!found?.content.items.length) return own
		this.#edgesRead.set(index, found.edges)
		this.#edges.set(index, Promise.resolve(found.edges))
		return found.content
	}

	/** A page's text as the PDF has it, read once (see `textContent`). */
	#ownText(index: number): Promise<TextContent> {
		let text = this.#ownTexts.get(index)
		if (!text) {
			text = this.#page(index).then(async (p) => {
				const content = await p.getTextContent({ includeChars: true })
				const edges = charsEdges(content)
				if (edges && !this.#edgesRead.has(index)) {
					this.#edgesRead.set(index, edges)
					this.#edges.set(index, Promise.resolve(edges))
				}
				return withoutChars(content)
			})
			this.#ownTexts.set(index, text)
		}
		return text
	}

	/**
	 * Where a page's characters sit along its text runs (`glyph-edges.ts`), read once: with its text where PDF.js
	 * gives its glyphs' boxes (`textContent`), else from its drawing. For its text layer, and for marks made from
	 * its text (`PageTexts.placed`).
	 * @throws what PDF.js throws reading the page
	 */
	charEdges(page: number): Promise<PageEdges> {
		const index = page - 1
		let edges = this.#edges.get(index)
		if (!edges) {
			edges = this.#readEdges(index)
			this.#edges.set(index, edges)
			edges.catch(() => this.#edges.delete(index))
		}
		return edges
	}

	async #readEdges(index: number): Promise<PageEdges> {
		const [page, content] = await Promise.all([this.#page(index), this.textContent(index + 1)])
		// (Read with the text, from its glyphs' boxes; only a PDF.js without them reads the page's drawing.)
		const known = this.#edgesRead.get(index)
		if (known) return known
		const edges = await pageEdges(page, content, this.lib.OPS)
		this.#edgesRead.set(index, edges)
		return edges
	}

	/** Where a page's characters sit if that's been read already (`charEdges`), else null: nothing is read. */
	edgesIfRead(page: number): PageEdges | null {
		return this.#edgesRead.get(page - 1) ?? null
	}

	/** A page's text as it's shown: its own (`textContent`), but for the parts moved from it and to it (`setPieces`). */
	async shownText(page: number): Promise<TextContent> {
		return (await this.#shownText.of(page))?.content ?? this.textContent(page)
	}

	/** Where the characters of `shownText` sit, as `charEdges` has them for the page's own. */
	async shownEdges(page: number): Promise<PageEdges> {
		return (await this.#shownText.of(page))?.edges ?? this.charEdges(page)
	}

	/** Where the characters of `shownText` sit if that's been read already, else null: nothing is read. */
	shownEdgesIfRead(page: number): PageEdges | null {
		return this.#shownText.differs(page) ? this.#shownText.edgesIfMade(page) : this.edgesIfRead(page)
	}

	/** The pages a page's own text shows on: itself, and those holding a part moved from it. */
	pagesShowing(page: number): number[] {
		return this.#shownText.shownOn(page)
	}

	/** A moved part of a page, to be drawn at the sizes it's shown at (`piece-picture.ts`), in the page's own colours. */
	async piecePicture(source: PieceSource, doc: Document): Promise<PiecePicture> {
		const page = await this.#page(source.page - 1)
		return new PiecePicture(page, source, () => this.#factsOf(source.page - 1, page), doc, this.options.mobile ? partBudget.mobile : partBudget.desktop)
	}

	/**
	 * The pages' look now, as CSS filters for what's drawn in a page's own colours: for a page's paper and ink, and
	 * for its pictures, which keep their colours in Theme mode when that's chosen.
	 */
	get look(): { filter: string; pictures: string } {
		const filter = this.#filter && paperFilter(this.options.mode, this.options.theme) ? `url(#${this.#filterId})` : 'none'
		return { filter, pictures: redrawsPictures(this.options.mode, this.options.keepPictures) ? 'none' : filter }
	}

	/**
	 * Where a page's pictures are (user space, `pictures.ts`), read once with its other facts: for the *Region*
	 * tool's *Copy image* and *Save image* (`region/`). A scan's whole-page picture is among them.
	 * @throws what PDF.js throws reading the page
	 */
	async pictures(page: number): Promise<UserRect[]> {
		const pdfPage = await this.#page(page - 1)
		return (await this.#factsOf(page - 1, pdfPage)).pictures
	}

	/**
	 * Where a page draws something besides its text (user space, `drawn-on-page.ts`).
	 * @throws what PDF.js throws reading the page
	 */
	async drawnOn(page: number): Promise<Shapes> {
		const pdfPage = await this.#page(page - 1)
		const { fnArray, argsArray } = await pdfPage.getOperatorList()
		// (Reading what a page draws decodes its pictures: let go again, unless it's shown.)
		if (!this.#shown.has(page - 1)) pdfPage.cleanup()
		return drawnOnPage(fnArray, argsArray, this.lib.OPS, pdfPage.view as UserRect)
	}

	/**
	 * Whether pictures cover most of a page, whatever text it has besides (a scan with a printed page number): words
	 * may be in the picture, which no search of the page's text sees.
	 * @throws what PDF.js throws reading the page
	 */
	async mostlyPicture(page: number): Promise<boolean> {
		const pdfPage = await this.#page(page - 1)
		const { covered } = await this.#factsOf(page - 1, pdfPage)
		// (Reading what a page draws decodes its pictures: let go again, as this is asked of every page in turn.)
		if (!this.#shown.has(page - 1)) pdfPage.cleanup()
		return covered > 0.5
	}

	/** Marks find matches on their pages; the current one stands out. */
	setMarks(marks: PageMark[]): void {
		this.#marks = marks
		for (const [index, shown] of this.#shown) this.#drawMarks(index, shown)
		this.#drawOver()
	}

	/**
	 * Draws a page's highlights and find marks in another element too, from now on: a moved part whose paper hides what's
	 * under it lies over the page's own (`view/piece-view.ts`), and the words marked on it may be the part's.
	 * @param el - emptied, and laid out by the caller in the page's display space
	 * @returns stops it
	 */
	marksOver(page: number, el: HTMLElement): () => void {
		const over = { page, el }
		this.#over.add(over)
		this.#drawOver(new Set([page]))
		return () => void this.#over.delete(over)
	}

	/** Draws the marks of some pages (every one by default) in the elements that show them too (`marksOver`). */
	#drawOver(pages?: ReadonlySet<number>): void {
		for (const { page, el } of this.#over) {
			if (pages && !pages.has(page)) continue
			el.empty()
			// (The paper its marks blend with, as a whole: turned with the part, they can't each by themselves, `styles.css`.)
			const paper = paperOf(this.options.mode, this.options.theme.dark)
			el.addClass('oxidian-on-paper')
			for (const other of ['light', 'dark'] as const) el.toggleClass(`theme-${other}`, other === paper)
			const matrix = this.matrixOf(page)
			if (!matrix) continue
			const { highlight } = this.#drawer(el.createDiv({ cls: 'oxidian-pdf-annotations' }), page - 1)
			for (const mark of pageMarkShapes(this.#marksNow, page, matrix)) if (mark.kind !== 'cover') highlight(mark)
			this.#fillMarks(el.createDiv({ cls: 'oxidian-pdf-marks' }), page - 1, matrix)
		}
	}

	/** Lets presses through to the text layers, so text can be selected (the "select text" tool). */
	setTextSelection(on: boolean): void {
		this.#textSelection = on
		this.#root?.toggleClass('is-selecting-text', on)
	}

	mount(el: HTMLElement): void {
		const doc = el.ownerDocument
		this.#root = el.createDiv({ cls: 'oxidian-pdf-pages' })
		this.#root.toggleClass('is-selecting-text', this.#textSelection)
		this.#world = this.#root.createDiv({ cls: 'oxidian-pdf-world' })
		this.#marquee = null
		this.#peerMarks = []
		const svg = doc.createElementNS(svgNs, 'svg')
		svg.setAttribute('class', 'oxidian-pdf-filters')
		svg.setAttribute('aria-hidden', 'true')
		this.#filter = doc.createElementNS(svgNs, 'filter')
		this.#filter.id = this.#filterId
		this.#filter.setAttribute('color-interpolation-filters', 'sRGB')
		svg.appendChild(this.#filter)
		this.#root.appendChild(svg)
		this.#applyLook()
		this.#update(true)
	}

	view(camera: Camera, size: { width: number; height: number }): void {
		const zoomed = camera.zoom !== this.#camera.zoom
		this.#camera = { ...camera }
		this.#size = { ...size }
		if (this.#world) {
			this.#world.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`
			// (Outlines drawn in the world, such as the zoom marquee, keep one screen pixel width whatever the zoom.)
			this.#world.style.setProperty('--oxidian-pdf-zoom', String(camera.zoom))
		}
		this.#update(!zoomed)
	}

	unmount(): void {
		if (this.#timer !== null) window.clearTimeout(this.#timer)
		this.#timer = null
		this.#running?.task.cancel()
		this.#running = null
		for (const index of [...this.#shown.keys()]) this.#hide(index)
		this.#root?.remove()
		this.#root = this.#world = null
		this.#filter = null
	}

	/**
	 * Draws a page's thumbnail (the sidebar's): the page in the current look, its highlights and cleared areas, the parts
	 * moved onto it, and its ink as thin outlines. Sizes the canvas: `cssWidth` times the device pixel ratio (1 on phones).
	 * @param ink - the page's drawing elements in its display space (origin at its shown top-left)
	 */
	async renderThumbnail(page: number, canvas: HTMLCanvasElement, cssWidth: number, ink: readonly DrawingElement[]): Promise<void> {
		const pdfPage = await this.#page(page - 1)
		const rotation = this.#rotationOf(pdfPage, page - 1)
		const base = pointViewport(pdfPage, { scale: 1, rotation })
		const ratio = this.options.mobile ? 1 : (canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1)
		const scale = (cssWidth * ratio) / base.width
		const viewport = pointViewport(pdfPage, { scale, rotation })
		const drawn = canvas.ownerDocument.createElement('canvas')
		drawn.width = Math.ceil(viewport.width)
		drawn.height = Math.ceil(viewport.height)
		const drawContext = drawn.getContext('2d', { alpha: false })
		if (!drawContext) throw new Error('No 2D canvas context')
		await pdfPage.render({ canvasContext: drawContext, viewport, background: 'white', intent: 'display' }).promise

		canvas.width = drawn.width
		canvas.height = drawn.height
		const context = canvas.getContext('2d')
		if (!context) throw new Error('No 2D canvas context')
		// The page's look (the same SVG filter as the pages), then the annotations in world units.
		const { filter } = this.look
		context.filter = filter
		context.drawImage(drawn, 0, 0)
		drawn.width = drawn.height = 0
		context.filter = 'none'
		context.scale(scale, scale)
		const matrix = this.matrixOf(page)
		if (!matrix) return
		const annotations = this.#annotations
		const pieces = placedPieces(annotations).filter((piece) => piece.page === page)
		// (What's marked for redaction in a moved part is outlined where the part is, as on the page.)
		const inPieces = pieces.flatMap((piece) => redactedInSource(piece, annotations).map(({ rect }) => rectToDisplay(matrix, mappedRect(pieceMatrix(piece), rect))))
		const redactions = [...redactionMarks(annotations, page, matrix).map((mark) => mark.box), ...inPieces]
		drawThumbnailMarks(context, pageMarkShapes(annotations, page, matrix), ink.filter((el) => !isPiece(el)), filter, highlightPaperOf(this.options.mode, this.options.theme.dark), redactions)
		const toCanvas = multiplyMatrix({ a: scale, b: 0, c: 0, d: scale, e: 0, f: 0 }, matrix)
		await drawPiecesOnto(context, pieces, annotations, toCanvas, (source) => this.piecePicture(source, canvas.ownerDocument), { on: paperOf(this.options.mode, this.options.theme.dark), ...this.look })
	}

	/** Drawing settings for this device. */
	get #budget() {
		return this.options.mobile ? { pixels: 4_194_304, margin: 0.5 } : { pixels: 16_777_216, margin: 1 }
	}

	#pixelRatio(): number {
		return this.#root?.ownerDocument.defaultView?.devicePixelRatio ?? 1
	}

	#page(index: number): Promise<PdfPage> {
		let page = this.#pages.get(index)
		if (!page) {
			page = this.doc.getPage(index + 1)
			this.#pages.set(index, page)
			// A page that failed to load is asked for again next time.
			page.catch(() => this.#pages.delete(index))
		}
		return page
	}

	#rotationOf(page: PdfPage, index: number): number {
		return (((page.rotate + (this.#rotations[index] ?? 0)) % 360) + 360) % 360
	}

	/** Shows the pages near the view, hides the far ones, and draws what's missing (at once, or once still). */
	#update(now: boolean): void {
		if (!this.#world || !this.#size.width) return
		const range = viewRange(this.#camera, this.#size, this.#budget.margin)
		const near = new Set(pagesIn(this.#slots, range))
		for (const index of [...this.#shown.keys()]) if (!near.has(index)) this.#hide(index)
		for (const index of near) if (!this.#shown.has(index)) this.#show(index)

		const current = currentSlot(this.#slots, this.#camera, this.#size)
		if (current !== this.#current && current >= 0) {
			this.#current = current
			this.options.onPage?.(current + 1)
		}

		if (this.#running && !near.has(this.#running.job.index)) this.#running.task.cancel()
		this.#dropFarTiles()
		if (this.#timer !== null) window.clearTimeout(this.#timer)
		this.#timer = window.setTimeout(
			() => {
				this.#timer = null
				this.#pump()
			},
			now ? 0 : 150
		)
	}

	#show(index: number): void {
		const slot = this.#slots[index]
		if (!this.#world || !slot) return
		const el = this.#world.createDiv({ cls: 'oxidian-pdf-page', attr: { 'data-page': String(index + 1) } })
		Object.assign(el.style, { transform: slotTransform(slot), width: `${slot.w}px`, height: `${slot.h}px` })
		const shown: ShownPage = { el, canvases: new Map(), text: null, textReads: 0, annotations: el.createDiv({ cls: 'oxidian-pdf-annotations' }), marks: el.createDiv({ cls: 'oxidian-pdf-marks' }) }
		this.#shown.set(index, shown)
		this.#drawAnnotations(index, shown)
		this.#drawMarks(index, shown)
		this.#prepareShown(index, shown)
	}

	/** Reads a shown page's links and makes its text layer; a failure is reported. */
	#prepareShown(index: number, shown: ShownPage): void {
		const read = ++shown.textReads
		this.#prepare(index, shown, read).catch((error: unknown) => {
			// A page that left, or whose text changed, while it was being prepared cancels its text layer: expected.
			if (this.#shown.get(index) === shown && shown.textReads === read) console.error(`[Oxidian] PDFs: page ${index + 1}'s text and links could not be read`, error)
		})
	}

	/**
	 * Once the page is loaded: its links and text layer (at scale 1: world units).
	 * @param read - which reading of its text this is (`ShownPage.textReads`): a later one takes over from it
	 */
	async #prepare(index: number, shown: ShownPage, read: number): Promise<void> {
		const page = await this.#page(index)
		if (this.#shown.get(index) !== shown) return
		const viewport = page.getViewport({ scale: 1, rotation: this.#rotationOf(page, index) })
		if (!this.#links.has(index)) this.#links.set(index, linksOf(await page.getAnnotations({ intent: 'display' })))
		// (And the links of the pages the parts on this one came from, which may never have been shown.)
		for (const { page: on, from } of this.#pieces) {
			if (on !== index + 1 || this.#links.has(from.page - 1)) continue
			this.#links.set(from.page - 1, linksOf(await (await this.#page(from.page - 1)).getAnnotations({ intent: 'display' })))
		}
		const content = await this.shownText(index + 1)
		if (this.#shown.get(index) !== shown || shown.text || shown.textReads !== read) return
		const el = shown.el.createDiv({ cls: 'textLayer oxidian-pdf-text' })
		const task = new this.lib.TextLayer({ textContentSource: content, container: el, viewport })
		shown.text = { el, task }
		await task.render()
		// Obsidian's numbering for `selection=`: each text run's index among PDF.js's runs (see the file's notes).
		const divs = (task as TextLayerTask & { textDivs?: readonly HTMLElement[] }).textDivs
		divs?.forEach((span, i) => span.setAttribute('data-idx', String(i)))
		if (divs?.length && shown.text?.task === task) await this.#fitText(index, shown, content, viewport, divs)
	}

	/**
	 * Lays a page's text layer out on its glyphs once their places are read (`text-fit.ts`). Until then, and when
	 * they can't be read (reported), the layer keeps PDF.js's layout. Runs are laid out a slice at a time
	 * (`fitSlice`), the browser drawing frames between: a page of dense text costs its letters' elements to lay
	 * out, and one go would hold up scrolling for a tenth of a second. A run holding an end of the selection waits
	 * for it to leave (`fitLayer`): laying it out would move that end to the run's start.
	 * @param divs - the layer's spans, one per text run (PDF.js's `textDivs`)
	 */
	async #fitText(index: number, shown: ShownPage, content: TextContent, viewport: PageViewport, divs: readonly HTMLElement[]): Promise<void> {
		// (The layer made for this text: another takes its place when the page's text changes.)
		const text = shown.text
		let edges: PageEdges
		try {
			edges = await this.shownEdges(index + 1)
		} catch (error) {
			if (this.#shown.get(index) === shown) console.error(`[Oxidian] PDFs: page ${index + 1}'s characters couldn't be placed on their glyphs; its text keeps PDF.js's layout`, error)
			return
		}
		if (this.#shown.get(index) !== shown || shown.text !== text) return
		const letters = lettersFor(shown.el.ownerDocument)
		const { pageWidth, pageHeight, pageX, pageY } = viewport.rawDims
		const layer = { width: pageWidth, height: pageHeight, x: pageX, y: pageY }
		const view = shown.el.ownerDocument.defaultView ?? window
		await fitLayer({
			divs,
			content,
			edges,
			fit: (span, item, found) => fitRun(span, item, found, runBox(content.styles[item.fontName]), layer, letters),
			// (Gone meanwhile: what's left isn't laid out.)
			alive: () => this.#shown.get(index) === shown && shown.text === text,
			pause: () => idle(view),
			slice: fitSlice
		})
	}

	#hide(index: number): void {
		const shown = this.#shown.get(index)
		if (!shown) return
		this.#shown.delete(index)
		for (const { canvas, pictures } of shown.canvases.values()) release(canvas, pictures)
		for (const key of this.#masks.keys()) if (key.startsWith(`${index}:`)) this.#masks.delete(key)
		shown.text?.task.cancel()
		shown.el.remove()
	}

	/** The canvases each shown page should have now: at the scale for this zoom, its tiles near the view. */
	#wanted(index: number): { scale: number; canvases: { key: string; tile: Tile | null }[] } {
		const range = viewRange(this.#camera, this.#size, this.#budget.margin)
		const slot = this.#slots[index]
		const scale = renderScale(this.#camera.zoom, this.#pixelRatio(), slot, this.#budget.pixels)
		if (this.#camera.zoom <= tileAboveZoom) return { scale, canvases: [{ key: `${scale}:page`, tile: null }] }
		return { scale, canvases: tilesFor(slot, scale, range).map((tile) => ({ key: `${scale}:${tile.col},${tile.row}`, tile })) }
	}

	/** Tiles that scrolled away go; drawings at another scale stay until this scale has covered the page. */
	#dropFarTiles(): void {
		for (const [index, shown] of this.#shown) {
			const { scale, canvases } = this.#wanted(index)
			const keys = new Set(canvases.map((c) => c.key))
			for (const [key, drawn] of shown.canvases) {
				if (drawn.scale !== scale || keys.has(key)) continue
				release(drawn.canvas, drawn.pictures)
				shown.canvases.delete(key)
			}
		}
	}

	/** The canvases near the view that are missing at the scale they should be drawn at, nearest first. */
	#jobs(): Job[] {
		const range = viewRange(this.#camera, this.#size, this.#budget.margin)
		const centre = { x: range.x + range.w / 2, y: range.y + range.h / 2 }
		const jobs: Job[] = []
		for (const [index, shown] of this.#shown) {
			const slot = this.#slots[index]
			const { scale, canvases: wanted } = this.#wanted(index)
			for (const { key, tile } of wanted) {
				if (shown.canvases.has(key) || this.#failed.has(`${index}:${key}`)) continue
				const x = slot.x + (tile ? (tile.x + tile.w / 2) / scale : slot.w / 2)
				const y = slot.y + (tile ? (tile.y + tile.h / 2) / scale : slot.h / 2)
				jobs.push({ index, key, scale, tile, distance: Math.hypot(x - centre.x, y - centre.y) })
			}
		}
		return jobs.sort((a, b) => a.distance - b.distance)
	}

	/** Draws the next missing canvas, one at a time (PDF.js renders a page at a time anyway). */
	#pump(): void {
		if (this.#drawing || !this.#root) return
		const [job] = this.#jobs()
		if (!job) return
		this.#drawing = true
		this.#draw(job)
			.catch((error: unknown) => {
				// Cancelled renders (the page left) are expected; anything else is reported once and not retried.
				if ((error as { name?: string } | null)?.name === 'RenderingCancelledException') return
				this.#failed.add(`${job.index}:${job.key}`)
				console.error(`[Oxidian] PDFs: page ${job.index + 1} could not be drawn`, error)
			})
			.finally(() => {
				this.#drawing = false
				this.#running = null
				// (The camera moved since: its timer draws what's missing once it's still, not mid-pinch.)
				if (this.#timer === null) this.#pump()
			})
	}

	async #draw(job: Job): Promise<void> {
		const page = await this.#page(job.index)
		const shown = this.#shown.get(job.index)
		if (!shown || shown.canvases.has(job.key)) return
		const viewport = pointViewport(page, { scale: job.scale, rotation: this.#rotationOf(page, job.index) })
		const canvas = (this.#root?.ownerDocument ?? document).createElement('canvas')
		canvas.width = job.tile ? job.tile.w : Math.ceil(viewport.width)
		canvas.height = job.tile ? job.tile.h : Math.ceil(viewport.height)
		const context = canvas.getContext('2d', { alpha: false })
		if (!context) throw new Error('No 2D canvas context')
		const task = page.render({ canvasContext: context, viewport, transform: job.tile ? [1, 0, 0, 1, -job.tile.x, -job.tile.y] : null, background: 'white', intent: 'display' })
		this.#running = { job, task }
		await task.promise
		this.#running = null
		canvas.className = 'oxidian-pdf-canvas'
		place(canvas, job)
		const pictures = this.#shown.get(job.index) === shown ? await this.#pictureOverlay(page, job, viewport, canvas) : null
		if (this.#shown.get(job.index) !== shown) {
			release(canvas, pictures)
			return
		}
		shown.el.insertBefore(canvas, shown.annotations)
		if (pictures) shown.el.insertBefore(pictures, shown.annotations)
		shown.canvases.set(job.key, { canvas, pictures, scale: job.scale, tile: job.tile })

		// This scale now covers what's in view: older drawings at other scales go.
		const stillMissing = this.#jobs().some((j) => j.index === job.index && j.scale === job.scale)
		if (!stillMissing) {
			for (const [key, drawn] of shown.canvases) {
				if (drawn.scale === job.scale) continue
				release(drawn.canvas, drawn.pictures)
				shown.canvases.delete(key)
			}
		}
	}

	/**
	 * The page's pictures drawn again over it so they keep their colours, cut to the page's picture mask (the
	 * paper in their boxes goes, `picture-outline.ts`); null when there are none, the page is a scan (then the
	 * whole page takes the theme), or the pages aren't in Theme mode with photos kept (`redrawsPictures`): made
	 * only where it shows, and made for the canvases already drawn when Theme mode comes (`#addPictureOverlays`).
	 */
	async #pictureOverlay(page: PdfPage, job: Pick<Job, 'index' | 'scale' | 'tile'>, viewport: PageViewport, canvas: HTMLCanvasElement): Promise<HTMLCanvasElement | null> {
		if (!redrawsPictures(this.options.mode, this.options.keepPictures)) return null
		const facts = await this.#factsOf(job.index, page)
		if (facts.scanned || !facts.pictures.length) return null
		const rotation = this.#rotationOf(page, job.index)
		const key = `${job.index}:${rotation}`
		let masking = this.#masks.get(key)
		if (!masking) {
			// (Recovered: without a mask the pictures are redrawn with their boxes whole, as before the mask.)
			masking = drawPictureMask(page, facts.pictures, rotation, canvas.ownerDocument).catch((error: unknown) => {
				console.error(`[Oxidian] PDFs: the outline of page ${job.index + 1}'s pictures could not be found`, error)
				return null
			})
			this.#masks.set(key, masking)
		}
		const mask = await masking
		// (Its canvas was given back meanwhile: the page left, or was drawn again.)
		if (!canvas.width) return null
		const overlay = canvas.ownerDocument.createElement('canvas')
		overlay.width = canvas.width
		overlay.height = canvas.height
		const context = overlay.getContext('2d')
		if (!context) return null
		const dx = job.tile ? -job.tile.x : 0
		const dy = job.tile ? -job.tile.y : 0
		const boxes = facts.pictures.map((rect) => {
			const box = viewportBox(viewport, rect)
			return { ...box, x: box.x + dx, y: box.y + dy }
		})
		drawPicturesOver(context, canvas, boxes, mask, job.scale, dx, dy)
		overlay.className = 'oxidian-pdf-pictures'
		place(overlay, job)
		return overlay
	}

	/** Theme mode came: the canvases drawn without their pictures redrawn over them get them now. */
	async #addPictureOverlays(): Promise<void> {
		for (const [index, shown] of this.#shown) {
			const page = await this.#page(index)
			for (const drawn of shown.canvases.values()) {
				if (drawn.pictures || this.#shown.get(index) !== shown) continue
				const viewport = pointViewport(page, { scale: drawn.scale, rotation: this.#rotationOf(page, index) })
				const pictures = await this.#pictureOverlay(page, { index, scale: drawn.scale, tile: drawn.tile }, viewport, drawn.canvas)
				// (Gone meanwhile, or drawn again: a drawing replaced since has its own.)
				if (!pictures) continue
				if (this.#shown.get(index) !== shown || drawn.pictures || !drawn.canvas.isConnected) {
					release(pictures, null)
					continue
				}
				drawn.pictures = pictures
				drawn.canvas.after(pictures)
			}
		}
	}

	/** Where a page's pictures are, and whether it's a scan (then the whole page takes the theme). */
	#factsOf(index: number, page: PdfPage): Promise<PageFacts> {
		let facts = this.#facts.get(index)
		if (!facts) {
			// (Its own text: a scan stays a scan once its words are recognised, and is coloured as one.)
			facts = Promise.all([page.getOperatorList(), this.#ownText(index)]).then(([ops, text]) => {
				const pictures = pictureRects(ops.fnArray, ops.argsArray, this.lib.OPS)
				const [x1, y1, x2, y2] = page.view
				const pageArea = Math.abs((x2 - x1) * (y2 - y1))
				const textItems = text.items.filter((item) => typeof (item as { str?: unknown }).str === 'string' && (item as { str: string }).str.trim()).length
				const covered = coveredShare(pictureRects(ops.fnArray, ops.argsArray, this.lib.OPS, true), page.view)
				return { pictures, covered, scanned: isScannedPage({ textItems, images: pictures.map(sizeOf), pageArea }) }
			})
			this.#facts.set(index, facts)
		}
		return facts
	}

	#drawMarks(index: number, shown: ShownPage): void {
		shown.marks.empty()
		const matrix = this.matrixOf(index + 1)
		if (matrix) this.#fillMarks(shown.marks, index, matrix)
	}

	/** Draws a page's find marks, and what's flashed on it, in an element. */
	#fillMarks(into: HTMLElement, index: number, matrix: Matrix): void {
		for (const mark of this.#marks) {
			if (mark.page !== index + 1) continue
			for (const rect of mark.rects) at(into.createDiv({ cls: ['oxidian-pdf-mark', ...(mark.current ? ['is-current'] : [])] }), rectToDisplay(matrix, rect))
		}
		const flash = this.#flash
		if (flash?.page !== index + 1 || performance.now() > flash.until) return
		for (const box of flash.boxes) {
			const el = at(into.createDiv({ cls: 'oxidian-pdf-flash' }), box)
			// (Started late, when the page came into view after the camera moved: the fade picks up where it is.)
			el.style.animationDelay = `${performance.now() + flashFor - flash.until}ms`
		}
	}

	/** The companion's annotations with the marks being dragged as they are now (`setStandIn`). */
	get #marksNow(): readonly Annotation[] {
		const standIns = new Map(this.#standIn.map((mark) => [mark.id, mark]))
		return standIns.size ? this.#annotations.map((a) => standIns.get(a.id) ?? a) : this.#annotations
	}

	/** Draws the annotations of the pages shown again: of some, or all. */
	#redrawAnnotations(pages?: ReadonlySet<number>): void {
		for (const [index, shown] of this.#shown) if (!pages || pages.has(index + 1)) this.#drawAnnotations(index, shown)
		this.#drawOver(pages)
	}

	/** What draws a page's text marks in an element: a highlight (or a line under or through words), and any line. */
	#drawer(into: HTMLElement, index: number) {
		const paper = paperOf(this.options.mode, this.options.theme.dark)
		const highlightPaper = highlightPaperOf(this.options.mode, this.options.theme.dark)
		const doc = into.ownerDocument
		let lines: SVGSVGElement | null = null
		const line = (d: string, width: number, colour: string, cls: string) => {
			if (!lines) {
				const slot = this.#slots[index]
				lines = doc.createElementNS(svgNs, 'svg')
				lines.setAttribute('class', `oxidian-pdf-mark-lines oxidian-on-paper theme-${paper}`)
				lines.setAttribute('aria-hidden', 'true')
				lines.setAttribute('viewBox', `0 0 ${slot?.w ?? 0} ${slot?.h ?? 0}`)
				into.appendChild(lines)
			}
			const path = doc.createElementNS(svgNs, 'path')
			path.setAttribute('d', d)
			path.setAttribute('class', cls)
			path.style.setProperty('--oxidian-pdf-mark-colour', colour)
			path.style.strokeWidth = String(width)
			lines.appendChild(path)
		}
		const highlight = (mark: HighlightMark) => {
			// (Obsidian's theme class for the paper: named colours take the paper's values, `paper.ts` of drawings.)
			const cls = ['oxidian-pdf-highlight', `is-${mark.style}`, 'oxidian-on-paper', `theme-${paper}`, ...(mark.unverified ? ['is-unverified'] : []), ...(this.#selected.has(mark.id) ? ['is-selected'] : [])]
			const el = at(into.createDiv({ cls, attr: { 'data-id': mark.id } }), mark.box)
			// (A highlight's box in its paper's highlight palette, `shared/highlight-colors.ts`; a line's in the ink's.)
			el.style.setProperty('--oxidian-pdf-mark-colour', mark.style === 'highlight' ? highlightCss(mark.color, highlightPaper) : strokeCss(mark.color))
			if (mark.line) line(mark.line.d, mark.line.width, strokeCss(mark.color), `is-${mark.style}`)
		}
		return { highlight, line }
	}

	/**
	 * Draws the page's cleared areas, highlights, redaction marks and quoted passages, in the colours and blend of
	 * its paper.
	 */
	#drawAnnotations(index: number, shown: ShownPage): void {
		shown.annotations.empty()
		const matrix = this.matrixOf(index + 1)
		if (!matrix) return
		const annotations = this.#marksNow
		const { highlight, line } = this.#drawer(shown.annotations, index)
		for (const mark of pageMarkShapes(annotations, index + 1, matrix)) {
			if (mark.kind === 'cover') {
				const cls = ['oxidian-pdf-cover', ...(this.#selected.has(mark.id) ? ['is-selected'] : []), ...(mark.id === this.#hovered ? ['is-hovered'] : []), ...(mark.id === this.#revealed ? ['is-revealed'] : [])]
				at(shown.annotations.createDiv({ cls, attr: { 'data-id': mark.id } }), mark.box).style.background = mark.paper
				continue
			}
			highlight(mark)
		}
		for (const mark of redactionMarks(annotations, index + 1, matrix)) {
			at(shown.annotations.createDiv({ cls: ['oxidian-pdf-redaction', ...(this.#selected.has(mark.id) ? ['is-selected'] : [])], attr: { 'data-id': mark.id } }), mark.box)
		}
		const slot = this.#slots[index]
		if (!slot || !this.#quoted.size) return
		for (const mark of quoteMarks(annotations, index + 1, matrix, this.#quoted)) line(mark.line.d, mark.line.width, 'var(--text-faint)', 'is-quote')
		for (const badge of quoteBadges(annotations, index + 1, matrix, slot.w, this.#quoted)) {
			const label = `Quoted in ${badge.count} ${badge.count === 1 ? 'note' : 'notes'}`
			const el = at(shown.annotations.createDiv({ cls: 'oxidian-pdf-badge', attr: { 'data-id': badge.id, 'aria-label': label } }), badge.box)
			el.setText(String(badge.count))
		}
	}

	/** The filter and paper colour for the current mode and theme. */
	#applyLook(): void {
		if (!this.#root || !this.#filter) return
		const { mode, theme } = this.options
		const filter = paperFilter(mode, theme)
		this.#filter.replaceChildren()
		if (filter) {
			const doc = this.#filter.ownerDocument
			if (filter.matrix) {
				const matrix = doc.createElementNS(svgNs, 'feColorMatrix')
				matrix.setAttribute('type', 'matrix')
				matrix.setAttribute('values', filter.matrix.join(' '))
				this.#filter.appendChild(matrix)
			}
			const transfer = doc.createElementNS(svgNs, 'feComponentTransfer')
			for (const [i, channel] of ['feFuncR', 'feFuncG', 'feFuncB'].entries()) {
				const fn = doc.createElementNS(svgNs, channel)
				fn.setAttribute('type', 'linear')
				fn.setAttribute('slope', String(filter.slopes[i]))
				fn.setAttribute('intercept', String(filter.intercepts[i]))
				transfer.appendChild(fn)
			}
			this.#filter.appendChild(transfer)
		}
		this.#root.style.setProperty('--oxidian-pdf-filter', filter ? `url(#${this.#filterId})` : 'none')
		this.#root.style.setProperty('--oxidian-pdf-paper', cssColour(paperColour(mode, theme)))
		this.#root.dataset.mode = mode
		// Highlights take the new paper's colours and blend.
		this.#redrawAnnotations()
	}
}

/** Whether a page's text has any words (a scan's, or a page of drawn letters, has none). */
const hasWords = (content: TextContent) => content.items.some((item) => isTextItem(item) && item.str.trim() !== '')

/** Places a div at a box in its page's display space (points); returns it. */
const at = (el: HTMLDivElement, box: DisplayBox): HTMLDivElement => placeExactly(el, box)

/** Puts a canvas (drawn, so with its size) at its place on its page: the whole page, or its tile. */
function place(canvas: HTMLCanvasElement, job: Pick<Job, 'tile' | 'scale'>): void {
	placeExactly(canvas, canvasBox(canvas, job.tile, job.scale))
}

/** A region of a page drawn afresh in its own colours, on white: `region` in the viewport's pixels. */
async function drawAfresh(page: PdfPage, viewport: PageViewport, region: PixelBox, doc: Document): Promise<ImageData> {
	const canvas = doc.createElement('canvas')
	canvas.width = region.w
	canvas.height = region.h
	const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true })
	if (!context) throw new Error('No 2D canvas context')
	try {
		const transform = [1, 0, 0, 1, -region.x, -region.y]
		await page.render({ canvasContext: context, viewport, transform, background: 'white', intent: 'display' }).promise
		return context.getImageData(0, 0, canvas.width, canvas.height)
	} finally {
		canvas.width = canvas.height = 0
	}
}

/** Removes canvases and gives their memory back at once (a detached canvas keeps it until collected). */
function release(canvas: HTMLCanvasElement, pictures: HTMLCanvasElement | null): void {
	for (const c of [canvas, pictures]) {
		if (!c) continue
		c.width = c.height = 0
		c.remove()
	}
}
