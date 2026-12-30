/*
	──────────────────────────────
	   The formatting section in the editor
	──────────────────────────────
	Keeps a note's `<!-- oxidian-format … -->` section (see `marks.ts`) in step with its marks while it's
	edited in Obsidian, hides it in Live Preview, and decides which editors write marks at all.

	→ KEY: rules are added and removed in the SAME transaction as the edit that needs it (`syncSection`), so
	  one undo takes back both the marks and their rules.
	→ Only a whole note can hold a section. A table cell's editor (nested in a note) borrows its note's
	  rules and writes new ones there; drawings' text and canvas cards keep the older `~={red}` syntax.
	→ GOTCHA: a rule goes only when an Oxidian formatting edit removes its last mark. One whose marks were
	  deleted by typing (or by another program) stays: removing it as the text goes would make undoing the
	  deletion bring back an unstyled mark.
*/
import {
	ChangeSet,
	EditorSelection,
	EditorState,
	Facet,
	Prec,
	StateEffect,
	StateField,
	Transaction,
	type Extension,
	type TransactionSpec
} from '@codemirror/state'
import { language } from '@codemirror/language'
import { Decoration, EditorView, ViewPlugin, type DecorationSet } from '@codemirror/view'
import { editorInfoField, editorLivePreviewField, Notice } from 'obsidian'
import { holdsCut } from '../../shared/held-work'
import { closeMarker, openMarker, specOf, type TextStyle } from './extended'
import { hasMarkTag } from './mark-tags'
import { wrapOnce, type TokenParser } from './mark-tokens'
import { clipboardStarting, clipboardText, leavingAs, pastePlan } from '../comments/hosts/note-clipboard'
import { commentsWriteGate, writeRefusal } from '../comments/hosts/note-refusal'
import { findSection, highlightEmoji, inlineSkips, lineKinds, loneTagsOf, MarkAllocator, mendMarks, renumberMarks, rulesText, sectionEdit, stringLines, styleText, usedMarkIds } from './marks'
import { borrowedRules, defineRules, docLines, forgetRules, knownStyles, noteTail, pendingRules, sectionField, sectionStillThere, setBorrowed, tailField } from './section-state'

/*
	──────────────────────────────
	   Keeping the section in step
	──────────────────────────────
*/

const ownEditEvent = 'oxidian.format'
/** Rules written into a note for marks a table cell's editor is about to add (no clean-up on these). */
const rulesEvent = 'oxidian.format-rules'
/** Older formatting moved into the section (`convertOpenNote`): it rewrites the section on purpose. */
export const convertEvent = 'oxidian-convert'
/**
 * Comment writes (a new thread, a reply, a resolve): they edit the hidden comments section on purpose. Its
 * sub-events (`oxidian.comments.add`) count too.
 */
export const commentsEvent = 'oxidian.comments'

/** Mark numbers in the text a transaction inserts. */
function insertedIds(tr: Transaction): Set<number> {
	const ids = new Set<number>()
	tr.changes.iterChanges((_a, _b, _c, _d, inserted) => {
		for (const id of usedMarkIds(inserted.toString())) ids.add(id)
	})
	return ids
}

let toldAt = 0

/**
 * Says why a style can't be written. `typing`: typing with a style waiting, refused at every key, which is
 * told once every few seconds rather than at each.
 */
function tellUnclosedBlock(typing = false) {
	if (typing && Date.now() - toldAt < 5000) return
	if (typing) toldAt = Date.now()
	new Notice('Oxidian can’t style this yet: the note ends inside an unclosed code or maths block. Close the block, then try again.')
}

/**
 * Adds the rules of marks an edit writes (when they were handed out: `defineRules`), and, for Oxidian's own
 * formatting edits, removes rules no mark uses any more: in the same transaction, as one undo step.
 */
