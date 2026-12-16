import { beforeAll, describe, expect, test } from 'bun:test'
import { History } from '../../drawings/edit'
import { emptyCompanion } from '../core/companion'
import type { Companion, HighlightAnnotation, UserPoint } from '../core/types'
import { pageText, type PageText } from '../render/page-text'
import type { TextItem } from '../render/pdfjs-types'
import { corpusFile } from '../testing/corpus'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import { boundaryNear, draggedEnd, endEdge, markResized, placedText, withMarkResized, type PlacedText, type Stretch } from './mark-ends'
import { changeMarks } from './mark-history'
import { markStretch, selectionPart } from './text-selection'

/*
	Dragging a text mark's ends, on real PDF text: the corpus's `text` PDF, page 1, as PDF.js reads it. Its
	three lines are "Quarterly report", "Account number 1234-5678-9012" and "Contact: Jane Doe,
	jane@example.com" (runs 0, 2 and 4; runs 1 and 3 are empty). Points are taken from the characters' own boxes,
	never copied in as numbers.
*/

let page: PageText
let placed: PlacedText

beforeAll(async () => {
	const pdf = await readWithPdfjs((await corpusFile('text')).bytes)
	page = pageText((await (await pdf.getPage(1)).getTextContent()) as never)
	await pdf.destroy()
	placed = placedText(page)
})

/** Where a word starts and ends in the page's text (its first occurrence). */
function word(words: string): Stretch {
	const start = page.text.indexOf(words)
	if (start < 0) throw new Error(`“${words}” isn't on the page`)
	return { start, end: start + words.length }
}

/** A point inside a character's box: `share` of the way across it (0 its left edge, 1 its right), at mid-height. */
function inside(at: number, share: number): UserPoint {
	const [left, bottom, right, top] = placed.byOffset[at]!.box
	return { x: left + (right - left) * share, y: (bottom + top) / 2 }
}

/** The words of a stretch of the page's text. */
const wordsOf = (stretch: Stretch) => page.text.slice(stretch.start, stretch.end)

/** A highlight over some words, made as the highlighter makes one from a selection of them (`selectionPart`). */
function markOver(words: string, extra: Partial<HighlightAnnotation> = {}): HighlightAnnotation {
	const { start, end } = word(words)
	const run = page.runs.findIndex((r) => r.start <= start && start < r.end)
	const endRun = page.runs.findIndex((r) => r.start < end && end <= r.end)
	const part = selectionPart(1, page, { run, offset: start - page.runs[run].start }, { run: endRun, offset: end - page.runs[endRun].start })!
	return { id: 'h1', type: 'highlight', page: 1, map: 1, color: 'red', style: 'underline', quads: part.quads, quote: part.quote, selection: part.selection, ...extra }
}

describe('the boundary nearest a point', () => {
	test('inside a character: before it in its first half, after it in its second', () => {
		const a = word('Account').start
		expect(boundaryNear(placed, inside(a, 0.3))).toBe(a)
		expect(boundaryNear(placed, inside(a, 0.7))).toBe(a + 1)
	})

	test('level with a line but past its end: the line’s end, not the line below that reaches further', () => {
		const line = word('Quarterly report')
		const [, bottom, right, top] = placed.byOffset[line.end - 1]!.box
		expect(boundaryNear(placed, { x: right + 150, y: (bottom + top) / 2 })).toBe(line.end)
	})

	test('above or below every line: the nearest line, at the character under the point', () => {
		const first = word('Quarterly')
		const above = inside(first.start + 2, 0.7)
		expect(boundaryNear(placed, { x: above.x, y: above.y + 200 })).toBe(first.start + 3)
		const last = word('Contact')
		const below = inside(last.start + 1, 0.2)
		expect(boundaryNear(placed, { x: below.x, y: below.y - 300 })).toBe(last.start + 1)
	})

	test('between two lines, the nearer one', () => {
		const upper = inside(word('Quarterly').start, 0.7)
		const lower = inside(word('Account').start, 0.7)
		const gap = upper.y - lower.y
		expect(boundaryNear(placed, { x: upper.x, y: lower.y + gap * 0.3 })).toBe(word('Account').start + 1)
		expect(boundaryNear(placed, { x: upper.x, y: lower.y + gap * 0.7 })).toBe(word('Quarterly').start + 1)
	})

	test('a right-to-left run: the second half of a character is before it, the way the line reads', () => {
		const item: TextItem = { str: 'abc', dir: 'rtl', transform: [12, 0, 0, 12, 100, 500], width: 18, height: 12, fontName: 'f', hasEOL: false }
		const rtl = placedText(pageText({ items: [item], styles: {} }))
		// (Its first character, "a", is drawn at the right end.)
		const [left, bottom, right, top] = rtl.byOffset[0]!.box
		expect(left).toBeGreaterThan(105)
		expect(boundaryNear(rtl, { x: left + (right - left) * 0.8, y: (bottom + top) / 2 })).toBe(0)
		expect(boundaryNear(rtl, { x: left + (right - left) * 0.2, y: (bottom + top) / 2 })).toBe(1)
	})

	test('a page with no text has none', () => {
		expect(boundaryNear(placedText(pageText({ items: [], styles: {} })), { x: 0, y: 0 })).toBeNull()
	})
})

