import { describe, expect, test } from 'bun:test'
import type { ChartDefinition, ChartTable } from './definition'
import { clampZoom, fontSize, layoutChart, layoutLegend, legendRow, type ChartLayout, type LegendEntry, type TextMark } from './layout'
import { textWidth } from './scales'
import { resolveChart, type ResolvedChart } from './series'

const rows = [
	['Month', 'Sales', 'Costs'],
	['Jan', 3, 2],
	['Feb', 5, null],
	['Mar', 2, 4]
]

/** A resolved chart over `rows` (or another table), asserting it resolves. */
function chartOf(extra: Partial<ChartDefinition> = {}, table: ChartTable = { rows }): ResolvedChart {
	const result = resolveChart({ type: 'column', data: { rows: [] }, ...extra }, table)
	if (result.kind === 'error') throw new Error(result.message)
	return result
}

/** Lays out at 400 × 300 in English unless told otherwise. */
const layoutOf = (chart: ResolvedChart, extra: Partial<Parameters<typeof layoutChart>[1]> = {}): ChartLayout => layoutChart(chart, { width: 400, height: 300, locale: 'en-US', ...extra })

/** Whether two labels along an x axis overlap, by the same estimate the layout uses. */
const overlapX = (a: TextMark, b: TextMark) => Math.abs(a.x - b.x) < (textWidth(a.text, fontSize) + textWidth(b.text, fontSize)) / 2

/** Whether every mark sits inside the box. */
function insideBox(layout: ChartLayout) {
	const { plot, width, height } = layout
	expect(plot.x).toBeGreaterThanOrEqual(0)
	expect(plot.y).toBeGreaterThanOrEqual(0)
	expect(plot.x + plot.width).toBeLessThanOrEqual(width)
	expect(plot.y + plot.height).toBeLessThanOrEqual(height)
}

describe('layoutLegend', () => {
	const entries = (n: number, label = 'Series'): LegendEntry[] => Array.from({ length: n }, (_, i) => ({ key: i, label: `${label} ${i + 1}`, color: 'accent', marker: null, hidden: false }))
	const area = { x: 0, y: 0, width: 300, height: 200 }

	test('none takes no room', () => {
		const legend = layoutLegend(entries(3), area, 'none')
		expect(legend.items).toEqual([])
		expect(legend.rect.height).toBe(0)
	})

	test('bottom: one centred row when it fits, at the bottom of the area', () => {
		const legend = layoutLegend(entries(2), area, 'bottom')
		expect(legend.items.map((i) => i.y)).toEqual([200 - legendRow, 200 - legendRow])
		const left = legend.items[0].x
		const right = legend.items[1].x + legend.items[1].width
		expect(left).toBeCloseTo(300 - right)
	})

	test('top: rows wrap, and no row runs past the width', () => {
		const legend = layoutLegend(entries(8, 'Long series'), { ...area, height: 400 }, 'top')
		const rowsY = [...new Set(legend.items.map((i) => i.y))]
		expect(rowsY.length).toBeGreaterThan(1)
		expect(rowsY[0]).toBe(0)
		for (const item of legend.items) expect(item.x + item.width).toBeLessThanOrEqual(300 + 0.001)
		expect(legend.items.length).toBe(8)
		expect(legend.more).toBeNull()
	})

	test('too many entries: the rest are counted in "+N more"', () => {
		const legend = layoutLegend(entries(40, 'Long series'), area, 'bottom')
		expect(legend.more?.text).toBe(`+${40 - legend.items.length} more`)
		expect(legend.rect.height).toBeLessThanOrEqual(200 * 0.3)
	})

	test('right: a column at the right edge, narrowed with ellipses', () => {
		const legend = layoutLegend(entries(3, 'A very long series name indeed'), { ...area, width: 400 }, 'right')
		expect(legend.position).toBe('right')
		for (const item of legend.items) {
			expect(item.x).toBe(400 - legend.rect.width)
			expect(item.text.endsWith('…')).toBe(true)
		}
	})

	test('right falls back to bottom in a narrow box', () => {
		expect(layoutLegend(entries(2), { ...area, width: 200 }, 'right').position).toBe('bottom')
	})

	test('long labels are shortened to fit the width', () => {
		const legend = layoutLegend(entries(1, 'x'.repeat(200)), area, 'bottom')
		expect(legend.items[0].text.endsWith('…')).toBe(true)
		expect(legend.items[0].width).toBeLessThanOrEqual(300)
	})
})

