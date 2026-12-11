import { describe, expect, test } from 'bun:test'
import { AUTO_SCROLL_OVERLAY, isNotch, lineTolerance, SETTLE_MS, settleTarget, weekWheel } from './week-wheel'

/** The row height every case uses: the wide month's smallest row. */
const ROW = 92

/** What a case drives: the scroller, a clock, and the events the browser would send. */
interface Rig {
	readonly top: number
	/** Frames waiting to run. */
	readonly frames: number
	/** Advances the clock by `ms` in 16 ms frames, running animation frames and due timers. */
	run(ms: number): void
	/** A scroll the browser does itself (a scrollbar drag, a fling, an uncancelable wheel). */
	native(px: number): void
	wheel(init: { deltaY: number; deltaMode?: number; wheelDeltaY?: number }): void
	/** A key pressed in the scroller; `init` adds modifiers, or the element it was pressed in as `target`. */
	key(key: string, init?: Record<string, unknown>): void
	/** The view setting `scrollTop` itself (a toolbar month jump), and the scroll event that follows. */
	jump(to: number): void
	/** The month view re-anchoring its range: scrollTop moves back `px`, the wheel is told, and the
	 * scroll event follows at the next frame, as in a browser. */
	reanchor(px: number): void
	send(type: string, init?: Record<string, unknown>, onWindow?: boolean): void
	/** Shows or removes middle-click auto-scroll's overlay. */
	autoScroll(on: boolean): void
}

/**
 * @description A scroller and window faked just enough for `weekWheel`: `scrollTop` snaps to the NEAREST
 * device pixel, as measured in Chromium (at scale 0.9 a write of 125 reads back 125.556; at 1.25 a write
 * of 2 reads back 2.4), `devicePixelRatio` is `1 / grid` as the browser reports it, scroll events fire
 * once per frame after a change, and time only moves when the case says so.
 * @param grid - CSS pixels per device pixel (0.8 at 125% scaling, 2 zoomed out to 50%)
 * @param start - the scroll position to begin at
 * @param row - the row height. A row that is a whole number of device pixels puts every line on the
 *   grid, which hides the rounding (the first rig's 92 px was one at both 0.8 and 2).
 */
