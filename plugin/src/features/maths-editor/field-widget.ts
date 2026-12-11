/*
	──────────────────────────────
	   A formula as a maths field
	──────────────────────────────
	The widget that replaces one formula in Live Preview with a MathLive field, and the wiring that
	makes the field part of the note's editor: what is typed in it becomes CodeMirror changes, the
	note's undo history is the only one, and the arrow keys leave it as if it were text.

	→ KEY: the note's text is the only truth. The field writes into it (`commit`); it never keeps a
	  value the note doesn't have. When the note changes under it (undo, sync), `updateDOM` gives the
	  field the note's value and keeps the same element, so the field keeps the focus.
	→ GOTCHA: MathLive sends `input` from a `setTimeout` after the keystroke (mathlive.mjs,
	  `contentDidChange`), so the note is one task behind the field. Everything that leaves the field
	  (an arrow key out, focus going elsewhere, undo) commits first.
*/

import { redo, undo } from '@codemirror/commands'
import { EditorSelection } from '@codemirror/state'
import { EditorView, WidgetType } from '@codemirror/view'
import type { MathfieldElement } from 'mathlive'
import { formulasOf } from './formula-state'
import { formulaAt, latexRange, type Formula } from './formulas'
import { fieldLatex, minimalChange, withoutPlaceholders, writtenLatex } from './latex-edit'
import type { MathRuntime } from './mathlive-runtime'

/** The class of a formula's element in the editor. */
export const mathsClass = 'oxidian-maths'

/** What every maths widget in an editor shares. */
export interface MathsWidgetContext {
	runtime: MathRuntime
	/** On a phone: the maths keyboard shows when a field is focused. */
	phone: boolean
	/** On macOS: Cmd, not Ctrl, is the undo key. */
	mac: boolean
}

/** The user event of a field's edits: joinable like typing (`input.type`), so a run of typing is one undo step. */
export const fieldUserEvent = 'input.type.maths'

/** The editor each widget element belongs to, for `destroy` (which gets no view). */
const viewOf = new WeakMap<HTMLElement, EditorView>()

/**
 * @description The maths field inside a formula's element.
 * @param host - the widget's element
 * @returns its field, or null
 */
export const fieldIn = (host: Element): MathfieldElement | null => host.querySelector('math-field') as MathfieldElement | null

/** Whether a field holds nothing but empty boxes. */
const isEmpty = (field: MathfieldElement) => withoutPlaceholders(field.getValue('latex')).trim() === ''

/** One formula, drawn as an editable maths field. */
export class MathFieldWidget extends WidgetType {
	/**
	 * @param latex - the formula's LaTeX as the note holds it (`latexRange`)
	 * @param display - opened with `$$`
	 * @param block - a display formula with its lines to itself, drawn as a block
	 * @param selected - a selection in the note covers the whole formula
	 */
	constructor(
		readonly latex: string,
		readonly display: boolean,
		readonly block: boolean,
		readonly selected: boolean,
		private readonly context: MathsWidgetContext
	) {
		super()
	}

	eq(other: WidgetType): boolean {
		return (
			other instanceof MathFieldWidget &&
			other.latex === this.latex &&
			other.display === this.display &&
			other.block === this.block &&
			other.selected === this.selected
		)
	}

	toDOM(view: EditorView): HTMLElement {
		const doc = view.dom.ownerDocument
		const host = doc.createElement(this.block ? 'div' : 'span')
		host.className = mathsClass
		host.classList.toggle('is-display', this.display)
		host.classList.toggle('is-selected', this.selected)
		const field = this.context.runtime.createField(doc, { display: this.display, phone: this.context.phone })
		field.value = fieldLatex(this.latex)
		host.appendChild(field)
		viewOf.set(host, view)
		bindField(view, host, field, this.context)
		return host
	}

