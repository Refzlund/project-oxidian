import { Notice, type Plugin } from 'obsidian'
import type { EngineEvents, SyncEngine, SyncProgress } from '@oxidian/sync-client'
import { readManifestsAgain, type ManifestManager } from './plugin-manifests'

/*
	──────────────────────────────
	   Oxidian updating itself
	──────────────────────────────
	Sync puts Oxidian's own new code in place (all of its files together, see `PluginStaging`) and says
	'self-updated'. Obsidian keeps running the old code until the plugin is reloaded, so this offers the person a
	Reload, and reloads only once everything has synced: their edits reach the server before the new code starts,
	so a new version that turned out broken can't strand them on this device. An update held back because it
	speaks another protocol than the vault's server ('self-update-held') is said with its reason.

	→ GOTCHA: `PluginSync` must never reload Oxidian itself as well; a second, automatic reload would leave this
	  notice's button pointing at code that has stopped.
*/

/** The parts of the sync engine this reads: its events and whether anything still waits to sync. */
export type SelfUpdateEngine = Pick<SyncEngine, 'on'> & { readonly progress: Pick<SyncProgress, 'state'> }

/** How messages reach the person, and how Oxidian reloads: Obsidian's (see `obsidianUi`), or a test's. */
export interface SelfUpdateUi {
	/**
	 * Shows a message until it's hidden or dismissed.
	 * @param text - the whole message.
	 * @param onReload - given: the message has a Reload button, which calls it.
	 * @returns a way to take the message down.
	 */
	show(text: string, onReload?: () => void): { hide(): void }
	/** Reloads Oxidian: its old code stops (sync finishing its work first), then the new code starts. */
	reload(): void
}

/**
 * Why Oxidian shouldn't reload now, or null when it may: only when sync is idle has everything this device changed
 * reached the server, and everything the server has reached this device.
 *
 * @param state - the engine's state now (`SyncProgress.state`).
 * @returns the reason, worded to follow "Not reloaded yet: ", or null.
 */
export function reloadBlocker(state: SyncProgress['state']): string | null {
	switch (state) {
		case 'idle':
			return null
		case 'syncing':
			return 'sync is still sending or fetching changes'
		case 'offline':
			return "this device is offline, so its latest edits may not have reached the server"
		case 'paused':
			return 'sync is paused (see Settings → Oxidian → Sync)'
		case 'incomplete':
			return "some files haven't synced yet (see Settings → Oxidian → Sync → Status)"
	}
}

/** The offer, shown with a Reload button. `version`: the new manifest's, or null when it names none. */
export function updatedText(version: string | null): string {
	return `Oxidian was updated${version ? ` to ${version}` : ''}. Reload to use it.`
}

/** Shown, without a button, after Reload was pressed while `blocker` (see `reloadBlocker`) held it back. */
export function waitingText(version: string | null, blocker: string): string {
	return `Oxidian${version ? ` ${version}` : ''} isn't reloaded yet: ${blocker}. The Reload is offered again once everything has synced, so your edits reach the server before the new version starts.`
}

/**
 * Why a synced build of Oxidian wasn't put in place on this device.
 *
 * @param held - the engine's 'self-update-held' event.
 * @param running - the version this device runs now (its manifest's).
 */
export function heldText(held: EngineEvents['self-update-held'], running: string): string {
	const build = `Oxidian${held.version ? ` ${held.version}` : ''}`
	const why =
		held.protocol === null
			? "its manifest.json can't be read, so there's no telling whether it can sync"
			: held.protocol > held.serverProtocol
				? 'it needs a newer server than this vault runs'
				: "it's too old for this vault's server"
	return `${build} arrived from another device but isn't put in place here: ${why}. This device keeps running Oxidian ${running}.`
}

/**
 * Turns the engine's word about Oxidian's own code into what the person sees: a lasting notice with a Reload
 * button when new code is in place (reloading only once sync is idle, else saying it will offer again, and
 * offering again when sync next goes idle), and a lasting notice when an update was held back.
 *
 * @param engine - the running sync engine.
 * @param plugin - Oxidian itself: its id to reload, and its running version to name.
 * @param ui - where messages go and how the reload happens; Obsidian's by default.
 * @returns stops listening and takes down any notice still shown (its button would act on a stopped engine).
 */
