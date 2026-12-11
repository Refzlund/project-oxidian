import type { EditorView } from '@codemirror/view'
import { MarkdownView, type App } from 'obsidian'
import { triggerValuesArrived } from '../../shared/values-arrived'
import { refreshVariables } from './live-preview'

/*
	──────────────────────────────
	   Values that arrive later
	──────────────────────────────
	A note is evaluated synchronously, so a value that isn't ready yet is shown as not ready ("Loading…",
	"working…") and the note is evaluated again when it arrives. Two things arrive later:
	- a spreadsheet note's text, read in the background the first time something reads its cells
	  (`sheets/cells-service.ts`): anything may have read it, so every note is refreshed (`all`);
	- a maths job's answer (`math/jobs.ts`): only notes whose last evaluation had an answer still being
	  worked out are refreshed (`pending`, from `VariablesService.pendingPaths`).

	A refresh drops the evaluations (`invalidate`), tells other views (the sheet view, embeds and blocks,
	drawings, charts) through `values-arrived`, and redraws Markdown panes: Live Preview through the
	`refreshVariables` effect, Reading view by rendering again.

	→ KEY: requests are gathered for 50 ms from the first one, then run once, so a burst of arrivals
	  is one refresh; a steady stream still refreshes every 50 ms rather than never.
	→ NOTE: other views are always told (they can't be told apart): a sheet view recalculates its
	  `#BUSY!` cells then (`Workbook.refreshExternal`).
*/

/** What a refresh reaches: Obsidian's workspace in the plugin (`workspaceTargets`), stand-ins in tests. */
export interface RefreshTargets {
	/** Drops the evaluations, so values are worked out again when next asked for. */
	invalidate(): void
	/** Tells views other than Markdown panes to ask for their values again. */
	valuesArrived(): void
	/** Redraws the Markdown panes showing one of `paths`, or every one for null. */
	redraw(paths: ReadonlySet<string> | null): void
}

/** Timers for the 50 ms gathering; the window's by default. */
export interface RefreshTimers {
	setTimer(callback: () => void, ms: number): unknown
	clearTimer(handle: unknown): void
}

/** Which notes a refresh reaches: every one, or those whose last evaluation had answers still being worked out. */
export type RefreshScope = 'all' | 'pending'

const windowTimers: RefreshTimers = {
	setTimer: (callback, ms) => window.setTimeout(callback, ms),
	clearTimer: (handle) => window.clearTimeout(handle as number)
}

/** Gathers requests to refresh values, and runs them; see the section above. */
export class ValuesRefresh {
	readonly #targets: RefreshTargets
	readonly #pendingPaths: () => ReadonlySet<string>
	readonly #timers: RefreshTimers
	readonly #delayMs: number
	readonly #before = new Set<(scope: RefreshScope) => void>()
	readonly #after = new Set<(scope: RefreshScope) => void>()
	#scope: RefreshScope | null = null
	#timer: unknown = null

	/**
	 * @param targets - what a refresh reaches
	 * @param pendingPaths - the notes whose last evaluation had answers still being worked out, read when the refresh runs
	 * @param timers - for the gathering period
	 * @param delayMs - how long requests are gathered
	 */
	constructor(targets: RefreshTargets, pendingPaths: () => ReadonlySet<string>, timers: RefreshTimers = windowTimers, delayMs = 50) {
		this.#targets = targets
		this.#pendingPaths = pendingPaths
		this.#timers = timers
		this.#delayMs = delayMs
	}

	/** A value any note may read arrived (a spreadsheet's text): refresh every note, within 50 ms. */
	all() {
		this.#request('all')
	}

	/** Answers still being worked out may have changed (a job settled): refresh the notes showing them, within 50 ms. */
	pending() {
		this.#request('pending')
	}

	/**
	 * @description Calls `hook` at the start of each refresh, before evaluations are dropped (a cache of
	 * values the notes read, such as spreadsheets' workbooks, drops its own there).
	 * @returns a function that stops the calls
	 */
	onRefresh(hook: (scope: RefreshScope) => void): () => void {
		this.#before.add(hook)
		return () => void this.#before.delete(hook)
	}

	/**
	 * @description Calls `listener` after each refresh, once evaluations were dropped and panes redrawn.
	 * @returns a function that stops the calls
	 */
	onRefreshed(listener: (scope: RefreshScope) => void): () => void {
		this.#after.add(listener)
		return () => void this.#after.delete(listener)
	}

	/** Drops a refresh not yet run (the plugin is unloading). */
	dispose() {
		if (this.#timer !== null) this.#timers.clearTimer(this.#timer)
		this.#timer = null
		this.#scope = null
	}

	/** Widens the waiting refresh to `scope` (`all` covers `pending`), and starts the 50 ms when none waits. */
	#request(scope: RefreshScope) {
		if (this.#scope !== 'all') this.#scope = scope
		this.#timer ??= this.#timers.setTimer(() => this.#run(), this.#delayMs)
	}

	#run() {
		const scope = this.#scope ?? 'all'
		this.#scope = null
		this.#timer = null
		for (const hook of [...this.#before]) hook(scope)
		// Read before the evaluations are dropped: they are what says which notes were waiting.
		const paths = scope === 'all' ? null : new Set(this.#pendingPaths())
		this.#targets.invalidate()
		this.#targets.valuesArrived()
		this.#targets.redraw(paths)
		for (const listener of [...this.#after]) listener(scope)
	}
}

/**
 * @description What a refresh reaches in Obsidian: the service's evaluations, the `values-arrived` event,
 * and the Markdown panes of the workspace (matched by their note's path).
 * @param invalidate - drops the evaluations (`VariablesService.invalidate`)
 */
export function workspaceTargets(app: App, invalidate: () => void): RefreshTargets {
	return {
		invalidate,
		valuesArrived: () => triggerValuesArrived(app),
		redraw(paths) {
			for (const leaf of app.workspace.getLeavesOfType('markdown')) {
				if (!(leaf.view instanceof MarkdownView)) continue
				if (paths && !paths.has(leaf.view.file?.path ?? '')) continue
				const cm = (leaf.view.editor as unknown as { cm?: EditorView }).cm
				cm?.dispatch({ effects: refreshVariables.of(null) })
				if (leaf.view.getMode() === 'preview') leaf.view.previewMode.rerender(true)
			}
		}
	}
}
