import type { EditorState, Text } from '@codemirror/state'
import { EditorView, runScopeHandlers } from '@codemirror/view'
import { calloutsIn, type Callout } from './callouts'
import { formattingOf, nativeKinds, type NativeKind } from './spans'

/** Where a line's text starts after list, task and heading marks (rendered as bullets, boxes, sizes). */
const blockMarks = /^\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?)?(?:#{1,6}\s+)?/

/**
 * The positions of the characters a rendered callout shows, in order, for the lines `firstLine` to
 * `lastLine`: each line after its hidden start (`skip(line)`), without formatting marks.
 */
export function visiblePositions(
	state: EditorState,
	firstLine: number,
	lastLine: number,
	skip: (n: number) => number
): number[] {
	const { doc } = state
	if (firstLine > lastLine) return []
	const formatting = formattingOf(state, doc.line(firstLine).from, doc.line(lastLine).to)
	const marks: [number, number][] = []
	for (const kind of Object.keys(nativeKinds) as NativeKind[]) {
		for (const s of formatting.native[kind]) marks.push([s.from, s.openTo], [s.closeFrom, s.to])
	}
	// (Hidden comment anchors are hidden markers too.)
	for (const s of [...formatting.styled, ...formatting.anchors]) marks.push([s.from, s.openTo], [s.closeFrom, s.to])
	const positions: number[] = []
	for (let n = firstLine; n <= lastLine; n++) {
		const line = doc.line(n)
		const start = skip(n)
		const rest = doc.sliceString(start, line.to)
		const from = start + blockMarks.exec(rest)![0].length
		const code = formatting.native.code.filter((c) => c.from >= from && c.to <= line.to).map((c) => [c.from - from, c.to - from] as [number, number])
		const unrendered = unrenderedIn(doc.sliceString(from, line.to), code).map(([a, b]) => [a + from, b + from] as const)
		for (let pos = from; pos < line.to; pos++) {
			if (marks.some(([a, b]) => a <= pos && pos < b) || unrendered.some(([a, b]) => a <= pos && pos < b)) continue
			positions.push(pos)
		}
	}
	return positions
}

/**
 * Parts of a line's source a rendered callout doesn't show as text (offsets in `text`): link targets and
 * brackets, embeds, images, escape backslashes, comments, HTML tags, table pipes and separator rows,
 * and the marks of a quote or callout nested inside.
 */
export function unrenderedIn(text: string, code: readonly [number, number][] = []): [number, number][] {
	const ranges: [number, number][] = []
	// Inside inline code everything shows as written.
	const inCode = (from: number, to: number) => code.some(([a, b]) => from < b && to > a)
	const add = (from: number, to: number) => to > from && !inCode(from, to) && ranges.push([from, to])
	const nested = /^(\s*>\s?)*(\[![^\]]+\][+-]?\s?)?/.exec(text)![0]
	add(0, nested.length)
	if (/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/.test(text)) add(0, text.length)
	for (const m of text.matchAll(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)|%%.*?%%|<\/?[a-zA-Z][^<>]*>/g)) {
		add(m.index, m.index + m[0].length)
	}
	// A footnote reference shows its number (usually its label).
	for (const m of text.matchAll(/\[\^([^\]]+)\]/g)) {
		add(m.index, m.index + 2)
		add(m.index + m[0].length - 1, m.index + m[0].length)
	}
	for (const m of text.matchAll(/(?<!!)\[\[([^\]|]*)(\|[^\]]*)?\]\]/g)) {
		if (inCode(m.index, m.index + m[0].length)) continue
		const end = m.index + m[0].length
		if (m[2]) {
			// `[[target|alias]]` shows the alias.
			add(m.index, m.index + 2 + m[1].length + 1)
			add(end - 2, end)
		} else {
			add(m.index, m.index + 2)
			add(end - 2, end)
		}
	}
	for (const m of text.matchAll(/(?<![!\]])\[([^\]]*)\]\(([^)]*)\)/g)) {
		if (inCode(m.index, m.index + m[0].length)) continue
		add(m.index, m.index + 1)
		add(m.index + 1 + m[1].length, m.index + m[0].length)
	}
	for (const m of text.matchAll(/\\(?=[^\s\w])/g)) add(m.index, m.index + 1)
	if (/^\s*\|/.test(text)) for (const m of text.matchAll(/\|/g)) add(m.index, m.index + 1)
	return ranges
}

/** How many characters before the click are matched against the source, to correct the count. */
const contextLength = 12

/**
 * Where in the source the cursor goes for a click after `renderedPrefix` (the rendered text before the
 * click). Spaces and line breaks are left out on both sides, since rendering changes them. The last few
 * characters before the click are looked up in the source's shown characters, and the match nearest to
 * the count wins, so text the source writes differently (a link's alias) doesn't shift the cursor.
 * Null when there's nothing to go by.
 */
