<!--
	Install the vault on this phone (Docs/Easy setup (design).md, section 5): the person picks a folder with
	Android's folder picker, the app writes the vault there with the code it kept from the join link, then
	opens it in Obsidian, or offers Obsidian on Google Play when it isn't installed. How to open the folder
	by hand is always said too: whether Obsidian opens a vault it has never seen is not known.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import Button from '#lib/components/Button.svelte'
	import Row from '#lib/components/Row.svelte'
	import TopBar from '#lib/components/TopBar.svelte'
	import { call, failureText } from '#lib/native/index.ts'
	import { notices } from '#lib/notices.svelte.ts'
	import { app } from '#lib/state.svelte.ts'

	const vault = $derived(app.status?.vault ?? null)
	const until = $derived(vault?.expires ? new Date(vault.expires).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : null)
	const asker = $derived(vault?.by || 'whoever invited you')

	let busy = $state(false)
	let error = $state<string | null>(null)

	async function install() {
		busy = true
		error = null
		try {
			const result = await call('installVault', {})
			if (result.state === 'installed') notices.show('The vault is on this phone')
		} catch (e) {
			// REPORT: said on screen in the native side's words; nothing half-written is left behind.
			console.error('[oxidian-companion] installing the vault failed', e)
			error = failureText(e)
		} finally {
			busy = false
			// Either way the state may have moved on (installed, or the code found spent).
			await app.reload(false)
		}
	}

	async function openObsidian() {
		error = null
		try {
			await call('openVault', {})
		} catch (e) {
			// REPORT: said on screen; Obsidian may have been removed meanwhile.
			console.error('[oxidian-companion] opening Obsidian failed', e)
			error = failureText(e)
			await app.reload(false)
		}
	}

	async function getObsidian() {
		error = null
		try {
			await call('getObsidian', {})
		} catch (e) {
			// REPORT: said on screen (no Play app and no browser).
			console.error('[oxidian-companion] opening Google Play failed', e)
			error = failureText(e)
		}
	}

	async function hide() {
		try {
			app.status = await call('forgetVaultCode', {})
			await goto('/', { replace: true })
		} catch (e) {
			// REPORT: said on screen; the notice simply stays.
			console.error('[oxidian-companion] forgetting the vault code failed', e)
			error = failureText(e)
		}
	}
</script>

<TopBar title="Obsidian on this phone" onback={() => (history.length > 1 ? history.back() : void goto('/'))} />

<main class="vault">
	{#if vault?.state === 'ready'}
		<section>
			<h2>Install the vault on this phone</h2>
			<p>
				The app makes a folder for the vault <strong>{vault.vaultName}</strong>, with Oxidian already in it, in a place you pick. <strong>Documents</strong>
				is a good place. Nothing already there is changed.
			</p>
			{#if until}<p class="small">The code for it works until {until}.</p>{/if}
			<Button icon="folder" wide onclick={() => void install()} disabled={busy}>{busy ? 'Setting up the vault…' : 'Choose a folder'}</Button>
		</section>
	{:else if vault?.state === 'installed' && vault.installed}
		<section>
			<h2>The vault is on this phone</h2>
			<Row icon="folder" label={vault.installed.folder} detail={vault.installed.location} />
			{#if vault.obsidian}
				<Button icon="open" wide onclick={() => void openObsidian()}>Open Obsidian</Button>
			{:else}
				<p>Obsidian isn’t on this phone yet.</p>
				<Button icon="open" wide onclick={() => void getObsidian()}>Get Obsidian on Google Play</Button>
				<p class="small">Then come back here and tap <strong>Open Obsidian</strong>.</p>
			{/if}
		</section>
		<section>
			<h3>If Obsidian doesn’t show the vault</h3>
			<ol>
				<li>In Obsidian, choose <strong>Open folder as vault</strong>.</li>
				<li>Pick the folder <strong>{vault.installed.location}</strong>.</li>
			</ol>
			<p class="small">
				Obsidian may ask whether you trust the vault’s author. Choose <strong>Trust author and enable plugins</strong>: that turns on Oxidian, which then
				joins by itself.
			</p>
		</section>
	{:else if vault?.state === 'expired'}
		<section>
			<h2>The code for the vault has run out</h2>
			<p>It was used, it expired, or it was cancelled. Ask {asker} for a new join link, and open it on this phone.</p>
			<Button variant="outline" onclick={() => void hide()}>Hide this</Button>
		</section>
	{:else}
		<section>
			<h2>No vault to install</h2>
			<p>Open a join link on this phone to get one: the app then offers to install the vault here.</p>
		</section>
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}
</main>

<style>
	.vault {
		max-width: 560px;
		margin: 0 auto;
		padding: 8px 20px calc(var(--safe-bottom) + 24px);
		display: flex;
		flex-direction: column;
		gap: 24px;
	}
	section {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	h2,
	h3,
	p,
	ol {
		margin: 0;
	}
	h2 {
		font-size: 20px;
	}
	h3 {
		font-size: 16px;
	}
	ol {
		padding-left: 22px;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.small {
		font-size: 14px;
		color: var(--muted);
	}
	.error {
		padding: 12px 14px;
		border-radius: var(--radius-s);
		background: var(--danger-container);
		color: var(--danger);
	}
</style>
