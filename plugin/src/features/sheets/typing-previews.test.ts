import { describe, expect, test } from 'bun:test'
import type { DraftFrame, PeerFrame } from '../../shared/live-presence'
import type { Draft } from '../../shared/live-view'
import { parseCell } from './address'
import { setInput } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import type { Spreadsheet } from './model'
import { lineOpBetween } from './sheet-ops'
import { insertLines, moveLines } from './structure'
import { typingDraft } from './typing-draft'
import { arrivedBeside } from './typing-place'
import { TypingPreviews, type TypingLink } from './typing-previews'

/*
	What shows of others' typing (`typing-previews.ts`), one played-back frame at a time: which of two places counts, and
	when a committed text gives way.
*/

const list = () => spreadsheetWith({ A1: 'pen', B1: '3', A2: 'ink', B2: '1', A3: 'cap', B3: '2' })
/** Another device's copy of a spreadsheet. */
const copy = (spreadsheet: Spreadsheet) => structuredClone(spreadsheet)
const link = (covers?: TypingLink['covers']) => {
	const settled: number[] = []
	return { settled, covers, settle: (_: number, seq: number) => void settled.push(seq) }
}
/** One person's frame: typing `text` in `cell` of the grid `on`, or having just committed it. */
function frame(on: Spreadsheet, cell: string, text: string, more: { seq?: number; dropped?: boolean; mark?: unknown } = {}): PeerFrame[] {
	const { row, col } = parseCell(cell)!
	const draft = { kind: 'sheet', seq: more.seq ?? 1, body: typingDraft(on, { sheetId: 's1', row, col, text }), ...(more.mark ? { mark: more.mark } : {}) } as unknown as Draft
	const played: DraftFrame = { seq: draft.seq, draft, next: null, f: 0, newest: draft, lingering: !!more.dropped }
	return [{ peer: { id: 7, name: 'Arthur', color: '#3949ab' }, point: null, drafts: [played] } as unknown as PeerFrame]
}
/** What shows, as `C3 he`. */
const shown = (previews: TypingPreviews, frames: PeerFrame[], to: TypingLink = link()) => previews.show(frames, to).map(({ row, col, text }) => `${'ABC'[col]}${row + 1} ${text}`)

describe('which place counts', () => {
	test('a packet counted in the grid shown now is taken at its word over the place followed (mutant: the followed one kept)', () => {
		const first = list()
		const previews = new TypingPreviews(first)
		expect(shown(previews, frame(copy(first), 'C3', 'h'))).toEqual(['C3 h'])
		// This device moves the row up: followed exactly.
		const moved = moveLines(first, 's1', 'row', 2, 1, 0)
		previews.replaced(moved, 100)
		expect(shown(previews, frame(copy(first), 'C3', 'h'))).toEqual(['C1 h'])
		// The typist has the very same grid, and is in another row of it.
		expect(shown(previews, frame(copy(moved), 'C2', 'he'))).toEqual(['C2 he'])
	})

	test('a packet counted in an older grid, the place it names there; in an unknown one, where it was followed to', () => {
		const first = list()
		const previews = new TypingPreviews(first)
		const inserted = insertLines(first, 's1', 'row', 0, 1)
		previews.replaced(inserted, 100)
		expect(shown(previews, frame(copy(first), 'C3', 'h'))).toEqual(['C4 h'])
		const unknown = setInput(first, 's1', { row: 8, col: 0 }, 'elsewhere')
		expect(shown(previews, frame(unknown, 'C3', 'he'))).toEqual(['C4 he'])
		// Nothing followed, and nothing to place it by: hidden, until the sheet it was counted in is shown.
		expect(shown(previews, frame(unknown, 'C3', 'he', { seq: 2 }))).toEqual([])
		previews.replaced(copy(unknown), 200)
		expect(shown(previews, frame(unknown, 'C3', 'he', { seq: 2 }))).toEqual(['C3 he'])
	})

	test('another tab: never the row followed on the first', () => {
		const first = list()
		const previews = new TypingPreviews(first)
		shown(previews, frame(copy(first), 'C3', 'h'))
		const [other] = frame(copy(first), 'C3', 'h')
		;(other.drafts[0].newest as { body: Record<string, unknown> }).body = { ...(other.drafts[0].newest.body as object), sheet: 'gone', on: 'x' }
		expect(shown(previews, [other])).toEqual([])
	})
})

describe('a committed text gives way', () => {
	/** A text committed in C3, shown on a device that doesn't have the change yet. */
	function committed(text: string, mark?: unknown) {
		const first = list()
		const previews = new TypingPreviews(first)
		shown(previews, frame(copy(first), 'C3', text))
		return { first, previews, dropped: frame(copy(first), 'C3', text, { dropped: true, mark }) }
	}

	test('the mark decides: it stays until covered, though other cells change, and goes then, whatever the cell holds', () => {
		const { first, previews, dropped } = committed('mine', { mark: 1 })
		previews.replaced(setInput(first, 's1', { row: 8, col: 0 }, 'elsewhere'), 100)
		const not = link(() => false)
		expect(shown(previews, dropped, not)).toEqual(['C3 mine'])
		expect(not.settled).toEqual([])
		const covered = link(() => true)
		expect(shown(previews, dropped, covered)).toEqual([])
		expect(covered.settled).toEqual([1])
	})

	test('its cell changing hides it at once, mark or none: the change itself, or somebody else’s that came first', () => {
		for (const mark of [undefined, { mark: 1 }]) {
			const { first, previews, dropped } = committed('mine', mark)
			previews.replaced(setInput(first, 's1', { row: 2, col: 2 }, 'theirs'), 100)
			expect(shown(previews, dropped, link(() => false))).toEqual([])
		}
	})

	test('without a mark, or one that can’t be told: it goes once its cell, moved by the same arrival, holds something else, or the text already', () => {
		for (const covers of [undefined, () => null]) {
			const { first, previews, dropped } = committed('mine', covers && { mark: 1 })
			const to = link(covers)
			const now = setInput(first, 's1', { row: 8, col: 0 }, 'elsewhere')
			previews.replaced(now, 100)
			expect([shown(previews, dropped, to), to.settled]).toEqual([['C3 mine'], []])
			const inserted = insertLines(now, 's1', 'row', 0, 1)
			const arrived = copy(setInput(inserted, 's1', { row: 3, col: 2 }, 'Mine'))
			arrivedBeside(arrived, [lineOpBetween(now, inserted)!])
			previews.replaced(arrived, 200)
			expect([shown(previews, dropped, to), to.settled]).toEqual([[], [1]])
		}
		const same = spreadsheetWith({ A1: 'pen', C3: 'mine' })
		const to = link()
		expect([shown(new TypingPreviews(same), frame(copy(same), 'C3', 'mine', { dropped: true }), to), to.settled]).toEqual([[], [1]])
	})

	test('one still being typed never gives way to a change of its cell', () => {
		const { first, previews } = committed('mine')
		previews.replaced(setInput(first, 's1', { row: 2, col: 2 }, 'theirs'), 100)
		// (Its cell changed under it: hidden until their next packet says where it is; never settled.)
		const to = link(() => true)
		shown(previews, frame(copy(first), 'C3', 'mine'), to)
		expect(to.settled).toEqual([])
		expect(shown(previews, frame(setInput(first, 's1', { row: 2, col: 2 }, 'theirs'), 'C3', 'mine'), to)).toEqual(['C3 mine'])
	})
})
