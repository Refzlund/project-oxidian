/*
	──────────────────────────────
	   A calendar view in a base
	──────────────────────────────
	The `BasesView` Obsidian creates for each Calendar view in a base, which switches between the Day,
	Week, Month and Schedule layouts (a tab keeps its choice: mode-memory.ts). It reads
	the base's results into events, keeps today and the time current, watches the Calendars note, and
	mounts `CalendarRoot` into the view's container. All drawing is in the Svelte components.

	→ GOTCHA: Obsidian recreates `this.data` (and every `BasesEntry`) on each update, so nothing keeps
	  a reference to them; the entries are copied into the model as `CalendarEntry` values.
	→ The entries are read with the view's property lists (`ViewOptions.names`), so the options are
	  read FIRST, and a change to the lists (the view's Properties options, or the Calendars note) reads
	  the entries again.
	→ The base's own filters aren't in the public API. They are read from the `.base` file the view
	  sits in (an open base, or a `![[x.base]]` embed); a ```base block in a note can't be found, so
	  there the warning sees only this view's limit and filters.
	→ A view can also be run unseen for ANOTHER calendar ("Bring in calendars", include.ts). It then
	  draws nothing and hands its entries over (`feedOf`), read with its own options and pattern.
*/

import { colorValue, fromInstant, prop, propertyNames } from '@oxidian/calendar'
import { BasesView, moment, parseYaml, type BasesEntry, type BasesPropertyId, type Plugin, type QueryController, type TFile } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { uses12Hour } from '../editor/clock'
import { mount, unmount } from 'svelte'
import { readEntry } from '../entry'
import { calendarHost, type CalendarEntry } from '../host'
import CalendarRoot from './CalendarRoot.svelte'
import { filterWarning } from './filter-warning'
import { feedOf, feedWantsIncludes, IncludedCalendar, type Feed } from './include'
import { CalendarModel } from './model.svelte'
import { includeText, OPTION, readOptions, sameOptions, type CalendarMode, type Include } from './options'
import { layoutFor, ModeMemory } from './mode-memory'
import { LEGACY_VIEW_TYPES } from './view-type-migration'
import { FLAG_FONT } from './flag-font'
import { withPattern } from './pattern'
import { addToolbarButtons } from './toolbar-buttons'
import { openScheduleSidebar } from './schedule-sidebar'
import { readReminderRules, remindersFor, type ReminderRule } from './reminder-rules'
import { readRules, styleFor, valuesOf, type StyleRule } from './style-rules'

/** The view type in a `.base` file, namespaced so it can't clash with Obsidian's or other plugins'. */
export const VIEW_ID = 'oxidian-calendar'

/**
 * Every type a calendar view is saved as: Calendar, and the three it replaced, so a base not yet rewritten
 * by view-type-migration.ts is still listed as holding calendars (its views run once it is rewritten).
 */
export const CALENDAR_TYPES: readonly string[] = [VIEW_ID, ...Object.keys(LEGACY_VIEW_TYPES)]

/** The view option the Style rules are saved in (style-rules.ts). */
const STYLE_KEY = 'entryStyles'

/** The view option the reminder rules are saved in (reminder-rules.ts); the base catalog reads it too. */
export const REMINDER_RULES_KEY = 'entryReminders'

/** How often the clock is read; the now-line moves within this of each minute. */
const CLOCK_MS = 15_000

/** One calendar view in a base; see the section note. */
export class CalendarBasesView extends BasesView {
	type: string
	#plugin: Plugin
	#el: HTMLElement
	#model: CalendarModel
	#component: ReturnType<typeof mount> | null = null
	#started = false
	/** The `.base` file's filters, by its version, so the file is parsed once per change. */
	#baseFile: { key: string; filters: unknown; viewFilters: unknown; limit: unknown } | null = null
	/** Obsidian's query controller for this view, whose class runs a brought-in calendar (include.ts). */
	#controller: QueryController
	/** Where to hand the entries when this view is run for another calendar; null for an ordinary view. */
	#feed: Feed | null = null
	/** Fed, and also running its brought-in calendars (the Schedule sidebar's view). */
	#feedIncludes = false
	/** The calendar brought in, its entries so far, and why it couldn't be, if so. */
	#included = new Map<string, { runner: IncludedCalendar; entries: CalendarEntry[]; problem: string | null }>()
	/** The warning about this view's own filters and lists, kept apart from a brought-in calendar's problem. */
	#ownWarning: string | null = null
	/** The layout each tab was left on. */
	#modes: ModeMemory
	/**
	 * The tab and place the layout was last chosen for (`#tab`, joined); null until the view knows both.
	 * A new place (Bases reuses this object when another Calendar view of the base is picked) chooses again.
	 */
	#chosenFor: string | null = null

