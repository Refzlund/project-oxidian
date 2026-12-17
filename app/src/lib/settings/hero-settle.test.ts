import { describe, expect, test } from 'bun:test'
import { COLLAPSE } from './hero'
import { followGesture, type Gesture, type SettleWindow, settleOnRelease, settleTarget, TURN } from './hero-settle'

/** @description The scroll position at a share of the collapse, px. */
const at = (share: number) => COLLAPSE * share

describe('where a half-collapsed header settles', () => {
	test('a short pull springs back, whichever way it went', () => {
		expect(settleTarget(at(0.1), 1)).toBe(0)
		expect(settleTarget(at(0.29), 1)).toBe(0)
		expect(settleTarget(at(0.29), -1)).toBe(0)
	})

	test('a long pull finishes, whichever way it went', () => {
		expect(settleTarget(at(0.71), -1)).toBe(COLLAPSE)
		expect(settleTarget(at(0.95), -1)).toBe(COLLAPSE)
		expect(settleTarget(at(0.95), 1)).toBe(COLLAPSE)
	})

	test('in the middle, the way the finger last moved decides', () => {
		for (const share of [0.31, 0.45, 0.55, 0.69]) {
			expect(settleTarget(at(share), 1)).toBe(COLLAPSE)
			expect(settleTarget(at(share), -1)).toBe(0)
		}
	})

	test('in the middle with no known direction, the nearer end', () => {
		expect(settleTarget(at(0.45), 0)).toBe(0)
		expect(settleTarget(at(0.55), 0)).toBe(COLLAPSE)
	})

	test('on the lines themselves: 30% and 70% are the middle’s, and the very middle with no direction collapses', () => {
		expect(settleTarget(at(0.3), 1)).toBe(COLLAPSE)
		expect(settleTarget(at(0.7), -1)).toBe(0)
		expect(settleTarget(at(0.5), 0)).toBe(COLLAPSE)
	})

	test('nothing to settle at either end or past the collapse', () => {
		for (const scrolled of [0, COLLAPSE, COLLAPSE + 300]) expect(settleTarget(scrolled, 1)).toBeNull()
	})
})

describe('the gesture’s direction', () => {
	/** @description The gesture after scrolling through each position in turn, from the top. */
	const after = (...positions: number[]) => positions.reduce<Gesture>(followGesture, { direction: 0, extreme: 0 })

	test('scrolling down the page is collapsing; up is expanding', () => {
		expect(after(10, 30, 60)).toEqual({ direction: 1, extreme: 60 })
		expect(after(60, 40, 20)).toEqual({ direction: -1, extreme: 20 })
	})

	test('a lifting finger’s wobble back doesn’t turn it round', () => {
		expect(after(10, 80, 80 - TURN + 1).direction).toBe(1)
		expect(after(80, 30, 30 + TURN - 1).direction).toBe(-1)
	})

	test('a real turn does, and the new way is followed from there', () => {
		const turned = after(10, 100, 100 - TURN)
		expect(turned).toEqual({ direction: -1, extreme: 100 - TURN })
		expect(followGesture(turned, 50)).toEqual({ direction: -1, extreme: 50 })
	})

	test('a wobble before any direction is known leaves it unknown', () => {
		expect(after(TURN - 1).direction).toBe(0)
	})
})

