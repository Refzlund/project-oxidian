import { findQuote, type QuoteMatch } from '../core/anchor'
import type { PreparedPages } from '../core/normalize'
import { pieceAt, placedPieces } from '../core/pieces'
import { forwardPage, placedByQuote, recordReplacement, type Refinding, type RemapStep } from '../core/remap'
import type { Annotation, Companion, CompanionHeader, PageNumber, TextQuote, UserRect } from '../core/types'

/*
	──────────────────────────────
	  When the PDF itself changed
	──────────────────────────────
	A PDF no recorded version knows (a new version of a paper) gets its text annotations placed again by their
	quotes (design → When the PDF itself changes): each highlight and quoted passage is searched for in the new
	page texts (`core/anchor.ts`), and the result recorded in one step with `recordReplacement`, so every
	device knows the old PDF is behind. Drawings and bookmarks follow the page shift the quotes agree on.

	→ KEY: nothing is moved silently: what wasn't found is *Couldn't place* (`unplaced: 'not-found'`), what was
	  found only approximately is *Check this* (`unverified`); `problemsOf` lists both for the Notes tab.
	→ KEY: a mark on words recognised on a page without text (`ocr/`, told by its having no `selection=` numbers)
	  can't be looked for while the changed PDF's page has no text here either: the new file hasn't been recognised
	  yet. Its words aren't gone, so it follows its page as a drawing does, and is *Check this*.
	→ KEY: so does a mark on words of a part of a page moved elsewhere (`core/pieces.ts`): it lies where the part is, and
	  its words are on the page the part is from. Looked for, it would be found THERE and moved off the part, and count
	  as words that changed page: the shift that drawings, cleared areas and redaction marks follow (`pageShift`).
	→ NOTE: the Notes tab acts on them one at a time with the same rules: *Search for its quote again*
	  (`placeOneAgain`, the PDF as it is now), *It's right* (`confirmPlaced`) and *Go to its old page*
	  (`oldPageOf`).
*/

/** Whether an annotation can be found again by its words: a highlight or quote that stored its quote. */
export const hasQuote = (a: Annotation): a is Annotation & { quote: TextQuote } => (a.type === 'highlight' || a.type === 'quote') && typeof (a as { quote?: unknown }).quote === 'object'

/** The annotations searched for again: placed highlights and quotes, and those not found last time. */
export function searchedFor(companion: Companion): (Annotation & { quote: TextQuote })[] {
	return [...companion.annotations.filter(hasQuote), ...(companion.unplaced ?? []).filter((a) => a.unplaced === 'not-found').filter(hasQuote)]
}

/** Whether a mark without `selection=` numbers lies on a moved part: one on the page's own words has them. */
function onMovedPart(annotation: Annotation, companion: Companion): boolean {
	const [quad] = (annotation as { quads?: UserRect[] }).quads ?? []
	return !!quad && !!pieceAt(placedPieces(companion.annotations), annotation.page, { x: (quad[0] + quad[2]) / 2, y: (quad[1] + quad[3]) / 2 })
}

/** Where a quote was found on its page: its rectangles and `selection=` numbers, each when the page's text gives them. */
export type FoundPlace = Omit<Refinding, 'match'>

/** A found place without empty rectangles, which would leave a mark nothing to draw (its old ones are kept instead). */
const usable = ({ quads, selection }: FoundPlace): FoundPlace => ({ ...(quads?.length ? { quads } : {}), ...(selection ? { selection } : {}) })

/**
 * The companion placed against a changed PDF.
 * @param pages - the new PDF's page texts, prepared (`PageTexts.all`)
 * @param step - the new PDF: a new remap id, its SHA-256, page count and size
 * @param placeOf - an annotation's rectangles and `selection=` numbers where its quote was found (from the
 *   text layer); without rectangles it keeps its old ones, without numbers it has none
 * @returns the new companion (the input is left as it was)
 */
export function placeAgain(companion: Companion, pages: PreparedPages, step: Omit<RemapStep, 'pages' | 'replaced'> & { count: number }, placeOf: (match: QuoteMatch) => FoundPlace = () => ({})): Companion {
	const refound = new Map<string, Refinding>()
	const unread = new Set<string>()
	for (const annotation of searchedFor(companion)) {
		const unnumbered = !annotation.unplaced && !(annotation as { selection?: unknown }).selection
		if (unnumbered && onMovedPart(annotation, companion)) {
			unread.add(annotation.id)
			continue
		}
		const match = findQuote(annotation.quote, pages, annotation.page)
		if (!match && unnumbered && !pages.texts[annotation.page - 1]?.trim()) unread.add(annotation.id)
		else refound.set(annotation.id, { match, ...(match ? usable(placeOf(match)) : {}) })
	}
	const placed = recordReplacement(companion, refound, step)
	if (!unread.size) return placed
	return { ...placed, annotations: placed.annotations.map((a) => (unread.has(a.id) ? ({ ...a, unverified: true } as Annotation) : a)) }
}

