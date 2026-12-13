import { describe, expect, test } from 'bun:test'
import { blockToElements } from './mermaid-block'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { type BoxElement, isBox, isPath, type PathElement } from './model'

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

const convert = (source: string, at = { x: 0, y: 0 }) => blockToElements(source, at, measure, seeded(7))
const shapesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame')
const framesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => el.type === 'frame')
const linesOf = (result: MermaidResult) => result.elements.filter(isPath)
const overlaps = (a: BoxElement, b: BoxElement) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const encloses = (outer: BoxElement, inner: BoxElement) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h
const right = (el: BoxElement) => el.x + el.w
const bottom = (el: BoxElement) => el.y + el.h

/** The shape whose label is `text`. */
function shape(result: MermaidResult, text: string): BoxElement {
	const found = shapesOf(result).filter((el) => el.text === text)
	if (found.length !== 1) throw new Error(`expected one shape labelled ${JSON.stringify(text)}, found ${found.length}`)
	return found[0]
}

/** No two shapes overlap. */
function expectNoOverlaps(result: MermaidResult): void {
	const shapes = shapesOf(result)
	for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) expect(overlaps(shapes[i], shapes[j])).toBe(false)
}

/** Frames first, then shapes, then lines. */
function expectDrawingOrder(result: MermaidResult): void {
	const kinds = result.elements.map((el) => (el.type === 'frame' ? 0 : isPath(el) ? 2 : 1))
	expect(kinds).toEqual([...kinds].sort())
}

/** The introduction example from Mermaid's block diagram page. */
const introExample = `block
columns 1
  db(("DB"))
  blockArrowId6<["&nbsp;&nbsp;&nbsp;"]>(down)
  block:ID
    A
    B["A wide one in the middle"]
    C
  end
  space
  D
  ID --> D
  C --> D
  style B fill:#969,stroke:#333,stroke-width:4px`

describe('the grid', () => {
	test('without columns, blocks go in one row left to right', () => {
		const result = convert('block-beta\n  a b c')
		const [a, b, c] = ['a', 'b', 'c'].map((text) => shape(result, text))
		expect(right(a)).toBeLessThan(b.x)
		expect(right(b)).toBeLessThan(c.x)
		expect(new Set([a.y, b.y, c.y]).size).toBe(1)
	})

	test('columns 3 wraps the fourth block onto a second row, under the first', () => {
		const result = convert('block\n  columns 3\n  a b c d')
		const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((text) => shape(result, text))
		expect(new Set([a.y, b.y, c.y]).size).toBe(1)
		expect(d.y).toBeGreaterThan(bottom(a))
		expect(d.x).toBe(a.x)
		// Every column is as wide as the others.
		expect(new Set([a.w, b.w, c.w, d.w]).size).toBe(1)
	})

	test('a block spans the columns its width says (the docs’ a["A label"] b:2 c:2 d)', () => {
		const result = convert('block\n  columns 3\n  a["A label"] b:2 c:2 d')
		const [a, b, c, d] = ['A label', 'b', 'c', 'd'].map((text) => shape(result, text))
		expect(b.y).toBe(a.y)
		expect(b.x).toBeGreaterThan(right(a))
		// Two columns and the gap between them.
		expect(b.w).toBe(2 * a.w + 16)
		expect(c.x).toBe(a.x)
		expect(c.y).toBeGreaterThan(bottom(a))
		expect(c.w).toBe(b.w)
		expect([d.x, d.y]).toEqual([b.x + a.w + 16, c.y])
		expectNoOverlaps(result)
	})

	test('space leaves empty columns: space:3 between two blocks', () => {
		const result = convert('block\n  ida space:3 idb idc')
		const [a, b, c] = ['ida', 'idb', 'idc'].map((text) => shape(result, text))
		expect(b.x - right(a)).toBe(3 * a.w + 4 * 16)
		expect(c.x - right(b)).toBe(16)
	})

	test('space in a grid keeps its cell empty (the docs’ a space b / c d e)', () => {
		const result = convert('block\n  columns 3\n  a space b\n  c   d   e')
		const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map((text) => shape(result, text))
		expect(b.x).toBe(e.x)
		expect(a.x).toBe(c.x)
		expect(d.x).toBeGreaterThan(right(a))
		expect(right(d)).toBeLessThan(b.x)
	})
})

