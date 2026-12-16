import type { CommentElement, DrawingElement } from '@oxidian/drawing/model'

/*
	──────────────────────────────
	      PDF annotation types
	──────────────────────────────
	The shapes shared by every part of the PDF feature (see `Docs/PDFs (design).md`): what a companion
	note stores, how a place on a page is written, and what a link to a PDF says. Pure types and tiny
	helpers only; no Obsidian, no PDF.js.

	→ KEY: every stored coordinate is the page's own PDF *user space*: points, y up, before `/Rotate`, with no
	  offset for the media or crop box. Crops and rotations never rewrite a stored annotation.
	→ GOTCHA: drawing elements (strokes, shapes, text boxes) keep the drawing engine's own fields, but their
	  `x`/`y` (and their points, which are relative to `x`/`y`) are in user space and y grows UP there. The
	  PDF view flips them into the editor's y-down canvas when it loads and back when it saves
	  (`core/coords.ts`), so the editor never sees user space.
*/

/** A 1-based page number, as people and links count pages. */
export type PageNumber = number

/** A rectangle in a page's user space: left, bottom, right, top (PDF++'s `rect=` order). */
export type UserRect = [left: number, bottom: number, right: number, top: number]

/** A point in a page's user space. */
export interface UserPoint {
	/** Points from user-space origin, rightwards. */
	x: number
	/** Points from user-space origin, upwards. */
	y: number
}

/** The boxes and turn of one page, as read from the PDF (never stored in the companion note). */
export interface PageGeometry {
	/** The page's media box in user space. */
	mediaBox: UserRect
	/** The visible box (crop box, defaulting to the media box). */
	cropBox: UserRect
	/** `/Rotate`: the clockwise quarter turns for display, in degrees. */
	rotate: 0 | 90 | 180 | 270
}

/** Who a version of the page numbering belongs to: each page tool that renumbers records one. */
export interface PageRemap {
	/** Unique id of this remap. */
	id: string
	/** The `pageMap` version it was applied to. */
	from: number
	/** The `pageMap` version it produced (`from + 1`). */
	to: number
	/** For each old page (index 0 = page 1), its new page number, or null when the page was deleted. */
	pages: (PageNumber | null)[]
	/** SHA-256 (hex) of the PDF this remap produced. */
	sha256: string
	/**
	 * SHA-256 (hex) of the PDF it was applied to, when known. A device still holding that PDF (the note synced
	 * first) then waits for the new one instead of taking it for a changed PDF and re-placing by quote.
	 */
	fromSha256?: string
	/**
	 * Set when no page tool made it: the PDF itself changed and annotations were re-placed by their quotes, the
	 * table being the page shift they revealed. Recorded so every device knows the old PDF is behind.
	 */
	replaced?: true
}

/** A PDF's own page labels as its companion note keeps them (`CompanionHeader.pageLabels`). */
export interface StoredPageLabels {
	/** SHA-256 (hex) of the PDF they were read from. */
	sha256?: string
	/** One per page (index 0 = page 1); `''` for a page without one. */
	labels: string[]
}

/** The first line of an `oxidian-pdf` block. */
export interface CompanionHeader {
	version: 1
	/** SHA-256 (hex) of the PDF the annotations were last placed against. */
	sha256?: string
	/** Size in bytes of that PDF. */
	size?: number
	/** The PDF's page count then. */
	pages?: number
	/** The current page-numbering version; 0 before any page tool ran. */
	pageMap: number
	/** Every remap applied so far, oldest first. */
	remaps: PageRemap[]
	/** Crop boxes as they were before a crop, by page, so *Remove crop* can restore them. */
	crops?: Record<string, UserRect>
	/** *Room to write*: extra margin right of each page as displayed, as a share of the page width (0, 0.5, 1). */
	roomToWrite?: number
	/**
	 * The PDF's own page labels (`own/labels.ts`), as a view read them, so links show them without opening the
	 * PDF; absent when it has none. Valid only while `sha256` is the header's own: read from another PDF, they
	 * say nothing about this one. Written only when they change; read from the note, so untrusted.
	 */
	pageLabels?: StoredPageLabels
	/**
	 * How this PDF's pages look on every device (`theme`, `original` or `sepia`, `render/paper.ts`), over the
	 * settings' default; chosen in the view's display menu. Read from the note, so untrusted: `chosenLook` keeps
	 * only a known look.
	 */
	look?: string
	/** Unknown fields from newer versions are kept. */
	[key: string]: unknown
}

