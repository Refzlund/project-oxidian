import { describe, expect, test } from 'bun:test'
import type { Rect } from './geometry'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { stateToElements } from './mermaid-state'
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

const convert = (source: string) => stateToElements(source, { x: 0, y: 0 }, measure, seeded(7))
const shapesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame')
const framesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => el.type === 'frame')
const linesOf = (result: MermaidResult) => result.elements.filter(isPath)
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const encloses = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h
const byId = (result: MermaidResult, id: string) => result.elements.find((el) => el.id === id) as BoxElement

/** The shape labelled `text`. */
function shape(result: MermaidResult, text: string): BoxElement {
	const found = shapesOf(result).filter((el) => el.text === text)
	if (found.length !== 1) throw new Error(`expected one shape labelled ${JSON.stringify(text)}, found ${found.length}`)
	return found[0]
}

/** The lines from `from` to `to`. */
const linksBetween = (result: MermaidResult, from: BoxElement, to: BoxElement) => linesOf(result).filter((el) => el.start?.id === from.id && el.end?.id === to.id)

/** The one line or arrow from `from` to `to`. */
function link(result: MermaidResult, from: BoxElement, to: BoxElement): PathElement {
	const found = linksBetween(result, from, to)
	expect(found).toHaveLength(1)
	return found[0]
}

/** Start dots: small circles whose outline is as thick as they are wide. */
const startsOf = (result: MermaidResult) => shapesOf(result).filter((el) => el.type === 'ellipse' && el.w === 10 && el.strokeWidth === 10)
/** End bullseyes' rings: circles in a group with a dot. */
const endsOf = (result: MermaidResult) => shapesOf(result).filter((el) => el.type === 'ellipse' && el.w === 26)

/** The state an arrow leaves from, and the one it goes to. */
const endsOfLine = (result: MermaidResult, line: PathElement) => [byId(result, line.start!.id), byId(result, line.end!.id)]

/**
 * Frames first, then shapes, then lines; no two shapes overlap but a bullseye's dot in its ring; every
 * line attached at both ends to a shape.
 */
function expectWellFormed(result: MermaidResult): void {
	const kinds = result.elements.map((el) => (el.type === 'frame' ? 0 : isPath(el) ? 2 : 1))
	expect(kinds).toEqual([...kinds].sort())
	const shapes = shapesOf(result)
	for (let i = 0; i < shapes.length; i++) {
		for (let j = i + 1; j < shapes.length; j++) {
			const sameBullseye = shapes[i].groups?.[0] !== undefined && shapes[i].groups?.[0] === shapes[j].groups?.[0]
			if (!sameBullseye) expect(overlaps(shapes[i], shapes[j])).toBe(false)
		}
	}
	const ids = new Set(shapes.map((el) => el.id))
	for (const line of linesOf(result)) {
		expect(ids.has(line.start!.id)).toBe(true)
		expect(ids.has(line.end!.id)).toBe(true)
	}
	expect(new Set(result.elements.map((el) => el.id)).size).toBe(result.elements.length)
}

