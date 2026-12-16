import { describe, expect, test } from 'bun:test'
import { glideStep, glideTime, WheelGlide, wheelMove } from './wheel-scroll'

const view = { width: 1000, height: 600 }

describe('wheelMove', () => {
	test('a notch of a mouse wheel scrolls the step set, whatever pixels Chromium says it is', () => {
		// (100 px at Windows' default three lines; 33 at one line; 150 at a 150% display.)
		for (const deltaY of [100, 33.333, 150]) {
			expect(wheelMove({ deltaMode: 0, deltaX: 0, deltaY, wheelDeltaX: 0, wheelDeltaY: -120 }, 80, view)).toEqual({ dx: 0, dy: 80, notched: true })
		}
		expect(wheelMove({ deltaMode: 0, deltaX: 0, deltaY: -200, wheelDeltaX: 0, wheelDeltaY: 240 }, 80, view)).toEqual({ dx: 0, dy: -160, notched: true })
		// (Sideways, as Shift and the wheel, or a tilting wheel, send it.)
		expect(wheelMove({ deltaMode: 0, deltaX: 100, deltaY: 0, wheelDeltaX: -120, wheelDeltaY: 0 }, 80, view)).toEqual({ dx: 80, dy: 0, notched: true })
	})

	test('a touchpad’s movement (or a free-spinning wheel’s parts of a notch) is taken as it is', () => {
		expect(wheelMove({ deltaMode: 0, deltaX: 3.5, deltaY: 12.25, wheelDeltaX: -4, wheelDeltaY: -15 }, 80, view)).toEqual({ dx: 3.5, dy: 12.25, notched: false })
		expect(wheelMove({ deltaMode: 0, deltaX: 0, deltaY: 25, wheelDeltaX: 0, wheelDeltaY: -30 }, 80, view)).toEqual({ dx: 0, dy: 25, notched: false })
		// Without `wheelDelta` nothing tells a notch apart: as it is.
		expect(wheelMove({ deltaMode: 0, deltaX: 0, deltaY: 100 }, 80, view)).toEqual({ dx: 0, dy: 100, notched: false })
	})

	test('the way it goes is the delta’s; an axis that doesn’t move doesn’t, whatever wheelDelta says', () => {
		expect(wheelMove({ deltaMode: 0, deltaX: 0, deltaY: -100, wheelDeltaX: 0, wheelDeltaY: -120 }, 80, view)).toEqual({ dx: 0, dy: -80, notched: true })
		expect(wheelMove({ deltaMode: 0, deltaX: 0, deltaY: 100, wheelDeltaX: 120, wheelDeltaY: -120 }, 80, view)).toEqual({ dx: 0, dy: 80, notched: true })
	})

	test('where notches can’t be told apart (macOS), the pixels are taken as they are', () => {
		expect(wheelMove({ deltaMode: 0, deltaX: 0, deltaY: 40, wheelDeltaX: 0, wheelDeltaY: -120 }, 80, view, false)).toEqual({ dx: 0, dy: 40, notched: false })
		// (Lines are still notches.)
		expect(wheelMove({ deltaMode: 1, deltaX: 0, deltaY: 3 }, 80, view, false)).toEqual({ dx: 0, dy: 80, notched: true })
	})

	test('a wheel that counts lines or pages glides too', () => {
		expect(wheelMove({ deltaMode: 1, deltaX: 0, deltaY: 3 }, 80, view)).toEqual({ dx: 0, dy: 80, notched: true })
		expect(wheelMove({ deltaMode: 2, deltaX: 0, deltaY: -1 }, 80, view)).toEqual({ dx: 0, dy: -540, notched: true })
	})
})

describe('glideStep', () => {
	test('quick at first, slowing, and done within a few glide times', () => {
		const first = glideStep(100, 16)
		expect(first).toBeGreaterThan(20)
		expect(first).toBeLessThan(100)
		let left = 100
		let frames = 0
		while (left && frames < 100) {
			left -= glideStep(left, 16)
			frames++
		}
		expect(left).toBe(0)
		expect(frames * 16).toBeLessThan(glideTime * 8)
	})

	test('backwards as forwards', () => {
		expect(glideStep(-100, 16)).toBeCloseTo(-glideStep(100, 16))
		expect(glideStep(0.3, 16)).toBe(0.3)
	})
})

describe('WheelGlide', () => {
	/** A window whose frames run when `frame` is called, at the time given. */
	function frames() {
		let queued: ((now: number) => void) | null = null
		let now = 1000
		const win = {
			performance: { now: () => now },
			requestAnimationFrame: (cb: (now: number) => void) => {
				queued = cb
				return 1
			},
			cancelAnimationFrame: () => (queued = null)
		} as unknown as Window
		return {
			win,
			frame(ms = 16) {
				now += ms
				const run = queued
				queued = null
				run?.(now)
				return !!queued
			}
		}
	}

	test('covers the whole distance of every notch, a frame at a time, then stops asking for frames', () => {
		const clock = frames()
		const moved = { x: 0, y: 0 }
		const glide = new WheelGlide(
			() => clock.win,
			(dx, dy) => {
				moved.x += dx
				moved.y += dy
			}
		)
		glide.add(0, 100)
		clock.frame()
		expect(moved.y).toBeGreaterThan(0)
		expect(moved.y).toBeLessThan(100)
		// A second notch while gliding adds to where it's going.
		glide.add(0, 100)
		let more = true
		for (let i = 0; i < 100 && more; i++) more = clock.frame()
		expect(more).toBe(false)
		expect(moved.y).toBeCloseTo(200)
		expect(moved.x).toBe(0)
	})

	test('stopped, it moves no further', () => {
		const clock = frames()
		let moved = 0
		const glide = new WheelGlide(
			() => clock.win,
			(_, dy) => (moved += dy)
		)
		glide.add(0, 100)
		clock.frame()
		const at = moved
		glide.stop()
		expect(clock.frame()).toBe(false)
		expect(moved).toBe(at)
	})
})
