<!--
	The formula bar above the grid: the name box (the active cell's address; type an address or a named
	range to go there) and the active cell's whole input, editable. A cell holding one formula shows it
	drawn as maths, edited in a maths field of its own, as the cell's editor does (`math-cell.ts`). Draws only.
-->
<script lang="ts">
	import { startedMathsEditor } from '../maths-editor/started-editor'
	import Assist from './Assist.svelte'
	import DrawnFormula from './DrawnFormula.svelte'
	import FormulaInput from './FormulaInput.svelte'
	import MathCellEditor from './MathCellEditor.svelte'
	import { cellMathsEditor, drawnFormula, showsMathsField, typeMathsIn } from './math-cell'
	import type { GridInput } from './grid-input'
	import { goToName, nameBoxText } from './commands'

	let { input }: { input: GridInput } = $props()

	const session = $derived(input.session)
	const name = $derived(nameBoxText(session))
	let box: HTMLInputElement | undefined = $state()
	let formulaField: HTMLElement | undefined = $state()
	const label = "Formula bar: the active cell's content"

	// What the bar shows: the edit's text, or the active cell's input (as `FormulaInput.svelte` reads it).
	const text = $derived.by(() => {
		if (session.editing) return session.editing.text
		void session.version
		const { row, col } = session.selection.active
		return session.inputText(row, col)
	})
	// The maths editor, where a field can be made in the bar's window. Read again as the active cell or the edit
	// changes, as `CellEditor.svelte` reads it as an edit starts: it is turned on and off in the settings, and may
	// load after the sheet opens.
	// → GOTCHA: the window is the bar's own element's. `view.scroller` isn't reactive, and is set by the grid only
	//   after the bar (above it) has drawn, so the bar showed a maths cell's LaTeX until another cell was picked.
	const maths = $derived.by(() => {
		void session.selection
		void session.editing
		return cellMathsEditor(startedMathsEditor(), formulaField?.ownerDocument)
	})
	const mathsField = $derived(session.editing && maths && showsMathsField(session.editing, maths, 'bar') ? maths : null)
	const drawn = $derived(maths && !mathsField ? drawnFormula('bar', session.editing, text, maths) : null)

	function onNameKey(e: KeyboardEvent) {
		e.stopPropagation()
		if (e.key === 'Enter') {
			e.preventDefault()
			if (goToName(session, box?.value ?? '')) {
				input.view.reveal(session.selection.active)
				box?.closest('.oxidian-sheet')?.querySelector<HTMLElement>('.oxidian-sheet-grid')?.focus()
			} else session.host.notify(`Oxidian: “${box?.value ?? ''}” is neither a cell, a range nor a named range.`)
		} else if (e.key === 'Escape') {
			e.preventDefault()
			if (box) box.value = name
			box?.closest('.oxidian-sheet')?.querySelector<HTMLElement>('.oxidian-sheet-grid')?.focus()
		}
	}
</script>

<div class="oxidian-sheet-formula">
	<input bind:this={box} class="oxidian-sheet-name-box" type="text" value={name} aria-label="Name box: the selected cell; type an address or a named range to go there" spellcheck="false" autocomplete="off" onkeydown={onNameKey} onfocus={(e) => e.currentTarget.select()} />
	<span class="oxidian-sheet-fx" aria-hidden="true">fx</span>
	<div bind:this={formulaField} class="oxidian-sheet-formula-field">
		{#if mathsField}
			<div class="oxidian-sheet-input-box is-bar is-maths">
				<MathCellEditor
					{session}
					maths={mathsField}
					{label}
					oncommit={(then) => {
						session.commitEdit(then)
						input.view.reveal(session.selection.active)
					}}
				/>
			</div>
		{:else if drawn !== null && maths}
			<div class="oxidian-sheet-input-box is-bar is-maths">
				<DrawnFormula {maths} latex={drawn} {label} onopen={(press) => typeMathsIn(session, 'bar', maths, press)} />
			</div>
		{:else}
			<FormulaInput {session} place="bar" {label} onkeydown={(e) => input.onEditorKeyDown(e)} onbeforeinput={(e) => input.onEditorBeforeInput(e)} />
			{#if session.editing?.place === 'bar'}
				<Assist assist={input.assist} choose={(fn) => input.complete(fn, null)} chooseLink={(link) => input.completeLink(link, null)} chooseBrace={(entry) => input.completeBrace(entry, null)} chooseEntry={(entry) => input.chooseEntry(entry, null)} />
			{/if}
		{/if}
	</div>
</div>