function rig(grid: number, start = 0, row = ROW): Rig {
	let now = 0
	let nextId = 1
	let frameQueue: { id: number; cb: (t: number) => void }[] = []
	const timers = new Map<number, { at: number; fn: () => void }>()
	const listeners = { scroller: new Map<string, ((e: unknown) => void)[]>(), win: new Map<string, ((e: unknown) => void)[]>() }
	const on = (map: Map<string, ((e: unknown) => void)[]>) => (type: string, fn: (e: unknown) => void) => map.set(type, [...(map.get(type) ?? []), fn])
	const off = (map: Map<string, ((e: unknown) => void)[]>) => (type: string, fn: (e: unknown) => void) => map.set(type, (map.get(type) ?? []).filter((f) => f !== fn))
	let overlay = false
	const win = {
		devicePixelRatio: 1 / grid,
		performance: { now: () => now },
		requestAnimationFrame: (cb: (t: number) => void) => {
			const id = nextId++
			frameQueue.push({ id, cb })
			return id
		},
		cancelAnimationFrame: (id: number) => (frameQueue = frameQueue.filter((f) => f.id !== id)),
		setTimeout: (fn: () => void, ms: number) => {
			const id = nextId++
			timers.set(id, { at: now + ms, fn })
			return id
		},
		clearTimeout: (id: number) => timers.delete(id),
		addEventListener: on(listeners.win),
		removeEventListener: off(listeners.win)
	}
	const doc = { defaultView: win, querySelector: (sel: string) => (overlay && sel === `.${AUTO_SCROLL_OVERLAY}` ? {} : null) }
	const snap = (v: number) => Math.max(0, Math.round(v / grid) * grid)
	let top = snap(start)
	let announced = top
	const scroller = {
		ownerDocument: doc,
		clientHeight: 5 * row,
		scrollHeight: 100 * row,
		get scrollTop() {
			return top
		},
		set scrollTop(v: number) {
			top = snap(v)
		},
		addEventListener: on(listeners.scroller),
		removeEventListener: off(listeners.scroller)
	}
	const dispatch = (map: Map<string, ((e: unknown) => void)[]>, type: string, event: unknown) => {
		for (const fn of map.get(type) ?? []) fn(event)
	}
	const flushScroll = () => {
		if (top === announced) return
		announced = top
		dispatch(listeners.scroller, 'scroll', {})
	}
	const wheelApi = weekWheel(scroller as unknown as HTMLElement, () => row)
	return {
		get top() {
			return top
		},
		get frames() {
			return frameQueue.length
		},
		run(ms) {
			for (let t = 0; t < ms; t += 16) {
				now += 16
				const due = frameQueue
				frameQueue = []
				for (const f of due) f.cb(now)
				flushScroll()
				for (const [id, timer] of [...timers]) {
					if (timer.at > now) continue
					timers.delete(id)
					timer.fn()
				}
			}
		},
		native(px) {
			scroller.scrollTop = top + px
			flushScroll()
		},
		wheel({ deltaY, deltaMode = 0, wheelDeltaY }) {
			dispatch(listeners.scroller, 'wheel', { deltaY, deltaX: 0, deltaMode, wheelDeltaY, ctrlKey: false, cancelable: true, timeStamp: now, preventDefault() {} })
		},
		reanchor(px) {
			scroller.scrollTop = top - px
			wheelApi.shift(px)
		},
		key(key, init = {}) {
			dispatch(listeners.scroller, 'keydown', { key, target: null, defaultPrevented: false, preventDefault() {}, ...init })
		},
		jump(to) {
			scroller.scrollTop = to
			flushScroll()
		},
		send(type, init = {}, onWindow = false) {
			dispatch(onWindow ? listeners.win : listeners.scroller, type, init)
		},
		autoScroll(value) {
			overlay = value
		}
	}
}

describe('what a wheel event is worth', () => {
	test('a notch is told by its mode or its 120-step legacy delta, not by its size', () => {
		// Windows with "1 line per notch": 33px, but wheelDeltaY is still 120 a notch.
		expect(isNotch({ deltaMode: 0, deltaY: 33.33, wheelDeltaY: -120 })).toBe(true)
		// Firefox-style line mode.
		expect(isNotch({ deltaMode: 1, deltaY: 1 })).toBe(true)
		// A fast trackpad flick: a large delta, but not a 120 step, so it is summed, not one week an event.
		expect(isNotch({ deltaMode: 0, deltaY: 75, wheelDeltaY: -90 })).toBe(false)
		// Without the legacy delta, size decides as before.
		expect(isNotch({ deltaMode: 0, deltaY: 100 })).toBe(true)
		expect(isNotch({ deltaMode: 0, deltaY: 20 })).toBe(false)
	})
})

describe('a stopped scroll settles onto the next week line in its direction', () => {
	test('a short scroll goes on to the next line, not back to where it started', () => {
		// An arrow key's 40px down, and 40px up from the second line.
		expect(settleTarget(40, ROW, 1, 10_000)).toBe(ROW)
		expect(settleTarget(2 * ROW - 40, ROW, -1, 10_000)).toBe(ROW)
		// A slow auto-scroll step of 1px.
		expect(settleTarget(1, ROW, 1, 10_000)).toBe(ROW)
		// Unknown direction: the nearest line; on a line (within half a pixel): stays.
		expect(settleTarget(40, ROW, 0, 10_000)).toBe(0)
		expect(settleTarget(ROW + 0.4, ROW, 1, 10_000)).toBe(ROW)
		// Never past the end.
		expect(settleTarget(9_990, ROW, 1, 10_000)).toBe(10_000)
	})
})

