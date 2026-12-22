import { describe, expect, test } from 'bun:test'
import type { BoxElement, DrawingElement, PathElement, StrokeElement } from './model'
import { fadesText, holdsText, textBackground, textColorOf, textCss, textLook, withTextAlpha, withTextColor } from './text-color'

const text = (over: Partial<BoxElement> = {}): BoxElement => ({ id: 't', type: 'text', x: 0, y: 0, w: 100, h: 20, text: 'Hi', ...over })
const shape = (over: Partial<BoxElement> = {}): BoxElement => ({ id: 's', type: 'rectangle', x: 0, y: 0, w: 100, h: 60, stroke: 'blue', ...over })
const line = (over: Partial<PathElement> = {}): PathElement => ({ id: 'l', type: 'arrow', x: 0, y: 0, w: 100, h: 0, points: [[0, 0], [100, 0]], stroke: 'red', text: 'go', ...over })
const frame: BoxElement = { id: 'f', type: 'frame', x: 0, y: 0, w: 100, h: 100 }
const image: BoxElement = { id: 'i', type: 'image', x: 0, y: 0, w: 100, h: 100, src: 'a.png' }
const pen: StrokeElement = { id: 'p', type: 'stroke', x: 0, y: 0, w: 10, h: 10, points: [[0, 0, 0.5]], size: 4 }

describe('text colours', () => {
	test('what has text to colour: text boxes, shapes and lines, not frames or pen strokes', () => {
		expect([text(), shape(), line()].every(holdsText)).toBe(true)
		expect(holdsText(frame)).toBe(false)
		expect(holdsText(image)).toBe(false)
		expect(holdsText({ id: 'k', type: 'icon', x: 0, y: 0, w: 64, h: 64, icon: 'lucide-star' })).toBe(false)
		expect(holdsText(pen)).toBe(false)
	})

	test("a shape's or line's text follows its line colour until it has its own", () => {
		expect(textColorOf(shape())).toBeUndefined()
		expect(textCss(shape())).toBe('var(--color-blue)')
		expect(textCss(shape({ textColor: 'green' }))).toBe('var(--color-green)')
		expect(textCss(line())).toBe('var(--color-red)')
	})

	test('text following a faint line takes its colour, not its opacity; a text box keeps its own opacity', () => {
		expect(textCss(shape({ stroke: 'blue/30' }))).toBe(textCss(shape({ stroke: 'blue' })))
		expect(textCss(line({ stroke: 'red/50' }))).toBe('var(--color-red)')
		// (Its own text colour, faint on purpose, stays faint.)
		expect(textCss(shape({ stroke: 'blue/30', textColor: 'green/40' }))).not.toBe('var(--color-green)')
		expect(textCss(text({ stroke: 'orange/40' }))).not.toBe('var(--color-orange)')
	})

	test("a text box's text colour is its line colour", () => {
		expect(textColorOf(text({ stroke: 'orange' }))).toBe('orange')
		// New text boxes have the default colour: nothing picked, so the bar doesn't show it as changed.
		expect(textColorOf(text({ stroke: 'default' }))).toBeUndefined()
		expect(textCss(text({ stroke: 'default' }))).toBe('var(--text-normal)')
		expect(textCss(text({ stroke: 'orange' }))).toBe('var(--color-orange)')
	})

	test("a solid line label's text is the page colour, unless set", () => {
		expect(textCss(line({ labelStyle: 'solid' }))).toBe('var(--background-primary)')
		expect(textCss(line({ labelStyle: 'solid', textColor: '#112233' }))).toBe('#112233')
		// The other backgrounds keep the line's colour.
		expect(textCss(line({ labelStyle: 'plain' }))).toBe('var(--color-red)')
	})

	test('setting it: text boxes change their line colour, the rest their text colour', () => {
		expect(withTextColor(text({ stroke: 'orange' }), 'cyan')).toMatchObject({ stroke: 'cyan' })
		expect(withTextColor(text({ stroke: 'orange' }), undefined)).toMatchObject({ stroke: 'default' })
		const coloured = withTextColor(shape(), 'cyan') as DrawingElement
		expect(coloured).toMatchObject({ stroke: 'blue', textColor: 'cyan' })
		// Back to the line's colour: the field goes, rather than being saved empty.
		expect('textColor' in withTextColor(coloured, undefined)).toBe(false)
		// Nothing to colour: the same element back.
		expect(withTextColor(frame, 'cyan')).toBe(frame)
	})
})

describe("a text's opacity", () => {
	test('is the whole text\'s: a solid colour and an opacity, so coloured words in it fade too', () => {
		expect(textLook(text({ stroke: 'red/40' }))).toEqual({ css: 'var(--color-red)', opacity: 0.4 })
		expect(textLook(text({ stroke: 'default/60' }))).toEqual({ css: 'var(--text-normal)', opacity: 0.6 })
		expect(textLook(shape({ textColor: '#112233/20' }))).toEqual({ css: '#112233', opacity: 0.2 })
		// (Solid text is painted as it always was; a faint shape's label stays readable.)
		for (const el of [text(), text({ stroke: 'red' }), shape({ stroke: 'blue/30' }), line({ labelStyle: 'solid' })]) expect(textLook(el)).toEqual({ css: textCss(el), opacity: 1 })
	})

	test('set in the colour it has: a text box\'s own, a label\'s own, or its line\'s', () => {
		expect(withTextAlpha(text({ stroke: 'red/80' }), 40)).toMatchObject({ stroke: 'red/40' })
		expect(withTextAlpha(text(), 40)).toMatchObject({ stroke: 'default/40' })
		expect(withTextAlpha(shape({ textColor: 'green' }), 40)).toMatchObject({ stroke: 'blue', textColor: 'green/40' })
		// The line's opacity is the line's: the label's is counted from the solid colour.
		expect(withTextAlpha(shape({ stroke: 'blue/20' }), 60)).toMatchObject({ stroke: 'blue/20', textColor: 'blue/60' })
	})

	test('back to solid, a label that followed its line follows it again; one with another colour keeps it', () => {
		expect(withTextAlpha(shape({ stroke: 'blue/20', textColor: 'blue/60' }), 100)).not.toHaveProperty('textColor')
		expect(withTextAlpha(shape({ textColor: 'green/60' }), 100)).toMatchObject({ textColor: 'green' })
	})

	test('a solid line label in the page\'s colour has none to set', () => {
		const label = line({ labelStyle: 'solid' })
		expect(fadesText(label)).toBe(false)
		expect(withTextAlpha(label, 40)).toBe(label)
		expect(fadesText(line({ labelStyle: 'solid', textColor: 'red' }))).toBe(true)
		expect(withTextAlpha(frame, 40)).toBe(frame)
	})
})

describe('text backgrounds', () => {
	test('a text box (or table) with a fill has one, a little past its edges', () => {
		const bg = textBackground(text({ x: 10, y: 20, w: 100, h: 30, fontSize: 20, fill: 'yellow' }))
		expect(bg).toEqual({ x: 4, y: 14, w: 112, h: 42, css: 'color-mix(in srgb, var(--color-yellow) 22%, transparent)' })
		expect(textBackground(text({ fill: '#ff0000' }))?.css).toBe('#ff0000')
	})

	test('none without a fill, and none for shapes (their fill is drawn as the shape)', () => {
		expect(textBackground(text())).toBeNull()
		expect(textBackground(text({ fill: 'none' }))).toBeNull()
		expect(textBackground(shape({ fill: 'yellow' }))).toBeNull()
	})
})
