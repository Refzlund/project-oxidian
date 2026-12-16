/*
	──────────────────────────────
	   Which bases hold calendars
	──────────────────────────────
	"Bring in calendars" suggests every Month, Week and day or Schedule view in the vault. Suggestions
	are asked for at every key, so the calendar views of every `.base` file are read ahead and kept
	current as files change. It also knows which views have reminder rules, which run in the background
	so their reminders ring (rule-reminders.ts).
*/

import { parseYaml, TFile, type Plugin } from 'obsidian'
import { readReminderRules } from './reminder-rules'

/** One calendar view of a base, as the catalog keeps it. */
export interface CatalogView {
	name: string
	/** Whether the view has reminder rules (`entryReminders`) that give any reminder. */
	hasReminderRules: boolean
}

/**
 * @description A base's calendar views, in the base's order.
 * @param text - the `.base` file's text (YAML)
 * @param calendarTypes - the calendar views' type ids
 * @param parse - a YAML reader (Obsidian's `parseYaml`)
 * @returns empty for a base with none, or one that can't be read
 */
export function calendarViewsIn(text: string, calendarTypes: readonly string[], parse: (text: string) => unknown, reminderKey = 'entryReminders'): CatalogView[] {
	let parsed: unknown
	try {
		parsed = parse(text)
	} catch {
		// RECOVER: a base Bases can't read shows its own error; it holds no calendar to offer.
		return []
	}
	const views = (parsed as { views?: unknown } | null)?.views
	if (!Array.isArray(views)) return []
	return views
		.filter((view): view is Record<string, unknown> => !!view && typeof view === 'object' && calendarTypes.includes((view as { type?: unknown }).type as string))
		.filter((view) => typeof view.name === 'string' && view.name)
		.map((view) => ({ name: view.name as string, hasReminderRules: readReminderRules(view[reminderKey]).some((rule) => rule.reminders.length > 0) }))
}

/** Every base's calendar views, by path, kept current while the plugin runs. */
export class BaseCatalog {
	#byPath = new Map<string, CatalogView[]>()
	#listeners = new Set<() => void>()

	/**
	 * @param plugin - the plugin, whose lifetime the watching shares
	 * @param calendarTypes - the calendar views' type ids
	 */
	constructor(
		private readonly plugin: Plugin,
		private readonly calendarTypes: readonly string[]
	) {
		const { app } = plugin
		app.workspace.onLayoutReady(() => {
			for (const file of app.vault.getFiles()) void this.#read(file)
		})
		plugin.registerEvent(app.vault.on('create', (file) => file instanceof TFile && void this.#read(file)))
		plugin.registerEvent(app.vault.on('modify', (file) => file instanceof TFile && void this.#read(file)))
		plugin.registerEvent(app.vault.on('delete', (file) => this.#byPath.delete(file.path) && this.#changed()))
		plugin.registerEvent(
			app.vault.on('rename', (file, old) => {
				if (this.#byPath.delete(old)) this.#changed()
				if (file instanceof TFile) void this.#read(file)
			})
		)
	}

	/** Every calendar view in the vault: its base's path and its name, bases by path, views in their base's order. */
	all(): { base: string; view: string }[] {
		return [...this.#byPath.entries()].sort(([a], [b]) => a.localeCompare(b)).flatMap(([base, views]) => views.map((view) => ({ base, view: view.name })))
	}

	/** The calendar views with reminder rules, as `all` lists them. */
	withReminderRules(): { base: string; view: string }[] {
		return [...this.#byPath.entries()].sort(([a], [b]) => a.localeCompare(b)).flatMap(([base, views]) => views.filter((v) => v.hasReminderRules).map((view) => ({ base, view: view.name })))
	}

	/** Calls `fn` whenever a base's calendar views (or their reminder rules) change; returns how to stop. */
	onChange(fn: () => void): () => void {
		this.#listeners.add(fn)
		return () => this.#listeners.delete(fn)
	}

	#changed(): void {
		for (const fn of this.#listeners) fn()
	}

	async #read(file: TFile): Promise<void> {
		if (file.extension !== 'base') return
		const views = calendarViewsIn(await this.plugin.app.vault.cachedRead(file), this.calendarTypes, parseYaml)
		const before = JSON.stringify(this.#byPath.get(file.path) ?? [])
		if (views.length) this.#byPath.set(file.path, views)
		else this.#byPath.delete(file.path)
		if (JSON.stringify(views) !== before) this.#changed()
	}
}

let current: BaseCatalog | null = null

/** Set once by the calendar views' registration; null before (or with Bases off). */
export function setBaseCatalog(catalog: BaseCatalog | null): void {
	current = catalog
}

/** The catalog, or null when the calendar views aren't registered. */
export function baseCatalog(): BaseCatalog | null {
	return current
}
