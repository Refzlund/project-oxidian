/*
	──────────────────────────────
	        Pen strokes
	──────────────────────────────
	Builds and draws handwriting strokes in the shared `@oxidian/drawing` format, so a word
	written on the phone is the same element Obsidian's pen writes.

	→ KEY: `simplify` and `strokeFrom` are a faithful port of the plugin's
	  `features/drawings/pen.ts`. Change both together, or strokes from the two pens differ.
	→ Units here are DAY units: a day is 100 wide (see Calendar (design) → Handwriting).
*/

import { inkPath, inkPoint, newId, widthSourcesOf, type InkPoint, type StrokeElement, type WidthSource } from '@oxidian/drawing'

/** The pen colours offered, as drawing colour names so Obsidian themes them too. */
export const PEN_COLORS = ['default', 'red', 'orange', 'green', 'blue', 'purple'] as const

/** The pen sizes offered, in day units (a day is 100 wide). */
export const PEN_SIZES = { thin: 2, medium: 3.2, thick: 5 } as const

/** How far a simplified stroke may move from what was drawn, in day units. */
export const SIMPLIFY_TOLERANCE = 0.35

/** Distance from `p` to the segment `a`–`b`. */
function distanceToSegment(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
	const dx = b.x - a.x
	const dy = b.y - a.y
	const lengthSquared = dx * dx + dy * dy
	if (!lengthSquared) return Math.hypot(p.x - a.x, p.y - a.y)
	const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared))
	return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/**
 * @description Drops points that don't change the line's shape (Ramer–Douglas–Peucker), keeping widths and corners.
 * @param points - the drawn points: x, y, width 0–1, and 1 at a corner
 * @param tolerance - how far the line may move, in the points' units
 * @param widthTolerance - how far a point's width (0–1) may move
 */
export function simplify(points: readonly InkPoint[], tolerance = 0.6, widthTolerance = 0.15): InkPoint[] {
	if (points.length < 3) return [...points]
	const keep = new Uint8Array(points.length)
	keep[0] = keep[points.length - 1] = 1
	const ends = [0, ...points.flatMap((p, i) => (p[3] === 1 && i > 0 && i < points.length - 1 ? [i] : [])), points.length - 1]
	for (const i of ends) keep[i] = 1
	const stack: [number, number][] = ends.slice(1).map((b, k) => [ends[k], b])
	const pt = (i: number) => ({ x: points[i][0], y: points[i][1] })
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

/** Options for a new stroke. */
export interface StrokeOptions {
	/** Base thickness, in the points' units. */
	size: number
	/** A drawing colour name or `#rrggbb`. */
	stroke: string
	/** The device reported real pressure (a pen). */
	pressure: boolean
	/** Keeps an existing stroke's id (a lasso move re-sends the same stroke). */
	id?: string
	widthBy?: WidthSource[]
	tolerance?: number
}

/**
 * @description A stroke element from absolute points (in day units).
 * @returns the element, positioned at the points' top-left corner
 */
export function strokeFrom(points: readonly InkPoint[], options: StrokeOptions): StrokeElement {
	const simple = simplify(points, options.tolerance ?? SIMPLIFY_TOLERANCE)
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
	if (options.widthBy) el.widthBy = [...options.widthBy]
	return el
}

/** A stroke's outline as SVG path data, relative to its own (x, y). */
export function strokeOutline(el: StrokeElement): string {
	return inkPath(el.points, { size: el.size, widthBy: widthSourcesOf(el), brush: el.brush ?? 'clean', seed: el.id })
}

/**
 * @description A stroke moved by (dx, dy) and scaled by `scale` about the origin, keeping its id.
 * Used to carry strokes between a day's units and the writing board's.
 */
export function transformStroke(el: StrokeElement, scale: number, dx: number, dy: number): StrokeElement {
	return {
		...el,
		x: el.x * scale + dx,
		y: el.y * scale + dy,
		w: el.w * scale,
		h: el.h * scale,
		size: el.size * scale,
		points: el.points.map((p) => (p.length === 4 ? [p[0] * scale, p[1] * scale, p[2], p[3]] : [p[0] * scale, p[1] * scale, p[2]]) as InkPoint)
	}
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

/**
 * @description The CSS colour of a stroke's drawing colour, as the plugin's `strokeCss` reads it
 * (names follow the theme; `name/50` is 50% opacity; unknown values use the text colour).
 */
export function strokeCss(value: string | undefined): string {
	if (!value) return 'var(--ink-default)'
	const m = /^(.+)\/(\d{1,3})$/.exec(value)
	const base = m ? m[1] : value
	const alpha = m ? Math.min(100, Number(m[2])) : 100
	const css = HEX.test(base) ? base : (PEN_COLORS as readonly string[]).includes(base) || ['muted', 'accent', 'yellow', 'cyan', 'pink'].includes(base) ? `var(--ink-${base})` : 'var(--ink-default)'
	return alpha >= 100 ? css : `color-mix(in srgb, ${css} ${alpha}%, transparent)`
}
