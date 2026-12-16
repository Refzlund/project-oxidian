/*
	──────────────────────────────
	   A formula as maths
	──────────────────────────────
	The widget that replaces one formula in Live Preview. It draws the formula as static maths, and
	becomes a MathLive field while it is edited (a field costs about six times as much to make:
	`scripts/measure-maths-editor.ts`). The wiring makes the field part of the note's editor: what is
	typed in it becomes CodeMirror changes, the note's undo history is the only one, and the arrow keys
	leave it as if it were text.

	→ KEY: the note's text is the only truth. The field writes into it (`commitField`) as each keystroke
	  lands; it never keeps a value the note doesn't have. Until its first edit it writes nothing: what it
	  read of the note needn't come back the same text (`contexts.ts`). When the note changes under it
	  (undo, sync, another pane), `updateDOM` gives the field the note's value in place, keeping the
	  element, its focus and its caret (as far as the new value reaches). Only where MathLive can't take a
	  value in place (below) does a new field replace it, and the new one gets the focus and the caret.
	→ KEY: the element's own listeners (keys, focus) are added once, in `toDOM`, and act on whichever
	  field is open (`HostState.binding`); a field's own listeners act only while it is the open one. (When
	  each field added listeners to the element, a field left earlier kept writing its old value.)
	→ GOTCHA: MathLive sends `input` from a `setTimeout` after the keystroke (mathlive.mjs,
	  `contentDidChange`). A change from elsewhere landing in between would give the field the note's
	  older value and lose the keystroke. So each keystroke is written from a listener on MathLive's own
	  keyboard element, added after MathLive's: it runs once MathLive has handled the key, in the same
	  task. (Not a microtask queued from an earlier listener: for events the browser sends, microtasks
	  run between listeners, which would be before MathLive's.)
	→ GOTCHA: `setValue` inserts in the field's CURRENT mode unless told: with the caret in `\text{}` it
	  turns the whole formula into text, and in LaTeX entry it empties the field. Always `mode: 'math'`.
	→ GOTCHA: `setValue` doesn't replace a formula that is an `align`, `gather` or `multline` environment:
	  MathLive keeps the environment and puts the new value in its first cell (`''` leaves it empty). So
	  after `setValue` the field is checked against what a new field holds (`runtime.fieldValue`).
	→ GOTCHA: a field draws its formula exactly as the static drawing does, but not in the same place (inline a
	  few pixels right and down; a display block's at the left, not centred). So a press on the drawing is carried
	  over to the field relative to the maths (`pointInField`) before MathLive is asked for its caret there. Asked
	  as it came, a press on a fraction's numerator put the caret at the field's start (the owner, 2026-12-16).
*/

import { redo, undo } from '@codemirror/commands'
import { EditorSelection, MapMode, type ChangeDesc } from '@codemirror/state'
import { EditorView, runScopeHandlers, WidgetType } from '@codemirror/view'
import type { MathfieldElement } from 'mathlive'
import { noteLatex, withLineStarts, writtenIn } from './contexts'
import { escapeLeavesIn } from './escape-leaves-field'
import type { FieldScope } from './field-scope'
import { floatingPopover } from './floating-field'
import { drawnRange, formulasOf } from './formula-state'
import { formulaAt, type Formula } from './formulas'
import { emptyInline, fieldLatex, minimalChange, withoutPlaceholders } from './latex-edit'
import { undrawnClass, type MathRuntime } from './mathlive-runtime'
import { spokenLatex } from './name-speech'

/** The class of a formula's element in the editor. */
export const mathsClass = 'oxidian-maths'

/**
 * The class of what another feature draws inside a formula's element after its maths: a display block's
 * answer (`variables/live-preview.ts`), which no widget in the text could show, as the block covers its lines.
 * The element keeps it when it draws its maths again or becomes a field (`showMaths`).
 */
export const afterMathsClass = 'oxidian-maths-after'

/**
 * @description Puts what shows a formula's maths (its static drawing, or its field) into its element, in place of
 * the one before, keeping what is drawn after the maths (`afterMathsClass`). Side effect: the element's children.
 * @param host - the widget's element
 * @param maths - the drawing or the field
 */
function showMaths(host: HTMLElement, maths: HTMLElement) {
	const after = [...host.children].filter((child) => child.classList.contains(afterMathsClass))
	host.replaceChildren(maths, ...after)
}

/** What every maths widget in an editor shares. */
export interface MathsWidgetContext {
	runtime: MathRuntime
	/**
	 * Whether the maths keyboard shows when a field is focused (`showsMathsKeyboard`): asked as each field
	 * is made, since a tablet whose keyboard is taken off starts needing it.
	 */
	mathsKeyboard: () => boolean
	/** On macOS: Cmd, not Ctrl, is the undo key. */
	mac: boolean
	/** Holds Obsidian's hotkeys that would change the note while a field has the focus (`field-scope.ts`). */
	scope?: FieldScope
	/**
	 * A step of this editor's own in the making of each of its fields, after the runtime's
	 * (`MathRuntime.configureField`), before the field mounts: a spreadsheet cell's editor keeps its fractions a
	 * line high (`keepFractionsLineSize`). None in a note.
	 */
	configureField?: (field: MathfieldElement) => void
}

