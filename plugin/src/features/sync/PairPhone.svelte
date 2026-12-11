<!--
	Pairs the Project Oxidian Companion App (Android) and manages paired phones.
	The phone gets a limited key: only the chosen folders (the server always adds Calendar),
	its subscriptions and small widget edits — never the whole vault.
-->
<script lang="ts">
	import { Notice } from 'obsidian'
	import qrcode from 'qrcode-generator'
	import type { Device } from '@oxidian/protocol'
	import SettingItem from '../../ui/SettingItem.svelte'
	import type { SyncController } from './index'

	interface Props {
		sync: SyncController
	}
	let { sync }: Props = $props()

	/**
	 * The choices offered: the vault's top-level folders (sub-folders come with their parent), plus the
	 * calendar's folders from the Calendars note, which may be nested and start ticked.
	 */
	const { offered: folders, preselected } = sync.phoneFolders()

	let chosen = $state<string[]>(preselected)
	let link = $state('')
	let qrSvg = $state('')
	let busy = $state(false)
	let phones = $state<Device[]>([])
	let shown = $state(false)

	/** Runs an action, showing its error as a notice rather than losing it. */
	async function run(action: () => Promise<void>) {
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

	function toggle(list: string[], name: string): string[] {
		return list.includes(name) ? list.filter((x) => x !== name) : [...list, name]
	}

	async function makeCode() {
		await run(async () => {
			link = await sync.pairPhone(chosen)
			// Error correction M and an automatic size: readable from a laptop screen by a phone camera.
			const qr = qrcode(0, 'M')
			qr.addData(link)
			qr.make()
			qrSvg = qr.createSvgTag({ cellSize: 5, margin: 4, scalable: true })
		})
	}

	async function loadPhones() {
		await run(async () => {
			phones = await sync.phones()
			shown = true
		})
	}

	async function saveFolders(phone: Device, next: string[]) {
		await run(async () => {
			const kept = await sync.setPhoneFolders(phone.deviceId, next)
			phones = phones.map((p) => (p.deviceId === phone.deviceId ? { ...p, folders: kept } : p))
		})
	}

	async function remove(phone: Device) {
		if (!confirm(`Remove "${phone.name}"? The app stops getting notes at once; its widgets go empty.`)) return
		await run(async () => {
			await sync.engine!.api.revokeDevice(phone.deviceId)
			phones = phones.filter((p) => p.deviceId !== phone.deviceId)
		})
	}
</script>

<SettingItem name="Phone app" heading description="The Project Oxidian Companion App: the calendar, reminders and home-screen widgets on Android." />
<SettingItem name="Folders the phone may see" description="Calendar is always included; the calendar's other folders from the Calendars note start ticked. A Note widget can only show notes in these folders.">
	<div class="oxidian-pair-folders">
		{#each folders as name (name)}
			<label>
				<input type="checkbox" checked={chosen.includes(name) || name === 'Calendar'} disabled={name === 'Calendar'} onchange={() => (chosen = toggle(chosen, name))} />
				{name}
			</label>
		{/each}
	</div>
</SettingItem>
<SettingItem name="Pair phone app" description="Shows a QR code to scan in the app. It works once, within a day.">
	<button class="mod-cta" disabled={busy} onclick={makeCode}>Show QR code</button>
</SettingItem>
{#if qrSvg}
	<div class="oxidian-pair-qr">
		<!-- The SVG comes from qrcode-generator, built from our own link only. -->
		{@html qrSvg}
		<button disabled={busy} onclick={() => navigator.clipboard.writeText(link).then(() => new Notice('Pairing link copied'))}>Copy the link instead</button>
	</div>
{/if}
<SettingItem name="Paired phones" description="Change what each phone may see, or remove it.">
	<button disabled={busy} onclick={loadPhones}>Show</button>
</SettingItem>
{#if shown && !phones.length}
	<SettingItem name="No phones paired yet" />
{/if}
{#each phones as phone (phone.deviceId)}
	<SettingItem name={phone.name} description={`Sees: ${(phone.folders ?? []).join(', ') || 'Calendar'}`}>
		<button class="mod-warning" disabled={busy} onclick={() => remove(phone)}>Remove</button>
	</SettingItem>
	<div class="oxidian-pair-folders oxidian-pair-phone">
		{#each folders as name (name)}
			<label>
				<input
					type="checkbox"
					checked={(phone.folders ?? []).includes(name) || name === 'Calendar'}
					disabled={busy || name === 'Calendar'}
					onchange={() => saveFolders(phone, toggle(phone.folders ?? [], name))}
				/>
				{name}
			</label>
		{/each}
	</div>
{/each}

<style>
	.oxidian-pair-folders {
		display: flex;
		flex-wrap: wrap;
		gap: var(--size-4-2) var(--size-4-4);
		justify-content: flex-end;
	}
	.oxidian-pair-phone {
		justify-content: flex-start;
		padding: 0 0 var(--size-4-3) var(--size-4-4);
		border-bottom: 1px solid var(--background-modifier-border);
	}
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
