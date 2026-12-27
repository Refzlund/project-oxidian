import { drawingBlock, orderedTexts, type ParsedDrawing } from '@oxidian/drawing/format'
import { textsOf } from '@oxidian/drawing/model'
import { companionTextEnd, companionTextStart, findFencedBlocks } from '../core/companion'
import type { Annotation } from '../core/types'
import { inkOnCanvas, type Arrangement } from '../view/canvas-elements'

/*
	──────────────────────────────
	   The note a PDF's texts read
	──────────────────────────────
	Text boxes on a PDF hold `{{variables}}` and `... =` answers as a drawing's do (design → Pen, highlighter,
	shapes and text). Variables works values out for a NOTE, so a PDF's text boxes are read as a drawing block
	at the end of the PDF's companion note (`Paper.pdf.annotations.md`): its properties are the `{{prop}}` they
	read, values assigned in its own text come before them, and `{{Other:x}}` reads other notes as anywhere.
	`follow.ts` hands this to the drawings' own `valuesFor`.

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
	if (!mayShowValues(texts)) return null
	const note = (companionText ?? '').replace(textSection, '').trimEnd()
	const head = note ? `${note}\n\n` : ''
	return { text: `${head}${drawingBlock({ version: drawing.version, elements: texts })}\n`, blockFrom: head.length }
}

/** Whether a text could show a value or an answer: a `{{` or an `=` in it. */
export const mayShowValue = (text: unknown): text is string => typeof text === 'string' && /\{\{|=/.test(text)

/** Whether some text could show a value or an answer. */
const mayShowValues = (texts: readonly { text?: unknown }[]) => texts.some((el) => mayShowValue(el.text))

/** A PDF's text boxes and shape labels among its annotations, at the pages' places. */
export function textsOnCanvas(annotations: readonly Annotation[], arrangement: Arrangement): ParsedDrawing {
	// (Only what holds text: a stroke's points aren't worth placing on every change.)
	const texts = annotations.filter((a) => typeof (a as { text?: unknown }).text === 'string')
	return { version: 1, elements: inkOnCanvas(texts, arrangement).elements }
}

/**
 * What Variables reads in `textBoxesNote`'s note, and nothing else: the companion's own text (its properties and
 * words), then each box's id and text in reading order. Equal keys give equal values, so a change that leaves
 * it the same needs nothing worked out again.
 *
 * → KEY: a box's size, place and look are left out. Text boxes size themselves to their text, so every edit
 *   also writes a new `w`/`h`, and each write would otherwise work out every value and draw every box again.
 *   A move that changes the reading order still changes the key.
 * → NOTE: the companion's own `oxidian-pdf` block is left out with its text section: it holds the same
 *   boxes' places, and Variables reads it as code, never as values.
 * @returns null exactly when `textBoxesNote` is
 */
export function textBoxesKey(companionText: string | null, drawing: ParsedDrawing): string | null {
	const texts = orderedTexts(drawing)
	if (!mayShowValues(texts)) return null
	let own = (companionText ?? '').replace(textSection, '')
	for (const block of findFencedBlocks(own).reverse()) own = own.slice(0, block.from) + own.slice(block.to)
	return JSON.stringify([own, texts.map((el) => [el.id, el.text])])
}
