/*
	──────────────────────────────
	  Bringing in another calendar
	──────────────────────────────
	"Bring in a calendar" shows another base's calendar view inside this one: a Birthdays base does its
	own filtering, Start (`Date of Birth`) and "Repeat every entry", and a main calendar shows its
	entries beside its own. The other view is run by Bases itself, out of sight, so every filter,
	formula and option it has applies without being copied.

	→ KEY: Obsidian has no public way to run a base. This makes one more of Bases' own query
	  controllers, the same class the calendar's own view was given (`controller.constructor`), with
	  the arguments a base opened in a tab passes it (Obsidian 1.15.1 app.js: `new $d(app, plugin,
	  containerEl, null)`, then `setQueryAndView(Query.fromString(text), viewName)` with the query's
	  `file` set, as `loadQuery` does). That controller creates the other view's CalendarBasesView,
	  which finds itself inside a `.oxc-feed` element and, instead of drawing, hands its entries to
	  `feedOf`'s callback.
	→ GOTCHA: the controller only scans the vault while its element is ON THE PAGE (`runQuery` waits
	  for `isShown()` / `onNodeInserted` before each file). So the element sits inside the bringing
	  view, laid out but invisible and zero-sized; `display: none` or a detached element would never
	  finish the scan, and nothing would be brought in (found by review).
	→ GOTCHA: if Obsidian changes those internals, the calendar says it couldn't bring the other one in,
	  and shows its own entries as before.
	→ One level only: a view that is brought in doesn't bring in its own "Bring in a calendar", so two
	  calendars that bring in each other can't loop. A view run for the Schedule sidebar is the one
	  exception (`withIncludes`): it brings in its calendars, and those, being fed, bring in none.
*/

import { Component, type App, type QueryController, type TFile } from 'obsidian'
import type { CalendarEntry } from '../host'
import type { Include } from './options'

/** What a view run for another calendar hands over: its entries, read with its own options. */
export type Feed = (entries: CalendarEntry[]) => void

/** The elements other calendars are run in, where each hands its entries, and whether with its brought-in ones. */
const FEEDS = new WeakMap<Element, { feed: Feed; withIncludes: boolean }>()

/** The marker class of the element another calendar is run in. */
const FEED_CLASS = 'oxc-feed'

/**
 * @description Makes an element where a calendar view can be run unseen: on the page and laid out (Bases
 * only scans while it is; see the GOTCHA), taking no room and never seen or clicked. The calendar view
 * run inside it hands its entries to `feed` instead of drawing.
 * @param parent - where it goes (a view's element, or the document's body)
 * @param withIncludes - the view also runs the calendars it brings in and hands their entries over too
 * @returns the element and how to remove it
 */
export function feedRoot(parent: HTMLElement, feed: Feed, withIncludes = false): { root: HTMLElement; remove: () => void } {
	const root = parent.createDiv({ cls: FEED_CLASS, attr: { 'aria-hidden': 'true' } })
	root.setCssStyles({ position: 'absolute', width: '0', height: '0', overflow: 'hidden', visibility: 'hidden', pointerEvents: 'none' })
	FEEDS.set(root, { feed, withIncludes })
	return {
		root,
		remove: () => {
			FEEDS.delete(root)
			root.remove()
		}
	}
}

/**
 * @description Where a calendar view should hand its entries instead of drawing them, when it is being
 * run for another calendar; null for an ordinary view.
 * @param el - the view's own container element
 */
export function feedOf(el: HTMLElement): Feed | null {
	return feedEntryOf(el)?.feed ?? null
}

/** Whether a fed view should also run the calendars it brings in (see `feedRoot`). */
export function feedWantsIncludes(el: HTMLElement): boolean {
	return feedEntryOf(el)?.withIncludes ?? false
}

function feedEntryOf(el: HTMLElement): { feed: Feed; withIncludes: boolean } | null {
	const root = el.closest(`.${FEED_CLASS}`)
	return root ? (FEEDS.get(root) ?? null) : null
}

/** The parts of Obsidian's query controller this uses (see the section note). */
interface Controller extends Component {
	plugin: unknown
	query: { constructor: { fromString?: (text: string) => unknown } } | null
	setQueryAndView(query: unknown, viewName: string): void
}

/** A parsed base, as far as this reads it. */
interface Query {
	file?: TFile
	views?: { name?: string }[]
	getViewConfig?(name: string): { type?: string } | null
}

/** What a brought-in calendar reports: its entries and its name, or a problem in words. */
export type IncludeReport = { entries: CalendarEntry[]; name: string } | { problem: string }

/**
 * @description Runs one other calendar out of sight and reports its entries, until unloaded (it is a child
 * of the view that brings it in).
 */
