/*
	──────────────────────────────
	   One calendar view's state
	──────────────────────────────
	Everything a mounted calendar view reads and the actions its parts share: the base's events, the
	Calendars note, the view options, today and the time, the open popover and the drag in progress.
	The `BasesView` (calendar-view.ts) writes the inputs; the Svelte components only read them and
	call the actions.

	→ KEY: `index` is derived from the entries, the Calendars note and the zone only, so scrolling or
	  ticking the clock never throws the expansion cache away.
	→ Every change to a note goes through the calendar host; nothing here writes a file.
*/

import { DEFAULT_NAMES, DEFAULT_SETTINGS, type CalendarSettings, type Day, type DeadlineState, type NewTimes } from '@oxidian/calendar'
import { Keymap, type App, type Plugin, type TFile } from 'obsidian'
import { SvelteMap } from 'svelte/reactivity'
import { eventDraft, type EventDraft } from '../editor/draft.svelte'
import { calendarHost, type CalendarEntry, type CalendarHost, type InkPreview, type NewEventDraft } from '../host'
import { type Click, clickAction, draftEntry, followClick, settlesDraft, visibleDraft } from './draft-view'
import { deadlineOfShown, deadlinesByEntry } from './deadlines'
import { inkPreview } from '../ink/preview'
import { inEventClock, sameTimes } from './moves'
import { OccurrenceIndex, withDraft, type Shown } from './occurrences'
import type { CalendarMode, ViewOptions } from './options'

/** The popover open over the view: an event's preview, or a day's full list ("+N more"). */
export type Popover =
	| { kind: 'event'; shown: Shown; x: number; y: number }
	| { kind: 'day'; day: Day; x: number; y: number }

/** An event being dragged, drawn as a ghost under the pointer. */
export interface DragGhost {
	key: string
	title: string
	color: string
	/** Where the pointer is, relative to the view. */
	x: number
	y: number
	/** The day the drop would land on (month view), to highlight it. */
	day: Day | null
}

/** What the toolbar's buttons do; set by the view part on screen (month, week or schedule). */
export interface Navigation {
	previous(): void
	next(): void
	today(): void
	/** Shows the given day. */
	jump(day: Day): void
}

/** The day the view's quick-add and Write buttons start on. */
export type DayFocus = () => Day

const options0: ViewOptions = { mode: 'month', weekStart: 1, weekNumbers: true, hour12: false, days: null, firstHour: 7, weekHeadings: false, colorBy: null, names: DEFAULT_NAMES, pattern: null, includes: [] }

/** See the section note. */
export class CalendarModel {
	readonly plugin: Plugin
	readonly app: App
	/** The layout on screen: Day, Week, Month or Schedule. Switched with `switchTo`. */
	mode = $state<CalendarMode>('month')
	/** The day the layout switched to opens on, so a switch keeps the date; taken by `startDay`. Not drawn. */
	#keepDay: Day | null = null
	/** Told of every switch the user makes (the view remembers it for the tab); set by the view. */
	onswitch: (mode: CalendarMode) => void = () => {}
	/** Makes a layout the one this view opens on ("Opens on"); set by the view. */
	saveDefault: (mode: CalendarMode) => void = () => {}
	entries = $state.raw<readonly CalendarEntry[]>([])
	/** The saved new event's draft this view is done with (see draft-view.ts); set with the entries. */
	settledDraft = $state.raw<EventDraft | null>(null)
	settings = $state.raw<CalendarSettings>(DEFAULT_SETTINGS)
	options = $state.raw<ViewOptions>(options0)
	/** The filter warning line, or null. */
	warning = $state<string | null>(null)
	/** The viewer's zone, and today and the minute in it; kept current by the view's clock. */
	zone = $state('UTC')
	today = $state<Day>('1970-01-01')
	nowMinutes = $state(0)
	/** The view's size in pixels (narrow layouts below 500 wide). */
	width = $state(0)
	height = $state(0)
	/** The toolbar's title ("December 2026") and its badge ("Week 50"), set by the part on screen. */
	title = $state('')
	badge = $state('')
	popover = $state.raw<Popover | null>(null)
	/** The last real click on an event, to tell a double click (which opens the note). Not drawn, so not reactive. */
	#lastClick: Click | null = null
	ghost = $state.raw<DragGhost | null>(null)
	/** The toolbar's arrows, Today and date picker; replaced by whichever part is on screen. */
	nav = $state.raw<Navigation>({ previous() {}, next() {}, today() {}, jump() {} })
	/** The day quick add and Write start on: the selected or shown day. */
	focusDay = $state.raw<DayFocus>(() => this.today)

