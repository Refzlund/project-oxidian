import { formatCell, type CellPosition } from './address'
import { linkLabel, pdfPartFromPaste, pdfPartTarget } from '../drawings/pdf-element'
import { mountPdfPart } from '../pdf/embed/part'
import { unescapeQuoted } from '../pdf/core/markdown-escape'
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
	→ KEY: a quote's words are TEXT: they go in unescaped behind the sheet's `'`, which keeps any input text
	  (`engine/input.ts`). Escaping can't make them safe as anything else: `=CHAR(60)&"img …>"`, `\$x =…` and
	  `{{=…}}` hold no character an escaper touches, and calculated they BUILD a tag after every escape ran. As
	  text they are never calculated.
	→ KEY: and they are PLAIN text: the cell carries the PDF mark (`CellData.plain`), so they and every value
	  made from them are never drawn as Markdown and are written escaped as words (`Workbook.readsPlainText`).
	  The mark, not the `'`, says so: a person's own `'[[Note]]` stays a link in the values section. Copy,
	  paste, Paste values, fill, cross-sheet paste (its HTML says `"text":true`) and a note's table paste carry it.
	→ NOTE: copying a quote cell within the spreadsheet copies its words and mark, not its source: `copy.ts`
	  copies a cell's input, style and format only. Clearing a cell's contents drops its source with its words,
	  and so do other words typed or pasted over them (`edit.ts` `withInput`).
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

/** A quote's escaped words (*Copy quote*: `escapeQuoted`) as a cell's input: as the PDF has them, kept as text by `'`. */
function cellWords(escaped: string): string {
	return `'${unescapeQuoted(escaped)}`
}

/**
 * Reads pasted text that is one PDF embed (a region or page) or one quote callout with a source line.
 * A quote's lines are joined into one cell's text (paragraphs stay apart), its words as the PDF has them,
 * kept as text (`cellWords`).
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

/** The spreadsheet with a quote in one cell: its words as the input, marked as a PDF's, its source link kept beside them. */
export function withQuoteCell(spreadsheet: Spreadsheet, sheetId: string, at: CellPosition, quote: { text: string; source: string }): Spreadsheet {
	return updateCells(spreadsheet, sheetId, [at], (cell) => ({ ...(cell ?? { sheet: sheetId, cell: formatCell(at) }), input: quote.text, source: quote.source, plain: true }))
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