describe('composite blocks', () => {
	test('a composite is a frame around its own grid (the docs’ dynamic-widths example)', () => {
		const result = convert(`block
  columns 3
  a:3
  block:group1:2
    columns 2
    h i j k
  end
  g
  block:group2:3
    %% columns auto (default)
    l m n o p q r
  end`)
		expect(framesOf(result).map((el) => el.name)).toEqual(['group1', 'group2'])
		const [group1, group2] = framesOf(result)
		const [a, g, h, i, j, k] = ['a', 'g', 'h', 'i', 'j', 'k'].map((text) => shape(result, text))
		for (const inner of [h, i, j, k]) expect(encloses(group1, inner)).toBe(true)
		for (const text of ['l', 'm', 'n', 'o', 'p', 'q', 'r']) expect(encloses(group2, shape(result, text))).toBe(true)
		// group1's own two columns: h i, then j k.
		expect([h.y, j.x]).toEqual([i.y, h.x])
		expect(j.y).toBeGreaterThan(bottom(h))
		// a spans all three columns; group1 two of them, beside g; group2 all three, below.
		expect(a.x).toBe(group1.x)
		expect(right(a)).toBe(right(g))
		expect(g.x).toBeGreaterThan(right(group1))
		expect(group2.y).toBeGreaterThan(bottom(group1))
		expect([group2.x, right(group2)]).toEqual([a.x, right(a)])
		// group2 has no columns, so all seven go in one row.
		expect(new Set(['l', 'm', 'n', 'o', 'p', 'q', 'r'].map((text) => shape(result, text).y)).size).toBe(1)
		expectDrawingOrder(result)
		expectNoOverlaps(result)
		expect(result.warnings).toEqual([])
	})

	test('an anonymous composite stacked in one column (the docs’ “merging blocks” example)', () => {
		const result = convert('block\n  block\n    columns 1\n    a["A label"] b c d\n  end')
		const [frame] = framesOf(result)
		expect(frame.name).toBe('')
		const [a, b, c, d] = ['A label', 'b', 'c', 'd'].map((text) => shape(result, text))
		expect(new Set([a.x, b.x, c.x, d.x]).size).toBe(1)
		expect(a.y).toBeLessThan(b.y)
		expect(c.y).toBeLessThan(d.y)
		for (const inner of [a, b, c, d]) expect(encloses(frame, inner)).toBe(true)
	})

	test('a nested composite frames inside its parent’s, outer first', () => {
		const result = convert('block\n  block:outer["Outer"]\n    block:inner["Inner"]\n      x\n    end\n    y\n  end')
		const [outer, inner] = framesOf(result)
		expect([outer.name, inner.name]).toEqual(['Outer', 'Inner'])
		expect(encloses(outer, inner)).toBe(true)
		expect(encloses(inner, shape(result, 'x'))).toBe(true)
		expect(encloses(inner, shape(result, 'y'))).toBe(false)
	})
})

describe('the docs’ introduction example', () => {
	const result = convert(introExample)

	test('blocks stack in one column, the composite’s three side by side', () => {
		const [db, arrowBlock, a, b, c, d] = ['DB', '↓', 'A', 'A wide one in the middle', 'C', 'D'].map((text) => shape(result, text))
		expect(db.type).toBe('ellipse')
		expect(db.w).toBe(db.h)
		expect(arrowBlock.y).toBeGreaterThan(bottom(db))
		const [id] = framesOf(result)
		expect(id.name).toBe('ID')
		expect(id.y).toBeGreaterThan(bottom(arrowBlock))
		for (const inner of [a, b, c]) expect(encloses(id, inner)).toBe(true)
		expect(new Set([a.y, b.y, c.y]).size).toBe(1)
		// The space keeps a row empty between the composite and D.
		expect(d.y - bottom(id)).toBeGreaterThan(44)
		expectNoOverlaps(result)
		expectDrawingOrder(result)
	})

	test('a link to a block is attached; one from a composite ends at its frame', () => {
		const c = shape(result, 'C')
		const d = shape(result, 'D')
		const [id] = framesOf(result)
		const lines = linesOf(result)
		expect(lines).toHaveLength(2)
		const fromFrame = lines.find((line) => !line.start)!
		expect(fromFrame.end?.id).toBe(d.id)
		expect(fromFrame.type).toBe('arrow')
		expect(fromFrame.y).toBeGreaterThanOrEqual(bottom(id))
		const fromC = lines.find((line) => line.start?.id === c.id)!
		expect([fromC.end?.id, fromC.endHead]).toEqual([d.id, 'arrow'])
	})

	test('style colours the block; what can’t be carried over is said', () => {
		expect(shape(result, 'A wide one in the middle')).toMatchObject({ fill: '#996699', stroke: '#333333' })
		expect(result.warnings).toEqual([
			'Only fill, line and text colours written as #rgb or #rrggbb were carried over from Mermaid’s styles.',
			'Block arrows were drawn as rectangles with an arrow sign (→) in their label.',
			'Links to or from a composite block end at its frame without being attached to it, since frames don’t hold arrows.'
		])
	})
})

