/*
	──────────────────────────────
	     The event editor's form
	──────────────────────────────
	The fields of the event editor, read from a note (or a new-event draft), and
	what saving them writes. Pure: the modal (event-modal.ts) does the writing.

	→ KEY: saving an existing note writes a `PropertyPatch` of only the fields that
	  changed, applied with `processFrontMatter`, so properties the editor doesn't
	  know (and edits arriving through sync meanwhile) are kept.
	→ Lists (pauses, changes) are patched item by item, like the engine's own edits,
	  so a pause added on the phone meanwhile survives an edit here.
	→ GOTCHA: an event with a `Time Zone` is edited in ITS wall clock (what `Start`
	  holds), not the viewer's; occurrences arrive in the viewer's and are converted.
*/

import {
	addDays,
	addMinutes,
	cleanName,
	daysBetween,
	fromInstant,
	listOf,
	newEventProperties,
	prop,
	PROP,
	readEvent,
	toInstant,
	writeWhen,
	type CalEvent,
	type Day,
	type NewTimes,
	type Occurrence,
	type PropertyPatch
} from '@oxidian/calendar'
import { locationText } from '../../locations/note-locations'
import { deadlineValue } from './deadline-choices'

/** The editor's fields. Times are minutes after midnight, in the event's own wall clock. */
export interface EventForm {
	title: string
	/** The event's own colour (`#rrggbb`), or null for none (the view's Colour by, else the default). */
	color: string | null
	allDay: boolean
	startDay: Day
	/** Kept while "All day" is on, so turning it off again brings the time back. */
	startMinutes: number
	/** For all-day events, the last day. */
	endDay: Day
	endMinutes: number
	/** An address, a `[[link]]` to a note with a location, or ''. */
	location: string
	/**
	 * The `Location Coordinates` value to write: a string sets it, null removes it, undefined leaves it.
	 * Mirrors the Location property: a picked place writes both, a typed address only the address.
	 */
	coordinates?: string | null
	/** The `Reminders` entries as written; null when the note has no `Reminders` (the vault's defaults). */
	reminders: string[] | null
	/** The `Repeat` text as written ('' = doesn't repeat). */
	repeat: string
	until: Day | null
	/** `Repeat Pauses` entries as written. */
	pauses: string[]
	/** `Repeat Changes` entries as written. */
	changes: string[]
	/** `Time Zone`, or null for a floating event. */
	zone: string | null
	/** A new event's note text (an existing note's text is edited in the note). */
	notes: string
	/** `Deadline` as written: the lead-up before the start ('7', '2 weeks'); '' when it isn't a deadline. */
	deadline: string
}

/** Where a new event starts, as the views and commands ask for it (`NewEventDraft` without the folder). */
export interface FormDraft {
	start: Day
	startMinutes: number | null
	end?: { day: Day; minutes: number | null } | null
	title?: string
	location?: string | null
	repeat?: string | null
	reminders?: string[] | null
}

/** The time a new all-day event offers if switched to timed. */
const DEFAULT_START = 9 * 60

/**
 * @description The form for a new event.
 * @param draft - where it starts (and anything else already known, such as a quick-add line's title)
 */
export function formFromDraft(draft: FormDraft): EventForm {
	const allDay = draft.startMinutes === null
	const startMinutes = draft.startMinutes ?? DEFAULT_START
	let endDay = draft.start
	let endMinutes = Math.min(startMinutes + 60, 24 * 60 - 1)
	if (draft.end) {
		endDay = draft.end.day
		if (draft.end.minutes !== null) endMinutes = draft.end.minutes
	} else if (!allDay) {
		const end = addMinutes(draft.start, startMinutes, 60)
		endDay = end.day
		endMinutes = end.minutes
	}
	return {
		title: draft.title ?? '',
		color: null,
		allDay,
		startDay: draft.start,
		startMinutes,
		endDay: endDay < draft.start ? draft.start : endDay,
		endMinutes,
		location: draft.location ?? '',
		reminders: draft.reminders ?? null,
		repeat: draft.repeat ?? '',
		until: null,
		pauses: [],
		changes: [],
		zone: null,
		notes: '',
		deadline: ''
	}
}

/**
 * `Deadline` as the field shows it: its text, or any other value as written (`true`), so an unreadable
 * one shows as an error that can be cleared rather than as "Not a deadline".
 */
