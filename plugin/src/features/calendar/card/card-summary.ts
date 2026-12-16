/*
	──────────────────────────────
	   What the Event card says
	──────────────────────────────
	The Event card sits at the top of an event note's Properties and sums the event up in a few lines:
	when, how it repeats, what is paused or changed, its reminders and its calendar. The properties
	themselves stay Obsidian's own plain types (text, list, Date & time), editable by hand; the card is
	the readable view of them and the way into the calendar's editor. Pure, so it is tested on its own.
*/

import { colorOf, colorValue, deadlineState, fromInstant, prop, remindersOf, type CalendarSettings, type CalEvent, type Pause } from '@oxidian/calendar'
import { firstOccurrence } from '../editor/occurrence'
import { longDate, remindersText, repeatText, shortDate, whenText } from '../views/format'

/** The card's lines, as words; null where the event has nothing to say. */
export interface CardSummary {
	/** The event's colour (its own, else its calendar's, else the default), as CSS. */
	color: string
	/** When it happens; for a repeating event, its first time. */
	when: string
	/** "Every week on Tue, Wed and Thu", with "until …" when it stops. */
	repeat: string | null
	/** The paused stretches in date order, e.g. "Paused Thu 1 Jul – Sun 1 Aug 2027"; null when none. */
	paused: string | null
	/** How many single repetitions were moved or changed, e.g. "2 repetitions changed". */
	changed: string | null
	/** The reminders in words; "(default)" marks the vault's own when the note sets none. */
	reminders: string | null
	/** The value the calendar colours events by (Settings `Colour by`), e.g. "Main"; null when none. */
	calendar: string | null
	/** The properties that couldn't be read, by their name in the note. */
	problems: string[]
}

/**
 * @description Sums an event up for its card.
 * @param event - the event as read from the note
 * @param properties - the note's properties as written, to read the `Colour by` value from
 * @param settings - the Calendars note (default colour, default reminders, `Colour by`)
 * @param zone - the viewer's zone, to say when a zoned event happens here
 * @param hour12 - whether times are written 12-hour
 * @param problemNames - the note's own names for the fields that couldn't be read
 */
export function cardSummary(event: CalEvent, properties: Record<string, unknown>, settings: CalendarSettings, zone: string, hour12: boolean, problemNames: string[]): CardSummary {
	// The value as the views colour by it (a link's alias and a tag's # dropped), so the card's colour matches theirs.
	const calendar = settings.colorBy ? colorValue(prop(properties, settings.colorBy)) : null

	const first = firstOccurrence(event, zone)
	const when = event.rule ? `From ${whenText(first, hour12)}` : whenText(first, hour12)

	const rule = repeatText(event.rule)
	const repeat = rule && event.until ? `${rule}, until ${longDate(event.until)}` : rule

	return {
		color: colorOf(event.color, calendar, settings.defaultColor),
		when,
		repeat,
		paused: event.rule && event.pauses.length ? `Paused ${[...event.pauses].sort((a, b) => a.from.localeCompare(b.from)).map(pauseText).join(', ')}` : null,
		changed: event.rule && event.changes.length ? `${event.changes.length} ${event.changes.length === 1 ? 'repetition' : 'repetitions'} changed` : null,
		reminders: event.ink ? null : remindersLine(event, settings),
		calendar,
		problems: problemNames
	}
}

/** The reminders in words, the vault's defaults marked as such (the note sets none of its own). */
function remindersLine(event: CalEvent, settings: CalendarSettings): string {
	const text = remindersText(remindersOf(event, settings.defaultReminders))
	return event.reminders === 'default' ? `${text} (default)` : text
}

/** A pause as a person reads it: "Sat 3 Jul 2027", or "Thu 1 Jul – Sun 1 Aug 2027". */
function pauseText(pause: Pause): string {
	// `-1` is no year at all, so `shortDate` always adds the year.
	if (pause.from === pause.to) return shortDate(pause.from, -1)
	const sameYear = pause.from.slice(0, 4) === pause.to.slice(0, 4)
	return `${sameYear ? shortDate(pause.from) : shortDate(pause.from, -1)} – ${shortDate(pause.to, -1)}`
}

/** The banner an overdue deadline's card opens with (see `overdueBanner`). */
export interface OverdueBanner {
	/** "2d late". */
	late: string
	/** "Was due Mon 14 Dec". */
	due: string
	/** "The lead-up started Mon 7 Dec". */
	leadUp: string
}

/**
 * @description The overdue banner for a deadline note: shown while it's past its day, has no `End` and isn't done.
 * @param event - the event as read from the note
 * @param now - the moment (ms)
 * @param zone - the viewer's zone
 * @returns the banner's lines, or null when the note isn't an overdue deadline
 */
export function overdueBanner(event: CalEvent, now: number, zone: string): OverdueBanner | null {
	const state = deadlineState(event, now, zone)
	if (state?.stage !== 'overdue') return null
	const thisYear = Number(fromInstant(now, zone).day.slice(0, 4))
	return {
		late: state.countdown,
		due: `Was due ${shortDate(state.occurrence.start, thisYear)}`,
		leadUp: `The lead-up started ${shortDate(fromInstant(state.presentFrom, zone).day, thisYear)}`
	}
}
