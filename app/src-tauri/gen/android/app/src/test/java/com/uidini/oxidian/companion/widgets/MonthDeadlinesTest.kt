package com.uidini.oxidian.companion.widgets

import com.uidini.oxidian.calendar.DeadlineStage
import com.uidini.oxidian.companion.core.CalendarModel
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId

/**
 * The month widget's deadline decisions, on the design board's busy December: five deadlines present on
 * Wed Dec 16 2026, "insurance" two days overdue.
 */
class MonthDeadlinesTest {
    private val zone = ZoneId.of("Europe/Copenhagen")
    private val today = LocalDate.of(2026, 12, 16)
    private val now = today.atTime(12, 0).atZone(zone).toInstant()

    /** @description A December day. */
    private fun dec(day: Int): LocalDate = LocalDate.of(2026, 12, day)

    /** @description A calendar item, as the subscription stores it. */
    private fun item(id: String, props: JSONObject) =
        JSONObject().put("fileId", id).put("path", "Calendar/$id.md").put("props", props)

    /** @description The board's five deadlines (due at Start, present `Deadline` days before), as the widget lists them. */
    private fun deadlines(vararg extra: JSONObject): List<MonthDeadline> = CalendarModel.from(
        null,
        listOf(
            item("insurance", JSONObject().put("Start", "2026-12-14").put("Deadline", 12).put("Color", "b388ff")),
            item("gifts", JSONObject().put("Start", "2026-12-18").put("Deadline", 17).put("Color", "7fd67a")),
            item("dinero", JSONObject().put("Start", "2026-12-21").put("Deadline", 14).put("Color", "4fc3f7")),
            item("ips", JSONObject().put("Start", "2026-12-30").put("Deadline", 16).put("Color", "ff5c8a")),
            item("borger", JSONObject().put("Start", "2027-01-01").put("Deadline", 22).put("Color", "8c9bff")),
        ) + extra,
    ).deadlines(now, zone)

    private val list = deadlines()

    /** @description One deadline of the list, by fileId. */
    private fun of(id: String): MonthDeadline = list.first { it.item.fileId == id }

    /** @description The marks for a month's grid (Monday weeks). */
    private fun marksFor(month: YearMonth, lanes: Boolean, selected: String? = null): MonthMarks {
        val days = monthDays(month, 1)
        return monthMarks(list, days.first(), days.last(), today, zone, lanes, selected)
    }

    /** @description A deadline's lane piece on a day, or null when it has none there. */
    private fun MonthMarks.lane(id: String, day: LocalDate): LaneMark? =
        byDay[day]?.lanes?.singleOrNull { it.color == of(id).item.color }

    @Test
    fun theFixtureIsTheBoardsBusyDecember() {
        // Premise: the cases below rely on this order and on exactly one overdue deadline.
        assertEquals(listOf("insurance", "gifts", "dinero", "ips", "borger"), list.map { it.item.fileId })
        assertEquals(listOf(DeadlineStage.OVERDUE), list.map { it.state.stage }.filter { it == DeadlineStage.OVERDUE })
    }

    @Test
    fun aLaneCoversItsLeadUpToItsDueDayWhereADotEndsIt() {
        assertEquals(LaneSpan(dec(1), dec(18), dec(18)), laneSpan(of("gifts").state, today, zone))
        val marks = marksFor(YearMonth.of(2026, 12), lanes = true)
        assertNull(marks.lane("gifts", dec(1).minusDays(1)))
        assertEquals(LaneEnd.NONE, marks.lane("gifts", dec(1))!!.end)
        assertEquals(LaneEnd.DUE, marks.lane("gifts", dec(18))!!.end)
        assertEquals(LanePiece.LEAD, marks.lane("gifts", dec(18))!!.piece)
        assertNull(marks.lane("gifts", dec(19)))
        // Dinero's lead-up began Dec 7, not before.
        assertNull(marks.lane("dinero", dec(6)))
        assertEquals(LaneEnd.NONE, marks.lane("dinero", dec(7))!!.end)
    }