describe('weekWheel on a scroller', () => {
	test('a notch lands exactly on the next line even where scrollTop snaps to 2px device pixels', () => {
		// Zoomed out to 50%, one device pixel is 2 CSS px: a 1px step read back from scrollTop is
		// rounded away, so a glide that read its position back never arrived (the owner's "creep").
		const r = rig(2)
		r.wheel({ deltaY: 100, wheelDeltaY: -120 })
		r.run(1000)
		expect(r.top).toBe(ROW)
		expect(r.frames).toBe(0)
	})

	test('at 125% scaling (0.8px device pixels) it lands within half a second', () => {
		const r = rig(0.8)
		r.wheel({ deltaY: 100, wheelDeltaY: -120 })
		r.run(500)
		expect(Math.abs(r.top - ROW)).toBeLessThan(0.8)
		expect(r.frames).toBe(0)
	})

	test('a notch from between lines lands on a line, not a row further on with the offset kept', () => {
		const r = rig(1, 30)
		r.wheel({ deltaY: 100, wheelDeltaY: -120 })
		r.run(1000)
		expect(r.top).toBe(ROW)
	})

	test('a re-anchor in the middle of a glide keeps the target on its line', () => {
		const r = rig(1, 20 * ROW)
		r.wheel({ deltaY: 100, wheelDeltaY: -120 })
		r.run(48)
		r.reanchor(10 * ROW)
		r.run(1000)
		// Week 21 became week 11: the same line, not ten rows off and not between lines.
		expect(r.top).toBe(11 * ROW)
	})

	test('a re-anchor while a short scroll waits to settle is not read as a scroll back', () => {
		const r = rig(1, 20 * ROW)
		r.native(40)
		r.reanchor(10 * ROW)
		r.run(SETTLE_MS + 600)
		expect(r.top).toBe(11 * ROW)
	})

	test('arrow keys and Page Down step whole weeks, and quick presses add up', () => {
		const r = rig(1)
		r.key('ArrowDown')
		r.run(1000)
		expect(r.top).toBe(ROW)
		r.key('ArrowDown')
		r.key('ArrowDown')
		r.run(1000)
		expect(r.top).toBe(3 * ROW)
		r.key('ArrowUp')
		r.run(1000)
		expect(r.top).toBe(2 * ROW)
		r.key('PageDown')
		r.run(1000)
		expect(r.top).toBe(7 * ROW)
	})

	test('a short native scroll settles forward once it stops, in either direction', () => {
		const r = rig(1)
		r.native(40)
		r.run(SETTLE_MS + 600)
		expect(r.top).toBe(ROW)
		r.native(-40)
		r.run(SETTLE_MS + 600)
		expect(r.top).toBe(0)
	})

	test('slow auto-scroll is left alone while it runs, and settles in its direction when it ends', () => {
		const r = rig(1)
		r.autoScroll(true)
		for (let i = 0; i < 5; i++) {
			r.native(1)
			r.run(300)
		}
		expect(r.top).toBe(5)
		r.autoScroll(false)
		r.run(SETTLE_MS + 600)
		expect(r.top).toBe(ROW)
	})

	test('a finger still on the screen holds the scroll; lifting it settles', () => {
		const r = rig(1)
		r.send('pointerdown', { pointerType: 'touch' })
		r.send('touchstart')
		// Chromium cancels the touch's pointer as soon as the pan starts.
		r.send('pointercancel', {}, true)
		r.native(40)
		r.run(500)
		expect(r.top).toBe(40)
		r.send('touchend', { touches: [] }, true)
		r.run(SETTLE_MS + 600)
		expect(r.top).toBe(ROW)
	})

	test('a 33px line-per-notch wheel moves a week a notch, and an old leftover does not count', () => {
		const r = rig(1)
		r.wheel({ deltaY: 33.33, wheelDeltaY: -120 })
		r.run(1000)
		expect(r.top).toBe(ROW)
		// 30px of trackpad, a pause, then 35px: a new gesture, so 35 alone, no week.
		r.wheel({ deltaY: 30, wheelDeltaY: -36 })
		r.run(1000)
		r.wheel({ deltaY: 35, wheelDeltaY: -42 })
		r.run(1000)
		expect(r.top).toBe(ROW)
	})

	test('a macOS trackpad slice that happens to look like a notch is summed with its gesture', () => {
		// macOS gives wheelDeltaY = -3 × deltaY, so a 40px slice passes the 120 test on its own.
		expect(isNotch({ deltaMode: 0, deltaY: 40, wheelDeltaY: -120 }, true)).toBe(false)
		// Line mode is a mouse whatever came before.
		expect(isNotch({ deltaMode: 1, deltaY: 1 }, true)).toBe(true)
		const r = rig(1)
		r.wheel({ deltaY: 7, wheelDeltaY: -21 })
		r.run(16)
		r.wheel({ deltaY: 40, wheelDeltaY: -120 })
		r.run(1000)
		// 47px of one gesture: short of a week, so the view stays.
		expect(r.top).toBe(0)
	})

	test('keys with a modifier, or typed into a text field, are left alone', () => {
		const r = rig(1)
		for (const modifier of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) r.key('ArrowDown', { [modifier]: true })
		r.key('PageDown', { defaultPrevented: true })
		// A field in the scroller: its arrows move the caret.
		const field = { closest: (selector: string) => (selector.includes('input') ? field : null) }
		r.key('ArrowDown', { target: field })
		r.run(1000)
		expect(r.top).toBe(0)
		// The control: a plain press in the scroller does move.
		r.key('ArrowDown', { target: { closest: () => null } })
		r.run(1000)
		expect(r.top).toBe(ROW)
	})
})

