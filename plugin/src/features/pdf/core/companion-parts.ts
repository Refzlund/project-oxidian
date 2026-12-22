import { annotationLine, companionPathFor, emptyCompanion } from './companion'
import { canonical, inNoteOrder, sameJson } from './merge'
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
	→ KEY: no write ever leaves an annotation, or a line it couldn't read, nowhere (`noteWrites`): a note takes
	  in what arrives before any note lets go of what leaves, so a write cut short (a crash, a phone killing the
	  app, a note that can't be made) leaves it in two notes at worst, never in none. The two copies are told
	  apart on reading (`joinCompanion`): the newest numbering, then the note written last; lines once.
	→ GOTCHA: a part's header holds no remaps, only the main note's does. A part another device renumbered is
	  read in the main note's numbering, so a renumbering made on two devices at once is only seen as one in
	  the main note: parts are merged annotation by annotation (design → Two page tools at once).
	→ GOTCHA: a change made in one note is that note's own change (`withNoteChange`), never the notes joined
	  again: joined, an annotation also in another note (moved there and not yet emptied here) shadowed an
	  edit or a deletion made in this one.
	→ GOTCHA: notes arrive by file sync in any order. A main note trimmed by a split that arrives after its parts
	  drops every annotation past page 50: taken as deletions, they were gone on that device (701 → 251). A note
	  that let go of a part's whole range moved what it held there (`withNoteChange`, `others`).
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
 * → KEY: a comment's pin stays in the main note whatever its page: its thread is in the main note's comments
 *   section, which tells what is anchored from that note's text alone (`features/comments/anchored.ts`).
 *
 * @returns by key, the main note first, then the parts by page; a part holds a header naming its range
 */
export function layoutCompanion(companion: Companion, split: boolean): Map<PartKey, Companion> {
	if (!split) return new Map([[mainPart, companion]])
	const byPart = new Map<PartKey, Annotation[]>([[mainPart, []]])
	for (const annotation of companion.annotations) {
		const key = annotation.type === 'comment' ? mainPart : partOfPage(annotation.page)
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

/** A companion's annotations, placed and not, as one list. */
const allOf = (companion: Companion): Annotation[] => [...companion.annotations, ...(companion.unplaced ?? [])]

/** A companion's annotations, placed and not, by id. */
const idsTo = (companion: Companion): Map<string, Annotation> => new Map(allOf(companion).map((annotation) => [annotation.id, annotation]))

/**
 * The one companion a PDF's notes hold together: the main note's header, then every note's annotations in page
 * order of the notes, *Couldn't place* and unread lines from all of them (each line once).
 *
 * An id found in two notes (a move that a crash cut short, or a part not yet emptied) is taken once: from the
 * copy in the newest numbering (`map`: a page tool moved it), then from the note written last (an edit made
 * there after the other was written), then from the note first in page order.
 *
 * @param notes - by key; the main note's may be missing (its header is then a fresh one)
 * @param written - when each note was last written (its modification time); without, by numbering and order
 */
export function joinCompanion(notes: ReadonlyMap<PartKey, Companion>, written: ReadonlyMap<PartKey, number> = new Map()): Companion {
	if (notes.size === 1 && notes.has(mainPart)) return notes.get(mainPart)!
	const keys = [...notes.keys()].sort((a, b) => firstPageOf(a) - firstPageOf(b))
	const from = new Map<string, { key: PartKey; map: number; at: number }>()
	for (const key of keys) {
		const at = written.get(key) ?? 0
		for (const annotation of allOf(notes.get(key)!)) {
			const best = from.get(annotation.id)
			if (!best || annotation.map > best.map || (annotation.map === best.map && at > best.at)) from.set(annotation.id, { key, map: annotation.map, at })
		}
	}
	const seen = new Set<string>()
	const taken = (key: PartKey) => (annotation: Annotation) => from.get(annotation.id)?.key === key && !seen.has(annotation.id) && !!seen.add(annotation.id)
	const lines = new Set<string>()
	const joined: Companion = { ...emptyCompanion(), header: notes.get(mainPart)?.header ?? emptyCompanion().header }
	for (const key of keys) {
		const note = notes.get(key)!
		joined.annotations.push(...note.annotations.filter(taken(key)))
		joined.unplaced!.push(...(note.unplaced ?? []).filter(taken(key)))
		// (A save moves a part's unread lines into the main note: cut short, both hold them.)
		for (const line of note.broken) {
			if (lines.has(line)) continue
			lines.add(line)
			joined.broken.push(line)
		}
	}
	return joined
}

/** The note a split companion keeps an annotation in (`layoutCompanion`): comments and *Couldn't place* stay in the main note. */
const homeOf = (annotation: Annotation): PartKey => (annotation.type === 'comment' || annotation.unplaced ? mainPart : partOfPage(annotation.page))

/**
 * The companion after ONE of its notes changed on disk: that note's own change since `before` (what it added,
 * changed and dropped) made to the whole, wherever those annotations are held now.
 *
 * - Added or changed in the note: the note's version, in place of any copy the whole holds.
 * - Dropped from the note: removed only when the whole holds it as the note had it. One that differs moved on
 *   to another note (and changed there): it stays.
 * - Dropped from the note, which now holds nothing of the part it belongs in (a split trimmed the note), while
 *   that part holds it: moved there, not deleted. The part's version stays, the same or not, since the note
 *   says nothing about that part's pages any more. A note that still holds some of that part's pages (the
 *   main note after a join) dropped it: deleted, whatever a part not yet emptied still holds.
 * - The main note's header is the whole's; a part's header changes nothing.
 * - The note's annotations are in the note's order from then on, new ones after the one they follow there.
 *   → GOTCHA: kept in the order this device had, two devices that drew at the same moment each had their own order
 *     for good, and every save moved the other's lines (`merge.ts`'s notes on order: what that brought back).
 *
 * @param whole - what the notes held together before (as last read or written)
 * @param key - the note that changed
 * @param before - what it held before (an empty companion for a note new to the reader)
 * @param after - what it holds now
 * @param others - the other notes as held now, by key, never `key` itself (without them, a drop is never taken for a
 *   move)
 */
export function withNoteChange(whole: Companion, key: PartKey, before: Companion, after: Companion, others: ReadonlyMap<PartKey, Companion> = new Map()): Companion {
	const had = idsTo(before)
	const has = idsTo(after)
	const stillHolds = new Set(allOf(after).map(homeOf))
	const inOther = new Map([...others].map(([other, note]) => [other, idsTo(note)]))
	// The copy a part it belongs in holds, if this note let go of that part's pages altogether.
	const movedTo = (annotation: Annotation): Annotation | undefined => {
		const home = homeOf(annotation)
		if (stillHolds.has(home)) return undefined
		return inOther.get(home)?.get(annotation.id)
	}
	const kept = new Map<string, Annotation>()
	for (const annotation of allOf(whole)) {
		const old = had.get(annotation.id)
		const now = has.get(annotation.id)
		if (old && !now) {
			const moved = movedTo(old)
			if (moved) {
				kept.set(annotation.id, moved)
				continue
			}
		}
		if (old && !now && sameJson(annotation, old)) continue
		// (Unchanged in the note and held as the note has it: the note's own object, so it reads as unchanged there.)
		const same = old && now && sameJson(now, old)
		kept.set(annotation.id, now && (!same || sameJson(annotation, old)) ? now : annotation)
	}
	const order = inNoteOrder([...has.keys()], [...kept.keys()])
	const result = order.map((id) => kept.get(id) ?? has.get(id)!)
	const broken = [...whole.broken]
	for (const line of before.broken) {
		const at = broken.indexOf(line)
		if (at >= 0) broken.splice(at, 1)
	}
	for (const line of after.broken) if (!broken.includes(line)) broken.push(line)
	return {
		header: key === mainPart ? after.header : whole.header,
		annotations: result.filter((a) => !a.unplaced),
		unplaced: result.filter((a) => a.unplaced),
		broken
	}
}

/**
 * The layout a save writes while a join elsewhere has reached this device one note at a time (the main note joined,
 * its parts not yet removed): nothing is moved, trimmed or emptied, and no part is written.
 * - The main note holds what it holds, as the companion has it now (changed, or dropped if gone), and every
 *   annotation no part holds as the companion has it: one new here, or changed here though only a part held it.
 * - Every part stays exactly as it is. A part the join is removing that this device never writes has nothing for
 *   sync to keep, so the removal wins; an edit written into it would have gone with it, or, kept by sync, brought
 *   back everything the join deleted from it. What the part holds that the companion no longer has stays there too
 *   (it goes with the part).
 * → NOTE: laid out by size instead, a device whose parts a join had made stale split again and cut everyone's main
 *   note, or wrote the stale parts back and so undid the join's deletions.
 * @param companion - what's shown
 * @param held - what each note holds now, by key
 */
export function layoutInPlace(companion: Companion, held: ReadonlyMap<PartKey, Companion>): Map<PartKey, Companion> {
	const current = new Map(allOf(companion).map((annotation) => [annotation.id, annotation]))
	const main = held.get(mainPart) ?? { ...emptyCompanion(), header: companion.header }
	const inMain = new Set(allOf(main).map((annotation) => annotation.id))
	// (Held by a part exactly as shown: it stays there alone.)
	const inParts = new Set(
		[...held]
			.filter(([key]) => key !== mainPart)
			.flatMap(([, note]) => allOf(note).filter((annotation) => current.has(annotation.id) && sameJson(annotation, current.get(annotation.id))))
			.map((annotation) => annotation.id)
	)
	const kept = [
		...allOf(main).flatMap((annotation) => (current.has(annotation.id) ? [current.get(annotation.id)!] : [])),
		...allOf(companion).filter((annotation) => !inMain.has(annotation.id) && !inParts.has(annotation.id))
	]
	const heldLines = new Set([...held.values()].flatMap((note) => note.broken))
	const broken = [...main.broken.filter((line) => companion.broken.includes(line)), ...companion.broken.filter((line) => !heldLines.has(line))]
	const layout = new Map(held)
	layout.set(mainPart, { ...main, header: companion.header, annotations: kept.filter((a) => !a.unplaced), unplaced: kept.filter((a) => a.unplaced), broken })
	return layout
}

/**
 * Whether a layout moves annotations out of the main note into parts: a split (of a companion in one note, or of
 * the main note's pages grown past 50 again).
 * @param held - what each note holds now, by key
 * @param layout - what each note is to hold
 */
export function movesOutOfMain(held: ReadonlyMap<PartKey, Companion>, layout: ReadonlyMap<PartKey, Companion>): boolean {
	const inMain = new Set(allOf(held.get(mainPart) ?? emptyCompanion()).map((annotation) => annotation.id))
	for (const [key, note] of layout) if (key !== mainPart && allOf(note).some((annotation) => inMain.has(annotation.id))) return true
	return false
}

/**
 * A note's change moved annotations into it from another note held here (a join elsewhere), each as this device had
 * seen it (that note's copy as agreed, last read from elsewhere or as made here; or a copy this device wrote into it
 * itself since, `wrote`), while this device holds it changed since in that note: its change stays, in place of the
 * moved copy. A moved copy this device never had was changed by whoever moved it, and stands as ever.
 * → NOTE: without it, an edit made here in a part just before another device's join of it arrived gave way to the
 *   joiner's older copy, on both devices: a note's added annotation stands over the copy elsewhere. Without `wrote`,
 *   an edit here that had already synced (and so travelled with the join) hid the newer edit made after it.
 * @param result - the companion after the change (`withNoteChange`)
 * @param before - what the changed note held before
 * @param after - what it holds now
 * @param others - each other note: what it holds now, what it held as agreed (unknown: nothing kept), and the copies
 *   this device wrote into it since, by annotation id (`withWritten`)
 * @returns `result` with those changes kept, and whether any was
 */
export function keepEditsOverMoves(
	result: Companion,
	before: Companion,
	after: Companion,
	others: ReadonlyMap<PartKey, { held: Companion; agreed?: Companion; wrote?: Readonly<Record<string, readonly Annotation[]>> }>
): { companion: Companion; kept: boolean } {
	const had = new Set(allOf(before).map((annotation) => annotation.id))
	const mine = new Map<string, Annotation>()
	// (By id: a join moves thousands at once, and looking through every list for each froze the app for seconds.)
	const copies = [...others.values()].map(({ held, agreed, wrote }) => ({ held: idsTo(held), agreed: agreed && idsTo(agreed), wrote }))
	for (const moved of allOf(after)) {
		if (had.has(moved.id)) continue
		for (const { held, agreed, wrote } of copies) {
			const agreedCopy = agreed?.get(moved.id)
			const heldCopy = held.get(moved.id)
			if (!heldCopy || sameJson(heldCopy, moved)) continue
			const seen = (agreedCopy && sameJson(moved, agreedCopy)) || !!wrote?.[moved.id]?.some((copy) => sameJson(copy, moved))
			if (seen) mine.set(moved.id, heldCopy)
		}
	}
	if (!mine.size) return { companion: result, kept: false }
	const pick = (annotation: Annotation) => mine.get(annotation.id) ?? annotation
	const all = allOf(result).map(pick)
	return { companion: { ...result, annotations: all.filter((a) => !a.unplaced), unplaced: all.filter((a) => a.unplaced) }, kept: true }
}

/** A short fingerprint of an annotation as written, its fields in any order (FNV-1a over its JSON): alike copies print alike. */
export function annotationPrint(annotation: Annotation): string {
	const json = canonical(annotation)
	let hash = 0x811c9dc5
	for (let i = 0; i < json.length; i++) hash = Math.imul(hash ^ json.charCodeAt(i), 0x01000193) >>> 0
	return hash.toString(36) + json.length.toString(36)
}

/**
 * What a join remembers of a part it empties (`settleReturnedPart`): each annotation the part held that the joined
 * main note holds, as agreed and as moved. A part emptied for any other reason (its annotations deleted) moves none.
 * @param part - what the part held
 * @param agreed - what the part held as agreed (`agreed` of its note); an annotation it didn't hold prints as ''
 * @param main - what the main note is written with in the join
 * @returns by annotation id; empty when the part moved nothing into the main note
 */
export function joinedCopies(part: Companion, agreed: Companion | undefined, main: Companion): Record<string, JoinedCopy> {
	const inMain = new Map(allOf(main).map((annotation) => [annotation.id, annotation]))
	const wasAgreed = new Map((agreed ? allOf(agreed) : []).map((annotation) => [annotation.id, annotationPrint(annotation)]))
	const copies: Record<string, JoinedCopy> = {}
	for (const { id } of allOf(part)) {
		const moved = inMain.get(id)
		if (moved) copies[id] = { agreed: wasAgreed.get(id) ?? '', held: annotationPrint(moved) }
	}
	return copies
}

/**
 * The copies this device has written into a note since it was agreed (`keepEditsOverMoves`): `wrote` with the copies
 * just written that aren't agreed's own added, the last few of each annotation kept.
 * → NOTE: by object, never by print: it runs on every write of every note, and printing a note of hundreds of
 *   annotations each time slowed a save enough to change what reached the other device first. A copy alike to one
 *   kept but another object is kept too, which costs a slot and nothing else.
 * @param written - what the note was just written with
 * @param agreed - what the note holds as agreed
 * @param wrote - the copies written before, by annotation id
 */
export function withWritten(written: Companion, agreed: Companion | undefined, wrote: Readonly<Record<string, readonly Annotation[]>> | undefined): Record<string, readonly Annotation[]> {
	const wasAgreed = new Map((agreed ? allOf(agreed) : []).map((annotation) => [annotation.id, annotation]))
	const copies: Record<string, readonly Annotation[]> = { ...wrote }
	for (const annotation of allOf(written)) {
		const before = copies[annotation.id]
		if (annotation === wasAgreed.get(annotation.id) || before?.includes(annotation)) continue
		copies[annotation.id] = [...(before ?? []), annotation].slice(-writtenKept)
	}
	return copies
}

/** How many copies of an annotation `withWritten` keeps: edits this device made and the other devices may have seen. */
const writtenKept = 8

/** What a join remembered of an annotation in a part it emptied: its print as agreed, and as this device held it. */
export interface JoinedCopy {
	/** As the part was agreed (last read from elsewhere, or as made here). */
	agreed: string
	/** As this device held it when its join moved it into the main note. */
	held: string
}

/**
 * A part this device's own join emptied has come back (sync kept another device's change to it). For each annotation
 * the join remembered (`joined`) that the main note holds:
 * - changed in the main note since the join (its copy isn't the one the join moved): the main note's copy, a change
 *   the other device can't have seen;
 * - come back as agreed (the other device didn't change it): the main note's copy, whatever this device made of it
 *   before or since the join;
 * - otherwise the part's copy, the other device's change, made after whatever it had seen.
 * → NOTE: without the first two, a returning part reverted this device's own edits on its pages, on both devices;
 *   taking the main note's copy whenever both sides differed from agreed replaced the other device's edit made after
 *   seeing this one's with this one's older copy.
 * @param result - the companion after the part's change (`withNoteChange`)
 * @param returned - what the part holds now
 * @param main - what the main note holds
 * @param joined - what the join remembered, by annotation id
 * @returns `result` with those annotations settled, and whether any was
 */
export function settleReturnedPart(result: Companion, returned: Companion, main: Companion, joined: Readonly<Record<string, JoinedCopy>>): { companion: Companion; settled: boolean } {
	const inMain = new Map(allOf(main).map((annotation) => [annotation.id, annotation]))
	const mains = new Map<string, Annotation>()
	for (const theirs of allOf(returned)) {
		const was = joined[theirs.id]
		const ours = inMain.get(theirs.id)
		if (!was || !ours || sameJson(theirs, ours)) continue
		if (annotationPrint(ours) !== was.held || annotationPrint(theirs) === was.agreed) mains.set(theirs.id, ours)
	}
	if (!mains.size) return { companion: result, settled: false }
	const all = allOf(result).map((annotation) => mains.get(annotation.id) ?? annotation)
	return { companion: { ...result, annotations: all.filter((a) => !a.unplaced), unplaced: all.filter((a) => a.unplaced) }, settled: true }
}

/** One write of a save: a note, and the companion it is written with. */
export interface NoteWrite {
	key: PartKey
	companion: Companion
}

/**
 * The writes that take a PDF's notes from what they hold to a layout, in an order that never leaves an
 * annotation, or a line it couldn't read, in no note (see the file's notes): every note that gains some first, a
 * note that also loses some written with what it held kept (what leaves it may not be where it goes yet); then every other
 * note as laid out, the main note last (it holds the header, which records a page tool's change: a tool cut
 * short finds it unrecorded and makes it again). Parts the layout doesn't use are the caller's, after these.
 *
 * @param held - what each note holds now, by key
 * @param layout - what each note is to hold (`layoutCompanion`)
 * @returns the writes in order; a note already as laid out isn't written
 */
export function noteWrites(held: ReadonlyMap<PartKey, Companion>, layout: ReadonlyMap<PartKey, Companion>): NoteWrite[] {
	const idsOf = (companion: Companion) => new Set(allOf(companion).map((a) => a.id))
	const first: NoteWrite[] = []
	const then: NoteWrite[] = []
	for (const [key, companion] of layout) {
		const had = held.get(key)
		if (!had) {
			first.push({ key, companion })
			continue
		}
		if (sameNote(had, companion)) continue
		const hadIds = idsOf(had)
		const keeps = idsOf(companion)
		const gained = allOf(companion).filter((a) => !hadIds.has(a.id))
		// (Lines it couldn't read count as annotations do: a part's move into the main note when laid out.)
		const gainedLines = companion.broken.filter((line) => !had.broken.includes(line))
		const gains = gained.length > 0 || gainedLines.length > 0
		const loses = [...hadIds].some((id) => !keeps.has(id)) || had.broken.some((line) => !companion.broken.includes(line))
		if (gains && loses) {
			const placed = [...had.annotations, ...gained.filter((a) => !a.unplaced)]
			first.push({ key, companion: { ...had, annotations: placed, unplaced: [...(had.unplaced ?? []), ...gained.filter((a) => a.unplaced)], broken: [...had.broken, ...gainedLines] } })
			then.push({ key, companion })
		} else if (gains) first.push({ key, companion })
		else then.push({ key, companion })
	}
	const mainLast = (write: NoteWrite) => (write.key === mainPart ? 1 : 0)
	return [...first, ...then.sort((a, b) => mainLast(a) - mainLast(b))]
}

/**
 * The size of a companion's notes together (for `keepsSplit`), each annotation counted once. One held in two notes
 * (a join or a split that has reached this device one note at a time) counts in the first only: counted twice, a
 * joined main note beside parts not yet removed measured as twice its size and was split again.
 * @param notes - each note's text as last written or read, and what it holds
 */
export function notesBytes(notes: Iterable<{ text: string; companion: Companion }>): number {
	const seen = new Set<string>()
	let bytes = 0
	for (const { text, companion } of notes) {
		bytes += text.length
		for (const annotation of allOf(companion)) {
			if (!seen.has(annotation.id)) seen.add(annotation.id)
			// (Its line as the note holds it, and the line break after it.)
			else bytes -= annotationLine(annotation).length + 1
		}
	}
	return bytes
}

/**
 * Whether a companion is kept in parts.
 *
 * @param bytes - the size of its notes as last written, all of them together (`notesBytes`)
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
