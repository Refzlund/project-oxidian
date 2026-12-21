/*
	──────────────────────────────
	 PDF to Markdown: page layout
	──────────────────────────────
	The second stage of PDF to Markdown (see `markdown.ts`): rows become BLOCKS in reading order. It drops
	running headers and footers, finds a two-column gutter, reads each column top to bottom, finds tables
	whose columns line up, and joins lines into paragraphs and list items.

	→ KEY: every threshold is relative to the font size (or the document's measured line spacing), never an
	  absolute number of points, so a 9 pt journal and a 14 pt handout follow the same rules.
	→ NOTE: a table row is one baseline; a cell that wraps onto a second line breaks the table into text.
	  Tables are deliberately conservative ("only when their columns line up clearly").
*/

import { listMarker, type ListMarker, normalisePieces, type Piece, piecesText, type Row, type Segment } from './markdown-lines'

/** An image placeholder the caller has already saved as an attachment. */
export interface PageImage {
	/** The attachment's name or path, as embedded: `![[name]]`. */
	name: string
	/** The image's top edge in user space (y up), which decides where it sits in the reading order. */
	y: number
	/** Its left edge and width in user space, which decide its column on a two-column page. */
	x?: number
	width?: number
	/** Its height, for whoever moves it (`tools/markdown-pieces.ts`); the layout doesn't need it. */
	height?: number
}

/** Document-wide measures every page is judged against. */
export interface TextStats {
	/** The body text size: the size most characters are set in. */
	body: number
	/** The usual distance between body-text baselines. */
	lineGap: number
}

/** A block of the output, before heading levels are assigned. */
export type Block = TextBlock | ItemBlock | TableBlock | ImageBlock

/** A paragraph, or a heading candidate: decided later, once the document's heading sizes are known. */
export interface TextBlock {
	kind: 'text'
	pieces: Piece[]
	size: number
	bold: boolean
	/** Set larger than body text. */
	large: boolean
	/** How many lines it was joined from. */
	lines: number
	/** Whether its first line is indented: a paragraph that cannot be the continuation of another. */
	indented: boolean
	/** Whether its last line ran to the column's right edge, so its sentence may go on in the next column or page. */
	lastFilled: boolean
}

/** One list item. */
export interface ItemBlock {
	kind: 'item'
	marker: ListMarker
	/** Nesting level, 0 for the outermost. */
	depth: number
	pieces: Piece[]
	size: number
	bold: boolean
	lastFilled: boolean
}

/** A table; the first row is its header. */
export interface TableBlock {
	kind: 'table'
	/** Rows of cells; every row has the same number of cells, an empty cell holding no pieces. */
	rows: Piece[][][]
}

/** An image placeholder. */
export interface ImageBlock {
	kind: 'image'
	name: string
}

/** A line of a band: the segments of one row that fall in one column (all of them on a one-column page). */
interface Line {
	y: number
	size: number
	bold: boolean
	x0: number
	x1: number
	segments: Segment[]
	image?: string
}

/** A stretch of a page read top to bottom without interruption: one column, or a full-width part. */
interface Band {
	lines: Line[]
	left: number
	right: number
}

/** A vertical strip with no text, between two columns. */
interface Gutter {
	start: number
	end: number
}

/** Rounds a size to half a point, so 9.96 and 10.02 count as the same size. */
const roundSize = (size: number) => Math.round(size * 2) / 2