/** The user event of a field's edits: joinable like typing (`input.type`), so a run of typing is one undo step. */
export const fieldUserEvent = 'input.type.maths'

/** An open field's state. */
interface FieldBinding {
	field: MathfieldElement
	/**
	 * The key being typed, to tell MathLive's own conversions (`>=` → `\ge`) from the key's own character:
	 * set as it goes down, '' once MathLive has reported what it did for it (`keyDone`), and '' for a
	 * shortcut (Ctrl+V). So what arrives with no key (MathLive's keyboard, a paste, a command) is never
	 * taken for a conversion.
	 */
	lastKey: string
	/** Oxidian's own conversion waiting for MathLive's report of it (`markConversion`): what it inserted. */
	conversion: string | null
	/** The last edit was a conversion: Backspace now undoes it. Cleared by any other key and by the note's value replacing the field's. */
	converted: boolean
	/**
	 * The field's value as the note last gave it (`getValue('latex')` just after), while it hasn't been
	 * edited since; null once it has. An unedited field writes nothing (`commitField`).
	 */
	given: string | null
}

/**
 * What a formula's element knows, for its listeners and for `updateDOM`. The element is a widget's in the
 * note, or a floating field's popover (`anchor` set), whose formula is found by where it starts.
 */
interface HostState {
	view: EditorView
	/** The formula's LaTeX as the note holds it. */
	latex: string
	display: boolean
	context: MathsWidgetContext
	/** Set while the formula is a field. */
	binding: FieldBinding | null
	/** A widget's formula is edited in a floating field, not in place (in a callout: see the file note). */
	floating: boolean
	/** A floating field's popover: where its formula starts in the note, kept up to date with every change. */
	anchor: number | null
}

const hostStates = new WeakMap<HTMLElement, HostState>()

/** Each open field's state, by its field (for what reaches a field from outside: `commitField`, `markConversion`). */
const bindings = new WeakMap<MathfieldElement, FieldBinding>()

/** Fields whose focus is leaving and coming back at once (`refocusField`): that isn't leaving the formula. */
const refocusing = new WeakSet<MathfieldElement>()

/**
 * @description Whether a field's focus is leaving only to come back at once (`refocusField`), which isn't
 * leaving the formula.
 * @param field - the field
 */
export const isRefocusing = (field: MathfieldElement): boolean => refocusing.has(field)

/** The open floating field's popover in each editor (one at a time). */
const floatingHosts = new WeakMap<EditorView, HTMLElement>()

/**
 * @description The popover of an editor's open floating field (`floating-field.ts`), outside the editor's element, or
 * null. An editor that ends when the focus leaves it counts the focus in it as its own (a drawing's text).
 * @param view - the editor
 */
export const floatingPopoverOf = (view: EditorView): HTMLElement | null => floatingHosts.get(view) ?? null

/** MathLive's keyboard elements already listened to (a field mounted again gets a new one). */
const boundSinks = new WeakSet<Element>()

/**
 * @description The maths field inside a formula's element, while it is being edited.
 * @param host - the widget's element
 * @returns its field, or null (the formula is drawn statically)
 */
export const fieldIn = (host: Element): MathfieldElement | null => host.querySelector('math-field') as MathfieldElement | null

/**
 * @description Where a formula's field is: its editor (a note's, or a spreadsheet cell's), and where its formula
 * starts in it. Null for a field that is no formula's (one another plugin made), or whose formula is gone.
 * @param field - the field
 */
export function fieldPlace(field: MathfieldElement): { view: EditorView; position: number } | null {
	const host = field.parentElement
	const state = host ? hostStates.get(host) : undefined
	const formula = host && state ? formulaOfHost(state.view, host) : null
	return state && formula ? { view: state.view, position: formula.from } : null
}

/** Keys that only modify another (Shift before a capital): pressed alone they type nothing. */
const modifierKeys = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'OS', 'CapsLock', 'Fn', 'FnLock', 'Hyper', 'Super', 'Symbol', 'SymbolLock'])

/**
 * @description Whether a key event's key is a modifier pressed alone, which neither ends a conversion's
 * chance to be undone nor a word being typed.
 * @param key - the event's `key`
 */
export const isModifierKey = (key: string): boolean => modifierKeys.has(key)

/**
 * @description Whether a key is a shortcut (with Ctrl, Cmd or Alt) rather than a character typed. AltGr,
 * which types characters on most European keyboards (a Danish `{` or `$`), reaches a browser on Windows
 * as Ctrl and Alt together, so that pair is a character.
 * @param event - the key's event
 */
export function isShortcut(event: KeyboardEvent): boolean {
	const altGr = (event.ctrlKey && event.altKey) || event.getModifierState?.('AltGraph')
	return (event.ctrlKey || event.metaKey || event.altKey) && !altGr
}

/** Whether a field holds nothing but empty boxes. */
const isEmpty = (field: MathfieldElement) => withoutPlaceholders(field.getValue('latex')).trim() === ''

