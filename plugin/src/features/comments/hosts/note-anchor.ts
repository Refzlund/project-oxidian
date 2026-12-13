import { ChangeSet, EditorSelection, StateField, type ChangeSpec, type EditorState, type Text, type TransactionSpec } from '@codemirror/state'
import { contentStart, nestTouched } from '../../formatting/commands'
import { anchorClose, anchorOpen } from '../../formatting/mark-tags'
import { lineKinds, type LineKind } from '../../formatting/marks'
import { docLines, noteTail } from '../../formatting/section-state'
import { skippedStretches } from '../../formatting/spans'

/*
	──────────────────────────────
	   Anchors in a note's editor
	──────────────────────────────
	Where `<oc-…>` tags put each thread in a note's text, where a new one may go, and the edits that add or
	remove one. Pure over CodeMirror state: the note host (`note-host.ts`) draws and writes with these.

	→ KEY: a thread's tags close and reopen around every line break, so one thread has one range per line.
	→ Not offered in code, maths, the frontmatter or a heading: a tag there is plain text (code, maths,
	  frontmatter), or changes how Obsidian links to the heading (see `headingRefusal`).
*/

/** One stretch of commented text: its tags and the text between them, in document positions. */
export interface AnchorRange {
	/** The opening tag's start. */
	from: number
	/** The commented text's start (after the opening tag). */
	openTo: number
	/** The commented text's end (the closing tag's start). */
	closeFrom: number
	/** The closing tag's end. */
	to: number
}

/** Each thread's ranges, in the order they open; threads in the order they first open. */
export type AnchorMap = ReadonlyMap<string, readonly AnchorRange[]>

const anchorTags = /<(\/?)oc-([a-z0-9]{8})>/g

/** Each text's line kinds (code, maths, frontmatter, text), worked out once per text: texts are immutable. */
const kindsByDoc = new WeakMap<Text, LineKind[]>()

/** The line kinds of `doc` (`lineKinds`), read once per text however often the format bar and anchors ask. */
export function kindsOf(doc: Text): LineKind[] {
	let kinds = kindsByDoc.get(doc)
	if (!kinds) {
		kinds = lineKinds(docLines(doc))
		kindsByDoc.set(doc, kinds)
	}
	return kinds
}

/*
	Whether a note has anything to do with comments at all: an anchor tag or a comments section. Most notes have
	neither, and then nothing below reads the whole note on a keystroke.
*/

/**
 * Text that marks a note as having comments: an anchor tag's start (`<oc-`, `</oc-`), or a section's
 * `oxidian-comments`. (Not a bare `oc-`: "doc-", "proc-" and "ad-hoc-" are common words.)
 */
const commentMarks = ['<oc-', '</oc-', 'oxidian-comments']
/** How far around an edit a mark could have been made or broken (the longest mark's length). */
const MARK_REACH = 'oxidian-comments'.length

const holdsMark = (text: string) => commentMarks.some((mark) => text.includes(mark))

/**
 * Whether the note's text holds an anchor tag or a comments section (or text that starts like one). Kept up to
 * date by looking only around each edit; the whole text is read again only when an edit removed a mark.
 */
export const commentsPresent = StateField.define<boolean>({
	create: (state) => holdsMark(state.doc.toString()),
	update(present, tr) {
		if (!tr.docChanged) return present
		let added = false
		let removed = false
		tr.changes.iterChanges((fromA, toA, fromB, toB) => {
			const after = tr.state.doc
			added ||= holdsMark(after.sliceString(Math.max(0, fromB - MARK_REACH), Math.min(after.length, toB + MARK_REACH)))
			const before = tr.startState.doc
			if (present) removed ||= holdsMark(before.sliceString(Math.max(0, fromA - MARK_REACH), Math.min(before.length, toA + MARK_REACH)))
		})
		if (added) return true
		if (!present || !removed) return present
		return holdsMark(tr.state.doc.toString())
	}
})

/**
 * @description Every thread anchored in the note's text: each `<oc-id>` paired with the next `</oc-id>` on its
 *   line. Lines in code, maths blocks and the frontmatter hold text, not tags, and are skipped (as
 *   `anchoredThreads` does), as is the stretch of Oxidian sections that ends the note.
 * @param doc - the note's text
 * @param end - where to stop reading (the tail's start)
 */