export function positionForRendered(doc: Text, visible: number[], renderedPrefix: string, side: 'cursor' | 'start' | 'end' = 'cursor'): number | null {
	const isSpace = (s: string) => /\s/.test(s)
	const end = matchedEnd(doc, visible, renderedPrefix)
	if (end === null) return null
	const shown = visible.filter((p) => !isSpace(doc.sliceString(p, p + 1)))
	if (end === 0) return shown[0]
	const afterSpace = isSpace(renderedPrefix.slice(-1))
	const last = shown[end - 1]
	// A selection's end: up to the shown character, and the spaces selected after it, not hidden marks
	// beyond (`foo [**bar**` would cut a pair apart, `see [[[Page|alias]]` a link).
	if (side === 'end') {
		let pos = last + 1
		if (afterSpace) while (visible.includes(pos) && / |\t/.test(doc.sliceString(pos, pos + 1))) pos++
		return pos
	}
	// Clicked after a space or line break: before the next shown character, on its line.
	if (afterSpace && end < shown.length) return shown[end]
	// A selection's start after a character: past hidden marks that close there, to the next shown one.
	if (side === 'start') {
		const next = visible.find((p) => p > last)
		if (next !== undefined && doc.lineAt(next).number === doc.lineAt(last).number) return next
	}
	return last + 1
}

/** How many of the source's shown (non-space) characters come before the rendered prefix; null if none. */
function matchedEnd(doc: Text, visible: number[], renderedPrefix: string): number | null {
	const isSpace = (s: string) => /\s/.test(s)
	const shown = visible.filter((p) => !isSpace(doc.sliceString(p, p + 1)))
	if (!shown.length) return null
	const prefix = [...renderedPrefix].filter((c) => !isSpace(c)).join('')
	if (!prefix) return 0
	const source = shown.map((p) => doc.sliceString(p, p + 1)).join('')
	const tail = prefix.slice(-contextLength)
	let end = Math.min(prefix.length, source.length)
	let best = Infinity
	for (let i = source.indexOf(tail); i !== -1; i = source.indexOf(tail, i + 1)) {
		const candidate = i + tail.length
		if (Math.abs(candidate - prefix.length) < best) {
			best = Math.abs(candidate - prefix.length)
			end = candidate
		}
	}
	return end
}

/** Elements in a rendered callout that handle their own clicks. */
const ownClicks = 'a, button, input, select, textarea, img, iframe, .callout-fold, .callout-icon, .edit-block-button, .internal-embed, .interactive-child, .cm-editor'

/**
 * A click in a callout Obsidian draws rendered puts the cursor where it was clicked, instead of
 * selecting the whole callout. Returns false when it isn't such a click (Obsidian handles it).
 */
export function clickIntoCallout(view: EditorView, event: MouseEvent): boolean {
	if (event.shiftKey || event.button !== 0) return false
	// (Not `instanceof Element`: in a pop-out window that's another window's Element.)
	const target = event.target && typeof (event.target as Element).closest === 'function' ? (event.target as Element) : null
	const widget = target?.closest('.cm-callout')
	if (!target || !widget || !view.contentDOM.contains(widget)) return false
	// (Looked for inside the callout only: the callout itself is inside this editor's `.cm-editor`.)
	const own = target.closest(ownClicks)
	if (own && widget.contains(own)) return false
	const { state } = view
	const start = view.posAtDOM(widget)
	const callout = calloutsIn(state, start, start).find((c) => state.doc.line(c.firstLine).from <= start && start <= state.doc.line(c.lastLine).to)
	if (!callout) return false

	// Selecting text inside the callout: left alone (copying it gives the text as shown; editing keys
	// move the selection into the source first, see `editRenderedSelection`).
	const selection = view.dom.ownerDocument.defaultView!.getSelection()
	if (selection && !selection.isCollapsed && selection.anchorNode && widget.contains(selection.anchorNode)) return false
	if (event.detail > 1) return false

	const point = caretAt(view.dom.ownerDocument, event.clientX, event.clientY)
	const pos = positionInCallout(state, widget, callout, point)
	event.preventDefault()
	view.focus()
	view.dispatch({ selection: { anchor: pos }, scrollIntoView: true, userEvent: 'select.pointer' })
	return true
}

/** Keys that edit: what they do to text selected in a rendered callout happens to it in the source. */
function isEditingKey(event: KeyboardEvent): boolean {
	if (event.isComposing || event.key === 'Dead' || event.key === 'Process') return false
	if (isTyping(event)) return true
	if (event.ctrlKey || event.metaKey) return !event.altKey && /^[xv]$/i.test(event.key)
	return ['Backspace', 'Delete', 'Enter', 'Tab'].includes(event.key)
}

/** A typed character (AltGr comes as Ctrl+Alt on Windows). */
const isTyping = (event: KeyboardEvent) =>
	[...event.key].length === 1 && (!(event.ctrlKey || event.metaKey) || (event.getModifierState?.('AltGraph') ?? false))

/**
 * An editing key with text selected in a callout Obsidian draws rendered (which can't be edited): the
 * same text is selected in the source first, so the key types over, deletes, cuts or pastes over it.
 * Copying is left to the rendered selection (it gives the text as shown). Returns whether it did.
 */
