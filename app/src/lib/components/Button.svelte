<!--
	@component
	The app's button: filled (main action), tonal, outline, text or danger, with an optional icon.
	Forwards every other attribute (type, disabled, onclick, aria-*) to the <button>.
-->
<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { HTMLButtonAttributes } from 'svelte/elements'
	import Icon from './Icon.svelte'
	import type { IconName } from './icons'

	interface Props extends HTMLButtonAttributes {
		variant?: 'filled' | 'tonal' | 'outline' | 'text' | 'danger'
		icon?: IconName
		/** Stretches to the container's width. */
		wide?: boolean
		children?: Snippet
	}

	let { variant = 'filled', icon, wide = false, type = 'button', children, ...rest }: Props = $props()
</script>

<button {type} class="button {variant}" class:wide {...rest}>
	{#if icon}<Icon name={icon} size={20} />{/if}
	{#if children}<span>{@render children()}</span>{/if}
</button>

<style>
	.button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		min-height: 44px;
		padding: 0 20px;
		border: none;
		border-radius: 999px;
		font-weight: 600;
		font-size: 15px;
		cursor: pointer;
		transition: filter 120ms, background 120ms;
	}
	.button:active {
		filter: brightness(0.92);
	}
	.button:disabled {
		opacity: 0.45;
		cursor: default;
	}
	.wide {
		width: 100%;
	}
	.filled {
		background: var(--primary);
		color: var(--on-primary);
	}
	.tonal {
		background: var(--primary-container);
		color: var(--on-primary-container);
	}
	.outline {
		background: transparent;
		color: var(--primary);
		border: 1px solid var(--outline);
	}
	.text {
		background: transparent;
		color: var(--primary);
		padding: 0 12px;
	}
	.danger {
		background: var(--danger-container);
		color: var(--danger);
	}
</style>
