/*
	ODE and DSOLVE in every place the Math epic's "Works everywhere" table names: a note's calculations,
	assignments and `=` formulas, a drawing's texts, a spreadsheet's cells (`differential.test.ts`), a chart's
	cells, and a function plot, which draws an ODE's table as a curve.

	→ NOTE: most use the right-hand-side form (`ODE(SIN($t) - $y, …)`); `D($y, $t) == …` works too, as a
	  `D(…)` inside ODE's and DSOLVE's equations is notation they read, never a call of the calculus D
	  (`derivativeNotation`).
*/

import { describe, expect, test } from 'bun:test'
import { readCell } from '../../charts/resolve-data'
import { drawingBlock } from '../../drawings/format'
import type { BoxElement } from '../../drawings/model'
import { drawingValues } from '../../drawings/values'
import { compilePlot, plotFigure } from '../../plots/plot-model'
import { layoutPlot } from '../../plots/plot-layout'
import { parsePlotSource } from '../../plots/plot-source'
import { answerText } from '../../variables/render'
import { evaluateNote, type NoteContext } from '../../variables/evaluate'
import type { Resolver } from '../../variables/expression'
import { scan } from '../../variables/scan'

const context: NoteContext = { external: () => ({ error: 'No such note' }), isThisNote: () => false }

/** Every answer of a note, as shown after its `=`. */
const answers = (note: string) => evaluateNote(scan(note), context).answers.map(answerText)

describe('in a note', () => {
	test('a table from ODE, and an exact solution from DSOLVE with a note variable for a coefficient', () => {
		const note = ['**$k = -1**', 'ODE(SIN($t) - $y, $y, $t, 0, 1, 2, 2) =', 'DSOLVE($k * $y, $y, $t) =', 'DSOLVE(2 * $y, $y, $t, 0, 3) =', '=DSOLVE(2 * $y, $y, $t, 0, 3)'].join('\n')
		const [table, general, particular, formula] = answers(note)
		const exact = (t: number) => 1.5 * Math.exp(-t) + (Math.sin(t) - Math.cos(t)) / 2
		const shown = table!.match(/^ \{"t", "y"; 0, 1; 1, (\S+); 2, (\S+)\}$/)!
		expect(Number(shown[1])).toBeCloseTo(exact(1), 9)
		expect(Number(shown[2])).toBeCloseTo(exact(2), 9)
		expect(general).toBe(' $C * EXP(-$t)')
		expect(particular).toBe(' 3 * EXP(2 $t)')
		expect(formula).toBe(' = 3 * EXP(2 $t)')
	})

	test('derivatives written as D(…) inside the equations are notation; outside them D is the calculus function', () => {
		const note = ['DSOLVE(D($y, $t) == 2 * $y, $y, $t, 0, 3) =', '=DSOLVE(D($y, $t, 2) == -$y, $y, $t, 0, {1, 0})', 'ODE(D($y, $t) == -$y, $y, $t, 0, 1, 1, 1) =', 'Then D($y, $t) + 1 ='].join('\n')
		const [particular, formula, table] = answers(note)
		expect(particular).toBe(' 3 * EXP(2 $t)')
		expect(formula).toBe(' = COS($t)')
		expect(Number(table!.match(/; 1, (\S+)\}$/)![1])).toBeCloseTo(Math.exp(-1), 9)
		// Outside the equations it is a call of D, which runs in the maths engine (none here; with one,
		// `calculus.test.ts`), and so is a D in another argument: only the equations are notation.
		const results = (line: string) => evaluateNote(scan(line), context).answers.map(({ result }) => result)
		expect(results('Then D($y, $t) + 1 =')).toEqual([{ error: 'The maths engine isn’t running.', code: '#N/A' }])
		expect(results('ODE(-$y, $y, $t, 0, D(1), 1) =')).toEqual([{ error: expect.stringContaining('Wrong number of arguments to D'), code: '#N/A' }])
	})

	test("a bold equation's unknowns are the names it reads from outside, not those ODE or FINDROOT binds", () => {
		const solved = (note: string) => evaluateNote(scan(note), context).answers.map(({ result }) => ('value' in result ? result.value : result))
		// y(e) = e^(−e) is 1/2 at e = ln 2: $e is the one unknown; $y and $t are the ODE's own.
		const [end] = solved('**INDEX(ODE(-$y, $y, $t, 0, 1, $e, 1), 3, 2) = 0.5**\nThen $e =')
		expect(end as number).toBeCloseTo(Math.LN2, 8)
		expect(solved('**FINDROOT($u^2 - $a, $u, 1) = 3**\nThen $a =')).toEqual([9])
		// Outside the ODE, $y is the note's: the equation's unknown.
		const [outside] = solved('**INDEX(ODE(-$y, $y, $t, 0, 1, 1, 1), 3, 2) + $y = 1**\nThen $y =')
		expect(outside as number).toBeCloseTo(1 - Math.exp(-1), 8)
	})

	test("a note's own $t above doesn't fix the variable", () => {
		expect(answers('**$t = 5**\nDSOLVE(2 * $y, $y, $t) =')).toEqual([' $C * EXP(2 $t)'])
	})
})

