<!--
	@component
	The start screen's line about the phone's own Obsidian vault (Docs/Easy setup (design).md, section 5):
	"Install the vault on this phone" while a join link's code is kept, a notice when that code ran out, or
	"Open Obsidian" once the vault is installed. Nothing otherwise.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import Button from '../components/Button.svelte'
	import Row from '../components/Row.svelte'
	import { call, failureText } from '../native'
	import { notices } from '../notices.svelte'
	import { app } from '../state.svelte'

	const vault = $derived(app.status?.vault ?? null)

	/** Opens Obsidian, or the vault screen (with its Google Play button) when Obsidian isn't installed. */
	async function open() {
		if (!vault?.obsidian) return void goto('/vault')
		try {
			await call('openVault', {})
		} catch (error) {
			// REPORT: shown plainly; the vault screen says how to open it by hand.
			console.error('[oxidian-companion] opening Obsidian failed', error)
			notices.show(failureText(error), { tone: 'error' })
		}
	}
</script>

{#if vault?.state === 'ready'}
	<div class="bar card">
		<Row icon="folder" label="Install the vault on this phone" detail="{vault.vaultName}, from {vault.by || 'your invite'}" onclick={() => void goto('/vault')} />
	</div>
{:else if vault?.state === 'expired'}
	<div class="bar card">
		<Row icon="warning" label="The vault’s code has run out" detail="Ask {vault.by || 'whoever invited you'} for a new join link" tone="warning" onclick={() => void goto('/vault')} />
	</div>
{:else if vault?.state === 'installed'}
	<div class="bar">
		<Button variant="tonal" icon="open" wide onclick={() => void open()}>Open Obsidian</Button>
	</div>
{/if}

<style>
	.bar {
		padding: 0 12px 6px;
	}
	.card :global(.row) {
		background: var(--primary-container);
		color: var(--on-primary-container);
		border-radius: var(--radius-m);
	}
</style>
