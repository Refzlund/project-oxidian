/*
	──────────────────────────────
	   Dragging a value on a chart
	──────────────────────────────
	In a spreadsheet, a bar's top or a line's point can be dragged to change the number in its cell
	(Sheets doesn't, but Arthur asked for it). This is the pure part: which mark a press grabs, and what
	value a pointer position means. The chart component only offers it when its holder asks
	(`onValueDrag`), and the holder decides which cells may change (plain numbers, not formulas).

	→ KEY: the value is read off the value axis as it was when the drag STARTED, so the axis growing
	  under the pointer (a taller bar widens the scale) doesn't make the value run away.
	→ NOTE: stacked lines and areas aren't draggable (a point there is a running total, not its value);
	  stacked bars are, by the length of their own segment.
*/

import type { ChartLayout, ValueAxis } from './layout'
import type { PointRef } from './interaction'
import type { ResolvedChart } from './series'

/** A mark grabbed for dragging: which value, and where its other end is (the bar's base), in px along the value axis. */
export interface ValueGrab extends PointRef {
	/** The px of the value 0 of this mark: a bar's base (a stacked segment's lower end), or the axis' 0 for points. */
	basePx: number
	/** The value axis at the start of the drag. */
	axis: ValueAxis
}

/** How near a bar's end or a point the pointer must press, in px. */
const grabSlop = 8

/**
 * The mark a press at (x, y) grabs for dragging: a bar whose value end (top of a column, right of a bar)
 * is within reach, or a point of a line or scatter chart; null when nothing draggable is there.
 */
export function grabValue(layout: ChartLayout, chart: ResolvedChart, x: number, y: number): ValueGrab | null {
	const axis = layout.valueAxis
	if (!axis) return null
	const zeroPx = valueToPx(axis, 0)
	for (const bar of layout.bars) {
		const up = bar.value >= 0
		if (axis.horizontal) {
			const end = up ? bar.x + bar.width : bar.x
			const base = up ? bar.x : bar.x + bar.width
			if (y >= bar.y && y <= bar.y + bar.height && Math.abs(x - end) <= grabSlop) return { series: bar.series, index: bar.index, basePx: base, axis }
		} else {
			const end = up ? bar.y : bar.y + bar.height
			const base = up ? bar.y + bar.height : bar.y
			if (x >= bar.x && x <= bar.x + bar.width && Math.abs(y - end) <= grabSlop) return { series: bar.series, index: bar.index, basePx: base, axis }
		}
	}
	if (chart.stacked && chart.type !== 'scatter') return null
	let best: { point: (typeof layout.points)[number]; distance: number } | null = null
	for (const point of layout.points) {
		const distance = Math.hypot(point.x - x, point.y - y)
		if (distance <= grabSlop + 2 && (!best || distance < best.distance)) best = { point, distance }
	}
	return best ? { series: best.point.series, index: best.point.index, basePx: zeroPx, axis } : null
}

/** The px where a value is drawn along an axis. */
export function valueToPx(axis: ValueAxis, value: number): number {
	const [d0, d1] = axis.domain
	const [r0, r1] = axis.range
	return d1 === d0 ? r0 : r0 + ((value - d0) / (d1 - d0)) * (r1 - r0)
}

/** The value drawn at a px along an axis. */
export function pxToValue(axis: ValueAxis, px: number): number {
	const [d0, d1] = axis.domain
	const [r0, r1] = axis.range
	return r1 === r0 ? d0 : d0 + ((px - r0) / (r1 - r0)) * (d1 - d0)
}

/**
 * The value a drag to (x, y) gives a grabbed mark: the length from its base to the pointer along the value
 * axis, rounded to a power of ten near a hundredth of the axis' span (so 0–100 moves by 1, 0–500 by 10, 0–1 by 0.01).
 */
export function draggedValue(grab: ValueGrab, x: number, y: number): number {
	const px = grab.axis.horizontal ? x : y
	const raw = pxToValue(grab.axis, px) - pxToValue(grab.axis, grab.basePx)
	const span = Math.abs(grab.axis.domain[1] - grab.axis.domain[0]) || 1
	const step = 10 ** Math.round(Math.log10(span / 100))
	return Number((Math.round(raw / step) * step).toPrecision(12))
}
