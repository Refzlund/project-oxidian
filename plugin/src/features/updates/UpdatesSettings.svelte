<script lang="ts">
	import { Notice, SecretComponent, type App } from 'obsidian'
	import { olderVersion } from '@oxidian/protocol'
	import SettingItem from '../../ui/SettingItem.svelte'
	import TextInput from '../../ui/TextInput.svelte'
	import Toggle from '../../ui/Toggle.svelte'
	import type { SettingsStore } from '../../settings/settings-store.svelte'
	import type { SyncController } from '../sync'
	import { standText } from '../sync/stand'
	import { formatAgo } from '../sync/status-text'
	import type { Updates } from './index'
	import { PLUGIN_REPO } from './updater'
	import { isOwnRepo, isRepo, SERVER_README, workflowPage } from './server-updater'

	interface Props {
		updates: Updates
		settings: SettingsStore
		sync?: SyncController
		version: string
		app: App
	}

	let { updates, settings, sync, version, app }: Props = $props()

	let tick = $state(0)
	$effect(() => updates.onChange(() => tick++))
	// How an update gets here follows from how sync stands: looked at once a second while this page is open.
	$effect(() => {
		const timer = window.setInterval(() => tick++, 1000)
		return () => window.clearInterval(timer)
	})
	let busy = $state(false)
	/** The plugin's own check, or its update, is under way. */
	let checking = $state(false)
	let server = $state<{ version: string; autoUpdate: boolean; latest: string | null; repo?: string } | null>(null)
	let serverBusy = $state(false)
	/** This device's person is an admin of the vault; null: the server hasn't said. */
	let admin = $state<boolean | null>(null)

	const status = $derived.by(() => {
		void tick
		if (updates.doing) return updates.doing
		const r = updates.last
		const when = updates.lastCheck ? ` Last checked ${formatAgo(updates.lastCheck, Date.now())}.` : ''
		if (!r) return `Version ${version}.${when}`
		if (r.kind === 'current') return `Version ${version} is the newest.${when}`
		if (r.kind === 'installed') return `Updated from ${r.from} to ${r.to}; reloading.`
		if (r.kind === 'available') return `Version ${r.version} is available (you have ${version}). ${r.reason ?? updates.coming(admin)}`
		if (r.version) return `Couldn't update to ${r.version} (you have ${version}): ${r.message}${when}`
		return `Couldn't check: ${r.message}${when}`
	})

	/** Whether sync runs here at all: an update may be waited for that can only come through it. */
	const syncStatus = $derived.by(() => {
		void tick
		return sync ? standText(sync.stand) : null
	})

	/** The button installs what it finds, so once an update is known it says so. */
	const pluginButton = $derived.by(() => {
		void tick
		if (checking) return 'Updating…'
		const r = updates.last
		if (r?.kind === 'failed' && r.version) return 'Try again'
		return r?.kind === 'available' ? 'Update now' : 'Check now'
	})

	async function loadServer() {
		if (!sync?.device) return
		const [health, latest, me] = await Promise.all([
			sync.serverHealth(),
			updates.latestServer().catch(() => null),
			sync.whoAmI().catch(() => null)
		])
		admin = me?.admin ?? null
		server = health ? { version: health.version, autoUpdate: health.autoUpdate, latest, ...(health.repo ? { repo: health.repo } : {}) } : null
	}

	/** The server's repository: as set here, else as the server reports it; never the public release repository. */
	const repo = $derived(isOwnRepo(settings.data.updates.serverRepo) ? settings.data.updates.serverRepo : isOwnRepo(server?.repo) ? server!.repo! : null)

	async function checkServer() {
		serverBusy = true
		try {
			const r = await updates.updateServer()
			if (r.kind === 'manual' || r.kind === 'started' || (r.kind === 'failed' && r.url)) window.open(r.url)
			await loadServer()
		} finally {
			serverBusy = false
		}
	}

	const serverCheckText = $derived.by(() => {
		void tick
		if (updates.serverStatus) return updates.serverStatus
		const r = updates.serverResult
		if (!r) return 'Looks for a newer server and, if there is one, updates it.'
		if (r.kind === 'current') return `Your server runs ${r.version}, the newest.`
		if (r.kind === 'updated') return `Updated from ${r.from} to ${r.to}.`
		if (r.kind === 'started') return `The update to ${r.latest} started, but the server still reports ${r.from}. Its progress is on GitHub (opened).`
		if (r.kind === 'manual') return `${r.latest} is out (your server runs ${r.from}). ${r.reason}`
		return `Couldn't update: ${r.message}`
	})

	/** Obsidian's keychain picker: the token stays on this device, only its name is saved. */
	const tokenPicker = (el: HTMLElement) => {
		const component = new SecretComponent(app, el)
		component.setValue(settings.data.updates.githubTokenSecret)
		component.onChange((name) => {
			settings.data.updates.githubTokenSecret = name ?? ''
			settings.changed()
		})
	}
	$effect(() => void loadServer())

	async function checkNow() {
		busy = true
		checking = true
		try {
			await updates.check(true)
			checking = false
			await loadServer()
		} finally {
			checking = false
			busy = false
		}
	}

	async function setServerAuto(on: boolean) {
		busy = true
		try {
			await sync!.engine!.api.setServerAutoUpdate(on)
			await loadServer()
			if (!on) new Notice('Automatic server updates are off. For the scheduled run to see this, your server repository needs the variable OXIDIAN_SERVER_URL (see its README).', 0)
		} catch (e) {
			new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			busy = false
		}
	}

	const serverText = $derived.by(() => {
		if (!server) return 'Shown once this device is connected to its sync server.'
		const behind = server.latest && olderVersion(server.version, server.latest)
		const state = behind ? `Your server runs ${server.version}; ${server.latest} is out.` : `Your server runs ${server.version}${server.latest ? ', the newest' : ''}. (The server has version numbers of its own.)`
		const how = server.autoUpdate
			? ' Your copy of the server repository updates it every 6 hours; to update now, run its workflow "Update Oxidian server".'
			: ' Automatic updates are off; run the workflow "Update Oxidian server" in your copy of the server repository to update.'
		return `${state}${how} This switch only takes effect once your server repository has the variable OXIDIAN_SERVER_URL; without it, scheduled runs always update. Servers deployed before 0.1.9 need their update.yml replaced once to get the 6-hour schedule. If your server repository has no such workflow (Cloudflare's Deploy button can leave it out), "Check for server updates" adds it when an update is out, given a token that may.`
	})
