import { apiVersion, Notice, type Plugin } from 'obsidian'
import { olderVersion } from '@oxidian/protocol'
import type { EngineEvents, SyncEngine, SyncProgress } from '@oxidian/sync-client'
import type { ByItself } from '../updates/by-itself'
import { needsObsidian } from '../updates/updater'
import { readManifestsAgain, type ManifestManager } from './plugin-manifests'

/*
	──────────────────────────────
	   Oxidian updating itself
	──────────────────────────────
	Sync puts Oxidian's own new code in place (all of its files together, see `PluginStaging`) and says
	'self-updated'. Obsidian keeps running the old code until the plugin is reloaded, so this offers the person a
	Reload, and reloads only once everything made here has synced: their edits reach the server before the new code starts,
	so a new version that turned out broken can't strand them on this device. Files that the server hasn't given this device
	yet hold nothing back (`isThrough`). Where nobody presses, a computer reloads by
	itself, on the same terms and once nobody uses Obsidian (`ByItself` in features/updates, which hears of the build and of
	how sync stands from here); the offer stays up until then. An update held back because it speaks another protocol than
	the vault's server ('self-update-held') is said with its reason.

	→ GOTCHA: `PluginSync` must never reload Oxidian itself as well; a second reload would leave this notice's button
	  pointing at code that has stopped. So does the button end what waits to reload by itself.
*/

/** The parts of the sync engine this reads: its events and whether anything still waits to sync. */
export type SelfUpdateEngine = Pick<SyncEngine, 'on'> & { readonly progress: ReloadProgress }

/** What says whether Oxidian may reload. */
export type ReloadProgress = Pick<SyncProgress, 'state' | 'incomplete' | 'first' | 'unseen'>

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
	/** The version of Obsidian that the build in place needs, where this one is older; null: this one will do. */
	needs(): Promise<string | null>
	/** Whether the version offered is on the disk whole enough to start (`isInPlace`). */
	isInPlace(version: string | null): Promise<boolean>
}

/**
 * Whether sync failed over nothing, but for files that are still to come down (`toCome`): by its last look at this device's files and its last read of
 * the server's changes, so while it is `syncing` there may be more by now.
 * → KEY: those are on a list that a reload leaves as it is. Were they to count, one that never comes would keep this device on the old version for as long
 *   as Obsidian is open. Whether Oxidian's own code is among them says the disk (`isInPlace`).
 */
export const isThrough = ({ incomplete: { failed, notTried, pullFailed, lookFailed }, first, unseen }: ReloadProgress): boolean =>
	!first && !failed && !notTried && !pullFailed && !lookFailed && !unseen?.some(({ files }) => files > 0)

/**
 * Why Oxidian shouldn't reload now, or null when it may: only when sync is idle, or waits for nothing but files that are still to come down
 * (`isThrough`), has what was changed on this device reached the server.
 *
 * @param progress - the engine's, now.
 * @returns the reason, worded to follow "Not reloaded yet: ", or null.
 */
export function reloadBlocker(progress: ReloadProgress): string | null {
	switch (progress.state) {
		case 'idle':
			return null
		case 'syncing':
			return 'sync is still sending or fetching changes'
		case 'offline':
			return "this device is offline, so its latest edits may not have reached the server"
		case 'paused':
			return 'sync is paused (see Settings → Oxidian → Sync)'
		case 'incomplete':
			return isThrough(progress) ? null : "some files haven't synced yet (see Settings → Oxidian → Sync → Status)"
	}
}

/** The offer, shown with a Reload button. `version`: the new manifest's, or null when it names none. */
export function updatedText(version: string | null): string {
	return `Oxidian was updated${version ? ` to ${version}` : ''}. Reload to use it.`
}

/**
 * Shown, without a button, for a build that needs a newer Obsidian than this one: reloaded into it, Oxidian would do nothing any more.
 * @param needs - the version of Obsidian it needs
 * @param running - the version of Oxidian this device runs now
 */
