<!--
	@component
	The start screen's line about the phone's own Obsidian vault (vault-menu.ts decides): while paired and no vault is
	installed or linked here (and the server can make the phone a code, or a join link left one), the card "Vault not on
	your phone" with "Install your vault" (vault/install, the owner's flow) and an X that moves the offer into the menu;
	or how far an install is. Nothing once the vault is installed: "Open Obsidian" is in the menu (VaultMenuRows).
	Before all that, once per pairing on a phone without a screen lock: that links and installing need one
	(lock-notice.ts).
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import Button from '../components/Button.svelte'
	import IconButton from '../components/IconButton.svelte'
	import Row from '../components/Row.svelte'
	import { notices } from '../notices.svelte'
	import { app } from '../state.svelte'
	import { install } from './install/install.svelte'
	import { lockNoticeDue, lockNoticeSeen, rememberLockNotice } from './lock-notice'
	import { vaultMenu } from './vault-menu.svelte'

	$effect(() => install.follow())

	let seenFor = $state(lockNoticeSeen())
	const lockNotice = $derived(lockNoticeDue(app.status?.pairing ?? null, install.state?.screenLock ?? null, seenFor))
	const phase = $derived(install.state?.phase ?? 'idle')

	/** @description The screen-lock notice is said: it doesn't show again for this pairing. */
	function lockNoticeDone() {
		const pairing = app.status?.pairing
		if (!pairing) return
		rememberLockNotice(pairing)
		seenFor = lockNoticeSeen()
	}

	/** "Set a screen lock": Android's lock settings; the notice is done either way. */
	async function setLock() {
		await install.setLock()
		lockNoticeDone()
	}

	/** "Install your vault": the folder picker (on Documents), then the install screen with the folder picked. */
	async function start() {
		const picked = await install.pickFolder()
		if (picked && install.state?.phase === 'confirm') return void goto('/vault/install')
		if (install.error) notices.show(install.error, { tone: 'error' })
	}
</script>

{#if lockNotice}
	<div class="bar card install">
		<div class="head">
			<p class="title">Set a screen lock</p>
			<IconButton icon="close" label="Not now" onclick={lockNoticeDone} />
		</div>
		<p>Making links and installing your vault on this phone need a screen lock (a PIN, pattern or password), so only you can do them.</p>
		<Button icon="settings" wide onclick={() => void setLock()} disabled={install.busy}>Set a screen lock</Button>
	</div>
{:else if vaultMenu.card === 'installing'}
	<div class="bar card">
		<Row icon="folder" label={phase === 'failed' ? 'Your vault couldn’t be installed' : phase === 'confirm' ? 'Install your vault' : 'Installing your vault'} detail={install.state?.progress?.text ?? install.state?.location ?? null} onclick={() => void goto('/vault/install')} />
	</div>
{:else if vaultMenu.card === 'offer'}
	<div class="bar card install">
		<div class="head">
			<p class="title">Vault not on your phone</p>
			<IconButton icon="close" label="Not now" onclick={() => vaultMenu.dismissOffer()} />
		</div>
		<Button icon="folder" wide onclick={() => void start()} disabled={install.busy}>Install your vault</Button>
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
	.install {
		margin: 0 12px 6px;
		padding: 14px 16px;
		display: flex;
		flex-direction: column;
		gap: 10px;
		background: var(--primary-container);
		color: var(--on-primary-container);
		border-radius: var(--radius-m);
	}
	/* The title, with the X at its end; the X's 48 px target reaches into the card's padding. */
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin: -12px -12px -6px 0;
	}
	.title,
	.install p {
		margin: 0;
	}
	.title {
		font-weight: 600;
	}
</style>
