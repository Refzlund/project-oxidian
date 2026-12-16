/*
	──────────────────────────────
	   Words selected by a double-click
	──────────────────────────────
	Design → Text highlights (Arthur, 2026-12-16: "When double-clicking it also selects the following space"):
	a double-click on the pages selects exactly the word, never the space after it. Chrome on Windows adds the
	space (its "smart" word selection), so once the press ends the selection's ends are moved in past any
	whitespace (`trimmedEnds`); a triple-click's line is trimmed the same way.

	→ KEY: Chrome extends a double-click's selection by whole words (Shift and a click, or dragging after the
	  double-click), but only while nothing else has set the selection: once it is trimmed here, a Shift-click
	  extends by characters, and one before the word drops the word itself (measured in Obsidian 1.15: "he "
	  instead of "The importance"). So the words picked are kept (`WordSelection`), and a Shift-click after them
	  is snapped as Chrome would: from the far end of those words to the edge of the word clicked
	  (`extendedByWords`), trimmed again. A drag after the double-click is Chrome's own, done before the press
	  ends; only its ends are trimmed.
	→ NOTE: the selection is set only when the trim or the snap changes it, so a double-click on a word with no
	  space after it (the line's last) keeps Chrome's own word extension.
	→ GOTCHA: a run laid out on its glyphs holds one element per character (`render/text-fit.ts`), so places are
	  counted in characters of a run's whole text (`runPoint`, `domPoint`), never in one text node's.
*/

/** The text runs of the pages' text layers (`span[data-idx]`, as `text-selection.ts` reads them). */
const runSelector = 'span[data-idx]'

/** A place in a text run: its span and a character offset in the run's whole text. */
export interface RunPoint {
	run: Element
	offset: number
}

/** A place in the DOM, as a Range or Selection boundary. */
export interface DomPoint {
	node: Node
	offset: number
}

/** A selection's two ends: where it began (stays put when it's extended) and where it ends (moves). */
export interface SelectionEnds {
	anchor: DomPoint
	focus: DomPoint
}

/** Whether a character is whitespace a word selection never starts or ends on. */
const isBlank = (ch: string) => /\s/u.test(ch)

/** A run's text nodes, in order. */
function textNodes(run: Element): Text[] {
	const nodes: Text[] = []
	const walker = run.ownerDocument.createTreeWalker(run, 4)
	for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text)
	return nodes
}

/**
 * The run place of a DOM place inside a text run, counted in the run's whole text.
 * @returns null when the place isn't inside a run (between runs, outside the text layers)
 */
export function runPoint(node: Node, offset: number): RunPoint | null {
	const element = node.nodeType === 1 ? (node as Element) : node.parentElement
	const run = element?.closest(runSelector)
	if (!run) return null
	const before = run.ownerDocument.createRange()
	before.setStart(run, 0)
	before.setEnd(node, offset)
	return { run, offset: before.toString().length }
}

/** The DOM place of a run place: in the text node holding that character (or at the end of the last). */
export function domPoint(point: RunPoint): DomPoint {
	let left = point.offset
	const nodes = textNodes(point.run)
	for (const node of nodes) {
		if (left <= node.length) return { node, offset: left }
		left -= node.length
	}
	const last = nodes.at(-1)
	return last ? { node: last, offset: last.length } : { node: point.run, offset: 0 }
}

/** Whether DOM place `a` comes before `b` in the document. */
function before(a: DomPoint, b: DomPoint): boolean {
	const range = a.node.ownerDocument!.createRange()
	range.setStart(a.node, a.offset)
	return range.comparePoint(b.node, b.offset) > 0
}

/** A range from one DOM place to a later one. */
function toRange(start: DomPoint, end: DomPoint): Range {
	const range = start.node.ownerDocument!.createRange()
	range.setStart(start.node, start.offset)
	range.setEnd(end.node, end.offset)
	return range
}

/** The pieces of text a range covers in the pages' runs, each clipped to it, in order. */
function coveredText(range: Range, root: Element): { node: Text; from: number; to: number }[] {
	const pieces: { node: Text; from: number; to: number }[] = []
	const walker = root.ownerDocument.createTreeWalker(root, 4)
	for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
		if (!node.parentElement?.closest(runSelector) || !range.intersectsNode(node)) continue
		const from = node === range.startContainer ? range.startOffset : 0
		const to = node === range.endContainer ? range.endOffset : node.length
		if (to > from) pieces.push({ node, from, to })
	}
	return pieces
}

/**
 * A range's ends moved in past whitespace, over the text of the pages' runs.
 * @param root - the pages (`.oxidian-pdf-pages`): text outside its runs (a page's badge) is passed over
 * @returns the trimmed start and end; null when the range holds no character that isn't whitespace
 */
export function trimmedEnds(range: Range, root: Element): { start: DomPoint; end: DomPoint } | null {
	const pieces = coveredText(range, root)
	let first = 0
	let from = pieces[0]?.from ?? 0
	while (first < pieces.length) {
		const piece = pieces[first]
		while (from < piece.to && isBlank(piece.node.data[from])) from++
		if (from < piece.to) break
		first++
		from = pieces[first]?.from ?? 0
	}
	if (first >= pieces.length) return null
	let last = pieces.length - 1
	let to = pieces[last].to
	while (last >= first) {
		const piece = pieces[last]
		const floor = last === first ? from : piece.from
		while (to > floor && isBlank(piece.node.data[to - 1])) to--
		if (to > floor) break
		last--
		to = pieces[last]?.to ?? 0
	}
	return { start: { node: pieces[first].node, offset: from }, end: { node: pieces[last].node, offset: to } }
}

let words: Intl.Segmenter | null = null