export function tooNewText(version: string | null, needs: string, running: string): string {
	return `Oxidian${version ? ` ${version}` : "'s new version"} is here, but it needs Obsidian ${needs} or newer, and this is Obsidian ${apiVersion}. Oxidian ${running} goes on until you quit Obsidian. Open Obsidian again then, in case it has already downloaded its update. If it hasn't, install the newest Obsidian.`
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
 * button when new code is in place (reloading only once nothing speaks against it, `reloadBlocker`, else saying it will
 * offer again, and offering again as soon as that is so), and a lasting notice when an update was held back.
 *
 * @param engine - the running sync engine.
 * @param plugin - Oxidian itself: its id to reload, and its running version to name.
 * @param byItself - reloads into the build by itself where nobody presses; it outlives this engine, and waits on in the next. Null: nothing does.
 * @param ui - where messages go and how the reload happens; Obsidian's by default.
 * @returns stops listening and takes down any notice still shown (its button would act on a stopped engine).
 */
export function offerSelfUpdates(
	engine: SelfUpdateEngine,
	plugin: Pick<Plugin, 'app' | 'manifest'>,
	byItself: Pick<ByItself, 'inPlace' | 'look' | 'over'> | null,
	ui: SelfUpdateUi = obsidianUi(plugin)
): () => void {
	/** The version put in place, while a reload is due (undefined: none is). */
	let pending: string | null | undefined
	/** Reload was pressed while something waited to sync: offered again once nothing does. */
	let offerWhenIdle = false
	let offer: { hide(): void } | null = null
	let held: { hide(): void } | null = null
	let isOver = false

	/**
	 * `reloadBlocker`. And of the version that was offered, its code may be gone from the disk since: reloaded then, Oxidian would be off, and nothing
	 * would bring it any more.
	 */
	const blockerNow = async (version: string | null) => {
		// RECOVER: what can't be read, Obsidian couldn't start either.
		const isHere = await ui.isInPlace(version).catch(() => false)
		return reloadBlocker(engine.progress) ?? (isHere ? null : "its files aren't all on this device just now (see Settings → Oxidian → Sync → Status)")
	}
	const showOffer = (text: string, withButton: boolean) => {
		offer?.hide()
		offer = ui.show(text, withButton ? () => void tryReload() : undefined)
	}
	const tryReload = async () => {
		const version = pending
		if (version === undefined) return
		const blocker = await blockerNow(version)
		// (Pressed twice, or yet another is in place.)
		if (isOver || pending !== version) return
		if (blocker === null) {
			offer?.hide()
			offer = null
			pending = undefined
			byItself?.over()
			ui.reload()
			return
		}
		offerWhenIdle = true
		showOffer(waitingText(version, blocker), false)
	}

	const off = [
		engine.on('self-updated', ({ version }) => {
			pending = version
			offerWhenIdle = false
			showOffer(updatedText(version), true)
			byItself?.inPlace(version)
			// RECOVER: what can't be read is offered as any other.
			void ui.needs().catch(() => null).then((needs) => {
				// (Reloaded by now, or yet another is in place.)
				if (needs === null || isOver || pending !== version) return
				byItself?.over()
				showOffer(tooNewText(version, needs, plugin.manifest.version), false)
			})
		}),
		engine.on('status', () => {
			// (Not here and now: sync is in the middle of its own step, and what went wrong in this one would be its problem.)
			if (byItself) queueMicrotask(() => byItself.look())
			const version = pending
			if (!offerWhenIdle || version === undefined || reloadBlocker(engine.progress) !== null) return
			void blockerNow(version).then((blocker) => {
				if (blocker !== null || isOver || !offerWhenIdle || pending !== version) return
				offerWhenIdle = false
				showOffer(updatedText(version), true)
			})
		}),
		engine.on('self-update-held', (event) => {
			held?.hide()
			held = ui.show(heldText(event, plugin.manifest.version))
		})
	]
	return () => {
		isOver = true
		for (const stop of off) stop()
		offer?.hide()
		held?.hide()
	}
}

/** Oxidian's own folder. */
const folderOf = ({ app, manifest }: Pick<Plugin, 'app' | 'manifest'>): string => manifest.dir ?? `${app.vault.configDir}/plugins/${manifest.id}`

/**
 * Whether what Oxidian can't start without is on the disk, of `version` or a newer one: an older one would have been put there by something else than
 * what told of `version`.
 * @throws what the disk answers, or that the manifest can't be read
 */
export async function isInPlace(plugin: Pick<Plugin, 'app' | 'manifest'>, version: string | null): Promise<boolean> {
	const { adapter } = plugin.app.vault
	const dir = folderOf(plugin)
	if (!(await adapter.exists(`${dir}/main.js`)) || !(await adapter.exists(`${dir}/manifest.json`))) return false
	const there = (JSON.parse(await adapter.read(`${dir}/manifest.json`)) as { version?: string }).version
	return !version || !there || !olderVersion(there, version)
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
 * @param started - called once the new code runs
 */
export function reloadOxidian(plugin: Pick<Plugin, 'app' | 'manifest'>, started?: () => void): void {
	const pm = (plugin.app as unknown as { plugins: PluginManager }).plugins
	const id = plugin.manifest.id
	window.setTimeout(() => {
		void (async () => {
			await readManifestsAgain(pm, plugin.app.vault.adapter, plugin.app.vault.configDir, [id])
			await pm.disablePlugin(id)
			if ((await pm.enablePlugin(id)) === false) throw new Error("Obsidian didn't start it")
			started?.()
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
		reload: () => reloadOxidian(plugin),
		isInPlace: (version) => isInPlace(plugin, version),
		needs: async () => needsObsidian(await plugin.app.vault.adapter.read(`${folderOf(plugin)}/manifest.json`), apiVersion)
	}
}
