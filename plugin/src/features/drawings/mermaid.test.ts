import { describe, expect, test } from 'bun:test'
import type { Rect } from './geometry'
import { isMermaidCode, type MeasureLabel, type MermaidResult, mermaidToElements, MermaidError } from './mermaid'
import { type BoxElement, type BoxType, type DrawingElement, type HeadType, isBox, isPath, type PathElement, type PathType, type StrokeStyle } from './model'

/** A stand-in for the editor's text measuring: half the font size a character, 1.25 a line. */
const measure: MeasureLabel = (text, size) => {
	const lines = text.split('\n')
	return { w: Math.max(...lines.map((line) => line.length)) * size * 0.5, h: lines.length * size * 1.25 }
}

/** A repeatable random source (mulberry32), so ids and generated graphs are the same every run. */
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

const convert = (source: string, at = { x: 0, y: 0 }) => mermaidToElements(source, at, measure, seeded(7))
const shapesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame')
const framesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => el.type === 'frame')
const linesOf = (result: MermaidResult) => result.elements.filter(isPath)

/** The shape whose label is `text`. */
function shape(result: MermaidResult, text: string): BoxElement {
	const found = shapesOf(result).filter((el) => el.text === text)
	if (found.length !== 1) throw new Error(`expected one shape labelled ${JSON.stringify(text)}, found ${found.length}`)
	return found[0]
}

/** The one line or arrow in a result. */
function onlyLine(result: MermaidResult): PathElement {
	const lines = linesOf(result)
	expect(lines).toHaveLength(1)
	return lines[0]
}

const centreOf = (el: DrawingElement) => ({ x: el.x + el.w / 2, y: el.y + el.h / 2 })
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const encloses = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

describe('node shapes', () => {
	test('each bracket form becomes its shape, the nearest one where the canvas has none', () => {
		const result = convert(`flowchart TD
			a
			b[Rect]
			c(Rounded)
			d([Stadium])
			e[[Sub]]
			f[(Database)]
			g((Circle))
			h(((Double)))
			i>Flag]
			j{Diamond}
			k{{Hexagon}}
			l[/Lean right/]
			m[\\Lean left\\]
			n[/Trapezoid\\]
			o[\\Inverted/]`)
		const expected: [string, BoxType, number | undefined][] = [
			['a', 'rectangle', undefined],
			['Rect', 'rectangle', undefined],
			['Rounded', 'rectangle', 12],
			['Stadium', 'rectangle', 999],
			['Sub', 'rectangle', undefined],
			['Database', 'rectangle', undefined],
			['Circle', 'ellipse', undefined],
			['Double', 'ellipse', undefined],
			['Flag', 'rectangle', undefined],
			['Diamond', 'diamond', undefined],
			['Hexagon', 'rectangle', undefined],
			['Lean right', 'rectangle', undefined],
			['Lean left', 'rectangle', undefined],
			['Trapezoid', 'rectangle', undefined],
			['Inverted', 'rectangle', undefined]
		]
		for (const [text, type, radius] of expected) {
			const el = shape(result, text)
			expect(el.type).toBe(type)
			expect(el.radius).toBe(radius)
			expect(el.fontSize).toBe(16)
		}
		expect(shapesOf(result)).toHaveLength(expected.length)
		const fallback = result.warnings.find((w) => w.startsWith('Shapes the canvas has no match for'))!
		for (const named of ['subroutine (e)', 'database (f)', 'double circle (h) as a circle', 'asymmetric (i)', 'hexagon (k)', 'parallelogram (l)', 'parallelogram (m)', 'trapezoid (n)', 'trapezoid (o)']) {
			expect(fallback).toContain(named)
		}
		expect(fallback).not.toContain('(j)')
	})

	test('circles are round, and shapes grow to fit their labels with room to spare', () => {
		const result = convert('graph TD\n  a((A very long circle label)) --> b{A very long question here?}\n  c[Hi]')
		const circle = shape(result, 'A very long circle label')
		expect(circle.w).toBe(circle.h)
		const label = measure('A very long circle label', 16)
		expect(Math.hypot(label.w, label.h)).toBeLessThan(circle.w)
		const diamond = shape(result, 'A very long question here?')
		const text = measure('A very long question here?', 16)
		// The label's box fits inside the diamond's slanted sides.
		expect(text.w / diamond.w + text.h / diamond.h).toBeLessThanOrEqual(1)
		const small = shape(result, 'Hi')
		expect(small.w).toBeGreaterThanOrEqual(100)
		expect(small.h).toBeGreaterThanOrEqual(44)
	})

	test('quoted labels keep brackets, <br> breaks lines, Markdown strings stay Markdown, character codes are decoded', () => {
		const result = convert(`flowchart LR
			a["A label with (parens) and [brackets]"]
			b[First<br>Second<br/>Third]
			c["\`**bold** and _italic_\`"]
			d["A #quot;quote#quot; and a #9829;"]
			e["\`Line 1
			Line 2\`"]`)
		shape(result, 'A label with (parens) and [brackets]')
		shape(result, 'First\nSecond\nThird')
		shape(result, '**bold** and _italic_')
		shape(result, 'A "quote" and a ♥')
		shape(result, 'Line 1\nLine 2')
	})

	test('a label given on any mention sticks; bare mentions later reuse it', () => {
		const result = convert('flowchart TD\n  a --> b\n  b{Decide} --> c\n  c --> b')
		expect(shapesOf(result)).toHaveLength(3)
		expect(shape(result, 'Decide').type).toBe('diamond')
		shape(result, 'a')
	})

	test('the @{ shape } form picks shapes and labels by name', () => {
		const result = convert('flowchart TD\n  a@{ shape: diamond, label: "Is it?" } --> b@{ shape: stadium }\n  c@{ shape: cloud }')
		expect(shape(result, 'Is it?').type).toBe('diamond')
		expect(shape(result, 'b').radius).toBe(999)
		expect(shape(result, 'c').type).toBe('rectangle')
		expect(result.warnings.join(' ')).toContain('cloud (c) as a rectangle')
	})
})

