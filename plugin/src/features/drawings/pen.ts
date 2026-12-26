import { distanceToSegment, type Point } from './geometry'
import { type Brush, inkPath, inkPoint, type InkPoint, inkReach, inkReachLimit, type WidthSource, widthSourcesOf } from './ink'
import { newId, type StrokeElement } from './model'

/**
 * Pen strokes. Points are kept as drawn (with pressure); the outline is worked out when drawn, so
 * files stay small and the look can change later. Kept apart from the drawing view so other features
 * (the Calendar) can use it.
 */

/** The outline of a stroke as SVG path data, as it's drawn (`ink.ts`). */
export function strokePath(el: Pick<StrokeElement, 'id' | 'points' | 'size' | 'pressure' | 'widthBy' | 'brush'>, complete = true): string {
	return inkPath(el.points, { size: el.size, widthBy: widthSourcesOf(el), brush: el.brush ?? 'clean', seed: el.id, complete })
}

/**
 * Drops points that don't change the line's shape (Ramer–Douglas–Peucker), keeping each kept point's
 * width. Corners (a fourth value of 1) are always kept, so the line is still sharp there.
 *
 * @param tolerance - How far the line may move, in drawing units: smaller keeps more detail.
 * @param widthTolerance - How far a point's width (0–1) may move.
 */
export function simplify(points: readonly InkPoint[], tolerance = 0.6, widthTolerance = 0.15): InkPoint[] {
	if (points.length < 3) return [...points]
	const keep = new Uint8Array(points.length)
	keep[0] = keep[points.length - 1] = 1
	// Corners split the line: each stretch between them is thinned on its own.
	const ends = [0, ...points.flatMap((p, i) => (p[3] === 1 && i > 0 && i < points.length - 1 ? [i] : [])), points.length - 1]
	for (const i of ends) keep[i] = 1
	const stack: [number, number][] = ends.slice(1).map((b, k) => [ends[k], b])
	const pt = (i: number): Point => ({ x: points[i][0], y: points[i][1] })
	while (stack.length) {
		const [a, b] = stack.pop()!
		let worst = -1
		let index = -1
		for (let i = a + 1; i < b; i++) {
			const d = distanceToSegment(pt(i), pt(a), pt(b))
			// A point whose width differs from what the line would have there is kept, so thickness changes survive.
			const before = Math.hypot(points[i][0] - points[a][0], points[i][1] - points[a][1])
			const after = Math.hypot(points[b][0] - points[i][0], points[b][1] - points[i][1])
			const between = points[a][2] + ((points[b][2] - points[a][2]) * before) / (before + after || 1)
			const widthJump = Math.abs(points[i][2] - between) > widthTolerance ? tolerance * 2 : 0
			if (d + widthJump > worst) {
				worst = d + widthJump
				index = i
			}
		}
		if (worst > tolerance) {
			keep[index] = 1
			stack.push([a, index], [index, b])
		}
	}
	return points.filter((_, i) => keep[i])
}

/**
 * @description A stroke just drawn with a pen, as it's saved: `strokeFrom`, dropping only points nobody could see
 *   go (a tenth of a screen pixel, a few hundredths of the width), so the ink doesn't twitch as the pen lifts.
 * @param line - the line as it was being shown (`steadyLine`, or an exact shape's points)
 * @param pixel - the size of one screen pixel in drawing units (1 / zoom) while it was drawn
 */
export function strokeDrawn(line: readonly InkPoint[], pixel: number, options: Omit<StrokeLook, 'tolerance' | 'widthTolerance'>): StrokeElement {
	const stroke = strokeFrom(line, { ...options, tolerance: 0.1 * pixel, widthTolerance: 0.04 })
	// (How fine the paper's grain is where it was drawn: `stroke-ink.ts`.)
	return stroke.brush === 'pencil' ? { ...stroke, grain: pixel } : stroke
}

