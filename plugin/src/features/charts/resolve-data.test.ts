import { describe, expect, test } from 'bun:test'
import { evaluateNote } from '../variables/evaluate'
import type { Resolver, Result } from '../variables/expression'
import { scan } from '../variables/scan'
import { rangeCellLink, readCell, resolveData, type DataContext, type RangeTarget } from './resolve-data'

/** A resolver knowing a few variables and references, the same wherever it is asked. */
const stub: Resolver = {
	variable: (name) => (name === 'rent' ? { value: 950 } : name === 'label' ? { value: 'Rent' } : { error: `No variable $${name}` }),
	reference: (target) => {
		if (target.kind === 'variable') return stub.variable(target.name)
		if (target.name === 'Budget') return { value: 1200 }
		if (target.name === 'List') return { value: [1, 2] }
		return { error: `No property "${target.name}"` }
	}
}

/** A context whose values are `stub`'s. */
const withStub = (extra: Partial<DataContext> = {}): DataContext => ({ position: 0, resolverAt: () => stub, ...extra })

/** The rows of a result, failing the test on an error. */
function rowsOf(result: ReturnType<typeof resolveData>) {
	if ('error' in result) throw new Error(result.error)
	return result.table.rows
}

describe('typed rows', () => {
	test('numbers, text, numeric text and expressions', () => {
		const result = resolveData({ rows: [['Name', 'Value'], ['Rent', '{{$rent}}'], ['Year', '$rent * 12'], ['Text', 'Hello'], ['Numeric', ' 12.5 '], ['Gap', null], ['Sum', '10 - 2']] }, withStub())
		expect(rowsOf(result)).toEqual([
			['Name', 'Value'],
			['Rent', 950],
			['Year', 11400],
			['Text', 'Hello'],
			['Numeric', 12.5],
			['Gap', null],
			['Sum', '10 - 2']
		])
		expect('problems' in result && result.problems).toEqual([])
	})

	test('a cell that cannot be worked out is a gap, and listed', () => {
		const result = resolveData({ rows: [['A', 'B'], ['x', '$missing'], ['y', '{{List}}']] }, withStub())
		expect(rowsOf(result)).toEqual([
			['A', 'B'],
			['x', null],
			['y', null]
		])
		if ('error' in result) throw new Error()
		expect(result.problems.map((p) => [p.row, p.column])).toEqual([
			[1, 1],
			[2, 1]
		])
		expect(result.problems[0].message).toBe('No variable $missing')
		expect(result.problems[1].message).toContain('list')
	})

	test('text with references in it shows their values', () => {
		expect(rowsOf(resolveData({ rows: [['About {{$label}} costs']] }, withStub()))).toEqual([['About Rent costs']])
		expect(rowsOf(resolveData({ rows: [['{{Budget}} kr.']] }, withStub()))).toEqual([[1200]])
	})

	test('without values (Variables off), expressions stay as written', () => {
		expect(rowsOf(resolveData({ rows: [['$rent * 12', '{{$rent}}', '7']] }, { position: 0 }))).toEqual([['$rent * 12', '{{$rent}}', 7]])
	})

	test('values are those assigned ABOVE the block, as a calculation there sees them', () => {
		const note = '**$rent = 900**\n\n```oxidian-chart\n{}\n```\n\n**$rent = 1000**\n'
		const evaluation = evaluateNote(scan(note), { external: () => ({ error: 'none' }), isThisNote: () => true })
		const resolverAt = (at: number): Resolver => ({ variable: (n) => evaluation.valueAt(n, at), reference: (t) => evaluation.resolve(t, at) })
		const block = note.indexOf('```')
		expect(rowsOf(resolveData({ rows: [['Rent', '$rent']] }, { position: block, resolverAt }))).toEqual([['Rent', 900]])
		expect(rowsOf(resolveData({ rows: [['Rent', '{{$rent}}']] }, { position: note.length, resolverAt }))).toEqual([['Rent', 1000]])
	})

	test('a row that is not a list counts as one cell', () => {
		expect(rowsOf(resolveData({ rows: [5 as unknown as (string | number)[]] }, withStub()))).toEqual([[5]])
	})
})

