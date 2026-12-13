/*
	──────────────────────────────
	      The Notes tab's list
	──────────────────────────────
	Every note in reading order (page, then top to bottom), ours first and the PDF's own after under
	*From the PDF*, narrowed by the colour and kind filters. Design → The sidebar, item 4.

	→ NOTE: a colour filter matches the colour without its opacity, so a `yellow/50` highlight is a yellow one.
*/

import { colorNames, parseColor } from '../../../../shared/colors'
import { noteKinds, type NoteKind, type SidebarNote } from './source'

/** What the Notes tab shows. An empty set means "any". */
export interface NotesFilter {
	/** Colour keys (`colorKey`) to show. */
	colors: ReadonlySet<string>
	/** Kinds to show. */
	kinds: ReadonlySet<NoteKind>
}

/** Every note shown. */
export const anyNote: NotesFilter = { colors: new Set(), kinds: new Set() }

/** The Notes tab's two lists. */
export interface NoteGroups {
	/** Ours (the companion note's, and the comments system's). */
	ours: SidebarNote[]
	/** The PDF's own annotations, under *From the PDF*. */
	pdf: SidebarNote[]
}

/** The filters the notes can use: only colours and kinds some note has, in a steady order. */
export interface NoteFacets {
	/** Colour keys: theme colour names in the palette's order, then hex codes sorted. */
	colors: string[]
	/** Kinds, in `noteKinds` order. */
	kinds: NoteKind[]
}

/** A note colour as the filter compares it: without opacity, lower case; null for none. */
export function colorKey(color: string | undefined): string | null {
	if (!color) return null
	const base = parseColor(color.trim()).base.toLowerCase()
	return base && base !== 'none' ? base : null
}

/** Reading order: page, then top to bottom, then kind and id so equal places keep a steady order. */
export function compareNotes(a: SidebarNote, b: SidebarNote): number {
	return a.page - b.page || a.top - b.top || noteKinds.indexOf(a.kind) - noteKinds.indexOf(b.kind) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

/** Whether a note passes the filter. */
export function matchesFilter(note: SidebarNote, filter: NotesFilter): boolean {
	if (filter.kinds.size && !filter.kinds.has(note.kind)) return false
	if (!filter.colors.size) return true
	const key = colorKey(note.color)
	return key !== null && filter.colors.has(key)
}

/**
 * The notes to show, filtered and in reading order, split into ours and the PDF's own.
 * @param lists - the view's notes and each provider's; ids repeated across lists are shown once (the first)
 */
export function groupNotes(lists: readonly (readonly SidebarNote[])[], filter: NotesFilter = anyNote): NoteGroups {
	const seen = new Set<string>()
	const shown: SidebarNote[] = []
	for (const list of lists)
		for (const note of list) {
			if (seen.has(note.id)) continue
			seen.add(note.id)
			if (matchesFilter(note, filter)) shown.push(note)
		}
	shown.sort(compareNotes)
	return { ours: shown.filter((note) => note.origin !== 'pdf'), pdf: shown.filter((note) => note.origin === 'pdf') }
}

/** What each kind of note is called: one of them, and several (the kind filter's buttons). */
export const kindNames: Record<NoteKind, { one: string; many: string }> = {
	highlight: { one: 'Highlight', many: 'Highlights' },
	quote: { one: 'Quote', many: 'Quotes' },
	drawing: { one: 'Drawing', many: 'Drawings' },
	bookmark: { one: 'Bookmark', many: 'Bookmarks' },
	cover: { one: 'Cleared area', many: 'Cleared areas' },
	comment: { one: 'Comment', many: 'Comments' }
}

/** The colours and kinds present among the notes, for the filter's buttons. */
export function noteFacets(lists: readonly (readonly SidebarNote[])[]): NoteFacets {
	const colors = new Set<string>()
	const kinds = new Set<NoteKind>()
	for (const list of lists)
		for (const note of list) {
			kinds.add(note.kind)
			const key = colorKey(note.color)
			if (key) colors.add(key)
		}
	const named = colorNames.filter((name) => colors.has(name))
	const others = [...colors].filter((key) => !(colorNames as readonly string[]).includes(key)).sort()
	return { colors: [...named, ...others], kinds: noteKinds.filter((kind) => kinds.has(kind)) }
}

/**
 * The filter with one value switched on or off.
 * @example toggleFilter(anyNote, 'kinds', 'highlight').kinds // Set { 'highlight' }
 */
export function toggleFilter<K extends keyof NotesFilter>(filter: NotesFilter, key: K, value: NotesFilter[K] extends ReadonlySet<infer V> ? V : never): NotesFilter {
	const next = new Set(filter[key] as ReadonlySet<unknown>)
	if (next.has(value)) next.delete(value)
	else next.add(value)
	return { ...filter, [key]: next }
}
