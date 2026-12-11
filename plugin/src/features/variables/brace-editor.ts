/*
	──────────────────────────────
	   `{{` in a note's editor
	──────────────────────────────
	The `{{` help in a note, and in a drawing's text (edited in Obsidian's own Markdown editor, which takes
	the same editor extensions and suggests): `{{` brings its `}}` (`brace-pairing.ts`), and inside it a
	list offers a calculation, an assignment, the variables assigned above the cursor and the note's
	properties, each with its value (`brace-suggest.ts`). Spreadsheet cells use the same two files.

	→ NOTE: both follow the Variables setting, read on every keystroke, so turning it off needs no reload.
	  Neither runs in code, maths, comments or frontmatter (`isInCode`).
	→ NOTE: typing goes through CodeMirror's `inputHandler`, which sees the character typed, so a `{`
	  typed with AltGr (Ctrl+Alt on Windows; `{` is AltGr+7 on a Danish keyboard) pairs too.
	→ NOTE: a drawing's text is scanned alone, so its editor is given the variables the rest of the note
	  holds for it (`supplyBraceVariables`).
	→ NOTE: a `{` over selected text is left to Obsidian's own bracket pairing (its "Auto pair brackets"
	  setting), which wraps it the same way.
*/

import { Prec, type Extension } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { EditorSuggest, type Editor, type EditorPosition, type EditorSuggestContext, type EditorSuggestTriggerInfo } from 'obsidian'
import type OxidianPlugin from '../../main'
import { braceKey, type BraceEdit } from './brace-pairing'
import { braceQueryAt, braceSuggestions, completeBrace, propertySources, variablesBefore, type BraceSource, type BraceSuggestion } from './brace-suggest'
import { isInCode } from './function-suggest'
import type { VariablesService } from './service'

/** Whether the `{{` help is on (the Variables setting). */
export const braceHelpOn = (plugin: OxidianPlugin) => plugin.settings.data.variables.enabled

/** Lists what a `{{` can hold while one is typed in a note or a drawing's text. */
export class BraceSuggest extends EditorSuggest<BraceSuggestion> {
	constructor(
		private readonly plugin: OxidianPlugin,
		private readonly service: VariablesService
	) {
		super(plugin.app)
		this.limit = 10
	}

	/** Starts listing when the cursor is after an open `{{` on its line, outside code (see `braceQueryAt`). */
	onTrigger(cursor: EditorPosition, editor: Editor): EditorSuggestTriggerInfo | null {
		if (!braceHelpOn(this.plugin)) return null
		const at = braceQueryAt(editor.getLine(cursor.line), cursor.ch)
		if (!at) return null
		const state = (editor as unknown as { cm?: EditorView }).cm?.state
		if (state && isInCode(state, editor.posToOffset(cursor))) return null
		return { start: { line: cursor.line, ch: at.start }, end: cursor, query: at.query }
	}

	/** The entries for what's typed, with the variables as seen at the cursor and the note's properties. */
	getSuggestions(context: EditorSuggestContext): BraceSuggestion[] {
		const { editor, end, file } = context
		const at = braceQueryAt(editor.getLine(end.line), end.ch)
		if (!at) return []
		const path = file?.path ?? ''
		const evaluation = this.service.evaluate(this.service.scan(editor.getValue(), path), path)
		const own = variablesBefore(evaluation, editor.posToOffset(end))
		const cm = (editor as unknown as { cm?: EditorView }).cm
		const supplied = cm ? suppliedBraceVariables(cm) : undefined
		const frontmatter = file ? this.service.frontmatterOf(file) : undefined
		return braceSuggestions(at, {
			calculations: !at.nested,
			variables: supplied ? supplied(own) : own,
			properties: propertySources(frontmatter)
		})
	}

	/** One row: the name, and its value (or what it does) to the right, as a note's property list shows it. */
	renderSuggestion(entry: BraceSuggestion, el: HTMLElement): void {
		el.addClass('mod-complex', 'oxidian-brace-suggestion')
		el.createDiv({ cls: 'suggestion-content' }).createDiv({ cls: 'suggestion-title', text: entry.label })
		el.createDiv({ cls: 'suggestion-aux' }).createEl('small', { cls: 'oxidian-brace-suggestion-value', text: entry.detail })
	}

