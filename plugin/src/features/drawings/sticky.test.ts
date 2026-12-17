import { describe, expect, test } from 'bun:test'
import { colorNames } from '../../shared/colors'
import type { BoxElement } from './model'
import { fitStickies, newSticky, stickyDefaults, stickyFit, type MeasureLabel } from './sticky'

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

describe('fitting the sticky notes a change touched', () => {
	test('a note whose text and width are as they were is left alone, even unfitted (mutant: every note fitted)', () => {
		const note = { ...newSticky('n', 0, 0), text: 'a long text' }
		// (Another device fitted it with its own font: this one leaves it.)
		expect(fitStickies([note], [note], () => () => 1000)).toEqual([note])
		const retyped = { ...note, text: 'a longer text' }
		expect(fitStickies([retyped], [note], () => () => 1000)[0]).toMatchObject({ fontSize: 12 })
		const widened = { ...note, w: 150 }
		expect(fitStickies([widened], [note], () => () => 1000)[0]).toMatchObject({ fontSize: 12 })
		// (Dragged shorter: refitted, so its text doesn't spill out.)
		const shortened = { ...note, h: 100 }
		expect(fitStickies([shortened], [note], () => () => 1000)[0]).toMatchObject({ fontSize: 12 })
	})

	// (Ten units tall per character at any size and width: long texts overflow the 200-tall note.)
	const tall: MeasureLabel = () => 10
	const long: MeasureLabel = (fontSize) => fontSize * 20

	test('a note that fits is left as it is, and so is the array (mutant: always copied)', () => {
		const els = [newSticky('a', 0, 0), { ...newSticky('b', 300, 0), text: 'hi' }]
		expect(fitStickies(els, [], () => tall)).toBe(els)
	})

	test('a note whose text overflows shrinks its text, then grows; other shapes are untouched', () => {
		const rect: BoxElement = { id: 'r', type: 'rectangle', x: 0, y: 0, w: 10, h: 10, text: 'x' }
		const note = { ...newSticky('n', 0, 0), text: 'a long text' }
		const out = fitStickies([rect, note], [], () => long)
		expect(out[0]).toBe(rect)
		// At 12 the text is 240 tall: past the 192 of room, so the note grows to 240 + 8.
		expect(out[1]).toMatchObject({ fontSize: 12, h: 248 })
	})
})
