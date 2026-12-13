/*
	──────────────────────────────
	   Mermaid packet diagrams
	──────────────────────────────
	Reads a Mermaid `packet` (`packet-beta`) into rows of rectangles, one row per 32 bits, each field
	as wide as the bits it covers and labelled with its name; its first and last bit numbers are small
	text above it, and the title is centred below the rows, all as Mermaid draws them.

	→ KEY: a field is `0-15: "Name"`, `16: "Name"` (one bit) or `+8: "Name"` (the next 8 bits). A field
	  running past a row's end is split there, as in Mermaid; every piece carries the name and its own
	  bit numbers. A field's pieces and bit numbers are grouped, so they move together.
	→ NOTE: Mermaid's `packet` settings in the front matter are honoured: `bitsPerRow`, `showBits`, and
	  `bitOrder: descending`, which mirrors each row so its lowest bit is on the right.
	→ GOTCHA: Mermaid refuses a field that doesn't start right after the one before. Here a field that
	  starts later leaves a gap (with a warning); one that starts earlier, or ends before it starts, is
	  still an error, since it would draw over the field before it.
*/

import { labelText, MermaidError, plainLabel, quoteOf, settingValue, Shapes, statementsOf, type MeasureLabel, type MermaidResult } from './mermaid-common'
import type { Point } from './geometry'

/** The sizes of a packet's parts: one bit's width, a row's height, the space between fields, the bit numbers' and title's text. */
const sizes = { bit: 32, row: 40, gap: 4, bits: 12, title: 20 }
/** The label sizes tried, largest first, until a field's name fits its width (narrow one-bit fields get small text). */
const labelSizes = [16, 14, 12, 10]

/** One field as read. */
interface Field {
	/** Its name (Markdown). */
	name: string
	/** Its first and last bit, counting from 0. */
	start: number
	end: number
}

/** A packet's settings, from Mermaid's front matter. */
interface PacketSettings {
	/** Bits in each row. */
	bitsPerRow: number
	/** Whether each field's bit numbers are drawn above it. */
	showBits: boolean
	/** Whether each row runs from its highest bit on the left down to its lowest. */
	descending: boolean
	/** The front matter's title, when there is one. */
	title?: string
}

/** A label as written in quotes (`"…"` or `'…'`, `\` escaping the next character), as the canvas shows it. */
function fieldName(quoted: string): string {
	const inner = quoted.slice(1, -1).replace(/\\(.)/g, '$1')
	const markdown = /^`[\s\S]*`$/.test(inner.trim())
	const text = labelText(inner)
	return markdown ? text : plainLabel(text)
}

/** The settings the front matter gives, else Mermaid's defaults (32 bits a row, bit numbers shown, lowest bit first). */
function settingsOf(source: string): PacketSettings {
	const perRow = Number(settingValue(source, 'bitsPerRow'))
	return {
		bitsPerRow: Number.isInteger(perRow) && perRow > 0 ? perRow : 32,
		showBits: settingValue(source, 'showBits') !== 'false',
		descending: settingValue(source, 'bitOrder') === 'descending',
		...(settingValue(source, 'title') ? { title: settingValue(source, 'title') } : {})
	}
}

/**
 * Reads the code's fields and title.
 * @param warnings - Gets a sentence for each kind of thing skipped or approximated.
 * @throws MermaidError when the code isn't a packet, or a field overlaps the one before it, ends before
 *   it starts, or is `+0` bits wide.
 */
