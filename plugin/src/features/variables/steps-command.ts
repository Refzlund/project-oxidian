/*
	──────────────────────────────
	   Write the steps into the note
	──────────────────────────────
	The command that writes an answer's step-by-step working below its line, as a folded callout of rendered
	maths (`math/steps/print.ts` `workingCallout`). Hovering the answer shows the same steps as text.

	→ KEY: only an answer with a checked working is offered (`answerWorking`): the command isn't available on
	  any other line, so it never writes "no steps" into a note.
	→ NOTE: the callout is written once and is the note's own text from then on: it doesn't follow later
	  changes to the calculation. Writing it again adds a second one.
	→ NOTE: it goes after the block the line is in (the paragraph, list or table, up to the next blank line),
	  so it never splits a table or a list.
*/

import type { Editor, MarkdownFileInfo, MarkdownView } from 'obsidian'
import type OxidianPlugin from '../../main'
import { answerWorking } from '../math/steps/answer-steps'
import { workingCallout } from '../math/steps/print'
import type { Working } from '../math/steps/working'
import type { Evaluation } from './evaluate'
import { scan } from './scan'
import type { VariablesService } from './service'

/**
 * @description The working of the first answer on a line that has one.
 * @param lineFrom - the line's first offset in the note
 * @param lineTo - the offset just past its last character
 */
export function lineWorking(evaluation: Evaluation, lineFrom: number, lineTo: number): Working | null {
	for (const answer of evaluation.answers) {
		const { start } = answer.query
		if (start < lineFrom || start > lineTo || !answer.jobs || !('value' in answer.result)) continue
		const working = answerWorking(answer.jobs, answer.result.value)
		if (working) return working
	}
	return null
}

/**
 * @description The text to insert at the end of a line so the working follows it as a callout: a blank
 * line first, so the callout starts its own block.
 */
export function stepsInsert(working: Working): string {
	return `\n\n${workingCallout(working)}`
}

/**
 * @description The last line of the block a line is in: the line before the next blank line, or the last line.
 * @param lineAt - a line's text by its number
 */
export function blockEnd(line: number, lineCount: number, lineAt: (line: number) => string): number {
	let last = line
	while (last + 1 < lineCount && lineAt(last + 1).trim() !== '') last++
	return last
}

/**
 * @description Adds the command "Write the steps into the note". Side effect: registers the command; it is
 * offered while inline maths is on and the cursor's line has an answer with a working.
 */
export function registerStepsCommand(plugin: OxidianPlugin, service: VariablesService) {
	plugin.addCommand({
		id: 'write-steps',
		name: 'Write the steps into the note',
		icon: 'lucide-list-ordered',
		editorCheckCallback: (checking, editor: Editor, context: MarkdownView | MarkdownFileInfo) => {
			if (!plugin.settings.data.math.enabled) return false
			const path = context.file?.path
			if (!path) return false
			const text = editor.getValue()
			const evaluation = service.evaluate(scan(text), path)
			const { line } = editor.getCursor()
			const lineFrom = editor.posToOffset({ line, ch: 0 })
			const lineEnd = editor.getLine(line).length
			const working = lineWorking(evaluation, lineFrom, lineFrom + lineEnd)
			if (!working) return false
			if (!checking) {
				const last = blockEnd(line, editor.lineCount(), (n) => editor.getLine(n))
				editor.replaceRange(stepsInsert(working), { line: last, ch: editor.getLine(last).length })
			}
			return true
		}
	})
}
