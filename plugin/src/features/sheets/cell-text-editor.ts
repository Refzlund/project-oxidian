/*
	──────────────────────────────
	   The editor a cell is typed in
	──────────────────────────────
	The cell's editor and the formula bar are CodeMirror editors of the sheet's own (`FormulaInput.svelte` puts
	one on the page), so that maths can be drawn as maths among the text while it is typed, as a note's Live
	Preview draws it (`cell-maths-spans.ts`, the maths editor's `mathsEditorExtension`). The edit itself is the
	session's (`SheetSession.editing`: its text, caret and mode), as it was with the textarea: every feature
	that helps while typing works on that (`editor-assist.svelte.ts`, `grid-input.ts`), and this editor only
	shows it and reports what was typed (`CellTextHost`).

	→ KEY: the sheet's keys come first. Its keydown handler is a `Prec.highest` DOM handler, which runs before
	  every keymap (CodeMirror runs all keymaps from one `Prec.default` handler: @codemirror/view 6.43,
	  `handleKeyEvents`), so Enter, Tab, Escape and the arrows commit or pick as in Sheets before any binding
	  here or in the maths editor sees them. What the sheet leaves (the caret's own moves, Backspace, undo) is
	  CodeMirror's.
	→ KEY: keys inside a maths field never reach that handler (CodeMirror drops events inside a widget that
	  ignores them, as the maths widget does). The sheet takes the few a cell needs on their way down to the
	  field (`listenToFields`): Enter commits, Escape drops the edit, Tab out of the last box commits and moves
	  on, Up and Down stay in the formula, and the maths keyboard's ⏎ commits. However an edit ends, a field with
	  the focus is left for the text first, which writes it there (`leaveField`, run by the session as any edit
	  ends: `SheetSession.beforeEditEnds`). ← and → past an end, and the maths keyboard's arrows, are the maths
	  editor's: the caret goes beside the formula, which stays drawn. A press on a formula opens its field there.
	→ KEY: undo while typing is this editor's history, for text and maths alike (a field's undo keys run the
	  editor's own: `field-widget.ts`, `runNoteHistory`). Changes the session makes (a picked cell, a chosen
	  function, Ctrl+B) come in as one step each (`show`), so Ctrl+Z takes them back too, which the textarea
	  could not (setting its value wiped its history).
	→ GOTCHA: the session's text is not shown while an input method composes (`view.composing`): a change under a
	  composition breaks it. A change the session made meanwhile is lost to the composition's text when it ends
	  (nothing the sheet does to the text runs while typing is composed, but a press picking a cell could).
	  The sheet's own changes (`apply`: a pick from a list, the phone row's `=`) go in at once, as the textarea's
	  did: they are the user's own act, made between a composition's keys.
	→ GOTCHA: CodeMirror holds every line break as `\n`: a cell whose text came with `\r\n` (a CSV from Windows)
	  would hold more characters than the editor, and every offset past the first break would point elsewhere
	  (or outside the text: CodeMirror throws). The session takes such a cell's text with `\n` as its edit begins
	  (`SheetSession.startEdit`); the editor shows any other text the same way (`withLineFeeds`).
	→ KEY: maths is the maths editor's own (`cellMathsExtension`), its formulas found by the sheet's rules
	  (`cellMathsSpans`, the maths editor's `formulaSource`) and never by a note's parser. Each is drawn among
	  the text, never as a block, which a cell has no lines for (`editsNote`): a `$$…$$` alone in a cell is
	  drawn where it stands, so text typed before or after it stays on its line. `$$` typed anywhere starts a
	  formula, at the cell's start too (`dollarStartsFormula`). A cell holding one formula opens with the caret in
	  its field (`openFormula`, `FormulaInput.svelte`).
*/

import { history, historyKeymap, redoDepth, standardKeymap, undoDepth } from '@codemirror/commands'
import { Annotation, Compartment, EditorSelection, EditorState, Prec, StateField, Transaction, type Extension } from '@codemirror/state'
import { Decoration, EditorView, keymap, type DecorationSet } from '@codemirror/view'
import type { MathfieldElement } from 'mathlive'
import { Platform } from 'obsidian'
import { keepFractionsLineSize } from '../maths-editor/conversions'
import { fieldTarget, hostOfFormula, openField } from '../maths-editor/field-widget'
import { formulaSource, formulasOf, type FormulaSource } from '../maths-editor/formula-state'
import { startInlineFormula } from '../maths-editor/insert-maths'
import { editsNote } from '../maths-editor/line-below-block'
import { mathsEditorExtension } from '../maths-editor/live-preview'
import type { StartedMathsEditor } from '../maths-editor/started-editor'
import type { BraceEdit } from '../variables/brace-pairing'
import { cellMathsSpans } from './cell-maths-spans'
import { coloredRanges } from './formula-editing'
import type { CommitKey } from './selection'
import type { PressPoint } from './session.svelte'

