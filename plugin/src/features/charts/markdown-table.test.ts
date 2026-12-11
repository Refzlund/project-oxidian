import { describe, expect, test } from 'bun:test'
import { chartForTable, chartFromTableEdit, findTables, nextTableId, readLooseNumber, splitRow, tableAtLine, tableIds } from './markdown-table'
import { findChartBlocks, parseChartSource } from './block-source'

describe('splitRow', () => {
	test('splits at pipes, with or without the outer ones', () => {
		expect(splitRow('| a | b |')).toEqual(['a', 'b'])
		expect(splitRow('a | b')).toEqual(['a', 'b'])
		expect(splitRow('| a |  |')).toEqual(['a', ''])
	})

	test('keeps escaped pipes in the cell, unescaped', () => {
		expect(splitRow('| [[Note\\|alias]] | {{Picture\\|100}} |')).toEqual(['[[Note|alias]]', '{{Picture|100}}'])
		expect(splitRow('| a \\|')).toEqual(['a |'])
	})
})

describe('readLooseNumber', () => {
	test('reads numbers as people write them in tables', () => {
		expect(readLooseNumber('1,234.5')).toBe(1234.5)
		expect(readLooseNumber('12%')).toBe(12)
		expect(readLooseNumber('$5')).toBe(5)
		expect(readLooseNumber('\\$5')).toBe(5)
		expect(readLooseNumber('-$1,000')).toBe(-1000)
		expect(readLooseNumber('$-3')).toBe(-3)
		expect(readLooseNumber('5 €')).toBe(5)
		expect(readLooseNumber('120 kr.')).toBe(120)
		expect(readLooseNumber('DKK 120')).toBe(120)
		expect(readLooseNumber('(12)')).toBe(-12)
		expect(readLooseNumber('**7**')).toBe(7)
		expect(readLooseNumber('.5')).toBe(0.5)
		expect(readLooseNumber('−4')).toBe(-4)
	})

	test('leaves labels, dates and ambiguous decimals alone', () => {
		for (const text of ['Jan', '', '2026-01-02', '1.234,5', '12,34', '$', '5 5', '1e3', 'A1']) expect(readLooseNumber(text)).toBeNull()
	})
})

const note = [
	'---',
	'| not | a table |',
	'---',
	'Intro',
	'',
	'| Month | Rent | Note |',
	'| --- | ---: | --- |',
	'| Jan | $950 | paid \\| late |',
	'| Feb | {{$rent}} | |',
	'^costs',
	'',
	'```',
	'| a | b |',
	'|---|---|',
	'```',
	'',
	'| x | y |',
	'|---|---|',
	'| 1 | 2 |',
	'',
	'^later',
	'',
	'> | quoted | table |',
	'> |---|---|',
	'',
	'| solo |',
	'| --- |',
	'| 3 |',
	'Heading',
	'---'
].join('\n')

describe('findTables', () => {
	const tables = findTables(note)

	test('finds top-level tables, skipping frontmatter, code and quotes', () => {
		expect(tables.map((t) => t.startLine)).toEqual([5, 16, 25])
		expect(tables[0].rows).toEqual([
			['Month', 'Rent', 'Note'],
			['Jan', '$950', 'paid | late'],
			['Feb', '{{$rent}}', '']
		])
		expect(tables[0].endLine).toBe(8)
		expect(note.slice(tables[0].from, tables[0].to)).toBe(note.split('\n').slice(5, 9).join('\n'))
		expect(note.slice(tables[0].rowOffsets[2]).startsWith('| Feb')).toBe(true)
	})

	test('reads a block id on the next line, or after one blank line', () => {
		expect(tables.map((t) => t.id)).toEqual(['costs', 'later', null])
		expect(tables[0].idLine).toBe(9)
		expect(tables[1].idLine).toBe(20)
		expect(tableIds(tables)).toEqual(['costs', 'later'])
	})

	test('a line under a table without a pipe ends it', () => {
		expect(tables[2].rows).toEqual([['solo'], ['3']])
	})

	test('tableAtLine finds the table of any of its lines', () => {
		expect(tableAtLine(tables, 6)?.id).toBe('costs')
		expect(tableAtLine(tables, 9)).toBeNull()
		expect(tableAtLine(tables, 27)?.startLine).toBe(25)
	})
})

describe('nextTableId', () => {
	test('is the first chart-data-N the note does not use', () => {
		expect(nextTableId('text')).toBe('chart-data-1')
		expect(nextTableId('^chart-data-1\n^chart-data-3')).toBe('chart-data-2')
		expect(nextTableId('^chart-data-10')).toBe('chart-data-1')
	})
})

describe('chartForTable', () => {
	test('the first column labels, every column with numbers a series', () => {
		const chart = chartForTable({ rows: [['Month', 'Rent', 'Note', 'Food'], ['Jan', '1,000', 'x', ''], ['Feb', '{{$rent}}', 'y', '$5']] }, 'costs')
		expect(chart).toEqual({ type: 'column', title: 'Chart', data: { table: 'costs' }, x: 0, series: [{ column: 1 }, { column: 3 }] })
	})

	test('one series names the chart after its header', () => {
		expect(chartForTable({ rows: [['Month', '**Rent**'], ['Jan', '3']] }, 't').title).toBe('Rent')
	})

	test('no number column: no series written (the chart says why)', () => {
		expect(chartForTable({ rows: [['A', 'B'], ['x', 'y']] }, 't').series).toBeUndefined()
	})
})

describe('chartFromTableEdit', () => {
	/** Applies the edit to a text. */
	const apply = (text: string, edit: { at: number; insert: string }) => text.slice(0, edit.at) + edit.insert + text.slice(edit.at)

	test('adds a block id and a chart under a table that has none', () => {
		const text = 'Before\n\n| A | B |\n|---|---|\n| x | 1 |\nAfter'
		const [table] = findTables(text)
		const edit = chartFromTableEdit(text, table)
		expect(edit.id).toBe('chart-data-1')
		const result = apply(text, edit)
		expect(result.startsWith('Before\n\n| A | B |\n|---|---|\n| x | 1 |\n^chart-data-1\n\n```oxidian-chart\n')).toBe(true)
		expect(result.endsWith('```\n\nAfter')).toBe(true)
		const [block] = findChartBlocks(result)
		expect(parseChartSource(block.source)).toEqual({ definition: { title: 'B', type: 'column', data: { table: 'chart-data-1' }, x: 0, series: [{ column: 1 }] } })
		// The table still reads with its new id.
		expect(findTables(result)[0].id).toBe('chart-data-1')
	})

	test('keeps an existing id and puts the chart after it', () => {
		const text = '| A | B |\n|---|---|\n| x | 1 |\n\n^mine\n'
		const [table] = findTables(text)
		const result = apply(text, chartFromTableEdit(text, table))
		expect(result.startsWith('| A | B |\n|---|---|\n| x | 1 |\n\n^mine\n\n```oxidian-chart\n')).toBe(true)
		expect(result).toContain('"data": {"table": "mine"}')
		expect(result.endsWith('```\n')).toBe(true)
	})

	test('a table at the end of the note', () => {
		const text = '| A | B |\n|---|---|\n| x | 1 |'
		const result = apply(text, chartFromTableEdit(text, findTables(text)[0]))
		expect(result.startsWith('| A | B |\n|---|---|\n| x | 1 |\n^chart-data-1\n\n```oxidian-chart\n')).toBe(true)
		expect(result.endsWith('}\n```')).toBe(true)
		expect(findChartBlocks(result)).toHaveLength(1)
	})
})
