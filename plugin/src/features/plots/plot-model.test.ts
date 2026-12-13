import { describe, expect, test } from 'bun:test'
import type { Resolver } from '../variables/expression'
import { compilePlot, defaultSliderRange, figureKey, plotFigure, plotSliders, tableLines } from './plot-model'
import { parsePlotSource } from './plot-source'

/** A note's values as a resolver: only these variables are assigned. */
const note = (values: Record<string, unknown>): Resolver => ({
	variable: (name) => (name in values ? { value: values[name] } : { error: `$${name} is not assigned above this line` }),
	reference: () => ({ error: 'no references' })
})
const compiled = (source: string, values: Record<string, unknown> = {}) => compilePlot(parsePlotSource(source), note(values))

describe('compilePlot', () => {
	test("finds the note variables the curves use, with the note's values", () => {
		const plot = compiled('y = SIN($x) * $a\ny = $x^2 - $b', { a: 2, b: 'text' })
		expect(plot.variables).toEqual([
			{ name: 'a', noteValue: 2, range: null },
			{ name: 'b', noteValue: null, range: null }
		])
		expect(plot.curves.map((c) => c.color)).toEqual(['accent', 'blue'])
		expect(plot.problems).toEqual([])
	})

	test("a curve's own variable is never a slider, even when the note assigns it", () => {
		const plot = compiled('y = $x * $k\nx = $t\ny = $t\nr = $theta', { x: 3, k: 1 })
		expect(plot.variables.map((v) => v.name)).toEqual(['k'])
	})

	describe('a name a function binds of its own is no slider; what it reads from outside is', () => {
		/** The sliders of a one-line plot. */
		const sliders = (line: string) => compiled(line).variables.map((v) => v.name)

		test('ODE and DSOLVE: the unknowns and variable, not the start, initial values or end', () => {
			expect(sliders('y = ODE(-$k * $y, $y, $t, 0, $a, $e)')).toEqual(['k', 'a', 'e'])
			expect(sliders('y = ODE({$v; -$u}, {$u, $v}, $t, 0, {1, 0}, $e)')).toEqual(['e'])
			expect(sliders('y = DSOLVE($k * $y, $y, $t, 0, $a)')).toEqual(['k', 'a'])
		})

		test('the searches: their variables, not a start or what a constraint compares them with', () => {
			expect(sliders('y = MINIMIZE(($u - $a)^2 + $x, $u, $u >= $b)')).toEqual(['a', 'b'])
			expect(sliders('y = MAXIMIZE(-($u - $a)^2, $u) * $x')).toEqual(['a'])
			expect(sliders('y = FINDROOT($u^2 - $x, $u, $c)')).toEqual(['c'])
			expect(sliders('y = CURVEFIT($p * $u, $u, $p, {1, 2}, {2, 4}) * $x')).toEqual([])
			expect(sliders('y = SUBS($u * $x, $u, $a)')).toEqual(['a'])
		})

		test('the calculus functions: the unknown, not a bound, point, order or degree', () => {
			expect(sliders('y = INTEGRAL($t^2 * $k, $t, 0, $x)')).toEqual(['k'])
			expect(sliders('y = SUMOF($x^$n / $f, $n, 0, $m)')).toEqual(['f', 'm'])
			expect(sliders('y = PRODUCTOF(1 + $x / $n, $n, 1, $m)')).toEqual(['m'])
			expect(sliders('y = D($t^3, $t, 1, $x)')).toEqual([])
			expect(sliders('y = LIMIT(SIN($h * $x) / $h, $h, $p)')).toEqual(['p'])
			expect(sliders('y = TAYLOR(EXP($t * $w), $t, 0, $g) * $x')).toEqual(['w', 'g'])
		})

		test('the unknowns SOLVE, COLLECT and the gradients take', () => {
			expect(sliders('y = SOLVE($u^2 == $a, $u) * $x')).toEqual(['a'])
			expect(sliders('y = COLLECT($u * $x + $u * $b, $u)')).toEqual(['b'])
			expect(sliders('y = INDEX(GRADIENT($u * $v * $a, {$u, $v}), 1, 1) * $x')).toEqual(['a'])
			expect(sliders('y = INDEX(JACOBIAN({$u * $b; $v}, {$u, $v}), 1, 1) * $x')).toEqual(['b'])
			expect(sliders('y = INDEX(HESSIAN($u^2 * $c, $u), 1, 1) * $x')).toEqual(['c'])
		})

		test('nested, and the same name outside the function that binds it', () => {
			expect(sliders('y = MINIMIZE(INTEGRAL($t * $u, $t, 0, 1) - $a * $u, $u) * $x')).toEqual(['a'])
			// Outside the INTEGRAL, $t is the note's: a slider. So is it in a bound, a start or a value, which the
			// function works out where it is written (FINDROOT($u^2 - 2, $u, $u) starts at the note's $u).
			expect(sliders('y = INTEGRAL($t, $t, 0, $x) + $t')).toEqual(['t'])
			expect(sliders('y = INTEGRAL($t, $t, 0, $t) * $x')).toEqual(['t'])
			expect(sliders('y = FINDROOT($u^2 - $x, $u, $u)')).toEqual(['u'])
		})
	})

	test('variables in ranges, and slider ranges, are found too', () => {
		const plot = compiled('y = $x\n$x from -$w to $w\n$c from 0 to 5', { w: 4 })
		expect(plot.variables.map((v) => [v.name, v.range?.to ?? null])).toEqual([
			['w', null],
			['c', '5']
		])
	})

	test('an expression that is not maths, or calls an unknown function, is a problem', () => {
		const plot = compiled('y = $x +\ny = NOPE($x)\ny = $x')
		expect(plot.problems.map((p) => p.line)).toEqual([0, 1])
		expect(plot.curves).toHaveLength(1)
	})
})

