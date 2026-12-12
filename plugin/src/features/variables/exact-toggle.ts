/*
	──────────────────────────────
	    Exact answer on and off
	──────────────────────────────
	The per-answer toggle of the Exact fractions task: the command "Toggle exact answer" wraps the
	calculation on the cursor's line in EXACTLY(…), so `1/3 + 1/6 =` answers 1/2, and unwraps it again.

	→ KEY: the toggle lives in the note's text, never in a setting or a per-device mode: every device
	  shows, and saves, the same answer ("New kinds of values": no per-device modes that change values).
	→ NOTE: only a calculation still asking for its answer (`… =`) is toggled. Once an answer is written
	  after the `=` it is text, and wrapping the calculation would leave that text stale.
*/

import type { Editor } from 'obsidian'
import type OxidianPlugin from '../../main'
import { parseStrict } from './expression'
import { findQuery } from './query'

/** A change to one line: replace `from`…`to` (offsets in the line) with `insert`. */
export interface LineChange {
	from: number
	to: number
	insert: string
}

/**
 * The change that turns a line's calculation exact, or back: `1/3 =` ↔ `EXACTLY(1/3) =`.
 * @returns null when the line has no calculation asking for its answer
 * @example exactToggle('Half: 1/3 + 1/6 =') // { from: 6, to: 15, insert: 'EXACTLY(1/3 + 1/6)' }
 */
export function exactToggle(line: string): LineChange | null {
	const query = findQuery(line)
	if (!query) return null
	const { expression, expressionStart } = query
	const to = expressionStart + expression.length
	const node = parseStrict(expression)
	const wrapped = node?.type === 'call' && node.name === 'EXACTLY' && node.args.length === 1 && node.start === 0 && node.end === expression.length
	if (wrapped) {
		const [inner] = node.args
		return { from: expressionStart, to, insert: expression.slice(inner.start, inner.end) }
	}
	return { from: expressionStart, to, insert: `EXACTLY(${expression})` }
}

/**
 * @description Adds the command "Toggle exact answer". Side effect: registers the command; it is offered
 * while inline maths is on and the cursor's line holds a calculation asking for its answer.
 */
export function registerExactToggle(plugin: OxidianPlugin) {
	plugin.addCommand({
		id: 'toggle-exact-answer',
		name: 'Toggle exact answer',
		icon: 'lucide-divide',
		editorCheckCallback: (checking, editor: Editor) => {
			if (!plugin.settings.data.math.enabled) return false
			const { line } = editor.getCursor()
			const change = exactToggle(editor.getLine(line))
			if (!change) return false
			if (!checking) editor.replaceRange(change.insert, { line, ch: change.from }, { line, ch: change.to })
			return true
		}
	})
}
