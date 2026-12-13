/*
	──────────────────────────────
	   The formatting section's state
	──────────────────────────────
	A note's section (see `marks.ts`) as editor state, and the styles marks stand for. No Obsidian APIs, so
	the reading side (`spans.ts`) and tests use it directly; `format-section.ts` does the editing side.
*/
import { EditorState, StateEffect, StateField, type Text, type Transaction } from '@codemirror/state'
import { parseSpec, type TextStyle } from './extended'
import { oxidianStretch } from '@oxidian/comments/section'
import { findSection, hideStartIn, highlightEmoji, sectionStartingAt, type FormatSection, type LineSource } from './marks'

/** CodeMirror's text as lines for `findSection`. */
export const docLines = (doc: Text): LineSource => ({
	lines: doc.lines,
	line: (n) => {
		const line = doc.line(n)
		return { text: line.text, from: line.from }
	}
})

/*
	──────────────────────────────
	   State: the section, and styles waiting to be written
	──────────────────────────────
*/

/** The note's section, re-read only when an edit could have changed it. */
export const sectionField = StateField.define<FormatSection | null>({
	create: (state) => findSection(docLines(state.doc)),
	update(section, tr) {
		if (!tr.docChanged) return section
		let reread = false
		tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
			if (reread) return
			const text = inserted.toString()
			// Text that could start or end a section, or an edit touching it.
			if (text.includes('oxidian-format') || text.includes('-->') || (section && toA >= section.from)) reread = true
		})
		if (reread || !section) return reread ? (findSection(docLines(tr.newDoc)) ?? sectionStillThere(section, tr)) : section
		const from = tr.changes.mapPos(section.from, 1)
		const to = tr.changes.mapPos(section.to, 1)
		return { ...section, from, to, hideFrom: hideStartIn(docLines(tr.newDoc), tr.newDoc.lineAt(from).number) }
	}
})


/*
	──────────────────────────────
	   State: the stretch of Oxidian sections that ends the note
	──────────────────────────────
	The format section and the comments sections (`@oxidian/comments/section`), in any order, with blank lines
	between: hidden and protected as one (`format-section.ts`). The format section's own rules stay in
	`sectionField`; this is only where the stretch is.
*/

/** The stretch of Oxidian sections that ends the note, as the editor hides and protects it. */
export interface NoteTail {
	/** Where its first section's opening line starts. */
	from: number
	/** Where hiding (and removing) it starts: before the one blank line separating it from the note's text. */
	hideFrom: number
	/** Whether it holds a comments section (hidden whatever the text-style settings say). */
	comments: boolean
}

/** The tail, and where to watch for edits that could change it. */
interface TailState {
	tail: NoteTail | null
	/** Where the note's last line that opens an Oxidian section starts (anywhere, any kind), or null. */
	watchFrom: number | null
}

/** A line that opens an Oxidian section of either kind, as `@oxidian/comments/section` reads them. */
const sectionOpener = /^ {0,3}<!-- oxidian-(?:comments|format)\s*$/

/** The doc's lines with where each starts, as `oxidianStretch` reads them. */
function stretchLines(doc: Text): { text: string; from: number }[] {
	const lines: { text: string; from: number }[] = []
	for (let n = 1; n <= doc.lines; n++) {
		const line = doc.line(n)
		lines.push({ text: line.text, from: line.from })
	}
	return lines
}

/**
 * The tail read from `doc`. `known`: where the tail the editor already knows now starts, read without asking
 * what's above it when nothing else is found there (a code block left open above it, as `sectionStillThere`).
 */
function readTail(doc: Text, known: number | null = null): TailState {
	const lines = stretchLines(doc)
	let watchFrom: number | null = null
	for (let n = lines.length - 1; n >= 0 && watchFrom === null; n--) if (sectionOpener.test(lines[n].text)) watchFrom = lines[n].from
	let stretch = oxidianStretch(lines)
	if (!stretch && known !== null) {
		const first = doc.lineAt(known)
		const again = first.from === known ? oxidianStretch(lines, first.number - 1) : null
		if (again?.firstLine === first.number - 1) stretch = again
	}
	if (!stretch) return { tail: null, watchFrom }
	const tail = { from: stretch.from, hideFrom: hideStartIn(docLines(doc), stretch.firstLine + 1), comments: stretch.comments }
	return { tail, watchFrom }
}

