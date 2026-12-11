/*
	A day's handwriting as the views draw it: SVG path data in day units, from the Ink note's block,
	outlined by the same code as the drawings' pen (`strokePath` → `inkPath`), so writing looks the
	same in the writer, in a drawing and in the month.

	→ Only strokes are drawn. Shapes added to an Ink note in the drawing editor stay in the note
	  (and show when it's opened as a drawing) but not in the day's small picture.
	→ Never clipped: the box shown is the day's own box grown to take in every stroke, so a word started
	  near the day's right edge is shown whole (the day is drawn a little smaller instead).
*/

import { parseInkDay } from '@oxidian/drawing/ink-day'
import { inkPoint } from '@oxidian/drawing/ink'
import type { StrokeElement } from '@oxidian/drawing/model'
import { strokeCss } from '../../../shared/colors'
import { straightened, strokePath } from '../../drawings/pen'
import type { InkPreview } from '../host'
import { transformStroke } from './geometry'

/**
 * The stroke with its points made absolute (and any turn put into them), so its outline is in day units.
 * @param stroke - a stroke as saved, points relative to its corner
 */
export function absoluteStroke(stroke: StrokeElement): StrokeElement {
	const flat = straightened(stroke)
	return { ...flat, x: 0, y: 0, points: flat.points.map((p) => inkPoint(p[0] + flat.x, p[1] + flat.y, p[2], p[3])) }
}

/**
 * The box SVG path data covers. `strokePath` writes only absolute `M`, `L`, `Q` and `Z`, so every number
 * pair is a point or a control point, and a curve stays inside its control points: the box of the pairs
 * holds the whole outline.
 * @returns null for path data with no points
 */
export function pathBox(d: string): { left: number; top: number; right: number; bottom: number } | null {
	const numbers = (d.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number)
	if (numbers.length < 2) return null
	const xs = numbers.filter((_, i) => i % 2 === 0)
	const ys = numbers.filter((_, i) => i % 2 === 1)
	return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
}

/**
 * The drawn form of an Ink note's handwriting.
 * @param noteText - the Ink note's whole text
 * @returns paths in day units (the day `100` wide, as tall as recorded when written) and the box to show:
 *   the day's box grown to take in every stroke; or null when the note holds no strokes
 */
export function inkPreview(noteText: string): InkPreview | null {
	const ink = parseInkDay(noteText)
	if (!ink.strokes.length) return null
	const paths = ink.strokes.map((stroke) => {
		// A day recorded at another width is scaled to 100 wide, keeping its shape.
		const scaled = ink.day[0] === 100 ? stroke : transformStroke(stroke, { scale: 100 / ink.day[0], dx: 0, dy: 0 })
		return { d: strokePath(absoluteStroke(scaled)), color: strokeCss(stroke.stroke), opacity: stroke.opacity ?? 1 }
	})
	const box = { left: 0, top: 0, right: 100, bottom: (ink.day[1] / ink.day[0]) * 100 }
	for (const path of paths) {
		const covered = pathBox(path.d)
		if (!covered) continue
		box.left = Math.min(box.left, covered.left)
		box.top = Math.min(box.top, covered.top)
		box.right = Math.max(box.right, covered.right)
		box.bottom = Math.max(box.bottom, covered.bottom)
	}
	return { x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top, paths }
}
