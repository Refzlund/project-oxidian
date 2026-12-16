<!--
	A cell's text being typed, or shown: the cell's editor and the formula bar each put one on the page, a
	CodeMirror editor of the sheet's own (`cell-text-editor.ts`), holding the edit's text, or in the bar the
	active cell's input while nothing is typed, its maths drawn as maths while the maths editor is on. Whichever
	place the session says has the typing takes the focus: in the field of a cell's one formula as the edit opens
	(`math-cell.ts`). Puts the editor on the page and keeps it showing the session's text and caret; what it
	reports goes to the session through the grid's input (`editor-host.ts`).
-->
<script lang="ts">
	import { untrack } from 'svelte'
	import { startedMathsEditor, type StartedMathsEditor } from '../maths-editor/started-editor'
	import { cellMathsExtension, cellTextEditor, type CellTextEditor } from './cell-text-editor'
	import { editorHost } from './editor-host'
	import type { GridInput } from './grid-input'
	import { cellMathsEditor, cellPalette } from './math-cell'
	import type { SheetSession } from './session.svelte'

	let {
		session,
		input,
		place,
		label
	}: {
		session: SheetSession
		input: Pick<GridInput, 'session' | 'assist' | 'onEditorKeyDown' | 'commitTyping' | 'useEditor'>
		place: 'cell' | 'bar'
		label: string
	} = $props()

	let editor: CellTextEditor | undefined = $state.raw()
	/** The document the editor is in, once it is on the page. */
	let doc: Document | undefined = $state.raw()
	/** The maths editor the editor's maths is now (`cellMathsExtension`): it is made with it. */
	let applied: StartedMathsEditor | null = null
	const editing = $derived(session.editing)
	const mine = $derived(editing?.place === place)
	const text = $derived.by(() => {
		if (editing) return editing.text
		void session.version
		const { row, col } = session.selection.active
		return session.inputText(row, col)
	})

	/**
	 * @description Puts the editor in its box, once, holding what the place shows as it goes on the page, and
	 * tells the grid's input it is there (for the changes made to the text being typed).
	 * @param box - the element it goes in
	 * @returns what takes it off again
	 */
	function mountEditor(box: HTMLElement) {
		applied = cellMathsEditor(startedMathsEditor(), box.ownerDocument)
		const made = untrack(() =>
			cellTextEditor(box, {
				text,
				label,
				readOnly: session.readOnly,
				host: editorHost(input, place),
				maths: cellMathsExtension(applied)
			})
		)
		const forget = untrack(() => input.useEditor(place, made))
		const stopLeaving = untrack(() => session.beforeEditEnds(() => made.leaveField()))
		doc = box.ownerDocument
		editor = made
		return () => {
			stopLeaving()
			forget()
			made.destroy()
		}
	}

	// The maths editor where this place can make fields: read again as the active cell or the edit changes, since it
	// is turned on and off in the settings and may start after the sheet opened (the formula bar stays on the page).
	const maths = $derived.by(() => {
		void session.selection
		void session.editing
		return cellMathsEditor(startedMathsEditor(), doc)
	})

	// Its maths, and the maths palette's button on the sheet while a field here has the focus (`math-cell.ts`).
	$effect(() => {
		const shown = editor
		const now = maths
		if (!shown) return
		return untrack(() => {
			if (now !== applied) shown.setMaths(cellMathsExtension(now))
			applied = now
			return cellPalette(now, shown.view)
		})
	})

	// The session's text and caret into the editor (a picked cell, a chosen function, the other place's typing).
	// Its own place's are undo steps there; the other place's, and the active cell's, start it afresh.
	$effect(() => {
		const shown = editor
		const value = text
		const caret = editing?.caret ?? value.length
		const caretEnd = editing?.caretEnd ?? caret
		const typing = mine
		if (shown) untrack(() => shown.show(value, caret, caretEnd, typing))
	})

	// The place where typing goes has the focus (in its text, or in a maths field in it): in the field of a formula
	// that is its whole text, where a double-click landed or at the formula's end. (It takes the focus from outside
	// only as an edit opens: a cell holding one formula opens in its field. A key typed on the grid is never one.)
	$effect(() => {
		const shown = editor
		if (!mine || !shown) return
		const dom = shown.view.dom
		if (dom.contains(dom.ownerDocument.activeElement)) return
		untrack(() => {
			if (!shown.openFormula(session.takePress())) shown.focus()
		})
	})

	$effect(() => {
		const shown = editor
		const readOnly = session.readOnly
		if (shown) untrack(() => shown.setReadOnly(readOnly))
	})

	// (The cell typed in may move while it is: rows inserted elsewhere, on another device.)
	$effect(() => {
		const shown = editor
		const now = label
		if (shown) untrack(() => shown.setLabel(now))
	})
</script>

<div class={['oxidian-sheet-input-box', `is-${place}`]} {@attach mountEditor}></div>
