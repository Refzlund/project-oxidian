import { describe, expect, test } from 'bun:test'
import { hoppedD, hopRadius, jumpPaths, type JumpLine } from './jumps'

const line = (id: string, points: [number, number][], jump = false, width = 2): JumpLine => ({ id, points: points.map(([x, y]) => ({ x, y })), jump, width })
/** A horizontal line from (0, 50) to (200, 50), and an upright one crossing it at x 100. */
const across = (jump = false) => line('H', [[0, 50], [200, 50]], jump)
const upright = (jump = false) => line('V', [[100, 0], [100, 100]], jump)

/** A hop as drawn: where it leaves the line, its top, where it comes back, and the curves' control points. */
interface DrawnHop {
	start: number[]
	leave: number[]
	top: number[]
	arrive: number[]
	end: number[]
}
const num = String.raw`-?[\d.]+`
const pt = String.raw`(${num}),(${num})`
const hopPattern = new RegExp(String.raw`L${pt} C${pt} ${pt} ${pt} C${pt} ${pt} ${pt}`, 'g')
/** The hops in a path, each a pair of curves from the line, over the top and back. */
function hopsIn(d: string | undefined): DrawnHop[] {
	return [...(d ?? '').matchAll(hopPattern)].map((m) => {
		const n = m.slice(1).map(Number)
		return { start: n.slice(0, 2), leave: n.slice(2, 4), top: n.slice(6, 8), arrive: n.slice(10, 12), end: n.slice(12, 14) }
	})
}
const round = (n: number) => Math.round(n * 100) / 100
/** How far a hop over a square crossing reaches either side (softened hops are 1.4 times a half-circle). */
const reach = (width = 2) => hopRadius(width) * 1.4

describe('line jumps', () => {
	test('a jumping line hops over a line it crosses, centred on the crossing', () => {
		const paths = jumpPaths([upright(), across(true)])
		const [hop, ...more] = hopsIn(paths.get('H'))
		expect(more).toEqual([])
		expect(hop.start).toEqual([round(100 - reach()), 50])
		expect(hop.end).toEqual([round(100 + reach()), 50])
		expect(hop.top).toEqual([100, 50 - hopRadius(2)])
		expect(paths.get('H')!.startsWith('M0,50 L')).toBe(true)
		expect(paths.get('H')!.endsWith(' L200,50')).toBe(true)
		// The line it crosses stays as it is.
		expect(paths.has('V')).toBe(false)
	})

	test('a hop starts and ends softly: each foot leaves along the line, and the top is level', () => {
		const [hop] = hopsIn(jumpPaths([upright(), across(true)]).get('H'))
		// The first control point is on the line itself (y 50), so the curve sets off along it, not upwards.
		expect(hop.leave[1]).toBe(50)
		expect(hop.leave[0]).toBeGreaterThan(hop.start[0])
		expect(hop.arrive[1]).toBe(50)
		expect(hop.arrive[0]).toBeLessThan(hop.end[0])
	})

	test('lines not set to jump never hop', () => {
		expect(jumpPaths([upright(), across()]).size).toBe(0)
	})

	test('of two jumping lines, only the one drawn later hops', () => {
		const paths = jumpPaths([upright(true), across(true)])
		expect(hopsIn(paths.get('H'))).toHaveLength(1)
		expect(paths.has('V')).toBe(false)
		const reversed = jumpPaths([across(true), upright(true)])
		expect(hopsIn(reversed.get('V'))).toHaveLength(1)
		expect(reversed.has('H')).toBe(false)
	})

	test('a jumping line still hops over a non-jumping line drawn after it', () => {
		expect(hopsIn(jumpPaths([across(true), upright()]).get('H'))).toHaveLength(1)
	})

	test('no hop where the other line only ends on it, or near its own ends', () => {
		// A line ending on H, from above: a T, not a crossing.
		expect(jumpPaths([line('T', [[100, 0], [100, 50]]), across(true)]).size).toBe(0)
		// Crossing H 3 units from its start: no room to hop.
		expect(jumpPaths([line('V', [[3, 0], [3, 100]]), across(true)]).size).toBe(0)
	})

	test('crossings close together make one hop', () => {
		const paths = jumpPaths([line('V1', [[100, 0], [100, 100]]), line('V2', [[106, 0], [106, 100]]), across(true)])
		expect(hopsIn(paths.get('H'))).toHaveLength(1)
	})

	test('hops bulge up on the screen whichever way the line runs', () => {
		const [hop] = hopsIn(jumpPaths([upright(), line('H', [[200, 50], [0, 50]], true)]).get('H'))
		expect(hop.start).toEqual([round(100 + reach()), 50])
		expect(hop.top).toEqual([100, 50 - hopRadius(2)])
		// On an upright line, it bulges left.
		const [side] = hopsIn(jumpPaths([across(), line('V', [[100, 0], [100, 100]], true)]).get('V'))
		expect(side.top).toEqual([100 - hopRadius(2), 50])
	})

	test('a slanted crossing takes a longer hop, at most twice as long', () => {
		// At 45°, the hop reaches 1 / sin 45° as far either side.
		const [slanted] = hopsIn(jumpPaths([line('D', [[50, 0], [150, 100]]), across(true)]).get('H'))
		expect(slanted.start).toEqual([round(100 - reach() / Math.SQRT1_2), 50])
		// Nearly along the line, it stops at twice.
		const [shallow] = hopsIn(jumpPaths([line('D', [[0, 45], [200, 55]]), across(true)]).get('H'))
		expect(shallow.start).toEqual([round(100 - reach() * 2), 50])
		// Either way, it is as high.
		expect(slanted.top[1]).toBe(50 - hopRadius(2))
	})

	test('a hop over a bend in the line is still one hop', () => {
		const d = hoppedD(
			[
				{ x: 0, y: 0 },
				{ x: 50, y: 0 },
				{ x: 50, y: 50 }
			],
			[{ from: 45, to: 55 }],
			8
		)
		expect(hopsIn(d)).toHaveLength(1)
		expect(d.startsWith('M0,0 L45,0 C')).toBe(true)
		expect(d.endsWith('L50,50')).toBe(true)
	})
})
