import type OxidianPlugin from '../../../main'
import { onValuesArrived } from '../../../shared/values-arrived'
import { valuesFor } from '../../drawings/text'
import type { VariablesService } from '../../variables/service'
import { companionPathFor } from '../core/companion'
import type { Annotation, PageGeometry, PageNumber } from '../core/types'
import type { PdfDocument } from '../render/pdfjs-types'
import type { ShownText } from '../save/save-context'
import { workedOutOnce } from './follow'
import { mayShowValue, textBoxesNote, textsOnCanvas } from './note'
import { pagesInColumn, readPages, unreadPages } from './pages'
import { shownWith, valuesThere, type TextElement } from './shown'

/**
 * What the text boxes and shape labels of a PDF say in pictures of its pages, as a copy or a print writes them
 * (`shown.ts`): worked out once, from its companion note, with no view showing the PDF.
 * @param annotations - all of the PDF's: a text on one page reads what is given on another
 * @param waitFor - the pages whose texts' values are waited for when they aren't ready, a few seconds at most, with what
 *   they read from other pages; none for what is there now
 * @returns each element's text and what to say of it
 */
export async function pictureTexts(plugin: OxidianPlugin, service: VariablesService, doc: PdfDocument, pdfPath: string, annotations: readonly Annotation[], waitFor: readonly PageNumber[]): Promise<(element: TextElement) => ShownText> {
	const { app } = plugin
	const path = companionPathFor(pdfPath)
	if (!annotations.some((a) => mayShowValue((a as { text?: unknown }).text))) return shownWith(plugin, service, path, null)

	const geometries = new Map<PageNumber, PageGeometry>()
	await readPages(doc, unreadPages(doc, annotations, geometries), geometries)
	const drawing = textsOnCanvas(annotations, pagesInColumn(doc, annotations, geometries))
	const companion = app.vault.getFileByPath(path)
	const note = textBoxesNote(companion ? await app.vault.cachedRead(companion) : null, drawing)

	const work = () => {
		const values = note && valuesFor(plugin, service, note.text, path, note.blockFrom)
		return values && workedOutOnce(values)
	}
	let values = work()
	if (note && waitFor.length) {
		// (A value given on another page that isn't ready leaves those that read it here not ready either.)
		const waited = new Set(annotations.filter(({ page }) => waitFor.includes(page)).map(({ id }) => id))
		const texts = drawing.elements.filter(({ id }) => waited.has(id))
		// (What is worked out from a value that arrived is worked out again, at the next look.)
		let arrived = false
		const listening = onValuesArrived(app, () => (arrived = true))
		try {
			await valuesThere(plugin, () => {
				if (arrived) values = work()
				arrived = false
				return { texts, values }
			})
		} finally {
			app.workspace.offref(listening)
		}
	}
	return shownWith(plugin, service, path, values)
}
