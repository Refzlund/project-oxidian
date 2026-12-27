package com.uidini.oxidian.companion.reminders

import com.uidini.oxidian.calendar.viewSubscription
import com.uidini.oxidian.companion.core.AUTO_BASE
import com.uidini.oxidian.companion.core.CalendarModel
import com.uidini.oxidian.companion.core.RuleView
import com.uidini.oxidian.companion.core.SourceItems
import com.uidini.oxidian.companion.core.ViewSource
import com.uidini.oxidian.companion.core.acceptedReport
import com.uidini.oxidian.companion.core.reminderReport
import com.uidini.oxidian.companion.core.sendingReport
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId

/** One planning after another, each from what the one before stored: what is set, cancelled and shown, and what is reported. */
class AlarmPlanTest {
    private val zone = ZoneId.of("Europe/Copenhagen")
    private val now = moment("2026-12-20T12:00")
    private val birthdays = RuleView(AUTO_BASE, "Birthdays")

    /** Something was fetched; nothing was reported yet. */
    private val fetched = JSONObject().put("lastSync", 5L)

    private fun moment(local: String): Instant = LocalDateTime.parse(local).atZone(zone).toInstant()

    /** The phone showing a calendar of birthdays that reminds the day before at 09:00; with none, another calendar. */
    private fun showing(vararg born: String): CalendarModel {
        if (born.isEmpty()) return CalendarModel.from(null, emptyList(), emptyList())
        val rule = mapOf("conditions" to emptyList<Any>(), "reminders" to listOf("1 day before at 09:00"))
        val view = mapOf("type" to "oxidian-calendar", "name" to "Birthdays", "properties:start" to listOf("Date of Birth"), "repeatAll" to "Every year", "entryReminders" to listOf(rule))
        val source = ViewSource(AUTO_BASE, "Birthdays", null, view, viewSubscription(mapOf("views" to listOf(view)), "Birthdays", emptyMap(), null)!!)
        val people = born.map { JSONObject().put("fileId", it).put("path", "People/$it.md").put("props", JSONObject().put("Date of Birth", it)) }
        return CalendarModel.from(null, emptyList(), listOf(SourceItems(source, people, rulesCertain = true)))
    }

    /** One planning; what was stored is read back from disk, as the planner does. */
    private fun plan(model: CalendarModel, before: AlarmPlan? = null, state: JSONObject? = fetched, at: Instant = now, notifications: Boolean = true) =
        planAlarms(JSONObject((before?.stored ?: JSONObject()).toString()), state?.let { JSONObject(it.toString()) }, model, at, zone, true, notifications)

    /** `fetched`, with the report the server took of a plan. */
    private fun reported(plan: AlarmPlan, at: Instant = now, last: JSONObject? = null) =
        JSONObject(fetched.toString()).put("reminderReport", acceptedReport(last?.optJSONObject("reminderReport"), reportOf(plan), at.toEpochMilli()))

    private fun reportOf(plan: AlarmPlan) = reminderReport(plan.summary.on, plan.summary.plannedUntil, plan.summary.ruleViews)

    @Test
    fun whatIsPlannedIsSetStoredAndReported() {
        val plan = plan(showing("1990-12-23", "1985-12-28"))
        assertEquals(listOf("2026-12-22T09:00", "2026-12-27T09:00").map { moment(it).toEpochMilli() }, plan.set.map { it.at })
        assertEquals(plan.set, ringsFrom(JSONObject(plan.stored.toString()).getJSONArray("scheduled")))
        assertEquals(emptyList<Any>(), plan.cancel + plan.show)
        assertEquals(ReminderPlan(true, now.toEpochMilli() + 14 * 86_400_000L, 2, listOf(birthdays)), plan.summary)
        assertEquals(plan.summary.plannedUntil, plan.stored.getLong("plannedUntil"))
        assertEquals(1, reportOf(plan).getJSONArray("ruleViews").length())
    }

    @Test
    fun beforeAnythingWasFetchedOrWithoutNotificationsItSaysThatItDoesntRing() {
        assertEquals(false to null, plan(showing("1990-12-23"), state = null).summary.let { it.on to it.plannedUntil })
        assertTrue(plan(showing("1990-12-23"), state = null).stored.isNull("plannedUntil"))
        assertEquals(false, plan(showing("1990-12-23"), notifications = false).summary.on)
    }

    @Test
    fun onlyAnAlarmNothingWantsAnyMoreIsCancelled() {
        val before = plan(showing("1990-12-23", "1985-12-28"))
        val gone = before.set.last()
        val after = plan(showing("1990-12-23"), before)
        assertEquals(listOf(gone.code), after.cancel)
        assertEquals(listOf(before.set.first()), after.set)
    }

    @Test
    fun oneMissedWhileThePhoneWasOffIsShownOnce() {
        val before = plan(showing("1990-12-23"))
        val back = moment("2026-12-22T09:30")
        val late = plan(showing("1990-12-23"), before, at = back)
        assertEquals(listOf(before.set.single().copy(missed = true)), late.show)
        assertEquals(emptyList<Ring>(), plan(showing("1990-12-23"), late, at = back).show)
    }

    @Test
    fun oneObsidianRangIsNotShownLaterEither() {
        // The calendar was chosen half an hour after its reminder; then the phone says that it rings it.
        val first = plan(showing("1990-12-23"), at = moment("2026-12-22T09:30"))
        val then = plan(showing("1990-12-23"), first, reported(first), at = moment("2026-12-22T09:31"))
        assertEquals(emptyList<Ring>(), first.show + then.show)
    }

    @Test
    fun anotherCalendarsRingsStayUntilTheServerHasBeenTold() {
        val first = plan(showing("1990-12-23"))
        val told = reported(first)
        // Another calendar, offline: Obsidian still keeps quiet for the first.
        val offline = plan(showing(), first, told)
        assertEquals(first.set to emptyList<Int>(), offline.set to offline.cancel)
        assertEquals(emptyList<RuleView>(), offline.summary.ruleViews)
        // The report is on its way, or its answer never came.
        val sending = JSONObject(told.toString()).put("reminderReport", sendingReport(told.getJSONObject("reminderReport"), reportOf(offline)))
        assertEquals(first.set, plan(showing(), offline, sending).set)
        // It was taken: Obsidian rings them from here on.
        val over = plan(showing(), offline, reported(offline, last = told))
        assertEquals(emptyList<Ring>() to first.set.map { it.code }, over.set to over.cancel)
    }

    @Test
    fun aSnoozeStaysSetUntilItIsLongPast() {
        val ring = plan(showing("1990-12-23")).set.single().copy(snoozed = true, code = 77, at = moment("2026-12-20T12:05").toEpochMilli())
        val snoozed = plan(showing()).apply { stored.getJSONArray("snoozes").put(ring.toJson()) }
        val kept = plan(showing(), snoozed)
        assertEquals(listOf(ring) to 1, kept.set to kept.summary.scheduled)
        assertEquals(emptyList<Ring>(), plan(showing(), kept, at = moment("2026-12-20T13:06")).set)
    }
}