describe('links', () => {
	const link = (code: string) => onlyLine(convert(`flowchart LR\n  A ${code} B`))

	test('each kind of link gets its line, heads and look', () => {
		const cases: [string, PathType, HeadType | undefined, HeadType | undefined, StrokeStyle | undefined, number | undefined][] = [
			['-->', 'arrow', undefined, 'arrow', undefined, undefined],
			['---', 'line', undefined, undefined, undefined, undefined],
			['-.->', 'arrow', undefined, 'arrow', 'dashed', undefined],
			['-.-', 'line', undefined, undefined, 'dashed', undefined],
			['==>', 'arrow', undefined, 'arrow', undefined, 4],
			['===', 'line', undefined, undefined, undefined, 4],
			['--o', 'arrow', undefined, 'circle', undefined, undefined],
			['--x', 'arrow', undefined, 'bar', undefined, undefined],
			['<-->', 'arrow', 'arrow', 'arrow', undefined, undefined],
			['o--o', 'arrow', 'circle', 'circle', undefined, undefined],
			['x--x', 'arrow', 'bar', 'bar', undefined, undefined],
			['---->', 'arrow', undefined, 'arrow', undefined, undefined],
			['-..->', 'arrow', undefined, 'arrow', 'dashed', undefined],
			['====>', 'arrow', undefined, 'arrow', undefined, 4],
			['<==>', 'arrow', 'arrow', 'arrow', undefined, 4]
		]
		for (const [code, type, startHead, endHead, strokeStyle, strokeWidth] of cases) {
			const line = link(code)
			expect({ code, type: line.type, startHead: line.startHead, endHead: line.endHead, strokeStyle: line.strokeStyle, strokeWidth: line.strokeWidth }).toEqual({ code, type, startHead, endHead, strokeStyle, strokeWidth })
		}
	})

	test('links work without spaces around them', () => {
		const result = convert('flowchart LR\n  A-->B\n  B---C\n  C-.->D\n  D==>E')
		expect(linesOf(result)).toHaveLength(4)
		expect(shapesOf(result)).toHaveLength(5)
	})

	test('every way of writing a label puts it on the line', () => {
		for (const code of ['-->|Yes|', '-- Yes -->', '-->|"Yes"|', '---|Yes|', '-- Yes ---', '-. Yes .->', '== Yes ==>', 'e1@-- Yes -->']) {
			const line = link(code)
			expect({ code, text: line.text, fontSize: line.fontSize }).toEqual({ code, text: 'Yes', fontSize: 16 })
		}
		expect(link('-. Yes .->').strokeStyle).toBe('dashed')
		expect(link('== Yes ==>').strokeWidth).toBe(4)
		expect(link('-- Yes ---').type).toBe('line')
	})

	test('chains and & make every link they describe', () => {
		const chain = convert('flowchart LR\n  A -- one --> B -- two --> C')
		const pairs = (result: MermaidResult) => {
			const textOf = new Map(shapesOf(result).map((el) => [el.id, el.text]))
			return linesOf(result)
				.map((line) => `${textOf.get(line.start!.id)}>${textOf.get(line.end!.id)}${line.text ? `:${line.text}` : ''}`)
				.sort()
		}
		expect(pairs(chain)).toEqual(['A>B:one', 'B>C:two'])
		expect(pairs(convert('flowchart TB\n  A & B --> C & D'))).toEqual(['A>C', 'A>D', 'B>C', 'B>D'])
		expect(pairs(convert('flowchart TB\n  a --> b & c --> d'))).toEqual(['a>b', 'a>c', 'b>d', 'c>d'])
	})

	test('arrows are attached to their shapes and start and end on their outlines', () => {
		const result = convert('flowchart TD\n  A --> B')
		const line = onlyLine(result)
		const a = shape(result, 'A')
		const b = shape(result, 'B')
		expect(line.start).toEqual({ id: a.id })
		expect(line.end).toEqual({ id: b.id })
		const first = { x: line.x + line.points[0][0], y: line.y + line.points[0][1] }
		const last = { x: line.x + line.points[1][0], y: line.y + line.points[1][1] }
		expect(first.y).toBeGreaterThanOrEqual(a.y + a.h)
		expect(last.y).toBeLessThanOrEqual(b.y)
	})

	test('an invisible link draws nothing but still places what it links after', () => {
		const result = convert('flowchart TD\n  A ~~~ B')
		expect(linesOf(result)).toHaveLength(0)
		expect(shape(result, 'B').y).toBeGreaterThan(shape(result, 'A').y + shape(result, 'A').h)
	})

	test('extra dashes make a link span more ranks', () => {
		const result = convert('flowchart TD\n  A --> B\n  A ----> C')
		expect(shape(result, 'C').y).toBeGreaterThan(shape(result, 'B').y + shape(result, 'B').h + 80)
	})

	test('a link from a shape to itself loops out and back', () => {
		const result = convert('flowchart TD\n  A --> A')
		const line = onlyLine(result)
		expect(line.start!.id).toBe(line.end!.id)
		expect(line.points.length).toBe(4)
	})

	test('cross ends say what they were drawn as; dotted links, drawn dashed as Mermaid draws them, need no word', () => {
		const result = convert('flowchart LR\n  A --x B -.-> C')
		expect(result.warnings).toEqual(['Cross ends (x) were drawn as bar ends.'])
	})
})

