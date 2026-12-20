<!--
	Settings · Updates and about: updates (the free APK's from GitHub, the Play build's from Google Play) with the two
	"when opening the app" switches, Donate (the free APK only), then About. Tapping About ten times switches the
	supporter look (gold horns), paid or not (about-taps.ts).
-->
<script lang="ts">
	import Button from '#lib/components/Button.svelte'
	import Toggle from '#lib/components/Toggle.svelte'
	import { DONATE_URL } from '#lib/links.ts'
	import { call } from '#lib/native/index.ts'
	import { notices } from '#lib/notices.svelte.ts'
	import { switchedText, tapAbout } from '#lib/settings/about-taps.ts'
	import { savePrefs } from '#lib/settings/actions.ts'
	import { updateRowText } from '#lib/settings/update-flow.ts'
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
		<SettingsGroup title="Updates" footer={info.source === 'play' ? 'Updates come from Google Play.' : 'Updates come from the app’s releases on GitHub.'}>
			<SettingRow icon={update.tone === 'available' ? 'info' : 'refresh'} label="Version {info.current}" detail={update.text} tone={update.tone === 'warning' ? 'warning' : update.tone === 'available' ? 'value' : 'muted'} />
			{#if info.latest}
				{@const latest = info.latest}
				{#if releaseNotes}<p class="notes">{releaseNotes}</p>{/if}
				{#if updates.progress}<p class="note" role="status">{progressText(updates.progress)}</p>{/if}
				{#if updates.askedForPermission && !info.canInstall}
					<p class="note warning">Allow “Install unknown apps” for this app in the screen that opened, then come back and tap Install again.</p>
				{/if}
				<div class="buttons">
					<Button wide disabled={updates.busy || info.downloading} onclick={() => void updates.install()}>{updates.busy ? 'Downloading…' : (updateRowText(info, null) ?? 'Install')}</Button>
					{#if latest.page}<Button wide variant="text" onclick={() => void updates.openPage(latest.page)}>See it on GitHub</Button>{/if}
				</div>
			{:else if info.ready}
				<div class="buttons">
					<Button wide onclick={() => void updates.install()}>Restart to update</Button>
				</div>
			{:else}
				<div class="buttons">
					<Button wide variant="tonal" icon="refresh" disabled={updates.busy} onclick={() => void updates.check(true)}>{updates.busy ? 'Checking…' : 'Check for updates'}</Button>
				</div>
			{/if}
		</SettingsGroup>
	{/if}

	<!-- Only where this build can update itself (no Play Store, or a test build without releases: nothing to switch). -->
	{#if updates.info?.enabled}
	<SettingsGroup title="When opening the app" footer="The app checks at most every 20 minutes. Without asking, a new version waits in the menu (☰).">
		<SettingRow label="Check for update when opening the app">
			{#snippet trailing()}<Toggle checked={app.prefs.updateCheck} label="Check for update when opening the app" onchange={(on) => void savePrefs({ updateCheck: on })} />{/snippet}
		</SettingRow>
		<SettingRow label="Ask to update immediately when opening the app" detail={app.prefs.updateCheck ? null : 'Needs the check above'}>
			{#snippet trailing()}<Toggle checked={app.prefs.updateAsk} disabled={!app.prefs.updateCheck} label="Ask to update immediately when opening the app" onchange={(on) => void savePrefs({ updateAsk: on })} />{/snippet}
		</SettingRow>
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
