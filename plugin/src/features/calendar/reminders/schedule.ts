/*
	──────────────────────────────
	   Which reminders ring now
	──────────────────────────────
	The reminder service's decisions, with the clock passed in, so they are
	tested with a fake one:
	  → a reminder rings once: its key is remembered (in local storage) once shown;
	  → one missed by up to an hour (Obsidian closed, the computer asleep) still
	    shows, marked "missed"; an older one is dropped without showing;
	  → a snoozed reminder rings again when the snooze ends, on this device only.

	→ KEY: the key holds the moment it rings, so moving an event makes a new key and
	  its reminder rings again at the new time, while a reload never repeats one.
*/

import type { Day, Occurrence } from '@oxidian/calendar'
import { formatClock, formatDay } from '../editor/clock'
import type { RuleView } from '../views/rule-reminders'

/** One reminder to show, with everything the notification needs. */
export interface DueReminder {
	/** `path|original day|ring time`: unique per reminder ringing. */
	key: string
	/** When it rings, ms since epoch. */
	at: number
	/** The event's note. */
	path: string
	title: string
	/** When and where, as one line ("Today 10:00–11:00 · Café Ny"). */
	body: string
	/**
	 * The calendar views whose reminder rules give it (@oxidian/calendar views/reminder-rules.ts); absent for one of the
	 * note's own. The phone app rings only the rules of the calendar it shows, so it has to have named one of these.
	 */
	ruleViews?: RuleView[]
}

/** What this device remembers between reloads. */
export interface ReminderMemory {
	/** Keys of reminders already shown or dropped → when they rang (kept a few days, then forgotten). */
	fired: Record<string, number>
	/** Snoozed reminders by key, `at` moved to when the snooze ends. */
	snoozed: Record<string, DueReminder>
}

/** Rings later than this after their moment (a sleeping computer, a closed Obsidian) are marked "missed". */
export const LATE_MS = 2 * 60_000
/** Missed reminders older than this are dropped without showing. */
export const MISSED_WINDOW_MS = 60 * 60_000
/** How long a fired key is remembered: longer than any planning window looks back. */
const REMEMBER_MS = 3 * 86_400_000

/** One reminder to show now. */
export interface Ring {
	reminder: DueReminder
	/** It should have rung more than `LATE_MS` ago. */
	missed: boolean
	/** It rings again after a snooze on this device (always shown here, whatever the phone does). */
	snoozed: boolean
}

/** An empty memory. */
export const emptyMemory = (): ReminderMemory => ({ fired: {}, snoozed: {} })

/** The key of one reminder ringing for one occurrence. */
export const reminderKey = (path: string, original: Day, at: number): string => `${path}|${original}|${at}`

/**
 * @description Takes the reminders that ring now out of the plan, remembering them so they never ring twice.
 * @param planned - the plan (any order); reminders still to come are left alone
 * @param memory - what was shown and snoozed before; not changed (a new memory is returned)
 * @param now - ms since epoch
 * @returns what to show, soonest first, and the memory afterwards
 */
export function takeDue(planned: readonly DueReminder[], memory: ReminderMemory, now: number): { ring: Ring[]; memory: ReminderMemory } {
	const fired = { ...memory.fired }
	const snoozed = { ...memory.snoozed }
	const ring: Ring[] = []
	for (const reminder of planned) {
		if (reminder.at > now || reminder.key in fired) continue
		fired[reminder.key] = reminder.at
		const late = now - reminder.at
		if (late > MISSED_WINDOW_MS) continue
		ring.push({ reminder, missed: late > LATE_MS, snoozed: false })
	}
	for (const [key, reminder] of Object.entries(snoozed)) {
		if (reminder.at > now) continue
		delete snoozed[key]
		const late = now - reminder.at
		if (late > MISSED_WINDOW_MS) continue
		ring.push({ reminder, missed: late > LATE_MS, snoozed: true })
	}
	for (const [key, at] of Object.entries(fired)) if (now - at > REMEMBER_MS) delete fired[key]
	ring.sort((a, b) => a.reminder.at - b.reminder.at)
	return { ring, memory: { fired, snoozed } }
}

/**
 * @description When the next reminder rings, for the timer.
 * @returns ms since epoch, or null when nothing is planned
 */
export function nextRing(planned: readonly DueReminder[], memory: ReminderMemory, now: number): number | null {
	let next: number | null = null
	const consider = (at: number) => {
		if (at > now && (next === null || at < next)) next = at
	}
	for (const reminder of planned) if (!(reminder.key in memory.fired)) consider(reminder.at)
	for (const reminder of Object.values(memory.snoozed)) consider(reminder.at)
	return next
}

/**
 * @description Snoozes a shown reminder: it rings again `minutes` from now.
 * @returns the memory afterwards
 */
export function snooze(memory: ReminderMemory, reminder: DueReminder, now: number, minutes: number): ReminderMemory {
	return { fired: memory.fired, snoozed: { ...memory.snoozed, [reminder.key]: { ...reminder, at: now + Math.max(1, minutes) * 60_000 } } }
}

