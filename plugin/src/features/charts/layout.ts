/*
	──────────────────────────────
	         Chart layout
	──────────────────────────────
	Works out where everything goes — title, legend, axes, ticks, grid, every bar, line, point and slice
	— as plain numbers and path strings. `Chart.svelte` only draws what this returns, so every rule about
	room, thinning and stacking is here and tested without a DOM.

	→ KEY: axis titles are by SIDE: `axes.x` is the bottom axis and `axes.y` the left one, whatever the
	  chart type (on a horizontal `bar` chart the bottom axis holds the values).
	→ KEY: legend keys are series indexes, except on pies, where they are data rows (one per slice). The
	  `hidden` set uses the same keys.
	→ NOTE: all text is laid out at `fontSize`/`titleSize` px with its vertical CENTRE at `y` (drawn with
	  `dominant-baseline: central`); the component must draw at those sizes for the estimates to hold.
*/

import { scaleBand, scaleLinear, type ScaleLinear } from 'd3-scale'
import { formatNumber, stepDigits, textWidth, thinLabels, tickCount, truncateText, valueDomain, valueScale, type ValueScale } from './scales'
import { formatValue, pieSlices, stackValues, type ResolvedChart, type StackSpan } from './series'
import { arcCentroid, arcPath, areaPath, linePath, markerPath, pieAngles, type AreaPoint, type PlotPoint } from './shapes'

/** Label text size, in px. */
export const fontSize = 12
/** Title text size, in px. */
export const titleSize = 14
/** The space around and between parts, in px. */
export const pad = 8
/** A point marker's area, in px². */
export const markerSize = 40

/** A rectangle in the chart's own pixels. */
export interface Rect {
	x: number
	y: number
	width: number
	height: number
}

/** A straight line in the chart's own pixels. */
export interface Segment {
	x1: number
	y1: number
	x2: number
	y2: number
}

/** A piece of text, placed with its vertical centre at `y`. */
export interface TextMark {
	text: string
	x: number
	y: number
	anchor: 'start' | 'middle' | 'end'
	/** Degrees, about (x, y); a left axis title is turned −90. */
	rotate?: number
}

/** What a legend entry names, before it is placed. */
export interface LegendEntry {
	/** A series index, or a data row on a pie. */
	key: number
	label: string
	/** A theme colour name or `#rrggbb`. */
	color: string
	/** The series' point marker (path data centred on 0,0) for series drawn as lines; `null` for a square swatch. */
	marker: string | null
	hidden: boolean
}

/** A placed legend entry. Its row box runs from (x, y), `width` × `legendRow` px. */
export interface LegendItem extends LegendEntry {
	x: number
	y: number
	width: number
	/** The label as shown, shortened with `…` when room is short. */
	text: string
}

/** The legend, placed. */
export interface LegendLayout {
	items: LegendItem[]
	/** "+N more" when not every entry fits. */
	more: TextMark | null
	/** Where it ended up: `right` falls back to `bottom` in narrow boxes. */
	position: 'top' | 'bottom' | 'right' | 'none'
	/** The room it takes. */
	rect: Rect
}

/** One bar or column. */
export interface BarMark {
	series: number
	/** The data row. */
	index: number
	x: number
	y: number
	width: number
	height: number
	/** The value it shows (not its stacked top). */
	value: number
	color: string
}

/** A line or an area of one series. */
export interface PathMark {
	series: number
	d: string
	color: string
}

/** One value of a series drawn as a line, or of a scatter. Every value in view has one, for tooltips and the keyboard. */
export interface PointMark {
	series: number
	/** The data row. */
	index: number
	x: number
	y: number
	value: number
	color: string
	/** The marker's path data, centred on (0, 0). */
	marker: string
	/** Whether its marker is drawn: not where points sit so close that markers would merge into a smear. */
	shown: boolean
}

/** One pie slice, with path data centred on the pie's centre. */
export interface SliceMark {
	/** The data row. */
	index: number
	d: string
	color: string
	value: number
	/** Its share of the shown slices, 0–1. */
	share: number
	label: string
	/** The slice's middle, in the chart's pixels. */
	centroid: [number, number]
	startAngle: number
	endAngle: number
}

