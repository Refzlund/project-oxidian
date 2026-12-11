import { describe, expect, test } from 'bun:test'
import { AUTO_SCROLL_OVERLAY, isNotch, SETTLE_MS, settleTarget, weekWheel } from './week-wheel'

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
	key(key: string): void
	/** The month view re-anchoring its range: scrollTop moves back `px`, the wheel is told, and the
	 * scroll event follows at the next frame, as in a browser. */
	reanchor(px: number): void
	send(type: string, init?: Record<string, unknown>, onWindow?: boolean): void
	/** Shows or removes middle-click auto-scroll's overlay. */
	autoScroll(on: boolean): void
}

/**
 * @description A scroller and window faked just enough for `weekWheel`: `scrollTop` snaps to a device
 * pixel grid the way Chromium's does (`grid` CSS px, rounded DOWN), scroll events fire once per frame
 * after a change, and time only moves when the case says so.
 * @param grid - CSS pixels per device pixel (0.8 at 125% scaling, 2 zoomed out to 50%)
 * @param start - the scroll position to begin at
 */
function rig(grid: number, start = 0): Rig {
	let now = 0
	let nextId = 1
	let frameQueue: { id: number; cb: (t: number) => void }[] = []
	const timers = new Map<number, { at: number; fn: () => void }>()
	const listeners = { scroller: new Map<string, ((e: unknown) => void)[]>(), win: new Map<string, ((e: unknown) => void)[]>() }
	const on = (map: Map<string, ((e: unknown) => void)[]>) => (type: string, fn: (e: unknown) => void) => map.set(type, [...(map.get(type) ?? []), fn])
	const off = (map: Map<string, ((e: unknown) => void)[]>) => (type: string, fn: (e: unknown) => void) => map.set(type, (map.get(type) ?? []).filter((f) => f !== fn))
	let overlay = false
	const win = {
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
	let top = Math.floor(start / grid) * grid
	let announced = top
	const scroller = {
		ownerDocument: doc,
		clientHeight: 5 * ROW,
		scrollHeight: 100 * ROW,
		get scrollTop() {
			return top
		},
		set scrollTop(v: number) {
			top = Math.max(0, Math.floor(v / grid + 1e-9) * grid)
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
	const wheelApi = weekWheel(scroller as unknown as HTMLElement, () => ROW)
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
		key(key) {
			dispatch(listeners.scroller, 'keydown', { key, target: null, defaultPrevented: false, preventDefault() {} })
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
})