/** One formula, drawn as maths: static, or a field while edited. */
export class MathsWidget extends WidgetType {
	/**
	 * @param latex - the formula's LaTeX as the note holds it (`noteLatex`)
	 * @param display - opened with `$$`
	 * @param block - a display formula with its lines to itself, drawn as a block
	 * @param selected - a selection in the note covers the whole formula
	 * @param readOnly - the note can't be edited (`EditorState.readOnly`)
	 * @param floating - edited in a floating field, not in place (a formula in a callout)
	 */
	constructor(
		readonly latex: string,
		readonly display: boolean,
		readonly block: boolean,
		readonly selected: boolean,
		readonly readOnly: boolean,
		private readonly context: MathsWidgetContext,
		readonly floating = false
	) {
		super()
	}

	eq(other: WidgetType): boolean {
		return (
			other instanceof MathsWidget &&
			other.latex === this.latex &&
			other.display === this.display &&
			other.block === this.block &&
			other.selected === this.selected &&
			other.readOnly === this.readOnly &&
			other.floating === this.floating
		)
	}

	toDOM(view: EditorView): HTMLElement {
		const doc = view.dom.ownerDocument
		const host: HTMLElement = doc.createElement(this.block ? 'div' : 'span')
		host.className = mathsClass
		host.classList.toggle('is-display', this.display)
		host.classList.toggle('is-selected', this.selected)
		hostStates.set(host, { view, latex: this.latex, display: this.display, context: this.context, binding: null, floating: this.floating, anchor: null })
		host.appendChild(drawnStatic(this.context.runtime, doc, this.latex, this.display))
		listenToHost(host)
		return host
	}

	/** Keeps the element (and an open field's focus) when the formula's text changed: the note's value wins. */
	updateDOM(dom: HTMLElement, view: EditorView): boolean {
		const state = hostStates.get(dom)
		if (!state || dom.tagName !== (this.block ? 'DIV' : 'SPAN') || state.display !== this.display) return false
		dom.classList.toggle('is-selected', this.selected)
		const changed = state.latex !== this.latex
		Object.assign(state, { view, latex: this.latex, context: this.context, floating: this.floating })
		const binding = state.binding
		if (binding) {
			binding.field.readOnly = this.readOnly
			if (writtenIn(view, binding.field.getValue('latex'), this.display) !== this.latex) giveNoteValue(dom, state, binding)
		} else if (changed) {
			showMaths(dom, drawnStatic(this.context.runtime, dom.ownerDocument, this.latex, this.display))
		}
		return true
	}

	/** Events inside the formula are its own: CodeMirror neither moves its selection nor runs its keys for them. */
	ignoreEvent(): boolean {
		return true
	}

	get estimatedHeight(): number {
		return this.block ? 48 : -1
	}

	/**
	 * Undo or a deletion removed the formula while its field had the focus: the note gets it back, and
	 * Obsidian its hotkeys (a browser sends no `focusout` for a removed element).
	 */
	destroy(dom: HTMLElement): void {
		const state = hostStates.get(dom)
		if (!state || !dom.contains(dom.ownerDocument.activeElement)) return
		state.context.scope?.leave()
		queueMicrotask(() => state.view.focus())
	}
}

/**
 * @description Gives an open field the note's value (`state.latex`), keeping its caret where it was (or
 * at the end of a shorter value). Side effects: the field's value; when MathLive keeps its old formula's
 * environment (see the file note), a new field in its place, which takes the focus if the old one had it.
 * @param host - the widget's element
 * @param state - its state, with the note's value
 * @param binding - the open field
 */
function giveNoteValue(host: HTMLElement, state: HostState, binding: FieldBinding) {
	const value = fieldLatex(state.latex)
	const position = binding.field.position
	binding.field.setValue(value, { silenceNotifications: true, mode: 'math' })
	// A conversion made before the note's value replaced the field's is no longer the last edit.
	binding.converted = false
	binding.given = binding.field.getValue('latex')
	let field = binding.field
	if (field.getValue('latex') !== state.context.runtime.fieldValue(value)) {
		const focused = field.hasFocus()
		field = state.context.runtime.createField(host.ownerDocument, { display: state.display, phone: state.context.mathsKeyboard(), readOnly: field.readOnly })
		state.context.configureField?.(field)
		field.value = value
		state.binding = bindField(host, field)
		showMaths(host, field)
		// Not now: focusing puts the note's cursor at the formula (a transaction), and this runs inside the
		// editor's own update, where a transaction isn't allowed.
		if (focused) queueMicrotask(() => field.isConnected && field.focus())
	}
	field.position = Math.min(position, field.lastOffset)
}

/**
 * @description The formula an element draws, in the editor's current state.
 * @param view - the editor
 * @param host - the widget's element
 * @returns the formula, or null when the element isn't in the editor any more
 */
export function formulaOfHost(view: EditorView, host: HTMLElement): Formula | null {
	const anchor = hostStates.get(host)?.anchor ?? null
	if (anchor !== null) return formulasOf(view.state).find((formula) => formula.from === anchor) ?? null
	if (!host.isConnected || !view.contentDOM.contains(host)) return null
	const formulas = formulasOf(view.state)
	const pos = view.posAtDOM(host)
	return formulas.find((formula) => drawnRange(view.state.doc, formula).from === pos) ?? formulaAt(formulas, pos)
}

/**
 * @description The element drawing a formula, when it is drawn.
 * @param view - the editor
 * @param formula - the formula
 * @returns the widget's element, or null (not drawn: scrolled away, shown as text, or left to Obsidian)
 */
