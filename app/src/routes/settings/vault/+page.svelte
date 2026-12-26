<!--
	Settings · Vault and sync: the vault this phone is paired with and when it last synced (tap to sync now), the
	vault on this phone, which the app opens and reads note texts from (Use the vault on this phone; Unlink, which asks
	first; Install again once its folder is gone), Mobile data (a subpage: how
	much syncs on mobile data, at home and abroad), once an offer to let the app look after Oxidian in that vault, Links (a subpage: join links and pairing another phone), and Unpair,
	which asks first.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import { relativeDayText, timeText } from '#lib/calendar/format.ts'
	import { dayOfDate } from '#lib/calendar/now.ts'
	import Button from '#lib/components/Button.svelte'
	import Sheet from '#lib/components/Sheet.svelte'
	import { call, failureText } from '#lib/native/index.ts'
	import { commandErrorText, notices } from '#lib/notices.svelte.ts'
	import { lastWakeText } from '#lib/settings/push-timing.ts'
	import { vaultLinkLine } from '#lib/settings/vault-link.ts'
	import { askPermission } from '#lib/settings/actions.ts'
	import SettingRow from '#lib/settings/ui/SettingRow.svelte'
	import SettingsGroup from '#lib/settings/ui/SettingsGroup.svelte'
	import SettingsPage from '#lib/settings/ui/SettingsPage.svelte'
	import StatusRow from '#lib/settings/ui/StatusRow.svelte'
	import { app } from '#lib/state.svelte.ts'
	import { install } from '#lib/vault/install/install.svelte.ts'
	import { vaultMenu } from '#lib/vault/vault-menu.svelte.ts'

	const status = $derived(app.status)
	const link = $derived(status?.vault.link ?? null)
	const installed = $derived(status?.vault.installed ?? null)
	/** Where the vault was, when its folder is gone. */
	const gone = $derived(status?.vault.gone ?? null)
	let confirmUnpair = $state(false)
	let confirmUnlink = $state(false)
	let linking = $state(false)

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
	 * @description Asks for the vault's folder on this phone, then reads note texts from it. Says why not when the
	 * folder isn't this vault (or can't be read). An empty folder is for the vault to be installed in: on to that.
	 * @param done - what to say once it is linked
	 */
	async function useVault(done = 'Notes are read from the vault on this phone') {
		linking = true
		try {
			const result = await call('linkVault', {})
			if (result.state === 'linked') notices.show(done)
			if (result.state === 'install') {
				await install.reload()
				await goto('/vault/install')
			}
		} catch (error) {
			// REPORT: the native side's words (another vault, not synced yet, can't be read); nothing changed.
			console.error('[oxidian-companion] linking the vault on this phone failed', error)
			notices.show(failureText(error), { tone: 'error' })
		} finally {
			linking = false
			await app.reload(false)
		}
	}

	/** @description "Not now" to looking after Oxidian: the offer doesn't come again. */
	async function declineCare() {
		try {
			app.status = await call('dismissOxidian', { what: 'offer' })
		} catch (error) {
			// REPORT: said in a notice; the offer stays.
			console.error('[oxidian-companion] closing the offer to look after Oxidian failed', error)
			notices.show(failureText(error), { tone: 'error' })
		}
	}

	/** @description The app forgets the vault on this phone (its folder stays); it can be installed again from here on. */
	async function unlink() {
		confirmUnlink = false
		if (await vaultMenu.unlink()) notices.show('The vault on this phone is unlinked')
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

		<SettingsGroup
			title="Obsidian on this phone"
			footer={link || installed || gone ? null : 'When the vault is also in Obsidian on this phone, the app can read notes from its folder instead of keeping its own copies. Changes still go through the server.'}
		>
			{#if gone}
				<SettingRow icon="folder" label="Your vault isn’t on this phone any more" detail="It was in {gone}. That folder is gone, or has no vault in it." tone="warning" />
				<SettingRow icon="folder" label="Install your vault again" detail="Pick a folder for it" onclick={install.busy ? undefined : () => void vaultMenu.install()} />
				<SettingRow icon="folder" label={linking ? 'Choosing the folder…' : 'I moved it'} detail="Pick the vault’s folder where it is now" onclick={linking ? undefined : () => void useVault()} />
				<SettingRow label="Forget the old folder" onclick={() => void unlink()} />
			{:else if link}
				{@const line = vaultLinkLine(link)}
				<SettingRow icon="folder" label={link.folder} detail={line.text} tone={line.tone} onclick={link.state === 'lost' ? () => void useVault() : undefined} />
				<SettingRow label="Unlink the vault on this phone" onclick={() => (confirmUnlink = true)} />
			{:else if installed}
				<SettingRow icon="folder" label={installed.folder} detail="{installed.location} · notes come from the server" />
				<SettingRow label={linking ? 'Choosing the folder…' : 'Read notes from this folder'} detail="Pick the vault’s folder once" onclick={linking ? undefined : () => void useVault()} />
				<SettingRow label="Unlink the vault on this phone" onclick={() => (confirmUnlink = true)} />
			{:else}
				<SettingRow icon="folder" label={linking ? 'Choosing the folder…' : 'Use the vault on this phone'} detail="Pick the vault’s folder once" onclick={linking ? undefined : () => void useVault()} />
			{/if}
		</SettingsGroup>

		{#if status.oxidian?.offer}
			<SettingsGroup title="Oxidian in your vault" footer="If Oxidian goes missing from the vault on this phone, the app can put it back. The app then also reads notes from that folder.">
				<SettingRow
					icon="folder"
					label="Let the app look after Oxidian"
					detail="Pick the vault’s folder once"
					onclick={linking ? undefined : () => void useVault('The app looks after Oxidian in your vault now')}
				/>
				<SettingRow label="Not now" onclick={() => void declineCare()} />
			</SettingsGroup>
		{/if}

		<SettingsGroup title="Mobile data">
			<SettingRow icon="globe" label="Mobile data" detail="How much syncs on mobile data, at home and abroad" onclick={() => void goto('/settings/vault/mobile-data')} />
		</SettingsGroup>

		<SettingsGroup title="Links">
			<SettingRow icon="link" label="Links" detail="Set up a computer, invite someone, pair another phone" onclick={() => void goto('/settings/vault/links')} />
		</SettingsGroup>

		<SettingsGroup>
			<SettingRow label="Unpair this phone" danger onclick={() => (confirmUnpair = true)} />
		</SettingsGroup>
	{/if}
</SettingsPage>

<Sheet open={confirmUnlink} title="Unlink the vault on this phone?" onclose={() => (confirmUnlink = false)}>
	<p class="message">
		The app forgets the folder {installed?.location ?? link?.location}: “Open Obsidian” leaves the menu, and the app no longer reads notes from the folder or looks after Oxidian in
		it. The folder and everything in it stay on your phone. You can install your vault again, in a new folder.
	</p>
	{#snippet actions()}
		<Button variant="text" onclick={() => (confirmUnlink = false)}>Cancel</Button>
		<Button onclick={() => void unlink()}>Unlink</Button>
	{/snippet}
</Sheet>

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
