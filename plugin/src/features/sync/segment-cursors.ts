import { Annotation, type Extension, type Range } from '@codemirror/state'
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view'
import { yRemoteSelectionsTheme } from 'y-codemirror.next'
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'

/** A place in a note in segments: which segment, and a Yjs relative position in it (it moves with others' edits). */
export interface SegmentPos {
	key: string
	rel: unknown
}

/** The awareness field for cursors in a note in segments (a note in one segment uses y-codemirror's `cursor`). */
export const SEGMENT_CURSOR = 'segCursor'

/** The place at `index` in the whole note. A position at a boundary belongs to the earlier segment, as typing there does. */
export function positionAt(texts: readonly Y.Text[], keys: readonly string[], index: number): SegmentPos | null {
	let start = 0
	for (let i = 0; i < texts.length; i++) {
		const len = texts[i].length
		if (index <= start + len || i === texts.length - 1) {
			const offset = Math.max(0, Math.min(len, index - start))
			return { key: keys[i], rel: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(texts[i], offset)) }
		}
		start += len
	}
	return null
}

/** Where a place is now in the whole note, or null when its segment isn't in the layout any more. */
export function indexOf(texts: readonly Y.Text[], keys: readonly string[], pos: SegmentPos | null | undefined): number | null {
	if (!pos || typeof pos.key !== 'string') return null
	const i = keys.indexOf(pos.key)
	if (i < 0 || !texts[i]?.doc) return null
	let abs: Y.AbsolutePosition | null
	try {
		abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(pos.rel), texts[i].doc!)
	} catch {
		return null
	}
	if (!abs || abs.type !== texts[i]) return null
	let start = 0
	for (let k = 0; k < i; k++) start += texts[k].length
	return start + abs.index
}

const refresh = Annotation.define<true>()

class Caret extends WidgetType {
	constructor(
		readonly color: string,
		readonly name: string
	) {
		super()
	}
	toDOM(): HTMLElement {
		const caret = document.createElement('span')
		caret.className = 'cm-ySelectionCaret'
		caret.style.backgroundColor = this.color
		caret.style.borderColor = this.color
		const dot = document.createElement('div')
		dot.className = 'cm-ySelectionCaretDot'
		const info = document.createElement('div')
		info.className = 'cm-ySelectionInfo'
		info.textContent = this.name
		caret.append('\u2060', dot, '\u2060', info, '\u2060')
		return caret
	}
	eq(other: Caret): boolean {
		return other.color === this.color && other.name === this.name
	}
	ignoreEvent(): boolean {
		return true
	}
}

/** What others' cursors look like in an editor showing `docLength` characters. */
export function remoteDecorations(
	awareness: Awareness,
	texts: readonly Y.Text[],
	keys: readonly string[],
	docLength: number
): Range<Decoration>[] {
	const out: Range<Decoration>[] = []
	awareness.getStates().forEach((state, client) => {
		if (client === awareness.clientID) return
		const cursor = state[SEGMENT_CURSOR] as { anchor?: SegmentPos; head?: SegmentPos } | null | undefined
		const anchor = indexOf(texts, keys, cursor?.anchor)
		const head = indexOf(texts, keys, cursor?.head)
		if (anchor === null || head === null || anchor > docLength || head > docLength) return
		const user = (state.user ?? {}) as { name?: string; color?: string }
		const color = typeof user.color === 'string' && /^#[0-9a-f]{6}$/i.test(user.color) ? user.color : '#30bced'
		const name = typeof user.name === 'string' ? user.name : 'Anonymous'
		const from = Math.min(anchor, head)
		const to = Math.max(anchor, head)
		if (from < to) out.push(Decoration.mark({ class: 'cm-ySelection', attributes: { style: `background-color: ${color}33` } }).range(from, to))
		out.push(Decoration.widget({ side: head - anchor > 0 ? -1 : 1, widget: new Caret(color, name) }).range(head))
	})
	return out
}

/**
 * Named cursors for a note in segments: this person's selection goes into the awareness as segment positions,
 * and everyone else's are drawn where those positions are now.
 */
export function segmentCursors(texts: () => Y.Text[], keys: () => string[], awareness: Awareness): Extension {
	const plugin = ViewPlugin.fromClass(
		class {
			decorations: DecorationSet = Decoration.none
			private readonly listener: (changes: { added: number[]; updated: number[]; removed: number[] }) => void
			constructor(readonly view: EditorView) {
				// The other kind of cursor field (from before the note's layout changed) isn't drawn by anyone here.
				awareness.setLocalStateField('cursor', null)
				this.listener = ({ added, updated, removed }) => {
					if ([...added, ...updated, ...removed].some((id) => id !== awareness.clientID))
						queueMicrotask(() => {
							try {
								view.dispatch({ annotations: refresh.of(true) })
							} catch {
								// the editor closed meanwhile
							}
						})
				}
				awareness.on('change', this.listener)
				// After a layout change the old segments are gone: say where this cursor is in the new ones.
				if (view.hasFocus) {
					const sel = view.state.selection.main
					const t = texts()
					const k = keys()
					awareness.setLocalStateField(SEGMENT_CURSOR, { anchor: positionAt(t, k, sel.anchor), head: positionAt(t, k, sel.head) })
				}
				this.decorations = Decoration.set(remoteDecorations(awareness, texts(), keys(), view.state.doc.length), true)
			}
			update(u: ViewUpdate): void {
				const local = awareness.getLocalState()
				if (local && (u.selectionSet || u.docChanged || u.focusChanged)) {
					const focused = u.view.hasFocus
					const sel = u.state.selection.main
					if (focused) {
						const t = texts()
						const k = keys()
						const next = { anchor: positionAt(t, k, sel.anchor), head: positionAt(t, k, sel.head) }
						if (JSON.stringify(next) !== JSON.stringify(local[SEGMENT_CURSOR] ?? null)) awareness.setLocalStateField(SEGMENT_CURSOR, next)
					}
				}
				this.decorations = Decoration.set(remoteDecorations(awareness, texts(), keys(), u.state.doc.length), true)
			}
			destroy(): void {
				awareness.off('change', this.listener)
				if (awareness.getLocalState()) awareness.setLocalStateField(SEGMENT_CURSOR, null)
			}
		},
		{ decorations: (v) => v.decorations }
	)
	return [yRemoteSelectionsTheme, plugin]
}