function deadlineText(value: unknown): string {
	if (value === null || value === undefined) return ''
	return textOf(value) || String(value)
}

/** A property's value as one line of text ('' when it has none). */
function textOf(value: unknown): string {
	if (typeof value === 'string') return value.trim()
	if (typeof value === 'number') return String(value)
	if (value instanceof Date) return value.toISOString().slice(0, 10)
	return ''
}

/**
 * @description The form for an existing event, at one occurrence.
 * @param event - the event as the engine reads it
 * @param properties - the note's raw properties (what is shown for text the engine couldn't read)
 * @param occurrence - the repetition the editor opened at, in the viewer's wall clock; null for the event's `Start`
 * @param viewerZone - the device's zone, to turn the occurrence back into the event's own clock
 */
export function formFromEvent(event: CalEvent, properties: Record<string, unknown>, occurrence: Occurrence | null, viewerZone: string): EventForm {
	const times = ownTimes(event, occurrence, viewerZone)
	const remindersKey = Object.keys(properties).find((k) => k.toLowerCase() === PROP.reminders.toLowerCase())
	return {
		title: event.title,
		color: textOf(prop(properties, PROP.color)) || null,
		allDay: event.allDay,
		startDay: times.start,
		startMinutes: times.startMinutes ?? DEFAULT_START,
		endDay: times.end,
		endMinutes: times.endMinutes ?? Math.min((times.startMinutes ?? DEFAULT_START) + 60, 24 * 60 - 1),
		location: locationText(prop(properties, PROP.location)) ?? '',
		reminders: remindersKey === undefined ? null : listOf(properties[remindersKey]),
		repeat: textOf(prop(properties, PROP.repeat)),
		until: textOf(prop(properties, PROP.until)) || null,
		pauses: listOf(prop(properties, PROP.pauses)),
		changes: listOf(prop(properties, PROP.changes)),
		zone: event.allDay ? null : (textOf(prop(properties, PROP.zone)) || null),
		notes: '',
		deadline: deadlineText(prop(properties, PROP.deadline))
	}
}

/**
 * @description The times of one occurrence in the event's own wall clock (where `Start` is written).
 * @param occurrence - in the viewer's wall clock; null for the event's own `Start`
 */
export function ownTimes(event: CalEvent, occurrence: Occurrence | null, viewerZone: string): NewTimes {
	if (!occurrence) {
		if (event.allDay) return { start: event.start, startMinutes: null, end: addDays(event.start, event.length - 1), endMinutes: null }
		const end = addMinutes(event.start, event.startMinutes ?? 0, event.length)
		return { start: event.start, startMinutes: event.startMinutes, end: end.day, endMinutes: end.minutes }
	}
	if (occurrence.allDay || occurrence.startMinutes === null) {
		return { start: occurrence.start, startMinutes: null, end: occurrence.end, endMinutes: null }
	}
	if (!event.zone || event.zone === viewerZone) {
		return { start: occurrence.start, startMinutes: occurrence.startMinutes, end: occurrence.end, endMinutes: occurrence.endMinutes }
	}
	const start = fromInstant(toInstant(occurrence.start, occurrence.startMinutes, viewerZone), event.zone)
	const end = fromInstant(toInstant(occurrence.end, occurrence.endMinutes ?? occurrence.startMinutes, viewerZone), event.zone)
	return { start: start.day, startMinutes: start.minutes, end: end.day, endMinutes: end.minutes }
}

/** The form's times as the engine's `NewTimes`. */
export function formTimes(form: EventForm): NewTimes {
	if (form.allDay) return { start: form.startDay, startMinutes: null, end: form.endDay < form.startDay ? form.startDay : form.endDay, endMinutes: null }
	return { start: form.startDay, startMinutes: form.startMinutes, end: form.endDay, endMinutes: form.endMinutes }
}

/** Why the times can't be saved, or null. */
export function timesProblem(form: EventForm): string | null {
	if (form.allDay) return form.endDay < form.startDay ? 'The event ends before it starts.' : null
	const length = daysBetween(form.startDay, form.endDay) * 1440 + form.endMinutes - form.startMinutes
	return length > 0 ? null : 'The event ends before it starts.'
}

/**
 * @description Moves the end with the start, keeping the event's length (as every calendar does when the
 * start is changed).
 * @param before - the form before the start changed
 * @param start - the new start day and time
 */
