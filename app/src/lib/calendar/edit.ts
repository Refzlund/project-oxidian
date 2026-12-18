/*
	──────────────────────────────
	     The event editor's logic
	──────────────────────────────
	The editor's form as plain values, read from an event (or blank for a new one), and what saving
	it sends. Every calendar rule (repeating scope, split-off, pauses) is the engine's: this module
	only decides WHICH engine edit a form change is, and maps the result to commands.

	→ KEY: times in the form are in the EVENT's own wall clock (what `Start` holds), as on the desktop
	  (plugin/.../editor/event-form.ts): an event with a `Time Zone` is edited in that zone's clock, and
	  changing the zone keeps the clock times (so the moment moves). Occurrences arrive in the phone's
	  clock and are converted when the form is filled (`formFromEntry`) and when a view drags one
	  (`actions.ts` `moveEvent`); saving writes the form's times as they are.
	→ KEY: lists that two phones may edit at once (pauses, changes) are sent item by item (add/drop);
	  every other property is set whole, with `expect` so a SET of a property changed elsewhere is
	  refused (the server checks only set properties, never removals).
*/

import {
	addDays,
	addMinutes,
	daysBetween,
	deadlineFieldText,
	deadlineValue,
	formatPause,
	fromInstant,
	isZone,
	listOf,
	moveOccurrence,
	newEventProperties,
	prop,
	PROP,
	splitOff,
	parseDeadline,
	toInstant,
	writeWhen,
	type CalEvent,
	type CalendarSettings,
	type Day,
	type EditResult,
	type EditScope,
	type NewTimes,
	type Occurrence,
	type PropertyPatch
} from '@oxidian/calendar'
import type { Command } from '../native/contract'
import { editCommands, expectFor, folderOfPath } from './commands'
import type { Entry } from './entries'

/** The editor's fields. */
export interface EventForm {
	title: string
	allDay: boolean
	startDay: Day
	/** Minutes after midnight (ignored when all day). */
	startMinutes: number
	/** For all-day events, the LAST day. */
	endDay: Day
	endMinutes: number
	location: string
	/** `Location Coordinates` as written (`lat, lng #fingerprint`), or null. */
	coordinates: string | null
	/** The event's own colour (`Color`), or null to use the vault's (`Color By`, else `Default Color`). */
	color: string | null
	/** `default` = no `Reminders` property (the vault's default reminders); [] = none. */
	reminders: 'default' | string[]
	/** `Repeat` text; null = doesn't repeat. */
	repeat: string | null
	until: Day | null
	/** `Repeat Pauses` / `Repeat Changes` items, as written. */
	pauses: string[]
	changes: string[]
	/** `Deadline` as written: the lead-up before the start ('7', '2 weeks'); '' when it isn't a deadline. */
	deadline: string
	/**
	 * `Time Zone` as written (IANA), or null for a floating event ("local, wherever you are"). Only a timed
	 * event keeps one. The form's times are in this zone's clock.
	 */
	zone: string | null
	/** A NEW event's note text (the note's body); an existing note's text is edited in Obsidian. */
	notes: string
}

/** The zone a form's times are written in: none for an all-day event. */
const zoneOfForm = (form: EventForm): string | null => (form.allDay ? null : form.zone)

/** The wall clock of `day`/`minutes` on the phone, in the event's own zone (unchanged without one). */
export function toEventClock(event: Pick<CalEvent, 'zone'>, day: Day, minutes: number, viewerZone: string): { day: Day; minutes: number } {
	if (!event.zone || event.zone === viewerZone) return { day, minutes }
	return fromInstant(toInstant(day, minutes, viewerZone), event.zone)
}

/**
 * @description A blank form for a new event.
 * @param day - its day
 * @param minutes - its start, or null for "the next whole hour" (today) / 09:00 (other days)
 * @param now - today and minutes past midnight now
 * @param allDay - an all-day event (its times are kept for when it's switched to timed)
 * @param length - how long a timed one lasts, in minutes (an hour unless hours were dragged over); at least 15
 */
export function newForm(day: Day, minutes: number | null, now: { today: Day; minutes: number }, allDay = false, length = 60): EventForm {
	const start = minutes ?? (day === now.today ? Math.min(23 * 60, (Math.floor(now.minutes / 60) + 1) * 60) : 9 * 60)
	const end = addMinutes(day, start, Math.max(15, length))
	return {
		title: '',
		allDay,
		startDay: day,
		startMinutes: start,
		endDay: allDay ? day : end.day,
		endMinutes: end.minutes,
		location: '',
		coordinates: null,
		color: null,
		reminders: 'default',
		repeat: null,
		until: null,
		pauses: [],
		changes: [],
		deadline: '',
		zone: null,
		notes: ''
	}
}

