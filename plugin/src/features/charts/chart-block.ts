/*
	──────────────────────────────
	     Chart blocks in notes
	──────────────────────────────
	An `oxidian-chart` code block, drawn as an interactive chart as wide as the note. It is edited in
	place (the chart editor beside or under a live preview) and saved back into the note on Done,
	through the open editor when there is one, so undo keeps working.

	Gestures while it's only shown:

	| Where                                   | Gesture                         | Does                         |
	| --------------------------------------- | ------------------------------- | ---------------------------- |
	| The plot of a line, area or scatter     | drag · double-click · pinch     | zoom in · show all · zoom    |
	| The plot of any chart                   | hover, tap · arrow keys         | values · move between points |
	| A point, when the data is a sheet range | click · Enter                   | open the sheet at its cell   |
	| A legend entry                          | click · double-click            | hide/show · show only it     |
	| Anywhere else (title, axes, margins, the plot of column, bar, pie charts) | double-click | edit in place |
	| The pencil button (top right)           | click                           | edit in place                |

	While editing: Done (or Escape outside a field) saves; Cancel leaves it as it was saved.

	→ KEY: mirrors `drawings/inline.ts`' `BlockDrawing`: the block is found again in the note by its text
	  (nearest Obsidian's section info), only the changed stretch is replaced, and a block inside a callout,
	  quote or list is shown but can't be edited (it couldn't be written back).
	→ GOTCHA: the chart's own pointer handlers are Svelte's, delegated to the mount target; the stop that
	  keeps Live Preview from selecting the block on a drag sits on the OUTER element, so it runs after them.
*/

import { debounce, MarkdownRenderChild, MarkdownView, Notice, type App, type MarkdownPostProcessorContext } from 'obsidian'
import { flushSync, mount, unmount } from 'svelte'
import type OxidianPlugin from '../../main'
import type { VariablesService } from '../variables/service'
import ChartBlockView from './ChartBlockView.svelte'
import { ChartBlockState } from './chart-block.svelte'
import { chartBlock, locateChartBlock, parseChartSource, serializeChart } from './block-source'
import { defaultChart, type ChartDefinition } from './definition'
import { noteDataContext } from './note-data'
import { rangeCellLink } from './resolve-data'
import type { PointInfo } from './interaction'
import { changedRange, lineOffset } from '../drawings/format'
import { onValuesArrived } from '../../shared/values-arrived'
import { pluginColorHost } from '../../shared/color-host'
import { holdsWork } from '../../shared/held-work'

/** The parts of a chart that take their own pointer gestures; a double-click elsewhere edits the block. */
const chartGestures = '.oxidian-chart-surface.can-zoom, .oxidian-chart-legend-item, .oxidian-chart-reset'
/** Every interactive part of a chart: a press there mustn't select the block in Live Preview. */
const chartParts = '.oxidian-chart-surface, .oxidian-chart-legend-item, .oxidian-chart-reset'

/**
 * A note's open editor in Live Preview or source mode, if any: where its unsaved text is, and where
 * a block writes back so cursor and undo survive.
 * @param path - the note's path in the vault
 */
export function sourceEditorView(app: App, path: string): MarkdownView | null {
	for (const leaf of app.workspace.getLeavesOfType('markdown')) {
		const view = leaf.view
		if (view instanceof MarkdownView && view.file?.path === path && view.getMode() === 'source') return view
	}
	return null
}

/**
 * A note's current text: its open editor's when there is one (it may not be saved yet), else the file's.
 * @returns the text, or null when the note isn't in the vault
 */
export async function currentNoteText(app: App, path: string): Promise<string | null> {
	const editor = sourceEditorView(app, path)
	if (editor) return editor.editor.getValue()
	const file = app.vault.getFileByPath(path)
	return file ? app.vault.cachedRead(file) : null
}

/** One `oxidian-chart` block of a note; see the section note. */
export class ChartBlock extends MarkdownRenderChild {
	#state: ChartBlockState
	#source: string
	#component: ReturnType<typeof mount> | null = null
	#print: MediaQueryList | null = null

	constructor(
		private plugin: OxidianPlugin,
		private service: VariablesService,
		el: HTMLElement,
		source: string,
		private ctx: MarkdownPostProcessorContext
	) {
		super(el)
		this.#source = source
		const variablesOn = () => plugin.settings.data.variables.enabled
		this.#state = new ChartBlockState((text, position) => noteDataContext(plugin.app, service, ctx.sourcePath, text, position, variablesOn()))
		this.#state.saved = parseChartSource(source)
	}

