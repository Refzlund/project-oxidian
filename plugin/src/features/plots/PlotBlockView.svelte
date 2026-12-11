<!--
	An `oxidian-plot` block in a note: the plot, as wide as the note, its sliders under it, and the lines
	of the block that couldn't be read. The state is `plot-block.svelte.ts`'s; reading the note is
	`plot-block.ts`'s. The block's text is edited as text (Live Preview's own code-block editing).

	→ KEY: this file only draws.
-->
<script lang="ts">
	import Plot from './Plot.svelte'
	import PlotSliders from './PlotSliders.svelte'
	import type { PlotBlockState } from './plot-block.svelte'

	let { block }: { block: PlotBlockState } = $props()
</script>

<div class="oxidian-plot-block">
	<div class="oxidian-chart-block-chart" bind:clientWidth={block.width}>
		<Plot figure={block.figure} width={block.size.width} height={block.size.height} mode={block.picture ? 'picture' : 'interactive'} />
	</div>
	{#if !block.picture}
		<PlotSliders sliders={block.sliders} onChange={(name, value) => block.setSlider(name, value)} onReset={(name) => block.resetSlider(name)} />
	{/if}
	{#if block.problems.length}
		<ul class="oxidian-chart-block-problems oxidian-plot-problems">
			{#each block.problems as p, i (i)}
				<li><strong>Line {p.line + 1}:</strong> {p.message}</li>
			{/each}
		</ul>
	{/if}
</div>
