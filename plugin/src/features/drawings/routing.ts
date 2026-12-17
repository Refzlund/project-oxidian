import { absolutePoints, boundsOf, center, fixedAt, outwardAt, type Point, type Rect } from './geometry'
import { isAttachable, isPath, type DrawingElement, type PathElement } from './model'

/** A line as drawn: an SVG path, and points along it (for hit tests, bounds and its ends' direction). */
export interface RoutedLine {
	d: string
	points: Point[]
}

/** How far an elbow line goes straight out of a shape before turning, and how far lines keep from shapes they avoid. */
const lead = 16
const clearance = 12
const bendCost = 24
/** Shapes considered when avoiding, nearest first (keeps routing quick in big drawings). */
const maxObstacles = 80

/** Whether a line is drawn other than straight through its points. Never a closed line: a polygon is drawn through its corners. */
export const isRouted = (el: PathElement) => !el.closed && ((!!el.route && el.route !== 'straight') || !!el.avoid)

const f = (n: number) => Math.round(n * 100) / 100
const polyD = (pts: Point[]) => pts.map((p, i) => `${i ? 'L' : 'M'}${f(p.x)},${f(p.y)}`).join(' ')
const same = (a: Point, b: Point) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01

/** Drops repeated points and the middle of three points on one straight line. */
export function simplifyPolyline(pts: Point[]): Point[] {
	const out: Point[] = []
	for (const p of pts) {
		if (out.length && same(out[out.length - 1], p)) continue
		if (out.length >= 2) {
			const a = out[out.length - 2]
			const b = out[out.length - 1]
			if (Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) < 0.01) out.pop()
		}
		out.push(p)
	}
	return out
}

const inflate = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, w: r.w + by * 2, h: r.h + by * 2 })
const strictlyInside = (p: Point, r: Rect) => p.x > r.x + 0.01 && p.x < r.x + r.w - 0.01 && p.y > r.y + 0.01 && p.y < r.y + r.h - 0.01

/** Whether the segment a–b passes through the rectangle's inside (Liang–Barsky). */
export function segmentCrosses(a: Point, b: Point, r: Rect): boolean {
	let t0 = 0
	let t1 = 1
	const dx = b.x - a.x
	const dy = b.y - a.y
	const edges: [number, number][] = [
		[-dx, a.x - r.x],
		[dx, r.x + r.w - a.x],
		[-dy, a.y - r.y],
		[dy, r.y + r.h - a.y]
	]
	for (const [p, q] of edges) {
		if (p === 0) {
			if (q <= 0) return false
			continue
		}
		const t = q / p
		if (p < 0) t0 = Math.max(t0, t)
		else t1 = Math.min(t1, t)
		if (t0 >= t1) return false
	}
	return t1 - t0 > 1e-6
}

const dirs: Point[] = [
	{ x: 1, y: 0 },
	{ x: 0, y: 1 },
	{ x: -1, y: 0 },
	{ x: 0, y: -1 }
]
const dirIndex = (d: Point | null) => (d ? dirs.findIndex((x) => x.x === Math.sign(d.x) && x.y === Math.sign(d.y)) : -1)

/**
 * A path from `a` to `b` in right angles that doesn't pass through any obstacle: the shortest, with each
 * turn costing extra, over the lines through the obstacles' edges and both ends. `leave` is the way it
 * must set off from `a`, `arrive` the way it should enter `b`. Null when there's none.
 */