/** The x domain of a zoomable chart: data-row positions on line and area charts, x values on scatter charts. */
export interface ZoomAxis {
	/** What is in view now. */
	domain: [number, number]
	/** Everything; zooming never leaves it. */
	full: [number, number]
	/** The pixels the domain spans, left to right. */
	range: [number, number]
}

/** Where values sit along the value axis: `domain[i]` is drawn at `range[i]` px, across (`horizontal`, bar charts) or up. */
export interface ValueAxis {
	domain: [number, number]
	range: [number, number]
	horizontal: boolean
}

/** Everything a chart draws, placed. */
export interface ChartLayout {
	width: number
	height: number
	title: TextMark | null
	legend: LegendLayout
	plot: Rect
	grid: Segment[]
	/** The zero line or the plot's edge the bars grow from. */
	axisLines: Segment[]
	xTicks: TextMark[]
	yTicks: TextMark[]
	xTitle: TextMark | null
	yTitle: TextMark | null
	bars: BarMark[]
	areas: PathMark[]
	lines: PathMark[]
	points: PointMark[]
	pie: { cx: number; cy: number; inner: number; outer: number; slices: SliceMark[] } | null
	dataLabels: TextMark[]
	/** Which axis holds the data rows; `null` for pies and scatter charts. */
	categoryAxis: 'x' | 'y' | null
	/** Per data row, its centre along the category axis in px; `NaN` when zoomed out of view. */
	categoryCentres: number[]
	/** Set on line, area and scatter charts, which can zoom. */
	zoom: ZoomAxis | null
	/** The value axis, for turning a pixel back into a value (dragging a point); `null` for pies. */
	valueAxis: ValueAxis | null
	/** Drawn in the plot instead of marks, when there is nothing to draw ("Every series is hidden."). */
	message: string | null
}

/** How a chart is laid out. */
export interface LayoutOptions {
	/** The box, in px. */
	width: number
	height: number
	/** Hidden legend keys (series, or slices on a pie). */
	hidden?: ReadonlySet<number>
	/** The x domain zoomed into (see `ZoomAxis`); `null` shows everything. */
	zoom?: readonly [number, number] | null
	/** A BCP 47 tag for number formatting; absent: the system's. */
	locale?: string
}

/** A legend row's height, in px. */
export const legendRow = 18
/** A legend swatch's size, and the room between it and its label. */
const swatch = 10
const swatchGap = 5
const itemGap = 14

/**
 * Places a legend inside an area: in centred, wrapping rows above or below, or as a column at the right.
 * Labels are shortened rather than pushed out of the box, and entries that still don't fit are counted
 * in a "+N more" note.
 * @param area - the room the whole chart has left; the legend takes from its edge
 * @param position - `right` falls back to `bottom` when the area is narrower than 260 px
 */