export function findAnchors(doc: Text, end = doc.length): Map<string, AnchorRange[]> {
	const found = new Map<string, AnchorRange[]>()
	if (!doc.sliceString(0, end).includes('oc-')) return found
	const kinds = kindsOf(doc)
	const last = doc.lineAt(Math.min(end, doc.length)).number
	for (let n = 1; n <= last; n++) {
		if (kinds[n] !== 'text') continue
		const line = doc.line(n)
		if (!line.text.includes('oc-')) continue
		const open = new Map<string, number[]>()
		for (const match of line.text.matchAll(anchorTags)) {
			const [whole, closing, id] = match
			const at = line.from + match.index
			if (!closing) {
				const stack = open.get(id) ?? []
				stack.push(at)
				open.set(id, stack)
				continue
			}
			const start = open.get(id)?.pop()
			if (start === undefined) continue
			const ranges = found.get(id) ?? []
			ranges.push({ from: start, openTo: start + whole.length - 1, closeFrom: at, to: at + whole.length })
			found.set(id, ranges)
		}
	}
	for (const ranges of found.values()) ranges.sort((a, b) => a.from - b.from)
	return new Map([...found].sort((a, b) => a[1][0].from - b[1][0].from))
}

/** Where reading anchors stops: the hidden tail of Oxidian sections, or the note's end. */
const anchorsEnd = (state: EditorState) => noteTail(state)?.from ?? state.doc.length

/**
 * The note's anchors, read again only when an edit could have added, removed or broken a tag (its inserted or
 * removed text holds `oc-`, or it reaches into a tag); otherwise mapped through the edit.
 */
export const anchorField = StateField.define<AnchorMap>({
	create: (state) => findAnchors(state.doc, anchorsEnd(state)),
	update(anchors, tr) {
		if (!tr.docChanged) return anchors
		let reread = false
		tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
			if (reread) return
			const removed = tr.startState.doc.sliceString(Math.max(0, fromA - 12), Math.min(tr.startState.doc.length, toA + 12))
			reread = inserted.toString().includes('oc-') || (toA > fromA && removed.includes('oc-')) || touchesTag(anchors, fromA, toA)
		})
		if (reread) return findAnchors(tr.state.doc, anchorsEnd(tr.state))
		// (No anchors: the same empty map, so nothing that compares it redraws.)
		if (!anchors.size) return anchors
		const mapped = new Map<string, AnchorRange[]>()
		for (const [thread, ranges] of anchors) {
			mapped.set(
				thread,
				ranges.map((r) => ({
					from: tr.changes.mapPos(r.from, 1),
					openTo: tr.changes.mapPos(r.openTo, -1),
					closeFrom: tr.changes.mapPos(r.closeFrom, 1),
					to: tr.changes.mapPos(r.to, -1)
				}))
			)
		}
		return mapped
	}
})

/** Whether an edit from `from` to `to` reaches inside any tag (not just its edges). */
function touchesTag(anchors: AnchorMap, from: number, to: number): boolean {
	for (const ranges of anchors.values()) {
		for (const r of ranges) {
			if (from < r.openTo && to > r.from) return true
			if (from < r.to && to > r.closeFrom) return true
		}
	}
	return false
}

/** The thread whose commented text holds `pos` (the innermost, when they nest), or null. */
export function threadAt(anchors: AnchorMap, pos: number): string | null {
	let best: { thread: string; size: number } | null = null
	for (const [thread, ranges] of anchors) {
		for (const r of ranges) {
			if (pos < r.openTo || pos > r.closeFrom) continue
			const size = r.closeFrom - r.openTo
			if (!best || size < best.size) best = { thread, size }
		}
	}
	return best?.thread ?? null
}

/*
	──────────────────────────────
	   Where a comment may go
	──────────────────────────────
*/

const kindRefusal: Record<Exclude<LineKind, 'text'>, string> = {
	code: "Comments can't be added to code.",
	maths: "Comments can't be added to maths.",
	frontmatter: "Comments can't be added to the note's properties."
}

/**
 * Why headings are refused. Obsidian links to a heading by its text with special characters stripped
 * (`stripHeading` in its API: `<`, `>` and `/` go, letters and `-` stay), and keeps a heading's inline HTML in
 * that text. A tag in `## Plan` would make the heading `Plan oc-k3a9x2m1 …`, breaking every `[[Note#Plan]]`.
 * (See `note-anchor.test.ts`, which checks this against the documented character set.)
 */
