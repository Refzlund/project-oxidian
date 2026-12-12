import { describe, expect, test } from 'bun:test'
import type { Rect } from './geometry'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { sequenceToElements } from './mermaid-sequence'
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

const convert = (source: string, at = { x: 0, y: 0 }) => sequenceToElements(source, at, measure, seeded(7))
const shapesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame')
const framesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => el.type === 'frame')
const linesOf = (result: MermaidResult) => result.elements.filter(isPath)
/** The messages and other free lines: everything but the lifelines. */
const freeLines = (result: MermaidResult) => linesOf(result).filter((line) => !line.start && !line.end)
const lifelines = (result: MermaidResult) => linesOf(result).filter((line) => line.start && line.end)

/** The shapes labelled `text`, top first. */
const shapesLabelled = (result: MermaidResult, text: string) =>
	shapesOf(result)
		.filter((el) => el.text === text)
		.sort((a, b) => a.y - b.y)

/** The one line or arrow labelled `text`. */
function lineLabelled(result: MermaidResult, text: string): PathElement {
	const found = linesOf(result).filter((line) => line.text === text)
	if (found.length !== 1) throw new Error(`expected one line labelled ${JSON.stringify(text)}, found ${found.length}`)
	return found[0]
}

/** The x of each point of a path, in drawing coordinates. */
const xsOf = (line: PathElement) => line.points.map(([x]) => line.x + x)
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const encloses = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

/** Frames first, then shapes and text, then lines and arrows. */
function expectDrawingOrder(result: MermaidResult) {
	const rank = (el: MermaidResult['elements'][number]) => (el.type === 'frame' ? 0 : isPath(el) ? 2 : 1)
	const ranks = result.elements.map(rank)
	expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
}

/** No two of the boxes overlap. */
function expectApart(boxes: Rect[]) {
	for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlaps(boxes[i], boxes[j])).toBe(false)
}

