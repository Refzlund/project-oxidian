import { describe, expect, test } from 'bun:test'
import { doc } from '../../../testing/obsidian-dom'
import { findQuote, type QuoteMatch } from '../core/anchor'
import { emptyCompanion } from '../core/companion'
import { preparePages } from '../core/normalize'
import type { Companion, HighlightAnnotation } from '../core/types'
import { matchRects, pageText, PageTexts, placeRuns, selectionOf, type CoverStretch, type PageEdges, type PageText } from '../render/page-text'
import type { TextItem } from '../render/pdfjs-types'
import { corpusFile } from '../testing/corpus'
import { placeAgain } from '../store/refind'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import { redactionsFromSelection } from './area-marks'
import { highlightSelection } from './highlights'
import { lineQuads, quoteAt, rangeInLayer, selectionPart, selectionText, withCover, type PdfTextSelection } from './text-selection'

/** A horizontal run at (x, y), 12 pt type, 6 pt per character. */
const run = (str: string, x: number, y: number, hasEOL = false): TextItem => ({ str, dir: 'ltr', transform: [12, 0, 0, 12, x, y], width: str.length * 6, height: 12, fontName: 'f', hasEOL })

/** Where the characters of such runs sit. */
const edgesOf = (text: PageText): PageEdges => text.runs.map(({ item }) => Array.from({ length: item.str.length + 1 }, (_, i) => i * 6))

/** A text layer as PDF.js builds it, with spans numbered as Obsidian's (an empty run has a number, no span). */
function layer(spans: [number, string][]): HTMLElement {
	const el = doc.createElement('div')
	for (const [idx, str] of spans) {
		const span = doc.createElement('span')
		span.setAttribute('data-idx', String(idx))
		span.textContent = str
		el.appendChild(span)
		el.appendChild(doc.createElement('br'))
	}
	doc.body.appendChild(el)
	return el
}

test('a DOM selection is numbered as Obsidian numbers it: runs, empty ones counted, offsets in their own run', () => {
	// Runs: 0 "Chapter 1", 1 "" (no span), 2 "The importance of being earnest".
	const el = layer([
		[0, 'Chapter 1'],
		[2, 'The importance of being earnest']
	])
	const [chapter, sentence] = [...el.querySelectorAll('span')]
	const range = doc.createRange()
	range.setStart(chapter.firstChild!, 8)
	range.setEnd(sentence.firstChild!, 14)
	expect(rangeInLayer(range, el)).toEqual({ begin: { run: 0, offset: 8 }, end: { run: 2, offset: 14 } })

	// Boundaries on elements (a triple-click selects whole spans): a span's start and end.
	range.setStart(el, 0)
	range.setEnd(el, el.childNodes.length)
	expect(rangeInLayer(range, el)).toEqual({ begin: { run: 0, offset: 0 }, end: { run: 2, offset: 31 } })

	// A range elsewhere touches no text here.
	const other = doc.createElement('p')
	other.textContent = 'elsewhere'
	doc.body.appendChild(other)
	range.selectNodeContents(other)
	expect(rangeInLayer(range, el)).toBeNull()
})

test('a run laid out on its glyphs (a span per character) is numbered the same, wherever a boundary lands', () => {
	const el = layer([[0, 'Hello world']])
	const span = el.querySelector('span')!
	// As \`render/text-fit.ts\` lays it out: the run's text, one element per character.
	span.replaceChildren(
		...[...'Hello world'].map((ch) => {
			const letter = doc.createElement('span')
			letter.className = 'oxidian-pdf-char'
			letter.textContent = ch
			return letter
		})
	)
	const letters = [...span.querySelectorAll('.oxidian-pdf-char')]
	const range = doc.createRange()
	// In a letter's text, on a letter element, and on the run's span between letters.
	range.setStart(letters[6].firstChild!, 0)
	range.setEnd(letters[8], 1)
	expect(rangeInLayer(range, el)).toEqual({ begin: { run: 0, offset: 6 }, end: { run: 0, offset: 9 } })
	range.setStart(span, 2)
	range.setEnd(letters[10].firstChild!, 1)
	expect(rangeInLayer(range, el)).toEqual({ begin: { run: 0, offset: 2 }, end: { run: 0, offset: 11 } })
	range.setStart(letters[4], 0)
	range.setEnd(span, 5)
	expect(rangeInLayer(range, el)).toEqual({ begin: { run: 0, offset: 4 }, end: { run: 0, offset: 5 } })
})

