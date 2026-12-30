<!--
	Pairs the Project Oxidian Companion App (Android) and lists paired phones.
	The phone gets a limited key: it may read whatever its person may (sharing rules apply), but only
	through its own subscriptions and small widget edits, so it downloads just what its calendar,
	widgets and chosen notes need — never the whole vault.
-->
<script lang="ts">
	import { Notice } from 'obsidian'
	import { qrSvg as makeQrSvg } from './qr'
	import type { Device } from '@oxidian/protocol'
	import SettingItem from '../../ui/SettingItem.svelte'
	import { askSync } from './ask'
	import type { SyncController } from './index'
	import { holdsWork } from '../../shared/held-work'

	interface Props {
		sync: SyncController
	}
	let { sync }: Props = $props()

	let link = $state('')
	let qrSvg = $state('')
	$effect(() => holdsWork('a code for a phone', () => qrSvg !== ''))
	let busy = $state(false)
	let phones = $state<Device[]>([])
	let shown = $state(false)

	/** Runs an action, showing its error as a notice rather than losing it. */
	async function run(action: () => Promise<void>) {
		// (A second press while the question of the first stands.)
		if (busy) return
		busy = true
		try {
			await action()
		} catch (e) {
			// REPORT: shown to the person; the action changed nothing.
			new Notice(`Couldn't finish: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			busy = false
		}
	}

	async function makeCode() {
		await run(async () => {
			link = await sync.pairPhone()
			qrSvg = makeQrSvg(link)
		})
	}

	async function loadPhones() {
		await run(async () => {
			phones = await sync.phones()
			shown = true
		})
	}

	async function remove(phone: Device) {
		await run(async () => {
			if (!(await askSync(sync, { title: `Remove "${phone.name}"?`, message: 'The app stops getting notes at once; its widgets go empty.', confirm: 'Remove' }))) return
			await sync.engine!.api.revokeDevice(phone.deviceId)
			phones = phones.filter((p) => p.deviceId !== phone.deviceId)
		})
	}
</script>

<SettingItem name="Phone app" heading description="The Project Oxidian Companion App: the calendar, reminders and home-screen widgets on Android." />
<SettingItem
	name="Pair phone app"
	description="Shows a QR code to scan in the app. It works once, within a day. The phone may see what you may (sharing rules apply), and downloads only what its calendar, widgets and chosen notes need."
>
	<button class="mod-cta" disabled={busy} onclick={makeCode}>Show QR code</button>
</SettingItem>
{#if qrSvg}
	<div class="oxidian-pair-qr">
		<!-- The SVG comes from qrcode-generator, built from our own link only. -->
		{@html qrSvg}
		<button disabled={busy} onclick={() => navigator.clipboard.writeText(link).then(() => new Notice('Pairing link copied'))}>Copy the link instead</button>
	</div>
{/if}
<SettingItem name="Paired phones" description="Remove a phone you no longer use.">
	<button disabled={busy} onclick={loadPhones}>Show</button>
</SettingItem>
{#if shown && !phones.length}
	<SettingItem name="No phones paired yet" />
{/if}
{#each phones as phone (phone.deviceId)}
	<SettingItem name={phone.name}>
		<button class="mod-warning" disabled={busy} onclick={() => remove(phone)}>Remove</button>
	</SettingItem>
{/each}

<style>
	.oxidian-pair-qr {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--size-4-2);
		padding: var(--size-4-3);
	}
	.oxidian-pair-qr :global(svg) {
		width: 260px;
		height: 260px;
		/* QR codes need a light background to scan, whatever the theme. */
		background: #fff;
		border-radius: var(--radius-m);
	}
</style>
