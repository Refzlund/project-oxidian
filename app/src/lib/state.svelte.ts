/*
	──────────────────────────────
	        The app's state
	──────────────────────────────
	One store for every screen: the native status, the local copy (snapshot), this phone's prefs,
	and everything derived from them (calendar settings, events read by the engine, handwriting).

	→ KEY: the Kotlin side owns the data. Screens never edit `snapshot` themselves: they `send` a
	  command and the store reloads the snapshot the native side updated.
	→ KEY: events from Kotlin (`changed`, `status`, `launch`) are a bonus, not a contract: the
	  listener permission may be refused, so the store ALSO polls every 5 s while the app is shown
	  and reloads whenever it becomes visible.
	→ GOTCHA: `snapshot` and `status` are `$state.raw` and replaced whole, so a poll that finds
	  nothing new (same `updated`) re-derives nothing.
	→ KEY: screens build commands in the STANDARD property names; `send`/`sendAll` rename them to each
	  note's own names (the lists it was read with) at one place, `sendWithFreeName` → `toNoteCommand`.
*/

import { readCalendarSettings, type Day, type PropertyNames } from '@oxidian/calendar'
import { entriesOf, inkDays, type Entry } from './calendar/entries'
import { deadlinesByFile } from './calendar/deadlines'
import { namesLookup, notesByFile, toNoteCommand, type NoteNames } from './calendar/note-keys'
import { findEntry, newEventNames, shownThenFolders, viewEntriesOf } from './calendar/views'
import { SnapshotRequests, snapshotChanged } from './snapshot-requests'
import { localeClock, type ClockStyle } from './calendar/format'
import { dayOfDate, viewerZone } from './calendar/now'
import { call, listen, sendCommand } from './native'
import { browserSocket, LiveUpdates } from './live-updates'
import type { CalendarPref, Command, CommandResult, Launch, Prefs, Snapshot, Status } from './native/contract'
import { supporterLook } from './settings/about-taps'
import { CALENDARS_NOTE } from '@oxidian/calendar'

const EMPTY: Snapshot = { events: [], calendars: null, calendarsFileId: null, notes: {}, updated: null }
const DEFAULT_PREFS: Prefs = { alarms: false, snoozeMinutes: 5, clock: 'auto', weekStart: 1, calendar: 'auto', updateCheck: true, updateAsk: true }
const POLL_MS = 5000

/** The app's shared state and the actions that change it. */
class AppState {
	/** The native status; null until the first answer. */
	status = $state.raw<Status | null>(null)
	snapshot = $state.raw<Snapshot>(EMPTY)
	prefs = $state.raw<Prefs>(DEFAULT_PREFS)
	/** True once status, snapshot and prefs have loaded once. */
	ready = $state(false)
	/** The last error loading from the native side, shown on screen; null when fine. */
	loadError = $state<string | null>(null)
	/** The current time, ticking every 30 s (now-lines, "starts in"). */
	now = $state(Date.now())

	readonly zone = viewerZone()
	today: Day = $derived(dayOfDate(new Date(this.now)))
	nowMinutes = $derived.by(() => {
		const d = new Date(this.now)
		return d.getHours() * 60 + d.getMinutes()
	})
	settings = $derived(readCalendarSettings(this.snapshot.calendars))
	/** The calendar view shown, its warnings and the views to choose from; absent from an empty snapshot. */
	calendar = $derived(this.snapshot.calendar)
	/** The property lists a NEW event is written with: the shown view's, else the vault's. */
	names = $derived(newEventNames(this.calendar, this.settings))
	/**
	 * Every event note in the Calendar Folders, read with the vault's lists: what the phone's reminders ring,
	 * and what a reminder or widget tap may open even when the calendar view shown leaves it out.
	 */
	folderEntries = $derived(entriesOf(this.snapshot.events, this.settings))
	/**
	 * Every event shown, read (Ink notes included): the calendar view's entries (its own, then those it
	 * brings in), or, when none is shown, every event note in the Calendar Folders.
	 */
	entries = $derived(this.calendar?.shown ? viewEntriesOf(this.calendar.shown.sources, this.settings) : this.folderEntries)
	/**
	 * Every note's own property names and lists, by file id, for renaming edits: as shown, else as a folder
	 * note (one a reminder opened from outside the view).
	 */
	noteNames = $derived(notesByFile(shownThenFolders(this.entries, this.folderEntries)))
	/** Each day's handwriting. */
	ink = $derived(inkDays(this.entries))
	/** The entries that are present deadlines now, by file id (re-read as the clock ticks). */
	deadlines = $derived(deadlinesByFile(shownThenFolders(this.entries, this.folderEntries), this.now, this.zone))
	clock: ClockStyle = $derived(this.prefs.clock === 'auto' ? localeClock() : this.prefs.clock)
	paired = $derived(!!this.status?.pairing)
	/** The supporter look (gold horns): as switched, else on only in the paid Play build. */
	supporter = $derived(supporterLook(this.prefs.supporter, this.status?.flavor))
	/** The Calendars note's file id, for editing it; null when the vault has none (yet). */
	calendarsFileId = $derived(this.snapshot.calendarsFileId ?? this.snapshot.events.find((e) => e.path === CALENDARS_NOTE)?.fileId ?? null)

