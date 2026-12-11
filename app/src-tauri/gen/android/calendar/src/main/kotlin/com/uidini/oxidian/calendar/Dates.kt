/*
    ──────────────────────────────
           Calendar dates
    ──────────────────────────────
    Mirrors packages/calendar/src/dates.ts — change one, change both, and add an
    example to packages/calendar/examples/examples.json.

    Days are `LocalDate` and wall-clock times minutes after midnight, so a
    "floating" event (no time zone) means the same clock time on every device.

    → Wall clock ↔ instant uses java.time's own rules, which dates.ts imitates:
      a wall time that doesn't exist (spring forward) moves later by the gap; one
      that happens twice (fall back) takes the earlier instant.
    → dates.ts's `offsetAt` has no counterpart: java.time does that job.
*/
package com.uidini.oxidian.calendar

import java.time.DateTimeException
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.temporal.ChronoUnit
import java.util.Locale

/** Weekday names, Monday first (ISO numbering: Monday is 1). */
val WEEKDAYS: List<String> = listOf("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")

/** Month names, January first. */
val MONTHS: List<String> = listOf(
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
)

/**
 * A value written as a day, or a day and a time.
 */
data class When(
    /** The day as written. */
    val day: LocalDate,
    /** Minutes after midnight; null when only a day was written. */
    val minutes: Int?
)

/**
 * A moment on a wall clock.
 */
data class WallTime(
    /** The day. */
    val day: LocalDate,
    /** Minutes after midnight, 0–1439. */
    val minutes: Int
)

private val DAY = Regex("(\\d{4})-(\\d{2})-(\\d{2})")
private val DAY_TIME = Regex("(\\d{4})-(\\d{2})-(\\d{2})[T ](\\d{2}):(\\d{2})(?::\\d{2}(?:\\.\\d+)?)?")
private val CLOCK = Regex("(\\d{1,2}):(\\d{2})")

private fun pad(n: Int, width: Int = 2): String = n.toString().padStart(width, '0')

/**
 * Reads a value written as a day (`2026-12-24`) or a day and time (`2026-12-24T08:00`,
 * a space instead of `T`, seconds ignored).
 *
 * @param value - a property value; anything but a String is unreadable (the server sends days as text)
 * @returns the day and, for timed values, minutes after midnight; null when unreadable or not a real date
 */
fun parseWhen(value: Any?): When? {
    if (value !is String) return null
    val text = jsTrim(value)

    val dayMatch = DAY.matchEntire(text)
    if (dayMatch != null) {
        val (y, m, d) = dayMatch.destructured
        return if (validDay(y.toInt(), m.toInt(), d.toInt())) When(LocalDate.of(y.toInt(), m.toInt(), d.toInt()), null) else null
    }

    val timeMatch = DAY_TIME.matchEntire(text) ?: return null
    val (y, m, d, hh, mm) = timeMatch.destructured
    if (!validDay(y.toInt(), m.toInt(), d.toInt()) || hh.toInt() > 23 || mm.toInt() > 59) return null
    return When(LocalDate.of(y.toInt(), m.toInt(), d.toInt()), hh.toInt() * 60 + mm.toInt())
}

private fun validDay(y: Int, m: Int, d: Int): Boolean = m in 1..12 && d >= 1 && d <= daysInMonth(y, m)

/** True for a leap year in the Gregorian calendar. */
fun isLeap(y: Int): Boolean = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0

/**
 * Days in a month.
 *
 * @param m - the month, 1–12
 */
fun daysInMonth(y: Int, m: Int): Int = intArrayOf(31, if (isLeap(y)) 29 else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)[m - 1]

/** The day `n` days after `day` (n may be negative). */
fun addDays(day: LocalDate, n: Int): LocalDate = day.plusDays(n.toLong())

/** Whole days from `a` to `b` (negative when `b` is earlier). */
fun daysBetween(a: LocalDate, b: LocalDate): Int = ChronoUnit.DAYS.between(a, b).toInt()

