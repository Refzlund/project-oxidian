<!--
	@component
	A slider: the filled part of the track in colour, a white thumb. With `marks` it stops at each mark and
	names it under its stop (Snooze length: 5 · 10 · 15 · 30 · 60); with `ends` it names its two ends (Text only
	· Solid card). It reports while dragging (`oninput`) and once let go (`onchange`, which saves).
-->
<script lang="ts">
	interface Props {
		/** Names it for screen readers. */
		label: string
		min: number
		max: number
		step: number
		value: number
		/** What a screen reader says for the value ("5 minutes"). */
		valueText?: string
		/** A label under each stop, from `min` to `max` in steps of `step`. */
		marks?: readonly string[]
		/** Labels under the two ends. */
		ends?: readonly [string, string]
		oninput?: (value: number) => void
		onchange: (value: number) => void
	}

	let { label, min, max, step, value, valueText, marks, ends, oninput, onchange }: Props = $props()

	const share = (v: number) => (max === min ? 0 : (v - min) / (max - min))
</script>

<div class="slider" style:--fill="{share(value) * 100}%">
	<input
		type="range"
		{min}
		{max}
		{step}
		{value}
		aria-label={label}
		aria-valuetext={valueText}
		oninput={(e) => oninput?.(Number(e.currentTarget.value))}
		onchange={(e) => onchange(Number(e.currentTarget.value))}
	/>
	{#if marks}
		<!-- The stops' dots on the track and their labels under it, where the thumb's centre lands. -->
		<div class="stops" aria-hidden="true">
			{#each marks as mark, i (i)}
				{@const at = marks.length > 1 ? i / (marks.length - 1) : 0}
				{@const reached = min + i * step <= value}
				<span class="stop" class:reached style:--at={at}></span>
				<span class="mark" class:chosen={min + i * step === value} style:--at={at}>{mark}</span>
			{/each}
		</div>
	{/if}
	{#if ends}
		<div class="ends" aria-hidden="true"><span>{ends[0]}</span><span>{ends[1]}</span></div>
	{/if}
</div>

<style>
	/* The thumb is 26 px: its centre runs from 13 px to the width less 13 px, and so do the marks. */
	.slider {
		position: relative;
		--thumb: 26px;
	}
	input {
		display: block;
		width: 100%;
		height: 32px;
		margin: 0;
		background: transparent;
		-webkit-appearance: none;
		appearance: none;
		cursor: pointer;
	}
	input::-webkit-slider-runnable-track {
		height: 6px;
		border-radius: 3px;
		background: linear-gradient(to right, var(--primary) var(--fill), var(--surface-3) var(--fill));
	}
	input::-webkit-slider-thumb {
		-webkit-appearance: none;
		width: var(--thumb);
		height: var(--thumb);
		margin-top: -10px;
		border-radius: 50%;
		background: #ffffff;
		box-shadow: 0 1px 4px rgb(0 0 0 / 0.5);
	}
	input::-moz-range-track {
		height: 6px;
		border-radius: 3px;
		background: linear-gradient(to right, var(--primary) var(--fill), var(--surface-3) var(--fill));
	}
	input::-moz-range-thumb {
		width: var(--thumb);
		height: var(--thumb);
		border: none;
		border-radius: 50%;
		background: #ffffff;
		box-shadow: 0 1px 4px rgb(0 0 0 / 0.5);
	}
	.stops {
		position: relative;
		height: 22px;
		pointer-events: none;
	}
	.stop,
	.mark {
		position: absolute;
		left: calc(var(--thumb) / 2 + (100% - var(--thumb)) * var(--at));
		transform: translateX(-50%);
	}
	.stop {
		top: -19px;
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: var(--faint);
	}
	.stop.reached {
		background: var(--primary);
	}
	.mark {
		top: 2px;
		font-size: 13px;
		color: var(--muted);
	}
	.mark.chosen {
		color: var(--primary);
		font-weight: 700;
	}
	.ends {
		display: flex;
		justify-content: space-between;
		font-size: 12px;
		color: var(--faint);
	}
</style>
