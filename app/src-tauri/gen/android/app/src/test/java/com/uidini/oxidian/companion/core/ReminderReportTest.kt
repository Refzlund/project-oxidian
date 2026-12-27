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
        val nothing = JSONObject(reminderReport(false, null, emptyList()).toString())
        assertEquals(setOf("on", "plannedUntil", "ruleViews"), nothing.keys().asSequence().toSet())
        assertEquals(Triple(false, true, 0), Triple(nothing.getBoolean("on"), nothing.isNull("plannedUntil"), nothing.getJSONArray("ruleViews").length()))
    }

    @Test
    fun itSaysHowOldWhatItKnowsIsWithoutBecomingAnotherReport() {
        val report = reminderReport(true, 100, listOf(birthdays))
        val body = JSONObject(reportBody(report, 4_200).toString())
        assertEquals(setOf("on", "plannedUntil", "ruleViews", "fetchedAgo"), body.keys().asSequence().toSet())
        assertEquals(4_200L, body.getLong("fetchedAgo"))
        // What is kept of it, and compared with the next, doesn't have it.
        assertFalse(report.has("fetchedAgo"))
        assertTrue(sameReport(body, report))
    }

    @Test
    fun viewsTheServerWouldntTakeAreLeftOutAndTheRestStillCounts() {
        val views = listOf(RuleView("x".repeat(1025), "A"), RuleView("a.base", "x".repeat(501)), RuleView("a.base", ""), birthdays)
        assertEquals(1, reminderReport(true, 1, views).getJSONArray("ruleViews").length())
        assertEquals(50, reminderReport(true, 1, List(60) { RuleView("a.base", "$it") }).getJSONArray("ruleViews").length())
    }

    @Test
    fun obsidianMayGoByAViewUntilAReportWithoutItAndAFewMinutesMore() {
        val nameDays = birthdays.copy(view = "Name days")
        val first = JSONObject(acceptedReport(null, reminderReport(true, 100, listOf(birthdays, nameDays)), 1_000_000).toString())
        val told = Told.from(first)
        // Nothing newer was accepted: any later moment.
        assertTrue(told.quietFor(birthdays, 90_000_000) && told.quietFor(nameDays, 90_000_000))
        assertFalse(told.quietFor(RuleView("Work.base", "All"), 0))
        assertFalse(Told.from(null).quietFor(birthdays, 0))

        val second = JSONObject(acceptedReport(first, reminderReport(true, 100, listOf(nameDays)), 2_000_000).toString())
        val later = Told.from(second)
        assertTrue(later.quietFor(birthdays, 2_300_000))
        assertFalse(later.quietFor(birthdays, 2_300_001))
        assertTrue(later.quietFor(nameDays, 90_000_000))

        // Another a minute on still knows of it, one long after doesn't; named again, it isn't one that left.
        assertTrue(Told.from(acceptedReport(second, reminderReport(true, 100, emptyList()), 2_060_000)).quietFor(birthdays, 2_100_000))
        assertFalse(Told.from(acceptedReport(second, reminderReport(true, 100, emptyList()), 9_000_000)).quietFor(birthdays, 9_000_001))
        assertEquals(0, acceptedReport(second, reminderReport(true, 100, listOf(birthdays, nameDays)), 2_060_000).getJSONArray("left").length())
        // What was stored beside what it said doesn't make it another report.
        assertTrue(sameReport(second, reminderReport(true, 100, listOf(nameDays))))
    }

    @Test
    fun aReportWhoseAnswerNeverCameMayHaveBeenTaken() {
        val nameDays = birthdays.copy(view = "Name days")
        val first = acceptedReport(null, reminderReport(true, 100, listOf(birthdays)), 1_000_000)
        val sent = JSONObject(sendingReport(first, reminderReport(true, 100, listOf(nameDays))).toString())
        assertTrue(Told.from(sent).quietFor(birthdays, 90_000_000) && Told.from(sent).quietFor(nameDays, 90_000_000))
        // What the server has isn't known, so also what was accepted last is said anew.
        assertFalse(sameReport(sent, reminderReport(true, 100, listOf(birthdays))))
        // The very first one, too.
        assertTrue(Told.from(sendingReport(null, reminderReport(true, 100, listOf(birthdays)))).quietFor(birthdays, 5))

        // The next that is accepted settles it.
        val settled = acceptedReport(sendingReport(sent, reminderReport(true, 100, listOf(birthdays))), reminderReport(true, 100, listOf(birthdays)), 2_000_000)
        assertTrue(sameReport(settled, reminderReport(true, 100, listOf(birthdays))))
        assertTrue(Told.from(settled).quietFor(nameDays, 2_300_000))
        assertFalse(Told.from(settled).quietFor(nameDays, 2_300_001))
    }

    @Test
    fun theSameIsSaidAgainAfterSixHours() {
        val report = reminderReport(true, 100, listOf(birthdays))
        val last = acceptedReport(null, report, 1_000_000)
        assertTrue(reportDue(null, report, 1_000_000))
        assertFalse(reportDue(last, report, 1_000_000 + 21_599_999))
        assertTrue(reportDue(last, report, 1_000_000 + 21_600_000))
        assertTrue(reportDue(last, reminderReport(true, 100, emptyList()), 1_000_001))
    }

    @Test
    fun onlyAReportThatLeavesAViewOutHandsItOver() {
        val first = acceptedReport(null, reminderReport(true, 100, listOf(birthdays)), 1_000_000)
        assertFalse(handsOver(first))
        assertFalse(handsOver(acceptedReport(first, reminderReport(true, 101, listOf(birthdays)), 2_000_000)))
        assertTrue(handsOver(acceptedReport(first, reminderReport(true, 101, emptyList()), 2_000_000)))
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
