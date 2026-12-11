<script lang="ts">
	interface Props {
		value: number
		label: string
		min: number
		max: number
		step: number
		format?: (value: number) => string
		onchange: (value: number) => void
	}

	let { value, label, min, max, step, format = String, onchange }: Props = $props()
</script>

<span class="oxidian-slider-value">{format(value)}</span>
<input
	class="slider"
	type="range"
	aria-label={label}
	{min}
	{max}
	{step}
	{value}
	oninput={(event) => onchange(event.currentTarget.valueAsNumber)}
/>
