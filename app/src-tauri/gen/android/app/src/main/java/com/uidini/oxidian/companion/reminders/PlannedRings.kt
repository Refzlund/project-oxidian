package com.uidini.oxidian.companion.reminders

import com.uidini.oxidian.calendar.CalEvent
import com.uidini.oxidian.calendar.planReminders
import com.uidini.oxidian.companion.core.CalendarModel
import com.uidini.oxidian.companion.core.RuleView
import com.uidini.oxidian.companion.core.Told
import java.time.Instant
import java.time.ZoneId

/** What one planning gives: the reminders to set, those to show now, and how far ahead it reaches. */
data class PlannedRings(
    /** The reminders still to come, soonest first, at most `ReminderPlanner.LIMIT`. */
    val future: List<Ring>,
    /** Those due already, soonest first: marked missed when more than a moment late. */
    val late: List<Ring>,
    /** Rules' reminders that were due before this phone was to ring them: Obsidian did. Never shown, also not later. */
    val past: List<Ring>,
    /** Every reminder before this is in `future`, ms since epoch. */
    val plannedUntil: Long,
)

/** What a reminder is planned for: a note's event, with the reminders to ring for it. */
private data class Reminding(
    val fileId: String,
    val event: CalEvent,
    /** The view whose rules they are; null for the note's own. */
    val by: RuleView? = null,
    /** The app's page of the note shows this event, so a tap can open the very repetition (`RuleEntry.shown`). */
    val shown: Boolean = true,
) {
    /**
     * When on its days it is. A note's own date and its date in a calendar view can differ in this alone, and a reminder's
     * key (`reminderKey`) then says it for all but the note's first.
     * → GOTCHA: two rings with one key share an alarm and a place in `RangLog`: the second would replace the first, or
     *   count as the first one moved. It goes by what the calendar has of the note, never by which of it is still to come,
     *   or a key would change with the hour.
     */
    val hours: String get() = "${event.startMinutes}|${event.zone}|${event.changes}"
}

/** A reminder at most this late isn't "missed": its alarm may just not have been delivered yet. */
private const val GRACE_MS = 2 * 60_000L

/**
 * @description The reminders the phone rings, worked out from its calendar: the pure part of
 * `ReminderPlanner.replan`, tested without a phone.
 * @param model - the calendar as the phone has it
 * @param rang - what already rang, which is left out
 * @param now - the moment
 * @param zone - the phone's zone
 * @param scheduled - the rings set by the planning before
 * @param told - for which views' rules Obsidian may be keeping quiet
 */
fun planRings(model: CalendarModel, rang: RangLog, now: Instant, zone: ZoneId, scheduled: List<Ring>, told: Told): PlannedRings {
    val nowMs = now.toEpochMilli()
    val horizonEnd = nowMs + ReminderPlanner.HORIZON_DAYS * 86_400_000L
    val wanted = wantedRings(model, now, zone)
    val rings = (wanted + keptRings(wanted, scheduled, model, told, nowMs)).sortedBy { it.at }
        .filter { it.at <= horizonEnd && !rang.skipWhenPlanning(it.key, it.at, nowMs) }
    val codes = assignCodes(rings.map { it.key })
    val (due, coming) = rings.map { it.copy(code = codes.getValue(it.key)) }.partition { it.at < nowMs }

    // A rule's reminder is late only when it was this phone's to ring, and not Obsidian's alone.
    // (By its key alone: in another time zone, the reminder that was set has another moment.)
    val set = scheduled.map { it.key }.toSet()
    val (late, past) = due.partition { ring -> ring.ruledBy.isEmpty() || ring.key in set || ring.ruledBy.any { told.quietFor(it, ring.at) } }

    val future = coming.take(ReminderPlanner.LIMIT)
    return PlannedRings(
        future = future,
        // Due a moment ago (its alarm may simply not have been delivered yet): ring it now, normally.
        late = late.map { if (it.at < nowMs - GRACE_MS) it.copy(missed = true) else it },
        past = past,
        plannedUntil = if (future.size >= ReminderPlanner.LIMIT) future.last().at else horizonEnd,
    )
}

/** @description What the calendar asks for, from an hour back: the notes' own reminders and the rules', each ring once, codes still to be given. */
private fun wantedRings(model: CalendarModel, now: Instant, zone: ZoneId): List<Ring> {
    // A rule's reminders stand in the event for its own, so that it gets neither those nor the defaults a second time.
    val fromRules = model.ruleEntries.map { Reminding(it.entry.fileId, it.entry.event.copy(reminders = it.reminders), it.by, it.shown) }
    // The notes' own first: of several at the same moment, the first is kept.
    val remind = model.events.map { Reminding(it.fileId, it.event) } + fromRules
    val firstHours = HashMap<String, String>()
    for (item in remind) firstHours.putIfAbsent(item.fileId, item.hours)

    return planReminders(
        items = remind,
        event = { it.event },
        now = now.minusMillis(ReminderPlanner.LATE_MS),
        horizonDays = ReminderPlanner.HORIZON_DAYS + 1,
        zone = zone,
        defaults = model.settings.defaultReminders,
        // All of them: `planRings` cuts, once those that stand for the same ring are one.
        limit = Int.MAX_VALUE,
    ).groupBy { Triple(it.item.fileId, it.occurrence.original, it.at) }.values.map { same ->
        val p = same.first()
        val key = reminderKey(p.item.fileId, p.occurrence.original, p.reminder)
        Ring(
            key = if (p.item.hours == firstHours[p.item.fileId]) key else "$key|${preferredCode(p.item.hours)}",
            code = 0,
            at = p.at.toEpochMilli(),
            startsAt = p.startsAt.toEpochMilli(),
            title = p.item.event.title,
            fileId = p.item.fileId,
            original = if (p.item.event.rule != null && p.item.shown) p.occurrence.original.toString() else null,
            allDay = p.occurrence.allDay,
            ruledBy = if (p.item.by == null) emptyList() else same.mapNotNull { it.item.by }.distinct(),
        )
    }
}

/**
 * @description The rings set before by the rules of a view that the phone can't be sure of any more (another calendar was
 * chosen, or its notes have to be fetched again), while Obsidian may still keep quiet for it: nobody else would ring them.
 */
private fun keptRings(wanted: List<Ring>, scheduled: List<Ring>, model: CalendarModel, told: Told, nowMs: Long): List<Ring> {
    val keys = wanted.map { it.key }.toSet()
    val moments = wanted.map { it.fileId to it.at }.toSet()
    return scheduled.filter { ring ->
        ring.at >= nowMs - ReminderPlanner.LATE_MS && ring.key !in keys && (ring.fileId to ring.at) !in moments &&
            ring.ruledBy.any { it !in model.ruleViews && told.quietFor(it, ring.at) }
    }
}
