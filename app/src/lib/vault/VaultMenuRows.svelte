<!--
	@component
	The start screen menu's rows for the phone's vault (vault-menu.ts decides): "Install your vault" once its card was
	dismissed, and "Open Obsidian" once the vault is installed (the first time through Obsidian's guide).
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import Row from '../components/Row.svelte'
	import { vaultMenu } from './vault-menu.svelte'

	interface Props {
		/** A row was picked: the menu closes. */
		onpick: () => void
	}

	let { onpick }: Props = $props()
</script>

{#if vaultMenu.offersInstall}
	<Row icon="folder" label="Install your vault" detail="Put your vault on this phone, ready for Obsidian" onclick={() => { onpick(); void goto('/vault/install') }} />
{/if}
{#if vaultMenu.offersOpen}
	<Row icon="open" label="Open Obsidian" onclick={() => { onpick(); void vaultMenu.openObsidian() }} />
{/if}
