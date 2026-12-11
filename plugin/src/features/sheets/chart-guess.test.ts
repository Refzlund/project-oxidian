import { describe, expect, test } from 'bun:test'
import { parseRange } from './address'
import { maxRecommendations, recommendCharts } from './chart-guess'
import type { CellValue } from './model'

const range = (text: string) => parseRange(text)!
const types = (values: CellValue[][], isDate?: (column: number) => boolean) => recommendCharts(values, range('A1:C20'), isDate).map((choice) => choice.definition.type)

/** Months with one series of spending. */
const months: CellValue[][] = [['Month', 'Spending'], ['Jan', 3], ['Feb', 4], ['Mar', 2]]

describe('recommended charts', () => {
	test('the guess comes first, then the other types that suit, at most four', () => {
		expect(types(months)).toEqual(['column', 'bar', 'pie', 'line'])
		expect(types(months).length).toBeLessThanOrEqual(maxRecommendations)
	})

	// Mutant killed: the one-series condition on a pie dropped.
	test('a pie only for one series of parts', () => {
		expect(types([['m', 'a', 'b'], ['x', 1, 2], ['y', 3, 4], ['z', 5, 6]])).not.toContain('pie')
		expect(types([['m', 'a'], ['x', 1], ['y', -3], ['z', 5]])).not.toContain('pie')
		expect(types(months)).toContain('pie')
	})

	// Mutant killed: the slice limit dropped (a pie of 13 thin slices would be offered).
	test('no pie past twelve slices', () => {
		const many: CellValue[][] = [['k', 'n'], ...Array.from({ length: 13 }, (_, i): CellValue[] => [`k${i}`, i + 1])]
		expect(types(many)).not.toContain('pie')
		expect(types(many.slice(0, 13))).toContain('pie')
	})

	test('dates suit line, column and area; numbers for labels scatter and line', () => {
		expect(types([['Day', 'Steps'], [46000, 5], [46001, 7]], (c) => c === 0)).toEqual(['line', 'column', 'area'])
		expect(types([['x', 'y'], [1, 2], [2, 4]])).toEqual(['scatter', 'line'])
	})

	// Mutant killed: a lone column given the other types (the list would show for nothing to choose).
	test('one column on its own has only the guess, so Insert chart asks nothing', () => {
		expect(types([['Sales'], [3], [5]])).toEqual(['column'])
	})

	test('a pie shows its legend; the others keep the guess as it was', () => {
		const choices = recommendCharts(months, range('A1:B4'))
		expect(choices[0].definition).toEqual({ title: 'Spending', type: 'column', data: { range: 'A1:B4' }, legend: 'none' })
		expect(choices.find((c) => c.definition.type === 'pie')!.definition.legend).toBeUndefined()
		expect(choices.find((c) => c.definition.type === 'bar')!.definition.legend).toBe('none')
	})
})
