import type { EditorView } from '@codemirror/view'
import { MarkdownView, type App } from 'obsidian'
import { triggerValuesArrived, type AnswersArrived } from '../../shared/values-arrived'
import { refreshVariables } from './live-preview'

/*
	──────────────────────────────
	   Values that arrive later
	──────────────────────────────
	A note is evaluated synchronously, so a value that isn't ready yet is shown as not ready ("Loading…",
	"working…") and the note is evaluated again when it arrives. Two things arrive later:
	- a spreadsheet note's text, read in the background the first time something reads its cells
	  (`sheets/cells-service.ts`): anything may have read it, so every note is refreshed (`all`);
	- a maths job's answer (`math/jobs.ts`): only the notes waiting for that job are refreshed
	  (`pending(keys)`, `VariablesService.takeWaiting`), and only their evaluations are dropped. One that
	  gave up waits for its job too, so it is refreshed only when that job is tried again.

	A refresh drops evaluations, tells other views (the sheet view, embeds and blocks, drawings, charts,
	plots) through `values-arrived`, and redraws Markdown panes: Live Preview through the
	`refreshVariables` effect, Reading view by rendering again.

	→ KEY: requests are gathered for 50 ms from the first one, then run once, so a burst of arrivals
	  is one refresh; a steady stream still refreshes every 50 ms rather than never.
	→ KEY: a refresh for answers keeps RAND and NOW as they were (`invalidatePaths`, `volatile.ts`), or
	  a job asked with a random number would ask a new one on every refresh its answer caused.
	→ NOTE: other views are told with the keys and paths (`AnswersArrived`): a sheet view recalculates
	  only its cells waiting for answers; drawings, charts and plots draw again (one of their own
	  samples may be the one waiting).
*/

/** What a refresh reaches: Obsidian's workspace in the plugin (`workspaceTargets`), stand-ins in tests. */
export interface RefreshTargets {
	/** Drops the evaluations of these notes, or of every note for null, so they are worked out again. */
	invalidate(paths: ReadonlySet<string> | null): void
	/** Tells views other than Markdown panes to ask for their values again: answers that arrived, or anything (undefined). */
	valuesArrived(answers: AnswersArrived | undefined): void
	/** Redraws the Markdown panes showing one of `paths`, or every one for null. */
	redraw(paths: ReadonlySet<string> | null): void
}

/** Timers for the 50 ms gathering; the window's by default. */
export interface RefreshTimers {
	setTimer(callback: () => void, ms: number): unknown
	clearTimer(handle: unknown): void
}

/** What a refresh was for: every note, or the answers to these jobs. */
export type RefreshScope = { all: true } | { all: false; keys: ReadonlySet<string> }

const windowTimers: RefreshTimers = {
	setTimer: (callback, ms) => window.setTimeout(callback, ms),
	clearTimer: (handle) => window.clearTimeout(handle as number)
}

/** Gathers requests to refresh values, and runs them; see the section above. */
export class ValuesRefresh {
	readonly #targets: RefreshTargets
	readonly #takeWaiting: (keys: ReadonlySet<string>) => ReadonlySet<string>
	readonly #timers: RefreshTimers
	readonly #delayMs: number
	readonly #before = new Set<(scope: RefreshScope) => void>()
	readonly #after = new Set<(scope: RefreshScope, paths: ReadonlySet<string> | null) => void>()
	#all = false
	#keys = new Set<string>()
	#timer: unknown = null

	/**
	 * @param targets - what a refresh reaches
	 * @param takeWaiting - the notes waiting for any of these jobs, read (and let go) when the refresh runs
	 * @param timers - for the gathering period
	 * @param delayMs - how long requests are gathered
	 */
	constructor(targets: RefreshTargets, takeWaiting: (keys: ReadonlySet<string>) => ReadonlySet<string>, timers: RefreshTimers = windowTimers, delayMs = 50) {
		this.#targets = targets
		this.#takeWaiting = takeWaiting
		this.#timers = timers
		this.#delayMs = delayMs
	}

	/** A value any note may read arrived (a spreadsheet's text): refresh every note, within 50 ms. */
	all() {
		this.#all = true
		this.#schedule()
	}

	/** These jobs' answers changed (`MathJobs.onChange`): refresh what waits for them, within 50 ms. */
	pending(keys: ReadonlySet<string>) {
		for (const key of keys) this.#keys.add(key)
		this.#schedule()
	}

	/**
	 * @description Calls `hook` at the start of each refresh, before evaluations are dropped (a cache of
	 * values the notes read, such as spreadsheets' workbooks, brings its own up to date there).
	 * @returns a function that stops the calls
	 */
	onRefresh(hook: (scope: RefreshScope) => void): () => void {
		this.#before.add(hook)
		return () => void this.#before.delete(hook)
	}

	/**
	 * @description Calls `listener` after each refresh, once evaluations were dropped and panes redrawn,
	 * with the notes it reached (null: every note).
	 * @returns a function that stops the calls
	 */
	onRefreshed(listener: (scope: RefreshScope, paths: ReadonlySet<string> | null) => void): () => void {
		this.#after.add(listener)
		return () => void this.#after.delete(listener)
	}

	/** Drops a refresh not yet run (the plugin is unloading). */
	dispose() {
		if (this.#timer !== null) this.#timers.clearTimer(this.#timer)
		this.#timer = null
		this.#all = false
		this.#keys = new Set()
	}

	/** Starts the 50 ms when no refresh waits; a request within them joins the waiting one. */
	#schedule() {
		this.#timer ??= this.#timers.setTimer(() => this.#run(), this.#delayMs)
	}

	#run() {
		const scope: RefreshScope = this.#all ? { all: true } : { all: false, keys: this.#keys }
		this.#all = false
		this.#keys = new Set()
		this.#timer = null
		for (const hook of [...this.#before]) hook(scope)
		const paths = scope.all ? null : this.#takeWaiting(scope.keys)
		this.#targets.invalidate(paths)
		this.#targets.valuesArrived(scope.all ? undefined : { keys: scope.keys, paths: paths as ReadonlySet<string> })
		this.#targets.redraw(paths)
		for (const listener of [...this.#after]) listener(scope, paths)
	}
}

/**
 * @description What a refresh reaches in Obsidian: the service's evaluations, the `values-arrived` event,
 * and the Markdown panes of the workspace (matched by their note's path).
 * @param invalidate - drops evaluations (`VariablesService.invalidate` or `invalidatePaths`)
 */
export function workspaceTargets(app: App, invalidate: (paths: ReadonlySet<string> | null) => void): RefreshTargets {
	return {
		invalidate,
		valuesArrived: (answers) => triggerValuesArrived(app, answers),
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
