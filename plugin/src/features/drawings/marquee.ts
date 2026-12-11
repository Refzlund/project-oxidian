import { absolutePoints, boundsOf, center, contains, rotate, routedLines, type Point, type Rect } from './geometry'
import { isBox, isPath, type DrawingElement } from './model'
import { segmentCrosses } from './routing'

/*
	What a selection box (dragged on the canvas) selects: anything it touches, not only what's wholly in it.
	→ Lines and pen strokes count where the box touches the line itself, not its bounding box (a diagonal
	  line's box covers far more than the line).
	→ Frames still need to be wholly inside: a box dragged within a frame, to select what's in it, always
	  touches the frame.
*/

const overlaps = (a: Rect, b: Rect) => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h
const inside = (r: Rect, p: Point) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h

/** A line's or stroke's points as drawn: its route, or its points turned with it. */
function drawnPoints(el: DrawingElement): Point[] {
	const routed = isPath(el) ? routedLines.get(el) : undefined
	if (routed?.length) return routed
	const pts = absolutePoints(el)
	if (!el.angle) return pts
	const c = center(el)
	return pts.map((p) => rotate(p, c, el.angle!))
}

/** Whether the selection box `box` selects `el`. */
export function touchedBy(box: Rect, el: DrawingElement): boolean {
	if (el.type === 'frame') return contains(box, boundsOf(el))
	if (!overlaps(box, boundsOf(el))) return false
	if (isBox(el)) return true
	const pts = drawnPoints(el)
	if (pts.some((p) => inside(box, p))) return true
	return pts.some((p, i) => i > 0 && segmentCrosses(pts[i - 1], p, box))
}
