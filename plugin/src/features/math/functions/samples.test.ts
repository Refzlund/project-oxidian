/*
	INTERPOLATE, FFT and IFFT: answer tables in `=` formulas (hand-worked values and known transform pairs),
	FFT against mathjs's own `fft` over seeded vectors (every difference explained), and every place the Math
	epic's "Works everywhere" table names: a note, a drawing's text, a spreadsheet's cells, a chart, and what a
	note saves.
*/

import { describe, expect, test } from 'bun:test'
import { strFromU8, unzipSync } from 'fflate'
import { fft as mathjsFft, ifft as mathjsIfft } from 'mathjs'
import { readCell, resolveData } from '../../charts/resolve-data'
import { drawingBlock } from '../../drawings/format'
import type { BoxElement } from '../../drawings/model'
import { drawingValues } from '../../drawings/values'
import { error, near, table } from '../../sheets/engine/functions/answers-table'
import { Workbook } from '../../sheets/engine/workbook'
import { calc, valueOf, workbookWith } from '../../sheets/engine/workbook-fixture'
import { emptySpreadsheet } from '../../sheets/model'
import { writeXlsx } from '../../sheets/xlsx-write'
import { evaluateNote, type NoteContext } from '../../variables/evaluate'
import type { Resolver } from '../../variables/expression'
import { nextVariables } from '../../variables/frontmatter'
import { answerText } from '../../variables/render'
import { scan } from '../../variables/scan'
import { isRich } from '../value'
import { maxTransformLength } from './samples'

table('INTERPOLATE', [
	// The task's example shape, with the data in two columns of a sheet.
	['=INTERPOLATE(A1:A4, B1:B4, 3.5)', 60, { A1: '1', A2: '2', A3: '3', A4: '4', B1: '10', B2: '20', B3: '40', B4: '80' }],
	['=INTERPOLATE({1, 2, 3, 4}, {10, 20, 40, 80}, 2)', 20],
	['=INTERPOLATE({3, 1, 2}, {40, 10, 20}, 2.5)', 30],
	// Past the ends the end lines go on.
	['=INTERPOLATE({1, 2}, {10, 20}, 4)', 40],
	// x as an array: one answer per cell, in its shape.
	['=INTERPOLATE({1, 2, 3}, {1, 4, 9}, {1.5, 2.5})', [[2.5, 6.5]]],
	['=INTERPOLATE({1, 2, 3}, {1, 4, 9}, {1.5; 2.5})', [[2.5], [6.5]]],
	// The polynomial through (0, 1), (1, 3), (2, 7) is x² + x + 1; the natural spline through (0, 0), (1, 1), (2, 0).
	['=INTERPOLATE({0, 1, 2}, {1, 3, 7}, 1.5, "polynomial")', near(4.75, 1e-14)],
	['=INTERPOLATE({0, 1, 2}, {0, 1, 0}, 0.5, "Spline")', near(0.6875, 1e-14)],
	// A blank or text pair is left out, as SLOPE leaves it out; an error is the answer.
	['=INTERPOLATE(A1:A4, B1:B4, 2.5)', 25, { A1: '1', B1: '10', A2: '2', B2: '20', A3: 'gap', B3: '99', A4: '3', B4: '30' }],
	['=INTERPOLATE({1, 2}, {1, NA()}, 1.5)', error('#N/A')],
	// No curve.
	['=INTERPOLATE({1, 1, 2}, {1, 2, 3}, 1.5)', error('#VALUE!')],
	['=INTERPOLATE({1}, {1}, 1)', error('#N/A')],
	['=INTERPOLATE({1, 2}, {1, 2, 3}, 1)', error('#N/A')],
	['=INTERPOLATE({1, 2}, {1, 2}, 1.5, "cubic")', error('#VALUE!')],
	['=INTERPOLATE({1, 2}, {1, 2}, "a")', error('#VALUE!')],
	// The polynomial through 50 points on y = x can't be read near the ends; the spline can.
	['=INTERPOLATE(SEQUENCE(50), SEQUENCE(50), 1.5, "polynomial")', error('#NUM!')],
	['=INTERPOLATE(SEQUENCE(50), SEQUENCE(50), 1.5, "spline")', 1.5],
	['=INTERPOLATE(SEQUENCE(1001), SEQUENCE(1001), 1.5, "polynomial")', error('#NUM!')]
])

/** A spilled answer's cells as [re, im] pairs (a real number with im 0). */
function parts(value: unknown): [number, number][] {
	const cells = Array.isArray(value) ? (value as unknown[][]).flat() : [value]
	return cells.map((cell) => {
		if (typeof cell === 'number') return [cell, 0]
		if (isRich(cell) && cell.kind === 'complex') return [cell.re, cell.im]
		throw new Error(`not a number: ${JSON.stringify(cell)}`)
	})
}

