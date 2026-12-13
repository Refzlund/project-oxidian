import { describe, expect, test } from 'bun:test'
import { draggedSize, referenceOptions } from './resize'
import { withStyleOption } from './parse'

describe('referenceOptions', () => {
	test('reads size and shape, ignores anything else', () => {
		expect(referenceOptions([])).toEqual({})
		expect(referenceOptions(['100'])).toEqual({ size: { width: 100, height: 100 } })
		expect(referenceOptions(['circle', '80x40'])).toEqual({ style: 'circle', size: { width: 80, height: 40 } })
		expect(referenceOptions(['Square'])).toEqual({ style: 'square' })
		expect(referenceOptions(['banana'])).toEqual({})
	})
})

describe('draggedSize', () => {
	test('keeps proportions and stays within limits', () => {
		expect(draggedSize({ width: 20, height: 20 }, 30)).toEqual({ width: 50, height: 50 })
		expect(draggedSize({ width: 100, height: 50 }, -20)).toEqual({ width: 80, height: 40 })
		expect(draggedSize({ width: 20, height: 20 }, -100).width).toBe(12)
		expect(draggedSize({ width: 20, height: 20 }, 99999).width).toBe(2000)
		expect(draggedSize({ width: 20, height: 200 }, 1000)).toEqual({ width: 200, height: 2000 })
		// Never wider than the note.
		expect(draggedSize({ width: 600, height: 300 }, 400, 700)).toEqual({ width: 700, height: 350 })
	})
})

describe('withStyleOption', () => {
	test('replaces the shape, keeps the other options, and keeps a table’s escaped separator', () => {
		expect(withStyleOption('Picture|200|Square', 'circle')).toBe('Picture|200|circle')
		expect(withStyleOption('Picture', 'rounded')).toBe('Picture|rounded')
		expect(withStyleOption('Picture|circle|200', undefined)).toBe('Picture|200')
		expect(withStyleOption('Picture\\|200\\|none', 'circle')).toBe('Picture\\|200\\|circle')
	})
})