const syncSection = Prec.highest(
	EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
		if (!tr.docChanged || tr.isUserEvent('undo') || tr.isUserEvent('redo') || tr.isUserEvent(rulesEvent)) return tr
		const own = tr.isUserEvent(ownEditEvent)
		const waiting = new Map(tr.startState.field(pendingRules, false) ?? [])
		for (const effect of tr.effects) if (effect.is(defineRules)) for (const [id, style] of effect.value) waiting.set(id, style)
		if (!own && !waiting.size) return tr

		const doc = tr.newDoc
		// (Rules handed out by this edit are written for marks anywhere in the text: a paste can hand out rules
		// for marks the note already had, whose section went with a cut.)
		const handsOut = tr.effects.some((e) => e.is(defineRules))
		const used = own || handsOut ? usedMarkIds(doc.toString()) : insertedIds(tr)
		// Rules whose last mark this edit removed (not rules nothing used before: someone may have just written one).
		const removed = own ? [...usedMarkIds(tr.startState.doc.toString())].filter((id) => !used.has(id)) : []
		// (Typing that writes none of the waiting marks costs nothing more.)
		if (!own && ![...used].some((id) => waiting.has(id))) return tr
		// A section a code block still being written has swallowed is still the note's section (see sectionStillThere).
		const section = findSection(docLines(doc)) ?? sectionStillThere(tr.startState.field(sectionField, false) ?? null, tr)
		const rules = rulesText(section)
		const written: number[] = []
		for (const id of used) {
			const style = waiting.get(id)
			if (!style || rules.has(id)) continue
			rules.set(id, styleText(style))
			written.push(id)
		}
		for (const id of removed) rules.delete(id)

		const edit = sectionEdit(section, doc.length, doc.sliceString(Math.max(0, doc.length - 2)), rules)
		if (!edit && !written.length) return tr
		if (edit && !section) {
			// A new section must be found where it's written. Below an unclosed code block it wouldn't be (and each
			// edit would add one more), and marks written without their rules would look styled only until the note
			// is reopened: so the edit isn't made, and the person is told why.
			const after = doc.sliceString(0, edit.from) + edit.insert + doc.sliceString(edit.to)
			if (!findSection(stringLines(after))) {
				tellUnclosedBlock(!own && !handsOut)
				return {}
			}
		}
		// (The transaction itself goes first, so every annotation it carries is kept.)
		return [
			tr,
			{
				changes: edit ? [edit] : [],
				effects: written.length ? forgetRules.of(written) : [],
				sequential: true
			}
		]
	})
)

/*
	──────────────────────────────
	   Hiding the section in Live Preview
	──────────────────────────────
	What's hidden and protected is the whole stretch of Oxidian sections that ends the note (`noteTail`): the
	format section and any comments sections, in either order. A section with text after it isn't hidden.
*/

/**
 * Whether the format section is hidden (Live Preview, with Oxidian's text styles on): set by the editor plugin
 * (and by tests). Comments sections are hidden either way (`hiddenSection`).
 */
export const setHiding = StateEffect.define<boolean>()
const hidingOn = StateField.define<boolean>({
	create: () => true,
	update: (on, tr) => tr.effects.reduce((v, e) => (e.is(setHiding) ? e.value : v), on)
})

const isLivePreview = (state: EditorState) => state.field(editorLivePreviewField, false) ?? false

/**
 * The hidden stretch: from the end of the note's last line of text to the end of the note, over the Oxidian
 * sections that end it (format and comments, in any order: `noteTail`). Hidden in Live Preview when Oxidian's
 * text styles are on, and always when it holds a comments section (comments are hidden whatever those
 * settings say). Blank lines before it that hold a cursor stay visible (after Enter at the end of the note,
 * say).
 */
export function hiddenSection(state: EditorState): [number, number] | null {
	if (!isLivePreview(state)) return null
	const tail = noteTail(state)
	if (!tail || !(tail.comments || state.field(hidingOn, false))) return null
	let from = tail.hideFrom
	for (const r of state.selection.ranges) {
		if (r.head > from && r.head < tail.from) from = Math.max(from, state.doc.lineAt(r.head).to)
	}
	return [from, state.doc.length]
}

const hiddenDecoration = Decoration.replace({})
const hiddenLines = Decoration.replace({ block: true })

const hideSection = StateField.define<DecorationSet>({
	create: (state) => sectionDecorations(state),
	update: (set, tr) =>
		tr.docChanged || tr.selection || tr.effects.length || isLivePreview(tr.startState) !== isLivePreview(tr.state) ? sectionDecorations(tr.state) : set,
	provide: (field) => [EditorView.decorations.from(field), EditorView.atomicRanges.of((view) => view.state.field(field))]
})

/**
 * Hides the section. From a line's end, the line break stays and the lines after it are hidden as a block:
 * hidden inline, they'd still show as one empty line, which a table drawn as a block above them can't take
 * in (below a table at a drawing text box's end, the box grew by a line while edited).
 */
export function sectionDecorations(state: EditorState): DecorationSet {
	const hidden = hiddenSection(state)
	if (!hidden || hidden[1] <= hidden[0]) return Decoration.none
	const [from, to] = hidden
	const line = state.doc.lineAt(from)
	if (from === line.to && line.number < state.doc.lines) return Decoration.set([hiddenLines.range(from + 1, to)])
	return Decoration.set([hiddenDecoration.range(from, to)])
}

/**
 * A cursor or selection that would reach into the hidden section (Ctrl+End, Ctrl+A, Shift+click below the
 * text) stops where the text ends, so nothing done to the selection (deleting, typing, formatting, copying)
 * reaches a section the person can't see.
 */
