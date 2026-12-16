import { PluginSettingTab, SettingPage, type App, type SettingDefinitionItem } from 'obsidian'
import { mount, unmount, type Component } from 'svelte'
import type OxidianPlugin from '../main'
import CalendarSettings from '../features/calendar/editor/CalendarSettings.svelte'
import SyncSettings from '../features/sync/SyncSettings.svelte'
import UpdatesSettings from '../features/updates/UpdatesSettings.svelte'
import CommentsPage from './pages/CommentsPage.svelte'
import ImagesDrawingsPage from './pages/ImagesDrawingsPage.svelte'
import LocationsPage from './pages/LocationsPage.svelte'
import OtherPluginsPage from './pages/OtherPluginsPage.svelte'
import PdfsPage from './pages/PdfsPage.svelte'
import SpreadsheetsPage from './pages/SpreadsheetsPage.svelte'
import WritingPage from './pages/WritingPage.svelte'

/**
 * @description One settings sub-page drawn by a Svelte component: mounted each time the page opens, unmounted when
 * the user leaves it. Leaving a page also tells the store the settings were closed, so half-typed text settings
 * are taken as final then, as they were when everything sat on one screen.
 */
class SveltePage<P extends Record<string, unknown>> extends SettingPage {
	#component: ReturnType<typeof mount> | undefined

	/**
	 * @param title - The page's title in its title bar.
	 * @param component - The page's content.
	 * @param props - The props it's mounted with, read when the page opens.
	 * @param onClosed - Called when the user leaves the page.
	 */
	constructor(
		title: string,
		private readonly component: Component<P>,
		private readonly props: () => P,
		private readonly onClosed: () => void
	) {
		super()
		this.title = title
	}

	display() {
		this.#unmount()
		this.containerEl.empty()
		this.#component = mount(this.component, { target: this.containerEl, props: this.props() })
	}

	hide() {
		const wasOpen = this.#unmount()
		super.hide()
		if (wasOpen) this.onClosed()
	}

	/** @returns Whether a component was mounted. */
	#unmount(): boolean {
		if (!this.#component) return false
		void unmount(this.#component)
		this.#component = undefined
		return true
	}
}

/**
 * Oxidian's settings tab: a list of sub-pages (Obsidian 1.13+), one per group of features, each opening its own
 * Svelte page. Obsidian draws the list from `getSettingDefinitions`, so the tab has no `display` of its own.
 */
export class OxidianSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: OxidianPlugin
	) {
		super(app, plugin)
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const { app, plugin } = this
		const settings = plugin.settings
		const closed = () => settings.closed()
		/** A sub-page entry; `props` is read when the page opens, so it sees the plugin's current controllers. */
		const page = <P extends Record<string, unknown>>(name: string, desc: string, component: Component<P>, props: () => P): SettingDefinitionItem => ({
			type: 'page',
			name,
			desc,
			page: () => new SveltePage(name, component, props, closed)
		})
		const yaosEnabled = () => (app as unknown as { plugins?: { enabledPlugins?: Set<string> } }).plugins?.enabledPlugins?.has('yaos') ?? false

		return [
			page('Writing', 'Rendered editing, text colour and underline, inline maths, variables, middle-click auto-scroll.', WritingPage, () => ({ settings })),
			page('Images & drawings', 'Image properties, drawings and mind maps.', ImagesDrawingsPage, () => ({ settings })),
			page('Spreadsheets', 'Spreadsheet notes, formulas and fill lists.', SpreadsheetsPage, () => ({ settings })),
			page('PDFs', 'The PDF view, quotes, snippets and signatures, and what embeds show.', PdfsPage, () => ({ app, settings })),
			page('Comments', 'Comment threads in notes, drawings, spreadsheets and PDFs.', CommentsPage, () => ({ settings })),
			page('Calendar', 'Event notes, their views and reminders.', CalendarSettings, () => ({ app, settings })),
			page('Locations', 'Address properties, address search and maps.', LocationsPage, () => ({ app, settings })),
			page('Sync', 'Every file in the vault, on your own Cloudflare server.', SyncSettings, () => ({ sync: plugin.sync, settings, yaosEnabled: yaosEnabled() })),
			page('Updates', 'Updates to Oxidian and to your sync server.', UpdatesSettings, () => ({ updates: plugin.updates, settings, sync: plugin.sync, version: plugin.manifest.version, app })),
			page('Other plugins', 'What Oxidian adds to other plugins.', OtherPluginsPage, () => ({ settings }))
		]
	}
}
