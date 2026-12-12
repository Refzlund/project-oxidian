/*
	──────────────────────────────
	     Plot blocks in notes
	──────────────────────────────
	An `oxidian-plot` code block, drawn as a function plot as wide as the note, in Live Preview and
	Reading view, with a slider for each note variable it uses. Its text is edited as text; it is never
	written back, so (unlike a chart block) it works inside callouts, quotes and lists too.

	→ KEY: the plot sees the note's values as a calculation at the block's place does: `$a` is the value
	  assigned ABOVE the block. Where Obsidian can't say where the block is, the block's text is looked
	  for in the note, and failing that the whole note's values are used.
	→ NOTE: it reads the note again (debounced) when any note's metadata changes, and when a sheet read
	  in the background arrives, as a chart block does, so `{{Budget:B2}}` in a curve follows the sheet.
*/

import { debounce, MarkdownRenderChild, type MarkdownPostProcessorContext } from 'obsidian'
import { flushSync, mount, unmount } from 'svelte'
import type OxidianPlugin from '../../main'
import type { VariablesService } from '../variables/service'
import { currentNoteText } from '../charts/chart-block'
import { noteDataContext } from '../charts/note-data'
import { lineOffset } from '../drawings/format'
import { onValuesArrived } from '../../shared/values-arrived'
import PlotBlockView from './PlotBlockView.svelte'
import { PlotBlockState } from './plot-block.svelte'

/** The interactive part of a plot: a press there mustn't select the block in Live Preview. */
const plotParts = '.oxidian-plot-surface, .oxidian-plot-sliders'

/** One `oxidian-plot` block of a note; see the section note. */
export class PlotBlock extends MarkdownRenderChild {
	#state: PlotBlockState
	#component: ReturnType<typeof mount> | null = null

	constructor(
		private plugin: OxidianPlugin,
		service: VariablesService,
		el: HTMLElement,
		private source: string,
		private ctx: MarkdownPostProcessorContext
	) {
		super(el)
		const variablesOn = () => plugin.settings.data.variables.enabled
		this.#state = new PlotBlockState(
			(text, position) => noteDataContext(plugin.app, service, ctx.sourcePath, text, position, variablesOn()).resolverAt?.(position) ?? null,
			// (Also with Variables off: a plot of a maths job draws again whenever an answer arrives.)
			(position) => (place) => service.volatileAt(ctx.sourcePath, `${position} plot ${place}`)
		)
		this.#state.source = source
	}

	onload() {
		const el = this.containerEl
		el.addClass('oxidian-chart-block-host')
		this.#component = mount(PlotBlockView, { target: el.createDiv(), props: { block: this.#state } })
		flushSync()
		// Presses on the plot and its sliders are theirs, not Live Preview's (which would select the block).
		for (const type of ['mousedown', 'pointerdown', 'click', 'touchstart']) {
			el.addEventListener(type, (e) => {
				if ((e.target as Element | null)?.closest(plotParts)) e.stopPropagation()
			})
		}
		this.#state.picture = !!el.closest('.print')
		void this.#reload()
		this.registerEvent(this.plugin.app.metadataCache.on('changed', () => this.#refresh()))
		this.registerEvent(onValuesArrived(this.plugin.app, () => this.#refresh()))
	}

	onunload() {
		this.#refresh.cancel()
		if (this.#component) void unmount(this.#component)
		this.#component = null
	}

	#refresh = debounce(() => void this.#reload(), 300, true)

	/** Reads the note again, for the block's place and its values. */
	async #reload() {
		const text = await currentNoteText(this.plugin.app, this.ctx.sourcePath)
		if (text === null) return
		this.#state.noteText = text
		this.#state.position = this.#place(text)
		this.#state.version++
	}

	/** Where the block starts in the note: Obsidian's section info, else its text, else the note's end. */
	#place(text: string): number {
		const info = this.ctx.getSectionInfo(this.containerEl)
		if (info) return lineOffset(text, info.lineStart)
		const at = this.source.trim() ? text.indexOf(this.source.trim()) : -1
		return at >= 0 ? at : text.length
	}
}
