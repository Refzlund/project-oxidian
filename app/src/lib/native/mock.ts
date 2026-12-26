/*
	──────────────────────────────
	   The mock native side
	──────────────────────────────
	Answers every `NativeMethods` call in a desktop browser, so the screens can be built and
	screenshotted without a phone. State lives in memory and in localStorage; commands are applied
	locally with the same engine functions the server uses (`applyPatch`, `nameForEvent`, the Ink
	day functions), so what the UI sends is exercised end to end.

	URL switches (read once, on load), comma-separated in `?mock=`:
	  reset     forget the stored state and seed again
	  unpaired  start on the pairing screen
	  play      the Google Play build (no Donate)
	  warnings  pushes delayed, app sleeping, no full-screen permission
	  offline   commands are queued instead of applied ("queued: true")
	  update    a newer release is on GitHub (the free APK's updater offers it)
	  join      a join link was redeemed: a code for the phone's vault is kept (Install the vault…)
	  vault     the phone's vault is installed (Open Obsidian)
	  gone      the vault was installed, and its folder was deleted since
	  obsidian  Obsidian is installed on the phone
	  linked    the vault on the phone is linked: events come without their texts, read with `noteText`
	  metered   the phone's network is metered (Install your vault offers Wi-Fi or mobile data; Mobile data says so)
	  roaming   the phone roams abroad (Settings → Mobile data says Roaming)
	  member    this phone's person isn't an admin (Invite someone is refused)
	  oldserver the server can't make the phone's codes (no "Vault not on your phone" without a join link's code)
	  nolock    the phone has no screen lock ("Confirm it's you" answers no-lock)
	  skipped   the server left out a filter of the shown calendar view (its warning line)
	  dismissed the "Vault not on your phone" card was dismissed: the menu offers the install, with its dot
	            (`reset` forgets that, and the dot seen, again)
	  missing   Oxidian is missing from the vault on the phone, and the app may write there (the card's Repair works)
	  missingfolder  the same, but Repair asks for the vault's folder first (a vault from app 0.2)
	  oldrelease  the same as missing, but the newest release is too old to put back (Repair answers `waiting`)
	  repaired  the app put Oxidian back in the vault
	  lookafter Settings → Vault and sync offers "Let the app look after Oxidian"
	A join link to try: `?launch={"to":"join","link":"oxidian://join?s=x&v=y&c=person123&n=Family"}`
	("person" in the code invites someone new, "expired" in it is refused).
	`?launch=<json>` hands one Launch to `takeLaunch`.

	→ NOTE: never shipped to the phone: `index.ts` imports this only outside Tauri.
*/

import {
	applyPatch,
	calendarViewsOf,
	CALENDARS_NOTE,
	displayNamesOf,
	nameForEvent,
	optionReader,
	parseWhen,
	readCalendarSettings,
	readOptions,
	resolveBase,
	viewIn,
	viewMode,
	type PropertyPatch
} from '@oxidian/calendar'
import { addStrokes, fitsInkLimit, inkNotePath, isInkNoteDisposable, newInkNote, parseInkDay, removeStrokes, writeInkDay, type StrokeElement } from '@oxidian/drawing'
import { nowParts } from '../calendar/now'
import { addTaskText, tasks, toggleTaskText } from '../note/tasks'
import { isJoinLink } from '../join-link'
import type { CalendarChoice, CalendarSource, CalendarView, CalendarWarning, Command, CommandResult, InstallState, JoinPreview, Launch, MobileDataView, NativeEvents, NativeMethods, NoteItem, OxidianCare, Prefs, Snapshot, Status, UpdateInfo, VaultLink, VaultSetup, WidgetKind, WidgetOptions } from './contract'
import { mockId, seedBases, seedCalendars, seedEvents, seedNotes, seedPeople } from './mock-seed'
import { DEADLINE_DEFAULTS } from '../settings/widget-options'
import { MOBILE_DATA_DEFAULTS } from '../settings/mobile-data'
import { PAIRING_FLAGS } from '../vault/pairing-flags'

const STORE = 'oxidian-companion-mock-v1'

/** Everything the mock keeps. */
interface MockState {
	paired: boolean
	deviceName: string
	events: NoteItem[]
	/** The `.base` files the phone sees, as the server sends one (its `filters` and `views` as properties). */
	bases: NoteItem[]
	/** The family's notes, which only the Birthdays view shows (they're outside the Calendar Folders). */
	people: NoteItem[]
	/** Notes that aren't events, for Note widgets (the picker finds these and every other note). */
	library: NoteItem[]
	/** Notes chosen for widgets, by file id. */
	widgetNotes: string[]
	prefs: Prefs
	permissions: { notifications: boolean; exactAlarms: boolean; fullScreen: boolean; unrestricted: boolean }
	updated: number
	/** The phone's own vault: a kept code (without the code itself), where it was installed, whether Obsidian is there, and a linked folder. */
	vault: MockVault
}

/** The mock's stand-in for Kotlin's `VaultSetup` record. */
interface MockVault {
	pending: { vaultName: string; by: string; expires: number } | null
	installed: { folder: string; location: string; path: string | null } | null
	obsidian: boolean
	/** The folder note texts are read from (Kotlin's `linked`, with its state); absent from an older stored mock. */
	link?: VaultLink | null
}

const switches = new Set(typeof location === 'undefined' ? [] : (new URLSearchParams(location.search).get('mock') ?? '').split(',').filter(Boolean))