export function layoutLegend(entries: LegendEntry[], area: Rect, position: 'top' | 'bottom' | 'right' | 'none'): LegendLayout {
	if (position === 'none' || entries.length === 0 || area.width <= 0 || area.height <= 0) {
		return { items: [], more: null, position: 'none', rect: { x: area.x, y: area.y, width: 0, height: 0 } }
	}
	const placed = position === 'right' && area.width < 260 ? 'bottom' : position
	const itemWidth = (text: string) => swatch + swatchGap + textWidth(text, fontSize)
	const moreText = (n: number) => `+${n} more`

	if (placed === 'right') {
		const longest = Math.max(...entries.map((e) => itemWidth(e.label)))
		const columnWidth = Math.min(longest, area.width * 0.3)
		const slots = Math.max(1, Math.floor(area.height / legendRow))
		const overflow = entries.length > slots
		const fitting = overflow ? entries.slice(0, slots - 1) : entries
		const rows = fitting.length + (overflow ? 1 : 0)
		const top = area.y + (area.height - rows * legendRow) / 2
		const x = area.x + area.width - columnWidth
		const items = fitting.map((entry, i) => {
			const text = truncateText(entry.label, columnWidth - swatch - swatchGap, fontSize)
			return { ...entry, text, x, y: top + i * legendRow, width: itemWidth(text) }
		})
		const more = overflow ? { text: moreText(entries.length - fitting.length), x, y: top + fitting.length * legendRow + legendRow / 2, anchor: 'start' as const } : null
		return { items, more, position: 'right', rect: { x, y: area.y, width: columnWidth, height: area.height } }
	}

	const maxText = Math.max(fontSize, area.width - swatch - swatchGap)
	const sized = entries.map((entry) => {
		const text = truncateText(entry.label, Math.min(maxText, area.width * 0.6), fontSize)
		return { entry, text, width: itemWidth(text) }
	})
	const maxRows = Math.max(1, Math.floor((area.height * 0.3) / legendRow))
	const rows: (typeof sized)[] = [[]]
	let rowWidth = 0
	for (const item of sized) {
		const row = rows[rows.length - 1]
		const needed = row.length ? rowWidth + itemGap + item.width : item.width
		if (row.length && needed > area.width) {
			rows.push([item])
			rowWidth = item.width
		} else {
			row.push(item)
			rowWidth = needed
		}
	}
	let dropped = 0
	if (rows.length > maxRows) {
		dropped = rows.slice(maxRows).reduce((n, row) => n + row.length, 0)
		rows.length = maxRows
		// Room on the last row for the "+N more" note.
		const last = rows[maxRows - 1]
		const widthOf = (row: typeof sized, extra: number) => row.reduce((w, item) => w + item.width + itemGap, 0) + extra
		while (last.length > 1 && widthOf(last, textWidth(moreText(dropped + 1), fontSize)) > area.width) {
			last.pop()
			dropped++
		}
	}

	const height = rows.length * legendRow
	const top = placed === 'top' ? area.y : area.y + area.height - height
	const items: LegendItem[] = []
	let more: TextMark | null = null
	rows.forEach((row, r) => {
		const isLast = r === rows.length - 1
		const noteWidth = isLast && dropped ? itemGap + textWidth(moreText(dropped), fontSize) : 0
		const total = row.reduce((w, item, i) => w + item.width + (i ? itemGap : 0), 0) + noteWidth
		let x = area.x + Math.max(0, (area.width - total) / 2)
		const y = top + r * legendRow
		for (const item of row) {
			items.push({ ...item.entry, text: item.text, x, y, width: item.width })
			x += item.width + itemGap
		}
		if (isLast && dropped) more = { text: moreText(dropped), x, y: y + legendRow / 2, anchor: 'start' }
	})
	return { items, more, position: placed, rect: { x: area.x, y: top, width: area.width, height } }
}

/** The layout of a chart with nothing in it yet. */
function emptyLayout(width: number, height: number): ChartLayout {
	return {
		width,
		height,
		title: null,
		legend: { items: [], more: null, position: 'none', rect: { x: 0, y: 0, width: 0, height: 0 } },
		plot: { x: 0, y: 0, width: 0, height: 0 },
		grid: [],
		axisLines: [],
		xTicks: [],
		yTicks: [],
		xTitle: null,
		yTitle: null,
		bars: [],
		areas: [],
		lines: [],
		points: [],
		pie: null,
		dataLabels: [],
		categoryAxis: null,
		categoryCentres: [],
		zoom: null,
		valueAxis: null,
		message: null
	}
}

/** Whether a chart is a pie or a doughnut. */
export const isPie = (chart: Pick<ResolvedChart, 'type'>) => chart.type === 'pie' || chart.type === 'doughnut'

/** Whether a chart's x axis can be zoomed: line, area and scatter charts. */
export const isZoomable = (chart: Pick<ResolvedChart, 'type'>) => chart.type === 'line' || chart.type === 'area' || chart.type === 'scatter'

/**
 * The legend's entries for a chart: one per series, or one per slice on a pie (rows with no positive value make none).
 * @param hidden - the legend keys hidden now
 */
export function legendEntries(chart: ResolvedChart, hidden: ReadonlySet<number>): LegendEntry[] {
	if (isPie(chart)) {
		return pieSlices(chart).map((slice) => ({ key: slice.index, label: slice.label || `Row ${slice.index + 1}`, color: slice.color, marker: null, hidden: hidden.has(slice.index) }))
	}
	return chart.series.map((s, i) => ({
		key: i,
		label: s.name,
		color: s.color,
		marker: s.as === 'line' ? markerPath(i, markerSize * 0.7) : null,
		hidden: hidden.has(i)
	}))
}

