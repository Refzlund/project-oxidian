/*
	──────────────────────────────
	           3D plots
	──────────────────────────────
	Surfaces (`z = f($x, $y)`, or `x`, `y`, `z` over `$u` and `$v`) and 3D curves (over `$t`), drawn as plain
	SVG polygons and lines: sampled once per figure (`sampleSpace`), then projected and sorted for each
	angle the reader turns it to (`layoutSpace`), so turning it never works a curve out again.

	→ KEY: no 3D library and no WebGL. A surface is a mesh of at most `maxSpaceCells` quads, drawn far to
	  near (the painter's order, by each quad's middle), in its curve's colour shaded by how directly it
	  faces a light beside the viewer. Sorting by middles is right for most surfaces at most angles; where
	  two surfaces cross, or one folds over itself (a torus seen edge-on), a quad can be drawn over one
	  nearer to the viewer, which shows as a ragged seam a quad wide. It keeps the plot an SVG
	  like every other: drawn in pictures of a drawing, sharp at any zoom, themed, and light on a phone.
	→ KEY: the projection is ORTHOGRAPHIC, and its scale depends only on the box, not the angle (the box's
	  corners all fit at every angle), so turning the plot never zooms it.
	→ KEY: the box is the data's: x and y from the surfaces' and curves' points (or the block's `x from`,
	  `y from`), z from their values with the few that run off near a pole left out (`robustSpan`), unless
	  the block gives `z from`. A quad with a corner outside the box, or without a value, is left out, so
	  `1/($x^2 + $y^2)` shows its shape with a hole over the pole rather than one spike.
	→ NOTE: with a `z = …` surface, x and y fill a square and z 0.75 of its side, whatever their units, as
	  most 3D plotters do: a plot of heights in thousands over a plane of units would otherwise be a needle.
	  Without one (shapes: `$u`, `$v` surfaces and 3D curves) and with no `x`/`y`/`z from`, all three axes
	  keep one scale, so a sphere is round, as a 2D plot of parametric curves keeps one scale.
	→ NOTE: a surface's quads are outlined a shade darker than they're filled: the outline is the mesh that
	  shows the surface's shape where the light alone would read flat.
*/

import { scaleLinear } from 'd3-scale'
import { fontSize, layoutLegend, pad, titleSize, type LegendLayout, type Rect, type TextMark } from '../charts/layout'
import { formatNumber, stepDigits, truncateText } from '../charts/scales'
import type { TooltipContent } from '../charts/interaction'
import { affordableGrid } from './implicit'
import type { PlotFigure, SpacePoint } from './plot-model'
import { robustSpan } from './sampling'
import { affordableCount, limitNotice, type WorkLimit } from './work-limit'

/** The most mesh cells all a plot's surfaces get together. */
export const maxSpaceCells = 2400

/** How many even samples a 3D curve gets. */
export const spaceCurveSamples = 400

/** z's height in the drawn box, as a part of x's and y's side, for a plot of `z = …` surfaces. */
const zAspect = 0.75

/** How the plot is turned: degrees about the vertical axis, and up from the horizontal (90: from above). */
export interface Camera {
	turn: number
	tilt: number
}

/** The angle a 3D plot is first drawn at. */
export const defaultCamera: Camera = { turn: -35, tilt: 25 }

/** One surface, sampled: its points on a `cols × rows` mesh, row by row (null where it has none). */
export interface SampledSurface {
	curve: number
	cols: number
	rows: number
	points: (SpacePoint | null)[]
}

/** One 3D curve, sampled: its points in order, null where it has none (a break). */
export interface SampledSpaceCurve {
	curve: number
	points: (SpacePoint | null)[]
}

/** A 3D plot's samples and the box they're drawn in. */
export interface SpaceSample {
	surfaces: SampledSurface[]
	curves: SampledSpaceCurve[]
	/** The box: each axis low to high, never empty. */
	box: { x: [number, number]; y: [number, number]; z: [number, number] }
	/** How far the box reaches along each axis when drawn, x's half side being 1 (see the header). */
	extent: SpacePoint
}