export function editRenderedSelection(view: EditorView, event: KeyboardEvent): boolean {
	if (!isEditingKey(event)) return false
	const selection = view.dom.ownerDocument.defaultView!.getSelection()
	if (!selection || selection.isCollapsed || !selection.anchorNode || !selection.focusNode) return false
	const element = (node: Node) => (typeof (node as Element).closest === 'function' ? (node as Element) : node.parentElement)
	const widget = element(selection.anchorNode)?.closest('.cm-callout')
	if (!widget || !view.contentDOM.contains(widget)) return false
	// Something editable inside the callout (an editor a plugin put there, a field) handles its own keys.
	const editable = '.cm-editor, input, textarea, [contenteditable="true"]'
	const target = event.target && typeof (event.target as Element).closest === 'function' ? (event.target as Element) : null
	for (const el of [target, element(selection.anchorNode)]) {
		const inner = el?.closest(editable)
		if (inner && widget.contains(inner)) return false
	}
	const { state } = view
	const start = view.posAtDOM(widget)
	const callout = calloutsIn(state, start, start).find((c) => state.doc.line(c.firstLine).from <= start && start <= state.doc.line(c.lastLine).to)
	if (!callout) return false
	const range = selection.getRangeAt(0)
	const backwards = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset
	const first = { node: range.startContainer, offset: range.startOffset }
	const last = { node: range.endContainer, offset: range.endOffset }
	// A selection running on past the callout (dragged above or below it): there in the editor's text.
	const outside = (point: { node: Node; offset: number }) => {
		try {
			return view.posAtDOM(point.node, point.offset)
		} catch {
			return null
		}
	}
	const from = widget.contains(first.node) ? positionInCallout(state, widget, callout, first, 'start') : (outside(first) ?? state.doc.line(callout.firstLine).from)
	const to = widget.contains(last.node) ? positionInCallout(state, widget, callout, last, 'end') : (outside(last) ?? state.doc.line(callout.lastLine).to)
	if (from >= to) return false
	selection.removeAllRanges()
	view.focus()
	view.dispatch({ selection: backwards ? { anchor: to, head: from } : { anchor: from, head: to }, userEvent: 'select' })
	// Cut and paste go on to the editor's own events, now on its selection.
	if (event.ctrlKey || event.metaKey ? !isTyping(event) : false) return true
	// The key went to the rendered copy (it has focus), which the editor ignores: its key bindings and
	// input handlers (auto-pairing brackets, Enter continuing the callout) are run here.
	event.preventDefault()
	event.stopPropagation()
	if (runScopeHandlers(view, event, 'editor')) return true
	const { from: a, to: b } = view.state.selection.main
	if (isTyping(event)) {
		const insert = () => view.state.update(view.state.replaceSelection(event.key), { scrollIntoView: true, userEvent: 'input.type' })
		if (!view.state.facet(EditorView.inputHandler).some((h) => h(view, a, b, event.key, insert))) view.dispatch(insert())
	} else if (event.key === 'Backspace' || event.key === 'Delete') {
		view.dispatch(view.state.update(view.state.replaceSelection(''), { scrollIntoView: true, userEvent: 'delete.selection' }))
	} else if (event.key === 'Enter') {
		view.dispatch(view.state.update(view.state.replaceSelection('\n'), { scrollIntoView: true, userEvent: 'input' }))
	}
	return true
}

/** The document position of a point in a rendered callout (its end when the point isn't in its text). */
function positionInCallout(
	state: EditorState,
	widget: Element,
	callout: Callout,
	point: { node: Node; offset: number } | null,
	side: 'cursor' | 'start' | 'end' = 'cursor'
): number {
	const title = widget.querySelector('.callout-title')
	const content = widget.querySelector('.callout-content')
	if (point && title?.contains(point.node)) {
		const prefix = textBefore(title, point)
		const pos = positionForRendered(state.doc, visiblePositions(state, callout.firstLine, callout.firstLine, () => callout.header[1]), prefix, side)
		return pos ?? callout.header[1]
	}
	const prefixOf = prefixEndFor(callout, state)
	const prefix = point && content?.contains(point.node) ? textBefore(content, point) : null
	const visible = visiblePositions(state, callout.firstLine + 1, callout.lastLine, prefixOf)
	const pos = prefix === null ? null : positionForRendered(state.doc, visible, prefix, side)
	// Below the text, or in the box's padding: the end of the callout.
	return pos ?? state.doc.line(callout.lastLine).to
}

function prefixEndFor(callout: Callout, state: EditorState): (n: number) => number {
	return (n) => {
		const index = n - callout.firstLine - 1
		return callout.prefixes[index]?.[1] ?? state.doc.line(n).from
	}
}

function caretAt(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
	const withPosition = doc as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null }
	const position = withPosition.caretPositionFromPoint?.(x, y)
	if (position) return { node: position.offsetNode, offset: position.offset }
	const range = doc.caretRangeFromPoint?.(x, y)
	return range ? { node: range.startContainer, offset: range.startOffset } : null
}

function textBefore(container: Element, point: { node: Node; offset: number }): string {
	const range = container.ownerDocument.createRange()
	range.setStart(container, 0)
	range.setEnd(point.node, point.offset)
	return range.toString()
}