function readPacket(source: string, warnings: Set<string>): { fields: Field[]; title?: string } {
	const statements = statementsOf(source)
	const header = statements.length ? /^packet(?:-beta)?(?![\w-])/.exec(statements[0]) : null
	if (!header) throw new MermaidError('This doesn’t look like a Mermaid packet diagram: it should start with “packet”.')
	const body = [statements[0].slice(header[0].length).trim(), ...statements.slice(1)].filter(Boolean)
	const fields: Field[] = []
	let title: string | undefined
	let next = 0

	for (let i = 0; i < body.length; i++) {
		const statement = body[i]
		if (/^acc(Title|Descr)\s*:/.test(statement)) continue
		if (/^accDescr\s*\{/.test(statement)) {
			// A description in braces runs over lines (each a statement here) to its closing brace.
			while (!body[i].includes('}') && i + 1 < body.length) i++
			continue
		}
		const titled = /^title(?:\s+(.*))?$/s.exec(statement)
		if (titled) {
			title = titled[1] ? plainLabel(labelText(titled[1])) : undefined
			continue
		}
		const field = /^(?:(\d+)(?:\s*-\s*(\d+))?|\+\s*(\d+))\s*:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')$/s.exec(statement)
		if (!field) {
			warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(statement)}.`)
			continue
		}
		const name = fieldName(field[4])
		const width = field[3] === undefined ? undefined : Number(field[3])
		if (width === 0) throw new MermaidError(`The packet field “${name}” is +0 bits wide: a field needs at least one bit.`)
		const start = width === undefined ? Number(field[1]) : next
		const end = width === undefined ? Number(field[2] ?? field[1]) : next + width - 1
		if (end < start) throw new MermaidError(`The packet field “${name}” ends at bit ${end}, before it starts at bit ${start}.`)
		if (start < next) throw new MermaidError(`The packet field “${name}” starts at bit ${start}, inside the field before it: it should start at bit ${next}.`)
		if (start > next) warnings.add('Bits no field covers were left as a gap: Mermaid wants each field to start right after the one before.')
		fields.push({ name, start, end })
		next = end + 1
	}
	return { fields, ...(title ? { title } : {}) }
}

/** The part of a field that falls in one row. */
interface Piece {
	/** Its row, counting from 0. */
	row: number
	/** Its first and last bit. */
	start: number
	end: number
}

/** A field cut at each row end it crosses, its pieces in order. */
function piecesOf(field: Field, bitsPerRow: number): Piece[] {
	const pieces: Piece[] = []
	for (let start = field.start; start <= field.end; ) {
		const row = Math.floor(start / bitsPerRow)
		const end = Math.min(field.end, (row + 1) * bitsPerRow - 1)
		pieces.push({ row, start, end })
		start = end + 1
	}
	return pieces
}

/**
 * The largest label size at which a name fits a field's box, else the smallest.
 * @param width - The box's width.
 */
function fittingSize(name: string, width: number, measure: MeasureLabel): number {
	return labelSizes.find((size) => {
		const label = measure(name, size)
		return label.w <= width - 6 && label.h <= sizes.row - 4
	}) ?? labelSizes[labelSizes.length - 1]
}

/**
 * The canvas's shapes for Mermaid `packet` (or `packet-beta`) code: each field a rectangle in rows of
 * 32 bits (or the front matter's `bitsPerRow`), its bit numbers above it, the title below.
 * @throws MermaidError when the code has no fields, or its fields overlap or run backwards.
 */
export function packetToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const shapes = new Shapes(random)
	const settings = settingsOf(source)
	const { fields, title = settings.title } = readPacket(source, shapes.warnings)
	if (!fields.length) throw new MermaidError('This packet diagram has no fields to draw.')

	const { bitsPerRow, showBits, descending } = settings
	const numberHeight = showBits ? measure('0', sizes.bits).h : 0
	// Each row has its bit numbers above it, and a little room below.
	const rowPitch = numberHeight + sizes.row + 2 * sizes.gap
	const rowWidth = bitsPerRow * sizes.bit - sizes.gap

	for (const field of fields) {
		const pieces = piecesOf(field, bitsPerRow)
		// A field's pieces and bit numbers move together (a lone box needs no group).
		const group = pieces.length > 1 || showBits ? { groups: [shapes.freshId()] } : {}
		for (const piece of pieces) {
			const bits = piece.end - piece.start + 1
			const offset = piece.start - piece.row * bitsPerRow
			// Descending rows are mirrored: a row's lowest bit sits at its right edge.
			const x = (descending ? bitsPerRow - offset - bits : offset) * sizes.bit
			const y = piece.row * rowPitch + numberHeight
			const w = bits * sizes.bit - sizes.gap
			shapes.box('rectangle', { x, y, w, h: sizes.row }, field.name, { fontSize: fittingSize(field.name, w, measure), ...group })
			if (showBits) bitNumbers(shapes, piece, { x, y, w }, descending, measure, group)
		}
	}

	if (title) {
		const rows = Math.floor(fields[fields.length - 1].end / bitsPerRow) + 1
		const size = measure(title, sizes.title)
		shapes.text({ x: rowWidth / 2 - size.w / 2, y: rows * rowPitch, ...size }, title, { fontSize: sizes.title })
	}
	return shapes.result(at, 'This packet diagram has no fields to draw.')
}

/**
 * Writes a piece's first and last bit numbers just above its box, at its two ends (the lowest at the
 * left, or at the right in a descending row); a one-bit piece gets its one number, centred.
 * @param box - The piece's box (its left, top and width).
 * @param look - Its group, so the numbers move with it.
 */
function bitNumbers(shapes: Shapes, piece: Piece, box: { x: number; y: number; w: number }, descending: boolean, measure: MeasureLabel, look: { groups?: string[] }): void {
	const number = (value: number, place: 'left' | 'centre' | 'right') => {
		const text = String(value)
		const size = measure(text, sizes.bits)
		const x = place === 'left' ? box.x : place === 'right' ? box.x + box.w - size.w : box.x + box.w / 2 - size.w / 2
		shapes.text({ x, y: box.y - size.h, ...size }, text, { fontSize: sizes.bits, ...look })
	}
	if (piece.start === piece.end) {
		number(piece.start, 'centre')
		return
	}
	number(piece.start, descending ? 'right' : 'left')
	number(piece.end, descending ? 'left' : 'right')
}