/**
 * Samples a 3D figure's surfaces and curves, and finds its box (see the header).
 * @param limit - the drawing's time; a slow surface gets a coarser mesh, a slow curve fewer samples (and
 *   `limit.coarser` is set)
 */
export function sampleSpace(figure: PlotFigure, limit?: WorkLimit): SpaceSample {
	const surfaceCount = figure.curves.filter((c) => c.surface).length
	const side = Math.max(4, Math.floor(Math.sqrt(maxSpaceCells / Math.max(1, surfaceCount))))
	let left = figure.curves.filter((c) => c.surface || c.point3).length
	const surfaces: SampledSurface[] = []
	const curves: SampledSpaceCurve[] = []
	figure.curves.forEach((curve, index) => {
		if (curve.surface && curve.domain) {
			const { u, v } = curve.domain
			const at = curve.surface
			let size = { cols: side, rows: side }
			if (limit) size = affordableGrid((a, b) => at(a, b)?.z ?? null, u, v, size, limit, 1 / left)
			left--
			const points: (SpacePoint | null)[] = []
			for (let j = 0; j <= size.rows; j++) {
				for (let i = 0; i <= size.cols; i++) points.push(finite(at(u[0] + ((u[1] - u[0]) * i) / size.cols, v[0] + ((v[1] - v[0]) * j) / size.rows)))
			}
			surfaces.push({ curve: index, cols: size.cols, rows: size.rows, points })
		} else if (curve.point3) {
			const [t0, t1] = curve.range
			const at = curve.point3
			const tOf = (k: number, count: number) => t0 + ((t1 - t0) * k) / (count - 1)
			const count = limit ? affordableCount((k) => at(tOf(k, spaceCurveSamples)), spaceCurveSamples, limit, 1 / left) : spaceCurveSamples
			left--
			const points: (SpacePoint | null)[] = []
			for (let k = 0; k < count; k++) points.push(finite(at(tOf(k, count))))
			curves.push({ curve: index, points })
		}
	})
	const all = [...surfaces.flatMap((s) => s.points), ...curves.flatMap((c) => c.points)].filter((p): p is SpacePoint => p !== null)
	const spanOf = (values: number[], fixed: [number, number] | null, robust: boolean): [number, number] => {
		if (fixed) return fixed
		if (!values.length) return [-1, 1]
		// (A loop, not Math.min(...values): spreading a large mesh's values could overflow the stack.)
		let [min, max] = [values[0], values[0]]
		for (const v of values) {
			if (v < min) min = v
			if (v > max) max = v
		}
		if (!(max > min)) return [min - 1, max + 1]
		if (!robust) return [min, max]
		// (Never past the values themselves: robustSpan's room around them would float a surface in its box.)
		const [low, high] = robustSpan(values)
		return [Math.max(low, min), Math.min(high, max)]
	}
	const box = {
		x: spanOf(all.map((p) => p.x), figure.view.x, false),
		y: spanOf(all.map((p) => p.y), figure.view.y, false),
		z: spanOf(all.map((p) => p.z), figure.view.z, true)
	}
	const equal = !figure.curves.some((c) => c.kind === 'surface') && !figure.view.x && !figure.view.y && !figure.view.z
	if (!equal) return { surfaces, curves, box, extent: { x: 1, y: 1, z: zAspect } }
	// One scale for all three axes: each reaches the longest's length, about its own middle.
	const length = Math.max(...(['x', 'y', 'z'] as const).map((axis) => box[axis][1] - box[axis][0]))
	const cube = (span: [number, number]): [number, number] => [(span[0] + span[1]) / 2 - length / 2, (span[0] + span[1]) / 2 + length / 2]
	return { surfaces, curves, box: { x: cube(box.x), y: cube(box.y), z: cube(box.z) }, extent: { x: 1, y: 1, z: 1 } }
}

/** A point with finite coordinates, or null. */
function finite(p: SpacePoint | null): SpacePoint | null {
	return p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z) ? p : null
}