/**
 * @description Reads a memory saved in local storage, dropping anything malformed.
 * @param saved - whatever was stored (a hand-edited or older shape is possible)
 */
export function readMemory(saved: unknown): ReminderMemory {
	const memory = emptyMemory()
	if (!saved || typeof saved !== 'object') return memory
	const { fired, snoozed } = saved as Partial<ReminderMemory>
	if (fired && typeof fired === 'object') {
		for (const [key, at] of Object.entries(fired)) if (typeof at === 'number') memory.fired[key] = at
	}
	if (snoozed && typeof snoozed === 'object') {
		for (const [key, r] of Object.entries(snoozed)) {
			if (r && typeof r === 'object' && typeof r.at === 'number' && typeof r.path === 'string' && typeof r.title === 'string') {
				memory.snoozed[key] = { key, at: r.at, path: r.path, title: r.title, body: typeof r.body === 'string' ? r.body : '' }
			}
		}
	}
	return memory
}

/**
 * @description The notification's second line: when, then where.
 * @param occurrence - the occurrence it's for, in this device's wall clock
 * @param location - the event's location text, or null
 * @param today - this device's today
 * @param twelveHour - whether times show AM/PM
 */
export function reminderBody(occurrence: Occurrence, location: string | null, today: Day, twelveHour: boolean): string {
	const day = formatDay(occurrence.start, today)
	let when: string
	if (occurrence.allDay || occurrence.startMinutes === null) when = `${day}, all day`
	else {
		const start = formatClock(occurrence.startMinutes, twelveHour)
		const end = occurrence.endMinutes === null ? '' : `–${formatClock(occurrence.endMinutes, twelveHour)}`
		when = `${day} ${start}${end}`
	}
	return location ? `${when} · ${location}` : when
}

/** What the server says about one of the person's phones (`GET …/reminder-status`). */
export interface PhoneReminderStatus {
	deviceId: string
	name: string
	/** The phone app's reminders are turned on. */
	on: boolean
	/** The phone has planned its reminders up to this moment (ms since epoch), or null. */
	plannedUntil: number | null
	/** What the phone's last report knew is from then or later (ms since epoch, by the server's clock). */
	at: number
	/**
	 * The calendar views whose reminder rules it rings, too. Absent when that isn't known (an older phone app or
	 * server): it may ring none.
	 */
	ruleViews?: RuleView[]
}

/** How old a phone's report may be and still count ("within the last 24 hours"). */
export const PHONE_REPORT_MAX_AGE_MS = 24 * 60 * 60_000

/**
 * @description "Only when my phone isn't reminding me": whether this device rings a due reminder. A snoozed
 * one always rings here; any other stays quiet only when a phone will ring it (`phoneWillRing`).
 * @param phones - the server's answer; null when it couldn't be asked
 */
export function ringsHere(ring: Ring, phones: readonly PhoneReminderStatus[] | null, now: number): boolean {
	return ring.snoozed || !phoneWillRing(phones, ring.reminder, now)
}

/**
 * @description The reminders with each key once, in order. One that the note gives is kept as the note's own, which the
 * phone rings whatever calendar it shows; one that the rules of several views give keeps all of those views, as the phone
 * may ring any one's.
 */
export function onceEach(reminders: readonly DueReminder[]): DueReminder[] {
	const byKey = new Map<string, DueReminder>()
	for (const reminder of reminders) {
		const first = byKey.get(reminder.key)
		if (!first) byKey.set(reminder.key, reminder)
		else if (first.ruleViews && reminder.ruleViews) byKey.set(reminder.key, { ...first, ruleViews: [...first.ruleViews, ...reminder.ruleViews] })
		else if (first.ruleViews) byKey.set(reminder.key, reminder)
	}
	return [...byKey.values()]
}

/**
 * @description "Only when my phone isn't reminding me": whether a phone will ring this reminder, so this
 * device stays quiet. True only when some phone has reminders on, reported within the last 24 hours, and has
 * planned past the reminder's moment, and, for a rule's reminder, named a view whose rules give it; anything unknown
 * means the phone may not ring, so this device rings.
 * @param phones - the server's answer; null when it couldn't be asked (no sync, offline)
 * @param reminder - when it rings, and by which views' rules
 * @param now - ms since epoch
 */
export function phoneWillRing(phones: readonly PhoneReminderStatus[] | null, reminder: Pick<DueReminder, 'at' | 'ruleViews'>, now: number): boolean {
	if (!phones) return false
	return phones.some(
		(p) => p.on && now - p.at <= PHONE_REPORT_MAX_AGE_MS && p.plannedUntil !== null && p.plannedUntil > reminder.at && (!reminder.ruleViews || ringsRulesOf(p, reminder.ruleViews))
	)
}

/** Whether a phone said that it rings the rules of any of these views. */
function ringsRulesOf(phone: PhoneReminderStatus, views: readonly RuleView[]): boolean {
	return !!phone.ruleViews?.some((rung) => views.some((view) => view.base === rung.base && view.view === rung.view))
}