/** A fresh mock vault, dated around today. */
function seed(): MockState {
	const calendarsNote: NoteItem = { fileId: 'calendars', path: CALENDARS_NOTE, properties: seedCalendars() }
	return {
		paired: !switches.has('unpaired'),
		deviceName: 'Pixel test phone',
		events: [calendarsNote, ...seedEvents(nowParts().today)],
		bases: seedBases(),
		people: seedPeople(nowParts().today),
		library: seedNotes(),
		widgetNotes: ['groceries'],
		prefs: { alarms: false, snoozeMinutes: 5, clock: 'auto', weekStart: 1, calendar: 'auto', updateCheck: true, updateAsk: true },
		permissions: { notifications: true, exactAlarms: true, fullScreen: !switches.has('warnings'), unrestricted: !switches.has('warnings') },
		updated: Date.now(),
		vault: seedVault()
	}
}

/** The vault as the switches ask: `join` a kept code, `vault` an installed vault, `obsidian` Obsidian installed, `linked` its folder linked. */
function seedVault(): MockVault {
	return {
		pending: switches.has('join') ? { vaultName: 'Family', by: 'Arthur', expires: Date.now() + 86_400_000 } : null,
		installed: switches.has('vault') ? { folder: 'Family', location: 'Documents/Family', path: '/storage/emulated/0/Documents/Family' } : null,
		obsidian: switches.has('obsidian'),
		link: switches.has('linked') ? { state: 'linked', folder: 'Family', location: 'Documents/Family' } : null
	}
}

function load(): MockState {
	if (typeof localStorage === 'undefined' || switches.has('reset')) return seed()
	const raw = localStorage.getItem(STORE)
	if (!raw) return seed()
	try {
		const state = JSON.parse(raw) as MockState
		if (switches.has('unpaired')) state.paired = false
		// Stored before the mock knew of the phone's vault, or asked for by a switch.
		if (!state.vault || switches.has('join') || switches.has('vault') || switches.has('linked')) state.vault = seedVault()
		// Stored before the mock knew of calendar views.
		state.bases ??= seedBases()
		state.people ??= seedPeople(nowParts().today)
		state.prefs.calendar ??= 'auto'
		state.prefs.updateCheck ??= true
		state.prefs.updateAsk ??= true
		return state
	} catch (error) {
		// RECOVER: a broken store (an older shape) is replaced by a fresh seed; say why.
		console.warn('[oxidian-companion mock] stored state unreadable; seeding again.', error)
		return seed()
	}
}

let state = load()

// The start screen's per-pairing flags (pairing-flags.ts): `reset` forgets them; `dismissed` dismisses the install card.
if (typeof localStorage !== 'undefined') {
	if (switches.has('reset') || switches.has('dismissed')) for (const key of Object.values(PAIRING_FLAGS)) localStorage.removeItem(key)
	if (switches.has('dismissed')) localStorage.setItem(PAIRING_FLAGS.installOffer, 'https://oxidian-sync.example.workers.dev|vault-demo')
}

/**
 * The made-up widgets on the mock's home screen, so each kind's settings can be seen: a list widget, a deadline
 * strip and a month widget. Any other id reads as a list widget.
 */
const MOCK_PLACED: { widgetId: number; kind: WidgetKind }[] = [
	{ widgetId: 1, kind: 'list' },
	{ widgetId: 2, kind: 'strip' },
	{ widgetId: 3, kind: 'month' }
]

/** The mock's placed widgets' options once changed, by widget id; they last until the page reloads. */
const mockWidgets = new Map<number, WidgetOptions>()

/** A mock widget's options, the native defaults until changed (the strip starts see-through, the others at 85). */
function mockWidget(widgetId: number): WidgetOptions {
	const saved = mockWidgets.get(widgetId)
	if (saved) return { ...saved, deadlines: { ...saved.deadlines } }
	const kind = MOCK_PLACED.find((w) => w.widgetId === widgetId)?.kind ?? 'list'
	return { kind, opacity: kind === 'strip' ? 0 : 85, days: 60, note: null, deadlines: { ...DEADLINE_DEFAULTS } }
}
const save = () => {
	state.updated = Date.now()
	if (typeof localStorage !== 'undefined') localStorage.setItem(STORE, JSON.stringify(state))
}
save()

/*
	──────────────────────────────
	          Events
	──────────────────────────────
*/

const listeners = new Map<string, Set<(payload: never) => void>>()

/** Subscribes to a mock event; returns the stop function. */
export function mockListen<E extends keyof NativeEvents>(event: E, handler: (payload: NativeEvents[E]) => void): () => void {
	const set = listeners.get(event) ?? new Set()
	set.add(handler as (payload: never) => void)
	listeners.set(event, set)
	return () => set.delete(handler as (payload: never) => void)
}

function emit<E extends keyof NativeEvents>(event: E, payload: NativeEvents[E]) {
	for (const handler of listeners.get(event) ?? []) (handler as (p: NativeEvents[E]) => void)(payload)
}

/** Oxidian in the vault, as the switches ask; it lasts until the page reloads. */
let care: OxidianCare = {
	card: switches.has('missing') || switches.has('missingfolder') || switches.has('oldrelease') ? 'missing' : switches.has('repaired') ? 'repaired' : null,
	location: 'Documents/Family',
	needsFolder: switches.has('missingfolder'),
	offer: switches.has('lookafter'),
	tooOld: switches.has('oldrelease') ? '0.7.0' : null,
	byItself: !switches.has('missingfolder')
}

/*
	──────────────────────────────
	       Status and data
	──────────────────────────────
*/

