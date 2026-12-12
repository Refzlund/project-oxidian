import { findQuote, type QuoteMatch } from '../core/anchor'
import type { PreparedPages } from '../core/normalize'
import { recordReplacement, type Refinding, type RemapStep } from '../core/remap'
import type { Annotation, Companion, TextQuote, UserRect } from '../core/types'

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
*/

/** The annotations searched for again: placed highlights and quotes, and those not found last time. */
export function searchedFor(companion: Companion): (Annotation & { quote: TextQuote })[] {
	const hasQuote = (a: Annotation): a is Annotation & { quote: TextQuote } => (a.type === 'highlight' || a.type === 'quote') && typeof (a as { quote?: unknown }).quote === 'object'
	return [...companion.annotations.filter(hasQuote), ...(companion.unplaced ?? []).filter((a) => a.unplaced === 'not-found').filter(hasQuote)]
}

/**
 * The companion placed against a changed PDF.
 * @param pages - the new PDF's page texts, prepared (`PageTexts.all`)
 * @param step - the new PDF: a new remap id, its SHA-256, page count and size
 * @param quadsOf - an annotation's rectangles where its quote was found (from the text layer), or undefined
 *   to keep its old ones
 * @returns the new companion (the input is left as it was)
 */
export function placeAgain(companion: Companion, pages: PreparedPages, step: Omit<RemapStep, 'pages' | 'replaced'> & { count: number }, quadsOf: (match: QuoteMatch) => UserRect[] | undefined = () => undefined): Companion {
	const refound = new Map<string, Refinding>()
	for (const annotation of searchedFor(companion)) {
		const match = findQuote(annotation.quote, pages, annotation.page)
		const quads = match ? quadsOf(match) : undefined
		refound.set(annotation.id, { match, ...(quads?.length ? { quads } : {}) })
	}
	return recordReplacement(companion, refound, step)
}

/** What needs a look in the Notes tab: *Couldn't place* (unplaced, any reason) and *Check this* (fuzzy matches). */
export function problemsOf(companion: Companion): { couldntPlace: Annotation[]; checkThis: Annotation[] } {
	return {
		couldntPlace: [...(companion.unplaced ?? [])],
		checkThis: companion.annotations.filter((a) => (a as { unverified?: unknown }).unverified === true)
	}
}
