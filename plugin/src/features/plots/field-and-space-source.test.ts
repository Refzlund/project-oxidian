import { describe, expect, test } from 'bun:test'
import type { Resolver } from '../variables/expression'
import { compilePlot, plotFigure } from './plot-model'
import { parsePlotSource, splitTopLevel } from './plot-source'

/** A note's values as a resolver: only these variables are assigned. */
const note = (values: Record<string, unknown>): Resolver => ({
	variable: (name) => (name in values ? { value: values[name] } : { error: `$${name} is not assigned above this line` }),
	reference: () => ({ error: 'no references' })
})
const compiled = (source: string, values: Record<string, unknown> = {}) => compilePlot(parsePlotSource(source), note(values))

describe('reading field and 3D lines', () => {
	test('contour, heat map, vector field and slope field lines', () => {
		const spec = parsePlotSource('contour $x * $y\ncontour $x^2 + $y^2 at 1, 4, 9\nheatmap SIN($x)\nheat map $y\nvector (-$y, $x)\ndy/dx = $x - $y\nthrough (0, 1), (0, -1)\ny\' = $y')
		expect(spec.problems).toEqual([])
		expect(spec.curves).toEqual([
			{ kind: 'contour', expression: '$x * $y', levels: null, line: 0, label: 'contour $x * $y' },
			{ kind: 'contour', expression: '$x^2 + $y^2', levels: ['1', '4', '9'], line: 1, label: 'contour $x^2 + $y^2 at 1, 4, 9' },
			{ kind: 'heatmap', expression: 'SIN($x)', line: 2, label: 'heatmap SIN($x)' },
			{ kind: 'heatmap', expression: '$y', line: 3, label: 'heat map $y' },
			{ kind: 'vectors', x: '-$y', y: '$x', line: 4, label: 'vector (-$y, $x)' },
			{ kind: 'slopes', slope: '$x - $y', through: [{ x: '0', y: '1', line: 6 }, { x: '0', y: '-1', line: 6 }], line: 5, label: 'dy/dx = $x - $y' },
			{ kind: 'slopes', slope: '$y', through: [], line: 7, label: "y' = $y" }
		])
	})

	test('z = … is a surface; x, y and z lines in a row are one 3D line; z from … is the shown z', () => {
		const spec = parsePlotSource('z = $x * $y\nx = COS($t)\ny = SIN($t)\nz = $t\nz from -1 to 1')
		expect(spec.curves).toEqual([
			{ kind: 'surface', z: '$x * $y', line: 0, label: 'z = $x * $y' },
			{ kind: 'space', x: 'COS($t)', y: 'SIN($t)', z: '$t', line: 1, label: 'x = COS($t), y = SIN($t), z = $t' }
		])
		expect(spec.view.z).toEqual({ from: '-1', to: '1', line: 4 })
	})

	test('a z = … after a line other than a parametric pair, or after a blank line, is a surface of its own', () => {
		expect(parsePlotSource('x = COS($t)\ny = SIN($t)\n$t from 0 to 1\nz = $t').curves.map((c) => c.kind)).toEqual(['parametric', 'surface'])
		expect(parsePlotSource('x = COS($t)\ny = SIN($t)\n\nz = $t').curves.map((c) => c.kind)).toEqual(['parametric', 'surface'])
		expect(parsePlotSource('x = COS($t)\ny = SIN($t)\n# a helix\nz = $t').curves.map((c) => c.kind)).toEqual(['parametric', 'surface'])
	})

	test('unreadable field lines are problems, and the rest still reads', () => {
		const spec = parsePlotSource('vector $x\nthrough (0, 1)\ndy/dx = $x\nthrough 0, 1\ncontour $x at 1,,2\ny = $x')
		expect(spec.problems.map((p) => p.line)).toEqual([0, 1, 3, 4])
		expect(spec.curves.map((c) => c.kind)).toEqual(['slopes', 'explicit'])
	})

	test('splitTopLevel splits at commas outside brackets and quotes', () => {
		expect(splitTopLevel('MAX($x, 1), {{B2}}')).toEqual(['MAX($x, 1)', '{{B2}}'])
		expect(splitTopLevel('"a, b", {1, 2; 3, 4}')).toEqual(['"a, b"', '{1, 2; 3, 4}'])
	})
})