	/** The expanded occurrences, cached in blocks; replaced only when what they come from changes. */
	readonly index = $derived(new OccurrenceIndex(this.entries, this.settings, this.zone))
	/** The entries that are present deadlines now, with their state; recomputed each minute (views/deadlines.ts). */
	readonly deadlines = $derived(deadlinesByEntry(this.entries, this.today, this.nowMinutes, this.zone))

	/** The deadline `shown` is the due occurrence of, drawn as a tag; null for anything else. */
	deadlineOf(shown: Shown): DeadlineState | null {
		return deadlineOfShown(this.deadlines, shown)
	}

	/** True when the view is too narrow for the full layout (phones held upright, thin panes). */
	readonly narrow = $derived(this.width > 0 && this.width < 500)
	/**
	 * The open editor's draft, while this view should draw it: a saved new event's draft only until this
	 * view lists its note or is done with it (`visibleDraft`), so it is never drawn twice, nor missing
	 * for a moment, nor back after an Undo.
	 */
	readonly draft = $derived(
		visibleDraft(eventDraft.current, this.settledDraft, (path) => this.entries.some((e) => e.file.path === path))
	)

	/**
	 * The open editor's draft as occurrences, in an index of its own so typing in the editor never
	 * throws the real events' cache away. An edited event keeps its "Colour by" colour: this view's
	 * value for the note it stands in for (each view may colour by a different property).
	 */
	readonly draftIndex = $derived.by(() => {
		const draft = this.draft
		if (!draft) return null
		const replaced = draft.replaces ? this.entries.find((e) => e.file.path === draft.replaces) : undefined
		return new OccurrenceIndex([draftEntry(draft, replaced, this.options.names)], this.settings, this.zone)
	})

	/**
	 * @description What the view draws between two days: the base's occurrences with the open editor's
	 * draft sorted in among them, and the note it stands in for left out (see `withDraft`).
	 */
	between(from: Day, to: Day): Shown[] {
		const real = this.index.between(from, to)
		const draft = this.draft
		if (!draft) return real
		return withDraft(real, this.draftIndex?.between(from, to) ?? [], draft.replaces)
	}

	/**
	 * @description Takes the base's latest entries, and marks the saved draft this view is done with when
	 * they settle it (`settlesDraft`): they list its note, or the note is indexed and still not here.
	 * @param entries - the view's events, as read from the base
	 * @param indexed - whether the metadata cache has read the properties of the note at a path
	 */
	receive(entries: readonly CalendarEntry[], indexed: (path: string) => boolean): void {
		this.entries = entries
		const draft = eventDraft.current
		const saved = draft?.savedAs
		if (!saved) return
		const listed = entries.some((e) => e.file.path === saved)
		if (settlesDraft(draft, listed, indexed(saved))) this.settledDraft = draft
	}

	readonly ink: InkStore

	/**
	 * @param plugin - the plugin (for the app and the Locations settings)
	 */
	constructor(plugin: Plugin) {
		this.plugin = plugin
		this.app = plugin.app
		this.ink = new InkStore(plugin.app)
	}

	/**
	 * @description Shows another layout, on the day the current one is on, and tells the view (`onswitch`).
	 * @param mode - the layout to show
	 */
	switchTo(mode: CalendarMode): void {
		if (mode === this.mode) return
		// Day and Week are one component (WeekView), which stays on its day by itself.
		const same = (m: CalendarMode) => (m === 'day' ? 'week' : m)
		this.#keepDay = same(mode) === same(this.mode) ? null : this.focusDay()
		this.mode = mode
		this.popover = null
		this.onswitch(mode)
	}

	/**
	 * @description The day a layout opens on as it mounts: the day the previous layout was on after a
	 * switch, else today. Taken once.
	 */
	startDay(): Day {
		const day = this.#keepDay ?? this.today
		this.#keepDay = null
		return day
	}

	/** The calendar host (the editor side); an invariant that it is loaded while any view is. */
	get host(): CalendarHost {
		return calendarHost()
	}

