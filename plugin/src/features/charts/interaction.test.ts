import { describe, expect, test } from 'bun:test'
import type { ChartDefinition, ChartTable } from './definition'
import {
	announcement,
	brushZoom,
	domainAt,
	focusTargets,
	highlightedPoints,
	hitFor,
	moveFocus,
	nearestHit,
	panZoom,
	pinchZoom,
	placeTooltip,
	pointInfo,
	pointKey,
	soloHidden,
	toggleHidden,
	tooltipContent,
	tooltipSize,
	zoomAround
} from './interaction'
import { layoutChart, type ChartLayout, type ZoomAxis } from './layout'
import { resolveChart, type ResolvedChart } from './series'

const rows = [
	['Month', 'Sales', 'Costs'],
	['Jan', 3, 2],
	['Feb', 5, null],
	['Mar', 2, 4]
]

/** A resolved chart and its 400 × 300 layout. */
function setup(extra: Partial<ChartDefinition> = {}, table: ChartTable = { rows }, hidden = new Set<number>()): { chart: ResolvedChart; layout: ChartLayout } {
	const result = resolveChart({ type: 'column', data: { rows: [] }, ...extra }, table)
	if (result.kind === 'error') throw new Error(result.message)
	return { chart: result, layout: layoutChart(result, { width: 400, height: 300, hidden, locale: 'en-US' }) }
}

describe('nearestHit', () => {
	test('columns: the row nearest the pointer, and the bar under it', () => {
		const { layout } = setup()
		const bar = layout.bars.find((b) => b.series === 1 && b.index === 2)!
		const hit = nearestHit(layout, bar.x + bar.width / 2, bar.y + bar.height / 2)
		expect(hit).toMatchObject({ series: 1, index: 2, crosshair: null })
	})

	test('columns: above the bars, the series whose top is nearest', () => {
		const { layout } = setup()
		const sales = layout.bars.find((b) => b.series === 0 && b.index === 1)!
		const hit = nearestHit(layout, sales.x, layout.plot.y + 1)
		expect(hit).toMatchObject({ series: 0, index: 1 })
		expect(hit!.anchor.y).toBeCloseTo(sales.y)
	})

	test('lines: anywhere in the plot picks the nearest row, with a crosshair through it', () => {
		const { layout } = setup({ type: 'line' })
		const centre = layout.categoryCentres[1]
		const hit = nearestHit(layout, centre + 10, layout.plot.y + layout.plot.height)
		expect(hit?.index).toBe(1)
		expect(hit?.crosshair).toBeCloseTo(centre)
		// Feb has only Sales.
		expect(hit?.series).toBe(0)
	})

	test('outside the plot there is nothing', () => {
		const { layout } = setup({ type: 'line' })
		expect(nearestHit(layout, 1, 1)).toBeNull()
	})

	test('a row of gaps has nothing to show', () => {
		const { layout } = setup({ type: 'line' }, { rows: [['k', 'v'], ['a', 1], ['b', null], ['c', 3]] })
		expect(nearestHit(layout, layout.categoryCentres[1], layout.plot.y + 10)).toBeNull()
	})

	test('scatter: the nearest point within reach, or nothing', () => {
		const { layout } = setup({ type: 'scatter' }, { rows: [['x', 'y'], [1, 1], [5, 5], [9, 2]] })
		const p = layout.points[1]
		expect(nearestHit(layout, p.x + 5, p.y + 5)).toMatchObject({ series: 0, index: 1 })
		expect(nearestHit(layout, p.x + 60, p.y + 60)).toBeNull()
	})

	test('pie: the slice under the pointer; the hole and the outside are nothing', () => {
		const { layout } = setup({ type: 'doughnut' }, { rows: [['k', 'v'], ['a', 1], ['b', 1], ['c', 2]] })
		const pie = layout.pie!
		const middle = (pie.inner + pie.outer) / 2
		// Just right of 12 o'clock is the first slice; just left of it is the last.
		expect(nearestHit(layout, pie.cx + 5, pie.cy - middle)?.index).toBe(0)
		expect(nearestHit(layout, pie.cx - 5, pie.cy - middle)?.index).toBe(2)
		expect(nearestHit(layout, pie.cx, pie.cy)).toBeNull()
		expect(nearestHit(layout, pie.cx, pie.cy - pie.outer - 20)).toBeNull()
	})
})

