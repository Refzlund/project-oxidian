/*
	──────────────────────────────
	      Pointer and keyboard
	──────────────────────────────
	The pure half of an interactive chart: which value is under the pointer, what its tooltip says, how a
	drag or a pinch turns into a zoom, and where the arrow keys go. Everything works in the chart's own
	pixels on a laid-out chart, so none of it needs a DOM.

	→ KEY: a zoom is an x DOMAIN (`ZoomAxis.domain`), never a pixel range, so it survives a resize and
	  data arriving through sync; `layoutChart` clamps it to whatever the data now spans.
*/

import { fontSize, isPie, markerSize, pad, type ChartLayout, type ZoomAxis } from './layout'
import { formatNumber, textWidth } from './scales'
import { formatValue, type ResolvedChart } from './series'
import { markerPath } from './shapes'

/** One value of a chart: a series and a data row. On a pie, `series` is the pie's series (0) and `index` its slice. */
export interface PointRef {
	series: number
	index: number
}

/** What the pointer (or the keyboard focus) is on. */
export interface Hit extends PointRef {
	/** The x of a line across every series at this row, on charts with lines; `null` otherwise. */
	crosshair: number | null
	/** Where the tooltip points. */
	anchor: { x: number; y: number }
}

/** How far from a scatter point the pointer may be and still pick it, in px. */
const pickRadius = 24

/** A key for a point, for sets of points. */
export const pointKey = (series: number, index: number) => `${series}:${index}`

/**
 * The point (or bar, or slice) a pointer position is on, or nearest to.
 * Line, area, column, bar and combo charts pick the nearest ROW along the category axis anywhere in the
 * plot, then the series nearest the pointer at that row; scatter charts pick the nearest point within
 * 24 px; pies pick the slice under the pointer.
 * @param x - in the chart's own pixels
 * @param y - in the chart's own pixels
 * @returns `null` when the pointer is outside the plot, or nothing is drawn there
 */
export function nearestHit(layout: ChartLayout, x: number, y: number): Hit | null {
	if (layout.message) return null
	if (layout.pie) {
		const { cx, cy, inner, outer, slices } = layout.pie
		const radius = Math.hypot(x - cx, y - cy)
		if (radius > outer + 4 || (inner > 0 && radius < inner - 4)) return null
		// d3's angles run clockwise from 12 o'clock.
		let angle = Math.atan2(x - cx, cy - y)
		if (angle < 0) angle += 2 * Math.PI
		const slice = slices.find((s) => angle >= s.startAngle && angle < s.endAngle) ?? slices[slices.length - 1]
		return { series: 0, index: slice.index, crosshair: null, anchor: { x: slice.centroid[0], y: slice.centroid[1] } }
	}

	const { plot } = layout
	if (x < plot.x - 4 || x > plot.x + plot.width + 4 || y < plot.y - 4 || y > plot.y + plot.height + 4) return null

	if (!layout.categoryAxis) {
		let best: (typeof layout.points)[number] | null = null
		let bestDistance = pickRadius
		for (const p of layout.points) {
			const distance = Math.hypot(p.x - x, p.y - y)
			if (distance <= bestDistance) {
				best = p
				bestDistance = distance
			}
		}
		return best ? { series: best.series, index: best.index, crosshair: null, anchor: { x: best.x, y: best.y } } : null
	}

	const along = layout.categoryAxis === 'x' ? x : y
	let index = -1
	let nearest = Infinity
	layout.categoryCentres.forEach((centre, i) => {
		if (Number.isFinite(centre) && Math.abs(centre - along) < nearest) {
			nearest = Math.abs(centre - along)
			index = i
		}
	})
	if (index < 0) return null
	return hitAt(layout, index, (mark) => (mark.inside(x, y) ? -1 : layout.categoryAxis === 'x' ? Math.abs(mark.end.y - y) : Math.abs(mark.end.x - x)))
}

/** A mark at one data row, reduced to what picking needs. */
interface RowMark {
	series: number
	/** Its value's end: a point, or the end of a bar. */
	end: { x: number; y: number }
	inside: (x: number, y: number) => boolean
}

