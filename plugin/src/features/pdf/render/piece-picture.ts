import { multiplyMatrix, type Matrix } from '../core/coords'
import { parseHex } from '../core/paper'
import { isWhite, pieceMatrix, seeThrough, shared, sourceOf, type PieceAnnotation, type PieceSource } from '../core/pieces'
import type { Annotation, UserRect } from '../core/types'
import type { PdfPage, RenderTask } from './pdfjs-types'
import { drawPictureMask, drawPicturesOver, viewportBox, type PictureMask, type PixelBox } from './picture-outline'
import { pointViewport } from './point-viewport'

/*
	──────────────────────────────
	   The pixels of a moved part
	──────────────────────────────
	What a moved part of a page (`core/pieces.ts`) looks like, drawn from the PDF at the size it's shown at: by the
	editor (`view/pieces.ts`), embeds, thumbnails and pictures of pages. The page's look (Theme, Sepia) is the caller's
	to put over it, as it does over the page.

	→ KEY: it comes as two canvases, so its paper needn't hide what it was dropped on: the part with light paper made
	  WHITE, to be blended with the page (`pieceBlend`: white leaves what's under it as it is, ink stays ink), and its
	  pictures alone, drawn over that as they are, as a photo blended with a line of text would show the text through it.
	  A part whose paper isn't light (`seeThrough`) keeps its paper and is drawn as it is: its letters may be lighter
	  than the page.
	→ KEY: drawn on the pixels of what it's shown over (`pixelStart`): a part beginning at half a pixel is drawn from
	  half a pixel, else the browser would resample it there and its letters would be softer than the page's.
	→ KEY: upright, in the source page's own user space: the page's turn is in the element's angle (`core/pieces.ts`).
	→ NOTE: the PDF's own stamps and comments over the part come along, form fields don't: a field is where it can be
	  typed in, which moving a part doesn't change.
	→ GOTCHA: light paper is made white by dividing by its colour, which is what a canvas's `color-dodge` does
	  (out = under ÷ (1 − over)). A flat fill, so it costs nothing at any size.
*/

/** PDF.js's `AnnotationMode.ENABLE_FORMS`: annotations drawn but for form fields, which a page's own layer has. */
const annotationsButFields = 2

/** The pixels one part's canvas may hold: half a page's, as there can be several over the pages' own (`visible.ts`). */
export const partBudget = { desktop: 8_388_608, mobile: 2_097_152 }

/** What's known of the page a part is from. */
export interface SourceFacts {
	/** Where its pictures are (`render/pictures.ts`). */
	pictures: readonly UserRect[]
	/** A scan: its picture is its paper, and blends as paper does. */
	scanned: boolean
}

/** Where a part begins within its canvas's first pixel: 0 to 1, across and down. */
export interface PixelStart {
	x: number
	y: number
	/**
	 * It's shown turned. Its letters are then smoothed in greys: smoothed across a screen's red, green and blue, as the
	 * page's are, they'd have those colours along the wrong edges once turned.
	 */
	turned?: true
}

/** On whole pixels: where nothing says otherwise. */
const wholePixels: PixelStart = { x: 0, y: 0 }

/** How far from a whole pixel still counts as on it: rounding, and no eye sees it. */
const nearlyWhole = 0.02

/** The part of a length past its last whole pixel; none when it's a hair off one. */
function pastWhole(length: number): number {
	const past = length - Math.floor(length)
	return past < nearlyWhole || past > 1 - nearlyWhole ? 0 : past
}

/**
 * Where a part's own corner is within a pixel of what it's drawn over, along the part's own sides: turned a quarter,
 * its rows are the other's columns. (Turned otherwise there's no such place, and any will do.)
 * @param corner - its own top left, from a corner of the other's pixels, in those pixels (y down)
 * @param turn - how far it's turned, clockwise, in radians
 */
export function pixelStart(corner: { x: number; y: number }, turn: number): PixelStart {
	const [cos, sin] = [Math.cos(turn), Math.sin(turn)]
	return { x: pastWhole(corner.x * cos + corner.y * sin), y: pastWhole(corner.y * cos - corner.x * sin), ...(cos < 0.9999 ? { turned: true } : {}) }
}

/**
 * `pixelStart` for an element's box, turned about its middle.
 * @param from - a corner of the pixels under it (its page's), in the box's units
 * @param scale - those pixels per unit
 */
export function boxStart(box: { x: number; y: number; w: number; h: number; angle?: number }, from: { x: number; y: number }, scale: number): PixelStart {
	const turn = ((box.angle ?? 0) * Math.PI) / 180
	const [cos, sin] = [Math.cos(turn), Math.sin(turn)]
	const [across, down] = [box.w / 2, box.h / 2]
	const corner = { x: box.x + across - cos * across + sin * down, y: box.y + down - sin * across - cos * down }
	return pixelStart({ x: (corner.x - from.x) * scale, y: (corner.y - from.y) * scale }, turn)
}