describe('layoutChart: columns and bars', () => {
	test('grouped columns: one per value, side by side, growing from zero', () => {
		const layout = layoutOf(chartOf())
		// Feb's Costs is a gap: no bar.
		expect(layout.bars.length).toBe(5)
		const jan = layout.bars.filter((b) => b.index === 0)
		expect(jan.map((b) => b.series)).toEqual([0, 1])
		expect(jan[0].x + jan[0].width).toBeLessThanOrEqual(jan[1].x)
		const baseline = layout.axisLines[0].y1
		for (const bar of layout.bars) expect(bar.y + bar.height).toBeCloseTo(baseline)
		expect(layout.categoryAxis).toBe('x')
		expect(layout.zoom).toBeNull()
		insideBox(layout)
	})

	test('a taller value makes a taller column', () => {
		const layout = layoutOf(chartOf())
		const sales = layout.bars.filter((b) => b.series === 0)
		expect(sales[1].height).toBeGreaterThan(sales[0].height)
	})

	test('stacked columns sit on each other, one per row', () => {
		const layout = layoutOf(chartOf({ stacked: true }))
		const [sales, costs] = layout.bars.filter((b) => b.index === 0)
		expect(sales.x).toBe(costs.x)
		expect(sales.width).toBe(costs.width)
		expect(costs.y + costs.height).toBeCloseTo(sales.y)
		// The axis reaches the stack's top: 3 + 2 at Jan, 2 + 4 at Mar.
		expect(layout.yTicks.at(-1)?.text).toBe('6')
	})

	test('negative values grow down from the zero line', () => {
		const layout = layoutOf(chartOf({}, { rows: [['k', 'v'], ['a', 4], ['b', -2]] }))
		const zero = layout.axisLines[0].y1
		const [up, down] = layout.bars
		expect(up.y + up.height).toBeCloseTo(zero)
		expect(down.y).toBeCloseTo(zero)
	})

	test('horizontal bars: rows down the left, values along the bottom', () => {
		const layout = layoutOf(chartOf({ type: 'bar' }))
		expect(layout.categoryAxis).toBe('y')
		expect(layout.yTicks.map((t) => t.text)).toEqual(['Jan', 'Feb', 'Mar'])
		expect(layout.xTicks[0].text).toBe('0')
		const zero = layout.axisLines[0].x1
		for (const bar of layout.bars) expect(bar.x).toBeCloseTo(zero)
		insideBox(layout)
	})

	test('hiding a series removes its bars and closes the group', () => {
		const layout = layoutOf(chartOf(), { hidden: new Set([1]) })
		expect(layout.bars.every((b) => b.series === 0)).toBe(true)
		const all = layoutOf(chartOf())
		expect(layout.bars[0].width).toBeGreaterThan(all.bars[0].width)
	})

	test('every series hidden: a message, and the legend stays so they can be shown again', () => {
		const layout = layoutOf(chartOf(), { hidden: new Set([0, 1]) })
		expect(layout.message).toBe('Every series is hidden.')
		expect(layout.bars).toEqual([])
		expect(layout.legend.items.every((i) => i.hidden)).toBe(true)
	})

	test('data labels: above columns, beside bars', () => {
		const columns = layoutOf(chartOf({ labels: true }))
		expect(columns.dataLabels.map((l) => l.text)).toEqual(['3', '5', '2', '2', '4'])
		expect(columns.dataLabels[0].y).toBeLessThan(columns.bars[0].y)
		const bars = layoutOf(chartOf({ type: 'bar', labels: true }))
		expect(bars.dataLabels[0].x).toBeGreaterThan(bars.bars[0].x + bars.bars[0].width)
		expect(bars.dataLabels[0].anchor).toBe('start')
	})

	test('with labels on, the longest bar and the tallest column still have room for theirs', () => {
		// 6000 is exactly the axis' end, so only the reserved room keeps the label in.
		const table = { rows: [['k', 'v'], ['a', 6000], ['b', 2000]] }
		const bars = layoutOf(chartOf({ type: 'bar', labels: true }, table))
		const longest = bars.dataLabels[0]
		expect(longest.anchor).toBe('start')
		expect(longest.x + textWidth(longest.text, fontSize)).toBeLessThanOrEqual(400)
		const columns = layoutOf(chartOf({ labels: true }, table))
		const tallest = columns.dataLabels[0]
		expect(tallest.y).toBeLessThan(columns.bars[0].y)
		expect(tallest.y - fontSize / 2).toBeGreaterThanOrEqual(0)
	})

	test('a negative bar whose label would run into the row labels puts it past the zero line instead', () => {
		const layout = layoutOf(chartOf({ type: 'bar', labels: true }, { rows: [['k', 'v'], ['a', 5000], ['b', -1800]] }))
		const negative = layout.bars.find((b) => b.value < 0)!
		const label = layout.dataLabels[1]
		expect(label.anchor).toBe('start')
		expect(label.x).toBeGreaterThan(negative.x + negative.width)
		for (const l of layout.dataLabels) expect(l.anchor === 'end' ? l.x - textWidth(l.text, fontSize) : l.x).toBeGreaterThanOrEqual(layout.plot.x)
	})

	test('a short negative column keeps its label below it', () => {
		const layout = layoutOf(chartOf({ labels: true }, { rows: [['k', 'v'], ['a', 5000], ['b', -500]] }))
		const negative = layout.bars.find((b) => b.value < 0)!
		expect(layout.dataLabels[1].y).toBeGreaterThan(negative.y + negative.height)
	})

	test('the sheet format labels the value axis and data labels', () => {
		const layout = layoutOf(chartOf({ labels: true }, { rows, format: (v) => `$${v}` }))
		expect(layout.yTicks[0].text).toBe('$0')
		expect(layout.dataLabels[0].text).toBe('$3')
	})

	test('thousands are grouped on the axis, and the margin grows to fit them', () => {
		const big = layoutOf(chartOf({}, { rows: [['k', 'v'], ['a', 1200000], ['b', 3400000]] }))
		const small = layoutOf(chartOf())
		expect(big.yTicks.at(-1)?.text).toBe('3,500,000')
		expect(big.plot.x).toBeGreaterThan(small.plot.x)
		expect(big.plot.x).toBeGreaterThan(textWidth('3,500,000', fontSize))
	})
})

