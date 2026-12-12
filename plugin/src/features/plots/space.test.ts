import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { compilePlot, plotFigure } from './plot-model'
import { parsePlotSource } from './plot-source'
import { defaultCamera, describeSpace, layoutSpace, maxSpaceCells, nearestSpaceHit, sampleSpace, spaceCurveSamples, spaceTooltip, turned, type Camera } from './space'
import type { SpaceView as SpaceViewType } from './space-view.svelte'
import { WorkLimit } from './work-limit'

const figure = (source: string) => plotFigure(compilePlot(parsePlotSource(source), null))
const box = { width: 500, height: 400 }

describe('sampling a 3D plot', () => {
	test("a surface's mesh over its domain, and the box from its points", () => {
		const sample = sampleSpace(figure('z = $x * $y\n$x from 0 to 2\n$y from -1 to 1'))
		const [surface] = sample.surfaces
		expect(surface.cols * surface.rows).toBeLessThanOrEqual(maxSpaceCells)
		expect(surface.points).toHaveLength((surface.cols + 1) * (surface.rows + 1))
		expect(sample.box.x).toEqual([0, 2])
		expect(sample.box.y).toEqual([-1, 1])
		expect(sample.box.z[0]).toBeLessThanOrEqual(-1.9)
		expect(sample.box.z[1]).toBeGreaterThanOrEqual(1.9)
	})

	test('surfaces share the mesh budget; a 3D curve gets even samples', () => {
		const sample = sampleSpace(figure('z = $x\nz = $y\nx = COS($t)\ny = SIN($t)\nz = $t'))
		const cells = sample.surfaces.reduce((sum, s) => sum + s.cols * s.rows, 0)
		expect(cells).toBeLessThanOrEqual(maxSpaceCells)
		expect(sample.curves[0].points).toHaveLength(spaceCurveSamples)
	})

	test('shapes keep one scale on all three axes; z = … surfaces fill a square, and z 0.75 of it', () => {
		const sphere = sampleSpace(figure('x = 2 * COS($u) * SIN($v)\ny = 2 * SIN($u) * SIN($v)\nz = COS($v)'))
		const spans = (['x', 'y', 'z'] as const).map((axis) => sphere.box[axis][1] - sphere.box[axis][0])
		expect(spans[1]).toBeCloseTo(spans[0], 9)
		expect(spans[2]).toBeCloseTo(spans[0], 9)
		expect(sphere.extent).toEqual({ x: 1, y: 1, z: 1 })
		const surface = sampleSpace(figure('z = $x * $y'))
		expect(surface.extent).toEqual({ x: 1, y: 1, z: 0.75 })
		expect(sampleSpace(figure('x = $t\ny = $t\nz = $t\nz from 0 to 1')).extent.z).toBe(0.75)
	})

	test("z leaves out the few values near a pole, but never reaches past them; the block's z from wins", () => {
		const pole = sampleSpace(figure('z = 1 / ($x^2 + $y^2)'))
		expect(pole.box.z[1]).toBeLessThan(1)
		// (Every value is above 0: the box's floor is the lowest of them, not below.)
		expect(pole.box.z[0]).toBeGreaterThan(0)
		expect(sampleSpace(figure('z = 1 / ($x^2 + $y^2)\nz from 0 to 50')).box.z).toEqual([0, 50])
	})

	test('a slow 3D curve gets fewer samples within the time', () => {
		let ms = 0
		const f = figure('x = COS($t)\ny = SIN($t)\nz = $t')
		const slow = { ...f, curves: f.curves.map((c) => ({ ...c, point3: (t: number) => ((ms += 10), c.point3!(t)) })) }
		const limit = new WorkLimit(300, () => ms)
		const sample = sampleSpace(slow, limit)
		expect(sample.curves[0].points.length).toBeLessThan(60)
		expect(limit.coarser).toBe(true)
	})

	test('a slow surface gets a coarser mesh within the time', () => {
		let ms = 0
		const f = figure('z = $x * $y')
		const slow = { ...f, curves: f.curves.map((c) => ({ ...c, surface: (u: number, v: number) => ((ms += 1), c.surface!(u, v)) })) }
		const limit = new WorkLimit(300, () => ms)
		const sample = sampleSpace(slow, limit)
		expect(sample.surfaces[0].cols * sample.surfaces[0].rows).toBeLessThan(400)
		expect(limit.coarser).toBe(true)
	})
})

