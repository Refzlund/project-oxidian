/*
	The widget settings screen's state: one placed widget's options, loaded from and saved to the phone.
	Opacity previews while the slider moves and is saved when it's let go, so the home screen isn't
	asked to redraw the widget dozens of times a second.
*/

import { call } from '#lib/native/index.ts'
import type { WidgetOptions } from '#lib/native/contract.ts'
import { notices } from '#lib/notices.svelte.ts'

/** One widget's options on the settings screen. */
export class WidgetSettings {
	/** The options as last saved; null until loaded. */
	options = $state<WidgetOptions | null>(null)
	/** The opacity shown, which runs ahead of `options` while the slider moves. */
	opacity = $state(85)
	/** Why the widget couldn't be loaded (removed from the home screen, say); null when it was. */
	error = $state<string | null>(null)

	/** @param widgetId - the app widget id from the `widget-settings` launch */
	constructor(readonly widgetId: number) {}

	/** @description Loads the widget's options. */
	async load(): Promise<void> {
		try {
			this.options = await call('widgetOptions', { widgetId: this.widgetId })
			this.opacity = this.options.opacity
			this.error = null
		} catch (e) {
			// REPORT: shown on the screen; nothing to change without the widget.
			console.error('[oxidian-companion] widgetOptions failed', e)
			this.error = String(e).includes('no-widget') ? 'This widget is no longer on the home screen.' : 'The widget’s settings couldn’t be read. Try again.'
		}
	}

	/**
	 * @description A Note widget shows today's daily note (`folder`, `format`), or nothing (`format` null); the
	 * screen then shows what's saved.
	 */
	async setNoteSource(folder: string, format: string | null): Promise<void> {
		try {
			await call('setNoteWidgetSource', { widgetId: this.widgetId, folder, format })
			this.options = await call('widgetOptions', { widgetId: this.widgetId })
		} catch (e) {
			// REPORT: the widget keeps what it showed.
			console.error('[oxidian-companion] setNoteWidgetSource failed', e)
			notices.show('The widget’s note couldn’t be changed. Try again.', { tone: 'error' })
		}
	}

	/**
	 * @description Draws the widget again as saved, for when the screen closes or the app goes to the background:
	 * the home screen then shows the new settings without waiting for the next update.
	 */
	async refresh(): Promise<void> {
		if (!this.options) return
		try {
			await call('refreshWidget', { widgetId: this.widgetId })
		} catch (e) {
			// REPORT: the settings are saved; the widget shows them at its next update.
			console.error('[oxidian-companion] refreshWidget failed', e)
		}
	}

	/** @description Saves options and redraws the widget; on failure the screen goes back to what's saved. */
	async save(change: { opacity?: number; days?: number }): Promise<void> {
		try {
			this.options = await call('setWidgetOptions', { widgetId: this.widgetId, ...change })
			this.opacity = this.options.opacity
		} catch (e) {
			// REPORT: the widget keeps what it had; the screen shows that again.
			console.error('[oxidian-companion] setWidgetOptions failed', e)
			notices.show(String(e).includes('no-widget') ? 'This widget is no longer on the home screen.' : 'The widget couldn’t be changed. Try again.', { tone: 'error' })
			if (this.options) this.opacity = this.options.opacity
		}
	}
}