describe('direction', () => {
	const chain = (direction: string) => {
		const result = convert(`flowchart ${direction}\n  A --> B --> C`)
		return ['A', 'B', 'C'].map((text) => centreOf(shape(result, text)))
	}

	test('TD and TB go down, BT up, LR right, RL left; graph defaults to top-down', () => {
		for (const direction of ['TD', 'TB', '']) {
			const [a, b, c] = chain(direction)
			expect(a.y).toBeLessThan(b.y)
			expect(b.y).toBeLessThan(c.y)
			expect(a.x).toBeCloseTo(c.x)
		}
		const [a, b, c] = chain('BT')
		expect(a.y).toBeGreaterThan(b.y)
		expect(b.y).toBeGreaterThan(c.y)
		const [l1, l2, l3] = chain('LR')
		expect(l1.x).toBeLessThan(l2.x)
		expect(l2.x).toBeLessThan(l3.x)
		expect(l1.y).toBeCloseTo(l3.y)
		const [r1, r2, r3] = chain('RL')
		expect(r1.x).toBeGreaterThan(r2.x)
		expect(r2.x).toBeGreaterThan(r3.x)
	})

	test('ranks are about 80 apart along the flow and shapes 40 apart across it', () => {
		const result = convert('flowchart TD\n  A --> B & C')
		const a = shape(result, 'A')
		const b = shape(result, 'B')
		const c = shape(result, 'C')
		expect(b.y - (a.y + a.h)).toBe(80)
		const [left, right] = [b, c].sort((x, y) => x.x - y.x)
		expect(right.x - (left.x + left.w)).toBeCloseTo(40, 0)
		// The parent sits centred over its two children.
		expect(centreOf(a).x).toBeCloseTo((centreOf(b).x + centreOf(c).x) / 2, 0)
	})

	test('a long label widens the gap between ranks it sits between', () => {
		const result = convert('flowchart LR\n  A -->|a really very long label indeed| B')
		const a = shape(result, 'A')
		const b = shape(result, 'B')
		expect(b.x - (a.x + a.w)).toBeGreaterThan(measure('a really very long label indeed', 16).w)
	})

	test('the diagram starts at the point given', () => {
		const result = convert('flowchart TD\n  subgraph one\n    A --> B\n  end\n  B --> C', { x: 500, y: -200 })
		const left = Math.min(...result.elements.map((el) => el.x))
		const top = Math.min(...shapesOf(result).map((el) => el.y), ...framesOf(result).map((el) => el.y - 28))
		expect(left).toBe(500)
		expect(top).toBe(-200)
	})

	test('a loop does not hang, and every shape is placed apart', () => {
		const result = convert('flowchart TD\n  A --> B --> C --> A\n  C --> D --> B\n  D --> D')
		const shapes = shapesOf(result)
		expect(shapes).toHaveLength(4)
		for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) expect(overlaps(shapes[i], shapes[j])).toBe(false)
		expect(linesOf(result)).toHaveLength(6)
		// The loop is broken where it closes: A still comes first.
		expect(shape(result, 'A').y).toBeLessThan(shape(result, 'B').y)
	})

	test('parts nothing links are set side by side', () => {
		const result = convert('flowchart TD\n  A --> B\n  C --> D')
		const [a, b, c, d] = ['A', 'B', 'C', 'D'].map((text) => shape(result, text))
		expect(c.y).toBe(a.y)
		expect(c.x).toBeGreaterThan(Math.max(a.x + a.w, b.x + b.w))
		expect(d.y).toBe(b.y)
	})
})

