/*
	──────────────────────────────
	   Variables a drawing text reads
	──────────────────────────────
	A drawing's texts are scanned alone and placed in the note one after another, in reading order
	(`variables/scan.ts` `drawingScans`), so a `{{$x}}` in a text reads the note's variables above the
	drawing and those its earlier texts assign. This says which, for the `{{` list in a text's editor
	(`variables/brace-editor.ts`). Pure.
*/

import { mergeVariables, shownValue, variablesBefore, type BraceSource } from '../variables/brace-suggest'
import type { Scan } from '../variables/scan'
import type { DrawingValues } from './values'

/** The positions a text's placed scan holds (every item it was given a place for). */
function placesOf(scan: Scan): number[] {
	return [...scan.assignments, ...scan.equations, ...scan.references, ...scan.queries].map((item) => item.start)
}

/**
 * Where the text `id` starts in the note's reading of the drawing: after every item of the texts before
 * it. Null when the drawing has no such text (a new text, not saved yet, reads like the last).
 *
 * → NOTE: a text holding nothing has no place of its own. Seen from it, the last item of the texts
 *   before it is the latest; with none before it, the drawing's first place less one, or (no text holds
 *   anything) the drawing's end, where only what is above the drawing counts.
 */
export function textPlace(texts: ReadonlyMap<string, Scan>, at: number, id: string): number {
	let before: number | null = null
	let first: number | null = null
	let reached = false
	for (const [textId, scan] of texts) {
		reached ||= textId === id
		const places = placesOf(scan)
		if (!places.length) continue
		first = Math.min(first ?? Infinity, ...places)
		if (!reached) before = Math.max(before ?? -Infinity, ...places)
	}
	if (before !== null) return before
	return first !== null ? first - 1 : at
}

/**
 * What a `{{` in the drawing text `id` reads: the note's variables visible at the text's place, then the
 * text's own assigned above the cursor (`own`, in order), each valued as the drawing renders it.
 * @param own - the text's own variables, from its editor's text alone (so one reading a variable from above
 *   the drawing is an error there); where the text as last saved assigns the name, the note's value of it is
 *   taken instead, as rendering shows it
 */
export function textVariables(values: DrawingValues | null, id: string | null, own: readonly BraceSource[] = []): BraceSource[] {
	if (!values || !id) return [...own]
	const outside = variablesBefore(values.evaluation, textPlace(values.texts, values.at, id))
	const saved = values.texts.get(id)?.assignments ?? []
	const valued = own.map((variable) => {
		const assigned = saved.filter((assignment) => assignment.name === variable.name).at(-1)
		return assigned ? { name: variable.name, value: shownValue(values.evaluation.valueAt(variable.name, assigned.end)) } : variable
	})
	return mergeVariables(outside, valued)
}
