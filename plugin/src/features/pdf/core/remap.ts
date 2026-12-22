import { isPiece, type PieceElement } from '@oxidian/drawing/model'
import { pageShift, type QuoteMatch } from './anchor'
import type { Annotation, Companion, CompanionHeader, PageNumber, PageRemap, UserRect } from './types'

/*
	──────────────────────────────
	        Page remaps
	──────────────────────────────
	When a page tool renumbers pages it records a remap: for each old page, its new number or null (design →
	Two devices and page changes). Annotations remember the numbering they were made in (`map`), and are
	brought forward through every remap made since, so a highlight made on a phone's "page 5" lands on the page
	that was page 5, not on whatever is page 5 now.

	→ KEY: an annotation whose page was deleted is never moved to another page: it comes back unchanged with
	  status `page-deleted`, for *Couldn't place*.
	→ KEY: a moved part of a page (`core/pieces.ts`) has two pages: the one it's on, and the one it came from
	  (`from`). Both are followed. With either gone there is nothing to show, or nowhere to show it.
	→ KEY: two remaps from the same version mean two devices organised pages at once. They aren't merged:
	  `remapConflict` finds them and `remapWinner` says which side's note goes with the PDF that sync kept;
	  the other side is written to a conflict copy.
*/

/** For each old page (index 0 = page 1), its new page number, or null when the page was deleted. */
export type PageTable = (PageNumber | null)[]

/** One step of organising pages. Positions are 1-based places in the order as it stands at that step. */
export type PageOperation =
	/** Takes the page at `from` out and puts it back so that it ends up at `to`. */
	| { op: 'move'; from: number; to: number }
	/** Deletes the page at `at`. */
	| { op: 'delete'; at: number }
	/** Inserts `count` new pages (blank, scanned, from another PDF) so the first lands at `at` (count + 1 appends). */
	| { op: 'insert'; at: number; count?: number }
	/** Puts a copy right after the page at `at`. The copy is a new page: annotations stay with the original. */
	| { op: 'duplicate'; at: number }

/** What happened to one annotation brought forward. */
export type RemapStatus =
	/** It is on its page in the target numbering (`annotation` holds the new page and map). */
	| 'placed'
	/** Its page was deleted by one of the remaps. */
	| 'page-deleted'
	/** A remap between its numbering and the target is missing (or the chain overshoots). */
	| 'no-remap'
	/** It was made in a numbering newer than the target. */
	| 'ahead'
	/** Its page wasn't in the PDF a remap was made from. */
	| 'out-of-range'

/** An annotation brought forward, or left exactly as it was with the reason it couldn't be. */
export interface RemapOutcome<T> {
	annotation: T
	status: RemapStatus
}

/**
 * The page table from the new order of pages.
 * @param oldCount - pages before
 * @param order - for each new page in order, the old page it is, or null for a new page; an old page listed
 *   twice counts at its first place
 * @throws RangeError when `order` names a page outside 1…oldCount
 */
export function remapFromOrder(oldCount: number, order: readonly (PageNumber | null)[]): PageTable {
	const pages: PageTable = new Array(oldCount).fill(null)
	order.forEach((old, index) => {
		if (old === null) return
		if (!Number.isInteger(old) || old < 1 || old > oldCount) throw new RangeError(`No page ${old} in a PDF of ${oldCount} pages`)
		pages[old - 1] ??= index + 1
	})
	return pages
}

/**
 * The page table for a list of organise steps (move, delete, insert, duplicate), applied in order.
 * @param oldCount - pages before
 * @returns the table (index 0 = old page 1) and the number of pages after
 * @throws RangeError when a step names a position that doesn't exist at that point
 * @example makeRemap(6, [{ op: 'delete', at: 4 }]).pages // [1, 2, 3, null, 4, 5]
 */