export function orthogonalRoute(a: Point, b: Point, obstacles: Rect[], leave: Point | null = null, arrive: Point | null = null): Point[] | null {
	const xs = [...new Set([a.x, b.x, ...obstacles.flatMap((r) => [r.x, r.x + r.w])])].sort((p, q) => p - q)
	const ys = [...new Set([a.y, b.y, ...obstacles.flatMap((r) => [r.y, r.y + r.h])])].sort((p, q) => p - q)
	const nx = xs.length
	const ny = ys.length
	const start = { i: xs.indexOf(a.x), j: ys.indexOf(a.y) }
	const goal = { i: xs.indexOf(b.x), j: ys.indexOf(b.y) }
	// Inside an obstacle, on a grid with the midpoints between lines too (index 2i is line i, 2i+1 the
	// middle of the step to line i+1): each obstacle marks the cells strictly inside it.
	const mx = nx * 2 - 1
	const my = ny * 2 - 1
	const inside = new Uint8Array(mx * my)
	const coordAt = (list: number[], k: number) => (k % 2 ? (list[(k - 1) / 2] + list[(k + 1) / 2]) / 2 : list[k / 2])
	const firstAbove = (list: number[], n: number, v: number) => {
		// The first doubled index whose coordinate is greater than v.
		let lo = 0
		let hi = n
		while (lo < hi) {
			const mid = (lo + hi) >> 1
			if (coordAt(list, mid) > v + 0.01) hi = mid
			else lo = mid + 1
		}
		return lo
	}
	for (const r of obstacles) {
		const i0 = firstAbove(xs, mx, r.x)
		const j0 = firstAbove(ys, my, r.y)
		for (let i = i0; i < mx && coordAt(xs, i) < r.x + r.w - 0.01; i++) for (let j = j0; j < my && coordAt(ys, j) < r.y + r.h - 0.01; j++) inside[i * my + j] = 1
	}
	const free = (i: number, j: number) => (i === start.i && j === start.j) || (i === goal.i && j === goal.j) || !inside[i * 2 * my + j * 2]
	const stepFree = (i: number, j: number, ni: number, nj: number) => !inside[(i + ni) * my + (j + nj)]
	const leaveDir = dirIndex(leave)
	const arriveDir = dirIndex(arrive)
	// State: node and the way it was entered (4 ways), with cost so far.
	const size = nx * ny * 4
	const cost = new Float64Array(size).fill(Infinity)
	const from = new Int32Array(size).fill(-1)
	const heap: [number, number][] = []
	const push = (state: number, priority: number) => {
		heap.push([priority, state])
		let k = heap.length - 1
		while (k > 0) {
			const parent = (k - 1) >> 1
			if (heap[parent][0] <= heap[k][0]) break
			;[heap[parent], heap[k]] = [heap[k], heap[parent]]
			k = parent
		}
	}
	const pop = () => {
		const top = heap[0]
		const last = heap.pop()!
		if (heap.length) {
			heap[0] = last
			let k = 0
			for (;;) {
				const l = k * 2 + 1
				const r = l + 1
				let m = k
				if (l < heap.length && heap[l][0] < heap[m][0]) m = l
				if (r < heap.length && heap[r][0] < heap[m][0]) m = r
				if (m === k) break
				;[heap[m], heap[k]] = [heap[k], heap[m]]
				k = m
			}
		}
		return top
	}
	const h = (i: number, j: number) => Math.abs(xs[i] - b.x) + Math.abs(ys[j] - b.y)
	for (let d = 0; d < 4; d++) {
		if (leaveDir >= 0 && d !== leaveDir) continue
		const s = (start.i * ny + start.j) * 4 + d
		cost[s] = 0
		push(s, h(start.i, start.j))
	}
	let found = -1
	while (heap.length) {
		const [, state] = pop()
		const node = state >> 2
		const d = state & 3
		const i = Math.floor(node / ny)
		const j = node % ny
		if (i === goal.i && j === goal.j) {
			found = state
			break
		}
		for (let nd = 0; nd < 4; nd++) {
			// No turning straight back.
			if (nd === (d + 2) % 4 && !(i === start.i && j === start.j)) continue
			const ni = i + dirs[nd].x
			const nj = j + dirs[nd].y
			if (ni < 0 || nj < 0 || ni >= nx || nj >= ny || !free(ni, nj)) continue
			// Grid lines include every obstacle edge, so a step is inside an obstacle exactly when its middle is.
			if (!stepFree(i, j, ni, nj)) continue
			let step = Math.abs(xs[ni] - xs[i]) + Math.abs(ys[nj] - ys[j])
			const atStart = i === start.i && j === start.j
			if (nd !== d && !(atStart && leaveDir < 0)) step += bendCost
			if (ni === goal.i && nj === goal.j && arriveDir >= 0 && nd !== arriveDir) step += bendCost
			const next = (ni * ny + nj) * 4 + nd
			const c = cost[state] + step
			if (c < cost[next]) {
				cost[next] = c
				from[next] = state
				push(next, c + h(ni, nj))
			}
		}
	}
	if (found < 0) return null
	const path: Point[] = []
	for (let s = found; s >= 0; s = from[s]) {
		const node = s >> 2
		path.push({ x: xs[Math.floor(node / ny)], y: ys[node % ny] })
	}
	return simplifyPolyline(path.reverse())
}

