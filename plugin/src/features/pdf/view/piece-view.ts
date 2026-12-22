import type { DrawingElement, PieceElement } from '../../drawings/model'
import type { PieceDrawing, PieceHolders } from '../../drawings/piece-element'
import { sourceOf, type PieceAnnotation, type PieceSource } from '../core/pieces'
import type { Annotation } from '../core/types'
import { boxStart, releasePixels, type PieceBlend, type PiecePicture, type PixelStart } from '../render/piece-picture'
import { PieceSheet } from '../render/piece-sheet'
import type { PdfViewContext } from './extensions'
import type { OpenedPdf } from './opened-pdf.svelte'
import { watch } from './watch.svelte'

/*
	──────────────────────────────
	   A moved part, in the editor
	──────────────────────────────
	Draws one `piece` into the divs the editor gives it (`HostPieces.draw`), from the PDF, at the size it's shown at, and
	again when that, its source, or what's cleared in it changes (`render/piece-picture.ts`, `render/piece-sheet.ts`).

	→ NOTE: a part far from the view gives its canvases back, as the pages do.
*/

/** How much another size may differ from the one drawn (a share of it), or another place within a pixel, before it's drawn again. */
const alike = { size: 0.001, start: 0.05 }

/** How far outside the window a part still counts as near it. */
const nearby = '50%'

/** What a part's pixels depend on but its size: the same text, the same pixels. */
const pixelsKey = ({ page, rect, paper, blanks }: PieceSource) => JSON.stringify([page, rect, paper, blanks])

/** A piece as the note has it, or (one not in it yet) as the editor does, on no page. */
const storedPiece = (el: PieceElement, annotations: readonly Annotation[]): PieceAnnotation =>
	(annotations.find((a) => a.id === el.id && a.type === 'piece') as PieceAnnotation | undefined) ?? ({ ...(el as DrawingElement), page: 0, map: 0 } as PieceAnnotation)

export class PieceView implements PieceDrawing {
	#sheet: PieceSheet | null = null
	/** Device pixels per world unit; 0 until the editor says. */
	#scale = 0
	#pdf: OpenedPdf | null = null
	#source: PieceSource | null = null
	#key = ''
	/** What draws it now; another one once its source changed. */
	#picture: Promise<PiecePicture> | null = null
	/** How the drawing shown, or the one being made, was asked for: pixels per point of the source, and its place on them. */
	#asked: { size: number; start: PixelStart } | null = null
	#near = true
	/** The page whose marks show over it, and what stops them (`PageLayer.marksOver`). */
	#marksOf: { page: number; stop: () => void } | null = null
	#stops: (() => void)[] = []