describe('hitFor', () => {
	test('finds a drawn point again; a hidden one is gone', () => {
		const { layout } = setup({ type: 'line' })
		expect(hitFor(layout, { series: 1, index: 2 })).toMatchObject({ series: 1, index: 2 })
		expect(hitFor(layout, { series: 1, index: 1 })).toBeNull()
		const hidden = setup({ type: 'line' }, { rows }, new Set([1]))
		expect(hitFor(hidden.layout, { series: 1, index: 2 })).toBeNull()
	})
})

describe('tooltips', () => {
	test('rows charts: the row label and each shown series, gaps as a dash, naming every series', () => {
		const { chart, layout } = setup()
		const content = tooltipContent(chart, layout, { series: 0, index: 1 }, new Set())
		expect(content.title).toBe('Feb')
		expect(content.rows.map((r) => [r.name, r.value, r.active])).toEqual([
			['Sales', '5', true],
			['Costs', '—', false]
		])
		expect(tooltipContent(chart, layout, { series: 0, index: 1 }, new Set([1])).rows.length).toBe(1)
	})

	test('values use the sheet format', () => {
		const { chart, layout } = setup({}, { rows, format: (v, c) => `${v} (col ${c})` })
		expect(tooltipContent(chart, layout, { series: 1, index: 2 }, new Set()).rows[1].value).toBe('4 (col 2)')
	})

	test('scatter: the series, its x and its y', () => {
		const { chart, layout } = setup({ type: 'scatter', axes: { y: 'Height' } }, { rows: [['Age', 'Tom'], [1, 50], [2, 60]] })
		const content = tooltipContent(chart, layout, { series: 0, index: 1 }, new Set())
		expect(content.title).toBe('Tom')
		expect(content.rows.map((r) => [r.name, r.value])).toEqual([
			['Age', '2'],
			['Height', '60']
		])
	})

	test('pie: the value and its share', () => {
		const { chart, layout } = setup({ type: 'pie' }, { rows: [['k', 'Votes'], ['a', 1], ['b', 3]] })
		const content = tooltipContent(chart, layout, { series: 0, index: 1 }, new Set())
		expect(content.title).toBe('b')
		expect(content.rows[0].value).toBe('3 (75%)')
	})

	test('size grows with the text; placement stays in the box and flips at the right edge', () => {
		const { chart, layout } = setup()
		const size = tooltipSize(tooltipContent(chart, layout, { series: 0, index: 0 }, new Set()))
		expect(size.width).toBeGreaterThan(40)
		expect(size.height).toBeGreaterThan(30)
		const box = { width: 400, height: 300 }
		expect(placeTooltip({ x: 100, y: 100 }, { width: 80, height: 40 }, box)).toEqual({ x: 112, y: 80 })
		expect(placeTooltip({ x: 380, y: 100 }, { width: 80, height: 40 }, box).x).toBe(380 - 12 - 80)
		expect(placeTooltip({ x: 100, y: 295 }, { width: 80, height: 40 }, box).y).toBe(300 - 40 - 2)
		expect(placeTooltip({ x: 10, y: 0 }, { width: 500, height: 40 }, box)).toEqual({ x: 2, y: 2 })
	})
})

