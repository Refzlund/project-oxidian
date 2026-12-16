/*
	──────────────────────────────
	   The colour tabs' memory
	──────────────────────────────
	The plugin's `ColorHost` (`color-tabs.ts`): where the colour pickers' tab and the person's own colours
	are kept, and how the system's colour picker is opened.

	→ KEY: the tab last shown is kept in Obsidian's local storage (this vault, this device), as where each
	  spreadsheet was scrolled to is (`sheets/view-store.ts`), and NOT in the settings: data.json is synced,
	  so every switch of tab would be written out and sent to every device, each reloading its settings for
	  it, and a phone and a computer may well want different tabs. My Palette IS in the settings
	  (`colors.palette`): it is the person's, and should be on all their devices.
*/

import { Notice } from 'obsidian'
import type OxidianPlugin from '../main'
import { colorTabOf, type ColorHost } from './color-tabs'

/** The local storage key of the tab last shown. */
export const colorTabKey = 'oxidian-color-tab'

/**
 * @description The colour tabs' host for the plugin: the tab in local storage, the palette in the settings
 *   (saved, and so synced, when it changes), the system's colour picker in the window being used.
 */
export function pluginColorHost(plugin: OxidianPlugin): ColorHost {
	const { app } = plugin
	return {
		tab: () => colorTabOf(app.loadLocalStorage(colorTabKey)),
		setTab: (tab) => app.saveLocalStorage(colorTabKey, tab),
		palette: () => plugin.settings.data.colors.palette,
		setPalette: (palette) => {
			plugin.settings.data.colors.palette = palette
			plugin.settings.changed()
		},
		askColor: (start, chosen) => askSystemColor(activeDocument, start, chosen, (input) => plugin.register(() => input.remove())),
		notify: (message) => new Notice(`Oxidian: ${message}`)
	}
}

/** Each window's hidden colour input, made the first time a colour is asked for there. */
const inputs = new WeakMap<Document, HTMLInputElement>()

/**
 * @description Opens the system's colour picker, through a hidden `<input type="color">` (one per window,
 *   kept: Chromium closes the picker of an input taken out of the page, so it can't go when the menu does).
 * @param doc - the window's document (the picker opens there)
 * @param start - the colour it starts at, `#rrggbb`
 * @param chosen - gets the colour picked, `#rrggbb` (a colour input's value is always that, in lower case);
 *   never called when the picker is cancelled
 * @param made - told of an input when it is made, to take it away when the plugin unloads
 */
export function askSystemColor(doc: Document, start: string, chosen: (color: string) => void, made: (input: HTMLInputElement) => void = () => {}) {
	let input = inputs.get(doc)
	if (!input?.isConnected) {
		input = doc.createElement('input')
		input.type = 'color'
		input.className = 'oxidian-color-input'
		input.tabIndex = -1
		input.setAttribute('aria-hidden', 'true')
		doc.body.append(input)
		inputs.set(doc, input)
		made(input)
	}
	const asked = input
	asked.value = start
	// (A property, not a listener: a picker opened earlier and cancelled mustn't apply its colour as well.)
	asked.onchange = () => chosen(asked.value)
	asked.click()
}