describe('FFT and IFFT', () => {
	test("the task's example and known pairs, exactly", () => {
		expect(calc('=FFT({1, 0, -1, 0})')).toEqual([[0, 2, 0, 2]])
		expect(parts(calc('=FFT({1, 2, 3, 4})'))).toEqual([
			[10, 0],
			[-2, 2],
			[-2, 0],
			[-2, -2]
		])
		expect(calc('=IFFT({0, 2, 0, 2})')).toEqual([[1, 0, -1, 0]])
		expect(calc('=FFT(5)')).toBe(5)
	})

	test('a column answers as a column; the inverse undoes it, for a length that is no power of two', () => {
		const back = calc('=IFFT(FFT({1; 2; 3}))') as number[][]
		expect(back.map((row) => row.length)).toEqual([1, 1, 1])
		expect(back.flat()).toEqual([1, 2, 3].map((v) => expect.closeTo(v, 14)))
	})

	test("it reads what the IM functions read: Sheets' complex text, complex values, a blank as 0", () => {
		expect(parts(calc('=FFT({"1+i", "1-i"})'))).toEqual([
			[2, 0],
			[0, 2]
		])
		expect(parts(calc('=FFT(A1:A2)', { A1: '3', A2: '' }))).toEqual([
			[3, 0],
			[3, 0]
		])
		expect(parts(calc('=FFT(COMPLEX(0, 2))'))).toEqual([[0, 2]])
	})

	test('what it refuses: two dimensions, text, a boolean, and more values than typing allows', () => {
		expect(calc('=FFT({1, 2; 3, 4})')).toMatchObject({ error: '#VALUE!' })
		expect(calc('=FFT({1, "a"})')).toMatchObject({ error: '#NUM!' })
		expect(calc('=FFT({1, TRUE})')).toMatchObject({ error: '#VALUE!' })
		expect(calc(`=FFT(SEQUENCE(${maxTransformLength + 1}))`)).toMatchObject({ error: '#NUM!' })
		expect((calc(`=FFT(SEQUENCE(${maxTransformLength}))`) as unknown[][]).length).toBe(maxTransformLength)
	})
})

describe('FFT against mathjs', () => {
	/** A seeded generator (mulberry32). */
	function seeded(seed: number): () => number {
		let a = seed >>> 0
		return () => {
			a = (a + 0x6d2b79f5) >>> 0
			let t = a
			t = Math.imul(t ^ (t >>> 15), t | 1)
			t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296
		}
	}

	/** mathjs's answer as [re, im] pairs. */
	const theirs = (values: unknown[]) =>
		(values as (number | { re: number; im: number })[]).map((v): [number, number] => (typeof v === 'number' ? [v, 0] : [v.re, v.im]))

	test('agree within 1E−12 of the vector size for every length 1…40; the only differences are rounding', () => {
		// mathjs keeps its rounding noise (measured: FFT({1, 2, 3}) begins 6.000000000000001 − 9.2E−17i, and
		// FFT({1, 2, 3, 4}) ends −1.9999999999999998 − 2i); FFT reduces each angle exactly and sets parts below
		// its accuracy to 0 (6 and −2 there). So the answers differ only below that accuracy.
		const random = seeded(7)
		for (let n = 1; n <= 40; n++) {
			const values = Array.from({ length: n }, () => Math.round((random() * 20 - 10) * 1000) / 1000)
			const mine = parts(calc(`=FFT({${values.join(', ')}})`))
			const scale = Math.sqrt(n) * Math.hypot(...values)
			const ref = theirs(mathjsFft(values) as unknown[])
			for (let k = 0; k < n; k++) {
				expect(Math.abs(mine[k][0] - ref[k][0])).toBeLessThanOrEqual(1e-12 * scale)
				expect(Math.abs(mine[k][1] - ref[k][1])).toBeLessThanOrEqual(1e-12 * scale)
			}
			const back = parts(calc(`=IFFT({${values.join(', ')}})`))
			const refBack = theirs(mathjsIfft(values) as unknown[])
			for (let k = 0; k < n; k++) expect(Math.abs(back[k][0] - refBack[k][0])).toBeLessThanOrEqual(1e-12 * scale)
		}
	})
})

const context: NoteContext = {
	external: (target) => (target.kind === 'property' ? { value: 10 } : { error: 'No such note' }),
	isThisNote: () => false
}

/** Every answer of a note, as shown after its `=`. */
const answers = (note: string) => evaluateNote(scan(note), context).answers.map((a) => ('error' in a.result ? `error: ${a.result.error}` : answerText(a)))

describe('in a note', () => {
	test("the task's examples, a list variable as data, complex numbers in and out", () => {
		const note = [
			'**$xs = {1, 2, 3, 4}**',
			'**$ys = {10, 20, 40, 80}**',
			'INTERPOLATE($xs, $ys, 3.5) =',
			'FFT({1, 0, -1, 0}) =',
			'FFT({1, 2, 3, 4}) =',
			'IFFT(FFT({1 + 1i, 2, 3})) =',
			'IMABS(FFT({1, 0, -1, 0})) ='
		].join('\n')
		expect(answers(note)).toEqual([' 60', ' 0, 2, 0, 2', ' 10, -2 + 2i, -2, -2 - 2i', ' 1 + 1i, 2, 3', ' 0, 2, 0, 2'])
	})
})

