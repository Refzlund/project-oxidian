/*
	──────────────────────────────
	   Rendered text, line by line
	──────────────────────────────
	Reading view finds calculations and formulas by their rendered text, which Markdown can split over
	several elements: `=2*3*4` renders as `=2<em>3</em>4`. A line here is what the reader sees between line
	breaks, whatever elements it spans, with the text nodes it is made of, so a match can be found in the
	line and changed in its nodes.

	→ GOTCHA: edits must run from the end of the page back (`applyEdits`): splitting a text node leaves its
	  first part in the same node, so the places found before it stay right, while those after it don't.
*/

/** One line of rendered text and the text nodes it is made of. */
export interface RenderedLine {
	text: string
	/** Each piece of a text node in the line: `node.data.slice(offset, offset + length)` is `text.slice(start, …)`. */
	parts: { node: Text; start: number; offset: number; length: number }[]
}

/** A change to a line: an element put in at a place, or the text between two places wrapped (each node's piece on its own). */
export type LineEdit =
	| { line: RenderedLine; at: number; insert: HTMLElement }
	| { line: RenderedLine; from: number; to: number; wrap: () => HTMLElement }

const textNode = 3
const elementNode = 1
// Elements that start a line of their own (or end one, as `<br>` does).
const lineBreaking = new Set([
	'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BR', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIGCAPTION', 'FIGURE',
	'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY',
	'TABLE', 'TBODY', 'TD', 'TH', 'THEAD', 'TR', 'UL'
])

/**
 * The lines of rendered text under `root`, in order. A line ends at a block element, a `<br>`, a newline
 * in the text, and at an element matching `skip`, whose text isn't read (code, maths, values already shown).
 * @param skip - a selector for elements to leave out, or null to read everything (the text of a code block)
 * @param keepBlank - keep lines with no text, so the lines of a code block keep their numbers
 */
export function renderedLines(root: Element, skip: string | null, keepBlank = false): RenderedLine[] {
	const lines: RenderedLine[] = []
	let current: RenderedLine = { text: '', parts: [] }
	const endLine = () => {
		if (current.parts.length || keepBlank) lines.push(current)
		current = { text: '', parts: [] }
	}

	const read = (node: Text) => {
		let offset = 0
		node.data.split('\n').forEach((piece, i) => {
			if (i > 0) endLine()
			if (piece) current.parts.push({ node, start: current.text.length, offset, length: piece.length })
			current.text += piece
			offset += piece.length + 1
		})
	}
	const visit = (parent: Node) => {
		for (let child = parent.firstChild; child; child = child.nextSibling) {
			if (child.nodeType === textNode) {
				read(child as Text)
				continue
			}
			if (child.nodeType !== elementNode) continue
			const element = child as Element
			if (skip && element.matches(skip)) {
				endLine()
				continue
			}
			const breaks = lineBreaking.has(element.nodeName)
			if (breaks) endLine()
			visit(element)
			if (breaks) endLine()
		}
	}

	visit(root)
	endLine()
	return lines
}

/**
 * Where an answer goes in a line of rendered code, which shows the line as written but without the quote
 * and list markers in front (`> 2 + 2 =` renders as `2 + 2 =`): the place matching `answerAt`'s in the
 * answer's line in the note. Null when the rendered line isn't that line (the note's line doesn't end
 * with it, or it has no such place), so the rendered block is not the answer's.
 * @param codeLine - the rendered line with the answer's line number in its block; undefined past the block's end
 * @param answerAt - where the answer goes in `noteText`
 */
export function codeAnswerPlace(codeLine: string | undefined, noteText: string, answerAt: number): number | null {
	if (codeLine === undefined) return null
	const lineStart = noteText.lastIndexOf('\n', answerAt - 1) + 1
	const lineEnd = noteText.indexOf('\n', answerAt)
	const source = noteText.slice(lineStart, lineEnd === -1 ? noteText.length : lineEnd).replace(/\r$/, '')
	if (!source.endsWith(codeLine)) return null
	const at = answerAt - lineStart - (source.length - codeLine.length)
	return at > 0 && at <= codeLine.length ? at : null
}

/**
 * Applies edits to the lines they were found in, from the end of the page back (see the GOTCHA above).
 * @param edits - in page order: by line in the order `renderedLines` gave them, then by place
 * @param lines - all lines the edits were found in, in page order
 */
export function applyEdits(lines: RenderedLine[], edits: LineEdit[]) {
	const order = new Map(lines.map((line, i) => [line, i]))
	const place = (edit: LineEdit) => ('at' in edit ? edit.at : edit.to)
	const sorted = [...edits].sort(
		(a, b) =>
			order.get(b.line)! - order.get(a.line)! ||
			place(b) - place(a) ||
			// At the same place, the insert goes first: wrapping what ends there doesn't move it.
			Number('at' in b) - Number('at' in a)
	)
	for (const edit of sorted) {
		if ('at' in edit) insertAt(edit.line, edit.at, edit.insert)
		else wrapBetween(edit.line, edit.from, edit.to, edit.wrap)
	}
}

/** Puts `element` right after the character before `at` in the line (at the line's start: before its first character). */
function insertAt(line: RenderedLine, at: number, element: HTMLElement) {
	const part = at > 0 ? line.parts.find((p) => p.start < at && at <= p.start + p.length) : line.parts[0]
	if (!part) return
	const offset = part.offset + (at - part.start)
	if (offset < part.node.data.length) part.node.splitText(offset)
	if (at > 0) part.node.after(element)
	else part.node.before(element)
}

/** Wraps the text between `from` and `to` in the line: each node's piece of it in an element of its own. */
function wrapBetween(line: RenderedLine, from: number, to: number, wrap: () => HTMLElement) {
	// From the last piece back, so splitting one leaves the places of those before it as they were.
	for (const part of [...line.parts].reverse()) {
		const start = Math.max(from, part.start)
		const end = Math.min(to, part.start + part.length)
		if (start >= end) continue
		let node = part.node
		const endOffset = part.offset + (end - part.start)
		if (endOffset < node.data.length) node.splitText(endOffset)
		const startOffset = part.offset + (start - part.start)
		if (startOffset > 0) node = node.splitText(startOffset)
		const element = wrap()
		node.replaceWith(element)
		element.append(node)
	}
}
