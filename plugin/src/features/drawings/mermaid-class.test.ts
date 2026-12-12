import { describe, expect, test } from 'bun:test'
import type { Rect } from './geometry'
import { classToElements } from './mermaid-class'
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

const convert = (source: string) => classToElements(source, { x: 0, y: 0 }, measure, seeded(7))
const shapesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame')
const framesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => el.type === 'frame')
const linesOf = (result: MermaidResult) => result.elements.filter(isPath)
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const encloses = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

/** The shape whose label starts with `text` (a class box's first line is its bold name). */
function shape(result: MermaidResult, text: string): BoxElement {
	const found = shapesOf(result).filter((el) => el.text === text || el.text?.startsWith(`${text}\n`))
	if (found.length !== 1) throw new Error(`expected one shape labelled ${JSON.stringify(text)}, found ${found.length}`)
	return found[0]
}

/** The one line or arrow from `from` to `to`. */
function link(result: MermaidResult, from: BoxElement, to: BoxElement): PathElement {
	const found = linesOf(result).filter((el) => el.start?.id === from.id && el.end?.id === to.id)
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
	expect(new Set(result.elements.map((el) => el.id)).size).toBe(result.elements.length)
}

describe('the docs’ Animal example', () => {
	const result = convert(`---
title: Animal example
---
classDiagram
    note "From Duck till Zebra"
    Animal <|-- Duck
    note for Duck "can fly<br>can swim<br>can dive<br>can help in debugging"
    Animal <|-- Fish
    Animal <|-- Zebra
    Animal : +int age
    Animal : +String gender
    Animal: +isMammal()
    Animal: +mate()
    class Duck{
        +String beakColor
        +swim()
        +quack()
    }
    class Fish{
        -int sizeInFeet
        -canEat()
    }
    class Zebra{
        +bool is_wild
        +run()
    }`)

	test('each class is one box: bold name, then attributes, then methods, members left-aligned', () => {
		expect(shape(result, '**Animal**').text).toBe('**Animal**\n\n+int age\n+String gender\n\n+isMammal()\n+mate()')
		expect(shape(result, '**Duck**').text).toBe('**Duck**\n\n+String beakColor\n\n+swim()\n+quack()')
		expect(shape(result, '**Fish**').text).toBe('**Fish**\n\n-int sizeInFeet\n\n-canEat()')
		expect(shape(result, '**Zebra**').text).toBe('**Zebra**\n\n+bool is\\_wild\n\n+run()')
		expect(shape(result, '**Animal**').align).toBe('left')
		expect(shape(result, '**Animal**').type).toBe('rectangle')
	})

	test('inheritance is an open triangle at the parent, attached to both classes, parent above', () => {
		const animal = shape(result, '**Animal**')
		for (const child of ['**Duck**', '**Fish**', '**Zebra**']) {
			const arrow = link(result, animal, shape(result, child))
			expect(arrow.type).toBe('arrow')
			expect(arrow.startHead).toBe('triangle-open')
			expect(arrow.endHead).toBeUndefined()
			expect(arrow.strokeStyle).toBeUndefined()
			expect(shape(result, child).y).toBeGreaterThan(animal.y)
		}
	})

	test('notes are tinted boxes; a note for a class joins it with a dashed line without heads', () => {
		const general = shape(result, 'From Duck till Zebra')
		const forDuck = shape(result, 'can fly\ncan swim\ncan dive\ncan help in debugging')
		expect(general.fill).toBe('yellow')
		expect(forDuck.fill).toBe('yellow')
		const line = link(result, forDuck, shape(result, '**Duck**'))
		expect(line.type).toBe('line')
		expect(line.strokeStyle).toBe('dashed')
		expect(linesOf(result)).toHaveLength(4)
	})

	test('is well formed, with nothing to warn about', () => {
		expectWellFormed(result)
		expect(shapesOf(result)).toHaveLength(6)
		expect(result.warnings).toEqual([])
	})
})

