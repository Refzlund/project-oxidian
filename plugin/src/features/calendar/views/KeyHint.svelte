<!--
	The key that presses a button, drawn inside it: Enter (the return arrow), or Ctrl/Cmd + Enter.
	Hidden on phones and tablets, which usually have no keyboard to press it with.
-->
<script lang="ts">
	import { Platform } from 'obsidian'
	import { icon } from './icon'

	interface Props {
		/** Whether Ctrl (Cmd on a Mac) is held with Enter. */
		mod?: boolean
	}

	let { mod = false }: Props = $props()
</script>

{#if !Platform.isMobile}
	<kbd class="oxc-key" aria-hidden="true">
		{#if mod}<span>{Platform.isMacOS ? '⌘' : 'Ctrl'}</span>{/if}
		<span class="oxc-key-icon" {@attach icon('lucide-corner-down-left')}></span>
	</kbd>
{/if}

<style>
	.oxc-key {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		margin-left: var(--size-4-1);
		padding: 0 4px;
		border: 1px solid currentColor;
		border-radius: var(--radius-s);
		font-family: inherit;
		font-size: var(--font-ui-smaller);
		line-height: 1.4;
		opacity: 0.7;
		background: none;
		color: inherit;
		box-shadow: none;
	}
	.oxc-key-icon {
		display: inline-flex;
		--icon-size: 12px;
	}
	.oxc-key-icon :global(svg) {
		width: 12px;
		height: 12px;
	}
</style>
