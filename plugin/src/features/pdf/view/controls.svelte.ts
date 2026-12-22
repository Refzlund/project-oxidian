import type { CompanionStore } from '../store/companion-store.svelte'

/** What the read-only notice follows of the open PDF's annotations (`CompanionStore`). */
export type ReadOnlySource = Pick<CompanionStore, 'status' | 'notesMissing' | 'retry'> & Partial<Pick<CompanionStore, 'reader'>>

/** The read-only notice above the pages: what it says, and whether it offers *Try again*. */
export interface ReadOnlyNotice {
	/** The sentence shown: why changes are refused, and until when. */
	text: string
	/** *Try again* is offered: some notes couldn't be downloaded, and asking again may bring them. */
	retry: boolean
}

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
	/** Tells the person something (a notice). */
	say(message: string): void
}

/**
 * The state of the PDF view's controls at the top of the editor: the page field (`3 / 24`), the zoom, find,
 * *Back* after zoom to area, *Show originals*, and the read-only notice, which follows the open PDF's
 * annotations (`store`) and says why they can't be changed. The view updates it; `PdfControls.svelte` and
 * `PdfZoomLabel.svelte` show it.
 */
export class PdfControls {
	/** The page in view, 1-based. */
	page = $state(1)
	pages = $state(0)
	/** The PDF's own page labels (`own/labels.ts`): the page field shows and takes them; null for none. */
	labels: readonly string[] | null = $state.raw(null)
	#zoom = $state(1)
	/** The zoom changed less than `zoomShownFor` ago: a phone, which has no zoom label, shows it meanwhile. */
	zoomChanging = $state(false)
	/** How long the zoom is shown after it last changed, in ms. */
	zoomShownFor = 1200
	#zoomTimer: ReturnType<typeof setTimeout> | undefined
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
	/** The open PDF's annotations, while a PDF is open: what the read-only notice follows. */
	store: ReadOnlySource | null = $state.raw(null)
	/** The annotations can't be changed: they wait for the PDF they belong to, or for the notes (`notesMissing`). */
	waiting = $derived(this.store?.status === 'waiting')
	/** Some of the notes holding the annotations aren't on this device yet (sync keeps them on demand). */
	notesMissing = $derived(this.store?.notesMissing ?? false)
	/** What the notice above the pages says while the annotations can't be changed; null while they can. */
	readOnly: ReadOnlyNotice | null = $derived(
		this.notesMissing
			? { text: 'Some notes holding this PDF’s annotations aren’t on this device yet (sync keeps them on demand). Until they’re downloaded, annotations can’t be changed.', retry: true }
			: this.waiting
				? { text: 'Waiting for the new version of this PDF. Until it’s here, annotations can’t be changed.', retry: false }
				: null
	)
	/** Why the companion note couldn't be saved (the store tries again); null while saving works. */
	saveError: string | null = $state(null)

	constructor(public actions: PdfControlActions) {}

	/** The zoom as people count it: 1 is actual size. */
	get zoom(): number {
		return this.#zoom
	}

	/**
	 * Sets the zoom; a different one is `zoomChanging` until `zoomShownFor` passes with no other. (The view sets
	 * it on every move of the camera, a pan too, which leaves it as it was.)
	 */
	set zoom(value: number) {
		if (value === this.#zoom) return
		this.#zoom = value
		this.zoomChanging = true
		clearTimeout(this.#zoomTimer)
		this.#zoomTimer = setTimeout(() => (this.zoomChanging = false), this.zoomShownFor)
	}

	/** Opens find (or focuses its field when open), as Ctrl/Cmd+F does. */
	openFind(): void {
		this.findOpen = true
		this.focusFind++
	}

	closeFind(): void {
		this.findOpen = false
		this.actions.findClosed()
	}

	/** What a change refused while the annotations can't be changed says: why, as the notice above the pages does. */
	get refusal(): string {
		if (this.store?.reader) return 'You can only read the annotations of this PDF, so they can’t be changed here.'
		if (this.notesMissing) return 'These annotations can’t be changed until all the notes holding them are on this device (sync keeps them on demand). Choose “Try again” above the pages once you’re online.'
		return 'These annotations wait for the new version of this PDF, and can’t be changed until it’s here.'
	}

	/** *Try again*: asks the store for the notes again (it says what came of it); a failure to ask is logged and said. */
	retryNotes(): void {
		this.store?.retry().catch((error: unknown) => {
			console.error('[Oxidian] PDFs: the notes couldn’t be asked for again', error)
			this.actions.say(`The notes couldn’t be asked for again: ${error instanceof Error ? error.message : String(error)}`)
		})
	}
}
