import { describe, expect, test } from 'bun:test'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { mindmapToElements } from './mermaid-mindmap'
import { mindTrees } from './mindmap'
import { type BoxElement, isBox } from './model'

/** A stand-in for the editor's text measuring: half the font size a character, 1.25 a line. */
const measure: MeasureLabel = (text, size) => {
	const lines = text.split('\n')
	return { w: Math.max(...lines.map((line) => line.length)) * size * 0.5, h: lines.length * size * 1.25 }
}

/** A repeatable random source (mulberry32), so ids are the same every run. */
function seeded(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

const convert = (source: string, at = { x: 0, y: 0 }) => mindmapToElements(source, at, measure, seeded(5))

/** The one idea labelled `text`. */
function idea(result: MermaidResult, text: string): BoxElement {
	const found = result.elements.filter((el): el is BoxElement => isBox(el) && el.text === text)
	if (found.length !== 1) throw new Error(`expected one idea labelled ${JSON.stringify(text)}, found ${found.length}`)
	return found[0]
}

/** The text of the idea `el` branches from (none for the root). */
const parentText = (result: MermaidResult, el: BoxElement) => {
	const parent = (el.mind as { parent?: string } | undefined)?.parent
	return parent ? result.elements.find((other) => other.id === parent)?.text : undefined
}

/** The docs' example (mermaid.js.org/syntax/mindmap.html). */
const docsExample = `mindmap
  root((mindmap))
    Origins
      Long history
      ::icon(fa fa-book)
      Popularisation
        British popular psychology author Tony Buzan
    Research
      On effectiveness<br/>and features
      On Automatic creation
        Uses
            Creative techniques
            Strategic planning
            Argument mapping
    Tools
      Pen and paper
      Mermaid`

describe('mindmap', () => {
	test('becomes one of the canvas’s own mind maps: a root and its ideas, linked as the outline nests them', () => {
		const result = convert(docsExample)
		const trees = mindTrees(result.elements)
		expect(trees).toHaveLength(1)
		expect(trees[0].root.text).toBe('mindmap')
		expect(trees[0].byId.size).toBe(15)
		expect(result.elements).toHaveLength(15)
		expect(parentText(result, idea(result, 'Origins'))).toBe('mindmap')
		expect(parentText(result, idea(result, 'Long history'))).toBe('Origins')
		expect(parentText(result, idea(result, 'British popular psychology author Tony Buzan'))).toBe('Popularisation')
		expect(parentText(result, idea(result, 'Uses'))).toBe('On Automatic creation')
		expect(parentText(result, idea(result, 'Argument mapping'))).toBe('Uses')
		expect(parentText(result, idea(result, 'Mermaid'))).toBe('Tools')
		idea(result, 'On effectiveness\nand features')
	})

	test('ideas keep the order they were written in under their parent', () => {
		const result = convert(docsExample)
		const tree = mindTrees(result.elements)[0]
		expect(tree.children.get(tree.root.id)!.map((el) => el.text)).toEqual(['Origins', 'Research', 'Tools'])
		expect(tree.children.get(idea(result, 'Uses').id)!.map((el) => el.text)).toEqual(['Creative techniques', 'Strategic planning', 'Argument mapping'])
	})

	test('the map is laid out: ideas sized to their text, none overlapping, its top-left where asked', () => {
		const result = convert(docsExample, { x: 300, y: -50 })
		const boxes = result.elements.filter(isBox)
		for (let i = 0; i < boxes.length; i++) {
			for (let j = i + 1; j < boxes.length; j++) {
				const [a, b] = [boxes[i], boxes[j]]
				expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h, `${a.text} / ${b.text}`).toBe(false)
			}
		}
		expect(Math.min(...boxes.map((el) => el.x))).toBeCloseTo(300, 5)
		expect(Math.min(...boxes.map((el) => el.y))).toBeCloseTo(-50, 5)
		const long = idea(result, 'British popular psychology author Tony Buzan')
		expect(long.w).toBeGreaterThan(idea(result, 'Uses').w)
	})

	test('shapes give their text; icons, classes and shapes other than the root’s are left out with a warning', () => {
		const result = convert(`mindmap
    Root
        a[Square]
        b(Rounded)
        c((Circle))
        d))Bang((
        e)Cloud(
        f{{Hexagon}}
        Pen (and) paper
        :::urgent large
        ::icon(mdi mdi-skull-outline)`)
		for (const text of ['Square', 'Rounded', 'Circle', 'Bang', 'Cloud', 'Hexagon', 'Pen (and) paper']) expect(parentText(result, idea(result, text))).toBe('Root')
		expect(result.warnings).toEqual([
			'Classes on mind map ideas (:::) were left out.',
			'Icons on mind map ideas (::icon) were left out.',
			'Mind map ideas take the map’s look, so the shapes Mermaid gives some (circles, clouds, bangs, hexagons) were left out.'
		])
		// A circle root is the usual way to start, and the map's centre has a shape of its own: no warning.
		expect(convert('mindmap\n  root((Centre))\n    Idea').warnings).toEqual([])
	})

	test('uneven indents nest under the nearest line indented less, as in Mermaid; the root may sit at the header’s indent', () => {
		const result = convert('mindmap\nRoot\n    A\n        B\n      C')
		expect(parentText(result, idea(result, 'B'))).toBe('A')
		expect(parentText(result, idea(result, 'C'))).toBe('A')
	})

	test('a Markdown string may run over several lines', () => {
		const result = convert('mindmap\n    id1["`**Root** with\na second line`"]\n      id2["`The **dog**`"]')
		idea(result, '**Root** with\na second line')
		expect(parentText(result, idea(result, 'The **dog**'))).toBe('**Root** with\na second line')
	})

	test('a second root becomes an idea of the first, with a warning; no ideas is an error', () => {
		const result = convert('mindmap\n  One\n  Two')
		expect(parentText(result, idea(result, 'Two'))).toBe('One')
		expect(result.warnings).toEqual(['A mind map has one root: lines indented as little as the root became its ideas.'])
		expect(() => convert('mindmap')).toThrow(MermaidError)
		expect(() => convert('mindmap\n  %% nothing')).toThrow('This mind map has no ideas to draw.')
	})
})
