/*
	──────────────────────────────
	   Where a drag puts an event
	──────────────────────────────
	Turns a drag in the week or month view into what saving it sends, mirroring the desktop's
	plugin/src/features/calendar/views/moves.ts (`shiftedByDays`, `draggedRange`, `inEventClock`).
	The views draw occurrences in the PHONE's wall clock, but the editor's form (and the engine) work
	in the EVENT's own, so an event with its own `Time Zone` is converted last (`inEventClock`).

	→ GOTCHA: forget `inEventClock` and a New York call dragged one hour later in Copenhagen lands six
	  hours off (five while only one of the two has switched to summer time).
*/

import { addDays, fromInstant, toInstant, type CalEvent, type EditScope, type NewTimes, type Occurrence } from '@oxidian/calendar'
import { formFromEntry, planUpdate, type EventForm, type SavePlan } from './edit'
import type { Placed } from './entries'
import { undoOf } from './undo'
import type { Command } from '../native/contract'

/**
 * @description An occurrence moved by whole days, keeping its times (a drag in the month view).
 * @param o - the occurrence, in the phone's clock
 * @param days - how many days later (negative: earlier)
 */
export function shiftedByDays(o: Pick<Occurrence, 'start' | 'startMinutes' | 'end' | 'endMinutes'>, days: number): NewTimes {
	return { start: addDays(o.start, days), startMinutes: o.startMinutes, end: addDays(o.end, days), endMinutes: o.endMinutes }
}

/**
 * @description The new event a long press and drag over empty hours describes, on the 15-minute grid.
 * Less than ten minutes of movement is a press held still, which makes an hour.
 * @param from - the minute where the press began
 * @param to - the minute where the finger is now (same day)
 * @returns start and end minutes on the day, the end at most 1440
 * @example draggedRange(600, 601) // { start: 600, end: 660 }
 */
export function draggedRange(from: number, to: number): { start: number; end: number } {
	const lo = Math.min(from, to)
	const hi = Math.max(from, to)
	let start = Math.floor(lo / 15) * 15
	let end = Math.ceil(hi / 15) * 15
	if (hi - lo < 10) end = start + 60
	if (end > 1440) {
		start = Math.max(0, start - (end - 1440))
		end = 1440
	}
	return { start: Math.max(0, start), end }
}

/**
 * @description Times from the phone's clock into the event's own. All-day and floating events need nothing.
 * @param event - the event, for its `Time Zone`
 * @param viewerZone - the phone's zone
 * @param times - where it was dropped, in the phone's clock
 */
export function inEventClock(event: Pick<CalEvent, 'zone'>, viewerZone: string, times: NewTimes): NewTimes {
	if (times.startMinutes === null || !event.zone || event.zone === viewerZone) return times
	const s = fromInstant(toInstant(times.start, times.startMinutes, viewerZone), event.zone)
	const e = fromInstant(toInstant(times.end, times.endMinutes ?? 0, viewerZone), event.zone)
	return { start: s.day, startMinutes: s.minutes, end: e.day, endMinutes: e.minutes }
}

/**
 * @description What a dragged occurrence's drop sends: the editor's save with only the times changed, so the
 * same rules apply (splitting off what a change entry can't hold), and the Undo that puts it back (null when
 * the move also makes a note).
 * @param placed - the occurrence dragged
 * @param to - where it was dropped, in the phone's clock
 * @param scope - for a repeating event (ignored for others)
 * @param viewerZone - the phone's zone
 */
export function planMove(placed: Placed, to: NewTimes, scope: EditScope, viewerZone: string): SavePlan & { undo: Command | null } {
	const { entry, occ } = placed
	const before = formFromEntry(entry, occ, viewerZone)
	const own = inEventClock(entry.event, viewerZone, to)
	const form: EventForm = { ...before, startDay: own.start, startMinutes: own.startMinutes ?? before.startMinutes, endDay: own.end, endMinutes: own.endMinutes ?? before.endMinutes }
	const plan = planUpdate(entry, occ, before, form, entry.event.rule ? scope : 'all')
	return { ...plan, undo: undoOf(plan.commands, entry.item.properties) }
}
