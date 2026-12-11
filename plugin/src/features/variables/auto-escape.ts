import { syntaxTree } from '@codemirror/language'
import { Prec, type Extension, type Text } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { editorLivePreviewField } from 'obsidian'
import type OxidianPlugin from '../../main'
import { pendingFormat } from '../formatting/live-preview'
import { isUndoableEscape, paragraphAbove, shouldEscapeDollar } from './escape'

// Inline maths isn't parsed in code, so `$` there needs no escaping.
const codeNodePattern = /code|math|frontmatter|comment/i
// How many lines above the cursor's are read for the paragraph it is in: maths opened further up is rare.
const paragraphLookBack = 50

/** Where each editor last auto-escaped, so Backspace right after it can undo just the backslash. */
const lastEscape = new WeakMap<EditorView, { doc: Text; cursor: number }>()

/** Types `\$` instead of `$` where a variable starts, so Obsidian's inline maths can't swallow it. */
export function autoEscapeDollar(plugin: OxidianPlugin): Extension {
	const enabled = () => {
		const settings = plugin.settings.data.variables
		return settings.enabled && settings.autoEscape
	}

	const escape = EditorView.inputHandler.of((view, from, to, text) => {
		if (!enabled() || text !== '$' || from !== to) return false
		// Leave IME composition (mobile keyboards, CJK input) and multiple cursors alone.
		if (view.composing || view.compositionStarted) return false
		if (view.state.selection.ranges.length !== 1) return false

		const line = view.state.doc.lineAt(from)
		// Bold turned on with nothing selected writes its `**` only with the first character typed.
		const pending = view.state.field(pendingFormat, false)
		const opening = pending && pending.pos === from ? pending.pairs.map((p) => p.open).join('') : ''
		const linesAbove: string[] = []
		for (let n = Math.max(1, line.number - paragraphLookBack); n < line.number; n++) linesAbove.push(view.state.doc.line(n).text)
		const above = paragraphAbove(linesAbove, line.text)
		if (!shouldEscapeDollar(line.text.slice(0, from - line.from) + opening, above)) return false
		for (let node: { name: string; parent: unknown } | null = syntaxTree(view.state).resolveInner(from, -1); node; ) {
			if (codeNodePattern.test(node.name)) return false
			node = node.parent as typeof node
		}

		view.dispatch({
			changes: { from, to, insert: '\\$' },
			selection: { anchor: from + 2 },
			userEvent: 'input.type'
		})
		// Pending bold wraps the `\$` in its markers, so the cursor isn't always at from + 2.
		lastEscape.set(view, { doc: view.state.doc, cursor: view.state.selection.main.head })
		return true
	})

	// Backspace straight after an auto-escape keeps the `$` and drops the backslash.
	const undoEscape = Prec.high(
		keymap.of([
			{
				key: 'Backspace',
				run: (view) => {
					const last = lastEscape.get(view)
					lastEscape.delete(view)
					// Rendered editing in Live Preview hides the `\` (variables/live-preview.ts), so Backspace deletes
					// the `$` together with its `\`, as seen.
					if (plugin.settings.data.wysiwyg.enabled && view.state.field(editorLivePreviewField, false)) return false
					const { state } = view
					const cursor = state.selection.main
					if (!last || last.doc !== state.doc || !cursor.empty || cursor.head !== last.cursor) return false
					if (!isUndoableEscape(state.doc.sliceString(Math.max(0, cursor.head - 2), cursor.head))) return false
					view.dispatch({
						changes: { from: cursor.head - 2, to: cursor.head - 1, insert: '' },
						userEvent: 'delete.backward'
					})
					return true
				}
			}
		])
	)

	return [escape, undoEscape]
}
