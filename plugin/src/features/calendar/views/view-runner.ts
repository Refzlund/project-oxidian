/*
	──────────────────────────────
	   Running a calendar view unseen
	──────────────────────────────
	Runs one base's calendar view out of sight and hands over its entries, for the reminder rules
	(rule-reminders.ts) and the Schedule sidebar (schedule-sidebar.ts).

	→ KEY: the view is run as a `![[Base.base#View]]` embed is, through Obsidian's embed registry
	  (`embedRegistry.embedByExtension.base`, Obsidian 1.15.1 app.js: `new Sf(app, plugin, ctx, file,
	  view)`, then `loadFile()`). The embed makes Bases' own controller and the calendar view in it; the
	  view finds itself in a feed element (include.ts `feedRoot`) and hands its entries over instead of
	  drawing. The embed watches its base file itself, so an edited view takes effect without help.
	→ GOTCHA: the embed registry is internal. Without it nothing is run (`canRunViews` says so).
	→ The feed element sits in the main window's body, laid out but unseen (Bases scans only while its
	  element is on the page), so a collapsed sidebar still gets its entries.
*/

import { Component, TFile, type App } from 'obsidian'
import type { CalendarEntry } from '../host'
import { feedRoot } from './include'

/** What an embed factory makes; only the parts used here. */
interface BaseEmbed extends Component {
	loadFile(): Promise<void>
}

/** The embed registry's factory for `.base` files: `(context, file, subpath) => embed`. */
type EmbedFactory = (context: { app: App; containerEl: HTMLElement; sourcePath: string; linktext: string }, file: TFile, subpath: string) => BaseEmbed

function factoryOf(app: App): EmbedFactory | undefined {
	return (app as unknown as { embedRegistry?: { embedByExtension?: Record<string, EmbedFactory> } }).embedRegistry?.embedByExtension?.base
}

/** Whether views can be run unseen in this Obsidian (the embed registry is internal). */
export function canRunViews(app: App): boolean {
	return typeof factoryOf(app) === 'function'
}

/**
 * @description Runs `path`'s view `view` unseen, as a child of `owner`, until the returned stop is called
 * (or `owner` unloads).
 * @param onEntries - called with the view's entries each time it reads them
 * @param withIncludes - also hand over the calendars the view brings in ("Bring in calendars")
 * @returns how to stop it, or null when it couldn't be run (no such base, no embed registry, or the
 *   embed failed to start, which is logged)
 */
export function runViewUnseen(app: App, owner: Component, path: string, view: string, onEntries: (entries: CalendarEntry[]) => void, withIncludes = false): (() => void) | null {
	const factory = factoryOf(app)
	const file = app.vault.getFileByPath(path)
	if (typeof factory !== 'function' || !(file instanceof TFile)) return null
	const { root, remove } = feedRoot(document.body, onEntries, withIncludes)
	let embed: BaseEmbed
	try {
		embed = factory({ app, containerEl: root, sourcePath: file.path, linktext: file.path }, file, `#${view}`)
	} catch (error) {
		// REPORT: an internal that changed. This one view isn't run; nothing else is affected.
		console.error(`[Oxidian calendar] Could not run ${path} › ${view}`, error)
		remove()
		return null
	}
	owner.addChild(embed)
	// The element goes with the embed even if the owner unloads without calling stop.
	embed.register(remove)
	embed.loadFile().catch((error: unknown) => console.error(`[Oxidian calendar] Could not load ${path} › ${view}`, error))
	return () => {
		owner.removeChild(embed)
		remove()
	}
}