/** A part's pixels (see the file's notes). The canvases are the caller's, to give back when done (`releasePixels`). */
export interface PiecePixels {
	canvas: HTMLCanvasElement
	/** The same size; null when it holds no pictures. */
	pictures: HTMLCanvasElement | null
	/** Canvas pixels per point of the source. */
	scale: number
	/** Where the part begins in the canvas: what's before that, and after its size from there, is beside it. */
	start: PixelStart
}

/** Gives a drawing's memory back at once (a canvas let go of keeps it until it's collected). */
export function releasePixels(pixels: PiecePixels | null): void {
	for (const canvas of [pixels?.canvas, pixels?.pictures]) {
		if (!canvas) continue
		canvas.width = canvas.height = 0
		canvas.remove()
	}
}

/** Light paper made white, in place: every channel divided by the paper's. */
function whiten(context: CanvasRenderingContext2D, paper: string): void {
	const [r, g, b] = parseHex(paper).map((n) => 255 - n)
	context.save()
	context.setTransform(1, 0, 0, 1, 0, 0)
	context.globalCompositeOperation = 'color-dodge'
	context.fillStyle = `rgb(${r}, ${g}, ${b})`
	context.fillRect(0, 0, context.canvas.width, context.canvas.height)
	context.restore()
}

/** One part, drawn again at each size it's shown at; its pictures' outline is found once. */
export class PiecePicture {
	#mask: Promise<PictureMask | null> | null = null
	#running: RenderTask | null = null
	#draws = 0

	/**
	 * @param facts - of the source's page; read only for a part drawn
	 * @param most - the pixels its canvas may hold (`partBudget`)
	 */
	constructor(
		private page: PdfPage,
		private source: Pick<PieceSource, 'rect' | 'paper' | 'blanks'>,
		private facts: () => Promise<SourceFacts>,
		private doc: Document,
		private most = partBudget.desktop
	) {}

	/**
	 * Draws the part.
	 * @param pixelsPerPoint - device pixels per point of the source (lowered when that would make too many)
	 * @param start - where it begins within a pixel there (`pixelStart`), so it needn't be resampled
	 * @returns null when another drawing or `cancel` took over meanwhile
	 * @throws what PDF.js throws drawing the page
	 */
	async draw(pixelsPerPoint: number, start: PixelStart = wholePixels): Promise<PiecePixels | null> {
		const draw = ++this.#draws
		this.#running?.cancel()
		const { page, source } = this
		const [left, bottom, right, top] = source.rect
		const scale = Math.min(Math.max(0.01, pixelsPerPoint), Math.sqrt(this.most / ((right - left) * (top - bottom))))
		const viewport = pointViewport(page, { scale, rotation: 0 })
		// Where the part's top left is in the page as drawn at this size: the page is shifted by as much.
		const { x, y, w, h } = viewportBox(viewport, source.rect)
		const [dx, dy] = [x - start.x, y - start.y]
		const canvas = this.doc.createElement('canvas')
		canvas.width = Math.max(1, Math.ceil(w + start.x))
		canvas.height = Math.max(1, Math.ceil(h + start.y))
		// (The browser smooths letters in colours only on a canvas it knows to be opaque.)
		const context = canvas.getContext('2d', { alpha: !!start.turned })
		if (!context) throw new Error('No 2D canvas context')
		const drawn: PiecePixels = { canvas, pictures: null, scale, start }
		const task = page.render({ canvasContext: context, viewport, transform: [1, 0, 0, 1, -dx, -dy], background: 'white', intent: 'display', annotationMode: annotationsButFields })
		this.#running = task
		try {
			await task.promise
			if (draw === this.#draws) {
				const at = (rect: UserRect): PixelBox => {
					const box = viewportBox(viewport, rect)
					return { ...box, x: box.x - dx, y: box.y - dy }
				}
				const blanks = source.blanks.map(({ rect, color }) => ({ ...at(rect), color }))
				context.setTransform(1, 0, 0, 1, 0, 0)
				for (const blank of blanks) {
					context.fillStyle = blank.color
					context.fillRect(blank.x, blank.y, blank.w, blank.h)
				}
				drawn.pictures = await this.#picturesOf(canvas, at, scale, [-dx, -dy], blanks)
				if (seeThrough(source.paper) && !isWhite(source.paper)) whiten(context, source.paper)
			}
		} catch (error) {
			releasePixels(drawn)
			// (Cancelled by a newer drawing, or by `cancel`: expected.)
			if (draw !== this.#draws) return null
			throw error
		} finally {
			if (this.#running === task) this.#running = null
		}
		if (draw === this.#draws) return drawn
		releasePixels(drawn)
		return null
	}

	/**
	 * Its pictures alone, from the part drawn: null when it has none, or is of a scan.
	 * @param dx - where the page's own corner is on the canvas (so negative)
	 */
	async #picturesOf(canvas: HTMLCanvasElement, at: (rect: UserRect) => PixelBox, scale: number, [dx, dy]: [number, number], blanks: readonly PixelBox[]): Promise<HTMLCanvasElement | null> {
		const facts = await this.facts().catch((error: unknown): SourceFacts => {
			// (Recovered: without knowing where its pictures are, they blend with what's under them as its paper does.)
			console.error('[Oxidian] PDFs: the pictures in a moved part of a page could not be found', error)
			return { pictures: [], scanned: false }
		})
		const inside = facts.scanned ? [] : facts.pictures.map((rect) => shared(rect, this.source.rect)).filter((rect) => rect !== null)
		if (!inside.length) return null
		this.#mask ??= drawPictureMask(this.page, inside, 0, this.doc).catch((error: unknown) => {
			// (Recovered: they're drawn with their boxes whole.)
			console.error('[Oxidian] PDFs: the outline of the pictures in a moved part of a page could not be found', error)
			return null
		})
		const mask = await this.#mask
		const over = this.doc.createElement('canvas')
		over.width = canvas.width
		over.height = canvas.height
		const context = over.getContext('2d')
		if (!context) return null
		drawPicturesOver(context, canvas, inside.map(at), mask, scale, dx, dy)
		// (A cleared part of a picture is paper.)
		for (const { x, y, w, h } of blanks) context.clearRect(x, y, w, h)
		return over
	}

