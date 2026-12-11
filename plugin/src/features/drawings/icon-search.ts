/*
	Finding an icon for an icon element (see `icon-picker.ts`): emojis by their names and keywords
	(emojilib's), and Obsidian's icons (Lucide, and any other plugins add) by their ids. Also the list of
	recently used ones. No Obsidian here, so it can be tested.

	→ An icon is saved as one string: the emoji itself, or an icon id (`lucide-star`). `isEmoji` tells them apart.
	→ GOTCHA: icon ids aren't all lower-case and dashed: other plugins register their own (BRAT's is
	  `BratIcon`), so ids are matched by their words lower-cased, and an emoji is known by what it is,
	  not by not looking like an id.
*/

/** One icon that can be picked. */
export interface IconEntry {
	/** What's saved: the emoji itself, or Obsidian's icon id. */
	value: string
	kind: 'emoji' | 'icon'
	/** Shown when hovered: the emoji's name, or the icon's id without its `lucide-` prefix. */
	name: string
	/** Words it's found by, lower case, the name's words first. */
	words: string[]
}

/** Which icons are listed: all of them, or only one kind. */
export type IconTab = 'all' | 'emoji' | 'icon'

/** Whether a saved icon is an emoji: it has a pictograph, a flag letter or a keycap (`1️⃣`) in it. */
export const isEmoji = (value: string) => /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(value)

/** The lower-case words of a name, an id or a keyword (split at spaces, `_`, `-` and `camelCase`). */
const wordsOf = (text: string) =>
	text
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.toLowerCase()
		.split(/[\s_-]+/)
		.filter(Boolean)

/** The emojis, in emojilib's order (Unicode's: faces first), from its `{ emoji: keywords }` list. */
export function emojiEntries(keywords: Record<string, string[]>): IconEntry[] {
	return Object.entries(keywords).map(([emoji, words]) => {
		const name = wordsOf(words[0] ?? '').join(' ')
		return { value: emoji, kind: 'emoji', name, words: [...name.split(' '), ...words.slice(1).flatMap(wordsOf)] }
	})
}

/** Obsidian's icons, from their ids (`getIconIds()`). */
export function iconEntries(ids: readonly string[]): IconEntry[] {
	return ids.map((id) => {
		const name = wordsOf(id.replace(/^lucide-/, '')).join(' ')
		return { value: id, kind: 'icon', name, words: name.split(' ') }
	})
}

/**
 * The entries matching `query`, best first: every word of the query must start one of the entry's words
 * (so "arr up" finds "arrow up"). A whole-name match beats a name that starts with the query, which beats
 * a keyword match; ties keep the list's order. An empty query matches nothing (the picker shows recents).
 */
export function searchIcons(entries: readonly IconEntry[], query: string, tab: IconTab = 'all', limit = 300): IconEntry[] {
	const terms = query.toLowerCase().trim().split(/[\s_-]+/).filter(Boolean)
	if (!terms.length) return []
	const scored: { entry: IconEntry; score: number; at: number }[] = []
	entries.forEach((entry, at) => {
		if (tab !== 'all' && entry.kind !== tab) return
		if (!terms.every((t) => entry.words.some((w) => w.startsWith(t)))) return
		const phrase = terms.join(' ')
		const score = entry.name === phrase ? 0 : entry.name.startsWith(phrase) ? 1 : terms.every((t) => entry.name.split(' ').some((w) => w.startsWith(t))) ? 2 : 3
		scored.push({ entry, score, at })
	})
	scored.sort((a, b) => a.score - b.score || a.at - b.at)
	return scored.slice(0, limit).map((s) => s.entry)
}

/** Style settings an icon element takes: an icon its line colour and width (and opacity), an emoji only opacity. */
export function iconStyle(icon: string, change: Record<string, unknown>): Record<string, unknown> {
	const kept = isEmoji(icon) ? ['opacity'] : ['stroke', 'strokeWidth', 'opacity']
	return Object.fromEntries(Object.entries(change).filter(([key]) => kept.includes(key)))
}

/** How many recently used icons are kept. */
export const recentLimit = 24

/** The recently used icons after `value` is used: it first, without repeats, at most `limit`. */
export function withRecent(recent: readonly string[], value: string, limit = recentLimit): string[] {
	return [value, ...recent.filter((v) => v !== value)].slice(0, limit)
}

/** A stored recent list as it's safe to use (it's read back from local storage, so anything could be there). */
export function recentFrom(stored: unknown): string[] {
	if (!Array.isArray(stored)) return []
	return stored.filter((v): v is string => typeof v === 'string' && v.length > 0).slice(0, recentLimit)
}
