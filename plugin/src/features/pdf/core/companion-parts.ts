import { companionPathFor, emptyCompanion } from './companion'
import type { Annotation, Companion } from './types'

/*
	──────────────────────────────
	   A big companion note, in parts
	──────────────────────────────
	A PDF inked on every page outgrows one note: 300 pages × 50 strokes is a 7.8 MB note, and every save (1.5 s
	after the last stroke) wrote all of it, ~120 ms on a computer (`companion-size.test.ts`). Past one sync
	segment's hard cap (1 MB, Docs/Sync (design).md) the note is split by page range, as the design says
	(→ Where annotations live → Size): `Paper.pdf.annotations.md` keeps pages 1–50, the header, *Couldn't
	place* and the lines it couldn't read; `Paper.pdf.annotations 51-100.md` and on keep the rest, 50 pages
	each. A save writes only the parts that changed.

	→ KEY: what is held in memory is still ONE companion (`joinCompanion`); parts exist only on disk
	  (`layoutCompanion`). Which part an annotation goes in follows from its page alone, so every device lays
	  a companion out the same way, and a page tool that moves an annotation moves it to its new part.
	→ KEY: a note splits past `splitAbove` and joins again below `joinBelow`, so a note near the line doesn't
	  split and join at every save.
	→ NOTE: a part's annotations carry their own `map`, so they are brought forward through the main note's
	  remaps like any other; parts hold no remaps of their own.
*/

/** Where an annotation's line is kept: the main note (`''`), or a part named by its pages (`'51-100'`). */
export type PartKey = string

/** The main note's key. */
export const mainPart: PartKey = ''

/** Pages per note once split: the main note holds pages 1–50, each part the next 50. */
export const pagesPerPart = 50

/** A note splits once its text passes this: one sync segment's hard cap. */
export const splitAbove = 1024 * 1024

/** A split note joins again once all its notes together are below this. */
export const joinBelow = 512 * 1024

/** The note a page's annotations are kept in once split. */
export function partOfPage(page: number): PartKey {
	if (!Number.isInteger(page) || page <= pagesPerPart) return mainPart
	const first = Math.floor((page - 1) / pagesPerPart) * pagesPerPart + 1
	return `${first}-${first + pagesPerPart - 1}`
}

/** A part's first page (the main note's is 1), for ordering parts. */
export const firstPageOf = (key: PartKey) => (key === mainPart ? 1 : Number.parseInt(key, 10))

/** A part's path: `Papers/Paper.pdf.annotations 51-100.md`; the main note's for `mainPart`. */
export const partPath = (pdfPath: string, key: PartKey) => (key === mainPart ? companionPathFor(pdfPath) : `${pdfPath}.annotations ${key}.md`)

/** Which of a PDF's notes a path is: its key, or null when it is none of them. */
export function partOfPath(pdfPath: string, path: string): PartKey | null {
	if (path === companionPathFor(pdfPath)) return mainPart
	const prefix = `${pdfPath}.annotations `
	if (!path.startsWith(prefix) || !path.endsWith('.md')) return null
	const range = path.slice(prefix.length, -'.md'.length)
	return /^\d+-\d+$/.test(range) ? range : null
}

/** Whether a companion holds nothing worth a note: no annotations, placed or not, and no lines kept for later. */
export const isEmptyCompanion = (companion: Companion) => !companion.annotations.length && !companion.unplaced?.length && !companion.broken.length

/**
 * The notes a companion is written to: one, or (split) the main note and each part that has annotations.
 *
 * @returns by key, the main note first, then the parts by page; a part holds a header naming its range
 */
export function layoutCompanion(companion: Companion, split: boolean): Map<PartKey, Companion> {
	if (!split) return new Map([[mainPart, companion]])
	const byPart = new Map<PartKey, Annotation[]>([[mainPart, []]])
	for (const annotation of companion.annotations) {
		const key = partOfPage(annotation.page)
		if (!byPart.has(key)) byPart.set(key, [])
		byPart.get(key)!.push(annotation)
	}
	const keys = [...byPart.keys()].sort((a, b) => firstPageOf(a) - firstPageOf(b))
	const notes = new Map<PartKey, Companion>()
	for (const key of keys) {
		const annotations = byPart.get(key)!
		if (key === mainPart) notes.set(key, { ...companion, annotations })
		else notes.set(key, { ...emptyCompanion(), header: { version: 1, pageMap: companion.header.pageMap, remaps: [], part: key }, annotations })
	}
	return notes
}

/**
 * The one companion a PDF's notes hold together: the main note's header, then every note's annotations in page
 * order of the notes, *Couldn't place* and unread lines from all of them. An id found twice (a part not yet
 * emptied after its annotations moved) is taken once, from the note read first.
 *
 * @param notes - by key; the main note's may be missing (its header is then a fresh one)
 */
export function joinCompanion(notes: ReadonlyMap<PartKey, Companion>): Companion {
	if (notes.size === 1 && notes.has(mainPart)) return notes.get(mainPart)!
	const keys = [...notes.keys()].sort((a, b) => firstPageOf(a) - firstPageOf(b))
	const seen = new Set<string>()
	const once = (annotation: Annotation) => !seen.has(annotation.id) && !!seen.add(annotation.id)
	const joined: Companion = { ...emptyCompanion(), header: notes.get(mainPart)?.header ?? emptyCompanion().header }
	for (const key of keys) {
		const note = notes.get(key)!
		joined.annotations.push(...note.annotations.filter(once))
		joined.unplaced!.push(...(note.unplaced ?? []).filter(once))
		joined.broken.push(...note.broken)
	}
	return joined
}

/**
 * Whether a companion is kept in parts.
 *
 * @param bytes - the size of its notes as last written (all of them together)
 * @param split - whether it is in parts now
 */
export const keepsSplit = (bytes: number, split: boolean): boolean => (split ? bytes >= joinBelow : bytes > splitAbove)

/**
 * Whether a note's companion is the one already written: the same annotation objects in the same order, the
 * same lines kept, the same header. Annotations are replaced, never changed in place (`CompanionStore`), so an
 * unchanged part keeps its objects and isn't serialised again.
 */
export function sameNote(a: Companion, b: Companion): boolean {
	const sameList = <T>(x: readonly T[] = [], y: readonly T[] = []) => x.length === y.length && x.every((item, i) => item === y[i])
	return a === b || (sameList(a.annotations, b.annotations) && sameList(a.unplaced, b.unplaced) && sameList(a.broken, b.broken) && (a.header === b.header || JSON.stringify(a.header) === JSON.stringify(b.header)))
}
