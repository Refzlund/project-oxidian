/*
	──────────────────────────────
	  Mermaid block diagrams to shapes
	──────────────────────────────
	Reads `block-beta` / `block` code and places its blocks on a grid, as Mermaid does: `columns n` per
	level (all in one row when unset), blocks filling each row left to right and wrapping, `id:n` and
	`space:n` spanning columns, and each composite `block … end` a frame holding its own grid. Links
	become arrows attached to the blocks they join; `classDef` / `class` / `style` colour the blocks.

	→ KEY: the layout is the author's grid, not a layered one: a level's columns are all as wide as its
	  widest block needs, blocks with square sides stretch across the columns they span, and a
	  composite's frame stretches across its span with its grid widened to match.
	→ NOTE: the canvas has no block arrows, hexagons, cylinders and the like: a block arrow
	  (`<["Yes"]>(right)`) becomes a rectangle with an arrow sign in its label ("Yes →"), the other
	  shapes the nearest the canvas has, with warnings. A link to a composite ends at its frame without
	  being attached (frames don't hold arrows).
	→ GOTCHA: line breaks mean nothing in a block diagram (`a b c` and `columns 2 a b` are statements on
	  one line), so the code is read as a stream of tokens, not line by line; only `classDef`, `class`
	  and `style` run to the end of their line.
*/

import { attachPoint, center, type Point, type Rect } from './geometry'
import { coloursOf, fontSize, labelText, MermaidError, plainLabel, quoteOf, Shapes, styleLeftOutWarning, unwrappedLines, type BoxLook, type Colours, type MeasureLabel, type MermaidResult, type Size } from './mermaid-common'
import type { BoxElement, HeadType } from './model'

/** What to tell the person when there's nothing to draw. */
const emptyMessage = 'This block diagram has no blocks to draw.'

/** Space between neighbouring cells of a grid, both ways. */
const cellGap = 16
/** Space inside a composite's frame around its grid. */
const framePad = 16
/** Space kept above a named frame for its name, which the canvas draws just above it. */
const nameRoom = 28
/** The height of an empty row (one with only `space` in it), as tall as a plain block. */
const blockHeight = 44
/** The narrowest a column gets, when nothing in it has a width of its own. */
const leastColumn = 40

/*
	──────────────────────────────
	          What's read
	──────────────────────────────
*/

/** A block: a shape with a label. */
interface Block {
	id: string
	/** Its label as shown (Markdown); its id when it has none. */
	text: string
	/** Its shape's name (as the flowchart names them: `rectangle`, `rounded`, `hexagon`, …), or `block arrow`. */
	shape: string
	/** How many columns it spans. */
	span: number
}

/** A composite block: a grid of its own, drawn as a frame. */
interface Composite {
	/** Its id, when it has one (`block:id`); links name it. */
	id?: string
	/** Its frame's name (plain text): its label, else its id; none for `block … end`. */
	name?: string
	/** How many columns its grid has; unset puts everything in one row. */
	columns?: number
	/** How many columns of its parent's grid it spans. */
	span: number
	cells: Cell[]
}

/** What fills a place in a grid: a block, empty space, or a composite. */
type Cell = { kind: 'block'; id: string } | { kind: 'space'; span: number } | { kind: 'composite'; composite: Composite }

/** A link between two blocks or composites. */
interface Link {
	from: string
	to: string
	line: 'solid' | 'dotted' | 'thick'
	startHead: HeadType
	endHead: HeadType
	text?: string
}

/** A block diagram as read. */
interface BlockDiagram {
	/** The top level's grid (not drawn as a frame). */
	root: Composite
	/** Every block, by id, in the order first mentioned. */
	blocks: Map<string, Block>
	/** Every composite with an id, by id. */
	composites: Map<string, Composite>
	links: Link[]
	/** Colours of each class (`classDef`); `default` applies to blocks without a class. */
	classes: Map<string, Colours>
	/** The classes `class` lines give each block, by block id, in the order given (a line may come before the block). */
	classesOf: Map<string, string[]>
	/** Colours from `style` lines, by block id; they win over classes. */
	styles: Map<string, Colours>
	/** Distinct sentences for the user. */
	warnings: Set<string>
}

/*
	──────────────────────────────
	        Reading the code
	──────────────────────────────
*/

/** Thrown while reading a block's shape: the rest of its line is skipped and the user told. */
class UnreadableToken extends Error {}