/** A drawn piece of a 3D plot, in painter's order: a surface's quad or a curve's segment. */
export type SpaceItem =
	/** A quad of a surface: its corners on screen, and how lit it is (0 dark to 1 fully). */
	| { kind: 'face'; curve: number; points: string; light: number }
	/** A segment of a 3D curve, on screen. */
	| { kind: 'segment'; curve: number; x1: number; y1: number; x2: number; y2: number }

/** A line of the box: an edge, or a grid line on one of its back faces. */
export interface SpaceLine {
	x1: number
	y1: number
	x2: number
	y2: number
	/** An edge of the box (drawn as an axis), rather than a grid line. */
	edge: boolean
}

/** A sampled point on screen, for the tooltip: where it is drawn, its coordinates, and how far from the viewer. */
export interface SpacePointMark {
	x: number
	y: number
	depth: number
	curve: number
	point: SpacePoint
}

/** Everything a 3D plot draws, placed. */
export interface SpaceLayout {
	width: number
	height: number
	title: TextMark | null
	legend: LegendLayout
	/** The area the box is drawn in. */
	plot: Rect
	/** The back faces' grid lines and edges, drawn first. */
	lines: SpaceLine[]
	/** The surfaces' quads and the curves' segments, far to near. */
	items: SpaceItem[]
	/** The values along three edges of the box, and the axes' names. */
	ticks: TextMark[]
	/** Each curve's colour, by index (for faces and segments). */
	colors: string[]
	/** The drawn points, for the tooltip. */
	points: SpacePointMark[]
	labels: string[]
	box: SpaceSample['box']
	/** Drawn instead of the plot when there is nothing to draw. */
	message: string | null
	/** Said in a corner when it was too slow to work out in full. */
	notice: string | null
}

/** A point of the box (from -1 to 1 along x and y, and ±`extent.z` along z), turned and projected. */
interface Projected {
	x: number
	y: number
	depth: number
}

/**
 * Lays a sampled 3D plot out at an angle. Pure: equal inputs give an equal layout.
 * @param sample - from `sampleSpace`
 * @param figure - for the title, the curves' labels and colours
 * @param limit - the time the sampling had, for its notice; absent: none
 */
