import { describe, expect, test } from 'bun:test'
import { dashArray, flowCss, headParts, headTypes, strokeStyles } from './line-style'

describe('line styles', () => {
	test('every pattern but solid has dashes, scaled by the line width', () => {
		for (const s of strokeStyles) expect(dashArray(s.value, 2) === null).toBe(s.value === 'solid')
		expect(dashArray('dashed', 2)).toEqual([8, 6])
		expect(dashArray('dashed', 4)).toEqual([16, 12])
		// Older files' values keep working; unknown ones are solid.
		expect(dashArray('dotted', 2)).toEqual([0.1, 5])
		expect(dashArray('wavy', 2)).toBeNull()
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