describe('relations', () => {
	test('every kind from the docs’ table gets its ends and line', () => {
		const result = convert(`classDiagram
			classA --|> classB : Inheritance
			classC --* classD : Composition
			classE --o classF : Aggregation
			classG --> classH : Association
			classI -- classJ : Link(Solid)
			classK ..> classL : Dependency
			classM ..|> classN : Realization
			classO .. classP : Link(Dashed)`)
		const expected: [string, string, string, string | undefined, boolean, string][] = [
			['classA', 'classB', 'arrow', 'triangle-open', false, 'Inheritance'],
			['classC', 'classD', 'arrow', 'diamond', false, 'Composition'],
			['classE', 'classF', 'arrow', 'diamond-open', false, 'Aggregation'],
			['classG', 'classH', 'arrow', 'arrow', false, 'Association'],
			['classI', 'classJ', 'line', undefined, false, 'Link(Solid)'],
			['classK', 'classL', 'arrow', 'arrow', true, 'Dependency'],
			['classM', 'classN', 'arrow', 'triangle-open', true, 'Realization'],
			['classO', 'classP', 'line', undefined, true, 'Link(Dashed)']
		]
		for (const [from, to, type, head, dashed, label] of expected) {
			const line = link(result, shape(result, `**${from}**`), shape(result, `**${to}**`))
			expect(line.type).toBe(type as PathElement['type'])
			expect(line.endHead).toBe(head as PathElement['endHead'])
			expect(line.startHead).toBeUndefined()
			expect(line.strokeStyle).toBe(dashed ? 'dashed' : undefined)
			expect(line.text).toBe(label)
		}
		expectWellFormed(result)
	})

	test('marks on the left go to the start, and two-way relations get both', () => {
		const result = convert(`classDiagram
			classA <|-- classB
			classC *-- classD
			classE o-- classF
			classG <-- classH
			classK <.. classL
			Animal <|--|> Zebra
			Left *--o Right`)
		expect(link(result, shape(result, '**classA**'), shape(result, '**classB**')).startHead).toBe('triangle-open')
		expect(link(result, shape(result, '**classC**'), shape(result, '**classD**')).startHead).toBe('diamond')
		expect(link(result, shape(result, '**classE**'), shape(result, '**classF**')).startHead).toBe('diamond-open')
		expect(link(result, shape(result, '**classG**'), shape(result, '**classH**')).startHead).toBe('arrow')
		const dependency = link(result, shape(result, '**classK**'), shape(result, '**classL**'))
		expect(dependency.startHead).toBe('arrow')
		expect(dependency.strokeStyle).toBe('dashed')
		const both = link(result, shape(result, '**Animal**'), shape(result, '**Zebra**'))
		expect([both.startHead, both.endHead]).toEqual(['triangle-open', 'triangle-open'])
		const mixed = link(result, shape(result, '**Left**'), shape(result, '**Right**'))
		expect([mixed.startHead, mixed.endHead]).toEqual(['diamond', 'diamond-open'])
	})

	test('an o end stands apart from a name: a class whose name starts with o is no aggregation', () => {
		const result = convert('classDiagram\n  Shop -- order')
		const line = link(result, shape(result, '**Shop**'), shape(result, '**order**'))
		expect(line.type).toBe('line')
		expect(line.endHead).toBeUndefined()
	})

	test('multiplicities go into the label as “start : end”, and say so once', () => {
		const result = convert(`classDiagram
			Customer "1" --> "*" Ticket
			Student "1" --> "1..*" Course
			Galaxy --> "many" Star : Contains`)
		expect(link(result, shape(result, '**Customer**'), shape(result, '**Ticket**')).text).toBe('1 : *')
		expect(link(result, shape(result, '**Student**'), shape(result, '**Course**')).text).toBe('1 : 1..*')
		expect(link(result, shape(result, '**Galaxy**'), shape(result, '**Star**')).text).toBe('Contains\n– : many')
		expect(result.warnings).toEqual(['Multiplicities (such as “1” and “*”) were written into their relation’s label as “start : end”, since a line has one label.'])
	})

	test('a lollipop interface is its name alone, with an open circle where the line meets it', () => {
		const result = convert(`classDiagram
			class Class01 {
				int amount
				draw()
			}
			Class01 --() bar
			Class02 --() bar
			foo ()-- Class01`)
		const bar = shape(result, 'bar')
		expect(bar.type).toBe('text')
		expect(shape(result, 'foo').type).toBe('text')
		const toBar = link(result, shape(result, '**Class01**'), bar)
		expect(toBar.endHead).toBe('circle-open')
		expect(link(result, shape(result, 'foo'), shape(result, '**Class01**')).startHead).toBe('circle-open')
		expect(shape(result, '**Class02**').type).toBe('rectangle')
		expectWellFormed(result)
	})

	test('two relations between the same classes bow apart instead of lying on top of each other', () => {
		const result = convert('classDiagram\n  A --> B : uses\n  B --> A : calls')
		const [first, second] = linesOf(result)
		expect(first.points).toHaveLength(3)
		expect(second.points).toHaveLength(3)
		const middle = (line: PathElement) => ({ x: line.x + line.points[1][0], y: line.y + line.points[1][1] })
		expect(Math.hypot(middle(first).x - middle(second).x, middle(first).y - middle(second).y)).toBeGreaterThanOrEqual(30)
		expect(first.start!.id).toBe(second.end!.id)
	})
})

