import type { Annotation, PageGeometry, PageNumber } from '../core/types'
import { pageGeometry } from '../render/pdfjs'
import type { PdfDocument } from '../render/pdfjs-types'
import { arrange, type Arrangement } from '../view/canvas-elements'

/*
	The pages a PDF's texts are on, for reading its values where no view has the pages placed (`embeds.ts`,
	`pictures.ts`): only the sizes of pages with a text are read, and all lie in a column, the view's default.
*/

/** Where a page stands in for one that can't be read: a letter page. */
const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

/** The pages holding a text whose size isn't among `geometries`, and page 1, which stands in for those holding none. */
export function unreadPages(doc: PdfDocument, annotations: readonly Annotation[], geometries: ReadonlyMap<PageNumber, PageGeometry>): PageNumber[] {
	const pages = new Set([1, ...annotations.filter((a) => typeof (a as { text?: unknown }).text === 'string').map((a) => a.page)])
	return [...pages].filter((page) => page <= doc.numPages && !geometries.has(page))
}

/**
 * Reads pages' sizes and turns into `geometries`.
 * @param gone - whether nobody needs them any more: a page that can't be read then isn't told of
 */
export async function readPages(doc: PdfDocument, pages: readonly PageNumber[], geometries: Map<PageNumber, PageGeometry>, gone = () => false): Promise<void> {
	const read = async (page: PageNumber) => {
		try {
			geometries.set(page, pageGeometry(await doc.getPage(page)))
		} catch (error) {
			// (Recovered: its texts are read in the order they have on an upright page.)
			if (!gone()) console.error(`[Oxidian] PDFs: page ${page}'s size could not be read for the values on it`, error)
			geometries.set(page, letter)
		}
	}
	await Promise.all(pages.map(read))
}

/** The PDF's pages in a column, those of `unreadPages` once read. */
export function pagesInColumn(doc: PdfDocument, annotations: readonly Annotation[], geometries: ReadonlyMap<PageNumber, PageGeometry>): Arrangement {
	// (The other pages hold no text: page 1's size stands in for theirs.)
	const all = Array.from({ length: doc.numPages }, (_, i) => geometries.get(i + 1) ?? geometries.get(1)!)
	return arrange(all, 0, { mode: 'column' }, annotations)
}
