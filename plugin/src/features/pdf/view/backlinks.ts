import { parseTarget } from '../core/link'

/*
	Which notes quote which passages of a PDF (design → Quotes are visible from the PDF): found from Obsidian's
	metadata cache (the notes that link the PDF, `resolvedLinks`, then each one's links read for their `id=`),
	never stored, so never stale. Pure: the view gathers the links.
*/

/** A link found in a note. */
export interface NoteLink {
	/** The note the link is in. */
	source: string
	/** The path as the link names it (`Physics.pdf`). */
	linkpath: string
	/** Its subpath with `#` (`#page=3&id=q7`), or `''`. */
	subpath: string
}

/**
 * The notes quoting each annotation of one PDF, by the annotation's id: every note with a link to the PDF
 * whose subpath carries `id=`.
 * @param isThisPdf - whether a link path, read from a note, names this PDF (Obsidian resolves it per note)
 * @returns each id's notes, each note once, in the order first found
 */
export function quotedIn(links: readonly NoteLink[], isThisPdf: (linkpath: string, source: string) => boolean): Map<string, string[]> {
	const notes = new Map<string, string[]>()
	for (const link of links) {
		const id = link.subpath ? parseTarget(link.subpath).id : undefined
		if (!id || !isThisPdf(link.linkpath, link.source)) continue
		const list = notes.get(id) ?? []
		if (!list.includes(link.source)) list.push(link.source)
		notes.set(id, list)
	}
	return notes
}

/** How many notes quote each annotation (`quotedIn`'s lists counted). */
export const quotedCounts = (quoted: ReadonlyMap<string, readonly string[]>): Map<string, number> => new Map([...quoted].map(([id, notes]) => [id, notes.length]))

/**
 * A link as Obsidian's metadata cache keeps it (`link`: path and subpath, no alias) split into path and subpath.
 */
export function splitCachedLink(link: string): { linkpath: string; subpath: string } {
	const hash = link.indexOf('#')
	return hash < 0 ? { linkpath: link, subpath: '' } : { linkpath: link.slice(0, hash), subpath: link.slice(hash) }
}
