import { describe, expect, test } from 'bun:test'
import { charWidth, formatNumber, stepDigits, textWidth, thinLabels, tickCount, truncateText, valueDomain, valueScale, wrapText } from './scales'

describe('text measuring', () => {
	test('width grows with characters and size', () => {
		expect(textWidth('abcd', 10)).toBeCloseTo(4 * 10 * charWidth)
		expect(textWidth('', 12)).toBe(0)
		// Counts characters, not UTF-16 units.
		expect(textWidth('😀', 10)).toBeCloseTo(10 * charWidth)
	})

	test('truncation keeps text that fits, and shortens the rest with an ellipsis', () => {
		expect(truncateText('Sales', 100, 10)).toBe('Sales')
		const short = truncateText('A very long series name', 60, 10)
		expect(short.endsWith('…')).toBe(true)
		expect(textWidth(short, 10)).toBeLessThanOrEqual(60)
		expect(truncateText('Wide', 1, 10)).toBe('W…')
	})

	test('wrapping breaks at spaces within the width', () => {
		const lines = wrapText('The labels column is outside the data', 100, 10)
		expect(lines.length).toBeGreaterThan(1)
		for (const line of lines) expect(textWidth(line, 10)).toBeLessThanOrEqual(100)
		expect(lines.join(' ')).toBe('The labels column is outside the data')
	})
})

describe('formatNumber', () => {
	test('groups thousands and drops trailing zeros', () => {
		expect(formatNumber(1234567, 2, 'en-US')).toBe('1,234,567')
		expect(formatNumber(1234.5, 2, 'en-US')).toBe('1,234.5')
		expect(formatNumber(0.125, 2, 'en-US')).toBe('0.13')
		expect(formatNumber(-0, 2, 'en-US')).toBe('0')
	})

	test('follows the locale', () => {
		expect(formatNumber(1234.5, 2, 'da-DK')).toBe('1.234,5')
	})
})

describe('ticks', () => {
	test('stepDigits is the decimals a tick step needs', () => {
		expect(stepDigits(1)).toBe(0)
		expect(stepDigits(1000)).toBe(0)
		expect(stepDigits(0.5)).toBe(1)
		expect(stepDigits(0.1)).toBe(1)
		expect(stepDigits(0.25)).toBe(2)
		expect(stepDigits(0)).toBe(0)
	})

	test('valueDomain includes zero for bars, and is never empty', () => {
		expect(valueDomain([3, 5], true)).toEqual([0, 5])
		expect(valueDomain([3, 5], false)).toEqual([3, 5])
		expect(valueDomain([-2, -5], true)).toEqual([-5, 0])
		expect(valueDomain([4, 4], false)).toEqual([0, 4])
		expect(valueDomain([-4], false)).toEqual([-4, 0])
		expect(valueDomain([0], false)).toEqual([-1, 1])
		expect(valueDomain([], true)).toEqual([0, 1])
	})

	test('valueScale rounds outward to nice ticks', () => {
		const { scale, ticks, digits } = valueScale([0, 97], [200, 0], 5)
		expect(scale.domain()).toEqual([0, 100])
		expect(ticks).toEqual([0, 20, 40, 60, 80, 100])
		expect(digits).toBe(0)
		expect(scale(100)).toBe(0)
		expect(valueScale([0, 1.3], [100, 0], 5).digits).toBe(1)
	})

	test('tickCount fits ticks to the length, at least two', () => {
		expect(tickCount(200, 40)).toBe(5)
		expect(tickCount(10, 40)).toBe(2)
	})
})

describe('thinLabels', () => {
	test('keeps every label when they fit', () => {
		expect(thinLabels([0, 50, 100], [20, 20, 20], 4)).toEqual([0, 1, 2])
	})

	test('keeps every k-th label so none overlap', () => {
		expect(thinLabels([0, 10, 20, 30], [15, 15, 15, 15], 4)).toEqual([0, 2])
		const centres = Array.from({ length: 30 }, (_, i) => i * 10)
		const kept = thinLabels(centres, centres.map(() => 36), 6)
		for (let k = 1; k < kept.length; k++) expect(centres[kept[k]] - centres[kept[k - 1]]).toBeGreaterThanOrEqual(36 + 6)
		expect(kept[1] - kept[0]).toBe(5)
	})

	test('one label when even that is crowded, none when there are none', () => {
		expect(thinLabels([0, 1], [50, 50], 4)).toEqual([0])
		expect(thinLabels([], [], 4)).toEqual([])
	})
})