function status(): Status {
	const p = state.permissions
	const warn = switches.has('warnings')
	return {
		pairing: state.paired
			? { server: 'https://oxidian-sync.example.workers.dev', vaultId: 'vault-demo', personName: 'Arthur', deviceName: state.deviceName }
			: null,
		lastSync: state.paired ? state.updated : null,
		syncing: false,
		syncError: null,
		push: { available: true, registered: state.paired, delayed: warn, lastWake: state.paired ? { at: Date.now() - 60_000, deliveryMs: 640, fetchMs: 1_180, ok: true } : null },
		reminders: { notifications: p.notifications, exactAlarms: p.exactAlarms, fullScreen: p.fullScreen, askedNotifications: true, plannedUntil: state.paired ? Date.now() + 14 * 86_400_000 : null, scheduled: state.paired ? 37 : 0 },
		sleeping: warn && !p.unrestricted,
		queued: 0,
		vault: vaultSetup(),
		oxidian: { ...care },
		flavor: switches.has('play') ? 'play' : 'direct',
		version: '0.1.0-mock'
	}
}

/** `gone` until the vault is unlinked or installed again. */
let goneForgotten = false

/** The contract's `VaultSetup`, decided as Kotlin's `VaultSetup.state` does. */
function vaultSetup(): VaultSetup {
	const { pending, installed, obsidian } = state.vault
	const live = pending !== null && Date.now() < pending.expires
	const gone = switches.has('gone') && installed !== null && !goneForgotten
	return {
		state: live ? 'ready' : installed && !gone ? 'installed' : pending ? 'expired' : 'none',
		vaultName: pending?.vaultName ?? null,
		by: pending?.by ?? null,
		expires: pending?.expires ?? null,
		installed: installed && !gone ? { ...installed } : null,
		gone: gone ? installed.location : null,
		obsidian,
		link: state.vault.link ? { ...state.vault.link } : null
	}
}

/** Whether event texts are read from the linked vault (Kotlin then sends events without them, Ink notes' aside). */
const vaultLinked = () => state.vault.link?.state === 'linked'

/** A note as Kotlin sends it while the vault is linked: without its text, unless it's an Ink note. */
function asLinked(item: NoteItem): NoteItem {
	if (!vaultLinked() || item.properties.Ink === true) return item
	const { text: _text, ...rest } = item
	return rest
}

function snapshot(): Snapshot {
	if (!state.paired) return { events: [], calendar: { pref: state.prefs.calendar, shown: null, choices: [], warnings: [] }, calendars: null, calendarsFileId: null, notes: {}, updated: null }
	const calendarsNote = state.events.find((e) => e.path === CALENDARS_NOTE)
	const calendars = calendarsNote?.properties ?? null
	const notes: Record<string, NoteItem> = {}
	for (const id of state.widgetNotes) {
		const note = allNotes().find((n) => n.fileId === id)
		// A Note widget's note always comes with its text (`setNoteWidget` subscribes it so).
		if (note) notes[id] = { ...note, text: note.text ?? '' }
	}
	const calendar = mockCalendar(calendars)
	const shown = calendar.shown && { ...calendar.shown, sources: calendar.shown.sources.map((s) => ({ ...s, items: s.items.map(asLinked) })) }
	return structuredClone({ events: state.events.map(asLinked), calendar: { ...calendar, shown }, calendars, calendarsFileId: calendarsNote?.fileId ?? null, notes, updated: state.updated })
}

/** The base `auto` shows the first calendar view of (Kotlin `AUTO_BASE`). */
const AUTO_BASE = 'Calendar/Calendar.base'

/**
 * The notes a base's filters let through, as far as the mock knows (it runs no filters): the calendar's by
 * folder, the family base's people.
 */
function notesOf(basePath: string): NoteItem[] {
	if (basePath === AUTO_BASE) return state.events.filter((e) => e.path.startsWith('Calendar/') && e.path !== CALENDARS_NOTE)
	if (basePath.endsWith('/Family.base')) return state.people
	return []
}

