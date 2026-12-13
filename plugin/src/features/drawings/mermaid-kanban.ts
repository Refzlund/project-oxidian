/*
	──────────────────────────────
	   Mermaid Kanban boards to shapes
	──────────────────────────────
	Reads a Mermaid `kanban` board into the canvas's own shapes: each column as a frame named by its
	title, side by side in the order written, and its cards as boxes stacked in it, top to bottom.

	→ KEY: as in Mermaid, the first item's indent is the columns' indent: an item indented that far is
	  a column, anything indented further is a card of the column above it (however deep).
	→ NOTE: a card's `@{ … }` data adds a line under its text naming its ticket, who it's assigned to
	  and its priority; a priority Mermaid draws a bar for (Very High, High, Low, Very Low) also gives the
	  card an outline in Mermaid's colour for it. `label` replaces the card's text.
	→ NOTE: a column id written again (`todo[Todo]` … `todo`) is the same column, as in Mermaid: its
	  cards join it, and a new title replaces the old.
*/

import type { Point } from './geometry'
import { fontSize, labelText, MermaidError, plainLabel, quoteOf, Shapes, sourceLines, type MeasureLabel, type MermaidResult, type SourceLine } from './mermaid-common'
import { settingValue, wrappedLabel } from './mermaid-common'

/** A card's settings from its `@{ … }` data, as written (quotes taken off). */
interface CardData {
	assigned?: string
	ticket?: string
	priority?: string
	/** Text that replaces the card's own. */
	label?: string
}

/** A card on the board. */
interface Card {
	/** Its text as written (quotes and all). */
	text: string
	/** What its `@{ … }` data says (nothing when it has none). */
	data: CardData
}

/** A column of the board, with its cards in order. */
interface Column {
	/** Its id: what's written before its title's brackets, or its title when it has no id. */
	id: string
	/** Its title as written (quotes and all). */
	title: string
	cards: Card[]
}

/** An item's shape brackets (opening, closing), longest first so `((` is tried before `(`; a card's shape isn't drawn. */
const brackets: [string, string][] = [
	['((', '))'],
	['))', '(('],
	['{{', '}}'],
	['(-', '-)'],
	['(', ')'],
	[')', '('],
	['[', ']']
]

/** The priorities Mermaid draws a bar for, and the bar's colour. */
const priorityColours = new Map([
	['Very High', '#ff0000'],
	['High', '#ffa500'],
	['Low', '#0000ff'],
	['Very Low', '#add8e6']
])
/** The priority Mermaid accepts and draws no bar for. */
const quietPriority = 'Medium'

/**
 * The lines of the board joined where `@{ … }` data or a quoted label runs over several, each kept
 * with the indent of its first line.
 */
