import { hasWords, isAttachable, isBox, isComment, isPath, isStroke, type BoxElement, type DrawingElement, type PathElement } from './model'

export interface Point {
	x: number
	y: number
}
export interface Rect {
	x: number
	y: number
	w: number
	h: number
}

export const center = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })

export function rotate(p: Point, around: Point, degrees: number): Point {
	if (!degrees) return p
	const a = (degrees * Math.PI) / 180
	const cos = Math.cos(a)
	const sin = Math.sin(a)
	const dx = p.x - around.x
	const dy = p.y - around.y
	return { x: around.x + dx * cos - dy * sin, y: around.y + dx * sin + dy * cos }
}

/** A rectangle from two corners, in any order. */
export function rectFrom(a: Point, b: Point): Rect {
	return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }
}

/**
 * Lines drawn other than straight through their points (elbows, curves, around shapes; `routing.ts`): the
 * points along them as drawn, set by the editor for the elements it shows, so clicks and boxes follow the
 * line you see.
 */
export const routedLines = new WeakMap<DrawingElement, Point[]>()

/** The axis-aligned box around an element, rotation included. */
export function boundsOf(el: DrawingElement): Rect {
	const line = routedLines.get(el)
	if (line?.length) {
		const xs = line.map((p) => p.x)
		const ys = line.map((p) => p.y)
		return rectFrom({ x: Math.min(...xs), y: Math.min(...ys) }, { x: Math.max(...xs), y: Math.max(...ys) })
	}
	const box = { x: el.x, y: el.y, w: el.w, h: el.h }
	if (!el.angle) return box
	const c = center(box)
	const corners = [
		{ x: box.x, y: box.y },
		{ x: box.x + box.w, y: box.y },
		{ x: box.x + box.w, y: box.y + box.h },
		{ x: box.x, y: box.y + box.h }
	].map((p) => rotate(p, c, el.angle!))
	const xs = corners.map((p) => p.x)
	const ys = corners.map((p) => p.y)
	return rectFrom({ x: Math.min(...xs), y: Math.min(...ys) }, { x: Math.max(...xs), y: Math.max(...ys) })
}

export function unionOf(rects: Rect[]): Rect | null {
	if (!rects.length) return null
	let x1 = Infinity
	let y1 = Infinity
	let x2 = -Infinity
	let y2 = -Infinity
	for (const r of rects) {
		x1 = Math.min(x1, r.x)
		y1 = Math.min(y1, r.y)
		x2 = Math.max(x2, r.x + r.w)
		y2 = Math.max(y2, r.y + r.h)
	}
	return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}

export const contains = (outer: Rect, inner: Rect) =>
	inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

export function distanceToSegment(p: Point, a: Point, b: Point): number {
	const dx = b.x - a.x
	const dy = b.y - a.y
	const length = dx * dx + dy * dy
	const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length))
	return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/** A path's or stroke's points, absolute. */
export function absolutePoints(el: DrawingElement): Point[] {
	if (!isPath(el) && !isStroke(el)) return []
	return el.points.map((p) => ({ x: el.x + p[0], y: el.y + p[1] }))
}

/** A point given in the drawing, as seen from inside the (unrotated) element. */
const local = (el: DrawingElement, p: Point) => rotate(p, center(el), -(el.angle ?? 0))

function insideShape(el: DrawingElement, p: Point): boolean {
	const q = local(el, p)
	const { x, y, w, h } = el
	if (q.x < x || q.y < y || q.x > x + w || q.y > y + h) return false
	if (el.type === 'ellipse') {
		const rx = w / 2
		const ry = h / 2
		if (!rx || !ry) return false
		return ((q.x - x - rx) / rx) ** 2 + ((q.y - y - ry) / ry) ** 2 <= 1
	}
	if (el.type === 'diamond') {
		if (!w || !h) return false
		return Math.abs(q.x - x - w / 2) / (w / 2) + Math.abs(q.y - y - h / 2) / (h / 2) <= 1
	}
	return true
}