/**
 * @description An occurrence's times in its event's own clock (the desktop's `ownTimes`).
 * @param event - the event (its `Time Zone`)
 * @param occ - the occurrence, in the phone's clock
 * @param viewerZone - the phone's zone
 */
function ownClock(event: Pick<CalEvent, 'zone'>, occ: Pick<Occurrence, 'start' | 'startMinutes' | 'end' | 'endMinutes' | 'allDay'>, viewerZone: string) {
	if (occ.allDay || occ.startMinutes === null) return { ...occ, startMinutes: null, endMinutes: null }
	const start = toEventClock(event, occ.start, occ.startMinutes, viewerZone)
	const end = toEventClock(event, occ.end, occ.endMinutes ?? occ.startMinutes, viewerZone)
	return { start: start.day, startMinutes: start.minutes, end: end.day, endMinutes: end.minutes, allDay: false }
}

/**
 * @description The form for an existing event, showing one occurrence's times in the event's own clock.
 * @param entry - the event
 * @param occ - the occurrence opened, in the phone's clock (its times fill the form); null = the event's own Start
 * @param viewerZone - the phone's zone, to turn the occurrence into the event's clock
 */
export function formFromEntry(entry: Entry, occ: Occurrence | null, viewerZone: string): EventForm {
	const e = entry.event
	const p = entry.item.properties
	const start = occ ? ownClock(e, occ, viewerZone) : { start: e.start, startMinutes: e.startMinutes, end: e.allDay ? addDays(e.start, e.length - 1) : addMinutes(e.start, e.startMinutes ?? 0, e.length).day, endMinutes: e.allDay ? null : addMinutes(e.start, e.startMinutes ?? 0, e.length).minutes, allDay: e.allDay }
	const zoneText = prop(p, PROP.zone)
	const reminderKey = Object.keys(p).find((k) => k.toLowerCase() === PROP.reminders.toLowerCase())
	const reminders = reminderKey === undefined ? 'default' : listOf(p[reminderKey]).filter((r) => r.toLowerCase() !== 'none')
	const coordinates = prop(p, `${PROP.location} Coordinates`)
	return {
		title: e.title,
		allDay: start.allDay,
		startDay: start.start,
		startMinutes: start.startMinutes ?? 9 * 60,
		endDay: start.end,
		endMinutes: start.endMinutes ?? 10 * 60,
		location: e.location ?? '',
		coordinates: typeof coordinates === 'string' ? coordinates : null,
		color: e.color,
		reminders,
		repeat: typeof prop(p, PROP.repeat) === 'string' ? (prop(p, PROP.repeat) as string) : null,
		until: e.until,
		pauses: listOf(prop(p, PROP.pauses)),
		changes: listOf(prop(p, PROP.changes)),
		deadline: deadlineFieldText(prop(p, PROP.deadline)),
		// As written, so one this phone can't read shows (and must be fixed) rather than vanishing, as on the desktop.
		zone: start.allDay || typeof zoneText !== 'string' ? null : zoneText.trim() || null,
		notes: ''
	}
}

/**
 * @description Why the Deadline field can't be saved, or null. An unreadable `Deadline` the note already had
 * blocks nothing: it's never written unless edited (as on the desktop).
 * @param form - the form now
 * @param before - the form as it opened (null for a new event)
 */
export function deadlineProblem(form: EventForm, before: EventForm | null): string | null {
	const text = form.deadline.trim()
	if (!text || parseDeadline(text) !== null) return null
	if (before && text === before.deadline.trim()) return null
	return `"${text}" isn't understood. Write a number of days, or text like "2 weeks" or "3 hours".`
}

/** Why the Time zone field can't be saved, or null: a zone this phone doesn't know (the desktop's rule). */
export function zoneProblem(form: EventForm): string | null {
	const zone = zoneOfForm(form)
	return zone && !isZone(zone) ? 'Not a time zone this device knows.' : null
}