describe('layoutChart: parts and room', () => {
	test('the title sits above the plot', () => {
		const layout = layoutOf(chartOf({ title: 'Spending' }))
		expect(layout.title?.text).toBe('Spending')
		expect(layout.title!.y).toBeLessThan(layout.plot.y)
	})

	test('axis titles by side; dropped in small boxes', () => {
		const layout = layoutOf(chartOf({ axes: { x: 'Month', y: 'Euros' } }))
		expect(layout.xTitle?.text).toBe('Month')
		expect(layout.yTitle?.rotate).toBe(-90)
		expect(layout.xTitle!.y).toBeGreaterThan(layout.plot.y + layout.plot.height)
		const tiny = layoutOf(chartOf({ axes: { x: 'Month', y: 'Euros' } }), { width: 160, height: 120 })
		expect(tiny.xTitle).toBeNull()
		expect(tiny.yTitle).toBeNull()
	})

	test('the legend takes room from the plot on its side', () => {
		const bottom = layoutOf(chartOf())
		const top = layoutOf(chartOf({ legend: 'top' }))
		const right = layoutOf(chartOf({ legend: 'right' }))
		const none = layoutOf(chartOf({ legend: 'none' }))
		expect(top.plot.y).toBeGreaterThan(none.plot.y)
		expect(bottom.plot.y + bottom.plot.height).toBeLessThan(none.plot.y + none.plot.height)
		expect(right.plot.x + right.plot.width).toBeLessThan(none.plot.x + none.plot.width)
		expect(none.legend.items).toEqual([])
	})

	test('x labels thin out rather than overlap in a small box', () => {
		const many = { rows: [['Day', 'v'], ...Array.from({ length: 60 }, (_, i) => [`Day ${i + 1}`, i])] }
		for (const width of [200, 400, 800]) {
			const layout = layoutOf(chartOf({}, many), { width })
			expect(layout.xTicks.length).toBeGreaterThan(0)
			expect(layout.xTicks.length).toBeLessThan(60)
			for (let i = 1; i < layout.xTicks.length; i++) expect(overlapX(layout.xTicks[i - 1], layout.xTicks[i])).toBe(false)
			for (const tick of layout.xTicks) {
				expect(tick.x - textWidth(tick.text, fontSize) / 2).toBeGreaterThanOrEqual(-0.001)
				expect(tick.x + textWidth(tick.text, fontSize) / 2).toBeLessThanOrEqual(width + 0.001)
			}
		}
	})

	test('bottom labels sit clear of the lowest left label, even where the first row is on the plot edge', () => {
		for (const type of ['line', 'column', 'scatter'] as const) {
			const table = type === 'scatter' ? { rows: [['x', 'y'], [1, -2000], [5, 6000]] } : { rows: [['k', 'v'], ['January', -2000], ['May', 6000]] }
			const layout = layoutOf(chartOf({ type }, table))
			const lowest = Math.max(...layout.yTicks.map((t) => t.y))
			for (const t of layout.xTicks) expect(t.y - fontSize / 2).toBeGreaterThanOrEqual(lowest + fontSize / 2)
		}
	})

	test('a box too small to draw in says so', () => {
		const layout = layoutOf(chartOf({ title: 'T' }), { width: 50, height: 40 })
		expect(layout.message).toBe('Too small to draw.')
		expect(layout.bars).toEqual([])
	})
})

