/** What the PDF view's controls do; the view supplies these. */
export interface PdfControlActions {
	/** Moves the view to a 1-based page. */
	goTo(page: number): void
	/** Searches the PDF (an empty query clears the matches). */
	search(query: string): void
	/** Moves to the next (1) or previous (-1) match. */
	step(by: 1 | -1): void
	/** The find bar closed: matches are cleared. */
	findClosed(): void
}

/**
 * The state of the PDF view's controls at the top of the editor: the page field (`3 / 24`) and find. The
 * view updates it; `PdfControls.svelte` shows it.
 */
export class PdfControls {
	/** The page in view, 1-based. */
	page = $state(1)
	pages = $state(0)
	findOpen = $state(false)
	query = $state('')
	/** Matches found so far. */
	matches = $state(0)
	/** The current match's index, or -1. */
	current = $state(-1)
	/** Still reading pages for matches. */
	searching = $state(false)
	/** Bumped to move the focus into the find field. */
	focusFind = $state(0)
	/** Bumped when the pages' paper may have changed (mode, theme, layout): elements re-read `paperAt` then. */
	paper = $state(0)

	constructor(public actions: PdfControlActions) {}

	/** Opens find (or focuses its field when open), as Ctrl/Cmd+F does. */
	openFind(): void {
		this.findOpen = true
		this.focusFind++
	}

	closeFind(): void {
		this.findOpen = false
		this.actions.findClosed()
	}
}