	/**
	 * @description An event was clicked: Ctrl/Cmd or a double click opens its note, anything else shows its preview.
	 * @param shown - the occurrence clicked
	 * @param e - the click (for its modifier keys and position)
	 * @param origin - the view's root element, to place the preview relative to it
	 */
	activate(shown: Shown, e: MouseEvent, origin: Element): void {
		// The draft's rows are out of the tab order too; `clickAction` catches any other way in.
		const { again, last } = followClick(this.#lastClick, { key: shown.key, at: e.timeStamp }, e.isTrusted)
		this.#lastClick = last
		const action = clickAction(!!shown.draft, !!Keymap.isModEvent(e), again)
		if (action === 'nothing') return
		if (action === 'open') {
			this.openNote(shown.entry.file, e)
			return
		}
		const at = relativePoint(e, origin)
		this.popover = { kind: 'event', shown, x: at.x, y: at.y }
	}

	/** Shows a day's full list, as "+N more" does. */
	openDay(day: Day, e: MouseEvent, origin: Element): void {
		const at = relativePoint(e, origin)
		this.popover = { kind: 'day', day, x: at.x, y: at.y }
	}

	/**
	 * @description Opens a note: in a new tab (or split/window) with Ctrl/Cmd (and Alt/Shift) held,
	 * otherwise in this tab, as Obsidian opens links.
	 */
	openNote(file: TFile, e: MouseEvent | KeyboardEvent | null): void {
		this.popover = null
		void this.app.workspace.getLeaf(e ? Keymap.isModEvent(e) : false).openFile(file)
	}

	/** Opens the editor on a new event, written with this view's property lists. */
	newEvent(draft: NewEventDraft): void {
		this.popover = null
		this.host.newEvent({ names: this.options.names, ...draft })
	}

	/** Opens the quick-add box on a day; the note is written with this view's property lists. */
	quickAdd(day: Day): void {
		this.popover = null
		this.host.quickAdd(day, this.options.names)
	}

	/**
	 * @description Moves an occurrence to new times given in the VIEWER's clock (as dragged). Does
	 * nothing when the drop changes nothing; the host asks about repeats and offers undo.
	 */
	async move(shown: Shown, times: NewTimes): Promise<void> {
		// Its repetitions are the calendar's, not the note's (views/pattern.ts); the views offer no drag for it.
		if (shown.entry.pattern || sameTimes(shown.occurrence, times)) return
		await this.host.moveEvent(shown.entry, shown.occurrence, inEventClock(shown.entry.event, this.zone, times))
	}
}

/** A point of a pointer event relative to an element's top-left corner. */
function relativePoint(e: MouseEvent, origin: Element): { x: number; y: number } {
	const rect = origin.getBoundingClientRect()
	return { x: e.clientX - rect.left, y: e.clientY - rect.top }
}

/**
 * Handwriting previews, read once per note version. Keyed by path and modification time, so a day
 * written on again (here or synced from the phone) reads afresh while scrolling reads nothing.
 */
export class InkStore {
	#app: App
	#pictures = new SvelteMap<string, InkPreview | null>()
	#loading = new Set<string>()

	/** @param app - for reading the notes */
	constructor(app: App) {
		this.#app = app
	}

	/**
	 * @description A day's handwriting, starting to read it on first ask.
	 * @param file - the Ink note
	 * @returns the picture; null when the note holds none; undefined while it is being read
	 */
	get(file: TFile): InkPreview | null | undefined {
		const key = `${file.path}@${file.stat?.mtime ?? 0}`
		if (!this.#pictures.has(key) && !this.#loading.has(key)) void this.#load(file, key)
		return this.#pictures.get(key)
	}

	/** Reads one note and keeps its picture. */
	async #load(file: TFile, key: string): Promise<void> {
		this.#loading.add(key)
		try {
			const text = await this.#app.vault.cachedRead(file)
			this.#pictures.set(key, inkPreview(text))
		} catch (error) {
			// REPORT: one unreadable Ink note shows as empty rather than breaking the view.
			console.error(`Oxidian calendar: could not read the handwriting in ${file.path}`, error)
			this.#pictures.set(key, null)
		} finally {
			this.#loading.delete(key)
		}
	}
}