describe('layoutChart: lines, areas and combos', () => {
	test('lines: one path per series, broken at gaps, with a point per value', () => {
		const layout = layoutOf(chartOf({ type: 'line' }))
		expect(layout.lines.length).toBe(2)
		expect(layout.lines[1].d.match(/M/g)?.length).toBe(2)
		expect(layout.points.length).toBe(5)
		expect(layout.points.every((p) => p.shown)).toBe(true)
		// Different marker shapes, so series differ by more than colour.
		expect(layout.points.find((p) => p.series === 0)!.marker).not.toBe(layout.points.find((p) => p.series === 1)!.marker)
		expect(layout.zoom?.full).toEqual([0, 2])
	})

	test('line axes need not start at zero', () => {
		const layout = layoutOf(chartOf({ type: 'line' }, { rows: [['k', 'v'], ['a', 100], ['b', 104]] }))
		expect(Number(layout.yTicks[0].text)).toBeGreaterThan(0)
	})

	test('markers are left out where points crowd, but every point can still be picked', () => {
		const dense = { rows: [['k', 'v'], ...Array.from({ length: 300 }, (_, i) => [`${i}`, Math.sin(i)])] }
		const layout = layoutOf(chartOf({ type: 'line' }, dense))
		expect(layout.points.length).toBe(300)
		expect(layout.points.every((p) => !p.shown)).toBe(true)
	})

	test('areas fill down to zero; stacked areas fill between series', () => {
		const plain = layoutOf(chartOf({ type: 'area' }))
		expect(plain.areas.length).toBe(2)
		const stacked = layoutOf(chartOf({ type: 'area', stacked: true }))
		const jan = stacked.points.filter((p) => p.index === 0)
		// Costs sits on Sales: its point is higher (smaller y) though its value is smaller.
		expect(jan[1].y).toBeLessThan(jan[0].y)
		expect(jan[1].value).toBe(2)
	})

	test('combo: columns and lines share the value axis, lines through the columns\' centres', () => {
		const layout = layoutOf(chartOf({ type: 'combo' }))
		expect(layout.bars.every((b) => b.series === 0)).toBe(true)
		expect(layout.lines.map((l) => l.series)).toEqual([1])
		const bar = layout.bars[0]
		const point = layout.points.find((p) => p.index === 0)!
		expect(point.x).toBeCloseTo(layout.categoryCentres[0])
		expect(bar.x + bar.width / 2).toBeCloseTo(layout.categoryCentres[0])
		expect(layout.zoom).toBeNull()
	})

	test('zoom shows only the rows in its domain; the y axis fits them', () => {
		const data = { rows: [['k', 'v'], ...Array.from({ length: 10 }, (_, i) => [`R${i}`, i === 9 ? 1000 : i])] }
		const all = layoutOf(chartOf({ type: 'line' }, data))
		const zoomed = layoutOf(chartOf({ type: 'line' }, data), { zoom: [2, 5] })
		expect(zoomed.points.map((p) => p.index)).toEqual([2, 3, 4, 5])
		expect(zoomed.zoom?.domain).toEqual([2, 5])
		expect(zoomed.zoom?.full).toEqual([0, 9])
		expect(Number.isNaN(zoomed.categoryCentres[0])).toBe(true)
		expect(zoomed.points[0].x).toBeCloseTo(zoomed.plot.x)
		expect(Number(zoomed.yTicks.at(-1)!.text.replace(/,/g, ''))).toBeLessThan(Number(all.yTicks.at(-1)!.text.replace(/,/g, '')))
	})
})

