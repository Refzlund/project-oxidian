import type { PageText, PageTexts } from '../render/page-text'
import { rangeInLayer, selectionPart, selectionText, type PdfSelectionPart, type PdfTextSelection } from './text-selection'

/**
 * The text a DOM range selects on the pages (the pages' layer, `render/page-layer.ts`): one part per page whose
 * text layer it touches, in page order.
 * @param pages - the pages' layer root (`.oxidian-pdf-pages`)
 * @param texts - the PDF's page texts (`PageTexts`; read and placed once, so this is cheap after the first time)
 * @returns null when it selects no text on any page
 */
export async function readSelection(range: Range, pages: Element, texts: PageTexts): Promise<PdfTextSelection | null> {
	const found: { part: PdfSelectionPart; text: PageText }[] = []
	for (const pageEl of pages.querySelectorAll('.oxidian-pdf-page[data-page]')) {
		const layer = pageEl.querySelector('.oxidian-pdf-text')
		if (!layer || !range.intersectsNode(layer)) continue
		const at = rangeInLayer(range, layer)
		const page = Number(pageEl.getAttribute('data-page'))
		if (!at || !Number.isInteger(page)) continue
		// (Placed on its glyphs: the marks made from it cover the characters drawn, `PageTexts.placed`.)
		const text = await texts.placed(page)
		const part = selectionPart(page, text, at.begin, at.end)
		if (part) found.push({ part, text })
	}
	found.sort((a, b) => a.part.page - b.part.page)
	if (!found.length) return null
	return { parts: found.map((f) => f.part), text: selectionText(found.map((f) => f.part), found.map((f) => f.text)) }
}
