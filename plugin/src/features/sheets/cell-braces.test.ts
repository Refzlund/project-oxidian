import { describe, expect, test } from 'bun:test'
import { expressionAt, splitInput } from './engine/input'
import { cellBraceKey, cellBraceQuery, cellBraceSources, cellVariables, type NamedCellSource } from './cell-braces'

/** The query at the `|` in `marked`. */
const queryAt = (marked: string) => cellBraceQuery(marked.replace('|', ''), marked.indexOf('|'))

describe('a cell kept as text', () => {
	test('a `\'` cell pairs and lists nothing', () => {
		expect(cellBraceKey("'{", 2, 2, '{')).toBeNull()
		expect(cellBraceKey("'{{$x}}", 4, 4, '}')).toBeNull()
		expect(cellBraceKey("'{{}}", 3, 3, 'Backspace')).toBeNull()
		expect(queryAt("'{{|}}")).toBeNull()
		expect(queryAt("**'Total {{$to|}}**")).toBeNull()
	})

	test('by the very rule a cell is read by: kept as text exactly where `splitInput` keeps it so', () => {
		// (` '{{=1}}`, a space first, is calculated, so its braces pair; `**'{{=1}}**` is kept as text.)
		for (const input of ["'{{=1}}", " '{{=1}}", "**'{{=1}}**", '{{=1}}', "a '{{=1}}"]) {
			const kept = splitInput(input).kind === 'literal'
			expect({ input, pairs: cellBraceKey(input, input.indexOf('}}'), input.indexOf('}}'), '}') !== null }).toEqual({ input, pairs: !kept })
		}
	})

	test('other cells pair', () => {
		expect(cellBraceKey('Total {', 7, 7, '{')).toEqual({ from: 7, to: 7, insert: '{}}', caret: 8, caretEnd: 8 })
	})
})

describe('a `{{` in a formula', () => {
	test('is a reference there: only properties are offered', () => {
		const at = queryAt('=SUM({{|}})')!
		expect(at.inFormula).toBe(true)
		const variables = [{ name: 'x', value: '1' }]
		const properties = [{ name: 'Location', value: 'Copenhagen' }]
		expect(cellBraceSources(at, variables, properties)).toEqual({ calculations: false, variables: [], properties })
	})

	test('in a cell’s text everything is offered; in a calculation’s reference no calculation', () => {
		const variables = [{ name: 'x', value: '1' }]
		expect(cellBraceSources(queryAt('Total: {{|}}')!, variables, [])).toEqual({ calculations: true, variables, properties: [] })
		expect(queryAt('{{=SUM({{|}})}}')?.inFormula).toBe(true)
	})
})

describe('the variables a cell reads', () => {
	const named: NamedCellSource[] = [
		{ name: 'total', value: '6', sheetId: 's1', row: 0, col: 0 },
		{ name: 'tax', value: '0.25', sheetId: 's2', row: 0, col: 0 }
	]

	test('the named cells of every tab, then the note’s variables above the block', () => {
		expect(cellVariables(named, null, [{ name: 'price', value: '10' }])).toEqual([
			{ name: 'total', value: '6' },
			{ name: 'tax', value: '0.25' },
			{ name: 'price', value: '10' }
		])
	})

	test('not the cell being typed in, which can’t read itself (the same address on another tab still counts)', () => {
		expect(cellVariables(named, { sheetId: 's1', row: 0, col: 0 }, []).map((v) => v.name)).toEqual(['tax'])
	})

	test('a named cell hides the note’s variable of the same name, as the sheet reads its own first', () => {
		expect(cellVariables(named, null, [{ name: 'total', value: '99' }])).toEqual([
			{ name: 'total', value: '6' },
			{ name: 'tax', value: '0.25' }
		])
	})
})

describe('the expression typed in a cell after a `{{…}}` inside it', () => {
	test('is still the calculation’s, so function help and pointing go on (nesting counts)', () => {
		const text = 'Total {{=SUM({{$a}}, '
		expect(expressionAt(text, text.length)).toEqual({ start: 9, end: text.length })
		expect(expressionAt('Total {{=SUM({{Bu', 17)).toBeNull()
	})
})
