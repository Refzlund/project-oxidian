import { absolutePoints, boundsOf, center, contains, rotate, routedLines, type Point, type Rect } from './geometry'
import { isBox, isComment, isPath, type DrawingElement } from './model'
import { segmentCrosses } from './routing'

/*
	What a selection box (dragged on the canvas) selects. Two modes:
	→ `touch`: anything it touches, not only what's wholly in it. Lines and pen strokes count where the box
	  touches the line itself, not its bounding box (a diagonal line's box covers far more than the line).
	→ `contain`: only what is wholly inside it: a shape's turned box, every drawn point of a line or stroke.
	→ Frames need to be wholly inside in both modes: a box dragged within a frame, to select what's in it,
	  always touches the frame.
	→ Comment pins are never selected: they aren't shapes (`canvasElements`).
*/

/** How much of an element a selection box or a lasso must cover to select it. */
export type SelectMode = 'touch' | 'contain'

const overlaps = (a: Rect, b: Rect) => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h
const inside = (r: Rect, p: Point) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h

/**
 * A line's or stroke's points as drawn, in drawing coordinates: its route when the editor has one, or its
 * own points turned with it. Empty for boxes and pins, which have no points.
 * @param el - the line or stroke, as the canvas shows it
 */
export function drawnPoints(el: DrawingElement): Point[] {
	const routed = isPath(el) ? routedLines.get(el) : undefined
	if (routed?.length) return routed
	const pts = absolutePoints(el)
	if (!el.angle) return pts
	const c = center(el)
	return pts.map((p) => rotate(p, c, el.angle!))
}

/**
 * Whether the selection box selects `el`.
 * @param box - the dragged box, in drawing coordinates
 * @param el - the element as the canvas shows it (routed, laid out)
 * @param mode - `touch` selects what the box reaches at all; `contain` only what lies wholly inside it
 *   (frames always need that)
 */
export function selectedByBox(box: Rect, el: DrawingElement, mode: SelectMode): boolean {
	if (isComment(el)) return false
	if (el.type === 'frame') return contains(box, boundsOf(el))
	if (mode === 'contain') {
		if (isBox(el)) return contains(box, boundsOf(el))
		const pts = drawnPoints(el)
		// (A line with no points isn't drawn anywhere, so nothing holds it.)
		return pts.length > 0 && pts.every((p) => inside(box, p))
	}
	if (!overlaps(box, boundsOf(el))) return false
	if (isBox(el)) return true
	const pts = drawnPoints(el)
	if (pts.some((p) => inside(box, p))) return true
	return pts.some((p, i) => i > 0 && segmentCrosses(pts[i - 1], p, box))
}

/** Whether the selection box `box` selects `el` by touching it (`selectedByBox` in `touch` mode). */
export const touchedBy = (box: Rect, el: DrawingElement): boolean => selectedByBox(box, el, 'touch')