describe('in a drawing', () => {
	test("a text box's calculation, with the note's variables", () => {
		const box: BoxElement = { id: 'a', type: 'text', x: 0, y: 0, w: 100, h: 20, text: 'DSOLVE($r * $y, $y, $t, 0, 1) =' }
		const found = scan(`**$r = 3**\n\n${drawingBlock({ version: 1, elements: [box] })}\n`)
		const values = drawingValues(found.drawings![0], evaluateNote(found, context))
		expect(answerText(values.answers.get('a')![0])).toBe(' EXP(3 $t)')
	})
})

describe('in a chart', () => {
	const resolver: Resolver = { variable: () => ({ error: 'none' }), reference: () => ({ error: 'none' }) }

	test("a cell working out a value of ODE's table", () => {
		// (Row 4: the header, then t = 0, 1 and 2.)
		const read = readCell('INDEX(ODE(-$y, $y, $t, 0, 1, 2, 2), 4, 2)', resolver)
		expect(read.value).toBeCloseTo(Math.exp(-2), 8)
	})
})

describe('in a function plot', () => {
	test("a y = … line whose value is ODE's table is drawn through its points, and frames the plot", () => {
		const figure = plotFigure(compilePlot(parsePlotSource('y = ODE(SIN($t) - $y, $y, $t, 0, 1, 10, 50)'), null))
		const [curve] = figure.curves
		expect(curve.table).toHaveLength(1)
		expect(curve.table![0]).toHaveLength(51)
		expect(curve.range).toEqual([0, 10])
		const layout = layoutPlot(figure, { width: 500, height: 300 })
		expect(layout.view.x[0]).toBeLessThanOrEqual(0)
		expect(layout.view.x[1]).toBeGreaterThanOrEqual(10)
		expect(layout.curves[0].points).toHaveLength(51)
		expect(layout.curves[0].d.split('M')).toHaveLength(2)
	})

	test("a system's table draws one line per unknown (named other than $x, the plot's own variable)", () => {
		const figure = plotFigure(compilePlot(parsePlotSource('y = ODE({$v; -$u}, {$u, $v}, $t, 0, {1, 0}, 6, 60)'), null))
		expect(figure.curves[0].table).toHaveLength(2)
		const [x, y] = figure.curves[0].table!
		expect(x[30].y).toBeCloseTo(Math.cos(3), 8)
		expect(y[30].y).toBeCloseTo(-Math.sin(3), 8)
	})

	test('a line that uses $x, or whose value is no table, is a curve as before', () => {
		const figure = plotFigure(compilePlot(parsePlotSource('y = $x^2\ny = 3'), null))
		expect(figure.curves.map((c) => c.table)).toEqual([null, null])
		expect(figure.curves[1].y!(5)).toBe(3)
		// Even when the note's $x holds a table: $x is the plot's own, so the line is a curve of it.
		const noteX: Resolver = { variable: (name) => (name === 'x' ? { value: [[0, 1], [1, 2]] } : { error: 'Not assigned' }), reference: () => ({ error: 'No such note' }), calculation: () => ({ error: 'No such note' }) }
		expect(plotFigure(compilePlot(parsePlotSource('y = $x'), noteX)).curves[0].table).toBeNull()
	})
})