describe('participants and messages', () => {
	const basic = `sequenceDiagram
    Alice->>John: Hello John, how are you?
    John-->>Alice: Great!
    Alice-)John: See you later!`

	test('each participant is a box at the top and the same box at the bottom, joined by an attached dashed lifeline', () => {
		const result = convert(basic)
		const [aliceTop, aliceBottom] = shapesLabelled(result, 'Alice')
		const [johnTop, johnBottom] = shapesLabelled(result, 'John')
		expect(aliceBottom.y).toBeGreaterThan(aliceTop.y)
		expect(aliceBottom.x).toBe(aliceTop.x)
		expect(johnTop.y).toBe(aliceTop.y)
		expect(johnTop.x).toBeGreaterThan(aliceTop.x + aliceTop.w)
		const lines = lifelines(result)
		expect(lines).toHaveLength(2)
		const alice = lines.find((line) => line.start!.id === aliceTop.id)!
		expect(alice.end!.id).toBe(aliceBottom.id)
		expect(alice.strokeStyle).toBe('dashed')
		expect(alice.type).toBe('line')
		// Vertical, through the box's centre.
		expect(new Set(xsOf(alice))).toEqual(new Set([aliceTop.x + aliceTop.w / 2]))
		expectApart(shapesOf(result))
	})

	test('messages are free arrows going down the page between the lifelines, each with its own head and line', () => {
		const result = convert(basic)
		const hello = lineLabelled(result, 'Hello John, how are you?')
		const great = lineLabelled(result, 'Great!')
		const later = lineLabelled(result, 'See you later!')
		for (const message of [hello, great, later]) {
			expect(message.start).toBeUndefined()
			expect(message.end).toBeUndefined()
			expect(message.h).toBe(0)
		}
		expect(hello.y).toBeLessThan(great.y)
		expect(great.y).toBeLessThan(later.y)
		const [alice] = shapesLabelled(result, 'Alice')
		const [john] = shapesLabelled(result, 'John')
		expect(xsOf(hello)).toEqual([alice.x + alice.w / 2, john.x + john.w / 2])
		expect(xsOf(great)).toEqual([john.x + john.w / 2, alice.x + alice.w / 2])
		expect(hello.endHead).toBe('triangle')
		expect(hello.strokeStyle).toBeUndefined()
		expect(great.endHead).toBe('triangle')
		expect(great.strokeStyle).toBe('dashed')
		expect(later.endHead).toBe('arrow')
		expect(result.warnings).toEqual([])
	})

	test('columns are spread so each message label fits between its lifelines', () => {
		const result = convert(`sequenceDiagram
			participant A
			participant B
			participant C
			A->>B: a rather long message that needs plenty of room
			B->>C: short
			A->>C: the longest message of all of them, spanning two columns at once`)
		for (const message of freeLines(result)) {
			const [from, to] = xsOf(message)
			expect(Math.abs(to - from)).toBeGreaterThanOrEqual(measure(message.text!, 16).w + 16)
		}
		expectApart(shapesOf(result))
	})

	test('participant order follows declarations, then first mention; aliases label the box', () => {
		const result = convert(`sequenceDiagram
			participant B as Bob
			participant A as Alice<br/>Johnson
			A->>B: Hi
			B->>C: Hello`)
		const bob = shapesLabelled(result, 'Bob')[0]
		const alice = shapesLabelled(result, 'Alice\nJohnson')[0]
		const carol = shapesLabelled(result, 'C')[0]
		expect(bob.x).toBeLessThan(alice.x)
		expect(alice.x).toBeLessThan(carol.x)
		// The boxes along the top share one height, enough for the two-line label.
		expect(bob.h).toBe(alice.h)
		expect(alice.h).toBeGreaterThanOrEqual(measure('Alice\nJohnson', 16).h)
	})

	test('arrow types: none, both ends, crosses as bars, half arrowheads whole, central connections ordinary', () => {
		const result = convert(`sequenceDiagram
			A->B: plain
			A-->B: dotted plain
			A<<->>B: both
			A<<-->>B: both dotted
			A-xB: cross
			A--XB: dotted cross
			A--)B: async dotted
			A-|\\B: half top
			A//-B: reverse stick
			A->>()B: central`)
		expect(lineLabelled(result, 'plain').type).toBe('line')
		expect(lineLabelled(result, 'dotted plain')).toMatchObject({ type: 'line', strokeStyle: 'dashed' })
		expect(lineLabelled(result, 'both')).toMatchObject({ startHead: 'triangle', endHead: 'triangle' })
		expect(lineLabelled(result, 'both dotted')).toMatchObject({ startHead: 'triangle', endHead: 'triangle', strokeStyle: 'dashed' })
		expect(lineLabelled(result, 'cross').endHead).toBe('bar')
		expect(lineLabelled(result, 'dotted cross')).toMatchObject({ endHead: 'bar', strokeStyle: 'dashed' })
		expect(lineLabelled(result, 'async dotted')).toMatchObject({ endHead: 'arrow', strokeStyle: 'dashed' })
		expect(lineLabelled(result, 'half top').endHead).toBe('triangle')
		expect(lineLabelled(result, 'reverse stick')).toMatchObject({ startHead: 'arrow' })
		expect(lineLabelled(result, 'reverse stick').endHead).toBeUndefined()
		expect(lineLabelled(result, 'central').endHead).toBe('triangle')
		expect(result.warnings).toEqual(['Cross ends (x) were drawn as bar ends.', 'Half arrowheads were drawn as whole ones.', 'Central connections (()) were drawn as ordinary messages.'])
	})

	test('a message to itself is a small loop out of the lifeline, its label beside it and clear of the next lifeline', () => {
		const result = convert(`sequenceDiagram
			participant John
			participant Bob
			John->>John: Fight against hypochondria
			John->>Bob: Next`)
		const loop = freeLines(result).find((line) => line.points.length === 4)!
		const [john] = shapesLabelled(result, 'John')
		const [bob] = shapesLabelled(result, 'Bob')
		const lifeline = john.x + john.w / 2
		expect(xsOf(loop)[0]).toBe(lifeline)
		expect(xsOf(loop)[3]).toBe(lifeline)
		expect(xsOf(loop)[1]).toBeGreaterThan(lifeline)
		expect(loop.endHead).toBe('triangle')
		const label = shapesLabelled(result, 'Fight against hypochondria')[0]
		expect(label.type).toBe('text')
		expect(label.x).toBeGreaterThan(xsOf(loop)[1])
		expect(label.x + label.w).toBeLessThan(bob.x + bob.w / 2)
	})

	test('character codes are read, and their ; doesn’t split the line; Markdown characters show as written', () => {
		const result = convert(`sequenceDiagram
			A->>B: I #9829; you!
			B->>A: List<int> *twice*; A->>B: second statement`)
		expect(lineLabelled(result, 'I ♥ you!')).toBeDefined()
		expect(lineLabelled(result, 'List\\<int\\> \\*twice\\*')).toBeDefined()
		expect(lineLabelled(result, 'second statement')).toBeDefined()
	})

	test('everything is moved to where the diagram goes', () => {
		const here = convert('sequenceDiagram\nA->>B: hi')
		const there = convert('sequenceDiagram\nA->>B: hi', { x: 100, y: 50 })
		here.elements.forEach((el, i) => {
			expect(there.elements[i].x).toBe(el.x + 100)
			expect(there.elements[i].y).toBe(el.y + 50)
		})
	})
})