export class IncludedCalendar extends Component {
	#root: HTMLElement | null = null
	#controller: Controller | null = null

	/**
	 * @param app - the app
	 * @param own - the bringing view's own query controller, whose class and Bases plugin are reused
	 * @param host - the bringing view's element; the other calendar runs inside it, unseen (see the GOTCHA)
	 * @param include - the base and view to bring in
	 * @param from - the base the bringing view is in, to resolve a link such as `[[Birthdays]]`; null when unknown
	 * @param calendarTypes - the calendar views' type ids; a view of another type can't be brought in
	 * @param report - called with the other calendar's entries (named by its base), or with a problem
	 */
	constructor(
		private readonly app: App,
		private readonly own: QueryController,
		private readonly host: HTMLElement,
		private readonly include: Include,
		private readonly from: TFile | null,
		private readonly calendarTypes: readonly string[],
		private readonly report: (result: IncludeReport) => void
	) {
		super()
	}

	onload(): void {
		const file = this.#baseFile()
		if (!file) {
			this.report({ problem: `Couldn't bring in ${this.include.base}: there is no such base.` })
			return
		}
		const controller = this.#makeController()
		if (!controller) {
			this.report({ problem: `Couldn't bring in ${file.basename}: this version of Obsidian doesn't allow it.` })
			return
		}
		this.#controller = controller
		this.addChild(controller)
		this.register(() => {
			if (this.#root) FEEDS.delete(this.#root)
			this.#root?.remove()
			this.#root = null
			this.#controller = null
		})
		void this.#load(file)
		this.registerEvent(
			this.app.vault.on('modify', (changed) => {
				if (changed === file) void this.#load(file)
			})
		)
	}

	/**
	 * Makes the controller inside an unseen element of the bringing view; null when Obsidian's internals
	 * aren't as expected.
	 */
	#makeController(): Controller | null {
		const own = this.own as unknown as Controller
		const Ctor = (own as unknown as { constructor: new (app: App, plugin: unknown, el: HTMLElement, file: TFile | null) => Controller }).constructor
		if (typeof Ctor !== 'function' || !own.plugin || typeof own.query?.constructor?.fromString !== 'function') return null
		const root = this.host.createDiv({ cls: FEED_CLASS, attr: { 'aria-hidden': 'true' } })
		// On the page and laid out (so Bases scans), but taking no room and never seen or clicked.
		root.setCssStyles({ position: 'absolute', width: '0', height: '0', overflow: 'hidden', visibility: 'hidden', pointerEvents: 'none' })
		this.#root = root
		try {
			return new Ctor(this.app, own.plugin, root, null)
		} catch (error) {
			// REPORT: an internal that changed. The bringing view says so and keeps its own entries.
			console.error('Oxidian calendar: could not run another base to bring in', error)
			root.remove()
			this.#root = null
			return null
		}
	}

	/** Reads the base and runs its view; reports a base that can't be read or has no such calendar view. */
	async #load(file: TFile): Promise<void> {
		const fromString = (this.own as unknown as Controller).query?.constructor?.fromString
		const text = await this.app.vault.cachedRead(file)
		const controller = this.#controller
		if (!controller || !fromString) return
		let parsed: Query
		try {
			parsed = fromString(text) as Query
		} catch {
			// RECOVER: Bases throws on a base it can't read (its own view shows the error); here it is said.
			this.report({ problem: `Couldn't bring in ${file.basename}: the base can't be read.` })
			return
		}
		parsed.file = file
		const name = this.include.view || parsed.views?.[0]?.name || ''
		const config = parsed.getViewConfig?.(name)
		if (!config) {
			this.report({ problem: `Couldn't bring in ${file.basename}: it has no view called ${name || 'anything'}.` })
			return
		}
		if (!this.calendarTypes.includes(config.type ?? '')) {
			this.report({ problem: `Couldn't bring in ${file.basename} › ${name}: only a Month, Week and day or Schedule view can be brought in.` })
			return
		}
		// A brought-in calendar never brings in its own (one level only; see the section note).
		if (this.#root) FEEDS.set(this.#root, { feed: (entries) => this.report({ entries, name: file.basename }), withIncludes: false })
		controller.setQueryAndView(parsed, name)
	}

	/** The chosen base: a path, a name, or a link, read from the bringing base's folder. */
	#baseFile(): TFile | null {
		const text = this.include.base.replace(/^!?\[\[/, '').replace(/\]\]$/, '').split('|')[0].trim()
		const byPath = this.app.vault.getFileByPath(text) ?? this.app.vault.getFileByPath(`${text}.base`)
		if (byPath?.extension === 'base') return byPath
		const linked = this.app.metadataCache.getFirstLinkpathDest(text, this.from?.path ?? '')
		return linked?.extension === 'base' ? linked : null
	}
}