/** How a block's label is opened and closed, and the shape each closing gives (longest openers first). */
const shapeBrackets: { open: string; close: string[]; shape: string[] }[] = [
	{ open: '(((', close: [')))'], shape: ['double circle'] },
	{ open: '((', close: ['))'], shape: ['circle'] },
	{ open: '([', close: ['])'], shape: ['stadium'] },
	{ open: '(', close: [')'], shape: ['rounded'] },
	{ open: '[[', close: [']]'], shape: ['subroutine'] },
	{ open: '[(', close: [')]'], shape: ['database'] },
	{ open: '[/', close: ['/]', '\\]'], shape: ['parallelogram', 'trapezoid'] },
	{ open: '[\\', close: ['\\]', '/]'], shape: ['parallelogram', 'trapezoid'] },
	{ open: '[', close: [']'], shape: ['rectangle'] },
	{ open: '{{', close: ['}}'], shape: ['hexagon'] },
	{ open: '{', close: ['}'], shape: ['diamond'] },
	{ open: '>', close: [']'], shape: ['asymmetric'] }
]

/** The sign each block-arrow direction shows. */
const arrowSigns: Record<string, string> = { right: '→', left: '←', up: '↑', down: '↓', x: '↔', y: '↕' }

/** HTML character references people write in block labels (`&nbsp;` pads a block arrow). */
const htmlEntities: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

/** A block's id: anything but blanks and the characters that start shapes, links and spans. */
const blockId = /[^()[\]{}\s<>:=-]+/y
/** A link, without a label: its start mark, its run and its end mark. */
const plainLinks = [/([xo<]?)(-{2,})([-xo>])/y, /([xo<]?)(={2,})([=xo>])/y, /([xo<]?)-?(\.+)-([xo>]?)/y]
/** The start of a link with a quoted label in it (`-- "text" -->`). */
const labelledLinkStart = /([xo<]?)(--|==|-\.)\s*(?=")/y

/** A label as written (quotes and all) as plain text: quotes off, `<br>` a new line, character codes decoded. */
function labelOf(raw: string): string {
	return labelText(raw.trim().replace(/&(\w+);/g, (whole, name: string) => htmlEntities[name.toLowerCase()] ?? whole))
}

/** A label as written (quotes and all) as a shape shows it (Markdown): a Markdown string as it is, other text as written. */
function shownLabel(raw: string): string {
	return /^"`[\s\S]*`"$/.test(raw.trim()) ? labelOf(raw) : plainLabel(labelOf(raw))
}

/** What a link's end character draws: `>` / `<` an arrow, `o` a circle, `x` a cross (as a bar). */
function headOf(mark: string): HeadType {
	if (mark === '>' || mark === '<') return 'arrow'
	if (mark === 'o') return 'circle'
	if (mark === 'x') return 'bar'
	return 'none'
}

/** A block diagram's body, read left to right. */
class Scanner {
	/** Where reading has got to. */
	i = 0

	/** @param text - The code after the header. */
	constructor(readonly text: string) {}

	/** Whether everything has been read. */
	get done(): boolean {
		return this.i >= this.text.length
	}

	/** Moves past blank space and line breaks. */
	skipSpace(): void {
		while (this.i < this.text.length && /\s/.test(this.text[this.i])) this.i++
	}

	/**
	 * Reads `pattern` where reading has got to, and moves past it.
	 * @param pattern - A sticky (`y`) pattern.
	 * @returns The match, or null (without moving) when the text here doesn't match.
	 */
	take(pattern: RegExp): RegExpExecArray | null {
		pattern.lastIndex = this.i
		const found = pattern.exec(this.text)
		if (found) this.i = pattern.lastIndex
		return found
	}

	/** The rest of the current line (without its line break), moving past it. */
	restOfLine(): string {
		const end = this.text.indexOf('\n', this.i)
		const line = this.text.slice(this.i, end < 0 ? this.text.length : end)
		this.i = end < 0 ? this.text.length : end + 1
		return line
	}

	/**
	 * Reads a label up to the first of `closers`: a quoted one up to its closing quote, then the closer.
	 * @returns The label as written (quotes and all), and which closer ended it.
	 * @throws UnreadableToken when no closer comes.
	 */
	labelUntil(closers: string[]): { raw: string; closer: number } {
		const from = this.i
		let searchFrom = from
		const lead = /\s*"/y
		lead.lastIndex = from
		if (lead.test(this.text)) {
			const endQuote = this.text.indexOf('"', lead.lastIndex)
			if (endQuote < 0) throw new UnreadableToken('unclosed quote')
			searchFrom = endQuote + 1
		}
		let best = -1
		let closer = -1
		closers.forEach((close, k) => {
			const at = this.text.indexOf(close, searchFrom)
			if (at >= 0 && (best < 0 || at < best)) {
				best = at
				closer = k
			}
		})
		if (best < 0) throw new UnreadableToken('unclosed label')
		this.i = best + closers[closer].length
		return { raw: this.text.slice(from, best), closer }
	}
}

/** A block as mentioned: its id and what this mention says of its label and shape. */
interface Mention {
	id: string
	/** Its label as written (quotes and all), when this mention gives one. */
	raw?: string
	/** Its label as shown (Markdown). */
	text?: string
	shape?: string
}

/**
 * Reads a block mention: its id, then a shape with its label or a block arrow.
 * @returns The mention, or null (without moving) when no id starts here.
 * @throws UnreadableToken when a shape or block arrow isn't closed.
 */
function readMention(scanner: Scanner): Mention | null {
	const id = scanner.take(blockId)
	if (!id) return null
	const mention: Mention = { id: id[0] }
	const { text } = scanner
	if (text.startsWith('<[', scanner.i)) {
		scanner.i += 2
		const { raw } = scanner.labelUntil([']>'])
		const directions = scanner.take(/\s*\(([^)]*)\)/y)
		if (!directions) throw new UnreadableToken('block arrow without directions')
		const signs = directions[1]
			.split(',')
			.map((direction) => arrowSigns[direction.trim()] ?? '')
			.join('')
		const label = shownLabel(raw)
		mention.text = [label, signs].filter(Boolean).join(' ')
		mention.shape = 'block arrow'
		return mention
	}
	const bracket = shapeBrackets.find((b) => text.startsWith(b.open, scanner.i))
	if (bracket) {
		scanner.i += bracket.open.length
		const { raw, closer } = scanner.labelUntil(bracket.close)
		mention.raw = raw
		mention.text = shownLabel(raw)
		mention.shape = bracket.shape[closer]
	}
	return mention
}