/** Straightens a path where it can go directly without passing through an obstacle. */
export function pullTight(pts: Point[], obstacles: Rect[]): Point[] {
	const out = [pts[0]]
	let i = 0
	while (i < pts.length - 1) {
		let k = pts.length - 1
		while (k > i + 1 && obstacles.some((r) => segmentCrosses(pts[i], pts[k], r))) k--
		out.push(pts[k])
		i = k
	}
	return out
}

/**
 * A smooth curve through the points (Catmull-Rom as cubic Béziers), and points along it. `leave` and
 * `arrive` are the ways out of the shapes at the ends (the curve sets off along `leave` and comes in
 * against `arrive`), for a line that leaves and enters its shapes straight out of their sides.
 */
function smoothThrough(pts: Point[], leave: Point | null = null, arrive: Point | null = null): RoutedLine {
	if (pts.length < 2 || (pts.length < 3 && !leave && !arrive)) return { d: polyD(pts), points: pts }
	let d = `M${f(pts[0].x)},${f(pts[0].y)}`
	const samples: Point[] = [pts[0]]
	// How far a shape's side pulls the curve straight out: about half the way to the next point.
	const pull = (p: Point, q: Point) => Math.max(24, Math.hypot(q.x - p.x, q.y - p.y) * 0.45)
	const last = pts.length - 2
	for (let i = 0; i < pts.length - 1; i++) {
		const p0 = pts[i - 1] ?? pts[i]
		const p1 = pts[i]
		const p2 = pts[i + 1]
		const p3 = pts[i + 2] ?? p2
		const c1 = i === 0 && leave ? { x: p1.x + leave.x * pull(p1, p2), y: p1.y + leave.y * pull(p1, p2) } : { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 }
		const c2 = i === last && arrive ? { x: p2.x + arrive.x * pull(p1, p2), y: p2.y + arrive.y * pull(p1, p2) } : { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 }
		d += ` C${f(c1.x)},${f(c1.y)} ${f(c2.x)},${f(c2.y)} ${f(p2.x)},${f(p2.y)}`
		samples.push(...sampleCubic(p1, c1, c2, p2, 16).slice(1))
	}
	return { d, points: samples }
}

function sampleCubic(a: Point, c1: Point, c2: Point, b: Point, n: number): Point[] {
	const out: Point[] = []
	for (let k = 0; k <= n; k++) {
		const t = k / n
		const u = 1 - t
		out.push({
			x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
			y: u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y
		})
	}
	return out
}

const unit = (p: Point): Point => {
	const l = Math.hypot(p.x, p.y) || 1
	return { x: p.x / l, y: p.y / l }
}

/**
 * Where an elbow line leaves (or enters) a shape: the middle of the side facing `toward`, a little out, and
 * the way out of that side. A turned shape, or no shape, keeps `at` and goes along the larger distance.
 */
function port(shape: DrawingElement | undefined, toward: Point, at: Point, fixed?: [number, number] | null): { p: Point; dir: Point } {
	// An end fixed on a side leaves from where it is, straight out of that side (the nearer of across and
	// along, for a slanted outline: routes here go in right angles).
	if (shape && !shape.angle && fixed) {
		const out = outwardAt(shape, fixed)
		return { p: at, dir: Math.abs(out.x) >= Math.abs(out.y) ? { x: Math.sign(out.x) || 1, y: 0 } : { x: 0, y: Math.sign(out.y) || 1 } }
	}
	if (!shape || shape.angle) {
		const dx = toward.x - at.x
		const dy = toward.y - at.y
		return { p: at, dir: Math.abs(dx) >= Math.abs(dy) ? { x: Math.sign(dx) || 1, y: 0 } : { x: 0, y: Math.sign(dy) || 1 } }
	}
	const c = center(shape)
	const dx = toward.x - c.x
	const dy = toward.y - c.y
	const gap = 4
	if (Math.abs(dx) * shape.h >= Math.abs(dy) * shape.w) {
		const right = dx >= 0
		return { p: { x: right ? shape.x + shape.w + gap : shape.x - gap, y: c.y }, dir: { x: right ? 1 : -1, y: 0 } }
	}
	const down = dy >= 0
	return { p: { x: c.x, y: down ? shape.y + shape.h + gap : shape.y - gap }, dir: { x: 0, y: down ? 1 : -1 } }
}