function nearOutline(el: DrawingElement, p: Point, tolerance: number): boolean {
	const q = local(el, p)
	const { x, y, w, h } = el
	if (el.type === 'ellipse') {
		const rx = w / 2
		const ry = h / 2
		if (!rx || !ry) return Math.hypot(q.x - x - rx, q.y - y - ry) <= tolerance
		const nx = (q.x - x - rx) / rx
		const ny = (q.y - y - ry) / ry
		const d = Math.hypot(nx, ny)
		// Distance along the ray from the centre, scaled back roughly.
		return Math.abs(d - 1) * Math.min(rx, ry) <= tolerance
	}
	const corners =
		el.type === 'diamond'
			? [
					{ x: x + w / 2, y },
					{ x: x + w, y: y + h / 2 },
					{ x: x + w / 2, y: y + h },
					{ x, y: y + h / 2 }
				]
			: [
					{ x, y },
					{ x: x + w, y },
					{ x: x + w, y: y + h },
					{ x, y: y + h }
				]
	return corners.some((a, i) => distanceToSegment(q, a, corners[(i + 1) % 4]) <= tolerance)
}

/** Whether a click at `p` picks the element. Unfilled shapes without text are only picked near their outline. */
export function hits(el: DrawingElement, p: Point, tolerance = 6): boolean {
	if (isPath(el) || isStroke(el)) {
		// The points are kept unturned, and drawn turned about the centre.
		p = local(el, p)
		const points = routedLines.get(el) ?? absolutePoints(el)
		const reach = tolerance + (isStroke(el) ? el.size / 2 : (el.strokeWidth ?? 2) / 2)
		if (points.length === 1) return Math.hypot(p.x - points[0].x, p.y - points[0].y) <= reach
		for (let i = 1; i < points.length; i++) if (distanceToSegment(p, points[i - 1], points[i]) <= reach) return true
		return false
	}
	// (Text, images, icons, charts, plots, embeds and PDF parts are picked anywhere on them, not by an outline they don't draw.)
	if (el.type === 'text' || el.type === 'image' || el.type === 'icon' || el.type === 'chart' || el.type === 'plot' || el.type === 'embed' || el.type === 'pdf' || el.type === 'quote') return insideShape(el, p) || nearOutline(el, p, tolerance)
	if (el.type === 'frame') {
		// A frame is picked by its outline or its name above it, so clicks inside reach what's in it.
		const q = local(el, p)
		const onLabel = q.x >= el.x && q.x <= el.x + Math.max(60, el.w / 2) && q.y >= el.y - 22 && q.y <= el.y
		return onLabel || nearOutline(el, p, tolerance)
	}
	const filled = !!el.fill && el.fill !== 'none'
	if ((filled || hasWords(el.text)) && insideShape(el, p)) return true
	return nearOutline(el, p, tolerance)
}

/** The topmost element at `p` (elements later in the list are drawn on top). */
export function elementAt(elements: readonly DrawingElement[], p: Point, tolerance = 6): DrawingElement | null {
	for (let i = elements.length - 1; i >= 0; i--) if (hits(elements[i], p, tolerance)) return elements[i]
	return null
}

/**
 * The topmost unfilled shape (rectangle, ellipse, diamond) whose inside holds `p`: what a click picks
 * when nothing is under it, so a shape's empty inside selects and moves it.
 * → Asked only after `elementAt`, not folded into `hits`: whatever is drawn inside an unfilled shape
 *   (or seen through it) is what the click visibly lands on, so it wins. Frames are left out: their
 *   inside starts a marquee over what's in them.
 */
export function outlinedShapeAround(elements: readonly DrawingElement[], p: Point): DrawingElement | null {
	for (let i = elements.length - 1; i >= 0; i--) {
		const el = elements[i]
		const outlined = el.type === 'rectangle' || el.type === 'ellipse' || el.type === 'diamond'
		if (outlined && insideShape(el, p)) return el
	}
	return null
}

/**
 * The square dragged out from `start` towards `end`: as wide as the larger of the two moves, on the side
 * the drag went (icons keep their shape while drawn).
 */
export function squareFrom(start: Point, end: Point): Rect {
	const side = Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y))
	return { x: end.x < start.x ? start.x - side : start.x, y: end.y < start.y ? start.y - side : start.y, w: side, h: side }
}

/**
 * A thing beside the elements that arrows attach to (`DrawingHost.attachTargets`, a PDF's highlight), as the
 * box an arrow's end meets: a rectangle, never drawn, picked or saved.
 */