    @Test
    fun anOverdueLaneRunsOnDashedToTodayAndEndsInABangDot() {
        assertEquals(LaneSpan(dec(2), dec(14), dec(16)), laneSpan(of("insurance").state, today, zone))
        val marks = marksFor(YearMonth.of(2026, 12), lanes = true)
        assertEquals(LanePiece.LEAD, marks.lane("insurance", dec(14))!!.piece)
        assertEquals(LaneEnd.DUE, marks.lane("insurance", dec(14))!!.end)
        assertEquals(LanePiece.LATE, marks.lane("insurance", dec(15))!!.piece)
        assertEquals(LaneEnd.NONE, marks.lane("insurance", dec(15))!!.end)
        assertEquals(LanePiece.LATE, marks.lane("insurance", dec(16))!!.piece)
        assertEquals(LaneEnd.LATE, marks.lane("insurance", dec(16))!!.end)
        assertEquals(1f, marks.lane("insurance", dec(16))!!.alpha, 0f)
        assertNull(marks.lane("insurance", dec(17)))
        // Its own lead-up stays visible though it's past, so the tail reads as its continuation.
        assertEquals(0.6f, marks.lane("insurance", dec(10))!!.alpha, 0f)
    }

    @Test
    fun aLaneBrightensTowardItsDueDayAndItsPastDaysAreFaint() {
        val marks = marksFor(YearMonth.of(2026, 12), lanes = true)
        val alphas = (15..18).map { marks.lane("gifts", dec(it))!!.alpha }
        assertEquals(0.12f, alphas[0], 0f)
        assertTrue("brightens day by day: $alphas", alphas[1] < alphas[2] && alphas[2] < alphas[3])
        assertEquals(1f, alphas[3], 1e-6f)
    }

    @Test
    fun laneRowsPackDeadlinesThatNeverMeet() {
        fun span(from: Int, to: Int) = LaneSpan(dec(from), dec(to), dec(to))
        // b starts after a ends: same row. c overlaps both: next row. d starts the day a ends: they'd share a cell.
        assertEquals(listOf(0, 0, 1, 2), laneRows(listOf(span(1, 5), span(6, 9), span(3, 7), span(5, 8)), 5))
        assertEquals(listOf(0, 1), laneRows(listOf(span(1, 5), span(5, 8)), 5))
        // Past the cap, a lane gets no row.
        assertEquals(listOf(0, 1, null), laneRows(listOf(span(1, 5), span(2, 6), span(3, 7)), 2))
        // The board's five all overlap on Dec 16.
        assertEquals(5, marksFor(YearMonth.of(2026, 12), lanes = true).laneRows)
    }

    @Test
    fun deadlinesAreDrawnWhereTheirDaysFallInTheMonthShown() {
        // November's grid runs to Sun Dec 6: Gifts and Insurance reach into it, Dinero (from Dec 7) doesn't.
        val november = marksFor(YearMonth.of(2026, 11), lanes = true)
        assertEquals(LaneEnd.NONE, november.lane("gifts", dec(6))!!.end)
        assertNull(november.byDay[dec(7)])
        assertNull(november.byDay[LocalDate.of(2026, 11, 30)])
        assertEquals(2, november.laneRows)
        // January's grid starts Mon Dec 28: IPS's due day and Borger.dk's are in it, Gifts isn't.
        val january = marksFor(YearMonth.of(2027, 1), lanes = true)
        assertEquals(LaneEnd.DUE, january.lane("ips", dec(30))!!.end)
        assertEquals(LaneEnd.DUE, january.lane("borger", LocalDate.of(2027, 1, 1))!!.end)
        assertNull(january.lane("gifts", dec(28)))
        // February is past every deadline: nothing drawn, no band.
        assertEquals(MonthMarks(emptyMap(), 0), marksFor(YearMonth.of(2027, 2), lanes = true))
    }

