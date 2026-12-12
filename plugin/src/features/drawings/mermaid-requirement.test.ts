import { describe, expect, test } from 'bun:test'
import type { Rect } from './geometry'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { requirementToElements } from './mermaid-requirement'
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

const convert = (source: string) => requirementToElements(source, { x: 0, y: 0 }, measure, seeded(7))
const shapesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame')
const linesOf = (result: MermaidResult) => result.elements.filter(isPath)
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** The box whose bold name line is `**name**`. */
function block(result: MermaidResult, name: string): BoxElement {
	const found = shapesOf(result).filter((el) => el.text?.split('\n').includes(`**${name}**`))
	if (found.length !== 1) throw new Error(`expected one box named ${JSON.stringify(name)}, found ${found.length}`)
	return found[0]
}

/** The one arrow from `from` to `to`. */
function link(result: MermaidResult, from: BoxElement, to: BoxElement): PathElement {
	const found = linesOf(result).filter((el) => el.start?.id === from.id && el.end?.id === to.id)
	expect(found).toHaveLength(1)
	return found[0]
}

/** Shapes then lines; no two shapes overlap; every line attached at both ends to a shape. */
function expectWellFormed(result: MermaidResult): void {
	const kinds = result.elements.map((el) => (isPath(el) ? 1 : 0))
	expect(kinds).toEqual([...kinds].sort())
	const shapes = shapesOf(result)
	for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) expect(overlaps(shapes[i], shapes[j])).toBe(false)
	const ids = new Set(shapes.map((el) => el.id))
	for (const line of linesOf(result)) {
		expect(ids.has(line.start!.id)).toBe(true)
		expect(ids.has(line.end!.id)).toBe(true)
	}
}

describe('the docs’ larger example', () => {
	const result = convert(`requirementDiagram

    requirement test_req {
    id: 1
    text: the test text.
    risk: high
    verifymethod: test
    }

    functionalRequirement test_req2 {
    id: 1.1
    text: the second test text.
    risk: low
    verifymethod: inspection
    }

    performanceRequirement test_req3 {
    id: 1.2
    text: the third test text.
    risk: medium
    verifymethod: demonstration
    }

    interfaceRequirement test_req4 {
    id: 1.2.1
    text: the fourth test text.
    risk: medium
    verifymethod: analysis
    }

    physicalRequirement test_req5 {
    id: 1.2.2
    text: the fifth test text.
    risk: medium
    verifymethod: analysis
    }

    designConstraint test_req6 {
    id: 1.2.3
    text: the sixth test text.
    risk: medium
    verifymethod: analysis
    }

    element test_entity {
    type: simulation
    }

    element test_entity2 {
    type: word doc
    docRef: reqs/test_entity
    }

    element test_entity3 {
    type: "test suite"
    docRef: github.com/all_the_tests
    }

    test_entity - satisfies -> test_req2
    test_req - traces -> test_req2
    test_req - contains -> test_req3
    test_req3 - contains -> test_req4
    test_req4 - derives -> test_req5
    test_req5 - refines -> test_req6
    test_entity3 - verifies -> test_req5
    test_req <- copies - test_entity2`)

	test('each requirement is a box: its kind, its name in bold, then its fields, left-aligned', () => {
		const first = block(result, 'test\\_req')
		expect(first.text).toBe('«Requirement»\n**test\\_req**\n\nID: 1\nText: the test text.\nRisk: High\nVerification: Test')
		expect(first.align).toBe('left')
		expect(first.type).toBe('rectangle')
		const kinds: [string, string][] = [
			['test\\_req2', 'Functional Requirement'],
			['test\\_req3', 'Performance Requirement'],
			['test\\_req4', 'Interface Requirement'],
			['test\\_req5', 'Physical Requirement'],
			['test\\_req6', 'Design Constraint']
		]
		for (const [name, kind] of kinds) expect(block(result, name).text!.startsWith(`«${kind}»\n`)).toBe(true)
		expect(block(result, 'test\\_req2').text).toContain('Risk: Low\nVerification: Inspection')
	})

	test('each element shows its type and document reference', () => {
		expect(block(result, 'test\\_entity').text).toBe('«Element»\n**test\\_entity**\n\nType: simulation')
		expect(block(result, 'test\\_entity2').text).toBe('«Element»\n**test\\_entity2**\n\nType: word doc\nDoc Ref: reqs/test\\_entity')
		expect(block(result, 'test\\_entity3').text).toBe('«Element»\n**test\\_entity3**\n\nType: test suite\nDoc Ref: github.com/all\\_the\\_tests')
	})

	test('relationships are dashed arrows to their destination, labelled with their kind', () => {
		const satisfies = link(result, block(result, 'test\\_entity'), block(result, 'test\\_req2'))
		expect([satisfies.type, satisfies.endHead, satisfies.startHead, satisfies.strokeStyle, satisfies.text]).toEqual(['arrow', 'arrow', undefined, 'dashed', '«satisfies»'])
		expect(link(result, block(result, 'test\\_req'), block(result, 'test\\_req2')).text).toBe('«traces»')
		expect(link(result, block(result, 'test\\_req4'), block(result, 'test\\_req5')).text).toBe('«derives»')
		expect(link(result, block(result, 'test\\_req5'), block(result, 'test\\_req6')).text).toBe('«refines»')
		expect(link(result, block(result, 'test\\_entity3'), block(result, 'test\\_req5')).text).toBe('«verifies»')
	})

	test('a backward relationship runs from its source to its destination', () => {
		const copies = link(result, block(result, 'test\\_entity2'), block(result, 'test\\_req'))
		expect([copies.text, copies.endHead]).toEqual(['«copies»', 'arrow'])
	})

	test('contains is a solid line marked at the container, and the mark’s stand-in is named', () => {
		const contains = link(result, block(result, 'test\\_req'), block(result, 'test\\_req3'))
		expect([contains.startHead, contains.endHead, contains.strokeStyle, contains.text]).toEqual(['circle-open', undefined, undefined, '«contains»'])
		expect(result.warnings).toEqual(['The “contains” mark (a circle with a plus) was drawn as an open circle at the container’s end.'])
	})

	test('is well formed', () => {
		expectWellFormed(result)
		expect(shapesOf(result)).toHaveLength(9)
		expect(linesOf(result)).toHaveLength(8)
	})
})