/**
 * @description A pen's pressure for one more point of a stroke, as a width (0–1). A pen can report none for a moment
 *   mid-stroke (S Pens do as they lift): it keeps the width it had there, rather than jump to a middling one.
 * @param pressure - the pen's pressure now (`pressureOf`), null when it reports none
 * @param before - the width of the stroke's point before, for a stroke that has pressure; null for one without
 */
export function widthFrom(pressure: number | null, before: number | null): number {
	return before === null ? 0.5 : (pressure ?? before)
}

/** A highlighter stroke's opacity as drawn: see-through, so the page or ink under it shows. */
export const highlighterOpacity = 0.35

/** What a new stroke is made with: its pen's look, and how far its points may be thinned (`simplify`). */
export interface StrokeLook {
	/** The pen's width, in drawing units. */
	size: number
	stroke: string
	/** The device reported real pressure (a pen). */
	pressure: boolean
	highlighter?: boolean
	/** Its id, when it already has one; a new one otherwise. */
	id?: string
	widthBy?: WidthSource[]
	brush?: Brush
	/** Its opacity follows the pen's pressure (kept only for a stroke that has some). */
	fadeBy?: 'pressure'
	tolerance?: number
	widthTolerance?: number
}

/** A stroke from absolute points drawn on screen. */
export function strokeFrom(points: readonly InkPoint[], options: StrokeLook): StrokeElement {
	const simple = simplify(points, options.tolerance, options.widthTolerance)
	const xs = simple.map((p) => p[0])
	const ys = simple.map((p) => p[1])
	const x = Math.min(...xs)
	const y = Math.min(...ys)
	const el: StrokeElement = {
		id: options.id ?? newId(),
		type: 'stroke',
		x,
		y,
		w: Math.max(...xs) - x,
		h: Math.max(...ys) - y,
		points: simple.map((p) => inkPoint(p[0] - x, p[1] - y, Math.round(p[2] * 1000) / 1000, p[3])),
		size: options.size,
		stroke: options.stroke
	}
	if (options.pressure) el.pressure = true
	if (options.pressure && options.fadeBy) el.fadeBy = options.fadeBy
	if (options.widthBy) el.widthBy = [...options.widthBy]
	if (options.brush && options.brush !== 'clean') el.brush = options.brush
	if (options.highlighter) {
		el.highlighter = true
		el.opacity = highlighterOpacity
	}
	return el
}

/** The same stroke with its turn put into its points (no `angle`). */
export function straightened(stroke: StrokeElement): StrokeElement {
	if (!stroke.angle) return stroke
	const a = (stroke.angle * Math.PI) / 180
	const cx = stroke.x + stroke.w / 2
	const cy = stroke.y + stroke.h / 2
	const abs = stroke.points.map(([px, py, p, corner]) => {
		const dx = stroke.x + px - cx
		const dy = stroke.y + py - cy
		return inkPoint(cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a), p, corner)
	})
	const x = Math.min(...abs.map((p) => p[0]))
	const y = Math.min(...abs.map((p) => p[1]))
	const out: StrokeElement = {
		...stroke,
		x,
		y,
		w: Math.max(...abs.map((p) => p[0])) - x,
		h: Math.max(...abs.map((p) => p[1])) - y,
		points: abs.map((p) => inkPoint(p[0] - x, p[1] - y, p[2], p[3]))
	}
	delete out.angle
	return out
}

/*
	──────────────────────────────
	           The eraser
	──────────────────────────────
	The eraser is a circle: it takes away exactly the part of a stroke it touches. A line it crosses in
	the middle is cut in two; a stroke's end it brushes is shaved back to the circle's edge.

	→ KEY: a stroke is cut along its middle line, where it comes within the circle's radius plus how far
	  its ink reaches (`inkReach`: half its widest width, and a rough brush's wobble), so a circle sitting
	  on the ink erases it. Cut points are worked out on each segment (a straight line is two points far
	  apart), never by dropping whole points.
	→ KEY: a piece is the whole stroke with only its id, box and points replaced, so its look (dashes,
	  fill, flow, brush, opacity) and any field from a newer version stay. Rebuilding it from a list of
	  fields lost every field the list forgot.
	→ KEY: a value-driven stroke (`bind`) is erased whole, never cut: its expressions set its place, so
	  every piece would be put back in the same spot. No piece ever carries a `bind`. (The drawings
	  canvas hit-tests such a stroke where its values put it, and never hands it here.)
	→ KEY: the circle sweeps from where the pointer was to where it is (`from`), so a quick stroke of
	  the eraser takes everything it passed over, not only the spots the pointer events landed on.
	→ The pieces keep their points as cut: they are not simplified again, which would move a thin
	  pen's line (a calendar day is only 100 units wide).
*/

