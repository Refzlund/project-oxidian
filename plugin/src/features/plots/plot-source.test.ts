import { describe, expect, test } from 'bun:test'
import { parsePlotSource, plotBlock } from './plot-source'

describe('parsePlotSource', () => {
	test('reads y = … curves, ranges and the shown y', () => {
		const spec = parsePlotSource('y = SIN($x) * $a\ny = $x^2 - 2\n$x from -5 to 5\ny from -3 to 3')
		expect(spec.curves).toEqual([
			{ kind: 'explicit', y: 'SIN($x) * $a', line: 0, label: 'y = SIN($x) * $a' },
			{ kind: 'explicit', y: '$x^2 - 2', line: 1, label: 'y = $x^2 - 2' }
		])
		expect(spec.ranges.x).toEqual({ from: '-5', to: '5', line: 2 })
		expect(spec.view.y).toEqual({ from: '-3', to: '3', line: 3 })
		expect(spec.view.x).toBeNull()
		expect(spec.problems).toEqual([])
	})

	test('an x = … followed by y = … is one parametric curve', () => {
		const spec = parsePlotSource('x = COS($t)\ny = SIN($t)\n$t from 0 to 2*PI()')
		expect(spec.curves).toEqual([{ kind: 'parametric', x: 'COS($t)', y: 'SIN($t)', line: 0, label: 'x = COS($t), y = SIN($t)' }])
		expect(spec.ranges.t).toEqual({ from: '0', to: '2*PI()', line: 2 })
	})

	test('a lone x = … is a problem, and the rest still reads', () => {
		const spec = parsePlotSource('x = $t\ny from 0 to 1\ny = $x')
		expect(spec.problems.map((p) => p.line)).toEqual([0])
		expect(spec.curves).toEqual([{ kind: 'explicit', y: '$x', line: 2, label: 'y = $x' }])
	})

	test('polar curves, with $θ or $theta for the angle range', () => {
		expect(parsePlotSource('r = 1 + COS($θ)\n$θ from 0 to PI()').ranges.θ).toEqual({ from: '0', to: 'PI()', line: 1 })
		const spec = parsePlotSource('r = $theta\n$theta from 0 to 10')
		expect(spec.curves[0]).toEqual({ kind: 'polar', r: '$theta', line: 0, label: 'r = $theta' })
		expect(spec.ranges.θ?.to).toBe('10')
	})

	test('a range for any other variable is its slider range; escaped dollars read too', () => {
		const spec = parsePlotSource('y = $a*$x\n\\$a from 0 to 10')
		expect(spec.ranges.a).toEqual({ from: '0', to: '10', line: 1 })
	})

	test('marks, title, height and comments', () => {
		const spec = parsePlotSource('# a comment\ntitle: Parabola\nheight: 400\nmark zeros, extremes\nmarks: intersections\ny = $x')
		expect(spec.marks).toEqual(['zeros', 'extremes', 'intersections'])
		expect(spec.title).toBe('Parabola')
		expect(spec.height).toBe(400)
		expect(parsePlotSource('mark all').marks).toEqual(['zeros', 'extremes', 'intersections'])
	})

	test('unreadable lines and words are problems with their line', () => {
		const spec = parsePlotSource('y = $x\nhello there\nmark peaks\nheight: 5\nw from 1 to 2')
		expect(spec.problems.map((p) => p.line)).toEqual([1, 2, 3, 4])
		expect(spec.curves).toHaveLength(1)
	})
})

describe('plotBlock', () => {
	test('fences with three backticks, or more than any run inside', () => {
		expect(plotBlock('y = $x')).toBe('```oxidian-plot\ny = $x\n```')
		expect(plotBlock('title: a ```` b')).toBe('`````oxidian-plot\ntitle: a ```` b\n`````')
	})
})

describe('implicit curves and regions', () => {
	test('one = between two sides is an implicit curve', () => {
		expect(parsePlotSource('$x^2 + $y^2 = 4').curves).toEqual([{ kind: 'implicit', left: '$x^2 + $y^2', right: '4', line: 0, label: '$x^2 + $y^2 = 4' }])
	})

	test('a comparison is a region; a bare y or x at the start means $y or $x', () => {
		expect(parsePlotSource('y < SIN($x)').curves).toEqual([{ kind: 'region', expression: '$y < SIN($x)', line: 0, label: 'y < SIN($x)' }])
		expect(parsePlotSource('$x^2 + $y^2 <= 4').curves[0]).toMatchObject({ kind: 'region', expression: '$x^2 + $y^2 <= 4' })
		expect(parsePlotSource('x >= 1').curves[0]).toMatchObject({ kind: 'region', expression: '$x >= 1' })
	})

	test('y = … and x = … stay curves; two = signs are a problem', () => {
		expect(parsePlotSource('y = $x').curves[0].kind).toBe('explicit')
		expect(parsePlotSource('$x = $y = 1').problems).toHaveLength(1)
	})
})
