<script lang="ts">
	import { Notice } from 'obsidian'
	import { untrack } from 'svelte'
	import type { Device, Person } from '@oxidian/protocol'
	import SettingItem from '../../ui/SettingItem.svelte'
	import TextInput from '../../ui/TextInput.svelte'
	import type { SettingsStore } from '../../settings/settings-store.svelte'
	import type { SyncController } from './index'
	import { parseSetupLink } from './invite'
	import RulesEditor from './RulesEditor.svelte'
	import { describeInvitePreview } from './rules'
	import SyncStatus from './SyncStatus.svelte'
	import HeldFiles from './HeldFiles.svelte'
	import RecentlyDeleted from './RecentlyDeleted.svelte'
	import PairPhone from './PairPhone.svelte'
	import { DEPLOY_URL } from '@oxidian/protocol'
	import { QUIET_DAY_CHOICES, quietLabel } from './on-demand-words'
	import { DEVICE_PLUGIN_FILES } from '@oxidian/paths'

	interface Props {
		sync: SyncController
		settings: SettingsStore
		yaosEnabled: boolean
	}

	let { sync, settings, yaosEnabled }: Props = $props()

	let tick = $state(0)
	$effect(() => sync.onChange(() => tick++))
	const device = $derived.by(() => {
		void tick
		return sync.device
	})

	let server = $state('')
	let vault = $state('')
	let setupKey = $state('')
	let personName = $state('')
	// The form starts from these once; after that it's the user's typing.
	const initial = untrack(() => ({ deviceName: sync.defaultDeviceName(), link: sync.pendingInvite }))
	let deviceName = $state(initial.deviceName)
	let link = $state(initial.link)
	let busy = $state(false)
	let lastInvite = $state('')
	let setupLink = $state('')
	let server_ = $state<{ version: string; outdated: boolean } | null>(null)
	$effect(() => {
		if (device) void sync.serverVersion().then((v) => (server_ = v))
	})
	/** From an "Open in Obsidian" link, or pasted. */
	const setupTarget = $derived.by(() => {
		void tick
		return sync.pendingSetup ?? parseSetupLink(setupLink)
	})
	let people = $state<Person[]>([])
	/** When this person's recovery link was made (null: none; undefined: not known yet). */
	let recoveryMade = $state<number | null | undefined>(undefined)
	let recoveryLink = $state('')
	$effect(() => {
		if (device) void sync.engine?.api.recovery().then((r) => (recoveryMade = r.created)).catch(() => {})
	})

	async function makeRecovery() {
		if (recoveryMade && !confirm('Make a new recovery link? The one you made before stops working.')) return
		await run(async () => {
			const made = await sync.recoveryLink()
			recoveryLink = made.link
			recoveryMade = made.created
			await navigator.clipboard.writeText(made.link)
			new Notice('Recovery link copied. Keep it somewhere safe outside this vault, such as a password manager. It is shown only now.', 0)
		})
	}

	async function cancelRecovery() {
		if (!confirm('Cancel your recovery link? It stops working at once.')) return
		await run(async () => {
			await sync.engine!.api.cancelRecovery()
			recoveryMade = null
			recoveryLink = ''
		})
	}

	const recoveryText = $derived(
		(recoveryMade === undefined
			? ''
			: recoveryMade === null
				? 'You have none yet. '
				: `You made one on ${new Date(recoveryMade).toLocaleDateString()}. `) +
			'If every device of yours is lost (a broken computer), open this link on a new device and it joins as you, with everything you can see and do. Keep it outside this vault, such as in a password manager: anyone who has it can sign in as you. It never expires and works once; making a new one cancels the old one.'
	)

	let yaos = $state<{ installed: boolean; enabled: boolean } | null>(null)
	let yaosConflicts = $state<string[]>([])
	const refreshYaos = async () => {
		yaos = await sync.yaosState()
		yaosConflicts = yaos.installed ? sync.yaosConflicts() : []
	}
	$effect(() => {
		void yaosEnabled
		void refreshYaos()
	})

	async function removeYaosHere() {
		const left = yaosConflicts.length ? `${yaosConflicts.length} YAOS conflict files are still in the vault. ` : ''
		if (!confirm(`${left}Turn YAOS off and remove it from this device? Make sure it has finished syncing and the vault is backed up.`)) return
		await run(async () => {
			const done = await sync.removeYaos()
			new Notice(`YAOS removed from this device${done.databases.length ? ` (and ${done.databases.length} local database${done.databases.length === 1 ? '' : 's'})` : ''}. You can now set up or join Oxidian sync.`, 0)
			await refreshYaos()
		})
	}

	async function run(action: () => Promise<void>) {
		busy = true
		try {
			await action()
		} catch (e) {
			new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			busy = false
		}
	}

	const setText = (key: 'displayName' | 'exclusions' | 'deviceFiles' | 'color', value: string) => {
		settings.data.sync[key] = value
		settings.changed()
	}

	async function makeInvite(kind: 'person' | 'device') {
		await run(async () => {
			if (kind === 'person') {
				// Before the link exists, what the newcomer would get.
				const preview = describeInvitePreview(await sync.engine!.api.invitePreview())
				if (!confirm(`${preview}\n\nCreate the invite link?`)) return
			}
			lastInvite = await sync.invite(kind)
			await navigator.clipboard.writeText(lastInvite)
			new Notice('Invite link copied. It works once, for a day.')
		})
	}

	async function loadPeople() {
		await run(async () => {
			people = (await sync.engine!.api.people()).people.filter((p) => !p.removed)
		})
	}

	let myDevices = $state<Device[]>([])
	async function loadDevices() {
		await run(async () => {
			const { devices } = await sync.engine!.api.people()
			myDevices = devices.filter((d) => d.personId === device!.device.personId && !d.revoked)
		})
	}

	async function revoke(d: Device) {
		if (!confirm(`Shut out "${d.name}"? It stops syncing at once and can't sign in again. Files already on it stay there.`)) return
		await run(async () => {
			await sync.engine!.api.revokeDevice(d.deviceId)
			await loadDevices()
		})
	}

	async function remove(person: Person) {
		if (!confirm(`Remove ${person.name}? Their devices stop syncing at once, and their shared files become yours.`)) return
		await run(async () => {
			await sync.engine!.api.removePerson(person.personId)
			await loadPeople()
		})
	}
