/*
	──────────────────────────────
	   Reminders in Obsidian
	──────────────────────────────
	Rings the calendar's reminders while Obsidian runs, worked out on this device
	from its own notes with the engine's `planReminders` (the server never sends one).

	  which events  → notes with `Start` inside the Calendars note's Calendar Folders, but for
	                  copies in an AI access's lanes, which stand for others
	                  (Ink notes never remind: the engine skips them), read with the
	                  vault's property lists; and the entries calendar views' reminder
	                  rules give reminders to (views/rule-reminders.ts), with those
	  when planned  → the next two days, plus the last hour for missed ones; again on
	                  any calendar note change, the Calendars note changing, every
	                  10 minutes, and when the window wakes (focus, visibility)
	  when checked  → a timer for the next reminder, and a 30-second tick as a net,
	                  so a reminder rings within 30 s even after the computer slept

	→ KEY: what has rung, and what is snoozed, lives in this device's local storage
	  (`app.saveLocalStorage`, per vault), so a reload never repeats a reminder.
	→ An event created or changed so that a reminder's moment is already past does
	  NOT ring a "missed" reminder for it: those keys are silenced when the change
	  arrives. Missed reminders are for Obsidian being closed or the computer asleep.
	→ "Only when my phone isn't reminding me": the server's reminder status
	  (through the sync controller) is asked when a reminder is due; this device
	  stays quiet only while a phone reported, within 24 hours, that its reminders
	  are on and planned past this one (`phoneWillRing`). One that a calendar's rule
	  gives needs more: the phone rings only the rules of the calendar it shows, so
	  it must have named that view since the server got the last change to the note,
	  the view's base and the Calendars note, and the server must have them as they
	  are here (`#phoneHasRule`). No sync, offline, no answer, or a phone app that names
	  none: it rings. A snoozed reminder always rings here.
*/

import { getLanguage, TFile, type App, type TAbstractFile } from 'obsidian'
import { CALENDARS_NOTE, fromInstant, planReminders, propertyNames, readEventIn, type CalEvent, type PropertyNames } from '@oxidian/calendar'
import type OxidianPlugin from '../../../main'
import { reminds } from '../editor/calendars-note'
import { uses12Hour } from '../editor/clock'
import { deviceZone } from '../editor/calendar-host'
import type { CalendarSettingsSource } from '../editor/settings-source'
import { showReminder } from './notify'
import { MISSED_WINDOW_MS, nextRing, onceEach, ringsHere, type PhoneReminderStatus, readMemory, reminderBody, reminderKey, snooze, takeDue, type DueReminder, type ReminderMemory, type Ring } from './schedule'
import { remindMode } from './device-choice'
import type { RuleEntry, RuleView } from '../views/rule-reminders'

/** One upcoming reminder, as the Reminders panel lists it (`ruleViews` set for a rule's). */
export type UpcomingReminder = DueReminder

/** Where this device's reminder memory is kept (per vault). */
const STORAGE_KEY = 'oxidian-calendar-reminders'
/** How far ahead reminders are planned. */
const HORIZON_DAYS = 2
/** How often the plan is made again even when nothing changed (day changes, long sleeps). */
const REPLAN_MS = 10 * 60_000
/** The safety net: how often due reminders are looked for besides the timer. */
const TICK_MS = 30_000
/** How long the phones' reminder status is trusted before the server is asked again. */
const PHONE_STATUS_MAX_AGE_MS = 5 * 60_000
/** How long a reminder waits for the server to say whether the phone rings it. After that it rings here. */
const ANSWER_MS = 10_000
/** How long after start-up rule entries count as the views starting, not as edits (see `rulesChanged`). */
const RULES_SETTLE_MS = 60_000
/** The most reminders planned at once (two days of a busy calendar fit easily). */
const PLAN_LIMIT = 1000

/** An event with the note it's in, and the calendar view whose reminder rules its reminders come from, if so. */
export type NoteEvent = CalEvent & { path: string; ruledBy?: RuleView }

/** One reminder the engine planned for a `NoteEvent`. */
type Planned = ReturnType<typeof planReminders<NoteEvent>>[number]