	/** Writes the entry over what was typed after `{{`, closing it if needed (`completeBrace`). */
	selectSuggestion(entry: BraceSuggestion): void {
		const context = this.context
		if (!context) return
		const { editor, end } = context
		const edit = completeBrace(editor.getLine(end.line), end.ch, entry)
		if (!edit) return
		editor.replaceRange(edit.insert, { line: end.line, ch: edit.from }, { line: end.line, ch: edit.to })
		editor.setCursor({ line: end.line, ch: edit.caret })
	}
}

/**
 * `{{` brings its `}}`, `}` steps over the `}` ahead, Backspace in `{{|}}` takes both pairs (`braceKey`),
 * in a note's editor and a drawing's text.
 * @param on - whether the help is on now (the Variables setting), asked on every key
 */
export function braceAutoClose(on: () => boolean): Extension {
	/** Applies `braceKey` at the main selection's line; false when it does nothing (the key then does what it always does). */
	const run = (view: EditorView, key: string, from: number, to: number): boolean => {
		const { state } = view
		// (As CodeMirror's own bracket pairing: not while an input method composes, nor in a read-only editor.)
		if (!on() || view.composing || state.readOnly || state.selection.ranges.length > 1 || from !== to) return false
		if (isInCode(state, from)) return false
		const line = state.doc.lineAt(from)
		const edit = braceKey(line.text, from - line.from, to - line.from, key)
		if (!edit) return false
		view.dispatch(lineEdit(line.from, edit, key === 'Backspace' ? 'delete.backward' : 'input.type'))
		return true
	}

	return Prec.high([
		EditorView.inputHandler.of((view, from, to, text) => (text === '{' || text === '}' ? run(view, text, from, to) : false)),
		keymap.of([
			{
				key: 'Backspace',
				run: (view) => {
					// (Vim's normal mode moves left on Backspace; only its insert mode deletes.)
					if (inVimNormalMode(view)) return false
					const { main } = view.state.selection
					return run(view, 'Backspace', main.from, main.to)
				}
			}
		])
	])
}

/**
 * Whether Obsidian's Vim mode is on in this editor and in normal mode. Vim keeps its state on the view's
 * CodeMirror 5 adapter (`view.cm.state.vim`, `@replit/codemirror-vim`), which isn't published.
 */
function inVimNormalMode(view: EditorView): boolean {
	const vim = (view as unknown as { cm?: { state?: { vim?: { insertMode?: boolean } } } }).cm?.state?.vim
	return !!vim && !vim.insertMode
}

/** What a drawing text's editor lists for `{{$`, by the editor (`supplyBraceVariables`). */
const suppliedVariables = new WeakMap<EditorView, BraceVariables>()

/**
 * The variables a `{{` in an editor reads, given those its own text assigns above the cursor (named in the
 * order assigned, valued from the text alone).
 */
export type BraceVariables = (own: BraceSource[]) => BraceSource[]

/**
 * Gives an editor what a `{{` in it reads, when its own text isn't the whole story: a drawing's text reads
 * the note's variables above the drawing and those of its earlier texts, and its own are worked out with
 * them (`drawings/markdown-editor.ts`, `drawings/text-variables.ts`).
 */
export function supplyBraceVariables(view: EditorView, variables: BraceVariables) {
	suppliedVariables.set(view, variables)
}

/** What `supplyBraceVariables` gave the editor, if anything. */
export function suppliedBraceVariables(view: EditorView): BraceVariables | undefined {
	return suppliedVariables.get(view)
}

/** A `BraceEdit` made in the line starting at `lineFrom`, as a CodeMirror transaction. */
function lineEdit(lineFrom: number, edit: BraceEdit, userEvent: string) {
	return {
		changes: { from: lineFrom + edit.from, to: lineFrom + edit.to, insert: edit.insert },
		selection: { anchor: lineFrom + edit.caret, head: lineFrom + edit.caretEnd },
		userEvent,
		scrollIntoView: true
	}
}