</script>

{#if yaos?.installed}
	<SettingItem
		name="Switch from YAOS"
		description="YAOS is {yaos.enabled ? 'on' : 'installed'} here. Two sync tools on one vault overwrite each other, so on every device: let YAOS finish syncing, sort out the conflict files it left (and any notes it held back), back the vault up, then turn YAOS off and remove it. The first device then sets up Oxidian sync; the others join with an invite link. Files that are the same are taken over silently. A joining device takes the vault's settings, and keeps its own differing ones in .oxidian/config-backup/."
	/>
	<SettingItem
		name="YAOS conflict files"
		description={yaosConflicts.length ? `${yaosConflicts.length} left: ${yaosConflicts.slice(0, 5).join(', ')}${yaosConflicts.length > 5 ? ', …' : ''}. Merge each into its note, then delete it.` : 'None left.'}
	/>
	<SettingItem name="Back up the vault" description="On a computer: copies the whole vault to a folder next to it (not inside it, so it doesn't sync).">
		<button disabled={busy} onclick={() => run(async () => void new Notice(`Vault backed up to ${await sync.backUpVault()}`, 0))}>Back up</button>
	</SettingItem>
	<SettingItem name="Turn YAOS off and remove it" description="Turns YAOS off, and deletes its folder (with its server token) and its local databases on this device. YAOS's server is left as it is, as a backup.">
		<button class="mod-warning" disabled={busy} onclick={removeYaosHere}>Remove YAOS</button>
	</SettingItem>
{/if}

{#if device}
	<SyncStatus {sync} {device} serverVersion={server_?.version ?? null} {busy} {run} />
	<HeldFiles {sync} />
	<RecentlyDeleted {sync} />
	{#if server_?.outdated}
		<SettingItem
			name="Server update available"
			description={`Your server runs ${server_.version}. To update it, open your copy of the server's repository on GitHub (the one the Deploy button made) and run Actions → "Update Oxidian server". Cloudflare then redeploys it by itself.`}
		>
			<a href="https://github.com/Refzlund/project-oxidian-server#readme">How</a>
		</SettingItem>
	{/if}
	<SettingItem name="Settings" heading />
	<SettingItem name="Your name" description="Shown on your cursor to others.">
		<TextInput label="Your name" value={settings.data.sync.displayName} placeholder={device.deviceName} onchange={(v) => setText('displayName', v)} />
	</SettingItem>
	<SettingItem name="Cursor colour">
		<input type="color" aria-label="Cursor colour" value={settings.data.sync.color} oninput={(e) => setText('color', e.currentTarget.value)} />
	</SettingItem>
	<SettingItem name="Never sync" description="Folders or files, one per line.">
		<textarea aria-label="Never sync" rows="3" value={settings.data.sync.exclusions} oninput={(e) => setText('exclusions', e.currentTarget.value)}></textarea>
	</SettingItem>
	<SettingItem
		name="Each device keeps its own"
		description={`Files or folders, one per line, that every device keeps for itself instead of syncing, such as a plugin's file of cursor positions. Open tabs and layout, and ${DEVICE_PLUGIN_FILES.length} known plugin files, already stay per device. A plugin's code (main.js, manifest.json, styles.css) always syncs, so every device runs the same plugins. Takes effect when sync next starts.`}
	>
		<textarea aria-label="Each device keeps its own" rows="3" placeholder=".obsidian/plugins/some-plugin/state.json" value={settings.data.sync.deviceFiles} oninput={(e) => setText('deviceFiles', e.currentTarget.value)}></textarea>
	</SettingItem>
	{#if sync.engine}
		<SettingItem
			name="Files on demand go back to placeholders"
			description="On this device only. Files you set to On demand (in the Sharing view, or a file's menu) download when you open them, and are cleared again once unused this long, as long as every change is sent. Their names, folders and properties stay searchable; their text only once downloaded."
		>
			<select
				class="dropdown"
				aria-label="Files on demand go back to placeholders"
				value={String(sync.engine.demandDays())}
				onchange={(e) => void sync.engine?.setDemandDays(Number(e.currentTarget.value)).catch((err) => new Notice(err instanceof Error ? err.message : String(err)))}
			>
				{#each QUIET_DAY_CHOICES as days (days)}
					<option value={String(days)}>{quietLabel(days)}</option>
				{/each}
			</select>
		</SettingItem>
	{/if}
	<SettingItem
		name="Add another of your devices"
		description="A new computer or phone of yours: copy this link, open it on the new device (with Oxidian installed), and it joins as you, with everything you can see and do. The link works once, for a day. If every device of yours could be lost, make a recovery link too."
	>
		<button disabled={busy} onclick={() => makeInvite('device')}>Copy link</button>
	</SettingItem>
	<SettingItem name="Recovery link" description={recoveryText}>
		{#if recoveryMade}
			<button class="mod-warning" disabled={busy} onclick={cancelRecovery}>Cancel it</button>
		{/if}
		<button disabled={busy} onclick={makeRecovery}>{recoveryMade ? 'Make a new one' : 'Make and copy'}</button>
	</SettingItem>
	{#if recoveryLink}
		<SettingItem name="Your recovery link" description={recoveryLink} />
	{/if}
	<SettingItem name="Your devices" description="Every device signed in as you. Lost or stolen one (or joined back with your recovery link)? Shut the old one out here.">
		<button disabled={busy} onclick={loadDevices}>Show</button>
	</SettingItem>
	{#each myDevices as d (d.deviceId)}
		<SettingItem name={d.name} description={d.deviceId === device.device.deviceId ? 'This device' : ''}>
			{#if d.deviceId !== device.device.deviceId}
				<button class="mod-warning" disabled={busy} onclick={() => revoke(d)}>Shut out</button>
			{/if}
		</SettingItem>
	{/each}
	<PairPhone {sync} />
	<SettingItem name="Invite someone" description="A link for a new person (admins only).">
		<button disabled={busy} onclick={() => makeInvite('person')}>Copy link</button>
	</SettingItem>
	{#if lastInvite}
		<SettingItem name="Last invite" description={lastInvite} />
	{/if}
	<SettingItem name="People" description="Who shares this vault (admins can remove people).">
		<button disabled={busy} onclick={loadPeople}>Show</button>
	</SettingItem>
	{#each people as person (person.personId)}
		<SettingItem name={person.name} description={person.admin ? 'Admin' : ''}>
			{#if person.personId !== device.device.personId}
				<button class="mod-warning" disabled={busy} onclick={() => remove(person)}>Remove</button>
			{/if}
		</SettingItem>
	{/each}
	<RulesEditor {sync} me={device.device.personId} />
	<SettingItem name="Stop syncing on this device" description="Files stay on this device; it forgets its key.">
		<button class="mod-warning" disabled={busy} onclick={() => run(() => sync.unpair())}>Unpair</button>
	</SettingItem>
{:else}
	<SettingItem
		name="Your own sync server"
		description="Oxidian syncs through a small server on your own Cloudflare account. Deploying it takes a couple of minutes, and the free plan covers a personal vault. Cloudflare's R2 storage must be switched on in your account, and Cloudflare may ask for a card for it."
	>
		<a class="oxidian-deploy" href={DEPLOY_URL} aria-label="Deploy to Cloudflare">
			<img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare" />
		</a>
	</SettingItem>
	<SettingItem
		name="Then"
		description="When it's deployed, open your server's address (oxidian-sync.<you>.workers.dev) on this device and tap Open in Obsidian. That works once, within an hour of the server first starting."
	/>
	{#if setupTarget}
		<SettingItem name="Finish setting up" heading description={`Server ${setupTarget.server}. You become its first admin.`} />
		<SettingItem name="Your name" description="Shown to the people you invite.">
			<TextInput label="Your name" value={personName} onchange={(v) => (personName = v)} />
		</SettingItem>
		<SettingItem name="This device's name">
			<TextInput label="Device name" value={deviceName} onchange={(v) => (deviceName = v)} />
		</SettingItem>
		<SettingItem name="Vault name" description="Letters, digits and dashes. One server can hold several vaults.">
			<TextInput label="Vault name" value={vault} placeholder="vault" onchange={(v) => (vault = v)} />
		</SettingItem>
		<SettingItem name="">
			<button
				class="mod-cta"
				disabled={busy || !personName || yaosEnabled}
				onclick={() =>
					run(() => sync.setup(setupTarget!.server, vault || 'vault', { claimCode: setupTarget!.code }, personName, deviceName))}
				>Set up and start syncing</button
			>
		</SettingItem>
	{:else}
		<SettingItem name="Open in Obsidian didn't work?" description="Paste the link from your server's page.">
			<TextInput label="Setup link" value={setupLink} placeholder="obsidian://oxidian-setup?…" onchange={(v) => (setupLink = v)} />
		</SettingItem>
	{/if}

	<SettingItem name="Join someone's vault" heading description="Or connect this device to your own vault: on a device that already syncs, use Add another of your devices, and paste that link here. Lost all your devices? Paste your recovery link." />
	<SettingItem name="Invite link">
		<TextInput label="Invite link" value={link} placeholder="obsidian://oxidian-invite?…" onchange={(v) => (link = v)} />
	</SettingItem>
	<SettingItem name="Your name" description="Only needed when you're joining as a new person.">
		<TextInput label="Your name" value={personName} onchange={(v) => (personName = v)} />
	</SettingItem>
	<SettingItem name="This device's name">
		<TextInput label="Device name" value={deviceName} onchange={(v) => (deviceName = v)} />
	</SettingItem>
	<SettingItem name="">
		<button class="mod-cta" disabled={busy || !link || yaosEnabled} onclick={() => run(() => sync.join(link, deviceName, personName || undefined))}
			>Join</button
		>
	</SettingItem>

	<details class="oxidian-advanced">
		<summary>Set up with a setup key</summary>
		<SettingItem name="Server">
			<TextInput label="Server" value={server} placeholder="https://oxidian-sync.example.workers.dev" onchange={(v) => (server = v)} />
		</SettingItem>
		<SettingItem name="Vault name">
			<TextInput label="Vault name" value={vault} placeholder="vault" onchange={(v) => (vault = v)} />
		</SettingItem>
		<SettingItem name="Setup key" description="The SETUP_KEY secret you set on the server in Cloudflare.">
			<TextInput label="Setup key" value={setupKey} onchange={(v) => (setupKey = v)} />
		</SettingItem>
		<SettingItem name="">
			<button
				class="mod-cta"
				disabled={busy || !server || !setupKey || !personName || yaosEnabled}
				onclick={() => run(() => sync.setup(server.replace(/\/$/, ''), vault || 'vault', { setupKey }, personName, deviceName))}>Set up</button
			>
		</SettingItem>
	</details>
{/if}