export function makeRemap(oldCount: number, operations: readonly PageOperation[]): { pages: PageTable; count: number } {
	if (!Number.isInteger(oldCount) || oldCount < 0) throw new RangeError(`Not a page count: ${oldCount}`)
	/** The current order: each place holds an old page, or null for a new page (inserted or a copy). */
	const order: (PageNumber | null)[] = Array.from({ length: oldCount }, (_, i) => i + 1)
	const check = (position: number, max: number) => {
		if (!Number.isInteger(position) || position < 1 || position > max) throw new RangeError(`No position ${position} among ${order.length} pages`)
	}
	for (const step of operations) {
		if (step.op === 'move') {
			check(step.from, order.length)
			check(step.to, order.length)
			const [page] = order.splice(step.from - 1, 1)
			order.splice(step.to - 1, 0, page)
		} else if (step.op === 'delete') {
			check(step.at, order.length)
			order.splice(step.at - 1, 1)
		} else if (step.op === 'insert') {
			check(step.at, order.length + 1)
			const count = step.count ?? 1
			if (!Number.isInteger(count) || count < 0) throw new RangeError(`Can't insert ${count} pages`)
			order.splice(step.at - 1, 0, ...new Array<null>(count).fill(null))
		} else {
			check(step.at, order.length)
			order.splice(step.at, 0, null)
		}
	}
	return { pages: remapFromOrder(oldCount, order), count: order.length }
}

/**
 * Two page tables applied one after the other, as one.
 * @param first - old → middle
 * @param second - middle → new; it must cover every page `first` produces
 * @throws RangeError when `first` names a page `second` doesn't have (they weren't made one after the other)
 */
export function composeRemap(first: readonly (PageNumber | null)[], second: readonly (PageNumber | null)[]): PageTable {
	return first.map((page) => {
		if (page === null) return null
		if (page > second.length) throw new RangeError(`The second table has no page ${page}`)
		return second[page - 1]
	})
}

/**
 * A page in one numbering, followed through the remaps to another.
 * @param map - the numbering `page` is counted in
 * @param targetMap - the numbering wanted
 */
export function forwardPage(page: PageNumber, map: number, remaps: readonly PageRemap[], targetMap: number): { page: PageNumber; status: RemapStatus } {
	if (map === targetMap) return { page, status: 'placed' }
	if (map > targetMap) return { page, status: 'ahead' }
	const byFrom = new Map<number, PageRemap>()
	// With two remaps from one version (a conflict not yet resolved) the first recorded is followed.
	for (const remap of remaps) if (!byFrom.has(remap.from)) byFrom.set(remap.from, remap)
	let current = page
	let version = map
	while (version < targetMap) {
		const remap = byFrom.get(version)
		if (!remap || remap.to <= version) return { page, status: 'no-remap' }
		if (current < 1 || current > remap.pages.length) return { page, status: 'out-of-range' }
		const next = remap.pages[current - 1]
		if (next === null) return { page, status: 'page-deleted' }
		current = next
		version = remap.to
	}
	return version === targetMap ? { page: current, status: 'placed' } : { page, status: 'no-remap' }
}

/**
 * An annotation brought forward from its own numbering (`map`) to `targetMap` through the recorded remaps, and a moved
 * part of a page with the page it came from (see the file's notes).
 * @returns the moved copy with status `placed`; otherwise the annotation exactly as given, and why
 */
export function applyRemaps<T extends Annotation>(annotation: T, remaps: readonly PageRemap[], targetMap: number): RemapOutcome<T> {
	const { page, status } = forwardPage(annotation.page, annotation.map, remaps, targetMap)
	if (status !== 'placed') return { annotation, status }
	const from = isPiece(annotation) ? followedSource(annotation, remaps, targetMap) : null
	if (from === 'page-deleted') return { annotation, status: 'page-deleted' }
	const moved = page !== annotation.page || annotation.map !== targetMap
	if (!moved && !from) return { annotation, status }
	return { annotation: { ...annotation, page, map: targetMap, ...(from ? { from } : {}) }, status }
}

/**
 * Where a moved part of a page came from, in the target numbering: null when it's there already, or can't be followed
 * (it stays as it is, as an annotation that can't be does).
 */
function followedSource(piece: PieceElement, remaps: readonly PageRemap[], targetMap: number): PieceElement['from'] | 'page-deleted' | null {
	const { page, status } = forwardPage(piece.from.page, piece.from.map, remaps, targetMap)
	if (status === 'page-deleted') return status
	return status !== 'placed' || piece.from.map === targetMap ? null : { ...piece.from, page, map: targetMap }
}