const keepOutOfSection = EditorState.transactionFilter.of((tr) => {
	if (!tr.selection) return tr
	const hidden = hiddenSection(tr.state)
	if (!hidden) return tr
	const [from] = hidden
	const ranges = tr.selection.ranges
	if (!ranges.some((r) => r.anchor > from || r.head > from)) return tr
	const selection = EditorSelection.create(
		ranges.map((r) => EditorSelection.range(Math.min(r.anchor, from), Math.min(r.head, from))),
		tr.selection.mainIndex
	)
	return [tr, { selection, sequential: true }]
})

/**
 * Edits that may reach the hidden sections: the file read again from disk (`set`), Oxidian's own rule writes,
 * conversions and comment writes (`commentsEvent`), and edits without a name (a plugin writing through Obsidian's editor API without an
 * origin). Every other named edit is held back (`protectSection`): a person's (typing, deleting, pasting,
 * dragging, Oxidian's formatting) and another plugin's own (Easy Typing's `EasyTyping.change`, say). (Undo and
 * redo aren't filtered at all.)
 *
 * → GOTCHA: Easy Typing (by default) puts spaces between digits and letters in whatever changes within half a
 *   second of a paste, which is when a pasted table's rules are written: `merge 2x1` became `merge 2 x 1`,
 *   `#3b82f6` became `#3 b 82 f 6`. Its edits name themselves, so they're held back here. Its "Format current
 *   article" command writes the whole note without a name, so it isn't.
 */
export function mayReachSection(tr: Transaction): boolean {
	if (!tr.annotation(Transaction.userEvent)) return true
	return ['set', rulesEvent, convertEvent, commentsEvent].some((event) => tr.isUserEvent(event))
}

/** A person's own edits, as opposed to another plugin's named ones. */
const byPerson = (tr: Transaction) => tr.isUserEvent('input') || tr.isUserEvent('delete') || tr.isUserEvent('move') || tr.isUserEvent(ownEditEvent)

/**
 * Edits held back (`mayReachSection`) don't reach the hidden section. Delete at the end of the text would
 * otherwise take all of it at once: CodeMirror stretches a deletion over an atomic range. Source mode shows
 * the section and can edit it.
 *
 * → GOTCHA: another plugin's change that starts above the section and runs into it (a rewrite of the whole
 *   note) goes through whole: clipped, CodeMirror keeps its whole insertion before the section, and the note
 *   would end with two sections. (Such an edit goes through entirely; an edit only inside the section doesn't.)
 */
const protectSection = EditorState.changeFilter.of((tr) => {
	if (mayReachSection(tr)) return true
	const hidden = hiddenSection(tr.startState)
	if (!hidden) return true
	// Moving a line swaps two lines: half a swap would duplicate one, so one that reaches the section doesn't happen.
	if (tr.isUserEvent('move.line')) {
		let reaches = false
		tr.changes.iterChangedRanges((_fromA, toA) => (reaches ||= toA > hidden[0]))
		if (reaches) return false
	}
	if (!byPerson(tr)) {
		let crosses = false
		tr.changes.iterChangedRanges((fromA, toA) => (crosses ||= fromA < hidden[0] && toA > hidden[0]))
		if (crosses) return true
	}
	return [hidden[0], tr.startState.doc.length]
})

/**
 * Keeps marks whole through edits that move or remove text in pieces (dragging, cutting, pasting, deleting a
 * selection): a piece holding only one of a mark's two tags would leave the other alone, and a lone tag isn't a
 * mark, so its text loses its style and the tag shows as text. A tag this edit left alone gets its partner again
 * where the edit cut the line (see `mendMarks`), as small insertions so cursors and selections stay put. Tags
 * that were already alone (one being written by hand, say) are left as they are, and so is typing.
 *
 * → NOTE: marks are kept whole, not kept to the same words. Dragging part of a styled phrase to a later spot on
 *   the same line (or across lines) can leave the style stretched over the text in between, as Obsidian's own
 *   `**` does; no tag is left alone, so nothing here sees it.
 */