/** Every mark drawn at a data row: bars and points. */
function marksAt(layout: ChartLayout, index: number): RowMark[] {
	const marks: RowMark[] = []
	for (const bar of layout.bars) {
		if (bar.index !== index) continue
		const vertical = layout.categoryAxis === 'x'
		const end = vertical ? { x: bar.x + bar.width / 2, y: bar.value < 0 ? bar.y + bar.height : bar.y } : { x: bar.value < 0 ? bar.x : bar.x + bar.width, y: bar.y + bar.height / 2 }
		marks.push({ series: bar.series, end, inside: (x, y) => x >= bar.x && x <= bar.x + bar.width && y >= bar.y && y <= bar.y + bar.height })
	}
	for (const p of layout.points) {
		if (p.index === index) marks.push({ series: p.series, end: { x: p.x, y: p.y }, inside: () => false })
	}
	return marks
}

/**
 * The hit for a data row, picking the series by a score (lowest wins).
 * @returns `null` when nothing is drawn at the row (every value there is a gap)
 */
function hitAt(layout: ChartLayout, index: number, score: (mark: RowMark) => number): Hit | null {
	const marks = marksAt(layout, index)
	if (marks.length === 0) return null
	let best = marks[0]
	for (const mark of marks) if (score(mark) < score(best)) best = mark
	const crosshair = layout.points.length > 0 && layout.categoryAxis === 'x' ? layout.categoryCentres[index] : null
	return { series: best.series, index, crosshair, anchor: best.end }
}

/**
 * The hit for a point picked by the keyboard (or kept across a redraw).
 * @returns `null` when the point is no longer drawn (hidden, zoomed out of view, or gone from the data)
 */
export function hitFor(layout: ChartLayout, ref: PointRef): Hit | null {
	if (layout.message) return null
	if (layout.pie) {
		const slice = layout.pie.slices.find((s) => s.index === ref.index)
		return slice ? { series: 0, index: slice.index, crosshair: null, anchor: { x: slice.centroid[0], y: slice.centroid[1] } } : null
	}
	if (!layout.categoryAxis) {
		const p = layout.points.find((p) => p.series === ref.series && p.index === ref.index)
		return p ? { series: p.series, index: p.index, crosshair: null, anchor: { x: p.x, y: p.y } } : null
	}
	if (!marksAt(layout, ref.index).some((m) => m.series === ref.series)) return null
	return hitAt(layout, ref.index, (mark) => (mark.series === ref.series ? 0 : 1))
}

/** One line of a tooltip. */
export interface TooltipRow {
	/** The series it belongs to (for its colour and marker). */
	series: number
	name: string
	value: string
	/** A theme colour name or `#rrggbb`. */
	color: string
	/** The series' point marker, or `null` for a square swatch. */
	marker: string | null
	/** The row of the series the pointer is on, shown stronger. */
	active: boolean
}

/** What a tooltip says: a heading and one row per value. */
export interface TooltipContent {
	title: string
	rows: TooltipRow[]
}

/**
 * What the tooltip says for a hit: on rows charts, the row's label and every shown series' value there
 * (a gap reads `—`); on a scatter, the series and the point's x and y; on a pie, the slice's value and share.
 * Every row names its series, so the tooltip never relies on colour.
 * @param hidden - the hidden legend keys, whose series are left out
 * @param locale - for plain numbers; the sheet's own formats win when present
 */
