import type { Point } from './geometry'

/*
	Line jumps: where a line set to jump crosses another line, it hops over it in a small arc.
	→ Of two jumping lines that cross, only the one drawn later (on top) jumps; the other goes straight.
	→ Only lines and arrows count as crossings, not shapes or pen strokes.
*/

/** A line as drawn, for working out its jumps. */
export interface JumpLine {
	id: string
	/** Points along the line as drawn, in drawing coordinates (samples, for curves). */
	points: Point[]
	/** Whether this line hops over the lines it crosses. */
	jump: boolean
	/** Stroke width: wider lines make wider hops. */
	width: number
}

/** Where a line crosses another: how far along it, and how far either side a hop must reach to clear the other line. */
interface Crossing {
	along: number
	reach: number
}

/** A hop along a line: from `from` to `to`, as distances along it. */
interface Hop {
	from: number
	to: number
}

/** How high a hop is, and how far it reaches either side of a square crossing, for a line `width` wide. */
export const hopRadius = (width: number) => 9 + width * 2

/**
 * A hop's shape, as fractions of its half-length: how far each foot runs along the line before rising,
 * and how wide the rounded top is. Soft feet take room a half-circle wouldn't, so hops are `softWidth`
 * times as long, keeping the top over the other line.
 */
const softFoot = 0.5
const softShoulder = 0.4
const softWidth = 1.4

const f = (n: number) => Math.round(n * 100) / 100

/** Where segments a–b and c–d cross, as how far along each (0–1), or null when they don't (or run parallel). */
function crossing(a: Point, b: Point, c: Point, d: Point): { t: number; u: number } | null {
	const rx = b.x - a.x
	const ry = b.y - a.y
	const sx = d.x - c.x
	const sy = d.y - c.y
	const det = rx * sy - ry * sx
	if (Math.abs(det) < 1e-9) return null
	const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / det
	const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / det
	return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { t, u } : null
}

/** Distances from the start of a polyline to each of its points. */
function lengthsOf(pts: Point[]): number[] {
	const out = [0]
	for (let i = 1; i < pts.length; i++) out.push(out[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y))
	return out
}

function boundsOf(pts: Point[]) {
	let x0 = Infinity
	let y0 = Infinity
	let x1 = -Infinity
	let y1 = -Infinity
	for (const p of pts) {
		x0 = Math.min(x0, p.x)
		y0 = Math.min(y0, p.y)
		x1 = Math.max(x1, p.x)
		y1 = Math.max(y1, p.y)
	}
	return { x0, y0, x1, y1 }
}

/**
 * Where `line` crosses `other`. A slanted crossing takes a longer hop (the other line covers more of
 * this one), up to twice as long. Crossings whose hop would reach past either end of `line` are left out,
 * and so are places where `other` only ends on `line` without crossing it.
 */
function crossingsAlong(line: Point[], lengths: number[], other: Point[], otherLengths: number[], radius: number): Crossing[] {
	const out: Crossing[] = []
	const total = lengths[lengths.length - 1]
	const otherTotal = otherLengths[otherLengths.length - 1]
	for (let i = 1; i < line.length; i++) {
		for (let j = 1; j < other.length; j++) {
			const hit = crossing(line[i - 1], line[i], other[j - 1], other[j])
			if (!hit) continue
			const along = lengths[i - 1] + hit.t * (lengths[i] - lengths[i - 1])
			const alongOther = otherLengths[j - 1] + hit.u * (otherLengths[j] - otherLengths[j - 1])
			if (alongOther < 1 || alongOther > otherTotal - 1) continue
			const a = { x: line[i].x - line[i - 1].x, y: line[i].y - line[i - 1].y }
			const b = { x: other[j].x - other[j - 1].x, y: other[j].y - other[j - 1].y }
			const sin = Math.abs(a.x * b.y - a.y * b.x) / (Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y) || 1)
			const reach = (radius * softWidth) / Math.max(sin, 0.5)
			if (along < reach || along > total - reach) continue
			// (A crossing exactly at a shared point of two segments is found twice.)
			if (out.some((c) => Math.abs(c.along - along) < 0.5)) continue
			out.push({ along, reach })
		}
	}
	return out
}