/** What the sheet does with what happens in the editor (`FormulaInput.svelte` passes it on to the session). */
export interface CellTextHost {
	/**
	 * The text or the selection changed by the user (typing, a key, a press, a field's maths written in), and how:
	 * `typed` for characters typed in (AutoComplete may finish them), `changed` for any other change of the text
	 * (a deletion, a paste, a pick), null when only the selection moved.
	 */
	edited(text: string, from: number, to: number, change: 'typed' | 'changed' | null): void
	/** A key in the editor's text, before the editor's own keys: the sheet took it when it called `preventDefault`. */
	key(event: KeyboardEvent): void
	/** What a `{`, `}` or Backspace does to the text (`cellBraceKey`); null leaves the key to the editor. */
	brace(text: string, from: number, to: number, key: string): BraceEdit | null
	/** The focus came into the editor, or into a maths field in it; `caret` is the editor's caret. */
	focused(caret: number): void
	/**
	 * The focus left the editor and has landed outside it (told once it has: the sheet decides whether typing ended).
	 * @param active - where it landed (the document's active element), if anywhere
	 */
	blurred(active: Element | null): void
	/** Enter in a maths field, or Tab out of its last box, or the maths keyboard's ⏎: the edit is committed, moving on as the key says. */
	commit(then: CommitKey): void
	/** Escape in a maths field: what was typed is dropped. */
	cancel(): void
	/** A maths field in the editor took the focus (true) or lost it to something that is no field (false). */
	inField(on: boolean): void
	/** The caret left a maths field for the text beside it: by ← or → (or the maths keyboard's arrows), or a press there. */
	leftField(): void
}

/** A cell's editor, on the page. */
export interface CellTextEditor {
	/** The CodeMirror editor itself (its element, its state). */
	readonly view: EditorView
	/** One change to the text as typing would make it (an undo step of its own), the selection where it says. */
	apply(edit: BraceEdit): void
	/**
	 * Shows the session's text and selection (`caret` to `caretEnd`, either way round), when they differ from the
	 * editor's. Where the edit is typed (`typing`) the change is an undo step. Anywhere else (the formula bar
	 * following the active cell, or the place the edit isn't in) it is no step: the editor's history is
	 * forgotten first, once, so nothing there undoes into another edit.
	 */
	show(text: string, caret: number, caretEnd: number, typing: boolean): void
	/** Whether the sheet may be changed: read-only, the text takes no typing and raises no phone keyboard. */
	setReadOnly(on: boolean): void
	/** What a screen reader calls the editor now (the cell being typed in may move: rows inserted elsewhere). */
	setLabel(label: string): void
	/** Gives the editor's text the focus. */
	focus(): void
	/**
	 * Leaves a maths field of the editor that has the focus, for the editor's text, as an edit ends: the field
	 * closes as it loses the focus, writing what it holds into the text and taking away an inline formula left
	 * empty (`field-widget.ts`), so `$$` typed and then a commit leave no `${}$` in the cell. Nothing without one.
	 * → GOTCHA: a formula's widget going while its field has the focus gives the focus back to its editor (the
	 *   maths editor's rule for undo in a note: `MathsWidget.destroy`). Not left first, the field went as the edit
	 *   ended (the formula bar showing the next cell), and the focus it gave back started a new edit there.
	 */
	leaveField(): void
	/** What the editor draws as maths now (`cellMathsExtension`): the maths editor starts and stops while it is open. */
	setMaths(maths: Extension): void
	/**
	 * Opens the field of the formula that is the editor's whole text and gives it the focus, the caret where
	 * `press` landed (only across: the press was on the grid's drawing, which may sit higher or lower than the
	 * field, so it is asked on the field's middle line) or at its end. Whether a field took the focus: not where
	 * the text is anything else, or the formula isn't drawn (one a field wouldn't keep as written, no maths editor).
	 */
	openFormula(press: PressPoint | null): boolean
	/** Takes the editor and its listeners off the page. */
	destroy(): void
}

