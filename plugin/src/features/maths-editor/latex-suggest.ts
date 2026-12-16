/*
	──────────────────────────────
	   Suggestions in LaTeX entry
	──────────────────────────────
	What the LaTeX entry dropdown (`latex-dropdown.ts`) offers and what its keys do. `\` in a field starts
	MathLive's LaTeX entry; the letters typed after it are looked up among the commands by their name
	(`latex-commands.ts`) and among the spreadsheet functions a formula can call (`SOLVE`, `SUM`, …), and a
	pick inserts the chosen one as maths, its boxes empty. Every decision is here; the dropdown only draws it.

	→ KEY: ranked by how the typed letters match: the command itself, then a command starting with them,
	  then the same ignoring case, then a function starting with them, then a word of a command's name
	  (`\fr` offers Fraction, then Fraktur letters). Ties keep the catalogue's order.
	→ NOTE: a function a command already writes the same (`\sin`, SIN) is offered once, as the command.
*/

import type { FunctionHint } from '../sheets/engine/functions/registry'
import { signatureParts } from '../variables/function-context'
import { latexCommands, type LatexCommand } from './latex-commands'

/** One row of the dropdown. */
export interface LatexSuggestion {
	/** What it is: a command's name in words (`Fraction`), or a function's signature. */
	title: string
	/** Under the title, muted: the command as written (`\frac`), or what the function does. */
	note: string
	/** On the right, muted: its kind (`Structure`, a function's category). */
	aux: string
	/** What a pick inserts, `#?` for each box to fill; or, for one that `continues`, what it types in the entry. */
	template: string
	/** What the row draws as its picture: the template, each box drawn as a visible one (a style: sample letters). */
	preview: string
	/** A pick continues the LaTeX entry with `template` (a letter style, `latex-commands.ts`) rather than inserting maths. */
	continues: boolean
}

/** How many rows the dropdown lists at most (typing narrows them). */
export const suggestionLimit = 100

/** The class of a box in a row's picture, which the editor's CSS mutes as a field's empty boxes are. */
export const previewBoxClass = 'oxidian-maths-box'

/**
 * @description The command being typed in LaTeX entry: the letters after the backslash just before the
 * caret. Null when the caret isn't after a backslash and letters (an entry like `\{`, or none).
 * @param beforeCaret - the field's LaTeX up to the caret, the entry included (`getValue(0, position, 'latex')`)
 * @example latexQuery('1+\\fr') // 'fr'
 */
export function latexQuery(beforeCaret: string): string | null {
	const match = /\\([A-Za-z]*)$/.exec(beforeCaret)
	return match ? match[1] : null
}

/**
 * @description A template's picture: each box drawn as a visible, muted one (a static drawing draws an
 * empty box as nothing).
 * @param template - the template, `#?` for each box
 */
export const previewOf = (template: string): string => template.replaceAll('#?', `\\class{${previewBoxClass}}{\\square}`)

/**
 * @description What a function inserts: its name, upright, and its brackets with a box for each argument
 * it needs (its optional ones are typed after, as the palette's functions have them).
 * @param hint - the function
 * @example functionTemplate(round) // '\\operatorname{ROUND}\\left(#?\\right)', from `ROUND(value, [places])`
 */
export function functionTemplate(hint: FunctionHint): string {
	const parts = signatureParts(hint.signature, -1)
	// Between the name and the closing bracket, arguments and separators alternate.
	const args = parts.slice(1, -1).filter((_, i) => i % 2 === 0)
	const needed = args.filter((arg) => !arg.text.startsWith('[') && !arg.text.includes('…')).length
	return `\\operatorname{${hint.name}}\\left(${Array.from({ length: needed }, () => '#?').join(',')}\\right)`
}

/** The row for a command. */
function commandRow(entry: LatexCommand): LatexSuggestion {
	return {
		title: entry.name,
		note: entry.written ?? `\\${entry.command}`,
		aux: entry.group,
		template: entry.template,
		preview: entry.preview ?? previewOf(entry.template),
		continues: !!entry.continues
	}
}

/** The row for a function. */
function functionRow(hint: FunctionHint): LatexSuggestion {
	return { title: hint.signature, note: hint.description, aux: hint.category, template: functionTemplate(hint), preview: `\\operatorname{${hint.name}}`, continues: false }
}

/** Functions a command writes the same, offered as the command (`\sin` for SIN). */
const writtenAsCommands = new Set(latexCommands.filter((entry) => entry.group === 'Function').map((entry) => entry.command.toUpperCase()))

/** How well a command matches the typed letters (lower is better; see the file note), or null for not at all. */
function commandRank(entry: LatexCommand, query: string): number | null {
	if (query === '' || entry.command === query) return 0
	if (entry.command.startsWith(query)) return 1
	const lower = query.toLowerCase()
	if (entry.command.toLowerCase().startsWith(lower)) return 2
	if (entry.name.toLowerCase().split(/[^a-z]+/).some((word) => word.startsWith(lower))) return 4
	return null
}

/** The rank of a function starting with the typed letters: after the commands starting with them. */
const functionRank = 3

/**
 * @description The rows for the letters typed after `\`, best first: the commands, and the functions
 * starting with them (any case). Nothing typed lists every command, then the functions.
 * @param query - the letters typed (`latexQuery`)
 * @param functions - the spreadsheet functions starting with them (`functionsStartingWith`), alphabetically
 * @param limit - at most this many rows
 */
export function latexSuggestions(query: string, functions: readonly FunctionHint[], limit = suggestionLimit): LatexSuggestion[] {
	const ranked: { rank: number; order: number; row: LatexSuggestion }[] = []
	latexCommands.forEach((entry, order) => {
		const rank = commandRank(entry, query)
		if (rank !== null) ranked.push({ rank, order, row: commandRow(entry) })
	})
	functions.forEach((hint, order) => {
		if (!writtenAsCommands.has(hint.name)) ranked.push({ rank: query === '' ? 5 : functionRank, order, row: functionRow(hint) })
	})
	return ranked
		.sort((a, b) => a.rank - b.rank || a.order - b.order)
		.slice(0, limit)
		.map(({ row }) => row)
}

/** What a key does to the dropdown: move the choice, pick it, close it, or open it (Ctrl+Space). */
export type DropdownKey = 'next' | 'previous' | 'pick' | 'close' | 'open' | null

/**
 * @description What a key does to the dropdown: Ctrl+Space opens it (in LaTeX entry or not); while it is
 * open, the arrows move the choice, Enter and Tab pick it, Escape closes it. Any other key is the field's.
 * @param event - the key, as pressed
 * @param open - whether the dropdown is open
 */
export function dropdownKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing'>, open: boolean): DropdownKey {
	if (event.isComposing) return null
	if (event.key === ' ' && event.ctrlKey && !event.metaKey && !event.altKey) return 'open'
	if (!open || event.ctrlKey || event.metaKey || event.altKey) return null
	if (event.key === 'ArrowDown') return 'next'
	if (event.key === 'ArrowUp') return 'previous'
	if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) return 'pick'
	if (event.key === 'Escape') return 'close'
	return null
}