export const keepMarksWhole = EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
	if (!tr.docChanged || tr.isUserEvent(ownEditEvent) || tr.isUserEvent(rulesEvent)) return tr
	// (Not `move.line`: it moves whole lines, which keep their marks.)
	const piecewise =
		tr.isUserEvent('move.drop') || tr.isUserEvent('input.paste') || tr.isUserEvent('input.drop') || tr.isUserEvent('delete.cut') || tr.isUserEvent('delete.selection')
	if (!piecewise) return tr
	const doc = tr.newDoc
	/** Lines the edit touched (by number), with where it cut each (line offsets). */
	const cutLines = new Map<number, number[]>()
	const inserted: [number, number][] = []
	tr.changes.iterChanges((_fromA, _toA, fromB, toB) => {
		if (toB > fromB) inserted.push([fromB, toB])
		for (let n = doc.lineAt(fromB).number; n <= doc.lineAt(toB).number; n++) if (!cutLines.has(n)) cutLines.set(n, [])
		for (const pos of [fromB, toB]) {
			const line = doc.lineAt(pos)
			cutLines.get(line.number)!.push(pos - line.from)
		}
	})
	// (Cheap first: most edits leave no tag alone on the lines they touch. Code, maths and comments are read on
	// the line alone, as they would be below; a comment running over from another line can't be seen here,
	// so a line with comment marks goes on too.)
	const mayNeedMending = (text: string) => /%%|<!--|-->/.test(text) || loneTagsOf(text, inlineSkips(text, { comment: null })).length > 0
	if (![...cutLines.keys()].some((n) => mayNeedMending(doc.line(n).text))) return tr

	const source = docLines(doc)
	const kinds = lineKinds(source)
	const back = tr.changes.invert(tr.startState.doc)
	/** Whether the tag at `pos` (in the new text) had a partner on its line before the edit. */
	const pairedBefore = (pos: number) => {
		const old = back.mapPos(pos, 1)
		const line = tr.startState.doc.lineAt(old)
		return !loneTagsOf(line.text, inlineSkips(line.text, { comment: null })).some((t) => t.from === old - line.from)
	}
	const changes: { from: number; to: number; insert: string }[] = []
	// (Comments can run over several lines: their state is read from the top.)
	const comment: { comment: '%%' | '<!--' | null } = { comment: null }
	const last = Math.max(...cutLines.keys())
	for (let n = 1; n <= last; n++) {
		const line = doc.line(n)
		// (Text lines only carry the comment state: a `%%` in a code block isn't a comment. The section is a
		// `<!--` comment, so its lines are skipped by it.)
		if (kinds[n] !== 'text') continue
		const skip = inlineSkips(line.text, comment)
		const cuts = cutLines.get(n)
		if (!cuts || !hasMarkTag(line.text)) continue
		const brokenNow = (tag: { from: number }) => {
			const pos = line.from + tag.from
			return inserted.some(([a, b]) => pos >= a && pos < b) || pairedBefore(pos)
		}
		for (const e of mendMarks(line.text, [...new Set(cuts)].sort((a, b) => a - b), skip, brokenNow)) {
			changes.push({ from: line.from + e.from, to: line.from + e.to, insert: e.insert })
		}
	}
	return changes.length ? [tr, { changes, sequential: true }] : tr
})

/**
 * Text dropped below the note's text (over the hidden section, or past it) lands where the note's text ends,
 * not after the section, where it would show the section in the middle of the note.
 */
const dropAboveSection = EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
	if (!tr.docChanged || !(tr.isUserEvent('input.drop') || tr.isUserEvent('move.drop'))) return tr
	const hidden = hiddenSection(tr.startState)
	if (!hidden) return tr
	const changes: { from: number; to: number; insert: string }[] = []
	let moved = false
	tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
		const dropped = fromA === toA && fromA > hidden[0]
		if (dropped) moved = true
		const at = dropped ? hidden[0] : fromA
		changes.push({ from: at, to: dropped ? at : toA, insert: inserted.toString() })
	})
	if (!moved) return tr
	const set = ChangeSet.of(changes, tr.startState.doc.length)
	const insertedAt = changes.find((c) => c.insert && c.from === hidden[0])!
	return {
		changes: set,
		selection: EditorSelection.range(set.mapPos(insertedAt.from, -1), set.mapPos(insertedAt.from, 1)),
		effects: tr.effects,
		userEvent: tr.annotation(Transaction.userEvent),
		scrollIntoView: true
	}
})

/**
 * In a note with nothing before its sections, text typed at the start would join the first section's first
 * line and end it: a line break goes after it.
 */
const keepSectionOnItsLine = EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
	if (!tr.docChanged || !tr.isUserEvent('input')) return tr
	if (noteTail(tr.startState)?.from !== 0) return tr
	let atStart = false
	tr.changes.iterChanges((fromA, _toA, _fromB, _toB, inserted) => (atStart ||= fromA === 0 && inserted.length > 0 && !inserted.toString().endsWith('\n')))
	if (!atStart) return tr
	const at = tr.changes.mapPos(0, 1)
	return [tr, { changes: { from: at, insert: '\n\n' }, selection: tr.selection ?? tr.startState.selection.map(tr.changes), sequential: true }]
})

/*
	──────────────────────────────
	   Which editors write marks
	──────────────────────────────
*/

/** For tests and special editors: 'marks' or 'legacy' instead of finding out from the editor's place. */
export const markNotation = Facet.define<'marks' | 'legacy', 'marks' | 'legacy' | null>({
	combine: (values) => values[values.length - 1] ?? null
})

