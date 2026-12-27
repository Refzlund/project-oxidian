/*
	──────────────────────────────
	  Running views for reminders
	──────────────────────────────
	A calendar view's reminder rules (@oxidian/calendar views/reminder-rules.ts) give reminders to entries that exist only in
	that view: a birthday read from `Date of Birth` and repeated every year by the view. So the views
	that have rules are run out of sight for as long as Obsidian runs, and the reminder service rings
	what they hand over (reminders/index.ts), knowing whose rules each is by: the phone app may ring
	those of some views (reminders/schedule.ts `phoneWillRing`).

	→ KEY: each view is run unseen by view-runner.ts (an embed through Obsidian's internal embed
	  registry). Without it no view is run, rule reminders don't ring, and the Reminders panel says so;
	  the note's own reminders ring as always.
*/

import { Component, type App } from 'obsidian'
import type { CalendarEntry } from '../host'
import { baseCatalog } from './base-catalog'
import { canRunViews, runViewUnseen } from './view-runner'

/** A calendar view, by its `.base` file's path and its name. */
export interface RuleView {
	base: string
	view: string
}

/** An entry with reminders from a view's rules, and that view. */
export interface RuleEntry {
	entry: CalendarEntry
	by: RuleView
}

/** The views with reminder rules, run for their reminders, until the plugin unloads. */
export class RuleReminders extends Component {
	/** Each running view, by `base#view`: which it is, its embed, its element and the entries it last handed over. */
	#running = new Map<string, { stop: () => void; by: RuleView; entries: CalendarEntry[] }>()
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
		return canRunViews(this.app)
	}

	/** Every entry the running views hand over that has reminders from a rule: one for each view that gives it any. */
	entries(): RuleEntry[] {
		return [...this.#running.values()].flatMap(({ by, entries }) => entries.map((entry) => ({ entry, by })))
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

	/** Starts the views that gained rules and stops those that lost them. */
	#follow(): void {
		const wanted = baseCatalog()?.withReminderRules() ?? []
		const keys = new Set(wanted.map((w) => `${w.base}#${w.view}`))
		for (const key of [...this.#running.keys()]) if (!keys.has(key)) this.#stop(key)
		for (const view of wanted) {
			const key = `${view.base}#${view.view}`
			if (!this.#running.has(key)) this.#start(key, view)
		}
		this.onChange()
	}

	#start(key: string, by: RuleView): void {
		const run = { stop: () => {}, by, entries: [] as CalendarEntry[] }
		// Listed before it runs: a view can hand its entries over the moment it loads.
		this.#running.set(key, run)
		const stop = runViewUnseen(this.app, this, by.base, by.view, (entries) => {
			if (this.#running.get(key) !== run) return
			run.entries = entries.filter((e) => e.ruleReminders?.length)
			this.onChange()
		})
		if (stop) run.stop = stop
		else this.#running.delete(key)
	}

	#stop(key: string): void {
		const run = this.#running.get(key)
		if (!run) return
		run.stop()
		this.#running.delete(key)
	}
}
