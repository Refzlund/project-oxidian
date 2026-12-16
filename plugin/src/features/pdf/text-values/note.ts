import { drawingBlock, type ParsedDrawing } from '@oxidian/drawing/format'
import { textsOf } from '@oxidian/drawing/model'
import { companionTextEnd, companionTextStart } from '../core/companion'

/*
	──────────────────────────────
	   The note a PDF's texts read
	──────────────────────────────
	Text boxes on a PDF hold `{{variables}}` and `... =` answers as a drawing's do (design → Pen, highlighter,
	shapes and text). Variables works values out for a NOTE, so a PDF's text boxes are read as a drawing block
	at the end of the PDF's companion note (`Paper.pdf.annotations.md`): its properties are the `{{prop}}` they
	read, values assigned in its own text come before them, and `{{Other:x}}` reads other notes as anywhere.
	`extension.ts` hands this to the drawings' own `valuesFor`.

	→ KEY: the companion note's generated text section is left out: it repeats the text boxes for search, and
	  read as the note's own text it would assign their `**$x = 3**` twice.
	→ NOTE: a PDF without a companion note yet reads an empty note: `{{Other:x}}` still works; its own
	  `{{prop}}` says the note doesn't exist yet, as in a new note.
*/

/** The companion note's generated text section, from its start marker to its end marker. */
const textSection = new RegExp(`${escapeRegExp(companionTextStart)}[\\s\\S]*?${escapeRegExp(companionTextEnd)}`, 'g')

/** A string matched literally inside a regular expression. */
function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The note Variables reads for a PDF's text boxes, and where their drawing block starts in it. */
export interface TextBoxesNote {
	text: string
	/** The block's start: what `valuesFor` looks the drawing up by (a note could hold drawings of its own). */
	blockFrom: number
}

/**
 * The note a PDF's text boxes are worked out in: its companion note's text, without the generated text
 * section, then a drawing block holding the text boxes.
 * @param companionText - the companion note's text; null when the PDF has none yet
 * @param drawing - the editor's drawing of the PDF (texts in world positions: their reading order is the pages')
 * @returns null when no text box could show a value or an answer (no `{{` and no `=` in any): nothing to work out
 */
export function textBoxesNote(companionText: string | null, drawing: ParsedDrawing): TextBoxesNote | null {
	const texts = textsOf(drawing)
	if (!texts.some((el) => /\{\{|=/.test(el.text as string))) return null
	const note = (companionText ?? '').replace(textSection, '').trimEnd()
	const head = note ? `${note}\n\n` : ''
	return { text: `${head}${drawingBlock({ version: drawing.version, elements: texts })}\n`, blockFrom: head.length }
}
