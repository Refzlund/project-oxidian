import type { PdfDocument } from '../render/pdfjs-types'
import { pageLabelsOf } from './labels'
import { ownNotesOf, type OwnNote, type PdfAnnotationData } from './notes'

/*
	Reading the PDF's own labels and comments once it's open (`labels.ts`, `notes.ts`), in the background.
*/

/** Pages read between handing on what was found (a long PDF's comments arrive as they're read). */
const pagesPerBatch = 25

/** The PDF's page labels (`labels.ts`); null when it has none worth showing. */
export async function readPageLabels(doc: PdfDocument): Promise<string[] | null> {
	const read = (doc as PdfDocument & { getPageLabels?(): Promise<unknown> }).getPageLabels
	return read ? pageLabelsOf(await read.call(doc), doc.numPages) : null
}

/**
 * The PDF's own comments, page by page.
 * @param found - called with all found so far, after each batch of pages and at the end
 * @param current - false once the PDF is no longer shown: reading stops
 */
export async function readOwnNotes(doc: PdfDocument, found: (notes: OwnNote[]) => void, current: () => boolean): Promise<void> {
	const notes: OwnNote[] = []
	let handed = 0
	for (let page = 1; page <= doc.numPages && current(); page++) {
		const annotations = await (await doc.getPage(page)).getAnnotations({ intent: 'display' })
		notes.push(...ownNotesOf(page, annotations as unknown as PdfAnnotationData[]))
		const batchDone = page % pagesPerBatch === 0 && notes.length !== handed
		if (batchDone && current()) {
			found([...notes])
			handed = notes.length
		}
	}
	if (current()) found(notes)
}