export function hostOfFormula(view: EditorView, formula: Formula): HTMLElement | null {
	for (const host of view.contentDOM.querySelectorAll<HTMLElement>(`.${mathsClass}`)) {
		if (view.posAtDOM(host) === drawnRange(view.state.doc, formula).from) return host
	}
	return null
}

/** A point in the viewport, as a press gives it (`clientX`, `clientY`). */
type ViewportPoint = { x: number; y: number }

/**
 * @description The box of the maths MathLive draws, in a formula's static drawing or in its field: its `.ML__latex`
 * element, the box MathLive's `getOffsetFromPoint` measures a point against.
 * @param root - the drawing, or the field's shadow root
 * @returns the box in the viewport, or null when there is none (a formula MathLive couldn't draw shows as text)
 */
function mathsBox(root: ParentNode): DOMRect | null {
	return root.querySelector('.ML__latex')?.getBoundingClientRect() ?? null
}

/**
 * @description Where a press on a formula's drawing falls in the field that took the drawing's place: the same spot
 * of the maths. MathLive draws the formula alike in both, glyph for glyph, but the field's maths lies elsewhere: an
 * inline field's own padding moves it right and its taller box moves the line down, and a display field's maths
 * starts at the left where the drawing is centred (measured in Obsidian 1.15.1). Asked as it came, the press meant
 * another part of the formula, or a point off it, which MathLive 0.111.4's `getOffsetFromPoint` answers with the
 * start (left of the maths, or more than 8 px above it: the top of a full-size fraction's numerator) or the end
 * (right of it, or more than 8 px below).
 * @param at - the press
 * @param drawn - the drawing's maths box as it was pressed (`mathsBox`), or null when there was none
 * @param field - the field in its place, drawn (focusing it draws it at once: MathLive's `onFocus`)
 * @returns the point to ask the field for; the press itself when either box is missing
 */
function pointInField(at: ViewportPoint, drawn: DOMRect | null, field: MathfieldElement): ViewportPoint {
	const shown = field.shadowRoot ? mathsBox(field.shadowRoot) : null
	if (!drawn || !shown) return at
	return { x: shown.left + at.x - drawn.left, y: shown.top + at.y - drawn.top }
}

/**
 * @description Makes a formula's element a field (if it isn't one) and puts the focus in it; in a window
 * where fields don't work (`MathRuntime.editsIn`), shows its LaTeX for editing as text instead.
 * @param pressed - the widget's element (as pressed: moving the note's cursor may draw the formula in a new one)
 * @param at - where the caret goes: the start, the end, an offset in the field (clamped to it), or the
 *   point pressed (viewport coordinates): on the drawing, the caret goes to the same spot of the maths in the
 *   field that replaces it (`pointInField`)
 * @returns whether the formula is now being edited: a field took the focus, or its LaTeX shows with the
 *   note's cursor in it (never in a read-only note). The field may be in a new element, not `pressed`: find it by
 *   its focus (`fieldTarget`).
 */
export function openField(pressed: HTMLElement, at: 'start' | 'end' | number | ViewportPoint): boolean {
	const pressedState = hostStates.get(pressed)
	if (!pressedState || pressedState.view.state.readOnly) return false
	const { view } = pressedState
	if (!pressedState.context.runtime.editsIn(pressed.ownerDocument)) return editAsText(view, pressed, at === 'end' ? 'end' : 'start')
	if (pressedState.floating) return openFloatingField(pressed, pressedState, typeof at === 'object' ? 'end' : at)
	// A press on the drawing is measured on it before anything moves. The drawing is the element's first child
	// (`showMaths`), before a display block's answer.
	const drawing = !pressedState.binding && typeof at === 'object' ? pressed.firstElementChild : null
	const drawn = drawing ? mathsBox(drawing) : null

	// The note's cursor first, while the note still has the focus: the field takes it at once
	// (`focusAtOnce`), and a transaction with the note unfocused would close a callout over its formula
	// (Obsidian's Live Preview draws a callout as one widget then). It closes at the next change instead.
	// → GOTCHA: moving the cursor can draw the formula anew, in a new element: one that starts its line is, when the
	//   line becomes the active one (Obsidian's `cm-active`, CodeMirror's `highlightActiveLine`). So the field goes
	//   into the element drawing the formula after the move. Made before it, the field went with the old element, and
	//   a press on such a formula, the cursor on another line, opened nothing (2026-12-16).
	const formula = formulaOfHost(view, pressed)
	cursorToFormula(view, pressed)
	const host = pressed.isConnected ? pressed : formula && hostOfFormula(view, formula)
	const state = host && hostStates.get(host)
	if (!host || !state) return false

	let field = state.binding?.field
	if (!field) {
		const { runtime, mathsKeyboard, configureField } = state.context
		field = runtime.createField(host.ownerDocument, { display: state.display, phone: mathsKeyboard(), readOnly: false })
		configureField?.(field)
		field.value = fieldLatex(state.latex)
		showMaths(host, field)
		state.binding = bindField(host, field)
	}
	field.focus()
	if (at === 'start') field.position = 0
	else if (at === 'end') field.position = field.lastOffset
	else if (typeof at === 'number') field.position = Math.min(at, field.lastOffset)
	else {
		const point = pointInField(at, drawn, field)
		field.position = field.getOffsetFromPoint(point.x, point.y)
	}
	return true
}

