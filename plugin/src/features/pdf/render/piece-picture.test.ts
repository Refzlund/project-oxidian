import { describe, expect, test } from 'bun:test'
import { boxStart, pieceBlend, pixelStart } from './piece-picture'

describe('where a moved part begins within a pixel of its page', () => {
	test('the fraction past the last whole pixel, across and down; none when it’s a hair off', () => {
		expect(pixelStart({ x: 10.25, y: 7.75 }, 0)).toEqual({ x: 0.25, y: 0.75 })
		expect(pixelStart({ x: -0.25, y: 3.999 }, 0)).toEqual({ x: 0.75, y: 0 })
		expect(pixelStart({ x: 5.001, y: 3 }, 0)).toEqual({ x: 0, y: 0 })
	})

	test('for a box on a page, from the page’s corner at the size shown', () => {
		expect(boxStart({ x: 110.5, y: 220.25, w: 40, h: 20 }, { x: 100, y: 200 }, 1.5)).toEqual({ x: 0.75, y: 0.375 })
		// (One made where it is: its place on the page's pixels, whatever the zoom.)
		const start = boxStart({ x: 72.3, y: 90.1, w: 40, h: 20 }, { x: 0, y: 0 }, 4 / 3)
		expect(start.x).toBeCloseTo((72.3 * 4) / 3 - 96, 9)
		expect(start.y).toBeCloseTo((90.1 * 4) / 3 - 120, 9)
	})

	test('turned a quarter, its rows are the page’s columns', () => {
		// A 40 × 20 box about (120, 130), turned clockwise: its own top left is at the shown box's top right (130, 110).
		const start = boxStart({ x: 100.25, y: 120.5, w: 40, h: 20, angle: 90 }, { x: 0, y: 0 }, 1)
		expect(start.x).toBeCloseTo(0.5, 9)
		// (Down the part is to the left on the page: from 130.25 leftwards, the first pixel is 0.75 past.)
		expect(start.y).toBeCloseTo(0.75, 9)
		expect(start.turned).toBe(true)
	})
})

test('light paper lets the page through, the other way round on a dark one; other paper, or none under it, is whole', () => {
	expect(pieceBlend({ paper: '#ffffff' }, 'light')).toBe('darken')
	expect(pieceBlend({ paper: '#f4ecd8' }, 'dark')).toBe('lighten')
	expect(pieceBlend({ paper: '#1b4f8a' }, 'light')).toBe('normal')
	expect(pieceBlend({ paper: '#ffffff' }, null)).toBe('normal')
})