describe('the docs’ example with the defaults', () => {
	const source = `sequenceDiagram
  autonumber
  actor Customer
  participant Web as Web app
  participant API as API gateway
  participant Bank
  Customer->>Web: Place order
  Web->>API: POST /orders
  activate API
  API->>Bank: Authorise payment
  Bank-->>API: Approved
  API-->>Web: 201 Created
  deactivate API
  Web-->>Customer: Order confirmed
  Note over Customer,Bank: One order, one transaction`

	test('actors are rounded boxes, aliases label the others, messages are numbered', () => {
		const result = convert(source)
		expect(shapesLabelled(result, 'Customer')[0].radius).toBe(999)
		expect(shapesLabelled(result, 'Web app')[0].radius).toBeUndefined()
		expect(shapesLabelled(result, 'API gateway')).toHaveLength(2)
		expect(lineLabelled(result, '1\\. Place order')).toBeDefined()
		expect(lineLabelled(result, '6\\. Order confirmed')).toBeDefined()
		expect(result.warnings).toEqual(['Message numbers (autonumber) were written at the start of each message’s label.'])
		expectDrawingOrder(result)
	})

	test('an activation is a narrow bar on the lifeline, from the message that started it to the one that ended it, and messages meet its edge', () => {
		const result = convert(source)
		const [api] = shapesLabelled(result, 'API gateway')
		const lifeline = api.x + api.w / 2
		const bars = shapesOf(result).filter((el) => el.type === 'rectangle' && !el.text)
		expect(bars).toHaveLength(1)
		const [activation] = bars
		expect(activation.w).toBe(10)
		expect(activation.x + activation.w / 2).toBe(lifeline)
		expect(activation.y).toBe(lineLabelled(result, '2\\. POST /orders').y)
		expect(activation.y + activation.h).toBe(lineLabelled(result, '5\\. 201 Created').y)
		expect(xsOf(lineLabelled(result, '3\\. Authorise payment'))[0]).toBe(lifeline + 5)
		expect(xsOf(lineLabelled(result, '5\\. 201 Created'))[0]).toBe(lifeline - 5)
	})

	test('a note over two participants spans their lifelines, below the last message', () => {
		const result = convert(source)
		const [note] = shapesLabelled(result, 'One order, one transaction')
		const [customer] = shapesLabelled(result, 'Customer')
		const [bank, bankBottom] = shapesLabelled(result, 'Bank')
		expect(note.x).toBeLessThan(customer.x + customer.w / 2)
		expect(note.x + note.w).toBeGreaterThan(bank.x + bank.w / 2)
		expect(note.y).toBeGreaterThan(lineLabelled(result, '6\\. Order confirmed').y)
		expect(note.y + note.h).toBeLessThan(bankBottom.y)
		expect(note.fill).toBe('yellow/20')
	})
})

describe('notes', () => {
	test('a note right of or left of a participant sits beside its lifeline, between it and the neighbour', () => {
		const result = convert(`sequenceDiagram
			participant Alice
			participant John
			Note right of Alice: Text in note
			Note left of John: Another note`)
		const [alice] = shapesLabelled(result, 'Alice')
		const [john] = shapesLabelled(result, 'John')
		const [right] = shapesLabelled(result, 'Text in note')
		const [left] = shapesLabelled(result, 'Another note')
		expect(right.x).toBeGreaterThan(alice.x + alice.w / 2)
		expect(right.x + right.w).toBeLessThan(john.x + john.w / 2)
		expect(left.x + left.w).toBeLessThan(john.x + john.w / 2)
		expect(left.y).toBeGreaterThan(right.y + right.h)
		expectApart(shapesOf(result))
	})

	test('a note left of the first participant reaches past it, and the diagram starts at its edge', () => {
		const result = convert(`sequenceDiagram
			participant Alice
			Note left of Alice: A long note on the left side`)
		const [note] = shapesLabelled(result, 'A long note on the left side')
		expect(note.x).toBe(0)
		expect(Math.min(...result.elements.map((el) => el.x))).toBe(0)
	})
})