/** Right angles from `a` (setting off along `da`) to `b` (arriving against `db`), without avoiding anything. */
function plainElbow(a: Point, da: Point, b: Point, db: Point): Point[] {
	const aSide = da.x !== 0
	const bSide = db.x !== 0
	if (aSide && bSide) {
		const mx = (a.x + b.x) / 2
		return [a, { x: mx, y: a.y }, { x: mx, y: b.y }, b]
	}
	if (!aSide && !bSide) {
		const my = (a.y + b.y) / 2
		return [a, { x: a.x, y: my }, { x: b.x, y: my }, b]
	}
	return aSide ? [a, { x: b.x, y: a.y }, b] : [a, { x: a.x, y: b.y }, b]
}

/**
 * How a line is drawn: straight through its points; in right angles from the sides of the shapes it joins
 * (elbow); in a zig-zag of 30° lines (zigzag); as one arc (curved, from older files); or smoothly through its points, leaving and entering its shapes straight
 * out of their sides (smooth). With `avoid`, it goes around the other shapes in the drawing.
 */
export function routeLine(el: PathElement, all: readonly DrawingElement[], byId: (id: string) => DrawingElement | undefined): RoutedLine {
	const pts = absolutePoints(el)
	if (pts.length < 2) return { d: polyD(pts), points: pts }
	const route = el.route ?? 'straight'
	// (An end on another line has no shape to leave from: it starts where it is.)
	const shapeOf = (end: PathElement['start']) => {
		const target = end ? byId(end.id) : undefined
		return target && !isPath(target) ? target : undefined
	}
	const startShape = shapeOf(el.start)
	const endShape = shapeOf(el.end)
	const startAt = el.start ? fixedAt(el.start) : null
	const endAt = el.end ? fixedAt(el.end) : null
	const a = pts[0]
	const b = pts[pts.length - 1]
	const obstacles = el.avoid ? obstaclesFor(el, all, a, b, [startShape?.id, endShape?.id]) : []

	if (route === 'elbow') {
		const from = port(startShape, endShape ? center(endShape) : b, a, startAt)
		const to = port(endShape, startShape ? center(startShape) : a, b, endAt)
		const out = { x: from.p.x + from.dir.x * lead, y: from.p.y + from.dir.y * lead }
		const into = { x: to.p.x + to.dir.x * lead, y: to.p.y + to.dir.y * lead }
		const arrive = { x: -to.dir.x, y: -to.dir.y }
		const middle = (obstacles.length ? orthogonalRoute(out, into, obstacles, from.dir, arrive) : null) ?? plainElbow(out, from.dir, into, to.dir)
		const line = simplifyPolyline([from.p, ...middle, to.p])
		return { d: polyD(line), points: line }
	}

	const tight = (around: Point[]) => pullTight(around, obstacles.map((r) => inflate(r, -clearance / 2)))

	if (route === 'smooth') {
		// Out of the side of each shape it joins, facing the next point, and in a curve through the bends.
		const middle = el.avoid ? [] : pts.slice(1, -1)
		const from = port(startShape, middle[0] ?? (endShape ? center(endShape) : b), a, startAt)
		const to = port(endShape, middle[middle.length - 1] ?? (startShape ? center(startShape) : a), b, endAt)
		const s = from?.p ?? a
		const e = to?.p ?? b
		let through = [s, ...middle, e]
		if (obstacles.length) {
			const out = from ? { x: s.x + from.dir.x * lead, y: s.y + from.dir.y * lead } : s
			const into = to ? { x: e.x + to.dir.x * lead, y: e.y + to.dir.y * lead } : e
			const crosses = through.some((p, i) => i > 0 && obstacles.some((r) => segmentCrosses(through[i - 1], p, inflate(r, -clearance / 2))))
			const around = crosses ? orthogonalRoute(out, into, obstacles, from?.dir ?? null, to ? { x: -to.dir.x, y: -to.dir.y } : null) : null
			if (around) through = simplifyPolyline([s, ...tight(around), e])
		}
		return smoothThrough(through, from?.dir ?? null, to?.dir ?? null)
	}

	if (route === 'zigzag') {
		let line = zigzagLine(a, b, startShape, endShape)
		// Round other shapes, a zig-zag gives way to the straight path that avoids them.
		if (obstacles.length && line.some((p, i) => i > 0 && obstacles.some((r) => segmentCrosses(line[i - 1], p, inflate(r, -clearance / 2))))) {
			const around = orthogonalRoute(a, b, obstacles)
			if (around) line = tight(around)
		}
		return { d: polyD(line), points: line }
	}

	let through = el.avoid ? [a, b] : pts
	if (obstacles.length && through.some((p, i) => i > 0 && obstacles.some((r) => segmentCrosses(through[i - 1], p, inflate(r, -clearance / 2))))) {
		const around = orthogonalRoute(a, b, obstacles)
		if (around) through = tight(around)
	}
	if (route === 'straight') return { d: polyD(through), points: through }
	if (through.length > 2) return smoothThrough(through)

	// Curved: one arc, bowing to the left of the way the line goes.
	const length = Math.hypot(b.x - a.x, b.y - a.y)
	const along = unit({ x: b.x - a.x, y: b.y - a.y })
	const side = { x: along.y, y: -along.x }
	const bow = length * 0.3
	const c1 = { x: a.x + (b.x - a.x) / 4 + side.x * bow, y: a.y + (b.y - a.y) / 4 + side.y * bow }
	const c2 = { x: a.x + ((b.x - a.x) * 3) / 4 + side.x * bow, y: a.y + ((b.y - a.y) * 3) / 4 + side.y * bow }
	return { d: `M${f(a.x)},${f(a.y)} C${f(c1.x)},${f(c1.y)} ${f(c2.x)},${f(c2.y)} ${f(b.x)},${f(b.y)}`, points: sampleCubic(a, c1, c2, b, 24) }
}