/** How a cell's editor is made. */
export interface CellTextOptions {
	/** What it holds at first (the caret at its end). */
	text: string
	/** What a screen reader calls it (`Edit B2`, the formula bar's label). */
	label: string
	/** Whether the sheet is read-only (`setReadOnly`). */
	readOnly: boolean
	/** Whom it tells what happens in it. */
	host: CellTextHost
	/** The maths the editor draws (`cellMathsExtension`); none for text alone. */
	maths?: Extension
}

/**
 * @description Text as the editor holds it: every line break `\n`, as CodeMirror splits lines (see the file note).
 * @param text - a cell's text
 */
const withLineFeeds = (text: string): string => text.replace(/\r\n?/g, '\n')

/**
 * @description What the editor's read-only state is: no typing, and no `contenteditable` either, so a press
 * raises no phone keyboard for text that can't change.
 * @param on - whether the sheet is read-only
 */
const readOnlyState = (on: boolean): Extension => [EditorState.readOnly.of(on), EditorView.editable.of(!on)]

/**
 * @description The editor's content attributes: its label and what a phone keyboard should do (no capitals,
 * no corrections, a Done key), as the textarea had them. The label is for a screen reader only: Obsidian shows
 * any `aria-label` as a hover tooltip, which would cover the cell being typed in ("Edit B2"), so it opts out.
 * @param label - what a screen reader calls it
 */
const contentAttributes = (label: string): Extension =>
	EditorView.contentAttributes.of({
		'aria-label': label,
		style: '--no-tooltip: true',
		spellcheck: 'false',
		autocorrect: 'off',
		autocapitalize: 'off',
		enterkeyhint: 'done'
	})

/** Marks a change the session made (`show`): it is the session's already, so it isn't told back to it. */
const fromSession = Annotation.define<boolean>()

/** A cell's formulas as the maths editor takes them (`formulaSource`): the sheet's own (`cellMathsSpans`). */
const cellFormulas: FormulaSource = { formulas: cellMathsSpans }

/**
 * `$` typed right after a `$` starts an empty inline formula in their place, its field open, wherever a field
 * would open (`startInlineFormula`): at the cell's start too, where a note's `$$` begins a display block, for
 * which a cell has no lines. Not while an input method composes (a change under a composition breaks it).
 */
const dollarStartsFormula = EditorView.inputHandler.of(
	(view, from, to, text) => text === '$' && from === to && !view.composing && view.state.sliceDoc(from - 1, from) === '$' && startInlineFormula(view, from - 1, from)
)

/**
 * @description The maths a cell's editor draws, while the maths editor may make fields in its window (see the
 * file note): the maths editor's own, its formulas the sheet's, ← and → entering them, and `$$` starting one.
 * The editor holds no note (`editsNote`): no line below a block, and `$` typed into a new formula makes none. Its
 * fields are a line high: every fraction made in them is `\frac` (`keepFractionsLineSize`).
 * @param editor - the maths editor as started (`cellMathsEditor`), or null where it makes no fields
 * @returns the extension; none (the text alone) without the maths editor
 */
export function cellMathsExtension(editor: StartedMathsEditor | null): Extension {
	if (!editor) return []
	return [
		formulaSource.of(cellFormulas),
		editsNote.of(false),
		// (A cell is a line high: a full-size fraction, `\dfrac`, would be cut off at its top.)
		mathsEditorExtension({
			runtime: editor.runtime,
			mathsKeyboard: () => editor.mathsKeyboard(),
			mac: Platform.isMacOS,
			isLivePreview: () => true,
			configureField: keepFractionsLineSize
		}),
		dollarStartsFormula
	]
}

/**
 * @description Makes a cell's editor in `parent`, holding `options.text` with the caret at its end (see the
 * file note). Side effects: the editor on the page, its listeners; `destroy` takes both away.
 * @param parent - the element the editor goes in
 * @param options - what it holds and whom it tells
 */