/** ISO weekday: Monday 1 … Sunday 7. */
fun weekday(day: LocalDate): Int = day.dayOfWeek.value

/** The Monday of `day`'s week. */
fun mondayOf(day: LocalDate): LocalDate = addDays(day, 1 - weekday(day))

/**
 * The ISO week of a day, as in "Week 51 of 2026".
 *
 * @returns `first` the week number (1–53), `second` the year that week belongs to, which
 *   differs from `day`'s own year around New Year
 */
fun isoWeek(day: LocalDate): Pair<Int, Int> {
    val thursday = addDays(day, 4 - weekday(day))
    val year = thursday.year
    val week = Math.floorDiv(daysBetween(LocalDate.of(year, 1, 1), thursday), 7) + 1
    return Pair(week, year)
}

/** Writes a wall-clock moment as `YYYY-MM-DDTHH:MM`. */
fun dayTime(day: LocalDate, minutes: Int): String = "${day}T${clock(minutes)}"

/**
 * Moves a wall-clock moment, carrying into other days.
 *
 * @param minutes - minutes after midnight on `day`
 * @param delta - minutes to move by, either direction
 */
fun addMinutes(day: LocalDate, minutes: Int, delta: Int): WallTime {
    val total = minutes + delta
    val days = Math.floorDiv(total, 1440)
    return WallTime(addDays(day, days), total - days * 1440)
}

/** Writes minutes after midnight as `HH:MM`. */
fun clock(minutes: Int): String = "${pad(Math.floorDiv(minutes, 60))}:${pad(minutes % 60)}"

/**
 * Reads `HH:MM` (or `H:MM`).
 *
 * @returns minutes after midnight; null when unreadable or past 23:59
 */
fun parseClock(text: String): Int? {
    val match = CLOCK.matchEntire(jsTrim(text)) ?: return null
    val hours = match.groupValues[1].toInt()
    val minutes = match.groupValues[2].toInt()
    if (hours > 23 || minutes > 59) return null
    return hours * 60 + minutes
}

/*
    ──────────────────────────────
             Time zones
    ──────────────────────────────
*/

/**
 * The zone a `Time Zone` value names (dates.ts: `isZone`).
 *
 * Like JavaScript's `Intl`, the name may come in any capitals ("america/new_york").
 *
 * @returns the zone, or null when java.time doesn't know it
 */
fun zoneOf(name: String): ZoneId? {
    // RECOVER: an unknown or malformed id is "not a zone", which the caller reports as a problem.
    try {
        return ZoneId.of(name)
    } catch (e: DateTimeException) {
        val lower = name.lowercase(Locale.ROOT)
        val match = ZoneId.getAvailableZoneIds().firstOrNull { it.lowercase(Locale.ROOT) == lower } ?: return null
        return ZoneId.of(match)
    }
}

/** True when `name` is a zone java.time knows. */
fun isZone(name: String): Boolean = zoneOf(name) != null

/**
 * The instant a wall-clock moment happens in a zone.
 *
 * @param minutes - minutes after midnight on `day`; values past a day carry into the next
 * @returns the instant; a moment in a spring-forward gap moves later by the gap, an ambiguous
 *   one in a fall-back overlap takes the earlier instant
 */
fun toInstant(day: LocalDate, minutes: Int, zone: ZoneId): Instant {
    val local: LocalDateTime = day.atStartOfDay().plusMinutes(minutes.toLong())
    return ZonedDateTime.of(local, zone).toInstant()
}

/**
 * The wall clock in a zone at an instant.
 *
 * @returns the day and minutes after midnight (seconds dropped)
 */
fun fromInstant(instant: Instant, zone: ZoneId): WallTime {
    val local = LocalDateTime.ofInstant(instant, zone)
    return WallTime(local.toLocalDate(), local.hour * 60 + local.minute)
}
