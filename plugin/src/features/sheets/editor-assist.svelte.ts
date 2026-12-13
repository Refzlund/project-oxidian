/*
	──────────────────────────────
	   Help while typing a formula
	──────────────────────────────
	The function list under the editor while a function name is typed (or the notes list while a `[[link`
	is typed, `link-suggest.ts`, or what a `{{…}}` can hold while one is typed, `cell-braces.ts`), and
	the hint showing which
	argument the caret is in, with the signature and description from the engine's function registry
	(the one library notes, drawings and sheets share).

	The function list also offers the spreadsheet's named ranges and named cells (`entries`), and a bare
	`=` under a column of numbers offers its SUM, AVERAGE and COUNT (`autosum.ts`). Typing text in a cell
	finishes it from its column (`autocomplete.ts`): `autoComplete` after each typed character puts the
	rest in the editor and notes it on the edit (`completion`), so every save, however it happens, keeps
	the entry's own case (`typed-entry.ts`).
*/

import { braceSuggestions, type BraceSuggestion } from '../variables/brace-suggest'
import type { BraceEdit } from '../variables/brace-pairing'
import { autoCompletion, columnEntries, type TextCell } from './autocomplete'
import { columnFormulas } from './autosum'
import { cellBraceQuery, cellBraceSources, cellVariables } from './cell-braces'
import { effectiveFormat } from './display'
import { expressionAt, splitInput } from './engine/input'
import { functionAt } from './engine/refs'
import { functionDefinitions, functionsStartingWith, type FunctionHint } from './engine/functions/registry'
import { nameAtCaret } from './formula-editing'
import { linkQueryAt, rankLinkTargets, type LinkTarget } from './link-suggest'
import { formatCellValue } from './number-format'
import { isQuoteCell, shownQuoteWords } from './quote-words'
import type { SheetSession } from './session.svelte'

/** An entry of the function list that isn't a function: a named range, a named cell, or a whole formula offered under `=`. */
export interface AssistEntry {
	/** Unique in the list. */
	key: string
	kind: 'range' | 'cell' | 'formula'
	/** What the list shows: the name, or the formula (`SUM(B2:B9)`). */
	label: string
	/** Beside it: where a named range points, a named cell's value, or a formula's result. */
	detail: string
	/** The change choosing it makes to the text being typed. */
	edit: BraceEdit
}

/** Named ranges and cells offered at most, ahead of the functions. */
const namesShown = 4

/** A named cell's name being typed after `$` at the caret (`=$to|`), in a formula, outside strings. */
const cellNameBefore = /\$([\p{L}_][\p{L}\p{N}_]*)?$/u

/** The argument hint for the function call the caret is in. */
export interface ArgumentHint {
	name: string
	/** The arguments as written in the signature (`value`, `[places]`). */
	args: string[]
	/** The argument the caret is in, kept within the list (the last one for any further of a `…` list). */
	current: number
	description: string
}

/** The arguments of a signature: `ROUND(value, [places])` → `value`, `[places]`. */
export function signatureArgs(signature: string): string[] {
	const inner = signature.slice(signature.indexOf('(') + 1, signature.lastIndexOf(')'))
	const args: string[] = []
	let depth = 0
	let current = ''
	for (const ch of inner) {
		if (ch === '[') depth++
		if (ch === ']') depth--
		if (ch === ',' && depth === 0) {
			args.push(current.trim())
			current = ''
			continue
		}
		current += ch
	}
	if (current.trim()) args.push(current.trim())
	return args
}

/** What the formula editors show beside the text being typed. */
export class EditorAssist {
	/** The highlighted suggestion, for the text and caret it was chosen at. */
	#choice = $state({ key: '', index: 0 })
	/** Escape closed the list at this text and caret; it stays closed until either changes. */
	#dismissed = $state('')

	constructor(private session: SheetSession) {}

