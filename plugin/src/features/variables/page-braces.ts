/*
	──────────────────────────────
	  Pairing the page's {{…}} with the note's
	──────────────────────────────
	Reading view gets a section's rendered elements, never source positions. The `{{…}}` on the page are
	found here and paired, in order and by their text, with the note's `{{…}}` the page shows in that place
	(see `BracePlaces`): what a `{{…}}` shows depends on where in the note it sits, and whether it was
	escaped (`\{{`) there.

	→ KEY: linear in the section and the note. The page's text is read once, pairs are looked up by text in
	  maps, and every brace is replaced from the last to the first, so earlier offsets stay valid.
	→ GOTCHA: a `{{…}}` Markdown split over elements (`{{=$h*60*60}}` renders `60` in italics) is compared
	  without its emphasis marks, on the page and in the note alike.
*/

import { findBraces } from './brace'
import { renderedReferenceText } from './reference'
import type { Reference, Scan } from './scan'

/** A `{{…}}` found on the rendered page. */
export interface PageBrace {
	/** Its text between the braces as shown; for one split over elements, joined without the elements. */
	raw: string
	/** All in one text node, so `raw` is exactly what is shown (otherwise it is compared without emphasis marks). */
	whole: boolean
	/** Where its `{{` starts. */
	start: { node: Text; offset: number }
	/** Just after its `}}`. */
	end: { node: Text; offset: number }
}

/** The note's `{{…}}` by where Reading view shows them (see `Reference.hidden` and `Reference.footnote`). */
export interface BracePlaces {
	/** The ones shown where they sit, counted and escaped together, in order. */
	inPlace: Reference[]
	/** The ones shown among the page's footnotes, by footnote number, in order. */
	byFootnote: Map<number, Reference[]>
	/** Those of them that show as text and work nothing out (see `Scan.escaped`). */
	escaped: Set<Reference>
}

const places = new WeakMap<Scan, BracePlaces>()

/** The scan's `{{…}}` by where Reading view shows them; worked out once per scan, as every section of a note asks. */
export function bracePlaces(scan: Scan): BracePlaces {
	const cached = places.get(scan)
	if (cached) return cached
	const escaped = scan.escaped ?? []
	const all = [...scan.references, ...escaped].sort((a, b) => a.start - b.start)
	const result: BracePlaces = { inPlace: [], byFootnote: new Map(), escaped: new Set(escaped) }
	for (const brace of all) {
		if (brace.hidden) continue
		if (brace.footnote === undefined) result.inPlace.push(brace)
		else {
			const list = result.byFootnote.get(brace.footnote)
			if (list) list.push(brace)
			else result.byFootnote.set(brace.footnote, [brace])
		}
	}
	places.set(scan, result)
	return result
}

/** The index of the first of `braces` (in order) starting at or after `position` of the note, by binary search. */
export function firstAtOrAfter(braces: Reference[], position: number): number {
	let low = 0
	let high = braces.length
	while (low < high) {
		const middle = (low + high) >> 1
		if (braces[middle].start < position) low = middle + 1
		else high = middle
	}
	return low
}

/** The `{{…}}` of `braces` (in order) starting in [from, to) of the note. */
export function bracesBetween(braces: Reference[], from: number, to: number): Reference[] {
	return braces.slice(firstAtOrAfter(braces, from), firstAtOrAfter(braces, to))
}

// Block elements: text in two of them is never one `{{…}}`.
const blockSelector = 'p, li, h1, h2, h3, h4, h5, h6, td, th, dt, dd, div, blockquote, pre, table, section, summary'

/**
 * The `{{…}}` shown in `root`, in order. Text in elements matching `skip` (code, maths, values already
 * shown, …) is no part of one, and neither is text in two blocks.
 */
export function pageBraces(root: HTMLElement, skip: string): PageBrace[] {
	const nodes: Text[] = []
	const starts: number[] = []
	let all = ''
	let lastBlock: Element | null = null
	let gap = false
	const walker = root.doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const text = node as Text
		const skipped = text.parentElement?.closest(skip)
		if (skipped && root.contains(skipped)) {
			gap = true
			continue
		}
		const block = text.parentElement?.closest(blockSelector) ?? null
		// A line break, which no `{{…}}` spans, between blocks and around skipped text.
		if (all && (gap || block !== lastBlock)) all += '\n'
		gap = false
		lastBlock = block
		nodes.push(text)
		starts.push(all.length)
		all += text.data
	}

	const found: PageBrace[] = []
	// Braces come in order, so the node they start in only ever moves forward.
	let k = 0
	for (const { raw, from, to } of findBraces(all)) {
		while (k + 1 < nodes.length && starts[k + 1] <= from) k++
		let m = k
		while (m + 1 < nodes.length && starts[m + 1] < to) m++
		found.push({
			raw,
			whole: k === m,
			start: { node: nodes[k], offset: from - starts[k] },
			end: { node: nodes[m], offset: to - starts[m] }
		})
	}
	return found
}

