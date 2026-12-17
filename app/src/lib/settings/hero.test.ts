import { describe, expect, test } from 'bun:test'
import { BAR, COLLAPSE, HERO, heroAt } from './hero'

const WIDTH = 384
const TITLE = 84

describe('the shrinking header', () => {
	test('at the top: the big logo centred, the caption shown, no divider', () => {
		const top = heroAt(0, WIDTH, TITLE)
		expect(top.logo).toEqual({ left: (WIDTH - HERO.logo) / 2, top: HERO.logoTop, size: HERO.logo })
		expect(top.title).toEqual({ centre: WIDTH / 2, top: HERO.titleTop, size: HERO.title })
		expect(top.caption.opacity).toBe(1)
		expect(top.divider).toBe(0)
		expect(top.height).toBe(HERO.bottom)
	})

	test('once collapsed: the bar, the title starting just right of the small logo, and it stays so further down', () => {
		for (const scrolled of [COLLAPSE, COLLAPSE + 500]) {
			const bar = heroAt(scrolled, WIDTH, TITLE)
			expect(bar.logo).toEqual({ left: BAR.logoLeft, top: BAR.logoTop, size: BAR.logo })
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

	test('halfway: the logo is further along than the title, the caption gone, the divider not yet', () => {
		const half = heroAt(COLLAPSE / 2, WIDTH, TITLE)
		const logoShare = (HERO.logo - half.logo.size) / (HERO.logo - BAR.logo)
		const titleShare = (HERO.title - half.title.size) / (HERO.title - BAR.title)
		expect(logoShare).toBeCloseTo(0.75)
		expect(titleShare).toBeCloseTo(0.5)
		expect(half.caption.opacity).toBe(0)
		expect(half.divider).toBe(0)
	})
})