describe('the rest', () => {
	test('quoted text keeps its Markdown; unquoted text reads as written, a semicolon included', () => {
		const result = convert(`requirementDiagram

requirement "__test_req__" {
    id: 1
    text: "*italicized text* **bold text**"
    risk: high
    verifymethod: test
}
element e {
    type: a; b
}`)
		const [first] = shapesOf(result)
		expect(first.text).toBe('«Requirement»\n__test_req__\n\nID: 1\nText: *italicized text* **bold text**\nRisk: High\nVerification: Test')
		expect(block(result, 'e').text).toBe('«Element»\n**e**\n\nType: a; b')
	})

	test('direction sets the flow', () => {
		const result = convert(`requirementDiagram
direction LR
requirement test_req {
    id: 1
}
element test_entity {
    type: simulation
}
test_entity - satisfies -> test_req`)
		expect(block(result, 'test\\_req').x).toBeGreaterThan(block(result, 'test\\_entity').x)
	})

	test('style, classDef with class or :::, and default set colours; named colours are left out', () => {
		const result = convert(`requirementDiagram

requirement test_req:::important {
    id: 1
    text: "class styling example"
    risk: low
    verifymethod: test
}
element test_entity {
    type: simulation
}
element test_elem {
}
element other {
}
test_elem:::myClass
classDef important fill:#f96,stroke:#333,stroke-width:4px
classDef myClass fill:#0f0
classDef default fill:#abc
class other important
style test_entity fill:#f9f,stroke:#333, color: blue`)
		expect(block(result, 'test\\_req').fill).toBe('#ff9966')
		expect(block(result, 'test\\_req').stroke).toBe('#333333')
		expect(block(result, 'test\\_entity').fill).toBe('#ff99ff')
		expect(block(result, 'test\\_elem').fill).toBe('#00ff00')
		expect(block(result, 'other').fill).toBe('#ff9966')
		expect(block(result, 'other').text).toBe('«Element»\n**other**')
		expect(result.warnings).toEqual(['Only fill, line and text colours written as #rgb or #rrggbb were carried over from Mermaid’s styles.'])
	})

	test('a relationship to an undefined name still draws it; bad lines and unknown fields are skipped with a warning', () => {
		const result = convert(`requirementDiagram
title My requirements
element e {
    type: thing
    colour: red
}
e - satisfies -> ghost
e - befriends -> ghost
}`)
		link(result, block(result, 'e'), block(result, 'ghost'))
		expect(result.warnings).toEqual(['A line that couldn’t be read was skipped: "colour: red".', 'A line that couldn’t be read was skipped: "e - befriends -> ghost".', 'A line that couldn’t be read was skipped: "}".'])
	})

	test('other code, empty code and code without blocks throw a message for the user', () => {
		expect(() => convert('flowchart TD\n  A --> B')).toThrow(MermaidError)
		expect(() => convert('')).toThrow(MermaidError)
		expect(() => convert('requirementDiagram\n  direction LR')).toThrow('This requirement diagram has no requirements or elements to draw.')
	})
})
