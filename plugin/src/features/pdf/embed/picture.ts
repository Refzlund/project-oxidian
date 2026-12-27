import type { DisplayBox } from '../core/coords'
import { displaySize } from '../core/coords'
import type { PageGeometry, PageNumber, UserRect } from '../core/types'
import { highlightPaperOf } from '../render/paper'
import { pageGeometry } from '../render/pdfjs'
import type { PdfDocument, PdfJsLib, PdfPage, RenderTask } from '../render/pdfjs-types'
import { isScannedPage } from '../core/paper'
import { pictureRects, sizeOf } from '../render/pictures'
import { pointViewport } from '../render/point-viewport'
import { drawPictureMask, drawPicturesOver, redrawsPictures, viewportBox, type PictureMask } from '../render/picture-outline'
import type { TextElement } from '../text-values/shown'
import type { PageMarks } from './layers'
import { paperCss, paperOfLook, type EmbedLook } from './look'
import { drawMarks } from './overlay'
import { EmbedPiece } from './pieces'
import { canvasPlan, regionBox, type CanvasPlan } from './plan'

/*
	──────────────────────────────
	   One page (or region), drawn
	──────────────────────────────
	A picture of a page or of a region of it, for embeds in notes, drawings, Canvas and spreadsheets: a canvas
	rendered by PDF.js at the density it's shown at (so it's sharp at any size, never a stretched screenshot),
	the theme filter on it, photos drawn again unfiltered over it in Theme mode, and the page's annotations
	as an SVG on top.

	→ KEY: only the part shown is rendered: a region's canvas is the region's size, the page shifted by the
	  render transform (`plan.ts` `canvasPlan`).
	→ KEY: the picture never owns the document: its embed does (the shared cache in `render/pdfjs.ts`).
	→ GOTCHA: a render is cancelled when a newer one starts or the picture is destroyed; PDF.js then rejects
	  with `RenderingCancelledException`, which is expected and not reported.
*/

/** What a picture is told about how to draw. */
export interface PictureOptions {
	page: PageNumber
	/** A region (user space), or null for the whole page. */
	region: UserRect | null
	/** The pixels a canvas may hold (`canvasBudget`). */
	maxPixels: number
	/** The look's filter, as CSS (`lookFilter().css`). */
	filter: (look: EmbedLook) => string
	/** Where an image annotation's vault file is shown from. */
	imageUrl(src: string): string | null
	/** What a text box or shape label says (`text-values/embeds.ts`); its text as typed without it. */
	text?(el: TextElement): string
	/**
	 * The comments system's pins (`layers.ts` `CommentLayer`), asked each time the marks are drawn: given the
	 * group over the page (display points) to draw into, it returns a cleanup; null while comments aren't shown.
	 */
	comments?(group: SVGGElement): (() => void) | null
}

/** Whether an error is PDF.js saying a render was cancelled (expected). */
export const isCancelled = (error: unknown) => (error as { name?: string } | null)?.name === 'RenderingCancelledException'

/** A page's facts read once: where its photos are and whether it's a scan (then the whole page takes the theme). */
const factsByPage = new WeakMap<PdfPage, Promise<{ pictures: UserRect[]; scanned: boolean }>>()

export function factsOf(lib: PdfJsLib, page: PdfPage): Promise<{ pictures: UserRect[]; scanned: boolean }> {
	let facts = factsByPage.get(page)
	if (!facts) {
		facts = Promise.all([page.getOperatorList(), page.getTextContent()]).then(([ops, text]) => {
			const pictures = pictureRects(ops.fnArray, ops.argsArray, lib.OPS)
			const [x1, y1, x2, y2] = page.view
			const textItems = text.items.filter((item) => typeof (item as { str?: unknown }).str === 'string' && (item as { str: string }).str.trim()).length
			return { pictures, scanned: isScannedPage({ textItems, images: pictures.map(sizeOf), pageArea: Math.abs((x2 - x1) * (y2 - y1)) }) }
		})
		factsByPage.set(page, facts)
	}
	return facts
}

/** Frees a canvas's memory at once (a detached canvas keeps it until collected) and takes it out. */
function release(canvas: HTMLCanvasElement | null): void {
	if (!canvas) return
	canvas.width = canvas.height = 0
	canvas.remove()
}

export class PagePicture {
	/** The picture: sized by its parent (CSS), holding the canvases and the marks. */
	readonly el: HTMLDivElement
	#page: PdfPage | null = null
	#box: DisplayBox | null = null
	#pageSize = { w: 0, h: 0 }
	#canvas: HTMLCanvasElement | null = null
	#photos: HTMLCanvasElement | null = null
	/** How `#canvas` was drawn: what its photos are drawn again by, when Theme mode comes later. */
	#plan: CanvasPlan | null = null
	/** The page's picture mask (`render/picture-outline.ts`), found once for the part, at any size. */
	#mask: Promise<PictureMask | null> | null = null
	/** The canvas whose photos were last looked for: Theme mode coming looks again only for a newer one. */
	#photosTried: HTMLCanvasElement | null = null
	#marks: SVGSVGElement | null = null
	/** The parts of the PDF's pages moved onto this one, over it with the marks (`pieces.ts`). */
	#pieces: EmbedPiece[] = []
	#running: RenderTask | null = null
	/** The density last drawn at (device pixels per point), so a resize that changes nothing renders nothing. */
	#drawnAt = 0
	#renders = 0
	/** How the text boxes that show values are given the size of their text (`OverlayOptions.fits`), and what hears it change. */
	#fits = new Map<Element, () => void>()
	#textSizes: ResizeObserver | null = null
	#destroyed = false