/** A `.base` file's name, as a brought-in calendar is named (`Family`). */
const baseName = (path: string) => path.replace(/^.*\//, '').replace(/\.base$/i, '')

/**
 * @description `Snapshot.calendar` as the phone builds it (Kotlin `CalendarViews`): the view the pref names
 * (`auto`: `Calendar/Calendar.base`'s first calendar view), its notes and its brought-in calendars' notes,
 * the views to choose from, and warnings. The warning texts are the phone's.
 * @param calendars - the Calendars note's properties
 */
function mockCalendar(calendars: Record<string, unknown> | null): CalendarView {
	const settings = readCalendarSettings(calendars)
	const pref = state.prefs.calendar
	const choices: CalendarChoice[] = state.bases.flatMap((base) =>
		calendarViewsOf(base.properties).map((view) => ({ base: base.path, view: view.name, mode: viewMode(viewIn(base.properties, view.name) ?? {}), hasReminderRules: view.hasReminderRules }))
	)
	const warnings: CalendarWarning[] = []
	const wanted = pref === 'folders' ? null : pref === 'auto' ? (choices.find((c) => c.base === AUTO_BASE) ?? null) : pref
	const base = wanted && state.bases.find((b) => b.path === wanted.base)
	const view = base ? viewIn(base.properties, wanted.view) : null
	if (!base || !view) {
		if (wanted && pref !== 'auto') warnings.push({ kind: 'missing', text: `The phone can't see ${wanted.base} › ${wanted.view} (is it shared with you?), so it shows the Calendar Folders.` })
		return { pref, shown: null, choices, warnings }
	}

	const options = readOptions(optionReader(view), settings, false)
	const sources: CalendarSource[] = [{ base: base.path, view: wanted.view, from: null, options: view, items: notesOf(base.path), displayNames: displayNamesOf(base.properties), baseFilters: base.properties.filters ?? null }]
	for (const include of options.includes) {
		const path = resolveBase(include.base, state.bases.map((b) => b.path), base.path)
		const other = path ? state.bases.find((b) => b.path === path) : undefined
		const otherView = other ? viewIn(other.properties, include.view) : null
		if (!other || !otherView) {
			warnings.push({ kind: 'missing', text: `Couldn't bring in ${include.view ? `${include.base}#${include.view}` : include.base}: the phone can't see it (is it shared with you?).` })
			continue
		}
		// Brought-in notes come without their text, as the phone asks for them.
		const items = notesOf(other.path).map(({ text: _text, ...item }) => item)
		sources.push({ base: other.path, view: String(otherView.name ?? ''), from: baseName(other.path), options: otherView, items, displayNames: displayNamesOf(other.properties), baseFilters: other.properties.filters ?? null })
	}
	if (switches.has('skipped')) warnings.push({ kind: 'skipped', text: `The phone can't apply «file.fullname == "Ada Nielsen.md"»; it may show more.` })
	return {
		pref,
		shown: { base: base.path, view: wanted.view, mode: viewMode(view), weekNumbers: options.weekNumbers, days: options.days, firstHour: options.firstHour, weekHeadings: options.weekHeadings, sources },
		choices,
		warnings
	}
}

const allNotes = () => [...state.events, ...state.people, ...state.library]
/** Notes per page of the mock's `findNotes` (the server's is 200). */
const MOCK_FIND_PAGE = 10
const noteName = (path: string) => path.replace(/^.*\//, '').replace(/\.md$/, '')
const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

/*
	──────────────────────────────
	          Commands
	──────────────────────────────
*/

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

function valueOf(properties: Record<string, unknown>, name: string): unknown {
	const key = Object.keys(properties).find((k) => k.toLowerCase() === name.toLowerCase())
	return key === undefined ? undefined : properties[key]
}

function setProperties(cmd: Extract<Command, { t: 'set-properties' }>): CommandResult {
	const note = allNotes().find((n) => n.fileId === cmd.fileId)
	if (!note) return { ok: false, error: 'not-found' }
	if (cmd.expect) {
		const changed = Object.keys(cmd.expect).filter((k) => !same(valueOf(note.properties, k), cmd.expect![k]))
		if (changed.length) return { ok: false, error: 'changed', current: Object.fromEntries(changed.map((k) => [k, valueOf(note.properties, k) ?? null])) }
	}
	const set: Record<string, string | string[]> = {}
	const remove = [...(cmd.remove ?? [])]
	for (const [k, v] of Object.entries(cmd.set ?? {})) {
		if (v === null) remove.push(k)
		else set[k] = v as string | string[]
	}
	const patch: PropertyPatch = { set, remove, add: cmd.add ?? {}, drop: cmd.drop ?? {} }
	applyPatch(note.properties, patch)
	return { ok: true, queued: false }
}

function addNote(cmd: Extract<Command, { t: 'add-note' }>): CommandResult {
	const folder = cmd.folder.replace(/^\/+|\/+$/g, '')
	const taken = (name: string) => allNotes().some((n) => folderOf(n.path) === folder && noteName(n.path).toLowerCase() === name.toLowerCase())
	const properties: Record<string, unknown> = { ...(cmd.properties ?? {}) }
	let name: string
	if ('title' in cmd) {
		const start = parseWhen(properties.Start) ?? { day: nowParts().today, minutes: null }
		const named = nameForEvent(cmd.title, start.day, start.minutes, taken)
		name = named.name
		if (named.title !== null) properties.Title = named.title
	} else {
		name = cmd.name.replace(/[\\/:*?"<>|#^[\]]/g, ' ').trim()
		if (taken(name)) return { ok: false, error: 'path-taken' }
	}
	const note: NoteItem = { fileId: mockId(), path: `${folder ? `${folder}/` : ''}${name}.md`, properties, text: cmd.body ?? '' }
	state.events.push(note)
	return { ok: true, queued: false, value: { fileId: note.fileId, path: note.path } }
}

function ink(cmd: Extract<Command, { t: 'ink' }>): CommandResult {
	const settings = readCalendarSettings(snapshot().calendars)
	const path = inkNotePath(settings.inkFolder, cmd.day)
	const index = state.events.findIndex((n) => n.path === path)
	const existing = index === -1 ? null : state.events[index]
	const text = existing?.text ?? ''
	let day = existing ? parseInkDay(text) : { day: [100, cmd.height ?? 100] as [number, number], strokes: [], drawing: { version: 1, elements: [] } }
	day = removeStrokes(day, cmd.remove ?? [])
	day = addStrokes(day, (cmd.add ?? []) as StrokeElement[])
	if (existing && isInkNoteDisposable(text, day)) {
		state.events.splice(index, 1)
		return { ok: true, queued: false, value: { fileId: null, path, deleted: true } }
	}
	const next = existing ? writeInkDay(text, day) : newInkNote(cmd.day, day)
	if (!fitsInkLimit(next)) return { ok: false, error: 'too-large' }
	if (existing) {
		existing.text = next
		return { ok: true, queued: false, value: { fileId: existing.fileId, path, deleted: false } }
	}
	const note: NoteItem = { fileId: mockId(), path, properties: { Start: cmd.day, Ink: true, 'oxidian-drawing': true }, text: next }
	state.events.push(note)
	return { ok: true, queued: false, value: { fileId: note.fileId, path, deleted: false } }
}

function command(cmd: Command): CommandResult {
	if (switches.has('offline')) return { ok: true, queued: true }
	let result: CommandResult
	switch (cmd.t) {
		case 'set-properties':
			result = setProperties(cmd)
			break
		case 'add-note':
			result = addNote(cmd)
			break
		case 'delete-note': {
			const before = state.events.length
			state.events = state.events.filter((n) => n.fileId !== cmd.fileId)
			result = before === state.events.length ? { ok: false, error: 'not-found' } : { ok: true, queued: false }
			break
		}
		case 'toggle-task': {
			const note = allNotes().find((n) => n.fileId === cmd.fileId)
			const task = note?.text === undefined ? undefined : tasks(note.text)[cmd.n]
			if (!note || note.text === undefined || !task) result = { ok: false, error: 'not-found' }
			else if (cmd.expect !== undefined && task.text.trim() !== cmd.expect.trim()) result = { ok: false, error: 'conflict' }
			else {
				note.text = toggleTaskText(note.text, cmd.n, cmd.done) ?? note.text
				result = { ok: true, queued: false }
			}
			break
		}
		case 'add-task': {
			const note = allNotes().find((n) => n.fileId === cmd.fileId)
			if (!note) result = { ok: false, error: 'not-found' }
			else {
				note.text = addTaskText(note.text ?? '', cmd.text)
				result = { ok: true, queued: false }
			}
			break
		}
		case 'ink':
			result = ink(cmd)
			break
	}
	if (result.ok) {
		save()
		queueMicrotask(() => emit('changed', { updated: state.updated }))
	}
	return result
}

/*
	──────────────────────────────
	       The method table
	──────────────────────────────
*/

/*
	──────────────────────────────
	     Install your vault
	──────────────────────────────
	A pretend install job: the checklist ticks through the folder, the files (counted up) and the link, as Kotlin's
	job would, with `install` events. `?mock=nolock` stands for a phone without a screen lock.
*/

/** The install as nothing has started it. */
function idleInstall(): InstallState {
	return {
		phase: 'idle',
		vaultName: state.vault.pending?.vaultName ?? 'Family',
		location: null,
		inPlace: false,
		parent: null,
		nameWarning: null,
		keep: [],
		quietDays: null,
		codeReady: false,
		checkFresh: false,
		size: null,
		metered: switches.has('metered'),
		choices: switches.has('metered') ? ['wifi', 'mobile'] : ['wifi'],
		network: null,
		obsidian: state.vault.obsidian,
		steps: { obsidian: state.vault.obsidian ? 'done' : 'todo', folder: 'todo', files: 'todo', link: 'todo' },
		progress: null,
		olderServer: false,
		oldPlugin: false,
		serverReady: switches.has('oldserver') ? false : true,
		notesOnly: false,
		leftToPlugin: 0,
		error: null,
		guideSeen: false,
		screenLock: !switches.has('nolock')
	}
}

let mockInstall: InstallState = idleInstall()

/** The pretend vault's files for "Choose what to keep": path and size. */
const MOCK_VAULT_FILES: [string, number][] = [
	['Daily/2026-12-19.md', 1_200],
	['Daily/2026-12-20.md', 900],
	['Projects/Oxidian/Plan.md', 8_400],
	['Projects/Oxidian/Screens/home.png', 420_000],
	['Archive/2019/Taxes.pdf', 2_300_000],
	['Archive/2019/Receipts/one.jpg', 1_100_000],
	['Library/Big book.pdf', 48_000_000],
	['Inbox.md', 300]
]

/** Settings → Mobile data's limits, in memory (the defaults until changed). */
let mockMobileData = structuredClone(MOBILE_DATA_DEFAULTS)

/** @description The Mobile data page's view: the limits, and the network the switches ask for, as if one vault folder were writable. */
function mobileDataView(): MobileDataView {
	const network = switches.has('roaming') ? 'roaming' : switches.has('metered') ? 'mobile' : 'wifi'
	return { settings: structuredClone(mockMobileData), network, folders: 1 }
}
/** The pretend job's pending steps, so "Cancel install" can stop it. */
let mockInstallTimers: ReturnType<typeof setTimeout>[] = []

/** @description Ticks the pretend job through its steps, about four seconds in all. */
function runMockInstall() {
	const filesTotal = 3100
	const bytesTotal = 340_000_000
	const progress = (part: number) => {
		const filesDone = Math.round(filesTotal * part)
		const bytesDone = Math.round(bytesTotal * part)
		const mb = (n: number) => Math.round(n / 1_000_000).toLocaleString('en-US')
		return { filesDone, filesTotal, bytesDone, bytesTotal, text: `${filesDone.toLocaleString('en-US')} of ${filesTotal.toLocaleString('en-US')} files · ${mb(bytesDone)} of ${mb(bytesTotal)} MB` }
	}
	const step = (at: number, change: () => void) =>
		mockInstallTimers.push(
			setTimeout(() => {
				change()
				emit('install', mockInstall)
			}, at)
		)
	step(500, () => (mockInstall = { ...mockInstall, steps: { ...mockInstall.steps, folder: 'done', files: 'active' }, progress: progress(0) }))
	for (let i = 1; i <= 10; i++) step(500 + i * 300, () => (mockInstall = { ...mockInstall, progress: progress(i / 10) }))
	step(3_600, () => (mockInstall = { ...mockInstall, steps: { ...mockInstall.steps, files: 'done', link: 'active' } }))
	step(4_000, () => {
		mockInstall = { ...mockInstall, phase: 'done', steps: { ...mockInstall.steps, link: 'done' } }
		goneForgotten = true
		state.vault = { ...state.vault, pending: null, installed: { folder: mockInstall.vaultName, location: mockInstall.location ?? mockInstall.vaultName, path: `/storage/emulated/0/${mockInstall.location}` } }
		save()
		emit('status', status())
	})
}

let launch: Launch | null = (() => {
	const raw = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('launch')
	if (!raw) return null
	try {
		return JSON.parse(raw) as Launch
	} catch (error) {
		console.warn('[oxidian-companion mock] ?launch= is not JSON; ignored.', error)
		return null
	}
})()

type Handlers = { [M in keyof NativeMethods]: (args: NativeMethods[M]['args']) => NativeMethods[M]['result'] }

const handlers: Handlers = {
	status,
	pair: ({ payload, deviceName }) => {
		const text = payload.trim()
		if (!/^oxidian:\/\/pair\?/.test(text) && !/^https?:\/\//.test(text)) throw new Error('That isn’t a pairing link. It starts with oxidian://pair.')
		state = { ...seed(), paired: true, deviceName: deviceName || 'Phone' }
		save()
		return status()
	},
	unpair: () => {
		state.paired = false
		// As Kotlin's `forget`: the kept code goes, where the vault was installed stays.
		state.vault.pending = null
		save()
		return status()
	},
	// A pretend server: a code with "person" in it invites someone new; anything else adds a device for Arthur.
	joinInfo: ({ link }): JoinPreview => {
		if (!isJoinLink(link)) throw new Error('That isn’t a join link. It starts with oxidian://join, or is an address with /join/ in it.')
		if (/expired/i.test(link)) throw new Error('This link no longer works: it has been used, it has expired, or it was cancelled. Ask for a new one.')
		const person = /person/i.test(link)
		const vaultName = new URLSearchParams(link.slice(link.indexOf('?') + 1)).get('n') || 'Family'
		return {
			server: 'https://oxidian-sync.example.workers.dev',
			vault: 'vault-demo',
			info: { kind: person ? 'person' : 'device', ...(person ? {} : { personName: 'Arthur', personId: 'p-arthur' }), by: 'Arthur', vaultName, expires: Date.now() + 86_400_000 },
			plan: !state.paired ? 'pair' : person ? 'replace' : 'keep'
		}
	},
	join: ({ link, deviceName, personName, replace }) => {
		const preview = handlers.joinInfo({ link })
		if (preview.plan === 'replace' && !replace) throw new Error('This phone is paired with another vault or person. Joining replaces that; confirm it first.')
		if (preview.info.kind === 'person' && !personName?.trim()) throw new Error('Type your name, so the others in the vault can tell who joined.')
		if (preview.plan !== 'keep') state = { ...seed(), paired: true, deviceName: deviceName || 'Phone', vault: { ...state.vault } }
		state.vault.pending = { vaultName: preview.info.vaultName, by: preview.info.by, expires: Date.now() + 86_400_000 }
		save()
		return status()
	},
	installVault: () => {
		const pending = state.vault.pending
		if (!pending || Date.now() >= pending.expires) throw new Error('There’s no code for a vault on this phone any more. Ask for a new join link.')
		// The browser has no folder picker to stand in for: the vault "goes" into Documents.
		state.vault = { ...state.vault, pending: null, installed: { folder: pending.vaultName, location: `Documents/${pending.vaultName}`, path: `/storage/emulated/0/Documents/${pending.vaultName}` } }
		save()
		return { state: 'installed', vault: vaultSetup() }
	},
	openVault: () => {
		if (!state.vault.obsidian) throw new Error('Obsidian isn’t installed on this phone.')
		console.info(`[oxidian-companion mock] would open obsidian://open?vault=${encodeURIComponent(state.vault.installed?.folder ?? '')}`)
		return null
	},
	getObsidian: () => {
		window.open('https://play.google.com/store/apps/details?id=md.obsidian', '_blank', 'noopener')
		// As if it was installed by the time the person comes back.
		state.vault.obsidian = true
		save()
		return null
	},
	forgetVaultCode: () => {
		state.vault.pending = null
		save()
		return status()
	},
	// The browser has no folder picker to stand in for: the installed vault's folder (or Documents/Family) is "picked".
	linkVault: () => {
		// Nothing installed: `emptyfolder` picks an empty folder, for the vault to be installed in.
		if (switches.has('emptyfolder') && !vaultSetup().installed) {
			handlers.installPickFolder({})
			return { state: 'install', vault: vaultSetup() }
		}
		const folder = state.vault.installed?.folder ?? 'Family'
		state.vault.link = { state: 'linked', folder, location: state.vault.installed?.location ?? `Documents/${folder}` }
		care = { ...care, offer: false }
		save()
		return { state: 'linked', vault: vaultSetup() }
	},
	unlinkVault: () => {
		state.vault.link = null
		state.vault.installed = null
		goneForgotten = true
		if (mockInstall.phase === 'done') mockInstall = idleInstall()
		save()
		return status()
	},
	repairOxidian: () => {
		if (care.tooOld) return { state: 'waiting', status: status() }
		care = { ...care, card: 'repaired', needsFolder: false }
		return { state: 'repaired', status: status() }
	},
	dismissOxidian: ({ what }) => {
		care = what === 'offer' ? { ...care, offer: false } : { ...care, card: null }
		return status()
	},
	// The mock's notes are its "vault": what Kotlin would read from the folder.
	noteText: ({ fileId }) => ({ text: allNotes().find((n) => n.fileId === fileId)?.text ?? null, stale: false }),
	snapshot,
	refresh: () => {
		save()
		return snapshot()
	},
	// The browser preview has no server to listen to.
	liveSocket: () => {
		throw new Error('no server in the preview')
	},
	command: ({ cmd }) => command(cmd),
	// Every note, as the server lists them: by path, a page at a time (small here, so "More notes" shows).
	findNotes: ({ q, after }) => {
		const words = q.toLowerCase().split(/\s+/).filter(Boolean)
		const found = allNotes()
			.filter((n) => n.path.endsWith('.md') && words.every((w) => n.path.toLowerCase().includes(w)))
			.sort((a, b) => a.path.toLowerCase().localeCompare(b.path.toLowerCase()))
		const from = after ? Number(after) : 0
		const next = from + MOCK_FIND_PAGE < found.length ? String(from + MOCK_FIND_PAGE) : null
		return { notes: found.slice(from, from + MOCK_FIND_PAGE).map((n) => ({ fileId: n.fileId, path: n.path })), next, capped: false }
	},
	setNoteWidget: ({ fileId }) => {
		if (!state.widgetNotes.includes(fileId)) state.widgetNotes.push(fileId)
		save()
		return snapshot()
	},
	getPrefs: () => structuredClone(state.prefs),
	setPrefs: ({ prefs }) => {
		state.prefs = { ...state.prefs, ...prefs }
		save()
		return structuredClone(state.prefs)
	},
	setCalendarView: ({ calendar }) => {
		state.prefs = { ...state.prefs, calendar }
		save()
		return snapshot()
	},
	requestPermission: ({ kind }) => {
		state.permissions[kind === 'exactAlarm' ? 'exactAlarms' : kind] = true
		save()
		const next = status()
		queueMicrotask(() => emit('status', next))
		return next
	},
	openInObsidian: ({ path }) => {
		console.info(`[oxidian-companion mock] would open obsidian://open?file=${encodeURIComponent(path)}`)
		return null
	},
	openMaps: ({ address, coordinates }) => {
		const where = coordinates?.split('#')[0].trim() || address
		window.open(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(where)}`, '_blank', 'noopener')
		return null
	},
	// A desktop browser has no home screen.
	addWidget: () => ({ asked: false }),
	widgetOptions: ({ widgetId }) => mockWidget(widgetId),
	// A desktop browser has no home screen: made-up widgets, so the screens can be seen.
	placedWidgets: () => ({ widgets: MOCK_PLACED.map((w) => ({ ...w })) }),
	setNoteWidgetSource: ({ widgetId, folder, format }) => {
		const current = mockWidget(widgetId)
		mockWidgets.set(widgetId, { ...current, note: format === null ? null : { kind: 'daily', folder, format, path: `${folder}/${format}.md` } })
		return snapshot()
	},
	// Like the phone, an option left out keeps its value, deadlines field by field (no clamping here).
	setWidgetOptions: ({ widgetId, opacity, days, deadlines }) => {
		const current = mockWidget(widgetId)
		const next = { ...current, opacity: opacity ?? current.opacity, days: days ?? current.days, deadlines: { ...current.deadlines, ...deadlines } }
		mockWidgets.set(widgetId, next)
		return mockWidget(widgetId)
	},
	openUrl: ({ url }) => {
		window.open(url, '_blank', 'noopener')
		return null
	},
	// `?mock=update`: a newer release; with `play`, as Google Play offers it (a code, no name).
	checkUpdate: (): UpdateInfo => {
		const play = switches.has('play')
		const newer = switches.has('update')
		return {
			enabled: true,
			source: play ? 'play' : 'github',
			current: '0.1.0',
			latest: !newer
				? null
				: play
					? { version: null, versionCode: 30, notes: '', page: '', size: 18_400_000 }
					: { version: '0.2.0', notes: '- Write on one day\n- The eraser takes only what it touches', page: 'https://github.com/Refzlund/oxidian-companion/releases/tag/v0.2.0', size: 18_400_000 },
			checkedAt: Date.now(),
			error: null,
			canInstall: true,
			downloading: false,
			ready: false
		}
	},
	installUpdate: () => {
		// A pretend download. (The call answers at once, so the bar shows only as long as the screen still waits.)
		const total = 18_400_000
		for (let i = 1; i <= 10; i++) setTimeout(() => emit('updateProgress', { received: (total * i) / 10, total }), i * 100)
		return { state: 'installing' }
	},
	installState: () => mockInstall,
	mobileData: () => mobileDataView(),
	// As the phone does: both places whole, stamped later than before.
	setMobileData: ({ home, roaming }) => {
		mockMobileData = { changedAt: Math.max(Date.now(), mockMobileData.changedAt + 1), home: { ...home }, roaming: { ...roaming } }
		return mobileDataView()
	},
	// The browser has no folder picker to stand in for: Documents is "picked", and the size arrives a moment later.
	installPickFolder: () => {
		const name = state.vault.pending?.vaultName ?? 'Family'
		// `?mock=emptyfolder`: an empty folder was picked, which is the vault itself.
		mockInstall = switches.has('emptyfolder')
			? { ...idleInstall(), phase: 'confirm', vaultName: 'Vault', location: 'Documents/Vault', inPlace: true, guideSeen: mockInstall.guideSeen }
			: { ...idleInstall(), phase: 'confirm', vaultName: name, location: `Documents/${name}`, parent: 'Documents', guideSeen: mockInstall.guideSeen }
		setTimeout(() => {
			if (mockInstall.phase !== 'confirm') return
			mockInstall = { ...mockInstall, size: 340_000_000 }
			emit('install', mockInstall)
		}, 600)
		return mockInstall
	},
	confirmIdentity: () => ({ state: switches.has('nolock') ? 'no-lock' : 'passed' }),
	openLockSettings: () => ({ locked: true }),
	installStart: ({ mobileData }) => {
		mockInstall = { ...mockInstall, phase: 'running', network: mobileData ? 'mobile' : 'wifi', error: null, steps: { ...mockInstall.steps, folder: 'active' } }
		runMockInstall()
		return mockInstall
	},
	installName: ({ name }) => {
		const trimmed = name.trim()
		if (!trimmed) throw new Error('Type a name for the folder.')
		if (/[<>:"/\\|?*]/.test(trimmed)) throw new Error('That name can’t be a folder on every phone and computer.')
		if (trimmed.toLowerCase() === 'notes') throw new Error('“Notes” is already a folder with things in it here. Choose another name.')
		mockInstall = { ...mockInstall, vaultName: trimmed, location: `${mockInstall.parent ?? 'Documents'}/${trimmed}` }
		return mockInstall
	},
	installChoices: () => {
		if (switches.has('oldserver')) throw new Error('This server can’t list the vault for the phone yet. Oxidian asks what to keep once Obsidian opens the vault.')
		mockInstall = { ...mockInstall, codeReady: true, checkFresh: true }
		return mockInstall
	},
	installTree: ({ folder, query }) => {
		const all = MOCK_VAULT_FILES.map(([path, size]) => ({ path, size }))
		const keep = mockInstall.keep
		const own = (path: string) => keep.find((k) => k.path.toLowerCase() === path.toLowerCase())
		const modeOf = (path: string) => {
			const found = keep.filter((k) => path.toLowerCase() === k.path.toLowerCase() || path.toLowerCase().startsWith(`${k.path.toLowerCase()}/`)).sort((a, b) => b.path.length - a.path.length)[0]
			return found?.mode ?? 'keep'
		}
		const entry = (path: string, isFolder: boolean) => {
			const inside = all.filter((f) => (isFolder ? f.path.startsWith(`${path}/`) : f.path === path))
			return { path, name: path.split('/').at(-1) ?? path, folder: isFolder, files: inside.length, size: inside.reduce((n, f) => n + f.size, 0), mode: own(path)?.mode ?? modeOf(path), own: !!own(path) }
		}
		if (query?.trim()) {
			const needle = query.trim().toLowerCase()
			const folders = new Set(all.flatMap((f) => f.path.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))).filter((p) => p.split('/').at(-1)!.toLowerCase().includes(needle)))
			const files = all.filter((f) => f.path.split('/').at(-1)!.toLowerCase().includes(needle))
			return { entries: [...[...folders].map((p) => entry(p, true)), ...files.map((f) => entry(f.path, false))], more: false }
		}
		const prefix = folder ? `${folder}/` : ''
		const here = all.filter((f) => f.path.startsWith(prefix)).map((f) => f.path.slice(prefix.length))
		const folders = [...new Set(here.filter((p) => p.includes('/')).map((p) => p.split('/')[0]))].sort()
		const files = here.filter((p) => !p.includes('/')).sort()
		return { entries: [...folders.map((n) => entry(prefix + n, true)), ...files.map((n) => entry(prefix + n, false))], more: false }
	},
	installKeep: ({ path, mode }) => {
		const others = mockInstall.keep.filter((k) => k.path.toLowerCase() !== path.toLowerCase())
		const inherited = others.filter((k) => path.toLowerCase().startsWith(`${k.path.toLowerCase()}/`)).sort((a, b) => b.path.length - a.path.length)[0]?.mode ?? 'keep'
		mockInstall = { ...mockInstall, keep: !mode || mode === inherited ? others : [...others, { path, mode }] }
		return mockInstall
	},
	installQuietDays: ({ days }) => {
		mockInstall = { ...mockInstall, quietDays: days ?? null }
		return mockInstall
	},
	installCancel: () => {
		for (const timer of mockInstallTimers) clearTimeout(timer)
		mockInstallTimers = []
		if (mockInstall.phase === 'waiting' || mockInstall.phase === 'running') {
			mockInstall = { ...mockInstall, phase: 'confirm', network: null, progress: null, error: null, steps: { ...mockInstall.steps, folder: 'todo', files: 'todo', link: 'todo' } }
		}
		return mockInstall
	},
	installGetObsidian: () => {
		// As if Google Play finished installing it a little later.
		setTimeout(() => {
			state.vault.obsidian = true
			save()
			mockInstall = { ...mockInstall, obsidian: true, steps: { ...mockInstall.steps, obsidian: 'done' } }
			emit('install', mockInstall)
		}, 1500)
		return null
	},
	installOpenObsidian: () => {
		const first = !mockInstall.guideSeen
		mockInstall = { ...mockInstall, guideSeen: true }
		console.info(`[oxidian-companion mock] would open ${first ? 'Obsidian' : `obsidian://open?vault=${encodeURIComponent(mockInstall.vaultName)}`}`)
		return null
	},
	// A pretend code; the join page and the pairing link are built as Kotlin builds them. `?mock=member` refuses a person link.
	makeLink: ({ kind }) => {
		if (kind === 'person' && switches.has('member')) throw new Error('Only an admin can invite people.')
		const code = mockId().replace(/[^A-Za-z0-9_-]/g, '').padEnd(12, 'x').slice(0, 12)
		const server = 'https://oxidian-sync.example.workers.dev'
		const url = `${server}/join/vault-demo/${code}`
		const qr = kind === 'widget' ? `oxidian://pair?${new URLSearchParams({ s: server, v: 'vault-demo', c: code, n: 'Family' })}` : url
		return { kind, url, qr }
	},
	shareText: ({ text }) => {
		console.info(`[oxidian-companion mock] would share ${text}`)
		return null
	},
	copyText: ({ text }) => {
		void navigator.clipboard?.writeText(text)
		return null
	},
	takeLaunch: () => {
		const once = launch
		launch = null
		return once
	}
}

/**
 * @description Answers one native call from the mock, after a short delay like a real bridge.
 * @throws an Error for a refused pairing payload, as the native side would reject it
 */
export async function mockCall<M extends keyof NativeMethods>(method: M, args: NativeMethods[M]['args']): Promise<NativeMethods[M]['result']> {
	await new Promise((resolve) => setTimeout(resolve, 15))
	return (handlers[method] as (a: NativeMethods[M]['args']) => NativeMethods[M]['result'])(args)
}
