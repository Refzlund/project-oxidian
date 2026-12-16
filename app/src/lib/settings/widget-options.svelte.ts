/*
	The widget settings screen's state: one placed widget's options, loaded from and saved to the phone.
	Opacity previews while the slider moves and is saved when it's let go, so the home screen isn't
	asked to redraw the widget dozens of times a second.

	→ KEY: the controls show `opacity` and `deadlines`, which run ahead of `options` (the saved values). A save
	  shows its change at once and sends only what changed. Its answer sets the opacity, and exactly the deadline
	  fields it sent, from what the phone answered: the clamped value on success, the saved one on failure. So a
	  failed change goes back on screen (a switch or choice follows `deadlines` when it changes back), and a
	  second deadline change still on its way isn't undone by the first's answer.
*/

import { call } from '#lib/native/index.ts'
import type { DeadlineOptions, NativeMethods, WidgetOptions } from '#lib/native/contract.ts'
import { notices } from '#lib/notices.svelte.ts'
import { DEADLINE_DEFAULTS } from './widget-options.ts'

/** What one save changes: the `setWidgetOptions` arguments other than the widget. */
export type WidgetOptionsChange = Omit<NativeMethods['setWidgetOptions']['args'], 'widgetId'>

/** One widget's options on the settings screen. */
export class WidgetSettings {
	/** The options as last saved; null until loaded. */
	options = $state<WidgetOptions | null>(null)
	/** The opacity shown, which runs ahead of `options` while the slider moves. */
	opacity = $state(85)
	/** The deadline options shown, which run ahead of `options` until the phone answers; the defaults until loaded. */
	deadlines = $state<DeadlineOptions>({ ...DEADLINE_DEFAULTS })
	/** Why the widget couldn't be loaded (removed from the home screen, say); null when it was. */
	error = $state<string | null>(null)

	/** @param widgetId - the app widget id from the `widget-settings` launch */
	constructor(readonly widgetId: number) {}

	/** @description Loads the widget's options. */
	async load(): Promise<void> {
		try {
			this.options = await call('widgetOptions', { widgetId: this.widgetId })
			this.opacity = this.options.opacity
			this.deadlines = { ...this.options.deadlines }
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
	 * @description Saves options and redraws the widget; on failure the screen goes back to what's saved.
	 * @param change - only what changed, such as `{ deadlines: { style: 'rings' } }`; the phone keeps the rest
	 */
	async save(change: WidgetOptionsChange): Promise<void> {
		Object.assign(this.deadlines, change.deadlines)
		try {
			this.options = await call('setWidgetOptions', { widgetId: this.widgetId, ...change })
		} catch (e) {
			// REPORT: the widget keeps what it had; the screen shows that again.
			console.error('[oxidian-companion] setWidgetOptions failed', e)
			notices.show(String(e).includes('no-widget') ? 'This widget is no longer on the home screen.' : 'The widget couldn’t be changed. Try again.', { tone: 'error' })
		}
		if (this.options) this.#showSaved(this.options, change)
	}

	/** @description Saves one deadline option, such as `setDeadline('style', 'rings')`. */
	setDeadline<K extends keyof DeadlineOptions>(key: K, value: DeadlineOptions[K]): Promise<void> {
		const deadlines: Partial<DeadlineOptions> = {}
		deadlines[key] = value
		return this.save({ deadlines })
	}

	/**
	 * @description Sets the shown opacity and the changed deadline fields to their saved values, leaving fields
	 * this change didn't send as shown (another change may be on its way).
	 */
	#showSaved(saved: WidgetOptions, change: WidgetOptionsChange): void {
		this.opacity = saved.opacity
		const keys = Object.keys(change.deadlines ?? {}) as (keyof DeadlineOptions)[]
		Object.assign(this.deadlines, Object.fromEntries(keys.map((key) => [key, saved.deadlines[key]])))
	}
}