describe('working fields and 3D lines out', () => {
	test("a field's function, a vector field's arrows, and the note's values in levels and points", () => {
		const figure = plotFigure(compiled('contour $x * $y + $a at $a, 2\nvector -$y, $x\ndy/dx = $x - $y\nthrough (0, $a)', { a: 1 }))
		const [contour, vectors, slopes] = figure.curves
		expect(contour.field!(2, 3)).toBe(7)
		expect(contour.levels).toEqual([1, 2])
		expect(vectors.vector!(2, 3)).toEqual({ x: -3, y: 2 })
		expect(slopes.field!(2, 3)).toBe(-1)
		expect(slopes.through).toEqual([{ x: 0, y: 1 }])
		expect(figure.space).toBe(false)
		expect(figure.problems).toEqual([])
	})

	test('a level or point that cannot be worked out is a problem on its line', () => {
		const figure = plotFigure(compiled('contour $x at 1, SQRT(-1)\ndy/dx = $y\nthrough (0, SQRT(-1)), (1, 2)'))
		expect(figure.curves[0].levels).toEqual([1])
		expect(figure.curves[1].through).toEqual([{ x: 1, y: 2 }])
		expect(figure.problems.map((p) => p.line)).toEqual([0, 2])
	})

	test('a surface over x and y, and over u and v; a 3D curve over t', () => {
		const figure = plotFigure(
			compiled('z = $x * $y\n$x from 0 to 2\nx = COS($u) * SIN($v)\ny = SIN($u) * SIN($v)\nz = COS($v)\nx = COS($t)\ny = SIN($t)\nz = $t / $k', { k: 2 })
		)
		const [surface, sphere, helix] = figure.curves
		expect(figure.space).toBe(true)
		expect(surface.surface!(2, 3)).toEqual({ x: 2, y: 3, z: 6 })
		expect(surface.domain).toEqual({ u: [0, 2], v: [-10, 10] })
		expect(sphere.surface!(0, Math.PI / 2)).toEqual({ x: 1, y: 0, z: Math.cos(Math.PI / 2) })
		expect(sphere.domain).toEqual({ u: [0, 2 * Math.PI], v: [0, Math.PI] })
		expect(helix.point3!(Math.PI)).toEqual({ x: -1, y: Math.sin(Math.PI), z: Math.PI / 2 })
		expect(helix.range).toEqual([0, 2 * Math.PI])
	})

	test("a 3D curve's own $t, and a surface's $u and $v, never get sliders", () => {
		expect(compiled('x = $u\ny = $v\nz = $u * $v * $k').variables.map((v) => v.name)).toEqual(['k'])
		expect(compiled('x = $t\ny = $t\nz = $t * $k').variables.map((v) => v.name)).toEqual(['k'])
		expect(compiled('z = $x * $y * $k').variables.map((v) => v.name)).toEqual(['k'])
	})

	test('a plot is 2D or 3D by its first line: a line of the other kind is a problem', () => {
		const flat = compiled('y = $x\nz = $x * $y')
		expect(flat.space).toBe(false)
		expect(flat.curves.map((c) => c.spec.kind)).toEqual(['explicit'])
		expect(flat.problems).toEqual([{ line: 1, message: "This plot is drawn in the plane (line 1), so it can't hold a 3D line: put it in a plot of its own." }])
		const solid = compiled('z = $x * $y\ncontour $x')
		expect(solid.space).toBe(true)
		expect(solid.problems.map((p) => p.line)).toEqual([1])
	})

	test('z from … is the shown z of a 3D plot: its note variables are found, and one that can’t be worked out is a problem', () => {
		expect(plotFigure(compiled('z = $x\nz from -1 to 1')).view).toEqual({ x: null, y: null, z: [-1, 1] })
		expect(compiled('z = $x\nz from -$h to $h').variables.map((v) => v.name)).toEqual(['h'])
		const unreadable = plotFigure(compiled('z = $x\nz from 0 to SQRT(-1)'))
		expect(unreadable.view.z).toBeNull()
		expect(unreadable.problems.map((p) => p.line)).toEqual([1])
	})

	test('z from … in a plot drawn in the plane is a problem', () => {
		expect(compiled('y = $x\nz from 0 to 1').problems).toEqual([{ line: 1, message: 'z from … to … is for a 3D plot: one with a z = … line.' }])
	})

	test("x, y and z lines over $t are a curve even beside a note's own $v, which keeps its slider", () => {
		const plot = compiled('x = COS($t)\ny = SIN($t)\nz = $v * $t', { v: 2 })
		expect(plot.curves[0].parameters).toEqual(['t'])
		expect(plot.variables.map((v) => v.name)).toEqual(['v'])
		expect(plotFigure(plot).curves[0].point3!(1)!.z).toBe(2)
	})

	test('a level that isn’t maths is one problem, not two', () => {
		const figure = plotFigure(compiled('contour $x at 1, 2 +'))
		expect(figure.curves[0].levels).toEqual([1])
		expect(compiled('contour $x at 1, 2 +').problems).toHaveLength(1)
		expect(figure.problems).toEqual([])
	})
})
