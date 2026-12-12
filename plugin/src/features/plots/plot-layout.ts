/*
	──────────────────────────────
	          Plot layout
	──────────────────────────────
	Works out where everything of a function plot goes, as plain numbers and path strings, with the
	charts' own pieces: their title and legend, their linear axes (`linearXAxis`, `linearYAxis`), sizes,
	number formatting and tooltips. `Plot.svelte` only draws what this returns.

	→ KEY: the part of the plane shown is the block's `x from` / `y from` where given. Otherwise x is the
	  `y = …` curves' range, and y (or both, for parametric and polar curves) fits the curves, ignoring the
	  few values that run off near a pole (`robustSpan`), so `TAN($x)` shows its shape, not a spike.
	→ KEY: parametric and polar plots that fix neither x nor y keep both axes at one scale, so a circle
	  is round.
	→ NOTE: curves are sampled HERE, after the plot's size is known, since how finely is a question of
	  pixels (`sampling.ts`).
	→ NOTE: implicit curves and regions are drawn here too, on a grid sized from the plot's pixels and
	  shared by all of them (`implicit.ts`); with nothing else to fit, they show -10 to 10 at one scale.
	  Contour plots and heat maps share that grid budget; vector and slope fields are drawn at points
	  `fieldSpacing` px apart (`fields.ts`). A plot with a heat map keeps room on its right for one colour
	  bar, the first heat map's.
*/

import { scaleLinear } from 'd3-scale'
import { fontSize, layoutLegend, linearXAxis, linearYAxis, pad, tickRoom, titleSize, type LegendLayout, type Rect, type Segment, type TextMark } from '../charts/layout'
import { formatNumber, stepDigits, textWidth, tickCount, truncateText, valueScale, type ValueScale } from '../charts/scales'
import { linePath } from '../charts/shapes'
import type { TooltipContent } from '../charts/interaction'
import type { Mark } from './marks'
import { defaultRanges, type PlotFigure } from './plot-model'
import { evenSamples, robustSpan, sampleCurve, type PlanePoint } from './sampling'
import { affordableGrid, contourSegments, gridSize, joinSegments, regionShapes, sampleGrid, type Grid } from './implicit'
import { affordableSpacing, arrowPath, contourLevels, heatCells, rampStops, slopeDashes, solutionCurve, valueSpan, vectorArrows, type Frame } from './fields'
import { limitNotice, type WorkLimit } from './work-limit'

/** A curve's sampled point, on screen and in the plane. */
export interface PlotPointMark {
	/** On screen, px (kept within a few plot heights of the plot, so path data stays small). */
	x: number
	y: number
	/** In the plane. */
	dataX: number
	dataY: number
	/** More for the tooltip about this point: a contour line's level, an arrow's vector, a dash's slope. */
	values?: { name: string; value: number }[]
}

/** A heat map's cells of one colour, on screen: one path of rectangles, so a map draws at most `heatSteps` elements. */
export interface HeatShade {
	color: string
	/** Its cells, as SVG path data. */
	d: string
}

/** One curve, placed. */
export interface CurveMark {
	/** Its index in the figure's curves. */
	index: number
	label: string
	color: string
	/** The line, broken at gaps and jumps (for an implicit curve or a region, its segments). */
	d: string
	/** Its drawn points, for the tooltip. */
	points: PlotPointMark[]
	/** A region's shading; null for a curve. */
	fill: string | null
	/** Its line is dashed: the edge of a region that leaves it out (`<`, `>`). */
	dashed: boolean
	/** Short thin strokes drawn under its line: a vector field's arrows, a slope field's dashes; null for none. */
	strokes: string | null
	/** A heat map's cells, one path per colour; empty for the others. */
	shades: HeatShade[]
	/** Text on the curve: a contour line's level. */
	labels: TextMark[]
	/** A heat map's sampled grid and colour span, for the value under the pointer; null for the others. */
	heat: { grid: Grid; span: [number, number] } | null
}

/** The colour bar of a plot with a heat map: the ramp from its low value (bottom) to its high one (top). */
export interface ColorBar {
	/** The bar itself, px. */
	x: number
	y: number
	width: number
	height: number
	/** The ramp's colours, bottom to top. */
	stops: readonly string[]
	/** Its values, beside it. */
	ticks: TextMark[]
	/** The values its ends stand for. */
	span: [number, number]
}