/**
 * Why an annotation couldn't be placed on a page: its page was deleted by a page tool (`page-deleted`), or its
 * quote wasn't found again in a changed PDF (`not-found`). Listed under *Couldn't place*; never drawn on a page.
 */
export type UnplacedReason = 'page-deleted' | 'not-found'

/** What every stored annotation has. */
export interface AnnotationBase {
	id: string
	/** The page it belongs to, in the numbering of `map`. */
	page: PageNumber
	/** The `pageMap` version `page` is counted in. `page` and `map` always merge as one field. */
	map: number
	/**
	 * Set when it couldn't be placed. `page` and `map` then stay as they were when it was last placed, and the
	 * annotation lives in `Companion.unplaced`, not `Companion.annotations`. (Drawing elements carry it too.)
	 */
	unplaced?: UnplacedReason
	/** Unknown fields from newer versions are kept. */
	[key: string]: unknown
}

/** A quote of the page's text, found again by its words when the PDF changes (W3C TextQuoteSelector). */
export interface TextQuote {
	exact: string
	prefix: string
	suffix: string
}

export type TextMarkStyle = 'highlight' | 'underline' | 'strike' | 'squiggly'

/** A highlight (or underline, strikethrough, squiggle) on the page's text. */
export interface HighlightAnnotation extends AnnotationBase {
	type: 'highlight'
	style?: TextMarkStyle
	/** A colour name (`shared/colors.ts`) or `#rrggbb`. */
	color: string
	/** One rectangle per line of text, in user space. */
	quads: UserRect[]
	quote: TextQuote
	/** Obsidian's `selection=` numbers when written: begin span, begin offset, end span, end offset. */
	selection?: [number, number, number, number]
	/** Set when it was re-placed by fuzzy matching and needs a look (*Check this*). */
	unverified?: boolean
	/**
	 * Set on a highlight made to hold a comment (`color: 'none'`): the thread it was made for. Every page of a
	 * comment on text across pages has one, so all of them go with the comment (`isCommentMark`).
	 */
	comment?: string
}

/** A passage someone copied as a quote: invisible unless quoted passages are shown. */
export interface QuoteAnnotation extends AnnotationBase {
	type: 'quote'
	quads: UserRect[]
	quote: TextQuote
	selection?: [number, number, number, number]
	unverified?: boolean
	/**
	 * For a passage running over pages, on its later pages' anchors: the id of the anchor on its first page,
	 * which links point at (so these show as quoted when that one is).
	 */
	continues?: string
}

/** A bookmark at a height on a page. */
export interface BookmarkAnnotation extends AnnotationBase {
	type: 'bookmark'
	name: string
	/** User-space height on the page the view scrolls to. */
	y: number
	/** Its place in the list (smaller first). */
	order?: number
}

/** A cleared area: drawn in the paper's colour, the original kept underneath. */
export interface CoverAnnotation extends AnnotationBase {
	type: 'cover'
	rect: UserRect
	/** The paper colour sampled when it was made (`#rrggbb`), for Original mode. */
	paper: string
}

/** An area (or text) marked for redaction; applied only in a redacted copy. */
export interface RedactionAnnotation extends AnnotationBase {
	type: 'redaction'
	rects: UserRect[]
	/** The box colour in the copy (`#rrggbb`), black by default. */
	color?: string
	/** A label drawn in the box in the copy. */
	label?: string
	/** The text it covered when made from a selection or a search, for the copy's leak check. */
	text?: string
}

/** A value typed into one of the PDF's own form fields. */
export interface FieldAnnotation extends AnnotationBase {
	type: 'field'
	/** The field's full name in the PDF. */
	name: string
	value: string | boolean | string[]
}

/** A drawing-engine element (stroke, shape, line, text box, image) pinned to a page, in user space. */
export type InkAnnotation = Exclude<DrawingElement, CommentElement> & { page: PageNumber; map: number }

/**
 * A comment's pin (the drawing `comment` element) on a page: `x`/`y` in that page's user space, `w`/`h` 0, the
 * thread's id, and `on` naming what it's on (a highlight, a shape, a text box) with where on it. The thread's
 * messages live in the shared comments system's `<!-- oxidian-comments -->` section of the note, never here
 * (`features/comments/hosts/pdf-pins.ts`). A PDF kind, so nothing reads it as ink.
 */