/**
 * Lays out a whole chart in a box. Pure: the same chart, box, hidden set and zoom always give the same layout.
 * @param chart - from `resolveChart`
 * @returns every part placed; `message` is set instead of marks when nothing can be drawn
 */
export function layoutChart(chart: ResolvedChart, options: LayoutOptions): ChartLayout {
	const { width, height } = options
	const hidden = options.hidden ?? new Set<number>()
	const layout = emptyLayout(width, height)
	let area: Rect = { x: pad, y: pad, width: Math.max(0, width - 2 * pad), height: Math.max(0, height - 2 * pad) }

	if (chart.title && area.height > titleSize * 3) {
		layout.title = { text: truncateText(chart.title, area.width, titleSize), x: width / 2, y: area.y + titleSize / 2, anchor: 'middle' }
		area = { ...area, y: area.y + titleSize + pad, height: area.height - titleSize - pad }
	}

	layout.legend = layoutLegend(legendEntries(chart, hidden), area, chart.legend)
	const legend = layout.legend
	if (legend.position === 'top') area = { ...area, y: area.y + legend.rect.height + pad / 2, height: area.height - legend.rect.height - pad / 2 }
	else if (legend.position === 'bottom') area = { ...area, height: area.height - legend.rect.height - pad / 2 }
	else if (legend.position === 'right') area = { ...area, width: area.width - legend.rect.width - pad }

	if (isPie(chart)) layoutPie(chart, layout, area, hidden, options.locale)
	else layoutAxes(chart, layout, area, hidden, options.zoom ?? null, options.locale)
	return layout
}

/** Fills in a pie or doughnut's slices and labels. */
function layoutPie(chart: ResolvedChart, layout: ChartLayout, area: Rect, hidden: ReadonlySet<number>, locale: string | undefined) {
	layout.plot = area
	const slices = pieSlices(chart, hidden)
	const outer = Math.min(area.width, area.height) / 2 - 2
	if (outer < 8) {
		layout.message = 'Too small to draw.'
		return
	}
	if (slices.length === 0) {
		layout.message = 'Every slice is hidden.'
		return
	}
	const inner = chart.type === 'doughnut' ? outer * 0.58 : 0
	const cx = area.x + area.width / 2
	const cy = area.y + area.height / 2
	const angles = pieAngles(slices.map((s) => ({ index: s.index, value: s.value })))
	const marks: SliceMark[] = slices.map((slice, i) => {
		const angle = angles[i]
		const [dx, dy] = arcCentroid(angle, inner, outer)
		return {
			index: slice.index,
			d: arcPath(angle, inner, outer),
			color: slice.color,
			value: slice.value,
			share: slice.share,
			label: slice.label,
			centroid: [cx + dx, cy + dy],
			startAngle: angle.startAngle,
			endAngle: angle.endAngle
		}
	})
	layout.pie = { cx, cy, inner, outer, slices: marks }
	if (!chart.labels) return
	const middle = (inner + outer) / 2
	for (const mark of marks) {
		const text = `${formatNumber(mark.share * 100, mark.share < 0.1 ? 1 : 0, locale)}%`
		// Only where the slice is wide enough at its middle to hold the text.
		if ((mark.endAngle - mark.startAngle) * middle >= textWidth(text, fontSize) + 4) {
			layout.dataLabels.push({ text, x: mark.centroid[0], y: mark.centroid[1], anchor: 'middle' })
		}
	}
}

/**
 * Keeps a zoom inside the full domain.
 * @returns the zoom, clamped; the full domain when the zoom is absent, outside it or empty
 */
export function clampZoom(zoom: readonly [number, number] | null, full: [number, number]): [number, number] {
	if (!zoom) return full
	const low = Math.max(full[0], Math.min(zoom[0], zoom[1]))
	const high = Math.min(full[1], Math.max(zoom[0], zoom[1]))
	return high - low > (full[1] - full[0]) * 1e-6 ? [low, high] : full
}

/**
 * Widens a domain by a share of its span at each end, so scatter points at the extremes don't sit on
 * the plot's edge, half under the axis.
 * @param share - of the span, added at each end
 */
