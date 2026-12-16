import { describe, expect, test } from 'bun:test'
import { renderWidth, rowAt, rowOffsets, scrollToReveal, visibleRows } from './virtual-window'

describe('rowOffsets', () => {
	test('sums row heights and ends with the total', () => {
		expect([...rowOffsets(3, (i) => [10, 20, 5][i])]).toEqual([0, 10, 30, 35])
	})

	test('an empty list is one zero', () => {
		expect([...rowOffsets(0, () => 10)]).toEqual([0])
	})

	test('a negative height counts as none', () => {
		expect([...rowOffsets(2, (i) => (i ? -5 : 10))]).toEqual([0, 10, 10])
	})
})

describe('rowAt', () => {
	const offsets = rowOffsets(4, () => 100)

	test('finds the row a height falls in, its top included', () => {
		expect(rowAt(offsets, 0)).toBe(0)
		expect(rowAt(offsets, 99.9)).toBe(0)
		expect(rowAt(offsets, 100)).toBe(1)
		expect(rowAt(offsets, 350)).toBe(3)
	})

	test('clamps outside the list', () => {
		expect(rowAt(offsets, -20)).toBe(0)
		expect(rowAt(offsets, 10_000)).toBe(3)
	})

	test('an empty list answers 0', () => {
		expect(rowAt(rowOffsets(0, () => 1), 50)).toBe(0)
	})
})

describe('visibleRows', () => {
	const offsets = rowOffsets(1000, () => 100)

	test('the rows on screen plus overscan', () => {
		expect(visibleRows(offsets, 1000, 300, 2)).toEqual({ from: 8, to: 15 })
	})

	test('a row whose top is exactly the bottom edge is not on screen', () => {
		expect(visibleRows(offsets, 0, 300, 0)).toEqual({ from: 0, to: 3 })
	})

	test('clamps at both ends', () => {
		expect(visibleRows(offsets, 0, 250, 3)).toEqual({ from: 0, to: 6 })
		expect(visibleRows(offsets, 99_800, 300, 3)).toEqual({ from: 995, to: 1000 })
	})

	test('a thousand pages draw a handful of rows', () => {
		const { from, to } = visibleRows(offsets, 50_000, 800)
		expect(to - from).toBeLessThanOrEqual(15)
	})

	test('mixed heights', () => {
		const mixed = rowOffsets(5, (i) => (i % 2 ? 50 : 150))
		// Tops: 0, 150, 200, 350, 400, end 550.
		expect(visibleRows(mixed, 160, 100, 0)).toEqual({ from: 1, to: 3 })
	})

	test('an empty list draws nothing', () => {
		expect(visibleRows(rowOffsets(0, () => 1), 0, 500)).toEqual({ from: 0, to: 0 })
	})
})

describe('scrollToReveal', () => {
	const offsets = rowOffsets(10, () => 100)

	test('null when the row is already in view', () => {
		expect(scrollToReveal(offsets, 2, 150, 300)).toBeNull()
	})

	test('scrolls up to a row above, with margin', () => {
		expect(scrollToReveal(offsets, 1, 250, 300, 8)).toBe(92)
	})

	test('scrolls down just enough for a row below', () => {
		expect(scrollToReveal(offsets, 5, 0, 300, 8)).toBe(308)
	})

	test('a row taller than the viewport shows its top', () => {
		const tall = rowOffsets(3, () => 500)
		expect(scrollToReveal(tall, 2, 0, 300)).toBe(1000)
	})

	test('never scrolls above 0, and ignores rows that do not exist', () => {
		expect(scrollToReveal(offsets, 0, 50, 300, 8)).toBe(0)
		expect(scrollToReveal(offsets, 10, 0, 300)).toBeNull()
		expect(scrollToReveal(offsets, -1, 0, 300)).toBeNull()
	})
})

describe('renderWidth', () => {
	test('rounds up to a step, at least one step', () => {
		expect(renderWidth(100)).toBe(144)
		expect(renderWidth(144)).toBe(144)
		expect(renderWidth(145)).toBe(192)
		expect(renderWidth(0)).toBe(48)
		expect(renderWidth(30, 20)).toBe(40)
	})
})