	onload() {
		const el = this.containerEl
		el.addClass('oxidian-chart-block-host')
		const target = el.createDiv()
		this.#component = mount(ChartBlockView, {
			target,
			props: {
				block: this.#state,
				onEdit: () => void this.edit(),
				onChange: (next: ChartDefinition) => (this.#state.draft = next),
				onDone: () => void this.done(),
				onCancel: () => this.cancel(),
				onPoint: (info: PointInfo, newTab: boolean) => this.#openPoint(info, newTab),
				colors: pluginColorHost(this.plugin)
			}
		})
		flushSync()
		this.register(holdsWork('a chart in a note', () => this.#state.editing))
		this.#listen(el)
		this.#watchPrinting(el)
		void this.#reload()
		this.registerEvent(this.plugin.app.metadataCache.on('changed', () => this.#refresh()))
		// A sheet read in the background: its range reads again (the note itself didn't change).
		this.registerEvent(onValuesArrived(this.plugin.app, () => this.#refresh()))
	}

	onunload() {
		this.#refresh.cancel()
		if (this.#component) void unmount(this.#component)
		this.#component = null
	}

	/** A point chosen on a chart of a sheet's range: the spreadsheet opens with its cell selected. */
	#openPoint(info: PointInfo, newTab: boolean) {
		const data = this.#state.shown?.data
		const link = data && 'range' in data ? rangeCellLink(data.range, info.row, info.column) : null
		if (link) void this.plugin.app.workspace.openLinkText(link, this.ctx.sourcePath, newTab)
	}

	/** Starts editing in place, unless the block can't be written back. */
	async edit() {
		if (this.#state.editing) return
		const text = await this.#noteText()
		if (text !== null && !this.#locate(text)) {
			new Notice('Oxidian: this chart is inside a callout, quote or list, so it can’t be saved back here. Move it out of there to edit it.')
			return
		}
		this.#state.draft = 'definition' in this.#state.saved ? this.#state.saved.definition : defaultChart()
		flushSync()
		const first = this.containerEl.querySelector<HTMLElement>('.oxidian-chart-block-panel button, .oxidian-chart-block-panel input')
		first?.focus()
	}

	/** Saves the draft (when it changed) and stops editing. */
	async done() {
		const draft = this.#state.draft
		if (!draft) return
		const saved = 'definition' in this.#state.saved ? serializeChart(this.#state.saved.definition) : null
		if (serializeChart(draft) !== saved) {
			try {
				await this.#write(draft)
			} catch (error) {
				console.error('[Oxidian] Could not save the chart', error)
				new Notice('Oxidian: the chart could not be saved. It is kept here; press Done to try again.')
				return
			}
			this.#state.saved = { definition: draft }
		}
		this.#state.draft = null
	}

	/** Stops editing, leaving the block as it was saved. */
	cancel() {
		this.#state.draft = null
	}

	#refresh = debounce(() => void this.#reload(), 300, true)

	/** Reads the note again, for the block's place, its tables and its values. */
	async #reload() {
		const text = await this.#noteText()
		if (text === null) return
		const block = this.#locate(text)
		this.#state.noteText = text
		this.#state.position = block?.from ?? this.#sectionOffset(text) ?? 0
		this.#state.version++
	}

	/** Double-click to edit, Escape to finish, and keeping the note's editor out of the chart's gestures. */
	#listen(el: HTMLElement) {
		el.addEventListener('dblclick', (e) => {
			if (this.#state.editing || this.#state.picture) return
			const target = e.target as Element | null
			if (target?.closest(chartGestures) || target?.closest('.oxidian-chart-block-actions')) return
			e.preventDefault()
			e.stopPropagation()
			void this.edit()
		})
		el.addEventListener('keydown', (e) => {
			if (!this.#state.editing) return
			e.stopPropagation()
			const inField = (e.target as Element | null)?.closest('input, textarea, select')
			if (e.key === 'Escape' && !inField) {
				e.preventDefault()
				void this.done()
			}
		})
		// While editing, the note around it mustn't react; while shown, only presses on the chart's own parts are kept from it.
		for (const type of ['mousedown', 'pointerdown', 'click', 'keyup', 'touchstart', 'contextmenu']) {
			el.addEventListener(type, (e) => {
				if (this.#state.editing || (e.target as Element | null)?.closest(chartParts)) e.stopPropagation()
			})
		}
	}

	/**
	 * Printing and PDF export draw the chart as a plain picture. Obsidian renders an export into a `.print`
	 * container (known once the block is placed); printing the window raises the `print` media query.
	 */
	#watchPrinting(el: HTMLElement) {
		const check = () => {
			this.#state.picture = !!el.closest('.print') || !!this.#print?.matches
		}
		this.#print = el.win.matchMedia('print')
		this.#print.addEventListener('change', check)
		this.register(() => this.#print?.removeEventListener('change', check))
		check()
		el.win.requestAnimationFrame(check)
	}

	/** The note's current text: from its open editor if there is one (it may not be saved yet). */
	#noteText(): Promise<string | null> {
		return currentNoteText(this.plugin.app, this.ctx.sourcePath)
	}

	/** The note's open editor in Live Preview or source mode, if any. */
	#editorView(): MarkdownView | null {
		return sourceEditorView(this.plugin.app, this.ctx.sourcePath)
	}

	/** Where Obsidian says this block's section starts, as an offset into `text`. */
	#sectionOffset(text: string): number | undefined {
		const info = this.ctx.getSectionInfo(this.containerEl)
		return info ? lineOffset(text, info.lineStart) : undefined
	}

	/** This block in the note's text, or `null` (moved, changed, or inside a callout, quote or list). */
	#locate(text: string) {
		return locateChartBlock(text, this.#source, this.#sectionOffset(text))
	}

	/** Writes the chart into its block: through the open editor (keeping cursor and undo), else on disk. */
	async #write(definition: ChartDefinition) {
		const replacement = chartBlock(definition)
		const view = this.#editorView()
		if (view) {
			const text = view.editor.getValue()
			const block = this.#locate(text)
			if (!block?.closed) throw new Error('The chart block was not found in the note any more')
			const { from, to, insert } = changedRange(text.slice(block.from, block.to), replacement)
			view.editor.replaceRange(insert, view.editor.offsetToPos(block.from + from), view.editor.offsetToPos(block.from + to))
		} else {
			const file = this.plugin.app.vault.getFileByPath(this.ctx.sourcePath)
			if (!file) throw new Error('The note was not found')
			let found = false
			await this.plugin.app.vault.process(file, (text) => {
				const block = this.#locate(text)
				found = !!block?.closed
				return block?.closed ? text.slice(0, block.from) + replacement + text.slice(block.to) : text
			})
			if (!found) throw new Error('The chart block was not found in the note any more')
		}
		this.#source = replacement.split('\n').slice(1, -1).join('\n')
	}
}

