<!--
	The sliders beside a plot, one per note variable it uses: moving one changes the plot only, never the
	note. A moved slider has a button putting it back to the note's value. Shared by plot blocks in notes
	and plots on a drawing's canvas.

	→ KEY: this file only draws; the sliders are `plotSliders`' and their values the holder's.
-->
<script lang="ts">
	import { formatNumber } from '../charts/scales'
	import type { PlotSlider } from './plot-model'
	import { perFrame } from './per-frame'

	interface Props {
		sliders: PlotSlider[]
		/** A slider moved. */
		onChange: (name: string, value: number) => void
		/** A slider goes back to where it started. */
		onReset: (name: string) => void
	}

	let { sliders, onChange, onReset }: Props = $props()
	const uid = $props.id()
	/** A drag fires many inputs per frame; the plot is worked out again once a frame, with the latest. */
	const slide = perFrame((name: string, value: number) => onChange(name, value))
</script>

{#if sliders.length}
	<div class="oxidian-plot-sliders">
		{#each sliders as s (s.name)}
			<div class="oxidian-plot-slider">
				<label for={`${uid}-${s.name}`}>${s.name}</label>
				<input
					id={`${uid}-${s.name}`}
					type="range"
					min={s.min}
					max={s.max}
					step={s.step}
					value={s.value}
					oninput={(e) => slide(s.name, Number(e.currentTarget.value))}
					aria-describedby={s.fromNote ? undefined : `${uid}-${s.name}-hint`}
				/>
				<output for={`${uid}-${s.name}`}>{formatNumber(s.value, 4)}</output>
				{#if s.moved}
					<button type="button" class="clickable-icon oxidian-plot-slider-reset" aria-label={s.fromNote ? `Back to the note's $${s.name}` : `Back to ${formatNumber(s.start, 4)}`} onclick={() => onReset(s.name)}>↺</button>
				{/if}
				{#if !s.fromNote}
					<span class="oxidian-plot-slider-hint" id={`${uid}-${s.name}-hint`}>not set in the note</span>
				{/if}
			</div>
		{/each}
	</div>
{/if}
