/*
	──────────────────────────────
	  Calendars a view brings in
	──────────────────────────────
	A calendar view's "Bring in calendars" list (`bringIn` in the `.base` file): other bases' calendar
	views whose entries it shows beside its own, one list item per calendar, written
	`path/to/Base.base#View`. This file reads the list and says which `.base` file an item names; the
	plugin runs the other view through Bases (its include.ts), the companion app through the server.

	→ One level only: a view that is brought in doesn't bring in its own list, so two calendars that
	  bring in each other can't loop.
*/

/** A calendar view in another base, brought into this one. */
export interface Include {
	/** The `.base` file, as the list item holds it: a path or a link (`People/Family.base`, `[[Family]]`). */
	base: string
	/** Its view's name; empty for the base's first view. */
	view: string
}

/**
 * @description One "Bring in calendars" item as text: `path/to/Base.base#View`, or the path alone for
 * the base's first view.
 */
export const includeText = (include: Include): string => (include.view ? `${include.base}#${include.view}` : include.base)

/** One list item read back: everything after the LAST `#` is the view (a path may hold `#` in a folder name). */
export function readIncludeText(text: string): Include | null {
	const trimmed = text.trim().replace(/^!?\[\[|\]\]$/g, '')
	if (!trimmed) return null
	const hash = trimmed.lastIndexOf('#')
	if (hash < 0) return { base: trimmed, view: '' }
	const base = trimmed.slice(0, hash).trim()
	return base ? { base, view: trimmed.slice(hash + 1).trim() } : null
}

/**
 * @description The calendars a view brings in: its list, then the first version's single choice if it
 * still has one, each once.
 * @param list - the saved `bringIn` list
 * @param legacyBase - the first version's `includeBase`
 * @param legacyView - the first version's `includeView`
 */
export function readIncludes(list: unknown, legacyBase: unknown, legacyView: unknown): Include[] {
	const items = (Array.isArray(list) ? list : typeof list === 'string' ? [list] : []).map((item) => (typeof item === 'string' ? readIncludeText(item) : null))
	const legacy = typeof legacyBase === 'string' && legacyBase.trim() ? { base: legacyBase.trim(), view: typeof legacyView === 'string' ? legacyView.trim() : '' } : null
	const out: Include[] = []
	for (const include of [...items, legacy]) if (include && !out.some((o) => includeText(o) === includeText(include))) out.push(include)
	return out
}

/**
 * @description Where to look for the `.base` file an `Include.base` names: the paths to try, in order,
 * and the text to resolve as a link when neither is a base (`[[Birthdays]]` → `Birthdays`).
 * @param base - `Include.base`: a path, a path without `.base`, or a link
 * @example baseCandidates('[[People/Family|Family]]') // { link: 'People/Family', paths: ['People/Family', 'People/Family.base'] }
 */
export function baseCandidates(base: string): { link: string; paths: string[] } {
	const link = base.replace(/^!?\[\[/, '').replace(/\]\]$/, '').split('|')[0].trim()
	return { link, paths: [link, `${link}.base`] }
}

/**
 * @description The `.base` file an `Include.base` names, among the bases a caller knows (the phone's
 * `bases` subscription): by path, then by path with `.base` added, then as a link, by name or by the end
 * of its path, capitals ignored. Several bases matching a link: the one in `from`'s folder, else the
 * shortest path, else the first by path, so the answer never depends on the list's order.
 * → NOTE: an approximation of Obsidian's link resolution (`getFirstLinkpathDest`), which the plugin uses
 *   instead; the two agree for a unique name and for a full path.
 * @param base - `Include.base`
 * @param basePaths - every `.base` file's path the caller knows
 * @param from - the path of the base doing the bringing in, for a link's nearest match; null when unknown
 * @returns the path, or null when no base matches
 */
export function resolveBase(base: string, basePaths: readonly string[], from: string | null = null): string | null {
	const { link, paths } = baseCandidates(base)
	if (!link) return null
	for (const path of paths) if (basePaths.includes(path)) return path
	const wanted = (link.toLowerCase().endsWith('.base') ? link : `${link}.base`).toLowerCase()
	const matches = basePaths.filter((path) => {
		const lower = path.toLowerCase()
		return lower === wanted || lower.endsWith(`/${wanted}`)
	})
	if (!matches.length) return null
	const folder = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
	const home = from === null ? null : folder(from)
	return [...matches].sort((a, b) => Number(folder(b) === home) - Number(folder(a) === home) || a.length - b.length || a.localeCompare(b))[0]
}