/** Fences: text that can open or close a code block, and so hide or show sections below it. */
const fenceText = /```|~~~/

/** The note's tail (see `NoteTail`), re-read only when an edit could have changed it. */
export const tailField = StateField.define<TailState>({
	create: (state) => readTail(state.doc),
	update(value, tr) {
		if (!tr.docChanged) return value
		const watch = value.tail?.from ?? value.watchFrom
		let reread = false
		tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
			if (reread) return
			const text = inserted.toString()
			// Text that could start or end a section or a code block, or an edit reaching the stretch (or the last
			// section, which text after it keeps out of the stretch).
			const removed = tr.startState.doc.sliceString(fromA, toA)
			reread = text.includes('oxidian-') || text.includes('-->') || fenceText.test(text) || fenceText.test(removed) || (watch !== null && toA >= watch)
		})
		if (reread) return readTail(tr.newDoc, value.tail ? tr.changes.mapPos(value.tail.from, 1) : null)
		const watchFrom = value.watchFrom === null ? null : tr.changes.mapPos(value.watchFrom, 1)
		if (!value.tail) return { tail: null, watchFrom }
		const from = tr.changes.mapPos(value.tail.from, 1)
		return { tail: { ...value.tail, from, hideFrom: hideStartIn(docLines(tr.newDoc), tr.newDoc.lineAt(from).number) }, watchFrom }
	}
})

/** The note's tail now (see `NoteTail`), or null when the note doesn't end with Oxidian sections. */
export const noteTail = (state: EditorState): NoteTail | null => state.field(tailField, false)?.tail ?? null

/**
 * The section the editor knew before `tr`, read again where it now starts, if it's still there. A code block
 * left open above it (while it's being written) hides it from `findSection`, which goes by what's text; the
 * editor keeps using it meanwhile, so styles stay on screen and new rules go into it, ready for when the block
 * is closed.
 */
export function sectionStillThere(section: FormatSection | null, tr: Transaction): FormatSection | null {
	if (!section) return null
	const from = tr.changes.mapPos(section.from, 1)
	const line = tr.newDoc.lineAt(from)
	return line.from === from ? sectionStartingAt(docLines(tr.newDoc), line.number) : null
}

/** Styles handed out for marks that aren't in the section yet (formatting waiting for typing), by number. */
export const defineRules = StateEffect.define<ReadonlyMap<number, TextStyle>>()
/** Forgets styles once they're written. */
export const forgetRules = StateEffect.define<readonly number[]>()

export const pendingRules = StateField.define<ReadonlyMap<number, TextStyle>>({
	create: () => new Map(),
	update(rules, tr) {
		let next: Map<number, TextStyle> | null = null
		for (const effect of tr.effects) {
			if (effect.is(defineRules) && effect.value.size) {
				next ??= new Map(rules)
				for (const [id, style] of effect.value) next.set(id, style)
			} else if (effect.is(forgetRules)) {
				next ??= new Map(rules)
				for (const id of effect.value) next.delete(id)
			}
		}
		return next ?? rules
	}
})

/** A table cell's note's rules, which the cell's editor shows its marks with. */
export const setBorrowed = StateEffect.define<ReadonlyMap<number, TextStyle>>()
export const borrowedRules = StateField.define<ReadonlyMap<number, TextStyle>>({
	create: () => new Map(),
	update: (rules, tr) => tr.effects.reduce<ReadonlyMap<number, TextStyle>>((r, e) => (e.is(setBorrowed) ? e.value : r), rules)
})

const knownCache = new WeakMap<EditorState, ReadonlyMap<number, TextStyle>>()

/** Every mark's style the editor knows: its note's section, plus styles waiting to be written. */
export function knownStyles(state: EditorState): ReadonlyMap<number, TextStyle> {
	const cached = knownCache.get(state)
	if (cached) return cached
	const known = new Map<number, TextStyle>(state.field(borrowedRules, false) ?? [])
	for (const [id, rule] of state.field(sectionField, false)?.rules ?? []) known.set(id, rule.style)
	for (const [id, style] of state.field(pendingRules, false) ?? []) if (!known.has(id)) known.set(id, style)
	knownCache.set(state, known)
	return known
}

/** The style a marker stands for (`<o-3>`, `~={red}`, `==🔴`), or null if it isn't a style marker. */
export function styleOfMarker(state: EditorState, open: string): TextStyle | null {
	const mark = /^<o-(\d{1,6})>$/.exec(open)
	if (mark) return knownStyles(state).get(Number(mark[1])) ?? {}
	const legacy = /^~=\{(.+)\}$/.exec(open)
	if (legacy) return parseSpec(legacy[1])
	if (open.startsWith('==')) {
		const emoji = [...open.slice(2)][0]
		return { highlight: (emoji && highlightEmoji[emoji]) || true }
	}
	return null
}