export function cellTextEditor(parent: HTMLElement, options: CellTextOptions): CellTextEditor {
	const { host } = options
	const readOnly = new Compartment()
	const drawsMaths = new Compartment()
	let mathsNow = options.maths ?? []
	const labelled = new Compartment()
	let readOnlyNow = options.readOnly
	let labelNow = options.label
	const extensions: Extension[] = [
		// (A key the sheet took, `preventDefault` called, goes no further: CodeMirror stops at a prevented event.)
		Prec.highest(EditorView.domEventHandlers({ keydown: (event) => host.key(event) })),
		Prec.highest(keymap.of([{ key: 'Backspace', run: (view) => braceKey(view, host, 'Backspace') }])),
		// (It gets the text typed, whatever keys made it: AltGr's `{` on a Danish keyboard, a phone's. Not while an
		// input method composes: its text isn't typed yet.)
		EditorView.inputHandler.of((view, _from, _to, text) => (text === '{' || text === '}') && !view.composing && braceKey(view, host, text)),
		history(),
		keymap.of([...historyKeymap, ...standardKeymap]),
		EditorView.lineWrapping,
		referenceColours,
		EditorView.updateListener.of((update) => {
			const own = update.transactions.filter((tr) => !tr.annotation(fromSession))
			if (own.length === 0 || (!update.docChanged && !update.selectionSet)) return
			const typed = own.some((tr) => tr.docChanged && tr.isUserEvent('input.type') && !tr.isUserEvent('input.type.compose'))
			const change = typed ? 'typed' : own.some((tr) => tr.docChanged) ? 'changed' : null
			const { from, to } = update.state.selection.main
			host.edited(update.state.doc.toString(), from, to, change)
		})
	]
	// (Read-only and labelled as now: a state made afresh by `show` keeps both.)
	const stateOf = (text: string, selection: EditorSelection) =>
		EditorState.create({
			doc: text,
			selection,
			extensions: [extensions, drawsMaths.of(mathsNow), readOnly.of(readOnlyState(readOnlyNow)), labelled.of(contentAttributes(labelNow))]
		})
	const first = withLineFeeds(options.text)
	const view = new EditorView({ state: stateOf(first, EditorSelection.single(first.length)), parent })
	const stopFields = listenToFields(view, host)
	const stopFocus = listenToFocus(view, host)

	return {
		view,
		apply: (edit) => applyEdit(view, edit, 'input.complete'),
		show(given, caret, caretEnd, typing) {
			if (view.composing) return
			const text = withLineFeeds(given)
			const selection = EditorSelection.single(Math.min(caret, text.length), Math.min(caretEnd, text.length))
			const before = view.state.doc.toString()
			const { main } = view.state.selection
			// (The session keeps no direction: a selection made backwards, Shift+←, is the same one.)
			const shown = before === text && main.from === selection.main.from && main.to === selection.main.to
			// Where nothing is typed, the history is forgotten once (a state made afresh), and after that the text
			// follows as no undo step, so drawn maths isn't made anew at every key typed in the other place.
			if (!typing && undoDepth(view.state) + redoDepth(view.state) > 0) return view.setState(stateOf(text, shown ? EditorSelection.create([main]) : selection))
			if (shown) return
			const { from, to, insert } = textChange(before, text, caret)
			const annotations = typing ? fromSession.of(true) : [fromSession.of(true), Transaction.addToHistory.of(false)]
			view.dispatch({ changes: before === text ? [] : { from, to, insert }, selection, annotations, userEvent: 'input.complete' })
		},
		setReadOnly(on) {
			if (on === readOnlyNow) return
			readOnlyNow = on
			view.dispatch({ effects: readOnly.reconfigure(readOnlyState(on)) })
		},
		setLabel(label) {
			if (label === labelNow) return
			labelNow = label
			view.dispatch({ effects: labelled.reconfigure(contentAttributes(label)) })
		},
		focus: () => view.focus(),
		leaveField() {
			if (fieldTarget(view)) view.focus()
		},
		setMaths(maths) {
			if (maths === mathsNow) return
			mathsNow = maths
			view.dispatch({ effects: drawsMaths.reconfigure(maths) })
		},
		openFormula(press) {
			const whole = formulasOf(view.state).find((formula) => formula.from === 0 && formula.to === view.state.doc.length)
			const host = whole && hostOfFormula(view, whole)
			if (!host) return false
			if (!press) return openField(host, 'end')
			const box = host.getBoundingClientRect()
			return openField(host, { x: press.x, y: box.top + box.height / 2 })
		},
		destroy() {
			stopFields()
			stopFocus()
			view.destroy()
		}
	}
}

