/*
	──────────────────────────────
	  Running views for reminders
	──────────────────────────────
	A calendar view's reminder rules (reminder-rules.ts) give reminders to entries that exist only in
	that view: a birthday read from `Date of Birth` and repeated every year by the view. So the views
	that have rules are run out of sight for as long as Obsidian runs, and the reminder service rings
	what they hand over (reminders/index.ts).

	→ KEY: each view is run as a `![[Base.base#View]]` embed is, through Obsidian's embed registry
	  (`embedRegistry.embedByExtension.base`, Obsidian 1.15.1 app.js: `new Sf(app, plugin, ctx, file,
	  view)`, then `loadFile()`). The embed makes Bases' own controller and the calendar view in it; the
	  view finds itself in a feed element (include.ts `feedRoot`) and hands its entries over instead of
	  drawing. The embed watches its base file itself, so an edited rule takes effect without help.
	→ GOTCHA: the embed registry is internal. Without it no view is run, rule reminders don't ring, and
	  the Reminders panel says so; the note's own reminders ring as always.
	→ The feed elements sit in the main window's body, laid out but unseen (Bases scans only while its
	  element is on the page).
*/

import { Component, TFile, type App } from 'obsidian'
import type { CalendarEntry } from '../host'
import { baseCatalog } from './base-catalog'
import { feedRoot } from './include'

/** What an embed factory makes; only the parts used here. */
interface BaseEmbed extends Component {
	loadFile(): Promise<void>
}

/** The embed registry's factory for `.base` files: `(context, file, subpath) => embed`. */
type EmbedFactory = (context: { app: App; containerEl: HTMLElement; sourcePath: string; linktext: string }, file: TFile, subpath: string) => BaseEmbed

/** The views with reminder rules, run for their reminders, until the plugin unloads. */
export class RuleReminders extends Component {
	/** Each running view, by `base#view`: its embed, its element and the entries it last handed over. */
	#running = new Map<string, { embed: BaseEmbed; remove: () => void; entries: CalendarEntry[] }>()
	#sync = 0

	/**
	 * @param app - the app
	 * @param onChange - called when any view's entries change (the reminder service plans again)
	 */
	constructor(
		private readonly app: App,
		private readonly onChange: () => void
	) {
		super()
	}

	/** Whether views can be run at all in this Obsidian (the embed registry is internal). */
	get available(): boolean {
		return typeof this.#factory() === 'function'
	}

	/** Every entry the running views hand over that has reminders from a rule. */
	entries(): CalendarEntry[] {
		return [...this.#running.values()].flatMap((run) => run.entries)
	}

	onload(): void {
		const catalog = baseCatalog()
		if (!catalog) return
		// The catalog reads every base at start-up, one change at a time: follow them once they settle.
		const later = () => {
			window.clearTimeout(this.#sync)
			this.#sync = window.setTimeout(() => this.#follow(), 500)
		}
		this.register(catalog.onChange(later))
		this.register(() => window.clearTimeout(this.#sync))
		this.register(() => {
			for (const key of [...this.#running.keys()]) this.#stop(key)
		})
		later()
	}

	#factory(): EmbedFactory | undefined {
		return (this.app as unknown as { embedRegistry?: { embedByExtension?: Record<string, EmbedFactory> } }).embedRegistry?.embedByExtension?.base
	}

	/** Starts the views that gained rules and stops those that lost them. */
	#follow(): void {
		const wanted = baseCatalog()?.withReminderRules() ?? []
		const keys = new Set(wanted.map((w) => `${w.base}#${w.view}`))
		for (const key of [...this.#running.keys()]) if (!keys.has(key)) this.#stop(key)
		for (const view of wanted) {
			const key = `${view.base}#${view.view}`
			if (!this.#running.has(key)) this.#start(key, view.base, view.view)
		}
		this.onChange()
	}

	#start(key: string, path: string, view: string): void {
		const factory = this.#factory()
		const file = this.app.vault.getFileByPath(path)
		if (typeof factory !== 'function' || !(file instanceof TFile)) return
		const { root, remove } = feedRoot(document.body, (entries) => {
			const run = this.#running.get(key)
			if (!run) return
			run.entries = entries.filter((e) => e.ruleReminders?.length)
			this.onChange()
		})
		let embed: BaseEmbed
		try {
			embed = factory({ app: this.app, containerEl: root, sourcePath: file.path, linktext: file.path }, file, `#${view}`)
		} catch (error) {
			// REPORT: an internal that changed. This view's rule reminders don't ring; nothing else is affected.
			console.error(`[Oxidian calendar] Could not run ${path} › ${view} for its reminders`, error)
			remove()
			return
		}
		this.#running.set(key, { embed, remove, entries: [] })
		this.addChild(embed)
		void embed.loadFile()
	}

	#stop(key: string): void {
		const run = this.#running.get(key)
		if (!run) return
		this.removeChild(run.embed)
		run.remove()
		this.#running.delete(key)
	}
}
