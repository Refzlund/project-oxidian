/*
	──────────────────────────────
	  Where a section with no place starts
	──────────────────────────────
	An embed's or hover preview's sections reach Reading view with no place in their note. What the page
	tells of it (a heading in the section, the embed's link) is turned into a place here, from the note's
	metadata. Pure: reading-view.ts reads the page and the metadata cache, and asks here.
*/

import type { CachedMetadata, HeadingCache } from 'obsidian'

/** What the page tells of a section with no place in its note. */
export interface SectionClues {
	/** The text of a heading the section holds, or null. */
	heading: string | null
	/**
	 * The `src` of the embed the section belongs to (`Note`, `Note#A#B`, `Note#^id`), when it is the rendering's
	 * first section and there is one; null otherwise.
	 */
	src: string | null
}

/**
 * Where in its note a section starts, by what the page tells: at the heading it holds, or where its embed's
 * link points (`![[Note#A#B]]`, `![[Note#^id]]`; a whole note's embed starts at the top). Null when nothing
 * tells, or when a heading's name is shared by several and nothing tells which: then the section is paired
 * with no anchor rather than a guess.
 */
export function sectionStart(cache: Pick<CachedMetadata, 'headings' | 'blocks'>, { heading, src }: SectionClues): number | null {
	const [, ...subpath] = (src ?? '').split('#').filter(Boolean)
	const linked = subpath.length && !subpath[0].startsWith('^') ? headingOffset(cache.headings, subpath) : null

	if (heading) {
		// The link's heading path tells which of several headings of that name this is.
		if (linked !== null && subpath[subpath.length - 1] === heading) return linked
		return headingOffset(cache.headings, [heading])
	}
	if (src === null) return null
	if (!subpath.length) return 0
	if (!subpath[0].startsWith('^')) return linked
	const id = subpath[0].slice(1)
	return (cache.blocks?.[id] ?? cache.blocks?.[id.toLowerCase()])?.position.start.offset ?? null
}

/**
 * Where the heading a subpath names starts (`['A', 'B']`: a heading B under a heading A, as `#A#B` links it),
 * when exactly one heading of the note fits; null when none or several do.
 */
export function headingOffset(headings: HeadingCache[] | undefined, path: string[]): number | null {
	const name = path[path.length - 1]
	const above = path.slice(0, -1)
	let found: number | null = null
	let count = 0
	// The headings each heading sits under, nearest last.
	const ancestors: HeadingCache[] = []
	for (const heading of headings ?? []) {
		while (ancestors.length && ancestors[ancestors.length - 1].level >= heading.level) ancestors.pop()
		if (heading.heading === name && isInOrder(above, ancestors)) {
			count++
			found = heading.position.start.offset
		}
		ancestors.push(heading)
	}
	return count === 1 ? found : null
}

/** Whether the `names` are, in order, among the `headings` (not necessarily next to each other). */
export function isInOrder(names: string[], headings: HeadingCache[]): boolean {
	let next = 0
	for (const heading of headings) if (next < names.length && heading.heading === names[next]) next++
	return next === names.length
}
