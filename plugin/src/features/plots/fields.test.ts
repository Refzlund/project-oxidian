import { describe, expect, test } from 'bun:test'
import { arrowPath, contourLevels, fieldSpacing, heatCells, heatSteps, maxSolutionSteps, rampColor, rampStops, slopeDashes, solutionCurve, valueSpan, vectorArrows, type Frame } from './fields'
import { sampleGrid } from './implicit'
import { compilePlot, plotFigure } from './plot-model'
import { describePlot, gridValue, layoutPlot, nearestPlotHit, plotTooltip } from './plot-layout'
import { parsePlotSource } from './plot-source'
import { WorkLimit } from './work-limit'

/** A frame of `width` × `height` px over x and y from -10 to 10 (y up on screen). */
const frameOf = (width = 400, height = 400, x: [number, number] = [-10, 10], y: [number, number] = [-10, 10]): Frame => ({
	x: 0,
	y: 0,
	width,
	height,
	toScreen: (p) => ({ x: ((p.x - x[0]) / (x[1] - x[0])) * width, y: height - ((p.y - y[0]) / (y[1] - y[0])) * height }),
	toPlane: (p) => ({ x: x[0] + (p.x / width) * (x[1] - x[0]), y: y[0] + ((height - p.y) / height) * (y[1] - y[0]) })
})
const figure = (source: string) => plotFigure(compilePlot(parsePlotSource(source), null))

describe('the colour ramp', () => {
	test('runs from its first stop to its last, clamped', () => {
		expect(rampColor(0)).toBe(rampStops[0])
		expect(rampColor(1)).toBe(rampStops[rampStops.length - 1])
		expect(rampColor(-5)).toBe(rampStops[0])
		expect(rampColor(Number.NaN)).toBe(rampStops[0])
		expect(rampColor(0.5)).toBe(rampStops[4])
	})
})

describe('heat maps', () => {
	test("cells are coloured by their corners' mean, and neighbours of one colour merge", () => {
		// (A plane that rises along x only: every row is the same run of colours.)
		const grid = sampleGrid((x) => x, [0, 4], [0, 2], 4, 2)
		const cells = heatCells(grid, [0, 4])
		expect(cells).toHaveLength(8)
		expect(cells[0]).toEqual({ x: 0, y: 0, width: 1, height: 1, color: rampColor(Math.round((0.5 / 4) * (heatSteps - 1)) / (heatSteps - 1)) })
		const flat = heatCells(sampleGrid(() => 3, [0, 4], [0, 2], 4, 2), [0, 4])
		expect(flat).toEqual([
			{ x: 0, y: 0, width: 4, height: 1, color: flat[0].color },
			{ x: 0, y: 1, width: 4, height: 1, color: flat[0].color }
		])
	})

	test('a cell with a corner that has no value is left out', () => {
		const grid = sampleGrid((x) => (x > 2.5 ? null : x), [0, 4], [0, 1], 4, 1)
		expect(heatCells(grid, [0, 4]).map((c) => [c.x, c.width])).toEqual([
			[0, 1],
			[1, 1]
		])
	})

	test('the span ignores the few values that run off near a pole', () => {
		const grid = sampleGrid((x, y) => 1 / (x * x + y * y), [-1, 1], [-1, 1], 40, 40)
		const [low, high] = valueSpan(grid.values)!
		// (The middle of the values, not the spike of 1/0 near the centre.)
		expect(high).toBeLessThan(100)
		expect(low).toBeLessThan(high)
		expect(valueSpan(new Float64Array([Number.NaN]))).toBeNull()
	})
})