</script>

<SettingItem name="Update Oxidian automatically" description={`Checks every 6 hours for a new release of ${PLUGIN_REPO} and installs it. On a vault that syncs, admins' devices do this and sync brings it to everyone; anyone can update their own device below. On a computer, a version that sync brought starts by itself once nobody has used Obsidian for an hour; to have it sooner, press Reload in the notice. On a phone or tablet, and with this off, Oxidian only says that sync brought one, and you press Reload.`}>
	<Toggle
		label="Update Oxidian automatically"
		checked={settings.data.updates.auto}
		onchange={(v) => {
			settings.data.updates.auto = v
			settings.changed()
		}}
	/>
</SettingItem>
<SettingItem name="Check for updates" description={status}>
	<button disabled={busy} onclick={checkNow}>{pluginButton}</button>
</SettingItem>
{#if syncStatus}
	<SettingItem name="Sync on this device" description={syncStatus} />
{/if}
{#if sync?.device}
	<SettingItem name="Update the server automatically" description={serverText}>
		{#if server && admin}
			<Toggle label="Update the server automatically" checked={server.autoUpdate} onchange={(v) => void setServerAuto(v)} />
		{/if}
		<a href={SERVER_README}>How</a>
	</SettingItem>
	<SettingItem name="Check for server updates" description={serverCheckText}>
		<button disabled={serverBusy || !server} onclick={checkServer}>Check now</button>
	</SettingItem>
	<SettingItem
		name="GitHub token"
		description="Lets the button above run your server repository's update workflow. Make a fine-grained token on GitHub (Settings → Developer settings → Fine-grained tokens) with access to only that repository and the permissions &quot;Actions&quot;, &quot;Contents&quot; and &quot;Workflows&quot; set to &quot;Read and write&quot; (the last two let it add the update workflow when the repository has none), and keep it in Obsidian's keychain. It stays on this device."
	>
		<div use:tokenPicker></div>
	</SettingItem>
	<SettingItem
		name="Server repository"
		description={repo
			? `Updates run in ${repo}.`
			: 'Your copy of the server on GitHub, as owner/name. Leave it empty to find it through the token; servers report it themselves after their first update.'}
	>
		<TextInput
			label="Server repository"
			placeholder="you/oxidian-server"
			value={settings.data.updates.serverRepo}
			onchange={(v) => {
				const s = v.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/$/, '')
				if (s !== '' && !isRepo(s)) return
				if (s !== '' && !isOwnRepo(s)) {
					new Notice('That is the public Oxidian server release. Enter your own copy, the repository the Deploy button made.')
					return
				}
				settings.data.updates.serverRepo = s
				settings.changed()
			}}
		/>
	</SettingItem>
	{#if repo}
		<SettingItem name="Update workflow" description={`Runs and logs of "Update Oxidian server" in ${repo}.`}>
			<a href={workflowPage(repo)}>Open on GitHub</a>
		</SettingItem>
	{/if}
{/if}
