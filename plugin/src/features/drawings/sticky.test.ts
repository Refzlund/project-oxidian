import { describe, expect, test } from 'bun:test'
import { colorNames } from '../../shared/colors'
import type { BoxElement } from './model'
import { newSticky, stickyDefaults, stickyFit, type MeasureLabel } from './sticky'

/** A 200 × 200 sticky note at (0, 0) with some text, or as `over` says. */
const note = (over: Partial<BoxElement> = {}): BoxElement => ({ ...newSticky('s', 100, 100), text: 'Buy milk', ...over })

/** A fake measure: `perPixel` units of height for each pixel of font size, every width it was asked at kept. */
function fakeMeasure(perPixel: number): MeasureLabel & { widths: number[] } {
	const widths: number[] = []
	const measure = (fontSize: number, width: number) => {
		widths.push(width)
		return fontSize * perPixel
	}
	return Object.assign(measure, { widths })
}

describe('a new sticky note', () => {
	test('a yellow, outline-less 200 × 200 rectangle centred where it was placed', () => {
		expect(newSticky('s', 300, 150)).toEqual({
			id: 's',
			type: 'rectangle',
			sticky: true,
			x: 200,
			y: 50,
			w: 200,
			h: 200,
			fill: 'yellow',
			strokeWidth: 0,
			fontSize: 20,
			align: 'center',
			valign: 'middle'
		})
		// (A colour the canvas knows by name.)
		expect(colorNames).toContain(stickyDefaults.fill)
	})
})

describe('fitting its text', () => {
	test('room enough: the largest size, the note as it is', () => {
		expect(stickyFit(note(), fakeMeasure(5))).toEqual({ fontSize: 20, h: 200 })
	})

	test('the text shrinks a pixel at a time until it fits inside the padding', () => {
		// 200 high less 4 + 4 padding leaves 192: 19 × 10 = 190 fits, 20 × 10 = 200 doesn't.
		const measure = fakeMeasure(10)
		expect(stickyFit(note(), measure)).toEqual({ fontSize: 19, h: 200 })
		// Wrapped to the note's width less 8 + 8 padding.
		expect(new Set(measure.widths)).toEqual(new Set([184]))
	})

	test('at the smallest size and still too tall, the note grows to fit', () => {
		// 12 × 20 = 240 of text, plus 4 + 4 padding.
		expect(stickyFit(note(), fakeMeasure(20))).toEqual({ fontSize: 12, h: 248 })
		// (Rounded up to a whole unit.)
		expect(stickyFit(note(), fakeMeasure(20.01))).toEqual({ fontSize: 12, h: 249 })
	})

	test("a note taller than it needs to be doesn't shrink back", () => {
		// 300 high leaves 292: 14 × 20 = 280 fits, 15 × 20 = 300 doesn't.
		expect(stickyFit(note({ h: 300 }), fakeMeasure(20))).toEqual({ fontSize: 14, h: 300 })
		expect(stickyFit(note({ h: 300 }), fakeMeasure(1))).toEqual({ fontSize: 20, h: 300 })
	})

	test('no text: the largest size, nothing measured', () => {
		const measure = fakeMeasure(100)
		expect(stickyFit(note({ text: '' }), measure)).toEqual({ fontSize: 20, h: 200 })
		expect(measure.widths).toEqual([])
	})
})