export function withStart(before: EventForm, start: { day: Day; minutes: number }): EventForm {
	if (before.allDay) {
		const days = Math.max(0, daysBetween(before.startDay, before.endDay))
		return { ...before, startDay: start.day, startMinutes: start.minutes, endDay: addDays(start.day, days) }
	}
	const length = daysBetween(before.startDay, before.endDay) * 1440 + before.endMinutes - before.startMinutes
	const end = addMinutes(start.day, start.minutes, length > 0 ? length : 60)
	return { ...before, startDay: start.day, startMinutes: start.minutes, endDay: end.day, endMinutes: end.minutes }
}

/** True when the form's start, end or all-day switch differ. */
export function timesChanged(a: EventForm, b: EventForm): boolean {
	const ta = formTimes(a)
	const tb = formTimes(b)
	return ta.start !== tb.start || ta.end !== tb.end || ta.startMinutes !== tb.startMinutes || ta.endMinutes !== tb.endMinutes
}

/** The fields a "Repeat Changes" entry can't carry changed (anything but the day and the times). */
export function otherFieldsChanged(a: EventForm, b: EventForm): boolean {
	const patch = fieldPatch(a, b)
	return a.allDay !== b.allDay || Object.keys(patch.set).length + patch.remove.length + Object.keys(patch.add).length + Object.keys(patch.drop).length > 0 || a.title !== b.title
}

/** True when only the repeating fields (rule, until, pauses, changes) changed among the non-time fields. */
export function onlyRepeatFieldsChanged(a: EventForm, b: EventForm): boolean {
	if (a.title !== b.title || a.allDay !== b.allDay) return false
	const patch = fieldPatch(a, b)
	const repeating: string[] = [PROP.repeat, PROP.until, PROP.pauses, PROP.changes]
	const keys = [...Object.keys(patch.set), ...patch.remove, ...Object.keys(patch.add), ...Object.keys(patch.drop)]
	return keys.every((k) => repeating.includes(k))
}

const emptyPatch = (): PropertyPatch => ({ set: {}, remove: [], add: {}, drop: {} })

/**
 * @description The properties that changed between two forms, apart from the times and the title
 * (the times go through the engine for repeating events; the title may rename the note).
 * @param before - the form as opened
 * @param after - the form as saved
 */
export function fieldPatch(before: EventForm, after: EventForm): PropertyPatch {
	const patch = emptyPatch()
	const text = (name: string, a: string | null, b: string | null) => {
		if ((a ?? '') === (b ?? '')) return
		if (b) patch.set[name] = b
		else patch.remove.push(name)
	}
	text(PROP.color, before.color, after.color)
	text(PROP.location, before.location.trim(), after.location.trim())
	text(PROP.repeat, before.repeat.trim(), after.repeat.trim())
	text(PROP.until, before.until, after.until)
	text(PROP.zone, before.allDay ? null : before.zone, after.allDay ? null : after.zone)
	if (before.deadline.trim() !== after.deadline.trim()) {
		if (after.deadline.trim()) patch.set[PROP.deadline] = deadlineValue(after.deadline)
		else patch.remove.push(PROP.deadline)
	}
	if (typeof after.coordinates === 'string') patch.set[`${PROP.location} Coordinates`] = after.coordinates
	else if (after.coordinates === null) patch.remove.push(`${PROP.location} Coordinates`)
	if (!sameList(before.reminders, after.reminders)) {
		if (after.reminders === null) patch.remove.push(PROP.reminders)
		// An emptied list is written "None", so it never reads as "use the defaults".
		else patch.set[PROP.reminders] = after.reminders.length ? after.reminders : ['None']
	}
	listDiff(patch, PROP.pauses, before.pauses, after.pauses)
	listDiff(patch, PROP.changes, before.changes, after.changes)
	return patch
}

function sameList(a: string[] | null, b: string[] | null): boolean {
	if (a === null || b === null) return a === b
	return a.length === b.length && a.every((x, i) => x === b[i])
}

/** Writes a list's removed items as `drop` and its new ones as `add`, so other devices' items survive. */
function listDiff(patch: PropertyPatch, name: string, before: string[], after: string[]) {
	const dropped = before.filter((x) => !after.includes(x))
	const added = after.filter((x) => !before.includes(x))
	if (dropped.length) patch.drop[name] = dropped
	if (added.length) patch.add[name] = added
}