export function tooltipContent(chart: ResolvedChart, layout: ChartLayout, hit: PointRef, hidden: ReadonlySet<number>, locale?: string): TooltipContent {
	const label = (index: number) => chart.categories[index] || `Row ${index + 1}`
	if (layout.pie) {
		const slice = layout.pie.slices.find((s) => s.index === hit.index)
		const series = chart.series[0]
		if (!slice) return { title: label(hit.index), rows: [] }
		const share = `${formatNumber(slice.share * 100, 1, locale)}%`
		return {
			title: label(hit.index),
			rows: [{ series: 0, name: series.name, value: `${formatValue(chart, slice.value, series.column, locale)} (${share})`, color: slice.color, marker: null, active: true }]
		}
	}
	if (chart.type === 'scatter') {
		const series = chart.series[hit.series]
		const x = chart.xValues[hit.index]
		const y = series.values[hit.index]
		const marker = markerPath(hit.series, markerSize * 0.7)
		return {
			title: series.name,
			rows: [
				{ series: hit.series, name: chart.axes.x ?? chart.xName, value: x === null ? '—' : formatValue(chart, x, chart.xColumn, locale), color: series.color, marker, active: false },
				{ series: hit.series, name: chart.axes.y ?? series.name, value: y === null ? '—' : formatValue(chart, y, series.column, locale), color: series.color, marker, active: true }
			]
		}
	}
	const rows = chart.series.flatMap((series, s): TooltipRow[] => {
		if (hidden.has(s)) return []
		const v = series.values[hit.index]
		return [
			{
				series: s,
				name: series.name,
				value: v === null || v === undefined ? '—' : formatValue(chart, v, series.column, locale),
				color: series.color,
				marker: series.as === 'line' ? markerPath(s, markerSize * 0.7) : null,
				active: s === hit.series
			}
		]
	})
	return { title: label(hit.index), rows }
}

/** A tooltip line's height, in px. */
export const tooltipLine = fontSize + 6
/** A tooltip row's swatch column, in px. */
export const tooltipSwatch = 14

/**
 * The room a tooltip takes.
 * @returns its width and height in px, padding included
 */
export function tooltipSize(content: TooltipContent): { width: number; height: number } {
	const title = textWidth(content.title, fontSize) * 1.08
	const rows = content.rows.map((row) => tooltipSwatch + textWidth(`${row.name}: ${row.value}`, fontSize))
	return { width: Math.ceil(Math.max(title, ...rows) + pad * 2), height: (content.rows.length + 1) * tooltipLine + pad * 2 - 6 }
}

/**
 * Where a tooltip's top-left corner goes: beside the point, on the right unless that runs out of the
 * box, vertically centred on it, and always inside the box.
 * @param anchor - the point it is about
 * @param size - from `tooltipSize`
 * @param box - the chart's size
 */
export function placeTooltip(anchor: { x: number; y: number }, size: { width: number; height: number }, box: { width: number; height: number }, gap = 12): { x: number; y: number } {
	let x = anchor.x + gap
	if (x + size.width > box.width - 2) x = anchor.x - gap - size.width
	x = Math.max(2, Math.min(x, box.width - size.width - 2))
	const y = Math.max(2, Math.min(anchor.y - size.height / 2, box.height - size.height - 2))
	return { x, y }
}

/**
 * A pixel's position in the zoom's x domain.
 * @param px - in the chart's own pixels; outside the range it extrapolates
 */
export function domainAt(zoom: ZoomAxis, px: number): number {
	const [r0, r1] = zoom.range
	const [d0, d1] = zoom.domain
	return d0 + ((px - r0) / (r1 - r0 || 1)) * (d1 - d0)
}

/** The narrowest a zoom may get: two rows on line and area charts, a thousandth of the data on a scatter. */
export function minimumSpan(chart: Pick<ResolvedChart, 'type'>, zoom: ZoomAxis): number {
	const full = zoom.full[1] - zoom.full[0]
	return chart.type === 'scatter' ? full / 1000 : Math.min(1, full)
}

/**
 * Keeps a domain of a given span inside the full one, sliding it rather than shrinking it.
 * @returns the domain, or `null` when it would cover everything (no zoom)
 */
function fit(full: [number, number], low: number, span: number): [number, number] | null {
	const fullSpan = full[1] - full[0]
	if (span >= fullSpan - fullSpan * 1e-9) return null
	const start = Math.max(full[0], Math.min(low, full[1] - span))
	return [start, start + span]
}

/**
 * The zoom a drag across the plot asks for (a brush).
 * @param from - where the drag began, in px
 * @param to - where it is now, in px
 * @param minPixels - shorter drags are clicks, not zooms
 * @returns the x domain to zoom into, or `null` for a drag too short to mean a zoom
 */
