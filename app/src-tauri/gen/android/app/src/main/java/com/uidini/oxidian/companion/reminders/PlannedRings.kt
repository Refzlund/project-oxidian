package com.uidini.oxidian.companion.reminders

import com.uidini.oxidian.calendar.CalEvent
import com.uidini.oxidian.calendar.planReminders
import com.uidini.oxidian.companion.core.CalendarModel
import java.time.Instant
import java.time.ZoneId

/** What one planning gives: the reminders to set, those to show now, and how far ahead it reaches. */
data class PlannedRings(
    /** The reminders still to come, soonest first, at most `ReminderPlanner.LIMIT`. */
    val future: List<Ring>,
    /** Those due already, soonest first: marked missed when more than a moment late. */
    val late: List<Ring>,
    /** Every reminder up to here is in `future`, ms since epoch. */
    val plannedUntil: Long,
)

/** What a reminder is planned for: a note's event, with the reminders to ring for it. */
private data class Reminding(
    val fileId: String,
    val event: CalEvent,
    /** The app's page of the note shows this event, so a tap can open the very repetition (`RuleEntry.shown`). */
    val shown: Boolean = true,
) {
    /**
     * When on its days it is. A note's own date and its date in a calendar view can differ in this alone, and a reminder's
     * key (`reminderKey`) then says it for all but the note's first.
     * → GOTCHA: two rings with one key share an alarm and a place in `RangLog`: the second would replace the first, or
     *   count as the first one moved. It goes by the note, never by what else is planned, or a key would change with the hour.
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
 */
fun planRings(model: CalendarModel, rang: RangLog, now: Instant, zone: ZoneId): PlannedRings {
    // A rule's reminders stand in the event for its own, so that it gets neither those nor the defaults a second time.
    val fromRules = model.ruleEntries.map { Reminding(it.entry.fileId, it.entry.event.copy(reminders = it.reminders), it.shown) }
    // The notes' own first: of two at the same moment, the first is kept.
    val remind = model.events.map { Reminding(it.fileId, it.event) } + fromRules
    val planned = planReminders(
        items = remind,
        event = { it.event },
        now = now.minusMillis(ReminderPlanner.LATE_MS),
        horizonDays = ReminderPlanner.HORIZON_DAYS + 1,
        zone = zone,
        defaults = model.settings.defaultReminders,
        // All of them: `future` is cut below, once those that stand for the same ring are out.
        limit = Int.MAX_VALUE,
    ).distinctBy { Triple(it.item.fileId, it.occurrence.original, it.at) }
    val horizonEnd = now.plusMillis(ReminderPlanner.HORIZON_DAYS * 86_400_000L)
    val firstHours = HashMap<String, String>()
    for (item in remind) firstHours.putIfAbsent(item.fileId, item.hours)
    val keys = planned.map { p ->
        val key = reminderKey(p.item.fileId, p.occurrence.original, p.reminder)
        if (p.item.hours == firstHours[p.item.fileId]) key else "$key|${preferredCode(p.item.hours)}"
    }
    val codes = assignCodes(keys)

    val future = ArrayList<Ring>()
    val late = ArrayList<Ring>()
    planned.forEachIndexed { i, p ->
        val key = keys[i]
        if (rang.skipWhenPlanning(key, p.at.toEpochMilli(), now.toEpochMilli()) || p.at.isAfter(horizonEnd)) return@forEachIndexed
        val ring = Ring(
            key = key,
            code = codes.getValue(key),
            at = p.at.toEpochMilli(),
            startsAt = p.startsAt.toEpochMilli(),
            title = p.item.event.title,
            fileId = p.item.fileId,
            original = if (p.item.event.rule != null && p.item.shown) p.occurrence.original.toString() else null,
            allDay = p.occurrence.allDay,
        )
        when {
            // Due a moment ago (its alarm may simply not have been delivered yet): ring it now, normally.
            p.at.isBefore(now) && !p.at.isBefore(now.minusMillis(GRACE_MS)) -> late.add(ring)
            p.at.isBefore(now) -> late.add(ring.copy(missed = true))
            future.size < ReminderPlanner.LIMIT -> future.add(ring)
        }
    }
    val plannedUntil = if (future.size >= ReminderPlanner.LIMIT) future.last().at else horizonEnd.toEpochMilli()
    return PlannedRings(future, late, plannedUntil)
}
