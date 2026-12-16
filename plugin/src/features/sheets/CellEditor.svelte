<!--
	The editor over the cell being typed in: as big as the cell, growing to the right (and then down)
	as the text grows, as in Sheets (`FormulaInput.svelte`, whose typing goes to AutoComplete, which finishes
	text from the cell's column: `editor-host.ts`), its maths drawn as maths (`math-cell.ts`). The typing help shows
	under it, but while a maths field has the focus.
-->
<script lang="ts">
	import Assist from './Assist.svelte'
	import FormulaInput from './FormulaInput.svelte'
	import type { GridInput } from './grid-input'
	import type { GridView } from './grid-view.svelte'

	let { view, input }: { view: GridView; input: GridInput } = $props()

	const session = $derived(view.session)
	// (Picking cells on another tab, the formula bar keeps the typing; the cell isn't on screen.)
	const editing = $derived(session.editing?.sheetId === session.sheetId ? session.editing : null)
	const rect = $derived(editing ? view.screenRect(editing.row, editing.col) : null)
	const room = $derived(rect ? Math.max(rect.width, view.viewport.width - rect.x - 4) : 0)
	const style = $derived(editing ? session.cellAt(editing.row, editing.col)?.style : undefined)
</script>

{#if editing && rect}
	<div
		class={['oxidian-sheet-editor', { 'is-bold': style?.bold, 'is-italic': style?.italic }]}
		style:left={`${rect.x}px`}
		style:top={`${rect.y}px`}
		style:min-width={`${rect.width + 1}px`}
		style:min-height={`${rect.height + 1}px`}
		style:max-width={`${room}px`}
	>
		<FormulaInput {session} {input} place="cell" label={`Edit ${view.addressOf(editing.row, editing.col)}`} />
		{#if editing.place === 'cell' && !editing.inField}
			<Assist assist={input.assist} choose={(name) => input.complete(name)} chooseLink={(link) => input.completeLink(link)} chooseBrace={(entry) => input.completeBrace(entry)} chooseEntry={(entry) => input.chooseEntry(entry)} />
		{/if}
	</div>
{/if}
