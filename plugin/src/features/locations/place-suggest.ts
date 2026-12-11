import { AbstractInputSuggest, setIcon, type App } from 'obsidian'
import { displayAddress } from './geo'
import { linkQuery, type NoteLocationSuggestion } from './note-locations'
import { searchCredits, type PlaceSearch, type PlaceSuggestion } from './search'

/** How long typing must pause before searching, so a search isn't sent on every keystroke. */
const pauseMs = 400

export type LocationSuggestion = PlaceSuggestion | NoteLocationSuggestion

const isNote = (s: LocationSuggestion): s is NoteLocationSuggestion => 'kind' in s && s.kind === 'note'

/**
 * Address suggestions under a text field. The Danish address register and Google follow the typing
 * (after a pause); OpenStreetMap is only searched when asked for (`searchNow`, on Enter or the search
 * button). Text starting with `[[` lists notes that have a location instead.
 */
export class PlaceSuggest extends AbstractInputSuggest<LocationSuggestion> {
	#timer: number | null = null
	#waiting: ((suggestions: LocationSuggestion[]) => void)[] = []
	#latest = 0
	/** The text asked to be searched (OpenStreetMap), until it is typed over. */
	#requested: string | null = null
	/** The suggestions last handed out, to put the services' credits under the last one. */
	#shown: LocationSuggestion[] = []
	#picked = false

	constructor(
		app: App,
		private readonly field: HTMLInputElement,
		private readonly places: PlaceSearch,
		private readonly onPick: (suggestion: PlaceSuggestion) => void,
		private readonly onError: (message: string | null) => void,
		/** False for text that needn't be searched, e.g. the saved address when the field gets focus. */
		private readonly shouldSearch: (query: string) => boolean = () => true,
		/** The notes with a location whose name or alias contains the text. */
		private readonly notes: (query: string) => NoteLocationSuggestion[] = () => [],
		private readonly onPickNote: (suggestion: NoteLocationSuggestion) => void = () => {}
	) {
		super(app, field)
		this.limit = 12
	}

	/** Searches the field's text now, including the services searched only on request. */
	searchNow() {
		this.#requested = this.field.value.trim()
		// Obsidian asks for suggestions when the field changes.
		this.field.dispatchEvent(new Event('input'))
	}

	/** The text last searched on request, if the field still shows it. */
	get searchedText() {
		return this.#requested
	}

	/**
	 * Every call waits (for the pause, or the search); all calls still waiting get the newest search's
	 * results (Obsidian itself ignores all but the newest call's answer).
	 */
	protected getSuggestions(query: string): LocationSuggestion[] | Promise<LocationSuggestion[]> {
		if (this.#timer !== null) window.clearTimeout(this.#timer)
		this.#timer = null
		// `[[`: a note with a location, never a search.
		const noteName = linkQuery(query)
		if (noteName !== null) {
			this.#requested = null
			const found = this.shouldSearch(query) ? this.notes(noteName) : []
			this.onError(null)
			this.#settle(found)
			return found
		}
		const text = query.trim()
		if (this.#requested !== text) this.#requested = null
		const requested = this.#requested !== null
		const live = this.places.searchesAsYouType
		const wanted = text.length >= 3 && (requested || (live && this.shouldSearch(query)))
		if (!wanted) {
			this.#settle([])
			return []
		}
		const id = ++this.#latest
		return new Promise((resolve) => {
			this.#waiting.push(resolve)
			this.#timer = window.setTimeout(
				async () => {
					this.#timer = null
					let found: PlaceSuggestion[] = []
					let error: string | null = null
					try {
						found = await this.places.search(text, requested)
					} catch (e) {
						error = e instanceof Error ? e.message : String(e)
					}
					// A newer search started meanwhile: it answers everyone, and reports its own errors.
					if (id !== this.#latest) return
					this.onError(error)
					this.#settle(found)
				},
				requested ? 0 : pauseMs
			)
		})
	}

	/** Answers every call still waiting, and makes any search under way stale. */
	#settle(found: LocationSuggestion[]) {
		this.#latest++
		this.#shown = found
		const waiting = this.#waiting
		this.#waiting = []
		for (const done of waiting) done(found)
	}

	renderSuggestion(suggestion: LocationSuggestion, el: HTMLElement) {
		el.addClass('oxidian-place-suggestion')
		if (isNote(suggestion)) {
			setIcon(el.createSpan({ cls: 'oxidian-place-suggestion-icon' }), 'lucide-file-text')
			const text = el.createDiv({ cls: 'oxidian-place-suggestion-text' })
			text.createDiv({ cls: 'suggestion-title', text: suggestion.title })
			text.createDiv({ cls: 'suggestion-note', text: displayAddress(suggestion.address) })
			return
		}
		setIcon(el.createSpan({ cls: 'oxidian-place-suggestion-icon' }), suggestion.refine ? 'lucide-corner-down-right' : 'lucide-map-pin')
		const text = el.createDiv({ cls: 'oxidian-place-suggestion-text' })
		text.createDiv({ cls: 'suggestion-title', text: suggestion.title })
		if (suggestion.detail) text.createDiv({ cls: 'suggestion-note', text: suggestion.detail })
		if (suggestion === this.#shown.at(-1)) {
			const sources = [...new Set(this.#shown.flatMap((s) => (isNote(s) ? [] : [s.source])))]
			text.createDiv({ cls: 'oxidian-place-credit', text: sources.map((s) => searchCredits[s]).join(' · ') })
		}
	}

	selectSuggestion(suggestion: LocationSuggestion) {
		if (isNote(suggestion)) {
			this.#requested = null
			this.onPickNote(suggestion)
			this.close()
			return
		}
		// A street, not an address yet: fill it in and go on typing (the house number, floor and door).
		if (suggestion.refine) {
			const { text, cursor } = suggestion.refine
			this.field.value = text
			this.field.setSelectionRange(cursor, cursor)
			this.field.dispatchEvent(new Event('input'))
			return
		}
		this.#picked = true
		this.#requested = null
		this.onPick(suggestion)
		this.close()
	}

	close() {
		if (this.#timer !== null) window.clearTimeout(this.#timer)
		this.#timer = null
		this.#settle([])
		// Closed without a pick: Google's next search is a new session.
		if (!this.#picked) this.places.endSession()
		this.#picked = false
		super.close()
	}
}
