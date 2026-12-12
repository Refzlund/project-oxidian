/*
	──────────────────────────────
	      The crop screen's state
	──────────────────────────────
	The page shown, the box drawn on it (preview pixels), and what it means in user space; *Auto-crop*
	finds the content's bounds on the pages the crop applies to.
*/

import type { PageGeometry, PageNumber, UserRect } from '../core/types'
import { pageGeometry } from '../render/pdfjs'
import type { PdfDocument } from '../render/pdfjs-types'
import { contentBounds, cropIsUsable, pixelBoxToUser, unionRect, userToPixelBox, type PixelBox } from './crop-math'
import { pagesOf } from './forms.svelte'
import { renderPage } from './pdfjs-pages'

/** Which pages a crop applies to. */
export type CropScope = 'this' | 'all' | 'odd' | 'even'

/** The most pages *Auto-crop* reads for a box over many pages: enough to see a book's layout, quick enough to wait for. */
const autoCropSample = 40

export class CropState {
	/** The page shown and drawn on. */
	page = $state(1)
	scope = $state<CropScope>('this')
	/** The box drawn, in the preview's CSS pixels; null before one is drawn. */
	box = $state<PixelBox | null>(null)
	/** The preview's CSS pixels per point, and the shown page's geometry, once it is drawn. */
	scale = $state(0)
	geometry = $state<PageGeometry | null>(null)
	/** Pages whose box from before a crop is kept (for *Remove crop*). */
	cropped = $state<PageNumber[]>([])

	constructor(
		private readonly docOf: () => PdfDocument | null,
		private readonly count: () => number
	) {}

	/** The box in user space, when one is drawn and big enough to keep. */
	get rect(): UserRect | null {
		if (!this.box || !this.geometry || !this.scale) return null
		const rect = pixelBoxToUser(this.geometry, this.box, this.scale)
		return cropIsUsable(rect) ? rect : null
	}

	/** The pages the crop applies to. */
	get pages(): PageNumber[] {
		return this.scope === 'this' ? [this.page] : pagesOf(this.scope, this.count())
	}

	/** Takes the shown page's geometry when it has been drawn. */
	async shown(scale: number): Promise<void> {
		const doc = this.docOf()
		if (!doc) return
		this.geometry = pageGeometry(await doc.getPage(this.page))
		this.scale = scale
	}

	/** Shows another page; the box stays where it is drawn, as a crop for several pages would. */
	goTo(page: PageNumber): void {
		this.page = Math.min(this.count(), Math.max(1, page))
		this.scale = 0
	}

	/**
	 * Sets the box to the content's bounds on the pages the crop applies to (a sample of them for
	 * many pages), so one box fits them all.
	 *
	 * @returns whether any content was found
	 */
	async autoCrop(): Promise<boolean> {
		const doc = this.docOf()
		if (!doc) return false
		const pages = this.pages
		const sample = pages.length <= autoCropSample ? pages : pages.filter((_, i) => i % Math.ceil(pages.length / autoCropSample) === 0)
		const rects: UserRect[] = []
		for (const page of sample) {
			// 72 dpi is plenty to find margins, and quick.
			const { canvas } = await renderPage(doc, page, { scale: 1, turn: 0 })
			const context = canvas.getContext('2d')
			if (!context) continue
			const bounds = contentBounds(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)
			if (bounds) rects.push(pixelBoxToUser(pageGeometry(await doc.getPage(page)), bounds, 1))
		}
		const union = unionRect(rects)
		if (!union || !this.geometry || !this.scale) return false
		this.box = userToPixelBox(this.geometry, union, this.scale)
		return true
	}
}