/** A zero, extreme or crossing, placed. */
export interface PlacedMark extends Mark {
	/** On screen, px. */
	px: number
	py: number
	color: string
	/** Its coordinates as text beside it; null when there are too many marks to label. */
	text: TextMark | null
}

/** Everything a plot draws, placed. */
export interface PlotLayout {
	width: number
	height: number
	title: TextMark | null
	legend: LegendLayout
	plot: Rect
	grid: Segment[]
	/** The x and y axes (the lines through 0), where they are in view. */
	axisLines: Segment[]
	xTicks: TextMark[]
	yTicks: TextMark[]
	curves: CurveMark[]
	marks: PlacedMark[]
	/** The part of the plane shown. */
	view: { x: [number, number]; y: [number, number] }
	/** Drawn in the plot instead of curves when there is nothing to draw. */
	message: string | null
	/** Drawn in a corner of the plot when it was too slow to work out in full (`work-limit.ts`). */
	notice: string | null
	/** The first heat map's colour bar; null without one. */
	colorBar: ColorBar | null
}

/** How a plot is laid out. */
export interface PlotLayoutOptions {
	width: number
	height: number
	/** The marks to place (from `plotMarks`); absent: none. */
	marks?: Mark[]
	/** A BCP 47 tag for number formatting; absent: the system's. */
	locale?: string
	/** The drawing's time (shared with the marks'); absent: curves are worked out in full. */
	limit?: WorkLimit
}

/** Above this many marks, they're drawn without their coordinates beside them. */
const maxLabelledMarks = 12

/** The room a colour bar takes on the plot's right, px: the bar, and its values beside it. */
const colorBarRoom = 56

/** The kinds of curve sampled as a line along their variable (the others are fields of the plane). */
const tracedKinds = new Set(['explicit', 'parametric', 'polar'])

/** Whether a curve is sampled on the shared grid (implicit curves, regions, contour plots, heat maps). */
const onGrid = (curve: PlotFigure['curves'][number]) => !!curve.field && (!!curve.relation || curve.kind === 'contour' || curve.kind === 'heatmap')

/**
 * The part of the plane a plot shows before rounding: see the section note.
 * @returns x and y, each low to high and never empty, and whether both must keep one scale
 */
export function plotView(figure: PlotFigure): { x: [number, number]; y: [number, number]; equal: boolean } {
	const explicit = figure.curves.filter((c) => c.kind === 'explicit')
	let x = figure.view.x
	if (!x && explicit.length) x = [Math.min(...explicit.map((c) => c.range[0])), Math.max(...explicit.map((c) => c.range[1]))]
	// (Implicit curves, regions and fields have no samples to fit: with nothing else, they show -10 to 10.)
	const traced = figure.curves.filter((c) => tracedKinds.has(c.kind))
	const samples = traced.flatMap((c) => (c.table ? c.table.flat() : evenSamples(c.point, c.kind === 'explicit' && x ? clip(c.range, x) ?? c.range : c.range)))
	if (!x) x = samples.length ? padded(robustSpan(samples.map((p) => p.x))) : [...defaultRanges.x]
	const inX = samples.filter((p) => p.x >= x![0] && p.x <= x![1])
	const y = figure.view.y ?? (inX.length ? padded(robustSpan(inX.map((p) => p.y))) : [...defaultRanges.x])
	const equal = explicit.length === 0 && figure.curves.length > 0 && !figure.view.x && !figure.view.y
	return { x, y, equal }
}

/** A px coordinate to two decimals, keeping path data short. */
const round = (v: number) => Math.round(v * 100) / 100

/** A span widened by 5 % at each end, so a curve's highest point isn't on the plot's edge. */
function padded([low, high]: [number, number]): [number, number] {
	const room = (high - low) * 0.05
	return [low - room, high + room]
}

/** The overlap of two ranges, or null when they don't meet. */
function clip(range: readonly [number, number], within: readonly [number, number]): [number, number] | null {
	const low = Math.max(range[0], within[0])
	const high = Math.min(range[1], within[1])
	return high > low ? [low, high] : null
}

