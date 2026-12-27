package com.uidini.oxidian.companion.reminders

import com.uidini.oxidian.companion.core.CalendarModel
import com.uidini.oxidian.companion.core.Told
import com.uidini.oxidian.companion.core.long
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId

/** What one planning does to the phone, in this order. */
data class AlarmPlan(
    /** The request codes of alarms set before that nothing wants any more. */
    val cancel: List<Int>,
    /** The alarms to set: the coming reminders, then the snoozes. */
    val set: List<Ring>,
    /** The reminders to show now, each for the first time. */
    val show: List<Ring>,
    /** The alarms file as it is from now on. */
    val stored: JSONObject,
    /** What the status and the server's report say of it. */
    val summary: ReminderPlan,
)

/**
 * @description Everything `ReminderPlanner.replan` decides, from what is stored and what the phone allows; the planner
 * itself only carries it out.
 * @param alarms - the alarms file as stored
 * @param state - the state file (whether anything was fetched yet, and the last report); null when there is none
 * @param exact - alarms may be exact
 * @param notifications - notifications may be shown
 */
fun planAlarms(alarms: JSONObject, state: JSONObject?, model: CalendarModel, now: Instant, zone: ZoneId, exact: Boolean, notifications: Boolean): AlarmPlan {
    val nowMs = now.toEpochMilli()
    val fetched = state?.long("lastSync") != null
    val before = ringsFrom(alarms.optJSONArray("scheduled"))
    val rang = RangLog(alarms)
    val (future, late, past, plannedUntil) = planRings(model, rang, now, zone, before, Told.from(state?.optJSONObject("reminderReport")))

    val wanted = future.map { it.code }.toSet()
    val snoozes = ringsFrom(alarms.optJSONArray("snoozes")).filter { it.at > nowMs - ReminderPlanner.LATE_MS }
    for (ring in past) rang.record(ring.key, ring.at)
    val show = late.filter(rang::firstRing)

    val stored = JSONObject()
        .put("scheduled", JSONArray(future.map { it.toJson() }))
        .put("snoozes", JSONArray(snoozes.map { it.toJson() }))
        .put("plannedUntil", if (fetched) plannedUntil else JSONObject.NULL)
        .put("exact", exact)
    rang.writeTo(stored, nowMs)
    return AlarmPlan(
        cancel = before.map { it.code }.filter { it !in wanted },
        set = future + snoozes,
        show = show,
        stored = stored,
        summary = ReminderPlan(fetched && notifications, if (fetched) plannedUntil else null, future.size + snoozes.size, model.ruleViews),
    )
}

/** @description The rings in a stored array. */
fun ringsFrom(arr: JSONArray?): List<Ring> = if (arr == null) emptyList() else (0 until arr.length()).mapNotNull { Ring.from(arr.optJSONObject(it)) }