describe('a table in the note', () => {
	const note = ['**$rent = 900**', '', '| Month | Rent \\| total | Share |', '| --- | --- | --- |', '| Jan | $1,250.50 | 12% |', '| Feb | {{$rent}} | \\$5 |', '^costs', '', '**$rent = 1000**', '| Mar | x |'].join('\n')
	const evaluation = evaluateNote(scan(note), { external: () => ({ error: 'none' }), isThisNote: () => true })
	const context: DataContext = { position: note.length, noteText: note, resolverAt: (at) => ({ variable: (n) => evaluation.valueAt(n, at), reference: (t) => evaluation.resolve(t, at) }) }

	test('reads it by block id: numbers loosely, escaped pipes and currency, values at each row', () => {
		expect(rowsOf(resolveData({ table: 'costs' }, context))).toEqual([
			['Month', 'Rent | total', 'Share'],
			['Jan', 1250.5, 12],
			['Feb', 900, 5]
		])
	})

	test('takes the id written as ^id or #^id too', () => {
		expect(rowsOf(resolveData({ table: '#^costs' }, context))).toHaveLength(3)
		expect(rowsOf(resolveData({ table: '^costs' }, context))).toHaveLength(3)
	})

	test('says when there is no such table', () => {
		expect(resolveData({ table: 'nope' }, context)).toEqual({ error: "There's no table with the block id ^nope in this note." })
		expect(resolveData({ table: '' }, context)).toHaveProperty('error')
		expect(resolveData({ table: 'costs' }, { position: 0 })).toHaveProperty('error')
	})
})

describe('a sheet range', () => {
	/** A sheet reader that knows Budget's A1:B3. */
	const readRange = (target: RangeTarget): Result => {
		if (target.note !== 'Budget') return { error: `"${target.note}" isn't a spreadsheet` }
		if (target.cells.text === 'A1') return { value: 7 }
		return {
			value: [
				['Month', 'Cost'],
				['Jan', 3],
				['Feb', { error: '#DIV/0!' }]
			]
		}
	}

	test('reads {{Note:A1:C4}} and Note:A1:C4 through the reader', () => {
		const expected = [
			['Month', 'Cost'],
			['Jan', 3],
			['Feb', null]
		]
		expect(rowsOf(resolveData({ range: '{{Budget:A1:B3}}' }, { position: 0, readRange }))).toEqual(expected)
		expect(rowsOf(resolveData({ range: 'Budget:A1:B3' }, { position: 0, readRange }))).toEqual(expected)
		expect(rowsOf(resolveData({ range: '{{Budget:A1}}' }, { position: 0, readRange }))).toEqual([[7]])
	})

	test('readable errors', () => {
		expect(resolveData({ range: '{{Other:A1:B3}}' }, { position: 0, readRange })).toEqual({ error: `"Other" isn't a spreadsheet` })
		expect(resolveData({ range: '{{Budget:A1:B3}}' }, { position: 0 })).toEqual({ error: "Sheet ranges can't be read here." })
		expect((resolveData({ range: 'A1:C4' }, { position: 0, readRange }) as { error: string }).error).toBe('Name the sheet A1:C4 is in, such as {{Budget:A1:C4}}.')
		expect((resolveData({ range: '{{$rent}}' }, { position: 0, readRange }) as { error: string }).error).toContain("isn't a sheet range")
		expect((resolveData({ range: '' }, { position: 0, readRange }) as { error: string }).error).toContain('Type the range')
	})

	test('a point links to its cell: the range’s corner moved by the table row and column', () => {
		expect(rangeCellLink('{{Budget:B2:D9}}', 0, 0)).toBe('Budget#B2')
		expect(rangeCellLink('Budget:B2:D9', 3, 2)).toBe('Budget#D5')
		expect(rangeCellLink("{{Budget:'Sheet 2'!A1:C4}}", 1, 1)).toBe("Budget#'Sheet 2'!B2")
		expect(rangeCellLink('{{Budget:Data!A1:C4}}', 1, 1)).toBe('Budget#Data!B2')
		expect(rangeCellLink('A1:C4', 0, 0)).toBeNull()
		expect(rangeCellLink('{{$rent}}', 0, 0)).toBeNull()
	})
})

describe('readCell', () => {
	test('booleans and non-finite numbers', () => {
		expect(readCell(true, undefined)).toEqual({ value: true })
		expect(readCell(Number.NaN, undefined)).toEqual({ value: null })
		expect(readCell({}, undefined)).toEqual({ value: null, problem: 'Not a number or text' })
	})

	test('unescapes Markdown escapes in text', () => {
		expect(readCell('a\\*b', undefined)).toEqual({ value: 'a*b' })
	})

	test('a commented cell feeds a chart: its comment anchor and mark are taken off', () => {
		expect(readCell('<oc-k3a9x2m1><o-3>1234.5</o-3></oc-k3a9x2m1>', undefined).value).toBe(1234.5)
		expect(readCell('<oc-k3a9x2m1>Rent</oc-k3a9x2m1>', undefined).value).toBe('Rent')
	})
})

test('a data source with nothing to read', () => {
	expect(resolveData({} as never, { position: 0 })).toEqual({ error: "The chart's data says nowhere to read from." })
})