describe('classes', () => {
	test('the docs’ default example: annotations in guillemets above the name, composition with multiplicities', () => {
		const result = convert(`classDiagram
  class Customer {
    +String name
    +String email
  }
  class Order {
    +String id
    +Date placedAt
    +total() Money
  }
  class LineItem {
    +int quantity
  }
  class Payment {
    <<interface>>
    +authorise() bool
  }
  Customer "1" --> "*" Order : places
  Order "1" *-- "*" LineItem : contains
  Order --> Payment : settled by`)
		expect(shape(result, '«interface»').text).toBe('«interface»\n**Payment**\n\n+authorise() bool')
		const order = shape(result, '**Order**')
		const contains = link(result, order, shape(result, '**LineItem**'))
		expect(contains.startHead).toBe('diamond')
		expect(contains.text).toBe('contains\n1 : *')
		expect(link(result, shape(result, '**Customer**'), order).text).toBe('places\n1 : *')
		expect(link(result, order, shape(result, '«interface»')).text).toBe('settled by')
		expectWellFormed(result)
	})

	test('generics show as angle brackets, and member text reads as written', () => {
		const result = convert(`classDiagram
class Square~Shape~{
    int id
    List~int~ position
    setPoints(List~int~ points)
    getPoints() List~int~
}
Square : -List~string~ messages
Square : +getDistanceMatrix() List~List~int~~
Square : ~internalMethod()$
Square : #someAbstractMethod()*`)
		expect(shape(result, '**Square\\<Shape\\>**').text).toBe(
			[
				'**Square\\<Shape\\>**',
				'',
				'int id\nList\\<int\\> position\n-List\\<string\\> messages',
				'',
				'setPoints(List\\<int\\> points)\ngetPoints() List\\<int\\>\n+getDistanceMatrix() List\\<List\\<int\\>\\>\n\\~internalMethod()\\$\n\\#someAbstractMethod()\\*'
			].join('\n')
		)
	})

	test('every way to annotate a class, labels, backtick names and an empty body', () => {
		const result = convert(`classDiagram
			class Shape <<interface>>
			class Color{
				<<enumeration>>
				RED
				BLUE
			}
			class Widget
			<<Abstract>> Widget
			class Animal["Animal with a label"]
			class Car["Car with *! symbols"]
			class \`Animal Class!\`
			\`Animal Class!\` --> Car
			class MyClass{
			}
			class Inline { +x }`)
		expect(shape(result, '«interface»').text).toBe('«interface»\n**Shape**')
		expect(shape(result, '«enumeration»').text).toBe('«enumeration»\n**Color**\n\nRED\nBLUE')
		expect(shape(result, '«Abstract»').text).toBe('«Abstract»\n**Widget**')
		shape(result, '**Animal with a label**')
		const car = shape(result, '**Car with \\*! symbols**')
		expect(link(result, shape(result, '**Animal Class!**'), car).endHead).toBe('arrow')
		shape(result, '**MyClass**')
		expect(shape(result, '**Inline**').text).toBe('**Inline**\n\n+x')
		expect(result.warnings).toEqual([])
	})

	test('direction sets the flow', () => {
		const result = convert('classDiagram\n  direction RL\n  Student "1" --o "1" IdCard : carries')
		expect(shape(result, '**IdCard**').x).toBeLessThan(shape(result, '**Student**').x)
	})
})