describe('zoom math', () => {
	const zoom: ZoomAxis = { domain: [0, 100], full: [0, 100], range: [0, 200] }
	const line = { type: 'line' as const }
	const scatter = { type: 'scatter' as const }

	test('pixels map into the domain', () => {
		expect(domainAt(zoom, 100)).toBe(50)
		expect(domainAt({ ...zoom, domain: [20, 40] }, 200)).toBe(40)
	})

	test('a brush zooms into the dragged stretch, either direction', () => {
		expect(brushZoom(scatter, zoom, 40, 120)).toEqual([20, 60])
		expect(brushZoom(scatter, zoom, 120, 40)).toEqual([20, 60])
	})

	test('a short drag is a click, not a zoom', () => {
		expect(brushZoom(scatter, zoom, 40, 45)).toBeNull()
	})

	test('a brush past the plot stops at its edge', () => {
		expect(brushZoom(scatter, zoom, -50, 100)).toEqual([0, 50])
	})

	test('a brush narrower than two rows widens to two, centred', () => {
		const rowsZoom: ZoomAxis = { domain: [0, 9], full: [0, 9], range: [0, 900] }
		const [low, high] = brushZoom(line, rowsZoom, 410, 440)!
		expect(low).toBeCloseTo(3.75)
		expect(high).toBeCloseTo(4.75)
	})

	test('zooming around a pixel keeps the value under it', () => {
		const next = zoomAround(scatter, zoom, 50, 2)!
		expect(next[1] - next[0]).toBe(50)
		expect(domainAt({ ...zoom, domain: next }, 50)).toBeCloseTo(25)
	})

	test('zooming out past everything is no zoom', () => {
		expect(zoomAround(scatter, { ...zoom, domain: [20, 70] }, 100, 0.5)).toBeNull()
	})

	test('zooming out slides into the full domain rather than leaving it', () => {
		expect(zoomAround(scatter, { ...zoom, domain: [0, 20] }, 0, 0.5)).toEqual([0, 40])
	})

	test('pan moves the view by the finger, and stops at the ends', () => {
		const view = { ...zoom, domain: [40, 60] as [number, number] }
		expect(panZoom(view, 100)).toEqual([30, 50])
		expect(panZoom(view, -1000)).toEqual([80, 100])
		expect(panZoom(zoom, 50)).toBeNull()
	})

	test('a pinch scales by how far the fingers spread', () => {
		expect(pinchZoom(scatter, zoom, 100, 200, 100)).toEqual([25, 75])
		expect(pinchZoom(scatter, zoom, 100, 50, 100)).toBeNull()
	})
})

describe('legend', () => {
	test('a click toggles one entry', () => {
		expect([...toggleHidden(new Set(), 1)]).toEqual([1])
		expect([...toggleHidden(new Set([1]), 1)]).toEqual([])
	})

	test('a double-click shows only that entry; again shows all', () => {
		const solo = soloHidden(new Set(), 1, [0, 1, 2])
		expect([...solo].sort()).toEqual([0, 2])
		expect([...soloHidden(solo, 1, [0, 1, 2])]).toEqual([])
		// Soloing a hidden entry shows it alone.
		expect([...soloHidden(new Set([1]), 1, [0, 1, 2])].sort()).toEqual([0, 2])
	})
})

