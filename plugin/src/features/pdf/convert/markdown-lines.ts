/*
	──────────────────────────────
	   PDF to Markdown: text lines
	──────────────────────────────
	The first stage of PDF to Markdown (see `markdown.ts`): PDF.js text items become ROWS (items on one
	baseline) made of SEGMENTS (runs of items with no wide gap between them). A column gutter or a table's
	column gap splits a row into several segments; word spacing never does.

	→ KEY: positions are the page's user space, as PDF.js reports them: `transform[4]`, `transform[5]` is
	  the item's baseline origin, y grows UP.
	→ NOTE: rotated or mirrored items (a vertical arXiv stamp in the margin) are skipped: they are almost
	  never body text, and placing them in reading order would need a second layout pass.
*/

import type { UserRect } from '../core/types'

/** One item of PDF.js's `getTextContent()`, reduced to the fields the converter reads. */
export interface TextItem {
	str: string
	/** The text matrix in user space: [a, b, c, d, e, f]; (e, f) is the baseline origin. */
	transform: number[]
	/** Advance width in user space. */
	width: number
	height: number
	/** PDF.js's font id (`g_d0_f3`), the key into `fonts`. */
	fontName: string
	hasEOL?: boolean
}

/** What the caller knows about a font, from PDF.js's `commonObjs` (its real name) or the font's flags. */
export interface FontStyle {
	/** The font's real name, such as `ABCDEF+Arial-BoldMT`. */
	name?: string
	bold?: boolean
	italic?: boolean
}

/** A link annotation on a page: a rectangle in user space and where it goes. */
export interface PageLink {
	rect: UserRect
	url: string
}

/** A piece of text and the link it carries, if any. */
export interface Piece {
	text: string
	url?: string
}

/** Items on one baseline with no wide gap between them: a line of a column, or one table cell. */
export interface Segment {
	/** Left and right edge, user space. */
	x0: number
	x1: number
	/** Baseline, user space. */
	y: number
	/** The font size most of its characters are set in. */
	size: number
	/** Whether every item in it is set in a bold font. */
	bold: boolean
	pieces: Piece[]
}

/** Everything on one baseline of a page, left to right. */
export interface Row {
	y: number
	size: number
	segments: Segment[]
	/** Set for an image placeholder (`![[name]]`) placed among the rows by its top edge. */
	image?: string
}

/** A text item placed: where it starts, how big it is, and its text. */
interface Run {
	x: number
	y: number
	width: number
	size: number
	bold: boolean
	str: string
	/** The item's index on the page: the last tie-breaker, so output never depends on sort stability. */
	order: number
}

/**
 * Which links the converter keeps: web and mail only, never `javascript:`, `file:` or app links. A space
 * inside the address is tolerated (some generators leave one) and percent-encoded when written.
 */
export function isAllowedUrl(url: string): boolean {
	return /^(?:https?:\/\/|mailto:)\S[^\u0000-\u001f\u007f]*$/i.test(url.trim())
}

/** Font-name words that mean bold, as foundries write them (`Arial-BoldMT`, `Inter-SemiBold`, `Helvetica-Black`). */
const boldName = /bold|black|heavy|semibold|demi/i

/** Whether a text item's font is bold: the caller's flag wins, then the font's real name, then PDF.js's id. */
function isBold(item: TextItem, fonts: Record<string, FontStyle>): boolean {
	const style = fonts[item.fontName]
	if (style?.bold !== undefined) return style.bold
	return boldName.test(style?.name ?? item.fontName)
}

/**
 * @description Places one text item, or returns null for an item that is empty or not horizontal.
 */
function toRun(item: TextItem, order: number, fonts: Record<string, FontStyle>): Run | null {
	if (!item.str || !item.str.trim()) return null
	const [a, b, c, d, e, f] = item.transform
	const horizontal = a > 0 && d > 0 && Math.abs(b) <= 0.05 * a && Math.abs(c) <= 0.05 * d
	if (!horizontal) return null
	const size = Math.hypot(c, d) || item.height
	if (!(size > 0)) return null
	// Some generators report width 0; half an em per character keeps gaps and link hits roughly right.
	const width = item.width > 0 ? item.width : item.str.length * size * 0.5
	return { x: e, y: f, width, size, bold: isBold(item, fonts), str: item.str, order }
}

