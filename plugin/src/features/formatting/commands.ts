import { ChangeSet, EditorSelection, type ChangeSpec, type EditorState, type SelectionRange, type StateEffect, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { findStyledSpans, restyle, type StyledSpan, type TextStyle, type Underline } from './extended'
import { hostOf, StyleWriter } from './format-section'
import { ownEdit, pendingFormat, setPending, setTypingAt, typingAt, type MarkerPair, type PendingFormat } from './live-preview'
import { hasMarkTag } from './mark-tags'
import { findHighlightSpans, findMarkSpans, highlightEmoji, markerPairs, nestMarks, onlyHas, styleText } from './marks'
import { sectionField, styleOfMarker } from './section-state'
import { formattingOf, nativeMarkers, skippedStretches, toLine, type NativeKind } from './spans'
import { clearSpans, formatSpan, isFormatted, mapPos, toggleSpan, type Edit, type Span } from './toggle'

/** What a shortcut formats: one of Obsidian's kinds, or an underline. */
export type FormatKind = NativeKind | Underline

/** Whether Oxidian writes marks (else the older syntax); set from the settings by `index.ts`. */
let marksAllowed = () => true
export function allowMarks(allowed: () => boolean) {
	marksAllowed = allowed
}

/** Whether Oxidian's text styles are on, so marks may be written at all (other features writing tables ask this). */
export const marksOn = () => marksAllowed()

/** Whether formatting in this editor is written as marks (a note, with Oxidian's text styles on). */
export const writesMarks = (view: EditorView) => marksAllowed() && !!hostOf(view)

/** A writer for one command (marks in a note, the older syntax elsewhere). */
export const writerFor = (view: EditorView) => new StyleWriter(view, marksAllowed())

/**
 * The markers `kind` is written with. Highlights and underlines are marks where the note can hold them
 * (`<o-1>` with `highlight` or `underline`); bold, italic, strikethrough and code stay Markdown.
 */
function markersOf(kind: FormatKind, writer: StyleWriter): [string, string] {
	if (kind === 'highlight' && writer.marks) return writer.markersFor({ highlight: true })
	if (kind in nativeMarkers) return [nativeMarkers[kind as NativeKind], nativeMarkers[kind as NativeKind]]
	return writer.markersFor({ underline: kind as Underline })
}

/**
 * The stretches of `kind` on the line from `from` to `to` (document positions). For a highlight: Markdown's
 * `==` and marks that only highlight; for an underline: stretches that only underline that way.
 */
function spansOf(view: EditorView, kind: FormatKind, from: number, to: number, writer: StyleWriter): Span[] {
	const formatting = formattingOf(view.state, from, to)
	if (kind === 'highlight' && writer.marks) {
		return [...formatting.native.highlight, ...formatting.styled.filter((s) => onlyHas(s.style, 'highlight') && s.style.highlight === true)]
	}
	if (kind in nativeMarkers) return formatting.native[kind as NativeKind]
	return formatting.styled.filter((s) => onlyHas(s.style, 'underline') && s.style.underline === kind)
}

/** Where a line's text starts after list, quote, task and heading marks. */
export const contentStart = (text: string) =>
	/^\s*(?:>\s*)*(?:\[![^\]]+\][+-]?(?:\s+|$))?(?:(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?)?(?:#{1,6}\s+)?/.exec(text)![0].length

interface LineEdit {
	edits: Edit[]
	lineFrom: number
}

/** Whether a position is in the note's section, which commands never format (even when a selection reaches it). */
const inSection = (view: EditorView) => {
	const section = view.state.field(sectionField, false)
	return (pos: number) => !!section && pos >= section.from && pos <= section.to
}

/** Emphasis a mark must nest with (see `nestMarks`). */
const nestKinds: NativeKind[] = ['bold', 'italic', 'strikethrough', 'highlight']

/**
 * After a command's changes: each changed line that has marks, with its marks split wherever they'd cross
 * another mark or Markdown emphasis (see `nestMarks`), as one change per line and the selection kept on the
 * same text; null when no line needs it. Done once per line, after every selection's edits, so two
 * selections on one line can't make overlapping changes. `changed`: the Markdown kind the command itself
 * changed, whose stretches are read from the new text rather than carried over.
 */
export function nestTouched(state: EditorState, changes: ChangeSet, selection: EditorSelection, changed?: NativeKind): TransactionSpec | null {
	if (changes.empty) return null
	const doc = changes.apply(state.doc)
	const lines = new Map<number, { from: number; to: number; text: string }>()
	const carried: { kind: NativeKind; span: Span }[] = []
	/** Where marks are text (code, comments, maths), carried through the edit: never changed by nesting. */
	const skipped: { from: number; to: number }[] = []
	changes.iterChangedRanges((fromA, toA, fromB, toB) => {
		for (let pos = fromB; ; ) {
			const line = doc.lineAt(pos)
			lines.set(line.from, { from: line.from, to: line.to, text: line.text })
			if (line.to >= toB) break
			pos = line.to + 1
		}
		const before = formattingOf(state, state.doc.lineAt(fromA).from, state.doc.lineAt(toA).to)
		for (const s of skippedStretches(state, state.doc.lineAt(fromA).from, state.doc.lineAt(toA).to)) {
			const from = changes.mapPos(s.from, 1)
			const to = changes.mapPos(s.to, -1)
			if (from < to) skipped.push({ from, to })
		}
		for (const kind of [...nestKinds, 'code'] as NativeKind[]) {
			if (kind === changed) continue
			for (const s of before.native[kind]) {
				const mapped = {
					from: changes.mapPos(s.from, 1),
					openTo: changes.mapPos(s.openTo, -1),
					closeFrom: changes.mapPos(s.closeFrom, 1),
					to: changes.mapPos(s.to, -1)
				}
				// Only a stretch whose markers came through the edit untouched is still one.
				// → NOTE: defensive: the commands that remove markers are those of `changed`, skipped above, so no
				// known edit reaches this with broken markers.
				const intact =
					doc.sliceString(mapped.from, mapped.openTo) === state.doc.sliceString(s.from, s.openTo) &&
					doc.sliceString(mapped.closeFrom, mapped.to) === state.doc.sliceString(s.closeFrom, s.to)
				if (intact) carried.push({ kind, span: mapped })
			}
		}
	})
	const edits: { from: number; to: number; text: string; map: (pos: number, assoc: 1 | -1) => number }[] = []
	for (const line of [...lines.values()].sort((a, b) => a.from - b.from)) {
		if (!hasMarkTag(line.text)) continue
		const onLine = carried.filter((c) => c.span.from >= line.from && c.span.to <= line.to).map((c) => ({ kind: c.kind, span: toLine(c.span, line.from) }))
		const code = [
			...onLine.filter((c) => c.kind === 'code').map((c) => c.span),
			...skipped.filter((s) => s.from >= line.from && s.to <= line.to).map((s) => ({ from: s.from - line.from, to: s.to - line.from }))
		]
		const skip = (i: number) => code.some((c) => c.from <= i && i < c.to)
		const others = onLine.filter((c) => c.kind !== 'code').map((c) => c.span)
		if (changed && changed !== 'code') others.push(...markerPairs(line.text, nativeMarkers[changed], skip))
		const nest = nestMarks(line.text, others, skip)
		if (nest.text !== line.text) edits.push({ from: line.from, to: line.to, text: nest.text, map: nest.map })
	}
	if (!edits.length) return null
	const map = (pos: number, assoc: 1 | -1) => {
		let shift = 0
		for (const e of edits) {
			if (pos < e.from) break
			if (pos <= e.to) return e.from + shift + e.map(pos - e.from, assoc)
			shift += e.text.length - (e.to - e.from)
		}
		return pos + shift
	}
	const ranges = selection.ranges.map((r) => {
		if (r.empty) return EditorSelection.cursor(map(r.head, 1))
		const from = map(r.from, 1)
		const to = Math.max(from, map(r.to, -1))
		return r.anchor <= r.head ? EditorSelection.range(from, to) : EditorSelection.range(to, from)
	})
	return {
		changes: edits.map((e) => ({ from: e.from, to: e.to, insert: e.text })),
		selection: EditorSelection.create(ranges, selection.mainIndex),
		sequential: true
	}
}

/** Edits made in turn (`steps`, each in the text the one before left), as one list in `text`'s offsets. */
function composedEdits(text: string, steps: readonly Edit[][]): Edit[] {
	let set = ChangeSet.empty(text.length)
	for (const step of steps) set = set.compose(ChangeSet.of(step, set.newLength))
	const edits: Edit[] = []
	set.iterChanges((from, to, _fromB, _toB, inserted) => edits.push({ from, to, insert: inserted.toString() }))
	return edits
}

/** Dispatches a command's result as one transaction, with its marks nested (see `nestTouched`). */
function dispatchFormatted(
	view: EditorView,
	result: { changes: ChangeSet; selection: EditorSelection; effects: readonly StateEffect<unknown>[] },
	effects: StateEffect<unknown>[],
	changed?: NativeKind
) {
	const nest = nestTouched(view.state, result.changes, result.selection, changed)
	const first: TransactionSpec = {
		changes: result.changes,
		selection: result.selection,
		effects: [...result.effects, ...effects],
		annotations: ownEdit,
		scrollIntoView: true
	}
	view.dispatch(...(nest ? [first, nest] : [first]))
}

/**
 * Toggles `kind` for every selection, like a word processor (see `toggleSpan`). A selection over several
 * lines formats each line's part; if every part is already formatted, it's removed from all of them.
 */
export function toggleFormat(view: EditorView, kind: FormatKind) {
	const writer = writerFor(view)
	const [open, close] = markersOf(kind, writer)
	splitAcrossLines(view, kind)
	const { state } = view
	const single = state.selection.ranges.length === 1
	const pending = state.field(pendingFormat, false)
	// Pressed again before typing: turns it back off.
	if (single && pending?.pairs.some((p) => p.open === open && p.close === close)) {
		const pairs = pending.pairs.filter((p) => p.open !== open || p.close !== close)
		view.dispatch({ effects: setPending.of(pairs.length ? { ...pending, pairs } : null) })
		return
	}
	let pendingAt: number | null = null
	let stillTyping: number | null = null
	const native = kind in nativeMarkers ? (kind as NativeKind) : undefined
	const skipped = inSection(view)
	const result = state.changeByRange((range) => {
		const first = state.doc.lineAt(range.from)
		const last = state.doc.lineAt(range.to)
		if (skipped(first.from)) return { range }
		if (first.number === last.number) {
			const spans = spansOf(view, kind, first.from, first.to, writer).map((s) => toLine(s, first.from))
			const typing = range.empty && state.field(typingAt, false) === range.head
			const r = toggleSpan(first.text, spans, range.anchor - first.from, range.head - first.from, open, close, typing)
			if (r.cursor !== undefined) {
				// An empty pair to type into: with one cursor, the formatting waits for the typing instead.
				if (single && r.edits.length === 1 && r.edits[0].insert === open + close) {
					pendingAt = range.head
					return { range: EditorSelection.cursor(range.head) }
				}
				if (typing && single && !r.edits.length) stillTyping = first.from + r.cursor
				return { changes: toChanges([{ edits: r.edits, lineFrom: first.from }]), range: EditorSelection.cursor(first.from + r.cursor) }
			}
			return { changes: toChanges([{ edits: r.edits, lineFrom: first.from }]), range: mapRange(range, [{ edits: r.edits, lineFrom: first.from }]) }
		}
		const parts: { text: string; spans: Span[]; a: number; b: number; lineFrom: number }[] = []
		for (let n = first.number; n <= last.number; n++) {
			const line = state.doc.line(n)
			if (skipped(line.from)) continue
			const a = Math.max(range.from, line.from + contentStart(line.text)) - line.from
			const b = Math.min(range.to, line.to) - line.from
			if (a >= b) continue
			parts.push({ text: line.text, spans: spansOf(view, kind, line.from, line.to, writer).map((s) => toLine(s, line.from)), a, b, lineFrom: line.from })
		}
		const remove = parts.every((p) => isFormatted(p.text, p.spans, p.a, p.b))
		const lineEdits = parts.map((p) => ({
			edits: (remove ? clearSpans(p.text, p.spans, p.a, p.b) : formatSpan(p.text, p.spans, p.a, p.b, open, close)).edits,
			lineFrom: p.lineFrom
		}))
		return { changes: toChanges(lineEdits), range: mapRange(range, lineEdits) }
	})
	const effects: StateEffect<unknown>[] =
		pendingAt === null ? [] : [setPending.of(withPair(pending, pendingAt, { open, close }, () => false))]
	if (stillTyping !== null) effects.push(setTypingAt.of(stillTyping))
	effects.push(...writer.effects())
	dispatchFormatted(view, result, effects, native)
	writer.finish()
	view.focus()
}

/**
 * Bold or italic running over several lines of a paragraph is first closed at each line's end and
 * opened again on the next line (it looks the same), because the toggles change one line at a time.
 */
function splitAcrossLines(view: EditorView, kind: FormatKind) {
	if (!(kind in nativeMarkers)) return
	const { state } = view
	const { doc } = state
	const changes = new Map<string, { from: number; insert: string }>()
	for (const range of state.selection.ranges) {
		const first = doc.lineAt(range.from)
		const last = doc.lineAt(range.to)
		for (const s of formattingOf(state, first.from, last.to).native[kind as NativeKind]) {
			const a = doc.lineAt(s.from).number
			const b = doc.lineAt(s.to).number
			if (a === b) continue
			const open = doc.sliceString(s.from, s.openTo)
			const close = doc.sliceString(s.closeFrom, s.to)
			for (let n = a; n < b; n++) {
				const line = doc.line(n)
				const next = doc.line(n + 1)
				const end = line.from + line.text.trimEnd().length
				const start = next.from + contentStart(next.text)
				if (end <= s.openTo || start >= s.closeFrom) continue
				changes.set(`c${end}`, { from: end, insert: close })
				changes.set(`o${start}`, { from: start, insert: open })
			}
		}
	}
	if (changes.size) view.dispatch({ changes: [...changes.values()], annotations: ownEdit })
}

/** What `applyStyle` sets: the text colour, or the highlight (and its colour). */
export type StyleAttribute = 'color' | 'highlight'

/** Colours every selection (null: removes the colour). */
export function applyColor(view: EditorView, color: string | null) {
	applyStyle(view, 'color', color)
}

/**
 * Highlights every selection: `true` in the theme's highlight colour, or in a colour (null: removes the
 * highlight). Where the note can hold marks it's a mark (`highlight yellow`), else Obsidian's `==🟡`.
 */
export function applyHighlight(view: EditorView, value: true | string | null) {
	applyStyle(view, 'highlight', value)
}

/** The value `attr` has in a style. */
const valueOf = (style: TextStyle | null | undefined, attr: StyleAttribute) => (style ? style[attr] : undefined)

/**
 * Sets one attribute (colour or highlight) on every selection, replacing what it was; null removes it.
 * With a single cursor inside text that has it, that stretch is changed; at a cursor elsewhere, what's
 * typed next gets it.
 */
function applyStyle(view: EditorView, attr: StyleAttribute, value: true | string | null) {
	const writer = writerFor(view)
	const { state } = view
	const { main } = state.selection
	const style: TextStyle | null = value === null ? null : attr === 'color' ? { color: value as string } : { highlight: value }
	const isAttr = (p: MarkerPair) => valueOf(styleOfMarker(state, p.open), attr) !== undefined
	if (state.selection.ranges.length === 1 && main.empty) {
		// Inside text that has it (not at its edges, where it's for what's typed next): the innermost stretch
		// around the cursor is rewritten with the new value (removing it keeps the rest of its look).
		const span = innermostWith(view, attr, main.head)
		if (span) {
			const old = styleOfSpan(view, span)
			const next: TextStyle = { ...old, [attr]: value ?? undefined }
			const markers = styleText(next) ? writer.markersFor(next) : null
			const changes = markers
				? [
						{ from: span.from, to: span.openTo, insert: markers[0] },
						{ from: span.closeFrom, to: span.to, insert: markers[1] }
					]
				: [
						{ from: span.from, to: span.openTo, insert: '' },
						{ from: span.closeFrom, to: span.to, insert: '' }
					]
			const set = ChangeSet.of(changes, state.doc.length)
			view.dispatch({
				changes: set,
				selection: EditorSelection.cursor(set.mapPos(main.head, 1)),
				effects: writer.effects(),
				annotations: ownEdit,
				scrollIntoView: true
			})
			writer.finish()
			view.focus()
			return
		}
		const pending = state.field(pendingFormat, false)
		if (style) {
			// What's typed next gets it (replacing a value chosen before).
			const [open, close] = writer.markersFor(style)
			view.dispatch({ effects: [setPending.of(withPair(pending, main.head, { open, close }, isAttr)), ...writer.effects()] })
			writer.finish()
			view.focus()
			return
		}
		if (pending?.pairs.some(isAttr)) {
			const pairs = pending.pairs.filter((p) => !isAttr(p))
			view.dispatch({ effects: setPending.of(pairs.length ? { ...pending, pairs } : null) })
			view.focus()
			return
		}
	}
	const markers = style ? writer.markersFor(style) : null
	const skipped = inSection(view)
	const result = state.changeByRange((range) => {
		const first = state.doc.lineAt(range.from)
		const last = state.doc.lineAt(range.to)
		const lineEdits: LineEdit[] = []
		let cursor: number | undefined
		for (let n = first.number; n <= last.number; n++) {
			const line = state.doc.line(n)
			if (skipped(line.from)) continue
			const single = first.number === last.number
			const a = single ? range.from - line.from : Math.max(range.from - line.from, contentStart(line.text))
			const b = Math.min(range.to, line.to) - line.from
			if (!single && a >= b) continue
			const skip = codeSkip(view, line.from, line.to)
			const changed = restyle(line.text, a, b, markers, (text) => onlyThis(text, attr, writer, skip))
			if (changed.text === line.text) continue
			// Its own small edits, not one replacement, so the Markdown markers between them stay traceable.
			lineEdits.push({ edits: composedEdits(line.text, changed.steps), lineFrom: line.from })
			if (single && range.empty) {
				cursor = line.from + changed.anchor
			} else if (single) {
				return { changes: toChanges(lineEdits), range: EditorSelection.range(line.from + changed.anchor, line.from + changed.head) }
			}
		}
		return { changes: toChanges(lineEdits), range: cursor !== undefined ? EditorSelection.cursor(cursor) : mapRange(range, lineEdits) }
	})
	dispatchFormatted(view, result, writer.effects(), attr === 'highlight' ? 'highlight' : undefined)
	writer.finish()
	view.focus()
}

/** The stretches in a line's `text` that carry only `attr` (they're replaced rather than nested). */
function onlyThis(text: string, attr: StyleAttribute, writer: StyleWriter, skip: (i: number) => boolean): Span[] {
	const spans: StyledSpan[] = [...findStyledSpans(text, skip), ...findMarkSpans(text, (id) => writer.styleOf(id), skip)]
	const only = spans.filter((s) => onlyHas(s.style, attr))
	if (attr === 'highlight') only.push(...findHighlightSpans(text, skip))
	return only.sort((a, b) => a.from - b.from)
}

/** The innermost stretch around `pos` (not at its edges) that has `attr`: a styled stretch or a `==highlight==`. */
function innermostWith(view: EditorView, attr: StyleAttribute, pos: number): Span | null {
	const { state } = view
	const line = state.doc.lineAt(pos)
	const formatting = formattingOf(state, line.from, line.to)
	const candidates: Span[] = formatting.styled.filter((s) => valueOf(s.style, attr) !== undefined)
	if (attr === 'highlight') candidates.push(...formatting.native.highlight.map((s) => withEmoji(state.doc.sliceString(s.openTo, s.openTo + 2), s)))
	return candidates.filter((s) => s.openTo < pos && pos < s.closeFrom).sort((a, b) => b.openTo - a.openTo)[0] ?? null
}

/**
 * A `==highlight==` with the colour emoji after its `==` (`==🔴`) counted as part of its opener, whether or
 * not the parser puts it there, so rewriting the opener replaces the emoji too.
 */
function withEmoji(after: string, span: Span): Span {
	const emoji = [...after][0]
	return emoji && emoji in highlightEmoji && span.openTo - span.from === 2 ? { ...span, openTo: span.openTo + emoji.length } : span
}

/** A stretch's whole look, from its opening marker. */
function styleOfSpan(view: EditorView, span: Span): TextStyle {
	const open = view.state.doc.sliceString(span.from, span.openTo)
	return { ...((span as StyledSpan).style ?? styleOfMarker(view.state, open) ?? {}) }
}

/** Pending formatting at pos with pair added (innermost), after dropping pairs it replaces. */
function withPair(pending: PendingFormat | null | undefined, pos: number, pair: MarkerPair, replaces: (p: MarkerPair) => boolean): PendingFormat {
	const kept = pending && pending.pos === pos ? pending.pairs.filter((p) => !replaces(p)) : []
	return { pos, pairs: [...kept, pair] }
}

/** Where markers don't count on a line: code, maths, comments and the like (see `skippedStretches`). */
function codeSkip(view: EditorView, from: number, to: number): (i: number) => boolean {
	const skipped = [...formattingOf(view.state, from, to).native.code, ...skippedStretches(view.state, from, to)].map((s) => [s.from - from, s.to - from])
	return (i) => skipped.some(([a, b]) => a <= i && i < b)
}

function toChanges(lines: LineEdit[]): ChangeSpec[] {
	return lines.flatMap((l) => l.edits.map((e) => ({ from: e.from + l.lineFrom, to: e.to + l.lineFrom, insert: e.insert })))
}

/** The selection kept on the same text: its start after inserted markers, its end before them. */
function mapRange(range: SelectionRange, lines: LineEdit[]): SelectionRange {
	const all = lines.flatMap((l) => l.edits.map((e) => ({ from: e.from + l.lineFrom, to: e.to + l.lineFrom, insert: e.insert })))
	all.sort((x, y) => x.from - y.from)
	const from = mapPos(range.from, all, 1)
	const to = mapPos(range.to, all, -1)
	return range.anchor <= range.head ? EditorSelection.range(from, Math.max(from, to)) : EditorSelection.range(Math.max(from, to), from)
}
