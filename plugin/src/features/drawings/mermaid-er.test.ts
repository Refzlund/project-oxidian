import { describe, expect, test } from 'bun:test'
import type { Rect } from './geometry'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { erToElements } from './mermaid-er'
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

const convert = (source: string) => erToElements(source, { x: 0, y: 0 }, measure, seeded(7))
const shapesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame')
const framesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => el.type === 'frame')
const linesOf = (result: MermaidResult) => result.elements.filter(isPath)
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const encloses = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

/** The entity box whose first line (its bold name) is `**name**`. */
function entity(result: MermaidResult, name: string): BoxElement {
	const found = shapesOf(result).filter((el) => el.text?.split('\n')[0] === `**${name}**`)
	if (found.length !== 1) throw new Error(`expected one entity named ${JSON.stringify(name)}, found ${found.length}`)
	return found[0]
}

/** The lines from `from` to `to`. */
const linksBetween = (result: MermaidResult, from: BoxElement, to: BoxElement) => linesOf(result).filter((el) => el.start?.id === from.id && el.end?.id === to.id)

/** The one line from `from` to `to`. */
function link(result: MermaidResult, from: BoxElement, to: BoxElement): PathElement {
	const found = linksBetween(result, from, to)
	expect(found).toHaveLength(1)
	return found[0]
}

/** Frames first, then shapes, then lines; no two shapes overlap; every line attached at both ends to a shape. */
function expectWellFormed(result: MermaidResult): void {
	const kinds = result.elements.map((el) => (el.type === 'frame' ? 0 : isPath(el) ? 2 : 1))
	expect(kinds).toEqual([...kinds].sort())
	const shapes = shapesOf(result)
	for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) expect(overlaps(shapes[i], shapes[j])).toBe(false)
	const ids = new Set(shapes.map((el) => el.id))
	for (const line of linesOf(result)) {
		expect(ids.has(line.start!.id)).toBe(true)
		expect(ids.has(line.end!.id)).toBe(true)
	}
}

describe('the docs’ order example', () => {
	const result = convert(`---
title: Order example
---
erDiagram
    CUSTOMER ||--o{ ORDER : places
    ORDER ||--|{ LINE-ITEM : contains
    CUSTOMER }|..|{ DELIVERY-ADDRESS : uses`)

	test('each entity is a box with its name in bold; relationships carry crow’s-foot ends and their labels', () => {
		const customer = entity(result, 'CUSTOMER')
		expect(customer.type).toBe('rectangle')
		const places = link(result, customer, entity(result, 'ORDER'))
		expect([places.startHead, places.endHead, places.text, places.strokeStyle]).toEqual(['one', 'zero-many', 'places', undefined])
		const contains = link(result, entity(result, 'ORDER'), entity(result, 'LINE-ITEM'))
		expect([contains.startHead, contains.endHead]).toEqual(['one', 'one-many'])
		expect(contains.text).toBe('contains')
	})

	test('a non-identifying relationship (..) is dashed', () => {
		const uses = link(result, entity(result, 'CUSTOMER'), entity(result, 'DELIVERY-ADDRESS'))
		expect([uses.startHead, uses.endHead, uses.strokeStyle]).toEqual(['one-many', 'one-many', 'dashed'])
	})

	test('is well formed, with nothing to warn about', () => {
		expectWellFormed(result)
		expect(shapesOf(result)).toHaveLength(4)
		expect(result.warnings).toEqual([])
	})
})