/**
 * Reads a link and its label, if one starts here.
 * @returns The link's look, or null (without moving) when no link starts here.
 * @throws UnreadableToken when a labelled link never ends.
 */
function readLink(scanner: Scanner): Omit<Link, 'from' | 'to'> | null {
	const labelled = scanner.take(labelledLinkStart)
	if (labelled) {
		const { raw } = scanner.labelUntil(['--', '==', '-.', '.-'])
		// The label's end is where its closing run starts; read the run itself again from there.
		scanner.i -= 2
		const end = plainLinks.map((pattern) => scanner.take(pattern)).find(Boolean)
		if (!end) throw new UnreadableToken('unfinished link')
		const line = labelled[2] === '==' ? 'thick' : labelled[2] === '-.' ? 'dotted' : 'solid'
		const text = shownLabel(raw)
		return { line, startHead: headOf(labelled[1]), endHead: headOf(end[3]), ...(text ? { text } : {}) }
	}
	for (const pattern of plainLinks) {
		const found = scanner.take(pattern)
		if (!found) continue
		const line = found[2][0] === '=' ? 'thick' : found[2][0] === '.' ? 'dotted' : 'solid'
		return { line, startHead: headOf(found[1]), endHead: headOf(found[3]) }
	}
	return null
}

/** How far the statement being read has got. */
interface StatementState {
	/** The block or composite last mentioned in it; none before its first. */
	last: string | null
	/** The block its last mention made, which a span (`:n`) right after it sets; none when it was known already. */
	made: Block | null
	/** A link read whose far end hasn't come yet. */
	link: Omit<Link, 'from' | 'to'> | null
}

/** A block diagram's first word. */
const blockHeader = /^block(?:-beta)?(?![\w:-])/

/**
 * Reads a block diagram's code.
 * @throws MermaidError when it doesn't start with `block-beta` or `block`.
 */
