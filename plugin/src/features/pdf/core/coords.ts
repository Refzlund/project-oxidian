import type { DrawingElement } from '@oxidian/drawing/model'
import type { PageGeometry, UserPoint, UserRect } from './types'

/*
	──────────────────────────────
	   User space ↔ display space
	──────────────────────────────
	A page's stored coordinates are its PDF user space: points, y UP, before `/Rotate`. The view draws a page
	in *display space*: points, y DOWN, origin at the top-left of the visible box as shown after `/Rotate` and
	the view's own rotation. Each page's slot on the canvas (`layout.ts`) adds an origin; world = display +
	origin, with no scale (1 world unit = 1 pt; "actual size" is the camera's zoom).

	→ KEY: `/Rotate` is CLOCKWISE for display (PDF 32000-1 §7.7.3.3). With `/Rotate 90` the top edge (largest
	  y) is on the right of the screen, so a note to the right of the page on screen is stored ABOVE the box.
	→ KEY: drawing elements are converted as rigid shapes. Their CENTRE goes through the page matrix; their own
	  frame (w, h, points relative to x/y) is only flipped between y-up and y-down; the page's total quarter
	  turn is added to `angle`. So `w`/`h` never swap: a text box or image written upright on a turned page is
	  stored with the opposite turn in `angle`, and turns with the page when `/Rotate` changes, as the design
	  asks. (Swapping w/h with an adjusted angle would draw the same outline, but text and pictures inside it
	  would face the wrong way.)
	→ NOTE: `/UserUnit` (a page whose unit isn't 1/72 inch, rare outside large-format drawings) isn't modelled:
	  PDF.js scales such a page's viewport by it, so what draws a page for these coordinates asks for the
	  viewport through `render/point-viewport.ts`, which leaves it out. `PageGeometry` has no field for it.
	→ NOTE: in user space an element's `angle` is clockwise as seen on the page shown WITHOUT rotation, and
	  (x, y) is its unrotated box's bottom-left corner. An angle that works out to 0 is left out, as the drawing
	  format leaves it out.
*/

/** A quarter turn clockwise, in degrees. */
export type Quarter = 0 | 90 | 180 | 270

/** A 2D affine map in PDF's and the canvas's order: X = a·x + c·y + e, Y = b·x + d·y + f. */
export interface Matrix {
	a: number
	b: number
	c: number
	d: number
	e: number
	f: number
}

/** A point in display space (or world space): points, y down. */
export interface DisplayPoint {
	x: number
	y: number
}

/** An axis-aligned box in display space (or world space): top-left corner and size. */
export interface DisplayBox {
	x: number
	y: number
	w: number
	h: number
}

/**
 * A rotation in degrees as a clockwise quarter turn.
 * @param degrees - any multiple of 90, negative included
 * @throws RangeError when it isn't a multiple of 90
 */
export function quarter(degrees: number): Quarter {
	if (!Number.isInteger(degrees / 90)) throw new RangeError(`Not a quarter turn: ${degrees}`)
	return ((((degrees % 360) + 360) % 360) as Quarter)
}

/** A rectangle with its corners in order (left < right, bottom < top), whichever corners the PDF wrote. */
export function normalizeRect([x1, y1, x2, y2]: UserRect): UserRect {
	return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]
}

/** The box around a page part's lines, rounded outwards to whole points: a passage as a `rect=`. Null for no lines. */
export function regionOf(quads: readonly UserRect[]): UserRect | null {
	if (!quads.length) return null
	return [Math.floor(Math.min(...quads.map((q) => q[0]))), Math.floor(Math.min(...quads.map((q) => q[1]))), Math.ceil(Math.max(...quads.map((q) => q[2]))), Math.ceil(Math.max(...quads.map((q) => q[3])))]
}

/**
 * The part of the page that is shown: the crop box clipped to the media box (as PDF.js shows it). A crop box
 * entirely outside the media box shows the media box.
 */