describe('shapes, links and styles', () => {
	test('each bracket form becomes its shape, the nearest one where the canvas has none', () => {
		const result = convert(`block
  columns 4
  r1("Round") s1(["Stadium"]) sub[["Sub"]] cyl[("Database")]
  c1(("Circle")) d1{"Diamond"} h1{{"Hexagon"}} a1>"Flag"]
  p1[/"Lean"/] t1[/"Christmas"\\] dc((("Double")))`)
		expect(shape(result, 'Round')).toMatchObject({ type: 'rectangle', radius: 12 })
		expect(shape(result, 'Stadium')).toMatchObject({ type: 'rectangle', radius: 999 })
		expect(shape(result, 'Circle').type).toBe('ellipse')
		expect(shape(result, 'Diamond').type).toBe('diamond')
		expect(shape(result, 'Double').type).toBe('ellipse')
		for (const text of ['Sub', 'Database', 'Hexagon', 'Flag', 'Lean', 'Christmas']) expect(shape(result, text).type).toBe('rectangle')
		expect(result.warnings).toEqual([
			'Shapes the canvas has no match for were drawn as the nearest one: subroutine (sub) as a rectangle, database (cyl) as a rectangle, hexagon (h1) as a rectangle, asymmetric (a1) as a rectangle, parallelogram (p1) as a rectangle, trapezoid (t1) as a rectangle, double circle (dc) as a circle.'
		])
		expectNoOverlaps(result)
	})

	test('block arrows become rectangles with arrow signs (the docs’ business process example)', () => {
		const result = convert(`block
  columns 3
  Start(("Start")) space:2
  down<[" "]>(down) space:2
  Decision{{"Make Decision"}} right<["Yes"]>(right) Process1["Process A"]
  downAgain<["No"]>(down) space r3<["Done"]>(down)
  Process2["Process B"] r2<["Done"]>(right) End(("End"))

  style Start fill:#969;
  style End fill:#696;`)
		for (const text of ['↓', 'Yes →', 'No ↓', 'Done ↓', 'Done →']) expect(shape(result, text).type).toBe('rectangle')
		const yes = shape(result, 'Yes →')
		const decision = shape(result, 'Make Decision')
		const processA = shape(result, 'Process A')
		expect(yes.y + yes.h / 2).toBe(decision.y + decision.h / 2)
		expect(yes.x).toBeGreaterThan(right(decision))
		expect(processA.x).toBeGreaterThan(right(yes))
		expect(shape(result, 'Start').fill).toBe('#996699')
		expect(shape(result, 'End').fill).toBe('#669966')
		expectNoOverlaps(result)
	})

	test('every way of writing a block arrow’s directions shows its signs', () => {
		const result = convert('block\n  a<["Label"]>(left) b<["Label"]>(up) c<["Label"]>(x) d<["Label"]>(y) e<["Label"]>(x, down)')
		expect(shapesOf(result).map((el) => el.text)).toEqual(['Label ←', 'Label ↑', 'Label ↔', 'Label ↕', 'Label ↔↓'])
	})

	test('links: arrows, labels and line kinds, each attached to its blocks', () => {
		const result = convert(`block
  A space:2 B space C space D
  A-- "X" -->B
  B --- C
  C -.-> D
  D ==> A`)
		const [a, b, c, d] = ['A', 'B', 'C', 'D'].map((text) => shape(result, text))
		const link = (from: BoxElement, to: BoxElement): PathElement => linesOf(result).find((line) => line.start?.id === from.id && line.end?.id === to.id)!
		expect(link(a, b)).toMatchObject({ type: 'arrow', text: 'X', endHead: 'arrow' })
		expect(link(b, c).type).toBe('line')
		expect(link(c, d)).toMatchObject({ type: 'arrow', strokeStyle: 'dashed' })
		expect(link(d, a)).toMatchObject({ type: 'arrow', strokeWidth: 4 })
		expect(linesOf(result)).toHaveLength(4)
	})

	test('a block written again keeps its place and takes its new label (the docs’ style example)', () => {
		const result = convert(`block
  id1 space id2
  id1("Start")-->id2("Stop")
  style id1 fill:#636,stroke:#333,stroke-width:4px
  style id2 fill:#bbf,stroke:#f66,stroke-width:2px,color:#fff,stroke-dasharray: 5 5`)
		expect(shapesOf(result)).toHaveLength(2)
		const start = shape(result, 'Start')
		const stop = shape(result, 'Stop')
		expect(start).toMatchObject({ radius: 12, fill: '#663366' })
		expect(stop).toMatchObject({ fill: '#bbbbff', stroke: '#ff6666', textColor: '#ffffff' })
		expect(stop.x - right(start)).toBeGreaterThan(16)
		expect(linesOf(result)[0]).toMatchObject({ start: { id: start.id }, end: { id: stop.id } })
	})

	test('classDef and class colour blocks; style wins over the class (the docs’ class example)', () => {
		const result = convert(`block
  A space B
  A-->B
  classDef blue fill:#6e6ce6,stroke:#333,stroke-width:4px;
  class A blue
  class B blue
  style B fill:#bbf,stroke:#f66,stroke-width:2px,color:#fff,stroke-dasharray: 5 5`)
		expect(shape(result, 'A')).toMatchObject({ fill: '#6e6ce6', stroke: '#333333' })
		expect(shape(result, 'B')).toMatchObject({ fill: '#bbbbff', stroke: '#ff6666' })
	})

	test('a class line may come before its block; the default class colours blocks without one', () => {
		const result = convert(`block
  class later hot
  classDef hot fill:#f96
  classDef default fill:#eee
  plain later`)
		expect(shape(result, 'later').fill).toBe('#ff9966')
		expect(shape(result, 'plain').fill).toBe('#eeeeee')
	})

	test('several classes at once (the docs’ system architecture example)', () => {
		const result = convert(`block
  columns 3
  Frontend blockArrowId6<[" "]>(right) Backend
  space:2 down<[" "]>(down)
  Disk left<[" "]>(left) Database[("Database")]

  classDef front fill:#696,stroke:#333;
  classDef back fill:#969,stroke:#333;
  class Frontend front
  class Backend,Database back`)
		expect(shape(result, 'Frontend').fill).toBe('#669966')
		expect(shape(result, 'Backend').fill).toBe('#996699')
		expect(shape(result, 'Database').fill).toBe('#996699')
		const down = shape(result, '↓')
		expect(down.y).toBeGreaterThan(bottom(shape(result, 'Backend')))
		expect(down.x).toBeGreaterThan(shape(result, 'Backend').x - 1)
		expectNoOverlaps(result)
	})

	test('labels are shown as written; a Markdown string stays Markdown', () => {
		const result = convert('block\n  a["List<int> *x*"] b["`**bold**`"]')
		expect(shapesOf(result).map((el) => el.text)).toEqual(['List\\<int\\> \\*x\\*', '**bold**'])
	})

	test('everything is placed from `at`', () => {
		const result = convert('block\n  a b', { x: 300, y: 200 })
		expect(Math.min(...shapesOf(result).map((el) => el.x))).toBe(300)
		expect(Math.min(...shapesOf(result).map((el) => el.y))).toBe(200)
	})
})

