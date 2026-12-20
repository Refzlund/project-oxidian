<!--
	@component
	The start screen's line about the phone's own Obsidian vault: while paired and no vault is installed or linked here
	(and the server can make the phone a code, or a join link left one), the card "Vault not on your phone" with "Install
	your vault" (vault/install, the owner's flow), or how far an install is;
	"Open Obsidian" once the vault is installed. Nothing otherwise. Before all that, once per pairing on a phone without a
	screen lock: that links and installing need one (lock-notice.ts).
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import Button from '../components/Button.svelte'
	import Row from '../components/Row.svelte'
	import { call, failureText } from '../native'
	import { notices } from '../notices.svelte'
	import { app } from '../state.svelte'
	import { install } from './install/install.svelte'
	import { lockNoticeDue, lockNoticeSeen, rememberLockNotice } from './lock-notice'

	$effect(() => install.follow())

	const vault = $derived(app.status?.vault ?? null)
	const paired = $derived(app.status?.pairing != null)
	let seenFor = $state(lockNoticeSeen())
	const lockNotice = $derived(lockNoticeDue(app.status?.pairing ?? null, install.state?.screenLock ?? null, seenFor))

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
	/**
	 * The offer to install: not with a vault folder already linked (the vault is on the phone), nor where it can only end
	 * in "this server can't": a server too old to make the phone's codes, and no join link's code to use instead.
	 */
	const offer = $derived(paired && !vault?.link && !(install.state?.serverReady === false && vault?.state !== 'ready'))
	const phase = $derived(install.state?.phase ?? 'idle')
	/** An install picked, started, running or stopped: its screen says where it is. */
	const underway = $derived(phase !== 'idle' && phase !== 'done')

	/** Opens Obsidian; the install screen first while its guide to Obsidian's first taps hasn't been shown. */
	async function open() {
		if (!vault?.obsidian || (phase === 'done' && install.state?.guideSeen === false)) return void goto(phase === 'done' ? '/vault/install' : '/vault')
		try {
			await call('openVault', {})
		} catch (error) {
			// REPORT: shown plainly; the vault screen says how to open it by hand.
			console.error('[oxidian-companion] opening Obsidian failed', error)
			notices.show(failureText(error), { tone: 'error' })
		}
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
		<p class="title">Set a screen lock</p>
		<p>Making links and installing your vault on this phone need a screen lock (a PIN, pattern or password), so only you can do them.</p>
		<Button icon="settings" wide onclick={() => void setLock()} disabled={install.busy}>Set a screen lock</Button>
		<Button variant="text" onclick={lockNoticeDone}>Not now</Button>
	</div>
{:else if vault?.state === 'installed'}
	<div class="bar">
		<Button variant="tonal" icon="open" wide onclick={() => void open()}>Open Obsidian</Button>
	</div>
{:else if paired && underway}
	<div class="bar card">
		<Row icon="folder" label={phase === 'failed' ? 'Your vault couldn’t be installed' : phase === 'confirm' ? 'Install your vault' : 'Installing your vault'} detail={install.state?.progress?.text ?? install.state?.location ?? null} onclick={() => void goto('/vault/install')} />
	</div>
{:else if offer}
	<div class="bar card install">
		<p class="title">Vault not on your phone</p>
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
	.title,
	.install p {
		margin: 0;
	}
	.title {
		font-weight: 600;
	}
</style>