	constructor(
		parent: HTMLElement,
		private lib: PdfJsLib,
		private doc: PdfDocument,
		private options: PictureOptions
	) {
		this.el = parent.createDiv({ cls: 'oxidian-pdf-picture' })
	}

	/** The page it shows (1-based). */
	get page(): PageNumber {
		return this.options.page
	}

	/** The part of the page shown (display points); null until `load`, or when a region misses its page. */
	get box(): DisplayBox | null {
		return this.#box
	}

	/** The page's boxes and turn; null until `load`. */
	get geometry(): PageGeometry | null {
		return this.#page ? pageGeometry(this.#page) : null
	}

	/**
	 * Reads the page: its size and the region's place on it.
	 * @returns the shown part's size (points), or null when the region misses the page
	 * @throws what PDF.js throws reading the page
	 */
	async load(): Promise<{ w: number; h: number } | null> {
		const page = await this.doc.getPage(this.options.page)
		if (this.#destroyed) return null
		const geometry = pageGeometry(page)
		this.#page = page
		this.#pageSize = displaySize(geometry)
		this.#box = this.options.region ? regionBox(geometry, this.options.region) : { x: 0, y: 0, ...this.#pageSize }
		return this.#box ? { w: this.#box.w, h: this.#box.h } : null
	}

	/**
	 * Draws the part at a density (device pixels per point), unless it already is. A newer call cancels an
	 * older one still drawing.
	 * @throws PDF.js's errors other than a cancelled render
	 */
	async render(pixelsPerPoint: number, look: EmbedLook): Promise<void> {
		const page = this.#page
		const box = this.#box
		if (!page || !box || this.#destroyed) return
		const plan = canvasPlan(box, pixelsPerPoint, this.options.maxPixels)
		if (this.#canvas && Math.abs(plan.scale - this.#drawnAt) / plan.scale < 0.05) return
		const render = ++this.#renders
		this.#running?.cancel()
		const canvas = this.el.ownerDocument.createElement('canvas')
		canvas.className = 'oxidian-pdf-picture-canvas'
		canvas.width = plan.width
		canvas.height = plan.height
		const context = canvas.getContext('2d', { alpha: false })
		if (!context) throw new Error('No 2D canvas context')
		const viewport = pointViewport(page, { scale: plan.scale })
		const task = page.render({ canvasContext: context, viewport, transform: plan.transform, background: 'white', intent: 'display' })
		this.#running = task
		try {
			await task.promise
		} catch (error) {
			release(canvas)
			if (isCancelled(error)) return
			throw error
		} finally {
			if (this.#running === task) this.#running = null
		}
		if (render !== this.#renders || this.#destroyed) {
			release(canvas)
			return
		}
		const redraws = redrawsPictures(look.mode, look.keepPictures)
		const photos = redraws ? await this.#photosOver(page, canvas, plan) : null
		if (render !== this.#renders || this.#destroyed) {
			release(canvas)
			release(photos)
			return
		}
		release(this.#canvas)
		release(this.#photos)
		this.#canvas = canvas
		this.#photos = photos
		this.#photosTried = redraws ? canvas : null
		this.#plan = plan
		this.#drawnAt = plan.scale
		this.el.insertBefore(canvas, this.el.firstChild)
		if (photos) canvas.after(photos)
		for (const piece of this.#pieces) piece.draw(plan.scale, box)
		this.setLook(look)
	}

	/**
	 * The page's photos drawn again over it, cut to the page's picture mask (the paper in their boxes goes,
	 * `render/picture-outline.ts`); null for a scan or no photos. Made only in Theme mode with photos kept, the
	 * one mode it shows in (CSS).
	 */
	async #photosOver(page: PdfPage, canvas: HTMLCanvasElement, plan: CanvasPlan): Promise<HTMLCanvasElement | null> {
		const facts = await factsOf(this.lib, page).catch((error: unknown) => {
			// (Recovered: without the facts the page is filtered whole, photos too.)
			console.error(`[Oxidian] PDFs: page ${this.options.page}'s photos could not be found`, error)
			return null
		})
		if (!facts || facts.scanned || !facts.pictures.length) return null
		const photos = canvas.ownerDocument.createElement('canvas')
		photos.className = 'oxidian-pdf-picture-photos'
		photos.width = canvas.width
		photos.height = canvas.height
		const context = photos.getContext('2d')
		if (!context) return null
		this.#mask ??= drawPictureMask(page, facts.pictures, undefined, canvas.ownerDocument).catch((error: unknown) => {
			// (Recovered: without a mask the photos are drawn again with their boxes whole.)
			console.error(`[Oxidian] PDFs: the outline of page ${this.options.page}'s photos could not be found`, error)
			return null
		})
		const mask = await this.#mask
		// (Its canvas was given back meanwhile.)
		if (!canvas.width) return null
		const viewport = pointViewport(page, { scale: plan.scale })
		const [, , , , dx, dy] = plan.transform
		const boxes = facts.pictures.map((rect) => {
			const box = viewportBox(viewport, rect)
			return { ...box, x: box.x + dx, y: box.y + dy }
		})
		drawPicturesOver(context, canvas, boxes, mask, plan.scale, dx, dy)
		return photos
	}

	/** Theme mode came after the page was drawn: its photos are drawn again over it now. */
	async #addPhotos(): Promise<void> {
		const canvas = this.#canvas
		const page = this.#page
		const plan = this.#plan
		if (!canvas || !page || !plan) return
		this.#photosTried = canvas
		const photos = await this.#photosOver(page, canvas, plan)
		if (!photos) return
		if (this.#canvas !== canvas || this.#photos || this.#destroyed) {
			release(photos)
			return
		}
		this.#photos = photos
		canvas.after(photos)
	}

	/**
	 * The mode or theme changed: only the filter and the marks' paper change; the page isn't rendered again. Theme
	 * mode coming draws the photos again over it (`#addPhotos`), as they're made only for it.
	 */
	setLook(look: EmbedLook): void {
		this.el.dataset.mode = look.mode
		if (redrawsPictures(look.mode, look.keepPictures) && this.#canvas && this.#photosTried !== this.#canvas)
			this.#addPhotos().catch((error: unknown) => console.error(`[Oxidian] PDFs: page ${this.options.page}'s photos could not be kept in colour`, error))
		this.el.style.setProperty('--oxidian-pdf-filter', this.options.filter(look))
		this.el.style.setProperty('--oxidian-pdf-paper', paperCss(look))
		if (this.#marks) {
			for (const cls of ['theme-light', 'theme-dark']) this.#marks.classList.remove(cls)
			this.#marks.classList.add(`theme-${paperOfLook(look)}`)
			const covers = this.#marks.querySelector<SVGGElement>('.oxidian-pdf-embed-covers')
			if (covers) covers.style.filter = this.options.filter(look)
		}
		this.#lookOfPieces(look)
	}

	#lookOfPieces(look: EmbedLook): void {
		const filter = this.options.filter(look)
		for (const piece of this.#pieces) piece.look({ paper: paperOfLook(look), filter, pictures: redrawsPictures(look.mode, look.keepPictures) ? 'none' : filter })
	}

	/** Draws the page's annotations over it (replacing what was there). */
	setMarks(marks: PageMarks, look: EmbedLook): void {
		this.#removeMarks()
		if (!this.#box || this.#destroyed) return
		const comments = !!this.options.comments
		this.#marks = drawMarks(this.el.ownerDocument, marks, {
			view: this.#box,
			page: this.#pageSize,
			paperClass: `oxidian-on-paper theme-${paperOfLook(look)}`,
			highlightPaper: highlightPaperOf(look.mode, look.theme.dark),
			filter: this.options.filter(look),
			imageUrl: (src) => this.options.imageUrl(src),
			text: this.options.text,
			fits: (shown, fit) => this.#fits.set(shown, fit),
			piece: (el, holders) => {
				const source = marks.pieces?.get(el.id)
				if (source) this.#pieces.push(new EmbedPiece(el, source, holders, this.doc, (page) => factsOf(this.lib, page), this.options.maxPixels / 2))
			},
			comments
		})
		if (this.#drawnAt) for (const piece of this.#pieces) piece.draw(this.#drawnAt, this.#box)
		this.#lookOfPieces(look)
		if (!this.#marks) return
		this.el.appendChild(this.#marks)
		// (An embed may be drawn before it is on screen: its texts have a size once they are.)
		if (this.#fits.size) this.#textSizes = new ResizeObserver((changed) => changed.forEach(({ target }) => this.#fits.get(target)?.()))
		for (const shown of this.#fits.keys()) this.#textSizes?.observe(shown)
		const group = this.#marks.querySelector<SVGGElement>('.oxidian-pdf-embed-comments')
		if (group) this.#commentsCleanup = this.options.comments?.(group) ?? null
	}

	#commentsCleanup: (() => void) | null = null

	#removeMarks(): void {
		this.#commentsCleanup?.()
		this.#commentsCleanup = null
		for (const piece of this.#pieces.splice(0)) piece.destroy()
		this.#textSizes?.disconnect()
		this.#textSizes = null
		this.#fits.clear()
		this.#marks?.remove()
		this.#marks = null
	}

	/** Gives the canvases back (the page left the view); `render` draws them again. */
	clear(): void {
		this.#running?.cancel()
		this.#renders++
		release(this.#canvas)
		release(this.#photos)
		for (const piece of this.#pieces) piece.clear()
		this.#canvas = this.#photos = null
		this.#plan = null
		this.#drawnAt = 0
	}

	destroy(): void {
		this.#destroyed = true
		this.clear()
		this.#removeMarks()
		this.el.remove()
	}
}