describe('attributes', () => {
	test('the docs’ keys-and-comments example: type and name, keys, the comment in italics, left-aligned', () => {
		const result = convert(`erDiagram
    CAR ||--o{ NAMED-DRIVER : allows
    CAR {
        string registrationNumber PK
        string make
        string model
        string[] parts
    }
    PERSON ||--o{ NAMED-DRIVER : is
    PERSON {
        string driversLicense PK "The license #"
        string(99) firstName "Only 99 characters are allowed"
        string lastName
        string phone UK
        int age
    }
    NAMED-DRIVER {
        string carRegistrationNumber PK, FK
        string driverLicence PK,FK
    }
    MANUFACTURER only one to zero or more CAR : makes`)
		const car = entity(result, 'CAR')
		expect(car.text).toBe('**CAR**\n\nstring registrationNumber PK\nstring make\nstring model\nstring\\[\\] parts')
		expect(car.align).toBe('left')
		expect(entity(result, 'PERSON').text).toBe(
			'**PERSON**\n\nstring driversLicense PK *The license \\#*\nstring(99) firstName *Only 99 characters are allowed*\nstring lastName\nstring phone UK\nint age'
		)
		expect(entity(result, 'NAMED-DRIVER').text).toBe('**NAMED-DRIVER**\n\nstring carRegistrationNumber PK, FK\nstring driverLicence PK, FK')
		const makes = link(result, entity(result, 'MANUFACTURER'), car)
		expect([makes.startHead, makes.endHead, makes.strokeStyle]).toEqual(['one', 'zero-many', undefined])
		expect(entity(result, 'MANUFACTURER').align).toBeUndefined()
		expectWellFormed(result)
		expect(result.warnings).toEqual([])
	})

	test('aliases show instead of the name; optional types and starred keys read as written', () => {
		const result = convert(`erDiagram
    p[Person] {
        string firstName
        string? middleName
        string *id
    }
    a["Customer Account"] {
        string email
    }
    p ||--o| a : has`)
		expect(entity(result, 'Person').text).toBe('**Person**\n\nstring firstName\nstring? middleName\nstring \\*id')
		const has = link(result, entity(result, 'Person'), entity(result, 'Customer Account'))
		expect([has.startHead, has.endHead]).toEqual(['one', 'zero-one'])
	})

	test('an attribute line that can’t be read is skipped with a warning; the entity still draws', () => {
		const result = convert('erDiagram\n  CAR {\n    string make\n    lonely\n  }')
		expect(entity(result, 'CAR').text).toBe('**CAR**\n\nstring make')
		expect(result.warnings).toEqual(['A line that couldn’t be read was skipped: "lonely".'])
	})
})

describe('relationships', () => {
	test('every cardinality, by symbol or by word, either side, gets its end', () => {
		const result = convert(`erDiagram
    A |o--o| B : zero or one
    C ||--|| D : exactly one
    E }o--o{ F : zero or more
    G }|--|{ H : one or more
    CAR 1 to zero or more NAMED-DRIVER : allows
    PERSON many(0) optionally to 0+ NAMED-DRIVER : is
    I one or zero to one or many J : words
    K many(1) .- 1+ L : more
    M zero or many -. only one N : last
    id1||--||id2 : tight`)
		const expected: [string, string, string, string, boolean][] = [
			['A', 'B', 'zero-one', 'zero-one', false],
			['C', 'D', 'one', 'one', false],
			['E', 'F', 'zero-many', 'zero-many', false],
			['G', 'H', 'one-many', 'one-many', false],
			['CAR', 'NAMED-DRIVER', 'one', 'zero-many', false],
			['PERSON', 'NAMED-DRIVER', 'zero-many', 'zero-many', true],
			['I', 'J', 'zero-one', 'one-many', false],
			['K', 'L', 'one-many', 'one-many', true],
			['M', 'N', 'zero-many', 'one', true],
			['id1', 'id2', 'one', 'one', false]
		]
		for (const [from, to, start, end, dashed] of expected) {
			const line = link(result, entity(result, from), entity(result, to))
			expect([line.startHead, line.endHead]).toEqual([start, end] as PathElement['startHead'][])
			expect(line.strokeStyle).toBe(dashed ? 'dashed' : undefined)
		}
		expect(result.warnings).toEqual([])
	})

	test('a quoted label and a quoted entity name read as written; a quoted name keeps its Markdown', () => {
		const result = convert('erDiagram\n  PRODUCT ||--o{ LINE_ITEM : "appears in"\n  "This **is** _Markdown_"\n  "This ❤ Unicode"')
		expect(link(result, entity(result, 'PRODUCT'), entity(result, 'LINE\\_ITEM')).text).toBe('appears in')
		shapesOf(result).find((el) => el.text === 'This **is** _Markdown_')!
		entity(result, 'This ❤ Unicode')
	})

	test('two relationships between the same entities bow apart instead of lying on top of each other', () => {
		const result = convert('erDiagram\n  PERSON ||--o{ NAMED-DRIVER : is\n  PERSON }o..o{ NAMED-DRIVER : is')
		const [first, second] = linksBetween(result, entity(result, 'PERSON'), entity(result, 'NAMED-DRIVER'))
		expect(first.points).toHaveLength(3)
		const middle = (line: PathElement) => ({ x: line.x + line.points[1][0], y: line.y + line.points[1][1] })
		expect(Math.hypot(middle(first).x - middle(second).x, middle(first).y - middle(second).y)).toBeGreaterThanOrEqual(30)
		expect(first.labelAt).not.toBe(second.labelAt)
	})
})