describe('subgraphs', () => {
	test('each becomes a named frame around its shapes, drawn behind them', () => {
		const result = convert(`flowchart TB
			c1-->a2
			subgraph one
			a1-->a2
			end
			subgraph ide1 [Two words]
			b1-->b2
			end
			subgraph three
			c1-->c2
			end`)
		const frames = framesOf(result)
		expect(frames.map((frame) => frame.name)).toEqual(['one', 'Two words', 'three'])
		// Frames come first, so they draw behind.
		expect(result.elements.slice(0, 3).every((el) => el.type === 'frame')).toBe(true)
		const frame = (name: string) => frames.find((f) => f.name === name)!
		for (const [name, members] of [
			['one', ['a1', 'a2']],
			['Two words', ['b1', 'b2']],
			['three', ['c1', 'c2']]
		] as const) {
			for (const member of members) expect(encloses(frame(name), shape(result, member))).toBe(true)
		}
		// A node goes to the first subgraph to close that mentions it, as in Mermaid.
		expect(encloses(frame('one'), shape(result, 'c1'))).toBe(false)
		for (let i = 0; i < frames.length; i++) for (let j = i + 1; j < frames.length; j++) expect(overlaps(frames[i], frames[j])).toBe(false)
	})

	test('nested subgraphs are frames inside frames, the outer one first', () => {
		const result = convert(`flowchart LR
			subgraph outer [Outer]
				A --> B
				subgraph inner [Inner]
					C --> D
				end
			end
			X --> A`)
		const [outer, inner] = framesOf(result)
		expect(outer.name).toBe('Outer')
		expect(inner.name).toBe('Inner')
		expect(encloses(outer, inner)).toBe(true)
		expect(encloses(inner, shape(result, 'C'))).toBe(true)
		expect(encloses(outer, shape(result, 'A'))).toBe(true)
		expect(encloses(inner, shape(result, 'A'))).toBe(false)
		expect(encloses(outer, shape(result, 'X'))).toBe(false)
		expect(overlaps(inner, shape(result, 'A'))).toBe(false)
	})

	test('links to a subgraph attach to its first shape, and say so', () => {
		const result = convert(`flowchart TB
			subgraph one
				a1 --> a2
			end
			subgraph two
				b1 --> b2
			end
			subgraph empty
			end
			one --> two
			x --> empty`)
		const textOf = new Map(shapesOf(result).map((el) => [el.id, el.text]))
		const ends = linesOf(result).map((line) => `${textOf.get(line.start!.id)}>${textOf.get(line.end!.id)}`)
		expect(ends.sort()).toEqual(['a1>a2', 'a1>b1', 'b1>b2'])
		// No shape is made for the subgraphs' ids.
		expect(shapesOf(result).map((el) => el.text).sort()).toEqual(['a1', 'a2', 'b1', 'b2', 'x'])
		expect(result.warnings.join(' ')).toContain('attached to its first shape')
		expect(result.warnings.join(' ')).toContain('empty subgraph “empty” was left out')
		expect(framesOf(result)).toHaveLength(3)
	})

	test('frames leave room around what they hold', () => {
		const result = convert('flowchart LR\n  subgraph one\n    A --> B\n  end')
		const [frame] = framesOf(result)
		const held = shapesOf(result)
		const left = Math.min(...held.map((el) => el.x)) - frame.x
		const right = frame.x + frame.w - Math.max(...held.map((el) => el.x + el.w))
		const top = Math.min(...held.map((el) => el.y)) - frame.y
		const bottom = frame.y + frame.h - Math.max(...held.map((el) => el.y + el.h))
		for (const room of [left, right, top, bottom]) expect(room).toBeGreaterThanOrEqual(20)
	})

	test('a node mentioned in two subgraphs belongs to the first to close, as in Mermaid', () => {
		const result = convert('flowchart TD\n  subgraph one\n    a --> b\n  end\n  subgraph two\n    b --> c\n  end')
		const [one, two] = framesOf(result)
		expect(encloses(one, shape(result, 'b'))).toBe(true)
		expect(overlaps(two, shape(result, 'b'))).toBe(false)
		expect(encloses(two, shape(result, 'c'))).toBe(true)
	})

	test('a subgraph direction is ignored, with a warning', () => {
		const result = convert('flowchart TD\n  subgraph s\n    direction LR\n    A --> B\n  end')
		expect(shape(result, 'B').y).toBeGreaterThan(shape(result, 'A').y)
		expect(result.warnings.join(' ')).toContain('direction was ignored')
	})
})

