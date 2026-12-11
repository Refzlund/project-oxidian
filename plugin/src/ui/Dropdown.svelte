<script lang="ts" generics="T extends string">
	interface Props {
		value: T
		label: string
		options: readonly { value: T; label: string }[]
		onchange: (value: T) => void
	}

	let { value, label, options, onchange }: Props = $props()
</script>

<select class="dropdown" aria-label={label} {value} onchange={(event) => onchange(event.currentTarget.value as T)}>
	{#each options as option (option.value)}
		<option value={option.value}>{option.label}</option>
	{/each}
</select>