/** `Start` and `End` for the form's times, as a patch (an all-day event of one day has no `End`). */
export function timesPatch(form: EventForm): PropertyPatch {
	const patch = emptyPatch()
	const t = formTimes(form)
	patch.set[PROP.start] = writeWhen(t.start, t.startMinutes)
	if (t.startMinutes === null && t.end === t.start) patch.remove.push(PROP.end)
	else patch.set[PROP.end] = writeWhen(t.end, t.endMinutes)
	return patch
}

/**
 * @description The properties of a new event's note, in the design's order.
 * @param form - the saved form
 * @param title - `Title`'s value from `nameForEvent` (null when the note's name is the title)
 */
export function newNoteProperties(form: EventForm, title: string | null): Record<string, string | number | string[]> {
	const t = formTimes(form)
	const props = newEventProperties({
		start: t.start,
		startMinutes: t.startMinutes,
		end: t.startMinutes === null && t.end === t.start ? null : { day: t.end, minutes: t.endMinutes },
		title,
		repeat: form.repeat.trim() || null,
		reminders: form.reminders === null ? null : form.reminders.length ? form.reminders : ['None'],
		location: form.location.trim() || null
	})
	if (form.repeat.trim()) {
		if (form.until) props[PROP.until] = form.until
		if (form.pauses.length) props[PROP.pauses] = form.pauses
		if (form.changes.length) props[PROP.changes] = form.changes
	}
	if (form.location.trim() && form.coordinates) props[`${PROP.location} Coordinates`] = form.coordinates
	if (form.color) props[PROP.color] = form.color
	if (!form.allDay && form.zone) props[PROP.zone] = form.zone
	const withDeadline: Record<string, string | number | string[]> = props
	if (form.deadline.trim()) withDeadline[PROP.deadline] = deadlineValue(form.deadline)
	return withDeadline
}

/** The event the form describes, as the engine reads it (for "no longer used" and the default reminders). */
export function formEvent(form: EventForm, noteName: string): CalEvent {
	// Built in the standard names, so read without the property lists (they only matter for a note's own names).
	const props: Record<string, unknown> = newNoteProperties(form, null)
	// (readEvent only returns null without a readable Start, and the form always has one.)
	return readEvent(props, noteName) as CalEvent
}

/** What renaming the note or setting `Title` should do for a new title. */
export interface Retitle {
	/** The note's new name, or null to keep it. */
	rename: string | null
	/** `Title`: a value to set, 'remove' to remove it, or 'keep'. */
	title: string | 'remove' | 'keep'
}

/**
 * @description How an existing note follows a changed title: the note is renamed when the title can be its
 * name (the usual case), otherwise `Title` holds it, as in the design's "Titles and note names".
 * @param title - the title as typed
 * @param noteName - the note's name now
 * @param hasTitle - whether the note has a `Title` property now
 * @param taken - whether another note in the same folder already has a name
 */
export function retitle(title: string, noteName: string, hasTitle: boolean, taken: (name: string) => boolean): Retitle {
	const clean = cleanName(title)
	if (clean && clean === title && (clean === noteName || !taken(clean))) {
		return { rename: clean === noteName ? null : clean, title: hasTitle ? 'remove' : 'keep' }
	}
	return { rename: null, title }
}

/**
 * @description How long the form's event lasts, as the editor shows it beside the end: `1 h 30 min`,
 * `2 days 3 h`, or for an all-day event spanning days `3 days`. Null for a one-day all-day event and for
 * times that don't make an event (the end before the start; the editor says that separately).
 * @param form - the form's start, end and all-day setting
 */
export function lengthText(form: Pick<EventForm, 'allDay' | 'startDay' | 'endDay' | 'startMinutes' | 'endMinutes'>): string | null {
	const days = daysBetween(form.startDay, form.endDay)
	if (form.allDay) return days >= 1 ? `${days + 1} days` : null
	const minutes = days * 1440 + form.endMinutes - form.startMinutes
	if (minutes <= 0) return null
	const d = Math.floor(minutes / 1440)
	const h = Math.floor((minutes % 1440) / 60)
	const m = minutes % 60
	const parts = [d ? `${d} ${d === 1 ? 'day' : 'days'}` : '', h ? `${h} h` : '', m ? `${m} min` : '']
	return parts.filter(Boolean).join(' ')
}