describe('blocks', () => {
	test('alt / else and opt (the docs’ example) are frames named by their kind and text, with a dashed divider for else', () => {
		const result = convert(`sequenceDiagram
    Alice->>Bob: Hello Bob, how are you?
    alt is sick
        Bob->>Alice: Not so good :(
    else is well
        Bob->>Alice: Feeling fresh like a daisy
    end
    opt Extra response
        Bob->>Alice: Thanks for asking
    end`)
		const frames = framesOf(result)
		expect(frames.map((frame) => frame.name)).toEqual(['alt: is sick', 'opt: Extra response'])
		const [alt, opt] = frames
		const sick = lineLabelled(result, 'Not so good :(')
		const well = lineLabelled(result, 'Feeling fresh like a daisy')
		for (const message of [sick, well]) expect(encloses(alt, { x: message.x, y: message.y, w: message.w, h: 1 })).toBe(true)
		expect(encloses(alt, { x: lineLabelled(result, 'Hello Bob, how are you?').x, y: lineLabelled(result, 'Hello Bob, how are you?').y, w: 1, h: 1 })).toBe(false)
		expect(encloses(opt, { x: lineLabelled(result, 'Thanks for asking').x, y: lineLabelled(result, 'Thanks for asking').y, w: 1, h: 1 })).toBe(true)
		const divider = freeLines(result).find((line) => !line.text && line.strokeStyle === 'dashed' && line.h === 0)!
		expect(divider.x).toBe(alt.x)
		expect(divider.w).toBe(alt.w)
		expect(divider.y).toBeGreaterThan(sick.y)
		expect(divider.y).toBeLessThan(well.y)
		const [label] = shapesLabelled(result, '\\[is well\\]')
		expect(label.type).toBe('text')
		expect(label.y).toBeGreaterThan(divider.y)
		expect(label.y + label.h).toBeLessThan(well.y)
		// Room for each frame's name (drawn above it) below what came before.
		expect(opt.y - 20).toBeGreaterThan(alt.y + alt.h)
		expectDrawingOrder(result)
	})

	test('nested par blocks (the docs’ example) are frames inside frames, outer first, with room for the inner name', () => {
		const result = convert(`sequenceDiagram
    par Alice to Bob
        Alice->>Bob: Go help John
    and Alice to John
        Alice->>John: I want this done today
        par John to Charlie
            John->>Charlie: Can we do this today?
        and John to Diana
            John->>Diana: Can you help us today?
        end
    end`)
		const [outer, inner] = framesOf(result)
		expect(outer.name).toBe('par: Alice to Bob')
		expect(inner.name).toBe('par: John to Charlie')
		expect(encloses(outer, inner)).toBe(true)
		expect(inner.y - outer.y).toBeGreaterThanOrEqual(20)
		expect(shapesLabelled(result, '\\[Alice to John\\]')).toHaveLength(1)
		expect(shapesLabelled(result, '\\[John to Diana\\]')).toHaveLength(1)
		const diana = lineLabelled(result, 'Can you help us today?')
		expect(encloses(inner, { x: diana.x, y: diana.y, w: diana.w, h: 1 })).toBe(true)
	})

	test('loop, critical / option and break frames; an empty block still gets a frame', () => {
		const result = convert(`sequenceDiagram
    Alice->John: Hello John, how are you?
    loop Every minute
        John-->Alice: Great!
    end
    critical Establish a connection to the DB
        Service-->DB: connect
    option Network timeout
        Service-->Service: Log error
    end
    break when the booking process fails
    end`)
		expect(framesOf(result).map((frame) => frame.name)).toEqual(['loop: Every minute', 'critical: Establish a connection to the DB', 'break: when the booking process fails'])
		expect(shapesLabelled(result, '\\[Network timeout\\]')).toHaveLength(1)
		const critical = framesOf(result)[1]
		const log = shapesLabelled(result, 'Log error')[0]
		expect(encloses(critical, log)).toBe(true)
	})

	test('rect highlights (the docs’ example) are unnamed frames in their colour; + and - activate and deactivate', () => {
		const result = convert(`sequenceDiagram
    participant Alice
    participant John

    rect rgb(191, 223, 255)
    note right of Alice: Alice calls John.
    Alice->>+John: Hello John, how are you?
    rect rgba(200, 150, 255, 0.5)
    Alice->>+John: John, can you hear me?
    John-->>-Alice: Hi Alice, I can hear you!
    end
    John-->>-Alice: I feel great!
    end
    Alice ->>+ John: Did you want to go to the game tonight?
    John -->>- Alice: Yeah! See you there.`)
		const [outer, inner] = framesOf(result)
		expect(outer).toMatchObject({ name: '', fill: '#bfdfff' })
		expect(inner).toMatchObject({ name: '', fill: '#c896ff/50' })
		expect(encloses(outer, inner)).toBe(true)
		const bars = shapesOf(result).filter((el) => el.type === 'rectangle' && !el.text)
		expect(bars).toHaveLength(3)
		const [john] = shapesLabelled(result, 'John')
		const lifeline = john.x + john.w / 2
		// The second, stacked activation sits a little right of the first.
		const stacked = bars.find((bar) => bar.x + bar.w / 2 > lifeline)!
		expect(stacked.y).toBe(lineLabelled(result, 'John, can you hear me?').y)
		expect(stacked.y + stacked.h).toBe(lineLabelled(result, 'Hi Alice, I can hear you!').y)
		expect(result.warnings).toEqual([])
	})
})

