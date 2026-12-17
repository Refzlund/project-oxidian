import { describe, expect, test } from 'bun:test'
import { COLLAPSE } from './hero'
import { flingDistance, glideAt, glideFor, releaseSpeed, shortSwipeStop, SWIPE } from './hero-fling'

describe('a swipe’s speed as the finger lifts', () => {
	/** @description A flick speeding up: 5, then 10, 20 and 40 px per 16 ms frame, times `scale`; its last frame is at 2500·scale px/s. */
	const flick = (scale: number) =>
		[0, 5, 15, 35, 75].map((y, i) => ({
			at: i * 16,
			y: y * scale
		}))

	test('a flick that speeds up until it lifts reads near its end speed, not its average', () => {
		// The last frame moved at 2500 px/s, the whole flick averaged 1170.
		const speed = releaseSpeed(flick(1), 64)
		expect(speed).toBeGreaterThan(2500 * 0.9)
		expect(releaseSpeed(flick(-1), 64)).toBeCloseTo(-speed, 6)
	})

	test('a steady drag reads its speed exactly', () => {
		const steady = [0, 1, 2, 3, 4].map((i) => ({ at: i * 16, y: i * 10 }))
		expect(releaseSpeed(steady, 64)).toBeCloseTo(625, 6)
	})

	test('a flick into the list is never read so slow that it’s taken for a short swipe', () => {
		// Scaled down so its last frame is 1125 px/s from 33.75 px: its momentum would carry to about 272, past the bar.
		const samples = flick(0.45)
		const lift = samples.at(-1) as { at: number; y: number }
		expect(lift.y + flingDistance(1125)).toBeGreaterThan(COLLAPSE)
		expect(shortSwipeStop(lift.y, releaseSpeed(samples, lift.at))).toBeNull()
	})

	test('a finger that stopped for 40 ms before lifting has none', () => {
		const dragged = [
			{ at: 0, y: 0 },
			{ at: 16, y: 20 }
		]
		expect(releaseSpeed(dragged, 16 + 40)).toBeCloseTo(1250)
		expect(releaseSpeed(dragged, 16 + 41)).toBe(0)
		expect(releaseSpeed([{ at: 10, y: 40 }], 10)).toBe(0)
		expect(releaseSpeed([], 10)).toBe(0)
	})
})

describe('where the momentum would stop', () => {
	test('further the faster, the same either way', () => {
		expect(flingDistance(1000)).toBeGreaterThan(flingDistance(500))
		expect(flingDistance(2000)).toBeGreaterThan(flingDistance(1000))
		expect(flingDistance(-800)).toBeCloseTo(-flingDistance(800), 9)
		// Android's curve: about 190 px from 1000 px/s, 650 px from 2000 px/s.
		expect(flingDistance(1000)).toBeCloseTo(194, -1)
		expect(flingDistance(2000)).toBeCloseTo(648, -1)
	})

	test('a swipe that would surely stop part-way is a short one: its estimated stop', () => {
		const stop = shortSwipeStop(0, 700)
		expect(stop).toBeCloseTo(flingDistance(700), 9)
		expect(shortSwipeStop(COLLAPSE + 40, -700)).toBeCloseTo(COLLAPSE + 40 + flingDistance(-700), 9)
	})

	test('one that might carry past either end, even half as far again, is left alone', () => {
		// Lifted where half as far again lands just inside, then just past, the bar.
		const speed = 700
		const reach = flingDistance(speed) * SWIPE.margin
		expect(shortSwipeStop(COLLAPSE - reach - 1, speed)).not.toBeNull()
		expect(shortSwipeStop(COLLAPSE - reach + 1, speed)).toBeNull()
		// The same at the top.
		expect(shortSwipeStop(reach + 1, -speed)).not.toBeNull()
		expect(shortSwipeStop(reach - 1, -speed)).toBeNull()
		// From the top at 900 px/s the estimate stops at about 162 px, inside; half as far again is past the bar.
		expect(flingDistance(900)).toBeLessThan(COLLAPSE)
		expect(shortSwipeStop(0, 900)).toBeNull()
		expect(shortSwipeStop(0, 2500)).toBeNull()
		expect(shortSwipeStop(600, -900)).toBeNull()
	})

	test('a finger that was only placed is no swipe', () => {
		expect(shortSwipeStop(80, SWIPE.minSpeed - 1)).toBeNull()
		expect(shortSwipeStop(80, -(SWIPE.minSpeed - 1))).toBeNull()
	})
})

describe('the glide that takes a short swipe over', () => {
	/** @description The glide's speed at its very start, px/s. */
	const launchSpeed = (glide: ReturnType<typeof glideFor>) => (glideAt(glide, 1) - glideAt(glide, 0)) * 1000

	test('sets off at the swipe’s speed and slows to a stop on the end, never past it', () => {
		for (const speed of [300, 800, 2000]) {
			const glide = glideFor(60, COLLAPSE, speed)
			expect({ speed, launch: launchSpeed(glide) }).toEqual({ speed, launch: expect.closeTo(speed, -2) })
			expect(glideAt(glide, glide.duration)).toBe(COLLAPSE)
			let before = 60
			for (let ms = 1; ms <= glide.duration; ms++) {
				const y = glideAt(glide, ms)
				expect({ speed, ms, ok: y >= before && y <= COLLAPSE }).toEqual({ speed, ms, ok: true })
				before = y
			}
		}
	})

	test('takes 120–400 ms, and a slow swipe’s long glide still sets off at its speed', () => {
		expect(glideFor(0, COLLAPSE, 100_000).duration).toBe(120)
		const slow = glideFor(90, COLLAPSE, 200)
		expect(slow.duration).toBe(400)
		expect(launchSpeed(slow)).toBeCloseTo(200, -1)
	})

	test('a short swipe springing back turns round and eases there', () => {
		const glide = glideFor(40, 0, 600)
		expect(glide).toEqual({ from: 40, to: 0, duration: 300, launch: 0 })
		expect(launchSpeed(glide)).toBeCloseTo(0, -1)
		expect(glideAt(glide, 150)).toBeCloseTo(20)
		expect(glideAt(glide, 300)).toBe(0)
	})
})