export type CommentAnnotation = CommentElement & { page: PageNumber; map: number }

/** Every kind of stored annotation. */
export type Annotation =
	| HighlightAnnotation
	| QuoteAnnotation
	| BookmarkAnnotation
	| CoverAnnotation
	| RedactionAnnotation
	| FieldAnnotation
	| CommentAnnotation
	| InkAnnotation

/**
 * The annotation kinds that are the PDF feature's own (everything else is a drawing element).
 * → NOTE: a comment's THREAD isn't stored here: it belongs to the shared comments system, which keeps its own
 *   `<!-- oxidian-comments -->` section in the note. Only its pin is (`comment`, with a `thread`); a `comment`
 *   line left from before comments moved (no `thread`) doesn't pass its kind's check, so it is kept as a broken line.
 */
export const pdfKinds = ['highlight', 'quote', 'bookmark', 'cover', 'redaction', 'field', 'comment'] as const
export type PdfKind = (typeof pdfKinds)[number]

/** Whether an annotation is one of the PDF feature's own kinds rather than a drawing element. */
export const isPdfKind = (a: { type: unknown }): a is Exclude<Annotation, InkAnnotation> => (pdfKinds as readonly unknown[]).includes(a.type)

/**
 * Whether a highlight only holds a comment's place: text commented on, made a highlight with no colour
 * (`color: 'none'`). The comments layer alone draws it (a faint tint); every other reader leaves it out: the
 * page, thumbnails, embeds, the Notes tab, the text section, *PDF to Markdown*, arrows and copies.
 */
export const isCommentMark = (a: { type: unknown; color?: unknown }): boolean => a.type === 'highlight' && a.color === 'none'

/** A highlight as people see it: any but a comment's (`isCommentMark`). */
export const isShownHighlight = (a: Annotation): a is HighlightAnnotation => a.type === 'highlight' && !isCommentMark(a)

/** A parsed companion note block. */
export interface Companion {
	header: CompanionHeader
	/** The annotations placed on pages: everything the view draws. */
	annotations: Annotation[]
	/**
	 * *Couldn't place*: annotations whose page was deleted or whose quote is gone, each with `unplaced` set.
	 * Kept in the note (one line each, like the rest) so nothing is ever dropped; the Notes tab lists them.
	 */
	unplaced?: Annotation[]
	/** Lines that didn't parse, written back as they were. */
	broken: string[]
}

/** The kinds an embed can show (`&annotations=`). */
export const embedLayers = ['highlights', 'ink', 'shapes', 'text', 'comments', 'bookmarks', 'covers'] as const
export type EmbedLayer = (typeof embedLayers)[number]

/** The kinds of embed, each with its own default layers (design → Rectangles, pages and page ranges). */
export const embedKinds = ['region', 'page', 'range', 'whole'] as const
export type EmbedKind = (typeof embedKinds)[number]

/** The layers each kind of embed shows when its link doesn't say: a comma list of layers, or `none`. */
export type EmbedLayerDefaults = Record<EmbedKind, string>

/** What a link to a PDF says (its subpath, parsed). Every field is optional; unknown parameters are kept. */
export interface PdfTarget {
	/** One page, or the first of a range. */
	page?: PageNumber
	/** Pages for a range or list embed (`3-5`, `3,5,9-11`), in order; set only when there is more than one. */
	pages?: PageNumber[]
	/** Obsidian's text-layer selection: begin span, begin offset, end span, end offset. */
	selection?: [number, number, number, number]
	/** A rectangle in user space (PDF++'s order). */
	rect?: UserRect
	/** An annotation in the companion note (Oxidian's own). */
	id?: string
	/** Obsidian's `annotation=` (an annotation of the PDF's own). */
	annotation?: string
	/** Obsidian's `offset=left,top,zoom`. */
	offset?: [number, number, number?]
	/** Embed height in pixels (Obsidian's own `height=`). */
	height?: number
	/** Which layers an embed shows; undefined for the setting's default, `[]` for none. */
	annotations?: EmbedLayer[]
	/** PDF++'s `color=`: read and kept, never used. */
	color?: string
	/** Parameters this version doesn't know, in order, written back as they were. */
	unknown?: [string, string][]
}