export function layoutSpace(sample: SpaceSample, figure: PlotFigure, camera: Camera, options: { width: number; height: number; locale?: string; limit?: WorkLimit }): SpaceLayout {
	const { width, height, locale } = options
	let area: Rect = { x: pad, y: pad, width: Math.max(0, width - 2 * pad), height: Math.max(0, height - 2 * pad) }
	const layout: SpaceLayout = {
		width,
		height,
		title: null,
		legend: { items: [], more: null, position: 'none', rect: { x: 0, y: 0, width: 0, height: 0 } },
		plot: area,
		lines: [],
		items: [],
		ticks: [],
		colors: figure.curves.map((c) => c.color),
		points: [],
		labels: figure.curves.map((c) => c.label),
		box: sample.box,
		message: null,
		notice: limitNotice(options.limit)
	}
	if (figure.title && area.height > titleSize * 3) {
		layout.title = { text: truncateText(figure.title, area.width, titleSize), x: width / 2, y: area.y + titleSize / 2, anchor: 'middle' }
		area = { ...area, y: area.y + titleSize + pad, height: area.height - titleSize - pad }
	}
	layout.legend = layoutLegend(
		figure.curves.map((c, i) => ({ key: i, label: c.label, color: c.color, marker: null, hidden: false })),
		area,
		'bottom'
	)
	if (layout.legend.position === 'bottom') area = { ...area, height: area.height - layout.legend.rect.height - pad / 2 }
	layout.plot = area
	if (area.width < 60 || area.height < 60) {
		layout.message = 'Too small to draw.'
		return layout
	}
	if (sample.surfaces.length === 0 && sample.curves.length === 0) {
		layout.message = 'Nothing to plot yet: add a line such as z = $x * $y.'
		return layout
	}

	const { box } = sample
	const turn = (camera.turn * Math.PI) / 180
	const tilt = (camera.tilt * Math.PI) / 180
	const [cosT, sinT, cosE, sinE] = [Math.cos(turn), Math.sin(turn), Math.cos(tilt), Math.sin(tilt)]
	// (Room for the values along the edges: a margin of about two lines of text all round.)
	const { extent } = sample
	const radius = Math.hypot(extent.x, extent.y, extent.z)
	const scale = Math.max(1, (Math.min(area.width, area.height) / 2 - fontSize * 2.5) / radius)
	const centre = { x: area.x + area.width / 2, y: area.y + area.height / 2 }
	/** Data to the box's own coordinates. */
	const unit = (p: SpacePoint): SpacePoint => ({
		x: ((p.x - box.x[0]) / (box.x[1] - box.x[0])) * 2 - 1,
		y: ((p.y - box.y[0]) / (box.y[1] - box.y[0])) * 2 - 1,
		z: (((p.z - box.z[0]) / (box.z[1] - box.z[0])) * 2 - 1) * extent.z
	})
	/** A point of the box on screen, with its depth (larger: farther). */
	const project = (q: SpacePoint): Projected => {
		const x = q.x * cosT - q.y * sinT
		const y = q.x * sinT + q.y * cosT
		return { x: centre.x + scale * x, y: centre.y - scale * (y * sinE + q.z * cosE), depth: y * cosE - q.z * sinE }
	}
	const inBox = (p: SpacePoint) => p.x >= box.x[0] && p.x <= box.x[1] && p.y >= box.y[0] && p.y <= box.y[1] && p.z >= box.z[0] && p.z <= box.z[1]
	const r = (v: number) => Math.round(v * 100) / 100

	boxLines(layout, project, box, extent, locale)

	const sorted: { depth: number; item: SpaceItem }[] = []
	for (const surface of sample.surfaces) {
		const { cols, rows, points } = surface
		const units = points.map((p) => (p && inBox(p) ? unit(p) : null))
		const screen = units.map((q) => (q ? project(q) : null))
		for (let j = 0; j < rows; j++) {
			for (let i = 0; i < cols; i++) {
				const corners = [j * (cols + 1) + i, j * (cols + 1) + i + 1, (j + 1) * (cols + 1) + i + 1, (j + 1) * (cols + 1) + i]
				const on = corners.map((k) => screen[k])
				if (on.some((q) => q === null)) continue
				const [a, b, c, d] = corners.map((k) => units[k]!)
				sorted.push({
					depth: (on[0]!.depth + on[1]!.depth + on[2]!.depth + on[3]!.depth) / 4,
					item: { kind: 'face', curve: surface.curve, points: on.map((q) => `${r(q!.x)},${r(q!.y)}`).join(' '), light: lightOf(a, b, c, d, cosT, sinT, cosE, sinE) }
				})
			}
		}
		points.forEach((p, k) => {
			const q = screen[k]
			if (p && q) layout.points.push({ x: q.x, y: q.y, depth: q.depth, curve: surface.curve, point: p })
		})
	}
	for (const curve of sample.curves) {
		const screen = curve.points.map((p) => (p && inBox(p) ? project(unit(p)) : null))
		for (let k = 1; k < screen.length; k++) {
			const [a, b] = [screen[k - 1], screen[k]]
			if (!a || !b) continue
			sorted.push({ depth: (a.depth + b.depth) / 2, item: { kind: 'segment', curve: curve.curve, x1: r(a.x), y1: r(a.y), x2: r(b.x), y2: r(b.y) } })
		}
		curve.points.forEach((p, k) => {
			const q = screen[k]
			if (p && q) layout.points.push({ x: q.x, y: q.y, depth: q.depth, curve: curve.curve, point: p })
		})
	}
	sorted.sort((a, b) => b.depth - a.depth)
	layout.items = sorted.map((s) => s.item)
	return layout
}

/**
 * How lit a quad is, from 0.3 to 1: by how directly it faces a light above and to the left of the viewer,
 * either side of it (a surface seen from below is lit too).
 */
