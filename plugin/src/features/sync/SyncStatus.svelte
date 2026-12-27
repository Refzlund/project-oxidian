<script lang="ts">
	import type { SyncProgress } from '@oxidian/sync-client'
	import SettingItem from '../../ui/SettingItem.svelte'
	import type { DeviceState } from './device-store'
	import type { SyncController } from './index'
	import { missingWords } from './notice-text'
	import { goOnLabel, mayGoOn, standText, type SyncStand } from './stand'
	import { describe } from './status-text'

	interface Props {
		sync: SyncController
		device: DeviceState
		serverVersion: string | null
		busy: boolean
		run: (action: () => Promise<void>) => Promise<void>
	}

	let { sync, device, serverVersion, busy, run }: Props = $props()

	let progress = $state<SyncProgress | null>(null)
	let stand = $state<SyncStand>({ kind: 'starting' })
	let now = $state(Date.now())
	let me = $state<{ name: string; admin: boolean } | null>(null)

	// While the settings are open, the status follows the engine once a second.
	$effect(() => {
		const update = () => {
			progress = sync.progress
			stand = sync.stand
			now = Date.now()
		}
		update()
		const timer = window.setInterval(update, 1000)
		return () => window.clearInterval(timer)
	})
	$effect(() => {
		void sync.whoAmI().then((who) => (me = who)).catch(() => {})
	})

	const text = $derived(progress ? describe(progress, device.device.server, now) : null)
</script>

<SettingItem name="Status" heading />
{#if text && progress && stand.kind !== 'starting'}
	<SettingItem name="Connection" description={text.connection}>
		<button disabled={busy} onclick={() => run(() => sync.engine?.syncNow() ?? Promise.resolve())}>Sync now</button>
	</SettingItem>
	<SettingItem name="Sync" description={text.activity}>
		{#if progress.state === 'paused'}
			<button class="mod-cta" disabled={busy} onclick={() => run(() => sync.bringBack())}>{missingWords(progress.missing?.files ?? 0).back}</button>
			<button class="mod-warning" disabled={busy} onclick={() => sync.confirmDeletes()}>Delete for everyone</button>
		{/if}
	</SettingItem>
	{#if text.fraction !== null}
		<progress class="oxidian-sync-progress" max="1" value={text.fraction} aria-label="Sync progress"></progress>
	{/if}
	{#if progress.conflictCap}
		<SettingItem
			name="Conflict copies"
			description={`${progress.conflictCap.kind === 'vault' ? 'The vault already holds many conflict copies' : 'These files clashed several times today'}, so no more copies are made and they wait, unchanged on this device: ${progress.conflictCap.paths.join(', ')}. Something may be changing them in a loop. Once you've checked, let each keep one more copy.`}
		>
			<button class="mod-warning" onclick={() => sync.allowConflicts()}>{progress.conflictCap.paths.length === 1 ? 'Keep both versions' : 'Keep both versions of each'}</button>
		</SettingItem>
	{/if}
	<SettingItem name="Files" description={text.synced} />
	<SettingItem name="Since Obsidian started" description={text.transferred} />
	{#if text.problem}
		<SettingItem name="Last problem" description={text.problem} />
	{/if}
{:else}
	<SettingItem name="Sync" description={standText(stand)}>
		{#if stand.kind === 'not-started' || stand.kind === 'waits' || stand.kind === 'installing'}
			<button disabled={busy} onclick={() => run(() => sync.begin())}>Try again</button>
		{/if}
		{#if mayGoOn(stand)}
			<button disabled={busy} onclick={() => run(() => sync.goOn())}>{goOnLabel(stand)}</button>
		{/if}
	</SettingItem>
{/if}

<SettingItem name="This device" heading />
<SettingItem
	name="Signed in as"
	description={me ? `${me.name}${me.admin ? ' (admin)' : ''}` : progress?.connected ? 'Loading…' : 'Shown when connected'}
/>
<SettingItem name="Device name" description={device.deviceName} />
<SettingItem
	name="Vault"
	description={`"${device.device.vault}" on ${device.device.server}${serverVersion ? ` (server ${serverVersion})` : ''}`}
/>

<style>
	.oxidian-sync-progress {
		width: 100%;
		margin: 0 0 var(--size-4-3);
	}
</style>
