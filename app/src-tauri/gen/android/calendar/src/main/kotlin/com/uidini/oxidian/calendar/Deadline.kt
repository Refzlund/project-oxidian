/*
    ──────────────────────────────
              Deadlines
    ──────────────────────────────
    Mirrors packages/calendar/src/deadline.ts — change one, change both. Both pass the
    `deadlines` and `deadlineTexts` sections of the shared example table.

    An entry with a `Deadline` property is a deadline. `Deadline` is the lead-up: how long before
    the entry's start it becomes present (a number is days; text like `2 weeks` or `3 hours` is read
    too). The entry's start is what it's due by; `Start` and `End` keep meaning what they always meant.

    → KEY: the stage comes from whole calendar days left, in the viewer's zone: over 7 is `far`, 3–7
      `soon`, 1–2 `near`, 0 `today`, below 0 `overdue`.
    → KEY: only a ONE-DAY entry that doesn't repeat can be overdue; it stays until it's done. One-day
      means it ends on the day it starts, with or without an `End` (the editor writes `End` for every
      timed entry, so "no End" could not be the test). A longer entry (a trip) shows `now` while it runs
      and then leaves. A past repetition just leaves: there's nowhere to mark one repetition done.
    → GOTCHA: an overdue entry is expanded from two days before its `Start`: `Start` is a day in the
      event's own zone, and a zoned entry can fall on the day before in the viewer's.
    → NOTE: `doneValueFor` (what marking an entry done writes) isn't ported: the phone writes no
      properties from Kotlin (see PropertyNames.kt).
*/
package com.uidini.oxidian.calendar

import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import kotlin.math.ceil

/** How far along a deadline is, from far off to past due; `key` is the TypeScript engine's name. */
enum class DeadlineStage(val key: String) {
    FAR("far"),
    SOON("soon"),
    NEAR("near"),
    TODAY("today"),
    OVERDUE("overdue"),
    NOW("now");
}

/** The urgency colour per stage, as `#rrggbb`; null for [DeadlineStage.FAR], which uses the text colour. */
val DEADLINE_COLORS: Map<DeadlineStage, String?> = mapOf(
    DeadlineStage.FAR to null,
    DeadlineStage.SOON to "#f5b14c",
    DeadlineStage.NEAR to "#ff8a4c",
    DeadlineStage.TODAY to "#ff4d5e",
    DeadlineStage.OVERDUE to "#ff4d5e",
    DeadlineStage.NOW to "#ff4d5e",
)

/** One deadline as it stands at a moment. */
data class DeadlineState(
    /** The occurrence that's due: for a repeating entry, the next one. */
    val occurrence: Occurrence,
    val stage: DeadlineStage,
    /** Whole days from today to the due day, in the viewer's zone; negative when overdue. */
    val daysLeft: Int,
    /** The share of the lead-up that has passed, 0 to 1 (1 from the due moment on). */
    val progress: Double,
    /** The countdown shown beside the name: `14d`, `Tomorrow`, `Today`, `2d late`, `Now`. */
    val countdown: String,
    /** The urgency colour, or null for the text colour. */
    val color: String?,
    /** The instant the lead-up began. */
    val presentFrom: Instant,
    /** The instant it's due: the occurrence's start, midnight for an all-day entry. */
    val dueAt: Instant,
)

/** Minutes per unit word a `Deadline` text may use. */
private val UNIT_MINUTES: Map<String, Int> = mapOf(
    "m" to 1, "min" to 1, "mins" to 1, "minute" to 1, "minutes" to 1,
    "h" to 60, "hour" to 60, "hours" to 60,
    "d" to 1440, "day" to 1440, "days" to 1440,
    "w" to 10080, "week" to 10080, "weeks" to 10080,
    "month" to 43200, "months" to 43200,
)

/** An amount and an optional unit word, as deadline.ts's `/^(\d+(?:[.,]\d+)?)\s*([a-z]*)$/`. */
private val DEADLINE_TEXT = Regex("([0-9]+(?:[.,][0-9]+)?)$WS*([a-z]*)")

/**
 * Reads a `Deadline` value as the lead-up's length.
 *
 * @param value - the property's value: a number of days, or text such as `7`, `2 weeks`, `3 hours`, `5d`
 * @returns the lead-up in minutes, or null when it can't be read (negative, an unknown unit, or longer
 *   than an Int of minutes holds, about 4,000 years)
 * → NOTE: deadline.ts has no upper limit (JavaScript numbers don't overflow); past ~4,000 years the two
 *   engines differ, and only here does the value count as unreadable.
 */
fun parseDeadline(value: Any?): Int? {
    if (value is Number) {
        val days = value.toDouble()
        return if (days.isFinite() && days >= 0) minutesOrNull(days * 1440) else null
    }
    if (value !is String) return null
    val match = DEADLINE_TEXT.matchEntire(jsTrim(value).lowercase(Locale.ROOT)) ?: return null
    val amount = match.groupValues[1].replace(',', '.').toDouble()
    val unit = if (match.groupValues[2].isEmpty()) 1440 else UNIT_MINUTES[match.groupValues[2]] ?: return null
    return minutesOrNull(amount * unit)
}

/** Rounds minutes as JavaScript's `Math.round`; null past what an Int holds (`toInt` would wrap around). */
private fun minutesOrNull(minutes: Double): Int? {
    val rounded = Math.round(minutes)
    return if (rounded > Int.MAX_VALUE) null else rounded.toInt()
}

/** The words that say an entry is done, in a checkbox or a text property such as `Status`. */
private val DONE_WORDS = setOf("true", "yes", "done", "complete", "completed", "finished")

/**
 * True when a `Done` value says the entry is done: a ticked checkbox, or text such as `Done`,
 * `Completed` or `Finished` in any capitals (so a `Status` property can stand in for `Done`).
 */
