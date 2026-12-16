/*
	──────────────────────────────
	      The crop screen's state
	──────────────────────────────
	The page shown, the box drawn on it (preview pixels), and what it means in user space; *Auto-crop*
	finds the content's bounds on the pages the crop applies to, and the pages where the box hides text are
	found for the dialog's warning (`selection=` links to hidden text point elsewhere after the crop).
*/

import type { PageGeometry, PageNumber, UserRect } from '../core/types'
import { pageGeometry } from '../render/pdfjs'
import { isTextItem, type PdfDocument, type TextItem } from '../render/pdfjs-types'
import { contentBounds, cropIsUsable, pixelBoxToUser, unionRect, userToPixelBox, type PixelBox } from './crop-math'
import { pagesOf } from './forms.svelte'
import { renderPage } from './pdfjs-pages'
import { pagesHidingText } from './text-runs'

/** Which pages a crop applies to. */
export type CropScope = 'this' | 'all' | 'odd' | 'even'

/** The most pages *Auto-crop* reads for a box over many pages: enough to see a book's layout, quick enough to wait for. */
const autoCropSample = 40

/** The pages read for a box over many: all of up to `autoCropSample`, else that many spread evenly. */
const sampleOf = (pages: readonly PageNumber[]) => (pages.length <= autoCropSample ? [...pages] : pages.filter((_, i) => i % Math.ceil(pages.length / autoCropSample) === 0))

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
	/** Pages the crop applies to (a sample of many) where the box hides text; found by `findHiddenText`. */
	hiding = $state<PageNumber[]>([])
	/** Each page's text runs, read once while the dialog is open. */
	#texts = new Map<PageNumber, Promise<TextItem[]>>()
	/** Counts the searches for hidden text, so one overtaken by a newer box keeps its result to itself. */
	#searches = 0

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
		const rects: UserRect[] = []
		for (const page of sampleOf(this.pages)) {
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

	/** Finds the pages where the box drawn hides text (a sample of them for many pages), into `hiding`. */
	async findHiddenText(): Promise<void> {
		const search = ++this.#searches
		const doc = this.docOf()
		const rect = this.rect
		const hiding = doc && rect ? await pagesHidingText(sampleOf(this.pages), rect, (page) => this.#textOf(doc, page)) : []
		if (search === this.#searches) this.hiding = hiding
	}

	/** A page's text runs, read once. */
	#textOf(doc: PdfDocument, page: PageNumber): Promise<TextItem[]> {
		let text = this.#texts.get(page)
		if (!text) {
			text = doc.getPage(page).then(async (pdfPage) => (await pdfPage.getTextContent()).items.filter(isTextItem))
			this.#texts.set(page, text)
			// A page that failed is read again next time.
			text.catch(() => this.#texts.delete(page))
		}
		return text
	}
}

/** The most pages the warning names; past them it says "and more". */
const namedPages = 5

/**
 * The Crop dialog's warning when the box hides text: links marking that text (`selection=`) point elsewhere
 * once the crop is applied, while links to text after it follow.
 *
 * @param pages - where the box hides text (`CropState.hiding`)
 * @returns the note, or none
 */
export function hiddenTextNote(pages: readonly PageNumber[]): string[] {
	if (!pages.length) return []
	const named = pages.slice(0, namedPages)
	const list = pages.length > namedPages ? `${named.join(', ')} and more` : named.length === 1 ? `${named[0]}` : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`
	return [`The box hides text on ${pages.length === 1 ? 'page' : 'pages'} ${list}. Applied here, links that mark that text will point elsewhere; links to the rest of the page follow it.`]
}
