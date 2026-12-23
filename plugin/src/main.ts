/*
	──────────────────────────────
	          Entry point
	──────────────────────────────
	What Obsidian loads. It checks that the running Obsidian is at least the manifest's `minAppVersion` and only
	then imports the features (`start.ts`); an older Obsidian gets a notice saying what to do instead of a plugin
	that fails to load.

	→ KEY: Obsidian loads a plugin whatever its `minAppVersion` says, and evaluating the bundle runs every
	  statically imported module's code first. A class extending an API the running Obsidian lacks then throws
	  before any of our code runs ("Class extends value undefined": `BasesView` is 1.10+, `SettingPage` 1.13+),
	  and Obsidian only says "Failed to load plugin". Imported lazily, those modules run after the check.
	→ GOTCHA: this happens on the FIRST start after a long time. Obsidian downloads its own update as it starts but
	  only runs it from the next start, so a computer that hasn't opened Obsidian for a while runs its old version
	  once more (reproduced with installer 1.7.6: app 1.7.6 on the first start, 1.15.1 on the second).
	→ KEY: import nothing here but `obsidian` and types. `scripts/load-check.ts` loads every build in an Obsidian
	  that has only `Plugin`, `Notice`, `apiVersion` and `requireApiVersion`, and fails the build otherwise.
*/
import { apiVersion, Notice, Plugin, requireApiVersion } from 'obsidian'
import type { CommentsUI } from './features/comments'
import type { MathHost } from './features/math/engines/host'
import type { SyncController } from './features/sync'
import type { LaneRecord } from './features/sync/agents/lane-record'
import type { Updates } from './features/updates'
import type { SettingsStore } from './settings/settings-store.svelte'

/** The plugin Obsidian loads; its features hang off the fields `start.ts` sets. */
export default class OxidianPlugin extends Plugin {
	// `declare`: Obsidian's own `Plugin.settings` (1.13+) is the property; `start.ts` sets it.
	declare settings: SettingsStore
	sync!: SyncController
	/** Which folders are lanes of AI accesses, by the server's record: the calendar asks. */
	lanes!: LaneRecord
	updates!: Updates
	/** What comment hosts (notes, drawings, sheets, PDFs) call: `features/comments`. */
	comments!: CommentsUI
	/** Runs mathjs and nerdamer jobs off the main thread (`features/math`). */
	maths!: MathHost

	async onload() {
		const needed = this.manifest.minAppVersion
		if (needed && !requireApiVersion(needed)) {
			new Notice(obsidianTooOld(this.manifest.name, apiVersion, needed), 0)
			return
		}
		const { startOxidian } = await import('./start')
		await startOxidian(this)
	}

	/** data.json changed on disk (another device, or edited by hand): load it instead of later overwriting it. */
	async onExternalSettingsChange() {
		// Never started (an Obsidian too old for Oxidian): there are no settings to load.
		if (!this.settings) return
		await this.settings.load()
		this.settings.notify()
	}
}

/**
 * @description What to tell someone whose Obsidian is older than the plugin needs, in words that fit a computer and
 *   a phone. Restarting often fixes it: on a computer, an Obsidian that hasn't been opened for a while may already
 *   have downloaded its update, which it runs from the next start.
 * @param plugin - the plugin's name as the plugin list shows it (the manifest's `name`)
 * @param running - the running Obsidian's version (`apiVersion`)
 * @param needed - the manifest's `minAppVersion`
 */
function obsidianTooOld(plugin: string, running: string, needed: string): string {
	return (
		`${plugin} needs Obsidian ${needed} or newer, and this is Obsidian ${running}, so it hasn't started. ` +
		'Quit Obsidian and open it again, in case it has already downloaded an update. If this message comes back, install the newest Obsidian.'
	)
}
