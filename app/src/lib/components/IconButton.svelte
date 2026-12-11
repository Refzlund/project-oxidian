<!--
	@component
	A round 48 px icon button. `label` is required: it is the button's accessible name.
-->
<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { HTMLButtonAttributes } from 'svelte/elements'
	import Icon from './Icon.svelte'
	import type { IconName } from './icons'

	interface Props extends HTMLButtonAttributes {
		icon?: IconName
		label: string
		/** Shown pressed (a selected tool). */
		active?: boolean
		/** Custom content instead of an icon (the "today" date box). */
		children?: Snippet
	}

	let { icon, label, active = false, type = 'button', children, ...rest }: Props = $props()
</script>

<button {type} class="icon-button" class:active aria-label={label} title={label} aria-pressed={active || undefined} {...rest}>
	{#if children}{@render children()}{:else if icon}<Icon name={icon} />{/if}
</button>

<style>
	.icon-button {
		display: inline-grid;
		place-items: center;
		width: var(--tap);
		height: var(--tap);
		flex: none;
		border: none;
		border-radius: 50%;
		background: transparent;
		color: inherit;
		cursor: pointer;
	}
	.icon-button:active {
		background: var(--surface-2);
	}
	.icon-button:disabled {
		opacity: 0.35;
		cursor: default;
	}
	.active {
		background: var(--primary-container);
		color: var(--on-primary-container);
	}
</style>