describe('in a drawing', () => {
	test("a text box's calculations, sharing the note's variables", () => {
		const box = (id: string, y: number, text: string): BoxElement => ({ id, type: 'text', x: 0, y, w: 100, h: 20, text })
		const note = `**$s = {1, 0, -1, 0}**\n\n${drawingBlock({ version: 1, elements: [box('a', 0, 'FFT($s) ='), box('b', 50, 'INTERPOLATE({0, 10}, {0, 100}, 2.5) =')] })}\n`
		const found = scan(note)
		const values = drawingValues(found.drawings![0], evaluateNote(found, context))
		expect(answerText(values.answers.get('a')![0])).toBe(' 0, 2, 0, 2')
		expect(answerText(values.answers.get('b')![0])).toBe(' 25')
	})
})

describe('in a spreadsheet', () => {
	test('a range in, a spilled array out', () => {
		const book = workbookWith({ A1: '1', A2: '0', A3: '-1', A4: '0', B1: '=FFT(A1:A4)', C1: '=INTERPOLATE({0, 1}, B1:B2, 0.5)' })
		expect([valueOf(book, 'B1'), valueOf(book, 'B2'), valueOf(book, 'B3'), valueOf(book, 'B4')]).toEqual([0, 2, 0, 2])
		// Halfway between B1 = 0 and B2 = 2, which the spectrum spilled.
		expect(valueOf(book, 'C1')).toBe(1)
	})
})

describe('in a chart', () => {
	test("a chart of a sheet range holding a spectrum, and a chart cell reading a note's answer", () => {
		const book = workbookWith({ A1: '=FFT({1, 0, -1, 0})' })
		const spilled = [[valueOf(book, 'A1'), valueOf(book, 'B1'), valueOf(book, 'C1'), valueOf(book, 'D1')]]
		const ranged = resolveData({ range: '{{Budget:A1:D1}}' } as never, { position: 0, readRange: () => ({ value: spilled }) })
		expect('table' in ranged && ranged.table.rows.flat()).toEqual([0, 2, 0, 2])

		const final = evaluateNote(scan('**$v = INTERPOLATE({0, 1}, {0, 10}, 0.25)**'), context).finalValues
		const resolver: Resolver = { variable: (name) => final.get(name) ?? { error: 'none' }, reference: () => ({ error: 'none' }) }
		expect(readCell('$v', resolver).value).toBe(2.5)
	})

	test('a chart cell works the call out itself', () => {
		const evaluation = evaluateNote(scan(''), context)
		const atStart = { position: 0, noteText: '', resolverAt: (at: number) => evaluation.resolverAt(at) }
		const cells = ['INTERPOLATE({0, 1}, {0, 10}, 0.25)', 'INDEX(FFT({1, 0, -1, 0}), 1, 2)', 'INDEX(IFFT({0, 2, 0, 2}), 1, 1)']
		const result = resolveData({ rows: [cells] }, atStart)
		expect('table' in result && result.table.rows).toEqual([[2.5, 2, 1]])
	})
})

describe('saved for other notes', () => {
	test('an interpolated number saves as a number, a real spectrum as a nested list of its one row', () => {
		const final = evaluateNote(scan('**$v = INTERPOLATE({0, 1}, {0, 10}, 0.5)**\n**$s = FFT({1, 0, -1, 0})**'), context).finalValues
		const saved = nextVariables({ variables: undefined, exact: undefined }, final)
		expect(saved?.variables?.$v).toBe(5)
		expect(saved?.variables?.$s).toEqual([[0, 2, 0, 2]])
	})
})

describe('exported to Excel', () => {
	test('every function of this task goes out as its value: Excel has none of them', () => {
		const spreadsheet = emptySpreadsheet()
		const sheet = spreadsheet.sheets[0].sheet
		spreadsheet.cells = [
			{ sheet, cell: 'A1', input: '=MINIMIZE(($x - 2)^2 + 1, $x)' },
			{ sheet, cell: 'A4', input: '=FINDROOT($x^2 - 2, $x, 1)' },
			{ sheet, cell: 'A5', input: '=CURVEFIT($a * $x, $x, $a, {1, 2}, {2, 4})' },
			{ sheet, cell: 'A6', input: '=INTERPOLATE({1, 2}, {10, 20}, 1.5)' },
			{ sheet, cell: 'A7', input: '=FFT({1, 0, -1, 0})' },
			{ sheet, cell: 'A8', input: '=IFFT({0, 2, 0, 2})' }
		]
		const written = writeXlsx(spreadsheet, new Workbook(spreadsheet, undefined, { now: () => new Date(Date.UTC(2026, 11, 12)) }))
		const xml = strFromU8(unzipSync(written.bytes)['xl/worksheets/sheet1.xml'])
		for (const name of ['MINIMIZE', 'FINDROOT', 'CURVEFIT', 'INTERPOLATE', 'FFT', 'IFFT']) expect(xml).not.toContain(name)
		expect(xml).toContain('<v>15</v>')
	})
})
