<script lang="ts">
	interface Props {
		value: string
		label: string
		placeholder?: string
		onchange: (value: string) => void
	}

	let { value, label, placeholder, onchange }: Props = $props()
</script>

<input
	type="text"
	spellcheck="false"
	aria-label={label}
	{value}
	{placeholder}
	oninput={(event) => onchange(event.currentTarget.value)}
/>