/**
 * Erases the part of a stroke the eraser's circle touches, along its way from `from` to `at`.
 * @param at - the circle's centre now, in the stroke's units
 * @param radius - the circle's radius, in the stroke's units
 * @param from - where the circle was at the last pointer event of the same gesture; none for a single spot
 * @returns the pieces left (none when all of it goes), or null when the eraser didn't touch it. Each piece is
 *   a stroke of its own, with every other field of the stroke; the first keeps the stroke's id. A turned
 *   stroke's pieces have their turn put into their points (no `angle`). A value-driven stroke (`bind`) it
 *   touches gives no pieces: it is erased whole.
 */
export function eraseFromStroke(turned: StrokeElement, at: Point, radius: number, from?: Point): StrokeElement[] | null {
	const ink = { size: turned.size, widthBy: widthSourcesOf(turned), brush: turned.brush ?? 'clean' } as const
	const centres = sweep(from ?? at, at, radius)
	// Most strokes are nowhere near: skip them on a box that reads none of their points (it runs for every
	// stroke on every eraser event, and the exact reach below scans every point of the stroke).
	const far = boxAround(turned, radius + inkReachLimit(ink))
	if (!centres.some((c) => c.x >= far.left && c.x <= far.right && c.y >= far.top && c.y <= far.bottom)) return null

	const stroke = straightened(turned)
	const reach = radius + inkReach(stroke.points, ink)
	let runs: InkPoint[][] = [stroke.points.map((p) => inkPoint(stroke.x + p[0], stroke.y + p[1], p[2], p[3]))]
	let touched = false
	for (const centre of centres) {
		const next: InkPoint[][] = []
		for (const run of runs) {
			const cut = cutRun(run, centre, reach)
			if (cut) touched = true
			next.push(...(cut ?? [run]))
		}
		runs = next
	}
	if (!touched) return null
	// A value-driven stroke's expressions would put every piece in the same place: it goes whole.
	if (stroke.bind) return []
	return runs.map((run, n) => {
		// (`strokeFrom` only works out the piece's box and relative points.)
		const { id, x, y, w, h, points } = strokeFrom(run, { size: stroke.size, stroke: stroke.stroke ?? 'default', pressure: !!stroke.pressure, id: n === 0 ? stroke.id : undefined, tolerance: 0 })
		const piece: StrokeElement = { ...stroke, id, x, y, w, h, points }
		if (stroke.groups) piece.groups = [...stroke.groups]
		return piece
	})
}

/**
 * The box a stroke's ink stays inside, grown by `margin`, worked out from its box alone: a turned stroke's
 * from the circle its box turns within.
 * @param stroke - the stroke, maybe turned
 * @param margin - how far past its line the ink and the eraser reach, in its units
 */
function boxAround(stroke: StrokeElement, margin: number): { left: number; top: number; right: number; bottom: number } {
	const cx = stroke.x + stroke.w / 2
	const cy = stroke.y + stroke.h / 2
	const halfW = (stroke.angle ? Math.hypot(stroke.w, stroke.h) / 2 : stroke.w / 2) + margin
	const halfH = (stroke.angle ? Math.hypot(stroke.w, stroke.h) / 2 : stroke.h / 2) + margin
	return { left: cx - halfW, top: cy - halfH, right: cx + halfW, bottom: cy + halfH }
}

