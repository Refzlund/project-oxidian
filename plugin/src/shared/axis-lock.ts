/*
	──────────────────────────────
	   Shift keeps a drag on a line
	──────────────────────────────
	With Shift held, what's dragged keeps to one of eight rays out of where the drag began (or out of the point
	before a line's end): across, up and down, and the four diagonals. As in Uidini, where this was worked out
	first; the numbers are its.

	→ KEY: where the pointer is chooses the ray, not which way it last moved: swinging it round changes rays, and
	  coming back along a ray changes nothing.
	→ KEY: a ray held gives way only once the pointer is well past halfway to the next one (`rayRelease`), and never
	  near the start (`rayRadius`): a hand resting on a boundary would otherwise flip what's dragged between two.
	→ GOTCHA: snapping goes on along the ray (`slideAlong`). An axis with nothing to snap to offers `null`, not 0:
	  a 0 is a snap needing no travel, which would win over every real one on a diagonal.
*/

/** A direction as a unit vector, one of the eight. */
export interface Ray {
	readonly x: number
	readonly y: number
}

interface Point {
	x: number
	y: number
}

/** How far past halfway between two rays the pointer goes before the one held gives way (radians: 6°). */
export const rayRelease = (6 * Math.PI) / 180

/**
 * How far from the start the pointer's direction is trusted (screen pixels); nearer, the ray held stays. It follows
 * from `rayRelease`: the pixel or so a hand trembles turns the direction by less than 6° only from about 12 out.
 */
export const rayRadius = 12

/** The ray nearest a direction; null for none (no distance travelled). */
export function nearestRay(dx: number, dy: number): Ray | null {
	if (dx === 0 && dy === 0) return null
	const turn = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
	// (cos(90°) comes out as 6e-17: exactly 0 keeps a drag straight up exactly straight.)
	const exact = (v: number) => (Math.abs(v) < 1e-9 ? 0 : v)
	return { x: exact(Math.cos(turn)), y: exact(Math.sin(turn)) }
}

/**
 * The ray a drag is on now: the one it holds until the pointer is well past it, else the nearest.
 * @param held - the ray it's on already; null when on none yet
 * @param radius - `rayRadius` in the units of `dx` and `dy`
 */
export function steadyRay(dx: number, dy: number, held: Ray | null, radius: number): Ray | null {
	if (!held) return nearestRay(dx, dy)
	if (Math.hypot(dx, dy) < radius) return held
	const off = Math.abs(Math.atan2(dx * held.y - dy * held.x, dx * held.x + dy * held.y))
	return off > Math.PI / 8 + rayRelease ? nearestRay(dx, dy) : held
}

/**
 * @description The pointer's place kept to a ray out of `from` while `on`: its nearest point on that ray.
 * @param on - whether it's kept to one at all (Shift held now, and the drag past a click's reach)
 * @param held - the ray returned last time, so it stays steady
 * @param zoom - screen pixels per unit of the points given (1 for screen pixels)
 * @returns the point, and the ray to hand back next time; null while free
 */
export function keepToRay(from: Point, to: Point, on: boolean, held: Ray | null, zoom: number): { at: Point; ray: Ray | null } {
	const dx = to.x - from.x
	const dy = to.y - from.y
	const ray = on ? steadyRay(dx, dy, held, rayRadius / zoom) : null
	if (!ray) return { at: to, ray: null }
	const along = dx * ray.x + dy * ray.y
	return { at: { x: from.x + along * ray.x, y: from.y + along * ray.y }, ray }
}

/**
 * @description Snaps asked for on each axis, as one slide along the ray. Across or up and down, only the ray's own
 *   axis can be met; on a diagonal either can, so the nearer is, or both when one slide meets both.
 * @param dx - how far the snap across would move it; null when there is none
 * @param dy - how far the snap up or down would; null when there is none
 * @returns the slide, and which of the two it meets
 */
export function slideAlong(dx: number | null, dy: number | null, ray: Ray): { dx: number; dy: number; meetsX: boolean; meetsY: boolean } {
	const byX = dx !== null && ray.x !== 0 ? dx / ray.x : null
	const byY = dy !== null && ray.y !== 0 ? dy / ray.y : null
	const slide = (by: number, meetsX: boolean, meetsY: boolean) => ({ dx: by * ray.x, dy: by * ray.y, meetsX, meetsY })
	if (byX === null) return byY === null ? { dx: 0, dy: 0, meetsX: false, meetsY: false } : slide(byY, false, true)
	if (byY === null) return slide(byX, true, false)
	if (Math.abs(byX - byY) < 1e-9) return slide(byX, true, true)
	return Math.abs(byX) < Math.abs(byY) ? slide(byX, true, false) : slide(byY, false, true)
}

/**
 * @description A point on a ray, slid along it onto the grid. Only one axis lands on it (the one the ray runs
 *   along; across for a diagonal): on a diagonal from off the grid both can't, and the ray is what was asked for.
 */
export function gridAlong(at: Point, ray: Ray, grid: number): Point {
	if (grid <= 0) return at
	const off = (v: number) => Math.round(v / grid) * grid - v
	const slide = ray.x !== 0 ? slideAlong(off(at.x), null, ray) : slideAlong(null, off(at.y), ray)
	return tidy({ x: at.x + slide.dx, y: at.y + slide.dy })
}

/** A point without the dust a diagonal's √½ leaves (39.99999999999999), as it's what gets saved. */
export const tidy = (p: Point): Point => ({ x: Number(p.x.toFixed(6)), y: Number(p.y.toFixed(6)) })

/**
 * The ray's line across the whole view, for the dashed guide: through `through`, both ways, in view pixels.
 * @param through - a point on it, in view pixels
 */
export function rayLine(through: Point, ray: Ray, view: { w: number; h: number }): { x1: number; y1: number; x2: number; y2: number } {
	// (From its point nearest the view's middle, so it crosses the view however far away `through` is, and is short
	// enough to dash.)
	const along = (view.w / 2 - through.x) * ray.x + (view.h / 2 - through.y) * ray.y
	const mid = { x: through.x + along * ray.x, y: through.y + along * ray.y }
	const reach = view.w + view.h
	return { x1: mid.x - ray.x * reach, y1: mid.y - ray.y * reach, x2: mid.x + ray.x * reach, y2: mid.y + ray.y * reach }
}
