import { describe, expect, test } from 'bun:test'
import { plotMarks } from './marks'
import { compilePlot, plotFigure, type PlotFigure } from './plot-model'
import { describePlot, layoutPlot } from './plot-layout'
import { parsePlotSource } from './plot-source'
import { sampleCurve } from './sampling'
import { limitNotice, WorkLimit } from './work-limit'

const figure = (source: string) => plotFigure(compilePlot(parsePlotSource(source), null))

/**
 * A clock that moves only when a curve is worked out: `cost` ms per evaluation. So a test can make a curve as
 * slow as one reading a long chain of spreadsheet formulas, and get the same result every run.
 */
function slowClock(cost: number) {
	const clock = { ms: 0, evaluations: 0 }
	const tick = () => {
		clock.ms += cost
		clock.evaluations++
	}
	/** The figure with every curve function ticking the clock. */
	const slowed = (f: PlotFigure): PlotFigure => ({
		...f,
		curves: f.curves.map((c) => ({
			...c,
			point: (t: number) => (tick(), c.point(t)),
			y: c.y && ((x: number) => (tick(), c.y!(x))),
			field: c.field && ((x: number, y: number) => (tick(), c.field!(x, y)))
		}))
	})
	return { clock, slowed, limit: (ms: number) => new WorkLimit(ms, () => clock.ms) }
}

describe('a plot too slow to work out in time', () => {
	test('an implicit curve gets a grid the time allows, and says it is drawn coarser', () => {
		const free = slowClock(0)
		const full = layoutPlot(free.slowed(figure('$x^2 + $y^2 = 4')), { width: 600, height: 400, limit: free.limit(300) })
		expect(full.notice).toBeNull()
		expect(free.clock.evaluations).toBeGreaterThan(20_000)

		// 1 ms an evaluation (a long formula chain): about 300 evaluations, not tens of thousands.
		const slow = slowClock(1)
		const layout = layoutPlot(slow.slowed(figure('$x^2 + $y^2 = 4')), { width: 600, height: 400, limit: slow.limit(300) })
		expect(slow.clock.evaluations).toBeLessThan(600)
		expect(layout.notice).toBe('Slow to work out: drawn coarser.')
		// Coarser, but still the circle.
		expect(layout.curves[0].points.length).toBeGreaterThan(6)
		for (const p of layout.curves[0].points) expect(Math.abs(Math.hypot(p.dataX, p.dataY) - 2)).toBeLessThan(0.5)
		expect(describePlot(layout)).toEndWith('Slow to work out: drawn coarser.')
	})

	test('once time is up, a crossing is placed by the straight line, not looked for along the edge', () => {
		// (TAN's poles make every crossing near an asymptote halve its edge 40 times, if it's looked for.)
		const slow = slowClock(1)
		const layout = layoutPlot(slow.slowed(figure('TAN($x) = $y')), { width: 600, height: 400, limit: slow.limit(300) })
		expect(slow.clock.evaluations).toBeLessThan(600)
		expect(layout.notice).toBe('Slow to work out: drawn coarser.')
	})

	test('a y = … curve stops refining when time is up', () => {
		const wavy = figure('y = SIN(5*$x)\n$x from -5 to 5')
		const free = slowClock(0)
		const full = layoutPlot(free.slowed(wavy), { width: 600, height: 300, limit: free.limit(300) })
		const slow = slowClock(1)
		const layout = layoutPlot(slow.slowed(wavy), { width: 600, height: 300, limit: slow.limit(300) })
		expect(full.notice).toBeNull()
		expect(layout.notice).toBe('Slow to work out: drawn coarser.')
		expect(layout.curves[0].points.length).toBeLessThan(full.curves[0].points.length)
		// (Each of the starting intervals is still drawn.)
		expect(layout.curves[0].points.length).toBeGreaterThanOrEqual(129)
	})

	test('without a limit, sampling is as before', () => {
		const curve = (t: number) => ({ x: t, y: Math.sin(5 * t) })
		const view = { x: [-5, 5] as [number, number], y: [-1.2, 1.2] as [number, number], width: 600, height: 300 }
		const unlimited = sampleCurve(curve, [-5, 5], view)
		const limit = new WorkLimit(1000, () => 0)
		expect(sampleCurve(curve, [-5, 5], view, { limit })).toEqual(unlimited)
		expect(limit.coarser).toBe(false)
	})

	test("marks: a curve whose search runs out of time gets none, not the ones found so far", () => {
		const source = 'y = SIN($x)\ny = COS($x)\n$x from -5 to 5\nmark zeros, intersections'
		const free = slowClock(0)
		const f = free.slowed(figure(source))
		const all = plotMarks(f.curves.map((c) => c.y), f.marks, [-5, 5], free.limit(300))
		expect(all.filter((m) => m.kind === 'zero')).toHaveLength(7)

		const slow = slowClock(0.05)
		const g = slow.slowed(figure(source))
		const limit = slow.limit(300)
		const some = plotMarks(g.curves.map((c) => c.y), g.marks, [-5, 5], limit)
		// The first curve's search fits in 300 ms; the second's doesn't, and the crossings aren't looked for.
		expect(some).toEqual(all.filter((m) => m.kind === 'zero' && m.curve === 0))
		expect(limit.marksLeftOut).toBe(true)
		expect(limitNotice(limit)).toBe('Slow to work out: some marks left out.')
	})

	test('marks: a curve whose extremes were found in time, and zeros not, gets neither', () => {
		// (Extremes take ~2,100 evaluations here and zeros ~2,100 more: time runs out looking for zeros.)
		const slow = slowClock(1)
		const f = slow.slowed(figure('y = $x^3 - 3*$x\n$x from -3 to 3'))
		const limit = slow.limit(3000)
		expect(plotMarks(f.curves.map((c) => c.y), ['zeros', 'extremes'], [-3, 3], limit)).toEqual([])
		expect(limit.marksLeftOut).toBe(true)
		expect(plotMarks(f.curves.map((c) => c.y), ['extremes'], [-3, 3], slow.limit(3000))).toHaveLength(2)
	})

	test('the notice names what was cut', () => {
		const limit = new WorkLimit(1, () => 0)
		expect(limitNotice(limit)).toBeNull()
		expect(limitNotice(undefined)).toBeNull()
		limit.coarser = true
		limit.marksLeftOut = true
		expect(limitNotice(limit)).toBe('Slow to work out: drawn coarser, some marks left out.')
	})
})