test("a selection's part: its words, Obsidian's numbers, one rectangle per line, and a quote that finds it again", () => {
	const read = pageText({
		items: [run('Energy is conserved in', 72, 700), run(' every closed', 204, 700, true), run('', 0, 0), run('system we have measured.', 72, 686, true)],
		styles: {}
	})
	const text = placeRuns(read, edgesOf(read))
	const part = selectionPart(3, text, { run: 0, offset: 10 }, { run: 3, offset: 6 })!
	expect(part.selection).toEqual([0, 10, 3, 6])
	expect(text.text.slice(part.start, part.end)).toBe('conserved in every closed\nsystem')
	// Two runs on the first line make one rectangle; the second line its own.
	expect(part.quads).toHaveLength(2)
	expect(part.quads[0][3]).toBeGreaterThan(part.quads[1][3])
	// What a redaction of it hides: the same lines, reaching the whole type (12 pt: 3 below, 12 above).
	expect(part.cover).toEqual([{ page: 3, text: 'conserved in every closed system', rects: part.quads.map(([l, , r], i) => [l, [697, 683][i], r, [712, 698][i]]) }])
	// (Where nobody can tell the places of its letters, that hides all of a run it's in.)
	expect(selectionPart(3, read, { run: 0, offset: 10 }, { run: 3, offset: 6 })!.cover![0].rects).toEqual([[72, 697, 282, 712], [72, 683, 216, 698]])
	expect(part.quote).toEqual({ exact: 'conserved in every closed system', prefix: 'Energy is', suffix: 'we have measured.' })
	expect(findQuote(part.quote, [text.text], 1)).toMatchObject({ page: 1, start: part.start, end: part.end, fuzzy: false })
	expect(selectionText([part], [text])).toBe('conserved in every closed system')
	// Nothing selected: no part.
	expect(selectionPart(3, text, { run: 0, offset: 4 }, { run: 0, offset: 4 })).toBeNull()
})

test("a highlight clicked gets its whole-type lines read again from its page, by its selection= numbers", async () => {
	const page = pageText({ items: [run('Hello world', 100, 500)], styles: {} })
	const texts = new PageTexts(1, async () => page, async () => edgesOf(page))
	const clicked: PdfTextSelection = { text: 'world', parts: [{ page: 1, selection: [0, 6, 0, 11], quads: [[136, 497.6, 166, 509.6]], quote: { exact: 'world', prefix: '', suffix: '' } }] }
	const covered = await withCover(clicked, texts)
	const cover = [{ page: 1, text: 'world', rects: [[136, 497, 166, 512]] }] as CoverStretch[]
	expect(covered.parts[0].cover).toEqual(cover)
	// One without numbers is found by its quote; one whose quote the page doesn't hold keeps its marks' lines.
	const bare: PdfTextSelection = { ...clicked, parts: [{ ...clicked.parts[0], selection: undefined }] }
	expect((await withCover(bare, texts)).parts[0].cover).toEqual(cover)
	const gone: PdfTextSelection = { ...clicked, parts: [{ ...clicked.parts[0], selection: undefined, quote: { exact: 'not here', prefix: '', suffix: '' } }] }
	expect((await withCover(gone, texts)).parts[0].cover).toBeUndefined()
	// With nothing to read from, nothing changes.
	expect(await withCover(clicked, null)).toBe(clicked)
})

describe('a highlight re-placed after its PDF changed, then redacted', () => {
	// Version 1: "Payment details" over "card 4242 4242"; the highlight is on the card number, runs [1, 0, 1, 14].
	const before = pageText({ items: [run('Payment details', 72, 700, true), run('card 4242 4242', 72, 686, true)], styles: {} })
	// Version 2 adds a line above both: run 1 is now "Payment details", and the card number is run 2, lower down.
	const after = pageText({ items: [run('Invoice 17', 72, 714, true), run('Payment details', 72, 700, true), run('card 4242 4242', 72, 686, true)], styles: {} })
	const made = selectionPart(1, before, { run: 1, offset: 0 }, { run: 1, offset: 14 })!
	const highlight: HighlightAnnotation = { id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: made.quads, quote: made.quote, selection: made.selection }
	const texts = new PageTexts(1, async () => after)
	/** Where the redaction of a clicked highlight lands, and the text it says it hides. */
	const redacted = async (mark: HighlightAnnotation) => redactionsFromSelection(await withCover(highlightSelection(mark), texts), 1, () => 'r1')[0]
	/** The card number's line in version 2, as a fresh selection of it covers it. */
	const card = selectionPart(1, after, { run: 2, offset: 0 }, { run: 2, offset: 14 })!

	test('the premise: its old numbers name other words on the new page', () => {
		expect(made.selection).toEqual([1, 0, 1, 14])
		expect(after.runs[1].item.str).toBe('Payment details')
	})

	test('a note written before the fix (stale numbers kept) is still redacted over the quote, not the numbers', async () => {
		const stale: HighlightAnnotation = { ...highlight, quads: card.quads }
		const mark = await redacted(stale)
		expect(mark.text).toBe('card 4242 4242')
		expect(mark.rects).toEqual(redactionsFromSelection({ parts: [card], text: 'card 4242 4242' }, 1, () => 'r1')[0].rects)
	})

	test('re-placing it gives it the numbers of the words found, so links, styles and redaction agree', async () => {
		const placeOf = (match: QuoteMatch) => ({ quads: matchRects(after, match.start, match.end), selection: selectionOf(after, match.start, match.end) ?? undefined })
		const companion: Companion = { ...emptyCompanion(), header: { version: 1, pageMap: 0, remaps: [], sha256: 'old', size: 1, pages: 1 }, annotations: [highlight] }
		const placed = placeAgain(companion, preparePages([after.text]), { id: 'r1', sha256: 'new', size: 1, count: 1 }, placeOf).annotations[0] as HighlightAnnotation
		expect(placed.selection).toEqual([2, 0, 2, 14])
		expect((await redacted(placed)).rects).toEqual(redactionsFromSelection({ parts: [card], text: 'card 4242 4242' }, 1, () => 'r1')[0].rects)
		// Re-placed with no numbers to give, it keeps none rather than the stale ones.
		const unnumbered = placeAgain(companion, preparePages([after.text]), { id: 'r1', sha256: 'new', size: 1, count: 1 }).annotations[0] as HighlightAnnotation
		expect(unnumbered.selection).toBeUndefined()
		expect((await redacted({ ...unnumbered, quads: card.quads })).text).toBe('card 4242 4242')
	})
})