describe('contour levels', () => {
	test('round values strictly inside the span', () => {
		expect(contourLevels([0, 10])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
		expect(contourLevels([-1, 1], 4)).toEqual([-0.5, 0, 0.5])
	})
})

describe('vector fields', () => {
	test('arrows point along the vector on screen, the longest 90 % of the spacing', () => {
		const arrows = vectorArrows((x, y) => ({ x: -y, y: x }), frameOf())
		const lengths = arrows.map((a) => Math.hypot(a.to.x - a.from.x, a.to.y - a.from.y))
		expect(Math.max(...lengths)).toBeCloseTo(fieldSpacing * 0.9, 6)
		for (const a of arrows) {
			// (Screen y runs down: the plane's (−y, x) is (−y, −x) on screen.)
			const along = (a.to.x - a.from.x) * -a.at.y + (a.to.y - a.from.y) * -a.at.x
			expect(along).toBeGreaterThan(0)
		}
	})

	test('a zero, undefined or non-finite vector has no arrow; a field of none draws nothing', () => {
		expect(vectorArrows(() => ({ x: 0, y: 0 }), frameOf())).toEqual([])
		expect(vectorArrows(() => null, frameOf())).toEqual([])
		expect(vectorArrows((x) => (x > 0 ? { x: Infinity, y: 0 } : { x: 1, y: 0 }), frameOf()).every((a) => a.at.x <= 0)).toBe(true)
	})

	test('an arrow has a head, and a tiny one none', () => {
		expect(arrowPath({ from: { x: 0, y: 0 }, to: { x: 20, y: 0 }, at: { x: 0, y: 0 }, vector: { x: 1, y: 0 } }).match(/M/g)).toHaveLength(3)
		expect(arrowPath({ from: { x: 0, y: 0 }, to: { x: 1, y: 0 }, at: { x: 0, y: 0 }, vector: { x: 1, y: 0 } }).match(/M/g)).toHaveLength(1)
	})
})

describe('slope fields', () => {
	test('each dash has the slope on screen, whatever the axes’ units', () => {
		// (x from 0 to 1000 against y from 0 to 1: a slope of 1/1000 is a 45° dash on a square plot.)
		const frame = frameOf(400, 400, [0, 1000], [0, 1])
		const dashes = slopeDashes(() => 0.001, frame)
		for (const d of dashes) {
			expect(Math.abs(d.to.x - d.from.x)).toBeCloseTo(Math.abs(d.to.y - d.from.y), 6)
			expect(Math.hypot(d.to.x - d.from.x, d.to.y - d.from.y)).toBeCloseTo(fieldSpacing * 0.6, 6)
		}
	})

	test('a solution curve follows the equation: dy/dx = y through (0, 1) is e^x', () => {
		const curve = solutionCurve((_, y) => y, { x: 0, y: 1 }, { x: [-2, 2], y: [-1, 8] }, 400)
		const at = (x: number) => curve.reduce((best, p) => (Math.abs(p.x - x) < Math.abs(best.x - x) ? p : best))
		expect(at(1).y).toBeCloseTo(Math.exp(at(1).x), 8)
		expect(at(-1.5).y).toBeCloseTo(Math.exp(at(-1.5).x), 8)
		expect(curve[0].x).toBeLessThan(-2)
	})

	test('it stops where the slope is not defined, and after the most steps', () => {
		const stopped = solutionCurve((x) => (x > 1 ? null : 0), { x: 0, y: 0 }, { x: [-10, 10], y: [-1, 1] }, 400)
		expect(Math.max(...stopped.map((p) => p.x))).toBeLessThanOrEqual(1.05)
		const long = solutionCurve(() => 0, { x: 0, y: 0 }, { x: [-1e9, 1e9], y: [-1, 1] }, 1e9)
		expect(long).toHaveLength(2 * maxSolutionSteps + 1)
		expect(solutionCurve(() => null, { x: 0, y: 0 }, { x: [-1, 1], y: [-1, 1] }, 100)).toEqual([])
	})

	test('it ends when the drawing’s time is up, and says the plot was drawn coarser', () => {
		let ms = 0
		const limit = new WorkLimit(100, () => ms)
		const curve = solutionCurve(() => ((ms += 1), 0), { x: 0, y: 0 }, { x: [-1e9, 1e9], y: [-1, 1] }, 1e9, limit)
		expect(curve.length).toBeLessThan(60)
		expect(limit.coarser).toBe(true)
	})
})

describe('laying fields out', () => {
	test('a heat map fills the plot, keeps room for its colour bar, and the pointer reads its value', () => {
		const layout = layoutPlot(figure('heat $x + $y\nx from 0 to 10\ny from 0 to 10'), { width: 500, height: 400, locale: 'en-US' })
		const [heat] = layout.curves
		expect(heat.shades.length).toBeGreaterThan(10)
		// (One path per colour: a fine, busy map still draws at most heatSteps elements.)
		expect(layoutPlot(figure('heat SIN(3*$x) * COS(3*$y)'), { width: 1200, height: 900 }).curves[0].shades.length).toBeLessThanOrEqual(heatSteps)
		expect(layout.colorBar).not.toBeNull()
		expect(layout.colorBar!.x).toBeGreaterThan(layout.plot.x + layout.plot.width)
		expect(layout.colorBar!.x + layout.colorBar!.width).toBeLessThan(500)
		const hit = nearestPlotHit(layout, layout.plot.x + layout.plot.width / 2, layout.plot.y + layout.plot.height / 2)!
		expect(hit.values![0].name).toBe('value')
		expect(hit.values![0].value).toBeCloseTo(10, 0)
		expect(plotTooltip(layout, hit, 'en-US').rows.map((r) => r.name)).toEqual(['x', 'y', 'value'])
		expect(describePlot(layout, 'en-US')).toContain('Colours run from')
	})

	test("a contour plot draws its levels, each written on its line, and the pointer reads a line's level", () => {
		const layout = layoutPlot(figure('contour $x^2 + $y^2 at 4, 25'), { width: 500, height: 500, locale: 'en-US' })
		const [contour] = layout.curves
		expect(contour.labels.map((l) => l.text)).toEqual(['4', '25'])
		const radii = new Set(contour.points.map((p) => p.values![0].value))
		expect([...radii]).toEqual([4, 25])
		for (const p of contour.points) expect(Math.hypot(p.dataX, p.dataY)).toBeCloseTo(Math.sqrt(p.values![0].value), 1)
		expect(layout.colorBar).toBeNull()
	})

	test('contour labels keep 40 px apart, even where levels crowd together', () => {
		const layout = layoutPlot(figure('contour SIN($x) * COS($y)\nx from -5 to 5\ny from -5 to 5'), { width: 500, height: 400 })
		const labels = layout.curves[0].labels
		expect(labels.length).toBeGreaterThan(3)
		for (const [i, a] of labels.entries()) for (const b of labels.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(40)
	})

	test('a narrow plot has no colour bar, and keeps its width for the map', () => {
		const layout = layoutPlot(figure('heat $x'), { width: 150, height: 300 })
		expect(layout.colorBar).toBeNull()
		expect(layout.plot.x + layout.plot.width).toBeGreaterThan(150 - 40)
	})

	test('slow vector and slope fields are drawn with fewer arrows and dashes within the time, and say so', () => {
		let ms = 0
		const f = figure('vector -$y, $x\ndy/dx = $x')
		const slow = { ...f, curves: f.curves.map((c) => ({ ...c, vector: c.vector && ((x: number, y: number) => ((ms += 5), c.vector!(x, y))), field: c.field && ((x: number, y: number) => ((ms += 5), c.field!(x, y))) })) }
		const limit = new WorkLimit(300, () => ms)
		const layout = layoutPlot(slow, { width: 700, height: 400, limit })
		const full = layoutPlot(f, { width: 700, height: 400 })
		const count = (d: string | null) => (d ?? '').split('M').length
		expect(count(layout.curves[0].strokes)).toBeLessThan(count(full.curves[0].strokes))
		expect(count(layout.curves[1].strokes)).toBeLessThan(count(full.curves[1].strokes))
		expect(layout.notice).toBe('Slow to work out: drawn coarser.')
		expect(ms).toBeLessThan(600)
	})

	test('vector and slope fields draw thin strokes; a slope field its solution curves as lines', () => {
		const layout = layoutPlot(figure('vector -$y, $x\ndy/dx = -$x / $y\nthrough (0, 5)'), { width: 400, height: 400 })
		const [vectors, slopes] = layout.curves
		expect(vectors.strokes).toMatch(/^M/)
		expect(vectors.d).toBe('')
		expect(slopes.strokes).toMatch(/^M/)
		// (dy/dx = -x/y through (0, 5) is the circle of radius 5, until its slope runs vertical.)
		const traced = slopes.points.filter((p) => !p.values)
		expect(traced.length).toBeGreaterThan(50)
		for (const p of traced) if (Math.abs(p.dataX) < 4) expect(Math.hypot(p.dataX, p.dataY)).toBeCloseTo(5, 2)
	})

	test('gridValue reads the nearest corner, and nothing outside the grid', () => {
		const grid = sampleGrid((x, y) => x * 10 + y, [0, 2], [0, 2], 2, 2)
		expect(gridValue(grid, 1.1, 0.9)).toBe(11)
		expect(gridValue(grid, 3, 0)).toBeNull()
	})
})