function parseBlocks(source: string): BlockDiagram {
	const body = unwrappedLines(source)
		.filter((line) => !line.trim().startsWith('%%'))
		.join('\n')
		.trim()
	const header = blockHeader.exec(body)
	if (!header) throw new MermaidError('This doesn’t look like a Mermaid block diagram: it should start with “block-beta” or “block”.')

	const root: Composite = { span: 1, cells: [] }
	const diagram: BlockDiagram = { root, blocks: new Map(), composites: new Map(), links: [], classes: new Map(), classesOf: new Map(), styles: new Map(), warnings: new Set() }
	const { warnings } = diagram
	const scanner = new Scanner(body.slice(header[0].length))
	/** The composites open now, innermost last (the top level first). */
	const open: Composite[] = [root]
	/** Where the statement being read has got to. */
	const reading: StatementState = { last: null, made: null, link: null }
	/** Ends the statement being read (a new one starts with the next block). */
	const endStatement = () => {
		reading.last = null
		reading.made = null
	}

	const skipLine = (from: number) => {
		scanner.i = from
		warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(scanner.restOfLine().trim())}.`)
		endStatement()
		reading.link = null
	}
	const mentioned = (mention: Mention) => {
		const known = diagram.blocks.get(mention.id)
		reading.made = null
		if (!known && !diagram.composites.has(mention.id)) {
			const block: Block = { id: mention.id, text: mention.text ?? plainLabel(mention.id), shape: mention.shape ?? 'rectangle', span: 1 }
			diagram.blocks.set(mention.id, block)
			open[open.length - 1].cells.push({ kind: 'block', id: mention.id })
			reading.made = block
		} else if (known) {
			// A block written again keeps its place; a label or shape given now replaces the first.
			if (mention.text !== undefined) known.text = mention.text
			if (mention.shape !== undefined) known.shape = mention.shape
		}
		if (reading.link && reading.last !== null) diagram.links.push({ from: reading.last, to: mention.id, ...reading.link })
		reading.link = null
		reading.last = mention.id
	}

	for (;;) {
		scanner.skipSpace()
		if (scanner.done) break
		const start = scanner.i
		let found: RegExpExecArray | null
		try {
			if ((found = scanner.take(/(classDef|class|style)[ \t]+/y))) {
				readStyling(diagram, found[1], scanner.restOfLine())
				endStatement()
				continue
			}
			if (scanner.take(/acc(?:Title|Descr)\s*:/y)) {
				scanner.restOfLine()
				continue
			}
			if (scanner.take(/accDescr\s*\{/y)) {
				const close = scanner.text.indexOf('}', scanner.i)
				scanner.i = close < 0 ? scanner.text.length : close + 1
				continue
			}
			if ((found = scanner.take(/columns\s+(auto|\d+)\b/y))) {
				const columns = found[1] === 'auto' ? undefined : Math.max(1, Number(found[1]))
				const current = open[open.length - 1]
				if (columns === undefined) delete current.columns
				else current.columns = columns
				endStatement()
				continue
			}
			if ((found = scanner.take(/space(?::(\d+))?\b/y))) {
				const space = { kind: 'space' as const, span: Math.max(1, Number(found[1] ?? 1)) }
				open[open.length - 1].cells.push(space)
				endStatement()
				continue
			}
			if (scanner.take(/block:/y)) {
				const mention = readMention(scanner)
				if (!mention) throw new UnreadableToken('composite without an id')
				const composite: Composite = { id: mention.id, name: mention.raw !== undefined ? labelOf(mention.raw).replace(/\s*\n\s*/g, ' ') : mention.id, span: 1, cells: [] }
				const size = scanner.take(/:(\d+)/y)
				if (size) composite.span = Math.max(1, Number(size[1]))
				diagram.composites.set(mention.id, composite)
				open[open.length - 1].cells.push({ kind: 'composite', composite })
				open.push(composite)
				endStatement()
				continue
			}
			if (scanner.take(/block\b/y)) {
				const composite: Composite = { span: 1, cells: [] }
				open[open.length - 1].cells.push({ kind: 'composite', composite })
				open.push(composite)
				endStatement()
				continue
			}
			if (scanner.take(/end\b/y)) {
				if (open.length > 1) open.pop()
				else warnings.add('An “end” with no composite block open was skipped.')
				endStatement()
				continue
			}
			if ((found = scanner.take(/:(\d+)/y))) {
				// A span goes with the block just made; after a block written before, it changes nothing.
				if (reading.made) reading.made.span = Math.max(1, Number(found[1]))
				continue
			}
			const link = readLink(scanner)
			if (link) {
				if (reading.last === null) throw new UnreadableToken('link without a start')
				reading.link = link
				continue
			}
			const mention = readMention(scanner)
			if (!mention) throw new UnreadableToken('unexpected character')
			mentioned(mention)
		} catch (error) {
			if (!(error instanceof UnreadableToken)) throw error
			skipLine(start)
		}
	}
	if (reading.link) warnings.add('A link with nothing after it was left out.')
	if (open.length > 1) warnings.add('A composite block wasn’t closed with “end”; it was closed at the end of the code.')
	return diagram
}

/**
 * Reads a `classDef`, `class` or `style` line into the diagram's colours.
 * @param keyword - Which of the three.
 * @param rest - The line after the keyword.
 */
function readStyling(diagram: BlockDiagram, keyword: string, rest: string): void {
	const found = /^(\S+(?:,\s*\S+)*)\s+(.*)$/.exec(rest.trim())
	if (!found) {
		diagram.warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(`${keyword} ${rest.trim()}`)}.`)
		return
	}
	const names = found[1].split(',').map((name) => name.trim())
	if (keyword === 'class') {
		for (const id of names) diagram.classesOf.set(id, [...(diagram.classesOf.get(id) ?? []), found[2].trim()])
		return
	}
	const { colours, leftOut } = coloursOf(found[2])
	if (leftOut) diagram.warnings.add(styleLeftOutWarning)
	const into = keyword === 'classDef' ? diagram.classes : diagram.styles
	for (const name of names) into.set(name, { ...into.get(name), ...colours })
}

