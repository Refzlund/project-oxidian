/*
	──────────────────────────────
	   What the sidebar reads
	──────────────────────────────
	The PDF view implements `SidebarSource`; `PdfSidebar.svelte` only reads it and calls it, so the sidebar
	knows nothing of PDF.js, the companion note or the drawing session. Design → The sidebar.

	→ KEY: the members marked *reactive* are read inside Svelte effects and deriveds. The view must back them
	  with `$state` (a class with `$state` fields, or getters over one), or the sidebar won't see them change.
	→ NOTE: later tasks add page-menu items, tabs and note lists through `SidebarRegistry`
	  (`registry.svelte.ts`), never by editing the sidebar.
*/

import type { PdfTarget } from '../../core/types'
import type { SidebarRegistry } from './registry.svelte'

/** One entry of the PDF's table of contents, with its destination already resolved by the view. */
export interface OutlineItem {
	/** The heading as the PDF names it. */
	title: string
	/** The page it goes to, 1-based; null when its destination can't be resolved (or it is a web link). */
	page: number | null
	/** User-space height on that page to bring to the top (PDF points from the page's bottom), when known. */
	y?: number
	/** A web address, for entries that link out instead of into the PDF. */
	url?: string
	/** Its sub-headings. */
	items: OutlineItem[]
}

/** A bookmark as the Bookmarks tab lists it, in its stored order. */
export interface SidebarBookmark {
	/** The annotation's id in the companion note. */
	id: string
	name: string
	/** 1-based page. */
	page: number
	/** User-space height on the page it goes to. */
	y?: number
}

/**
 * What a note is, for the Notes tab's kind filter. `comment` comes from the comments provider (the shared
 * comments system), or from the PDF's own pop-up notes under *From the PDF*.
 */
export const noteKinds = ['highlight', 'quote', 'drawing', 'bookmark', 'cover', 'comment'] as const
export type NoteKind = (typeof noteKinds)[number]

/** One entry of the Notes tab. */
export interface SidebarNote {
	/** Unique among all notes the tab shows (providers prefix theirs). */
	id: string
	kind: NoteKind
	/** 1-based page. */
	page: number
	/**
	 * Where on the page it starts, from 0 at the top to 1 at the bottom: notes sort by page, then this, so
	 * they read in the order of the page.
	 */
	top: number
	/** A colour name (`shared/colors.ts`) or `#rrggbb`, with an optional `/opacity`; absent for colourless. */
	color?: string
	/** What it says: the highlighted words, the comment, the bookmark's name, a drawing's text. May be empty. */
	text: string
	/** Ours (the companion note, comments) or the PDF's own annotations (*From the PDF*). */
	origin: 'oxidian' | 'pdf'
	/** Where a link to it points (`{ page: 3, id: 'h1' }`), for *Copy all as Markdown*. */
	target: PdfTarget
	/** Who wrote it, when known (comments, the PDF's own annotations). */
	author?: string
}

/**
 * Why a note needs a look: its page was deleted or its words weren't found again (*Couldn't place*), or it was
 * placed only approximately when the PDF changed (*Check this*).
 */
export type ProblemReason = 'page-deleted' | 'not-found' | 'check'

/** A note listed under *Couldn't place* or *Check this* in the Notes tab. */
export interface ProblemNote extends SidebarNote {
	/** Which list, and why. For *Couldn't place*, `page` is the page it was last on, in the numbering of then. */
	reason: ProblemReason
	/** It has words of the PDF's text to search for again (a highlight or quote, not a drawing or bookmark). */
	searchable: boolean
}

/**
 * The notes that need a look, and what can be done with them (design → When the PDF itself changes: nothing
 * is moved silently). A view without them leaves `SidebarSource.problems` out, and the tab shows neither list.
 */