describe('layoutChart: scatter', () => {
	const scatterRows = { rows: [['x', 'y', 'z'], [1, 2, 5], [4, 8, null], [10, 3, 1], [null, 4, 4]] }

	test('two numeric axes; a point per pair; rows without x make none', () => {
		const layout = layoutOf(chartOf({ type: 'scatter' }, scatterRows))
		expect(layout.categoryAxis).toBeNull()
		expect(layout.points.length).toBe(5)
		expect(layout.xTicks.map((t) => t.text)).toContain('10')
		const [a, b] = layout.points
		expect(b.x).toBeGreaterThan(a.x)
		expect(b.y).toBeLessThan(a.y)
		// Widened a little past the data, so no point sits on the axis.
		const [low, high] = layout.zoom!.full
		expect(low).toBeLessThan(1)
		expect(high).toBeGreaterThan(10)
		for (const p of layout.points) expect(p.x).toBeGreaterThan(layout.plot.x)
	})

	test('zoom keeps only points inside the x domain', () => {
		const layout = layoutOf(chartOf({ type: 'scatter' }, scatterRows), { zoom: [1, 5] })
		expect(layout.points.map((p) => p.index).sort()).toEqual([0, 0, 1])
	})
})

describe('layoutChart: pies', () => {
	const pieRows = { rows: [['k', 'v'], ['a', 1], ['b', 3], ['c', 4]] }

	test('slices fill the circle, centred in the plot', () => {
		const layout = layoutOf(chartOf({ type: 'pie' }, pieRows))
		const pie = layout.pie!
		expect(pie.slices.length).toBe(3)
		expect(pie.inner).toBe(0)
		expect(pie.slices.at(-1)!.endAngle).toBeCloseTo(2 * Math.PI)
		expect(pie.cx).toBeCloseTo(layout.plot.x + layout.plot.width / 2)
		expect(layout.legend.items.map((i) => i.text)).toEqual(['a', 'b', 'c'])
		expect(layout.xTicks).toEqual([])
	})

	test('a doughnut has a hole', () => {
		expect(layoutOf(chartOf({ type: 'doughnut' }, pieRows)).pie!.inner).toBeGreaterThan(0)
	})

	test('labels show percentages where slices are wide enough', () => {
		const layout = layoutOf(chartOf({ type: 'pie', labels: true }, pieRows))
		expect(layout.dataLabels.map((l) => l.text)).toEqual(['13%', '38%', '50%'])
	})

	test('hidden slices leave the pie; all hidden is a message', () => {
		expect(layoutOf(chartOf({ type: 'pie' }, pieRows), { hidden: new Set([2]) }).pie!.slices.map((s) => s.share)).toEqual([0.25, 0.75])
		expect(layoutOf(chartOf({ type: 'pie' }, pieRows), { hidden: new Set([0, 1, 2]) }).message).toBe('Every slice is hidden.')
	})
})

describe('clampZoom', () => {
	test('keeps a zoom inside the full domain; an empty or missing one is everything', () => {
		expect(clampZoom([-5, 3], [0, 9])).toEqual([0, 3])
		expect(clampZoom([5, 2], [0, 9])).toEqual([2, 5])
		expect(clampZoom([20, 30], [0, 9])).toEqual([0, 9])
		expect(clampZoom(null, [0, 9])).toEqual([0, 9])
	})
})