describe('keyboard', () => {
	test('targets: per series, in order, skipping gaps and hidden series', () => {
		const { layout } = setup({ type: 'line' })
		expect(focusTargets(layout)).toEqual([
			[{ series: 0, index: 0 }, { series: 0, index: 1 }, { series: 0, index: 2 }],
			[{ series: 1, index: 0 }, { series: 1, index: 2 }]
		])
		expect(focusTargets(setup({ type: 'line' }, { rows }, new Set([0])).layout).length).toBe(1)
	})

	test('arrows: right/left along a series, down/up across series, Home/End to the ends', () => {
		const { layout } = setup()
		expect(moveFocus(layout, null, 'ArrowRight')).toEqual({ series: 0, index: 0 })
		expect(moveFocus(layout, { series: 0, index: 0 }, 'ArrowRight')).toEqual({ series: 0, index: 1 })
		expect(moveFocus(layout, { series: 0, index: 2 }, 'ArrowRight')).toEqual({ series: 0, index: 2 })
		expect(moveFocus(layout, { series: 0, index: 0 }, 'ArrowLeft')).toEqual({ series: 0, index: 0 })
		expect(moveFocus(layout, { series: 0, index: 0 }, 'End')).toEqual({ series: 0, index: 2 })
		expect(moveFocus(layout, { series: 0, index: 2 }, 'Home')).toEqual({ series: 0, index: 0 })
		expect(moveFocus(layout, { series: 0, index: 2 }, 'ArrowDown')).toEqual({ series: 1, index: 2 })
		expect(moveFocus(layout, { series: 1, index: 0 }, 'ArrowUp')).toEqual({ series: 0, index: 0 })
		expect(moveFocus(layout, { series: 1, index: 0 }, 'ArrowDown')).toEqual({ series: 1, index: 0 })
	})

	test('moving to a series with a gap at this row goes to its nearest point', () => {
		const { layout } = setup()
		expect(moveFocus(layout, { series: 0, index: 1 }, 'ArrowDown')?.series).toBe(1)
		expect([0, 2]).toContain(moveFocus(layout, { series: 0, index: 1 }, 'ArrowDown')!.index)
	})

	test('other keys are not navigation; nothing drawn is nothing to focus', () => {
		const { layout } = setup()
		expect(moveFocus(layout, null, 'a')).toBeUndefined()
		expect(moveFocus(setup({}, { rows }, new Set([0, 1])).layout, null, 'ArrowRight')).toBeNull()
	})

	test('a focused point that vanished starts over at the first point', () => {
		const { layout } = setup({}, { rows }, new Set([0]))
		expect(moveFocus(layout, { series: 0, index: 1 }, 'ArrowRight')).toEqual({ series: 1, index: 0 })
	})

	test('pie: every arrow moves between slices', () => {
		const { layout } = setup({ type: 'pie' }, { rows: [['k', 'v'], ['a', 1], ['b', 2]] })
		expect(moveFocus(layout, { series: 0, index: 0 }, 'ArrowDown')).toEqual({ series: 0, index: 1 })
		expect(moveFocus(layout, { series: 0, index: 1 }, 'ArrowUp')).toEqual({ series: 0, index: 0 })
	})

	test('scatter: points in x order', () => {
		const { layout } = setup({ type: 'scatter' }, { rows: [['x', 'y'], [5, 1], [1, 2], [3, 3]] })
		expect(focusTargets(layout)[0].map((p) => p.index)).toEqual([1, 2, 0])
	})

	test('announcements name the series, the row, the value and the place', () => {
		const { chart, layout } = setup()
		expect(announcement(chart, layout, { series: 1, index: 2 }, 'en-US')).toBe('Costs, Mar: 4. Point 2 of 2.')
		const pie = setup({ type: 'pie' }, { rows: [['k', 'v'], ['a', 1], ['b', 3]] })
		expect(announcement(pie.chart, pie.layout, { series: 0, index: 1 }, 'en-US')).toBe('b: 3 (75%). Slice 2 of 2.')
	})
})

describe('cells', () => {
	test('a point maps to its table cell, header row counted', () => {
		const { chart } = setup()
		expect(pointInfo(chart, { series: 1, index: 2 })).toEqual({ series: 1, index: 2, row: 3, column: 2 })
		const plain = setup({ headers: false }, { rows: [['a', 1]] }).chart
		expect(pointInfo(plain, { series: 0, index: 0 })).toEqual({ series: 0, index: 0, row: 0, column: 1 })
	})

	test('selected cells pick their points; a label cell picks its whole row; the header picks nothing', () => {
		const { chart } = setup()
		expect([...highlightedPoints(chart, [{ row: 1, column: 2 }])]).toEqual([pointKey(1, 0)])
		expect([...highlightedPoints(chart, [{ row: 2, column: 0 }])].sort()).toEqual([pointKey(0, 1), pointKey(1, 1)])
		expect([...highlightedPoints(chart, [{ row: 0, column: 1 }])]).toEqual([])
		expect([...highlightedPoints(chart, [{ row: 9, column: 1 }])]).toEqual([])
	})
})
