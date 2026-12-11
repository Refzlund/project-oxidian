import { describe, expect, test } from 'bun:test'
import type { BoxElement, PathElement } from './model'
import { orthogonalRoute, pullTight, routeKey, routeLine, segmentCrosses, simplifyPolyline, zigzag } from './routing'

const box = (id: string, x: number, y: number, w = 100, h = 60): BoxElement => ({ id, type: 'rectangle', x, y, w, h })
const arrow = (over: Partial<PathElement> = {}): PathElement => ({ id: 'L', type: 'arrow', x: 104, y: 30, w: 292, h: 200, points: [[0, 0], [292, 200]], start: { id: 'A' }, end: { id: 'B' }, ...over })
const A = box('A', 0, 0)
const B = box('B', 400, 200)
const C = box('C', 220, 40, 60, 200)
const all = [A, B, C]
const byId = (id: string) => all.find((e) => e.id === id)

describe('routing', () => {
	test('straight lines stay as they are', () => {
		expect(routeLine(arrow(), all, byId).points).toEqual([{ x: 104, y: 30 }, { x: 396, y: 230 }])
	})

	test('elbows leave and enter the facing sides in right angles', () => {
		const { points } = routeLine(arrow({ route: 'elbow' }), all, byId)
		// Out of A's right side (x 104), into B's left side (x 396), at their middles.
		expect(points[0]).toEqual({ x: 104, y: 30 })
		expect(points[points.length - 1]).toEqual({ x: 396, y: 230 })
		for (let i = 1; i < points.length; i++) expect(points[i].x === points[i - 1].x || points[i].y === points[i - 1].y).toBe(true)
	})

	test('avoiding shapes: the line goes round them', () => {
		const inflated = { x: C.x - 12, y: C.y - 12, w: C.w + 24, h: C.h + 24 }
		for (const route of ['elbow', 'straight', 'smooth'] as const) {
			const { points } = routeLine(arrow({ route, avoid: true }), all, byId)
			for (let i = 1; i < points.length; i++) expect(segmentCrosses(points[i - 1], points[i], { x: C.x, y: C.y, w: C.w, h: C.h })).toBe(false)
			expect(points.length).toBeGreaterThan(2)
		}
		// Without avoiding, the straight line goes through C.
		const plain = routeLine(arrow(), all, byId).points
		expect(segmentCrosses(plain[0], plain[1], inflated)).toBe(true)
	})

	test('curves start and end at the line ends, as a path of BÃ©ziers', () => {
		const r = routeLine(arrow({ route: 'curved' }), all, byId)
		expect(r.d.startsWith('M104,30 C')).toBe(true)
		expect(r.points[0]).toEqual({ x: 104, y: 30 })
		expect(r.points[r.points.length - 1]).toEqual({ x: 396, y: 230 })
	})

	test('smooth lines leave and enter the facing sides straight out, in an S', () => {
		const r = routeLine(arrow({ route: 'smooth' }), all, byId)
		expect(r.d).toContain(' C')
		// From the middle of A's right side, into the middle of B's left side.
		expect(r.points[0]).toEqual({ x: 104, y: 30 })
		expect(r.points[r.points.length - 1]).toEqual({ x: 396, y: 230 })
		// Setting off sideways: the first bit goes right more than down.
		const [p0, p1] = r.points
		expect(p1.x - p0.x).toBeGreaterThan(Math.abs(p1.y - p0.y))
		const [q1, q0] = r.points.slice(-2)
		expect(q0.x - q1.x).toBeGreaterThan(Math.abs(q0.y - q1.y))
	})

	test('smooth lines with free ends curve too', () => {
		const r = routeLine(arrow({ route: 'smooth', start: undefined, end: undefined, points: [[0, 0], [200, 100]] }), all, byId)
		expect(r.d).toContain(' C')
		expect(r.points[1].x - r.points[0].x).toBeGreaterThan(Math.abs(r.points[1].y - r.points[0].y))
	})

	test('zig-zags are 30° lines, out to one side and back, three stretches', () => {
		const slope = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.abs(q.y - p.y) / Math.abs(q.x - p.x)
		// Steep (mostly down): swings left and right.
		const steep = zigzag({ x: 0, y: 0 }, { x: 20, y: 300 })
		expect(steep.length).toBe(4)
		expect(steep[0]).toEqual({ x: 0, y: 0 })
		expect(steep[3]).toEqual({ x: 20, y: 300 })
		for (let i = 1; i < 4; i++) expect(slope(steep[i - 1], steep[i])).toBeCloseTo(Math.tan(Math.PI / 6), 5)
		expect(Math.sign(steep[1].x - steep[0].x)).toBe(-Math.sign(steep[2].x - steep[1].x))
		// Shallow (mostly across): swings up and down, always going right.
		const shallow = zigzag({ x: 0, y: 0 }, { x: 400, y: 20 })
		expect(shallow.every((p, i) => i === 0 || p.x > shallow[i - 1].x)).toBe(true)
		expect(Math.sign(shallow[1].y - shallow[0].y)).toBe(-Math.sign(shallow[2].y - shallow[1].y))
		// Already at 30°: straight.
		expect(zigzag({ x: 0, y: 0 }, { x: 100 * Math.cos(Math.PI / 6), y: 50 })).toHaveLength(2)
	})

	test('a zig-zag between shapes goes from centre to centre, starting where it leaves them', () => {
		const top = box('T', 0, 0, 120, 60)
		const bottom = box('U', 10, 300, 120, 60)
		const shapes = [top, bottom]
		const line = arrow({ route: 'zigzag', x: 60, y: 64, points: [[0, 0], [10, 232]], start: { id: 'T' }, end: { id: 'U' } })
		const r = routeLine(line, shapes, (id) => shapes.find((e) => e.id === id))
		expect(r.points).toHaveLength(4)
		// The ends are just outside the shapes; the bends well outside.
		expect(r.points[0].y).toBeCloseTo(64, 0)
		expect(r.points[3].y).toBeCloseTo(296, 0)
		for (const p of r.points.slice(1, 3)) expect(p.x < -4 || p.x > 124 || (p.y > 64 && p.y < 296)).toBe(true)
	})
	test('curved lines (older files) bow to one side', () => {
		const r = routeLine(arrow({ route: 'curved', points: [[0, 0], [292, 0]], start: undefined, end: undefined }), all, byId)
		expect(Math.min(...r.points.map((p) => p.y))).toBeLessThan(30 - 50)
	})

	test('orthogonal route: none when the goal is walled in', () => {
		const walls = [
			{ x: 190, y: -10, w: 10, h: 120 },
			{ x: 190, y: -10, w: 120, h: 10 },
			{ x: 300, y: -10, w: 10, h: 120 },
			{ x: 190, y: 100, w: 120, h: 10 }
		]
		expect(orthogonalRoute({ x: 0, y: 50 }, { x: 250, y: 50 }, walls)).toBeNull()
		expect(orthogonalRoute({ x: 0, y: 50 }, { x: 500, y: 50 }, walls)).not.toBeNull()
	})

	test('route keys change only when what the route depends on changes', () => {
		const line = arrow({ route: 'elbow', avoid: true })
		const k = routeKey(line, all, byId)
		expect(routeKey(line, [...all, box('far', 5000, 5000)], (id) => [...all, box('far', 5000, 5000)].find((e) => e.id === id))).toBe(k)
		const moved = [A, B, box('C', 230, 40, 60, 200)]
		expect(routeKey(line, moved, (id) => moved.find((e) => e.id === id))).not.toBe(k)
	})

	test('a big drawing routes quickly', () => {
		const many = [A, B]
		for (let i = 0; i < 80; i++) many.push(box('o' + i, 130 + (i % 10) * 30, -200 + Math.floor(i / 10) * 70, 20, 40))
		const t0 = performance.now()
		for (let i = 0; i < 10; i++) routeLine(arrow({ route: 'elbow', avoid: true }), many, (id) => many.find((e) => e.id === id))
		expect(performance.now() - t0).toBeLessThan(500)
	})

	test('helpers', () => {
		expect(simplifyPolyline([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }])).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }])
		expect(segmentCrosses({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 4, y: 4, w: 2, h: 2 })).toBe(true)
		expect(segmentCrosses({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 4, y: 1, w: 2, h: 2 })).toBe(false)
		// Along an edge isn't through.
		expect(segmentCrosses({ x: 0, y: 1 }, { x: 10, y: 1 }, { x: 4, y: 1, w: 2, h: 2 })).toBe(false)
		expect(pullTight([{ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 10 }], [])).toEqual([{ x: 0, y: 0 }, { x: 10, y: 10 }])
	})
})