/** Why a form can't be saved yet, or null. */
export function formProblem(form: EventForm): string | null {
	if (form.allDay) return form.endDay < form.startDay ? 'The event ends before it starts.' : null
	const length = daysBetween(form.startDay, form.endDay) * 1440 + form.endMinutes - form.startMinutes
	return length <= 0 ? 'The event ends before it starts.' : null
}

/** The form's times as the engine's `NewTimes` (in the event's own wall clock). */
const formTimes = (form: EventForm): NewTimes =>
	form.allDay ? { start: form.startDay, startMinutes: null, end: form.endDay, endMinutes: null } : { start: form.startDay, startMinutes: form.startMinutes, end: form.endDay, endMinutes: form.endMinutes }

/** True when the form's times differ from another form's. */
export function timesChanged(a: EventForm, b: EventForm): boolean {
	if (a.allDay !== b.allDay || a.startDay !== b.startDay || a.endDay !== b.endDay) return true
	return !a.allDay && (a.startMinutes !== b.startMinutes || a.endMinutes !== b.endMinutes)
}

/** The fields (other than times) that changed: what a single repetition can't carry. */
export function otherChanges(a: EventForm, b: EventForm): string[] {
	const keys: (keyof EventForm)[] = ['title', 'location', 'coordinates', 'color', 'reminders', 'repeat', 'until']
	const out = keys.filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
	// Compared as they're written: the zone only for a timed event, the deadline without surrounding spaces.
	if (a.deadline.trim() !== b.deadline.trim()) out.push('deadline')
	if (zoneOfForm(a) !== zoneOfForm(b)) out.push('zone')
	return out
}

/**
 * @description The scalar properties the form writes (null = remove), for the keys that differ
 * from `before`, so an unchanged property is never rewritten.
 * @param entry - the event being edited (its note's name decides whether `Title` is needed)
 */
function scalarSets(entry: Entry | null, form: EventForm, before: EventForm | null): Record<string, string | string[] | number | null> {
	const out: Record<string, string | string[] | number | null> = {}
	const changed = (k: keyof EventForm) => !before || JSON.stringify(form[k]) !== JSON.stringify(before[k])
	if (entry && changed('title')) out[PROP.title] = form.title === entry.name ? null : form.title
	if (changed('location') || changed('coordinates')) {
		out[PROP.location] = form.location.trim() || null
		out[`${PROP.location} Coordinates`] = form.location.trim() && form.coordinates ? form.coordinates : null
	}
	if (changed('color')) out[PROP.color] = form.color
	if (changed('reminders')) out[PROP.reminders] = form.reminders === 'default' ? null : form.reminders.length ? form.reminders : ['None']
	if (changed('repeat')) out[PROP.repeat] = form.repeat
	if (changed('until')) out[PROP.until] = form.repeat ? form.until : null
	if (form.deadline.trim() !== (before?.deadline.trim() ?? '')) out[PROP.deadline] = form.deadline.trim() ? deadlineValue(form.deadline) : null
	if (zoneOfForm(form) !== (before ? zoneOfForm(before) : null)) out[PROP.zone] = zoneOfForm(form)
	return out
}

/** A patch from property values (null = remove) plus the list item edits. */
function patchOf(sets: Record<string, string | string[] | number | null>, lists: { add: Record<string, string[]>; drop: Record<string, string[]> } = { add: {}, drop: {} }): PropertyPatch {
	const patch: PropertyPatch = { set: {}, remove: [], add: lists.add, drop: lists.drop }
	for (const [k, v] of Object.entries(sets)) {
		if (v === null) patch.remove.push(k)
		else patch.set[k] = v
	}
	return patch
}

/** Item edits for pauses and changes: what was removed, what was added. */
function listEdits(form: EventForm, before: EventForm): { add: Record<string, string[]>; drop: Record<string, string[]> } {
	const add: Record<string, string[]> = {}
	const drop: Record<string, string[]> = {}
	for (const [name, now, was] of [[PROP.pauses, form.pauses, before.pauses], [PROP.changes, form.changes, before.changes]] as const) {
		const added = now.filter((x) => !was.includes(x))
		const dropped = was.filter((x) => !now.includes(x))
		if (added.length) add[name] = added
		if (dropped.length) drop[name] = dropped
	}
	return { add, drop }
}