describe('namespaces', () => {
	test('each becomes a frame around its classes; dotted names nest a frame per part', () => {
		const result = convert(`classDiagram
    namespace Company.Engineering.Backend {
        class Developer {
            +writeCode()
        }
    }
    namespace Company.Engineering.Frontend {
        class Designer {
            +createMockup()
        }
    }
    namespace Company.Engineering {
        class TechLead {
            +planSprint()
        }
    }
    TechLead --> Developer : leads
    TechLead --> Designer : leads`)
		const frames = framesOf(result)
		expect(frames.map((frame) => frame.name)).toEqual(['Company', 'Engineering', 'Backend', 'Frontend'])
		const [company, engineering, backend, frontend] = frames
		expect(encloses(company, engineering)).toBe(true)
		expect(encloses(engineering, backend)).toBe(true)
		expect(encloses(engineering, frontend)).toBe(true)
		expect(encloses(backend, shape(result, '**Developer**'))).toBe(true)
		expect(encloses(frontend, shape(result, '**Designer**'))).toBe(true)
		expect(encloses(backend, shape(result, '**TechLead**'))).toBe(false)
		expect(encloses(engineering, shape(result, '**TechLead**'))).toBe(true)
		expectWellFormed(result)
	})

	test('labels name the frame, and syntactic nesting nests frames', () => {
		const result = convert(`classDiagram
    namespace Platform {
        namespace Auth["Authentication Service"] {
            class UserService {
                +login()
            }
        }
        class Gateway {
            +route()
        }
    }
    Gateway --> UserService : delegates`)
		const [platform, auth] = framesOf(result)
		expect([platform.name, auth.name]).toEqual(['Platform', 'Authentication Service'])
		expect(encloses(auth, shape(result, '**UserService**'))).toBe(true)
		expect(encloses(platform, shape(result, '**Gateway**'))).toBe(true)
		expect(encloses(auth, shape(result, '**Gateway**'))).toBe(false)
	})
})

describe('styles and the rest', () => {
	test('style, classDef with ::: or cssClass, and classDef default set colours', () => {
		const result = convert(`classDiagram
			class Animal:::someclass
			class Mineral
			class Plant
			class Rock
			style Mineral fill:#bbf,stroke:#f66,stroke-width:2px,color:#fff
			cssClass "Plant,Rock" green
			classDef someclass fill:#f96
			classDef green fill:#0f0
			classDef default stroke:#123456`)
		expect(shape(result, '**Animal**').fill).toBe('#ff9966')
		const mineral = shape(result, '**Mineral**')
		expect([mineral.fill, mineral.stroke, mineral.textColor]).toEqual(['#bbbbff', '#ff6666', '#ffffff'])
		expect(shape(result, '**Plant**').fill).toBe('#00ff00')
		expect(shape(result, '**Rock**').fill).toBe('#00ff00')
		expect(result.warnings).toContain('Only fill, line and text colours written as #rgb or #rrggbb were carried over from Mermaid’s styles.')
	})

	test('clicks, links and callbacks are left out with one warning; comments and accessibility lines are fine', () => {
		const result = convert(`classDiagram
%% This whole line is a comment classDiagram class Shape <<interface>>
			accTitle: Shapes
			accDescr {
				A long
				description
			}
			class Shape
			link Shape "https://www.github.com" "This is a tooltip for a link"
			class Shape2
			click Shape2 href "https://www.github.com" "This is a tooltip for a link"
			callback Shape "callbackFunction" "This is a tooltip for a callback"`)
		expect(shapesOf(result)).toHaveLength(2)
		expect(result.warnings).toEqual(['Click actions and links (click, link, callback) were left out.'])
	})

	test('a line that can’t be read is skipped with a warning; the rest still draws', () => {
		const result = convert('classDiagram\n  A --> B\n  this is ~~ nonsense\n  }')
		expect(shapesOf(result)).toHaveLength(2)
		expect(result.warnings).toEqual(['A line that couldn’t be read was skipped: "this is ~~ nonsense".', 'A “}” with nothing open was skipped.'])
	})

	test('an unclosed body or namespace is closed at the end, with a warning', () => {
		const result = convert('classDiagram\n  namespace N {\n  class A {\n  +x')
		expect(shape(result, '**A**').text).toBe('**A**\n\n+x')
		expect(result.warnings).toEqual(['A class’s “{” wasn’t closed with “}”; it was closed at the end of the code.', 'A namespace wasn’t closed with “}”; it was closed at the end of the code.'])
	})

	test('other code, empty code and code without classes throw a message for the user', () => {
		expect(() => convert('flowchart TD\n  A --> B')).toThrow(MermaidError)
		expect(() => convert('')).toThrow(MermaidError)
		expect(() => convert('classDiagram\n  direction LR')).toThrow('This class diagram has no classes to draw.')
		expect(() => convert('classDiagram-v2\n  A --> B')).not.toThrow()
	})
})
