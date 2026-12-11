import { describe, expect, test } from 'bun:test'
import { parseCell, parseRange } from './address'
import { cellAt, setStyle } from './edit'
import { spreadsheetWith, type CellInputs } from './engine/workbook-fixture'
import { looksLikeHeader } from './header-guess'
import type { Spreadsheet } from './model'
import { duplicateRows, duplicatesNotice, removeDuplicateRows } from './remove-duplicates'

const range = (text: string) => parseRange(text)!
const inputAt = (s: Spreadsheet, address: string) => cellAt(s, 's1', parseCell(address)!)?.input

/** What a cell shows: here simply its input (the fixtures hold no formulas that matter to matching). */
const shownIn = (s: Spreadsheet) => (row: number, col: number) => cellAt(s, 's1', { row, col })?.input ?? ''

/** A two-column list with a header: Oslo twice (once in capitals), Rome once. */
const cities: CellInputs = { A1: 'City', B1: 'Country', A2: 'Oslo', B2: 'Norway', A3: 'Rome', B3: 'Italy', A4: 'OSLO', B4: 'norway', A5: 'Oslo', B5: 'Sweden' }

describe('finding duplicate rows', () => {
	// Mutant killed: `toLowerCase()` dropped (OSLO/norway would not match Oslo/Norway).
	test('rows match without regard to case, the first kept', () => {
		const s = spreadsheetWith(cities)
		expect(duplicateRows(range('A1:B5'), { header: true, columns: [0, 1] }, shownIn(s))).toEqual([3])
	})

	// Mutant killed: comparing every column of the range instead of the chosen ones.
	test('only the chosen columns are compared', () => {
		const s = spreadsheetWith(cities)
		expect(duplicateRows(range('A1:B5'), { header: true, columns: [0] }, shownIn(s))).toEqual([3, 4])
		expect(duplicateRows(range('A1:B5'), { header: true, columns: [1] }, shownIn(s))).toEqual([3])
	})

	// Mutant killed: the header row compared too (a data row equal to it would go, or the header would).
	test('a header row is never matched; without one, the first row is data', () => {
		const s = spreadsheetWith({ A1: 'x', A2: 'x', A3: 'y' })
		expect(duplicateRows(range('A1:A3'), { header: true, columns: [0] }, shownIn(s))).toEqual([])
		expect(duplicateRows(range('A1:A3'), { header: false, columns: [0] }, shownIn(s))).toEqual([1])
	})

	// Mutant killed: keys joined with nothing between them (`a`+`bc` would match `ab`+`c`).
	test('cells are kept apart when joined into a key', () => {
		const s = spreadsheetWith({ A1: 'a', B1: 'bc', A2: 'ab', B2: 'c' })
		expect(duplicateRows(range('A1:B2'), { header: false, columns: [0, 1] }, shownIn(s))).toEqual([])
	})
})

describe('removing duplicate rows', () => {
	// Mutant killed: kept rows not moved up (a gap would be left where the duplicate was).
	test('the rows left close up at the top, with their styles; the bottom rows empty', () => {
		let s = spreadsheetWith({ ...cities, C2: 'outside' })
		s = setStyle(s, 's1', [range('A5')], { bold: true })
		const done = removeDuplicateRows(s, 's1', range('A1:B5'), { header: true, columns: [0, 1] }, shownIn(s))
		expect(done.removed).toBe(1)
		expect(done.remaining).toBe(3)
		expect([inputAt(done.spreadsheet, 'A2'), inputAt(done.spreadsheet, 'A3'), inputAt(done.spreadsheet, 'A4'), inputAt(done.spreadsheet, 'B4')]).toEqual(['Oslo', 'Rome', 'Oslo', 'Sweden'])
		expect(cellAt(done.spreadsheet, 's1', parseCell('A4')!)?.style).toEqual({ bold: true })
		expect(cellAt(done.spreadsheet, 's1', parseCell('A5')!)).toBeUndefined()
		// A cell outside the range's columns stays where it was.
		expect(inputAt(done.spreadsheet, 'C2')).toBe('outside')
	})

	// Mutant killed: formulas moved without `shiftFormula` (they would read their old row).
	test("a formula moving up reads its own row's cells", () => {
		const s = spreadsheetWith({ A1: '1', B1: 'x', A2: '1', B2: 'x', A3: '2', B3: '=A3*2' })
		const done = removeDuplicateRows(s, 's1', range('A1:B3'), { header: false, columns: [0] }, shownIn(s))
		expect(inputAt(done.spreadsheet, 'B2')).toBe('=A2*2')
	})

	test('nothing to remove gives back the same spreadsheet', () => {
		const s = spreadsheetWith({ A1: 'a', A2: 'b' })
		const done = removeDuplicateRows(s, 's1', range('A1:A2'), { header: false, columns: [0] }, shownIn(s))
		expect(done.spreadsheet).toBe(s)
		expect(done.removed).toBe(0)
		expect(done.remaining).toBe(2)
	})

	test('the notice says how many went and how many remain', () => {
		expect(duplicatesNotice({ removed: 3, remaining: 12 })).toBe('Removed 3 duplicate rows, 12 remain.')
		expect(duplicatesNotice({ removed: 1, remaining: 1 })).toBe('Removed 1 duplicate row, 1 remains.')
		expect(duplicatesNotice({ removed: 0, remaining: 4 })).toBe('No duplicate rows found, 4 remain.')
	})
})

describe('guessing a header row (sort, remove duplicates, column stats)', () => {
	// Mutant killed: the row-count condition dropped (a one-row range would be all header).
	test('text over more rows is a header; a single row is not', () => {
		expect(looksLikeHeader(['Name', null], 3)).toBe(true)
		expect(looksLikeHeader(['Name', null], 1)).toBe(false)
	})

	// Mutant killed: `every` loosened to `some` (a first row holding a number would count).
	test('a first row holding a number is data', () => {
		expect(looksLikeHeader(['Name', 5], 3)).toBe(false)
		expect(looksLikeHeader([true], 3)).toBe(false)
	})
})
