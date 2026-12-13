import { formatCell, type CellPosition } from './address'
import { linkLabel, pdfPartFromPaste, pdfPartTarget } from '../drawings/pdf-element'
import { mountPdfPart } from '../pdf/embed/part'
import { unescapeQuoted } from '../pdf/view/quote-text'
import { holdsMaths } from './display'
import { hasMarkdown } from './markdown-text'
import { updateCells } from './edit'
import { pdfPartDefinition, type CellData, type SheetChartData, type Spreadsheet } from './model'
import { addChart, newChartId } from './sheet-charts'

/*
	──────────────────────────────
	   PDF parts in spreadsheets
	──────────────────────────────
	Two spreadsheet features for PDFs (design → PDF parts in spreadsheets):
	- a floating PDF part: a region or page of a PDF over the grid, a second floating kind beside charts. It
	  is held in `Spreadsheet.charts` (with a `{ type: 'pdf', link }` definition), so it is placed, moved,
	  resized, merged, undone and moved by inserted rows exactly as a chart is; it is written as its own line
	  kind, `{"pdfPart": id, "on": sheet, "anchor", "link"}` (`format.ts`), which older versions keep whole.
	- a quote cell: a cell whose input is a quote's words and whose `source` field is the link to the passage
	  (`[[Paper.pdf#…|Halliday, p. 3]]`), drawn small in the cell's corner; hovering shows the source, a click
	  opens it.
	Pasting a PDF embed or a quote callout into a sheet makes them.

	→ NOTE: a PDF part has no name, so `![[Budget#…]]` never names one (only charts can be embedded by name).
	→ NOTE: a quote's words come escaped (*Copy quote*: `escapeQuoted`, so a PDF's `![](…)` can't load in a
	  note). A cell draws its text as Markdown only when it looks like Markdown (`hasMarkdown`), so words that
	  wouldn't go in as the PDF has them, without backslashes (`cellWords`); words that would stay escaped,
	  whose backslashes the cell's Markdown reads away where it draws them as Markdown.
	→ GOTCHA: an escaped `<` goes in as `&lt;`, never `\<`. The sheet note's values section writes each cell
	  through `escapeTableCell`, which doubles a backslash before `<` (so `\<` reads as a backslash and then raw
	  HTML: a PDF's `<img src=…>` would load there); `&lt;` reads as `<` in the cell and in the section alike.
	→ NOTE: copying a quote cell within the spreadsheet copies its words, not its source: `copy.ts` copies a
	  cell's input, style and format only. Clearing a cell's contents drops its source with its words, and so
	  do other words typed or pasted over them (`edit.ts` `withInput`).
*/

/** A quote cell's source, as its corner draws it. */
export interface QuoteSource {
	/** The link's path and subpath, as a link's `data-href` holds it (`Paper.pdf#page=3&id=q7`). */
	href: string
	/** The link's alias, or the file and page. */
	label: string
}

/** A quote cell's source, when the cell is one (it has words and a `source` link to a PDF). */
export function quoteSourceOf(cell: Pick<CellData, 'input'> & { source?: unknown } | undefined): QuoteSource | null {
	if (!cell?.input || typeof cell.source !== 'string') return null
	const href = pdfPartTarget(cell.source)
	return href ? { href, label: linkLabel(cell.source) } : null
}

/** What pasting text into a sheet makes of PDF things, or null for anything else (pasted as cells). */
export type SheetPdfPaste = { kind: 'part'; link: string; width: number; height: number } | { kind: 'quote'; text: string; source: string }

/**
 * A quote's escaped words as a cell's input: as the PDF has them when the cell will draw them as written (no
 * Markdown or maths in them), so no `\` shows and a search finds them; else as escaped, so an image or link in
 * them can't act (where the cell draws them as Markdown, it reads the backslashes away).
 */
function cellWords(escaped: string): string {
	const words = unescapeQuoted(escaped)
	if (!hasMarkdown(words) && !holdsMaths(words) && !tagOpener.test(words)) return words
	// (An odd run of backslashes before a `<` is `escapeQuoted`'s escape; an even run is the PDF's own.)
	return escaped.replace(/(?<!\\)((?:\\\\)*)\\</g, '$1&lt;')
}

/** A `<` that starts raw HTML in Markdown (a tag, a closing tag, a comment, an instruction). */
const tagOpener = /<[A-Za-z/!?]/

/**
 * Reads pasted text that is one PDF embed (a region or page) or one quote callout with a source line.
 * A quote's lines are joined into one cell's text (paragraphs stay apart), its words unescaped where the cell
 * shows them as written (`cellWords`).
 */
export function sheetPdfPaste(text: string): SheetPdfPaste | null {
	const part = pdfPartFromPaste(text)
	if (!part) return null
	if (part.type === 'quote') return { kind: 'quote', text: cellWords(part.text.replace(/(?<!\n)\n(?!\n)/g, ' ')), source: part.link }
	return { kind: 'part', link: part.link, width: part.w, height: part.h }
}

/**
 * The spreadsheet with a PDF part floating at a cell's corner.
 * @param random - for the new id (tests pass a fixed one)
 */
export function withPdfPart(spreadsheet: Spreadsheet, sheetId: string, at: CellPosition, part: { link: string; width: number; height: number }, random?: () => number): Spreadsheet {
	const chart: SheetChartData = {
		chart: newChartId(spreadsheet, random),
		sheet: sheetId,
		anchor: { cell: formatCell(at), dx: 0, dy: 0, width: Math.round(part.width), height: Math.round(part.height) },
		definition: pdfPartDefinition(part.link)
	}
	return addChart(spreadsheet, chart)
}

/** The spreadsheet with a quote in one cell: its words as the input, its source link kept beside them. */
export function withQuoteCell(spreadsheet: Spreadsheet, sheetId: string, at: CellPosition, quote: { text: string; source: string }): Spreadsheet {
	return updateCells(spreadsheet, sheetId, [at], (cell) => ({ ...(cell ?? { sheet: sheetId, cell: formatCell(at) }), input: quote.text, source: quote.source }))
}

/**
 * A Svelte attachment drawing a floating part's PDF into its frame, sharp at the device's pixel ratio, and
 * again when the frame is resized.
 * @param sourcePath - the spreadsheet's note, for resolving the link
 */
export function pdfPartPicture(link: string, sourcePath: string): (el: HTMLElement) => () => void {
	return (el) => {
		const part = mountPdfPart(el, link, sourcePath, { label: linkLabel(link) })
		const ratio = () => el.ownerDocument.defaultView?.devicePixelRatio ?? 1
		let timer: number | null = null
		const resized = new ResizeObserver(() => {
			if (timer !== null) window.clearTimeout(timer)
			timer = window.setTimeout(() => {
				timer = null
				part.update(ratio())
			}, 150)
		})
		resized.observe(el)
		part.update(ratio())
		return () => {
			if (timer !== null) window.clearTimeout(timer)
			resized.disconnect()
			part.destroy()
		}
	}
}
