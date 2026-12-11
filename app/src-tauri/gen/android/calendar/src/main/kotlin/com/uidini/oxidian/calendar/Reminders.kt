/*
    ──────────────────────────────
              Reminders
    ──────────────────────────────
    Mirrors packages/calendar/src/reminders.ts — change one, change both.

    `Reminders` entries: `10 minutes before`, `1 hour before`, `2 days before`,
    `At the start`, `1 day before at 09:00`, `On the day at 08:00`, or `None`.

    → For ALL-DAY events, "N days/weeks before" without "at" means at 09:00 that
      day, and minute/hour offsets count back from midnight at the start of the day.
    → TS returns the string 'none' for `None`; here that is [ReminderEntry.None], kept
      out of [Reminder] so a reminders list can never hold it.
*/
package com.uidini.oxidian.calendar

import java.util.Locale

/**
 * What one `Reminders` entry says: a [Reminder], or the word `None` ([ReminderEntry.None]).
 */
sealed interface ReminderEntry {
    /** The entry `None`: the event (or the vault default) has no reminders at all. */
    data object None : ReminderEntry
}

/**
 * One reminder.
 */
sealed class Reminder : ReminderEntry {
    /**
     * A fixed time before the start. For all-day events a whole number of days counts
     * from the day, ringing at 09:00; other amounts count back from midnight.
     */
    data class Before(
        /** Minutes before the start; 0 rings at the start. */
        val minutes: Int
    ) : Reminder()

    /**
     * On a day before the start, at a clock time. Meant for all-day events.
     */
    data class DayAt(
        /** Days before the event's first day; 0 is the day itself. */
        val days: Int,
        /** Minutes after midnight on that day. */
        val at: Int
    ) : Reminder()
}

private val UNIT_MINUTES = mapOf("minute" to 1, "hour" to 60, "day" to 1440, "week" to 10080)

/** The clock time (minutes after midnight) an all-day "N days before" reminder rings at. */
const val ALL_DAY_REMINDER_TIME: Int = 9 * 60

private val ON_DAY = Regex("on the day at (\\d{1,2}:\\d{2})")
private val DAYS_AT = Regex("(\\d+) (day|days|week|weeks) before at (\\d{1,2}:\\d{2})")
private val BEFORE = Regex("(\\d+) (minute|minutes|hour|hours|day|days|week|weeks) before")

/**
 * Reads one `Reminders` entry, any capitals and spacing.
 *
 * @returns the reminder, [ReminderEntry.None] for `None`, or null when unreadable
 */
fun parseReminder(text: String): ReminderEntry? {
    val t = collapseSpaces(text).lowercase(Locale.ROOT)
    if (t == "none") return ReminderEntry.None
    if (t == "at the start") return Reminder.Before(0)

    val onDay = ON_DAY.matchEntire(t)
    if (onDay != null) {
        val at = parseClock(onDay.groupValues[1]) ?: return null
        return Reminder.DayAt(0, at)
    }

    val daysAt = DAYS_AT.matchEntire(t)
    if (daysAt != null) {
        val n = digitsValue(daysAt.groupValues[1])
        val unit = daysAt.groupValues[2]
        val at = parseClock(daysAt.groupValues[3])
        if (at == null || !pluralOk(n, unit)) return null
        return Reminder.DayAt(n.toInt() * (if (unit.startsWith("week")) 7 else 1), at)
    }

    val before = BEFORE.matchEntire(t) ?: return null
    val n = digitsValue(before.groupValues[1])
    val unit = before.groupValues[2]
    if (!pluralOk(n, unit)) return null
    return Reminder.Before(n.toInt() * UNIT_MINUTES.getValue(unit.removeSuffix("s")))
}

/** True when `n` is 1–9999 and the unit word is singular exactly when `n` is 1. */
private fun pluralOk(n: Long, unit: String): Boolean = n in 1..9999 && (n == 1L) == !unit.endsWith("s")

private fun plural(n: Int, unit: String): String = "$n $unit${if (n == 1) "" else "s"}"

/**
 * Writes a reminder (or `None`) in its canonical form, which [parseReminder] reads back.
 */
fun formatReminder(r: ReminderEntry): String = when (r) {
    ReminderEntry.None -> "None"
    is Reminder.DayAt -> when {
        r.days == 0 -> "On the day at ${clock(r.at)}"
        r.days % 7 == 0 -> "${plural(r.days / 7, "week")} before at ${clock(r.at)}"
        else -> "${plural(r.days, "day")} before at ${clock(r.at)}"
    }
    is Reminder.Before -> {
        val m = r.minutes
        when {
            m == 0 -> "At the start"
            m % 10080 == 0 -> "${plural(m / 10080, "week")} before"
            m % 1440 == 0 -> "${plural(m / 1440, "day")} before"
            m % 60 == 0 -> "${plural(m / 60, "hour")} before"
            else -> "${plural(m, "minute")} before"
        }
    }
}

/** The built-in defaults when neither the note nor the Calendars note sets reminders. */
object BuiltInDefaults {
    /** Timed events: 10 minutes before. */
    val timed: List<Reminder> = listOf(Reminder.Before(10))

    /** All-day events: 09:00 on the day. */
    val allDay: List<Reminder> = listOf(Reminder.DayAt(0, ALL_DAY_REMINDER_TIME))
}

/** The choices the editors offer, in order (reminders.ts: `REMINDER_CHOICES`). */
object ReminderChoices {
    /** For timed events. */
    val timed: List<String> = listOf(
        "At the start", "5 minutes before", "10 minutes before", "15 minutes before", "30 minutes before",
        "1 hour before", "2 hours before", "1 day before", "2 days before", "1 week before"
    )

    /** For all-day events. */
    val allDay: List<String> = listOf(
        "On the day at 09:00", "On the day at 08:00", "1 day before at 09:00", "2 days before at 09:00", "1 week before at 09:00"
    )
}