/** What Obsidian says an editor is (`editorInfoField`), as far as it's read here. */
export interface EditorInfo {
	file?: { extension?: string } | null
	editor?: { cm?: unknown }
}

/**
 * Where drawings put Obsidian's editor for their texts, whose text isn't a note (though their file is one).
 * `.oxidian-drawing-editor` is every drawing editor's own root (`Drawing.svelte`), whatever its host: a PDF
 * embed edited in place has none of the hosts' classes, and its text boxes' file is the companion note.
 */
const drawingSelector = '.oxidian-drawing-editor, .oxidian-drawing-view, .oxidian-drawing-inline, .oxidian-drawing-embed, .oxidian-drawing-md'

/**
 * The editor whose note holds the section for `view`'s marks: `view` itself for a note, the note around it
 * for a table cell, null where marks can't be written (drawings' text, canvas cards).
 */
export function hostOf(view: EditorView): EditorView | null {
	const forced = view.state.facet(markNotation)
	if (forced) return forced === 'marks' ? view : null
	const info = view.state.field(editorInfoField, false) as EditorInfo | null | undefined
	const where = placeOf(view.dom as HTMLElement | undefined, info, view)
	if (where === 'note') return view
	if (where !== 'cell') return null
	const outerEl = (view.dom as HTMLElement).closest('.table-cell-wrapper')?.parentElement?.closest('.cm-editor')
	const outer = outerEl ? EditorView.findFromDOM(outerEl as HTMLElement) : null
	return outer && outer !== view ? hostOf(outer) : null
}

/**
 * The editor of the drawing text box around `dom`, which keeps its table cells' rules at the end of its own
 * text (see `StyleWriter`'s `ownSection`); null outside a drawing. It's the outermost editor inside the
 * drawing: those inside it are its table cells'. (A drawing shown in a note sits inside the note's editor.)
 */
export function ownRulesEditor(dom: Element): EditorView | null {
	const drawing = dom.closest(drawingSelector)
	if (!drawing) return null
	let outer: Element | null = null
	for (let el = dom.closest('.cm-editor'); el && drawing.contains(el); el = el.parentElement?.closest('.cm-editor') ?? null) outer = el
	return outer ? EditorView.findFromDOM(outer as HTMLElement) : null
}

/**
 * What an editor is, from where it sits on the page and what Obsidian says it edits: a whole note's text, a
 * table cell in a note, or something else (a drawing's text, a canvas card, a plugin's own editor).
 */
export function placeOf(dom: Element | undefined, info: EditorInfo | null | undefined, editor: unknown): 'note' | 'cell' | 'other' {
	if (!dom?.closest) return 'other'
	if (dom.closest('.table-cell-wrapper')) return 'cell'
	if (dom.closest(drawingSelector)) return 'other'
	if (!info || typeof info !== 'object') return 'other'
	return info.file?.extension === 'md' && info.editor?.cm === editor ? 'note' : 'other'
}

/**
 * Writes styles for one formatting command: marks with rules where the editor's note can hold them, else
 * the older syntax (`~={red}`, and Obsidian's `==🔴` for highlights).
 */
export class StyleWriter {
	readonly host: EditorView | null
	readonly allocator: MarkAllocator | null

	constructor(
		readonly view: EditorView,
		/** False: always the older syntax (Oxidian's text styles turned off). */
		marksAllowed = true,
		/**
		 * True: the editor's text keeps its own rules, whatever editor it is (a drawing's text box: its section
		 * is at the end of the box's own Markdown, which drawings otherwise write in the older syntax).
		 */
		ownSection = false
	) {
		this.host = marksAllowed ? (ownSection ? view : hostOf(view)) : null
		if (!this.host) {
			this.allocator = null
			return
		}
		const known = new Map(knownStyles(this.host.state))
		const used = usedMarkIds(this.host.state.doc.toString())
		if (this.host !== view) {
			for (const [id, style] of knownStyles(view.state)) if (!known.has(id)) known.set(id, style)
			for (const id of usedMarkIds(view.state.doc.toString())) used.add(id)
		}
		this.allocator = new MarkAllocator(known, used)
	}

	get marks(): boolean {
		return !!this.allocator
	}

	/** The opening and closing markers for `style`. */
	markersFor(style: TextStyle): [string, string] {
		if (this.allocator) return this.allocator.markersFor(style)
		if (style.highlight) {
			const emoji = style.highlight === true ? '' : (Object.entries(highlightEmoji).find(([, c]) => c === style.highlight)?.[0] ?? '')
			return [`==${emoji}`, '==']
		}
		return [openMarker(specOf(style)), closeMarker]
	}

