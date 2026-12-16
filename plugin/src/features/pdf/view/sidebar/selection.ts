/*
	──────────────────────────────
	      Selecting pages
	──────────────────────────────
	The Pages tab's multi-select, as file lists do it: a click selects one page, Ctrl/Cmd-click adds or
	removes one, Shift-click selects the run from the last page clicked (the anchor), and Ctrl/Cmd+Shift-click
	adds that run to what was selected. The menu's items act on the selection.

	→ KEY: `pages` is always sorted and without repeats, so items such as *Extract* get pages in reading order
	  whichever way they were picked.
*/

/** Which pages are selected, and where a Shift-click's run starts. */
export interface PageSelection {
	/** The selected pages, 1-based, sorted, no repeats. */
	readonly pages: readonly number[]
	/** The page a Shift-click runs from: the last one clicked without Shift. Null before any click. */
	readonly anchor: number | null
}

/** Which modifier keys a click carried, read as what they do. */
export interface SelectModifiers {
	/** Shift: select a run from the anchor. */
	range?: boolean
	/** Ctrl (Cmd on macOS): add to or take from the selection instead of replacing it. */
	toggle?: boolean
}

/** Nothing selected. */
export const noSelection: PageSelection = { pages: [], anchor: null }

/** The pages from `a` to `b`, in either order, as a sorted list. */
const run = (a: number, b: number): number[] => {
	const low = Math.min(a, b)
	return Array.from({ length: Math.abs(a - b) + 1 }, (_, i) => low + i)
}

/** A sorted list without repeats. */
const sortedUnique = (pages: Iterable<number>): number[] => [...new Set(pages)].sort((a, b) => a - b)

/**
 * The selection after clicking a page.
 * @param page - the page clicked, 1-based
 * @example select(noSelection, 3, {}) // { pages: [3], anchor: 3 }
 * @example select({ pages: [3], anchor: 3 }, 6, { range: true }) // { pages: [3, 4, 5, 6], anchor: 3 }
 */
export function select(selection: PageSelection, page: number, modifiers: SelectModifiers = {}): PageSelection {
	const { range, toggle } = modifiers
	if (range && selection.anchor !== null) {
		const span = run(selection.anchor, page)
		// The anchor stays, so a second Shift-click redraws the run from the same place.
		return { pages: toggle ? sortedUnique([...selection.pages, ...span]) : span, anchor: selection.anchor }
	}
	if (toggle) {
		const has = selection.pages.includes(page)
		return { pages: has ? selection.pages.filter((p) => p !== page) : sortedUnique([...selection.pages, page]), anchor: page }
	}
	return { pages: [page], anchor: page }
}

/**
 * The selection after moving the keyboard focus to a page: Shift grows the run from the anchor (from `from`,
 * the page the focus left, when there is none yet); without Shift the selection stays and the anchor moves
 * to the focus, so the next Shift+arrow runs from where the person is.
 * @param from - the page the focus was on
 * @param to - the page it moved to
 */
export function focusSelect(selection: PageSelection, from: number, to: number, range: boolean): PageSelection {
	if (!range) return selection.anchor === to ? selection : { pages: selection.pages, anchor: to }
	const anchored = selection.anchor === null ? { pages: selection.pages, anchor: from } : selection
	return select(anchored, to, { range: true })
}

/**
 * The selection a right-click (or long-press) acts on: the selection when the page is in it, so a menu over
 * several selected pages acts on all of them; otherwise that page alone.
 */
export function selectForMenu(selection: PageSelection, page: number): PageSelection {
	return selection.pages.includes(page) ? selection : { pages: [page], anchor: page }
}

/**
 * The selection with pages that no longer exist dropped, after pages were deleted. The anchor goes too when
 * its page did.
 * @param pageCount - how many pages the PDF has now
 */
export function clampSelection(selection: PageSelection, pageCount: number): PageSelection {
	const pages = selection.pages.filter((p) => p >= 1 && p <= pageCount)
	const anchor = selection.anchor !== null && selection.anchor >= 1 && selection.anchor <= pageCount ? selection.anchor : null
	if (pages.length === selection.pages.length && anchor === selection.anchor) return selection
	return { pages, anchor }
}

/**
 * Where a key moves the keyboard focus in the page list, or null for a key that doesn't move it.
 * @param focus - the page with the focus, 1-based
 * @param pageStep - how many pages PageUp/PageDown move (about a screenful)
 */
export function moveFocus(key: string, focus: number, pageCount: number, pageStep: number): number | null {
	const clamp = (page: number) => Math.max(1, Math.min(pageCount, page))
	switch (key) {
		case 'ArrowDown':
			return clamp(focus + 1)
		case 'ArrowUp':
			return clamp(focus - 1)
		case 'PageDown':
			return clamp(focus + Math.max(1, pageStep))
		case 'PageUp':
			return clamp(focus - Math.max(1, pageStep))
		case 'Home':
			return 1
		case 'End':
			return Math.max(1, pageCount)
		default:
			return null
	}
}