/**
 * Where the word at a place in a text begins (`side: 'start'`: the word holding the character after it) or ends
 * (`'end'`: the word holding the character before it); the place itself when that character isn't in a word.
 */
export function wordEdge(text: string, offset: number, side: 'start' | 'end'): number {
	words ??= new Intl.Segmenter(undefined, { granularity: 'word' })
	const at = side === 'start' ? offset : offset - 1
	if (at < 0 || at >= text.length) return offset
	const segment = words.segment(text).containing(at)
	if (!segment?.isWordLike) return offset
	return side === 'start' ? segment.index : segment.index + segment.segment.length
}

/**
 * @description A selection extended by words from the words a double-click picked, as Chrome extends one: to the
 *   start of the word holding `focus` when it is before them (anchored at their end), to the end of the word
 *   holding it when it is after them (anchored at their start), or just them when it is inside them.
 * @param picked - the words picked (the double-click's selection, trimmed)
 * @param focus - where the Shift-click put the selection's moving end
 * @returns null when `focus` isn't in a text run
 */
export function extendedByWords(picked: { start: DomPoint; end: DomPoint }, focus: DomPoint): SelectionEnds | null {
	const at = runPoint(focus.node, focus.offset)
	if (!at) return null
	const text = at.run.textContent ?? ''
	if (before(focus, picked.start)) return { anchor: picked.end, focus: domPoint({ run: at.run, offset: wordEdge(text, at.offset, 'start') }) }
	if (before(picked.end, focus)) return { anchor: picked.start, focus: domPoint({ run: at.run, offset: wordEdge(text, at.offset, 'end') }) }
	return { anchor: picked.start, focus: picked.end }
}

/** Whether two DOM places are the same character place in a run (a boundary on an element or in a text node alike). */
function same(a: DomPoint, b: DomPoint): boolean {
	if (a.node === b.node && a.offset === b.offset) return true
	const [p, q] = [runPoint(a.node, a.offset), runPoint(b.node, b.offset)]
	return !!p && !!q && p.run === q.run && p.offset === q.offset
}

/**
 * Follows presses on the pages, to keep a double-click's selection to its words (see the file's notes): told of
 * each press's start (`pressed`) and the number of clicks it ended (`released`), it settles the document's
 * selection once the browser has updated it (`settle`).
 */
export class WordSelection {
	/** The words the last double-click (or triple-click) picked, kept for a Shift-click to extend; run places, so a run laid out again meanwhile doesn't move them. */
	#picked: { start: RunPoint; end: RunPoint } | null = null
	/** The press now: its clicks, and whether Shift was held. */
	#press = { clicks: 1, shift: false }

	/** A press began on the pages. */
	pressed(e: { shiftKey: boolean }): void {
		this.#press = { clicks: 1, shift: e.shiftKey }
	}

	/** A mouse press ended: `detail` is how many clicks it ended (2 for a double-click). */
	released(e: { detail: number }): void {
		this.#press.clicks = e.detail || 1
	}

	/**
	 * After a press ended, once the browser set the selection: a double- or triple-click's selection is trimmed
	 * to its words, and a Shift-click after one extends it by words. Other presses forget the words picked.
	 * @param root - the pages (`.oxidian-pdf-pages`); a selection reaching outside them is left alone
	 */
	settle(selection: Selection, root: Element): void {
		const { clicks, shift } = this.#press
		const range = selection.rangeCount ? selection.getRangeAt(0) : null
		if (!range || selection.isCollapsed || !root.contains(range.commonAncestorContainer)) {
			this.#picked = null
			return
		}
		if (clicks >= 2 && !shift) {
			const trimmed = trimmedEnds(range, root)
			const start = trimmed && runPoint(trimmed.start.node, trimmed.start.offset)
			const end = trimmed && runPoint(trimmed.end.node, trimmed.end.offset)
			this.#picked = start && end ? { start, end } : null
			// (Nothing to trim: the selection is left as the browser made it, a triple-click's ends included.)
			if (trimmed && toRange(trimmed.start, trimmed.end).toString() !== range.toString()) this.#set(selection, { anchor: trimmed.start, focus: trimmed.end })
			return
		}
		const picked = this.#picked
		// (Their page scrolled out of view since, its runs dropped (`page-layer.ts`): the words are forgotten, and the
		// Shift-click is the browser's own. A detached run can't be compared with the click's place.)
		const gone = !!picked && (!picked.start.run.isConnected || !picked.end.run.isConnected)
		if (!shift || clicks !== 1 || !picked || gone || !selection.focusNode) {
			this.#picked = null
			return
		}
		const extended = extendedByWords({ start: domPoint(picked.start), end: domPoint(picked.end) }, { node: selection.focusNode, offset: selection.focusOffset })
		if (!extended) return
		const forward = !before(extended.focus, extended.anchor)
		this.#set(selection, extended)
		// (The snapped end may land on whitespace between words: moved in past it, the direction kept.)
		const trimmed = trimmedEnds(selection.getRangeAt(0), root)
		if (trimmed) this.#set(selection, forward ? { anchor: trimmed.start, focus: trimmed.end } : { anchor: trimmed.end, focus: trimmed.start })
	}

	/** Sets the selection's ends, only when they differ (setting it at all ends Chrome's own word extension). */
	#set(selection: Selection, ends: SelectionEnds): void {
		const anchor = selection.anchorNode ? { node: selection.anchorNode, offset: selection.anchorOffset } : null
		const focus = selection.focusNode ? { node: selection.focusNode, offset: selection.focusOffset } : null
		if (anchor && focus && same(anchor, ends.anchor) && same(focus, ends.focus)) return
		selection.setBaseAndExtent(ends.anchor.node, ends.anchor.offset, ends.focus.node, ends.focus.offset)
	}
}