function joinedLines(lines: SourceLine[]): SourceLine[] {
	const joined: SourceLine[] = []
	let open: SourceLine | null = null
	const unfinished = (text: string) => {
		const quotes = (text.match(/"/g)?.length ?? 0) % 2 === 1
		const data = text.indexOf('@{')
		return quotes || (data >= 0 && !text.slice(data).includes('}'))
	}
	for (const line of lines) {
		if (open) {
			open.text += `\n${line.text}`
			if (!unfinished(open.text)) open = null
			continue
		}
		const copy = { ...line }
		joined.push(copy)
		if (unfinished(copy.text)) open = copy
	}
	return joined
}

/**
 * The settings in a card's `@{ … }` data: `key: value` pairs, split at commas (or, when the data runs
 * over several lines, one a line), their values' quotes taken off.
 * @param leftOut - Gets the keys that aren't drawn.
 */
function dataOf(written: string, leftOut: Set<string>): CardData {
	const pairs = written.includes('\n') ? written.split('\n') : (written.match(/(?:'[^']*'|"[^"]*"|[^,])+/g) ?? [])
	const data: CardData = {}
	for (const pair of pairs) {
		const colon = pair.indexOf(':')
		if (colon < 0) continue
		const key = pair.slice(0, colon).trim()
		const value = pair
			.slice(colon + 1)
			.trim()
			.replace(/^(['"])([\s\S]*)\1$/, '$2')
		if (!value) continue
		if (key === 'assigned' || key === 'ticket' || key === 'priority' || key === 'label') data[key] = value
		else leftOut.add(key)
	}
	return data
}

/**
 * One item of the board: its id (if it has one), its text as written and its data.
 * @returns Null for a line that isn't an item.
 */
function itemOf(line: string, leftOut: Set<string>): { id: string; text: string; data: CardData } | null {
	const at = line.indexOf('@{')
	const head = (at < 0 ? line : line.slice(0, at)).trim()
	const data = at < 0 ? {} : dataOf(line.slice(at + 2, line.lastIndexOf('}')), leftOut)
	for (const [open, close] of brackets) {
		const start = head.indexOf(open)
		// (The id before the shape has no blank space or brackets in it.)
		if (start < 0 || !head.endsWith(close) || head.length < start + open.length + close.length || /[\s()[\]{}]/.test(head.slice(0, start))) continue
		const text = head.slice(start + open.length, head.length - close.length)
		return { id: head.slice(0, start) || text, text, data }
	}
	if (!head || /[()[\]{}]/.test(head)) return null
	return { id: head, text: head, data }
}

/**
 * Reads the board's columns and cards.
 * @param warnings - Gets a sentence for each kind of thing left out and each line skipped.
 * @throws MermaidError when there's no column.
 */
function readBoard(source: string, warnings: Set<string>): Column[] {
	const columns: Column[] = []
	const leftOut = new Set<string>()
	let columnIndent: number | undefined
	let current: Column | undefined
	for (const line of joinedLines(sourceLines(source).slice(1))) {
		if (line.text.startsWith('::icon(')) {
			warnings.add('Icons on Kanban items (::icon) were left out.')
			continue
		}
		if (line.text.startsWith(':::')) {
			warnings.add('Classes on Kanban items (:::) were left out.')
			continue
		}
		if (/^acc(?:Title|Descr)\s*[:{]/i.test(line.text)) continue
		const item = itemOf(line.text, leftOut)
		if (!item) {
			warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(line.text)}.`)
			continue
		}
		columnIndent ??= line.indent
		if (line.indent < columnIndent) warnings.add('An item indented less than the first column was drawn as a column (Mermaid refuses it).')
		if (line.indent <= columnIndent || !current) {
			// A column written again is the same column (its cards join it; a new title wins).
			current = columns.find((column) => column.id === item.id)
			if (current) {
				if (item.text !== item.id || item.data.label) current.title = item.data.label ?? item.text
			} else {
				current = { id: item.id, title: item.data.label ?? item.text, cards: [] }
				columns.push(current)
			}
			continue
		}
		current.cards.push({ text: item.text, data: item.data })
	}
	if (leftOut.size) warnings.add('Card data other than assigned, ticket, priority and label was left out.')
	if (!columns.length) throw new MermaidError('This Kanban board has no columns to draw.')
	return columns
}

/*
	──────────────────────────────
	            Layout
	──────────────────────────────
*/

/** How wide a card is, unless one word in it is wider (Mermaid's column width, less its padding). */
const cardWidth = 200
/** Room inside a card around its text. */
const cardPad = { w: 12, h: 10 }
/** The shortest a card is. */
const leastCard = 44
/** Space between one card and the next. */
const cardGap = 12
/** Space inside a column's frame around its cards. */
const framePad = 16
/** Space kept above a frame for its name, which the canvas draws just above it. */
const frameLabel = 28
/** Space between neighbouring columns. */
const columnGap = 24
/** How tall an empty column is inside. */
const emptyColumn = 40

/** A card's text: its own (or its `label`), then a line naming its ticket, who has it and its priority. */
function cardText(card: Card, measure: MeasureLabel): string {
	const inside = cardWidth - 2 * cardPad.w
	const details = [card.data.ticket, card.data.assigned, card.data.priority].filter((detail): detail is string => !!detail)
	const lines = [wrappedLabel(card.data.label ?? card.text, inside, measure)]
	if (details.length) lines.push(wrappedLabel(details.join(' · '), inside, measure))
	return lines.join('\n')
}

/**
 * The canvas's shapes for Mermaid `kanban` code: columns as frames side by side, their cards as boxes
 * stacked in them.
 * @param at - Where the board's top-left corner goes.
 * @throws MermaidError when the code has no columns.
 */
export function kanbanToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const shapes = new Shapes(random)
	const columns = readBoard(source, shapes.warnings)
	const cards = columns.flatMap((column) => column.cards)
	if (settingValue(source, 'ticketBaseUrl') && cards.some((card) => card.data.ticket)) shapes.warnings.add('Ticket links (ticketBaseUrl) were left out: tickets show as plain text.')
	const unknown = cards.some((card) => card.data.priority && !priorityColours.has(card.data.priority) && card.data.priority !== quietPriority)
	if (unknown) shapes.warnings.add('Priorities other than Very High, High, Medium, Low and Very Low (written just so) were shown as text only.')

	const top = frameLabel
	const laid = columns.map((column) => {
		const texts = column.cards.map((card) => cardText(card, measure))
		const sizes = texts.map((text) => measure(text, fontSize))
		const width = Math.ceil(Math.max(cardWidth, ...sizes.map((size) => size.w + 2 * cardPad.w)))
		return { column, texts, sizes, width }
	})
	const tallest = Math.max(...laid.map(({ sizes }) => sizes.reduce((sum, size) => sum + Math.max(leastCard, Math.ceil(size.h + 2 * cardPad.h)) + cardGap, 0) - (sizes.length ? cardGap : 0)), emptyColumn)

	let x = 0
	for (const { column, texts, sizes, width } of laid) {
		const name = plainLabel(labelText(column.title))
		// A frame is at least as wide as its name, which is drawn along its top.
		const frameWidth = Math.ceil(Math.max(width + 2 * framePad, measure(name, fontSize).w + framePad))
		// Every column is as tall as the fullest, so the board reads as one.
		shapes.frame({ x, y: top, w: frameWidth, h: tallest + 2 * framePad }, name)
		let y = top + framePad
		column.cards.forEach((card, index) => {
			const h = Math.max(leastCard, Math.ceil(sizes[index].h + 2 * cardPad.h))
			const bar = card.data.priority ? priorityColours.get(card.data.priority) : undefined
			shapes.box('rectangle', { x: x + framePad, y, w: width, h }, texts[index], { radius: 6, align: 'left', ...(bar ? { stroke: bar, strokeWidth: 3 } : {}) })
			y += h + cardGap
		})
		x += frameWidth + columnGap
	}
	// A board of empty columns is frames alone, which is still a board (Mermaid draws its columns).
	if (!cards.length) return { elements: shapes.frames.map((frame) => ({ ...frame, x: frame.x + at.x, y: frame.y + at.y })), warnings: [...shapes.warnings] }
	return shapes.result(at, 'This Kanban board has no cards to draw.')
}