/**
 * @description Shows a formula's LaTeX for editing as text, as Obsidian's own Live Preview does: the note's
 * cursor goes into it, which makes it step aside (`live-preview.ts`), and the note gets the focus. A new
 * inline formula's `{}` is selected, to be typed over. Side effects: the selection, the focus.
 * @param view - the editor
 * @param host - the formula's element
 * @param edge - which end of the LaTeX the cursor goes to
 * @returns whether the formula was found
 */
function editAsText(view: EditorView, host: HTMLElement, edge: 'start' | 'end'): boolean {
	const formula = formulaOfHost(view, host)
	if (!formula) return false
	const { from, to, latex } = noteLatex(view.state.doc, formula)
	const selection = latex === emptyInline ? EditorSelection.range(from, to) : EditorSelection.cursor(edge === 'end' ? to : from)
	view.dispatch({ selection, scrollIntoView: true, userEvent: 'select.maths' })
	view.focus()
	return true
}

/** A field being edited, and its caret: where something chosen elsewhere (the palette) goes. */
export interface FieldTarget {
	/** The formula's element (a floating field's popover, for a formula in a callout). */
	host: HTMLElement
	/** The caret's offset in its field. */
	position: number
	/**
	 * Where a floating field's formula starts in the note, null for a field in place. The popover goes when
	 * its field loses the focus, and the callout closes over the formula, so it is reopened from here.
	 */
	anchor: number | null
}

/**
 * @description The field with the focus in an editor, and its caret, kept for an insertion that comes
 * after the focus has moved on (the palette's search).
 * @param view - the editor
 * @returns the field's element and caret, or null when no field of this editor has the focus
 */
export function fieldTarget(view: EditorView): FieldTarget | null {
	const floating = floatingHosts.get(view)
	for (const host of [...(floating ? [floating] : []), ...view.contentDOM.querySelectorAll<HTMLElement>(`.${mathsClass}`)]) {
		const state = hostStates.get(host)
		const field = state?.binding?.field
		if (field?.hasFocus()) return { host, position: field.position, anchor: state?.anchor ?? null }
	}
	return null
}

/**
 * @description Marks a conversion of `conversions.ts`'s own in a field as one (a word's, and `*`, `!=` and
 * `<-`), so Backspace right after it undoes it, as after MathLive's own: a word the pause converts has no
 * key to tell it apart by. The others' keys do reach `lastKey` (this file's keydown listener is a capture
 * listener on the widget's element, so it runs before the conversions' own on the field), but only until
 * that key's `keyup` task (`keyDone`); MathLive reports the insertion in a task of its own, and when keys
 * come fast the `keyup` can run first. It did for the arrow's space, so Backspace deleted the arrow. The
 * mark doesn't depend on that order. It counts once MathLive reports inserting `latex` (its `input`, sent later).
 * @param field - the field (a field outside a note has nothing to mark)
 * @param latex - what the conversion inserted, as given to `insert`
 */
export function markConversion(field: MathfieldElement, latex: string) {
	const binding = bindings.get(field)
	if (binding) binding.conversion = latex
}

/**
 * @description Runs a blur and focus of a field's own input that isn't leaving the formula: the phone's
 * switch to its system keyboard, which opens only for an input that gets the focus. Without it, the blur
 * would write the field into the note, close it, and remove an inline formula still empty.
 * @param field - the field
 * @param refocus - blurs and focuses the field's input, at once
 */
export function refocusField(field: MathfieldElement, refocus: () => void) {
	refocusing.add(field)
	// `finally`: a refocus that threw must not leave the field unable to be left.
	try {
		refocus()
	} finally {
		refocusing.delete(field)
	}
}

/**
 * @description Opens a formula's floating field: a popover under its static drawing, outside the note's
 * editor, with a field of its own (see `floating-field.ts`). An open one in the same editor closes first.
 * @param host - the formula's element in the note
 * @param state - its state (`floating`)
 * @param at - where the caret goes in the field
 * @returns whether a field took the focus
 */
function openFloatingField(host: HTMLElement, state: HostState, at: 'start' | 'end' | number): boolean {
	const { view } = state
	const formula = formulaOfHost(view, host)
	if (!formula) return false
	closeFloatingField(view)
	const popover = floatingPopover(host)
	hostStates.set(popover, { ...state, binding: null, floating: false, anchor: formula.from })
	listenToHost(popover)
	// Its padding isn't focusable: a press there keeps the focus in the field.
	popover.addEventListener('mousedown', (event) => {
		if (event.target === popover) event.preventDefault()
	})
	floatingHosts.set(view, popover)
	return openField(popover, at)
}

/**
 * @description Closes an editor's floating field, if one is open: its popover goes, and listeners still
 * holding it do nothing (`formulaOfHost` finds no formula for it).
 * @param view - the editor
 */
export function closeFloatingField(view: EditorView) {
	const popover = floatingHosts.get(view)
	if (!popover) return
	floatingHosts.delete(view)
	const state = hostStates.get(popover)
	// Closed with the focus in it (undo took its formula, a synced delete, the setting turned off): a
	// browser sends no `focusout` for a removed element, so Obsidian's hotkeys are given back here.
	if (state?.binding?.field.hasFocus()) state.context.scope?.leave()
	if (state) Object.assign(state, { binding: null, anchor: null })
	popover.remove()
}

