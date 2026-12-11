/*
    ──────────────────────────────
         Planning reminders
    ──────────────────────────────
    Mirrors packages/calendar/src/plan.ts — change one, change both.

    Turns events into the moments their reminders ring. Every device runs this on
    its own copy of the notes; the server never sends a reminder.

    → plan.ts returns the event itself on each result; here any item type rides
      along ([PlannedReminder.item]), with `event` saying how to get its CalEvent.
*/
package com.uidini.oxidian.calendar

import java.time.Instant
import java.time.ZoneId

/**
 * One planned reminder.
 */
data class PlannedReminder<T>(
    /** When it rings. */
    val at: Instant,
    /** The occurrence it's for, in the planning zone's wall clock. */
    val occurrence: Occurrence,
    /** The reminder that produced it. */
    val reminder: Reminder,
    /** When the occurrence starts (all-day: midnight of its first day). */
    val startsAt: Instant,
    /** The item the occurrence's event came from, as passed to [planReminders]. */
    val item: T
)

/**
 * The reminders that apply to an event: its own, else the vault's default for its kind (timed or
 * all-day), else the built-in ones. Handwriting (`Ink`) never reminds.
 *
 * @param defaults - the Calendars note's default reminders ([CalendarSettings.defaultReminders])
 */
fun remindersOf(event: CalEvent, defaults: DefaultReminders = DefaultReminders(null, null)): List<Reminder> {
    if (event.ink) return emptyList()
    if (event.reminders != null) return event.reminders
    return defaultRemindersFor(defaults, event.allDay)
}

/**
 * When one reminder rings for one occurrence.
 *
 * An all-day occurrence's whole-day `Before` reminder ("1 day before") rings at
 * [ALL_DAY_REMINDER_TIME] on that day; every other `Before` counts back from the start
 * (midnight for all-day). A gap in the clock moves a ring later by the gap.
 *
 * @param occurrence - an occurrence already in `viewerZone`'s wall clock, as [expand] returns it
 */
fun reminderInstant(occurrence: Occurrence, reminder: Reminder, viewerZone: ZoneId): Instant {
    val startsAt = toInstant(occurrence.start, occurrence.startMinutes ?: 0, viewerZone)
    return when (reminder) {
        is Reminder.Before -> {
            if (occurrence.allDay && reminder.minutes % 1440 == 0 && reminder.minutes > 0) {
                toInstant(addDays(occurrence.start, -reminder.minutes / 1440), ALL_DAY_REMINDER_TIME, viewerZone)
            } else {
                startsAt.minusSeconds(reminder.minutes * 60L)
            }
        }
        is Reminder.DayAt -> toInstant(addDays(occurrence.start, -reminder.days), reminder.at, viewerZone)
    }
}

/** The longest time, in whole days rounded up, any of these reminders rings before its occurrence. Mirrors plan.ts leadDays. */
fun leadDays(reminders: List<Reminder>): Int {
    var days = 0
    for (r in reminders) {
        days = maxOf(days, when (r) {
            is Reminder.Before -> (r.minutes + 1439) / 1440
            is Reminder.DayAt -> r.days
        })
    }
    return days
}

/**
 * Every reminder ringing from `now` to `now + horizonDays` days (both inclusive), soonest first.
 *
 * @param items - the things to plan for, already narrowed to the ones that should remind
 * @param event - the event each item holds
 * @param now - the earliest ring kept; pass an earlier instant to also catch rings missed while asleep
 * @param horizonDays - how far past `now` to plan, in 24-hour days
 * @param zone - the device's zone
 * @param defaults - the Calendars note's default reminders, for events whose notes set none
 * @param limit - keep at most this many, the soonest
 */
fun <T> planReminders(
    items: List<T>,
    event: (T) -> CalEvent,
    now: Instant,
    horizonDays: Int,
    zone: ZoneId,
    defaults: DefaultReminders,
    limit: Int = 100
): List<PlannedReminder<T>> {
    val today = fromInstant(now, zone).day
    val end = now.plusMillis(horizonDays * 86_400_000L)
    val out = mutableListOf<PlannedReminder<T>>()

    for (item in items) {
        val calEvent = event(item)
        val reminders = remindersOf(calEvent, defaults)
        if (reminders.isEmpty()) continue
        // A reminder rings its lead time before the occurrence, so look past the horizon by the longest lead
        // (plus a day for all-day/zone shifts): "2 weeks before" needs occurrences two weeks out.
        val last = addDays(today, horizonDays + leadDays(reminders) + 1)
        for (occurrence in expand(calEvent, today, last, zone)) {
            val startsAt = toInstant(occurrence.start, occurrence.startMinutes ?: 0, zone)
            for (reminder in reminders) {
                val at = reminderInstant(occurrence, reminder, zone)
                if (at >= now && at <= end) out.add(PlannedReminder(at, occurrence, reminder, startsAt, item))
            }
        }
    }
    return out.sortedBy { it.at }.take(limit)
}