describe('creating, destroying and grouping participants', () => {
	test('a created participant’s box comes in at its first message; a destroyed one’s lifeline ends at its last (the docs’ example)', () => {
		const result = convert(`sequenceDiagram
    Alice->>Bob: Hello Bob, how are you ?
    Bob->>Alice: Fine, thank you. And you?
    create participant Carl
    Alice->>Carl: Hi Carl!
    create actor D as Donald
    Carl->>D: Hi!
    destroy Carl
    Alice-xCarl: We are too many
    destroy Bob
    Bob->>Alice: I agree`)
		const [alice, aliceBottom] = shapesLabelled(result, 'Alice')
		const [carl, carlBottom] = shapesLabelled(result, 'Carl')
		const [donald, donaldBottom] = shapesLabelled(result, 'Donald')
		const [, bobBottom] = shapesLabelled(result, 'Bob')
		const hiCarl = lineLabelled(result, 'Hi Carl!')
		expect(carl.y + carl.h / 2).toBe(hiCarl.y)
		// The message ends at the new box's side, not its centre.
		expect(xsOf(hiCarl)[1]).toBe(carl.x)
		expect(donald.radius).toBe(999)
		expect(donald.y + donald.h / 2).toBe(lineLabelled(result, 'Hi!').y)
		expect(carlBottom.y).toBeGreaterThan(lineLabelled(result, 'We are too many').y)
		expect(carlBottom.y).toBeLessThan(aliceBottom.y)
		expect(bobBottom.y).toBeGreaterThan(lineLabelled(result, 'I agree').y)
		expect(bobBottom.y).toBeLessThan(aliceBottom.y)
		expect(donaldBottom.y).toBe(aliceBottom.y)
		const carlLine = lifelines(result).find((line) => line.start!.id === carl.id)!
		expect(carlLine.end!.id).toBe(carlBottom.id)
		expect(alice.y).toBeLessThan(carl.y)
		expectApart(shapesOf(result))
	})

	test('box groups (the docs’ example) are frames around their participants’ columns, apart from each other', () => {
		const result = convert(`sequenceDiagram
    box Purple Alice & John
    participant A
    participant J
    end
    box Another Group
    participant B
    participant C
    end
    A->>J: Hello John, how are you?
    J->>A: Great!
    A->>B: Hello Bob, how is Charley?
    B->>C: Hello Charley, how are you?`)
		const [first, second] = framesOf(result)
		expect(first.name).toBe('Alice & John')
		expect(second.name).toBe('Another Group')
		for (const id of ['A', 'J']) for (const box of shapesLabelled(result, id)) expect(encloses(first, box)).toBe(true)
		for (const id of ['B', 'C']) for (const box of shapesLabelled(result, id)) expect(encloses(second, box)).toBe(true)
		expect(overlaps(first, second)).toBe(false)
		expect(result.warnings).toEqual(['Colours given by name or as hsl() were left out; only rgb() and rgba() colours were kept.'])
	})

	test('a box in rgb() keeps its colour; a transparent one has none', () => {
		const result = convert(`sequenceDiagram
			box rgb(33,66,99) Team
			participant A
			end
			box transparent Aqua
			participant B
			end
			A->>B: hi`)
		expect(framesOf(result).map((frame) => [frame.name, frame.fill])).toEqual([
			['Team', '#214263'],
			['Aqua', undefined]
		])
		expect(result.warnings).toEqual([])
	})

	test('participant settings (@{…}): the type’s symbol is a plain box, the `as` alias wins over the inline one', () => {
		const result = convert(`sequenceDiagram
    participant API@{ "type": "boundary", "alias": "Internal Name" } as External Name
    participant DB@{ "type": "database", "alias": "Internal DB" }
    actor U@{ "type": "actor" }
    API->>DB: Query
    DB-->>API: Result`)
		expect(shapesLabelled(result, 'External Name')).toHaveLength(2)
		expect(shapesLabelled(result, 'Internal DB')).toHaveLength(2)
		expect(shapesLabelled(result, 'U')[0].radius).toBe(999)
		expect(result.warnings).toEqual(['Participant symbols (databases, queues, boundaries and the like) were drawn as plain boxes.'])
	})
})

