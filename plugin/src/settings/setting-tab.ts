import { PluginSettingTab, type App } from 'obsidian'
import { mount, unmount } from 'svelte'
import type OxidianPlugin from '../main'
import Settings from './Settings.svelte'

export class OxidianSettingTab extends PluginSettingTab {
	#component: ReturnType<typeof mount> | undefined

	constructor(
		app: App,
		private readonly plugin: OxidianPlugin
	) {
		super(app, plugin)
	}

	display() {
		this.hide()
		this.containerEl.empty()
		this.#component = mount(Settings, { target: this.containerEl, props: { app: this.app, settings: this.plugin.settings, sync: this.plugin.sync, updates: this.plugin.updates, version: this.plugin.manifest.version } })
	}

	hide() {
		const wasOpen = this.#component !== undefined
		if (this.#component) void unmount(this.#component)
		this.#component = undefined
		super.hide()
		if (wasOpen) this.plugin.settings.closed()
	}
}
