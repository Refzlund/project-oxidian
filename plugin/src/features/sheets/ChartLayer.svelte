<!--
	The layer of charts over a grid's cells, in the panes' coordinates (so the charts scroll with the
	cells), above the cells and below the frozen panes and headers. Draws only.
-->
<script lang="ts">
	import FloatingChart from './FloatingChart.svelte'
	import type { GridView } from './grid-view.svelte'

	let { view }: { view: GridView } = $props()

	const charts = $derived(view.charts.shown())
</script>

{#if charts.length}
	<div class="oxidian-sheet-charts" role="presentation">
		{#each charts as chart (chart.chart)}
			<FloatingChart charts={view.charts} {chart} />
		{/each}
	</div>
{/if}
