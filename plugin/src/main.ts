import { Plugin } from 'obsidian'
import { registerAutoScroll } from './features/auto-scroll'
import { registerCalendar } from './features/calendar'
import { registerCharts } from './features/charts'
import { registerComments, type CommentsUI } from './features/comments'
import { registerNoteComments } from './features/comments/hosts/register-notes'
import { registerDrawings } from './features/drawings'
import { registerFormatting } from './features/formatting'
import { registerImageBar } from './features/image-bar'
import { registerImageProperties } from './features/image-properties'
import { registerLocations } from './features/locations'
import { registerMath } from './features/math'
import type { MathHost } from './features/math/engines/host'
import { registerMathsEditor } from './features/maths-editor'
import { registerNotebookNavigator } from './features/notebook-navigator'
import { registerPlots } from './features/plots'
import { registerSheets } from './features/sheets'
import { registerSync, type SyncController } from './features/sync'
import { registerUpdates, type Updates } from './features/updates'
import { registerVariables } from './features/variables'
import { sweepPropertyEditors, unmountPropertyEditors } from './shared/property-editors'
import { OxidianSettingTab } from './settings/setting-tab'
import { SettingsStore } from './settings/settings-store.svelte'

const pictureSizeVar = '--oxidian-picture-size'

export default class OxidianPlugin extends Plugin {
	settings = new SettingsStore(this)
	sync!: SyncController
	updates!: Updates
	/** What comment hosts (notes, drawings, sheets, PDFs) call: `features/comments`. */
	comments!: CommentsUI
	/** Runs mathjs and nerdamer jobs off the main thread (`features/math`). */
	maths!: MathHost

	async onload() {
		await this.settings.load()
		this.maths = registerMath(this)

		this.applyCssVariables()
		this.settings.onChange(() => this.applyCssVariables())
		this.registerEvent(this.app.workspace.on('window-open', (_, win) => this.applyCssVariables(win.document)))

		const variables = registerVariables(this)
		const images = registerImageProperties(this, variables)
		const locations = registerLocations(this, variables)
		registerNotebookNavigator(this, variables, images.referencedImage)
		registerFormatting(this)
		registerImageBar(this)
		registerDrawings(this, variables)
		registerCalendar(this, locations)
		registerCharts(this, variables)
		registerPlots(this, variables)
		registerMathsEditor(this)
		registerSheets(this, variables)
		registerAutoScroll(this)
		this.sync = registerSync(this)
		this.comments = registerComments(this)
		registerNoteComments(this)
		this.updates = registerUpdates(this)
		this.registerInterval(window.setInterval(sweepPropertyEditors, 2 * 60 * 1000))

		this.addSettingTab(new OxidianSettingTab(this.app, this))
	}

	/** data.json changed on disk (another device, or edited by hand): load it instead of later overwriting it. */
	async onExternalSettingsChange() {
		await this.settings.load()
		this.settings.notify()
	}

	onunload() {
		this.settings.flush()
		unmountPropertyEditors()
		for (const doc of this.openDocuments()) doc.body.style.removeProperty(pictureSizeVar)
	}

	/** CSS variables go on every window's body, so pop-out windows follow the settings too. */
	private applyCssVariables(...docs: Document[]) {
		const { size } = this.settings.data.imageProperties
		for (const doc of docs.length ? docs : this.openDocuments()) {
			doc.body.style.setProperty(pictureSizeVar, `${size}em`)
		}
	}

	private openDocuments(): Set<Document> {
		const docs = new Set<Document>([document])
		this.app.workspace.iterateAllLeaves((leaf) => docs.add(leaf.view.containerEl.ownerDocument))
		return docs
	}
}