/** A hop round each crossing; hops that would overlap become one long hop. */
function hopsAt(crossings: Crossing[]): Hop[] {
	const hops: Hop[] = []
	for (const c of [...crossings].sort((a, b) => a.along - b.along)) {
		const last = hops[hops.length - 1]
		if (last && c.along - c.reach <= last.to) last.to = Math.max(last.to, c.along + c.reach)
		else hops.push({ from: c.along - c.reach, to: c.along + c.reach })
	}
	return hops
}

/** The point `distance` along a polyline. */
function pointAt(pts: Point[], lengths: number[], distance: number): Point {
	let i = 1
	while (i < pts.length - 1 && lengths[i] < distance) i++
	const span = lengths[i] - lengths[i - 1] || 1
	const t = Math.min(1, Math.max(0, (distance - lengths[i - 1]) / span))
	return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t }
}

/**
 * An SVG path through the points that hops over each of `hops` in a soft bell `height` high. Hops
 * bulge upwards on the screen (leftwards on an upright line), whichever way the line runs.
 */
export function hoppedD(pts: Point[], hops: readonly Hop[], height: number): string {
	const lengths = lengthsOf(pts)
	let d = `M${f(pts[0].x)},${f(pts[0].y)}`
	let k = 1
	for (const hop of hops) {
		for (; k < pts.length && lengths[k] < hop.from; k++) d += ` L${f(pts[k].x)},${f(pts[k].y)}`
		const a = pointAt(pts, lengths, hop.from)
		const b = pointAt(pts, lengths, hop.to)
		const half = Math.hypot(b.x - a.x, b.y - a.y) / 2
		if (half < 0.5) continue
		const u = { x: (b.x - a.x) / (half * 2), y: (b.y - a.y) / (half * 2) }
		// The side it bulges to: (uy, -ux) faces up when ux > 0 (and left on an upright line).
		const side = u.x - u.y * 0.01 > 0 ? 1 : -1
		const n = { x: u.y * side, y: -u.x * side }
		const top = { x: (a.x + b.x) / 2 + n.x * height, y: (a.y + b.y) / 2 + n.y * height }
		const at = (p: Point, along: number) => `${f(p.x + u.x * along)},${f(p.y + u.y * along)}`
		// A bell, not a half-circle: each foot leaves along the line, so the hop starts and ends softly.
		const foot = half * softFoot
		const shoulder = half * softShoulder
		d += ` L${f(a.x)},${f(a.y)} C${at(a, foot)} ${at(top, -shoulder)} ${f(top.x)},${f(top.y)} C${at(top, shoulder)} ${at(b, -foot)} ${f(b.x)},${f(b.y)}`
		for (; k < pts.length && lengths[k] <= hop.to; k++);
	}
	for (; k < pts.length; k++) d += ` L${f(pts[k].x)},${f(pts[k].y)}`
	return d
}

/**
 * The paths of lines that hop over others, by line id; lines without hops are left out. `lines` are in
 * drawing order: a jumping line hops over every line it crosses that doesn't jump, and over jumping lines
 * drawn before it.
 */
export function jumpPaths(lines: readonly JumpLine[]): Map<string, string> {
	const out = new Map<string, string>()
	if (!lines.some((l) => l.jump)) return out
	const prepared = lines.map((l) => ({ ...l, lengths: lengthsOf(l.points), box: boundsOf(l.points) }))
	prepared.forEach((line, index) => {
		if (!line.jump || line.points.length < 2) return
		const radius = hopRadius(line.width)
		const crossings: Crossing[] = []
		prepared.forEach((other, otherIndex) => {
			if (otherIndex === index || other.points.length < 2) return
			if (other.jump && otherIndex > index) return
			const a = line.box
			const b = other.box
			if (a.x1 < b.x0 || b.x1 < a.x0 || a.y1 < b.y0 || b.y1 < a.y0) return
			crossings.push(...crossingsAlong(line.points, line.lengths, other.points, other.lengths, radius))
		})
		if (crossings.length) out.set(line.id, hoppedD(line.points, hopsAt(crossings), radius))
	})
	return out
}
