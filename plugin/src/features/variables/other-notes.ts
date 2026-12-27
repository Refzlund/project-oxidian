import { childNodes, type Node } from '../sheets/engine/parse'
import { braceTarget, findBraces, type BraceTarget } from './brace'
import { readMaths } from './note-syntax/notations'

/*
	Whether a value is read from another note: what a copy that leaves the vault says of its text boxes
	(`pdf/text-values/extension.ts`). Read off what was typed, as a worked-out value (`{{Budget:A1}} * 2`) no longer says
	where it came from.
*/

/** Whether a note's name in a `{{…}}` is the note it's in (`NoteContext.isThisNote`). */
type IsThisNote = (note: string) => boolean

/** Whether a `{{…}}` reads another note: a reference naming one, or a calculation holding such a reference. */
export function targetReadsOtherNote(target: BraceTarget | null, isThisNote: IsThisNote): boolean {
	if (!target) return false
	if (target.kind === 'formula') return readsOtherNote(target.formula, isThisNote)
	if (target.kind === 'assignment') return readsOtherNote(target.expression, isThisNote)
	return target.note !== undefined && !isThisNote(target.note)
}

/** Whether an expression, a formula (with its `=`) or a text holding `{{…}}` reads another note. */
export function readsOtherNote(expression: string, isThisNote: IsThisNote): boolean {
	const reads = (node: Node): boolean => (node.type === 'external' ? targetReadsOtherNote(node.target ?? braceTarget(node.raw), isThisNote) : childNodes(node).some(reads))
	const { node } = readMaths(expression.replace(/^=/, ''))
	// (Not maths, a text or LaTeX: only a `{{…}}` in it reads anything.)
	return node ? reads(node) : findBraces(expression).some(({ raw }) => targetReadsOtherNote(braceTarget(raw), isThisNote))
}
