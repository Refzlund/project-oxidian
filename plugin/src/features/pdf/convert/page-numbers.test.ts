import { describe, expect, test } from 'bun:test'
import type { PageGeometry, UserRect } from '../core/types'
import { type Anchor, anchors, displaySize, displayToUser, formatNumber, labelTemplates, pageLabels, placeLabel } from './page-numbers'

type Geometry = Pick<PageGeometry, 'cropBox' | 'rotate'>

/**
 * An independent oracle for the display transform: the unrotated view of user point (u, v) is
 * (u − left, top − v); each clockwise quarter turn of a w × h view sends (x, y) to (h − y, x).
 */
function userToDisplay(geometry: Geometry, p: { x: number; y: number }) {
	const [left, bottom, right, top] = geometry.cropBox
	let w = right - left
	let h = top - bottom
	let x = p.x - left
	let y = top - p.y
	for (let turn = 0; turn < geometry.rotate / 90; turn++) {
		;[x, y] = [h - y, x]
		;[w, h] = [h, w]
	}
	return { x, y }
}

const rotations = [0, 90, 180, 270] as const
// An offset, non-square crop box catches a mixed-up width/height or a forgotten origin.
const crop: UserRect = [30, 40, 642, 832]

describe('formatNumber', () => {
	test('decimal, roman and letters', () => {
		expect(formatNumber(1, 'decimal')).toBe('1')
		expect(formatNumber(4, 'roman')).toBe('iv')
		expect(formatNumber(1994, 'Roman')).toBe('MCMXCIV')
		expect(formatNumber(3999, 'Roman')).toBe('MMMCMXCIX')
		expect(formatNumber(1, 'letters')).toBe('a')
		expect(formatNumber(26, 'Letters')).toBe('Z')
		// The PDF page-label convention: after z comes aa, bb …, not "ba".
		expect(formatNumber(27, 'letters')).toBe('aa')
		expect(formatNumber(28, 'letters')).toBe('bb')
		expect(formatNumber(53, 'letters')).toBe('aaa')
	})

	test('numbers a style cannot write fall back to decimal instead of vanishing', () => {
		expect(formatNumber(0, 'roman')).toBe('0')
		expect(formatNumber(4000, 'Roman')).toBe('4000')
		expect(formatNumber(-2, 'letters')).toBe('-2')
	})
})

describe('pageLabels', () => {
	test('"Page n of total" across the whole file', () => {
		const labels = pageLabels({ pageCount: 3, template: labelTemplates.pageOf })
		expect(labels).toEqual(['Page 1 of 3', 'Page 2 of 3', 'Page 3 of 3'])
	})

	test('a cover left unnumbered: total is the last number written, not the page count', () => {
		const labels = pageLabels({ pageCount: 26, firstPage: 3, template: labelTemplates.pageOf })
		expect(labels[0]).toBeNull()
		expect(labels[1]).toBeNull()
		expect(labels[2]).toBe('Page 1 of 24')
		expect(labels[25]).toBe('Page 24 of 24')
	})

	test('a first number other than 1, in roman', () => {
		expect(pageLabels({ pageCount: 3, firstNumber: 4, style: 'roman' })).toEqual(['iv', 'v', 'vi'])
	})

	test('only {n} and {total} are replaced; other braces and dollar signs are left as written', () => {
		const labels = pageLabels({ pageCount: 2, template: '{page} $& {n}/{total} {n}' })
		expect(labels).toEqual(['{page} $& 1/2 1', '{page} $& 2/2 2'])
	})

	test('a first page past the end labels nothing; an empty file has no labels', () => {
		expect(pageLabels({ pageCount: 2, firstPage: 5 })).toEqual([null, null])
		expect(pageLabels({ pageCount: 0 })).toEqual([])
	})
})

describe('displayToUser', () => {
	for (const rotate of rotations) {
		test(`inverts the display transform at rotation ${rotate}`, () => {
			const geometry: Geometry = { cropBox: crop, rotate }
			for (const p of [
				{ x: 0, y: 0 },
				{ x: 17, y: 230 },
				{ x: 400, y: 9 }
			]) {
				const back = userToDisplay(geometry, displayToUser(geometry, p))
				expect(back.x).toBeCloseTo(p.x)
				expect(back.y).toBeCloseTo(p.y)
			}
		})
	}

	test('turned pages swap their displayed width and height', () => {
		expect(displaySize({ cropBox: crop, rotate: 0 })).toEqual({ width: 612, height: 792 })
		expect(displaySize({ cropBox: crop, rotate: 90 })).toEqual({ width: 792, height: 612 })
	})
})

describe('placeLabel', () => {
	const textWidth = 40
	const ascent = 8
	const descent = 2
	const margin = 24

	for (const rotate of rotations) {
		for (const anchor of anchors) {
			test(`${anchor} at rotation ${rotate}: inside the margin and reading upright`, () => {
				const geometry: Geometry = { cropBox: crop, rotate }
				const place = placeLabel({ geometry, anchor: anchor as Anchor, margin, textWidth, ascent, descent })
				const page = displaySize(geometry)
				const origin = userToDisplay(geometry, place)

				// One unit along the text's direction, as drawn with a counter-clockwise turn of `rotate`.
				const radians = (place.rotate * Math.PI) / 180
				const ahead = userToDisplay(geometry, { x: place.x + Math.cos(radians), y: place.y + Math.sin(radians) })
				expect(ahead.x - origin.x).toBeCloseTo(1)
				expect(ahead.y - origin.y).toBeCloseTo(0)

				// The glyph box, in display space, touches the margin on the anchored sides.
				const box = { left: origin.x, right: origin.x + textWidth, top: origin.y - ascent, bottom: origin.y + descent }
				if (anchor.startsWith('top')) expect(box.top).toBeCloseTo(margin)
				else expect(page.height - box.bottom).toBeCloseTo(margin)
				if (anchor.endsWith('left')) expect(box.left).toBeCloseTo(margin)
				else if (anchor.endsWith('right')) expect(page.width - box.right).toBeCloseTo(margin)
				else expect(box.left).toBeCloseTo(page.width - box.right)
			})
		}
	}

	test('bottom-right on an unrotated letter page, by hand', () => {
		const place = placeLabel({ geometry: { cropBox: [0, 0, 612, 792], rotate: 0 }, anchor: 'bottom-right', margin: 36, textWidth: 20, ascent: 7, descent: 2 })
		expect(place).toEqual({ x: 556, y: 38, rotate: 0 })
	})
})
