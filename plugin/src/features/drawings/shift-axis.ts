import { gridAlong, slideAlong, tidy, type Ray } from '../../shared/axis-lock'
import { snap, snapToOthers, type Point, type Rect } from './geometry'

/*
	──────────────────────────────
	   Shift in the drawing editor
	──────────────────────────────
	What Shift does to a press on an element: held through a drag, the elements keep to one of eight lines out of
	where the drag began (`shared/axis-lock.ts`); let go without one, the press was a Shift-click, which adds to the
	selection or takes away. Which it was is known only on release, so the selection waits until then
	(`shiftClicked`); a drag moves what's selected if the element is in it, else that element (`shiftDragged`), as in
	Uidini.
*/

/** What a move lines up with: the shapes standing still, how near counts (world units), and the grid (0: none). */
export interface MoveSnaps {
	others: readonly Rect[]
	reach: number
	grid: number
}

/**
 * @description Where a move puts what it moves, snapped: to other shapes' edges and middles, else to the grid. On a
 *   ray, the snap slides along it, and only what that slide meets is met (its guide shown).
 * @param moved - how far the pointer has moved it, already on the ray when there is one
 * @param ray - the ray Shift keeps it to; null while it's free
 * @param box - the box of the shapes moving when the drag began; null when none snaps (only pins move)
 * @param snaps - what it lines up with; null to snap to nothing (Alt, or ideas their map places)
 */
export function placeMove(moved: { dx: number; dy: number }, ray: Ray | null, box: Rect | null, snaps: MoveSnaps | null): { dx: number; dy: number; guides: { x?: number; y?: number }[] } {
	const { dx, dy } = moved
	if (!box || !snaps) return { dx, dy, guides: [] }
	const at: Point = { x: box.x + dx, y: box.y + dy }
	const near = snapToOthers({ ...box, ...at }, snaps.others, snaps.reach)
	const onGrid = (p: Point): Point => (ray ? gridAlong(p, ray, snaps.grid) : { x: snap(p.x, snaps.grid), y: snap(p.y, snaps.grid) })
	if (!ray) {
		if (near.guides.length) return { dx: dx + near.dx, dy: dy + near.dy, guides: near.guides }
		const place = onGrid(at)
		return { dx: place.x - box.x, dy: place.y - box.y, guides: [] }
	}
	const has = (axis: 'x' | 'y') => near.guides.some((guide) => guide[axis] !== undefined)
	const slide = slideAlong(has('x') ? near.dx : null, has('y') ? near.dy : null, ray)
	if (slide.meetsX || slide.meetsY) {
		const place = tidy({ x: dx + slide.dx, y: dy + slide.dy })
		return { dx: place.x, dy: place.y, guides: near.guides.filter((guide) => (guide.x !== undefined ? slide.meetsX : slide.meetsY)) }
	}
	const place = onGrid(at)
	return { ...tidyMove(place.x - box.x, place.y - box.y), guides: [] }
}

/** A move without floating-point dust. */
function tidyMove(dx: number, dy: number): { dx: number; dy: number } {
	const { x, y } = tidy({ x: dx, y: dy })
	return { dx: x, dy: y }
}

/** The selection after a Shift-click on an element: its group added, or taken away when all of it was in. */
export function shiftClicked(selected: ReadonlySet<string>, group: ReadonlySet<string>): Set<string> {
	const next = new Set(selected)
	const has = [...group].every((id) => next.has(id))
	for (const id of group) has ? next.delete(id) : next.add(id)
	return next
}

/** What a Shift-drag from an element moves, and selects: the selection when the element is in it, else its group alone. */
export const shiftDragged = (selected: Set<string>, group: Set<string>, pressed: string): Set<string> => (selected.has(pressed) ? selected : group)
