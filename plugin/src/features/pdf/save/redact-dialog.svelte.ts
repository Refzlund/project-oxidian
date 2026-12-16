import { Notice } from 'obsidian'
import { newId } from '@oxidian/drawing/model'
import type { Companion } from '../core/types'
import type { PageText } from '../render/page-text'
import { marksFor, previewLine, searchPages, type RedactSearch, type RedactSearchResult } from './redact-search'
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

	#timer: ReturnType<typeof setTimeout> | null = null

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
		} catch (error) {
			console.error('[Oxidian] PDFs: reading the pages’ text to redact failed', error)
			this.problem = `The PDF’s text couldn’t be read: ${error instanceof Error ? error.message : String(error)}`
		}
	}

	/** Changes the search, and searches again a moment later. */
	set(patch: Partial<RedactSearch>) {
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

	/** Why Mark can't run, in words; null when it can. */
	get blocked(): string | null {
		if (this.problem) return this.problem
		if (this.ctx.store.readOnly) return 'The annotations can’t be changed right now.'
		if (!this.result.matches.length || this.result.stopped === 'budget') return 'Nothing to mark.'
		return null
	}

	/** Adds a redaction mark over every match (none twice), in one change of the companion note. */
	mark() {
		// A search still waiting would mark what was typed before the last keystroke.
		if (this.#timer !== null) {
			clearTimeout(this.#timer)
			this.#run()
		}
		if (this.blocked || !this.pages) return
		const { store } = this.ctx
		const marks = marksFor(this.result.matches, this.pages, store.companion.annotations, { map: store.companion.header.pageMap, newId, color: this.color, label: this.label.trim() || undefined })
		// (One undo step in the pane, when it has one.)
		const change = this.ctx.changeMarks ?? ((edit: (companion: Companion) => Companion) => store.change(edit))
		if (marks.length && !change((c) => ({ ...c, annotations: [...c.annotations, ...marks] }))) {
			this.problem = 'The annotations can’t be changed right now.'
			return
		}
		new Notice(marks.length ? `Marked ${marks.length} ${marks.length === 1 ? 'match' : 'matches'} for redaction. Save a redacted copy to apply them.` : 'Every match was already marked.')
		this.close()
	}

	/** Stops a search still waiting to run. */
	dispose() {
		if (this.#timer !== null) clearTimeout(this.#timer)
	}
}
