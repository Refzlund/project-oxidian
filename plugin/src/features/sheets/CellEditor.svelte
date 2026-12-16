<!--
	The editor over the cell being typed in: as big as the cell, growing to the right (and then down)
	as the text grows, as in Sheets. Draws, and passes each typed character on to AutoComplete
	(`editor-assist.svelte.ts`), which finishes text from the cell's column. A cell holding one formula,
	`$…$`, is edited in a maths field instead while the maths editor is on (`math-cell.ts`); while that
	edit's typing is in the formula bar, the cell shows the formula drawn as maths, a press bringing it back.
-->
<script lang="ts">
	import { untrack } from 'svelte'
	import { startedMathsEditor } from '../maths-editor/started-editor'
	import Assist from './Assist.svelte'
	import DrawnFormula from './DrawnFormula.svelte'
	import FormulaInput from './FormulaInput.svelte'
	import MathCellEditor from './MathCellEditor.svelte'
	import { cellMathsEditor, drawnFormula, mathsEditStart, showsMathsField, typeMathsIn } from './math-cell'
	import type { GridInput } from './grid-input'
	import type { GridView } from './grid-view.svelte'

	let { view, input }: { view: GridView; input: GridInput } = $props()

	const session = $derived(view.session)
	// (Picking cells on another tab, the formula bar keeps the typing; the cell isn't on screen.)
	const editing = $derived(session.editing?.sheetId === session.sheetId ? session.editing : null)
	const rect = $derived(editing ? view.screenRect(editing.row, editing.col) : null)
	const room = $derived(rect ? Math.max(rect.width, view.viewport.width - rect.x - 4) : 0)
	const style = $derived(editing ? session.cellAt(editing.row, editing.col)?.style : undefined)
	// (Read as the edit changes: the maths editor is turned on and off in the settings, not while typing.)
	const maths = $derived(editing ? cellMathsEditor(startedMathsEditor(), view.scroller?.ownerDocument) : null)
	const mathsField = $derived(editing && maths && showsMathsField(editing, maths, 'cell') ? maths : null)
	// (The typing in the formula bar's maths field: the same formula, drawn as it is typed.)
	const drawn = $derived(editing && maths && !mathsField ? drawnFormula('cell', editing, '', maths) : null)

	// A cell opened on one formula, or `$$` typed into an empty one: the edit goes on in a maths field.
	$effect(() => {
		const start = editing && maths ? mathsEditStart(editing, maths) : null
		if (start !== null) untrack(() => session.editAsMaths(start))
	})
</script>

{#if editing && rect}
	<div
		class={['oxidian-sheet-editor', { 'is-bold': style?.bold, 'is-italic': style?.italic }]}
		style:left={`${rect.x}px`}
		style:top={`${rect.y}px`}
		style:min-width={`${rect.width + 1}px`}
		style:min-height={`${rect.height + 1}px`}
		style:max-width={`${room}px`}
		oninput={(e) => {
			if (!mathsField) input.assist.autoComplete('inputType' in e ? String(e.inputType) : '')
		}}
	>
		{#if mathsField}
			<MathCellEditor
				{session}
				maths={mathsField}
				label={`Edit ${view.addressOf(editing.row, editing.col)}`}
				oncommit={(then) => {
					session.commitEdit(then)
					view.reveal(session.selection.active)
				}}
			/>
		{:else if drawn !== null && maths}
			<DrawnFormula {maths} latex={drawn} label={`Edit ${view.addressOf(editing.row, editing.col)}`} onopen={(press) => typeMathsIn(session, 'cell', maths, press)} />
		{:else}
			<FormulaInput {session} place="cell" label={`Edit ${view.addressOf(editing.row, editing.col)}`} onkeydown={(e) => input.onEditorKeyDown(e)} onbeforeinput={(e) => input.onEditorBeforeInput(e)} />
			{#if editing.place === 'cell'}
				<Assist assist={input.assist} choose={(name) => input.complete(name, null)} chooseLink={(link) => input.completeLink(link, null)} chooseBrace={(entry) => input.completeBrace(entry, null)} chooseEntry={(entry) => input.chooseEntry(entry, null)} />
			{/if}
		{/if}
	</div>
{/if}
