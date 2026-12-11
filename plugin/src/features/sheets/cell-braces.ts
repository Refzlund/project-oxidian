/*
	──────────────────────────────
	   `{{` in a cell
	──────────────────────────────
	What a cell adds to the shared `{{` help (`variables/brace-pairing.ts`, `variables/brace-suggest.ts`):
	where nothing pairs or is listed, and what a cell can read. Pure; `editor-assist.svelte.ts` and
	`grid-input.ts` wire it.

	→ KEY: only what a cell actually reads is offered. In a cell's text a `{{$x}}` is worked out by the
	  sheet (its named cells; in a note, also the note's variables above the block), and a `{{Location}}`
	  is drawn by the note's own renderer, as in a note. Inside a formula (`=SUM({{…}})`) a `{{…}}` is a
	  reference read through Variables, so only properties are offered there: a `$x` in a formula is
	  written bare, and `{{$x}}` in a spreadsheet's formula is refused (`cells-service.ts` `resolver`).
	→ KEY: a cell kept as text (`'…`) pairs and lists nothing: its braces are typed one by one. Which cells
	  those are is `splitInput`'s own `keptAsText`, so the editor and the cell never disagree.
*/

import { braceKey, type BraceEdit } from '../variables/brace-pairing'
import { braceQueryAt, type BraceQuery, type BraceSource, type BraceSources } from '../variables/brace-suggest'
import { expressionAt, keptAsText } from './engine/input'

/** The `{{…` being typed in a cell, and whether it is a reference inside a formula. */
export interface CellBraceQuery extends BraceQuery {
	inFormula: boolean
}

/** What a brace key does in a cell's input (see `braceKey`); null in a cell kept as text. */
export function cellBraceKey(text: string, start: number, end: number, key: string): BraceEdit | null {
	return keptAsText(text) ? null : braceKey(text, start, end, key)
}

/** The `{{…` being typed at the caret in a cell's input; null in a cell kept as text (see `braceQueryAt`). */
export function cellBraceQuery(text: string, caret: number): CellBraceQuery | null {
	if (keptAsText(text)) return null
	const at = braceQueryAt(text, caret)
	return at && { ...at, inFormula: expressionAt(text, at.start - 2) !== null }
}

/** A named cell as the workbook lists it, with the text it shows. */
export interface NamedCellSource extends BraceSource {
	sheetId: string
	row: number
	col: number
}

/**
 * What a `{{` in a cell can read: in a formula, only the note's properties; elsewhere also `=`, `$name =`
 * and the variables (see `cellVariables`).
 */
export function cellBraceSources(at: CellBraceQuery, variables: readonly BraceSource[], properties: readonly BraceSource[]): BraceSources {
	return at.inFormula ? { calculations: false, variables: [], properties } : { calculations: !at.nested, variables, properties }
}

/**
 * The variables a cell can read, in order: the sheet's named cells (all tabs; not the cell being typed
 * in, which can't read itself), then the note's variables a block reads (`outside`), except those a
 * named cell of the same name hides (the sheet looks its own names up first, `engine/workbook.ts`).
 */
export function cellVariables(named: readonly NamedCellSource[], editing: { sheetId: string; row: number; col: number } | null, outside: readonly BraceSource[]): BraceSource[] {
	const isEditing = (cell: NamedCellSource) => !!editing && cell.sheetId === editing.sheetId && cell.row === editing.row && cell.col === editing.col
	const own = new Set(named.map((cell) => cell.name))
	return [...named.filter((cell) => !isEditing(cell)).map(({ name, value }) => ({ name, value })), ...outside.filter((v) => !own.has(v.name))]
}