/**
 * @description Keeps an editor's floating field with its formula through a change to the note, as
 * `updateDOM` does for a field in place: the field's anchor follows the edit, the field gets the note's
 * value when it differs (undo, sync), and read-only with the note. A formula that is gone (deleted, undone)
 * closes it, giving the note the focus.
 * @param view - the editor, after the update
 * @param changes - the update's changes
 */
export function followFloatingField(view: EditorView, changes: ChangeDesc) {
	const popover = floatingHosts.get(view)
	const state = popover && hostStates.get(popover)
	if (!popover || !state?.binding || state.anchor === null) return
	// Gone when its first character (the opening `$`) is: a formula moving into its place isn't it.
	const anchor = changes.mapPos(state.anchor, 1, MapMode.TrackAfter)
	state.anchor = anchor
	const formula = anchor === null ? null : formulaOfHost(view, popover)
	if (!formula) {
		closeFloatingField(view)
		// The field had the focus (focus going elsewhere closes it first). Not now: focusing dispatches,
		// and this runs inside the editor's update.
		queueMicrotask(() => view.focus())
		return
	}
	state.latex = noteLatex(view.state.doc, formula).latex
	const { binding } = state
	binding.field.readOnly = view.state.readOnly
	// Only a change to the note brings a value of its own. An update that changed nothing (CodeMirror's for a
	// focus change, 10 ms after it) found the field ahead of the note: what was just put in it (a palette pick)
	// reaches the note with MathLive's `input`, which comes from a timer. Given the note's value then, it was lost.
	if (changes.empty) return
	if (writtenIn(view, binding.field.getValue('latex'), state.display) !== state.latex) giveNoteValue(popover, state, binding)
}

/**
 * @description Puts the note's cursor at the start of the formula whose field has the focus, so other
 * features (the formatting bar, Variables) know where it is. Side effect: a selection-only transaction.
 */
function cursorToFormula(view: EditorView, host: HTMLElement) {
	const formula = formulaOfHost(view, host)
	if (!formula) return
	const { main, ranges } = view.state.selection
	if (ranges.length === 1 && main.empty && main.head === formula.from) return
	view.dispatch({ selection: EditorSelection.cursor(formula.from), userEvent: 'select.maths' })
}

/** Draws a formula statically again once its field has lost the focus (after it was written into the note). */
function closeField(host: HTMLElement) {
	const state = hostStates.get(host)
	if (!state?.binding || !host.isConnected || host.contains(host.ownerDocument.activeElement)) return
	if (state.anchor !== null) return closeFloatingField(state.view)
	state.binding = null
	showMaths(host, drawnStatic(state.context.runtime, host.ownerDocument, state.latex, state.display))
}

/**
 * @description A formula drawn where no field is open, labelled with what a screen reader hears of it
 * (`spokenLatex`): MathLive's static drawing is a heap of spans, read out letter by letter. One MathLive
 * couldn't draw (`undrawnClass`) is its LaTeX as text, read as it is.
 * @param runtime - MathLive
 * @param doc - the document it goes in
 * @param latex - the formula
 * @param display - whether it is display maths
 */
function drawnStatic(runtime: MathRuntime, doc: Document, latex: string, display: boolean): HTMLElement {
	const drawn = runtime.renderStatic(doc, latex, display)
	if (drawn.classList.contains(undrawnClass)) return drawn
	drawn.setAttribute('role', 'math')
	drawn.setAttribute('aria-label', spokenLatex(runtime, latex))
	return drawn
}

/**
 * @description Writes a field's maths into the note, as one small change, if it differs: once the field
 * has been edited. An unedited field writes nothing, since what it read needn't come back the same text
 * (`contexts.ts`).
 * @param view - the editor
 * @param host - the widget's element
 * @param field - its field
 * @returns whether the note changed (never in a read-only note)
 */
