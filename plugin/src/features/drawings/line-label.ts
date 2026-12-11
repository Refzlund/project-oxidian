import type { Point, Rect } from './geometry'
import type { LabelStyle, PathElement } from './model'

/*
	Labels on lines: text sitting on a line, centred on a point along it (`labelAt`, 0–1, the middle by
	default). Its background is a gap cut in the line (the default), a solid box, or nothing.
	→ The label stays level whatever way the line runs; only its place along the line moves.
*/

/** How far the gap in a line, or a solid label's box, reaches past the text. */
export const labelPadding = 4
/** The widest a label on a line gets before its text wraps. */
export const labelMaxWidth = 240
export const defaultLabelStyle: LabelStyle = 'cutout'
export const defaultLabelSize = 16

/** Where a line's label goes along it, 0–1. */
export const labelAtOf = (el: PathElement) => (typeof el.labelAt === 'number' && Number.isFinite(el.labelAt) ? Math.min(1, Math.max(0, el.labelAt)) : 0.5)

/** Distances from the start of a polyline to each of its points. */
function lengthsOf(pts: readonly Point[]): number[] {
	const out = [0]
	for (let i = 1; i < pts.length; i++) out.push(out[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y))
	return out
}

/** The point a fraction `at` (0–1) of the way along a polyline, by length. */
export function pointAlong(pts: readonly Point[], at: number): Point {
	if (!pts.length) return { x: 0, y: 0 }
	if (pts.length === 1) return pts[0]
	const lengths = lengthsOf(pts)
	const distance = lengths[lengths.length - 1] * Math.min(1, Math.max(0, at))
	let i = 1
	while (i < pts.length - 1 && lengths[i] < distance) i++
	const span = lengths[i] - lengths[i - 1] || 1
	const t = Math.min(1, Math.max(0, (distance - lengths[i - 1]) / span))
	return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t }
}

/** How far along a polyline (0–1, by length) its nearest point to `p` is. */
export function nearestAlong(pts: readonly Point[], p: Point): number {
	if (pts.length < 2) return 0.5
	const lengths = lengthsOf(pts)
	const total = lengths[lengths.length - 1]
	if (total === 0) return 0.5
	let best = Infinity
	let bestDistance = 0
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1]
		const b = pts[i]
		const dx = b.x - a.x
		const dy = b.y - a.y
		const span = dx * dx + dy * dy
		const t = span ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / span)) : 0
		const d = Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y)
		if (d < best) {
			best = d
			bestDistance = lengths[i - 1] + (lengths[i] - lengths[i - 1]) * t
		}
	}
	return bestDistance / total
}

/** The box a label of `size` takes, centred on `at`, with `pad` room round it. */
export function labelRect(at: Point, size: { w: number; h: number }, pad = 0): Rect {
	return { x: at.x - size.w / 2 - pad, y: at.y - size.h / 2 - pad, w: size.w + pad * 2, h: size.h + pad * 2 }
}

/**
 * A guess at a label's size before it has been measured on screen: about half an em a character, wrapped
 * at the widest a label gets, a line and a half high a line.
 */
export function estimateLabelSize(text: string, fontSize: number): { w: number; h: number } {
	const perLine = Math.max(1, Math.floor(labelMaxWidth / (fontSize * 0.55)))
	let lines = 0
	let widest = 0
	for (const line of text.split('\n')) {
		const chars = Math.max(1, line.length)
		lines += Math.ceil(chars / perLine)
		widest = Math.max(widest, Math.min(chars, perLine))
	}
	return { w: Math.min(labelMaxWidth, widest * fontSize * 0.55), h: lines * fontSize * 1.4 }
}