/** What needs a look in the Notes tab: *Couldn't place* (unplaced, any reason) and *Check this* (fuzzy matches). */
export function problemsOf(companion: Companion): { couldntPlace: Annotation[]; checkThis: Annotation[] } {
	return {
		couldntPlace: [...(companion.unplaced ?? [])],
		checkThis: companion.annotations.filter((a) => (a as { unverified?: unknown }).unverified === true)
	}
}

/** What searching one annotation's quote again came to (`placeOneAgain`). */
export type PlaceAgainOutcome =
	/** Found exactly: placed, and off both lists. */
	| 'placed'
	/** Found only approximately: placed, and listed under *Check this*. */
	| 'check'
	/** Not found in the PDF as it is now: left as it was. */
	| 'not-found'
	/** No annotation has that id, or it has no quote to search for (a drawing, a bookmark): left as it was. */
	| 'no-quote'

/**
 * One annotation searched for again by its quote in the PDF as it is now (the Notes tab's *Search for its
 * quote again*), with the rules a changed PDF uses (`findQuote`, `placedByQuote`). Nothing is recorded as a
 * remap: the PDF hasn't changed, only where this one annotation is.
 * @param pages - the PDF's page texts as they're shown, prepared (`PageTexts.all`): words of a moved part are where that
 *   is, which is where a mark on them belongs
 * @param placeOf - its rectangles and `selection=` numbers where the quote was found (from the text layer); without
 *   rectangles it keeps its old ones
 * @returns the new companion (the input when nothing changed) and the outcome
 */
export function placeOneAgain(companion: Companion, id: string, pages: PreparedPages, placeOf: (match: QuoteMatch) => FoundPlace = () => ({})): { companion: Companion; outcome: PlaceAgainOutcome } {
	const annotation = [...companion.annotations, ...(companion.unplaced ?? [])].find((a) => a.id === id)
	if (!annotation || !hasQuote(annotation)) return { companion, outcome: 'no-quote' }
	const { header } = companion
	// Its page brought into today's numbering when it can be (the search starts there), else as it was.
	const from = forwardPage(annotation.page, annotation.map, header.remaps, header.pageMap)
	const match = findQuote(annotation.quote, pages, from.status === 'placed' ? from.page : annotation.page)
	if (!match) return { companion, outcome: 'not-found' }
	const placed = placedByQuote(annotation, { match, ...usable(placeOf(match)) }, header.pageMap)
	return {
		companion: {
			...companion,
			annotations: [...companion.annotations.filter((a) => a.id !== id), placed],
			unplaced: (companion.unplaced ?? []).filter((a) => a.id !== id)
		},
		outcome: match.fuzzy ? 'check' : 'placed'
	}
}

/**
 * The companion with one *Check this* annotation confirmed where it is (*It's right*): its `unverified` flag
 * removed, nothing else changed.
 * @returns the input when no placed annotation with that id is flagged
 */
export function confirmPlaced(companion: Companion, id: string): Companion {
	const flagged = companion.annotations.find((a) => a.id === id && (a as { unverified?: unknown }).unverified !== undefined)
	if (!flagged) return companion
	const { unverified: _gone, ...rest } = flagged
	return { ...companion, annotations: companion.annotations.map((a) => (a === flagged ? (rest as Annotation) : a)) }
}

/**
 * The page to show for an annotation that couldn't be placed (*Go to its old page*), in today's numbering:
 * its page followed through the remaps made since; for a page that was deleted, the page that now stands
 * where it was (the nearest later page that survived, else the nearest earlier one); for one that can't be
 * followed (a changed PDF, an older note), the page number it had.
 * @param count - the PDF's pages now; the result is always one of them (1 for an empty PDF)
 */
export function oldPageOf(annotation: Annotation, header: CompanionHeader, count: number): PageNumber {
	const clamp = (page: number) => Math.min(Math.max(1, page), Math.max(1, count))
	const follow = (page: number) => forwardPage(page, annotation.map, header.remaps, header.pageMap)
	const own = follow(annotation.page)
	if (own.status === 'placed') return clamp(own.page)
	if (own.status !== 'page-deleted') return clamp(annotation.page)
	// (A page past the old PDF's end is out of range, so the later side ends there; the earlier side at page 1.)
	let later = true
	let earlier = true
	for (let distance = 1; later || earlier; distance++) {
		if (later) {
			const next = follow(annotation.page + distance)
			if (next.status === 'placed') return clamp(next.page)
			later = next.status === 'page-deleted'
		}
		if (earlier) {
			const previous = annotation.page - distance >= 1 ? follow(annotation.page - distance) : null
			if (previous?.status === 'placed') return clamp(previous.page)
			earlier = previous?.status === 'page-deleted'
		}
	}
	return clamp(annotation.page)
}
