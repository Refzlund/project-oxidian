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
	/** Zooms to actual size (100%: 96 dpi, a point being 1/72 inch). */
	actualSize(): void
	/** Opens the zoom menu (fits and steps) at a pointer event, or under the zoom label from the keyboard. */
	zoomMenu(e: MouseEvent): void
	/** Back to the zoom before the last zoom to area. */
	back(): void
	/** Shows or hides what cleared areas cover. */
	showOriginals(on: boolean): void
	/** Asks sync again for the notes that couldn't be downloaded (*Try again*). */
	retryNotes(): void
}

/**
 * The state of the PDF view's controls at the top of the editor: the page field (`3 / 24`), the zoom, find,
 * *Back* after zoom to area, *Show originals*, and the read-only notice. The view updates it;
 * `PdfControls.svelte` and `PdfZoomLabel.svelte` show it.
 */
export class PdfControls {
	/** The page in view, 1-based. */
	page = $state(1)
	pages = $state(0)
	/** The PDF's own page labels (`own/labels.ts`): the page field shows and takes them; null for none. */
	labels: readonly string[] | null = $state.raw(null)
	/** The zoom as people count it: 1 is actual size. */
	zoom = $state(1)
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
	/** Bumped when the pages' paper or places may have changed (mode, theme, layout): elements re-read `paperAt` then. */
	paper = $state(0)
	/** A zoom to area can be gone back from (the *Back* button shows). */
	canGoBack = $state(false)
	/** Some page has cleared areas (the *Show originals* button shows). */
	hasCovers = $state(false)
	/** What cleared areas cover is shown. */
	uncovered = $state(false)
	/** The annotations can't be changed: they wait for the PDF they belong to, or for the notes (`notesMissing`). */
	waiting = $state(false)
	/** Some of the notes holding the annotations aren't on this device yet (sync keeps them on demand). */
	notesMissing = $state(false)
	/** Why the companion note couldn't be saved (the store tries again); null while saving works. */
	saveError: string | null = $state(null)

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
