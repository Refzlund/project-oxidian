/*
	──────────────────────────────
	       Starting Oxidian
	──────────────────────────────
	Everything Oxidian does once Obsidian has loaded it: settings, then every feature. `main.ts` imports this file
	only after checking that the running Obsidian is new enough (see there for why).

	→ GOTCHA: never import this file statically from `main.ts`, not even one helper: that makes the bundler run
	  every feature's module code as Obsidian loads the plugin, before the version check.
*/
import { registerAutoScroll } from './features/auto-scroll'
import { registerBasesCssClasses } from './features/bases-css-classes'
import { registerCalendar } from './features/calendar'
import { registerCharts } from './features/charts'
import { registerComments } from './features/comments'
import { registerNoteComments } from './features/comments/hosts/register-notes'
import { registerPdfComments } from './features/comments/hosts/register-pdf'
import { registerDrawings } from './features/drawings'
import { registerFormatting } from './features/formatting'
import { registerImageBar } from './features/image-bar'
import { registerImageProperties } from './features/image-properties'
import { registerLocations } from './features/locations'
import { registerMath } from './features/math'
import { registerMathsEditor } from './features/maths-editor'
import { registerNotebookNavigator } from './features/notebook-navigator'
import { registerPdf } from './features/pdf'
import { registerPlots } from './features/plots'
import { registerSheets } from './features/sheets'
import { registerSync } from './features/sync'
import { LaneRecord } from './features/sync/agents/lane-record'
import { registerUpdates } from './features/updates'
import { registerVariables } from './features/variables'
import type OxidianPlugin from './main'
import { registerOwnTouches } from './shared/own-touches'
import { registerQuitSaves } from './shared/quit-saves'
import { sweepPropertyEditors, unmountPropertyEditors } from './shared/property-editors'
import { OxidianSettingTab } from './settings/setting-tab'
import { SettingsStore } from './settings/settings-store.svelte'
import { startSync } from './start-sync'
import { version } from '../manifest.json'

const pictureSizeVar = '--oxidian-picture-size'

/**
 * @description Loads the settings and starts every feature on `plugin`. Everything it starts is undone when
 *   Obsidian unloads the plugin: the features through what they register, and the settings, property editors and
 *   CSS variables through the clean-up registered first (so it runs last, after the features are gone).
 * @param plugin - the plugin Obsidian loaded; its `settings`, `maths`, `sync`, `comments` and `updates` are set here
 */
export async function startOxidian(plugin: OxidianPlugin): Promise<void> {
	// The version of the code that runs, whatever manifest Obsidian started it with: an Oxidian up to 0.9.2 that reloads
	// into this one leaves Obsidian with the old manifest (`readManifestsAgain`), and an update cut short can too.
	plugin.manifest.version = version

	plugin.settings = new SettingsStore(plugin)
	plugin.register(() => {
		plugin.settings.flush()
		unmountPropertyEditors()
		for (const doc of openDocuments(plugin)) doc.body.style.removeProperty(pictureSizeVar)
	})
	await plugin.settings.load()
	plugin.maths = registerMath(plugin)

	applyCssVariables(plugin)
	plugin.settings.onChange(() => applyCssVariables(plugin))
	plugin.registerEvent(plugin.app.workspace.on('window-open', (_, win) => applyCssVariables(plugin, win.document)))

	registerQuitSaves(plugin)
	const variables = registerVariables(plugin)
	const images = registerImageProperties(plugin, variables)
	const locations = registerLocations(plugin, variables)
	registerNotebookNavigator(plugin, variables, images.referencedImage)
	registerFormatting(plugin)
	registerImageBar(plugin)
	registerDrawings(plugin, variables)
	// (Sync, which asks the server for it, starts after the calendar.)
	plugin.lanes = new LaneRecord(plugin.app)
	registerCalendar(plugin, locations)
	registerCharts(plugin, variables)
	registerPlots(plugin, variables)
	registerMathsEditor(plugin)
	registerSheets(plugin, variables)
	// (Before the PDF view type: a view reads its extensions as it opens. It asks for `plugin.comments` when it needs it.)
	registerPdfComments(plugin)
	registerPdf(plugin, variables)
	registerAutoScroll(plugin)
	registerOwnTouches(plugin)
	registerBasesCssClasses(plugin)
	startSync(plugin, registerSync)
	plugin.comments = registerComments(plugin)
	registerNoteComments(plugin)
	plugin.updates = registerUpdates(plugin)
	plugin.registerInterval(window.setInterval(sweepPropertyEditors, 2 * 60 * 1000))

	plugin.addSettingTab(new OxidianSettingTab(plugin.app, plugin))
}

/** @description Sets the CSS variables on every window's body (or on `docs`), so pop-out windows follow the settings too. */
function applyCssVariables(plugin: OxidianPlugin, ...docs: Document[]) {
	const { size } = plugin.settings.data.imageProperties
	for (const doc of docs.length ? docs : openDocuments(plugin)) {
		doc.body.style.setProperty(pictureSizeVar, `${size}em`)
	}
}

/** @description The documents of the main window and of every pop-out window that holds a leaf. */
function openDocuments(plugin: OxidianPlugin): Set<Document> {
	const docs = new Set<Document>([document])
	plugin.app.workspace.iterateAllLeaves((leaf) => docs.add(leaf.view.containerEl.ownerDocument))
	return docs
}
