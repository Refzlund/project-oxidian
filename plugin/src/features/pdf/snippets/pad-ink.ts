import { cornersOf, fairLine, inkPoint, speedWidths, type InkPoint, type WidthSource } from '@oxidian/drawing/ink'
import type { StrokeElement } from '@oxidian/drawing/model'
import { strokeFrom } from '../../drawings/pen'

/*
	What the signature pad (`SignaturePad.svelte`) makes of a pen's way over it: the drawing editor's own stroke,
	smoothed as the editor smooths, so a signature drawn here is one drawn in a drawing.
*/

/** The pad's pen, in the pad's pixels: a pen's line once a signature is placed at its size on a page. */
export const padPen = 3.2

/** A stroke being drawn on the pad. */
export interface PadStroke {
	/** Where the pen was (the pad's pixels) and how hard it pressed (0–1). */
	points: InkPoint[]
	/** When, in milliseconds, one per point. */
	times: number[]
	/** The pen reports its pressure: the line follows it, else it follows the speed. */
	pressure: boolean
}

/** A finished stroke in the default ink, which follows the page it's placed on. */
export function padStroke({ points, times, pressure }: PadStroke, id?: string): StrokeElement {
	// (A dot is two points, so it has an outline.)
	const [first] = points
	const drawn = points.length > 1 ? points : [first, inkPoint(first[0] + 0.1, first[1] + 0.1, first[2])]
	const corners = cornersOf(drawn, 6)
	const speeds = pressure ? null : speedWidths(drawn, times, 1)
	const marked = drawn.map((p, i) => inkPoint(p[0], p[1], Math.min(1, Math.max(0.05, speeds ? speeds[i] : p[2])), corners[i] ? 1 : 0))
	const widthBy: WidthSource[] = [pressure ? 'pressure' : 'speed']
	return strokeFrom(fairLine(marked, 1.5, 6), { size: padPen, stroke: 'default', pressure, widthBy, id, tolerance: 0.05 })
}