/** A linear axis over an exact domain (not rounded outward), with its ticks. */
function exactScale(domain: [number, number], range: [number, number], count: number): ValueScale {
	const scale = scaleLinear().domain(domain).range(range)
	const ticks = scale.ticks(Math.max(2, count))
	return { scale, ticks, digits: ticks.length > 1 ? stepDigits(ticks[1] - ticks[0]) : 0 }
}

/**
 * Lays out a whole plot in a box. Pure: the same figure, box and marks always give the same layout, except
 * that with a `limit` a plot too slow to work out in time is drawn coarser (and says so in `notice`).
 * @param figure - from `plotFigure`
 * @param options - its box, marks and time; sets `options.limit.coarser` when time runs out
 */
export function layoutPlot(figure: PlotFigure, options: PlotLayoutOptions): PlotLayout {
	const { width, height, locale } = options
	const number = (digits: number) => (v: number) => formatNumber(v, digits, locale)
	let area: Rect = { x: pad, y: pad, width: Math.max(0, width - 2 * pad), height: Math.max(0, height - 2 * pad) }
	const layout: PlotLayout = {
		width,
		height,
		title: null,
		legend: { items: [], more: null, position: 'none', rect: { x: 0, y: 0, width: 0, height: 0 } },
		plot: area,
		grid: [],
		axisLines: [],
		xTicks: [],
		yTicks: [],
		curves: [],
		marks: [],
		view: { x: [-1, 1], y: [-1, 1] },
		message: null,
		notice: null,
		colorBar: null
	}

	if (figure.title && area.height > titleSize * 3) {
		layout.title = { text: truncateText(figure.title, area.width, titleSize), x: width / 2, y: area.y + titleSize / 2, anchor: 'middle' }
		area = { ...area, y: area.y + titleSize + pad, height: area.height - titleSize - pad }
	}
	const entries = figure.curves.map((c, i) => ({ key: i, label: c.label, color: c.color, marker: null, hidden: false }))
	layout.legend = layoutLegend(entries, area, 'bottom')
	if (layout.legend.position === 'bottom') area = { ...area, height: area.height - layout.legend.rect.height - pad / 2 }
	const firstHeat = figure.curves.findIndex((c) => c.kind === 'heatmap')
	// (No colour bar where there is no room for it: a narrow plot reads its values from the tooltip.)
	const barRoom = firstHeat >= 0 && area.width > colorBarRoom * 3
	if (barRoom) area = { ...area, width: area.width - colorBarRoom }

	const view = plotView(figure)
	const top = area.y + fontSize / 2
	const bottom = area.y + area.height - tickRoom
	// A y axis the block didn't fix is rounded outward to nice ticks, as a chart's value axis is.
	let yAxis = figure.view.y || view.equal ? exactScale(view.y, [bottom, top], tickCount(bottom - top, 36)) : valueScale(view.y, [bottom, top], tickCount(bottom - top, 36))
	const widest = Math.max(0, ...yAxis.ticks.map((t) => textWidth(number(yAxis.digits)(t), fontSize)))
	const plotLeft = area.x + widest + pad / 2
	const overhang = Math.min(40, textWidth(number(2)(view.x[1]), fontSize) / 2)
	const plot: Rect = { x: plotLeft, y: top, width: area.x + area.width - Math.max(pad / 2, overhang) - plotLeft, height: bottom - top }
	layout.plot = plot
	if (plot.width < 24 || plot.height < 24) {
		layout.message = 'Too small to draw.'
		return layout
	}

	let xDomain: [number, number] = view.x
	let yDomain = yAxis.scale.domain() as [number, number]
	if (view.equal) {
		// One scale for both: the axis with fewer units per pixel widens about its middle.
		const unit = Math.max((xDomain[1] - xDomain[0]) / plot.width, (yDomain[1] - yDomain[0]) / plot.height)
		const widen = ([low, high]: [number, number], px: number): [number, number] => [(low + high) / 2 - (unit * px) / 2, (low + high) / 2 + (unit * px) / 2]
		xDomain = widen(xDomain, plot.width)
		yDomain = widen(yDomain, plot.height)
		yAxis = exactScale(yDomain, [bottom, top], tickCount(bottom - top, 36))
	}
	layout.view = { x: xDomain, y: yDomain }
	const xScale = scaleLinear().domain(xDomain).range([plot.x, plot.x + plot.width])
	const yScale = yAxis.scale

	linearXAxis(layout, xScale, plot, number)
	linearYAxis(layout, yAxis, plot, number(yAxis.digits))
	if (yDomain[0] <= 0 && yDomain[1] >= 0) layout.axisLines.push({ x1: plot.x, y1: yScale(0), x2: plot.x + plot.width, y2: yScale(0) })
	if (xDomain[0] <= 0 && xDomain[1] >= 0) layout.axisLines.push({ x1: xScale(0), y1: plot.y, x2: xScale(0), y2: plot.y + plot.height })

	if (figure.curves.length === 0) {
		layout.message = 'Nothing to plot yet: add a line such as y = $x^2.'
		return layout
	}

	// (Points far outside are pulled in to a few plot sizes away: the clip hides them either way.)
	const clampX = (v: number) => Math.max(plot.x - 4 * plot.width, Math.min(plot.x + 5 * plot.width, v))
	const clampY = (v: number) => Math.max(plot.y - 4 * plot.height, Math.min(plot.y + 5 * plot.height, v))
	const sampleView = { x: xDomain, y: yDomain, width: plot.width, height: plot.height }
	const toScreen = (p: PlanePoint) => ({ x: clampX(xScale(p.x)), y: clampY(yScale(p.y)), dataX: p.x, dataY: p.y })
	// Implicit curves, regions, contour plots and heat maps share one grid budget (`implicit.ts`).
	const fields = figure.curves.filter(onGrid).length
	const grid = gridSize(plot.width, plot.height, fields)
	let fieldsLeft = fields
	const frame: Frame = {
		...plot,
		toScreen: (p) => ({ x: xScale(p.x), y: yScale(p.y) }),
		toPlane: (p) => ({ x: xScale.invert(p.x), y: yScale.invert(p.y) })
	}
	const blank = { fill: null, dashed: false, strokes: null, shades: [], labels: [], heat: null }
	/** A curve's field sampled on its share of the grid (fewer cells when time is short). */
	const gridOf = (field: NonNullable<PlotFigure['curves'][number]['field']>) => {
		const size = options.limit ? affordableGrid(field, xDomain, yDomain, grid, options.limit, 1 / fieldsLeft) : grid
		fieldsLeft--
		return sampleGrid(field, xDomain, yDomain, size.cols, size.rows)
	}
	/** Lines as SVG path data. */
	const pathOf = (lines: PlotPointMark[][]) => lines.map((line) => `M${line.map((q) => `${round(q.x)} ${round(q.y)}`).join('L')}`).join('')
	figure.curves.forEach((curve, index) => {
		const identity = { index, label: curve.label, color: curve.color }
		if (curve.kind === 'heatmap' && curve.field) {
			const sampled = gridOf(curve.field)
			const span = valueSpan(sampled.values)
			const byColor = new Map<string, string[]>()
			for (const cell of span ? heatCells(sampled, span) : []) {
				const [x1, x2] = [xScale(cell.x), xScale(cell.x + cell.width)]
				const [y1, y2] = [yScale(cell.y), yScale(cell.y + cell.height)]
				// (A hair wider than the cell, so no seam of the background shows between neighbours.)
				const [left, top] = [round(Math.min(x1, x2)), round(Math.min(y1, y2))]
				const rect = `M${left} ${top}h${round(Math.abs(x2 - x1) + 0.5)}v${round(Math.abs(y2 - y1) + 0.5)}h${-round(Math.abs(x2 - x1) + 0.5)}Z`
				byColor.set(cell.color, [...(byColor.get(cell.color) ?? []), rect])
			}
			const shades = [...byColor].map(([color, rects]) => ({ color, d: rects.join('') }))
			layout.curves.push({ ...identity, ...blank, d: '', points: [], shades, heat: span ? { grid: sampled, span } : null })
			if (index === firstHeat && span && barRoom) layout.colorBar = colorBarOf(span, plot, number)
			return
		}
		if (curve.kind === 'contour' && curve.field) {
			const field = curve.field
			const sampled = gridOf(field)
			const span = valueSpan(sampled.values)
			const levels = curve.levels ?? (span ? contourLevels(span) : [])
			const lines: PlotPointMark[][] = []
			const labels: TextMark[] = []
			for (const level of levels) {
				const shifted: Grid = { ...sampled, values: sampled.values.map((v) => v - level) }
				const atLevel = (x: number, y: number) => {
					const v = field(x, y)
					return v === null ? null : v - level
				}
				const values = [{ name: 'level', value: level }]
				const placed = joinSegments(contourSegments(atLevel, shifted, options.limit)).map((line) => line.map((p) => ({ ...toScreen(p), values })))
				lines.push(...placed)
				const label = levelLabel(placed, formatNumber(level, 4, locale), plot, labels)
				if (label) labels.push(label)
			}
			layout.curves.push({ ...identity, ...blank, d: pathOf(lines), points: lines.flat(), labels })
			return
		}
		// (A field's share of the time left: the curves still to draw share it equally.)
		const share = 1 / (figure.curves.length - index)
		if (curve.kind === 'vectors' && curve.vector) {
			const vector = curve.vector
			const arrows = vectorArrows(vector, frame, affordableSpacing((p) => vector(p.x, p.y), frame, options.limit, share))
			const points = arrows.map((a) => ({ x: (a.from.x + a.to.x) / 2, y: (a.from.y + a.to.y) / 2, dataX: a.at.x, dataY: a.at.y, values: [{ name: 'arrow x', value: a.vector.x }, { name: 'arrow y', value: a.vector.y }] }))
			layout.curves.push({ ...identity, ...blank, d: '', points, strokes: arrows.map(arrowPath).join('') })
			return
		}
		if (curve.kind === 'slopes' && curve.field) {
			const slope = curve.field
			const dashes = slopeDashes(slope, frame, affordableSpacing((p) => slope(p.x, p.y), frame, options.limit, share / 2))
			const r = round
			const strokes = dashes.map((d) => `M${r(d.from.x)} ${r(d.from.y)}L${r(d.to.x)} ${r(d.to.y)}`).join('')
			const lines = curve.through.map((start) => solutionCurve(curve.field!, start, { x: xDomain, y: yDomain }, plot.width, options.limit).map(toScreen))
			const dashPoints = dashes.map((d) => ({ x: (d.from.x + d.to.x) / 2, y: (d.from.y + d.to.y) / 2, dataX: d.at.x, dataY: d.at.y, values: [{ name: 'dy/dx', value: d.slope }] }))
			layout.curves.push({ ...identity, ...blank, d: pathOf(lines), points: [...lines.flat(), ...dashPoints], strokes })
			return
		}
		if (curve.field && curve.relation) {
			const sampledGrid = gridOf(curve.field)
			const lines = joinSegments(contourSegments(curve.field, sampledGrid, options.limit)).map((line) => line.map(toScreen))
			const { relation } = curve
			let fill: string | null = null
			if (relation !== '=') {
				const region = regionShapes(sampledGrid, relation)
				const px = (p: PlanePoint) => `${round(xScale(p.x))} ${round(yScale(p.y))}`
				const rects = region.rects.map((r) => `M${px({ x: r.x, y: r.y })}H${round(xScale(r.x + r.width))}V${round(yScale(r.y + r.height))}H${round(xScale(r.x))}Z`)
				const polygons = region.polygons.map((poly) => `M${poly.map(px).join('L')}Z`)
				fill = rects.join('') + polygons.join('')
			}
			layout.curves.push({ ...identity, ...blank, d: pathOf(lines), points: lines.flat(), fill, dashed: relation === '<' || relation === '>' })
			return
		}
		if (curve.table) {
			// A table (an ODE's answer): its own points, joined, nothing sampled.
			const lines = curve.table.map((line) => line.map((p) => ({ x: clampX(xScale(p.x)), y: clampY(yScale(p.y)), dataX: p.x, dataY: p.y })))
			layout.curves.push({ ...identity, ...blank, d: pathOf(lines), points: lines.flat() })
			return
		}
		const range = curve.kind === 'explicit' ? clip(curve.range, xDomain) : curve.range
		const sampled = range ? sampleCurve(curve.point, range, sampleView, { limit: options.limit }) : []
		const onScreen = sampled.map((p) => (p ? { x: clampX(xScale(p.x)), y: clampY(yScale(p.y)), dataX: p.x, dataY: p.y } : null))
		layout.curves.push({ ...identity, ...blank, d: linePath(onScreen), points: onScreen.filter((p): p is PlotPointMark => p !== null) })
	})

	const inView = (p: PlanePoint) => p.x >= xDomain[0] && p.x <= xDomain[1] && p.y >= yDomain[0] && p.y <= yDomain[1]
	const marks = (options.marks ?? []).filter(inView)
	for (const mark of marks) {
		const px = xScale(mark.x)
		const py = yScale(mark.y)
		let text: TextMark | null = null
		if (marks.length <= maxLabelledMarks) {
			const words = `(${formatNumber(mark.x, 3, locale)}, ${formatNumber(mark.y, 3, locale)})`
			const right = px + 6 + textWidth(words, fontSize) <= plot.x + plot.width
			text = { text: words, x: right ? px + 6 : px - 6, y: Math.max(plot.y + fontSize / 2, py - fontSize), anchor: right ? 'start' : 'end' }
		}
		layout.marks.push({ ...mark, px, py, color: figure.curves[mark.curve]?.color ?? 'accent', text })
	}
	layout.notice = limitNotice(options.limit)
	return layout
}

