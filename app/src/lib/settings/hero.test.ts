import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { BAR, bend, bendEasing, bullBox, COLLAPSE, CURVES, HERO, heroAt, heroTransform, titleTransforms } from './hero'

const WIDTH = 411
/** "Settings" at its full 28 px (about 84 px at the bar's 20 px, as measured on the phone). */
const TITLE = (84 * HERO.title) / BAR.title

/** @description The title's line box at one point of the scroll: 1.3 × its size tall, scaled from its top-left corner. */
function titleBox(at: ReturnType<typeof heroAt>, titleWidth = TITLE) {
	const { x, y, scale } = at.title
	return { top: y, bottom: y + HERO.title * 1.3 * scale, left: x, right: x + titleWidth * scale }
}

/** @description How far along its trip the bull is, 0..1, read back from its height. */
function bullShare(at: ReturnType<typeof heroAt>) {
	const bull = bullBox(at.logo)
	return (HERO.bull - (bull.bottom - bull.top)) / (HERO.bull - BAR.bull)
}

/** @description The bull's middle point, px. */
function bullMiddle(at: ReturnType<typeof heroAt>) {
	const bull = bullBox(at.logo)
	return { x: (bull.left + bull.right) / 2, y: (bull.top + bull.bottom) / 2 }
}

describe('the shrinking header', () => {
	test('at the top: the big bull centred, reaching down to just above the centred title; caption shown, no divider', () => {
		const top = heroAt(0, WIDTH, TITLE)
		const bull = bullBox(top.logo)
		expect(bull.top).toBeCloseTo(HERO.bullTop)
		expect(bull.bottom - bull.top).toBeCloseTo(HERO.bull)
		expect((bull.left + bull.right) / 2).toBeCloseTo(WIDTH / 2, 6)
		expect(bull.bottom).toBeLessThan(HERO.titleTop)
		const title = titleBox(top)
		expect((title.left + title.right) / 2).toBeCloseTo(WIDTH / 2, 6)
		expect(top.title).toMatchObject({ y: HERO.titleTop, scale: 1 })
		expect(top.caption).toEqual({ y: HERO.captionTop, opacity: 1 })
		expect(top.divider).toBe(0)
		expect(top.height).toBe(HERO.bottom)
	})

	test('once collapsed: the bull fills the bar left of the title, and it stays so further down', () => {
		for (const scrolled of [COLLAPSE, COLLAPSE + 500]) {
			const bar = heroAt(scrolled, WIDTH, TITLE)
			const bull = bullBox(bar.logo)
			expect(bull.top).toBeCloseTo(BAR.bullTop)
			expect(bull.bottom - bull.top).toBeCloseTo(BAR.bull)
			expect((bull.left + bull.right) / 2).toBeCloseTo(BAR.bullCentre, 6)
			expect(bull.bottom).toBeLessThanOrEqual(BAR.bottom)
			expect(bull.right).toBeLessThan(BAR.titleLeft)
			expect(bar.title).toEqual({ x: BAR.titleLeft, y: BAR.titleTop, scale: BAR.title / HERO.title })
			expect(bar.caption.opacity).toBe(0)
			expect(bar.divider).toBe(1)
			expect(bar.height).toBe(BAR.bottom)
		}
	})

	test('the header’s bottom moves with the content until the bar, so nothing jumps', () => {
		for (const scrolled of [0, 49, 98, 150, COLLAPSE]) expect(heroAt(scrolled, WIDTH, TITLE).height).toBe(HERO.bottom - scrolled)
	})

	test('the bull leads in a straight line, and keeps moving until it lands with the title', () => {
		const start = bullMiddle(heroAt(0, WIDTH, TITLE))
		const end = bullMiddle(heroAt(COLLAPSE, WIDTH, TITLE))
		let before = 0
		for (let scrolled = 1; scrolled < COLLAPSE; scrolled += 1) {
			const at = heroAt(scrolled, WIDTH, TITLE)
			const share = bullShare(at)
			// Ahead of the title (which goes evenly up the page), and still on its way at every step before the end.
			expect({ scrolled, ahead: share >= scrolled / COLLAPSE, moving: share > before && share < 1 }).toEqual({ scrolled, ahead: true, moving: true })
			before = share
			// On the straight line between its two places.
			const middle = bullMiddle(at)
			expect(middle.x).toBeCloseTo(start.x + (end.x - start.x) * share, 6)
			expect(middle.y).toBeCloseTo(start.y + (end.y - start.y) * share, 6)
		}
		expect(bullShare(heroAt(COLLAPSE, WIDTH, TITLE))).toBeCloseTo(1, 9)
		// Visibly on its way late in the collapse, not a near-still tail (the owner's complaint about 0.1.15).
		const left = (share: number) => {
			const middle = bullMiddle(heroAt(COLLAPSE * share, WIDTH, TITLE))
			return Math.hypot(end.x - middle.x, end.y - middle.y)
		}
		expect(left(0.7)).toBeGreaterThan(10)
		expect(left(0.9)).toBeGreaterThan(1.5)
	})

	test('the title rises at a steady pace with the content, and slides left a little later', () => {
		const start = titleBox(heroAt(0, WIDTH, TITLE))
		const end = titleBox(heroAt(COLLAPSE, WIDTH, TITLE))
		for (const share of [0.1, 0.5, 0.9]) {
			const at = heroAt(COLLAPSE * share, WIDTH, TITLE)
			const title = titleBox(at)
			expect(title.top).toBeCloseTo(start.top + (end.top - start.top) * share, 6)
			expect(at.title.scale).toBeCloseTo(1 + (BAR.title / HERO.title - 1) * share, 6)
			expect(at.caption.y).toBeCloseTo(HERO.captionTop + (BAR.titleTop - HERO.captionTop) * share, 6)
			// Behind the even pace sideways, but moving from the start.
			const slid = (start.left - title.left) / (start.left - end.left)
			expect(slid).toBeGreaterThan(0)
			expect(slid).toBeLessThan(share)
			expect(slid).toBeCloseTo(bend(share, CURVES.titleSlide), 9)
		}
	})

	test('the rising title never comes closer to the shrinking bull than they are at rest, on any phone', () => {
		const atRest = HERO.titleTop - HERO.bull - HERO.bullTop
		/** @description The closest the two come over the collapse, px (negative: they overlap). */
		const closest = (width: number, titleWidth: number) => {
			let gap = Infinity
			for (let scrolled = 0; scrolled <= COLLAPSE; scrolled += 0.5) {
				const at = heroAt(scrolled, width, titleWidth)
				const bull = bullBox(at.logo)
				const title = titleBox(at, titleWidth)
				// The gap along whichever axis separates them.
				gap = Math.min(gap, Math.max(title.top - bull.bottom, title.left - bull.right, bull.top - title.bottom, bull.left - title.right))
			}
			return gap
		}
		for (const width of [360, 384, 411, 480, 720]) {
			for (const titleWidth of [100, TITLE, 125]) expect({ width, titleWidth, clear: closest(width, titleWidth) >= atRest - 0.5 }).toEqual({ width, titleWidth, clear: true })
		}
		// The narrowest phones, with a wide title, keep most of it.
		expect(closest(320, 130)).toBeGreaterThan(7)
	})

	test('the caption has faded by halfway; the divider comes in over the last quarter', () => {
		expect(heroAt(COLLAPSE / 4, WIDTH, TITLE).caption.opacity).toBeCloseTo(0.5)
		expect(heroAt(COLLAPSE / 2, WIDTH, TITLE).caption.opacity).toBe(0)
		expect(heroAt(COLLAPSE * 0.75, WIDTH, TITLE).divider).toBe(0)
		expect(heroAt(COLLAPSE * 0.875, WIDTH, TITLE).divider).toBeCloseTo(0.5)
	})

	test('a place as transforms from the top-left corner', () => {
		expect(heroTransform({ x: 10, y: -2.5, scale: 0.5 })).toBe('translate(10px, -2.5px) scale(0.5)')
		expect(titleTransforms({ x: 10, y: -2.5, scale: 0.5 })).toEqual({ slide: 'translateX(10px)', rise: 'translateY(-2.5px) scale(0.5)' })
	})
})