describe('dragging an end', () => {
	test('the end handle across a line break: the mark runs on into the next line', () => {
		const number = word('number')
		const jane = word('Jane')
		const stretch = draggedEnd(placed, number, 'end', boundaryNear(placed, inside(jane.end - 1, 0.8))!)
		expect(wordsOf(stretch)).toBe('number 1234-5678-9012\nContact: Jane')
		const resized = markResized(markOver('number'), page, stretch)!
		expect(resized.quote.exact).toBe('number 1234-5678-9012 Contact: Jane')
		// Obsidian's numbers: run 2 from "number", to run 4 after "Jane".
		expect(resized.selection).toEqual([2, 8, 4, 13])
		expect(resized.quads).toHaveLength(2)
	})

	test('the start handle up a line: the mark begins on the line above', () => {
		const report = word('report')
		const stretch = draggedEnd(placed, word('number'), 'start', boundaryNear(placed, inside(report.start, 0.2))!)
		expect(wordsOf(stretch)).toBe('report\nAccount number')
		expect(markResized(markOver('number'), page, stretch)!.selection).toEqual([0, 10, 2, 14])
	})

	test('the mark rebuilt is the one a fresh selection of the same words makes', () => {
		const stretch = draggedEnd(placed, word('number'), 'end', boundaryNear(placed, inside(word('Doe').end - 1, 0.9))!)
		const resized = markResized(markOver('number'), page, stretch)!
		const fresh = markOver('number 1234-5678-9012\nContact: Jane Doe')
		expect({ quads: resized.quads, quote: resized.quote, selection: resized.selection }).toEqual({ quads: fresh.quads, quote: fresh.quote, selection: fresh.selection })
	})

	test('shrinking: it keeps one character at least, whichever end goes past the other', () => {
		const number = word('number')
		// The start dragged past the end: only the last character stays.
		const past = draggedEnd(placed, number, 'start', boundaryNear(placed, inside(word('Jane').start, 0.5))!)
		expect(past).toEqual({ start: number.end - 1, end: number.end })
		// The end dragged before the start: only the first.
		const before = draggedEnd(placed, number, 'end', boundaryNear(placed, inside(word('Account').start, 0.2))!)
		expect(before).toEqual({ start: number.start, end: number.start + 1 })
		// Onto the other end exactly: still one.
		expect(draggedEnd(placed, number, 'end', number.start)).toEqual({ start: number.start, end: number.start + 1 })
		expect(markResized(markOver('number'), page, past)!.quote.exact).toBe('r')
	})

	test('the end dragged never rests on white space; the other end stays put', () => {
		const number = word('number')
		// The end dropped just after the space past "number": it comes back to "number"'s end.
		expect(draggedEnd(placed, number, 'end', number.end + 1)).toEqual(number)
		// The start dropped on the space before "number": it moves on to the "n".
		expect(draggedEnd(placed, number, 'start', number.start - 1)).toEqual(number)
		// The end dragged to the line's end (past the line break): it stops at the line's last character.
		const line = word('Account number 1234-5678-9012')
		expect(draggedEnd(placed, number, 'end', line.end + 1)).toEqual({ start: number.start, end: line.end })
	})

	test('an end stops at its page: dragged far off the page, it lands on the page’s first or last character', () => {
		const number = word('number')
		const last = page.text.length
		const farBelow = boundaryNear(placed, { x: 2000, y: -2000 })!
		expect(draggedEnd(placed, number, 'end', farBelow)).toEqual({ start: number.start, end: last })
		const farAbove = boundaryNear(placed, { x: -2000, y: 4000 })!
		expect(draggedEnd(placed, number, 'start', farAbove)).toEqual({ start: 0, end: number.end })
	})
})

