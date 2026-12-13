/*
	──────────────────────────────
	   Autocomplete for functions
	──────────────────────────────
	While a function name is typed in a note's maths (after a formula's `=`, in an assignment, or
	in a calculation), suggests the spreadsheet's functions with their signature and description.
	Picking one writes `NAME(`; inside the call, a hint above the cursor shows the signature with the
	current argument in bold, as the spreadsheet's formula bar does.

	→ NOTE: both follow the Inline maths setting, read on every keystroke, so turning it off needs
	  no reload.
	→ NOTE: neither runs in code, comments, maths or frontmatter, where `done = True` is not a formula.
	→ Ctrl+Space opens the list before a letter is typed (right after `=`, `(`, `,` or an operator in
	  maths), and at the start of a line or a calculation, where it never opens unasked; then it follows the
	  name typed there. It goes through EditorSuggest's own `trigger`, which Obsidian doesn't publish (checked in 1.15.1).
	  Without it the key does nothing and falls through to whatever else uses it.
*/

import { syntaxTree } from '@codemirror/language'
import { Prec, StateField, type EditorState, type Extension } from '@codemirror/state'
import { keymap, showTooltip, type EditorView, type Tooltip } from '@codemirror/view'
import {
	EditorSuggest,
	type Editor,
	type EditorPosition,
	type EditorSuggestContext,
	type EditorSuggestTriggerInfo,
	type TFile
} from 'obsidian'
import type OxidianPlugin from '../../main'
import { functionDefinitions, functionsStartingWith, type FunctionHint } from '../sheets/engine/functions/registry'
import { forcedFunctionName, functionCallAt, signatureParts, typedFunctionName } from './function-context'

/** Suggests spreadsheet functions while their name is typed in maths. */
export class FunctionSuggest extends EditorSuggest<FunctionHint> {
	constructor(private readonly plugin: OxidianPlugin) {
		super(plugin.app)
		this.limit = 30
	}

	/**
	 * Where Ctrl+Space opened the list: the line and its text up to the cursor. Obsidian checks again on every
	 * editor update, so the list stays open while that spot is unchanged or a name is typed on from it
	 * (`continuesForced`), then follows normal typing.
	 */
	#forcedAt: { line: number; before: string } | null = null

	/**
	 * Ctrl+Space: opens the list at the cursor, also before a letter is typed, where a function could start
	 * in maths. Returns whether it opened, so the key falls through elsewhere.
	 */
	openHere(editor: Editor, file: TFile | null): boolean {
		const trigger = (this as unknown as { trigger?: (editor: Editor, file: TFile | null, openIfClosed: boolean) => void }).trigger
		if (typeof trigger !== 'function') return false
		const cursor = editor.getCursor()
		this.#forcedAt = { line: cursor.line, before: editor.getLine(cursor.line).slice(0, cursor.ch) }
		trigger.call(this, editor, file, true)
		if (this.context === null) {
			this.#forcedAt = null
			return false
		}
		this.#becomeCurrent()
		return true
	}

	/**
	 * Tells Obsidian's editor-suggest manager that this list is the one open, as its own `trigger(…, true)`
	 * does for a suggest it opens. Calling this suggest's `trigger` directly skips that, and the manager
	 * closes only its current suggest: on a click in the note, the cursor moving away, or the view hiding.
	 * Without this, the list Ctrl+Space opened stayed up through all of those.
	 * → NOTE: `workspace.editorSuggest` and `setCurrentSuggest` aren't published (checked in 1.15.1);
	 *   if they move, the list still opens and closes on Escape or a pick, just not on clicking away.
	 */
	#becomeCurrent(): void {
		const manager = (this.app.workspace as unknown as { editorSuggest?: { setCurrentSuggest?: (suggest: unknown) => void } }).editorSuggest
		manager?.setCurrentSuggest?.(this)
	}

	/** Closing (Escape, a pick, moving away) ends what Ctrl+Space started: the spot must be asked for again. */
	close(): void {
		this.#forcedAt = null
		super.close()
	}

	/** Starts suggesting when the letters before the cursor are a function name in maths (see `typedFunctionName`), or on Ctrl+Space (`forcedFunctionName`). */
	onTrigger(cursor: EditorPosition, editor: Editor): EditorSuggestTriggerInfo | null {
		if (!this.plugin.settings.data.math.enabled) return null
		const before = editor.getLine(cursor.line).slice(0, cursor.ch)
		const forced = this.#forcedAt?.line === cursor.line && continuesForced(this.#forcedAt.before, before)
		if (!forced) this.#forcedAt = null
		const typed = forced ? forcedFunctionName(before) : typedFunctionName(before)
		if (!typed || functionsStartingWith(typed.prefix).length === 0) return null
		const state = (editor as unknown as { cm?: EditorView }).cm?.state
		if (state && isInCode(state, editor.posToOffset(cursor))) return null
		return { start: { line: cursor.line, ch: typed.start }, end: cursor, query: typed.prefix }
	}

	/** The functions whose name starts with what was typed, alphabetically. */
	getSuggestions(context: EditorSuggestContext): FunctionHint[] {
		return functionsStartingWith(context.query)
	}

	/** One row: the signature, and the description below it. */
	renderSuggestion(hint: FunctionHint, el: HTMLElement): void {
		el.addClass('mod-complex')
		const content = el.createDiv({ cls: 'suggestion-content' })
		content.createDiv({ cls: 'suggestion-title', text: hint.signature })
		content.createDiv({ cls: 'suggestion-note', text: hint.description })
		el.createDiv({ cls: 'suggestion-aux' }).createEl('small', { cls: 'suggestion-flair', text: hint.category })
	}

	/** Writes `NAME(` over the typed letters (or just the name, when a `(` already follows). */
	selectSuggestion(hint: FunctionHint): void {
		const context = this.context
		if (!context) return
		const { editor, start, end } = context
		const hasParenthesis = editor.getRange(end, { line: end.line, ch: end.ch + 1 }) === '('
		const insert = hasParenthesis ? hint.name : `${hint.name}(`
		editor.replaceRange(insert, start, end)
		const ch = start.ch + insert.length + (hasParenthesis ? 1 : 0)
		editor.setCursor({ line: start.line, ch })
	}
}