export interface SidebarProblems {
	/** *Reactive.* Notes not on any page: their page was deleted, or their words weren't found again. */
	readonly couldntPlace: readonly ProblemNote[]
	/** *Reactive.* Notes placed only approximately; `goToNote` shows where. */
	readonly checkThis: readonly ProblemNote[]
	/** Moves the view to the page a *Couldn't place* note was on, or to where that page was. */
	goToOldPage(note: ProblemNote): void
	/** Searches a note's words again in the PDF as it is now, places it where found and goes there; says when not found. */
	searchAgain(note: ProblemNote): Promise<void>
	/** Confirms a *Check this* note where it is (*It's right*): it leaves the list. */
	confirm(note: ProblemNote): void
	/** Deletes the annotation from the companion note. */
	remove(note: ProblemNote): void
}

/** A set of notes from elsewhere, such as the comments system, shown in the Notes tab with the view's own. */
export interface NotesProvider {
	/** Unique among providers. */
	id: string
	/** *Reactive.* Its notes, in any order. */
	readonly notes: readonly SidebarNote[]
}

/**
 * The PDF view, as its sidebar sees it. Members marked *reactive* must be backed by `$state`.
 */
export interface SidebarSource {
	/** *Reactive.* How many pages the PDF has. */
	readonly pageCount: number
	/** *Reactive.* The page in view, 1-based: outlined in the Pages tab and kept scrolled into sight. */
	readonly currentPage: number
	/**
	 * The page's label for its badge (`iv`, `A-3`), from the PDF's page labels; absent or undefined → its number.
	 */
	pageLabel?(page: number): string | undefined
	/**
	 * A page's height over its width, as shown (rotation included), before its thumbnail is drawn; the list
	 * lays out every row from it. May read `$state` (the view learns sizes as pages load).
	 */
	pageAspect(page: number): number
	/**
	 * *Reactive.* A value that changes whenever the page's thumbnail must be drawn again (the theme or paper
	 * mode changed, an annotation on that page changed). Thumbnails are cached under it.
	 */
	thumbnailVersion(page: number): string | number
	/**
	 * Draws a page's thumbnail into `canvas`: the page and a small drawing of its annotations. The view sizes
	 * the canvas (`cssWidth` times the device pixel ratio) and may draw at a lower resolution on phones.
	 * @param cssWidth - the width the thumbnail is shown at, in CSS pixels
	 * @throws when the page can't be drawn; the sidebar logs it and shows an empty thumbnail
	 */
	renderThumbnail(page: number, canvas: HTMLCanvasElement, cssWidth: number): Promise<void>
	/** Moves the view to a page, and to a user-space height on it when given. */
	goTo(page: number, y?: number): void
	/** The PDF's table of contents, destinations resolved; `[]` when it has none. Read once per open tab. */
	outline(): Promise<OutlineItem[]>

	/** *Reactive.* The bookmarks, in their stored order. */
	readonly bookmarks: readonly SidebarBookmark[]
	/**
	 * Adds a bookmark, named after the nearest outline heading (as `Ctrl/Cmd+Shift+B` does).
	 * @param page - the page to bookmark at its top; omitted → the current page at the height in view
	 */
	addBookmark(page?: number): void
	renameBookmark(id: string, name: string): void
	/** Stores a new order. `ids` holds every bookmark's id, in the new order. */
	reorderBookmarks(ids: readonly string[]): void
	removeBookmark(id: string): void

	/** *Reactive.* The view's own notes (highlights, quotes, drawings, bookmarks, covers, the PDF's own annotations). */
	readonly notes: readonly SidebarNote[]
	/** Moves the view to a note and points it out. */
	goToNote(note: SidebarNote): void
	/** *Couldn't place* and *Check this*, listed first in the Notes tab; absent → neither list is shown. */
	readonly problems?: SidebarProblems
	/** The PDF as links name it (`Paper.pdf`, or a path when the name isn't unique), for *Copy all as Markdown*. */
	readonly linkpath: string
	/** A note's source label for its link (`*Paper*, p. 3`, from the *Link and quote formats* setting). */
	sourceLabel(page: number): string

	/** Page-menu items, extra tabs and note providers that other features add. */
	readonly registry: SidebarRegistry
}
