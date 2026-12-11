<!--
	@component
	A row of mutually exclusive choices (Month / Week / Schedule, 1 / 3 / 5 / 7 days).
-->
<script lang="ts" generics="T extends string | number">
	interface Props {
		options: readonly { value: T; label: string }[]
		value: T
		/** Names the group for screen readers. */
		label: string
		onchange?: (value: T) => void
	}

	let { options, value = $bindable(), label, onchange }: Props = $props()
</script>

<div class="segmented" role="radiogroup" aria-label={label}>
	{#each options as option (option.value)}
		<button
			type="button"
			role="radio"
			aria-checked={option.value === value}
			onclick={() => {
				value = option.value
				onchange?.(option.value)
			}}>{option.label}</button
		>
	{/each}
</div>

<style>
	.segmented {
		display: flex;
		padding: 3px;
		border-radius: 999px;
		background: var(--surface-2);
	}
	button {
		flex: 1;
		min-height: 40px;
		padding: 0 12px;
		border: none;
		border-radius: 999px;
		background: transparent;
		color: var(--muted);
		font-weight: 600;
		font-size: 14px;
		cursor: pointer;
		white-space: nowrap;
	}
	button[aria-checked='true'] {
		background: var(--bg);
		color: var(--on-bg);
		box-shadow: 0 1px 3px rgb(0 0 0 / 0.15);
	}
</style>
