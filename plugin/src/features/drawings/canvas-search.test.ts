import { describe, expect, test } from 'bun:test'
import { comparable, searchMatches } from './canvas-search'
import type { DrawingElement } from './model'

/** A text box at x, y (100 × 20) holding `text`. */
const text = (id: string, x: number, y: number, words: string, extra: Record<string, unknown> = {}) =>
	({ id, type: 'text', x, y, w: 100, h: 20, text: words, ...extra }) as DrawingElement

describe('what counts as a match', () => {
	test('Markdown emphasis and link brackets are ignored, on both sides, and case too', () => {
		const elements = [text('bold', 0, 0, 'This is **important**'), text('link', 0, 100, 'See [[Note]] here'), text('other', 0, 200, 'Nothing')]
		expect(searchMatches(elements, 'important')).toEqual(['bold'])
		expect(searchMatches(elements, 'IMPORTANT')).toEqual(['bold'])
		expect(searchMatches(elements, 'is important')).toEqual(['bold'])
		expect(searchMatches(elements, 'Note')).toEqual(['link'])
		expect(searchMatches(elements, 'see note here')).toEqual(['link'])
		expect(searchMatches(elements, '[[Note]]')).toEqual(['link'])
		expect(searchMatches(elements, 'impotant')).toEqual([])
	})

	test('format marks inside a word and line breaks between words don’t split them', () => {
		const elements = [text('marked', 0, 0, 'un<o-1>bold</o-1>ed'), text('lines', 0, 100, 'first line\nsecond line')]
		expect(searchMatches(elements, 'unbolded')).toEqual(['marked'])
		expect(searchMatches(elements, 'line second')).toEqual(['lines'])
	})

	test('a frame’s name and a chart’s title are found; a comment pin’s words are not', () => {
		const elements = [
			({ id: 'frame', type: 'frame', x: 0, y: 0, w: 500, h: 500, name: 'Budget plan' }) as DrawingElement,
			({ id: 'chart', type: 'chart', x: 0, y: 600, w: 200, h: 100, chart: { title: 'Budget by month' } }) as DrawingElement,
			({ id: 'pin', type: 'comment', x: 0, y: 800, w: 0, h: 0, thread: 't', text: 'budget' }) as DrawingElement
		]
		expect(searchMatches(elements, 'budget')).toEqual(['frame', 'chart'])
		expect(searchMatches(elements, 'month')).toEqual(['chart'])
	})

	test('a line’s label is found', () => {
		const line = ({ id: 'line', type: 'arrow', x: 0, y: 0, w: 100, h: 0, points: [[0, 0], [100, 0]], text: 'depends on' }) as DrawingElement
		expect(searchMatches([line], 'depends')).toEqual(['line'])
	})

	test('an empty or blank query finds nothing', () => {
		const elements = [text('a', 0, 0, 'anything')]
		expect(searchMatches(elements, '')).toEqual([])
		expect(searchMatches(elements, '   ')).toEqual([])
	})

	test('comparable words', () => {
		expect(comparable('A __b__ ~~c~~ ==d== `e`\n\tf')).toBe('a b c d e f')
	})
})

describe('the order of the matches', () => {
	test('top to bottom, tops within 10 px one row, each row left to right', () => {
		const elements = [text('c', -100, 50, 'match'), text('a', 300, 0, 'match'), text('b', 0, 8, 'match')]
		expect(searchMatches(elements, 'match')).toEqual(['b', 'a', 'c'])
	})

	test('by where an element is drawn: a turned box reads from its turned top', () => {
		// Saved at y 100, turned upright it reaches up to y 60: above the box at 80, and too far above for one row.
		const turned = text('turned', 200, 100, 'match', { w: 100, h: 20, angle: 90 })
		const level = text('level', 0, 80, 'match', { w: 10, h: 10 })
		expect(searchMatches([level, turned], 'match')).toEqual(['turned', 'level'])
	})
})