/**
 * A drawing element as it can be stored in the numbering now: a moved part with the page it came from followed there.
 * The editor's own copies (its undo history, the clipboard) still name the page as it was numbered when they were made.
 * @returns null for a part of a page that is gone; anything else as it is
 */
export function withCurrentSource<T extends Annotation>(annotation: T, remaps: readonly PageRemap[], targetMap: number): T | null {
	const from = isPiece(annotation) ? followedSource(annotation, remaps, targetMap) : null
	if (from === 'page-deleted') return null
	return from ? { ...annotation, from } : annotation
}

/**
 * Crop boxes kept for *Remove crop*, keyed by page, followed from one numbering to another. Pages that were
 * deleted, or can't be followed, lose theirs (a crop of a page that is gone restores nothing).
 */
export function remapCrops(crops: Record<string, UserRect> | undefined, remaps: readonly PageRemap[], fromMap: number, toMap: number): Record<string, UserRect> | undefined {
	if (!crops || fromMap === toMap) return crops
	const out: Record<string, UserRect> = {}
	for (const [key, rect] of Object.entries(crops)) {
		const moved = forwardPage(Number(key), fromMap, remaps, toMap)
		if (moved.status === 'placed') out[String(moved.page)] = rect
	}
	return out
}

/** A page tool's result, to be recorded in the companion. */
export interface RemapStep {
	/** A new unique id for the remap. */
	id: string
	/** The page table the tool applied (`makeRemap(...).pages`). */
	pages: PageTable
	/** SHA-256 of the PDF the tool wrote. */
	sha256: string
	/** Its page count. */
	count?: number
	/** Its size in bytes. */
	size?: number
	/** No page tool made it: the PDF changed and annotations were re-placed by their quotes (see `pdfVersionState`). */
	replaced?: boolean
}

/**
 * The companion after a page tool renumbered the PDF: the remap recorded (with the PDF it came from), the
 * header's page-numbering version moved on, and every annotation and kept crop brought forward. Annotations
 * on deleted pages move to `unplaced` with `unplaced: 'page-deleted'`, their page and map left as they were.
 */
export function recordRemap(companion: Companion, step: RemapStep): Companion {
	const { header } = companion
	const remap: PageRemap = {
		id: step.id,
		from: header.pageMap,
		to: header.pageMap + 1,
		pages: [...step.pages],
		sha256: step.sha256,
		...(header.sha256 ? { fromSha256: header.sha256 } : {}),
		...(step.replaced ? { replaced: true as const } : {})
	}
	const remaps = [...header.remaps, remap]
	const next: CompanionHeader = {
		...header,
		pageMap: remap.to,
		remaps,
		sha256: step.sha256,
		...(step.count !== undefined ? { pages: step.count } : {}),
		...(step.size !== undefined ? { size: step.size } : {})
	}
	const crops = remapCrops(header.crops, remaps, header.pageMap, remap.to)
	if (crops) next.crops = crops

	const annotations: Annotation[] = []
	const unplaced: Annotation[] = [...(companion.unplaced ?? [])]
	for (const annotation of companion.annotations) {
		const outcome = applyRemaps(annotation, remaps, remap.to)
		if (outcome.status === 'page-deleted') unplaced.push({ ...annotation, unplaced: 'page-deleted' })
		// Anything else that can't be followed (it was already stale) stays as it was, still showing its old map.
		else annotations.push(outcome.annotation)
	}
	return { ...companion, header: next, annotations, unplaced }
}

/** Two remaps made from the same numbering on two devices. */
export interface RemapConflict {
	/** The numbering both started from. */
	from: number
	ours: PageRemap
	theirs: PageRemap
	/** The PDF our side last placed against (our header's `sha256`). */
	oursSha256?: string
	/** The PDF their side last placed against. */
	theirsSha256?: string
}

/**
 * Whether two edited copies of a companion each recorded a remap from the same numbering (two page tools at
 * once). Remaps both sides already share are never a conflict.
 * @returns the first such pair, or null
 */
