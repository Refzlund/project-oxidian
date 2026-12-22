import { expect, test } from 'bun:test'
import type { BoxElement, DrawingElement, PathElement, StrokeElement } from './model'
import { agreedLineWidth, agreedTextSize, sharedLook } from './selection-look'
import { penSizeOf, withPenSize } from './size-menus'

const box = (over: Partial<BoxElement> = {}): BoxElement => ({ id: 'b', type: 'rectangle', x: 0, y: 0, w: 10, h: 10, ...over })
const text = (over: Partial<BoxElement> = {}): BoxElement => box({ id: 't', type: 'text', text: 'Hi', ...over })
const line = (over: Partial<PathElement> = {}): PathElement => ({ id: 'l', type: 'line', x: 0, y: 0, w: 10, h: 0, points: [[0, 0], [10, 0]], ...over })
const pen = (over: Partial<StrokeElement> = {}): StrokeElement => ({ id: 'p', type: 'stroke', x: 0, y: 0, w: 1, h: 1, points: [[0, 0, 0.5]], size: 4, ...over })

test("a text among shapes: the line shown is the shapes', the alignment the text's", () => {
	const look = sharedLook([text({ stroke: 'red/40', align: 'right' }), line({ stroke: 'blue', strokeWidth: 0.5, strokeEdges: 'square' }), box({ fill: 'green', stroke: 'pink' })])
	expect(look).toMatchObject({ stroke: 'blue', strokeWidth: 0.5, strokeEdges: 'square', fill: 'green', align: 'right' })
})

test('a size shows only where all agree on it, each kind with its own default', () => {
	expect(agreedTextSize([text({ fontSize: 10.5 }), text({ fontSize: 10.5 })])).toBe(10.5)
	expect(agreedTextSize([text({ fontSize: 10 }), text()])).toBeUndefined()
	expect([agreedTextSize([text()]), agreedTextSize([box({ text: 'Label' })])]).toEqual([20, 16])
	// (A shape without words says nothing about the size of the words selected with it.)
	expect(agreedTextSize([box(), text({ fontSize: 12 })])).toBe(12)
	expect(agreedTextSize([box()])).toBe(16)

	expect(agreedLineWidth([line({ strokeWidth: 2 }), box()])).toBe(2)
	expect(agreedLineWidth([line({ strokeWidth: 0.25 }), box()])).toBeUndefined()
	expect(agreedLineWidth([line({ strokeWidth: 0.25 }), text()] as DrawingElement[])).toBe(0.25)
})

test('what only holds something, or is all text, has no line to show', () => {
	const others = (['frame', 'chart', 'plot', 'embed', 'image', 'pdf', 'quote', 'text'] as const).map((type) => box({ type, stroke: 'red', strokeWidth: 9, fill: 'red' }))
	const emoji = box({ type: 'icon', icon: '🙂' })
	expect(sharedLook([...others, emoji, line({ stroke: 'blue', strokeWidth: 4 })])).toMatchObject({ stroke: 'blue', strokeWidth: 4, fill: undefined })
	expect(agreedLineWidth([...others, emoji, line({ strokeWidth: 4 })])).toBe(4)
	expect(agreedLineWidth(others)).toBe(2)
	expect(agreedLineWidth([box({ type: 'icon', icon: 'lucide-star', strokeWidth: 1 }), line({ strokeWidth: 4 })])).toBeUndefined()
})

test("a highlighter's size is its pen's, both ways", () => {
	expect([penSizeOf(pen({ size: 16, highlighter: true }), 1), penSizeOf(pen(), 1)]).toEqual([4, 4])
	expect([withPenSize(pen({ highlighter: true }), 1.5, 1).size, withPenSize(pen(), 1.5, 1).size]).toEqual([6, 1.5])
})

test('a pen size is what it is on screen: picked at any zoom, it is read back as picked, so the menu marks it', () => {
	expect(withPenSize(pen(), 4, 4).size).toBe(1)
	for (const zoom of [0.1, 0.37, 1, 1.3225, 4.0456, 8]) {
		for (const size of [0.25, 1, 2, 4, 8, 14, 100]) {
			expect(penSizeOf(withPenSize(pen(), size, zoom), zoom)).toBe(size)
			expect(penSizeOf(withPenSize(pen({ highlighter: true }), size, zoom), zoom)).toBe(size)
		}
	}
})
