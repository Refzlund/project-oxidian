import { describe, expect, test } from 'bun:test'
import type { CellValue } from './model'
import { columnStats, type ColumnCell } from './stats'

/** Cells from values, each showing its value as text. */
const cells = (...values: CellValue[]): ColumnCell[] => values.map((value) => ({ value, shown: value === null ? '' : String(value) }))

describe('column stats', () => {
	// Mutant killed: blanks counted as values (the empty text would count and be "unique").
	test('count and blanks: an empty text is blank, zero is not', () => {
		const stats = columnStats(cells(1, null, '', 0, 'a'))
		expect(stats.count).toBe(3)
		expect(stats.blanks).toBe(2)
	})

	// Mutant killed: unique compared without case (`a` and `A` would be one).
	test('unique values are told apart by what they show, case and all', () => {
		expect(columnStats(cells('a', 'A', 'a', 1, '1')).unique).toBe(3)
	})

	// Mutant killed: only text skipped (TRUE would count as a number and add 1).
	test('sum, average, minimum and maximum are over numbers only', () => {
		const stats = columnStats(cells(4, '5', -2, true, 10))
		expect(stats.numbers).toBe(3)
		expect(stats.sum).toBe(12)
		expect(stats.average).toBe(4)
		expect(stats.min).toBe(-2)
		expect(stats.max).toBe(10)
	})

	test('without numbers there is no average, minimum or maximum', () => {
		const stats = columnStats(cells('a', null))
		expect([stats.average, stats.min, stats.max, stats.sum]).toEqual([null, null, null, 0])
	})

	// Mutant killed: ties broken by last appearance (`>=` for `>` when placing).
	test('the five most common, most first; equally common ones in the order they appear', () => {
		const stats = columnStats(cells('b', 'a', 'c', 'a', 'd', 'e', 'f', 'c', 'a'))
		expect(stats.top).toEqual([
			{ text: 'a', count: 3 },
			{ text: 'c', count: 2 },
			{ text: 'b', count: 1 },
			{ text: 'd', count: 1 },
			{ text: 'e', count: 1 }
		])
		expect(columnStats(cells('x'), 0).top).toEqual([])
	})

	test('100,000 rows take well under a second', () => {
		const many = Array.from({ length: 100_000 }, (_, i): ColumnCell => ({ value: i % 997, shown: String(i % 997) }))
		const started = performance.now()
		const stats = columnStats(many)
		expect(performance.now() - started).toBeLessThan(1000)
		expect(stats.unique).toBe(997)
		expect(stats.top[0]).toEqual({ text: '0', count: 101 })
	})
})