function lightOf(a: SpacePoint, b: SpacePoint, c: SpacePoint, d: SpacePoint, cosT: number, sinT: number, cosE: number, sinE: number): number {
	// (The quad's normal: the cross product of its diagonals.)
	const [p, q] = [
		{ x: c.x - a.x, y: c.y - a.y, z: c.z - a.z },
		{ x: d.x - b.x, y: d.y - b.y, z: d.z - b.z }
	]
	const n = { x: p.y * q.z - p.z * q.y, y: p.z * q.x - p.x * q.z, z: p.x * q.y - p.y * q.x }
	const length = Math.hypot(n.x, n.y, n.z)
	if (!(length > 0)) return 0.7
	// (The normal turned as the points are: across, deep and up on screen.)
	const across = (n.x * cosT - n.y * sinT) / length
	const y = (n.x * sinT + n.y * cosT) / length
	const deep = y * cosE - (n.z / length) * sinE
	const up = y * sinE + (n.z / length) * cosE
	// (High and to the left, more above than in front, so faces turned to the viewer differ in light.)
	const light = { across: -0.5, up: 0.78, deep: -0.38 }
	return 0.3 + 0.7 * Math.abs(across * light.across + up * light.up + deep * light.deep)
}

/**
 * The box's back faces (the three farther from the viewer) with their grid lines, and its values along
 * the bottom edges nearest the viewer and up the left vertical edge; added to `layout`.
 */
function boxLines(layout: SpaceLayout, project: (q: SpacePoint) => Projected, box: SpaceSample['box'], extent: SpacePoint, locale?: string): void {
	const axes = ['x', 'y', 'z'] as const
	const corner = (sx: number, sy: number, sz: number): SpacePoint => ({ x: sx * extent.x, y: sy * extent.y, z: sz * extent.z })
	// For each axis, the side (-1 or 1) of the face across it that is farther from the viewer.
	const back = Object.fromEntries(
		axes.map((axis) => {
			const at = (side: number) => project({ x: 0, y: 0, z: 0, [axis]: side * extent[axis] }).depth
			return [axis, at(1) > at(-1) ? 1 : -1]
		})
	) as Record<(typeof axes)[number], number>
	const line = (a: SpacePoint, b: SpacePoint, edge: boolean) => {
		const [p, q] = [project(a), project(b)]
		layout.lines.push({ x1: p.x, y1: p.y, x2: q.x, y2: q.y, edge })
	}
	const ticksOf = (axis: (typeof axes)[number]) => {
		const scale = scaleLinear().domain(box[axis]).range([-extent[axis], extent[axis]])
		const values = scale.ticks(5)
		const digits = values.length > 1 ? stepDigits(values[1] - values[0]) : 2
		return values.map((v) => ({ at: scale(v), text: formatNumber(v, digits, locale) }))
	}

	// Each back face: its four edges, and grid lines across it for the two axes it spans.
	for (const axis of axes) {
		const [u, v] = axes.filter((a) => a !== axis)
		const point = (su: number, sv: number) => {
			const p = { x: 0, y: 0, z: 0 }
			p[axis] = back[axis] * extent[axis]
			p[u] = su * extent[u]
			p[v] = sv * extent[v]
			return p
		}
		for (const [su, sv, tu, tv] of [
			[-1, -1, 1, -1],
			[1, -1, 1, 1],
			[1, 1, -1, 1],
			[-1, 1, -1, -1]
		])
			line(point(su, sv), point(tu, tv), true)
		for (const t of ticksOf(u)) line(point(t.at / extent[u], -1), point(t.at / extent[u], 1), false)
		for (const t of ticksOf(v)) line(point(-1, t.at / extent[v]), point(1, t.at / extent[v]), false)
	}

	// Values along the bottom edges at the front (x and y), and up the vertical edge at the front's left.
	const front = { x: -back.x, y: -back.y }
	const bottom = -1
	const write = (where: SpacePoint, text: string, away: SpacePoint) => {
		const p = project(where)
		const q = project({ x: where.x + away.x, y: where.y + away.y, z: where.z + away.z })
		const [dx, dy] = [q.x - p.x, q.y - p.y]
		const length = Math.hypot(dx, dy) || 1
		const x = p.x + (dx / length) * 14
		const y = p.y + (dy / length) * 10
		layout.ticks.push({ text, x, y, anchor: Math.abs(dx / length) < 0.3 ? 'middle' : dx > 0 ? 'start' : 'end' })
	}
	// (None at the corners: x's and y's edges meet at one, and each meets z's edge at another, where the
	// values would overlap. A value near an end is no loss: the next one along says the same.)
	const clear = (at: number, axis: 'x' | 'y' | 'z', ends: readonly number[] = [-1, 1]) => ends.every((end) => Math.abs(at - end * extent[axis]) > extent[axis] * 0.12)
	for (const t of ticksOf('x')) if (clear(t.at, 'x')) write(corner(t.at / extent.x, front.y, bottom), t.text, { x: 0, y: front.y, z: 0 })
	for (const t of ticksOf('y')) if (clear(t.at, 'y')) write(corner(front.x, t.at / extent.y, bottom), t.text, { x: front.x, y: 0, z: 0 })
	// (The vertical edge drawn furthest left: of the two front-facing bottom corners, the one more to the left.)
	const candidates = [corner(front.x, -front.y, bottom), corner(-front.x, front.y, bottom)]
	const left = candidates.reduce((a, b) => (project(a).x <= project(b).x ? a : b))
	for (const t of ticksOf('z')) if (clear(t.at, 'z', [bottom])) write({ x: left.x, y: left.y, z: t.at }, t.text, { x: left.x, y: left.y, z: 0 })
	write(corner(0, front.y * 1.35, bottom), 'x', { x: 0, y: front.y, z: 0 })
	write(corner(front.x * 1.35, 0, bottom), 'y', { x: front.x, y: 0, z: 0 })
	write({ x: left.x * 1.3, y: left.y * 1.3, z: 0 }, 'z', { x: left.x, y: left.y, z: 0 })
}