/**
 * @description The one change turning `before` into `after`: what differs between their common start and their
 * common end, with the caret at `caret`.
 * @param before - the text as it is
 * @param after - the text as it is to be
 * @param caret - where the caret goes (and the selection's other end)
 * @example textChange('=SU', '=SUM(', 5) // { from: 3, to: 3, insert: 'M(', caret: 5, caretEnd: 5 }
 */
export function textChange(before: string, after: string, caret: number): BraceEdit {
	let start = 0
	while (start < before.length && start < after.length && before[start] === after[start]) start++
	let end = 0
	while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++
	return { from: start, to: before.length - end, insert: after.slice(start, after.length - end), caret, caretEnd: caret }
}

/**
 * @description A brace key, as the sheet pairs it (`CellTextHost.brace`): the change it makes, as typing would.
 * @param view - the editor
 * @param host - the sheet
 * @param key - `{`, `}` or `Backspace`
 * @returns whether the key made a change (it is then handled)
 */
function braceKey(view: EditorView, host: CellTextHost, key: string): boolean {
	// (CodeMirror refuses typing in a read-only editor, but not a change dispatched for a key, as this one is.)
	if (view.state.readOnly) return false
	const { from, to } = view.state.selection.main
	const edit = host.brace(view.state.doc.toString(), from, to, key)
	if (!edit) return false
	applyEdit(view, edit, key === 'Backspace' ? 'delete.backward' : 'input.type')
	return true
}

/**
 * @description Makes one change to the editor's text, the selection then where the change says.
 * @param view - the editor
 * @param edit - the change (`BraceEdit`)
 * @param userEvent - what the change counts as: typing (`input.type`), a deletion, or a pick (`input.complete`)
 */
function applyEdit(view: EditorView, edit: BraceEdit, userEvent: string) {
	const changed = edit.from !== edit.to || edit.insert !== ''
	view.dispatch({ changes: changed ? { from: edit.from, to: edit.to, insert: edit.insert } : [], selection: EditorSelection.single(edit.caret, edit.caretEnd), userEvent })
}

/** The references of the formula being typed, in their colours (`coloredRanges`), as the textarea's mirror drew them. */
const referenceColours = StateField.define<DecorationSet>({
	create: (state) => referenceMarks(state.doc.toString()),
	update: (marks, tr) => (tr.docChanged ? referenceMarks(tr.state.doc.toString()) : marks),
	provide: (field) => EditorView.decorations.from(field)
})

/**
 * @description A mark in its colour over each reference of a formula (none in text).
 * @param text - the editor's text
 */
function referenceMarks(text: string): DecorationSet {
	const marks = coloredRanges(text)
		.filter((reference) => reference.end > reference.start)
		.map((reference) => Decoration.mark({ class: 'oxidian-sheet-ref-text', attributes: { style: `color: var(--color-${reference.color})` } }).range(reference.start, reference.end))
	return Decoration.set(marks, true)
}

/** What a key does in a maths field before the field has it; null leaves it to the field. */
export type FieldKey = { commit: CommitKey } | 'cancel' | null

/**
 * @description What a key does in a cell's maths field (see the file note): Enter commits (Shift+Enter going
 * up), Escape drops the edit. Every other key is the field's, and every key in LaTeX entry (after `\`), where
 * Enter and Escape end the entry.
 * @param event - the key, as pressed
 * @param mode - the field's mode at the caret (`latex` in LaTeX entry)
 */
export function fieldKey(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>, mode: string): FieldKey {
	if (mode === 'latex') return null
	if (event.key === 'Escape') return 'cancel'
	const plain = !event.ctrlKey && !event.metaKey && !event.altKey
	return event.key === 'Enter' && plain ? { commit: event.shiftKey ? 'shift-enter' : 'enter' } : null
}

/**
 * @description What leaving a maths field (MathLive's `move-out`) does: Tab out of the last box commits and
 * moves on (`tab`, or `shift-tab` out of the first); Up and Down stay in the formula (`stay`); ← and → past an
 * end, and the maths keyboard's arrows, leave it for the text beside it (`text`).
 * @param key - the key MathLive is acting on, or null for none (the maths keyboard on screen sends none)
 * @param direction - the way out, as MathLive tells it (`forward`, `backward`, `upward`, `downward`)
 */
