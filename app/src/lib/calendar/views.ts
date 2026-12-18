/*
	──────────────────────────────
	   The calendar view shown
	──────────────────────────────
	The phone shows one Bases calendar view (Settings → Calendar → Calendar shown on this phone), or every
	event note of the Calendar Folders when none is shown. Kotlin keeps the view's notes (`Snapshot.calendar`);
	these read them into entries with the same shared code the desktop runs (@oxidian/calendar `viewEntries`),
	and answer what the screens ask about them: the title as drawn, why one can't be changed, the layout
	to open on, the Settings picker's choices.

	→ KEY: entries are the shown view's own notes, then each brought-in calendar's, a note shown twice kept
	  where it first appears (`withBroughtIn`). Calendar Folders do NOT limit them.
	→ KEY: each entry keeps the lists it was read with (`Entry.names`), and is written with them
	  (`note-keys.ts`): editing a note whose start the view reads from `Date of Birth` writes `Date of Birth`.
	→ Bases' toolbar on the phone: the view's Sort orders entries starting at the same moment
	  (`Entry.sort`, entries.ts `comparePlaced`), its Limit keeps the first notes in that order (`viewEntries`),
	  its chosen Properties are rows on the event page (`Entry.propertyRows`), and its filters and Limit get the
	  desktop's warning line (`viewWarning`). Group has no calendar meaning and is ignored, as on the desktop.
*/

import { defaultRemindersFor, entryLabel, eventColor, filterWarning, formatReminder, propertyNames, readViewSetup, viewEntries, withBroughtIn, type CalEvent, type CalendarSettings, type DefaultReminders, type EntryStyle, type PropertyNames } from '@oxidian/calendar'
import type { CalendarChoice, CalendarLayout, CalendarPref, CalendarSource, CalendarView, NoteItem } from '../native/contract'
import type { CalendarViewKind, WeekSpan } from './view-state.svelte'
import { noteNameOf, type Entry } from './entries'

/** The base whose first calendar view `auto` shows (Kotlin's `AUTO_BASE`). */
export const AUTO_BASE = 'Calendar/Calendar.base'

/**
 * @description The title as drawn, by the shared `entryLabel`: the Style rules' emoji icons, each followed by a
 * space, then their text, then the title; Obsidian icon ids are left out. The widgets draw Kotlin's port of
 * it, and both read one code-point table (packages/calendar/examples/emoji-ranges.json), so they can't drift.
 * @param title - the event's title
 * @param style - what the view's Style rules do to it; null for nothing
 * @example labelOf('Greta Vogel', { icons: ['🇩🇪', '🇩🇰', 'cake'], prefix: '', color: null }) // '🇩🇪 🇩🇰 Greta Vogel'
 */
export function labelOf(title: string, style: EntryStyle | null): string {
	return entryLabel(style, title)
}

/** A Bases property id as a person reads it: `note.Side of Family` → `Side of Family`. */
const propertyText = (id: string) => id.replace(/^note\./i, '')