/*
	──────────────────────────────
	          The grid
	──────────────────────────────
	Sizes go bottom up (a composite is as big as its grid needs), places top down (a composite given
	more width than it needs widens its columns to fill it).
*/

/** How each shape is drawn on the canvas; `near` names the substitute when it isn't the same shape. */
const canvasShapes: Record<string, { type: 'rectangle' | 'ellipse' | 'diamond'; radius?: number; near?: string }> = {
	rectangle: { type: 'rectangle' },
	rounded: { type: 'rectangle', radius: 12 },
	stadium: { type: 'rectangle', radius: 999 },
	circle: { type: 'ellipse' },
	'double circle': { type: 'ellipse', near: 'a circle' },
	diamond: { type: 'diamond' }
}

/** How a shape is drawn here: the same shape when there is one, otherwise a rectangle. */
const canvasShapeOf = (shape: string) => canvasShapes[shape] ?? { type: 'rectangle' as const, near: 'a rectangle' }

/**
 * Whether a block stretches across the columns it spans: those with straight sides do; circles and
 * diamonds keep their shape, and a block arrow (a sign in a box) its size.
 */
const stretches = (block: Block) => block.shape !== 'block arrow' && canvasShapeOf(block.shape).type === 'rectangle'

/** The size a block needs for its label, by its shape (curved and slanted sides need more room). */
function blockSize(block: Block, measure: MeasureLabel): Size {
	const label = block.text ? measure(block.text, fontSize) : { w: 0, h: 0 }
	if (block.shape === 'circle' || block.shape === 'double circle') {
		// The label's box fits inside a circle whose diameter is that box's diagonal.
		const side = Math.ceil(Math.max(64, Math.hypot(label.w + 24, label.h + 16)))
		return { w: side, h: side }
	}
	if (block.shape === 'diamond') return { w: Math.ceil(Math.max(120, 2 * label.w + 24)), h: Math.ceil(Math.max(64, 2 * label.h + 16)) }
	const h = Math.ceil(Math.max(blockHeight, label.h + 24))
	// A stadium's round ends take half its height each.
	const w = block.shape === 'stadium' ? label.w + h + 8 : label.w + 40
	return { w: Math.ceil(Math.max(80, w)), h }
}

/** A cell placed in its level's grid: its row, first column and span. */
interface GridPlace {
	cell: Cell
	row: number
	column: number
	span: number
}

