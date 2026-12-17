<!--
	@component
	One of a few choices as a row of chips (they wrap): the chosen one filled, with a tick. A choice whose
	effect you want to SEE (a widget's look, next to its preview) is made here, in place.
-->
<script lang="ts" generics="T extends string | number">
	import Icon from '#lib/components/Icon.svelte'

	interface Props {
		/** Names the choice for screen readers. */
		label: string
		options: readonly { value: T; label: string }[]
		value: T
		onchange: (value: T) => void
	}

	let { label, options, value, onchange }: Props = $props()
</script>

<div class="chips" role="radiogroup" aria-label={label}>
	{#each options as option (option.value)}
		{@const chosen = option.value === value}
		<button type="button" class="chip" class:chosen role="radio" aria-checked={chosen} onclick={() => chosen || onchange(option.value)}>
			{#if chosen}<Icon name="check" size={18} />{/if}
			<span>{option.label}</span>
		</button>
	{/each}
</div>

<style>
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 38px;
		padding: 0 16px;
		border: 1px solid var(--outline);
		border-radius: 999px;
		background: transparent;
		font-size: 15px;
		cursor: pointer;
	}
	.chip.chosen {
		padding-left: 12px;
		border-color: var(--primary-container);
		background: var(--primary-container);
		color: var(--on-primary-container);
		font-weight: 600;
	}
</style>