	/** Stops a drawing under way: nothing will show it. */
	cancel(): void {
		this.#draws++
		this.#running?.cancel()
		this.#running = null
	}
}

/** How a part is blended with what's under it: `normal` where its paper hides it. */
export type PieceBlend = 'normal' | 'darken' | 'lighten'

/**
 * How a part lies on what's under it: on a page, light paper lets it through (on a page shown dark, its paper is the
 * dark one, so what's lighter stays); beside the pages, and with paper of another colour, it's drawn whole.
 * @param on - the paper it lies on wholly; null beside the pages, or across a page's edge
 */
export const pieceBlend = (source: Pick<PieceSource, 'paper'>, on: 'light' | 'dark' | null): PieceBlend => (!on || !seeThrough(source.paper) ? 'normal' : on === 'dark' ? 'lighten' : 'darken')

/** The look of a page a part is drawn onto: its paper, and the filters for the part and its pictures (`none` as printed). */
export interface PageLook {
	on: 'light' | 'dark'
	filter: string
	pictures: string
}

/**
 * Draws the parts moved onto a page onto a canvas that page was drawn on (a thumbnail, a picture of a page), one after
 * another in the note's order. A part that can't be drawn is reported, and the rest are.
 * @param annotations - the companion's, placed: the page's pieces are found among them, and what's cleared in them
 * @param toCanvas - the page's user space to the canvas's pixels
 * @param pictureOf - what draws a part (`PageLayer.piecePicture`)
 */
export async function drawPiecesOnto(context: CanvasRenderingContext2D, pieces: readonly PieceAnnotation[], annotations: readonly Annotation[], toCanvas: Matrix, pictureOf: (source: PieceSource) => Promise<PiecePicture>, look: PageLook): Promise<void> {
	for (const piece of pieces) {
		const source = sourceOf(piece, annotations)
		const matrix = multiplyMatrix(toCanvas, pieceMatrix(piece))
		try {
			const [left, , , top] = source.rect
			const corner = { x: matrix.a * left + matrix.c * top + matrix.e, y: matrix.b * left + matrix.d * top + matrix.f }
			const pixels = await (await pictureOf(source)).draw(Math.hypot(matrix.a, matrix.b), pixelStart(corner, Math.atan2(matrix.b, matrix.a)))
			if (pixels) drawPieceOnto(context, source, pixels, matrix, piece.opacity ?? 1, look)
			releasePixels(pixels)
		} catch (error) {
			console.error(`[Oxidian] PDFs: a moved part of page ${source.page} could not be drawn onto page ${piece.page}`, error)
		}
	}
}

/**
 * Draws a part's pixels onto a canvas its page was drawn on.
 * @param matrix - the source page's user space to the canvas's pixels
 */
export function drawPieceOnto(context: CanvasRenderingContext2D, source: Pick<PieceSource, 'rect' | 'paper'>, pixels: PiecePixels, matrix: Matrix, opacity: number, look: PageLook): void {
	const [left, bottom, right, top] = source.rect
	const { a, b, c, d, e, f } = matrix
	const { canvas, pictures, scale, start } = pixels
	context.save()
	// (From the canvas's pixels, down from the source's top left, through its user space.)
	context.setTransform(a / scale, b / scale, -c / scale, -d / scale, a * left + c * top + e, b * left + d * top + f)
	context.beginPath()
	context.rect(0, 0, (right - left) * scale, (top - bottom) * scale)
	context.clip()
	context.globalAlpha = opacity
	const blend = pieceBlend(source, look.on)
	context.globalCompositeOperation = blend === 'normal' ? 'source-over' : blend
	context.filter = look.filter
	context.drawImage(canvas, -start.x, -start.y)
	context.globalCompositeOperation = 'source-over'
	context.filter = look.pictures
	if (pictures) context.drawImage(pictures, -start.x, -start.y)
	context.restore()
}