/** Text as compared for a `{{…}}` split over elements: without the emphasis marks Markdown takes out. */
const squeezed = (text: string) => text.replace(/[*_]/g, '')

/**
 * The key a page `{{…}}` and a note `{{…}}` pair by: equal keys pair. A raw HTML block shows its `\$` as
 * written, so the page's text is read as the note's is.
 */
function pageKey(brace: PageBrace): string {
	const shown = renderedReferenceText(brace.raw)
	return brace.whole ? `=${shown}` : `~${squeezed(shown)}`
}

/** The keys a note `{{…}}` can pair by: as shown whole, and as shown split. */
function sourceKeys(brace: Reference): [string, string] {
	const shown = renderedReferenceText(brace.raw)
	return [`=${shown}`, `~${squeezed(shown)}`]
}

/**
 * Pairs each `{{…}}` on the page with the first of the note's `source` (in order) not paired yet that
 * reads the same; null where none does.
 */
export function pairBraces(page: PageBrace[], source: Reference[]): (Reference | null)[] {
	const byKey = new Map<string, { list: Reference[]; next: number }>()
	for (const brace of source) {
		for (const key of sourceKeys(brace)) {
			const entry = byKey.get(key)
			if (entry) entry.list.push(brace)
			else byKey.set(key, { list: [brace], next: 0 })
		}
	}
	const taken = new Set<Reference>()
	return page.map((brace) => {
		const entry = byKey.get(pageKey(brace))
		if (!entry) return null
		// Each note `{{…}}` is passed over at most once per key, so this stays linear.
		while (entry.next < entry.list.length && taken.has(entry.list[entry.next])) entry.next++
		const pair = entry.list[entry.next] ?? null
		if (pair) taken.add(pair)
		return pair
	})
}

/** The key a run of `{{…}}` is found by: the text as shown, without emphasis marks, whole on the page or split. */
const runKey = (raw: string) => squeezed(renderedReferenceText(raw))

/** By list of the note's `{{…}}`, their run keys: worked out once, as every section of an embed searches the same list. */
const runKeys = new WeakMap<Reference[], string[]>()

/**
 * Where the page's `{{…}}`, in order, are the note's `source[i]`, `source[i + 1]`, … read the same, at or
 * after `from`; -1 when nowhere. A section of an embed or hover preview has no place in the note, but its
 * `{{…}}` are a run of the note's. Knuth–Morris–Pratt over one key per `{{…}}` (`runKey`), so it is linear;
 * the pairs inside the run found are then made by the exact text (`pairBraces`).
 */
export function findRun(page: PageBrace[], source: Reference[], from: number): number {
	if (!page.length) return -1
	const keys = page.map((brace) => runKey(brace.raw))
	let sourceKeys = runKeys.get(source)
	if (!sourceKeys) runKeys.set(source, (sourceKeys = source.map((brace) => runKey(brace.raw))))
	// failure[j]: the length of the longest proper prefix of keys[0..j] that is also its suffix.
	const failure = new Array<number>(keys.length).fill(0)
	for (let j = 1, length = 0; j < keys.length; ) {
		if (keys[j] === keys[length]) failure[j++] = ++length
		else if (length) length = failure[length - 1]
		else failure[j++] = 0
	}
	for (let i = Math.max(0, from), j = 0; i < source.length; ) {
		if (keys[j] === sourceKeys[i]) {
			i++
			if (++j === keys.length) return i - j
		} else if (j) {
			j = failure[j - 1]
		} else {
			i++
		}
	}
	return -1
}

/**
 * Replaces each page `{{…}}` with its value (null leaves it as text), from the last to the first: each
 * replacement keeps the text before its `{{` where it was, so the earlier ones' offsets stay valid.
 * → NOTE: by hand, not with a DOM `Range`: a range locates its ends by counting siblings, which made a
 *   paragraph of thousands of `{{…}}` take quadratic time.
 */
export function fillBraces(page: PageBrace[], values: (HTMLElement | null)[]) {
	for (let i = page.length - 1; i >= 0; i--) {
		const value = values[i]
		if (!value) continue
		const { start, end } = page[i]
		const before = start.node.data.slice(0, start.offset)
		if (start.node === end.node) {
			const after = start.node.data.slice(end.offset)
			start.node.data = before
			start.node.after(value, after)
			continue
		}
		end.node.data = end.node.data.slice(end.offset)
		start.node.data = before
		removeBetween(start.node, end.node)
		start.node.after(value)
	}
}

/** Removes everything after `first` and before `last` in document order, keeping the elements `last` is in. */
function removeBetween(first: Node, last: Node) {
	let candidate = following(first)
	while (candidate && candidate !== last) {
		if (candidate.contains(last)) {
			candidate = candidate.firstChild
			continue
		}
		const next = following(candidate)
		candidate.parentNode?.removeChild(candidate)
		candidate = next
	}
}

/** The node after `node` in document order, past its own children. */
function following(node: Node): Node | null {
	for (let at: Node | null = node; at; at = at.parentNode) if (at.nextSibling) return at.nextSibling
	return null
}
