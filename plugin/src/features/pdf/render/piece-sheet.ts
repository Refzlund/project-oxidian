import type { PieceHolders } from '../../drawings/piece-element'
import type { PieceSource } from '../core/pieces'
import type { UserRect } from '../core/types'
import { placeExactly } from './exact-box'
import { releasePixels, type PiecePixels } from './piece-picture'

/*
	──────────────────────────────
	   A moved part, on the page
	──────────────────────────────
	Puts a moved part's pixels (`piece-picture.ts`) into the two divs that fill its box: its paper and ink in the one
	blended with what's under it, its pictures, and what of it is marked for redaction, in the one over that. The
	editor's (`view/piece-view.ts`) and an embed's (`embed/pieces.ts`).

	→ KEY: everything is placed exactly (`exact-box.ts`), as on the pages: rounded to whole points, a part would sit up
	  to half a point beside its original. The pixels around the part (it begins within one, `PixelStart`) are clipped away.
	→ KEY: the page's look is a filter over the canvases, so a mode or theme changing draws nothing again.
	→ NOTE: light paper is white in the canvas. Where the part is drawn whole (beside the pages) its paper is put back
	  under it, as the sheet's background, which the canvas multiplies with (`styles.css`).
*/

/** The look a part is shown in. */
export interface PieceLook {
	/** The page's filter (`url(#…)` or `none`), for its paper and ink, and for its pictures. */
	filter: string
	pictures: string
	/** It's blended with what's under it; else it's drawn whole, on its own paper. */
	blended: boolean
}

export class PieceSheet {
	#paper: HTMLDivElement
	#over: HTMLDivElement
	#marks: HTMLDivElement
	#box = { w: 0, h: 0 }
	#pixels: PiecePixels | null = null
	/** The part of the page the pixels shown are of: another one, being drawn, isn't in place yet. */
	#shown: UserRect | null = null

	constructor(
		private holders: PieceHolders,
		private source: PieceSource
	) {
		this.#paper = holders.paper.createDiv({ cls: 'oxidian-pdf-piece-sheet' })
		this.#over = holders.over.createDiv({ cls: 'oxidian-pdf-piece-sheet' })
		this.#marks = holders.over.createDiv({ cls: 'oxidian-pdf-piece-marks' })
	}

	/** What the part shows (what's marked in it is hatched at once; its pixels come with `show`). */
	setSource(source: PieceSource): void {
		this.source = source
		this.#hatch()
	}

	/** Shows pixels in place of those before, which are given back. */
	show(pixels: PiecePixels): void {
		releasePixels(this.#pixels)
		this.#pixels = pixels
		this.#shown = this.source.rect
		this.#paper.append(pixels.canvas)
		if (pixels.pictures) this.#over.append(pixels.pictures)
		this.holders.paper.removeClass('is-failed')
		this.#place()
	}

	/** Its box, in the units its holders are laid out in. */
	fit(w: number, h: number): void {
		if (w === this.#box.w && h === this.#box.h) return
		this.#box = { w, h }
		this.#place()
		this.#hatch()
	}

	look({ filter, pictures, blended }: PieceLook): void {
		this.#paper.style.filter = filter
		this.#over.style.filter = pictures
		this.#paper.style.backgroundColor = blended ? '' : this.source.paper
	}

	/** It couldn't be drawn: its place is outlined. */
	failed(): void {
		this.holders.paper.addClass('is-failed')
	}

	/** Gives its canvases back, until the next `show`. */
	clear(): void {
		releasePixels(this.#pixels)
		this.#pixels = null
	}

	destroy(): void {
		this.clear()
		for (const el of [this.#paper, this.#over, this.#marks]) el.remove()
	}

	#place(): void {
		if (!this.#pixels || !this.#shown) return
		const { canvas, scale, start } = this.#pixels
		const [left, bottom, right, top] = this.#shown
		const [w, h] = [(right - left) * scale, (top - bottom) * scale]
		// (The box's units per pixel: the canvas is laid out in the box's.)
		const [across, down] = [this.#box.w / w, this.#box.h / h]
		const share = (pixels: number, of: number) => `${(pixels / of) * 100}%`
		const clipPath = `inset(${share(start.y, canvas.height)} ${share(canvas.width - start.x - w, canvas.width)} ${share(canvas.height - start.y - h, canvas.height)} ${share(start.x, canvas.width)})`
		for (const sheet of [this.#paper, this.#over]) {
			placeExactly(sheet, { x: -start.x * across, y: -start.y * down, w: canvas.width * across, h: canvas.height * down })
			sheet.style.clipPath = clipPath
		}
	}

	/** The parts of it marked for redaction, hatched as on the pages. */
	#hatch(): void {
		const { rect, redacted } = this.source
		const [left, bottom, right, top] = rect
		const [across, down] = [this.#box.w / (right - left), this.#box.h / (top - bottom)]
		this.#marks.replaceChildren(
			...redacted.map(([l, b, r, t]) => {
				const el = this.#marks.ownerDocument.createElement('div')
				el.className = 'oxidian-pdf-redaction'
				return placeExactly(el, { x: (l - left) * across, y: (top - t) * down, w: (r - l) * across, h: (t - b) * down })
			})
		)
	}
}