/**
 * Whether the line up to the cursor (`before`) is still where Ctrl+Space opened the list (`forcedAt`), or
 * only a name's letters typed on from there. At a line's start the list never opens unasked, so without
 * this the first letter typed after Ctrl+Space would close it.
 */
function continuesForced(forcedAt: string, before: string): boolean {
	return before.startsWith(forcedAt) && /^[\p{L}\p{N}_.]*$/u.test(before.slice(forcedAt.length))
}

/** Ctrl+Space in a note opens the function list where a function could start (see `FunctionSuggest.openHere`). */
export function functionSuggestKey(plugin: OxidianPlugin, suggest: FunctionSuggest): Extension {
	return Prec.high(
		keymap.of([
			{
				key: 'Ctrl-Space',
				run: (view) => {
					const active = plugin.app.workspace.activeEditor
					const editor = active?.editor
					if (!editor || (editor as unknown as { cm?: EditorView }).cm !== view) return false
					return suggest.openHere(editor, active.file ?? null)
				}
			}
		])
	)
}

/**
 * The argument hint: above the cursor while it is inside a known function call in maths, the
 * function's signature with the current argument in bold, and its description.
 */
export function functionArgumentHint(plugin: OxidianPlugin): Extension {
	const hint = (state: EditorState): Tooltip | null => {
		if (!plugin.settings.data.math.enabled) return null
		const { main } = state.selection
		if (!main.empty || state.selection.ranges.length > 1 || isInCode(state, main.head)) return null
		const line = state.doc.lineAt(main.head)
		const call = functionCallAt(line.text.slice(0, main.head - line.from))
		const definition = call && functionDefinitions.get(call.name)
		if (!call || !definition) return null
		return {
			pos: main.head,
			above: true,
			strictSide: true,
			arrow: true,
			create: () => {
				// Obsidian's own argument hint (the Bases formula editor) is a `cm-tooltip-docstring` with an
				// arrow and the current argument in `.active`; its app.css styles exactly that, so we reuse it
				// rather than drawing a box of our own that looks like no other tooltip in the app.
				const dom = createDiv({ cls: 'cm-tooltip-docstring' })
				const signature = dom.createDiv()
				for (const part of signatureParts(definition.signature, call.argIndex)) {
					if (part.current) signature.createSpan({ cls: 'active', text: part.text })
					else signature.appendText(part.text)
				}
				dom.createDiv({ cls: 'oxidian-function-hint-description', text: definition.description })
				return { dom }
			}
		}
	}

	return StateField.define<Tooltip | null>({
		create: hint,
		update: (tooltip, transaction) => (transaction.docChanged || transaction.selection ? hint(transaction.state) : tooltip),
		provide: (field) => showTooltip.from(field)
	})
}

const codeNodePattern = /code|math|comment|frontmatter|templater/i

/** Whether the text just before `pos` is code, maths, a comment or frontmatter, by the editor's syntax tree. */
export function isInCode(state: EditorState, pos: number): boolean {
	for (let node: { name: string; parent: unknown } | null = syntaxTree(state).resolveInner(pos, -1); node; ) {
		if (codeNodePattern.test(node.name)) return true
		node = node.parent as typeof node
	}
	return false
}
