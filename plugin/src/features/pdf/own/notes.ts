import type { UserRect } from '../core/types'

/*
	The PDF's own comments (Acrobat's sticky notes, a co-author's highlights with a note), listed read-only
	under *From the PDF* in the sidebar's Notes tab (design → The PDF's own links, forms and annotations).
	PDF.js draws the annotations themselves as part of the page; only their words are read here.
*/

/** What this reads of an annotation from PDF.js's `getAnnotations()`. */
export interface PdfAnnotationData {
	/** PDF.js's id for it, its object reference (`12R`). */
	id?: string
	/** Its PDF kind: `Text` (a sticky note), `Highlight`, `Square`, `Link`, `Widget`, `Popup`, … */
	subtype?: string
	/** Where it is on its page, in user space: left, bottom, right, top. */
	rect?: number[]
	/** The comment (`/Contents`). */
	contentsObj?: { str?: string }
	/** Who wrote it (`/T`). */
	titleObj?: { str?: string }
	/** Its colour, 0–255 per channel. */
	color?: ArrayLike<number> | null
	/** The annotation it answers (`/IRT`), for replies. */
	inReplyTo?: string
}

/** One of the PDF's own comments, before the sidebar places it on its page. */
export interface OwnNote {
	/** `pdf:` and the annotation's id: unique among the Notes tab's notes. */
	id: string
	/** The page it's on, 1-based. */
	page: number
	/** Where on the page: replies take their comment's place. */
	rect: UserRect
	/** The comment's words, trimmed. */
	text: string
	/** Who wrote it (`/T`), when the PDF says. */
	author?: string
	/** `#rrggbb`. */
	color?: string
	/** 0 for a comment; 1, 2, … for its replies, in the order they were written. */
	order: number
	/** The PDF's own id for it (`12R`): Obsidian's `annotation=`. */
	annotation: string
}

/** Annotations whose words are never comments: links, form fields, and the pop-ups that show another's words. */
const notComments = new Set(['Link', 'Widget', 'Popup'])

/** A colour as `#rrggbb`, or undefined for none. */
function hex(color: ArrayLike<number> | null | undefined): string | undefined {
	if (!color || color.length < 3) return undefined
	return `#${Array.from({ length: 3 }, (_, i) => Math.round(color[i]).toString(16).padStart(2, '0')).join('')}`
}

/**
 * The comments among a page's annotations: those with words, replies after the comment they answer and at
 * its place.
 */
export function ownNotesOf(page: number, annotations: readonly PdfAnnotationData[]): OwnNote[] {
	const byId = new Map(annotations.filter((a) => a.id).map((a) => [a.id!, a]))
	const replies = new Map<string, number>()
	const notes: OwnNote[] = []
	for (const a of annotations) {
		const text = a.contentsObj?.str?.trim()
		if (!text || !a.id || notComments.has(a.subtype ?? '') || !a.rect || a.rect.length < 4) continue
		const answered = a.inReplyTo ? byId.get(a.inReplyTo) : undefined
		const at = (answered?.rect && answered.rect.length >= 4 ? answered.rect : a.rect) as number[]
		const order = answered ? (replies.get(answered.id!) ?? 0) + 1 : 0
		if (answered) replies.set(answered.id!, order)
		const author = a.titleObj?.str?.trim()
		const color = hex(a.color)
		notes.push({ id: `pdf:${a.id}`, page, rect: [at[0], at[1], at[2], at[3]], text, order, annotation: a.id, ...(author ? { author } : {}), ...(color ? { color } : {}) })
	}
	return notes
}
