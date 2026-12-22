import { expect, test } from 'bun:test'
import { emptyCompanion } from '../core/companion'
import type { HighlightAnnotation } from '../core/types'
import { exactMarks, highlightAt, highlightSelection, markSelection, marksOn, stretchMates } from './highlights'
import type { PdfTextSelection } from './text-selection'

const quote = { exact: 'conserved in every closed system', prefix: 'Energy is', suffix: 'we have measured.' }
const selection: PdfTextSelection = {
	parts: [
		{ page: 3, selection: [0, 10, 3, 6], start: 10, end: 42, quads: [[72, 697, 282, 712], [72, 683, 108, 698]], quote },
		{ page: 4, selection: [0, 0, 0, 5], start: 0, end: 5, quads: [[72, 697, 102, 712]], quote: { exact: 'Every', prefix: '', suffix: 'law' } }
	],
	text: 'conserved in every closed system Every'
}

let n = 0
const ids = () => `h${++n}`

test('a selection becomes one highlight per page, in user space, with its quote and Obsidian’s numbers', () => {
	const companion = { ...emptyCompanion(), header: { ...emptyCompanion().header, pageMap: 2 } }
	let k = 0
	const { companion: next, ids: made } = markSelection(companion, selection, 'yellow', 'highlight', () => `x${k++}`)
	expect(next.annotations).toEqual([
		{ id: 'x0', type: 'highlight', page: 3, map: 2, color: 'yellow', quads: selection.parts[0].quads, quote, selection: [0, 10, 3, 6] },
		{ id: 'x1', type: 'highlight', page: 4, map: 2, color: 'yellow', quads: selection.parts[1].quads, quote: selection.parts[1].quote, selection: [0, 0, 0, 5] }
	])
	expect(made).toEqual(['x0', 'x1'])
	// The original companion isn't touched.
	expect(companion.annotations).toEqual([])
})

test('marking words again in a style they have exactly recolours that mark; in another style, a second mark is made beside it', () => {
	const first = markSelection(emptyCompanion(), selection, 'yellow', 'underline', ids)
	expect((first.companion.annotations[0] as HighlightAnnotation).style).toBe('underline')
	const again = markSelection(first.companion, { ...selection, parts: [selection.parts[0]] }, '#ff00aa', 'underline', ids)
	expect(again.companion.annotations).toHaveLength(2)
	expect(again.ids).toEqual([first.ids[0]])
	expect((again.companion.annotations[0] as HighlightAnnotation).color).toBe('#ff00aa')
	const beside = markSelection(again.companion, { ...selection, parts: [selection.parts[0]] }, 'green', 'highlight', ids)
	expect(beside.companion.annotations).toHaveLength(3)
	const made = beside.companion.annotations[2] as HighlightAnnotation
	expect(beside.ids).toEqual([made.id])
	expect(made).toMatchObject({ color: 'green', selection: [0, 10, 3, 6] })
	// A plain highlight is written without a style, as the design's note shows.
	expect('style' in made).toBe(false)
	// The underline is left as it was.
	expect(beside.companion.annotations[0]).toBe(again.companion.annotations[0])
})

test('highlighting commented words colours the comment’s own colourless highlight (it counts as a plain highlight)', () => {
	const commented = markSelection(emptyCompanion(), { ...selection, parts: [selection.parts[0]] }, 'none', 'highlight', ids)
	const coloured = markSelection(commented.companion, { ...selection, parts: [selection.parts[0]] }, 'yellow', 'highlight', ids)
	expect(coloured.companion.annotations).toHaveLength(1)
	expect(coloured.ids).toEqual(commented.ids)
})