describe('laying a 3D plot out', () => {
	test('surfaces and curves are both drawn, in the same order every time', () => {
		const f = figure('z = SIN($x) * COS($y)\nx = 5 * COS($t)\ny = 5 * SIN($t)\nz = 0')
		const sample = sampleSpace(f)
		for (const camera of [defaultCamera, { turn: 120, tilt: -30 }, { turn: 10, tilt: 80 }]) {
			const layout = layoutSpace(sample, f, camera, box)
			expect(layout.items.some((i) => i.kind === 'face')).toBe(true)
			expect(layout.items.some((i) => i.kind === 'segment')).toBe(true)
			// (Equal inputs, equal layout: re-laying out gives the same order.)
			expect(layoutSpace(sample, f, camera, box).items).toEqual(layout.items)
		}
	})

	test('the nearest of two quads over each other is drawn last, from either side', () => {
		const f = figure('z = 0 * $x\nz = 1 + 0 * $x\nz from -1 to 2')
		const sample = sampleSpace(f)
		const lastOf = (camera: Camera) => {
			const faces = layoutSpace(sample, f, camera, box).items.filter((i) => i.kind === 'face')
			return faces[faces.length - 1].curve
		}
		expect(lastOf({ turn: 0, tilt: 60 })).toBe(1)
		expect(lastOf({ turn: 0, tilt: -60 })).toBe(0)
	})

	test('turning never zooms: a vertical edge of the box is as long on screen at every turn', () => {
		const f = figure('z = $x + $y')
		const sample = sampleSpace(f)
		const verticals = (camera: Camera) =>
			layoutSpace(sample, f, camera, box)
				.lines.filter((l) => l.edge && Math.abs(l.x1 - l.x2) < 1e-6)
				.map((l) => Math.abs(l.y1 - l.y2))
		// (Not at a turn of 0 or 90, where the x or y edges are upright on screen too.)
		const first = verticals({ turn: 10, tilt: 30 })
		expect(first.length).toBeGreaterThan(0)
		for (let turn = -170; turn < 180; turn += 25) for (const length of verticals({ turn, tilt: 30 })) expect(length).toBeCloseTo(first[0], 6)
	})

	test('the box fits the plot at every angle', () => {
		const f = figure('z = $x + $y')
		const sample = sampleSpace(f)
		for (let turn = -180; turn < 180; turn += 30) {
			for (const tilt of [-90, -45, 0, 45, 90]) {
				const layout = layoutSpace(sample, f, { turn, tilt }, box)
				for (const l of layout.lines) {
					for (const [x, y] of [
						[l.x1, l.y1],
						[l.x2, l.y2]
					]) {
						expect(x).toBeGreaterThanOrEqual(layout.plot.x - 0.01)
						expect(x).toBeLessThanOrEqual(layout.plot.x + layout.plot.width + 0.01)
						expect(y).toBeGreaterThanOrEqual(layout.plot.y - 0.01)
						expect(y).toBeLessThanOrEqual(layout.plot.y + layout.plot.height + 0.01)
					}
				}
			}
		}
	})

	test('a quad with a corner outside the box, or without a value, is left out', () => {
		const f = figure('z = SQRT($x)\n$x from -1 to 1\nz from 0 to 0.5')
		const layout = layoutSpace(sampleSpace(f), f, defaultCamera, box)
		const all = sampleSpace(f).surfaces[0]
		expect(layout.items.length).toBeGreaterThan(0)
		expect(layout.items.length).toBeLessThan(all.cols * all.rows / 2)
		for (const p of layout.points) {
			expect(p.point.x).toBeGreaterThanOrEqual(0)
			expect(p.point.z).toBeLessThanOrEqual(0.5)
		}
	})

	test('the pointer picks the point nearest the viewer, and the tooltip names x, y and z', () => {
		const f = figure('z = 0 * $x\nz = 1 + 0 * $x\nz from -1 to 2')
		const layout = layoutSpace(sampleSpace(f), f, { turn: 0, tilt: 90 }, box)
		const centre = layout.points.find((p) => p.curve === 1 && Math.abs(p.point.x) < 1 && Math.abs(p.point.y) < 1)!
		const hit = nearestSpaceHit(layout, centre.x, centre.y)!
		expect(hit.curve).toBe(1)
		expect(spaceTooltip(layout, hit, 'en-US').rows.map((r) => r.name)).toEqual(['x', 'y', 'z'])
		expect(nearestSpaceHit(layout, -100, -100)).toBeNull()
	})

	test('says what it shows, and why it shows nothing', () => {
		const f = figure('z = $x * $y\ntitle: Saddle')
		const layout = layoutSpace(sampleSpace(f), f, defaultCamera, box)
		expect(layout.title?.text).toBe('Saddle')
		expect(describeSpace(layout, 'en-US', true)).toMatch(/^3D plot of z = \$x \* \$y, showing x from -10 to 10, y from -10 to 10, z from .* Turn it by dragging, or with the arrow keys; Home puts it back\.$/)
		expect(describeSpace(layout, 'en-US')).not.toContain('Turn')
		const small = layoutSpace(sampleSpace(f), f, defaultCamera, { width: 50, height: 50 })
		expect(small.message).toBe('Too small to draw.')
		const none = figure('z = SQRT(-1 - $x^2)')
		expect(layoutSpace(sampleSpace(none), none, defaultCamera, box).items).toEqual([])
	})

	test('turning wraps round, and tilting stops straight above and below', () => {
		expect(turned({ turn: 170, tilt: 0 }, { turn: 20, tilt: 0 })).toEqual({ turn: -170, tilt: 0 })
		expect(turned({ turn: -170, tilt: 80 }, { turn: -20, tilt: 30 })).toEqual({ turn: 170, tilt: 90 })
		expect(turned({ turn: 0, tilt: -80 }, { turn: 0, tilt: -30 }).tilt).toBe(-90)
	})
})