    @Test
    fun oneAtATimeFlagsEveryDueDayAndTintsOnlyTheSelectedFromTodayToItsDueDay() {
        val marks = marksFor(YearMonth.of(2026, 12), lanes = false, selected = "gifts")
        assertEquals(0, marks.laneRows)
        assertTrue(marks.byDay.values.all { it.lanes.isEmpty() })
        // Every deadline flags its due day, the overdue one too.
        assertEquals(listOf(of("insurance").item.color), marks.byDay[dec(14)]!!.flags)
        assertEquals(listOf(of("gifts").item.color), marks.byDay[dec(18)]!!.flags)
        assertEquals(listOf(of("borger").item.color), marks.byDay[LocalDate.of(2027, 1, 1)]!!.flags)
        // Only Gifts tints, from today (not its past lead-up) to its due day, deepening.
        val tinted = marks.byDay.filterValues { it.tint != null }.keys.sorted()
        assertEquals(listOf(dec(16), dec(17), dec(18)), tinted)
        assertTrue(marks.byDay.values.mapNotNull { it.tint }.all { it.color == of("gifts").item.color })
        val alphas = tinted.map { marks.byDay[it]!!.tint!!.alpha }
        assertTrue("deepens toward the due day: $alphas", alphas[0] < alphas[1] && alphas[1] < alphas[2])
    }

    @Test
    fun aSelectedOverdueDeadlineTintsItsLeadUpAndNothingAfterItsDueDay() {
        val marks = marksFor(YearMonth.of(2026, 12), lanes = false, selected = "insurance")
        val tinted = marks.byDay.filterValues { it.tint != null }.keys.sorted()
        assertEquals((2..14).map(::dec), tinted)
    }

    @Test
    fun showDeadlinesOffLeavesTheMonthWithoutAnyDeadline() {
        assertEquals(list, monthDeadlines(list, DeadlineOptions()))
        val off = monthDeadlines(list, DeadlineOptions(show = false))
        assertEquals(emptyList<MonthDeadline>(), off)
        // With none: no flag or tint in either style, no selection, no chip row.
        val days = monthDays(YearMonth.of(2026, 12), 1)
        assertEquals(MonthMarks.NONE, monthMarks(off, days.first(), days.last(), today, zone, lanes = false, selected = null))
        assertEquals(MonthMarks.NONE, monthMarks(off, days.first(), days.last(), today, zone, lanes = true, selected = null))
        assertNull(selectedDeadline("gifts", off, today))
        assertFalse(chipRowShown(off.size, 300f))
    }

    @Test
    fun theDefaultSelectionIsTheMostPressingUpcomingDeadline() {
        assertEquals("gifts", defaultSelection(list, today))
        // With nothing upcoming, the first (most overdue) is selected.
        assertEquals("insurance", defaultSelection(list.take(1), today))
        assertNull(defaultSelection(emptyList(), today))
    }

    @Test
    fun aTripUnderWaySinceYesterdayIsNotTheDefaultButOneFromTodayIs() {
        val sinceYesterday = deadlines(item("trip", JSONObject().put("Start", "2026-12-15").put("End", "2026-12-18").put("Deadline", 5)))
        val trip = sinceYesterday.first { it.item.fileId == "trip" }
        // Premise: it's running, it sorts ahead of every upcoming deadline, and no day of it is left to tint.
        assertEquals(DeadlineStage.NOW, trip.state.stage)
        assertEquals(listOf("insurance", "trip", "gifts"), sinceYesterday.take(3).map { it.item.fileId })
        assertNull(tintDays(trip.state, today, zone))
        assertEquals("gifts", defaultSelection(sinceYesterday, today))

        // The boundary: one that began today still has today to tint, so it's the default.
        val sinceToday = deadlines(item("trip", JSONObject().put("Start", "2026-12-16").put("End", "2026-12-18").put("Deadline", 5)))
        val tripToday = sinceToday.first { it.item.fileId == "trip" }
        assertEquals(DeadlineStage.NOW, tripToday.state.stage)
        assertEquals(today..today, tintDays(tripToday.state, today, zone))
        assertEquals("trip", defaultSelection(sinceToday, today))
    }

    @Test
    fun aStoredSelectionThatIsNoLongerPresentFallsBackToTheDefault() {
        assertEquals("dinero", selectedDeadline("dinero", list, today))
        assertEquals("gifts", selectedDeadline("done-and-gone", list, today))
        assertEquals("gifts", selectedDeadline(null, list, today))
    }