export function brushZoom(chart: Pick<ResolvedChart, 'type'>, zoom: ZoomAxis, from: number, to: number, minPixels = 8): [number, number] | null {
	if (Math.abs(to - from) < minPixels) return null
	const clampPx = (px: number) => Math.max(zoom.range[0], Math.min(zoom.range[1], px))
	const low = domainAt(zoom, clampPx(Math.min(from, to)))
	const high = domainAt(zoom, clampPx(Math.max(from, to)))
	const span = Math.max(high - low, minimumSpan(chart, zoom))
	return fit(zoom.full, low - (span - (high - low)) / 2, span)
}

/**
 * Zooms in or out around a pixel, which stays over the same value (as under a pinch's centre).
 * @param factor - above 1 zooms in, below 1 out
 * @returns the new x domain, or `null` once it covers everything
 */
export function zoomAround(chart: Pick<ResolvedChart, 'type'>, zoom: ZoomAxis, px: number, factor: number): [number, number] | null {
	const [d0, d1] = zoom.domain
	const centre = domainAt(zoom, px)
	const span = Math.max(minimumSpan(chart, zoom), (d1 - d0) / (factor > 0 ? factor : 1))
	return fit(zoom.full, centre - ((centre - d0) / (d1 - d0 || 1)) * span, span)
}

/**
 * Moves a zoomed-in view sideways, as dragging it with a finger does.
 * @param dx - how far the finger moved, in px (right moves the view to earlier values)
 * @returns the new x domain; `null` if the view isn't zoomed
 */
export function panZoom(zoom: ZoomAxis, dx: number): [number, number] | null {
	const [d0, d1] = zoom.domain
	const span = d1 - d0
	const shift = (-dx / (zoom.range[1] - zoom.range[0] || 1)) * span
	return fit(zoom.full, d0 + shift, span)
}

/**
 * The zoom a pinch asks for: the domain at the pinch's start, scaled by how far the fingers spread.
 * @param start - the zoom when the second finger landed
 * @param startDistance - the fingers' distance then, in px
 * @param distance - their distance now, in px
 * @param centre - the x midway between them now, in px
 */
export function pinchZoom(chart: Pick<ResolvedChart, 'type'>, start: ZoomAxis, startDistance: number, distance: number, centre: number): [number, number] | null {
	if (startDistance <= 0 || distance <= 0) return start.domain
	return zoomAround(chart, start, centre, distance / startDistance)
}

/**
 * The hidden set after clicking a legend entry: it toggles.
 * @returns a new set; the given one is not changed
 */
export function toggleHidden(hidden: ReadonlySet<number>, key: number): Set<number> {
	const next = new Set(hidden)
	if (next.has(key)) next.delete(key)
	else next.add(key)
	return next
}

/**
 * The hidden set after double-clicking a legend entry: only that entry shows; doing it again when it is
 * already the only one shown shows them all.
 * @param keys - every legend key
 */
export function soloHidden(hidden: ReadonlySet<number>, key: number, keys: number[]): Set<number> {
	const alone = !hidden.has(key) && keys.every((k) => k === key || hidden.has(k))
	return alone ? new Set() : new Set(keys.filter((k) => k !== key))
}

/**
 * The points the keyboard visits, per series, in drawing order (left to right, or top to bottom on a
 * horizontal bar chart). Only what is drawn: hidden series and points zoomed out of view are skipped.
 */
export function focusTargets(layout: ChartLayout): PointRef[][] {
	if (layout.message) return []
	if (layout.pie) return [layout.pie.slices.map((s) => ({ series: 0, index: s.index }))]
	const bySeries = new Map<number, Map<number, number>>()
	const add = (series: number, index: number, order: number) => {
		if (!bySeries.has(series)) bySeries.set(series, new Map())
		bySeries.get(series)!.set(index, order)
	}
	for (const bar of layout.bars) add(bar.series, bar.index, bar.index)
	for (const p of layout.points) add(p.series, p.index, layout.categoryAxis ? p.index : p.x)
	return [...bySeries.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([series, points]) =>
			[...points.entries()]
				.sort((a, b) => a[1] - b[1] || a[0] - b[0])
				.map(([index]) => ({ series, index }))
		)
}