describe('settling on release', () => {
	/** A window stand-in: scrolling it and lifting fingers fire the listeners the page would get. */
	function fakeWindow(options: { scrollEnd: boolean; reducedMotion?: boolean; scrollY?: number }) {
		const listeners = new Map<string, Set<(event: Event) => void>>()
		const scrolls: ScrollToOptions[] = []
		const win = {
			scrollY: options.scrollY ?? 0,
			scrollTo: (to: ScrollToOptions) => void scrolls.push(to),
			addEventListener: (type: string, listener: (event: Event) => void) => void listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
			removeEventListener: (type: string, listener: (event: Event) => void) => void listeners.get(type)?.delete(listener),
			matchMedia: (query: string) => ({ matches: query.includes('reduce') && !!options.reducedMotion })
		}
		if (options.scrollEnd) Object.assign(win, { onscrollend: null })
		const fire = (type: string, event = {} as Event) => {
			for (const listener of listeners.get(type) ?? []) listener(event)
		}
		return {
			win: win as unknown as SettleWindow,
			scrolls,
			listeners,
			scrollTo(...positions: number[]) {
				for (const y of positions) {
					win.scrollY = y
					fire('scroll')
				}
			},
			fingers: (count: number) => fire(count ? 'touchstart' : 'touchend', { touches: { length: count } } as unknown as Event),
			scrollEnd: () => fire('scrollend')
		}
	}

	test('a pull past the middle that comes to rest glides on to collapsed', () => {
		const page = fakeWindow({ scrollEnd: true })
		settleOnRelease(page.win)
		page.scrollTo(20, 60, at(0.6))
		page.scrollEnd()
		expect(page.scrolls).toEqual([{ top: COLLAPSE, behavior: 'smooth' }])
	})

	test('opening it again from the bar, coming to rest past the middle, glides open', () => {
		const page = fakeWindow({ scrollEnd: true })
		settleOnRelease(page.win)
		page.scrollTo(COLLAPSE + 100, COLLAPSE, at(0.6))
		page.scrollEnd()
		expect(page.scrolls).toEqual([{ top: 0, behavior: 'smooth' }])
	})

	test('at rest at either end, or with a finger still down, nothing moves', () => {
		const page = fakeWindow({ scrollEnd: true })
		settleOnRelease(page.win)
		page.scrollTo(50, COLLAPSE)
		page.scrollEnd()
		page.fingers(1)
		page.scrollTo(at(0.5))
		page.scrollEnd()
		expect(page.scrolls).toEqual([])
	})

	test('a finger that stopped the glide and lifts without scrolling lets it settle then', () => {
		const page = fakeWindow({ scrollEnd: true })
		settleOnRelease(page.win)
		page.scrollTo(20, at(0.6))
		page.fingers(1)
		page.scrollEnd()
		expect(page.scrolls).toEqual([])
		page.fingers(0)
		expect(page.scrolls).toEqual([{ top: COLLAPSE, behavior: 'smooth' }])
	})

	test('but one that goes on to scroll waits for its own scroll to end', () => {
		const page = fakeWindow({ scrollEnd: true })
		settleOnRelease(page.win)
		page.scrollTo(20, at(0.6))
		page.fingers(1)
		page.scrollEnd()
		page.scrollTo(at(0.5), at(0.4))
		page.fingers(0)
		expect(page.scrolls).toEqual([])
		page.scrollEnd()
		expect(page.scrolls).toEqual([{ top: 0, behavior: 'smooth' }])
	})

	test('opened part-way down, a wobble doesn’t count as a direction', () => {
		const page = fakeWindow({ scrollEnd: true, scrollY: at(0.45) })
		settleOnRelease(page.win)
		page.scrollTo(at(0.45) + TURN - 1)
		page.scrollEnd()
		expect(page.scrolls).toEqual([{ top: 0, behavior: 'smooth' }])
	})

	test('with reduced motion it jumps instead of gliding', () => {
		const page = fakeWindow({ scrollEnd: true, reducedMotion: true })
		settleOnRelease(page.win)
		page.scrollTo(at(0.2))
		page.scrollEnd()
		expect(page.scrolls).toEqual([{ top: 0, behavior: 'auto' }])
	})

	test('without scrollend: after a quiet spell once the finger lifts', async () => {
		const page = fakeWindow({ scrollEnd: false })
		settleOnRelease(page.win)
		page.fingers(1)
		page.scrollTo(20, at(0.6))
		await Bun.sleep(200)
		expect(page.scrolls).toEqual([])
		page.fingers(0)
		await Bun.sleep(200)
		expect(page.scrolls).toEqual([{ top: COLLAPSE, behavior: 'smooth' }])
	})

	test('without scrollend: a fling still going after the finger lifts is waited out', async () => {
		const page = fakeWindow({ scrollEnd: false })
		settleOnRelease(page.win)
		page.fingers(1)
		page.scrollTo(20)
		page.fingers(0)
		// The fling carries on past the quiet spell's length since the lift, one step every 100 ms.
		for (const y of [60, 90, at(0.6)]) {
			await Bun.sleep(100)
			page.scrollTo(y)
		}
		expect(page.scrolls).toEqual([])
		await Bun.sleep(250)
		expect(page.scrolls).toEqual([{ top: COLLAPSE, behavior: 'smooth' }])
	})

	test('stopping takes every listener away', () => {
		const page = fakeWindow({ scrollEnd: true })
		settleOnRelease(page.win)()
		expect([...page.listeners.values()].every((set) => set.size === 0)).toBe(true)
	})
})