/**
 * The colour bar beside a plot's right edge: the ramp over `span`, with its ends' and a few round values.
 * @param number - formats a value with this many decimals
 */
function colorBarOf(span: [number, number], plot: Rect, number: (digits: number) => (v: number) => string): ColorBar {
	const bar = { x: plot.x + plot.width + pad * 1.5, y: plot.y, width: 10, height: plot.height }
	const scale = scaleLinear().domain(span).range([bar.y + bar.height, bar.y])
	const values = scale.ticks(Math.max(2, Math.floor(bar.height / 40)))
	const digits = values.length > 1 ? stepDigits(values[1] - values[0]) : 2
	const ticks = values.map((v) => ({ text: number(digits)(v), x: bar.x + bar.width + 4, y: scale(v), anchor: 'start' as const }))
	return { ...bar, stops: rampStops, ticks, span }
}

/** How far apart two contour labels keep, px. */
const labelGap = 40

/**
 * Where a contour line's level is written: on one of its lines long enough to carry it (60 px), longest
 * first, at its middle or a quarter of the way either side, inside the plot and `labelGap` px from every
 * label already placed (`taken`); null where there is no such place.
 */
function levelLabel(lines: PlotPointMark[][], text: string, plot: Rect, taken: readonly TextMark[]): TextMark | null {
	const measured = lines.map((line) => {
		let length = 0
		for (let i = 1; i < line.length; i++) length += Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y)
		return { line, length }
	})
	measured.sort((a, b) => b.length - a.length)
	for (const { line, length } of measured) {
		if (length < 60) break
		for (const part of [0.5, 0.25, 0.75]) {
			const at = line[Math.floor((line.length - 1) * part)]
			const inside = at.x > plot.x + 10 && at.x < plot.x + plot.width - 10 && at.y > plot.y + 8 && at.y < plot.y + plot.height - 8
			if (inside && taken.every((t) => Math.hypot(t.x - at.x, t.y - at.y) >= labelGap)) return { text, x: at.x, y: at.y, anchor: 'middle' }
		}
	}
	return null
}

