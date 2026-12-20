import { describe, expect, test } from 'bun:test'
import { doubleTapCamera, doubleTapReach, doubleTapTime, flingStep, flingStopped, flingTime, isDoubleTap, maxFlingSpeed, motionWindow, pinchCamera, releaseVelocity, stillFor, type FingerPair } from './touch-gestures'

/*
	The arithmetic of a phone reader's gestures (`touch-gestures.ts`): a release's speed, a fling's decay, a
	pinch's camera, a double-tap's zoom.
*/

/** A camera's world point under a point of the view. */
const worldUnder = (camera: { x: number; y: number; zoom: number }, at: { x: number; y: number }) => ({ x: (at.x - camera.x) / camera.zoom, y: (at.y - camera.y) / camera.zoom })

describe('how fast a finger let go', () => {
	test('read over its last moments: 100 px up in 50 ms is 2 px/ms up', () => {
		const v = releaseVelocity(
			[
				{ t: 0, x: 0, y: 0 },
				{ t: 25, x: 0, y: -50 },
				{ t: 50, x: 0, y: -100 }
			],
			55
		)
		expect(v.x).toBeCloseTo(0)
		expect(v.y).toBeCloseTo(-2)
	})

	test('only the last `motionWindow` ms count: a slow start doesn’t slow a quick flick', () => {
		const samples = [
			{ t: 0, x: 0, y: 0 },
			{ t: 400, x: 0, y: 10 },
			{ t: 400 + motionWindow, x: 0, y: 10 + motionWindow * 3 }
		]
		expect(releaseVelocity(samples, 400 + motionWindow).y).toBeCloseTo(3)
	})

	test('a finger that stopped before it let go doesn’t fling', () => {
		const samples = [
			{ t: 0, x: 0, y: 0 },
			{ t: 50, x: 0, y: 300 }
		]
		expect(releaseVelocity(samples, 50 + stillFor + 1)).toEqual({ x: 0, y: 0 })
		expect(releaseVelocity(samples, 50 + stillFor).y).toBeGreaterThan(0)
	})

	test('a press alone, or nothing, is no speed', () => {
		expect(releaseVelocity([{ t: 0, x: 5, y: 5 }], 10)).toEqual({ x: 0, y: 0 })
		expect(releaseVelocity([], 10)).toEqual({ x: 0, y: 0 })
	})

	test('a speed past Android’s cap is capped, its direction kept', () => {
		const v = releaseVelocity(
			[
				{ t: 0, x: 0, y: 0 },
				{ t: 10, x: 300, y: 400 }
			],
			10
		)
		expect(Math.hypot(v.x, v.y)).toBeCloseTo(maxFlingSpeed)
		expect(v.x / v.y).toBeCloseTo(300 / 400)
	})
})

describe('a fling', () => {
	test('covers speed × its time constant in all, quickly at first, whatever the frames', () => {
		let velocity = { x: 0, y: 2 }
		let travelled = 0
		let first = 0
		for (let frame = 0; frame < 400; frame++) {
			const step = flingStep(velocity, 16)
			if (frame === 0) first = step.dy
			travelled += step.dy
			velocity = step.velocity
		}
		expect(travelled).toBeCloseTo(2 * flingTime, 0)
		// (A 60 Hz frame and two 120 Hz frames go as far.)
		const half = flingStep({ x: 0, y: 2 }, 8)
		expect(half.dy + flingStep(half.velocity, 8).dy).toBeCloseTo(first)
	})

	test('slows to a stop', () => {
		let velocity = { x: 1, y: -3 }
		let frames = 0
		while (!flingStopped(velocity) && frames < 1000) {
			velocity = flingStep(velocity, 16).velocity
			frames++
		}
		expect(frames).toBeGreaterThan(30)
		expect(frames).toBeLessThan(200)
	})
})

describe('a pinch', () => {
	const from = { x: 100, y: -200, zoom: 1 }
	const began: FingerPair = [
		{ x: 100, y: 300 },
		{ x: 300, y: 300 }
	]

	test('fingers twice as far apart zoom in twice, about their middle, which stays over the same place', () => {
		const camera = pinchCamera(from, began, [
			{ x: 0, y: 300 },
			{ x: 400, y: 300 }
		])
		expect(camera.zoom).toBeCloseTo(2)
		expect(worldUnder(camera, { x: 200, y: 300 })).toEqual(worldUnder(from, { x: 200, y: 300 }))
	})

	test('fingers moved together pan: what was under them stays under them', () => {
		const camera = pinchCamera(from, began, [
			{ x: 150, y: 250 },
			{ x: 350, y: 250 }
		])
		expect(camera.zoom).toBeCloseTo(1)
		expect(worldUnder(camera, { x: 150, y: 250 })).toEqual(worldUnder(from, { x: 100, y: 300 }))
	})

	test('stays within the editor’s zoom', () => {
		const apart = pinchCamera(from, began, [
			{ x: -5000, y: 300 },
			{ x: 5000, y: 300 }
		])
		expect(apart.zoom).toBe(8)
		const together = pinchCamera(from, began, [
			{ x: 200, y: 300 },
			{ x: 200.5, y: 300 }
		])
		expect(together.zoom).toBe(0.1)
	})
})

describe('a double-tap', () => {
	test('two taps soon after and near each other', () => {
		const first = { t: 1000, x: 100, y: 100 }
		expect(isDoubleTap(first, { t: 1000 + doubleTapTime, x: 100 + doubleTapReach, y: 100 })).toBe(true)
		expect(isDoubleTap(first, { t: 1001 + doubleTapTime, x: 100, y: 100 })).toBe(false)
		expect(isDoubleTap(first, { t: 1100, x: 100 + doubleTapReach + 1, y: 100 })).toBe(false)
		expect(isDoubleTap(null, first)).toBe(false)
	})

	test('zooms in twice about the tap, and the next one back to the zoom before', () => {
		const camera = { x: 50, y: -400, zoom: 0.8 }
		const tap = { x: 200, y: 300 }
		const inward = doubleTapCamera(camera, tap, null)
		expect(inward.camera.zoom).toBeCloseTo(1.6)
		expect(worldUnder(inward.camera, tap).x).toBeCloseTo(worldUnder(camera, tap).x)
		expect(worldUnder(inward.camera, tap).y).toBeCloseTo(worldUnder(camera, tap).y)
		expect(inward.back).toBe(0.8)
		const out = doubleTapCamera(inward.camera, { x: 120, y: 90 }, inward.back)
		expect(out.camera.zoom).toBeCloseTo(0.8)
		expect(worldUnder(out.camera, { x: 120, y: 90 }).x).toBeCloseTo(worldUnder(inward.camera, { x: 120, y: 90 }).x)
		expect(out.back).toBeNull()
	})

	test('at the editor’s largest zoom, it zooms out', () => {
		const camera = { x: 0, y: 0, zoom: 8 }
		const out = doubleTapCamera(camera, { x: 100, y: 100 }, null)
		expect(out.camera.zoom).toBeCloseTo(4)
		expect(out.back).toBeNull()
	})
})
