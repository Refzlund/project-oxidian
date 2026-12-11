/*
    ──────────────────────────────
         Pauses and changes
    ──────────────────────────────
    Mirrors packages/calendar/src/exceptions.ts — change one, change both.

    `Repeat Pauses` entries: `2027-02-10` or `2026-12-21 to 2027-01-03`.
    `Repeat Changes` entries, naming the day a repetition was SUPPOSED to happen:
      `2026-12-16 08:00-13:00`                 new times that day
      `2026-12-16 22:00-02:00`                 an end before the start means the next day
      `2026-12-16 moved to 2026-12-17`         another day, same times
      `2026-12-16 moved to 2026-12-17 08:00-15:00`
*/
package com.uidini.oxidian.calendar

import java.time.LocalDate

/**
 * A pause: every repetition supposed to happen from `from` to `to` (inclusive) is skipped.
 * Days are the ORIGINAL days, in the event's own zone.
 */
data class Pause(
    /** First paused day. */
    val from: LocalDate,
    /** Last paused day, never before [from]. */
    val to: LocalDate
)

/**
 * New start and end clock times for one repetition.
 */
data class Times(
    /** Minutes after midnight. */
    val start: Int,
    /** Minutes after midnight; at or before [start] means the next day. Never equal to [start]. */
    val end: Int
)

/**
 * A change to one repetition, named by the day it was supposed to happen on.
 */
data class Change(
    /** The day the repetition would have happened, in the event's own zone. */
    val original: LocalDate,
    /** The day it happens instead; null keeps the original day. */
    val day: LocalDate?,
    /** New times; null keeps the event's own times. */
    val times: Times?
)

private val PAUSE_RANGE = Regex("($NON_WS+) to ($NON_WS+)", RegexOption.IGNORE_CASE)
private val TIMES = Regex("(\\d{1,2}:\\d{2})$WS*[-–]$WS*(\\d{1,2}:\\d{2})")
private val MOVED = Regex("($NON_WS+) moved to ($NON_WS+)(?: ($ANY+))?", RegexOption.IGNORE_CASE)
private val TIMED = Regex("($NON_WS+) ($ANY+)")

/** A day written alone; null when unreadable or when it carries a time. */
private fun asDay(text: String): LocalDate? {
    val parsed = parseWhen(text)
    return if (parsed != null && parsed.minutes == null) parsed.day else null
}

/**
 * Reads one `Repeat Pauses` entry.
 *
 * @returns the pause, or null when unreadable or when the range runs backwards
 */
fun parsePause(text: String): Pause? {
    val t = jsTrim(text)
    val range = PAUSE_RANGE.matchEntire(t)
    if (range != null) {
        val from = asDay(range.groupValues[1])
        val to = asDay(range.groupValues[2])
        return if (from != null && to != null && from <= to) Pause(from, to) else null
    }
    val day = asDay(t) ?: return null
    return Pause(day, day)
}

/** Writes a pause entry: one day alone, or `from to to`. */
fun formatPause(p: Pause): String = if (p.from == p.to) p.from.toString() else "${p.from} to ${p.to}"

/** Reads `HH:MM-HH:MM` (an en dash also works); null when unreadable or when start equals end. */
private fun parseTimes(text: String): Times? {
    val match = TIMES.matchEntire(jsTrim(text)) ?: return null
    val start = parseClock(match.groupValues[1])
    val end = parseClock(match.groupValues[2])
    return if (start == null || end == null || start == end) null else Times(start, end)
}

/**
 * Reads one `Repeat Changes` entry.
 *
 * @returns the change, or null when unreadable
 */
fun parseChange(text: String): Change? {
    val t = collapseSpaces(text)

    val moved = MOVED.matchEntire(t)
    if (moved != null) {
        val original = asDay(moved.groupValues[1])
        val day = asDay(moved.groupValues[2])
        val timesText = moved.groups[3]?.value
        val times = if (timesText != null) parseTimes(timesText) else null
        if (original == null || day == null || (timesText != null && times == null)) return null
        return Change(original, day, times)
    }

    val timed = TIMED.matchEntire(t) ?: return null
    val original = asDay(timed.groupValues[1])
    val times = parseTimes(timed.groupValues[2])
    return if (original != null && times != null) Change(original, null, times) else null
}

/** Writes a change entry in the form [parseChange] reads. */
fun formatChange(c: Change): String {
    val times = if (c.times != null) " ${clock(c.times.start)}-${clock(c.times.end)}" else ""
    return if (c.day != null) "${c.original} moved to ${c.day}$times" else "${c.original}$times"
}