describe('styles', () => {
	test('style, classDef with ::: or class, and classDef default set colours', () => {
		const result = convert(`flowchart TD
			A:::warm --> B --> C
			D
			classDef warm fill:#f96,stroke:#333
			classDef cool fill:#0000ff,color:#ffffff
			classDef default fill:#eeeeee
			class B,D cool
			style D fill:#123456,stroke-width:4px`)
		expect(shape(result, 'A')).toMatchObject({ fill: '#ff9966', stroke: '#333333' })
		expect(shape(result, 'B')).toMatchObject({ fill: '#0000ff', textColor: '#ffffff' })
		expect(shape(result, 'C').fill).toBe('#eeeeee')
		// A node's own style wins over its class.
		expect(shape(result, 'D')).toMatchObject({ fill: '#123456', textColor: '#ffffff' })
		expect(result.warnings.join(' ')).toContain('#rgb or #rrggbb')
	})

	test('colours by name are left out', () => {
		const result = convert('flowchart TD\n  A\n  style A fill:red')
		expect(shape(result, 'A').fill).toBeUndefined()
		expect(result.warnings).toHaveLength(1)
	})
})

describe('reading the code', () => {
	test('comments, ; separators, blank lines, front matter, a code fence and accessibility lines are fine', () => {
		const result = convert(`\`\`\`mermaid
---
title: Example
config:
  look: handDrawn
---
%%{init: {"theme": "dark"}}%%
graph LR;
	accTitle: A title
	accDescr {
		A longer description
		over two lines
	}

	%% a comment
	A-->B;B-->C
\`\`\``)
		expect(shapesOf(result).map((el) => el.text)).toEqual(['A', 'B', 'C'])
		expect(linesOf(result)).toHaveLength(2)
		expect(result.warnings).toEqual([])
		expect(shape(result, 'B').x).toBeGreaterThan(shape(result, 'A').x)
	})

	test('click and linkStyle are left out, with a warning', () => {
		const result = convert('flowchart TD\n  A --> B\n  click A "https://example.com"\n  linkStyle 0 stroke:#f00')
		expect(result.warnings).toContain('Click actions (click) were left out.')
		expect(result.warnings).toContain('Line styles (linkStyle) were left out.')
		expect(linesOf(result)[0].stroke).toBeUndefined()
	})

	test('edge ids and their settings make no shapes', () => {
		const result = convert('flowchart LR\n  A e1@--> B\n  e1@{ animate: true }')
		expect(shapesOf(result)).toHaveLength(2)
		expect(linesOf(result)).toHaveLength(1)
	})

	test('a line that cannot be read is skipped with a warning; the rest still draws', () => {
		const result = convert('flowchart TD\n  A --> B\n  C[unclosed\n  B --> D')
		expect(shapesOf(result).map((el) => el.text).sort()).toEqual(['A', 'B', 'D'])
		expect(result.warnings.join(' ')).toContain('couldn’t be read')
	})

	test('diagrams not supported, empty code, code that isn’t Mermaid and code with no nodes throw a message for the user', () => {
		expect(() => convert('zenuml\n  Alice->Bob: Hi')).toThrow('This kind of Mermaid diagram (zenuml) can’t become shapes yet.')
		expect(() => convert('treemap-beta\n  "A": 1')).toThrow('(treemap-beta)')
		// (Faults in the code are their own kind of error, so the canvas tells them apart from its own bugs.)
		expect(() => convert('graph paper')).toThrow(MermaidError)
		expect(() => convert('')).toThrow('There is no Mermaid code')
		expect(() => convert('A --> B')).toThrow('This doesn’t look like Mermaid code')
		expect(() => convert('flowchart TD\n  %% nothing yet')).toThrow('This flowchart has no shapes to draw.')
	})

	test('two links between the same shapes are bowed apart, so neither hides the other', () => {
		const result = convert('flowchart LR\n  A -->|go| B\n  B -->|back| A')
		const [there, back] = linesOf(result)
		expect(there.points).toHaveLength(3)
		expect(back.points).toHaveLength(3)
		const middle = (line: PathElement) => ({ x: line.x + line.points[1][0], y: line.y + line.points[1][1] })
		expect(Math.abs(middle(there).y - middle(back).y)).toBeGreaterThan(20)
		expect(there.start!.id).toBe(back.end!.id)
	})

	test('ids are unique even when the random source repeats itself', () => {
		const result = mermaidToElements('flowchart TD\n  A --> B --> C', { x: 0, y: 0 }, measure, () => 0.5)
		const ids = result.elements.map((el) => el.id)
		expect(new Set(ids).size).toBe(ids.length)
	})
})