/** The keys that move the keyboard focus. */
export const navigationKeys = ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'] as const

/**
 * Where a key moves the keyboard focus: Right and Left go to the next and previous point of the same
 * series, Down and Up to the next and previous series (at the same row, or the nearest one it has), Home
 * and End to the series' first and last point. With nothing focused yet, any of them starts at the first
 * point. On a pie, Up and Down move between slices too.
 * @returns the point to focus; `null` when there is nothing to focus; `undefined` for a key that isn't navigation
 */
export function moveFocus(layout: ChartLayout, current: PointRef | null, key: string): PointRef | null | undefined {
	if (!(navigationKeys as readonly string[]).includes(key)) return undefined
	const groups = focusTargets(layout).filter((g) => g.length > 0)
	if (groups.length === 0) return null
	const g = current ? groups.findIndex((group) => group[0].series === current.series) : -1
	const i = g >= 0 ? groups[g].findIndex((p) => p.index === current!.index) : -1
	if (g < 0 || i < 0) return groups[0][0]
	const group = groups[g]

	let move = key
	if (groups.length === 1 && key === 'ArrowDown') move = 'ArrowRight'
	if (groups.length === 1 && key === 'ArrowUp') move = 'ArrowLeft'
	switch (move) {
		case 'ArrowRight':
			return group[Math.min(group.length - 1, i + 1)]
		case 'ArrowLeft':
			return group[Math.max(0, i - 1)]
		case 'Home':
			return group[0]
		case 'End':
			return group[group.length - 1]
	}
	const other = groups[Math.max(0, Math.min(groups.length - 1, g + (move === 'ArrowDown' ? 1 : -1)))]
	const index = current!.index
	return other.reduce((best, p) => (Math.abs(p.index - index) < Math.abs(best.index - index) ? p : best), other[0])
}

/**
 * What a screen reader says when the keyboard reaches a point: its series, row label and value, and
 * where it is in its series.
 */
export function announcement(chart: ResolvedChart, layout: ChartLayout, ref: PointRef, locale?: string): string {
	const group = focusTargets(layout).find((g) => g[0]?.series === ref.series) ?? []
	const position = group.findIndex((p) => p.index === ref.index) + 1
	const where = position > 0 ? ` ${isPie(chart) ? 'Slice' : 'Point'} ${position} of ${group.length}.` : ''
	const content = tooltipContent(chart, layout, ref, new Set(), locale)
	if (isPie(chart)) return `${content.title}: ${content.rows[0]?.value ?? ''}.${where}`
	if (chart.type === 'scatter') return `${content.title}: ${content.rows.map((r) => `${r.name} ${r.value}`).join(', ')}.${where}`
	const row = content.rows.find((r) => r.series === ref.series)
	return `${row?.name ?? ''}, ${content.title}: ${row?.value ?? '—'}.${where}`
}

/** What a click on a point tells the place holding the chart: the table cell behind it. */
export interface PointInfo {
	series: number
	/** The data row. */
	index: number
	/** The row in the table handed to the chart (the header row counts). */
	row: number
	/** The column in the table handed to the chart. */
	column: number
}

/** The table cell behind a point, for `onPoint`. */
export function pointInfo(chart: ResolvedChart, ref: PointRef): PointInfo {
	const series = isPie(chart) ? 0 : ref.series
	return { series, index: ref.index, row: chart.firstRow + ref.index, column: chart.series[series].column }
}

/**
 * The points to emphasise for a set of table cells (as selected in a sheet): a value cell picks its own
 * point, a label cell picks every series at its row.
 * @param cells - rows and columns of the table handed to the chart
 * @returns `pointKey`s
 */
export function highlightedPoints(chart: ResolvedChart, cells: readonly { row: number; column: number }[]): Set<string> {
	const keys = new Set<string>()
	for (const cell of cells) {
		const index = cell.row - chart.firstRow
		if (index < 0 || index >= chart.categories.length) continue
		chart.series.forEach((series, s) => {
			if (cell.column === series.column || cell.column === chart.xColumn) keys.add(pointKey(isPie(chart) ? 0 : s, index))
		})
	}
	return keys
}