/** What the pointer is over: a mark, or the nearest drawn point of a curve. */
export interface PlotHit {
	/** Where to put the highlight, px. */
	x: number
	y: number
	curve: number
	dataX: number
	dataY: number
	mark: PlacedMark | null
	/** More for the tooltip: a contour line's level, an arrow's vector, a heat map's value. */
	values?: { name: string; value: number }[]
}

/**
 * The mark or curve point nearest a pointer, within reach.
 * @param x - the pointer, in the plot's own px
 * @param reach - how far away a curve point may be, px (marks are taken first, within 10 px)
 */
export function nearestPlotHit(layout: PlotLayout, x: number, y: number, reach = 24): PlotHit | null {
	const { plot } = layout
	if (x < plot.x - 4 || x > plot.x + plot.width + 4 || y < plot.y - 4 || y > plot.y + plot.height + 4) return null
	let best: PlotHit | null = null
	let bestDistance = 10
	for (const mark of layout.marks) {
		const d = Math.hypot(mark.px - x, mark.py - y)
		if (d <= bestDistance) {
			best = { x: mark.px, y: mark.py, curve: mark.curve, dataX: mark.x, dataY: mark.y, mark }
			bestDistance = d
		}
	}
	if (best) return best
	bestDistance = reach
	for (const curve of layout.curves) {
		for (const p of curve.points) {
			const d = Math.hypot(p.x - x, p.y - y)
			if (d <= bestDistance && p.y >= plot.y && p.y <= plot.y + plot.height) {
				best = { x: p.x, y: p.y, curve: curve.index, dataX: p.dataX, dataY: p.dataY, mark: null, values: p.values }
				bestDistance = d
			}
		}
	}
	if (best) return best
	// Over a heat map: its value under the pointer (the top one, drawn last).
	const heat = [...layout.curves].reverse().find((c) => c.heat)
	if (!heat?.heat || x < plot.x || x > plot.x + plot.width || y < plot.y || y > plot.y + plot.height) return null
	const dataX = layout.view.x[0] + ((x - plot.x) / plot.width) * (layout.view.x[1] - layout.view.x[0])
	const dataY = layout.view.y[1] - ((y - plot.y) / plot.height) * (layout.view.y[1] - layout.view.y[0])
	const value = gridValue(heat.heat.grid, dataX, dataY)
	return value === null ? null : { x, y, curve: heat.index, dataX, dataY, mark: null, values: [{ name: 'value', value }] }
}