test('a selection over a page break reads as one passage: one paragraph, a word hyphenated across it joined', () => {
	const page1 = pageText({ items: [run('Energy is conserved in every closed sys-', 72, 60, true)], styles: {} })
	const page2 = pageText({ items: [run('tem we have measured.', 72, 700, true), run('A new paragraph.', 72, 680)], styles: {} })
	const first = selectionPart(1, page1, { run: 0, offset: 0 }, { run: 0, offset: 40 })!
	const second = selectionPart(2, page2, { run: 0, offset: 0 }, { run: 0, offset: 21 })!
	expect(selectionText([first, second], [page1, page2])).toBe('Energy is conserved in every closed system we have measured.')
})

test('rectangles merge per line, but two columns on one line stay apart', () => {
	const left: [number, number, number, number] = [72, 697, 200, 712]
	const sameLine: [number, number, number, number] = [204, 697, 290, 712]
	const nextLine: [number, number, number, number] = [72, 683, 250, 698]
	const otherColumn: [number, number, number, number] = [320, 697, 500, 712]
	expect(lineQuads([nextLine, sameLine, left])).toEqual([
		[72, 697, 290, 712],
		[72, 683, 250, 698]
	])
	expect(lineQuads([left, otherColumn])).toHaveLength(2)
})

test("a quote's context is cut to its length, cleaned up as quotes are compared", () => {
	const text = 'a'.repeat(50) + ' exam-\nple ' + 'b'.repeat(50)
	const quote = quoteAt(text, 51, 61)
	expect(quote.exact).toBe('example')
	expect(quote.prefix).toHaveLength(32)
	expect(quote.suffix).toHaveLength(32)
})

/*
	──────────────────────────────
	  Captured from Obsidian's viewer
	──────────────────────────────
	Selections made in Obsidian 1.15.1's own PDF viewer (Oxidian off) on corpus PDFs, by real presses
	(drags, double- and triple-clicks), with what its copy-link wrote for each (`getTextSelectionRangeStr`,
	the source of its `&selection=`), the text it had selected, and where the browser put the selection's ends.
	Captured 2026-12-13; the PDFs are the corpus's `text` and `mixed`, page 1.

	→ NOTE: a triple-click ends the selection on an ELEMENT (the next span's start, or the span itself after its
	  text). Obsidian then counts the whole span: it wrote `4,0,5,14` for "HIDDEN OCR TEXT", reaching through the
	  next run, and `2,0,2,30` for a 29-character run. Oxidian writes what was selected (`5,0`, `2,29`); both
	  read each other's numbers the same way (a run and an offset, clamped to the run).
*/

/** Where the browser put one end of a selection: in a span's text, or on a span (an element) before its `child`. */
type CapturedEnd = { span: number; text: number } | { span: number; child: number }

/** One selection made in Obsidian's viewer. */
interface CapturedSelection {
	pdf: 'text' | 'mixed'
	how: string
	start: CapturedEnd
	end: CapturedEnd
	/** What Obsidian's copy-link wrote after `selection=`. */
	obsidian: string
	/** What Oxidian writes for the same selection, where it differs (an end on an element: see the notes). */
	oxidian?: string
	/** The selected text, as the browser gave it. */
	selected: string
}