/** Merges `extra` into `patch` (extra's sets and removals win). */
function mergePatch(patch: PropertyPatch, extra: PropertyPatch): PropertyPatch {
	const set = { ...patch.set, ...extra.set }
	for (const k of extra.remove) delete set[k]
	const remove = [...new Set([...patch.remove.filter((k) => !(k in set)), ...extra.remove])]
	const merge = (a: Record<string, string[]>, b: Record<string, string[]>) => {
		const out = { ...a }
		for (const [k, v] of Object.entries(b)) out[k] = [...new Set([...(out[k] ?? []), ...v])]
		return out
	}
	return { set, remove, add: merge(patch.add, extra.add), drop: merge(patch.drop, extra.drop) }
}

/** List item edits split by day: items naming a day before `day` stay on the old note, the rest go to the new one. */
function splitLists(lists: { add: Record<string, string[]>; drop: Record<string, string[]> }, day: Day) {
	const pick = (record: Record<string, string[]>, later: boolean) =>
		Object.fromEntries(Object.entries(record).map(([k, items]) => [k, items.filter((item) => item.slice(0, 10) >= day === later)]).filter(([, items]) => items.length))
	return {
		earlier: { add: pick(lists.add, false), drop: pick(lists.drop, false) },
		later: { add: pick(lists.add, true), drop: pick(lists.drop, true) }
	}
}

/** Applies list item edits to a new note's properties. */
function applyListsToCopy(copy: Record<string, string | string[]>, lists: { add: Record<string, string[]>; drop: Record<string, string[]> }) {
	for (const name of new Set([...Object.keys(lists.add), ...Object.keys(lists.drop)])) {
		const items = listOf(copy[name]).filter((x) => !(lists.drop[name] ?? []).includes(x))
		for (const item of lists.add[name] ?? []) if (!items.includes(item)) items.push(item)
		if (items.length) copy[name] = items
		else delete copy[name]
	}
}

/**
 * @description True when one repetition's new times fit a `Repeat Changes` entry: the same
 * all-day-ness, and either another day keeping its times and length (`moved to <day>`, any
 * length), or new times under a day long. Otherwise "only this one" has to split the repetition
 * off into its own note. Used by the editor and by the week view's drag (through `planUpdate`).
 */
export function changeCanCarry(form: EventForm, before: EventForm): boolean {
	if (form.allDay !== before.allDay) return false
	if (form.allDay) return daysBetween(form.startDay, form.endDay) === daysBetween(before.startDay, before.endDay)
	const length = (f: EventForm) => daysBetween(f.startDay, f.endDay) * 1440 + f.endMinutes - f.startMinutes
	if (form.startMinutes === before.startMinutes && length(form) === length(before)) return true
	return length(form) < 1440
}

/** What saving a form sends. */
export interface SavePlan {
	commands: Command[]
	/** The values `expect` was built from, for showing a conflict. */
	mine: Record<string, unknown>
}

/**
 * @description The commands for saving a NEW event (its times are written as the form holds them, in its
 * `Time Zone`'s clock when it has one).
 * @param settings - the Calendars note (its New Events Folder)
 */
export function planCreate(form: EventForm, settings: CalendarSettings): SavePlan {
	const zone = zoneOfForm(form)
	const properties: Record<string, string | string[] | number> = newEventProperties({
		start: form.startDay,
		startMinutes: form.allDay ? null : form.startMinutes,
		end: form.allDay ? (form.endDay !== form.startDay ? { day: form.endDay, minutes: null } : null) : { day: form.endDay, minutes: form.endMinutes },
		repeat: form.repeat,
		reminders: form.reminders === 'default' ? null : form.reminders.length ? form.reminders : ['None'],
		location: form.location.trim() || null
	})
	if (form.location.trim() && form.coordinates) properties[`${PROP.location} Coordinates`] = form.coordinates
	if (form.color) properties[PROP.color] = form.color
	if (form.repeat && form.until) properties[PROP.until] = form.until
	if (zone) properties[PROP.zone] = zone
	if (form.deadline.trim()) properties[PROP.deadline] = deadlineValue(form.deadline)
	const command: Command = { t: 'add-note', folder: settings.newEventsFolder, title: form.title, properties }
	// Ended with a line break, as the desktop editor writes a new note's notes.
	if (form.notes.trim()) command.body = `${form.notes.trim()}\n`
	return { commands: [command], mine: properties }
}

/**
 * @description The commands for saving changes to an existing event.
 * @param entry - the event
 * @param occ - the occurrence the editor opened (null for a non-repeating event's own times)
 * @param before - the form as it was opened
 * @param form - the form now
 * @param scope - for a repeating event: which repetitions change (ignored otherwise)
 */
