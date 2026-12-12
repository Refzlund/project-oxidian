/*
	Chart cells that call functions: worked out as a calculation at the chart's place would work them
	out (the note's values, its unknowns, its RAND), shown as a gap with the chart's problem marker when
	they fail, and as "working…" while a maths job's answer is still coming. A name no function has
	stays prose, and plain arithmetic of literals stays as written, as before.
*/

import { afterEach, describe, expect, test } from 'bun:test'
import { chartData } from '../drawings/chart-element'
import { mathJobsFixture } from '../math/jobs-fixture'
import { evaluateNote } from '../variables/evaluate'
import type { Resolver } from '../variables/expression'
import { scan } from '../variables/scan'
import { seededSource, withVolatile } from '../variables/volatile'
import { readCell, resolveData, type DataContext, type DataResult } from './resolve-data'

/** A note's values as a chart at its end reads them, through the note's own resolver (unknowns included). */
function noteContext(note: string): DataContext {
	const evaluation = evaluateNote(scan(note), { external: () => ({ error: 'none' }), isThisNote: () => true })
	return { position: note.length, noteText: note, resolverAt: (at) => evaluation.resolverAt(at) }
}

/**
 * @description The rows of a result, failing the test on an error.
 * @returns the table's rows
 */
function rowsOf(result: DataResult) {
	if ('error' in result) throw new Error(result.error)
	return result.table.rows
}

/**
 * @description The problems of a result.
 * @returns each as [row, column, message]
 */
function problemsOf(result: DataResult) {
	if ('error' in result) throw new Error(result.error)
	return result.problems.map((p) => [p.row, p.column, p.message])
}

const values = noteContext('**$A = {1, 2; 3, 4}**\n**$n = 100**\n**$rent = 950**\n**$k = 4**\n**$d = 5 km**\n')

let engine: ReturnType<typeof mathJobsFixture> | undefined
afterEach(() => {
	engine?.dispose()
	engine = undefined
})

describe('a cell that calls a function is worked out', () => {
	test('with and without the note’s values, nested and inside arithmetic', () => {
		const cells = ['SUM(1, 2)', 'DET($A)', 'NEXTPRIME($n)', 'EXACTLY(1/3)', 'ROUND($rent / 7, 1)', '2 * SUM(1, 2)', 'MAX({4, 9, 2})', 'NORM.S.DIST(0)']
		expect(rowsOf(resolveData({ rows: [cells] }, values))).toEqual([[3, -2, 101, 1 / 3, 135.7, 6, 9, 0.5]])
	})

	test('a variable under maths notation is worked out too: a factorial, a root, a conversion', () => {
		const result = rowsOf(resolveData({ rows: [['$k!', '√$k', '$d in m']] }, values))
		expect(result).toEqual([[24, 2, 5000]])
	})

	test('in a Markdown table, at each row’s place', () => {
		const note = [
			'**$n = 10**',
			'',
			'| Item | Value |',
			'| --- | --- |',
			'| Next | NEXTPRIME($n) |',
			'| Sum | SUM(1, 2, 3) |',
			'^data',
			'',
			'**$n = 1000**'
		].join('\n')
		expect(rowsOf(resolveData({ table: 'data' }, noteContext(note)))).toEqual([
			['Item', 'Value'],
			['Next', 11],
			['Sum', 6]
		])
	})

	test('a name no function has, or one not in capitals, is prose; plain arithmetic of literals stays as written', () => {
		// T and N are Sheets functions with one-letter names, always "in capitals": still labels.
		const labels = ['Smith(2020)', 'QTR(1)', 'Q1 (est.)', '10 - 2', '3/4', 'Year(2026)', 'sum(1, 2)', 'T(10)', 'N(0)']
		expect(rowsOf(resolveData({ rows: [labels] }, values))).toEqual([labels])
		// Reading a value, any spelling is worked out, as a cell reading a variable is.
		expect(rowsOf(resolveData({ rows: [['round($rent / 7, 1)']] }, values))).toEqual([[135.7]])
	})

	test('without values (Variables off) a call stays as written, as every expression does', () => {
		expect(rowsOf(resolveData({ rows: [['SUM(1, 2)']] }, { position: 0 }))).toEqual([['SUM(1, 2)']])
	})

	test('an error, or an answer with no number, is a gap with the chart’s problem marker', () => {
		const result = resolveData({ rows: [['SQRT(-4)', 'IMSQRT(-4)', 'SEQUENCE(3)', 'SUM(1, 2)']] }, values)
		expect(rowsOf(result)).toEqual([[null, null, null, 3]])
		const problems = problemsOf(result)
		expect(problems.map(([row, column]) => [row, column])).toEqual([
			[0, 0],
			[0, 1],
			[0, 2]
		])
		expect(problems[1][2]).toContain('Not a number that can be charted')
		expect(problems[2][2]).toContain('list')
	})

	test('an unassigned $x is an unknown to a symbolic function, as in the note; elsewhere it is still an error', () => {
		const result = resolveData({ rows: [['SIMPLIFY($x + $x)', '$x * 2']] }, values)
		const problems = problemsOf(result)
		// Without a maths engine the symbolic function says so: it got as far as asking for its job.
		expect(problems[0][2]).toBe('The maths engine isn’t running.')
		expect(problems[1][2]).toContain('$x')
		expect(problems[1][2]).toContain('not assigned')
		expect(problems[1][2]).not.toBe(problems[0][2])
	})
})

describe('RAND in a cell', () => {
	test('reads the note’s seeded source, so drawing again gives the same numbers', () => {
		const read = (seed: number) => withVolatile(seededSource(seed, new Date(0)), () => rowsOf(resolveData({ rows: [['RAND()', 'RAND()']] }, values)))
		expect(read(7)).toEqual(read(7))
		expect(read(7)).not.toEqual(read(8))
		expect(read(7)[0][0]).not.toBe(read(7)[0][1])
	})

	test('a chart in a drawing reads the source its note gives that chart', () => {
		const context = { ...values, volatileAt: (place: string) => seededSource(place.length, new Date(0)) }
		const chart = { version: 1, data: { rows: [['RAND()']] }, type: 'bar' }
		expect(rowsOf(chartData(chart, context))).toEqual(rowsOf(chartData(chart, context)))
	})
})

describe('a call whose answer is a maths job', () => {
	test('shows the chart’s pending state, not #BUSY! text, and later calls wait for it', async () => {
		engine = mathJobsFixture()
		// (A typed cell may carry spaces around it; it waits all the same.)
		const rows = [['MATHJS.EVALUATE("2")', ' SUM(1, 2)', 'MATHJS.EVALUATE("3")', '7']]
		const first = resolveData({ rows }, values)
		expect(rowsOf(first)).toEqual([[null, null, null, 7]])
		expect(problemsOf(first)).toEqual([0, 1, 2].map((column) => [0, column, 'Working on the answer…']))
		expect(readCell('MATHJS.EVALUATE("2")', values.resolverAt?.(0))).toMatchObject({ value: null, pending: true })

		await engine.answer('2')
		expect(rowsOf(resolveData({ rows }, values))).toEqual([[2, 3, null, 7]])
	})
})