describe('a 3D plot on screen', () => {
	let runes: CompiledRunes
	let SpaceView: typeof SpaceViewType
	beforeAll(async () => {
		runes = await compileRunes(import.meta.dir, ['space-view'])
		SpaceView = (await runes.load<{ SpaceView: typeof SpaceViewType }>('space-view')).SpaceView
	})
	afterAll(() => runes.remove())

	test('turning re-projects the samples and never works a surface out again', () => {
		let calls = 0
		const f = figure('z = $x * $y')
		const counted = { ...f, curves: f.curves.map((c) => ({ ...c, surface: (u: number, v: number) => (calls++, c.surface!(u, v)) })) }
		const view = new SpaceView(() => ({ figure: counted, width: 500, height: 400, turnable: true }))
		const before = view.layout.items.length
		const sampled = calls
		expect(sampled).toBeGreaterThan(0)
		view.key('ArrowRight')
		view.key('ArrowUp')
		expect(view.layout.items.length).toBe(before)
		expect(calls).toBe(sampled)
	})

	test('the arrow keys turn it and Home puts it back; other keys are left alone', () => {
		const f = figure('z = $x * $y')
		const view = new SpaceView(() => ({ figure: f, width: 500, height: 400, turnable: true }))
		expect(view.key('ArrowRight')).toBe(true)
		expect(view.camera).toEqual({ turn: defaultCamera.turn + 10, tilt: defaultCamera.tilt })
		expect(view.key('ArrowUp')).toBe(true)
		expect(view.camera.tilt).toBe(defaultCamera.tilt + 10)
		expect(view.key('a')).toBe(false)
		expect(view.key('Home')).toBe(true)
		expect(view.camera).toEqual(defaultCamera)
	})

	test('a tap shows the point under it; a drag turns the plot instead', () => {
		const f = figure('z = $x * $y')
		const view = new SpaceView(
			() => ({ figure: f, width: 500, height: 400, turnable: true }),
			(flush) => flush()
		)
		const p = view.layout.points[Math.floor(view.layout.points.length / 2)]
		view.press(p.x, p.y)
		// (A finger shakes: a couple of px is still a tap, and doesn't turn the plot.)
		view.move(p.x + 2, p.y + 1, false)
		view.release(p.x + 2, p.y + 1)
		expect(view.hit).not.toBeNull()
		expect(view.camera).toEqual(defaultCamera)
		view.press(p.x, p.y)
		view.move(p.x + 40, p.y, true)
		expect(view.hit).toBeNull()
		view.release(p.x + 40, p.y)
		expect(view.hit).toBeNull()
		expect(view.camera).toEqual({ turn: defaultCamera.turn + 20, tilt: defaultCamera.tilt })
	})
})