describe('plotFigure', () => {
	test('curves see the note value, or the slider when it moved; the note is never asked to change', () => {
		const plot = compiled('y = $a * $x', { a: 2 })
		expect(plotFigure(plot).curves[0].y!(3)).toBe(6)
		expect(plotFigure(plot, { a: 5 }).curves[0].y!(3)).toBe(15)
		// A variable the note doesn't give starts at 1.
		expect(plotFigure(compiled('y = $q * $x')).curves[0].y!(3)).toBe(3)
	})

	test("the curve's own $x wins over the note's $x", () => {
		const figure = plotFigure(compiled('y = $x^2', { x: 10 }))
		expect(figure.curves[0].y!(3)).toBe(9)
	})

	test('ranges are worked out, with the default when absent', () => {
		const figure = plotFigure(compiled('y = $x\n$x from -$w to 2*$w\ny from -1 to 1', { w: 2 }))
		expect(figure.curves[0].range).toEqual([-2, 4])
		expect(figure.view).toEqual({ x: null, y: [-1, 1], z: null })
		expect(plotFigure(compiled('y = $x')).curves[0].range).toEqual([-10, 10])
		expect(plotFigure(compiled('x = $t\ny = $t')).curves[0].range).toEqual([0, 2 * Math.PI])
	})

	test('x from … sets the range of y = … curves when $x has none', () => {
		const figure = plotFigure(compiled('y = $x\nx from 0 to 3'))
		expect(figure.curves[0].range).toEqual([0, 3])
		expect(figure.view.x).toEqual([0, 3])
	})

	test('a range that cannot be worked out is a problem, once, and the default is used', () => {
		const figure = plotFigure(compiled('y = $x\ny = 2*$x\n$x from 1 to "a"'))
		expect(figure.curves[1].range).toEqual([-10, 10])
		expect(figure.problems).toHaveLength(1)
	})

	test('parametric and polar curves', () => {
		const circle = plotFigure(compiled('x = $r*COS($t)\ny = $r*SIN($t)', { r: 2 })).curves[0]
		expect(circle.point(0)).toEqual({ x: 2, y: 0 })
		expect(circle.y).toBeNull()
		const polar = plotFigure(compiled('r = 2\n$θ from 0 to PI()')).curves[0]
		expect(polar.range).toEqual([0, Math.PI])
		const p = polar.point(Math.PI / 2)!
		expect(p.x).toBeCloseTo(0, 12)
		expect(p.y).toBeCloseTo(2, 12)
	})

	test('a curve is undefined where its expression fails (1/0)', () => {
		const curve = plotFigure(compiled('y = 1/$x')).curves[0]
		expect(curve.point(0)).toBeNull()
		expect(curve.point(2)).toEqual({ x: 2, y: 0.5 })
	})
})

describe('defaultSliderRange', () => {
	test('reaches past twice the value, rounded', () => {
		expect(defaultSliderRange(1)).toEqual({ min: -2, max: 2, step: 0.02 })
		expect(defaultSliderRange(3)).toEqual({ min: -10, max: 10, step: 0.1 })
		expect(defaultSliderRange(-50)).toEqual({ min: -100, max: 100, step: 1 })
		expect(defaultSliderRange(0)).toEqual({ min: -1, max: 1, step: 0.01 })
	})
})

describe('plotSliders', () => {
	test("one per note variable, starting at the note's value; moving one changes only the plot", () => {
		const plot = compiled('y = $a * $x', { a: 3 })
		expect(plotSliders(plot)).toEqual([{ name: 'a', value: 3, start: 3, fromNote: true, moved: false, min: -10, max: 10, step: 0.1 }])
		const moved = plotSliders(plot, { a: 7 })[0]
		expect(moved).toMatchObject({ value: 7, start: 3, moved: true })
		// The note's value is untouched: compiling again still reads 3.
		expect(plot.variables[0].noteValue).toBe(3)
	})

	test("a block range is the slider's; without a note value it starts in the middle", () => {
		const plot = compiled('y = $c * $x\n$c from 0 to $top', { top: 4 })
		expect(plotSliders(plot)).toEqual([
			expect.objectContaining({ name: 'c', start: 2, min: 0, max: 4, step: 0.04, fromNote: false }),
			expect.objectContaining({ name: 'top', value: 4, fromNote: true })
		])
	})

	test('the range always takes in the value', () => {
		const slider = plotSliders(compiled('y = $c\n$c from 0 to 1', { c: 5 }))[0]
		expect(slider.max).toBe(5)
	})
})