function padDomain([low, high]: [number, number], share = 0.05): [number, number] {
	const room = (high - low) * share
	return [low - room, high + room]
}

/** The room an axis title takes beside the plot, in px. */
export const titleRoom = fontSize + pad / 2
/**
 * The room the bottom tick labels take below the plot, in px. They start a full `pad` below it, clear of
 * the lowest left tick label, whose text reaches half a line below the plot's bottom edge.
 */
export const tickRoom = fontSize + pad + pad / 2
/** Where a bottom tick label's centre sits, for a plot ending at `plotBottom`. */
export const tickY = (plotBottom: number) => plotBottom + pad + fontSize / 2

/**
 * Adds the ticks, their labels (thinned so none overlap) and the grid lines of a linear x axis along the
 * plot's bottom edge: a scatter chart's x, a function plot's x.
 * @param scale - x values to px, already set to the plot's width
 * @param text - a value's label at a number of decimals (the ticks' step decides how many)
 */
export function linearXAxis(layout: Pick<ChartLayout, 'xTicks' | 'grid'>, scale: ScaleLinear<number, number>, plot: Rect, text: (digits: number) => (v: number) => string) {
	const ticks = scale.ticks(tickCount(plot.width, 64))
	const digits = ticks.length > 1 ? stepDigits(ticks[1] - ticks[0]) : 0
	const texts = ticks.map(text(digits))
	const centres = ticks.map((t) => scale(t))
	const kept = thinLabels(centres, texts.map((t) => textWidth(t, fontSize)), 8)
	for (const i of kept) layout.xTicks.push({ text: texts[i], x: centres[i], y: tickY(plot.y + plot.height), anchor: 'middle' })
	for (const t of ticks) layout.grid.push({ x1: scale(t), y1: plot.y, x2: scale(t), y2: plot.y + plot.height })
}

/**
 * Adds the tick labels and grid lines of a linear value axis up the plot's left edge.
 * @param axis - the axis' scale and ticks, from `valueScale`
 * @param label - a tick's label
 */
export function linearYAxis(layout: Pick<ChartLayout, 'yTicks' | 'grid'>, axis: ValueScale, plot: Rect, label: (v: number) => string) {
	for (const t of axis.ticks) {
		layout.yTicks.push({ text: label(t), x: plot.x - pad / 2, y: axis.scale(t), anchor: 'end' })
		layout.grid.push({ x1: plot.x, y1: axis.scale(t), x2: plot.x + plot.width, y2: axis.scale(t) })
	}
}

