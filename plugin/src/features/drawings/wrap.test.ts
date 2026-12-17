import { describe, expect, test } from 'bun:test'
import { absolutePoints } from './geometry'
import type { BoxElement, DrawingElement, PathElement } from './model'
import { unwrapLabel, wrapInShape } from './wrap'

/** A 200 × 28 red text box at (100, 100) with a yellow background, or as `over` says. */
const textBox = (over: Partial<BoxElement> = {}): BoxElement => ({ id: 't', type: 'text', x: 100, y: 100, w: 200, h: 28, text: 'Hello **there**', stroke: 'red', fill: 'yellow', ...over })

/** An arrow from (0, 114) to the middle of the text box's left side, attached there. */
const arrow: PathElement = { id: 'a', type: 'arrow', x: 0, y: 114, w: 96, h: 0, points: [[0, 0], [96, 0]], end: { id: 't', at: [0, 0.5] } }

const byId = (list: DrawingElement[], id: string) => list.find((el) => el.id === id)!

describe('wrapping a text in a shape', () => {
	test('the same element, now a rectangle grown round its words, its text kept as the label', () => {
		const out = wrapInShape([textBox(), arrow], 't')
		const shape = byId(out, 't')
		// 200 × 28 plus 12 a side, about the same centre (200, 114).
		expect(shape).toMatchObject({ id: 't', type: 'rectangle', x: 88, y: 88, w: 224, h: 52, text: 'Hello **there**', fill: 'yellow' })
		// The text box's colour (its line colour) is the label's colour now; the outline is the default.
		expect(shape).toMatchObject({ textColor: 'red', stroke: 'default' })
		// A text box draws a missing size at 20 and left-aligned, a label at 16 and centred: written out.
		expect(shape).toMatchObject({ fontSize: 20, align: 'left' })
	})

	test('an arrow attached to it stays attached, and meets the new outline', () => {
		const out = wrapInShape([textBox(), arrow], 't')
		const moved = byId(out, 'a') as PathElement
		expect(moved.end).toEqual({ id: 't', at: [0, 0.5] })
		const points = absolutePoints(moved)
		// The middle of the left side is now (88, 114); the end sits 4 out from it.
		expect(points[points.length - 1]).toEqual({ x: 84, y: 114 })
	})

	test('an ellipse or diamond is made big enough to hold the text inside its outline', () => {
		const small = textBox({ w: 100, h: 20, fontSize: 14, align: 'center', stroke: 'default' })
		// 124 × 44 inside: √2 times that for an ellipse, twice for a diamond (rounded up).
		expect(byId(wrapInShape([small], 't', 'ellipse'), 't')).toMatchObject({ type: 'ellipse', w: 176, h: 63 })
		const diamond = byId(wrapInShape([small], 't', 'diamond'), 't')
		expect(diamond).toMatchObject({ type: 'diamond', x: 26, y: 66, w: 248, h: 88, fontSize: 14, align: 'center' })
		// A text in the default colour gives the label none of its own.
		expect('textColor' in diamond).toBe(false)
	})

	test('anything but a text box: the same elements', () => {
		const elements = [textBox({ type: 'rectangle' }), arrow]
		expect(wrapInShape(elements, 't')).toBe(elements)
		expect(wrapInShape(elements, 'missing')).toBe(elements)
	})
})

describe('taking a label out', () => {
	/** A 200 × 100 rectangle at (0, 0) with a label, or as `over` says. */
	const shape = (over: Partial<BoxElement> = {}): BoxElement => ({
		id: 'r',
		type: 'rectangle',
		x: 0,
		y: 0,
		w: 200,
		h: 100,
		stroke: 'green',
		fill: 'red',
		text: 'Hello',
		textColor: 'blue',
		fontSize: 24,
		align: 'right',
		valign: 'top',
		angle: 30,
		groups: ['g'],
		...over
	})
	const after: BoxElement = { id: 'z', type: 'rectangle', x: 500, y: 0, w: 10, h: 10 }

	test('a new text box right after the shape, centred on it, with the words as they were drawn', () => {
		const out = unwrapLabel([shape(), after], 'r', 'n')
		expect(out.map((el) => el.id)).toEqual(['r', 'n', 'z'])
		// As wide as the label wrapped (200 less 8 + 8 padding); one line of 24 at a line height of 1.4, 33.6, rounded up.
		expect(out[1]).toEqual({
			id: 'n',
			type: 'text',
			x: 8,
			y: 33,
			w: 184,
			h: 34,
			text: 'Hello',
			fontSize: 24,
			align: 'right',
			stroke: 'blue',
			angle: 30,
			groups: ['g']
		})
	})

	test('the shape keeps everything but its label', () => {
		const left = unwrapLabel([shape(), after], 'r', 'n')[0]
		for (const key of ['text', 'textColor', 'fontSize', 'align', 'valign']) expect(key in left).toBe(false)
		expect(left).toMatchObject({ id: 'r', type: 'rectangle', x: 0, y: 0, w: 200, h: 100, stroke: 'green', fill: 'red', angle: 30, groups: ['g'] })
	})

	test("without a colour of its own the text takes the line's, without its opacity; the label's defaults written out", () => {
		const out = unwrapLabel([shape({ textColor: undefined, stroke: 'green/60', fontSize: undefined, align: undefined, text: 'a\nb' })], 'r', 'n')
		// Two lines of 16.
		expect(out[1]).toMatchObject({ stroke: 'green', fontSize: 16, align: 'center', h: 45 })
		const plain = unwrapLabel([shape({ textColor: undefined, stroke: undefined })], 'r', 'n')
		expect(plain[1]).toMatchObject({ stroke: 'default' })
	})

	test('a long line is guessed to wrap', () => {
		// 40 letters of 16 guessed at 352 wide, in 184: two lines.
		const out = unwrapLabel([shape({ text: 'x'.repeat(40), fontSize: 16 })], 'r', 'n')
		expect(out[1].h).toBe(45)
	})

	test('no label, a text box, or a line: the same elements', () => {
		const bare = [shape({ text: undefined })]
		expect(unwrapLabel(bare, 'r', 'n')).toBe(bare)
		const blank = [shape({ text: '  ' })]
		expect(unwrapLabel(blank, 'r', 'n')).toBe(blank)
		const text = [textBox()]
		expect(unwrapLabel(text, 't', 'n')).toBe(text)
		const labelled: DrawingElement[] = [{ ...arrow, text: 'label' }]
		expect(unwrapLabel(labelled, 'a', 'n')).toBe(labelled)
	})
})