export function visibleBox(geometry: PageGeometry): UserRect {
	const media = normalizeRect(geometry.mediaBox)
	const crop = normalizeRect(geometry.cropBox)
	const box: UserRect = [Math.max(media[0], crop[0]), Math.max(media[1], crop[1]), Math.min(media[2], crop[2]), Math.min(media[3], crop[3])]
	return box[0] < box[2] && box[1] < box[3] ? box : media
}

/**
 * The map from a page's user space to its display space: flip y about the visible box's top, then turn it
 * clockwise by `/Rotate` plus the view's rotation, keeping the origin at the shown top-left corner.
 * @param viewRotate - the view's own rotation (clockwise degrees, a multiple of 90); never stored
 * @returns a matrix with entries 0 and ±1 in its linear part, so applying and inverting it is exact
 */
export function displayMatrix(geometry: PageGeometry, viewRotate = 0): Matrix {
	const [left, bottom, right, top] = visibleBox(geometry)
	let matrix: Matrix = { a: 1, b: 0, c: 0, d: -1, e: -left, f: top }
	let w = right - left
	let h = top - bottom
	for (let turn = quarter(geometry.rotate + viewRotate); turn > 0; turn -= 90) {
		// One quarter turn clockwise on screen: (X, Y) in a w×h box → (h − Y, X) in an h×w box.
		matrix = multiplyMatrix({ a: 0, b: 1, c: -1, d: 0, e: h, f: 0 }, matrix)
		;[w, h] = [h, w]
	}
	return matrix
}

/**
 * The page's size as shown, in points.
 * @param viewRotate - the view's own rotation, as for `displayMatrix`
 */
export function displaySize(geometry: PageGeometry, viewRotate = 0): { w: number; h: number } {
	const [left, bottom, right, top] = visibleBox(geometry)
	const turned = quarter(geometry.rotate + viewRotate) % 180 !== 0
	return turned ? { w: top - bottom, h: right - left } : { w: right - left, h: top - bottom }
}

/** The map that applies `inner` first, then `outer`. */
export function multiplyMatrix(outer: Matrix, inner: Matrix): Matrix {
	return {
		a: outer.a * inner.a + outer.c * inner.b,
		b: outer.b * inner.a + outer.d * inner.b,
		c: outer.a * inner.c + outer.c * inner.d,
		d: outer.b * inner.c + outer.d * inner.d,
		e: outer.a * inner.e + outer.c * inner.f + outer.e,
		f: outer.b * inner.e + outer.d * inner.f + outer.f
	}
}

/**
 * The map that undoes `m`.
 * @throws RangeError when `m` squashes the plane flat (no inverse)
 */
export function invertMatrix(m: Matrix): Matrix {
	const det = m.a * m.d - m.b * m.c
	if (!det || !Number.isFinite(det)) throw new RangeError('This matrix has no inverse')
	return {
		a: m.d / det,
		b: -m.b / det,
		c: -m.c / det,
		d: m.a / det,
		e: (m.c * m.f - m.d * m.e) / det,
		f: (m.b * m.e - m.a * m.f) / det
	}
}

/** Where `m` takes a point. */
export function applyMatrix(m: Matrix, p: { x: number; y: number }): { x: number; y: number } {
	return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f }
}

/**
 * A user-space point in display space.
 * @param matrix - the page's `displayMatrix`
 */
export const toDisplay = (matrix: Matrix, p: UserPoint): DisplayPoint => applyMatrix(matrix, p)

/**
 * A display-space point in the page's user space.
 * @param matrix - the page's `displayMatrix` (inverted here)
 */
export const toUser = (matrix: Matrix, p: DisplayPoint): UserPoint => applyMatrix(invertMatrix(matrix), p)