/**
 * The circle's centres along its way, close enough together (a third of its radius) that the circles
 * between them leave nothing standing.
 */
function sweep(from: Point, to: Point, radius: number): Point[] {
	const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / Math.max(radius / 3, 1e-9)))
	return Array.from({ length: steps }, (_, i) => {
		const t = (i + 1) / steps
		return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }
	})
}

/**
 * Cuts a run of points (absolute) where its line comes within `reach` of `centre`.
 * @returns the runs left outside (each two points or more), or null when the line stays clear
 */
function cutRun(run: readonly InkPoint[], centre: Point, reach: number): InkPoint[][] | null {
	const inside = (p: InkPoint) => Math.hypot(p[0] - centre.x, p[1] - centre.y) < reach
	if (run.length === 1) return inside(run[0]) ? [] : null

	const out: InkPoint[][] = []
	let current: InkPoint[] = inside(run[0]) ? [] : [run[0]]
	let touched = current.length === 0
	for (let i = 1; i < run.length; i++) {
		const a = run[i - 1]
		const b = run[i]
		const span = insideSpan(a, b, centre, reach)
		if (!span) {
			current.push(b)
			continue
		}
		touched = true
		const [t0, t1] = span
		// The line goes in at t0 (if it wasn't in already) and comes out at t1 (if it does before b).
		if (t0 > 0) current.push(between(a, b, t0))
		if (current.length > 1) out.push(current)
		current = t1 < 1 ? [between(a, b, t1), b] : []
	}
	if (!touched) return null
	if (current.length > 1) out.push(current)
	return out
}

/**
 * The stretch of the segment from a to b (as 0..1 along it) that is within `reach` of the centre, or null.
 * Where the line meets the circle, from |a + t(b − a) − c|² = reach².
 */
function insideSpan(a: InkPoint, b: InkPoint, c: Point, reach: number): [number, number] | null {
	const dx = b[0] - a[0]
	const dy = b[1] - a[1]
	const fx = a[0] - c.x
	const fy = a[1] - c.y
	const A = dx * dx + dy * dy
	const B = 2 * (fx * dx + fy * dy)
	const C = fx * fx + fy * fy - reach * reach
	if (A === 0) return C < 0 ? [0, 1] : null
	const disc = B * B - 4 * A * C
	if (disc <= 0) return null
	const root = Math.sqrt(disc)
	const t0 = Math.max(0, (-B - root) / (2 * A))
	const t1 = Math.min(1, (-B + root) / (2 * A))
	return t0 < t1 ? [t0, t1] : null
}

/** The point a share `t` of the way from a to b, its width in between; a cut point is never a corner. */
function between(a: InkPoint, b: InkPoint, t: number): InkPoint {
	return inkPoint(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)
}

/**
 * Palm rejection: once a pen has been used, touches only pan and zoom, so a hand resting on the screen
 * doesn't draw. While a pen is down, other touches are ignored altogether.
 */
export class PalmRejection {
	penSeen = false
	#pensDown = new Set<number>()

	constructor(public enabled = true) {}

	/** What a new pointer does: draw with the current tool, move the view, or nothing. */
	down(pointerId: number, pointerType: string): 'tool' | 'pan' | 'ignore' {
		if (pointerType === 'pen') {
			this.penSeen = true
			this.#pensDown.add(pointerId)
			return 'tool'
		}
		if (pointerType === 'touch' && this.enabled) {
			if (this.#pensDown.size) return 'ignore'
			if (this.penSeen) return 'pan'
		}
		return 'tool'
	}

	/** A pen is touching now. */
	get pensDown(): boolean {
		return this.#pensDown.size > 0
	}

	up(pointerId: number) {
		this.#pensDown.delete(pointerId)
	}
}

/** Pen pressure, when the device really reports it. Mice report 0.5 while pressed, and some touch screens 0 or 1. */
export function pressureOf(e: { pointerType: string; pressure: number }): number | null {
	if (e.pointerType !== 'pen') return null
	return e.pressure > 0 ? e.pressure : null
}