	/** The style a mark number (or a mark handed out by this writer) stands for. */
	styleOf(id: number): TextStyle | undefined {
		return this.allocator?.created.get(id) ?? knownStyles((this.host ?? this.view).state).get(id) ?? knownStyles(this.view.state).get(id)
	}

	/** Effects for the edit's own transaction (the styles of marks it hands out). */
	effects(): StateEffect<unknown>[] {
		if (!this.allocator?.created.size || this.host !== this.view) return []
		return [defineRules.of(new Map(this.allocator.created))]
	}

	/** After the edit: a table cell's new marks get their rules in the note around it. */
	finish() {
		const created = this.allocator?.created
		if (!created?.size || !this.host || this.host === this.view) return
		const host = this.host
		const { doc } = host.state
		const section = host.state.field(sectionField, false) ?? findSection(docLines(doc))
		const rules = rulesText(section)
		for (const [id, style] of created) if (!rules.has(id)) rules.set(id, styleText(style))
		const edit = sectionEdit(section, doc.length, doc.sliceString(Math.max(0, doc.length - 2)), rules)
		// (As in syncSection: a new section written below an unclosed block wouldn't be found, so it isn't written.)
		const lost = edit && !section && !findSection(stringLines(doc.sliceString(0, edit.from) + edit.insert + doc.sliceString(edit.to)))
		if (lost) tellUnclosedBlock()
		else if (edit) host.dispatch({ changes: edit, userEvent: rulesEvent })
		this.view.dispatch({ effects: setBorrowed.of(new Map(knownStyles(host.state))) })
	}
}

/** Keeps a table cell's editor showing its note's rules (or its drawing text box's own). */
const borrowFromHost = ViewPlugin.define((view) => {
	let last: ReadonlyMap<number, TextStyle> | null = null
	let alive = true
	const sync = () => {
		const host = hostOf(view) ?? ownRulesEditor(view.dom)
		if (!host || host === view) return
		const rules = knownStyles(host.state)
		if (rules === last) return
		last = rules
		queueMicrotask(() => alive && view.dispatch({ effects: setBorrowed.of(rules) }))
	}
	sync()
	return {
		update: (u) => (u.docChanged || u.focusChanged ? sync() : undefined),
		destroy: () => (alive = false)
	}
})

/*
	──────────────────────────────
	   Copy and paste between notes
	──────────────────────────────
	Within Obsidian, copied text remembers its marks' styles, so pasting it into another note gives the
	marks that note's numbers for those styles (adding rules where needed).
*/

/** What was last copied in a note, and what pasting it needs to know. */
let lastCopy: {
	/** The copied text, with `\n` line breaks. */
	text: string
	/** The styles of the marks in the text, by their number in the note copied from. */
	styles: Map<number, TextStyle>
	/**
	 * The note's own section, when the copy took it in: where it is in the copied text (with its separating
	 * blank line), so pasting can leave it out, and its rules, so leaving it out never loses one (after a cut,
	 * the pasted copy may be the only one left).
	 */
	section: { from: number; to: number; rules: Map<number, TextStyle> } | null
} | null = null
/** That one, while it is of a cut that hasn't been pasted: the looks of its words are nowhere else any more. */
let unpasted: object | null = null
holdsCut('the looks of words that were cut', () => (unpasted === lastCopy ? unpasted : null))

/**
 * Remembers copied (or cut, or dragged) text and the styles of the marks in it, for pasting into another
 * note. The text itself is never changed here: a cut deletes what was selected and the clipboard must hold
 * all of it. Whether the selection took in the note's own section is noted, so pasting can leave it out.
 */
export function rememberCopied(text: string, state: EditorState): string {
	// (Closing tags too: a copy of a mark's end holds only its closing tag, which a paste opens again.)
	const ids = new Set([...text.matchAll(/<\/?o-(\d{1,6})>/g)].map((m) => Number(m[1])))
	if (!ids.size) {
		lastCopy = null
		return text
	}
	const known = knownStyles(state)
	const styles = new Map<number, TextStyle>()
	for (const id of ids) {
		const style = known.get(id)
		if (style) styles.set(id, style)
	}
	lastCopy = { text: text.replace(/\r\n/g, '\n'), styles, section: copiedSection(state) }
	return text
}

/** What a copy, a cut or a drag of `text` puts on the clipboard. Comments first: see `copyHandlers`. */
function leaves(text: string, state: EditorState): string {
	const isCut = leavingAs() === 'cut'
	const left = rememberCopied(clipboardText(text, state.doc.toString()), state)
	unpasted = isCut ? lastCopy : null
	return left
}