	/** Keeps the element (and the field's focus) when the formula's text changed: the note's value wins. */
	updateDOM(dom: HTMLElement, view: EditorView): boolean {
		const field = fieldIn(dom)
		if (!field || dom.tagName !== (this.block ? 'DIV' : 'SPAN') || dom.classList.contains('is-display') !== this.display) return false
		dom.classList.toggle('is-selected', this.selected)
		viewOf.set(dom, view)
		if (writtenLatex(field.getValue('latex'), this.display) !== this.latex) {
			field.setValue(fieldLatex(this.latex), { silenceNotifications: true })
			// Its undo stack now holds a past the note no longer has (Backspace after a conversion undoes in it).
			field.resetUndo()
		}
		return true
	}

	/** Events inside the field are the field's: CodeMirror neither moves its selection nor runs its keys for them. */
	ignoreEvent(): boolean {
		return true
	}

	get estimatedHeight(): number {
		return this.block ? 48 : -1
	}

	/** Undo or a deletion removed the formula while its field had the focus: the note gets it back. */
	destroy(dom: HTMLElement): void {
		const view = viewOf.get(dom)
		if (view && dom.contains(dom.ownerDocument.activeElement)) queueMicrotask(() => view.focus())
	}
}

/**
 * @description The formula an element draws, in the editor's current state.
 * @param view - the editor
 * @param host - the widget's element
 * @returns the formula, or null when the element isn't in the editor any more
 */
export function formulaOfHost(view: EditorView, host: HTMLElement): Formula | null {
	if (!host.isConnected || !view.contentDOM.contains(host)) return null
	const formulas = formulasOf(view.state)
	const pos = view.posAtDOM(host)
	return formulas.find((formula) => formula.from === pos) ?? formulaAt(formulas, pos)
}

/**
 * @description The element drawing a formula, when it is drawn.
 * @param view - the editor
 * @param formula - the formula
 * @returns the widget's element, or null (not drawn: scrolled away, or shown as text)
 */
export function hostOfFormula(view: EditorView, formula: Formula): HTMLElement | null {
	for (const host of view.contentDOM.querySelectorAll<HTMLElement>(`.${mathsClass}`)) {
		if (view.posAtDOM(host) === formula.from) return host
	}
	return null
}

/**
 * @description Writes a field's maths into the note, as one small change, if it differs.
 * @param view - the editor
 * @param host - the widget's element
 * @param field - its field
 * @returns whether the note changed
 */
export function commitField(view: EditorView, host: HTMLElement, field: MathfieldElement): boolean {
	const formula = formulaOfHost(view, host)
	if (!formula) return false
	const { doc } = view.state
	const range = latexRange(formula, doc.sliceString(formula.innerFrom, formula.innerTo))
	const before = doc.sliceString(range.from, range.to)
	const change = minimalChange(before, writtenLatex(field.getValue('latex'), formula.display), range.from)
	if (!change) return false
	view.dispatch({ changes: change, userEvent: fieldUserEvent })
	return true
}

/**
 * @description Removes a formula, delimiters and all, and puts the note's cursor where it was.
 * @param view - the editor
 * @param formula - the formula
 */
function removeFormula(view: EditorView, formula: Formula) {
	view.dispatch({
		changes: { from: formula.from, to: formula.to },
		selection: EditorSelection.cursor(formula.from),
		userEvent: 'delete.maths'
	})
	view.focus()
}

/**
 * @description Puts the note's cursor next to a formula and gives the note the focus.
 * @param view - the editor
 * @param formula - the formula being left
 * @param direction - which way the field was left (MathLive's `move-out` directions)
 */
export function leaveFormula(view: EditorView, formula: Formula, direction: 'forward' | 'backward' | 'upward' | 'downward') {
	let cursor = EditorSelection.cursor(direction === 'backward' ? formula.from : formula.to)
	if (direction === 'upward' || direction === 'downward') {
		const moved = view.moveVertically(EditorSelection.cursor(formula.from), direction === 'downward')
		// Already on the first or last line: Up and Down go to the formula's edge instead.
		cursor = moved.head === formula.from ? EditorSelection.cursor(direction === 'downward' ? formula.to : formula.from) : moved
	}
	view.dispatch({ selection: EditorSelection.create([cursor]), scrollIntoView: true, userEvent: 'select' })
	view.focus()
}

