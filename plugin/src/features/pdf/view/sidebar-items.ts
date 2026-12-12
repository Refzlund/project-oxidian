import type { DrawingElement } from '../../drawings/model'
import type { Annotation, BookmarkAnnotation, HighlightAnnotation, QuoteAnnotation, UserRect } from '../core/types'
import type { OutlineItem, SidebarNote } from './sidebar/source'

/*
	What the sidebar lists from the companion note (`pdf-sidebar-source.svelte.ts`): its notes in the Notes
	tab's shape, and the outline heading a new bookmark is named after.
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
	const base = (a: Annotation, top: number) => ({ id: a.id, page: a.page, top: Math.min(1, Math.max(0, top)), origin: 'oxidian' as const, target: { page: a.page, id: a.id } })
	for (const a of annotations) {
		if (a.unplaced) continue
		switch (a.type) {
			case 'highlight':
			case 'quote': {
				const marked = a as HighlightAnnotation | QuoteAnnotation
				const top = marked.quads.length ? Math.min(...marked.quads.map((q) => topOf(a.page, q))) : 0
				notes.push({ ...base(a, top), kind: a.type, text: marked.quote.exact, ...(a.type === 'highlight' ? { color: (a as HighlightAnnotation).color } : {}) })
				break
			}
			case 'bookmark':
				notes.push({ ...base(a, topOf(a.page, [0, (a as BookmarkAnnotation).y, 0, (a as BookmarkAnnotation).y])), kind: 'bookmark', text: (a as BookmarkAnnotation).name })
				break
			case 'cover':
				notes.push({ ...base(a, topOf(a.page, (a as { rect: UserRect }).rect)), kind: 'cover', text: '' })
				break
			case 'redaction':
			case 'field':
				break
			default: {
				const el = a as unknown as DrawingElement
				const text = typeof el.text === 'string' ? el.text : ''
				const color = typeof el.stroke === 'string' ? el.stroke : undefined
				notes.push({ ...base(a, topOf(a.page, [el.x, el.y, el.x + el.w, el.y + el.h])), kind: 'drawing', text, ...(color ? { color } : {}) })
			}
		}
	}
	return notes
}