export function leavingField(key: Pick<KeyboardEvent, 'key' | 'shiftKey'> | null, direction: string | undefined): CommitKey | 'stay' | 'text' {
	if (direction === 'upward' || direction === 'downward') return 'stay'
	if (key?.key === 'Tab') return key.shiftKey ? 'shift-tab' : 'tab'
	return 'text'
}

/**
 * The maths field an event happened in, if it happened in one: on its path, since a key goes to the keyboard
 * element inside the field's shadow root (a browser shows a listener outside it the field as the target, but
 * happy-dom shows that element).
 */
const fieldOf = (event: Event): MathfieldElement | null => (event.composedPath().find((node) => (node as Element).localName === 'math-field') as MathfieldElement | undefined) ?? null

/**
 * @description The sheet's part in the keys of the editor's maths fields (see the file note), heard on the
 * editor's element on their way down, before the maths widget and MathLive.
 * @param view - the editor
 * @param host - the sheet
 * @returns what stops listening
 */
function listenToFields(view: EditorView, host: CellTextHost): () => void {
	const dom = view.dom
	/** The key MathLive is acting on; null for what the maths keyboard on screen does, which sends none. */
	let key: KeyboardEvent | null = null
	const onkey = (event: KeyboardEvent) => {
		const field = fieldOf(event)
		if (!field || event.isComposing) return
		key = event
		// MathLive acts on the key after this, within its own event: once that is over, a `move-out` is the maths keyboard's again.
		setTimeout(() => {
			if (key === event) key = null
		}, 0)
		const action = fieldKey(event, field.mode)
		if (action === null) return
		event.preventDefault()
		event.stopPropagation()
		if (action === 'cancel') host.cancel()
		else host.commit(action.commit)
	}
	const onmoveout = (event: Event) => {
		const field = fieldOf(event)
		if (!field) return
		const leaving = leavingField(key, (event as CustomEvent<{ direction?: string }>).detail?.direction)
		if (leaving === 'text') return host.leftField()
		event.preventDefault()
		event.stopPropagation()
		if (leaving !== 'stay') host.commit(leaving)
	}
	// The maths keyboard's ⏎ runs MathLive's `commit`, told as `change`. (MathLive also sends one when the field
	// loses the focus with its value changed: that is the blur's to decide.)
	const onchange = (event: Event) => {
		const field = fieldOf(event)
		if (field?.hasFocus()) host.commit('enter')
	}
	dom.addEventListener('keydown', onkey, true)
	dom.addEventListener('move-out', onmoveout, true)
	dom.addEventListener('change', onchange, true)
	return () => {
		dom.removeEventListener('keydown', onkey, true)
		dom.removeEventListener('move-out', onmoveout, true)
		dom.removeEventListener('change', onchange, true)
	}
}

/**
 * @description The focus coming into the editor (its text or a maths field in it) and leaving it. Leaving is told
 * once the focus has landed, and only outside the editor and only while it is still on the page: an editor taken
 * off the page while focused gets a blur in Chrome (as the edit ends, its editor going with it), the focus going
 * nowhere, and that is never the user leaving.
 * @param view - the editor
 * @param host - the sheet
 * @returns what stops listening
 */
function listenToFocus(view: EditorView, host: CellTextHost): () => void {
	const dom = view.dom
	const win = dom.ownerDocument.defaultView ?? window
	// (The focus first: a press on a formula in the formula bar opens its field before any edit has begun.)
	const onfocusin = (event: FocusEvent) => {
		host.focused(view.state.selection.main.head)
		if (fieldOf(event)) host.inField(true)
	}
	const onfocusout = (event: FocusEvent) => {
		const to = event.relatedTarget as Element | null
		if (fieldOf(event) && !to?.closest?.('math-field')) {
			host.inField(false)
			// Into the text beside the formula (a press there): the caret left it, as by ← and →.
			if (to && dom.contains(to)) host.leftField()
		}
		win.setTimeout(() => {
			const active = dom.ownerDocument.activeElement
			if (!dom.isConnected || dom.contains(active)) return
			host.blurred(active)
		}, 0)
	}
	dom.addEventListener('focusin', onfocusin)
	dom.addEventListener('focusout', onfocusout)
	return () => {
		dom.removeEventListener('focusin', onfocusin)
		dom.removeEventListener('focusout', onfocusout)
	}
}