/** The runs Obsidian's text layer showed on page 1 (span `data-idx`, text): empty runs have no span. */
const capturedSpans: Record<CapturedSelection['pdf'], [number, string][]> = {
	text: [
		[0, 'Quarterly report'],
		[2, 'Account number 1234-5678-9012'],
		[4, 'Contact: Jane Doe, jane@example.com']
	],
	mixed: [
		[0, 'Account number 1234-5678-9012'],
		[2, 'Kept line above the picture'],
		[4, 'HIDDEN OCR TEXT'],
		[5, 'Form secret 42'],
		[7, 'JD']
	]
}

const captured: CapturedSelection[] = [
	{ pdf: 'mixed', how: 'a double-click on a word', start: { span: 2, text: 10 }, end: { span: 2, text: 16 }, obsidian: '2,10,2,16', selected: 'above ' },
	{ pdf: 'mixed', how: 'a drag over three lines', start: { span: 2, text: 3 }, end: { span: 5, text: 7 }, obsidian: '2,3,5,7', selected: 't line above the picture\nHIDDEN OCR TEXTForm se' },
	{ pdf: 'text', how: 'a drag over empty runs', start: { span: 0, text: 5 }, end: { span: 4, text: 27 }, obsidian: '0,5,4,27', selected: 'erly report\nAccount number 1234-5678-9012\nContact: Jane Doe, jane@exa' },
	{ pdf: 'mixed', how: 'a triple-click ending on the next span', start: { span: 4, text: 0 }, end: { span: 5, child: 0 }, obsidian: '4,0,5,14', oxidian: '4,0,5,0', selected: 'HIDDEN OCR TEXT' },
	{ pdf: 'text', how: 'a triple-click ending after its span’s text', start: { span: 2, text: 0 }, end: { span: 2, child: 1 }, obsidian: '2,0,2,30', oxidian: '2,0,2,29', selected: 'Account number 1234-5678-9012' }
]

/** A page's text as Oxidian reads it, from the corpus PDF read by PDF.js. */
async function corpusPage(name: CapturedSelection['pdf']) {
	const pdf = await readWithPdfjs((await corpusFile(name)).bytes)
	const content = await (await pdf.getPage(1)).getTextContent()
	await pdf.destroy()
	return { text: pageText(content as never), items: content.items as TextItem[] }
}

/** The selection's numbers as written (`run,offset,run,offset`). */
const numbers = (selection: string) => selection.split(',').map(Number)

/** Text without its whitespace: the browser's selection breaks lines at the layer's `<br>`s, a page's text at its runs. */
const letters = (text: string) => text.replace(/\s+/g, '')

describe('selections captured from Obsidian’s own viewer', () => {
	test('its spans are PDF.js’s runs, numbered with the empty ones counted, as Oxidian numbers them', async () => {
		for (const name of ['text', 'mixed'] as const) {
			const { items } = await corpusPage(name)
			const runs = items.map((item, idx): [number, string] => [idx, item.str]).filter(([, str]) => str !== '')
			expect(runs).toEqual(capturedSpans[name])
		}
	})

	test('the numbers it wrote, read by Oxidian, are the text it had selected (ends inside text)', async () => {
		for (const selection of captured.filter((s) => 'text' in s.end)) {
			const { text } = await corpusPage(selection.pdf)
			const [run, offset, endRun, endOffset] = numbers(selection.obsidian)
			const part = selectionPart(1, text, { run, offset }, { run: endRun, offset: endOffset })!
			expect(letters(text.text.slice(part.start, part.end))).toBe(letters(selection.selected))
		}
	})

	test('Oxidian numbers the same DOM selections as it does wherever both ends are in text', () => {
		for (const selection of captured) {
			const el = layer(capturedSpans[selection.pdf])
			const at = (end: CapturedEnd): [Node, number] => {
				const span = el.querySelector(`span[data-idx="${end.span}"]`)!
				return 'text' in end ? [span.firstChild!, end.text] : [span, end.child]
			}
			const range = doc.createRange()
			range.setStart(...at(selection.start))
			range.setEnd(...at(selection.end))
			const ours = rangeInLayer(range, el)!
			const written = [ours.begin.run, ours.begin.offset, ours.end.run, ours.end.offset].join(',')
			// (Ending on an element, Oxidian writes the end of what was selected; Obsidian over-counts: see the notes.)
			expect(written).toBe(selection.oxidian ?? selection.obsidian)
			expect(!!selection.oxidian).toBe('child' in selection.end)
			el.remove()
		}
	})

	test('ending on an element, Obsidian’s numbers and Oxidian’s still read as runs and offsets clamped to them', async () => {
		const { text } = await corpusPage('text')
		// `2,0,2,30` on a 29-character run reads as the whole run, which is what was selected.
		const part = selectionPart(1, text, { run: 2, offset: 0 }, { run: 2, offset: 30 })!
		expect(text.text.slice(part.start, part.end)).toBe('Account number 1234-5678-9012')
	})
})
