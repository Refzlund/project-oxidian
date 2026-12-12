/*
	──────────────────────────────
	   A chart block's passing state
	──────────────────────────────
	What one `oxidian-chart` block in a note shows: the chart as saved (or why it can't be read), the
	draft while it's edited in place, the note's text it reads its data from, and the width it's given.
	`ChartBlockView.svelte` draws from this; `chart-block.ts` feeds it from Obsidian.

	→ KEY: the data is worked out again only when the DATA SOURCE (by identity), the note's text, the
	  block's place or `version` change — typing a title in the editor doesn't re-read a sheet.
	→ NOTE: definitions are held raw (`$state.raw`), never as deep proxies: every change replaces the whole
	  definition (see `editor-model.ts`), and the chart component compares them by identity.
*/

import type { ChartDefinition } from './definition'
import type { ParsedChartSource } from './block-source'
import { chartBlockSize } from './block-source'
import { columnNames, numericColumns } from './editor-model'
import { findTables, tableIds } from './markdown-table'
import { resolveData, type DataResult } from './resolve-data'
import type { NoteDataContext } from './note-data'
import { withVolatile } from '../variables/volatile'

/** Builds what resolving needs, for the note's text and the block's place in it. */
export type ContextFor = (noteText: string, position: number) => NoteDataContext

/** One chart block's state; see the section note. */
export class ChartBlockState {
	/** The block's text as read: a chart, or why it can't be read. */
	saved = $state.raw<ParsedChartSource>({ error: '' })
	/** The chart being edited in place, or `null` while it's only shown. */
	draft = $state.raw<ChartDefinition | null>(null)
	/** The note's text (the open editor's when there is one), for tables and values. */
	noteText = $state('')
	/** Where the block starts in `noteText`. */
	position = $state(0)
	/** Bumped when values elsewhere may have changed (any note's metadata), so the data is read again. */
	version = $state(0)
	/** The width the note gives the block, in px (0 until measured). */
	width = $state(0)
	/** Drawn as a plain picture (printing and PDF export): no tooltips, focus rings or buttons. */
	picture = $state(false)

	#contextFor: ContextFor

	/** @param contextFor - builds the resolving context from the note (see `noteDataContext`) */
	constructor(contextFor: ContextFor) {
		this.#contextFor = contextFor
	}

	/** Whether the block is being edited in place. */
	get editing(): boolean {
		return this.draft !== null
	}

	/** The chart shown: the draft while editing, else the saved one (`null` when it can't be read). */
	readonly shown: ChartDefinition | null = $derived(this.draft ?? ('definition' in this.saved ? this.saved.definition : null))

	/** The shown chart's data source, by identity (see the section note). */
	readonly #source = $derived(this.shown?.data ?? null)

	/** The shown chart's data, worked out; `null` when there is no chart. */
	readonly data: DataResult | null = $derived.by(() => {
		const source = this.#source
		// (Read so that a change elsewhere works the data out again.)
		void this.version
		if (!source) return null
		const context = this.#contextFor(this.noteText, this.position)
		// (RAND and NOW as the note's own, so each answer's redraw asks for the same jobs: `volatile.ts`.)
		return withVolatile(context.volatileAt?.(`chart ${JSON.stringify(source)}`), () => resolveData(source, context))
	})

	/** Whether the shown chart's first data row names the columns. */
	readonly #headers = $derived(this.shown?.headers ?? true)

	/** Names for the editor's column pickers. */
	readonly columns: string[] = $derived(columnNames(this.data && 'table' in this.data ? this.data.table : null, this.#headers))

	/** The columns holding numbers, for writing out the automatic series. */
	readonly numeric: number[] = $derived(numericColumns(this.data && 'table' in this.data ? this.data.table : null, this.#headers))

	/** The block ids of the note's tables, for the editor's table picker. */
	readonly tables: string[] = $derived(tableIds(findTables(this.noteText)))

	/** The chart's box: as wide as the note, as tall as its definition says (shorter when narrow). */
	readonly size = $derived(this.shown ? chartBlockSize(this.shown, this.width > 0 ? this.width : 600) : { width: 0, height: 0 })
}