/** What the Reminders panel asks of the reminder service. */
export interface ReminderService {
	/** The reminders coming in the next `days`, soonest first. */
	upcoming(days: number): UpcomingReminder[]
	/** Whether calendar views can be run for their reminder rules in this Obsidian. */
	rulesRun(): boolean
	/** The vault's event notes as reminders read them (Calendar Folders, the vault's property lists); for the Schedule sidebar. */
	notes(): NoteEvent[]
	/** Calls `fn` after the notes are read again (a change, or the 10-minute replan); returns an unsubscribe. */
	onNotesChange(fn: () => void): () => void
}

let service: ReminderService | null = null

/** Set by `features/calendar/index.ts` while the plugin runs. */
export function setReminderService(next: ReminderService | null): void {
	service = next
}

/** The reminder service, or null before the calendar has loaded. */
export function reminderService(): ReminderService | null {
	return service
}

/** What `asked` answers, or null when it takes longer than `ms`: nothing the server is asked for has an end of its own. */
function within<T>(ms: number, asked: Promise<T>): Promise<T | null> {
	return Promise.race([asked, new Promise<null>((resolve) => window.setTimeout(() => resolve(null), ms))])
}

/** The reminder service: one per plugin load. */
export class Reminders {
	#events = new Map<string, NoteEvent>()
	#plan: DueReminder[] = []
	#memory: ReminderMemory
	#timer: number | null = null
	#replanSoon: number | null = null
	/** Oxidian was switched off, or reloaded: another service may ring by now. A reminder that was shown before still stands there, with its buttons. */
	#ended = false
	/** Before the first full scan, every event is "new"; only later changes are silenced. */
	#scanned = false
	#listeners = new Set<() => void>()

	/** See `ReminderService.notes`. */
	notes(): NoteEvent[] {
		return [...this.#events.values()]
	}

	/** See `ReminderService.onNotesChange`. */
	onNotesChange(fn: () => void): () => void {
		this.#listeners.add(fn)
		return () => this.#listeners.delete(fn)
	}

	/**
	 * @param ruleEntries - the entries calendar views' reminder rules give reminders to (`ruleReminders`);
	 *   call `rulesChanged` when they change
	 */
	constructor(
		private readonly plugin: OxidianPlugin,
		private readonly settings: CalendarSettingsSource,
		private readonly ruleEntries: () => RuleEntry[] = () => []
	) {
		this.#memory = readMemory(plugin.app.loadLocalStorage(STORAGE_KEY))
	}

	get #app(): App {
		return this.plugin.app
	}