export function offerSelfUpdates(engine: SelfUpdateEngine, plugin: Pick<Plugin, 'app' | 'manifest'>, ui: SelfUpdateUi = obsidianUi(plugin)): () => void {
	/** The version put in place, while a reload is due (undefined: none is). */
	let pending: string | null | undefined
	/** Reload was pressed while something waited to sync: offered again once sync is idle. */
	let offerWhenIdle = false
	let offer: { hide(): void } | null = null
	let held: { hide(): void } | null = null

	const showOffer = (text: string, withButton: boolean) => {
		offer?.hide()
		offer = ui.show(text, withButton ? tryReload : undefined)
	}
	const tryReload = () => {
		const blocker = reloadBlocker(engine.progress.state)
		if (blocker === null) {
			offer?.hide()
			offer = null
			pending = undefined
			ui.reload()
			return
		}
		offerWhenIdle = true
		showOffer(waitingText(pending ?? null, blocker), false)
	}

	const off = [
		engine.on('self-updated', ({ version }) => {
			pending = version
			offerWhenIdle = false
			showOffer(updatedText(version), true)
		}),
		engine.on('status', () => {
			if (!offerWhenIdle || pending === undefined || reloadBlocker(engine.progress.state) !== null) return
			offerWhenIdle = false
			showOffer(updatedText(pending), true)
		}),
		engine.on('self-update-held', (event) => {
			held?.hide()
			held = ui.show(heldText(event, plugin.manifest.version))
		})
	]
	return () => {
		for (const stop of off) stop()
		offer?.hide()
		held?.hide()
	}
}

/** Obsidian's plugin manager: not in the public API (see `PluginSync`), only the calls a reload needs. */
interface PluginManager extends ManifestManager {
	/** False when the plugin didn't start (Obsidian has said why). */
	enablePlugin(id: string): Promise<boolean>
	disablePlugin(id: string): Promise<void>
}

/**
 * @description Reloads Oxidian after its files changed on the disk, once the caller has returned: the old code stops
 *   (sync finishing its work first), then the new code starts. Its manifest is read again before that, so Obsidian
 *   knows the new version. A reload that fails is said, as Oxidian may be left off until Obsidian restarts.
 */
export function reloadOxidian(plugin: Pick<Plugin, 'app' | 'manifest'>): void {
	const pm = (plugin.app as unknown as { plugins: PluginManager }).plugins
	const id = plugin.manifest.id
	window.setTimeout(() => {
		void (async () => {
			await readManifestsAgain(pm, plugin.app.vault.adapter, plugin.app.vault.configDir, [id])
			await pm.disablePlugin(id)
			if ((await pm.enablePlugin(id)) === false) throw new Error("Obsidian didn't start it")
		})().catch((error: unknown) => {
			// REPORT: Oxidian may be left off; the person needs to know to restart.
			console.error('[Oxidian] Reloading after an update failed', error)
			new Notice("Oxidian couldn't reload itself after its update. Restart Obsidian to use the new version.", 0)
		})
	}, 0)
}

/** Messages as lasting Obsidian notices; reloading through Obsidian's plugin manager. */
function obsidianUi(plugin: Pick<Plugin, 'app' | 'manifest'>): SelfUpdateUi {
	return {
		show(text, onReload) {
			if (!onReload) {
				const notice = new Notice(text, 0)
				return { hide: () => notice.hide() }
			}
			const fragment = createFragment()
			fragment.createSpan({ text: text + ' ' })
			const button = fragment.createEl('button', { text: 'Reload', cls: 'mod-cta' })
			const notice = new Notice(fragment, 0)
			button.addEventListener('click', (event) => {
				// A click on a notice dismisses it; the handler decides whether this one goes.
				event.stopPropagation()
				onReload()
			})
			return { hide: () => notice.hide() }
		},
		reload: () => reloadOxidian(plugin)
	}
}
