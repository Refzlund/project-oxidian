/*
	──────────────────────────────
	   The formatting section's state
	──────────────────────────────
	A note's section (see `marks.ts`) as editor state, and the styles marks stand for. No Obsidian APIs, so
	the reading side (`spans.ts`) and tests use it directly; `format-section.ts` does the editing side.
*/
import { EditorState, StateEffect, StateField, type Text, type Transaction } from '@codemirror/state'
import { parseSpec, type TextStyle } from './extended'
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