/** The axis-aligned box around where `m` takes the corners of `[x1, y1, x2, y2]`. */
function mapBox(m: Matrix, x1: number, y1: number, x2: number, y2: number): [number, number, number, number] {
	const corners = [applyMatrix(m, { x: x1, y: y1 }), applyMatrix(m, { x: x2, y: y1 }), applyMatrix(m, { x: x2, y: y2 }), applyMatrix(m, { x: x1, y: y2 })]
	const xs = corners.map((p) => p.x)
	const ys = corners.map((p) => p.y)
	return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

/**
 * A user-space rectangle (a highlight's quad, a `rect=` link, a cover) as a display box.
 * @param matrix - the page's `displayMatrix`
 */
export function rectToDisplay(matrix: Matrix, rect: UserRect): DisplayBox {
	const [x1, y1, x2, y2] = mapBox(matrix, ...rect)
	return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}

/**
 * A display box (a dragged rectangle) as a user-space rectangle, left, bottom, right, top.
 * @param matrix - the page's `displayMatrix` (inverted here)
 */
export function rectToUser(matrix: Matrix, box: DisplayBox): UserRect {
	return mapBox(invertMatrix(matrix), box.x, box.y, box.x + box.w, box.y + box.h)
}

/**
 * How far clockwise a page display matrix turns things on screen, in degrees.
 * @throws RangeError for a matrix that isn't a page display matrix (it must flip y and keep sizes), because
 *   the element conversion below would then draw elements mirrored or scaled
 */
export function turnOf(matrix: Matrix): number {
	const det = matrix.a * matrix.d - matrix.b * matrix.c
	const scale = Math.hypot(matrix.a, matrix.b)
	if (Math.abs(det + 1) > 1e-9 || Math.abs(scale - 1) > 1e-9) throw new RangeError('Not a page display matrix (it must flip y and keep sizes)')
	// The linear part is R(turn)·flip, whose first column is (cos turn, sin turn).
	const degrees = (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI
	const snapped = Math.round(degrees / 90) * 90
	return Math.abs(degrees - snapped) < 1e-9 ? ((snapped % 360) + 360) % 360 : degrees
}

/** Below this an angle counts as none, so turning there and back leaves no `angle: 1e-14` behind. */
const noAngle = 1e-9

/** An element with its own frame flipped between y-up and y-down: its points mirrored inside its box. */
function flipPoints<T extends DrawingElement>(el: T, out: Record<string, unknown>): void {
	if (!Array.isArray(el.points)) return
	out.points = (el.points as number[][]).map((p) => [p[0], el.h - p[1], ...p.slice(2)])
}

/** Sets or leaves out `angle`, as the drawing format does for none. */
function setAngle(out: Record<string, unknown>, angle: number): void {
	if (Math.abs(angle) < noAngle) delete out.angle
	else out.angle = angle
}

/**
 * A stored element (in its page's user space) as the drawing editor's canvas sees it (world space).
 * @param el - a drawing element whose x/y/w/h/angle/points are in user space (see this file's notes)
 * @param origin - where the page's display space starts in the world: its slot's page corner
 * @param matrix - the page's `displayMatrix`
 * @returns a copy with every other field (page, map, style, unknown fields) untouched
 * @throws RangeError when `matrix` isn't a page display matrix
 */
export function elementToCanvas<T extends DrawingElement>(el: T, origin: DisplayPoint, matrix: Matrix): T {
	const out: Record<string, unknown> = { ...el }
	const centre = applyMatrix(matrix, { x: el.x + el.w / 2, y: el.y + el.h / 2 })
	out.x = centre.x + origin.x - el.w / 2
	out.y = centre.y + origin.y - el.h / 2
	setAngle(out, (el.angle ?? 0) + turnOf(matrix))
	flipPoints(el, out)
	return out as T
}

/**
 * A canvas element (world space) as it is stored, in its page's user space: the inverse of `elementToCanvas`.
 * @param origin - the same page corner `elementToCanvas` was given
 * @param matrix - the page's `displayMatrix` (not its inverse)
 * @throws RangeError when `matrix` isn't a page display matrix
 */
export function elementToUser<T extends DrawingElement>(el: T, origin: DisplayPoint, matrix: Matrix): T {
	const out: Record<string, unknown> = { ...el }
	const centre = applyMatrix(invertMatrix(matrix), { x: el.x + el.w / 2 - origin.x, y: el.y + el.h / 2 - origin.y })
	out.x = centre.x - el.w / 2
	out.y = centre.y - el.h / 2
	setAngle(out, (el.angle ?? 0) - turnOf(matrix))
	flipPoints(el, out)
	return out as T
}
