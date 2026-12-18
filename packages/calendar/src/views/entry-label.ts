/*
	──────────────────────────────
	   An entry's title, labelled
	──────────────────────────────
	How the companion app (its screens and its widgets) writes an entry's title with its Style rules: the
	emoji icons, then the prefix, then the title. Obsidian draws Lucide icon ids too; the phone can't, so it
	leaves them out. The Kotlin port (Views.kt `entryLabel`) is tested on examples.json's `labels`.

	→ KEY: an icon counts as an emoji by a FIXED code-point table (examples/emoji-ranges.json), never by
	  `\p{Extended_Pictographic}`: that property follows the runtime's Unicode version, and the phone's
	  Kotlin and the webview must agree on every icon.
*/

import table from '../../examples/emoji-ranges.json'
import type { EntryStyle } from './style-rules'

/** The emoji code-point ranges, inclusive, as numbers: `[from, to]`. */
const EMOJI_RANGES: readonly (readonly [number, number])[] = table.ranges.map(([from, to]) => [parseInt(from.slice(2), 16), parseInt(to.slice(2), 16)] as const)

/**
 * @description Whether a Style icon is an emoji (a flag, a pictograph, a keycap) rather than an Obsidian icon
 * id: it holds at least one code point of the table.
 * @example isEmojiIcon('🇩🇰') // true
 * @example isEmojiIcon('cake') // false
 */
export function isEmojiIcon(icon: string): boolean {
	for (const char of icon) {
		const cp = char.codePointAt(0)!
		if (EMOJI_RANGES.some(([from, to]) => cp >= from && cp <= to)) return true
	}
	return false
}

/**
 * @description An entry's title as the phone shows it: its style's emoji icons, each followed by a space (the
 * plugin draws a gap after each), then its prefix, then the title. Obsidian icon ids are left out.
 * @param style - what the view's Style rules do to the entry; null for nothing
 * @param title - the entry's title
 * @example entryLabel({ icons: ['🇩🇰', 'cake', '🇩🇪'], prefix: '', color: null }, 'Greta') // '🇩🇰 🇩🇪 Greta'
 */
export function entryLabel(style: EntryStyle | null | undefined, title: string): string {
	if (!style) return title
	return style.icons.filter(isEmojiIcon).map((icon) => `${icon} `).join('') + style.prefix + title
}