/** A level's grid: how many columns it has and where each cell goes, filling rows left to right. */
function gridOf(composite: Composite, diagram: BlockDiagram): { columns: number; places: GridPlace[]; rows: number } {
	const spans = composite.cells.map((cell) => spanOf(cell, diagram))
	const columns = composite.columns ?? Math.max(1, spans.reduce((sum, span) => sum + span, 0))
	const places: GridPlace[] = []
	let row = 0
	let column = 0
	composite.cells.forEach((cell, i) => {
		const span = Math.min(spans[i], columns)
		if (column + span > columns) {
			row++
			column = 0
		}
		places.push({ cell, row, column, span })
		column += span
	})
	return { columns, places, rows: places.length ? row + 1 : 0 }
}

/** How many columns a cell spans, as written. */
function spanOf(cell: Cell, diagram: BlockDiagram): number {
	if (cell.kind === 'space') return cell.span
	if (cell.kind === 'composite') return cell.composite.span
	return diagram.blocks.get(cell.id)!.span
}

/** Lays out a block diagram's grids: each block's box and each composite's frame, from the diagram's top-left. */
class GridLayout {
	/** Each block's box, by id. */
	readonly blocks = new Map<string, Rect>()
	/** Each composite's frame, outer before inner. */
	readonly frames: { composite: Composite; rect: Rect }[] = []
	/** The size each cell needs, worked out once. */
	#needs = new Map<Cell | Composite, Size>()

	/** @param measure - Measures labels, so blocks fit their text. */
	constructor(
		private readonly diagram: BlockDiagram,
		private readonly measure: MeasureLabel
	) {}

	/** Places everything, the top level as wide as it needs. */
	run(): void {
		const root = this.diagram.root
		this.place(root, { x: 0, y: 0 }, this.gridSize(root).w)
	}

	/** The size a cell needs: a block's for its label, a composite's for its grid and frame. */
	cellSize(cell: Cell): Size {
		if (cell.kind === 'space') return { w: 0, h: blockHeight }
		if (cell.kind === 'block') return this.#remember(cell, () => blockSize(this.diagram.blocks.get(cell.id)!, this.measure))
		const { composite } = cell
		return this.#remember(cell, () => {
			const grid = this.gridSize(composite)
			const name = composite.name ? this.measure(composite.name, fontSize).w + 16 : 0
			return { w: Math.ceil(Math.max(grid.w + 2 * framePad, name)), h: Math.ceil(grid.h + 2 * framePad + (composite.name ? nameRoom : 0)) }
		})
	}

	/** The size a level's grid needs: its columns as wide as its widest cell needs, each row as tall as its tallest. */
	gridSize(composite: Composite): Size {
		return this.#remember(composite, () => {
			const { columns, places, rows } = gridOf(composite, this.diagram)
			return { w: columns * this.unit(composite) + (columns - 1) * cellGap, h: this.rowHeights(places, rows).reduce((sum, h) => sum + h, 0) + Math.max(0, rows - 1) * cellGap }
		})
	}

	/** The width one column of a level needs: enough for each cell's share of the columns it spans. */
	unit(composite: Composite): number {
		const { places } = gridOf(composite, this.diagram)
		let unit = leastColumn
		for (const place of places) unit = Math.max(unit, (this.cellSize(place.cell).w - (place.span - 1) * cellGap) / place.span)
		return Math.ceil(unit)
	}

	/** Each row's height: its tallest cell's. */
	rowHeights(places: GridPlace[], rows: number): number[] {
		const heights = new Array<number>(rows).fill(0)
		for (const place of places) heights[place.row] = Math.max(heights[place.row], this.cellSize(place.cell).h)
		return heights
	}

	/**
	 * Places a level's grid with its top-left at `origin`, `width` wide (at least what it needs): each
	 * cell across the columns it spans, centred in its row.
	 */
	place(composite: Composite, origin: Point, width: number): void {
		const { columns, places, rows } = gridOf(composite, this.diagram)
		const unit = Math.max(this.unit(composite), (width - (columns - 1) * cellGap) / columns)
		const heights = this.rowHeights(places, rows)
		const tops: number[] = []
		heights.reduce((top, h, row) => {
			tops[row] = top
			return top + h + cellGap
		}, origin.y)

		for (const place of places) {
			const x = origin.x + place.column * (unit + cellGap)
			const w = place.span * unit + (place.span - 1) * cellGap
			const need = this.cellSize(place.cell)
			const y = tops[place.row] + (heights[place.row] - need.h) / 2
			const { cell } = place
			if (cell.kind === 'block') {
				const block = this.diagram.blocks.get(cell.id)!
				const blockW = stretches(block) ? w : need.w
				this.blocks.set(cell.id, { x: x + (w - blockW) / 2, y, w: blockW, h: need.h })
			} else if (cell.kind === 'composite') {
				const top = cell.composite.name ? nameRoom : 0
				const rect = { x, y: y + top, w, h: need.h - top }
				this.frames.push({ composite: cell.composite, rect })
				this.place(cell.composite, { x: x + framePad, y: rect.y + framePad }, w - 2 * framePad)
			}
		}
	}

	/** A size worked out once per cell or level. */
	#remember(key: Cell | Composite, work: () => Size): Size {
		let size = this.#needs.get(key)
		if (!size) {
			size = work()
			this.#needs.set(key, size)
		}
		return size
	}
}

