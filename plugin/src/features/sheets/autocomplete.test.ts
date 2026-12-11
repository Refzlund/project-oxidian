import { describe, expect, test } from 'bun:test'
import { autoCompletion, columnEntries, type ColumnEntry, type EntryReader } from './autocomplete'

/** A column A from top to bottom: a string is text (its input the same), null another value (a number), undefined a blank cell. */
function column(cells: (string | null | undefined)[]): EntryReader {
	return (row, col) => {
		const cell = col === 0 ? cells[row] : undefined
		return typeof cell === 'string' ? { text: cell, input: cell } : cell
	}
}

/** Entries one row apart above the cell, the first nearest, each input as its text. */
const above = (...texts: string[]): ColumnEntry[] => texts.map((text, i) => ({ text, input: text, distance: i + 1, below: false }))

/** The text typing completes to, or null. */
const completes = (typed: string, entries: readonly ColumnEntry[]) => autoCompletion(typed, entries)?.text ?? null

describe('the column block (mutant: the walk not stopping at a blank cell, or skipping one side)', () => {
	test('text entries above and below the cell, up to a blank cell each way', () => {
		const read = column(['Far', undefined, 'Apple', null, 'Pear', undefined, 'Plum', 'Kiwi', undefined, 'Lime'])
		const entries = columnEntries(read, { row: 5, col: 0 }, 100)
		expect(entries).toEqual([
			{ text: 'Pear', input: 'Pear', distance: 1, below: false },
			{ text: 'Apple', input: 'Apple', distance: 3, below: false },
			{ text: 'Plum', input: 'Plum', distance: 1, below: true },
			{ text: 'Kiwi', input: 'Kiwi', distance: 2, below: true }
		])
	})

	test('nothing next to a blank neighbour on both sides', () => {
		expect(columnEntries(column(['Apple', undefined, undefined, undefined, 'Pear']), { row: 2, col: 0 }, 100)).toEqual([])
	})
})

describe('completing (mutant: ambiguity ignored, case folding dropped, or the nearest copy not preferred)', () => {
	test('the start of one entry, in any case, completes to it in its own case', () => {
		expect(completes('ap', above('Apple'))).toBe('Apple')
		expect(completes('APP', above('Apple'))).toBe('Apple')
	})

	test('no completion when nothing starts with the typing, or the typing is the whole entry', () => {
		expect(completes('x', above('Apple'))).toBeNull()
		expect(completes('apple', above('Apple'))).toBeNull()
		expect(completes('pple', above('Apple'))).toBeNull()
	})

	test('two different entries fitting is ambiguous: nothing completes, as in Excel', () => {
		expect(completes('ap', above('Apple', 'Apricot'))).toBeNull()
		expect(completes('apr', above('Apple', 'Apricot'))).toBe('Apricot')
		// "Apple" itself fits "Apple pie" too: still two entries.
		expect(completes('app', above('Apple', 'Apple pie'))).toBeNull()
	})

	test('copies differing only in case are one entry; the nearest gives the case (above wins a tie)', () => {
		const entries: ColumnEntry[] = [
			{ text: 'apple', input: 'apple', distance: 3, below: false },
			{ text: 'APPLE', input: 'APPLE', distance: 1, below: true },
			{ text: 'Apple', input: '**Apple**', distance: 1, below: false }
		]
		expect(completes('a', entries)).toBe('Apple')
		// (The nearest copy's input comes with it: what accepting saves.)
		expect(autoCompletion('a', entries)?.input).toBe('**Apple**')
		expect(completes('a', entries.slice(0, 2))).toBe('APPLE')
	})

	test('never for a formula, forced text, blank typing or several lines', () => {
		for (const typed of ['=a', "'a", ' ', 'a\nb']) expect(completes(typed, above('=apple', "'apple", ' apple', 'a\nbc'))).toBeNull()
	})
})
