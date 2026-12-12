<!--
	First run: pair this phone with a vault. Explains the steps in Obsidian, then scans the QR code
	(the barcode-scanner plugin) or takes the pairing link pasted in. A join link (someone's invite, or
	the join page's address scanned off a screen) goes on to the join screen. Errors are said plainly.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import Button from '#lib/components/Button.svelte'
	import Field from '#lib/components/Field.svelte'
	import { defaultDeviceName } from '#lib/device-name.ts'
	import { isJoinLink } from '#lib/join-link.ts'
	import { call, failureText, isNative } from '#lib/native/index.ts'
	import { app } from '#lib/state.svelte.ts'

	let link = $state('')
	let deviceName = $state(defaultDeviceName())
	let busy = $state(false)
	let error = $state<string | null>(null)

	/** Plain words for what went wrong while pairing. */
	function pairingError(error: unknown): string {
		const text = error instanceof Error ? error.message : String(error)
		if (/expired/i.test(text)) return 'That code has expired. Make a new one in Obsidian and scan it again.'
		if (/offline|network|connect/i.test(text)) return 'The phone couldn’t reach your sync server. Check the internet connection and try again.'
		if (/used|claimed|invalid code/i.test(text)) return 'That code was already used. Make a new one in Obsidian.'
		return failureText(error)
	}

	async function pair(payload: string) {
		if (!payload.trim()) {
			error = 'Paste the pairing link first, or scan the QR code.'
			return
		}
		// Someone's invite: the join screen says who it's from before anything is used.
		if (isJoinLink(payload)) {
			await goto(`/join?${new URLSearchParams({ link: payload.trim() })}`)
			return
		}
		if (!deviceName.trim()) {
			error = 'Give this phone a name, so you can tell it apart in Obsidian.'
			return
		}
		busy = true
		error = null
		try {
			app.status = await call('pair', { payload: payload.trim(), deviceName: deviceName.trim() })
			await app.reload(true)
			await goto('/', { replace: true })
		} catch (e) {
			// REPORT: shown on screen in plain words; the cause goes to the log.
			console.error('[oxidian-companion] pairing failed', e)
			error = pairingError(e)
		} finally {
			busy = false
		}
	}

	async function scan() {
		error = null
		if (!isNative()) {
			error = 'Scanning works in the phone app. Here, paste the pairing link instead.'
			return
		}
		try {
			const scanner = await import('@tauri-apps/plugin-barcode-scanner')
			const permission = await scanner.requestPermissions()
			if (permission !== 'granted') {
				error = 'The app needs the camera to scan the code. Allow it in Android’s settings, or paste the link instead.'
				return
			}
			// → GOTCHA: the camera covers the app with no cancel button, and Back with no page to go back to only
			//   sends the app to the background (MainActivity), so reopening it showed the camera again. While
			//   scanning, Back cancels the scan instead (the "cancelled" error below is harmless).
			const { onBackButtonPress } = await import('@tauri-apps/api/app')
			const back = await onBackButtonPress(() => void scanner.cancel())
			let result: Awaited<ReturnType<typeof scanner.scan>>
			try {
				result = await scanner.scan({ formats: [scanner.Format.QRCode] })
			} finally {
				await back.unregister()
			}
			await pair(result.content)
		} catch (e) {
			// REPORT: a cancelled or failed scan is said plainly; pasting still works.
			console.error('[oxidian-companion] scanning failed', e)
			// The plugin rejects with `{message: 'cancelled'}`, an object, not a string or an Error.
			const message = e instanceof Error ? e.message : typeof e === 'object' && e !== null && 'message' in e ? String(e.message) : String(e)
			error = /cancel/i.test(message) ? null : 'The code couldn’t be read. Try again, or paste the link instead.'
		}
	}
</script>

<main class="pair">
	<header>
		<div class="logo" aria-hidden="true"></div>
		<h1>Project Oxidian Companion App</h1>
		<p class="lead">Your calendar, reminders and lists from your Obsidian vault, on this phone.</p>
	</header>

	<section class="steps" aria-labelledby="steps-title">
		<h2 id="steps-title">Pair with your vault</h2>
		<ol>
			<li>On your computer, open Obsidian.</li>
			<li>Go to <strong>Settings → Project Oxidian → Sync</strong>.</li>
			<li>Choose <strong>Pair phone app</strong>, and pick the folders this phone may see.</li>
			<li>Scan the QR code it shows, or copy its link and paste it below.</li>
		</ol>
		<p class="lead">Invited by someone? Scan the QR code of their join link, or paste the link below.</p>
	</section>

	<form
		onsubmit={(e) => {
			e.preventDefault()
			void pair(link)
		}}
	>
		<Field label="This phone’s name" bind:value={deviceName} hint="Shown in Obsidian under your paired devices." autocomplete="off" />
		<Button icon="qr" wide onclick={() => void scan()} disabled={busy}>Scan QR code</Button>
		<div class="or" aria-hidden="true"><span>or</span></div>
		<Field label="Pairing or join link" bind:value={link} placeholder="oxidian://pair?… or …/join/…" autocomplete="off" autocapitalize="off" spellcheck={false} />
		{#if error}<p class="error" role="alert">{error}</p>{/if}
		<Button type="submit" variant="tonal" wide disabled={busy}>{busy ? 'Pairing…' : 'Pair with the link'}</Button>
	</form>

	<p class="footer">Released by Uidini · for Obsidian</p>
</main>

<style>
	.pair {
		max-width: 520px;
		margin: 0 auto;
		padding: calc(var(--safe-top) + 32px) 24px calc(var(--safe-bottom) + 24px);
		display: flex;
		flex-direction: column;
		gap: 28px;
	}
	.logo {
		width: 56px;
		height: 56px;
		border-radius: 16px;
		background: linear-gradient(135deg, var(--primary), #8e5cf7);
	}
	h1 {
		margin: 16px 0 8px;
		font-size: 26px;
		line-height: 1.2;
	}
	.lead {
		margin: 0;
		color: var(--muted);
	}
	h2 {
		margin: 0 0 8px;
		font-size: 17px;
	}
	.steps .lead {
		margin-top: 12px;
	}
	ol {
		margin: 0;
		padding-left: 22px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	form {
		display: flex;
		flex-direction: column;
		gap: 16px;
	}
	.or {
		display: flex;
		align-items: center;
		gap: 12px;
		color: var(--muted);
		font-size: 14px;
	}
	.or::before,
	.or::after {
		content: '';
		flex: 1;
		border-top: 1px solid var(--outline);
	}
	.error {
		margin: 0;
		padding: 12px 14px;
		border-radius: var(--radius-s);
		background: var(--danger-container);
		color: var(--danger);
	}
	.footer {
		margin: 0;
		text-align: center;
		color: var(--faint);
		font-size: 13px;
	}
</style>