	constructor(
		private ctx: PdfViewContext,
		private holders: PieceHolders,
		private el: PieceElement,
		private blend: (el: PieceElement) => PieceBlend,
		/** Follows `$state` (`watch`; a stand-in in tests, where runes aren't compiled). */
		follow: typeof watch = watch
	) {
		this.#stops.push(
			follow(
				() => ({ pdf: ctx.pdf, annotations: ctx.pdf?.store.companion.annotations ?? [] }),
				({ pdf, annotations }) => this.#follow(pdf, annotations)
			),
			// (The pages' look, and which paper the part lies on, change with their places.)
			follow(
				() => ctx.pagesPlaced,
				() => this.#look()
			)
		)
		this.#watchNearness()
	}

	update(el: PieceElement, scale: number): void {
		this.fit(el)
		this.#scale = scale
		this.#draw()
	}

	fit(el: PieceElement): void {
		this.el = el
		this.holders.over.style.setProperty('--oxidian-pdf-zoom', String(this.ctx.session.camera.zoom))
		this.#sheet?.fit(el.w, el.h)
		this.#look()
	}

	destroy(): void {
		for (const stop of this.#stops.splice(0)) stop()
		this.#stopMarks()
		this.#stopDrawing()
		this.#sheet?.destroy()
		this.#sheet = null
	}

	/** Its source changed (another PDF, a page moved), or what's cleared or marked in it. */
	#follow(pdf: OpenedPdf | null, annotations: readonly Annotation[]): void {
		// (Between two PDFs, or as the view closes: what's drawn stays until it's taken away.)
		if (!pdf) return
		const source = sourceOf(storedPiece(this.el, annotations), annotations)
		const key = pixelsKey(source)
		const same = pdf === this.#pdf && key === this.#key
		if (pdf !== this.#pdf) this.#stopMarks()
		this.#pdf = pdf
		this.#source = source
		this.#key = key
		this.#sheet ??= new PieceSheet(this.holders, source)
		this.#sheet.setSource(source)
		this.fit(this.el)
		if (same) return
		this.#stopDrawing()
		this.#draw()
	}

	/** Draws it at the size it's shown at, unless it is (or is being) already. */
	#draw(): void {
		const pdf = this.#pdf
		const source = this.#source
		if (!pdf || !source || !this.#scale || !this.#near) return
		const size = (this.#scale * this.el.w) / (source.rect[2] - source.rect[0])
		const start = this.#start(pdf)
		const asked = this.#asked
		if (asked && start.turned === asked.start.turned && Math.abs(size - asked.size) / size < alike.size && [start.x - asked.start.x, start.y - asked.start.y].every((off) => Math.min(Math.abs(off), 1 - Math.abs(off)) < alike.start)) return
		this.#asked = { size, start }
		const making = (this.#picture ??= pdf.layer.piecePicture(source, this.holders.paper.ownerDocument))
		making
			.then(async (picture) => {
				const pixels = this.#picture === making ? await picture.draw(size, start) : null
				if (pixels && this.#picture === making) this.#sheet?.show(pixels)
				else releasePixels(pixels)
			})
			.catch((error: unknown) => {
				if (this.#picture !== making) return
				console.error(`[Oxidian] PDFs: a moved part of page ${source.page} could not be drawn`, error)
				this.#sheet?.failed()
			})
	}

	/** Where it begins within a pixel of the page it lies on, whose own drawing begins at the page's corner. */
	#start(pdf: OpenedPdf): PixelStart {
		const { x, y, w, h } = this.el
		const on = this.ctx.pageAt({ x: x + w / 2, y: y + h / 2 })
		return boxStart(this.el, pdf.arrangement.slots[(on?.page ?? 0) - 1]?.page ?? { x: 0, y: 0 }, this.#scale)
	}

	#look(): void {
		if (!this.#pdf) return
		const blended = this.blend(this.el) !== 'normal'
		this.#sheet?.look({ ...this.#pdf.layer.look, blended })
		this.#showMarks(blended ? 0 : storedPiece(this.el, this.#pdf.store.companion.annotations).page)
	}

	/** Shows a page's marks over the part, where it hides them; page 0 for none. */
	#showMarks(page: number): void {
		const slot = this.#pdf?.arrangement.slots[page - 1]?.page
		const { x, y, angle } = this.el
		const place = this.#sheet?.marksWindow(slot ? { x: slot.x - x, y: slot.y - y, w: slot.w, h: slot.h, angle: angle ?? 0 } : null)
		if (this.#marksOf?.page === (place ? page : undefined)) return
		this.#stopMarks()
		if (place && this.#pdf) this.#marksOf = { page, stop: this.#pdf.layer.marksOver(page, place) }
	}

	#stopMarks(): void {
		this.#marksOf?.stop()
		this.#marksOf = null
	}

	/** Draws only near the window: a part far from it gives its canvases back. */
	#watchNearness(): void {
		const view = this.holders.paper.ownerDocument.defaultView as (Window & { IntersectionObserver?: typeof IntersectionObserver }) | null
		if (!view?.IntersectionObserver) return
		const observer = new view.IntersectionObserver(
			(entries) => {
				const near = entries.at(-1)?.isIntersecting ?? true
				if (near === this.#near) return
				this.#near = near
				if (near) return this.#draw()
				this.#stopDrawing()
				this.#sheet?.clear()
			},
			{ rootMargin: nearby }
		)
		observer.observe(this.holders.paper)
		this.#stops.push(() => observer.disconnect())
	}

	/** Lets go of what's being drawn; what's shown stays until another takes its place. */
	#stopDrawing(): void {
		const picture = this.#picture
		this.#picture = null
		this.#asked = null
		// (One that couldn't be made was reported where it was asked for.)
		picture?.then(
			(made) => made.cancel(),
			() => {}
		)
	}
}