export function targetShape(target: { id: string; x: number; y: number; w: number; h: number }): BoxElement {
	return { id: target.id, type: 'rectangle', x: target.x, y: target.y, w: target.w, h: target.h }
}

/**
 * What an arrow's end can be over (for `attachableAt`): the host's things as boxes, below the elements, so
 * a shape drawn over a highlight is what the end meets there. The elements alone without any.
 */
export function withTargetsBelow(elements: readonly DrawingElement[], targets: readonly { id: string; x: number; y: number; w: number; h: number }[] | undefined): readonly DrawingElement[] {
	return targets?.length ? [...targets.map(targetShape), ...elements] : elements
}

/** The topmost shape an arrow end at `p` attaches to. */
export function attachableAt(elements: readonly DrawingElement[], p: Point, skip: string, tolerance = 8): DrawingElement | null {
	for (let i = elements.length - 1; i >= 0; i--) {
		const el = elements[i]
		if (el.id === skip || !isAttachable(el)) continue
		if (insideShape(el, p) || nearOutline(el, p, tolerance)) return el
	}
	return null
}

/** Where a line from the shape's centre towards `toward` leaves its outline, `gap` further out. */
export function attachPoint(el: DrawingElement, toward: Point, gap = 4): Point {
	const c = center(el)
	const t = local(el, toward)
	let dx = t.x - c.x
	let dy = t.y - c.y
	if (dx === 0 && dy === 0) dy = -1
	const length = Math.hypot(dx, dy)
	dx /= length
	dy /= length
	const rx = el.w / 2
	const ry = el.h / 2
	let s: number
	if (el.type === 'ellipse') {
		s = 1 / Math.sqrt((dx / (rx || 1)) ** 2 + (dy / (ry || 1)) ** 2)
	} else if (el.type === 'diamond') {
		s = 1 / (Math.abs(dx) / (rx || 1) + Math.abs(dy) / (ry || 1))
	} else {
		s = Math.min(dx ? rx / Math.abs(dx) : Infinity, dy ? ry / Math.abs(dy) : Infinity)
	}
	const p = { x: c.x + dx * (s + gap), y: c.y + dy * (s + gap) }
	return rotate(p, c, el.angle ?? 0)
}

/** Sets a path's position and size from absolute points. */
export function withPoints<T extends PathElement>(el: T, points: Point[]): T {
	const xs = points.map((p) => p.x)
	const ys = points.map((p) => p.y)
	const x = Math.min(...xs)
	const y = Math.min(...ys)
	return {
		...el,
		x,
		y,
		w: Math.max(...xs) - x,
		h: Math.max(...ys) - y,
		points: points.map((p) => [p.x - x, p.y - y] as [number, number])
	}
}

/** An element turned by `delta` degrees about `around`: shapes and strokes keep an angle, lines get new points. */
export function turned<T extends DrawingElement>(el: T, around: Point, delta: number): T {
	if (!delta) return el
	if (isPath(el)) return withPoints(el, absolutePoints(el).map((p) => rotate(p, around, delta)))
	const c = rotate(center(el), around, delta)
	const angle = ((((el.angle ?? 0) + delta) % 360) + 360) % 360
	const clean = Math.min(angle, 360 - angle) < 1e-9 ? 0 : angle
	return { ...el, x: c.x - el.w / 2, y: c.y - el.h / 2, angle: clean }
}

/** Moves an attached arrow's ends to the outlines of the shapes they're attached to. */
export function routeArrow(el: PathElement, byId: (id: string) => DrawingElement | undefined): PathElement {
	const points = absolutePoints(el)
	if (points.length < 2) return el
	const start = el.start ? byId(el.start.id) : undefined
	const end = el.end ? byId(el.end.id) : undefined
	if (!start && !end) return el
	const first = points[0]
	const last = points[points.length - 1]
	if (start) {
		const toward = points.length > 2 ? points[1] : end ? center(end) : last
		points[0] = attachPoint(start, toward)
	}
	if (end) {
		const toward = points.length > 2 ? points[points.length - 2] : start ? center(start) : first
		points[points.length - 1] = attachPoint(end, toward)
	}
	return withPoints(el, points)
}

export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

/**
 * A box resized by dragging one of its handles to `p`, in the element's own (unrotated) frame, keeping
 * the opposite side where it was on screen. `keepRatio` keeps the shape's proportions.
 */
