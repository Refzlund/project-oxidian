import { describe, expect, test } from 'bun:test'
import { BAR, bullBox, COLLAPSE, HERO, heroAt, heroTransform, STAGES } from './hero'

const WIDTH = 411
/** "Settings" at its full 28 px (about 84 px at the bar's 20 px, as measured on the phone). */
const TITLE = (84 * HERO.title) / BAR.title

/** @description The title's line box at one point of the scroll: 1.3 × its size tall, scaled from its top-left corner. */
function titleBox(at: ReturnType<typeof heroAt>) {
	const { x, y, scale } = at.title
	return { top: y, bottom: y + HERO.title * 1.3 * scale, left: x, right: x + TITLE * scale }
}

/** @description The bull's middle point, px. */
function bullMiddle(at: ReturnType<typeof heroAt>) {
	const bull = bullBox(at.logo)
	return { x: (bull.left + bull.right) / 2, y: (bull.top + bull.bottom) / 2, height: bull.bottom - bull.top }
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

	test('the bull moves at a steady pace in a straight line, reaching the bar when its stage ends and staying', () => {
		const done = STAGES.bull.to * COLLAPSE
		const start = bullMiddle(heroAt(0, WIDTH, TITLE))
		const end = bullMiddle(heroAt(done, WIDTH, TITLE))
		for (const share of [0.1, 0.25, 0.5, 0.8]) {
			const middle = bullMiddle(heroAt(done * share, WIDTH, TITLE))
			// Each step of the scroll moves it the same distance, along the line from start to end, and shrinks it evenly.
			expect(middle.x).toBeCloseTo(start.x + (end.x - start.x) * share, 6)
			expect(middle.y).toBeCloseTo(start.y + (end.y - start.y) * share, 6)
			expect(middle.height).toBeCloseTo(start.height + (end.height - start.height) * share, 6)
		}
		expect(end).toEqual(bullMiddle(heroAt(COLLAPSE, WIDTH, TITLE)))
		expect(bullMiddle(heroAt(done - 1, WIDTH, TITLE))).not.toEqual(end)
	})

	test('the title and the caption under it rise at a steady pace over the whole collapse', () => {
		const start = titleBox(heroAt(0, WIDTH, TITLE))
		const end = titleBox(heroAt(COLLAPSE, WIDTH, TITLE))
		for (const share of [0.1, 0.5, 0.9]) {
			const at = heroAt(COLLAPSE * share, WIDTH, TITLE)
			const title = titleBox(at)
			expect(title.left).toBeCloseTo(start.left + (end.left - start.left) * share, 6)
			expect(title.top).toBeCloseTo(start.top + (end.top - start.top) * share, 6)
			expect(at.title.scale).toBeCloseTo(1 + (BAR.title / HERO.title - 1) * share, 6)
			expect(at.caption.y).toBeCloseTo(HERO.captionTop + (BAR.titleTop - HERO.captionTop) * share, 6)
		}
	})

	test('the rising title never comes closer to the shrinking bull than they are at rest, at any width', () => {
		for (const width of [320, 360, 411, 480, 720]) {
			const atRest = HERO.titleTop - HERO.bull - HERO.bullTop
			for (let scrolled = 0; scrolled <= COLLAPSE; scrolled += 0.5) {
				const at = heroAt(scrolled, width, TITLE)
				const bull = bullBox(at.logo)
				const title = titleBox(at)
				// The gap along whichever axis separates them (negative on both means they overlap).
				const gap = Math.max(title.top - bull.bottom, title.left - bull.right, bull.top - title.bottom, bull.left - title.right)
				expect({ width, scrolled, clear: gap >= atRest - 0.5 }).toEqual({ width, scrolled, clear: true })
			}
		}
	})

	test('the caption has faded by halfway; the divider comes in over the last quarter', () => {
		expect(heroAt(COLLAPSE / 4, WIDTH, TITLE).caption.opacity).toBeCloseTo(0.5)
		expect(heroAt(COLLAPSE / 2, WIDTH, TITLE).caption.opacity).toBe(0)
		expect(heroAt(COLLAPSE * 0.75, WIDTH, TITLE).divider).toBe(0)
		expect(heroAt(COLLAPSE * 0.875, WIDTH, TITLE).divider).toBeCloseTo(0.5)
	})

	test('a place as a transform from the top-left corner', () => {
		expect(heroTransform({ x: 10, y: -2.5, scale: 0.5 })).toBe('translate(10px, -2.5px) scale(0.5)')
	})
})
