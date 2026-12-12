import { describe, expect, test } from 'bun:test'
import { stackCards, type CardInput } from './cards'

/** A small seeded random source, so property loops are repeatable. */
function seeded(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

const card = (anchor: number, height = 50): CardInput => ({ anchor, height })

describe('stackCards', () => {
	test('cards with room stay at their anchors', () => {
		expect(stackCards([card(0), card(100), card(300)], { gap: 10 })).toEqual([0, 100, 300])
		expect(stackCards([])).toEqual([])
	})

	test('a pile on one anchor spreads above and below it', () => {
		expect(stackCards([card(100), card(100)], { gap: 10 })).toEqual([70, 130])
		expect(stackCards([card(100), card(100), card(100)], { gap: 10 })).toEqual([40, 100, 160])
	})

	test('the order of anchors is kept, ties in the order given', () => {
		const tops = stackCards([card(200), card(100), card(100, 20)], { gap: 0 })
		expect(tops[1]).toBeLessThan(tops[2])
		expect(tops[2]).toBeLessThan(tops[0])
	})

	test('the gutter top is a floor', () => {
		expect(stackCards([card(100), card(100)], { gap: 10, top: 100 })).toEqual([100, 160])
		expect(stackCards([card(-500)], { top: 0 })).toEqual([0])
	})

	test('the focused card stays at its anchor and the others make room', () => {
		expect(stackCards([card(100), card(100)], { gap: 10, focus: 1 })).toEqual([40, 100])
		expect(stackCards([card(100), card(100)], { gap: 10, focus: 0 })).toEqual([100, 160])
		// Not enough room above under the gutter top: the focused card moves down as little as it must.
		expect(stackCards([card(100), card(100)], { gap: 10, top: 80, focus: 1 })).toEqual([80, 140])
	})

	test('property: no overlaps, order kept, floor kept, and each touching run is centred on its anchors', () => {
		const random = seeded(29)
		for (let round = 0; round < 500; round++) {
			const cards = Array.from({ length: 1 + Math.floor(random() * 12) }, () => card(Math.round(random() * 600), 20 + Math.round(random() * 80)))
			const gap = Math.round(random() * 12)
			const tops = stackCards(cards, { gap })
			const order = cards.map((_, i) => i).sort((a, b) => cards[a].anchor - cards[b].anchor || a - b)
			for (let k = 1; k < order.length; k++) {
				const above = order[k - 1]
				expect(tops[order[k]]).toBeGreaterThanOrEqual(tops[above] + cards[above].height + gap - 1e-9)
			}
			// Least squares: in every run of touching cards, moves up and down balance out.
			let runStart = 0
			for (let k = 1; k <= order.length; k++) {
				const touches = k < order.length && Math.abs(tops[order[k]] - (tops[order[k - 1]] + cards[order[k - 1]].height + gap)) < 1e-9
				if (touches) continue
				const run = order.slice(runStart, k)
				const moved = run.reduce((sum, i) => sum + (tops[i] - cards[i].anchor), 0)
				expect(Math.abs(moved)).toBeLessThan(1e-6)
				runStart = k
			}
			// With a floor, nothing goes above it.
			const floored = stackCards(cards, { gap, top: 200 })
			for (const top of floored) expect(top).toBeGreaterThanOrEqual(200 - 1e-9)
		}
	})

	test('property: moves no more than pushing every card down would', () => {
		const random = seeded(37)
		for (let round = 0; round < 300; round++) {
			const cards = Array.from({ length: 2 + Math.floor(random() * 10) }, () => card(Math.round(random() * 300), 30))
			const tops = stackCards(cards, { gap: 5 })
			const order = cards.map((_, i) => i).sort((a, b) => cards[a].anchor - cards[b].anchor || a - b)
			let previous = -Infinity
			let pushed = 0
			for (const i of order) {
				const top = Math.max(cards[i].anchor, previous)
				pushed += (top - cards[i].anchor) ** 2
				previous = top + 35
			}
			const moved = cards.reduce((sum, c, i) => sum + (tops[i] - c.anchor) ** 2, 0)
			expect(moved).toBeLessThanOrEqual(pushed + 1e-6)
		}
	})

	test('a thousand cards stack quickly', () => {
		const cards = Array.from({ length: 1000 }, (_, i) => card((i * 37) % 5000))
		const started = performance.now()
		stackCards(cards)
		expect(performance.now() - started).toBeLessThan(50)
	})
})