describe('the docs’ simple sample', () => {
	const result = convert(`---
title: Simple sample
---
stateDiagram-v2
    [*] --> Still
    Still --> [*]

    Still --> Moving
    Moving --> Still
    Moving --> Crash
    Crash --> [*]`)

	test('states are rounded boxes; one start dot and one bullseye end for the diagram', () => {
		for (const name of ['Still', 'Moving', 'Crash']) {
			expect(shape(result, name).type).toBe('rectangle')
			expect(shape(result, name).radius).toBe(12)
		}
		expect(startsOf(result)).toHaveLength(1)
		const [ring] = endsOf(result)
		expect(endsOf(result)).toHaveLength(1)
		const dot = shapesOf(result).find((el) => el !== ring && el.groups?.[0] === ring.groups![0])!
		expect(dot.type).toBe('ellipse')
		expect(dot.strokeWidth).toBe(dot.w)
		expect(encloses(ring, dot)).toBe(true)
		expect(ring.strokeWidth).toBeUndefined()
	})

	test('transitions are arrows attached to their states, the end ones to the ring', () => {
		const [start] = startsOf(result)
		const [ring] = endsOf(result)
		expect(link(result, start, shape(result, 'Still')).endHead).toBe('arrow')
		link(result, shape(result, 'Still'), ring)
		link(result, shape(result, 'Crash'), ring)
		link(result, shape(result, 'Moving'), shape(result, 'Crash'))
		expect(linesOf(result)).toHaveLength(6)
		expectWellFormed(result)
		expect(result.warnings).toEqual([])
	})

	test('the two ways between Still and Moving bow apart, attached, with their labels staggered', () => {
		const there = link(result, shape(result, 'Still'), shape(result, 'Moving'))
		const back = link(result, shape(result, 'Moving'), shape(result, 'Still'))
		expect(there.points).toHaveLength(3)
		expect(back.points).toHaveLength(3)
		const middle = (line: PathElement) => ({ x: line.x + line.points[1][0], y: line.y + line.points[1][1] })
		expect(Math.hypot(middle(there).x - middle(back).x, middle(there).y - middle(back).y)).toBeGreaterThanOrEqual(30)
		expect(there.route).toBe('smooth')
	})
})

test('labelled twins sit at different places along the pair, whichever way each runs', () => {
	const result = convert('stateDiagram-v2\n  On --> Off : press\n  Off --> On : press again')
	const there = link(result, shape(result, 'On'), shape(result, 'Off'))
	const back = link(result, shape(result, 'Off'), shape(result, 'On'))
	// Measured from On, one label sits a third of the way along and the other two thirds.
	const fromOn = [there.labelAt!, 1 - back.labelAt!].sort()
	expect(fromOn).toEqual([0.35, 0.65])
})

