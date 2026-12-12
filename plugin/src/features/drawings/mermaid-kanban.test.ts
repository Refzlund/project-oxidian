import { describe, expect, test } from 'bun:test'
import type { Rect } from './geometry'
import { kanbanToElements } from './mermaid-kanban'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { type BoxElement, isBox, isPath } from './model'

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

const convert = (source: string, at = { x: 0, y: 0 }) => kanbanToElements(source, at, measure, seeded(7))
const cardsOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame')
const framesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => el.type === 'frame')
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const encloses = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

/** The card whose text starts with `start`. */
function card(result: MermaidResult, start: string): BoxElement {
	const found = cardsOf(result).filter((el) => el.text?.startsWith(start))
	if (found.length !== 1) throw new Error(`expected one card starting ${JSON.stringify(start)}, found ${found.length}`)
	return found[0]
}

/** The frame named `name`. */
const column = (result: MermaidResult, name: string) => framesOf(result).find((frame) => frame.name === name)!

/** The docs' full example. */
const fullExample = `---
config:
  kanban:
    ticketBaseUrl: 'https://mermaidchart.atlassian.net/browse/#TICKET#'
---
kanban
  Todo
    [Create Documentation]
    docs[Create Blog about the new diagram]
  [In progress]
    id6[Create renderer so that it works in all cases. We also add some extra text here for testing purposes. And some more just for the extra flare.]
  id9[Ready for deploy]
    id8[Design grammar]@{ assigned: 'knsv' }
  id10[Ready for test]
    id4[Create parsing tests]@{ ticket: MC-2038, assigned: 'K.Sveidqvist', priority: 'High' }
    id66[last item]@{ priority: 'Very Low', assigned: 'knsv' }
  id11[Done]
    id5[define getData]
    id2[Title of diagram is more than 100 chars when user duplicates diagram with 100 char]@{ ticket: MC-2036, priority: 'Very High'}
    id3[Update DB function]@{ ticket: MC-2037, assigned: knsv, priority: 'High' }
  id12[Can't reproduce]
    id3[Weird flickering in Firefox]`