describe('zoomed out, where scrollTop reads back up to half a device pixel off a line', () => {
	test('one device pixel counts as on a line', () => {
		expect(lineTolerance(0.5)).toBe(2)
		expect(lineTolerance(0.9)).toBeCloseTo(1.111, 3)
		expect(lineTolerance(2)).toBe(0.5)
		expect(lineTolerance(0)).toBe(1)
		// 125.556 is where a write of 125 lands at scale 0.9: on the line, not "just past it, going down".
		expect(settleTarget(125.556, 125, 1, 10_000, lineTolerance(0.9))).toBe(125)
		expect(settleTarget(118, 117, 1, 10_000, lineTolerance(0.5))).toBe(117)
	})

	// Rows are the real `Math.floor(viewport / 5)` heights, none a whole number of device pixels.
	for (const [scale, row] of [
		[0.9, 125],
		[0.5, 117],
		[0.67, 117],
		[0.67, 139]
	] as const) {
		const grid = 1 / scale
		/** Which week line `top` is on, failing when it is further than one device pixel from any. */
		const lineOf = (top: number) => {
			const line = Math.round(top / row)
			expect(Math.abs(top - line * row)).toBeLessThanOrEqual(grid)
			return line
		}

		test(`at scale ${scale} with ${row} px rows, each notch and each arrow key moves exactly one week`, () => {
			const r = rig(grid, 40 * row, row)
			const moves: number[] = []
			for (const [send, sign] of [
				[() => r.wheel({ deltaY: 100, wheelDeltaY: -120 }), 1],
				[() => r.wheel({ deltaY: -100, wheelDeltaY: 120 }), -1],
				[() => r.key('ArrowDown'), 1],
				[() => r.key('ArrowUp'), -1]
			] as const) {
				for (let i = 0; i < 8; i++) {
					const before = lineOf(r.top)
					send()
					r.run(3000)
					moves.push((lineOf(r.top) - before) * sign)
				}
			}
			expect(moves).toEqual(Array(32).fill(1))
		})

		test(`at scale ${scale} with ${row} px rows, a month jump stays on the week it jumped to`, () => {
			const r = rig(grid, 0, row)
			const off: number[] = []
			for (let week = 20; week < 60; week++) {
				r.jump(week * row)
				r.run(3000)
				if (lineOf(r.top) !== week) off.push(week)
			}
			expect(off).toEqual([])
		})
	}
})