describe('a mark’s ends', () => {
	test('found by its numbers, else by its quote; null when the page holds neither', () => {
		const mark = markOver('number 1234')
		expect(markStretch(mark, page)).toEqual(word('number 1234'))
		// No numbers (a highlight stored without them): its quote finds it.
		const { selection: _gone, ...unnumbered } = mark
		expect(markStretch(unnumbered as HighlightAnnotation, page)).toEqual(word('number 1234'))
		// Numbers that name other words (the PDF changed under them): the quote wins.
		expect(markStretch({ ...mark, selection: [0, 0, 0, 9] }, page)).toEqual(word('number 1234'))
		expect(markStretch({ ...mark, selection: undefined, quote: { exact: 'not on this page', prefix: '', suffix: '' } }, page)).toBeNull()
	})

	test('its numbers win over its quote: a word on the page twice is the one the numbers name', () => {
		// "ane" is in "Jane" and in "jane@…"; the mark is on the second, its quote with no context to tell them apart.
		const second = page.text.indexOf('ane', page.text.indexOf('Jane') + 4)
		const run = page.runs.findIndex((r) => r.start <= second && second < r.end)
		const offset = second - page.runs[run].start
		const mark = markOver('number', { quote: { exact: 'ane', prefix: '', suffix: '' }, selection: [run, offset, run, offset + 3] })
		expect(markStretch(mark, page)).toEqual({ start: second, end: second + 3 })
	})

	test('a handle stands on the edge facing out of the mark: before its first character, after its last', () => {
		const number = word('number')
		const [left, bottom, , top] = placed.byOffset[number.start]!.box
		expect(endEdge(placed, number, 'start')).toEqual({ foot: { x: left, y: bottom }, head: { x: left, y: top } })
		const [, , right] = placed.byOffset[number.end - 1]!.box
		expect(endEdge(placed, number, 'end')).toEqual({ foot: { x: right, y: bottom }, head: { x: right, y: top } })
	})
})

describe('Obsidian’s numbers at a run’s edge', () => {
	/** "Energy is " and "conserved" as two runs on one line, then "laws" on the next: 6 pt a character. */
	const item = (str: string, x: number, y: number, hasEOL = false): TextItem => ({ str, dir: 'ltr', transform: [12, 0, 0, 12, x, y], width: str.length * 6, height: 12, fontName: 'f', hasEOL })
	const two = pageText({ items: [item('Energy is ', 72, 700), item('conserved', 132, 700, true), item('laws', 72, 686)], styles: {} })
	const mark: HighlightAnnotation = { id: 'h1', type: 'highlight', page: 1, map: 1, color: 'red', quads: [], quote: { exact: 'is', prefix: '', suffix: '' } }

	test('a mark beginning where a run ends begins in the next run, at its start', () => {
		// "conserved" starts at offset 10: the end of run 0 and the start of run 1.
		expect(markResized(mark, two, { start: 10, end: 19 })!.selection).toEqual([1, 0, 1, 9])
	})

	test('a mark ending where a run begins ends in the run before, at its end', () => {
		// "Energy is " ends at offset 10, where run 1 begins.
		expect(markResized(mark, two, { start: 0, end: 10 })!.selection).toEqual([0, 0, 0, 10])
		// Across the line break: ends at the end of run 1, not at the start of run 2.
		expect(markResized(mark, two, { start: 10, end: 20 })!.selection).toEqual([1, 0, 1, 9])
	})
})

describe('in the companion note', () => {
	/** A store that takes every change, as `changeMarks` reads it. */
	function storeOf(companion: Companion) {
		return {
			companion,
			change(edit: (c: Companion) => Companion) {
				this.companion = edit(this.companion)
				return true
			}
		}
	}

	test('resized: its id, colour, style and comment stay; one undo step takes it back, redo does it again', () => {
		const mark = markOver('number', { comment: 'thread-1', unverified: true })
		const other = { ...markOver('Jane'), id: 'h2' }
		const store = storeOf({ ...emptyCompanion(), annotations: [mark, other] })
		const history = new History<string>()
		const stretch = draggedEnd(placed, word('number'), 'end', word('number 1234').end)
		expect(changeMarks(() => store, { recordStep: (step) => history.pushStep(step) }, (c) => withMarkResized(c, 'h1', page, stretch))).toBe(true)

		const resized = store.companion.annotations[0] as HighlightAnnotation
		expect(resized).toMatchObject({ id: 'h1', type: 'highlight', page: 1, color: 'red', style: 'underline', comment: 'thread-1' })
		expect(resized.quote.exact).toBe('number 1234')
		// (Placed by hand now: off *Check this*.)
		expect(resized.unverified).toBeUndefined()
		expect(store.companion.annotations[1]).toBe(other)

		expect(history.undo('now')).toBe('now')
		expect(store.companion.annotations).toEqual([mark, other])
		history.redo('now')
		expect(store.companion.annotations[0]).toEqual(resized)
	})

	test('a mark that has gone, or another kind, is left alone: nothing to undo', () => {
		const companion = { ...emptyCompanion(), annotations: [markOver('number')] }
		expect(withMarkResized(companion, 'gone', page, word('Jane'))).toBe(companion)
		const cover = { ...emptyCompanion(), annotations: [{ id: 'h1', type: 'cover', page: 1, map: 1, rect: [0, 0, 1, 1], paper: '#ffffff' }] } as Companion
		expect(withMarkResized(cover, 'h1', page, word('Jane'))).toBe(cover)
	})
})