test('the marks on words: those on exactly them (topmost), every one in a style lying on them, and a mark’s mates', () => {
	const word: PdfTextSelection = { parts: [{ ...selection.parts[0], selection: [1, 0, 1, 4] }], text: 'in' }
	let companion = markSelection(emptyCompanion(), selection, 'red', 'underline', ids).companion
	companion = markSelection(companion, word, 'yellow', 'highlight', ids).companion
	companion = markSelection(companion, word, 'blue', 'underline', ids).companion
	const [sentence, , highlight, wordLine] = companion.annotations as HighlightAnnotation[]
	expect(exactMarks(companion.annotations, word)).toEqual([wordLine])
	expect(exactMarks(companion.annotations, { ...word, parts: [{ ...word.parts[0], selection: [1, 0, 1, 3] }] })).toBeNull()
	// Both underlines lie on the word: a lit Underline takes both off.
	expect(marksOn(companion.annotations, word, 'underline')).toEqual([sentence, wordLine])
	expect(stretchMates(companion.annotations, highlight)).toEqual([wordLine])
	// A comment's own highlight, or a mark on another page, is no mate.
	const hidden = companion.annotations.map((a) => (a === wordLine ? { ...a, color: 'none' } : a))
	expect(stretchMates(hidden, highlight)).toEqual([])
	// A mark stored without numbers: those on its very lines.
	const bare = { ...highlight, id: 'bare', selection: undefined }
	const bareMate = { ...wordLine, id: 'bare2', selection: undefined }
	expect(stretchMates([bare, bareMate, sentence], bare)).toEqual([bareMate])
	expect(exactMarks([bare, bareMate], highlightSelection(bare))).toEqual([bareMate])
})

test('recognised words have no numbers: their marks are told by their lines', () => {
	const part = (quads: [number, number, number, number][]) => ({ parts: [{ page: 3, quads, quote }], text: 'x' }) as PdfTextSelection
	const sentence = part([[72, 697, 282, 712], [72, 683, 108, 698]])
	const word = part([[100, 697, 140, 712]])
	let { companion } = markSelection(emptyCompanion(), sentence, 'yellow', 'highlight', ids)
	expect('selection' in companion.annotations[0]).toBe(false)
	// Marked again in the same style: recoloured, not stacked.
	companion = markSelection(companion, sentence, 'green', 'highlight', ids).companion
	expect(companion.annotations).toHaveLength(1)
	const [mark] = companion.annotations as HighlightAnnotation[]
	// The sentence's mark lies on the word (its style shows lit there) without being exactly on it.
	expect(marksOn(companion.annotations, word, 'highlight')).toEqual([mark])
	expect(exactMarks(companion.annotations, word)).toBeNull()
	expect(exactMarks(companion.annotations, sentence)).toEqual([mark])
	expect(marksOn(companion.annotations, part([[300, 697, 340, 712]]), 'highlight')).toEqual([])
	// The word marked is a mark of its own.
	expect(markSelection(companion, word, 'green', 'highlight', ids).companion.annotations).toHaveLength(2)
})

test('a click hits the topmost highlight whose lines hold it, on its own page only', () => {
	const { companion } = markSelection(emptyCompanion(), selection, 'yellow', 'highlight', ids)
	const [onPage3] = companion.annotations
	expect(highlightAt(companion.annotations, 3, { x: 100, y: 690 })?.id).toBe(onPage3.id)
	// Between the lines' ends (right of the second, shorter line) there's nothing.
	expect(highlightAt(companion.annotations, 3, { x: 200, y: 688 })).toBeNull()
	expect(highlightAt(companion.annotations, 5, { x: 100, y: 690 })).toBeNull()
	const over = markSelection(companion, { ...selection, parts: [{ ...selection.parts[0], selection: [9, 9, 9, 9] }] }, 'green', 'highlight', ids).companion
	expect(highlightAt(over.annotations, 3, { x: 100, y: 690 })?.color).toBe('green')
})

test('a clicked highlight is a selection of its own words, carrying the highlight', () => {
	const { companion } = markSelection(emptyCompanion(), selection, 'yellow', 'highlight', ids)
	const highlight = companion.annotations[0] as HighlightAnnotation
	const picked = highlightSelection(highlight)
	expect(picked.text).toBe(quote.exact)
	expect(picked.highlight).toBe(highlight)
	expect(picked.parts).toEqual([{ page: 3, selection: [0, 10, 3, 6], quads: highlight.quads, quote }])
})