/** The point the pointer is over, within `reach` px: of those, the one nearest the viewer (a front surface over a hidden one). */
export function nearestSpaceHit(layout: SpaceLayout, x: number, y: number, reach = 12): SpacePointMark | null {
	let best: SpacePointMark | null = null
	for (const p of layout.points) {
		if (Math.hypot(p.x - x, p.y - y) > reach) continue
		if (!best || p.depth < best.depth) best = p
	}
	return best
}

/** What the tooltip says about a point of a 3D plot: its curve, and its x, y and z. */
export function spaceTooltip(layout: SpaceLayout, hit: SpacePointMark, locale?: string): TooltipContent {
	const color = layout.colors[hit.curve] ?? 'accent'
	const value = (v: number) => formatNumber(v, 6, locale)
	return {
		title: layout.labels[hit.curve] ?? '',
		rows: (['x', 'y', 'z'] as const).map((name) => ({ series: hit.curve, name, value: value(hit.point[name]), color, marker: null, active: name === 'z' }))
	}
}

/**
 * A 3D plot in words, for screen readers: what it draws, its box, and (where it can be) how to turn it.
 * @param turnable - whether this plot turns (interactive), so the words say how
 */
export function describeSpace(layout: SpaceLayout, locale?: string, turnable = false): string {
	if (layout.message) return `A 3D plot. ${layout.message}`
	const value = (v: number) => formatNumber(v, 4, locale)
	const span = (axis: 'x' | 'y' | 'z') => `${axis} from ${value(layout.box[axis][0])} to ${value(layout.box[axis][1])}`
	return `3D plot of ${layout.labels.join('; ')}, showing ${span('x')}, ${span('y')}, ${span('z')}.${turnable ? ' Turn it by dragging, or with the arrow keys; Home puts it back.' : ''}${layout.notice ? ` ${layout.notice}` : ''}`
}

/**
 * The camera after turning by a drag or a key: the turn wraps round, the tilt stops at straight above
 * and straight below.
 * @param by - degrees to add to the turn and to the tilt
 */
export function turned(camera: Camera, by: Camera): Camera {
	const turn = ((((camera.turn + by.turn + 180) % 360) + 360) % 360) - 180
	return { turn, tilt: Math.max(-90, Math.min(90, camera.tilt + by.tilt)) }
}