describe('faulty code', () => {
	test('a line it can’t read is skipped, the rest drawn', () => {
		const result = convert('block\n  a["unclosed\n  b c\n  columns 2\n  --> d')
		expect(result.warnings).toEqual(['A line that couldn’t be read was skipped: "a["unclosed".', 'A line that couldn’t be read was skipped: "--> d".'])
		expect(shapesOf(result).map((el) => el.text)).toEqual(['b', 'c'])
	})

	test('line breaks mean nothing: a link on the next line continues the statement', () => {
		const result = convert('block\n  b c\n  --> d')
		const [c, d] = ['c', 'd'].map((text) => shape(result, text))
		expect(linesOf(result)).toHaveLength(1)
		expect(linesOf(result)[0]).toMatchObject({ start: { id: c.id }, end: { id: d.id } })
	})

	test('an “end” too many and an unclosed composite are said', () => {
		expect(convert('block\n  a\n  end').warnings).toEqual(['An “end” with no composite block open was skipped.'])
		const result = convert('block\n  block:g\n    a')
		expect(result.warnings).toEqual(['A composite block wasn’t closed with “end”; it was closed at the end of the code.'])
		expect(encloses(framesOf(result)[0], shape(result, 'a'))).toBe(true)
	})

	test('code with no blocks, or that isn’t a block diagram, is refused', () => {
		expect(() => convert('block-beta')).toThrow('This block diagram has no blocks to draw.')
		expect(() => convert('block\n  columns 3\n  space')).toThrow(MermaidError)
		expect(() => convert('blocks\n  a')).toThrow(MermaidError)
	})
})
