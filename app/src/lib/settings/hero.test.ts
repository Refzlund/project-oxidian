import { describe, expect, test } from 'bun:test'
import { BAR, bullBox, COLLAPSE, HERO, heroAt } from './hero'

const WIDTH = 411
/** "Settings" at the bar's 20 px, measured on the phone (about 84 px). */
const TITLE = 84

describe('the shrinking header', () => {
	test('at the top: the big bull centred, reaching down to just above the title; caption shown, no divider', () => {
		const top = heroAt(0, WIDTH, TITLE)
		const bull = bullBox(top.logo)
		expect(bull.top).toBeCloseTo(HERO.bullTop)
		expect(bull.bottom - bull.top).toBeCloseTo(HERO.bull)
		expect((bull.left + bull.right) / 2).toBeCloseTo(WIDTH / 2, 0)
		expect(bull.bottom).toBeLessThan(HERO.titleTop)
		expect(top.title).toEqual({ centre: WIDTH / 2, top: HERO.titleTop, size: HERO.title })
		expect(top.caption.opacity).toBe(1)
		expect(top.divider).toBe(0)
		expect(top.height).toBe(HERO.bottom)
	})

	test('once collapsed: the bull fills the bar left of the title, and it stays so further down', () => {
		for (const scrolled of [COLLAPSE, COLLAPSE + 500]) {
			const bar = heroAt(scrolled, WIDTH, TITLE)
			const bull = bullBox(bar.logo)
			expect(bull.top).toBeCloseTo(BAR.bullTop)
			expect(bull.bottom - bull.top).toBeCloseTo(BAR.bull)
			expect((bull.left + bull.right) / 2).toBeCloseTo(BAR.bullCentre, 0)
			expect(bull.bottom).toBeLessThanOrEqual(BAR.bottom)
			expect(bull.right).toBeLessThan(BAR.titleLeft)
			expect(bar.title.centre - TITLE / 2).toBe(BAR.titleLeft)
			expect(bar.title.size).toBe(BAR.title)
			expect(bar.caption.opacity).toBe(0)
			expect(bar.divider).toBe(1)
			expect(bar.height).toBe(BAR.bottom)
		}
	})

	test('the header’s bottom moves with the content until the bar, so nothing jumps', () => {
		for (const scrolled of [0, 49, 98, 150, COLLAPSE]) expect(heroAt(scrolled, WIDTH, TITLE).height).toBe(HERO.bottom - scrolled)
	})

	test('the rising title never touches the shrinking bull, at any point of the scroll', () => {
		for (let scrolled = 0; scrolled <= COLLAPSE; scrolled += 2) {
			const at = heroAt(scrolled, WIDTH, TITLE)
			const bull = bullBox(at.logo)
			// The title's line box: its line height is 1.3 × its size, and its width grows with its size.
			const titleWidth = (TITLE * at.title.size) / BAR.title
			const title = { top: at.title.top, bottom: at.title.top + at.title.size * 1.3, left: at.title.centre - titleWidth / 2, right: at.title.centre + titleWidth / 2 }
			const overlaps = bull.bottom > title.top && bull.top < title.bottom && bull.right > title.left && bull.left < title.right
			expect({ scrolled, overlaps }).toEqual({ scrolled, overlaps: false })
		}
	})

	test('halfway: the bull is further along than the title, the caption gone, the divider not yet', () => {
		const half = heroAt(COLLAPSE / 2, WIDTH, TITLE)
		const bull = bullBox(half.logo)
		const bullShare = (HERO.bull - (bull.bottom - bull.top)) / (HERO.bull - BAR.bull)
		const titleShare = (HERO.title - half.title.size) / (HERO.title - BAR.title)
		expect(bullShare).toBeCloseTo(0.75)
		expect(titleShare).toBeCloseTo(0.5)
		expect(half.caption.opacity).toBe(0)
		expect(half.divider).toBe(0)
	})
})