/** A base's name from its path (`Info/Family.base` → `Family`). */
export const baseNameOf = (path: string) => path.replace(/^.*\//, '').replace(/\.base$/i, '')

/**
 * @description The entries of the calendar view shown: each source's notes read with its own view's
 * options (`viewEntries`), the view's own first, then each brought-in calendar's, a note shown twice kept
 * where it first appears.
 * @param sources - `Snapshot.calendar.shown.sources` (the shown view's own first)
 * @param settings - the Calendars note, read (the vault's lists under each view's, its Colour by and default colour)
 * @returns entries (Ink notes included), in the sources' order
 */
export function viewEntriesOf(sources: readonly CalendarSource[], settings: CalendarSettings): Entry[] {
	const perSource = sources.map((source): Entry[] => {
		const setup = readViewSetup(source.options, settings, source.displayNames ?? {})
		const colorBy = setup.colorBy ?? settings.colorBy
		// The event page shows the value coloured by on its own row: not again as a chosen property.
		const colorId = setup.colorBy ?? (settings.colorBy ? `note.${settings.colorBy}` : null)
		const notColor = (row: { id: string }) => row.id.toLowerCase() !== colorId?.toLowerCase()
		const notes = source.items.map((item) => ({ file: item, path: item.path, properties: item.properties }))
		return viewEntries<NoteItem>(notes, setup, settings.colorBy).map((read) => ({
			item: { ...read.file, properties: read.properties },
			keys: read.keys,
			names: read.names,
			name: noteNameOf(read.file.path),
			event: read.event,
			label: labelOf(read.event.title, read.style),
			color: eventColor(settings, read),
			colorByValue: read.colorValue,
			colorBy: colorBy ? propertyText(colorBy) : null,
			style: read.style,
			ruleReminders: read.ruleReminders,
			pattern: read.pattern ?? null,
			source: { base: source.base, view: source.view, from: source.from },
			sort: read.sort,
			propertyRows: read.propertyRows?.filter(notColor)
		}))
	})
	const [own = [], ...broughtIn] = perSource
	return withBroughtIn(own, broughtIn, (entry) => entry.item.path)
}

/**
 * @description The line the desktop shows above a view whose filters can hide repeating events or whose Limit can
 * leave events out (the shared `filterWarning`, same words), for the view the phone shows; null when neither.
 * Only the shown view's own: the desktop says nothing of a brought-in calendar's filters either.
 * @param calendar - `Snapshot.calendar`; absent or showing nothing in folder mode
 * @param settings - the Calendars note, read (the vault's lists, under the view's Start list)
 */
export function viewWarning(calendar: CalendarView | undefined, settings: CalendarSettings): string | null {
	const own = calendar?.shown?.sources[0]
	if (!own) return null
	return filterWarning({ baseFilters: own.baseFilters, viewFilters: own.options.filters, limit: own.options.limit, startNames: readViewSetup(own.options, settings).names.start })
}

/**
 * @description The lists a NEW event is written with: the shown view's own (its Properties options over the
 * vault's), else the vault's.
 * @param calendar - `Snapshot.calendar`; absent or showing nothing in folder mode
 * @param settings - the Calendars note, read
 */
export function newEventNames(calendar: CalendarView | undefined, settings: CalendarSettings): PropertyNames {
	const own = calendar?.shown?.sources[0]
	return own ? readViewSetup(own.options, settings).names : propertyNames(settings.propertyNames)
}

/**
 * @description Why an entry can't be changed on the phone, in words; null when it can. An entry only its
 * view repeats (a birthday) has its repetitions nowhere in its note, so dragging, editing or deleting one
 * would rewrite the person's note instead.
 * @example readOnlyText(birthday) // 'Repeats every year in Birthdays. Open the note to change Date of Birth.'
 */
export function readOnlyText(entry: Pick<Entry, 'pattern' | 'source' | 'keys' | 'names'>): string | null {
	if (!entry.pattern) return null
	const rule = entry.pattern.charAt(0).toLowerCase() + entry.pattern.slice(1)
	const where = entry.source ? ` in ${entry.source.view}` : ''
	const start = entry.keys.start ?? entry.names.start[0]
	return `Repeats ${rule}${where}. Open the note to change ${start}.`
}

/**
 * @description True when the phone may change an entry (edit, drag, delete, split, Mark done): every entry but
 * one only its view repeats (`readOnlyText` says why). The one test every screen and action asks.
 */
export const canChange = (entry: Pick<Entry, 'pattern' | 'source' | 'keys' | 'names'>): boolean => readOnlyText(entry) === null

/**
 * @description Every entry the phone can open, in the order a file id is looked up in (`findEntry`): those
 * shown, then the Calendar Folders' notes. Per-note data built from it (names, deadlines) keeps the FIRST
 * entry of each note, so a shown note is as shown and a folder note the view leaves out is still covered.
 * @param shown - the entries shown (`AppState.entries`)
 * @param folders - the Calendar Folders' notes, read (the same array as `shown` in folder mode)
 */
export function shownThenFolders(shown: readonly Entry[], folders: readonly Entry[]): readonly Entry[] {
	return shown === folders ? shown : [...shown, ...folders]
}

/**
 * @description The entry a note's file id opens (the event page, the editor): the one shown, else the note
 * read as a Calendar Folders note. A reminder or a widget names a folder note, which a calendar view may not
 * show: it still opens, read with the vault's lists.
 * @param shown - the entries shown (`AppState.entries`)
 * @param folders - the Calendar Folders' notes, read (`entriesOf(Snapshot.events)`; the same as `shown` in folder mode)
 * @param fileId - the note's file id
 * @returns the entry, or null when the phone has no such note
 */
export function findEntry(shown: readonly Entry[], folders: readonly Entry[], fileId: string): Entry | null {
	return shown.find((e) => e.item.fileId === fileId) ?? folders.find((e) => e.item.fileId === fileId) ?? null
}

/**
 * @description The event page's reminders line: what is CONFIGURED for the entry, worded as the desktop's
 * pop-up words it (plugin views/EventPreview.svelte). First the note's own reminders (or the defaults) when
 * it is a Calendar Folders note, read with the VAULT's lists as the phone's reminders read it; then its
 * view's rule reminders "(from a rule)". A note brought in from outside the folders has no own reminders.
 * @param entry - the entry shown
 * @param folderEvent - the note read as a Calendar Folders note (vault lists); null when it isn't one
 * @param defaults - the Calendars note's default reminders
 * @returns the line ("None" when nothing is configured); null for an Ink note
 * @example remindersLine(birthday, null, defaults) // '1 day before at 09:00 (from a rule)'
 */
export function remindersLine(entry: Pick<Entry, 'event' | 'ruleReminders'>, folderEvent: CalEvent | null, defaults: DefaultReminders): string | null {
	if (entry.event.ink) return null
	let own: string | null = null
	if (folderEvent && !folderEvent.ink) {
		const list = folderEvent.reminders === 'default' ? defaultRemindersFor(defaults, folderEvent.allDay) : folderEvent.reminders
		if (folderEvent.reminders === 'default') own = list.length ? `Default (${list.map(formatReminder).join(', ')})` : 'None (default)'
		else own = list.length ? list.map(formatReminder).join(', ') : 'None'
	}
	const ruled = entry.ruleReminders.length ? `${entry.ruleReminders.map(formatReminder).join(', ')} (from a rule)` : null
	return [own, ruled].filter(Boolean).join(' · ') || 'None'
}

/**
 * @description The calendar screen's layout for a view's "Opens on" (used while the phone hasn't remembered
 * one): Day is the week layout showing one day; Week shows the view's days across, or the phone's choice
 * when the view doesn't say.
 * @param mode - the view's layout
 * @param days - the view's days across; null when it doesn't say
 * @returns the screen's layout, and its days across (null: keep the phone's)
 */
export function firstLayout(mode: CalendarLayout, days: 3 | 5 | 7 | null): { view: CalendarViewKind; span: WeekSpan | null } {
	if (mode === 'day') return { view: 'week', span: 1 }
	if (mode === 'week') return { view: 'week', span: days }
	return { view: mode, span: null }
}

/** One answer of "Calendar shown on this phone". */
export interface ShownChoice {
	value: CalendarPref
	label: string
	detail: string
	selected: boolean
}

/** True when two prefs name the same calendar. */
export function samePref(a: CalendarPref, b: CalendarPref): boolean {
	if (typeof a === 'string' || typeof b === 'string') return a === b
	return a.base === b.base && a.view === b.view
}

/** A view as the picker names it: `Family › Birthdays`. */
const viewText = (view: { base: string; view: string }) => `${baseNameOf(view.base)} › ${view.view}`

/**
 * @description The answers of Settings → Calendar → "Calendar shown on this phone": Auto (with what it shows
 * now), Every event note, then every calendar view the phone sees. A chosen view the phone no longer sees is
 * listed too, so the choice stays visible.
 * @param calendar - `Snapshot.calendar`; absent from an empty snapshot
 */
export function shownChoices(calendar: CalendarView | undefined): ShownChoice[] {
	const pref = calendar?.pref ?? 'auto'
	const choices: readonly CalendarChoice[] = calendar?.choices ?? []
	// What Auto shows: the truth when it's the pref, else what it would pick.
	const autoView = pref === 'auto' ? (calendar?.shown ?? null) : (choices.find((c) => c.base === AUTO_BASE) ?? null)
	const out: ShownChoice[] = [
		{ value: 'auto', label: `Auto — ${autoView ? viewText(autoView) : 'Every event note'}`, detail: `The first calendar view of ${AUTO_BASE}, else every event note.`, selected: pref === 'auto' },
		{ value: 'folders', label: 'Every event note', detail: 'The notes in the Calendar Folders, as before calendar views.', selected: pref === 'folders' }
	]
	for (const choice of choices) {
		const value = { base: choice.base, view: choice.view }
		out.push({ value, label: viewText(choice), detail: choice.base, selected: samePref(pref, value) })
	}
	if (typeof pref !== 'string' && !out.some((c) => c.selected)) out.push({ value: pref, label: viewText(pref), detail: 'The phone can’t see this view now.', selected: true })
	return out
}
