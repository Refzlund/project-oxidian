import { debounce, type Plugin } from 'obsidian'
import { withDefaults, type OxidianSettings } from './settings'

/**
 * Reactive plugin settings. The Svelte settings UI mutates `data` directly;
 * `changed()` persists it and notifies features.
 */
export class SettingsStore {
	data: OxidianSettings = $state(withDefaults(undefined))

	#plugin: Plugin
	#listeners = new Set<() => void>()
	#save = debounce(() => void this.#plugin.saveData($state.snapshot(this.data)), 400, true)

	constructor(plugin: Plugin) {
		this.#plugin = plugin
	}

	load = async () => {
		this.data = withDefaults(await this.#plugin.loadData())
	}

	changed = () => {
		this.#save()
		this.notify()
	}

	/** Tells features the settings changed, without saving (e.g. they were just loaded from disk). */
	notify = () => {
		for (const listener of this.#listeners) listener()
	}

	onChange = (listener: () => void) => {
		this.#listeners.add(listener)
		return () => this.#listeners.delete(listener)
	}

	#closeListeners = new Set<() => void>()

	/** The settings tab was closed: text settings are final now (`onChange` also fires for half-typed text). */
	closed = () => {
		for (const listener of this.#closeListeners) listener()
	}

	onClose = (listener: () => void) => {
		this.#closeListeners.add(listener)
		return () => this.#closeListeners.delete(listener)
	}

	/** Property names the plugin has given a type once (saved without notifying features). */
	typesSetOnce = {
		has: (key: string) => this.data.typesSetOnce.includes(key),
		add: (key: string) => {
			if (this.data.typesSetOnce.includes(key)) return
			this.data.typesSetOnce.push(key)
			this.#save()
		}
	}

	/** Writes any pending change immediately (on unload). */
	flush = () => {
		this.#save.run()
	}
}