	/** Where the editor is, as a key that changes with any typing or caret move. */
	#key(): string {
		const editing = this.session.editing
		return editing ? `${editing.text}|${editing.caret}` : ''
	}

	/** Functions starting with the name being typed (at most eight). */
	readonly suggestions: FunctionHint[] = $derived.by(() => {
		const editing = this.session.editing
		if (!editing || editing.caret !== editing.caretEnd || this.#dismissed === this.#key()) return []
		const at = nameAtCaret(editing.text, editing.caret)
		if (!at) return []
		return functionsStartingWith(at.prefix).slice(0, 8)
	})

	/** Notes matching the `[[link` being typed (at most eight), as in a Markdown note; none without one. */
	readonly links: LinkTarget[] = $derived.by(() => {
		const editing = this.session.editing
		if (!editing || editing.caret !== editing.caretEnd || this.#dismissed === this.#key()) return []
		const at = linkQueryAt(editing.text, editing.caret)
		const targets = at ? this.session.host.linkTargets?.() : undefined
		return at && targets ? rankLinkTargets(at.query, targets) : []
	})

	/**
	 * What the `{{…` being typed can hold (at most ten): a calculation, an assignment, the variables a cell
	 * reads and the note's properties, with their values; none outside one.
	 */
	readonly braces: BraceSuggestion[] = $derived.by(() => {
		const editing = this.session.editing
		if (!editing || editing.caret !== editing.caretEnd || this.#dismissed === this.#key()) return []
		const at = cellBraceQuery(editing.text, editing.caret)
		if (!at) return []
		// (Values are read again after each recalculation.)
		void this.session.version
		const session = this.session
		const named = session.workbook.namedCells().map((cell) => ({ ...cell, value: session.shown(cell.row, cell.col, cell.sheetId) }))
		const variables = cellVariables(named, editing, session.host.external?.visibleVariables?.() ?? [])
		return braceSuggestions(at, cellBraceSources(at, variables, session.host.properties?.() ?? []))
	})

	/**
	 * The entries of the function list before its functions: the named ranges and named cells whose
	 * name starts with what is typed (at most four), or, for a bare `=` under a column of numbers, its
	 * SUM, AVERAGE and COUNT.
	 */
	readonly entries: AssistEntry[] = $derived.by(() => {
		const editing = this.session.editing
		if (!editing || editing.caret !== editing.caretEnd || this.#dismissed === this.#key()) return []
		void this.session.version
		if (editing.text === '=' && editing.caret === 1) return this.#columnFormulas(editing.sheetId, editing.row, editing.col)
		return this.#names(editing.text, editing.caret)
	})

	/** The SUM, AVERAGE and COUNT of the numbers above a cell, with their results, for the list under `=`. */
	#columnFormulas(sheetId: string, row: number, col: number): AssistEntry[] {
		const session = this.session
		const read = (r: number, c: number) => session.value(r, c, sheetId)
		const format = effectiveFormat(session.cellAt(row - 1, col, sheetId), (r, c) => session.cellAt(r, c, sheetId))
		return columnFormulas(read, { row, col }).map((formula) => ({
			key: `formula:${formula.name}`,
			kind: 'formula',
			label: formula.text.slice(1),
			// (A count is a count; a sum or average of amounts reads as an amount, as the selection's sum does.)
			detail: formatCellValue(Number(formula.value.toPrecision(15)), formula.name === 'COUNT' ? undefined : format),
			edit: { from: 0, to: 1, insert: formula.text, caret: formula.text.length, caretEnd: formula.text.length }
		}))
	}

	/** The named ranges (for a name typed in a formula) or named cells (for `$name`) starting with what is typed. */
	#names(text: string, caret: number): AssistEntry[] {
		const session = this.session
		const at = nameAtCaret(text, caret)
		if (at) {
			const prefix = at.prefix.toLowerCase()
			const ranges: AssistEntry[] = session.spreadsheet.names
				.filter((named) => named.name.toLowerCase().startsWith(prefix))
				.map((named) => ({ key: `range:${named.name}`, kind: 'range', label: named.name, detail: named.range, edit: replaceName(text, caret, at.start, named.name) }))
			return offered(text, ranges)
		}
		const dollar = cellNameBefore.exec(text.slice(0, caret))
		const expression = dollar ? expressionAt(text, caret) : null
		if (!dollar || !expression || dollar.index < expression.start || splitInput(text).kind === 'literal') return []
		// Inside a string (`="cost $`) it is text. Quotes in a formula's strings are doubled, so an odd count means inside one.
		if ((text.slice(expression.start, dollar.index).match(/"/g)?.length ?? 0) % 2 === 1) return []
		const prefix = (dollar[1] ?? '').toLowerCase()
		const cells: AssistEntry[] = session.workbook
			.namedCells()
			.filter((cell) => cell.name.toLowerCase().startsWith(prefix))
			.map((cell) => ({
				key: `cell:${cell.name}`,
				kind: 'cell',
				label: `$${cell.name}`,
				detail: session.shown(cell.row, cell.col, cell.sheetId),
				edit: replaceName(text, caret, dollar.index, `$${cell.name}`)
			}))
		return offered(text, cells)
	}

	/** How many suggestions show: the links while a link is typed, else what a `{{` holds, else the names and functions. */
	get #count(): number {
		return this.links.length || this.braces.length || this.entries.length + this.suggestions.length
	}

	/**
	 * Whether Up and Down move round the list showing. Not for the SUM/AVERAGE/COUNT offered under a bare
	 * `=`: there an arrow picks the cell above, as it did before the offer existed (Tab or Enter takes the
	 * highlighted formula, the pointer any of them).
	 */
	get takesArrows(): boolean {
		return !this.entries.some((entry) => entry.kind === 'formula')
	}

	/** The highlighted name or formula of the function list, if it shows (and no link or `{{` list does). */
	get chosenEntry(): AssistEntry | null {
		return this.links.length || this.braces.length ? null : (this.entries[this.index] ?? null)
	}

	/** The highlighted entry of the `{{` list, if it shows (and no link list does). */
	get chosenBrace(): BraceSuggestion | null {
		return this.links.length ? null : (this.braces[this.index] ?? null)
	}

	/** The highlighted link, if the link list shows. */
	get chosenLink(): LinkTarget | null {
		return this.links[this.index] ?? null
	}

	/** The argument hint for the call the caret is in, or null outside any. */
	readonly hint: ArgumentHint | null = $derived.by(() => {
		const editing = this.session.editing
		if (!editing) return null
		const call = functionAt(editing.text, editing.caret)
		const definition = call ? functionDefinitions.get(call.name) : undefined
		if (!call || !definition) return null
		const args = signatureArgs(definition.signature)
		const variadic = args.length > 0 && args[args.length - 1].includes('…')
		const current = variadic ? Math.min(call.argIndex, args.length - 1) : call.argIndex
		return { name: definition.name, args, current, description: definition.description }
	})

	/** The highlighted suggestion's place in the list. */
	get index(): number {
		const choice = this.#choice
		return choice.key === this.#key() ? Math.min(choice.index, Math.max(0, this.#count - 1)) : 0
	}

	/** The highlighted function, if the list shows and a function (not a name ahead of them) is highlighted. */
	get chosen(): FunctionHint | null {
		return this.suggestions[this.index - this.entries.length] ?? null
	}

	/*
		──────────────────────────────
		   AutoComplete from the column
		──────────────────────────────
	*/

	/**
	 * After a character was typed in the cell's editor: when the text so far starts exactly one text
	 * entry of the cell's column (`autocomplete.ts`), the rest of that entry follows the caret, selected,
	 * so typing on replaces it and Backspace removes it. The edit notes it (`completion`): saved while
	 * the text is still that, the cell takes the entry in its own case (`app` + `le` saves "Apple").
	 *
	 * @param inputType - The input event's kind: only `insertText` completes (not a deletion, a paste or IME composition).
	 */
	autoComplete(inputType: string) {
		const session = this.session
		const editing = session.editing
		if (editing?.completion) session.editing = { ...editing, completion: null }
		if (!editing || inputType !== 'insertText' || editing.caret !== editing.caretEnd || editing.caret !== editing.text.length) return
		// A `[[link` or a `{{…` being typed has its own list, which a completion would hide.
		if (linkQueryAt(editing.text, editing.caret) || cellBraceQuery(editing.text, editing.caret)) return
		const { sheetId, row, col } = editing
		// (In a quote cell's words, the editor holds words as they show and stores them on commit, so another quote is
		// offered as its words too, never its stored form, which would be stored a second time.)
		const words = editing.quote !== undefined
		const read = (r: number, c: number): TextCell | null | undefined => {
			const cell = session.cellAt(r, c, sheetId)
			const input = cell?.input
			const value = session.value(r, c, sheetId)
			if (!input) return value === null ? undefined : null
			if (splitInput(input).kind !== 'literal' || typeof value !== 'string') return null
			return { text: words && isQuoteCell(cell) ? shownQuoteWords(value) : value, input }
		}
		const entry = autoCompletion(editing.text, columnEntries(read, { row, col }, session.gridInfo(sheetId).rows))
		if (!entry) return
		const text = editing.text + entry.text.slice(editing.text.length)
		session.updateEdit(text, editing.text.length, text.length)
		// (Saved while the text is still this, the cell takes the entry's input as stored: `'0045` stays text.)
		session.editing = { ...session.editing!, completion: { text, entry: entry.input } }
	}

	/** Up and Down move the highlight round the list. */
	move(delta: 1 | -1) {
		const count = this.#count
		if (!count) return
		this.#choice = { key: this.#key(), index: (this.index + delta + count) % count }
	}

	/** Highlights a suggestion (the pointer over it). */
	highlight(index: number) {
		this.#choice = { key: this.#key(), index }
	}

	/** Escape closes the list until the text or caret moves on. */
	dismiss() {
		this.#dismissed = this.#key()
	}
}

/**
 * The names worth offering, at most `namesShown`: not one already written out in full, exactly as
 * named (choosing it would change nothing, and Enter would choose it again instead of saving).
 */
function offered(text: string, entries: AssistEntry[]): AssistEntry[] {
	return entries.filter((entry) => text.slice(entry.edit.from, entry.edit.to) !== entry.edit.insert).slice(0, namesShown)
}

/** The change putting a chosen name in place of the one being typed from `start`, with the rest of a name after the caret replaced too. */
function replaceName(text: string, caret: number, start: number, name: string): BraceEdit {
	const rest = /^[\p{L}\p{N}._]*/u.exec(text.slice(caret))?.[0].length ?? 0
	return { from: start, to: caret + rest, insert: name, caret: start + name.length, caretEnd: start + name.length }
}