describe('the curves as CSS easings', () => {
	/** @description A CSS cubic-bezier easing at time t (its x is solved for t by bisection), as the browser plays it. */
	function playEasing(easing: string, t: number): number {
		const [x1, y1, x2, y2] = (easing.match(/-?[\d.]+(e-?\d+)?/g) ?? []).map(Number)
		const at = (a: number, b: number, s: number) => 3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s ** 2 * b + s ** 3
		let low = 0
		let high = 1
		for (let i = 0; i < 60; i++) {
			const mid = (low + high) / 2
			if (at(x1, x2, mid) < t) low = mid
			else high = mid
		}
		return at(y1, y2, (low + high) / 2)
	}

	test('each easing plays exactly its curve', () => {
		for (const amount of Object.values(CURVES)) {
			for (const p of [0.1, 0.25, 0.5, 0.75, 0.9]) expect(playEasing(bendEasing(amount), p)).toBeCloseTo(bend(p, amount), 9)
		}
	})

	test('the page gives each animated piece its own curve and the whole collapse', async () => {
		const page = await Bun.file(join(import.meta.dir, '../../routes/settings/+page.svelte')).text()
		expect(page).toContain('style:--bull-easing={bendEasing(CURVES.bull)}')
		expect(page).toContain('style:--title-slide-easing={bendEasing(CURVES.titleSlide)}')
		/** @description The declarations of one rule inside the scroll-linked block. */
		const rule = (selector: string) => {
			const linked = page.slice(page.indexOf('@supports (animation-timeline: scroll())'))
			return linked.match(new RegExp(`\\n\\s*${selector.replace('.', '\\.')} \\{([^}]*)\\}`))?.[1] ?? ''
		}
		expect(rule('.logo')).toContain('animation-timing-function: var(--bull-easing)')
		expect(rule('.title-slide')).toContain('animation-timing-function: var(--title-slide-easing)')
		for (const selector of ['.logo', '.title-slide', '.title']) expect({ selector, range: rule(selector).includes('animation-range: 0px var(--collapse)') }).toEqual({ selector, range: true })
		expect(rule('.title')).toContain('animation: title-rise linear both')
	})
})
