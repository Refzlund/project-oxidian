/*
	──────────────────────────────
	        Insert function…
	──────────────────────────────
	The command "Insert function…": a search of every function, by name, category and what it does, so a
	user who wants "a fraction" or "to solve an equation" finds EXACTLY and SOLVE without knowing their
	names. Picking one writes `NAME(` at the cursor, where the argument hint then shows
	(`function-suggest.ts`); in a formula being edited in the maths editor, the editor's
	`\operatorname{NAME}` with a box for the arguments (`maths-editor/insert-maths.ts` `insertLatex`).

	→ KEY: words are matched first (each word of the search in the name, category or description), so
	  "fraction" finds EXACTLY by its description; only a search no function's words hold falls back to
	  Obsidian's fuzzy matching, which forgives a typo ("exacly").
	→ NOTE: the formula is read when the command starts, before the search takes the focus from it, as the
	  palette reads it (`palette-button.ts`).
*/

import type { EditorView } from '@codemirror/view'
import { FuzzySuggestModal, type App, type Editor, type FuzzyMatch } from 'obsidian'
import { isHeldEnter } from '../../shared/held-enter'
import type OxidianPlugin from '../../main'
import { fieldTarget, type FieldTarget } from '../maths-editor/field-widget'
import { insertLatex } from '../maths-editor/insert-maths'
import { functionsStartingWith, type FunctionHint } from '../sheets/engine/functions/registry'

/** How well a function matches one word of a search: lower is better; null when it doesn't. */
function wordRank(hint: FunctionHint, word: string): number | null {
	const name = hint.name.toLowerCase()
	if (name === word) return 0
	if (name.startsWith(word)) return 1
	if (name.includes(word)) return 2
	if (hint.category.toLowerCase().includes(word)) return 3
	const description = hint.description.toLowerCase()
	if (!description.includes(word)) return null
	// At the start of one of its words ("solves" in "…a list of equations and of unknowns solves a system").
	const startsWord = [...description.matchAll(/\p{L}+/gu)].some((found) => description.startsWith(word, found.index))
	return startsWord ? 4 : 5
}

/**
 * @description The functions a search finds, best first: each word of the search must be in a function's
 * name, category or description; a match in the name ranks above one in the category, which ranks above
 * one in the description (the start of a word there above the middle). Every function, alphabetically,
 * for an empty search.
 * @param hints - the functions to search (all of them, `functionsStartingWith('')`)
 * @example searchFunctions('fraction', hints)[0].name // 'EXACTLY'
 */
export function searchFunctions(search: string, hints: readonly FunctionHint[]): FunctionHint[] {
	const words = search.toLowerCase().split(/\s+/).filter(Boolean)
	if (words.length === 0) return [...hints]
	const ranked: { hint: FunctionHint; rank: number }[] = []
	for (const hint of hints) {
		let rank = 0
		for (const word of words) {
			const found = wordRank(hint, word)
			if (found === null) {
				rank = -1
				break
			}
			rank += found
		}
		if (rank >= 0) ranked.push({ hint, rank })
	}
	return ranked.sort((a, b) => a.rank - b.rank || a.hint.name.localeCompare(b.hint.name)).map(({ hint }) => hint)
}

/** What a picked function writes into a formula being edited: its name upright, and a box for its arguments. */
export const functionLatex = (name: string): string => `\\operatorname{${name}}\\left(#?\\right)`

/** The search of every function; picking one writes it where the command started. */
export class InsertFunctionModal extends FuzzySuggestModal<FunctionHint> {
	constructor(
		app: App,
		private readonly picked: (hint: FunctionHint) => void
	) {
		super(app)
		this.setPlaceholder('Search functions by name or by what they do: fraction, solve, average…')
		this.limit = 50
	}

	/** Every function. */
	getItems(): FunctionHint[] {
		return functionsStartingWith('')
	}

	/** What Obsidian's fuzzy matching reads, when no function holds the search's words. */
	getItemText(hint: FunctionHint): string {
		return `${hint.name} ${hint.category} ${hint.description}`
	}

	/** Matches by words first (`searchFunctions`), and by Obsidian's fuzzy matching only when no function holds them. */
	getSuggestions(query: string): FuzzyMatch<FunctionHint>[] {
		const found = searchFunctions(query, this.getItems())
		if (found.length > 0) return found.map((item) => ({ item, match: { score: 0, matches: [] } }))
		return super.getSuggestions(query)
	}

	/** One row: the signature, and one line of what it does; its category at the side. */
	renderSuggestion({ item }: FuzzyMatch<FunctionHint>, el: HTMLElement): void {
		el.addClass('mod-complex')
		const content = el.createDiv({ cls: 'suggestion-content' })
		content.createDiv({ cls: 'suggestion-title', text: item.signature })
		content.createDiv({ cls: 'suggestion-note', text: item.description })
		el.createDiv({ cls: 'suggestion-aux' }).createEl('small', { cls: 'suggestion-flair', text: item.category })
	}

	/** A held Enter chooses nothing: it may still be the one that opened this. */
	selectSuggestion(value: FuzzyMatch<FunctionHint>, evt: MouseEvent | KeyboardEvent): void {
		if (!isHeldEnter(evt)) super.selectSuggestion(value, evt)
	}

	/** Writes the function where the command started. */
	onChooseItem(hint: FunctionHint): void {
		this.picked(hint)
	}
}

/**
 * @description Writes a picked function where the command started: into the formula that had the focus, as
 * the maths editor writes it, or else `NAME(` at the note's cursor, its selection replaced.
 * @param target - the formula's field that had the focus when the command started, if any (`fieldTarget`)
 */
export function writeFunction(editor: Editor, view: EditorView | null, target: FieldTarget | null, name: string) {
	if (view && target && insertLatex(view, functionLatex(name), target)) return
	editor.replaceSelection(`${name}(`)
	editor.focus()
}

/**
 * @description Adds the command "Insert function…". Side effect: registers the command; it is offered
 * while inline maths is on, in a note being edited.
 */
export function registerInsertFunction(plugin: OxidianPlugin) {
	plugin.addCommand({
		id: 'insert-function',
		name: 'Insert function…',
		icon: 'lucide-sigma',
		editorCheckCallback: (checking, editor: Editor) => {
			if (!plugin.settings.data.math.enabled) return false
			if (checking) return true
			const view = (editor as unknown as { cm?: EditorView }).cm ?? null
			// Read now: the search is about to take the focus from the formula.
			const target = view ? fieldTarget(view) : null
			new InsertFunctionModal(plugin.app, (hint) => writeFunction(editor, view, target, hint.name)).open()
			return true
		}
	})
}
