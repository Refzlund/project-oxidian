<!--
	The function plot component, for every place a plot is drawn (a note's block, a drawing, a sheet, an
	embed): a plot in the plane (`FlatPlot.svelte`) or in space (`SpacePlot.svelte`), by its figure. Both
	are an `<svg>` of `width` × `height` with nothing HTML inside.
-->
<script lang="ts">
	import FlatPlot from './FlatPlot.svelte'
	import SpacePlot from './SpacePlot.svelte'
	import type { PlotFigure } from './plot-model'

	interface Props {
		/** The plot, with every value known (`plotFigure`). */
		figure: PlotFigure
		/** The box, in px. */
		width: number
		height: number
		/**
		 * `interactive`: the tooltip follows the pointer, a tap shows it, and a 3D plot turns when dragged.
		 * `hover`: the tooltip only, taking no presses, so whatever holds the plot (a drawing) gets them.
		 * `picture`: no listeners.
		 */
		mode: 'interactive' | 'hover' | 'picture'
	}

	let { figure, width, height, mode }: Props = $props()
</script>

{#if figure.space}
	<SpacePlot {figure} {width} {height} {mode} />
{:else}
	<FlatPlot {figure} {width} {height} {mode} />
{/if}
