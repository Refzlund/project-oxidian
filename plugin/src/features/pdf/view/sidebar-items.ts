import { isPiece, type DrawingElement } from '../../drawings/model'
import { isCommentMark, type Annotation, type BookmarkAnnotation, type HighlightAnnotation, type QuoteAnnotation, type UserRect } from '../core/types'
import { hasQuote } from '../store/refind'
import type { OutlineItem, ProblemNote, SidebarNote } from './sidebar/source'

/*
	What the sidebar lists from the companion note (`pdf-sidebar-source.svelte.ts`): its notes in the Notes
	tab's shape, *Couldn't place* and *Check this*, and the outline heading a new bookmark is named after.
*/

/** The outline flattened in reading order, each heading with its page and height (higher first on a page). */
function flatten(items: readonly OutlineItem[], out: OutlineItem[] = []): OutlineItem[] {
	for (const item of items) {
		out.push(item)
		flatten(item.items, out)
	}
	return out
}

/**
 * The heading a place falls under: the last one starting at or before it in reading order (a page's top is
 * the largest user-space height); null before the first heading.
 */
export function headingFor(outline: readonly OutlineItem[], page: number, y: number): string | null {
	let found: string | null = null
	for (const item of flatten(outline)) {
		if (item.page === null) continue
		const before = item.page < page || (item.page === page && (item.y === undefined || item.y >= y))
		if (before) found = item.title
	}
	return found
}

/** The notes the Notes tab lists from the companion note: highlights, quotes, drawings, bookmarks, covers. */
export function companionNotes(annotations: readonly Annotation[], topOf: (page: number, rect: UserRect) => number): SidebarNote[] {
	const notes: SidebarNote[] = []
	for (const a of annotations) {
		if (a.unplaced) continue
		const note = companionNote(a, topOf)
		if (note) notes.push(note)
	}
	return notes
}

/**
 * One annotation of the companion note as the Notes tab shows it, placed or not (*Couldn't place* lists those
 * that aren't, at the page they were last on); null for the kinds it doesn't list (redactions, form values).
 */
export function companionNote(a: Annotation, topOf: (page: number, rect: UserRect) => number): SidebarNote | null {
	const base = (top: number) => ({ id: a.id, page: a.page, top: Math.min(1, Math.max(0, top)), origin: 'oxidian' as const, target: { page: a.page, id: a.id } })
	switch (a.type) {
		case 'highlight':
		case 'quote': {
			if (isCommentMark(a)) return null
			const marked = a as HighlightAnnotation | QuoteAnnotation
			const top = marked.quads.length ? Math.min(...marked.quads.map((q) => topOf(a.page, q))) : 0
			return { ...base(top), kind: a.type, text: marked.quote.exact, ...(a.type === 'highlight' ? { color: (a as HighlightAnnotation).color } : {}) }
		}
		case 'bookmark':
			return { ...base(topOf(a.page, [0, (a as BookmarkAnnotation).y, 0, (a as BookmarkAnnotation).y])), kind: 'bookmark', text: (a as BookmarkAnnotation).name }
		case 'cover':
			return { ...base(topOf(a.page, (a as { rect: UserRect }).rect)), kind: 'cover', text: '' }
		case 'redaction':
		case 'field':
		// (Comments are the comments panel's: their pins aren't notes, nor is the highlight a comment on text makes.)
		case 'comment':
			return null
		default: {
			const el = a as unknown as DrawingElement
			// (A part of a page moved elsewhere has no words of its own: it says what it is, and where it's from.)
			const moved = isPiece(el) ? (el.from.page === a.page ? 'Moved part of the page' : `Moved part of page ${el.from.page}`) : ''
			const text = typeof el.text === 'string' ? el.text : moved
			const color = typeof el.stroke === 'string' ? el.stroke : undefined
			return { ...base(topOf(a.page, [el.x, el.y, el.x + el.w, el.y + el.h])), kind: 'drawing', text, ...(color ? { color } : {}) }
		}
	}
}

/**
 * *Couldn't place* and *Check this* (the store's `problems`) as the Notes tab lists them, each in reading order.
 * Notes that couldn't be placed show the page they were last on and sit at its top: that page may be gone.
 * @param topOf - where a rectangle starts on a page now (for *Check this*, which are on pages)
 */
export function problemNotes(problems: { couldntPlace: readonly Annotation[]; checkThis: readonly Annotation[] }, topOf: (page: number, rect: UserRect) => number): { couldntPlace: ProblemNote[]; checkThis: ProblemNote[] } {
	const list = (annotations: readonly Annotation[], at: (page: number, rect: UserRect) => number, reason: (a: Annotation) => ProblemNote['reason']) =>
		annotations
			.flatMap((a) => {
				const note = companionNote(a, at)
				return note ? [{ ...note, reason: reason(a), searchable: hasQuote(a) }] : []
			})
			.sort((x, y) => x.page - y.page || x.top - y.top || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
	return {
		couldntPlace: list(problems.couldntPlace, () => 0, (a) => (a.unplaced === 'page-deleted' ? 'page-deleted' : 'not-found')),
		checkThis: list(problems.checkThis, topOf, () => 'check')
	}
}
