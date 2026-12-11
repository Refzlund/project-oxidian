<!--
	@component
	A screen's top bar: a back button (when `onback` is given), the title, and actions on the right.
-->
<script lang="ts">
	import type { Snippet } from 'svelte'
	import IconButton from './IconButton.svelte'

	interface Props {
		title?: string
		onback?: () => void
		/** The back button's label (default "Back"). */
		backLabel?: string
		actions?: Snippet
		/** Replaces the title (a search field, a big month name). */
		center?: Snippet
	}

	let { title = '', onback, backLabel = 'Back', actions, center }: Props = $props()
</script>

<header class="top-bar">
	{#if onback}<IconButton icon="back" label={backLabel} onclick={onback} />{/if}
	<div class="center">
		{#if center}{@render center()}{:else}<h1>{title}</h1>{/if}
	</div>
	{#if actions}<div class="actions">{@render actions()}</div>{/if}
</header>

<style>
	.top-bar {
		display: flex;
		align-items: center;
		gap: 4px;
		min-height: 64px;
		padding: calc(var(--safe-top) + 4px) 4px 4px;
		background: var(--bg);
	}
	.center {
		flex: 1;
		min-width: 0;
		padding: 0 8px;
	}
	h1 {
		margin: 0;
		font-size: 22px;
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.actions {
		display: flex;
		align-items: center;
	}
</style>