describe('composite states', () => {
	const result = convert(`stateDiagram-v2
  [*] --> Draft
  Draft --> Submitted : submit
  state Review {
    [*] --> Screening
    Screening --> Decision
  }
  Submitted --> Review
  Review --> Published : approved
  Review --> Draft : rejected
  Published --> [*]`)

	test('a composite is a frame around its states, with its own start', () => {
		const [review] = framesOf(result)
		expect(framesOf(result)).toHaveLength(1)
		expect(review.name).toBe('Review')
		expect(encloses(review, shape(result, 'Screening'))).toBe(true)
		expect(encloses(review, shape(result, 'Decision'))).toBe(true)
		expect(encloses(review, shape(result, 'Draft'))).toBe(false)
		const starts = startsOf(result)
		expect(starts).toHaveLength(2)
		expect(starts.filter((dot) => encloses(review, dot))).toHaveLength(1)
	})

	test('arrows into it go to its start, arrows out of it leave from its last state, and that is said', () => {
		const [review] = framesOf(result)
		const inner = startsOf(result).find((dot) => encloses(review, dot))!
		link(result, shape(result, 'Submitted'), inner)
		expect(link(result, shape(result, 'Decision'), shape(result, 'Published')).text).toBe('approved')
		expect(link(result, shape(result, 'Decision'), shape(result, 'Draft')).text).toBe('rejected')
		expect(result.warnings).toEqual([
			'Transitions to or from a composite state (Review) were attached to the start or end inside it, or its first or last state, since frames don’t hold arrows.'
		])
		expectWellFormed(result)
	})

	test('layers of composites nest frames; a described composite takes its description as its name', () => {
		const nested = convert(`stateDiagram-v2
    [*] --> First
    state First {
        [*] --> Second
        state Second {
            [*] --> second
            second --> Third
            state Third {
                [*] --> third
                third --> [*]
            }
        }
    }
    [*] --> NamedComposite
    NamedComposite: Another Composite
    state NamedComposite {
        [*] --> namedSimple
        namedSimple --> [*]
        namedSimple: Another simple
    }`)
		const frames = framesOf(nested)
		expect(frames.map((frame) => frame.name)).toEqual(['First', 'Second', 'Third', 'Another Composite'])
		const [first, second, third, named] = frames
		expect(encloses(first, second)).toBe(true)
		expect(encloses(second, third)).toBe(true)
		expect(encloses(third, shape(nested, 'third'))).toBe(true)
		expect(encloses(named, shape(nested, 'Another simple'))).toBe(true)
		// Each scope has its own start; ends only where `--> [*]` was written.
		expect(startsOf(nested)).toHaveLength(5)
		expect(endsOf(nested)).toHaveLength(2)
		const third2 = endsOf(nested).filter((ring) => encloses(third, ring))
		expect(third2).toHaveLength(1)
		expectWellFormed(nested)
	})

	test('concurrent regions are frames side by side inside their composite, each with its own start', () => {
		const regions = convert(`stateDiagram-v2
    [*] --> Active

    state Active {
        [*] --> NumLockOff
        NumLockOff --> NumLockOn : EvNumLockPressed
        NumLockOn --> NumLockOff : EvNumLockPressed
        --
        [*] --> CapsLockOff
        CapsLockOff --> CapsLockOn : EvCapsLockPressed
        CapsLockOn --> CapsLockOff : EvCapsLockPressed
        --
        [*] --> ScrollLockOff
        ScrollLockOff --> ScrollLockOn : EvScrollLockPressed
        ScrollLockOn --> ScrollLockOff : EvScrollLockPressed
    }`)
		const [active, ...parts] = framesOf(regions)
		expect(active.name).toBe('Active')
		expect(parts.map((frame) => frame.name)).toEqual(['Region 1', 'Region 2', 'Region 3'])
		for (const part of parts) expect(encloses(active, part)).toBe(true)
		expect(encloses(parts[0], shape(regions, 'NumLockOn'))).toBe(true)
		expect(encloses(parts[1], shape(regions, 'CapsLockOn'))).toBe(true)
		expect(encloses(parts[2], shape(regions, 'ScrollLockOn'))).toBe(true)
		// Side by side: one row, across the flow.
		expect(parts[0].y).toBe(parts[1].y)
		expect(parts[0].x + parts[0].w).toBeLessThanOrEqual(parts[1].x)
		for (const part of parts) expect(startsOf(regions).filter((dot) => encloses(part, dot))).toHaveLength(1)
		expect(regions.warnings).toContain('Concurrent regions (--) were drawn as frames side by side inside their composite state.')
		expectWellFormed(regions)
	})
})

describe('pseudo-states and notes', () => {
	test('a choice is a small diamond, forks and joins thick bars across the flow', () => {
		const result = convert(`stateDiagram-v2
    state if_state <<choice>>
    [*] --> IsPositive
    IsPositive --> if_state
    if_state --> False: if n < 0
    if_state --> True : if n >= 0
    state fork_state <<fork>>
      IsPositive --> fork_state
      fork_state --> State2
      fork_state --> State3

      state join_state <<join>>
      State2 --> join_state
      State3 --> join_state
      join_state --> State4
      State4 --> [*]`)
		const choice = shapesOf(result).find((el) => el.type === 'diamond')!
		expect([choice.w, choice.h, choice.text]).toEqual([28, 28, undefined])
		expect(link(result, choice, shape(result, 'False')).text).toBe('if n < 0')
		expect(link(result, choice, shape(result, 'True')).text).toBe('if n >= 0')
		const bars = shapesOf(result).filter((el) => el.type === 'rectangle' && el.h === 4)
		expect(bars).toHaveLength(2)
		for (const bar of bars) expect([bar.w, bar.strokeWidth]).toEqual([70, 4])
		const [fork, join] = bars
		expect(linesOf(result).filter((line) => line.start?.id === fork.id)).toHaveLength(2)
		expect(linesOf(result).filter((line) => line.end?.id === join.id)).toHaveLength(2)
		expectWellFormed(result)

		const across = convert('stateDiagram-v2\n  direction LR\n  state f [[fork]]\n  A --> f\n  f --> B')
		const bar = shapesOf(across).find((el) => el.strokeWidth === 4)!
		expect([bar.w, bar.h]).toEqual([4, 70])
	})

	test('notes are tinted boxes joined by a dashed line, before the state (left) or after it (right)', () => {
		const result = convert(`stateDiagram-v2
        State1: The state with a note
        note right of State1
            Important information! You can write
            notes; with a semicolon.
        end note
        State1 --> State2
        note left of State2 : This is the note to the left.`)
		const state1 = shape(result, 'The state with a note')
		const right = shape(result, 'Important information! You can write\nnotes; with a semicolon.')
		const left = shape(result, 'This is the note to the left.')
		expect(right.fill).toBe('yellow')
		const toRight = link(result, state1, right)
		expect([toRight.type, toRight.strokeStyle]).toEqual(['line', 'dashed'])
		link(result, left, shape(result, 'State2'))
		expect(left.y).toBeLessThan(shape(result, 'State2').y)
		expect(result.warnings).toEqual([])
		expectWellFormed(result)
	})
})

