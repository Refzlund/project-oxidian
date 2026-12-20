<!--
	@component
	The start screen's menu button (☰), with a small dot while the menu offers an install the person dismissed and hasn't
	seen there yet (vault-menu.ts). Opening the menu counts as seeing it.
-->
<script lang="ts">
	import Icon from '../components/Icon.svelte'
	import IconButton from '../components/IconButton.svelte'
	import { vaultMenu } from './vault-menu.svelte'

	interface Props {
		/** Opens the menu. */
		onopen: () => void
	}

	let { onopen }: Props = $props()

	/** @description Opens the menu; its dot, if any, is seen. */
	function open() {
		vaultMenu.menuOpened()
		onopen()
	}
</script>

<IconButton label={vaultMenu.dot ? 'Menu, vault not installed' : 'Menu'} onclick={open}>
	<span class="menu">
		<Icon name="menu" />
		{#if vaultMenu.dot}<span class="dot" aria-hidden="true"></span>{/if}
	</span>
</IconButton>

<style>
	.menu {
		position: relative;
		display: inline-grid;
		place-items: center;
	}
	.dot {
		position: absolute;
		top: -2px;
		right: -3px;
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--primary);
		box-shadow: 0 0 0 2px var(--bg);
	}
</style>
