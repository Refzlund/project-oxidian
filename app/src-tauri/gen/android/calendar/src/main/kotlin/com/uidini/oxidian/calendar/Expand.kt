/*
    ──────────────────────────────
        Expanding repetitions
    ──────────────────────────────
    Mirrors packages/calendar/src/expand.ts line for line — change one, change both.

    Lists an event's occurrences that touch a range of days, as seen from a
    viewer's time zone. The rule's first occurrence is always `Start` itself.

    → Pauses and changes name the ORIGINAL day, in the event's own zone.
    → A pause on a changed repetition wins: it doesn't happen.
    → Weekly rules count weeks from the Monday of Start's week.
    → Monthly and yearly rules skip a month or year that lacks the day.
*/
package com.uidini.oxidian.calendar

import java.time.LocalDate
import java.time.ZoneId

/**
 * One occurrence of an event, in the viewer's wall clock.
 */
data class Occurrence(
    /** The day this repetition was supposed to happen on, in the event's own zone. Names it in pauses and changes. */
    val original: LocalDate,
    /** First day, in the viewer's zone. */
    val start: LocalDate,
    /** Start time in minutes after midnight; null for all-day. */
    val startMinutes: Int?,
    /** Last day (all-day, inclusive), or the day it ends (timed). */
    val end: LocalDate,
    /** End time in minutes after midnight; null for all-day. */
    val endMinutes: Int?,
    /** True for an all-day occurrence. A change with times turns an all-day repetition into a timed one. */
    val allDay: Boolean,
    /** True when a `Repeat Changes` entry changed this repetition. */
    val changed: Boolean,
    /** True for the event's `Start` (the first, or only, occurrence). */
    val first: Boolean
)

/** The longest a scan may run, so a broken rule can't hang a view. */
private const val MAX_STEPS = 200_000

/**
 * The days a rule produces from `start`, in order.
 *
 * @param rule - the rule; null yields `start` alone
 * @param start - the event's first day; always included when inside the range
 * @param from - skip days before this (a scan's starting point)
 * @param last - stop after this day
 */
fun ruleDays(rule: Rule?, start: LocalDate, from: LocalDate, last: LocalDate): Sequence<LocalDate> = sequence {
    if (start >= from && start <= last) yield(start)
    if (rule == null) return@sequence
    val lo = if (from > start) from else start
    var steps = 0
    fun emits(day: LocalDate) = day > start && day >= lo && day <= last

    when (rule.freq) {
        Frequency.DAY -> {
            if (rule.workdays) {
                var d = lo
                while (d <= last && steps++ < MAX_STEPS) {
                    if (weekday(d) <= 5 && emits(d)) yield(d)
                    d = addDays(d, 1)
                }
                return@sequence
            }
            val skip = Math.max(0, Math.floorDiv(daysBetween(start, lo), rule.interval))
            var d = addDays(start, skip * rule.interval)
            while (d <= last && steps++ < MAX_STEPS) {
                if (emits(d)) yield(d)
                d = addDays(d, rule.interval)
            }
        }
        Frequency.WEEK -> {
            val days = if (!rule.weekdays.isNullOrEmpty()) rule.weekdays else listOf(weekday(start))
            val firstMonday = mondayOf(start)
            val skip = Math.max(0, Math.floorDiv(daysBetween(firstMonday, mondayOf(lo)) / 7, rule.interval))
            var monday = addDays(firstMonday, skip * 7 * rule.interval)
            while (monday <= last && steps++ < MAX_STEPS) {
                for (w in days) {
                    val d = addDays(monday, w - 1)
                    if (emits(d)) yield(d)
                }
                monday = addDays(monday, 7 * rule.interval)
            }
        }
        Frequency.MONTH -> {
            val monthsToLo = (lo.year - start.year) * 12 + (lo.monthValue - start.monthValue) - 1
            var k = Math.max(0, Math.floorDiv(monthsToLo, rule.interval))
            while (steps++ < MAX_STEPS) {
                val index = start.monthValue - 1 + k * rule.interval
                val y = start.year + Math.floorDiv(index, 12)
                val m = Math.floorMod(index, 12) + 1
                if (LocalDate.of(y, m, 1) > last) return@sequence
                val d = monthlyDay(rule, y, m, start.dayOfMonth)
                if (d != 0) {
                    val day = LocalDate.of(y, m, d)
                    if (emits(day)) yield(day)
                }
                k++
            }
        }
        Frequency.YEAR -> {
            val month = rule.yearDate?.month ?: start.monthValue
            val dayOfMonth = rule.yearDate?.day ?: start.dayOfMonth
            var k = Math.max(0, Math.floorDiv(lo.year - start.year - 1, rule.interval))
            while (steps++ < MAX_STEPS) {
                val y = start.year + k * rule.interval
                if (LocalDate.of(y, 1, 1) > last) return@sequence
                if (dayOfMonth <= daysInMonth(y, month)) {
                    val day = LocalDate.of(y, month, dayOfMonth)
                    if (emits(day)) yield(day)
                }
                k++
            }
        }
    }
}

/**
 * The day of month a monthly rule falls on in month `m` of year `y`.
 *
 * @param startDay - the start's day of month, used when the rule names no day
 * @returns the day, or 0 when the rule skips that month
 */
private fun monthlyDay(rule: Rule, y: Int, m: Int, startDay: Int): Int {
    val length = daysInMonth(y, m)
    val nth = rule.nth
    if (nth != null) {
        val firstWeekday = weekday(LocalDate.of(y, m, 1))
        val first = 1 + Math.floorMod(nth.weekday - firstWeekday + 7, 7)
        if (nth.n == -1) {
            var d = first
            while (d + 7 <= length) d += 7
            return d
        }
        val d = first + (nth.n - 1) * 7
        return if (d <= length) d else 0
    }
    if (rule.monthDay == -1) return length
    val d = rule.monthDay ?: startDay
    return if (d <= length) d else 0
}

