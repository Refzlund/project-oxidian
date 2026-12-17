<!--
	Settings · Vault and sync: the vault this phone is paired with and when it last synced (tap to sync now), the
	folders it may see, and Unpair, which asks first.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import { relativeDayText, timeText } from '#lib/calendar/format.ts'
	import { dayOfDate } from '#lib/calendar/now.ts'
	import Button from '#lib/components/Button.svelte'
	import Sheet from '#lib/components/Sheet.svelte'
	import { call } from '#lib/native/index.ts'
	import { commandErrorText, notices } from '#lib/notices.svelte.ts'
	import { lastWakeText } from '#lib/settings/push-timing.ts'
	import { askPermission } from '#lib/settings/actions.ts'
	import SettingRow from '#lib/settings/ui/SettingRow.svelte'
	import SettingsGroup from '#lib/settings/ui/SettingsGroup.svelte'
	import SettingsPage from '#lib/settings/ui/SettingsPage.svelte'
	import StatusRow from '#lib/settings/ui/StatusRow.svelte'
	import { app } from '#lib/state.svelte.ts'

	const status = $derived(app.status)
	let confirmUnpair = $state(false)

	/** "Today 12:31", or Never. */
	const lastSync = $derived.by(() => {
		if (!status?.lastSync) return 'Never'
		const at = new Date(status.lastSync)
		return `${relativeDayText(dayOfDate(at), app.today)} ${timeText(at.getHours() * 60 + at.getMinutes(), app.clock)}`
	})

	/** What's under "Last synced": a problem, edits waiting, a sync running, or when. */
	const syncLine = $derived.by((): { text: string; tone: 'muted' | 'danger' } => {
		if (!status) return { text: lastSync, tone: 'muted' }
		if (status.syncError) return { text: `Problem: ${commandErrorText(status.syncError)}`, tone: 'danger' }
		if (status.queued) return { text: `${lastSync} · ${status.queued} ${status.queued === 1 ? 'change' : 'changes'} waiting to be sent`, tone: 'muted' }
		if (status.syncing) return { text: 'Syncing…', tone: 'muted' }
		return { text: lastSync, tone: 'muted' }
	})

	/** @description Syncs now; says "Up to date", or why not. */
	function syncNow() {
		void app.refresh().then(
			() => notices.show('Up to date'),
			// REPORT: the sync's error, in a notice.
			(error) => notices.show(String(error), { tone: 'error' })
		)
	}

	/**
	 * @description Forgets the pairing and the phone's copy of the notes, then goes to pairing.
	 * → REPORT: shown plainly; the phone stays paired.
	 */
	async function unpair() {
		confirmUnpair = false
		try {
			app.status = await call('unpair', {})
			await app.reload(false)
			await goto('/pair', { replace: true })
		} catch (error) {
			console.error('[oxidian-companion] unpair failed', error)
			notices.show(`Couldn’t unpair: ${error instanceof Error ? error.message : String(error)}`, { tone: 'error' })
		}
	}
</script>

<SettingsPage title="Vault and sync">
	{#if status?.pairing}
		{@const pairing = status.pairing}
		<SettingsGroup title="Paired vault" footer={lastWakeText(status.push.lastWake)}>
			<SettingRow icon="phone" label={pairing.deviceName} detail="{pairing.personName} · {pairing.server.replace(/^https?:\/\//, '')}" />
			<SettingRow icon="refresh" label="Last synced" detail={syncLine.text} tone={syncLine.tone} onclick={syncNow} />
			{#if status.push.delayed}
				<!-- Also the main menu's problem card, but that shows one problem at a time, so it can stay hidden there. -->
				<StatusRow
					label="Google is delaying updates"
					ok={false}
					detail="Changes from your computer can reach this phone late. Letting the app run unrestricted helps."
					action="Fix"
					onaction={() => void askPermission('unrestricted')}
				/>
			{/if}
		</SettingsGroup>

		<SettingsGroup title="Folders this phone can see" footer="Change them in Obsidian: Settings → Project Oxidian → Sync.">
			{#each pairing.folders as folder (folder)}
				<SettingRow icon="folder" label={folder} />
			{:else}
				<SettingRow label="None yet" />
			{/each}
		</SettingsGroup>

		<SettingsGroup>
			<SettingRow label="Unpair this phone" danger onclick={() => (confirmUnpair = true)} />
		</SettingsGroup>
	{/if}
</SettingsPage>

<Sheet open={confirmUnpair} title="Unpair this phone?" onclose={() => (confirmUnpair = false)}>
	<p class="message">The phone forgets the vault and its notes. Reminders and widgets stop until you pair again.</p>
	{#snippet actions()}
		<Button variant="text" onclick={() => (confirmUnpair = false)}>Cancel</Button>
		<Button variant="danger" onclick={() => void unpair()}>Unpair</Button>
	{/snippet}
</Sheet>

<style>
	.message {
		margin: 0 16px 8px;
		color: var(--muted);
	}
</style>