export const headingRefusal = "Comments can't be added to headings: the comment would change the heading's links."

/** An ATX heading line (after any quote marks), or a setext heading's underline below `next`. */
const atxHeading = /^\s{0,3}(?:>\s?)*#{1,6}(?:\s|$)/
const setextUnderline = /^\s{0,3}(?:=+|-+)\s*$/

/**
 * @description Why a comment can't be added on `from`…`to` now, or null when it can: an empty selection, the
 *   hidden sections at the note's end, code (blocks and inline), maths (blocks and inline), the frontmatter,
 *   Obsidian `%%` comments and headings.
 * @param state - the note's editor state
 * @param from - the selection's start
 * @param to - the selection's end
 */
export function commentRefusal(state: EditorState, from: number, to: number): string | null {
	const { doc } = state
	if (from >= to || !doc.sliceString(from, to).trim()) return 'Select the text to comment on.'
	const tail = noteTail(state)
	if (tail && to > tail.hideFrom) return 'Select text in the note to comment on.'

	const kinds = kindsOf(doc)
	const first = doc.lineAt(from).number
	const last = doc.lineAt(to).number
	for (let n = first; n <= last; n++) {
		const kind = kinds[n]
		if (kind !== 'text') return kindRefusal[kind]
		const text = doc.line(n).text
		const underlined = n < doc.lines && kinds[n + 1] === 'text' && text.trim() !== '' && setextUnderline.test(doc.line(n + 1).text)
		if (atxHeading.test(text) || underlined) return headingRefusal
	}
	for (const s of skippedStretches(state, doc.line(first).from, doc.line(last).to)) {
		if (s.from >= to || s.to <= from) continue
		const kind = doc.sliceString(s.from, s.to)
		if (kind.startsWith('$')) return kindRefusal.maths
		if (kind.startsWith('%%')) return "Comments can't be added to hidden %% comments."
		if (kind.startsWith('`')) return kindRefusal.code
		return "Comments can't be added to code, maths or hidden comments."
	}
	return null
}

/*
	──────────────────────────────
	   Adding and removing tags
	──────────────────────────────
*/

/**
 * @description The tag insertions anchoring `thread` on `from`…`to`: one pair per line the selection covers,
 *   starting after each line's list, quote, task and heading marks (so a selection over two list items keeps
 *   them list items), blank pieces skipped.
 * @returns the insertions, in document order; empty when nothing on the lines holds text
 */
export function anchorInsertions(doc: Text, from: number, to: number, thread: string): ChangeSpec[] {
	const changes: { from: number; insert: string }[] = []
	const first = doc.lineAt(from).number
	const last = doc.lineAt(to).number
	for (let n = first; n <= last; n++) {
		const line = doc.line(n)
		const start = Math.max(from, line.from + contentStart(line.text))
		let end = Math.min(to, line.to)
		// Trailing spaces stay outside, so a selection running to the line's end doesn't end in a space.
		while (end > start && /\s/.test(doc.sliceString(end - 1, end))) end--
		if (end <= start) continue
		changes.push({ from: start, insert: anchorOpen(thread) }, { from: end, insert: anchorClose(thread) })
	}
	return changes
}

/** The deletions of every tag of `thread` in the note's text (deleting a thread with its anchor). */
export function anchorRemovals(anchors: AnchorMap, thread: string): ChangeSpec[] {
	return (anchors.get(thread) ?? []).flatMap((r) => [
		{ from: r.from, to: r.openTo },
		{ from: r.closeFrom, to: r.to }
	])
}

/**
 * @description One write of comments into the note as transaction specs: the anchor changes and the section
 *   edits together, then the anchor's lines nested around Markdown emphasis and other marks it crosses (as the
 *   formatting commands do), all for one `dispatch`, so one transaction.
 * @param state - the editor's state now
 * @param anchor - tag insertions or removals, in the state's positions
 * @param section - the comments section's edits, in the state's positions
 */
export function commentSpecs(state: EditorState, anchor: readonly ChangeSpec[], section: readonly ChangeSpec[]): TransactionSpec[] {
	const changes = ChangeSet.of([...anchor, ...section], state.doc.length)
	const selection: EditorSelection = state.selection.map(changes)
	const nest = anchor.length ? nestTouched(state, changes, selection) : null
	return nest ? [{ changes, selection }, nest] : [{ changes, selection }]
}