/**
 * @description Splits a run into word and space pieces, each carrying the link its middle falls in.
 * A word's position is estimated from its character offset, since PDF.js gives one width per item.
 */
function runPieces(run: Run, links: readonly PageLink[]): Piece[] {
	const pieces: Piece[] = []
	let offset = 0
	for (const token of run.str.split(/(\s+)/)) {
		if (!token) continue
		const start = offset
		offset += token.length
		if (/^\s+$/.test(token) || links.length === 0) {
			pieces.push({ text: token })
			continue
		}
		const x = run.x + (run.width * (start + token.length / 2)) / run.str.length
		const y = run.y + run.size * 0.3
		const link = links.find(({ rect: [left, bottom, right, top] }) => x >= left - 1 && x <= right + 1 && y >= bottom - 1 && y <= top + 1)
		pieces.push(link ? { text: token, url: link.url } : { text: token })
	}
	return pieces
}

/**
 * @description Tidies pieces: whitespace collapsed to single spaces, a space between two pieces of the
 * same link joins that link, neighbours with the same link merge, and the ends are trimmed.
 */
export function normalisePieces(pieces: readonly Piece[]): Piece[] {
	const collapsed = pieces.map((piece) => ({ ...piece, text: piece.text.replace(/\s+/g, ' ') })).filter((piece) => piece.text)
	for (let i = 0; i < collapsed.length; i++) {
		const piece = collapsed[i]
		if (piece.text !== ' ') continue
		const before = collapsed[i - 1]?.url
		const after = collapsed[i + 1]?.url
		if (before && before === after) piece.url = before
		else delete piece.url
	}

	const merged: Piece[] = []
	for (const piece of collapsed) {
		const last = merged[merged.length - 1]
		if (last && last.url === piece.url) {
			last.text = (last.text + piece.text).replace(/ {2,}/g, ' ')
		} else merged.push({ ...piece })
	}

	if (merged.length) merged[0].text = merged[0].text.trimStart()
	if (merged.length) merged[merged.length - 1].text = merged[merged.length - 1].text.trimEnd()
	return merged.filter((piece) => piece.text)
}

/** The plain text of some pieces. */
export const piecesText = (pieces: readonly Piece[]) => pieces.map((piece) => piece.text).join('')

/** The size most of a run list's characters are set in; ties go to the larger size. */
function dominantSize(runs: readonly { size: number; chars: number }[]): number {
	const weight = new Map<number, number>()
	for (const { size, chars } of runs) weight.set(size, (weight.get(size) ?? 0) + chars)
	let best = 0
	let bestWeight = -1
	for (const [size, w] of weight) if (w > bestWeight || (w === bestWeight && size > best)) [best, bestWeight] = [size, w]
	return best
}

/** Builds a segment from runs already in left-to-right order, inserting a space wherever a gap reads as one. */
function toSegment(runs: readonly Run[], y: number, links: readonly PageLink[]): Segment {
	const pieces: Piece[] = []
	let right = -Infinity
	runs.forEach((run, i) => {
		if (i > 0) {
			const prev = runs[i - 1]
			const gap = run.x - (prev.x + prev.width)
			const spaced = /\s$/.test(prev.str) || /^\s/.test(run.str)
			// A quarter of the smaller size's em is wider than kerning and narrower than any word space.
			if (gap > 0.15 * Math.min(prev.size, run.size) && !spaced) pieces.push({ text: ' ' })
		}
		pieces.push(...runPieces(run, links))
		right = Math.max(right, run.x + run.width)
	})
	return {
		x0: runs[0].x,
		x1: right,
		y,
		size: dominantSize(runs.map((run) => ({ size: run.size, chars: run.str.trim().length }))),
		bold: runs.every((run) => run.bold),
		pieces: normalisePieces(pieces)
	}
}

/** A list marker at the start of a line, and the text after it. */
export interface ListMarker {
	/** `bullet` for •, -, * and kin; `number` for 1. and 1); `label` for a), (a), i. and i). */
	kind: 'bullet' | 'number' | 'label'
	/** The marker as printed. */
	raw: string
	/** The number of a `number` marker. */
	number?: number
}