export function resizeBox(box: Rect & { angle?: number }, handle: Handle, p: Point, keepRatio = false, min = 1): Rect {
	const angle = box.angle ?? 0
	const c = center(box)
	const q = rotate(p, c, -angle)
	let { x: x1, y: y1 } = box
	let x2 = box.x + box.w
	let y2 = box.y + box.h
	if (handle.includes('w')) x1 = Math.min(q.x, x2 - min)
	if (handle.includes('e')) x2 = Math.max(q.x, x1 + min)
	if (handle.includes('n')) y1 = Math.min(q.y, y2 - min)
	if (handle.includes('s')) y2 = Math.max(q.y, y1 + min)
	if (keepRatio && box.w > 0 && box.h > 0) {
		const ratio = box.w / box.h
		let w = x2 - x1
		let h = y2 - y1
		if (handle.length === 2) {
			if (w / ratio > h) h = w / ratio
			else w = h * ratio
		} else if (handle === 'n' || handle === 's') w = h * ratio
		else h = w / ratio
		if (handle.includes('w')) x1 = x2 - w
		else x2 = x1 + w
		if (handle.includes('n')) y1 = y2 - h
		else y2 = y1 + h
	}
	const next = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
	if (!angle) return next
	// Keep the fixed corner where it is on screen: rotating about the new centre moves it otherwise.
	const fixedLocal = {
		x: handle.includes('w') ? box.x + box.w : handle.includes('e') ? box.x : box.x + box.w / 2,
		y: handle.includes('n') ? box.y + box.h : handle.includes('s') ? box.y : box.y + box.h / 2
	}
	const fixedScreen = rotate(fixedLocal, c, angle)
	const nextFixed = {
		x: handle.includes('w') ? next.x + next.w : handle.includes('e') ? next.x : next.x + next.w / 2,
		y: handle.includes('n') ? next.y + next.h : handle.includes('s') ? next.y : next.y + next.h / 2
	}
	const moved = rotate(nextFixed, center(next), angle)
	return { ...next, x: next.x + fixedScreen.x - moved.x, y: next.y + fixedScreen.y - moved.y }
}

/**
 * An element stretched from its box to `to`: boxes take the new box, paths and strokes scale their points.
 * A comment pin, which has no size and no points, only moves to the box's corner.
 */
export function fitTo<T extends DrawingElement>(el: T, to: Rect): T {
	if (isComment(el)) return { ...el, x: to.x, y: to.y }
	if (isBox(el)) return { ...el, ...to }
	const sx = el.w ? to.w / el.w : 1
	const sy = el.h ? to.h / el.h : 1
	const points = (el.points as number[][]).map((p) => {
		const q = [...p]
		q[0] = p[0] * sx
		q[1] = p[1] * sy
		return q
	})
	return { ...el, ...to, points } as T
}

/** Moves a box of an element group so its edges or centres line up with other elements', within `reach`. */
export function snapToOthers(moving: Rect, others: readonly Rect[], reach: number): { dx: number; dy: number; guides: { x?: number; y?: number }[] } {
	const xs = [moving.x, moving.x + moving.w / 2, moving.x + moving.w]
	const ys = [moving.y, moving.y + moving.h / 2, moving.y + moving.h]
	let best = { dx: Infinity, dy: Infinity, gx: 0, gy: 0 }
	for (const o of others) {
		for (const target of [o.x, o.x + o.w / 2, o.x + o.w]) {
			for (const x of xs) if (Math.abs(target - x) <= reach && Math.abs(target - x) < Math.abs(best.dx)) best = { ...best, dx: target - x, gx: target }
		}
		for (const target of [o.y, o.y + o.h / 2, o.y + o.h]) {
			for (const y of ys) if (Math.abs(target - y) <= reach && Math.abs(target - y) < Math.abs(best.dy)) best = { ...best, dy: target - y, gy: target }
		}
	}
	const guides: { x?: number; y?: number }[] = []
	if (Number.isFinite(best.dx)) guides.push({ x: best.gx })
	if (Number.isFinite(best.dy)) guides.push({ y: best.gy })
	return { dx: Number.isFinite(best.dx) ? best.dx : 0, dy: Number.isFinite(best.dy) ? best.dy : 0, guides }
}

export const snap = (value: number, grid: number) => (grid > 0 ? Math.round(value / grid) * grid : value)