/** Whether text ends a sentence or a clause that stands on its own (so a line ending here may end a paragraph). */
export const endsSentence = (text: string) => /[.!?:]["'”’)\]]*$/.test(text.trimEnd())

/**
 * @description Measures body size and line spacing over every page.
 * @param pages - each page's rows, top to bottom.
 */
export function measureText(pages: readonly Row[][]): TextStats {
	const weight = new Map<number, number>()
	for (const rows of pages)
		for (const row of rows)
			for (const segment of row.segments) {
				const size = roundSize(segment.size)
				weight.set(size, (weight.get(size) ?? 0) + piecesText(segment.pieces).length)
			}
	let body = 10
	let best = -1
	for (const [size, w] of [...weight].sort((a, b) => a[0] - b[0])) if (w > best) [body, best] = [size, w]

	const gaps: number[] = []
	for (const rows of pages)
		for (let i = 1; i < rows.length; i++) {
			const [a, b] = [rows[i - 1], rows[i]]
			const gap = a.y - b.y
			const bothBody = Math.abs(roundSize(a.size) - body) <= 0.5 && Math.abs(roundSize(b.size) - body) <= 0.5
			if (bothBody && gap > 0.8 * body && gap < 2.5 * body) gaps.push(gap)
		}
	gaps.sort((a, b) => a - b)
	const lineGap = gaps.length ? gaps[gaps.length >> 1] : 1.2 * body
	return { body, lineGap }
}

/**
 * A row's text for comparing across pages. The OUTERMOST row may differ only by its numbers ("Page 3 of 9"
 * and "Page 4 of 9" agree); the row inside it must match exactly, since on a short page it is often body
 * text ("Step 3", "Step 4") that only looks alike.
 */
const repeatKey = (row: Row, outermost: boolean) => {
	const text = row.segments
		.map((segment) => piecesText(segment.pieces))
		.join(' ')
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.trim()
	return outermost ? text.replace(/\d+/g, '0') : text
}

/**
 * @description Drops running headers and footers: a row among the top two or bottom two of a page whose
 * text is repeated in that place on at least 60% of the pages — or, for alternating headers, on 60% of
 * the odd pages or 60% of the even ones. See `repeatKey` for when numbers may differ.
 * @returns new row lists; a document of one page is returned unchanged.
 */
export function dropRepeatedRows(pages: readonly Row[][]): Row[][] {
	if (pages.length < 2) return pages.map((rows) => [...rows])

	const edgeRows = (rows: readonly Row[]) => {
		const text = rows.filter((row) => !row.image)
		const top = text.slice(0, 2).map((row, i) => [`top${i}`, repeatKey(row, i === 0), row] as const)
		const bottom = text
			.slice(-2)
			.reverse()
			.map((row, i) => [`bottom${i}`, repeatKey(row, i === 0), row] as const)
		return [...top, ...bottom]
	}

	const seen = new Map<string, Set<number>>()
	pages.forEach((rows, page) => {
		for (const [edge, text] of edgeRows(rows)) {
			const key = `${edge}:${text}`
			if (!seen.has(key)) seen.set(key, new Set())
			seen.get(key)?.add(page)
		}
	})

	const needed = (count: number) => Math.max(2, Math.ceil(0.6 * count))
	const odd = Math.ceil(pages.length / 2)
	const even = Math.floor(pages.length / 2)
	const repeated = (pagesWithIt: Set<number>) => {
		if (pagesWithIt.size >= needed(pages.length)) return true
		if (pages.length < 4) return false
		const onOdd = [...pagesWithIt].filter((page) => page % 2 === 0).length
		const onEven = pagesWithIt.size - onOdd
		return (onEven === 0 && onOdd >= needed(odd)) || (onOdd === 0 && onEven >= needed(even))
	}

	return pages.map((rows) => {
		const drop = new Set<Row>()
		for (const [edge, text, row] of edgeRows(rows)) {
			const pagesWithIt = seen.get(`${edge}:${text}`)
			if (pagesWithIt && repeated(pagesWithIt)) drop.add(row)
		}
		return rows.filter((row) => !drop.has(row))
	})
}

/**
 * @description Finds the gutter of a two-column page: an x-range in the middle of the text that almost no
 * segment crosses, with at least four lines on each side that fill their column. Full-width lines (a
 * title, a centred author line) may cross it; they are read in place.
 * @returns null for a one-column page, or a page whose "columns" look like a table's (short cells).
 */
function findGutter(rows: readonly Row[], stats: TextStats): Gutter | null {
	const segments = rows.filter((row) => !row.image).flatMap((row) => row.segments)
	if (segments.length < 8) return null
	const left = Math.min(...segments.map((s) => s.x0))
	const right = Math.max(...segments.map((s) => s.x1))
	const width = right - left
	if (width <= 0) return null

	const narrow = segments.filter((s) => s.x1 - s.x0 < 0.6 * width)
	const bins = new Uint32Array(Math.ceil(width) + 1)
	for (const s of narrow) for (let x = Math.floor(s.x0 - left); x < Math.ceil(s.x1 - left); x++) bins[x]++

	// A few crossings are allowed: a centred title or author line on a two-column first page.
	const open = Math.floor(0.1 * narrow.length)
	let best: Gutter | null = null
	let x = Math.floor(0.2 * width)
	while (x < 0.8 * width) {
		if (bins[x] > open) {
			x++
			continue
		}
		let start = x
		while (start > 0 && bins[start - 1] <= open) start--
		let end = x
		while (end < bins.length - 1 && bins[end + 1] <= open) end++
		const bounded = start > 0 && end < bins.length - 1
		if (bounded && end - start + 1 >= Math.max(0.8 * stats.body, 4) && (!best || end - start > best.end - best.start)) {
			best = { start: left + start, end: left + end + 1 }
		}
		x = end + 1
	}
	if (!best) return null

	const gutter = best
	const leftSide = narrow.filter((s) => s.x1 <= gutter.start + 0.5)
	const rightSide = narrow.filter((s) => s.x0 >= gutter.end - 0.5)
	const rowsOf = (side: Segment[]) => new Set(side.map((s) => s.y)).size
	if (rowsOf(leftSide) < 4 || rowsOf(rightSide) < 4) return null

	// Text columns fill their width line after line; a table's cells mostly don't.
	const medianWidth = (side: Segment[]) => {
		const widths = side.map((s) => s.x1 - s.x0).sort((a, b) => a - b)
		return widths[widths.length >> 1]
	}
	const leftWidth = gutter.start - Math.min(...leftSide.map((s) => s.x0))
	const rightWidth = Math.max(...rightSide.map((s) => s.x1)) - gutter.end
	if (medianWidth(leftSide) < 0.6 * leftWidth || medianWidth(rightSide) < 0.6 * rightWidth) return null
	return gutter
}

/** Makes a band line out of some of a row's segments (or an image row). */
function toLine(row: Row, segments: Segment[]): Line {
	const chars = (s: Segment) => piecesText(s.pieces).length
	const main = segments.reduce<Segment | null>((best, s) => (!best || chars(s) > chars(best) ? s : best), null)
	return {
		y: row.y,
		size: main?.size ?? row.size,
		bold: segments.length > 0 && segments.every((s) => s.bold),
		x0: Math.min(...segments.map((s) => s.x0)),
		x1: Math.max(...segments.map((s) => s.x1)),
		segments,
		image: row.image
	}
}

/** Wraps lines in a band, measuring its edges. */
function toBand(lines: Line[]): Band {
	const text = lines.filter((line) => !line.image)
	return {
		lines,
		left: text.length ? Math.min(...text.map((l) => l.x0)) : 0,
		right: text.length ? Math.max(...text.map((l) => l.x1)) : 0
	}
}

/**
 * @description Orders a page into bands: on a two-column page, each stretch of rows between full-width
 * rows is read left column first, then right; elsewhere the page is one band.
 * @param rows - the page's rows, top to bottom (headers and footers already dropped).
 * @param images - image placeholders to place among the rows.
 */
export function layoutPage(rows: readonly Row[], images: readonly PageImage[], stats: TextStats): Band[] {
	const imageRows: Row[] = images.map((image) => {
		const x0 = image.x ?? -Infinity
		const x1 = image.x !== undefined ? image.x + (image.width ?? 0) : Infinity
		return { y: image.y, size: 0, segments: [{ x0, x1, y: image.y, size: 0, bold: false, pieces: [] }], image: image.name }
	})
	// An image goes before text on the same baseline: its top edge is level with that text's top, not its baseline.
	const all = [...rows, ...imageRows].sort((a, b) => b.y - a.y || (a.image ? -1 : 0) - (b.image ? -1 : 0))

	const gutter = findGutter(rows, stats)
	if (!gutter) return [toBand(all.map((row) => toLine(row, row.segments)))]

	const middle = (gutter.start + gutter.end) / 2
	const crosses = (row: Row) => row.segments.some((s) => s.x0 < gutter.start - 1 && s.x1 > gutter.end + 1)
	const bands: Band[] = []
	let i = 0
	while (i < all.length) {
		const full = crosses(all[i])
		let j = i
		while (j < all.length && crosses(all[j]) === full) j++
		const stretch = all.slice(i, j)
		if (full) bands.push(toBand(stretch.map((row) => toLine(row, row.segments))))
		else {
			for (const side of ['left', 'right'] as const) {
				const lines = stretch
					.map((row) => toLine(row, row.segments.filter((s) => (side === 'left') === (s.x0 + s.x1) / 2 < middle)))
					.filter((line) => line.segments.length > 0)
				if (lines.length) bands.push(toBand(lines))
			}
		}
		i = j
	}
	return bands
}

/** A column interval while a table is being found. */
interface Column {
	x0: number
	x1: number
}

/**
 * @description Adds a row's segments to a table's columns: each segment must fall in at most one column
 * and no two segments in the same one; a segment beside every column opens a new one.
 * @returns the widened columns, or null when the row doesn't fit the table.
 */
function fitRow(columns: readonly Column[], segments: readonly Segment[]): Column[] | null {
	const next = columns.map((c) => ({ ...c }))
	const used = new Set<number>()
	for (const s of segments) {
		const hits = next.map((c, i) => (s.x0 < c.x1 + 1 && s.x1 > c.x0 - 1 ? i : -1)).filter((i) => i >= 0)
		if (hits.length > 1) return null
		if (hits.length === 0) {
			next.push({ x0: s.x0, x1: s.x1 })
			used.add(next.length - 1)
			continue
		}
		if (used.has(hits[0])) return null
		used.add(hits[0])
		next[hits[0]] = { x0: Math.min(next[hits[0]].x0, s.x0), x1: Math.max(next[hits[0]].x1, s.x1) }
	}
	next.sort((a, b) => a.x0 - b.x0)
	for (let i = 1; i < next.length; i++) if (next[i].x0 < next[i - 1].x1) return null
	return next
}

/** Whether at least three values sit within `tolerance` of one another. */
function threeAlign(values: number[], tolerance: number): boolean {
	const sorted = [...values].sort((a, b) => a - b)
	for (let i = 0; i + 2 < sorted.length; i++) if (sorted[i + 2] - sorted[i] <= tolerance) return true
	return false
}

/** Which column (by index) a segment falls in. */
const columnOf = (columns: readonly Column[], s: Segment) => columns.findIndex((c) => s.x0 < c.x1 + 1 && s.x1 > c.x0 - 1)

/**
 * @description Finds tables in a band: three or more consecutive lines, each with two or more segments,
 * whose segments keep to shared columns, at least two of which line up (left, right or centre aligned)
 * across three rows.
 * @returns each table's first and past-the-end line index, with its blocks.
 */
function findTables(lines: readonly Line[]): { start: number; end: number; table: TableBlock }[] {
	const tables: { start: number; end: number; table: TableBlock }[] = []
	const isRow = (line: Line) => !line.image && line.segments.length >= 2
	let i = 0
	while (i < lines.length) {
		if (!isRow(lines[i])) {
			i++
			continue
		}
		let columns: Column[] = lines[i].segments.map((s) => ({ x0: s.x0, x1: s.x1 }))
		let j = i + 1
		while (j < lines.length && isRow(lines[j]) && lines[j - 1].y - lines[j].y <= 3 * lines[j].size) {
			const next = fitRow(columns, lines[j].segments)
			if (!next) break
			columns = next
			j++
		}
		const rows = lines.slice(i, j)
		const aligned = columns.filter((column) => {
			const cells = rows.flatMap((line) => line.segments.filter((s) => s.x0 < column.x1 + 1 && s.x1 > column.x0 - 1))
			return threeAlign(cells.map((s) => s.x0), 2) || threeAlign(cells.map((s) => s.x1), 2) || threeAlign(cells.map((s) => (s.x0 + s.x1) / 2), 2)
		}).length
		// Three aligned cells in one column are three rows (a row never puts two cells in one column), so
		// this also enforces the three-row minimum.
		if (aligned >= 2) {
			const table: TableBlock = {
				kind: 'table',
				rows: rows.map((line) => {
					const cells: Piece[][] = columns.map(() => [])
					for (const s of line.segments) cells[columnOf(columns, s)] = s.pieces
					return cells
				})
			}
			tables.push({ start: i, end: j, table })
			i = j
		} else i++
	}
	return tables
}

/**
 * @description Joins the next line's pieces onto a block's, as a reader would: a space between words, but
 * a word broken at a line end by a hyphen is put back together (the hyphen dropped when the next line
 * starts in lowercase, kept for "COVID-" + "19").
 * @returns new pieces; neither input is modified.
 */
export function joinPieces(before: readonly Piece[], after: readonly Piece[]): Piece[] {
	if (!before.length) return normalisePieces(after)
	if (!after.length) return normalisePieces(before)
	const head = before.map((piece) => ({ ...piece }))
	const last = head[head.length - 1]
	const firstText = after[0].text

	let glue = ' '
	if (last.text.endsWith('\u00AD')) {
		last.text = last.text.slice(0, -1)
		glue = ''
	} else if (/[\p{L}\p{N}][-\u2010]$/u.test(last.text)) {
		glue = ''
		if (/\p{L}[-\u2010]$/u.test(last.text) && /^\p{Ll}/u.test(firstText)) last.text = last.text.slice(0, -1)
	}
	const sameLink = last.url !== undefined && last.url === after[0].url
	const space: Piece[] = glue ? [sameLink ? { text: glue, url: last.url } : { text: glue }] : []
	return normalisePieces([...head, ...space, ...after])
}

/** The pieces of a whole line, its segments joined by spaces. */
const linePieces = (line: Line) => normalisePieces(line.segments.flatMap((s, i) => (i ? [{ text: ' ' }, ...s.pieces] : s.pieces)))

/**
 * @description Turns a band's lines into blocks.
 *
 * A line continues the block before it when it is the same size and weight, sits at the usual line
 * spacing, and nothing marks a new paragraph: a first-line indent, or a previous line that stopped short
 * after a full stop. A list marker always starts a new item; its wrapped lines continue it when they hang
 * under its text, or when the line before ran to the edge.
 */
export function bandBlocks(band: Band, stats: TextStats): Block[] {
	const blocks: Block[] = []
	const tables = new Map(findTables(band.lines).map((t) => [t.start, t]))
	const isLarge = (size: number) => size - stats.body >= Math.max(0.9, 0.08 * stats.body)
	const filled = (line: Line) => line.x1 >= band.right - Math.max(4 * line.size, 0.1 * (band.right - band.left))
	const normalGap = (prev: Line, line: Line) => {
		const gap = prev.y - line.y
		return gap > 0 && gap <= 1.35 * stats.lineGap * (line.size / stats.body)
	}

	let current: TextBlock | ItemBlock | null = null
	let prev: Line | null = null
	let markerX = 0
	let stack: number[] = []

	for (let i = 0; i < band.lines.length; i++) {
		const table = tables.get(i)
		if (table) {
			blocks.push(table.table)
			i = table.end - 1
			current = prev = null
			stack = []
			continue
		}
		const line = band.lines[i]
		if (line.image) {
			blocks.push({ kind: 'image', name: line.image })
			current = prev = null
			stack = []
			continue
		}

		const pieces = linePieces(line)
		const text = piecesText(pieces)
		const large = isLarge(line.size)
		const marker = large ? null : listMarker(text)

		if (marker) {
			const tolerance = 0.5 * line.size
			while (stack.length && line.x0 < stack[stack.length - 1] - tolerance) stack.pop()
			if (!stack.length || line.x0 > stack[stack.length - 1] + tolerance) stack.push(line.x0)
			const rest = normalisePieces(stripMarker(pieces, marker.raw))
			current = { kind: 'item', marker, depth: stack.length - 1, pieces: rest, size: line.size, bold: line.bold, lastFilled: filled(line) }
			markerX = line.x0
			blocks.push(current)
			prev = line
			continue
		}

		const sameStyle = prev !== null && Math.abs(prev.size - line.size) <= 0.6 && prev.bold === line.bold
		let continues = false
		if (current && prev && sameStyle) {
			const prevText = piecesText(linePieces(prev))
			if (current.kind === 'text' && current.large) continues = prev.y - line.y > 0 && prev.y - line.y <= 1.7 * line.size
			else if (current.kind === 'item') continues = normalGap(prev, line) && (line.x0 > markerX + 0.5 * line.size || (filled(prev) && !endsSentence(prevText)))
			else {
				const indent = line.x0 > band.left + 0.8 * line.size && line.x0 > prev.x0 + 0.8 * line.size
				continues = normalGap(prev, line) && !indent && !(endsSentence(prevText) && !filled(prev))
			}
		}

		if (continues && current) {
			current.pieces = joinPieces(current.pieces, pieces)
			current.lastFilled = filled(line)
			if (current.kind === 'text') current.lines++
		} else {
			current = {
				kind: 'text',
				pieces,
				size: line.size,
				bold: line.bold,
				large,
				lines: 1,
				indented: line.x0 > band.left + 0.8 * line.size,
				lastFilled: filled(line)
			}
			blocks.push(current)
			stack = []
		}
		prev = line
	}
	return blocks
}

/** Removes a list marker (and the space after it) from the front of a line's pieces. */
function stripMarker(pieces: readonly Piece[], raw: string): Piece[] {
	const out = pieces.map((piece) => ({ ...piece }))
	let left = raw.length
	while (left > 0 && out.length) {
		const first = out[0]
		if (first.text.length <= left) {
			left -= first.text.length
			out.shift()
		} else {
			first.text = first.text.slice(left)
			left = 0
		}
	}
	if (out.length) out[0].text = out[0].text.trimStart()
	return out
}