const bullet = '[•◦▪▫‣⁃●○■□–·*\\-]'
const label = '\\(?(?:[a-z]|ii|iii|iv|vi|vii|viii|ix|xi|xii)\\)|(?:i|ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii)[.)]'
const markerPattern = new RegExp(`^(?:(${bullet})|(\\d{1,3})[.)]|(${label}))(?=\\s+\\S)`)
const markerOnlyPattern = new RegExp(`^(?:${bullet}|\\d{1,3}[.)]|${label})$`)

/**
 * @description Reads a list marker at the start of a line: `•`, `-`, `*` and other bullets; `1.` and
 * `1)`; `a)`, `(a)`, and small roman numerals `i.`, `iv)`. A marker counts only when text follows it.
 * @returns the marker, or null for an ordinary line.
 */
export function listMarker(text: string): ListMarker | null {
	const match = markerPattern.exec(text)
	if (!match) return null
	if (match[1]) return { kind: 'bullet', raw: match[1] }
	if (match[2]) return { kind: 'number', raw: match[0], number: Number(match[2]) }
	return { kind: 'label', raw: match[3] }
}

/**
 * @description Groups a page's text items into rows and segments.
 * @param items - the page's `getTextContent().items` (marked-content items should be filtered out first).
 * @param fonts - what is known about each font id; bold is guessed from the font id when missing.
 * @param links - the page's web links; disallowed schemes are ignored here.
 * @returns rows from the top of the page down.
 */
export function buildRows(items: readonly TextItem[], fonts: Record<string, FontStyle> = {}, links: readonly PageLink[] = []): Row[] {
	const allowed = links.filter((link) => isAllowedUrl(link.url)).map((link) => ({ ...link, url: link.url.trim() }))
	const runs = items
		.map((item, i) => toRun(item, i, fonts))
		.filter((run): run is Run => run !== null)
		.sort((a, b) => b.y - a.y || a.x - b.x || a.order - b.order)

	// Rows by baseline. The tolerance is generous enough to take a superscript into its line and tight
	// enough never to merge two lines, which sit at least a full size apart.
	const groups: { y: number; size: number; runs: Run[] }[] = []
	for (const run of runs) {
		let best: (typeof groups)[number] | null = null
		let bestDy = Infinity
		for (let g = groups.length - 1; g >= 0; g--) {
			const group = groups[g]
			const dy = Math.abs(group.y - run.y)
			if (group.y - run.y > 4 * Math.max(group.size, run.size)) break
			if (dy <= 0.45 * Math.max(group.size, run.size) && dy < bestDy) [best, bestDy] = [group, dy]
		}
		if (!best) {
			groups.push({ y: run.y, size: run.size, runs: [run] })
			continue
		}
		// Text drawn twice to fake bold (offset by a fraction of a point) would read "HHeelllloo".
		const duplicate = best.runs.some((other) => other.str === run.str && Math.abs(other.x - run.x) <= 1 && Math.abs(other.y - run.y) <= 1)
		if (duplicate) continue
		best.runs.push(run)
		// The row's baseline is its biggest text's, so a superscript seeding the row doesn't skew it.
		if (run.size > best.size) [best.y, best.size] = [run.y, run.size]
	}

	return groups.map((group) => {
		const ordered = [...group.runs].sort((a, b) => a.x - b.x || a.order - b.order)
		const segments: Segment[] = []
		let current: Run[] = []
		for (const run of ordered) {
			const prev = current[current.length - 1]
			// Wider than one em is no word space: a column gutter or a table's column gap.
			if (prev && run.x - (prev.x + prev.width) > group.size) {
				segments.push(toSegment(current, group.y, allowed))
				current = []
			}
			current.push(run)
		}
		if (current.length) segments.push(toSegment(current, group.y, allowed))
		return { y: group.y, size: group.size, segments: mergeLeadingMarker(segments) }
	})
}

/**
 * @description A list marker set apart by a tab (`•` then a wide gap then the text) lands in a segment
 * of its own; joined back to its text, so a run of bullets never looks like a two-column table.
 */
function mergeLeadingMarker(segments: Segment[]): Segment[] {
	if (segments.length < 2) return segments
	const [first, second, ...rest] = segments
	if (!markerOnlyPattern.test(piecesText(first.pieces))) return segments
	const merged: Segment = {
		...second,
		x0: first.x0,
		pieces: normalisePieces([...first.pieces.map(({ text }) => ({ text })), { text: ' ' }, ...second.pieces])
	}
	return [merged, ...rest]
}