/**
 * Copy, cut and drag all pass the text through here (whole lines too, when nothing is selected). Comment
 * anchors first (`note-clipboard.ts`): a copy's clipboard holds no anchors, so the marks remembered are those
 * of the text as pasted. Which of the three it is comes from the editor's own events, which run first.
 */
const copyHandlers: Extension = [
	EditorView.domEventHandlers({
		copy: () => void clipboardStarting('copy'),
		cut: () => void clipboardStarting('cut'),
		dragstart: () => void clipboardStarting('drag')
	}),
	EditorView.clipboardOutputFilter
		? EditorView.clipboardOutputFilter.of(leaves)
		: // (An older CodeMirror without the filter: copy and cut only, with the text as selected.)
			EditorView.domEventHandlers({
				copy: (_event, view) => void leaves(selectedText(view.state), view.state),
				cut: (_event, view) => void leaves(selectedText(view.state), view.state)
			})
]

/** Tells the person a cut's comments stayed behind, and why (after the paste: never inside a transaction filter). */
function tellPasteRefused(state: EditorState, reason: string): void {
	const gate = state.facet(commentsWriteGate)
	if (gate) queueMicrotask(() => gate.tell(`Pasted without its comments, which stay detached in the note they were cut from. ${reason}`))
}

/**
 * A paste or a drop from elsewhere into a note: the first paste of a cut keeps its comment anchors and brings
 * their threads' lines into this note's section, in the same transaction (one undo step); any other loses its
 * anchors (see `pastePlan`). A note that refuses comment lines (`writeRefusal`: read-only, an unclosed code block
 * at its end, the build gate) takes a cut's text without its anchors, and the person is told why. After `renumberPaste`, which compares the text with what was copied.
 */
const commentsPaste = EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
	if (!tr.docChanged || !(tr.isUserEvent('input.paste') || tr.isUserEvent('input.drop'))) return tr
	if (!tr.startState.field(isNoteHost, false)) return tr
	const changes: { from: number; to: number; insert: string }[] = []
	tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => changes.push({ from: fromA, to: toA, insert: inserted.toString() }))
	if (!changes.some((c) => c.insert.includes('oc-'))) return tr

	const noteText = tr.startState.doc.toString()
	const refusal = () => writeRefusal(tr.startState)
	let section: { from: number; to: number; insert: string } | null = null
	let changed = false
	let refused: string | null = null
	for (const change of changes) {
		const plan = pastePlan(change.insert, noteText, refusal)
		if (plan.text !== change.insert) changed = true
		change.insert = plan.text
		section ??= plan.section
		refused ??= plan.refused
	}
	if (refused) tellPasteRefused(tr.startState, refused)
	if (!changed && !section) return tr
	const set = ChangeSet.of(section ? [...changes, section] : changes, tr.startState.doc.length)
	const last = changes[changes.length - 1]
	return {
		changes: set,
		selection: EditorSelection.cursor(set.mapPos(last.from, -1) + last.insert.length),
		effects: tr.effects,
		userEvent: tr.annotation(Transaction.userEvent),
		scrollIntoView: true
	}
})

/**
 * Where the note's section is in the text a copy of the selection holds (the selected ranges joined by line
 * breaks, as CodeMirror copies them), if a range took it in whole.
 */
function copiedSection(state: EditorState): { from: number; to: number; rules: Map<number, TextStyle> } | null {
	const section = state.field(sectionField, false)
	if (!section) return null
	let offset = 0
	for (const r of state.selection.ranges) {
		if (r.empty) continue
		if (r.from <= section.from && r.to >= section.to) {
			const from = Math.max(section.hideFrom, r.from)
			const rules = new Map([...section.rules].map(([id, rule]) => [id, rule.style]))
			return { from: offset + from - r.from, to: offset + section.to - r.from, rules }
		}
		offset += r.to - r.from + state.lineBreak.length
	}
	return null
}

const selectedText = (state: EditorState) =>
	state.selection.ranges
		.filter((r) => !r.empty)
		.map((r) => state.sliceDoc(r.from, r.to))
		.join(state.lineBreak)