describe('references', () => {
	test('a curve reads {{…}} references through the note, such as a sheet cell', () => {
		const resolver: Resolver = {
			variable: () => ({ error: 'none' }),
			reference: (target) => (JSON.stringify(target).includes('Budget') ? { value: 3 } : { error: 'unknown' })
		}
		const figure = plotFigure(compilePlot(parsePlotSource('y = {{Budget:B2}} * $x'), resolver))
		expect(figure.curves[0].y!(2)).toBe(6)
	})
})

describe('read once per figure', () => {
	test('a reference is read once, however many samples, and is part of the figure key', () => {
		let reads = 0
		let cell = 3
		const resolver: Resolver = { variable: () => ({ error: 'none' }), reference: () => (reads++, { value: cell }) }
		const plot = compilePlot(parsePlotSource('y = {{Budget:B2}} * $x'), resolver)
		const figure = plotFigure(plot)
		for (let x = 0; x < 100; x++) figure.curves[0].y!(x)
		expect(reads).toBe(1)
		const same = figureKey(plotFigure(plot))
		expect(same).toBe(figureKey(figure))
		cell = 4
		expect(figureKey(plotFigure(plot))).not.toBe(same)
		expect(figureKey(plotFigure(plot, { q: 1 }))).toBe(figureKey(plotFigure(plot)))
	})

	test('a range too wide to draw is a problem', () => {
		const figure = plotFigure(compiled('y = $x\n$x from -10^308 to 10^308'))
		expect(figure.problems.map((p) => p.message)).toEqual(['The range is too wide to draw.'])
		expect(figure.curves[0].range).toEqual([-10, 10])
	})
})

describe('implicit curves and regions', () => {
	test('a field is the difference of the two sides; $y is the plane, not a slider', () => {
		const figure = plotFigure(compiled('$x^2 + $y^2 = $r^2', { r: 2, y: 100 }))
		const curve = figure.curves[0]
		expect(curve.relation).toBe('=')
		expect(curve.field!(2, 0)).toBe(0)
		expect(curve.field!(1, 1)).toBe(-2)
		expect(Object.keys(figure.values)).toEqual(['r'])
	})

	test('a region keeps its comparison', () => {
		const curve = plotFigure(compiled('y < SIN($x)')).curves[0]
		expect(curve.relation).toBe('<')
		expect(curve.field!(0, -1)).toBe(-1)
	})

	test('a region that is not one comparison is a problem', () => {
		expect(compiled('$x <> 1').problems.map((p) => p.message)).toEqual([expect.stringContaining('compares two sides')])
		expect(compiled('$x < 1 < 2').curves).toHaveLength(0)
	})
})

describe('$x in a cell', () => {
	test('is read, and is a problem where there are no cells (a note)', () => {
		const plot = compiled('y = $x\n$x in A2')
		expect(plot.spec.inputs).toEqual({ x: { cell: 'A2', line: 1 } })
		expect(plot.problems.map((p) => p.message)).toEqual(['$x in A2 works in a plot on a spreadsheet, whose cells it reads.'])
	})
})

describe('tableLines', () => {
	test('one line per column after the first, through the rows whose first cell is a number', () => {
		const table = [
			['t', 'y', 'z'],
			[0, 1, 5],
			[1, 2, 'gap'],
			['total', 3, 6],
			[2, 4, 7],
			[3, 8, 8]
		]
		expect(tableLines(table)).toEqual([
			[
				{ x: 0, y: 1 },
				{ x: 1, y: 2 },
				{ x: 2, y: 4 },
				{ x: 3, y: 8 }
			],
			// A cell that isn't a number breaks its line; a stretch of one point draws nothing.
			[
				{ x: 2, y: 7 },
				{ x: 3, y: 8 }
			]
		])
	})

	test('no table: a number, a list, a single row', () => {
		expect(tableLines(3)).toBeNull()
		expect(tableLines([1, 2, 3])).toBeNull()
		expect(tableLines([[0, 1]])).toBeNull()
	})
})

describe('an expression that is no maths', () => {
	test('says why where the grammar knows (a number with a separator), and that it can’t be read otherwise', () => {
		expect(compiled('y = 1,000 + $x').problems).toEqual([{ line: 0, message: '"1,000 + $x": Maths has no thousands separators: write 1000' }])
		expect(compiled('y = )(').problems).toEqual([{ line: 0, message: `")(" isn't maths Oxidian can read.` }])
	})
})
