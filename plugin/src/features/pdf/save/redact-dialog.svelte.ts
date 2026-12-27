import { Notice } from 'obsidian'
import { newId } from '@oxidian/drawing/model'
import { pagesInWords } from '../core/link'
import type { Companion } from '../core/types'
import type { PageText } from '../render/page-text'
import { marksFor, previewLine, searchPages, withMarks, type MatchMark, type RedactSearch, type RedactSearchResult } from './redact-search'
import type { SaveContext } from './save-context'

/*
	──────────────────────────────
	  Redact every match, its state
	──────────────────────────────
	The search the dialog shows as it is typed, and the marks it adds to the companion note. Marks only
	mark: the content is removed in a redacted copy (Docs/PDFs (design).md → Redact).

	→ NOTE: the preview searches a moment after typing stops, with a smaller work budget than marking would
	  need, so a costly pattern says so instead of freezing the dialog.
*/

/** How long after the last keystroke the preview searches (ms). */
const searchDelay = 250

/** The preview's work budget: a pattern that needs more is reported as too costly for this PDF. */
const previewBudget = 5_000_000

export class RedactDialogModel {
	search: RedactSearch = $state({ query: '', mode: 'words', ignoreCase: true })
	/** The colour of each box in the redacted copy (`#rrggbb`). */
	color = $state('#000000')
	/** The label drawn in each box in the redacted copy; none when empty. */
	label = $state('')
	result: RedactSearchResult = $state({ matches: [] })
	/** Why it can't search or mark, in words; null when it can. */
	problem: string | null = $state(null)
	/** The pages' texts, once read. */
	pages: PageText[] | null = $state.raw(null)

	/** The pages with text of their own that are mostly a picture, as far as they were looked at. */
	pictured: number[] = $state.raw([])
	/** Whether some page wasn't looked at for pictures (yet, or because it couldn't be). */
	unlooked = $state(false)

	/** Whether the marks are being made. */
	marking = $state(false)

	#timer: ReturnType<typeof setTimeout> | null = null
	#closed = false

	constructor(
		private ctx: SaveContext,
		private close: () => void
	) {
		if (ctx.redaction) {
			this.color = ctx.redaction.color
			this.label = ctx.redaction.label
		}
	}

	/** Reads every page's text (from the pane showing the PDF). */
	async load(): Promise<void> {
		const texts = this.ctx.store.texts
		if (!texts) {
			this.problem = 'Open the PDF in a pane to search it.'
			return
		}
		try {
			this.pages = await texts.pages()
			// What was typed while the pages were being read.
			if (this.search.query.trim()) this.#run()
			void this.#lookForPictures(this.pages)
		} catch (error) {
			console.error('[Oxidian] PDFs: reading the pages’ text to redact failed', error)
			this.problem = `The PDF’s text couldn’t be read: ${error instanceof Error ? error.message : String(error)}`
		}
	}

	/** Finds the pages whose own text may be only a page number or a stamp on a scan (`pictured`), in the background. */
	async #lookForPictures(pages: readonly PageText[]): Promise<void> {
		if (!this.ctx.mostlyPicture) return
		this.unlooked = true
		let failure: unknown = null
		for (const [i, page] of pages.entries()) {
			// (The others are named already.)
			if (!page.text.trim() || page.recognised) continue
			try {
				if (await this.ctx.mostlyPicture(i + 1)) this.pictured = [...this.pictured, i + 1]
			} catch (error) {
				failure ??= error
			}
			if (this.#closed) return
		}
		if (failure) console.error('[Oxidian] PDFs: pages could not be looked at for pictures before redacting', failure)
		else this.unlooked = false
	}

	/** Changes the search, and searches again a moment later. */
	set(patch: Partial<RedactSearch>) {
		// (What kept the last marks from being made needn't keep the next: only without the pages nothing can be searched.)
		if (this.pages) this.problem = null
		this.search = { ...this.search, ...patch }
		if (this.#timer !== null) clearTimeout(this.#timer)
		this.#timer = setTimeout(() => this.#run(), searchDelay)
	}

	#run() {
		this.#timer = null
		if (!this.pages) return
		const texts = this.pages.map((page) => page.text)
		this.result = searchPages(texts, this.search, previewBudget)
	}

	/** The preview line, or why there is none. */
	get preview(): string {
		if (this.result.error) return this.result.error
		if (this.result.stopped === 'budget') return 'This pattern takes too long on this PDF. Make it more specific.'
		const line = previewLine(this.result.matches)
		return this.result.stopped === 'limit' ? `${line} (stopped at ${this.result.matches.length})` : line
	}

