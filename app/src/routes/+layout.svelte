<!--
	The app's frame: starts the store, sends launches (widget taps, notifications) to their
	screen, sends an unpaired phone to pairing, tells once of a newer version, and shows notices.
-->
<script lang="ts">
	import '../app.css'
	import { goto } from '$app/navigation'
	import { page } from '$app/state'
	import NoticeBar from '#lib/components/NoticeBar.svelte'
	import { launchPath } from '#lib/launch.ts'
	import { call } from '#lib/native/index.ts'
	import { shouldAskNotifications } from '#lib/settings/notification-ask.ts'
	import { announceUpdate } from '#lib/settings/updates.svelte.ts'
	import { app } from '#lib/state.svelte.ts'

	let { children } = $props()

	$effect(() => {
		app.onLaunch = (launch) => void goto(launchPath(launch))
		return app.start()
	})

	// Once the app has started: is there a newer version? (The free APK only; at most a GitHub call a day.)
	let announced = false
	$effect(() => {
		if (!app.ready || announced) return
		announced = true
		void announceUpdate(() => void goto('/settings#updates'))
	})

	// While paired, changes arrive over a live connection when the app is on screen (pushes otherwise).
	$effect(() => {
		if (app.ready && app.paired) return app.listenLive()
	})

	// Reminders can't show without Android's notification permission, and nothing else asks for it: once
	// the phone is paired and has reminders planned, ask once by itself, with Android's prompt only
	// (later only Settings' Allow asks, and may open Android's settings).
	let askedNotifications = false
	$effect(() => {
		if (!app.ready || askedNotifications || !shouldAskNotifications(app.paired, app.status?.reminders)) return
		askedNotifications = true
		void call('requestPermission', { kind: 'notifications', promptOnly: true }).then(
			(status) => (app.status = status),
			// REPORT: the prompt didn't open; Settings still shows "Reminders are off" with its Allow button.
			(error) => console.error('[oxidian-companion] asking for notifications failed', error)
		)
	})

	// Until paired there's nothing to show but pairing (or joining, with a join link).
	$effect(() => {
		const free = page.url.pathname === '/pair' || page.url.pathname === '/join'
		if (app.ready && app.status && !app.paired && !free) void goto('/pair', { replace: true })
	})
</script>

<div class="app">
	{#if !app.ready}
		<div class="loading" aria-busy="true" aria-label="Loading"></div>
	{:else if app.loadError && !app.status}
		<div class="fatal" role="alert">
			<h1>The app couldn’t start</h1>
			<p>{app.loadError}</p>
			<button type="button" onclick={() => void app.reload(true)}>Try again</button>
		</div>
	{:else}
		{@render children()}
	{/if}
	<NoticeBar />
</div>

<style>
	.app {
		min-height: 100dvh;
		padding-left: var(--safe-left);
		padding-right: var(--safe-right);
	}
	.loading {
		height: 100dvh;
	}
	.fatal {
		padding: calc(var(--safe-top) + 48px) 24px;
	}
	.fatal button {
		min-height: 48px;
		padding: 0 20px;
		border-radius: 999px;
		border: none;
		background: var(--primary);
		color: var(--on-primary);
	}
</style>