/** A sampled grid's value at a point of the plane, from its nearest corner; null outside it or where it has none. */
export function gridValue(grid: Grid, x: number, y: number): number | null {
	const i = Math.round(((x - grid.x[0]) / (grid.x[1] - grid.x[0])) * grid.cols)
	const j = Math.round(((y - grid.y[0]) / (grid.y[1] - grid.y[0])) * grid.rows)
	if (i < 0 || j < 0 || i > grid.cols || j > grid.rows) return null
	const value = grid.values[j * (grid.cols + 1) + i]
	return Number.isFinite(value) ? value : null
}

/** The words for each kind of mark. */
const markNames: Record<Mark['kind'], string> = { zero: 'Zero', maximum: 'Maximum', minimum: 'Minimum', intersection: 'Intersection' }

/**
 * What the tooltip says about a hit: the curve (or the mark), and the point's x and y. It names the
 * curve in words, so it never relies on colour.
 */
export function plotTooltip(layout: PlotLayout, hit: PlotHit, locale?: string): TooltipContent {
	const curve = layout.curves.find((c) => c.index === hit.curve)
	const color = curve?.color ?? 'accent'
	const other = hit.mark?.other !== undefined ? layout.curves.find((c) => c.index === hit.mark!.other) : undefined
	const title = hit.mark ? `${markNames[hit.mark.kind]}: ${curve?.label ?? ''}${other ? ` and ${other.label}` : ''}` : (curve?.label ?? '')
	const value = (v: number) => formatNumber(v, 6, locale)
	return {
		title,
		rows: [
			{ series: hit.curve, name: 'x', value: value(hit.dataX), color, marker: null, active: false },
			{ series: hit.curve, name: 'y', value: value(hit.dataY), color, marker: null, active: !hit.values?.length },
			...(hit.values ?? []).map((v, i) => ({ series: hit.curve, name: v.name, value: value(v.value), color, marker: null, active: i === 0 }))
		]
	}
}

/** The plot in words, for screen readers: its curves, and its marks with their coordinates. */
export function describePlot(layout: PlotLayout, locale?: string): string {
	if (layout.curves.length === 0) return 'An empty function plot.'
	const value = (v: number) => formatNumber(v, 4, locale)
	const range = `x from ${value(layout.view.x[0])} to ${value(layout.view.x[1])}, y from ${value(layout.view.y[0])} to ${value(layout.view.y[1])}`
	const curves = layout.curves.map((c) => c.label).join('; ')
	const marks = layout.marks.map((m) => `${markNames[m.kind].toLowerCase()} at (${value(m.x)}, ${value(m.y)})`)
	const bar = layout.colorBar ? ` Colours run from ${value(layout.colorBar.span[0])} (dark) to ${value(layout.colorBar.span[1])} (light).` : ''
	return `Function plot of ${curves}, showing ${range}.${bar}${marks.length ? ` Marked: ${marks.join(', ')}.` : ''}${layout.notice ? ` ${layout.notice}` : ''}`
}