/** Whether a key event is the platform's undo (`z`) or redo (`y`, or shift with `z`). */
function historyKey(event: KeyboardEvent, mac: boolean): 'undo' | 'redo' | null {
	const mod = mac ? event.metaKey : event.ctrlKey
	if (!mod || event.altKey) return null
	const key = event.key.toLowerCase()
	if (key === 'z') return event.shiftKey ? 'redo' : 'undo'
	if (key === 'y' && !mac) return 'redo'
	return null
}

/**
 * @description Wires a field into the note's editor. Side effects: listeners on `host` for the field's
 * life: its edits become changes in the note; its undo keys run the note's history; leaving it with the
 * arrow keys puts the note's cursor beside the formula; focusing it puts the note's cursor at the formula
 * (so other features know where the cursor is); an empty field's Backspace or Delete removes the formula,
 * and so does leaving an empty inline formula.
 */
function bindField(view: EditorView, host: HTMLElement, field: MathfieldElement, context: MathsWidgetContext) {
	const currentView = () => viewOf.get(host) ?? view
	const commit = () => commitField(currentView(), host, field)
	/** The last key pressed in the field, to tell a conversion (`>=` → `\ge`) from the key's own character. */
	let lastKey = ''
	/** The last edit was a conversion: Backspace now undoes it (`converted` is cleared by any other key). */
	let converted = false

	field.addEventListener('input', (event) => {
		const { inputType, data } = event as InputEvent
		converted = inputType === 'insertText' && !!data && data !== lastKey
		commit()
		// A taller or shorter formula changes its line's height.
		currentView().requestMeasure()
	})

	field.addEventListener('move-out', (event) => {
		const editor = currentView()
		commit()
		const formula = formulaOfHost(editor, host)
		if (!formula) return
		event.preventDefault()
		leaveFormula(editor, formula, event.detail.direction)
	})

	host.addEventListener(
		'keydown',
		(event) => {
			const editor = currentView()
			// MathLive's own "Backspace after a shortcut undoes it" never fires in 0.111.4 (the snapshot taken
			// after a shortcut clears `lastOp`), so it is done here: one step back in the field's own stack,
			// which holds the typed characters (`x>=`) just before the conversion.
			const undoConversion = converted && event.key === 'Backspace' && !event.ctrlKey && !event.metaKey && !event.altKey
			converted = false
			lastKey = event.key
			const history = historyKey(event, context.mac)
			if (history) {
				event.preventDefault()
				event.stopPropagation()
				commit()
				if (history === 'undo') undo(editor)
				else redo(editor)
				return
			}
			if (undoConversion) {
				event.preventDefault()
				event.stopPropagation()
				field.executeCommand('undo')
				return
			}
			const emptied = (event.key === 'Backspace' || event.key === 'Delete') && isEmpty(field)
			if (!emptied) return
			const formula = formulaOfHost(editor, host)
			if (!formula) return
			event.preventDefault()
			event.stopPropagation()
			removeFormula(editor, formula)
		},
		{ capture: true }
	)

	host.addEventListener('focusin', () => {
		const editor = currentView()
		const formula = formulaOfHost(editor, host)
		if (!formula) return
		const { main } = editor.state.selection
		if (editor.state.selection.ranges.length === 1 && main.empty && main.head === formula.from) return
		editor.dispatch({ selection: EditorSelection.cursor(formula.from), userEvent: 'select.maths' })
	})

	host.addEventListener('focusout', (event) => {
		const editor = currentView()
		// The window losing focus (switching apps) isn't leaving the field.
		if (!host.ownerDocument.hasFocus()) return
		if (event.relatedTarget instanceof Node && host.contains(event.relatedTarget)) return
		commit()
		const formula = formulaOfHost(editor, host)
		if (formula && !formula.display && isEmpty(field)) {
			editor.dispatch({ changes: { from: formula.from, to: formula.to }, userEvent: 'delete.maths' })
		}
	})
}