describe('title, menus and faults', () => {
	test('a title is a text above the diagram', () => {
		const result = convert('sequenceDiagram\ntitle: Ordering\nA->>B: hi')
		const [title] = shapesLabelled(result, 'Ordering')
		expect(title.type).toBe('text')
		expect(title.y).toBe(0)
		expect(shapesLabelled(result, 'A')[0].y).toBeGreaterThan(title.h)
	})

	test('menus and accessibility text are left out; lines that can’t be read, stray ends and deactivations are skipped with a warning', () => {
		const result = convert(`sequenceDiagram
    accTitle: The title
    accDescr {
        A description
        over two lines
    }
    participant Alice
    link Alice: Dashboard @ https://dashboard.contoso.com/alice
    links Alice: {"Wiki": "https://wiki.contoso.com/alice"}
    Alice->>Bob: Hello
    this is not a statement
    deactivate Bob
    end
    else stray`)
		expect(result.warnings).toEqual([
			'Participant menus (link, links, properties, details) were left out.',
			'A line that couldn’t be read was skipped: "this is not a statement".',
			'An “end” with no block or box open was skipped.',
			'An “else”, “and” or “option” outside a block was skipped.',
			'A “deactivate” for a participant that wasn’t active was skipped.'
		])
		expect(shapesLabelled(result, 'A description')).toHaveLength(0)
	})

	test('a block left open is closed at the end of the code; an activation left open ends at the last row', () => {
		const result = convert(`sequenceDiagram
			loop Forever
			A->>+B: ping`)
		expect(framesOf(result).map((frame) => frame.name)).toEqual(['loop: Forever'])
		expect(shapesOf(result).filter((el) => el.type === 'rectangle' && !el.text)).toHaveLength(1)
		expect(result.warnings).toEqual(['A block or box wasn’t closed with “end”; it was closed at the end of the code.'])
	})

	test('code that isn’t a sequence diagram, or has no participants, is refused', () => {
		expect(() => convert('flowchart TD\nA-->B')).toThrow(MermaidError)
		expect(() => convert('sequenceDiagram')).toThrow('This sequence diagram has no participants to draw.')
		expect(() => convert('sequenceDiagram\n%% nothing here\nautonumber')).toThrow(MermaidError)
	})

	test('a fenced block with front matter reads the same', () => {
		const plain = convert('sequenceDiagram\nA->>B: hi')
		const fenced = convert('```mermaid\n---\nconfig:\n  theme: default\n---\nsequenceDiagram\nA->>B: hi\n```')
		expect(fenced.elements.map((el) => [el.type, el.x, el.y, el.text])).toEqual(plain.elements.map((el) => [el.type, el.x, el.y, el.text]))
	})
})
