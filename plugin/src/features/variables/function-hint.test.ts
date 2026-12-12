import { describe, expect, test } from 'bun:test'
import { EditorState } from '@codemirror/state'
import { showTooltip, type Tooltip } from '@codemirror/view'
import { functionArgumentHint } from './function-suggest'

/*
	The argument hint in an editor (`function-suggest.ts` `functionArgumentHint`): shown above the cursor
	inside a call, now also for a call in capitals that starts a line or a calculation, never in prose.
*/

const plugin = { settings: { data: { math: { enabled: true } } } }

/** The hint's tooltip with the cursor at the end of `line`, or null when none shows. */
function hintAt(line: string): Tooltip | null {
	const state = EditorState.create({ doc: line, selection: { anchor: line.length }, extensions: [functionArgumentHint(plugin as never)] })
	return state.facet(showTooltip).find(Boolean) ?? null
}

describe('the argument hint after NAME( at the start of a calculation', () => {
	test('shows at a line’s start, as it does after a formula’s `=`', () => {
		expect(hintAt('EXACTLY(')?.pos).toBe('EXACTLY('.length)
		expect(hintAt('- SOLVE($x^2 == 4, ')).not.toBeNull()
		expect(hintAt('=ROUND(1, ')).not.toBeNull()
	})

	test('not in prose, in lower case, or after the call closed', () => {
		expect(hintAt('see the IF(clause, ')).toBeNull()
		expect(hintAt('exactly(')).toBeNull()
		expect(hintAt('EXACTLY(1/3) =')).toBeNull()
	})
})