	/** Where to send a widget or notification launch; set by the root layout. */
	onLaunch: ((launch: Launch) => void) | null = null

	#started = false
	/** Only the newest snapshot request's answer is kept, so a slow poll can't undo an edit or a switch. */
	#requests = new SnapshotRequests()

	/**
	 * @description The entry a note's file id opens (the event page, the editor): as shown, else as a Calendar
	 * Folders note (`findEntry`).
	 * @returns the entry, or null when the phone has no such note
	 */
	entryById(fileId: string): Entry | null {
		return findEntry(this.entries, this.folderEntries, fileId)
	}

	/**
	 * @description Loads everything once, then keeps it fresh (events, polling, visibility).
	 * Safe to call more than once.
	 * @returns a function that stops the polling and listeners
	 */
	start(): () => void {
		if (this.#started) return () => {}
		this.#started = true
		const stops: (() => void)[] = []
		void this.reload(true).then(() => this.#takeLaunch())
		void listen('changed', () => void this.reloadSnapshot()).then((stop) => stops.push(stop))
		void listen('status', (status) => (this.status = status)).then((stop) => stops.push(stop))
		void listen('launch', (launch) => this.onLaunch?.(launch)).then((stop) => stops.push(stop))
		const poll = setInterval(() => {
			if (document.visibilityState === 'visible') void this.reload(false)
		}, POLL_MS)
		const tick = setInterval(() => (this.now = Date.now()), 30_000)
		const onVisible = () => {
			if (document.visibilityState !== 'visible') return
			this.now = Date.now()
			void this.reload(false).then(() => this.#takeLaunch())
		}
		document.addEventListener('visibilitychange', onVisible)
		return () => {
			clearInterval(poll)
			clearInterval(tick)
			document.removeEventListener('visibilitychange', onVisible)
			for (const stop of stops) stop()
			this.#started = false
		}
	}

	/**
	 * @description Listens for changes on a live connection while the app is visible (`LiveUpdates`), so a change
	 * on the computer shows in about a second. Call while paired; stops when the app hides, starts again when it
	 * shows.
	 * @returns a function that stops listening
	 */
	listenLive(): () => void {
		const live = new LiveUpdates({
			url: async () => (await call('liveSocket', {})).url,
			refresh: () => this.refresh(),
			open: browserSocket,
			after: (ms, fn) => {
				const timer = setTimeout(fn, ms)
				return () => clearTimeout(timer)
			}
		})
		const follow = () => (document.visibilityState === 'visible' ? live.start() : live.stop())
		follow()
		document.addEventListener('visibilitychange', follow)
		return () => {
			document.removeEventListener('visibilitychange', follow)
			live.stop()
		}
	}

	/** Reloads status and snapshot (and prefs the first time). */
	async reload(withPrefs: boolean): Promise<void> {
		const request = this.#requests.start()
		try {
			const [status, snapshot, prefs] = await Promise.all([call('status', {}), call('snapshot', {}), withPrefs ? call('getPrefs', {}) : Promise.resolve(null)])
			this.status = status
			if (this.#requests.keeps(request) && snapshotChanged(this.snapshot, snapshot)) this.snapshot = snapshot
			if (prefs) this.prefs = prefs
			this.loadError = null
		} catch (error) {
			// REPORT: shown on screen (the app can't work without the native side) and logged with its cause.
			console.error('[oxidian-companion] loading from the native side failed', error)
			this.loadError = error instanceof Error ? error.message : String(error)
		} finally {
			this.ready = true
		}
	}

	/** Reloads only the snapshot (after an edit or a `changed` event). */
	async reloadSnapshot(): Promise<void> {
		const request = this.#requests.start()
		const snapshot = await call('snapshot', {})
		if (this.#requests.keeps(request)) this.snapshot = snapshot
	}

	/** Asks the native side to fetch from the server now. */
	async refresh(): Promise<void> {
		const request = this.#requests.start()
		const snapshot = await call('refresh', {})
		if (this.#requests.keeps(request)) this.snapshot = snapshot
		this.status = await call('status', {})
	}

	/**
	 * @description Sends one command, then reloads the local copy.
	 * @returns the native result (a refused command is a value, not an exception)
	 * @throws when the bridge itself fails
	 */
	async send(cmd: Command): Promise<CommandResult> {
		const result = await sendWithFreeName(cmd, this.names, this.noteNames, null)
		// Reloaded either way: a refusal usually means this phone's copy is behind.
		await this.reloadSnapshot()
		return result
	}

	/**
	 * @description Sends commands in order, stopping at the first refusal.
	 * @param pinned - notes' names kept from when the commands were planned (an Undo: `pinNames`); they win
	 *   over the names now, as the note may have left the calendar view since
	 * @returns the refusal (and its index), or null when all were applied or queued
	 */
	async sendAll(cmds: readonly Command[], pinned: ReadonlyMap<string, NoteNames> | null = null): Promise<{ index: number; result: Exclude<CommandResult, { ok: true }> } | null> {
		for (let index = 0; index < cmds.length; index++) {
			const result = await sendWithFreeName(cmds[index], this.names, this.noteNames, pinned)
			if (!result.ok) {
				await this.reloadSnapshot()
				return { index, result }
			}
		}
		await this.reloadSnapshot()
		return null
	}

	/** Changes this phone's preferences. */
	async setPrefs(prefs: Partial<Prefs>): Promise<void> {
		this.prefs = await call('setPrefs', { prefs })
	}

	/**
	 * @description Changes which calendar this phone shows; the native side saves it, fetches that view,
	 * replans reminders and redraws the widgets, and answers with the new snapshot.
	 * @throws when the bridge fails (the caller reports it)
	 */
	async setCalendarView(calendar: CalendarPref): Promise<void> {
		const snapshot = await call('setCalendarView', { calendar })
		// Always applied: it carries the switch. Answers asked before it still show the old calendar.
		this.#requests.overrule()
		this.snapshot = snapshot
		this.prefs = { ...this.prefs, calendar }
	}

	async #takeLaunch(): Promise<void> {
		try {
			const launch = await call('takeLaunch', {})
			if (launch) this.onLaunch?.(launch)
		} catch (error) {
			// REPORT: a lost launch only means the app opens on its start screen.
			console.error('[oxidian-companion] takeLaunch failed', error)
		}
	}
}

/** Name suffixes tried when a split-off's name is taken by an unrelated note. */
const NAME_RETRIES = 5

/**
 * @description Sends one command in the note's own property names (`toNoteCommand`), answering in the
 * standard names again. An `add-note` with a fixed `name` (a split-off, "this and the following") whose
 * name is taken by another note is retried as `Name 2`, `Name 3`, … so it never lands on, or gives up
 * because of, an unrelated note. The phone can't list notes to pick first.
 * @param cmd - the command, in the standard names
 * @param names - the lists a new note is written with (the shown view's, else the vault's)
 * @param noteNames - each note's own keys and lists now, by file id
 * @param pinned - names kept from when the command was planned (an Undo), winning over `noteNames`; null for none
 */
async function sendWithFreeName(cmd: Command, names: PropertyNames, noteNames: ReadonlyMap<string, NoteNames>, pinned: ReadonlyMap<string, NoteNames> | null): Promise<CommandResult> {
	const inNote = toNoteCommand(cmd, names, namesLookup(pinned, noteNames))
	const sent = inNote.cmd
	let result = await sendCommand(sent)
	if (sent.t === 'add-note' && 'name' in sent) {
		for (let n = 2; !result.ok && result.error === 'path-taken' && n < 2 + NAME_RETRIES; n++) result = await sendCommand({ ...sent, name: `${sent.name} ${n}` })
	}
	return inNote.result(result)
}

/** The one app state. */
export const app = new AppState()