const cos30 = Math.cos(Math.PI / 6)
const sin30 = 0.5

/**
 * A zig-zag from a to b (as draw.io's isometric lines): only lines at 30° to the horizontal, going out to
 * one side and back. The way from a to b is split between the two 30° directions that head towards b
 * (both downwards for a steep line, swinging left and right; both rightwards for a shallow one, swinging
 * up and down); the larger part is halved, one half at each end, so it's three stretches. Exactly at 30°,
 * it's one straight line.
 */
export function zigzag(a: Point, b: Point): Point[] {
	return zigzagShapes(a, b)[0]
}

/** Shortest stretch at the ends of a three-stretch zig-zag; shorter, two stretches look better. */
const minStretch = 30

/**
 * The zig-zags from a to b, best first: three stretches (out, across, back), or two (one bend) when the
 * ends of three would be short, then the other ways round.
 */
function zigzagShapes(a: Point, b: Point): Point[][] {
	const dx = b.x - a.x
	const dy = b.y - a.y
	const sx = Math.sign(dx) || 1
	const sy = Math.sign(dy) || 1
	// The two directions, and how far along each (d = p·e1 + q·e2, p and q ≥ 0).
	const steep = Math.abs(dy) / sin30 >= Math.abs(dx) / cos30
	const e1 = steep ? { x: cos30, y: sin30 * sy } : { x: cos30 * sx, y: sin30 }
	const e2 = steep ? { x: -cos30, y: sin30 * sy } : { x: cos30 * sx, y: -sin30 }
	const det = e1.x * e2.y - e1.y * e2.x
	const p = (dx * e2.y - dy * e2.x) / det
	const q = (e1.x * dy - e1.y * dx) / det
	const total = Math.abs(p) + Math.abs(q)
	if (total < 1e-6 || Math.min(Math.abs(p), Math.abs(q)) < total * 0.02) return [[a, b]]
	const [outer, inner, o, i] = Math.abs(p) >= Math.abs(q) ? [e1, e2, p, q] : [e2, e1, q, p]
	const c1 = { x: a.x + (outer.x * o) / 2, y: a.y + (outer.y * o) / 2 }
	const c2 = { x: c1.x + inner.x * i, y: c1.y + inner.y * i }
	const three = [a, c1, c2, b]
	const outerFirst = [a, { x: a.x + outer.x * o, y: a.y + outer.y * o }, b]
	const innerFirst = [a, { x: a.x + inner.x * i, y: a.y + inner.y * i }, b]
	return Math.abs(o) / 2 >= minStretch ? [three, outerFirst, innerFirst] : [outerFirst, innerFirst, three]
}