	/**
	 * What the search can't have seen, in words, however many matches it shows: pages with no text (a scan not read, or
	 * not read to its end), pages whose text was recognised, where a word may be misread or missing, and pages that
	 * are mostly a picture, whose own text may be just a page number. Null when there are none.
	 */
	get unsure(): string | null {
		const pages = this.pages ?? []
		const of = (test: (page: PageText) => boolean) => pages.flatMap((page, i) => (test(page) ? [i + 1] : []))
		const textless = of((page) => !page.text.trim())
		const recognised = of((page) => !!page.recognised && !!page.text.trim())
		const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
		const said: string[] = []
		if (textless.length) said.push(`${capital(pagesInWords(textless))} ${textless.length === 1 ? 'has no text, so it wasn’t' : 'have no text, so they weren’t'} searched: anything you see there isn’t marked.`)
		if (recognised.length) said.push(`The text on ${pagesInWords(recognised)} was recognised from a picture, so words may be misread or missing.`)
		const { pictured } = this
		if (pictured.length) said.push(`${capital(pagesInWords(pictured))} ${pictured.length === 1 ? 'is' : 'are'} mostly a picture, so only the text stored with it was searched: words you see in the picture may not be marked.`)
		if (said.length) said.push(`Check ${textless.length + recognised.length + pictured.length === 1 ? 'that page' : 'those pages'} yourself.`)
		// (Said once something is searched for: usually it's known before that.)
		if (this.unlooked && this.search.query.trim()) said.push('Not every page has been checked for pictures, whose words can’t be searched.')
		return said.length ? said.join(' ') : null
	}

	/** Why Mark can't run, in words; null when it can. */
	get blocked(): string | null {
		if (this.problem) return this.problem
		if (this.ctx.store.readOnly) return 'The annotations can’t be changed right now.'
		if (!this.result.matches.length || this.result.stopped === 'budget') return 'Nothing to mark.'
		if (this.marking) return 'Marking…'
		return null
	}

	/** Adds a redaction mark over every match (none twice), or moves one made earlier there, in one change of the companion note. */
	async mark(): Promise<void> {
		// A search still waiting would mark what was typed before the last keystroke.
		if (this.#timer !== null) {
			clearTimeout(this.#timer)
			this.#run()
		}
		if (this.blocked || !this.pages) return
		const { store } = this.ctx
		let made: MatchMark[]
		const map = store.companion.header.pageMap
		this.marking = true
		try {
			made = await marksFor(this.result.matches, this.pages, store.texts, { map, newId, color: this.color, label: this.label.trim() || undefined })
		} catch (error) {
			console.error('[Oxidian] PDFs: marking every match failed', error)
			this.problem = `The matches couldn’t be marked: ${error instanceof Error ? error.message : String(error)}`
			return
		} finally {
			this.marking = false
		}
		if (this.#closed) return
		if (store.companion.header.pageMap !== map) {
			this.problem = 'The PDF’s pages changed meanwhile. Close this, and search again.'
			return
		}
		// (One undo step in the pane, when it has one.)
		const change = this.ctx.changeMarks ?? ((edit: (companion: Companion) => Companion) => store.change(edit))
		const { added, moved, dropped } = withMarks(store.companion.annotations, made)
		if ((added || moved || dropped) && !change((c) => ({ ...c, annotations: withMarks(c.annotations, made).annotations }))) {
			this.problem = 'The annotations can’t be changed right now.'
			return
		}
		const { unsure } = this
		const done = [
			...(added ? [`Marked ${added} ${added === 1 ? 'match' : 'matches'} for redaction.`] : []),
			...(moved ? [`${moved} ${moved === 1 ? 'mark made earlier now follows its' : 'marks made earlier now follow their'} words.`] : []),
			...(dropped ? [`${dropped} ${dropped === 1 ? 'mark made earlier was taken away: its' : 'marks made earlier were taken away: their'} words have another.`] : [])
		]
		if (!done.length) done.push('Every match found was already marked.')
		// (What wasn't searched comes before what to do next, and stays until it's clicked away: missed, a name is published.)
		new Notice([...done, ...(unsure ? [unsure] : []), ...(added || moved ? ['Save a redacted copy to apply them.'] : [])].join(' '), unsure ? 0 : undefined)
		this.close()
	}

	/** Stops a search still waiting to run, and looking for pictures. */
	dispose() {
		this.#closed = true
		if (this.#timer !== null) clearTimeout(this.#timer)
	}
}