describe('any flowchart', () => {
	/** Mermaid code for a random flowchart: some nodes in (maybe nested) subgraphs, random links, loops included. */
	function randomFlowchart(random: () => number): { source: string; groups: Map<string, string[]>; nodes: number } {
		const pick = (n: number) => Math.floor(random() * n)
		const nodes = 2 + pick(12)
		const direction = ['TD', 'BT', 'LR', 'RL'][pick(4)]
		const label = (i: number) => {
			const [open, close] = [['[', ']'], ['(', ')'], ['{', '}'], ['((', '))'], ['([', '])']][pick(5)]
			return random() < 0.4 ? `n${i}` : `n${i}${open}n${i} ${'with a label '.repeat(pick(3))}${close}`
		}
		const groupOf = Array.from({ length: nodes }, () => (random() < 0.4 ? pick(3) : -1))
		const nested = random() < 0.5
		const lines = [`flowchart ${direction}`]
		const groups = new Map<string, string[]>()
		const writeGroup = (g: number) => {
			const members = groupOf.flatMap((owner, i) => (owner === g ? [i] : []))
			groups.set(`Group ${g}`, members.map((i) => `n${i}`))
			lines.push(`subgraph g${g} [Group ${g}]`)
			for (const i of members) lines.push(`  ${label(i)}`)
			if (nested && g === 1) writeGroup(2)
			lines.push('end')
		}
		writeGroup(0)
		writeGroup(1)
		if (!nested) writeGroup(2)
		for (let i = 0; i < nodes; i++) if (groupOf[i] === -1) lines.push(label(i))
		const links = pick(nodes * 2)
		for (let k = 0; k < links; k++) lines.push(`n${pick(nodes)} ${['-->', '---', '-.->', '==>', '-->|yes|', '--->'][pick(6)]} n${pick(nodes)}`)
		if (nested) groups.set('Group 1', [...groups.get('Group 1')!, ...groups.get('Group 2')!])
		return { source: lines.join('\n'), groups, nodes }
	}

	test('shapes never overlap, frames hold their shapes and nothing else, and every arrow is attached', () => {
		const random = seeded(2024)
		for (let round = 0; round < 60; round++) {
			const { source, groups, nodes } = randomFlowchart(random)
			const result = convert(source)
			const shapes = shapesOf(result)
			const frames = framesOf(result)
			const where = `\n${source}`
			expect(shapes.length, where).toBe(nodes)
			for (let i = 0; i < shapes.length; i++) {
				for (let j = i + 1; j < shapes.length; j++) expect(overlaps(shapes[i], shapes[j]), where).toBe(false)
			}
			const idOf = (el: BoxElement) => /^n\d+/.exec(el.text!)![0]
			for (const frame of frames) {
				const members = groups.get(frame.name!)!
				for (const el of shapes) {
					const id = idOf(el)
					expect(members.includes(id) ? encloses(frame, el) : !overlaps(frame, el), `${frame.name} / ${id}${where}`).toBe(true)
				}
				for (const other of frames) {
					if (other === frame) continue
					const nestedIn = encloses(frame, other) || encloses(other, frame)
					expect(nestedIn || !overlaps(frame, other), `${frame.name} / ${other.name}${where}`).toBe(true)
				}
				expect(result.elements.indexOf(frame)).toBeLessThan(result.elements.findIndex((el) => el.type !== 'frame'))
			}
			const ids = new Set(shapes.map((el) => el.id))
			for (const line of linesOf(result)) {
				expect(ids.has(line.start!.id), where).toBe(true)
				expect(ids.has(line.end!.id), where).toBe(true)
				for (const value of [line.x, line.y, ...line.points.flat()]) expect(Number.isFinite(value), where).toBe(true)
			}
		}
	})
})