/** Fills in a chart with axes: column, bar, line, area, scatter and combo. */
function layoutAxes(chart: ResolvedChart, layout: ChartLayout, area: Rect, hidden: ReadonlySet<number>, zoom: readonly [number, number] | null, locale: string | undefined) {
	const shown = chart.series.map((_, i) => i).filter((i) => !hidden.has(i))
	const horizontal = chart.type === 'bar'
	const scatter = chart.type === 'scatter'
	const continuous = chart.type === 'line' || chart.type === 'area'
	const count = chart.categories.length
	layout.plot = area
	if (shown.length === 0) {
		layout.message = 'Every series is hidden.'
		return
	}

	// Stacks are of the shown series only, so hiding one closes its gap.
	const barSeries = shown.filter((i) => chart.series[i].as === 'column')
	const lineSeries = shown.filter((i) => chart.series[i].as === 'line')
	const spans = new Map<number, StackSpan[]>()
	if (chart.stacked) {
		const stacked = chart.type === 'area' ? lineSeries : barSeries
		stackValues(stacked.map((i) => chart.series[i].values)).forEach((s, k) => spans.set(stacked[k], s))
	}

	// The x domain of zoomable charts.
	let full: [number, number] = [0, 1]
	if (scatter) {
		const xs = chart.xValues.filter((v): v is number => v !== null)
		full = scaleLinear().domain(padDomain(valueDomain(xs, false))).nice().domain() as [number, number]
	} else if (continuous) {
		full = count === 1 ? [-0.5, 0.5] : [0, count - 1]
	}
	const domainX = scatter || continuous ? clampZoom(zoom, full) : full
	const near = (full[1] - full[0]) * 1e-9
	const inView = (i: number) => {
		if (scatter) {
			const x = chart.xValues[i]
			return x !== null && x >= domainX[0] - near && x <= domainX[1] + near
		}
		return !continuous || (i >= domainX[0] - near && i <= domainX[1] + near)
	}

	const values: number[] = []
	for (const s of shown) {
		const span = spans.get(s)
		chart.series[s].values.forEach((v, i) => {
			if (v === null || !inView(i)) return
			if (span) values.push(span[i][0], span[i][1])
			else values.push(v)
		})
	}
	const vDomain = scatter ? padDomain(valueDomain(values, false)) : valueDomain(values, chart.type !== 'line')

	const small = area.height < 140 || area.width < 180
	const xTitle = chart.axes.x && !small ? chart.axes.x : null
	const yTitle = chart.axes.y && !small ? chart.axes.y : null
	const valueColumn = chart.series[shown[0]].column
	const valueText = (digits: number) => (v: number) => formatValue(chart, v, valueColumn, locale, digits)
	const xText = (digits: number) => (v: number) => formatValue(chart, v, chart.xColumn, locale, digits)

	// Data labels go past the end of the longest bar or column, so that end needs room for one.
	const widestDataLabel = chart.labels ? Math.max(0, ...shown.flatMap((s) => chart.series[s].values.map((v) => (v === null ? 0 : textWidth(formatValue(chart, v, chart.series[s].column, locale), fontSize))))) : 0
	const top = area.y + fontSize / 2 + (chart.labels && !horizontal ? fontSize + 4 : 0)
	const bottom = area.y + area.height - tickRoom - (xTitle ? titleRoom : 0)
	const left0 = area.x + (yTitle ? titleRoom : 0)
	const right0 = area.x + area.width

	// The value scale, and the left margin its labels (or the category labels) need.
	let plotLeft: number
	let plotRight: number
	let yScale: ReturnType<typeof valueScale> | null = null
	let categoryWidth = 0
	if (horizontal) {
		categoryWidth = Math.min(Math.max(...chart.categories.map((c) => textWidth(c, fontSize))), area.width * 0.35)
		plotLeft = left0 + categoryWidth + pad / 2
		const widest = Math.max(...vDomain.map((v) => textWidth(valueText(2)(v), fontSize)))
		plotRight = right0 - Math.max(pad / 2, widest / 2, widestDataLabel ? widestDataLabel + 4 : 0)
	} else {
		yScale = valueScale(vDomain, [bottom, top], tickCount(bottom - top, 36))
		const widest = Math.max(...yScale.ticks.map((t) => textWidth(valueText(yScale!.digits)(t), fontSize)))
		plotLeft = left0 + widest + pad / 2
		let overhang = 0
		if (continuous) overhang = Math.min(40, textWidth(chart.categories[count - 1] ?? '', fontSize) / 2)
		if (scatter) overhang = Math.min(40, textWidth(xText(2)(full[1]), fontSize) / 2)
		plotRight = right0 - Math.max(pad / 2, overhang)
	}
	const plot: Rect = { x: plotLeft, y: top, width: plotRight - plotLeft, height: bottom - top }
	layout.plot = plot
	if (plot.width < 24 || plot.height < 24) {
		layout.message = 'Too small to draw.'
		return
	}

	if (xTitle) layout.xTitle = { text: truncateText(xTitle, plot.width, fontSize), x: plot.x + plot.width / 2, y: area.y + area.height - fontSize / 2, anchor: 'middle' }
	if (yTitle) layout.yTitle = { text: truncateText(yTitle, plot.height, fontSize), x: area.x + fontSize / 2, y: plot.y + plot.height / 2, anchor: 'middle', rotate: -90 }

	// The value axis.
	const valueAxis = horizontal ? valueScale(vDomain, [plot.x, plot.x + plot.width], tickCount(plot.width, 64)) : yScale!
	const value = valueAxis.scale
	layout.valueAxis = { domain: value.domain() as [number, number], range: value.range() as [number, number], horizontal }
	const [vLow, vHigh] = value.domain()
	const zero = Math.max(vLow, Math.min(0, vHigh))
	const labelOf = valueText(valueAxis.digits)
	if (horizontal) {
		const centres = valueAxis.ticks.map((t) => value(t))
		const texts = valueAxis.ticks.map(labelOf)
		const kept = thinLabels(centres, texts.map((t) => textWidth(t, fontSize)), 8)
		for (const i of kept) layout.xTicks.push({ text: texts[i], x: centres[i], y: tickY(plot.y + plot.height), anchor: 'middle' })
		for (const t of valueAxis.ticks) layout.grid.push({ x1: value(t), y1: plot.y, x2: value(t), y2: plot.y + plot.height })
		layout.axisLines.push({ x1: value(zero), y1: plot.y, x2: value(zero), y2: plot.y + plot.height })
	} else {
		linearYAxis(layout, valueAxis, plot, labelOf)
		layout.axisLines.push({ x1: plot.x, y1: value(zero), x2: plot.x + plot.width, y2: value(zero) })
	}

	// The category (or scatter x) axis.
	const indexes = chart.categories.map((_, i) => i)
	const band = scaleBand<number>()
		.domain(indexes)
		.range(horizontal ? [plot.y, plot.y + plot.height] : [plot.x, plot.x + plot.width])
		.paddingInner(0.2)
		.paddingOuter(0.1)
	const xScale = scaleLinear().domain(domainX).range([plot.x, plot.x + plot.width])
	if (scatter) {
		layout.zoom = { domain: domainX, full, range: [plot.x, plot.x + plot.width] }
		linearXAxis(layout, xScale, plot, xText)
	} else {
		layout.categoryAxis = horizontal ? 'y' : 'x'
		if (continuous) layout.zoom = { domain: domainX, full, range: [plot.x, plot.x + plot.width] }
		layout.categoryCentres = indexes.map((i) => (continuous ? (inView(i) ? xScale(i) : NaN) : band(i)! + band.bandwidth() / 2))
		const visible = indexes.filter((i) => Number.isFinite(layout.categoryCentres[i]))
		const centres = visible.map((i) => layout.categoryCentres[i])
		if (horizontal) {
			const texts = visible.map((i) => truncateText(chart.categories[i], categoryWidth, fontSize))
			const kept = thinLabels(centres, texts.map(() => fontSize), 2)
			for (const k of kept) layout.yTicks.push({ text: texts[k], x: plot.x - pad / 2, y: centres[k], anchor: 'end' })
		} else {
			const texts = visible.map((i) => truncateText(chart.categories[i], plot.width * 0.4, fontSize))
			const widths = texts.map((t) => textWidth(t, fontSize))
			const kept = thinLabels(centres, widths, 6)
			for (const k of kept) {
				// Kept inside the box at its ends.
				const x = Math.min(Math.max(centres[k], widths[k] / 2), layout.width - widths[k] / 2)
				layout.xTicks.push({ text: texts[k], x, y: tickY(plot.y + plot.height), anchor: 'middle' })
			}
		}
	}

	const valueLabel = (v: number, s: number) => formatValue(chart, v, chart.series[s].column, locale)

	// Bars and columns.
	if (barSeries.length > 0 && !scatter && !continuous) {
		const inner = scaleBand<number>().domain(barSeries).range([0, band.bandwidth()]).padding(0.08)
		for (const s of barSeries) {
			const span = spans.get(s)
			chart.series[s].values.forEach((v, i) => {
				if (v === null) return
				const [from, to] = span ? span[i] : [0, v]
				const offset = band(i)! + (span ? 0 : inner(s)!)
				const thickness = span ? band.bandwidth() : inner.bandwidth()
				const a = value(from)
				const b = value(to)
				const bar: BarMark = horizontal
					? { series: s, index: i, x: Math.min(a, b), y: offset, width: Math.abs(b - a), height: thickness, value: v, color: chart.series[s].color }
					: { series: s, index: i, x: offset, y: Math.min(a, b), width: thickness, height: Math.abs(b - a), value: v, color: chart.series[s].color }
				layout.bars.push(bar)
				if (chart.labels) {
					const text = valueLabel(v, s)
					const label = barLabel(bar, text, horizontal, !!span, v < 0, plot)
					if (label) layout.dataLabels.push(label)
				}
			})
		}
	}

	// Lines, areas and their points.
	const xOf = (i: number) => (continuous ? xScale(i) : band(i)! + band.bandwidth() / 2)
	const first = continuous ? Math.max(0, Math.floor(domainX[0]) - 1) : 0
	const last = continuous ? Math.min(count - 1, Math.ceil(domainX[1]) + 1) : count - 1
	const inViewCount = indexes.filter(inView).length
	const spacing = scatter ? Infinity : continuous ? plot.width / Math.max(1, inViewCount - 1) : band.step()
	if (!scatter) {
		for (const s of lineSeries) {
			const series = chart.series[s]
			const span = spans.get(s)
			const tops: PlotPoint[] = []
			const fills: AreaPoint[] = []
			for (let i = first; i <= last; i++) {
				const v = series.values[i]
				if (v === null) {
					tops.push(null)
					fills.push(null)
					continue
				}
				const x = xOf(i)
				const topValue = span ? span[i][1] : v
				const bottomValue = span ? span[i][0] : zero
				tops.push({ x, y: value(topValue) })
				fills.push({ x, y0: value(bottomValue), y1: value(topValue) })
				if (inView(i)) {
					layout.points.push({ series: s, index: i, x, y: value(topValue), value: v, color: series.color, marker: markerPath(s, markerSize), shown: spacing >= 8 })
					if (chart.labels) layout.dataLabels.push({ text: valueLabel(v, s), x, y: value(topValue) - pad / 2 - fontSize / 2, anchor: 'middle' })
				}
			}
			if (chart.type === 'area') layout.areas.push({ series: s, d: areaPath(fills), color: series.color })
			layout.lines.push({ series: s, d: linePath(tops), color: series.color })
		}
	} else {
		for (const s of shown) {
			const series = chart.series[s]
			series.values.forEach((v, i) => {
				const x = chart.xValues[i]
				if (v === null || x === null || !inView(i)) return
				layout.points.push({ series: s, index: i, x: xScale(x), y: value(v), value: v, color: series.color, marker: markerPath(s, markerSize), shown: true })
				if (chart.labels) layout.dataLabels.push({ text: valueLabel(v, s), x: xScale(x), y: value(v) - pad / 2 - fontSize / 2, anchor: 'middle' })
			})
		}
	}
}