	/** Starts listening; everything is released by the plugin on unload. */
	start(): void {
		const { app } = this.plugin
		const plugin = this.plugin
		app.workspace.onLayoutReady(() => this.#rescan())
		plugin.registerEvent(app.metadataCache.on('changed', (file) => this.#update(file)))
		plugin.registerEvent(app.metadataCache.on('resolved', () => this.#scanned || this.#rescan()))
		plugin.registerEvent(app.vault.on('delete', (file) => this.#remove(file.path)))
		plugin.registerEvent(
			app.vault.on('rename', (file, oldPath) => {
				this.#remove(oldPath)
				this.#update(file)
			})
		)
		plugin.register(this.settings.onChange(() => this.#rescan()))
		plugin.register(plugin.lanes.onChange(() => this.#scanned && this.#rescan()))
		plugin.register(plugin.settings.onChange(() => this.#replan()))
		plugin.registerInterval(window.setInterval(() => this.#replan(), REPLAN_MS))
		plugin.registerInterval(window.setInterval(() => this.#check(), TICK_MS))
		// A computer waking from sleep, or Obsidian brought back, plans and rings what's due at once.
		plugin.registerDomEvent(window, 'focus', () => this.#replan())
		plugin.registerDomEvent(document, 'visibilitychange', () => document.visibilityState === 'visible' && this.#replan())
		plugin.register(() => {
			this.#ended = true
			if (this.#timer !== null) window.clearTimeout(this.#timer)
			if (this.#replanSoon !== null) window.clearTimeout(this.#replanSoon)
		})
	}

	/** Each rule entry's reminders as last seen (its note → what was planned from), to notice a change. */
	#ruleSeen = new Map<string, string>()
	/** When this service started: rule entries arriving in the first minute are the views starting up. */
	#startedAt = Date.now()

	/**
	 * The reminder rules' entries changed (a view handed over new ones): plan again soon. A rule entry that
	 * is new or changed once the views have started (a rule edited, an event created) has its past
	 * reminders silenced, as a note's are, so an edit never rings a "missed" one. Those arriving while
	 * the views start up are what was missed while Obsidian was closed, and may ring.
	 */
	rulesChanged(): void {
		const settled = Date.now() - this.#startedAt > RULES_SETTLE_MS
		for (const event of this.#ruleEvents()) {
			const seen = JSON.stringify([event.start, event.startMinutes, event.length, event.rule, event.until, event.pauses, event.changes, event.reminders])
			const id = `${event.path}|${JSON.stringify(event.reminders)}`
			if (this.#ruleSeen.get(id) === seen) continue
			this.#ruleSeen.set(id, seen)
			if (settled && this.#scanned) this.#silencePast(event)
		}
		this.#replanLater()
	}

	/**
	 * @description The reminders coming in the next `days`, soonest first, whether or not this device rings
	 * them (Settings can turn that off); for the Reminders panel.
	 */
	upcoming(days: number): UpcomingReminder[] {
		const now = Date.now()
		const zone = deviceZone()
		return this.#planned(now, days, zone, fromInstant(now, zone).day)
	}

	/** The rule entries as events that remind with the rules' reminders only. */
	#ruleEvents(): NoteEvent[] {
		return this.ruleEntries()
			.filter(({ entry }) => entry.ruleReminders?.length)
			.map(({ entry, by }) => ({ ...entry.event, reminders: entry.ruleReminders ?? [], path: entry.file.path, ruledBy: by }))
	}

	/**
	 * Plans every reminder from `from` for `days`: the notes' own, then the rules'. One ringing both give
	 * (same note, day and moment) is planned once (`onceEach`).
	 */
	#planned(from: number, days: number, zone: string, today: string): DueReminder[] {
		const twelveHour = uses12Hour(this.plugin.settings.data.calendar.clock, getLanguage())
		const events = [...this.#events.values(), ...this.#ruleEvents()]
		const planned = planReminders(events, from, days, zone, this.settings.get().defaultReminders, PLAN_LIMIT)
		return onceEach(planned.map((p) => this.#due(p, today, twelveHour)))
	}

	/** One planned reminder as it rings. */
	#due(p: Planned, today: string, twelveHour: boolean): DueReminder {
		return {
			key: reminderKey(p.event.path, p.occurrence.original, p.at),
			at: p.at,
			path: p.event.path,
			title: p.event.title.trim() || '(No title)',
			body: reminderBody(p.occurrence, p.event.location, today, twelveHour),
			...(p.event.ruledBy ? { ruleViews: [p.event.ruledBy] } : {})
		}
	}

	/** Reads every note in the Calendar Folders again (on load, and when the folders change). */
	#rescan() {
		const folders = this.settings.get().folders
		const names = this.#names()
		this.#events.clear()
		for (const file of this.#app.vault.getMarkdownFiles()) {
			if (!reminds(file.path, folders, this.plugin.lanes)) continue
			const event = this.#read(file, names)
			if (event) this.#events.set(file.path, event)
		}
		this.#scanned = true
		this.#replan()
	}

	/** The vault's property lists (a Calendars note change rescans, so they are never stale for long). */
	#names(): PropertyNames {
		return propertyNames(this.settings.get().propertyNames)
	}

	/** The event in a note, or null when it has no readable `Start`. */
	#read(file: TFile, names: PropertyNames): NoteEvent | null {
		const frontmatter = this.#app.metadataCache.getFileCache(file)?.frontmatter
		const event = frontmatter ? readEventIn(frontmatter, file.basename, names)?.event : null
		return event ? { ...event, path: file.path } : null
	}

	/** One note changed (an edit here, or one arriving through sync). */
	#update(file: TAbstractFile) {
		if (!(file instanceof TFile) || file.extension !== 'md') return
		const event = reminds(file.path, this.settings.get().folders, this.plugin.lanes) ? this.#read(file, this.#names()) : null
		if (event) {
			this.#events.set(file.path, event)
			if (this.#scanned) this.#silencePast(event)
		} else if (!this.#events.delete(file.path)) return
		this.#replanLater()
	}

	#remove(path: string) {
		if (this.#events.delete(path)) this.#replanLater()
	}

	/** Marks a changed event's already-past reminders as rung, so an edit never rings a "missed" one. */
	#silencePast(event: NoteEvent) {
		const now = Date.now()
		const past = planReminders([event], now - MISSED_WINDOW_MS, 1, deviceZone(), this.settings.get().defaultReminders, PLAN_LIMIT)
		const fired = { ...this.#memory.fired }
		let changed = false
		for (const p of past) {
			if (p.at > now) break
			const key = reminderKey(event.path, p.occurrence.original, p.at)
			if (!(key in fired)) {
				fired[key] = p.at
				changed = true
			}
		}
		if (changed) this.#remember({ ...this.#memory, fired })
	}

	/** Several notes change at once when sync catches up: plan once, a moment later. */
	#replanLater() {
		if (this.#replanSoon !== null) window.clearTimeout(this.#replanSoon)
		this.#replanSoon = window.setTimeout(() => {
			this.#replanSoon = null
			this.#replan()
		}, 500)
	}

	/** Plans the coming reminders and rings what's due. */
	#replan() {
		if (!this.#scanned) return
		this.#planAndRing()
		// After planning, so a listener that fails can never stop reminders ringing.
		for (const fn of this.#listeners) fn()
	}

	/** Plans the coming reminders and rings what's due (`#replan`'s work). */
	#planAndRing() {
		if (remindMode(this.plugin.app, this.plugin.settings.data.calendar.remindOnThisDevice) === 'never') {
			this.#plan = []
			this.#schedule()
			return
		}
		const now = Date.now()
		const zone = deviceZone()
		// From an hour back, so reminders missed while Obsidian was closed or asleep are found too.
		this.#plan = this.#planned(now - MISSED_WINDOW_MS, HORIZON_DAYS, zone, fromInstant(now, zone).day)
		this.#check()
	}

	/** Rings what's due now and sets the timer for the next one. */
	#check() {
		if (remindMode(this.plugin.app, this.plugin.settings.data.calendar.remindOnThisDevice) === 'never') {
			this.#schedule()
			return
		}
		const { ring, memory } = takeDue(this.#plan, this.#memory, Date.now())
		const count = (m: ReminderMemory) => Object.keys(m.fired).length + Object.keys(m.snoozed).length
		// (Saved only when something rang, was dropped or forgotten, not on every quiet tick.)
		if (ring.length || count(memory) !== count(this.#memory)) this.#remember(memory)
		this.#schedule()
		if (!ring.length) return
		// (Remembered as rung above, before any wait, so a tick meanwhile can't ring them twice.)
		if (remindMode(this.plugin.app, this.plugin.settings.data.calendar.remindOnThisDevice) !== 'phone-quiet') {
			for (const one of ring) void showReminder(one, this.#actions)
			return
		}
		void within(ANSWER_MS, this.#phones()).then((phones) => {
			const now = Date.now()
			// A snooze asked for here rings here whatever the phone does, and so does a rule's reminder that no phone rings.
			for (const one of ring) {
				if (ringsHere(one, phones, now)) void showReminder(one, this.#actions)
				else if (one.reminder.ruleViews) void this.#phoneHasRule(one, one.reminder.ruleViews, phones, now).then((has) => has || void showReminder(one, this.#actions))
			}
		})
	}

	/**
	 * Whether a phone that names one of `views` knows the note and those views' bases as they are here (and the Calendars note,
	 * whose property names tell what starts an entry). It has them from the server, so one that isn't synced or still waits is
	 * none it can remind of; and it tells what it has with each refresh, so a report that began before the last change may come
	 * from a phone that didn't get it, and has had no signal since. Any doubt is no.
	 * → KEY: that change is when the server got it. The file's own time is when it was written, which may be long before: on a
	 *   computer that was offline, or for a note that was only moved.
	 */
	async #phoneHasRule(ring: Ring, views: readonly RuleView[], phones: readonly PhoneReminderStatus[] | null, now: number): Promise<boolean> {
		const engine = this.plugin.sync?.engine
		if (!engine) return false
		const paths = [ring.reminder.path, ...views.map((view) => view.base)]
		if (this.#app.vault.getFileByPath(CALENDARS_NOTE)) paths.push(CALENDARS_NOTE)
		try {
			// No hash of a note's very bytes: `not-exact` then says that the server has its text, which is what counts.
			const same = engine.atServer(paths, () => ({ update: () => {}, digest: () => '' }))
			const answers = await within(ANSWER_MS, Promise.all([same, engine.api.filesAt(paths)]))
			if (!answers) return false
			const [found, { files }] = answers
			const asHere = paths.every((path) => {
				const at = found.get(path)
				return at?.state === 'synced' || (at?.state === 'refused' && at.reason === 'not-exact')
			})
			const changed = Math.max(...paths.map((path) => files[path]?.changed ?? Number.POSITIVE_INFINITY))
			return asHere && !ringsHere(ring, phones?.filter((phone) => phone.at > changed) ?? null, now)
		} catch (error) {
			// RECOVER: as when the phones can't be asked, this device rings.
			console.warn('[Oxidian calendar] Could not ask the server whether it has a reminder\'s note; ringing here.', error)
			return false
		}
	}

	/** The phones' last report, asked of the server at most every few minutes; null when it can't be asked. */
	#phoneCache: { at: number; phones: PhoneReminderStatus[] | null } | null = null

	async #phones(): Promise<PhoneReminderStatus[] | null> {
		const now = Date.now()
		if (this.#phoneCache && now - this.#phoneCache.at < PHONE_STATUS_MAX_AGE_MS) return this.#phoneCache.phones
		let phones: PhoneReminderStatus[] | null = null
		try {
			// (`sync` is set after the calendar loads; it's there by the time a reminder is due.)
			phones = (await this.plugin.sync?.phoneReminderStatus())?.phones ?? null
		} catch (error) {
			// RECOVER: without an answer the phone may not ring, so this device rings (the safe side).
			console.warn('[Oxidian calendar] Could not ask the server whether the phone is reminding; ringing here.', error)
		}
		this.#phoneCache = { at: now, phones }
		return phones
	}

	#schedule() {
		if (this.#timer !== null) window.clearTimeout(this.#timer)
		this.#timer = null
		if (remindMode(this.plugin.app, this.plugin.settings.data.calendar.remindOnThisDevice) === 'never') return
		const now = Date.now()
		const next = nextRing(this.#plan, this.#memory, now)
		if (next === null) return
		// Long timers drift while a computer sleeps; the tick and the replan catch up.
		this.#timer = window.setTimeout(() => this.#check(), Math.min(Math.max(0, next - now), REPLAN_MS))
	}

	#remember(memory: ReminderMemory) {
		this.#memory = memory
		this.#app.saveLocalStorage(STORAGE_KEY, memory)
	}

	#actions = {
		open: (path: string) => {
			const file = this.#app.vault.getFileByPath(path)
			if (file) void this.#app.workspace.getLeaf(false).openFile(file)
		},
		snooze: (ring: Ring) => {
			// (The plan and what is remembered are the next service's now: this one rings again what was snoozed here, and nothing else.)
			if (this.#ended) return void window.setTimeout(() => void showReminder({ ...ring, missed: false }, this.#actions), Math.max(1, this.plugin.settings.data.calendar.snoozeMinutes) * 60_000)
			this.#remember(snooze(this.#memory, ring.reminder, Date.now(), this.plugin.settings.data.calendar.snoozeMinutes))
			this.#schedule()
		},
		snoozeMinutes: () => this.plugin.settings.data.calendar.snoozeMinutes
	}
}
