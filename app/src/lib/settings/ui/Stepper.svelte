<!--
	@component
	A small number stepped with − and + (Show up to 3), within its limits.
-->
<script lang="ts">
	import Icon from '#lib/components/Icon.svelte'

	interface Props {
		/** Names the number for screen readers ("Bars shown"). */
		label: string
		value: number
		min: number
		max: number
		onchange: (value: number) => void
	}

	let { label, value, min, max, onchange }: Props = $props()
</script>

<div class="stepper" role="group" aria-label={label}>
	<button type="button" aria-label="Fewer" disabled={value <= min} onclick={() => onchange(value - 1)}><Icon name="minus" size={18} /></button>
	<output aria-live="polite">{value}</output>
	<button type="button" aria-label="More" disabled={value >= max} onclick={() => onchange(value + 1)}><Icon name="plus" size={18} /></button>
</div>

<style>
	.stepper {
		display: inline-flex;
		align-items: center;
		border-radius: 999px;
		background: var(--surface-2);
	}
	button {
		display: grid;
		place-items: center;
		width: 40px;
		height: 40px;
		border: none;
		border-radius: 50%;
		background: transparent;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.35;
		cursor: default;
	}
	output {
		min-width: 24px;
		text-align: center;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
</style>