fun isDoneValue(value: Any?): Boolean = when (value) {
    true -> true
    is List<*> -> value.any(::isDoneValue)
    is String -> jsTrim(value).lowercase(Locale.ROOT) in DONE_WORDS
    else -> false
}

/** The stage for a number of whole days left. */
private fun stageFor(daysLeft: Int): DeadlineStage = when {
    daysLeft < 0 -> DeadlineStage.OVERDUE
    daysLeft == 0 -> DeadlineStage.TODAY
    daysLeft <= 2 -> DeadlineStage.NEAR
    daysLeft <= 7 -> DeadlineStage.SOON
    else -> DeadlineStage.FAR
}

/** The countdown text for a stage and days left. */
private fun countdownFor(stage: DeadlineStage, daysLeft: Int): String = when {
    stage == DeadlineStage.NOW -> "Now"
    stage == DeadlineStage.TODAY -> "Today"
    stage == DeadlineStage.OVERDUE -> "${-daysLeft}d late"
    daysLeft == 1 -> "Tomorrow"
    else -> "${daysLeft}d"
}

/** An occurrence's start and end, in epoch milliseconds. */
private data class Span(val start: Long, val end: Long)

/** True when an occurrence ends on the day it starts (a timed one ending at midnight counts). */
private fun isOneDay(o: Occurrence): Boolean {
    if (o.end == o.start) return true
    return !o.allDay && o.endMinutes == 0 && daysBetween(o.start, o.end) == 1
}

/**
 * The stage of an occurrence whose lead-up has begun, or null when it has passed and is gone.
 * Before its start it counts down. While it runs it's `now` (an all-day one-day entry: `today`). After
 * it ends, a one-day entry stays `today` for the rest of its day, then is overdue when it can be;
 * anything else is gone.
 */
private fun stageAt(now: Long, span: Span, o: Occurrence, daysLeft: Int, canBeOverdue: Boolean): DeadlineStage? {
    if (now < span.start) return stageFor(daysLeft)
    val oneDay = isOneDay(o)
    if (now < span.end) return if (o.allDay && oneDay) DeadlineStage.TODAY else DeadlineStage.NOW
    if (!oneDay) return null
    if (daysLeft >= 0) return DeadlineStage.TODAY
    return if (canBeOverdue) DeadlineStage.OVERDUE else null
}

/** The instant an occurrence starts, and the instant it ends, in the viewer's zone. */
private fun spanOf(o: Occurrence, zone: ZoneId): Span =
    if (o.allDay) {
        Span(toInstant(o.start, 0, zone).toEpochMilli(), toInstant(addDays(o.end, 1), 0, zone).toEpochMilli())
    } else {
        Span(toInstant(o.start, o.startMinutes ?: 0, zone).toEpochMilli(), toInstant(o.end, o.endMinutes ?: 0, zone).toEpochMilli())
    }

/**
 * An entry's deadline as it stands at `now`.
 *
 * @param event - the entry, read with [readEvent]
 * @param now - the moment
 * @param zone - the viewer's zone; days are counted in it
 * @returns the state, or null when the entry isn't a deadline, is done, or isn't present at `now`
 *   (its lead-up hasn't begun, or it has passed and can't be overdue)
 */
fun deadlineState(event: CalEvent, now: Instant, zone: ZoneId): DeadlineState? {
    val lead = event.deadline ?: return null
    if (event.done) return null
    val nowMs = now.toEpochMilli()
    val today = fromInstant(now, zone).day
    // Only a one-off can be overdue (whether it's one day long is decided per occurrence, in `stageAt`).
    val canBeOverdue = event.rule == null

    // An entry that can be overdue is looked at from its own start, however long ago that was (see the header's GOTCHA).
    val recent = addDays(today, -2)
    val ownStart = addDays(event.start, -2)
    val from = if (canBeOverdue && ownStart < recent) ownStart else recent
    val to = addDays(today, ceil(lead / 1440.0).toInt() + 2)
    for (occurrence in expand(event, from, to, zone)) {
        val span = spanOf(occurrence, zone)
        val presentFrom = span.start - lead * 60_000L
        // Occurrences come in order, so every later one is further off too.
        if (nowMs < presentFrom) return null
        val daysLeft = daysBetween(today, occurrence.start)
        val stage = stageAt(nowMs, span, occurrence, daysLeft, canBeOverdue) ?: continue
        val progress = if (lead == 0 || nowMs >= span.start) 1.0 else (nowMs - presentFrom).toDouble() / (span.start - presentFrom)
        return DeadlineState(
            occurrence = occurrence,
            stage = stage,
            daysLeft = daysLeft,
            progress = progress,
            countdown = countdownFor(stage, daysLeft),
            color = DEADLINE_COLORS[stage],
            presentFrom = Instant.ofEpochMilli(presentFrom),
            dueAt = Instant.ofEpochMilli(span.start),
        )
    }
    return null
}

/** A deadline in a list, with whatever the caller keeps beside it (the note, the calendar). */
data class ListedDeadline<T>(val item: T, val state: DeadlineState)

/**
 * The deadlines present at `now`, overdue first, then by when they're due.
 *
 * @param items - the entries, each with its event
 * @param now - the moment
 * @param zone - the viewer's zone
 */
fun <T> presentDeadlines(items: Iterable<Pair<T, CalEvent>>, now: Instant, zone: ZoneId): List<ListedDeadline<T>> =
    items
        .mapNotNull { (item, event) -> deadlineState(event, now, zone)?.let { ListedDeadline(item, it) } }
        .sortedWith(compareByDescending<ListedDeadline<T>> { it.state.stage == DeadlineStage.OVERDUE }.thenBy { it.state.dueAt })