/*
	──────────────────────────────
	        Making elements
	──────────────────────────────
*/

/** A block's colours: the `default` class's (when it has no class), its classes', then its own `style`. */
function blockColours(block: Block, diagram: BlockDiagram): Colours {
	const classes = diagram.classesOf.get(block.id) ?? []
	const colours: Colours = { ...(classes.length ? {} : diagram.classes.get('default')) }
	for (const name of classes) Object.assign(colours, diagram.classes.get(name))
	return Object.assign(colours, diagram.styles.get(block.id))
}

/**
 * The canvas elements for Mermaid block-diagram code (`block-beta` / `block`): a shape for each block
 * and a frame for each composite, placed on the author's grid, and an arrow for each link.
 * @throws MermaidError when the code isn't a block diagram, or has no blocks.
 * @example blockToElements('block-beta\n  columns 2\n  a b c', { x: 0, y: 0 }, measure, Math.random)
 */
export function blockToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const diagram = parseBlocks(source)
	if (!diagram.blocks.size) throw new MermaidError(emptyMessage)
	const layout = new GridLayout(diagram, measure)
	layout.run()
	const shapes = new Shapes(random)
	for (const warning of diagram.warnings) shapes.warnings.add(warning)

	const frames = new Map<string, BoxElement>()
	for (const { composite, rect } of layout.frames) {
		const frame = shapes.frame(rect, composite.name ?? '')
		if (composite.id !== undefined) frames.set(composite.id, frame)
	}

	const substitutes: string[] = []
	const made = new Map<string, BoxElement>()
	let blockArrows = false
	for (const block of diagram.blocks.values()) {
		const shape = canvasShapeOf(block.shape)
		if (block.shape === 'block arrow') blockArrows = true
		else if (shape.near) substitutes.push(`${block.shape} (${block.id}) as ${shape.near}`)
		const look: BoxLook = { ...(shape.radius ? { radius: shape.radius } : {}), ...blockColours(block, diagram) }
		made.set(block.id, shapes.box(shape.type, layout.blocks.get(block.id)!, block.text, look))
	}
	if (blockArrows) shapes.warnings.add('Block arrows were drawn as rectangles with an arrow sign (→) in their label.')
	if (substitutes.length) shapes.warnings.add(`Shapes the canvas has no match for were drawn as the nearest one: ${substitutes.join(', ')}.`)

	for (const link of diagram.links) {
		const look = {
			startHead: link.startHead,
			endHead: link.endHead,
			...(link.line === 'dotted' ? { strokeStyle: 'dashed' as const } : {}),
			...(link.line === 'thick' ? { strokeWidth: 4 } : {}),
			...(link.text ? { text: link.text } : {})
		}
		if (link.startHead === 'bar' || link.endHead === 'bar') shapes.warnings.add('Cross ends (x) were drawn as bar ends.')
		const from = made.get(link.from) ?? frames.get(link.from)
		const to = made.get(link.to) ?? frames.get(link.to)
		if (!from || !to) continue
		if (from.type !== 'frame' && to.type !== 'frame') {
			shapes.connect(from, to, look)
			continue
		}
		// A frame can't hold an arrow's end: that end stops at its outline, facing the other end.
		shapes.warnings.add('Links to or from a composite block end at its frame without being attached to it, since frames don’t hold arrows.')
		const points = [attachPoint(from, center(to)), attachPoint(to, center(from))]
		shapes.path(points, look, { ...(from.type !== 'frame' ? { start: from } : {}), ...(to.type !== 'frame' ? { end: to } : {}) })
	}
	return shapes.result(at, emptyMessage)
}
