import { describe, expect, test } from 'bun:test'
import { dashArray, edgeLook, flowCss, hasEdges, headParts, headTypes, strokeStyles } from './line-style'
import type { DrawingElement } from './model'

describe('line styles', () => {
	test('every pattern but solid has dashes, scaled by the line width', () => {
		for (const s of strokeStyles) expect(dashArray(s.value, 2) === null).toBe(s.value === 'solid')
		expect(dashArray('dashed', 2)).toEqual([8, 6])
		expect(dashArray('dashed', 4)).toEqual([16, 12])
		// Older files' values keep working; unknown ones are solid.
		expect(dashArray('dotted', 2)).toEqual([0.1, 5])
		expect(dashArray('wavy', 2)).toBeNull()
	})

	test('square edges: dots are square, dashes as long as they look with round ends, and the pattern no longer', () => {
		expect(dashArray('dotted', 4, 'square')).toEqual([4.1, 6])
		expect(dashArray('dashed', 2, 'square')).toEqual([10, 4])
		expect(dashArray('solid', 2, 'square')).toBeNull()
		expect(dashArray('dashed', 2, 'round')).toEqual(dashArray('dashed', 2)!)
		const sum = (list: number[]) => list.reduce((a, b) => a + b, 0)
		for (const { value } of strokeStyles.slice(1)) {
			for (const width of [0.25, 0.5, 1, 2, 4]) {
				const square = dashArray(value, width, 'square')!
				// (The motion runs over one pattern, whatever its edges: `flowCss`.)
				expect(sum(square)).toBeCloseTo(sum(dashArray(value, width)!))
				expect(Math.min(...square)).toBeGreaterThanOrEqual(width)
			}
		}
	})

	test('a line thinner than 1 keeps dots close enough to read as a line; from 1 up, patterns are as they were', () => {
		expect(dashArray('dotted', 0.5)).toEqual([0.1, 1.25])
		expect(dashArray('dotted', 1)).toEqual([0.1, 2.5])
		expect(dashArray('dashed', 0.5)).toEqual([4, 3])
	})

	test('ends and corners: round unless square, and square ends stop at the end point', () => {
		expect(edgeLook({})).toEqual({ cap: 'round', join: 'round' })
		expect(edgeLook({ strokeEdges: 'square' })).toEqual({ cap: 'butt', join: 'miter' })
	})

	test('what has ends or corners to choose for', () => {
		const el = (over: object) => ({ id: 'a', x: 0, y: 0, w: 10, h: 10, points: [[0, 0], [10, 0]], ...over }) as unknown as DrawingElement
		expect([el({ type: 'line' }), el({ type: 'arrow' }), el({ type: 'diamond' }), el({ type: 'ellipse', arcSweep: 90 }), el({ type: 'rectangle', strokeStyle: 'dashed' })].map(hasEdges)).toEqual([true, true, true, true, true])
		expect([el({ type: 'rectangle' }), el({ type: 'ellipse' }), el({ type: 'text' }), el({ type: 'stroke', size: 2, strokeStyle: 'dashed' })].map(hasEdges)).toEqual([false, false, false, false])
	})

	test('moving dashes: one pattern length per cycle, speed and direction from flow', () => {
		expect(flowCss('solid', 2, 3)).toBeUndefined()
		expect(flowCss('dashed', 2, 0)).toBeUndefined()
		expect(flowCss('dashed', 2, undefined)).toBeUndefined()
		const fast = flowCss('dashed', 2, 3)!
		expect(fast).toContain('--oxidian-dash-period: 14px')
		expect(fast).toContain('animation-direction: normal')
		expect(flowCss('dashed', 2, -1)).toContain('animation-direction: reverse')
		// Slower is longer.
		const seconds = (css: string) => Number(/animation-duration: ([\d.]+)s/.exec(css)![1])
		expect(seconds(flowCss('dashed', 2, 1)!)).toBeGreaterThan(seconds(fast))
	})

	test('every end has pieces (but none), and open shapes are filled with the page', () => {
		for (const h of headTypes) expect(headParts(h.value, 10).length === 0).toBe(h.value === 'none')
		expect(headParts('triangle-open', 10)[0].fill).toBe('paper')
		expect(headParts('triangle', 10)[0].fill).toBe('ink')
		expect(headParts('zero-many', 10).map((p) => p.fill)).toEqual(['none', 'paper'])
		expect(headParts('mystery', 10)).toEqual([])
	})
})