	/**
	 * @param controller - Obsidian's query controller for this base
	 * @param containerEl - the element below the Bases toolbar the view draws into
	 * @param plugin - the plugin, for the app and the Locations settings
	 */
	constructor(controller: QueryController, containerEl: HTMLElement, plugin: Plugin) {
		super(controller)
		this.type = VIEW_ID
		this.#plugin = plugin
		this.#el = containerEl
		this.#model = new CalendarModel(plugin)
		this.#controller = controller
		this.#modes = new ModeMemory(plugin.app)
		this.#model.onswitch = (mode) => {
			// Before Bases has given the view its config the place has no view name: nothing to key it by.
			const tab = this.config ? this.#tab() : null
			if (tab) this.#modes.set(tab.leaf, tab.place, mode)
		}
		this.#model.saveDefault = (mode) => this.config?.set(OPTION.mode, mode)
	}

	onload(): void {
		this.#start()
	}

	onunload(): void {
		if (this.#component) void unmount(this.#component)
		this.#component = null
		this.#included.clear()
		this.#el.empty()
		this.#started = false
	}

	onDataUpdated(): void {
		this.#start()
		this.#readOptions()
		this.#readEntries()
		if (!this.#feed) void this.#readWarning()
	}

	/** Mounts the calendar and starts its clock and settings watch, once. Obsidian may send data before or after loading the view. */
	#start(): void {
		if (this.#started) return
		this.#started = true
		const model = this.#model
		this.#feed = feedOf(this.#el)
		this.#feedIncludes = feedWantsIncludes(this.#el)
		try {
			const host = calendarHost()
			model.settings = host.settings()
			this.register(
				host.onSettingsChange(() => {
					model.settings = host.settings()
					// The Calendars note's Property Names and Colour by change what each note says: read them all again.
					this.#readOptions()
					this.#readEntries()
					if (!this.#feed) void this.#readWarning()
				})
			)
		} catch (error) {
			// REPORT at the view's boundary: without the calendar feature the view can only say so.
			console.error('Oxidian calendar: the calendar views need the calendar feature, which has not loaded', error)
			this.#el.empty()
			this.#el.createDiv({ cls: 'oxidian-calendar-error', text: 'The calendar has not loaded. Reload Obsidian, or check that the calendar is turned on in Oxidian’s settings.' })
			return
		}

		// Run for another calendar: nothing is drawn, so no clock and no Svelte.
		if (this.#feed) return

		// Settings → Calendar → Clock decides 12/24 hours wherever this view's own option says "auto".
		const store = (this.#plugin as Partial<OxidianPlugin>).settings
		if (store) this.register(store.onChange(() => this.#readOptions()))

		this.#tick()
		this.registerInterval(window.setInterval(() => this.#tick(), CLOCK_MS))
		// After sleep, or coming back to the window, the clock may be minutes behind: read it now.
		this.registerDomEvent(document, 'visibilitychange', () => this.#tick())
		this.registerDomEvent(window, 'focus', () => this.#tick())

		// Chosen before mounting when Bases has already given the view its config (a data update started
		// it). On `onload` it hasn't (Bases sets `config` right after loading the view), so the month
		// shows until the first data update chooses.
		this.#settleMode(false)
		const target = this.#el.createDiv({ cls: 'oxidian-calendar-host' })
		target.style.height = '100%'
		// Flags in Style rules: the flag font first (Windows only; see flag-font.ts), Obsidian's after it.
		target.style.fontFamily = `"${FLAG_FONT}", var(--font-interface)`
		this.#component = mount(CalendarRoot, { target, props: { model } })

		// The Style and Reminders buttons beside Filter, while this calendar is the base's view.
		addToolbarButtons(this, this.#el, {
			app: this.app,
			properties: () => this.allProperties.map((id) => ({ id, name: this.config?.getDisplayName(id) ?? id })),
			styleRules: () => this.styleRules(),
			saveStyleRules: (rules) => this.saveStyleRules(rules),
			reminderRules: () => this.reminderRules(),
			saveReminderRules: (rules) => this.saveReminderRules(rules),
			hour12: () => this.#model.options.hour12,
			// Only `.base` files are run for their rules (base-catalog.ts); a code block's view has no base file.
			rulesRing: () => !!this.#baseFileOf(),
			openSchedule: () => void openScheduleSidebar(this.app)
		})
	}

	/** Reads today, the minute and the zone into the model. */
	#tick(): void {
		const model = this.#model
		const zone = calendarHost().zone()
		const now = fromInstant(Date.now(), zone)
		model.zone = zone
		model.today = now.day
		model.nowMinutes = now.minutes
	}

	/**
	 * Copies the base's results into events, read with the view's property lists. Notes without a readable
	 * start aren't events and are skipped.
	 */
	#readEntries(): void {
		const results = this.data?.data ?? []
		const names = this.#model.options.names
		const rules = this.styleRules()
		const reminderRules = this.reminderRules()
		const entries: CalendarEntry[] = []
		for (const result of results) {
			const file = result.file
			if (file.extension !== 'md') continue
			const properties = this.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined
			if (!properties) continue
			const entry = readEntry(file, properties, names)
			if (!entry) continue
			const read = (id: string) => valuesOf(properties, id, (other) => result.getValue(other as BasesPropertyId)?.toString() ?? null)
			const style = rules.length ? styleFor(rules, read) : null
			const ruleReminders = reminderRules.length ? remindersFor(reminderRules, read) : []
			entries.push(withPattern({ ...entry, colorValue: this.#colorValue(result, properties), style, ruleReminders }, this.#model.options.pattern, properties))
		}
		// The brought-in calendars' notes, after this view's own, in the list's order; a note shown twice is
		// shown once, as the first to show it reads it.
		const shown = new Set(entries.map((e) => e.file.path))
		for (const { entries: brought } of this.#included.values()) {
			for (const entry of brought) {
				if (shown.has(entry.file.path)) continue
				shown.add(entry.file.path)
				entries.push(entry)
			}
		}
		// A fed view hands them over instead of drawing; it has brought-in entries only when asked (`#bringIn`).
		if (this.#feed) {
			this.#feed(entries)
			return
		}
		// A saved new event's note left out once the cache has read it is one this view's filters exclude.
		this.#model.receive(entries, (path) => !!this.app.metadataCache.getCache(path)?.frontmatter)
	}

	/**
	 * Runs the calendars this view brings in (its "Bring in calendars" list): those no longer listed stop,
	 * those newly listed start, the rest keep running. In the list's order, which is the order they show in.
	 */
	#bringIn(): void {
		const wanted = this.#feed && !this.#feedIncludes ? [] : this.#model.options.includes
		const keys = wanted.map(includeText)
		for (const [key, { runner }] of this.#included) {
			if (keys.includes(key)) continue
			this.removeChild(runner)
			this.#included.delete(key)
		}
		const kept = new Map(this.#included)
		this.#included.clear()
		wanted.forEach((include, i) => {
			const running = kept.get(keys[i])
			if (running) this.#included.set(keys[i], running)
			else this.#run(include, keys[i])
		})
		this.#readEntries()
		this.#showWarning()
	}

	/**
	 * Starts one brought-in calendar under `key`; its entries keep the colours and styles its own view gave
	 * them. Listed BEFORE it starts: a problem can be reported the moment it loads.
	 */
	#run(include: Include, key: string): void {
		const runner = new IncludedCalendar(this.app, this.#controller, this.#el, include, this.#baseFileOf(), CALENDAR_TYPES, (result) => {
			const slot = this.#included.get(key)
			if (slot?.runner !== runner) return
			if ('problem' in result) {
				slot.entries = []
				slot.problem = result.problem
			} else {
				// → NOTE: no colour of this view's own: an entry shows as its calendar shows it (a first version
				//   coloured them by the calendar's name, so they looked different here; Arthur, 2026-12-16).
				slot.entries = result.entries.map((e) => ({ ...e, from: result.name }))
				slot.problem = null
			}
			this.#readEntries()
			this.#showWarning()
		})
		this.#included.set(key, { runner, entries: [], problem: null })
		this.addChild(runner)
	}

	/** Shows this view's own warning and the brought-in calendars' problems together. */
	#showWarning(): void {
		const problems = [...this.#included.values()].map((slot) => slot.problem)
		this.#model.warning = [this.#ownWarning, ...problems].filter(Boolean).join(' ') || null
	}

	/** This view's Style rules, as saved in the base (`entryStyles`). */
	styleRules(): StyleRule[] {
		return readRules(this.config?.get(STYLE_KEY))
	}

	/** This view's reminder rules, as saved in the base (`entryReminders`). */
	reminderRules(): ReminderRule[] {
		return readReminderRules(this.config?.get(REMINDER_RULES_KEY))
	}

	/** Saves this view's reminder rules into the base; none removes the option. */
	saveReminderRules(rules: ReminderRule[]): void {
		this.config?.set(REMINDER_RULES_KEY, rules.length ? rules : null)
	}

	/**
	 * Saves this view's Style rules into the base; Bases then sends a data update, which redraws the entries.
	 * @param rules - every rule, in order; none removes the option
	 */
	saveStyleRules(rules: StyleRule[]): void {
		this.config?.set(STYLE_KEY, rules.length ? rules : null)
	}

	/**
	 * The note's value of the property events are coloured by: this view's Colour by, else the vault's
	 * (Settings → Calendar). A note property is read from the note itself, so a list gives its first item;
	 * a file property or formula (`file.folder`) is read through Bases.
	 */
	#colorValue(result: BasesEntry, properties: Record<string, unknown>): string | null {
		const byView = this.#model.options.colorBy
		if (!byView) {
			const byVault = this.#model.settings.colorBy
			return byVault ? colorValue(prop(properties, byVault)) : null
		}
		if (/^note\./i.test(byView)) return colorValue(prop(properties, byView.slice(5)))
		const text = result.getValue(byView as BasesPropertyId)?.toString()
		return text && text !== 'null' ? colorValue(text) : null
	}

	/**
	 * Reads the view options saved in the base. When the property lists changed, the entries are read again
	 * (on a data update they are read right after anyway; a settings change has no data update).
	 * @returns true when the lists changed
	 */
	#readOptions(): boolean {
		const clock = (this.#plugin as Partial<OxidianPlugin>).settings?.data?.calendar?.clock ?? 'auto'
		const options = readOptions((key) => this.config?.get(key), this.#model.settings, uses12Hour(clock, moment.locale()))
		// → GOTCHA: the layout is settled even when the options are unchanged: a view with every option at
		//   its default reads the same as the model's starting options, and its tab's memory must still apply.
		if (sameOptions(options, this.#model.options)) {
			this.#settleMode(false)
			return false
		}
		const namesChanged = JSON.stringify(options.names) !== JSON.stringify(this.#model.options.names)
		const includesChanged = JSON.stringify(options.includes) !== JSON.stringify(this.#model.options.includes)
		const opensOnChanged = options.mode !== this.#model.options.mode
		this.#model.options = options
		this.#settleMode(opensOnChanged)
		this.#moveLegacyInclude(options.includes)
		if (includesChanged) this.#bringIn()
		return namesChanged
	}

	/**
	 * Shows the layout this tab was left on, else the view's "Opens on" (`layoutFor` says when). Not for a
	 * view run unseen, which draws nothing.
	 * @param opensOnChanged - "Opens on" was just changed; a tab that hasn't switched itself follows it
	 */
	#settleMode(opensOnChanged: boolean): void {
		if (this.#feed) return
		const tab = this.config ? this.#tab() : null
		const chosen = layoutFor({
			chosenFor: this.#chosenFor,
			// No config yet: nothing known. Config but no tab: a hover preview, which follows "Opens on".
			at: !this.config ? null : tab ? `${tab.leaf}#${tab.place}` : '',
			opensOnChanged,
			remembered: tab ? this.#modes.get(tab.leaf, tab.place) : null,
			opensOn: this.#model.options.mode
		})
		if (!chosen) return
		this.#chosenFor = chosen.chosenFor
		const mode: CalendarMode = chosen.mode
		if (mode === this.#model.mode) return
		this.#model.mode = mode
		this.#model.popover = null
	}

	/**
	 * The tab this calendar is in (its leaf id) and its place there: the base and view name, and the
	 * embedding note when it is embedded. Null when it is in no tab (run unseen, or not yet attached).
	 */
	#tab(): { leaf: string; place: string } | null {
		let found: { leaf: string; place: string } | null = null
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (found) return
			const view = leaf.view as { file?: TFile | null; containerEl?: HTMLElement }
			const id = (leaf as unknown as { id?: unknown }).id
			if (typeof id !== 'string' || !view.containerEl?.contains(this.#el)) return
			const embed = this.#el.closest('.internal-embed')?.getAttribute('src')
			found = { leaf: id, place: `${view.file?.path ?? ''}|${embed ?? ''}|${this.config?.name ?? ''}` }
		})
		return found
	}

	/**
	 * Moves the first version's single "Bring in a calendar" choice (Base and View) into the list, once,
	 * so it shows and can be removed there. The calendars brought in don't change.
	 */
	#moveLegacyInclude(includes: Include[]): void {
		if (this.#feed || !this.config?.get(OPTION.legacyIncludeBase)) return
		this.config.set(OPTION.bringIn, includes.map(includeText))
		this.config.set(OPTION.legacyIncludeBase, null)
		this.config.set(OPTION.legacyIncludeView, null)
	}

	/** Works out the filter warning from this view's limit and filters and, when it can be found, the base file's filters. */
	async #readWarning(): Promise<void> {
		const own = { limit: this.config?.get('limit'), viewFilters: this.config?.get('filters') }
		const file = this.#baseFileOf()
		let fromFile: { filters: unknown; viewFilters: unknown; limit: unknown } | null = null
		if (file) {
			const key = `${file.path}@${file.stat.mtime}@${this.config?.name ?? ''}`
			if (this.#baseFile?.key !== key) this.#baseFile = { key, ...(await this.#parseBase(file)) }
			fromFile = this.#baseFile
		}
		const filter = filterWarning({
			baseFilters: fromFile?.filters,
			viewFilters: own.viewFilters ?? fromFile?.viewFilters,
			limit: own.limit ?? fromFile?.limit,
			startNames: this.#model.options.names.start
		})
		this.#ownWarning = filter
		this.#showWarning()
	}

	/** Reads the base file's filters, and this view's own entry in it (matched by name). */
	async #parseBase(file: TFile): Promise<{ filters: unknown; viewFilters: unknown; limit: unknown }> {
		const none = { filters: undefined, viewFilters: undefined, limit: undefined }
		let parsed: unknown
		try {
			parsed = parseYaml(await this.app.vault.cachedRead(file))
		} catch {
			// RECOVER: a base file Bases can't read shows its own error; the warning then has nothing to go on.
			return none
		}
		if (!parsed || typeof parsed !== 'object') return none
		const base = parsed as { filters?: unknown; views?: { name?: unknown; filters?: unknown; limit?: unknown }[] }
		const view = Array.isArray(base.views) ? base.views.find((v) => v && v.name === this.config?.name) : undefined
		return { filters: base.filters, viewFilters: view?.filters, limit: view?.limit }
	}

	/** The `.base` file this view is showing: the open base, or the base a note embeds here. */
	#baseFileOf(): TFile | null {
		let found: TFile | null = null
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (found) return
			const view = leaf.view as { file?: TFile | null; containerEl?: HTMLElement }
			if (!view.containerEl?.contains(this.#el) || !view.file) return
			if (view.file.extension === 'base') {
				found = view.file
				return
			}
			const src = this.#el.closest('.internal-embed')?.getAttribute('src')
			const linked = src ? this.app.metadataCache.getFirstLinkpathDest(src.split('#')[0], view.file.path) : null
			if (linked?.extension === 'base') found = linked
		})
		return found
	}
}