describe('kanban', () => {
	test('the docs’ full example: columns as frames side by side, cards stacked in them', () => {
		const result = convert(fullExample)
		const frames = framesOf(result)
		expect(frames.map((frame) => frame.name)).toEqual(['Todo', 'In progress', 'Ready for deploy', 'Ready for test', 'Done', 'Can\'t reproduce'])
		for (let i = 1; i < frames.length; i++) {
			expect(frames[i].y).toBe(frames[0].y)
			expect(frames[i].h).toBe(frames[0].h)
			expect(frames[i].x).toBeGreaterThan(frames[i - 1].x + frames[i - 1].w)
		}
		const cards = cardsOf(result)
		expect(cards).toHaveLength(10)
		const todo = column(result, 'Todo')
		const [documentation, blog] = [card(result, 'Create Documentation'), card(result, 'Create Blog')]
		expect(encloses(todo, documentation)).toBe(true)
		expect(encloses(todo, blog)).toBe(true)
		expect(blog.y).toBeGreaterThan(documentation.y + documentation.h)
		expect(blog.x).toBe(documentation.x)
		expect(encloses(column(result, 'Can\'t reproduce'), card(result, 'Weird flickering'))).toBe(true)
		for (const one of cards) {
			expect(frames.filter((frame) => encloses(frame, one))).toHaveLength(1)
			for (const other of cards) if (one !== other) expect(overlaps(one, other)).toBe(false)
		}
		// Frames first; a board has no lines.
		expect(result.elements.slice(0, frames.length).every((el) => el.type === 'frame')).toBe(true)
		expect(result.elements.filter(isPath)).toHaveLength(0)
		expect(result.warnings).toEqual(['Ticket links (ticketBaseUrl) were left out: tickets show as plain text.'])
	})

	test('long card text wraps to the card’s width, and cards are left-aligned', () => {
		const result = convert(fullExample)
		const long = card(result, 'Create renderer')
		expect(long.w).toBe(200)
		expect(long.align).toBe('left')
		for (const line of long.text!.split('\n')) expect(measure(line, 16).w).toBeLessThanOrEqual(176)
		expect(long.h).toBeGreaterThan(100)
	})

	test('card data adds a line naming the ticket, who has it and the priority; a barred priority outlines the card', () => {
		const result = convert(fullExample)
		const tests = card(result, 'Create parsing tests')
		// (The details line wraps like any other text.)
		expect(tests.text).toBe('Create parsing tests\nMC-2038 · K.Sveidqvist\n· High')
		expect(tests.stroke).toBe('#ffa500')
		expect(tests.strokeWidth).toBe(3)
		expect(card(result, 'last item').stroke).toBe('#add8e6')
		expect(card(result, 'Title of diagram').stroke).toBe('#ff0000')
		expect(card(result, 'Design grammar').text).toBe('Design grammar\nknsv')
		expect(card(result, 'Design grammar').stroke).toBeUndefined()
		expect(card(result, 'define getData').text).toBe('define getData')
	})

	test('the docs’ metadata example, and data over several lines', () => {
		const result = convert(`kanban
todo[Todo]
  id3[Update Database Function]@{ ticket: MC-2037, assigned: 'knsv', priority: 'High' }
  id4[Plan]@{
    assigned: "Ann, Bo"
    priority: 'Low'
  }`)
		expect(column(result, 'Todo')).toBeDefined()
		expect(card(result, 'Update Database').text).toBe('Update Database\nFunction\nMC-2037 · knsv · High')
		expect(card(result, 'Plan').text).toBe('Plan\nAnn, Bo · Low')
		expect(card(result, 'Plan').stroke).toBe('#0000ff')
		expect(result.warnings).toEqual([])
	})

	test('label replaces a card’s text; Medium draws no outline; unknown priorities and data are told', () => {
		const result = convert(`kanban
  c[Column]
    a[Old]@{ label: 'New text', priority: 'Medium' }
    b[Other]@{ priority: 'urgent', icon: 'star' }`)
		expect(card(result, 'New text').text).toBe('New text\nMedium')
		expect(card(result, 'New text').stroke).toBeUndefined()
		expect(card(result, 'Other').stroke).toBeUndefined()
		expect(result.warnings).toEqual([
			'Card data other than assigned, ticket, priority and label was left out.',
			'Priorities other than Very High, High, Medium, Low and Very Low (written just so) were shown as text only.'
		])
	})

	test('a column id written again is the same column: its cards join it', () => {
		const result = convert('kanban\n  todo[Todo]\n    a[One]\n  done[Done]\n    b[Two]\n  todo\n    c[Three]')
		expect(framesOf(result).map((frame) => frame.name)).toEqual(['Todo', 'Done'])
		expect(encloses(column(result, 'Todo'), card(result, 'Three'))).toBe(true)
		expect(card(result, 'Three').y).toBeGreaterThan(card(result, 'One').y)
	})

	test('cards nested deeper still belong to the column above; shapes and quotes give their text', () => {
		const result = convert('kanban\n  col(Column)\n    a((Round))\n      b["Quoted [text]"]\n    c{{Hex}}')
		const frame = column(result, 'Column')
		for (const text of ['Round', 'Quoted \\[text\\]', 'Hex']) expect(encloses(frame, card(result, text))).toBe(true)
	})

	test('icons and classes are left out with a warning; unreadable lines are skipped', () => {
		const result = convert('kanban\n  col[Column]\n    a[Card]\n    ::icon(fa fa-book)\n    :::urgent\n    b[broken')
		expect(result.warnings).toEqual(['Icons on Kanban items (::icon) were left out.', 'Classes on Kanban items (:::) were left out.', 'A line that couldn’t be read was skipped: "b[broken".'])
		expect(cardsOf(result)).toHaveLength(1)
	})

	test('a board of empty columns is its frames, as tall as an empty column', () => {
		const result = convert('kanban\n  a[To do]\n  b[Done]')
		expect(framesOf(result).map((frame) => frame.name)).toEqual(['To do', 'Done'])
		expect(result.elements).toHaveLength(2)
		expect(framesOf(result)[0].h).toBeGreaterThan(40)
	})

	test('a column is at least as wide as its name', () => {
		const result = convert('kanban\n  a[A column with a really very long name indeed]\n    x[x]')
		const frame = framesOf(result)[0]
		expect(frame.w).toBeGreaterThanOrEqual(measure('A column with a really very long name indeed', 16).w)
	})

	test('the board is placed at the given point', () => {
		const result = convert(fullExample, { x: 10, y: 20 })
		expect(Math.min(...result.elements.map((el) => el.x))).toBe(10)
		expect(Math.min(...result.elements.map((el) => el.y))).toBe(48)
	})

	test('a board with no columns is an error', () => {
		expect(() => convert('kanban')).toThrow(MermaidError)
		expect(() => convert('kanban\n  ::icon(x)')).toThrow('This Kanban board has no columns to draw.')
	})
})
