import { describe, expect, test } from 'bun:test'
import { plotMarks } from './marks'
import { compilePlot, plotFigure } from './plot-model'
import { describePlot, layoutPlot, nearestPlotHit, plotTooltip, plotView } from './plot-layout'
import { parsePlotSource } from './plot-source'

const figure = (source: string) => plotFigure(compilePlot(parsePlotSource(source), null))

describe('plotView', () => {
	test("y = … curves show their $x range, and fit y", () => {
		const view = plotView(figure('y = $x^2\n$x from -2 to 2'))
		expect(view.x).toEqual([-2, 2])
		expect(view.y[0]).toBeLessThanOrEqual(0)
		expect(view.y[1]).toBeGreaterThanOrEqual(4)
		expect(view.equal).toBe(false)
	})

	test('a pole does not stretch y', () => {
		const view = plotView(figure('y = TAN($x)\n$x from -5 to 5'))
		expect(view.y[1] - view.y[0]).toBeLessThan(100)
	})

	test('parametric curves fit both axes, at one scale', () => {
		const view = plotView(figure('x = COS($t)\ny = SIN($t)'))
		expect(view.x[0]).toBeLessThan(-0.99)
		expect(view.x[1]).toBeGreaterThan(0.99)
		expect(view.equal).toBe(true)
	})

	test('the block fixes x and y', () => {
		expect(plotView(figure('y = $x\nx from 0 to 1\ny from 5 to 6'))).toMatchObject({ x: [0, 1], y: [5, 6] })
	})
})

describe('layoutPlot', () => {
	test("draws each curve with the charts' axes: ticks, grid and the lines through 0", () => {
		const layout = layoutPlot(figure('y = SIN($x)\ny = $x^2 - 2\n$x from -5 to 5'), { width: 600, height: 300, locale: 'en-US' })
		expect(layout.curves).toHaveLength(2)
		expect(layout.curves.every((c) => c.d.startsWith('M'))).toBe(true)
		expect(layout.xTicks.map((t) => t.text)).toContain('0')
		expect(layout.yTicks.length).toBeGreaterThan(2)
		expect(layout.axisLines).toHaveLength(2)
		expect(layout.view.x).toEqual([-5, 5])
		expect(layout.legend.items.map((i) => i.label)).toEqual(['y = SIN($x)', 'y = $x^2 - 2'])
		expect(layout.message).toBeNull()
	})

	test('one scale for both axes keeps a circle round', () => {
		const layout = layoutPlot(figure('x = COS($t)\ny = SIN($t)'), { width: 600, height: 300 })
		const unitsPerPx = (d: [number, number], px: number) => (d[1] - d[0]) / px
		expect(unitsPerPx(layout.view.x, layout.plot.width)).toBeCloseTo(unitsPerPx(layout.view.y, layout.plot.height), 10)
	})

	test('marks in view are placed and labelled with their coordinates', () => {
		const f = figure('y = $x^2 - 2\n$x from -5 to 5\nmark zeros')
		const marks = plotMarks(f.curves.map((c) => c.y), f.marks, f.curves[0].range)
		const layout = layoutPlot(f, { width: 600, height: 300, marks, locale: 'en-US' })
		expect(layout.marks.map((m) => m.text?.text)).toEqual(['(-1.414, 0)', '(1.414, 0)'])
		expect(describePlot(layout, 'en-US')).toContain('zero at (1.4142, 0)')
	})

	test('says so when there is nothing to plot, or no room', () => {
		expect(layoutPlot(figure(''), { width: 400, height: 300 }).message).toMatch(/Nothing to plot/)
		expect(layoutPlot(figure('y = $x'), { width: 40, height: 30 }).message).toBe('Too small to draw.')
	})
})

describe('hover', () => {
	test('finds the nearest point of a curve, and says its x and y', () => {
		const layout = layoutPlot(figure('y = $x\n$x from -5 to 5\ny from -5 to 5'), { width: 600, height: 300, locale: 'en-US' })
		const { plot } = layout
		const hit = nearestPlotHit(layout, plot.x + plot.width / 2, plot.y + plot.height / 2)!
		expect(hit.dataX).toBeCloseTo(0, 1)
		expect(plotTooltip(layout, hit, 'en-US').title).toBe('y = $x')
		expect(nearestPlotHit(layout, 0, 0)).toBeNull()
	})
})

describe('implicit curves and regions', () => {
	test('a circle alone shows -10 to 10 at one scale, drawn as one line', () => {
		const layout = layoutPlot(figure('$x^2 + $y^2 = 4'), { width: 600, height: 300 })
		expect(layout.curves[0].d.match(/M/g)).toHaveLength(1)
		expect(layout.curves[0].fill).toBeNull()
		const unitsPerPx = (d: [number, number], px: number) => (d[1] - d[0]) / px
		expect(unitsPerPx(layout.view.x, layout.plot.width)).toBeCloseTo(unitsPerPx(layout.view.y, layout.plot.height), 10)
		expect(layout.view.y[0]).toBeCloseTo(-10, 6)
	})

	test('a region is shaded; a strict one has a dashed edge', () => {
		const strict = layoutPlot(figure('y < SIN($x)\nx from -5 to 5\ny from -2 to 2'), { width: 600, height: 300 })
		expect(strict.curves[0].fill).toMatch(/^M/)
		expect(strict.curves[0].dashed).toBe(true)
		expect(layoutPlot(figure('$x^2 + $y^2 <= 4'), { width: 600, height: 300 }).curves[0].dashed).toBe(false)
	})

	test('hovering the edge reads the point', () => {
		const layout = layoutPlot(figure('$x^2 + $y^2 = 4\nx from -3 to 3\ny from -3 to 3'), { width: 400, height: 400 })
		const p = layout.curves[0].points[0]
		const hit = nearestPlotHit(layout, p.x, p.y)!
		expect(Math.hypot(hit.dataX, hit.dataY)).toBeCloseTo(2, 2)
	})
})
