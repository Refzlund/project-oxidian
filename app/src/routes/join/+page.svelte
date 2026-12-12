<!--
	A join link (Docs/Easy setup (design).md, section 5): says who invited whom (asking the server, which
	uses nothing up), asks a new person's name and this phone's name, then joins. The app becomes that
	person's phone app, and keeps a second code for an Obsidian vault on this phone: the start screen then
	offers "Install the vault on this phone". Already paired, the plan the native side decided is said
	plainly: the pairing stays (a link for the same person), or joining replaces it once confirmed.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import { page } from '$app/state'
	import Button from '#lib/components/Button.svelte'
	import ChoiceSheet from '#lib/components/ChoiceSheet.svelte'
	import Field from '#lib/components/Field.svelte'
	import { defaultDeviceName } from '#lib/device-name.ts'
	import type { JoinPreview } from '#lib/native/contract.ts'
	import { call, failureText } from '#lib/native/index.ts'
	import { app } from '#lib/state.svelte.ts'

	const link = $derived(page.url.searchParams.get('link') ?? '')

	let preview = $state<JoinPreview | null>(null)
	let loading = $state(true)
	let loadError = $state<string | null>(null)
	let personName = $state('')
	let deviceName = $state(defaultDeviceName())
	let busy = $state(false)
	let error = $state<string | null>(null)
	let confirmReplace = $state(false)

	const person = $derived(preview?.info.kind === 'person')
	const host = $derived(preview ? preview.server.replace(/^https?:\/\//, '') : '')
	const expires = $derived(preview ? new Date(preview.info.expires).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '')
	const pairedHost = $derived(app.status?.pairing?.server.replace(/^https?:\/\//, '') ?? '')

	$effect(() => {
		void look(link)
	})

	/** Asks the server what the link is for; an older answer for another link is dropped. */
	async function look(current: string) {
		loading = true
		loadError = null
		preview = null
		try {
			const answer = await call('joinInfo', { link: current })
			if (current === link) preview = answer
		} catch (e) {
			// REPORT: said on screen in the native side's words; the cause goes to the log.
			console.error('[oxidian-companion] reading the join link failed', e)
			if (current === link) loadError = failureText(e)
		} finally {
			if (current === link) loading = false
		}
	}

	/** Checks the names, then joins (a replacement asks first). */
	function start() {
		if (!preview) return
		if (preview.plan !== 'keep') {
			if (person && !personName.trim()) {
				error = 'Type your name, so the others in the vault can tell who joined.'
				return
			}
			if (!deviceName.trim()) {
				error = 'Give this phone a name, so you can tell it apart in Obsidian.'
				return
			}
		}
		if (preview.plan === 'replace') confirmReplace = true
		else void join()
	}

	async function join() {
		confirmReplace = false
		if (!preview) return
		busy = true
		error = null
		try {
			app.status = await call('join', {
				link,
				deviceName: deviceName.trim(),
				personName: person ? personName.trim() : null,
				replace: preview.plan === 'replace'
			})
			await app.reload(true)
			await goto('/', { replace: true })
		} catch (e) {
			// REPORT: said on screen; the old pairing (if any) is untouched when the claim fails.
			console.error('[oxidian-companion] joining failed', e)
			error = failureText(e)
		} finally {
			busy = false
		}
	}

	function leave() {
		void goto(app.paired ? '/' : '/pair', { replace: true })
	}
</script>

<main class="join">
	<header>
		<div class="logo" aria-hidden="true"></div>
		<h1>{preview ? `Join ${preview.info.vaultName}` : 'Join a vault'}</h1>
	</header>

	{#if loading}
		<p class="lead" aria-busy="true">Looking at the link…</p>
	{:else if loadError || !preview}
		<p class="error" role="alert">{loadError ?? 'That link couldn’t be read.'}</p>
		<div class="buttons">
			<Button variant="tonal" onclick={() => void look(link)}>Try again</Button>
			<Button variant="text" onclick={leave}>Back</Button>
		</div>
	{:else}
		<section class="intro">
			{#if person}
				<p><strong>{preview.info.by || 'Someone'}</strong> invited you to the Obsidian vault <strong>{preview.info.vaultName}</strong>.</p>
			{:else}
				<p>
					<strong>{preview.info.by || 'Someone'}</strong> made this link to add a device for <strong>{preview.info.personName}</strong> to the vault
					<strong>{preview.info.vaultName}</strong>.
				</p>
			{/if}
			<p class="small">On {host}. The link works once, until {expires}. Looking at it doesn’t use it up.</p>
		</section>

		{#if preview.plan === 'keep'}
			<p class="note">
				This app is already paired as <strong>{app.status?.pairing?.personName}</strong>, so it stays as it is. The link is kept on this phone for
				installing the vault in Obsidian.
			</p>
		{:else}
			<p class="note">
				Joining sets up this app with the vault’s calendar, and keeps a second code on this phone, so you can then install the vault itself in
				Obsidian.
			</p>
			{#if preview.plan === 'replace'}
				<p class="warning">
					This app is paired with <strong>{app.status?.pairing?.personName || 'someone'}</strong> on <strong>{pairedHost}</strong>. Joining pairs it with
					<strong>{preview.info.vaultName}</strong> on <strong>{host}</strong> instead: this phone is removed from
					{app.status?.pairing?.personName || 'that person'}’s devices, and the app forgets its copy of those notes.
				</p>
			{/if}
		{/if}

		<form
			onsubmit={(e) => {
				e.preventDefault()
				start()
			}}
		>
			{#if preview.plan !== 'keep'}
				{#if person}
					<Field label="Your name" bind:value={personName} hint="How the others in the vault see you." autocomplete="name" />
				{/if}
				<Field label="This phone’s name" bind:value={deviceName} hint="Shown in Obsidian among your devices." autocomplete="off" />
			{/if}
			{#if error}<p class="error" role="alert">{error}</p>{/if}
			<Button type="submit" wide disabled={busy}>
				{busy ? 'Joining…' : preview.plan === 'keep' ? 'Keep it for the vault' : preview.plan === 'replace' ? 'Join instead' : 'Join'}
			</Button>
			<Button variant="text" wide onclick={leave} disabled={busy}>Not now</Button>
		</form>
	{/if}
</main>

<ChoiceSheet
	open={confirmReplace}
	title="Replace this phone’s pairing?"
	message="The app forgets the vault it is paired with now and its copy of those notes, then joins {preview?.info.vaultName ?? 'the new vault'} on {host}."
	choices={[
		{ value: true, label: 'Join and replace', icon: 'check' },
		{ value: false, label: 'Keep the pairing', icon: 'close' }
	]}
	onpick={(yes) => (yes ? void join() : (confirmReplace = false))}
	onclose={() => (confirmReplace = false)}
/>

<style>
	.join {
		max-width: 520px;
		margin: 0 auto;
		padding: calc(var(--safe-top) + 32px) 24px calc(var(--safe-bottom) + 24px);
		display: flex;
		flex-direction: column;
		gap: 20px;
	}
	.logo {
		width: 56px;
		height: 56px;
		border-radius: 16px;
		background: linear-gradient(135deg, var(--primary), #8e5cf7);
	}
	h1 {
		margin: 16px 0 0;
		font-size: 26px;
		line-height: 1.2;
		overflow-wrap: anywhere;
	}
	.intro p {
		margin: 0 0 8px;
	}
	.lead,
	.small,
	.note {
		margin: 0;
		color: var(--muted);
	}
	.small {
		font-size: 14px;
	}
	.warning,
	.error {
		margin: 0;
		padding: 12px 14px;
		border-radius: var(--radius-s);
	}
	.warning {
		background: var(--warning-container);
		color: var(--warning);
	}
	.error {
		background: var(--danger-container);
		color: var(--danger);
	}
	form {
		display: flex;
		flex-direction: column;
		gap: 16px;
	}
	.buttons {
		display: flex;
		gap: 8px;
	}
</style>
