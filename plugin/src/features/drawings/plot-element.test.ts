import { describe, expect, test } from 'bun:test'
import { elementsAsMarkdown, type MarkdownLinks } from './clipboard'
import { isElement, isPlot } from './model'
import { drawingPlot } from './plot-element'

describe('plot elements', () => {
	test('a plot element is an element, and its text must be text', () => {
		const el = { id: 'p1', type: 'plot', x: 0, y: 0, w: 360, h: 240, plot: 'y = $x' }
		expect(isElement(el)).toBe(true)
		expect(isPlot(el as never)).toBe(true)
		expect(isElement({ ...el, plot: 3 })).toBe(false)
	})

	test("is worked out with the drawing's note values and its sliders", () => {
		const context = { position: 10, resolverAt: () => ({ variable: (name: string) => (name === 'a' ? { value: 2 } : { error: 'none' }), reference: () => ({ error: 'none' }) }) }
		const parts = drawingPlot('y = $a * $x', context)
		expect(parts.figure.curves[0].y!(3)).toBe(6)
		expect(parts.sliders.map((s) => [s.name, s.value])).toEqual([['a', 2]])
		expect(drawingPlot('y = $a * $x', context, { a: 5 }).figure.curves[0].y!(3)).toBe(15)
	})

	test('without a note, or with text a newer version wrote, it still draws', () => {
		expect(drawingPlot('y = $x', null).figure.curves).toHaveLength(1)
		expect(drawingPlot(42, null).figure.curves).toEqual([])
	})

	test('copies into a note as an oxidian-plot block', () => {
		const el = { id: 'p1', type: 'plot' as const, x: 0, y: 0, w: 360, h: 240, plot: 'y = $x^2\nmark zeros' }
		const links: MarkdownLinks = { embed: (path) => `![[${path}]]`, frame: (name) => `![[Draw#${name}]]` }
		expect(elementsAsMarkdown([el], links)).toBe('```oxidian-plot\ny = $x^2\nmark zeros\n```')
	})
})
