import { describe, expect, test } from 'bun:test'
import { layoutChart } from './layout'
import { resolveChart, type ResolvedChart } from './series'
import type { ChartDefinition } from './definition'
import { draggedValue, grabValue, pxToValue, valueToPx } from './value-drag'

/** A chart resolved from rows. */
function chartOf(definition: Partial<ChartDefinition>, rows: (string | number)[][]): ResolvedChart {
	const result = resolveChart({ type: 'column', data: { rows }, legend: 'none', ...definition } as ChartDefinition, { rows })
	if (result.kind !== 'chart') throw new Error(result.message)
	return result
}

const rows = [
	['Month', 'Rent'],
	['Jan', 40],
	['Feb', 80]
]

describe('the value axis', () => {
	test('a column chart has one, up the side; px and values convert both ways', () => {
		const layout = layoutChart(chartOf({}, rows), { width: 400, height: 300 })
		const axis = layout.valueAxis!
		expect(axis.horizontal).toBe(false)
		expect(pxToValue(axis, valueToPx(axis, 55))).toBeCloseTo(55)
		expect(valueToPx(axis, axis.domain[0])).toBe(axis.range[0])
	})

	test('a bar chart’s runs across; a pie has none', () => {
		expect(layoutChart(chartOf({ type: 'bar' }, rows), { width: 400, height: 300 }).valueAxis?.horizontal).toBe(true)
		expect(layoutChart(chartOf({ type: 'pie' }, rows), { width: 400, height: 300 }).valueAxis).toBeNull()
	})
})

describe('grabbing a mark', () => {
	test('a column’s top is grabbed; its middle is not', () => {
		const chart = chartOf({}, rows)
		const layout = layoutChart(chart, { width: 400, height: 300 })
		const bar = layout.bars.find((b) => b.index === 1)!
		const grab = grabValue(layout, chart, bar.x + bar.width / 2, bar.y + 2)
		expect(grab && { series: grab.series, index: grab.index }).toEqual({ series: 0, index: 1 })
		expect(grabValue(layout, chart, bar.x + bar.width / 2, bar.y + bar.height / 2)).toBeNull()
	})

	test('dragging a column’s top to a height gives that value, rounded', () => {
		const chart = chartOf({}, rows)
		const layout = layoutChart(chart, { width: 400, height: 300 })
		const bar = layout.bars.find((b) => b.index === 0)!
		const grab = grabValue(layout, chart, bar.x + 1, bar.y)!
		expect(draggedValue(grab, bar.x, valueToPx(grab.axis, 61.3))).toBe(61)
		expect(draggedValue(grab, bar.x, bar.y)).toBe(40)
	})

	test('a line’s point is grabbed near it; a stacked area’s is not', () => {
		const line = chartOf({ type: 'line' }, rows)
		const layout = layoutChart(line, { width: 400, height: 300 })
		const point = layout.points.find((p) => p.index === 1)!
		const grab = grabValue(layout, line, point.x + 3, point.y - 3)!
		expect(grab.index).toBe(1)
		expect(draggedValue(grab, point.x, valueToPx(grab.axis, 72))).toBe(72)
		const stacked = chartOf({ type: 'area', stacked: true }, rows)
		const stackedLayout = layoutChart(stacked, { width: 400, height: 300 })
		const p = stackedLayout.points[0]
		expect(grabValue(stackedLayout, stacked, p.x, p.y)).toBeNull()
	})

	test('a stacked column’s segment changes by its own length', () => {
		const chart = chartOf({ stacked: true }, [
			['M', 'A', 'B'],
			['Jan', 10, 20]
		])
		const layout = layoutChart(chart, { width: 400, height: 300 })
		const top = layout.bars.find((b) => b.series === 1)!
		const grab = grabValue(layout, chart, top.x + 2, top.y)!
		expect(grab.series).toBe(1)
		expect(draggedValue(grab, top.x, valueToPx(grab.axis, 35))).toBe(25)
	})
})