export function commitField(view: EditorView, host: HTMLElement, field: MathfieldElement): boolean {
	if (view.state.readOnly) return false
	const formula = formulaOfHost(view, host)
	if (!formula) return false
	const value = field.getValue('latex')
	const binding = bindings.get(field)
	if (binding && binding.given !== null) {
		if (value === binding.given) return false
		// Edited: from now on even a value equal to the one given is written (the note holds the edit).
		binding.given = null
	}
	const { doc } = view.state
	const range = noteLatex(doc, formula)
	const before = doc.sliceString(range.from, range.to)
	const written = withLineStarts(writtenIn(view, value, formula.display), range.lineStart)
	const change = minimalChange(before, written, range.from)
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
	if (view.state.readOnly) return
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
	// The focus first: Obsidian keeps a callout open only for a focused editor's selection (a floating
	// field's formula, in one: `floating-field.ts`).
	// → GOTCHA: focusing the note sends the field's `focusout` at once, which writes the field into the
	//   note or deletes an emptied inline formula. Both change the note inside the formula only, so its
	//   start stays and its end moves by what the note's length did; the cursor is worked out after.
	const length = view.state.doc.length
	view.focus()
	const from = formula.from
	const to = formula.to + view.state.doc.length - length
	let cursor = EditorSelection.cursor(direction === 'backward' ? from : to)
	if (direction === 'upward' || direction === 'downward') {
		const moved = view.moveVertically(EditorSelection.cursor(from), direction === 'downward')
		// Already on the first or last line: Up and Down go to the formula's edge instead.
		cursor = moved.head === from ? EditorSelection.cursor(direction === 'downward' ? to : from) : moved
	}
	view.dispatch({ selection: EditorSelection.create([cursor]), scrollIntoView: true, userEvent: 'select' })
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
 * @description Runs the note's own undo or redo, as its key would in the note: the note's keys first (in a
 * synced note, undo is the shared history's: sync's `editor-binding.ts`, `Prec.highest`), else CodeMirror's.
 * Side effect: the note.
 * @param view - the editor
 * @param event - the undo or redo key (`historyKey` reads it so)
 * @param history - which of the two it is
 */
function runNoteHistory(view: EditorView, event: KeyboardEvent, history: 'undo' | 'redo') {
	if (runScopeHandlers(view, event, 'editor')) return
	if (history === 'undo') undo(view)
	else redo(view)
}

/**
 * @description Undoes the note's last step, as its undo key would (`runNoteHistory`), for an edit that takes
 * back the one before it. Side effect: the note.
 * @param view - the editor
 * @param mac - on macOS, Cmd is the undo key's modifier, not Ctrl
 */
export function undoInNote(view: EditorView, mac: boolean) {
	const KeyboardEventOf = view.dom.ownerDocument.defaultView?.KeyboardEvent ?? KeyboardEvent
	runNoteHistory(view, new KeyboardEventOf('keydown', { key: 'z', code: 'KeyZ', ctrlKey: !mac, metaKey: mac }), 'undo')
}

/**
 * @description The element's listeners, for its whole life (see the file note), each acting on the open
 * field if there is one. A press on static maths opens the field there. In a field: its undo keys run
 * the note's own undo keys (so a synced note's shared history is used); Backspace right after a
 * conversion undoes it; an empty field's Backspace or Delete removes the formula; focusing it puts the
 * note's cursor at the formula (so other features know where the cursor is); leaving it writes it into
 * the note, removes an emptied inline formula, and draws the formula statically again.
 * @param host - the widget's element
 */
function listenToHost(host: HTMLElement) {
	const hostState = () => hostStates.get(host)!

	host.addEventListener('mousedown', (event) => {
		if (hostState().binding || event.button !== 0) return
		if (openField(host, { x: event.clientX, y: event.clientY })) event.preventDefault()
	})

	host.addEventListener(
		'keydown',
		(event) => {
			const { binding, view: editor, context } = hostState()
			// Shift on its way to a character: the character's key is the one that counts.
			if (!binding || isModifierKey(event.key)) return
			const { field } = binding
			// MathLive's own "Backspace after a shortcut undoes it" never fires in 0.111.4 (the snapshot taken
			// after a shortcut clears `lastOp`), so it is done here: one step back in the field's own stack,
			// which holds the typed characters (`x>=`) just before the conversion. Only one step is ever taken,
			// right after a conversion, so the stack's older past (before the note's value last replaced the
			// field's) is never reached and needs no reset.
			const undoConversion = binding.converted && event.key === 'Backspace' && !event.ctrlKey && !event.metaKey && !event.altKey
			binding.converted = false
			// A shortcut types nothing: what it brings (Ctrl+V's paste) isn't its key's character.
			// Nor does a key named rather than typed (`Enter`, and an Android keyboard's or an IME's
			// `Unidentified` and `Process`, whose character comes only with the input).
			binding.lastKey = isShortcut(event) || [...event.key].length !== 1 ? '' : event.key
			const history = historyKey(event, context.mac)
			if (history) {
				event.preventDefault()
				event.stopPropagation()
				commitField(editor, host, field)
				runNoteHistory(editor, event, history)
				return
			}
			if (undoConversion && !editor.state.readOnly) {
				event.preventDefault()
				event.stopPropagation()
				field.executeCommand('undo')
				return
			}
			// Not in LaTeX entry: what is typed after `\` is in the field, but its value leaves it out (`\do`
			// typed in a new formula reads as empty), and the key is the entry's, to delete one of its letters.
			const emptied = (event.key === 'Backspace' || event.key === 'Delete') && field.mode !== 'latex' && isEmpty(field)
			if (!emptied) return
			const formula = formulaOfHost(editor, host)
			if (!formula) return
			event.preventDefault()
			event.stopPropagation()
			removeFormula(editor, formula)
		},
		{ capture: true }
	)

	// The field focused (also some other way: MathLive's own click handling, Tab from elsewhere): the note's
	// cursor goes to the formula, and the field's keys are its own.
	host.addEventListener('focusin', () => {
		const { binding, view, context } = hostState()
		if (!binding) return
		cursorToFormula(view, host)
		context.scope?.enter()
	})

	host.addEventListener('focusout', (event) => {
		const { binding, view: editor, context } = hostState()
		if (!binding) return
		// A field replaced by a new one (see `giveNoteValue`) losing the focus isn't the formula being left.
		if (event.target instanceof Element && event.target.localName === 'math-field' && event.target !== binding.field) return
		// The window losing focus (switching apps) isn't leaving the field, nor is the phone's switch to
		// its system keyboard, which blurs the field to focus it again (`refocusField`).
		if (!host.ownerDocument.hasFocus() || refocusing.has(binding.field)) return
		if (event.relatedTarget instanceof Node && host.contains(event.relatedTarget)) return
		context.scope?.leave()
		commitField(editor, host, binding.field)
		const formula = formulaOfHost(editor, host)
		if (formula && !formula.display && isEmpty(binding.field) && !editor.state.readOnly) {
			editor.dispatch({ changes: { from: formula.from, to: formula.to }, userEvent: 'delete.maths' })
			return
		}
		// Once the focus has settled (MathLive's own blur handling is still running).
		queueMicrotask(() => closeField(host))
	})
}

/**
 * @description Wires a field into the note's editor, for as long as it is the formula's open field.
 * Side effects: the field's listeners. Each keystroke is written into the note, and so is what reaches
 * the field another way (the phone's maths keyboard, commands); leaving it with the arrow keys, or with
 * Escape where Escape leaves, puts the note's cursor beside the formula.
 * @param host - the widget's element
 * @param field - the new field
 * @returns the field's state, for `HostState.binding`
 */
function bindField(host: HTMLElement, field: MathfieldElement): FieldBinding {
	const binding: FieldBinding = { field, lastKey: '', conversion: null, converted: false, given: field.getValue('latex') }
	bindings.set(field, binding)
	const hostState = () => hostStates.get(host)!
	/** A field replaced or closed since keeps its listeners, which must then do nothing. */
	const isOpen = () => hostState().binding === binding
	const commit = () => isOpen() && commitField(hostState().view, host, field)
	/**
	 * A key let go: MathLive has handled it, and its report of what it did (`input`, from a `setTimeout`
	 * queued as it handled the key) comes before a `setTimeout` queued now. After that, the key is done.
	 */
	const keyDone = (event: Event) => {
		const { key } = event as KeyboardEvent
		setTimeout(() => {
			if (binding.lastKey === key) binding.lastKey = ''
		}, 0)
	}

	// Written once MathLive has handled each keystroke, in the same task (see the file note).
	const listenToSink = () => {
		const sink = field.shadowRoot?.querySelector('.ML__keyboard-sink')
		if (!sink || boundSinks.has(sink)) return
		boundSinks.add(sink)
		for (const type of ['keydown', 'input', 'compositionend', 'paste', 'cut']) sink.addEventListener(type, commit)
		sink.addEventListener('keyup', keyDone)
	}
	listenToSink()
	field.addEventListener('mount', listenToSink)

	field.addEventListener('input', (event) => {
		if (!isOpen()) return
		const { inputType, data } = event as InputEvent
		// Oxidian's conversion (`markConversion`), or a key whose own character isn't what MathLive inserted
		// for it (its conversions). What no key typed has no `lastKey` (see `FieldBinding`).
		// → GOTCHA: MathLive 0.111.4 reports an insertion it has no text for with its `inputType` as `data`
		//   (`contentDidChange`, a Safari workaround): its own conversions (`>=` → `\ge`) so, and every letter
		//   typed in LaTeX entry too. In the entry a key types itself, never a conversion; read as one, the next
		//   Backspace undid it (the owner's `\do`: an older state of the field came back, the entry gone).
		const marked = binding.conversion !== null && data === binding.conversion
		if (marked) binding.conversion = null
		const typedItself = field.mode === 'latex'
		binding.converted = inputType === 'insertText' && !!data && !typedItself && (marked || (binding.lastKey !== '' && data !== binding.lastKey))
		// Changes that didn't come through the keyboard (the phone's maths keyboard, commands) arrive only here.
		commit()
		// A taller or shorter formula changes its line's height.
		hostState().view.requestMeasure()
	})

	field.addEventListener('move-out', (event) => {
		if (!isOpen()) return
		const editor = hostState().view
		commit()
		const formula = formulaOfHost(editor, host)
		if (!formula) return
		event.preventDefault()
		leaveFormula(editor, formula, event.detail.direction)
	})

	// Escape leaves a floating field for the note, after the formula, and a field in place where its editor, or
	// one it sits in, asks for that (`escapeLeavesIn`: a drawing's text). (In LaTeX entry it is MathLive's, which
	// ends the entry; in a note's field in place, MathLive's too: it starts LaTeX entry.)
	// → GOTCHA: heard on the field, not on the widget's element around it, whose listener runs before every
	//   listener on the field. Stopped there, the key never reached the word conversions (`conversions.ts`, on
	//   the field since it was made, so before this one), and the last word (`cm` in `2 in in cm`) ended only
	//   if the focus then moved out of the field.
	field.addEventListener(
		'keydown',
		(event) => {
			if (!isOpen() || event.key !== 'Escape' || field.mode === 'latex') return
			const { view: editor, anchor } = hostState()
			if (anchor === null && !escapeLeavesIn(editor)) return
			event.preventDefault()
			event.stopPropagation()
			// The word the key ended (a conversion) isn't in the note yet: stopped here, the key never reaches the
			// keyboard's listener that writes each keystroke.
			commit()
			const formula = formulaOfHost(editor, host)
			if (formula) leaveFormula(editor, formula, 'forward')
			closeFloatingField(editor)
		},
		{ capture: true }
	)

	return binding
}
