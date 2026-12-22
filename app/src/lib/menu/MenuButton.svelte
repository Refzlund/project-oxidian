<!--
	@component
	The start screen's menu button (☰), with one small dot fed by every reason the menu has something new (menu-dot.ts):
	an update to install (updates.svelte.ts), a vault not installed on the phone (vault-menu.ts). Opening the menu counts
	as seeing each; their rows stay in the menu.
-->
<script lang="ts">
	import Icon from '../components/Icon.svelte'
	import IconButton from '../components/IconButton.svelte'
	import { updates } from '../settings/updates.svelte'
	import { vaultMenu } from '../vault/vault-menu.svelte'
	import { menuDot, menuLabel } from './menu-dot'

	interface Props {
		/** Opens the menu. */
		onopen: () => void
	}

	let { onopen }: Props = $props()

	const reasons = $derived([
		{ show: updates.dot, label: 'update available' },
		{ show: vaultMenu.dot, label: 'vault not installed' }
	])

	/** @description Opens the menu; every reason's dot is seen. */
	function open() {
		updates.menuOpened()
		vaultMenu.menuOpened()
		onopen()
	}
</script>

<IconButton label={menuLabel(reasons)} onclick={open}>
	<span class="menu">
		<Icon name="menu" />
		{#if menuDot(reasons)}<span class="dot" aria-hidden="true"></span>{/if}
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
