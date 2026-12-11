import type { App, EventRef } from 'obsidian'

/*
	──────────────────────────────
	   "Values arrived" between features
	──────────────────────────────
	A spreadsheet's values are read in the background the first time something asks for them
	(`{{Budget:A1}}`, a chart's range), so the first answer is "Loading…". When they arrive, every
	view that shows values must ask again. Markdown panes are refreshed by the spreadsheet feature
	itself; other views (the spreadsheet view, spreadsheet embeds and blocks, drawings with their
	embeds and blocks, chart blocks) listen for this workspace event. A new view showing values
	must too.

	→ GOTCHA: metadata `changed` does NOT fire for this: the sheet note itself didn't change.
*/

const eventName = 'oxidian:values-arrived'

/** Announces that background-read values (a spreadsheet's cells) are now available. */
export function triggerValuesArrived(app: App) {
	app.workspace.trigger(eventName)
}

/** Calls `callback` whenever background-read values arrive. Register the returned ref with `registerEvent`. */
export function onValuesArrived(app: App, callback: () => void): EventRef {
	return (app.workspace as unknown as { on(name: string, callback: () => void): EventRef }).on(eventName, callback)
}
