import type { App, EventRef } from 'obsidian'

/*
	──────────────────────────────
	   "Values arrived" between features
	──────────────────────────────
	Values can arrive after a view asked for them: a spreadsheet's values, read in the background the
	first time something asks for them (`{{Budget:A1}}`, a chart's range), whose first answer is
	"Loading…"; and maths answers worked out in the background (`math/jobs.ts`), first shown as
	"working…". When they arrive, every view that shows values must ask again. Markdown panes are
	refreshed by `variables/refresh.ts` itself; other views (the spreadsheet view, spreadsheet embeds and
	blocks, drawings with their embeds and blocks, chart and plot blocks) listen for this workspace
	event. A new view showing values must too.

	→ GOTCHA: metadata `changed` does NOT fire for this: the sheet note itself didn't change.
	→ KEY: for answers the event says which (`AnswersArrived`). A view recalculating spreadsheet cells
	  then recalculates only those waiting for answers (`Workbook.refreshPending`), never RAND and NOW:
	  those are recalculated for anything else (`refreshExternal`).
*/

const eventName = 'oxidian:values-arrived'

/** Maths answers that arrived (or started showing "working…", or were tried again). */
export interface AnswersArrived {
	/** The jobs whose answers changed (`MathJobs.onChange`). */
	keys: ReadonlySet<string>
	/** The notes that were waiting for them. */
	paths: ReadonlySet<string>
}

/**
 * Announces that values read or worked out in the background are now available.
 * @param answers - which maths answers, when that is all that arrived; undefined for anything else
 */
export function triggerValuesArrived(app: App, answers?: AnswersArrived) {
	app.workspace.trigger(eventName, answers)
}

/**
 * Calls `callback` whenever values arrive, with which maths answers when that is all that arrived (see
 * `triggerValuesArrived`). Register the returned ref with `registerEvent`.
 */
export function onValuesArrived(app: App, callback: (answers?: AnswersArrived) => void): EventRef {
	return (app.workspace as unknown as { on(name: string, callback: (answers?: AnswersArrived) => void): EventRef }).on(eventName, callback)
}