export function planUpdate(entry: Entry, occ: Occurrence | null, before: EventForm, form: EventForm, scope: EditScope): SavePlan {
	const event = entry.event
	const properties = entry.item.properties
	// The form is in the event's own clock, as the engine works: a new zone keeps these clock times.
	const to: NewTimes = formTimes(form)
	const sets = scalarSets(entry, form, before)
	const lists = listEdits(form, before)
	const finish = (result: EditResult, unguarded: string[] = []): SavePlan => {
		const expect = expectFor(properties, result.patch)
		for (const key of unguarded) delete expect[key]
		return { commands: editCommands(entry.item.fileId, entry.item.path, result, expect), mine: { ...result.patch.set } }
	}

	// Not repeating (or every repetition): one patch on the note itself.
	if (!event.rule || !occ || scope === 'all' || (scope === 'following' && occ.original === event.start)) {
		let patch = patchOf(sets, lists)
		if (timesChanged(form, before)) {
			if (event.rule && occ) {
				const moved = moveOccurrence(event, properties, entry.name, occ, to, 'all').patch
				// A repeat rule typed in the form wins over the engine's shifted weekdays.
				if (PROP.repeat in sets) delete moved.set[PROP.repeat]
				patch = mergePatch(moved, patch)
			} else {
				patch.set[PROP.start] = writeWhen(to.start, to.startMinutes)
				const endSame = to.startMinutes === null && to.end === to.start
				if (endSame) patch.remove.push(PROP.end)
				else patch.set[PROP.end] = writeWhen(to.end, to.endMinutes)
			}
		}
		return finish({ patch, create: null })
	}

	if (scope === 'one') {
		if (!otherChanges(form, before).length && changeCanCarry(form, before)) {
			const moved = moveOccurrence(event, properties, entry.name, occ, to, 'one')
			moved.patch = mergePatch(moved.patch, patchOf({}, lists))
			return finish(moved)
		}
		// More than new times (or times a change can't hold): this repetition becomes its own note.
		const split = splitOff(event, properties, entry.name, occ)
		applyFormToCopy(split, before, form, to)
		split.patch = mergePatch(split.patch, patchOf({}, lists))
		return finish(split)
	}

	// This and the following: list edits from this day on belong to the new note.
	const result = moveOccurrence(event, properties, entry.name, occ, to, 'following')
	applyFormToCopy(result, before, form, to)
	const parts = splitLists(lists, occ.original)
	if (result.create) applyListsToCopy(result.create.properties, parts.later)
	result.patch = mergePatch(result.patch, patchOf({}, parts.earlier))
	// → GOTCHA: the new note is sent first; if Repeat Until could be refused afterwards, both
	//   series would run. The engine's Until is structural, so it's written unguarded.
	return finish(result, [PROP.until])
}

/**
 * @description Writes the form's CHANGED fields into the note an edit creates (split-off or
 * "following"). Unchanged fields keep what the engine copied, so its own adjustments survive
 * (a "following" moved a day later keeps its shifted weekdays).
 */
function applyFormToCopy(result: EditResult, before: EventForm, form: EventForm, to: NewTimes) {
	if (!result.create) return
	const copy = result.create.properties
	// A split-off doesn't repeat: its copy never takes Repeat / Until. Decided once, before the
	// loop removes anything.
	const splitOffCopy = !(PROP.repeat in copy)
	const sets = scalarSets(null, form, before)
	// A copy may carry a number (`Deadline: 7`), as the note it came from could.
	const props: Record<string, string | string[] | number> = copy
	for (const [k, v] of Object.entries(sets)) {
		if ((k === PROP.repeat || k === PROP.until) && splitOffCopy) continue
		if (v === null) delete props[k]
		else props[k] = v
	}
	// The times are always the form's, in the event's own clock.
	copy[PROP.start] = writeWhen(to.start, to.startMinutes)
	if (to.startMinutes === null && to.end === to.start) delete copy[PROP.end]
	else copy[PROP.end] = writeWhen(to.end, to.endMinutes)
	if (form.title !== before.title) copy[PROP.title] = form.title
}

/** A `Repeat Pauses` item for a day, or a range of days (an end before the start is the start). */
export const pauseItem = (from: Day, to: Day) => formatPause({ from, to: to < from ? from : to })