export function remapConflict(base: CompanionHeader, ours: CompanionHeader, theirs: CompanionHeader): RemapConflict | null {
	const known = new Set(base.remaps.map((r) => r.id))
	const theirsIds = new Set(theirs.remaps.map((r) => r.id))
	const oursNew = ours.remaps.filter((r) => !known.has(r.id) && !theirsIds.has(r.id))
	const oursIds = new Set(ours.remaps.map((r) => r.id))
	const theirsNew = theirs.remaps.filter((r) => !known.has(r.id) && !oursIds.has(r.id))
	for (const mine of oursNew) {
		const other = theirsNew.find((r) => r.from === mine.from)
		if (other) return { from: mine.from, ours: mine, theirs: other, oursSha256: ours.sha256, theirsSha256: theirs.sha256 }
	}
	return null
}

/**
 * Which side of a remap conflict goes with the PDF this device has: the side whose PDF it is. When both sides
 * reached the same PDF (one ran the page tool, the other got its PDF before its note and re-placed by quote),
 * the page tool's exact table wins over the re-placed one.
 * @param pdfSha256 - the local PDF's SHA-256, or null when it isn't here (a placeholder)
 * @returns `ours` or `theirs`; null when the PDF is neither side's yet (wait for sync to settle)
 */
export function remapWinner(conflict: RemapConflict, pdfSha256: string | null): 'ours' | 'theirs' | null {
	if (!pdfSha256) return null
	const ours = pdfSha256 === conflict.oursSha256 || pdfSha256 === conflict.ours.sha256
	const theirs = pdfSha256 === conflict.theirsSha256 || pdfSha256 === conflict.theirs.sha256
	if (ours && theirs) return conflict.ours.replaced && !conflict.theirs.replaced ? 'theirs' : 'ours'
	return ours ? 'ours' : theirs ? 'theirs' : null
}

/**
 * The page table for a changed PDF whose re-found quotes agree on a shift (`pageShift`): every page moved by
 * it, pages that fall outside the new PDF counted as gone. With no agreed shift, pass 0: drawings stay put.
 * @param oldCount - pages in the old PDF
 * @param newCount - pages in the new one
 */
export function shiftTable(oldCount: number, newCount: number, shift: number): PageTable {
	return Array.from({ length: oldCount }, (_, i) => {
		const page = i + 1 + shift
		return page >= 1 && page <= newCount ? page : null
	})
}

/** One annotation's quote searched for again in a changed PDF. */
export interface Refinding {
	/** Where its quote is now (`findQuote`), or null when it wasn't found. */
	match: QuoteMatch | null
	/** Its rectangles on the new page, from the text layer; when missing its old ones are kept. */
	quads?: UserRect[]
	/** Obsidian's `selection=` numbers for the words found, from the new page's text runs; when missing it has none. */
	selection?: [number, number, number, number]
}

/**
 * An annotation put where its quote was found: on the match's page in numbering `map`, with the rectangles
 * found (its old ones kept when there are none), out of *Couldn't place*, and marked `unverified`
 * (*Check this*) exactly when the match was fuzzy, so an exact match clears an earlier flag.
 *
 * → GOTCHA: its old `selection=` numbers never survive. They count the runs of the page the quote was found on
 * before, so on the new page they can name other words: a link, a style button or a redaction that trusted
 * them would land there. It gets the numbers of the words found when they're known, else none, and a quote
 * alone still finds it (`view/text-selection.ts` `markStretch`).
 * @param map - the numbering the match's page is counted in (the header's `pageMap` of the PDF searched)
 */
export function placedByQuote(annotation: Annotation, found: Refinding & { match: QuoteMatch }, map: number): Annotation {
	const { unplaced: _gone, unverified: _old, selection: _stale, ...rest } = annotation as Annotation & { selection?: unknown }
	return {
		...rest,
		page: found.match.page,
		map,
		...(found.quads ? { quads: found.quads } : {}),
		...(found.selection ? { selection: found.selection } : {}),
		...(found.match.fuzzy ? { unverified: true } : {})
	} as Annotation
}

