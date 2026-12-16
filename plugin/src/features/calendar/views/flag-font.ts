/*
	──────────────────────────────
	    Flags on Windows
	──────────────────────────────
	Windows has no country-flag emojis, so Obsidian there draws 🇩🇰 as the letters "DK". The calendar's
	Style rules put flags before titles (a birthday's nationality), so on Windows the calendar loads a
	small font of Twemoji's flags (assets/, CC-BY 4.0; see its LICENSE file) for the flag characters only.

	→ `unicode-range` limits the font to the flag characters, so every other character keeps Obsidian's
	  own font. Calendar text asks for it first (the font-family set on the calendar and the Style panel).
	→ Bundled into main.js (`?inline`), never fetched: the vault may be offline, and nothing is sent anywhere.
*/

import { Platform, type Plugin } from 'obsidian'
import fontUrl from './assets/TwemojiCountryFlags.woff2?inline'

/** The font's name in CSS. */
export const FLAG_FONT = 'Oxidian Flags'

const css = `@font-face { font-family: "${FLAG_FONT}"; src: url("${fontUrl}") format("woff2"); unicode-range: U+1F1E6-1F1FF, U+1F3F4, U+E0062-E007F; font-display: swap; }`

/**
 * @description Loads the flag font into every Obsidian window, on Windows only, until the plugin unloads.
 */
export function loadFlagFont(plugin: Plugin): void {
	if (!Platform.isWin) return
	const add = (doc: Document) => {
		const style = doc.head.createEl('style', { text: css, attr: { 'data-oxidian': 'flag-font' } })
		plugin.register(() => style.remove())
	}
	add(document)
	plugin.registerEvent(plugin.app.workspace.on('window-open', (win) => add(win.doc)))
}
