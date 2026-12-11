import type { Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import type OxidianPlugin from '../../main'
import { separatesArguments } from './function-context'
import { isInCode } from './function-suggest'

/**
 * Types `,` where a `;` separates a function's arguments (`ROUND(2.345; 2)`), so the note holds `,` as
 * every device reads it ("One formula language", point 7). The rule is `separatesArguments`; code, maths,
 * comments and frontmatter are left alone. Follows the Inline maths setting.
 */
export function argumentSeparator(plugin: OxidianPlugin): Extension {
	return EditorView.inputHandler.of((view, from, to, text) => {
		if (text !== ';' || !plugin.settings.data.math.enabled) return false
		// Leave IME composition (mobile keyboards, CJK input) and multiple cursors alone, as auto-escape does.
		if (view.composing || view.compositionStarted || view.state.selection.ranges.length !== 1) return false

		const line = view.state.doc.lineAt(from)
		if (!separatesArguments(line.text.slice(0, from - line.from)) || isInCode(view.state, from)) return false

		view.dispatch({
			changes: { from, to, insert: ',' },
			selection: { anchor: from + 1 },
			userEvent: 'input.type'
		})
		return true
	})
}