describe('every kind of diagram', () => {
	/** A small example of each kind the canvas draws, by its header. */
	const examples: Record<string, string> = {
		flowchart: 'flowchart LR\n  A --> B',
		sequence: 'sequenceDiagram\n  Alice->>Bob: Hi\n  Bob-->>Alice: Hello',
		class: 'classDiagram\n  Animal <|-- Duck\n  Animal : +int age',
		state: 'stateDiagram-v2\n  [*] --> Still\n  Still --> Moving\n  Moving --> [*]',
		er: 'erDiagram\n  CUSTOMER ||--o{ ORDER : places',
		mindmap: 'mindmap\n  Root\n    Idea',
		ishikawa: 'ishikawa-beta\n  Blurry photo\n  Process\n    Out of focus',
		gantt: 'gantt\n  dateFormat YYYY-MM-DD\n  section A\n  Task :a1, 2024-01-01, 3d\n  Next :after a1, 2d',
		pie: 'pie title Pets\n  "Dogs" : 3\n  "Cats" : 2',
		journey: 'journey\n  title Day\n  section Work\n    Make tea: 5: Me\n    Do work: 1: Me',
		timeline: 'timeline\n  title History\n  2002 : LinkedIn\n  2004 : Facebook',
		git: 'gitGraph\n  commit\n  branch develop\n  commit\n  checkout main\n  merge develop',
		requirement: 'requirementDiagram\n  requirement r {\n    id: 1\n    text: t\n  }\n  element e {\n    type: sim\n  }\n  e - satisfies -> r',
		c4: 'C4Context\n  Person(a, "Customer")\n  System(b, "Bank")\n  Rel(a, b, "Uses")',
		quadrant: 'quadrantChart\n  x-axis Low --> High\n  y-axis Low --> High\n  Point A: [0.3, 0.6]',
		xychart: 'xychart-beta\n  x-axis [a, b]\n  bar [1, 2]',
		kanban: 'kanban\n  Todo\n    [Write docs]\n  Done\n    [Ship]',
		block: 'block-beta\n  columns 2\n  a b\n  a --> b',
		architecture: 'architecture-beta\n  service db(database)[Database]\n  service server(server)[Server]\n  db:L -- R:server',
		packet: 'packet-beta\n  0-15: "Source Port"\n  16-31: "Destination Port"',
		sankey: 'sankey-beta\n  A,B,10\n  B,C,5'
	}

	test('each becomes elements: frames, then shapes, then lines, every attached end on a shape made with them', () => {
		for (const [kind, code] of Object.entries(examples)) {
			const result = convert(code)
			expect(result.elements.length, kind).toBeGreaterThan(0)
			const rank = (el: DrawingElement) => (el.type === 'frame' ? 0 : isPath(el) ? 2 : 1)
			const ranks = result.elements.map(rank)
			expect(ranks, kind).toEqual([...ranks].sort((a, b) => a - b))
			const shapes = new Set(result.elements.filter((el) => isBox(el) && el.type !== 'frame').map((el) => el.id))
			for (const line of linesOf(result)) {
				for (const end of [line.start, line.end]) if (end) expect(shapes.has(end.id), kind).toBe(true)
			}
			const ids = result.elements.map((el) => el.id)
			expect(new Set(ids).size, kind).toBe(ids.length)
		}
	})

	test('a fenced block with front matter works for any kind', () => {
		const result = convert('```mermaid\n---\ntitle: Pets\n---\npie\n  "Dogs" : 3\n```')
		expect(result.elements.map((el) => el.type)).toEqual(['chart'])
	})
})