/** True when `day` (an original day) falls in any of the event's pauses. */
fun isPaused(event: CalEvent, day: LocalDate): Boolean = event.pauses.any { day >= it.from && day <= it.to }

/** True when `day` is a repetition the rule makes, ignoring pauses, changes and any window. */
fun isRepetition(event: CalEvent, day: LocalDate): Boolean {
    val until = event.until
    if (until != null && day > until) return false
    return ruleDays(event.rule, event.start, day, day).any { it == day }
}

/**
 * Builds one occurrence on `day` (the event's zone), with optional new times, converted to the viewer's zone.
 *
 * @param original - the day the repetition was supposed to happen on
 * @param times - new times from a change; turns an all-day repetition into a timed one
 */
private fun occurrenceAt(event: CalEvent, original: LocalDate, day: LocalDate, times: Times?, viewerZone: ZoneId): Occurrence {
    val changed = day != original || times != null
    val first = original == event.start
    if (event.allDay && times == null) {
        return Occurrence(original, day, null, addDays(day, event.length - 1), null, true, changed, first)
    }

    var startMinutes = event.startMinutes ?: 0
    var length = if (event.allDay) 60 else event.length
    if (times != null) {
        startMinutes = times.start
        length = if (times.end > times.start) times.end - times.start else times.end + 1440 - times.start
    }
    val endAt = addMinutes(day, startMinutes, length)

    val zone = event.zone
    if (zone == null || zone == viewerZone) {
        return Occurrence(original, day, startMinutes, endAt.day, endAt.minutes, false, changed, first)
    }
    val s = fromInstant(toInstant(day, startMinutes, zone), viewerZone)
    val e = fromInstant(toInstant(endAt.day, endAt.minutes, zone), viewerZone)
    return Occurrence(original, s.day, s.minutes, e.day, e.minutes, false, changed, first)
}

/** Whole days an occurrence can reach past its own start, plus a margin for zone shifts. */
private fun reachDays(event: CalEvent): Int =
    (if (event.allDay) event.length else Math.ceil(event.length / 1440.0).toInt()) + 2

/** Orders occurrences by start day, then start time; all-day ones first within a day. */
private val byStart = Comparator<Occurrence> { a, b ->
    if (a.start != b.start) a.start.compareTo(b.start) else (a.startMinutes ?: -1) - (b.startMinutes ?: -1)
}

/**
 * The occurrences that touch the days `from` to `to` (inclusive), as seen in `viewerZone`.
 *
 * Moved repetitions are found even when their original day is far outside the window.
 *
 * @param viewerZone - the viewer's zone, used only for events with a `Time Zone`
 * @returns occurrences sorted by start (stable: equal starts keep rule order, changes after)
 */
fun expand(event: CalEvent, from: LocalDate, to: LocalDate, viewerZone: ZoneId): List<Occurrence> {
    val out = mutableListOf<Occurrence>()
    fun touches(o: Occurrence) = o.start <= to && o.end >= from
    val changedDays = event.changes.map { it.original }.toSet()
    val until = event.until
    val lastOriginal = if (until != null && until < addDays(to, 2)) until else addDays(to, 2)

    for (original in ruleDays(event.rule, event.start, addDays(from, -reachDays(event)), lastOriginal)) {
        if (event.rule != null && isPaused(event, original)) continue
        if (event.rule != null && original in changedDays) continue
        val o = occurrenceAt(event, original, original, null, viewerZone)
        if (touches(o)) out.add(o)
    }

    if (event.rule != null) {
        for (change in event.changes) {
            if (isPaused(event, change.original) || !isRepetition(event, change.original)) continue
            val o = occurrenceAt(event, change.original, change.day ?: change.original, change.times, viewerZone)
            if (touches(o)) out.add(o)
        }
    }
    return out.sortedWith(byStart)
}

/**
 * Pauses and changes that match no repetition any more, for an editor to offer removing.
 */
data class UnusedExceptions(
    /** Pause entries, written as [formatPause] writes them. */
    val pauses: List<String>,
    /** The changes themselves. */
    val changes: List<Change>
)

/**
 * The event's pauses and changes that no repetition uses: every one when the event doesn't
 * repeat, a change on a paused or never-made day, a pause covering no repetition.
 */
fun unusedExceptions(event: CalEvent): UnusedExceptions {
    val changes = event.changes.filter { event.rule == null || isPaused(event, it.original) || !isRepetition(event, it.original) }
    val pauses = event.pauses.filter { pause ->
        if (event.rule == null) return@filter true
        val until = event.until
        val last = if (until != null && until < pause.to) until else pause.to
        ruleDays(event.rule, event.start, pause.from, last).none()
    }
    return UnusedExceptions(pauses.map(::formatPause), changes)
}

/**
 * Whether a timed occurrence lasts a whole day or more (24 hours or longer). A day view draws such an entry
 * only with the all-day ones, with its start and end times, rather than as a block filling every hour of
 * every day it covers; a shorter one crossing midnight (22:00 to 20:00) stays a block in the hours
 * (Arthur, 2026-12-17). The day widget's hour grid uses it.
 */
fun lastsADay(occurrence: Occurrence): Boolean {
    val startMinutes = occurrence.startMinutes
    if (occurrence.allDay || startMinutes == null) return false
    val minutes = daysBetween(occurrence.start, occurrence.end) * 1440 + (occurrence.endMinutes ?: 0) - startMinutes
    return minutes >= 1440
}