/** Pasted text that was copied from a note gets this note's mark numbers for its styles. */
const renumberPaste = EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
	if (!lastCopy || !tr.docChanged || !(tr.isUserEvent('input.paste') || tr.isUserEvent('input.drop'))) return tr
	if (tr.startState.facet(markNotation) === 'legacy' || !tr.startState.field(isNoteHost, false)) return tr
	const changes: { from: number; to: number; text: string }[] = []
	tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => changes.push({ from: fromA, to: toA, text: inserted.toString() }))
	const pasted = changes.length === 1 ? changes[0].text.replace(/\r\n/g, '\n') : null
	// (A whole line copied with nothing selected is pasted with a line break after it.)
	if (pasted === null || (pasted !== lastCopy.text && pasted !== `${lastCopy.text}\n`)) return tr
	unpasted = null
	const known = knownStyles(tr.startState)
	const allocator = new MarkAllocator(known, usedMarkIds(tr.startState.doc.toString()))
	const map = new Map<number, number>()
	for (const [id, style] of lastCopy.styles) {
		const target = allocator.idFor(style)
		if (target !== id) map.set(id, target)
	}
	const copied = lastCopy.section
	if (!map.size && !allocator.created.size && !copied) return tr
	const { from, to } = changes[0]
	// The copied note's own section stays behind: this note keeps its own, at its end.
	const text = copied ? pasted.slice(0, copied.from) + pasted.slice(copied.to) : pasted
	const insert = renumberMarks(text, map)
	// Its rules aren't dropped with it: marks in this note that have no rule of their own get the copied
	// section's (after cutting through a section and pasting back, its marks' rules are only in the paste).
	const rules = new Map(allocator.created)
	if (copied) {
		for (const id of usedMarkIds(tr.startState.doc.toString())) {
			const style = copied.rules.get(id)
			if (style && !known.has(id) && !rules.has(id)) rules.set(id, style)
		}
	}
	return {
		changes: { from, to, insert },
		selection: EditorSelection.cursor(from + insert.length),
		effects: [...tr.effects, defineRules.of(rules)],
		userEvent: tr.annotation(Transaction.userEvent),
		scrollIntoView: true
	}
})

/** Whether this editor's text is a whole note (can hold a section). Set by `notePlugin`. */
const setNoteHost = StateEffect.define<boolean>()
const isNoteHost = StateField.define<boolean>({
	create: (state) => state.facet(markNotation) === 'marks',
	update: (v, tr) => tr.effects.reduce((value, e) => (e.is(setNoteHost) ? e.value : value), v)
})

/** Tells the state whether it's a note's, and whether to hide its section (with the setting). */
function notePlugin(hide: () => boolean) {
	return ViewPlugin.define((view) => {
		let alive = true
		const sync = () => {
			const host = hostOf(view) === view
			const hiding = hide()
			if (view.state.field(isNoteHost) === host && view.state.field(hidingOn) === hiding) return
			queueMicrotask(() => {
				if (alive && (view.state.field(isNoteHost) !== host || view.state.field(hidingOn) !== hiding)) {
					view.dispatch({ effects: [setNoteHost.of(host), setHiding.of(hiding)] })
				}
			})
		}
		sync()
		return { update: () => sync(), destroy: () => (alive = false) }
	})
}

/*
	──────────────────────────────
	   Obsidian's parser
	──────────────────────────────
*/

/** Called when an editor's language was wrapped just now, after the editor had already parsed its note. */
let onFirstWrap: (view: EditorView) => void = () => {}
export function whenParserWrapped(callback: (view: EditorView) => void) {
	onFirstWrap = callback
}

/** Makes the editor's Markdown parser read mark tags as marks, not HTML (see `mark-tokens.ts`). */
let reportedUnknownParser = false

const wrapParser = ViewPlugin.define((view) => {
	const lang = view.state.facet(language) as { streamParser?: TokenParser } | null
	const parser = lang?.streamParser
	const result = parser ? wrapOnce(parser) : null
	if (!result && !reportedUnknownParser) {
		// Said once, loudly: without the wrapper, Markdown inside marks isn't read in the editor. (Checked once
		// Obsidian has finished making the editor: which note it belongs to isn't known while it's being made.)
		setTimeout(() => {
			if (reportedUnknownParser || hostOf(view) !== view) return
			reportedUnknownParser = true
			console.error('[Oxidian] Formatting: Obsidian’s Markdown parser wasn’t recognised, so Markdown inside marks (<o-1>**bold**</o-1>, ![[images]]) isn’t read in the editor.', { language: lang })
		})
	}
	if (result === 'wrapped') {
		// Notes already open were parsed before the wrapper existed: they're opened again (those with marks).
		setTimeout(() => onFirstWrap(view), 0)
	}
	return {}
})

/** Everything the section needs in an editor; `hide`: whether Oxidian's text styles are on in Live Preview. */
export function formatSectionExtension(hide: () => boolean): Extension {
	return [
		sectionField,
		tailField,
		pendingRules,
		borrowedRules,
		hidingOn,
		isNoteHost,
		hideSection,
		syncSection,
		keepOutOfSection,
		protectSection,
		keepSectionOnItsLine,
		// (After it, so it runs before it: a drop moved to a note's start still gets its own line.)
		dropAboveSection,
		// (Before it, so it runs after it: anchors are dealt with once marks have this note's numbers.)
		commentsPaste,
		renumberPaste,
		copyHandlers,
		borrowFromHost,
		notePlugin(hide),
		wrapParser
	]
}