describe('subgraphs, direction and styles', () => {
	test('each subgraph is a frame around its entities, nested ones inside', () => {
		const result = convert(`erDiagram
    subgraph title1
        CUSTOMER
        CUSTOMER {
            string name
        }
    end
    subgraph id2 [Second title]
        CAR ||--o{ NAMED-DRIVER : allows
        subgraph "Third one"
            PERSON
        end
    end`)
		const [first, second, third] = framesOf(result)
		expect(framesOf(result).map((frame) => frame.name)).toEqual(['title1', 'Second title', 'Third one'])
		expect(encloses(first, entity(result, 'CUSTOMER'))).toBe(true)
		expect(encloses(second, entity(result, 'CAR'))).toBe(true)
		expect(encloses(second, third)).toBe(true)
		expect(encloses(third, entity(result, 'PERSON'))).toBe(true)
		expect(encloses(third, entity(result, 'CAR'))).toBe(false)
		expectWellFormed(result)
	})

	test('relationships to a subgraph attach to its first entity, and say so', () => {
		const result = convert(`erDiagram
    subgraph title1
        A1 ||--|| A2 : links
    end
    subgraph title2
        B1 ||--|| B2 : links
    end
    title1 ||--|| title2 : links`)
		link(result, entity(result, 'A1'), entity(result, 'B1'))
		expect(shapesOf(result)).toHaveLength(4)
		expect(result.warnings).toEqual(['Relationships to or from a subgraph (title1, title2) were attached to its first entity, since frames don’t hold lines.'])
	})

	test('direction sets the flow; a subgraph’s own is ignored with a warning', () => {
		const result = convert('erDiagram\n  direction LR\n  subgraph S\n    direction TB\n    A ||--|| B : x\n  end')
		expect(entity(result, 'B').x).toBeGreaterThan(entity(result, 'A').x)
		expect(result.warnings).toEqual(['A subgraph’s own direction was ignored: the whole diagram flows one way.'])
	})

	test('style, classDef with ::: or class, and classDef default set colours', () => {
		const result = convert(`erDiagram
    PERSON:::foo ||--|| CAR : owns
    PERSON o{--|| HOUSE:::bar : has
    BOAT
    TRAIN
    style CAR fill:#f9f,stroke:#333,stroke-width:4px
    class BOAT,TRAIN foobar
    classDef default fill:#abc
    classDef foo stroke:#f00
    classDef bar stroke:#0f0
    classDef foobar stroke:#00f`)
		expect(entity(result, 'PERSON').stroke).toBe('#ff0000')
		expect(entity(result, 'HOUSE').stroke).toBe('#00ff00')
		expect(entity(result, 'BOAT').stroke).toBe('#0000ff')
		expect(entity(result, 'TRAIN').fill).toBeUndefined()
		expect(entity(result, 'CAR').fill).toBe('#ff99ff')
		expect(link(result, entity(result, 'PERSON'), entity(result, 'HOUSE')).startHead).toBe('zero-many')
		expect(result.warnings).toEqual(['Only fill, line and text colours written as #rgb or #rrggbb were carried over from Mermaid’s styles.'])
	})

	test('other code, empty code and code without entities throw a message for the user; bad lines are skipped', () => {
		expect(() => convert('flowchart TD\n  A --> B')).toThrow(MermaidError)
		expect(() => convert('')).toThrow(MermaidError)
		expect(() => convert('erDiagram\n  direction LR')).toThrow('This ER diagram has no entities to draw.')
		const result = convert('erDiagram\n  A ||--|| B : x\n  A ~~ B')
		expect(result.warnings).toEqual(['A line that couldn’t be read was skipped: "A ~~ B".'])
	})
})