describe('isMermaidCode', () => {
	test('true for each supported kind’s header with code after it, after comments and front matter', () => {
		for (const code of [
			'flowchart LR\n  A --> B',
			'graph TD;A-->B\nB-->C',
			'graph\n  A --> B',
			'sequenceDiagram\n  Alice->>Bob: Hi',
			'classDiagram-v2\n  A <|-- B',
			'stateDiagram\n  [*] --> A',
			'erDiagram\n  A ||--o{ B : has',
			'mindmap\nRoot\n  Idea',
			'ishikawa-beta\n  Effect\n  Cause',
			'ishikawa\n  Effect',
			'fishbone\n  Effect',
			'gantt\n  title Plan',
			'pie showData title Pets\n  "Dogs" : 3',
			'pie\n  "Dogs" : 3',
			'journey\n  title Day',
			'timeline\n  2002 : LinkedIn',
			'timeline TD\n  2002 : LinkedIn',
			'gitGraph\n  commit',
			'gitGraph TB:\n  commit',
			'requirementDiagram\n  requirement r {\n  }',
			'C4Context\n  Person(a, "A")',
			'quadrantChart\n  title Q',
			'xychart-beta horizontal\n  bar [1]',
			'xychart\n  bar [1]',
			'kanban\n  Todo',
			'block-beta\n  a b',
			'architecture-beta\n  service a(server)[A]',
			'packet-beta\n  0-7: "A"',
			'sankey-beta\n  A,B,1',
			'%% a comment\n---\ntitle: T\n---\nflowchart LR\n  A --> B',
			'```mermaid\nsequenceDiagram\n  A->>B: hi\n```'
		]) {
			expect(isMermaidCode(code), code).toBe(true)
		}
	})

	test('false for prose, a header alone, and kinds the canvas can’t draw', () => {
		for (const text of [
			'graph paper is handy',
			'Graph paper\nis handy',
			'timeline for the project\nstarts Monday',
			'Timeline\nMonday: start',
			'journey to the west\nchapter one',
			'pie recipes\napple pie',
			'pie chart of costs\nrent 40%',
			'Mindmap ideas\n- one',
			'Ishikawa diagrams show causes.\nThey look like a fish.',
			'ishikawa\nnot indented under the header',
			'kanban board for the team\ntodo',
			'block party on Saturday\nbring food',
			'packet loss is high\non wifi',
			// (Headers are case-sensitive, as in Mermaid: a capitalised plan is a list, not a flowchart.)
			'Flowchart\nPlan\nBuild\nShip',
			'Graph TD\nA-->B',
			'Fishbone\n    Effect\n    Cause',
			'flowchart',
			'sequenceDiagram',
			'gantt',
			'zenuml\n  A->B: hi',
			'treemap-beta\n  "A": 1',
			'---\nflowchart LR\nA-->B',
			'',
			'A --> B\nB --> C'
		]) {
			expect(isMermaidCode(text), text).toBe(false)
		}
	})
})
