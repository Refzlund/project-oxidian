import type { DrawingElement } from '@oxidian/drawing/model'
import type { PieceHolders } from '../../drawings/piece-element'
import type { PieceSource } from '../core/pieces'
import type { PdfDocument } from '../render/pdfjs-types'
import { boxStart, pieceBlend, PiecePicture, releasePixels, type SourceFacts } from '../render/piece-picture'
import { PieceSheet } from '../render/piece-sheet'

/*
	A page's moved parts in an embed (`picture.ts`): drawn from the PDF over the embed's page, in the place and at the
	density of that page. As in the view (`view/piece-view.ts`), but nothing about them changes while they show: the
	embed's marks are made again when its note does.
*/

/** The look an embed's page is shown in. */
export interface EmbedPieceLook {
	paper: 'light' | 'dark'
	/** The page's filter, as CSS, and its pictures' (none where they keep their colours). */
	filter: string
	pictures: string
}

/** One moved part on an embed's page. */
export class EmbedPiece {
	#sheet: PieceSheet
	#picture: Promise<PiecePicture>
	#gone = false

	/**
	 * @param el - the part in the page's display space
	 * @param facts - of the page (1-based) its source is on
	 */
	constructor(
		private el: DrawingElement,
		private source: PieceSource,
		private holders: PieceHolders & { group: SVGElement },
		pdf: PdfDocument,
		facts: (page: Awaited<ReturnType<PdfDocument['getPage']>>) => Promise<SourceFacts>
	) {
		this.#sheet = new PieceSheet(holders, source)
		this.#sheet.setSource(source)
		this.#sheet.fit(el.w, el.h)
		this.#picture = pdf.getPage(source.page).then((page) => new PiecePicture(page, source, () => facts(page), holders.paper.ownerDocument))
		// (Reported where it's drawn.)
		this.#picture.catch(() => {})
	}

	/**
	 * Draws it on its page's pixels.
	 * @param pixelsPerPoint - device pixels per display point
	 * @param from - where the page's drawing begins (a region's corner), in display points
	 */
	draw(pixelsPerPoint: number, from: { x: number; y: number }): void {
		const wanted = (pixelsPerPoint * this.el.w) / (this.source.rect[2] - this.source.rect[0])
		this.#picture
			.then(async (picture) => {
				const pixels = this.#gone ? null : await picture.draw(wanted, boxStart(this.el, from, pixelsPerPoint))
				if (pixels && !this.#gone) this.#sheet.show(pixels)
				else releasePixels(pixels)
			})
			.catch((error: unknown) => {
				if (this.#gone) return
				console.error(`[Oxidian] PDFs: a moved part of page ${this.source.page} could not be drawn`, error)
				this.#sheet.failed()
			})
	}

	/** Gives its canvases back (its page left the view), until `draw`. */
	clear(): void {
		this.#sheet.clear()
	}

	look({ paper, filter, pictures }: EmbedPieceLook): void {
		const blend = pieceBlend(this.source, paper)
		this.holders.group.style.mixBlendMode = blend
		this.#sheet.look({ filter, pictures, blended: blend !== 'normal' })
	}

	destroy(): void {
		this.#gone = true
		this.#picture.then(
			(picture) => picture.cancel(),
			() => {}
		)
		this.#sheet.destroy()
	}
}