    @Test
    fun aTapOnTheSelectedChipOpensItAndATapOnAnyOtherSelectsIt() {
        assertEquals(DeadlineTap.Open("gifts", null), chipAction(of("gifts"), "gifts", lanes = false))
        assertEquals(DeadlineTap.Select("dinero"), chipAction(of("dinero"), "gifts", lanes = false))
        // Lanes selects nothing: every chip opens its entry.
        assertEquals(DeadlineTap.Open("dinero", null), chipAction(of("dinero"), null, lanes = true))
        // A repeating entry opens on the repetition that's due.
        val weekly = deadlines(item("weekly", JSONObject().put("Start", "2026-12-11").put("Repeat", "every week").put("Deadline", 3)))
            .first { it.item.fileId == "weekly" }
        assertEquals(DeadlineTap.Open("weekly", "2026-12-18"), chipAction(weekly, "weekly", lanes = false))
    }

    @Test
    fun onlyAnOverdueChipCarriesTheLatePill() {
        assertEquals("2d late", chipLate(of("insurance")))
        assertEquals(listOf(null, null, null, null), list.drop(1).map(::chipLate))
    }

    @Test
    fun theOtherChipsDimOnlyWhileOneIsSelectedAndNeverInLanes() {
        fun look(looks: List<ChipLook>) = looks.map { if (it.selected) "sel" else if (it.dimmed) "dim" else "plain" }
        // One at a time, Gifts selected: it is marked, every other name dims.
        assertEquals(listOf("dim", "sel", "dim", "dim", "dim"), look(chipLooks(list, "gifts", lanes = false)))
        // Lanes selects nothing, so no name dims, even with a stored selection.
        assertEquals(List(5) { "plain" }, look(chipLooks(list, "gifts", lanes = true)))
        // Nothing selected, or a selection that is no longer present: no name dims.
        assertEquals(List(5) { "plain" }, look(chipLooks(list, null, lanes = false)))
        assertEquals(List(5) { "plain" }, look(chipLooks(list, "gone", lanes = false)))
        // The overdue chip keeps its pill when it is the selected one, and when another is.
        assertEquals("2d late", chipLooks(list, "insurance", lanes = false).first().late)
        assertEquals("2d late", chipLooks(list, "gifts", lanes = false).first().late)
    }

    @Test
    fun chipsFitInListOrderAndTheSelectedOneIsNeverHidden() {
        val widths = listOf(50f, 50f, 50f, 50f)
        // 3 chips + 2 gaps = 158 fit in 160; a 4th doesn't.
        assertEquals(listOf(0, 1, 2), visibleChips(widths, 160f, 4f, null))
        assertEquals(listOf(0, 1, 2), visibleChips(widths, 160f, 4f, 1))
        // The selected 4th takes the last place.
        assertEquals(listOf(0, 1, 3), visibleChips(widths, 160f, 4f, 3))
        // A selected chip too wide for the row on its own doesn't empty the row.
        assertEquals(listOf(0, 1), visibleChips(listOf(50f, 50f, 300f), 160f, 4f, 2))
    }

    @Test
    fun aRowNeverHoldsMoreChipsThanGlanceKeepsAndTheSelectedOneStillShows() {
        // Twelve 20 dp chips fit 1000 dp easily, but Glance drops a row's 11th child: 10 show.
        val widths = List(12) { 20f }
        assertEquals((0 until ROW_MAX_ITEMS).toList(), visibleChips(widths, 1000f, 4f, null))
        // A selected 12th takes the 10th place.
        assertEquals((0 until ROW_MAX_ITEMS - 1).toList() + 11, visibleChips(widths, 1000f, 4f, 11))
    }

    @Test
    fun theChipRowNeedsDeadlinesAndRoom() {
        assertFalse(chipRowShown(0, 300f))
        assertFalse(chipRowShown(3, CHIP_ROW_MIN_WIDGET_DP - 1f))
        assertTrue(chipRowShown(3, CHIP_ROW_MIN_WIDGET_DP))
    }

    /** The picker preview (the shared sample, SampleData.kt, which the list widget and strip use too) shows deadlines, one overdue. */
    @Test
    fun thePickerPreviewShowsDeadlinesOneOfThemOverdue() {
        val preview = sampleModel(today).deadlines(now, zone)
        assertEquals(4, preview.size)
        assertEquals(DeadlineStage.OVERDUE, preview.first().state.stage)
    }
}
