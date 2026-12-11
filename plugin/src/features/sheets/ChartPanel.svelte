<!--
	The chart editor for a sheet's chart: the chart's name, then the shared chart editor
	(`charts/ChartEditor.svelte`) with a range of this spreadsheet as its data, and Cancel and Done. It
	sits at the side of the grid in a wide pane and as a sheet along the bottom in a narrow one (CSS
	container query on the spreadsheet). Every change shows on the chart at once; Done keeps it (one undo
	step), Cancel or closing drops it. Draws and wires only.
-->
<script lang="ts">
	import { onMount } from 'svelte'
	import ChartEditor from '../charts/ChartEditor.svelte'
	import { columnNames, numericColumns } from '../charts/editor-model'
	import type { FloatingCharts } from './floating-charts.svelte'
	import { icon, uniqueId } from './attachments'

	let { charts }: { charts: FloatingCharts } = $props()

	const titleId = uniqueId('chart-panel')
	const editing = $derived(charts.editing)
	const chart = $derived(editing ? charts.session.spreadsheet.charts.find((c) => c.chart === editing.chart) : undefined)
	const data = $derived(chart && editing ? charts.data({ ...chart, definition: editing.draft }) : null)
	const table = $derived(data && 'table' in data ? data.table : null)
	const headers = $derived(editing?.draft.headers ?? true)
	const problem = $derived(charts.nameProblem())
	const noteName = $derived(charts.session.path?.split('/').pop()?.replace(/\.md$/, '') || 'Note')
	let panel: HTMLElement | undefined = $state()

	onMount(() => {
		panel?.querySelector<HTMLElement>('input, button')?.focus()
	})

	/** Closes the panel (keeping or dropping the changes) and gives the keys back to the cells. */
	function close(keep: boolean) {
		const grid = panel?.closest('.oxidian-sheet')?.querySelector<HTMLElement>('.oxidian-sheet-grid')
		if (charts.finish(keep)) grid?.focus({ preventScroll: true })
	}

	/** Escape outside a field keeps the changes, as Done does. */
	function onKeyDown(e: KeyboardEvent) {
		if (e.key !== 'Escape' || (e.target as Element | null)?.closest('input, textarea, select')) return
		e.preventDefault()
		e.stopPropagation()
		close(true)
	}
</script>

{#if editing}
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions (Escape closes it, as dialogs do) -->
	<div bind:this={panel} class="oxidian-sheet-chart-panel" role="dialog" tabindex="-1" aria-labelledby={titleId} onkeydown={onKeyDown}>
		<div class="oxidian-sheet-chart-panel-head">
			<span id={titleId} class="oxidian-sheet-chart-panel-title">Chart editor</span>
			<button type="button" class="clickable-icon" aria-label="Close (keeps the changes)" onclick={() => close(true)} {@attach icon('lucide-x')}></button>
		</div>
		<div class="oxidian-sheet-chart-panel-body">
			<label class="oxidian-sheet-chart-name">
				<span>Name</span>
				<input type="text" spellcheck="false" value={editing.name} oninput={(e) => charts.rename(e.currentTarget.value)} />
			</label>
			<div class="oxidian-sheet-chart-name-hint">Shows the chart in a note as <code>![[{noteName}#{editing.name.trim() || 'Name'}]]</code>.</div>
			{#if problem}
				<div class="oxidian-sheet-chart-panel-problem" role="alert">{problem}</div>
			{/if}
			<ChartEditor
				definition={editing.draft}
				onChange={(next) => charts.change(next)}
				columns={columnNames(table, headers)}
				numericColumns={numericColumns(table, headers)}
				sources={{ range: { placeholder: 'A1:C12' }, rows: false }}
			/>
		</div>
		<div class="oxidian-sheet-chart-panel-buttons">
			<button type="button" onclick={() => close(false)}>Cancel</button>
			<button type="button" class="mod-cta" onclick={() => close(true)}>Done</button>
		</div>
	</div>
{/if}