/** Where a line from a shape's centre in direction `dir` leaves it (a little out), or null for no shape or a turned one. */
function exitPoint(shape: DrawingElement | undefined, dir: Point): Point | null {
	if (!shape || shape.angle) return null
	const c = center(shape)
	const gap = 4
	const tx = dir.x ? (shape.w / 2 + gap) / Math.abs(dir.x) : Infinity
	const ty = dir.y ? (shape.h / 2 + gap) / Math.abs(dir.y) : Infinity
	const t = Math.min(tx, ty)
	return { x: c.x + dir.x * t, y: c.y + dir.y * t }
}

/**
 * A zig-zag line: between the centres of the shapes it joins (or its free ends), cut where it leaves
 * them. When the shapes are too close for its bends to be outside them, it's the zig-zag between its
 * ends as they are.
 */
function zigzagLine(a: Point, b: Point, startShape: DrawingElement | undefined, endShape: DrawingElement | undefined): Point[] {
	const from = startShape && !startShape.angle ? center(startShape) : a
	const to = endShape && !endShape.angle ? center(endShape) : b
	const inside = (p: Point, shape: DrawingElement | undefined) => !!shape && !shape.angle && strictlyInside(p, inflate(boundsOf(shape), 4))
	const valid: Point[][] = []
	// The first shape whose bends are clear of both shapes, from where it leaves the first to where it enters the second.
	for (const line of zigzagShapes(from, to)) {
		const n = line.length
		const first = unit({ x: line[1].x - line[0].x, y: line[1].y - line[0].y })
		const last = unit({ x: line[n - 2].x - line[n - 1].x, y: line[n - 2].y - line[n - 1].y })
		const s = startShape && !startShape.angle ? exitPoint(startShape, first) : a
		const e = endShape && !endShape.angle ? exitPoint(endShape, last) : b
		const bends = line.slice(1, -1)
		if (!s || !e || bends.some((p) => inside(p, startShape) || inside(p, endShape))) continue
		// A bend must come after leaving the first shape and before entering the second.
		if (bends.length && (Math.hypot(bends[0].x - from.x, bends[0].y - from.y) <= Math.hypot(s.x - from.x, s.y - from.y) || Math.hypot(bends[bends.length - 1].x - to.x, bends[bends.length - 1].y - to.y) <= Math.hypot(e.x - to.x, e.y - to.y))) continue
		const out = [s, ...bends, e]
		valid.push(out)
		const ends = bends.length ? Math.min(Math.hypot(bends[0].x - s.x, bends[0].y - s.y), Math.hypot(e.x - bends[bends.length - 1].x, e.y - bends[bends.length - 1].y)) : Infinity
		if (ends >= minStretch) return out
	}
	// (All with a short end: the best of them.)
	return valid[0] ?? zigzag(a, b)
}

/** What a line's route depends on, as text: equal keys give the same route. */
export function routeKey(el: PathElement, all: readonly DrawingElement[], byId: (id: string) => DrawingElement | undefined): string {
	const box = (o: DrawingElement | undefined) => (o ? [o.x, o.y, o.w, o.h, o.angle ?? 0] : null)
	const pts = absolutePoints(el)
	const parts: unknown[] = [pts, el.route, el.avoid, box(el.start && byId(el.start.id)), box(el.end && byId(el.end.id)), el.start?.at, el.end?.at]
	if (el.avoid && pts.length >= 2) parts.push(obstaclesFor(el, all, pts[0], pts[pts.length - 1], [el.start?.id, el.end?.id]))
	return JSON.stringify(parts)
}

/** The shapes a line goes around: every other shape, not the ones it joins, nearest first, with room kept. */
function obstaclesFor(el: PathElement, all: readonly DrawingElement[], a: Point, b: Point, skip: (string | undefined)[]): Rect[] {
	const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
	const reach = inflate({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }, 240)
	return all
		.filter((o) => o.id !== el.id && !skip.includes(o.id) && isAttachable(o))
		.map((o) => inflate(boundsOf(o), clearance))
		.filter((r) => r.x < reach.x + reach.w && r.x + r.w > reach.x && r.y < reach.y + reach.h && r.y + r.h > reach.y)
		.filter((r) => !strictlyInside(a, r) && !strictlyInside(b, r))
		.sort((p, q) => Math.hypot(center(p).x - mid.x, center(p).y - mid.y) - Math.hypot(center(q).x - mid.x, center(q).y - mid.y))
		.slice(0, maxObstacles)
}
