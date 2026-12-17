<!--
	Settings · Updates and about: updates and Donate (the free APK only), then About. Tapping About ten times
	switches the supporter look (gold horns), paid or not (about-taps.ts).
-->
<script lang="ts">
	import Button from '#lib/components/Button.svelte'
	import { DONATE_URL } from '#lib/links.ts'
	import { call } from '#lib/native/index.ts'
	import { notices } from '#lib/notices.svelte.ts'
	import { switchedText, tapAbout } from '#lib/settings/about-taps.ts'
	import { savePrefs } from '#lib/settings/actions.ts'
	import { progressText, updateLine } from '#lib/settings/updates.ts'
	import { updates } from '#lib/settings/updates.svelte.ts'
	import SettingRow from '#lib/settings/ui/SettingRow.svelte'
	import SettingsGroup from '#lib/settings/ui/SettingsGroup.svelte'
	import SettingsPage from '#lib/settings/ui/SettingsPage.svelte'
	import { app } from '#lib/state.svelte.ts'

	const status = $derived(app.status)
	const update = $derived(updateLine(updates.info))
	/** The release's notes, as plain lines: the first few, for a glance. */
	const releaseNotes = $derived(updates.info?.latest?.notes.split('\n').slice(0, 8).join('\n').trim() ?? '')

	// What the updater knows (it asks GitHub at most once a day by itself), and again on coming back from
	// Android's "Install unknown apps" page, so the page says whether installing is allowed now.
	$effect(() => {
		void updates.check(false)
		const back = () => document.visibilityState === 'visible' && void updates.check(false)
		document.addEventListener('visibilitychange', back)
		return () => document.removeEventListener('visibilitychange', back)
	})

	/** Taps on About so far on this visit. */
	let taps = 0

	/** @description One more tap on About: a countdown from the seventh, and the switch on the tenth. */
	async function tapped() {
		const tap = tapAbout(taps, app.supporter)
		taps = tap.count
		if (tap.countdown) notices.show(tap.countdown)
		if (tap.switchTo === null) return
		if (await savePrefs({ supporter: tap.switchTo })) notices.show(switchedText(tap.switchTo))
	}
</script>

<SettingsPage title={updates.info?.enabled || status?.flavor === 'direct' ? 'Updates and about' : 'About'}>
	{#if updates.info?.enabled}
		{@const info = updates.info}
		<SettingsGroup title="Updates" footer="Updates come from the app’s releases on GitHub.">
			<SettingRow icon={update.tone === 'available' ? 'info' : 'refresh'} label="Version {info.current}" detail={update.text} tone={update.tone === 'warning' ? 'warning' : update.tone === 'available' ? 'value' : 'muted'} />
			{#if info.latest}
				{@const latest = info.latest}
				{#if releaseNotes}<p class="notes">{releaseNotes}</p>{/if}
				{#if updates.progress}<p class="note" role="status">{progressText(updates.progress)}</p>{/if}
				{#if updates.askedForPermission && !info.canInstall}
					<p class="note warning">Allow “Install unknown apps” for this app in the screen that opened, then come back and tap Install again.</p>
				{/if}
				<div class="buttons">
					<Button wide disabled={updates.busy} onclick={() => void updates.install()}>{updates.busy ? 'Downloading…' : `Install ${latest.version}`}</Button>
					<Button wide variant="text" onclick={() => void updates.openPage(latest.page)}>See it on GitHub</Button>
				</div>
			{:else}
				<div class="buttons">
					<Button wide variant="tonal" icon="refresh" disabled={updates.busy} onclick={() => void updates.check(true)}>{updates.busy ? 'Checking…' : 'Check for updates'}</Button>
				</div>
			{/if}
		</SettingsGroup>
	{/if}

	{#if status?.flavor === 'direct'}
		<SettingsGroup title="Support the app" intro="The app is free. If it’s useful to you, a donation keeps it going.">
			<div class="buttons">
				<Button wide variant="tonal" icon="heart" onclick={() => void call('openUrl', { url: DONATE_URL })}>Donate</Button>
			</div>
		</SettingsGroup>
	{/if}

	<SettingsGroup title="About" footer="Obsidian is a trademark of Dynalist Inc. This app is not made by Obsidian.">
		<SettingRow label="Project Oxidian Companion App {status?.version ?? ''}" detail="Released by Uidini · for Obsidian" onclick={() => void tapped()} />
	</SettingsGroup>
</SettingsPage>

<style>
	.buttons {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 16px 22px;
	}
	.notes,
	.note {
		margin: 0;
		padding: 12px 22px;
		font-size: 14px;
		color: var(--muted);
	}
	.notes {
		white-space: pre-wrap;
	}
	.note.warning {
		color: var(--warning);
	}
</style>