describe('states, styles and the rest', () => {
	test('every way to describe a state; spaces in names through an id', () => {
		const result = convert(`stateDiagram
    state "This is a state description" as s2
    s3 : Another description
    stateId
    yswsii: Your state with spaces in it
    [*] --> yswsii
    yswsii --> s2 : A transition`)
		shape(result, 'This is a state description')
		shape(result, 'Another description')
		shape(result, 'stateId')
		expect(link(result, shape(result, 'Your state with spaces in it'), shape(result, 'This is a state description')).text).toBe('A transition')
	})

	test('classDef with class (commas and blanks) or :::, and style, set colours; named colours are left out', () => {
		const result = convert(`stateDiagram
   direction TB
   accTitle: This is the accessible title
   accDescr: This is an accessible description
   classDef notMoving fill:#fff
   classDef movement stroke:#00f
   classDef badBadEvent fill:#f00,color:white,font-weight:bold,stroke-width:2px,stroke:yellow
   [*] --> Still:::notMoving
   Still --> Moving
   Moving --> Crash
   Crash --> [*]
   class Moving, Crash movement
   class Crash badBadEvent
   style Still stroke:#0f0`)
		expect(shape(result, 'Still').fill).toBe('#ffffff')
		expect(shape(result, 'Still').stroke).toBe('#00ff00')
		expect(shape(result, 'Moving').stroke).toBe('#0000ff')
		expect(shape(result, 'Crash').fill).toBe('#ff0000')
		expect(result.warnings).toEqual(['Only fill, line and text colours written as #rgb or #rrggbb were carried over from Mermaid’s styles.'])
	})

	test('direction sets the flow; a composite’s own is ignored with a warning; comments are fine', () => {
		const result = convert(`stateDiagram
    direction LR
    [*] --> A
    A --> B
    B --> C %% a comment
    state B {
      direction LR
      a --> b
    }
    B --> D`)
		expect(shape(result, 'C').x).toBeGreaterThan(shape(result, 'A').x)
		expect(result.warnings).toContain('A composite state’s own direction was ignored: the whole diagram flows one way.')
		expectWellFormed(result)
	})

	test('lines that can’t be read are skipped with a warning; unclosed notes and composites are closed', () => {
		const result = convert('stateDiagram-v2\n  A --> B\n  this is -> nonsense\n  state C {\n  C1 --> C2\n  note right of C1\n  unfinished')
		expect(shapesOf(result).map((el) => el.text)).toContain('unfinished')
		expect(result.warnings).toEqual([
			'A line that couldn’t be read was skipped: "this is -> nonsense".',
			'A note wasn’t closed with “end note”; it was closed at the end of the code.',
			'A composite state wasn’t closed with “}”; it was closed at the end of the code.'
		])
	})

	test('other code, empty code and code without states throw a message for the user', () => {
		expect(() => convert('flowchart TD\n  A --> B')).toThrow(MermaidError)
		expect(() => convert('')).toThrow(MermaidError)
		expect(() => convert('stateDiagram-v2\n  direction LR')).toThrow('This state diagram has no states to draw.')
	})
})
