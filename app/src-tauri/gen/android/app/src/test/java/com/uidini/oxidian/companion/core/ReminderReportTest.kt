package com.uidini.oxidian.companion.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the phone tells the server about its reminders, and when it tells it again. */
class ReminderReportTest {
    private val birthdays = RuleView("People/Family.base", "Birthdays")

    /** The report as stored after sending: read back from disk, with when it was sent. */
    private fun sent(report: JSONObject) = JSONObject(JSONObject(report.toString()).put("at", 5L).toString())

    @Test
    fun itNamesTheViewsWhoseRulesRingHere() {
        val report = JSONObject(reminderReport(true, 1_797_545_460_000L, listOf(birthdays)).toString())
        assertEquals(setOf("on", "plannedUntil", "ruleViews"), report.keys().asSequence().toSet())
        assertEquals(1_797_545_460_000L, report.getLong("plannedUntil"))
        val view = report.getJSONArray("ruleViews").getJSONObject(0)
        assertEquals("People/Family.base" to "Birthdays", view.getString("base") to view.getString("view"))
        // Nothing planned, no views: both are said, not left out.
        assertEquals("{\"on\":false,\"plannedUntil\":null,\"ruleViews\":[]}".length, reminderReport(false, null, emptyList()).toString().length)
    }

    @Test
    fun viewsTheServerWouldntTakeAreLeftOutAndTheRestStillCounts() {
        val views = listOf(RuleView("x".repeat(1025), "A"), RuleView("a.base", "x".repeat(501)), RuleView("a.base", ""), birthdays)
        assertEquals(1, reminderReport(true, 1, views).getJSONArray("ruleViews").length())
        assertEquals(50, reminderReport(true, 1, List(60) { RuleView("a.base", "$it") }).getJSONArray("ruleViews").length())
    }

    @Test
    fun itIsSentAgainWhenAnythingItSaysChanged() {
        val report = reminderReport(true, 100, listOf(birthdays))
        assertTrue(sameReport(sent(report), report))
        assertFalse(sameReport(null, report))
        assertFalse(sameReport(sent(report), reminderReport(false, 100, listOf(birthdays))))
        assertFalse(sameReport(sent(report), reminderReport(true, 101, listOf(birthdays))))
        assertFalse(sameReport(sent(report), reminderReport(true, null, listOf(birthdays))))
        assertFalse(sameReport(sent(report), reminderReport(true, 100, emptyList())))
        // Another view of the same base, and a report from before the app named any.
        assertFalse(sameReport(sent(report), reminderReport(true, 100, listOf(birthdays.copy(view = "Name days")))))
        assertFalse(sameReport(JSONObject().put("on", true).put("plannedUntil", 100).put("at", 5), reminderReport(true, 100, emptyList())))
    }
}
