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
	import { chartDefinitionOf, isSheetPlot, plotDefinition } from './model'
	import PlotSliders from '../plots/PlotSliders.svelte'
	import { perFrame } from '../plots/per-frame'
	import { holdsWork } from '../../shared/held-work'

	let { charts }: { charts: FloatingCharts } = $props()

	const titleId = uniqueId('chart-panel')
	const editing = $derived(charts.editing)
	const chart = $derived(editing ? charts.session.spreadsheet.charts.find((c) => c.chart === editing.chart) : undefined)
	/** The draft when it's a chart's (null for a function plot's lines or a PDF part). */
	const chartDraft = $derived(editing ? chartDefinitionOf({ definition: editing.draft }) : null)
	/** The draft plot, worked out for its sliders and problems (null for a chart). */
	const plotted = $derived.by(() => {
		const draft = chart && editing ? { ...chart, definition: editing.draft } : null
		return draft && isSheetPlot(draft) ? charts.plot(draft) : null
	})
	const data = $derived(chart && chartDraft ? charts.data({ ...chart, definition: chartDraft }) : null)
	const table = $derived(data && 'table' in data ? data.table : null)
	const headers = $derived(chartDraft?.headers ?? true)
	/** Typing a plot's lines redraws it once a frame at most. */
	const typePlot = perFrame((_: 'lines', lines: string) => charts.change(plotDefinition(lines)))
	const problem = $derived(charts.nameProblem())
	const noteName = $derived(charts.session.path?.split('/').pop()?.replace(/\.md$/, '') || 'Note')
	let panel: HTMLElement | undefined = $state()

	// (The panel is there for as long as a chart is being edited.)
	$effect(() => holdsWork('a chart of a spreadsheet'))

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
			<span id={titleId} class="oxidian-sheet-chart-panel-title">{editing.draft.type === 'plot' ? 'Plot editor' : 'Chart editor'}</span>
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
			{#if editing.draft.type === 'plot' && chart}
				<textarea class="oxidian-drawing-plot-source" spellcheck="false" rows="7" aria-label="Plot lines" value={editing.draft.plot} oninput={(e) => typePlot('lines', e.currentTarget.value)}></textarea>
				<div class="oxidian-chart-editor-hint">One line each: y = …, $x^2 + $y^2 = 4, y &lt; …, $x from -5 to 5, mark zeros. {'{{B2}}'} reads a cell; $x in A2 puts $x into A2, so a formula reading A2 is plotted over $x.</div>
				{#if plotted}
					<PlotSliders sliders={plotted.sliders} onChange={(name, value) => charts.slide(chart.chart, name, value)} onReset={(name) => charts.slide(chart.chart, name, null)} />
					{#if plotted.problems.length}
						<ul class="oxidian-chart-block-problems oxidian-plot-problems">
							{#each plotted.problems as p, i (i)}<li><strong>Line {p.line + 1}:</strong> {p.message}</li>{/each}
						</ul>
					{/if}
				{/if}
			{:else if chartDraft}
			<ChartEditor
				definition={chartDraft}
				onChange={(next) => charts.change(next)}
				columns={columnNames(table, headers)}
				numericColumns={numericColumns(table, headers)}
				sources={{ range: { placeholder: 'A1:C12' }, rows: false }}
				colors={charts.session.host.colors}
			/>
			{/if}
		</div>
		<div class="oxidian-sheet-chart-panel-buttons">
			<button type="button" onclick={() => close(false)}>Cancel</button>
			<button type="button" class="mod-cta" onclick={() => close(true)}>Done</button>
		</div>
	</div>
{/if}