/**
 * The companion after the PDF itself changed and its text annotations were searched for again by their quotes
 * (design → When the PDF itself changes). In one step:
 * - the change is recorded as a remap (`replaced`, the old PDF as `fromSha256`), whose table is the page
 *   shift the matches that still fit their context agree on (`pageShift`; none agreed: no shift), so every
 *   device knows the old PDF is behind, and drawings, bookmarks and covers follow that shift;
 * - every annotation searched for is placed where its quote was found, in the new numbering, marked
 *   `unverified` (*Check this*) when the match was fuzzy, whatever the shift table says about its old page;
 *   one not found goes to *Couldn't place* (`not-found`) with its page and map as they were. Annotations
 *   that couldn't be placed before and are found now come back.
 * @param refound - by annotation id: the highlights and quotes searched for
 * @param step - the new PDF: a new remap id, its SHA-256, its page `count` (and size)
 * @returns the new companion; the input is left as it was
 */
export function recordReplacement(companion: Companion, refound: ReadonlyMap<string, Refinding>, step: Omit<RemapStep, 'pages' | 'replaced'> & { count: number }): Companion {
	const current = companion.header.pageMap
	const searched = companion.annotations.filter((a) => refound.has(a.id) && a.map === current)
	const shift = pageShift(searched.map((a) => ({ page: a.page, match: refound.get(a.id)!.match }))) ?? 0
	const everyPage = [...companion.annotations, ...(companion.unplaced ?? [])].map((a) => a.page)
	const oldCount = companion.header.pages ?? Math.max(0, ...everyPage)
	const { header } = recordRemap({ ...companion, annotations: [], unplaced: [] }, { ...step, pages: shiftTable(oldCount, step.count, shift), replaced: true })

	const annotations: Annotation[] = []
	const unplaced: Annotation[] = []
	/** Where a searched-for annotation goes: on its found page, or *Couldn't place* as it was. */
	const place = (annotation: Annotation, found: Refinding) => {
		if (!found.match) unplaced.push({ ...annotation, unplaced: 'not-found' })
		else annotations.push(placedByQuote(annotation, { ...found, match: found.match }, header.pageMap))
	}
	for (const annotation of companion.annotations) {
		const found = refound.get(annotation.id)
		if (found) {
			place(annotation, found)
			continue
		}
		const outcome = applyRemaps(annotation, header.remaps, header.pageMap)
		if (outcome.status === 'page-deleted') unplaced.push({ ...annotation, unplaced: 'page-deleted' })
		else annotations.push(outcome.annotation)
	}
	for (const annotation of companion.unplaced ?? []) {
		const found = refound.get(annotation.id)
		if (found) place(annotation, found)
		else unplaced.push(annotation)
	}
	return { ...companion, header, annotations, unplaced }
}

/** How the local PDF relates to its companion note. */
export type PdfVersion =
	/** The PDF the annotations were last placed against. */
	| 'current'
	/** An older PDF a remap was made from or produced: the note is ahead, so wait (read-only). */
	| 'behind'
	/** Not here yet (a placeholder, or still downloading): wait (read-only). */
	| 'waiting'
	/** A PDF no recorded version knows: the PDF itself changed, so re-place annotations by their quotes. */
	| 'changed'
	/** The note has recorded no PDF yet: take this one as current. */
	| 'unrecorded'

/**
 * How the local PDF relates to the note (design → When the PDF and its note disagree).
 * → KEY: on `changed`, search for each highlight's and quote's text (`findQuote`) and record the result with
 *   `recordReplacement`, which places them and records the change as a remap in one step. Re-placing without
 *   recording leaves the old PDF remembered nowhere: a device still holding it would see `changed` too and
 *   re-place against it, and the two devices would undo each other.
 * @param pdfSha256 - the local PDF's SHA-256, or null when only a placeholder is here
 */
export function pdfVersionState(header: CompanionHeader, pdfSha256: string | null): PdfVersion {
	if (!pdfSha256) return 'waiting'
	if (!header.sha256) return 'unrecorded'
	if (pdfSha256 === header.sha256) return 'current'
	if (header.remaps.some((r) => r.sha256 === pdfSha256 || r.fromSha256 === pdfSha256)) return 'behind'
	return 'changed'
}