/**
 * Where a bar's value label goes: past its end, or inside it on a stack (only when it fits there). A
 * label that would leave the plot past the end (a long negative bar, whose far side holds the axis
 * labels) goes on the bar's other side, past the zero line, instead.
 * @param negative - the bar grows down (or left), so the label goes the other way
 * @param plot - the plot the label must stay in
 */
function barLabel(bar: BarMark, text: string, horizontal: boolean, stacked: boolean, negative: boolean, plot: Rect): TextMark | null {
	const width = textWidth(text, fontSize)
	if (stacked) {
		const fits = horizontal ? bar.width >= width + 4 && bar.height >= fontSize : bar.height >= fontSize + 2 && bar.width >= width
		return fits ? { text, x: bar.x + bar.width / 2, y: bar.y + bar.height / 2, anchor: 'middle' } : null
	}
	if (horizontal) {
		const y = bar.y + bar.height / 2
		const before: TextMark = { text, x: bar.x - 4, y, anchor: 'end' }
		const after: TextMark = { text, x: bar.x + bar.width + 4, y, anchor: 'start' }
		const beforeFits = bar.x - 4 - width >= plot.x
		const afterFits = bar.x + bar.width + 4 + width <= plot.x + plot.width
		if (negative) return beforeFits || !afterFits ? before : after
		return afterFits || !beforeFits ? after : before
	}
	const x = bar.x + bar.width / 2
	const above: TextMark = { text, x, y: bar.y - 4 - fontSize / 2, anchor: 'middle' }
	const below: TextMark = { text, x, y: bar.y + bar.height + 4 + fontSize / 2, anchor: 'middle' }
	const aboveFits = bar.y - 4 - fontSize >= plot.y - fontSize / 2
	const belowFits = bar.y + bar.height + 4 + fontSize <= plot.y + plot.height
	if (negative) return belowFits || !aboveFits ? below : above
	return aboveFits || !belowFits ? above : below
}
