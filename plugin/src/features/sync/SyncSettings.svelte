<script lang="ts">
	import { Notice } from 'obsidian'
	import { onDestroy, untrack } from 'svelte'
	import SettingItem from '../../ui/SettingItem.svelte'
	import TextInput from '../../ui/TextInput.svelte'
	import type { SettingsStore } from '../../settings/settings-store.svelte'
	import { personColor } from '../../shared/person-color'
	import { confirmChoice } from '../../shared/confirm-choice'
	import { askSync } from './ask'
	import type { SyncController } from './index'
	import { parseSetupLink } from './invite'
	import { joinFormNames } from './join-file'
	import { standText } from './stand'
	import RulesEditor from './RulesEditor.svelte'
	import SyncStatus from './SyncStatus.svelte'
	import DeviceFolders from './DeviceFolders.svelte'
	import HeldFiles from './HeldFiles.svelte'
	import RecentlyDeleted from './RecentlyDeleted.svelte'
	import PairPhone from './PairPhone.svelte'
	import MobileDataSettings from './MobileDataSettings.svelte'
	import People from './People.svelte'
	import Agents from './agents/Agents.svelte'
	import { DEPLOY_URL } from '@oxidian/protocol'
	import { QUIET_DAY_CHOICES, quietLabel } from './on-demand-words'
	import { DEVICE_PLUGIN_FILES } from '@oxidian/paths'
	import { holdsWork, whileWorking } from '../../shared/held-work'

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
	const stand = $derived.by(() => {
		void tick
		return sync.stand
	})

	/** What the agents list works through: the same one for as long as sync runs, null without it. */
	const agentPorts = $derived.by(() => {
		void tick
		return sync.agents?.ports() ?? null
	})

	let server = $state('')
	let vault = $state('')
	let setupKey = $state('')
	// The form starts from these once; after that it's the user's typing. A join file's names fill it too.
	const initial = untrack(() => ({ ...joinFormNames(sync.pendingNames, sync.defaultDeviceName()), link: sync.pendingInvite }))
	let personName = $state(initial.personName)
	let deviceName = $state(initial.deviceName)
	let link = $state(initial.link)
	// A link opened (or a join file found) while this page is open fills the form too; only a new one, so typing stays.
	let seenPending = initial.link
	$effect(() => {
		void tick
		const pending = sync.pendingInvite
		if (pending && pending !== seenPending) {
			seenPending = pending
			link = pending
			const names = untrack(() => sync.pendingNames)
			if (names.personName) personName = names.personName
			if (names.deviceName) deviceName = names.deviceName
		}
	})
	let busy = $state(false)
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
	/** When this person's recovery link was made (null: none; undefined: not known yet). */
	let recoveryMade = $state<number | null | undefined>(undefined)
	let recoveryLink = $state('')
	$effect(() => {
		if (device) void sync.engine?.api.recovery().then((r) => (recoveryMade = r.created)).catch(() => {})
	})

	$effect(() =>
		holdsWork('what was typed to set sync up', () => !device && (!!(server || vault || setupKey || setupLink) || link !== initial.link || personName !== initial.personName || deviceName !== initial.deviceName))
	)
	// (Shown only now, and the one before it is gone.)
	$effect(() => holdsWork('a new recovery link', () => recoveryLink !== ''))

	let isClosed = false
	onDestroy(() => (isClosed = true))

	async function makeRecovery() {
		await run(async () => {
			if (recoveryMade) {
				if (!(await askSync(sync, { title: 'Make a new recovery link?', message: 'The one you made before stops working.', confirm: 'Make a new one' }))) return
				// (The new one is shown only here, and by then the old one is gone.)
				if (isClosed) throw new Error('the settings were closed before you answered, so your recovery link is still the one from before.')
			}
			const made = await sync.recoveryLink()
			recoveryLink = made.link
			recoveryMade = made.created
			await navigator.clipboard.writeText(made.link)
			new Notice('Recovery link copied. Keep it somewhere safe outside this vault, such as a password manager. It is shown only now.', 0)
		})
	}

	async function cancelRecovery() {
		await run(async () => {
			if (!(await askSync(sync, { title: 'Cancel your recovery link?', message: 'It stops working at once.', confirm: 'Cancel the link', keep: 'Keep it' }))) return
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
		await run(async () => {
			// (Not `askSync`: Oxidian's sync isn't set up yet, as a rule.)
			if (!(await confirmChoice(sync.app, { title: 'Turn YAOS off and remove it from this device?', message: `${left}Make sure it has finished syncing and the vault is backed up.`, confirm: 'Remove YAOS' }))) return
			const done = await sync.removeYaos()
			new Notice(`YAOS removed from this device${done.databases.length ? ` (and ${done.databases.length} local database${done.databases.length === 1 ? '' : 's'})` : ''}. You can now set up or join Oxidian sync.`, 0)
			await refreshYaos()
		})
	}

	/** Runs one thing at a time: a second press while the first one's question stands does nothing. */
	async function run(action: () => Promise<void>) {
		if (busy) return
		busy = true
		try {
			await whileWorking('something of sync', action)
		} catch (e) {
			new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			busy = false
		}
	}

	const setText = (key: 'displayName' | 'exclusions' | 'deviceFiles', value: string) => {
		settings.data.sync[key] = value
		settings.changed()
	}

	/** @param color - `#rrggbb`, or empty to choose none */
	const setColor = (color: string) => {
		Object.assign(settings.data.sync, { color, colorChosen: color !== '' })
		settings.changed()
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
	<SettingItem name="Cursor colour" description="Until you choose one, you have a colour of your own that others see everywhere.">
		{#if settings.data.sync.color}
			<button onclick={() => setColor('')}>Automatic</button>
		{/if}
		<input type="color" aria-label="Cursor colour" value={personColor(settings.data.sync.color, device.device.personId)} oninput={(e) => setColor(e.currentTarget.value)} />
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
			description="On this device only. Files you set to On demand (in Sharing and Sync settings, or a file's menu) download when you open them, and are cleared again once unused this long, as long as every change is sent. Their names, folders and properties stay searchable; their text only once downloaded."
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
	<DeviceFolders {sync} />
	<MobileDataSettings {sync} />
	<SettingItem name="Recovery link" description={recoveryText}>
		{#if recoveryMade}
			<button class="mod-warning" disabled={busy} onclick={cancelRecovery}>Cancel it</button>
		{/if}
		<button disabled={busy} onclick={makeRecovery}>{recoveryMade ? 'Make a new one' : 'Make and copy'}</button>
	</SettingItem>
	{#if recoveryLink}
		<SettingItem name="Your recovery link" description={recoveryLink} />
	{/if}
	<People {sync} />
	{#key agentPorts}
		{#if agentPorts}
			<Agents ports={agentPorts} onopen={(screen) => sync.agents?.open(screen)} onlanes={() => sync.agents?.openLanes()} />
		{/if}
	{/key}
	<PairPhone {sync} />
	<RulesEditor {sync} me={device.device.personId} />
	<SettingItem name="Stop syncing on this device" description="Files stay on this device; it forgets its key.">
		<button class="mod-warning" disabled={busy} onclick={() => run(() => sync.unpair())}>Unpair</button>
	</SettingItem>
{:else}
	<SettingItem name="Sync" description={standText(stand)} />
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

	<SettingItem name="Join someone's vault" heading description="Or connect this device to your own vault: on a device that already syncs, make a join link on your row under People, and paste it here. Lost all your devices? Paste your recovery link." />
	<SettingItem name="Invite link">
		<TextInput label="Invite link" value={link} placeholder="https://…/join/… or obsidian://oxidian-invite?…" onchange={(v) => (link = v)} />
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
