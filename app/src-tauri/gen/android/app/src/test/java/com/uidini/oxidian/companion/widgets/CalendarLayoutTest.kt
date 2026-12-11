package com.uidini.oxidian.companion.widgets

import com.uidini.oxidian.companion.core.CalendarModel
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId

class CalendarLayoutTest {
    @Test
    fun aMonthGridIsWholeWeeksFromTheWeekStart() {
        val dec = monthDays(YearMonth.of(2026, 12), 1)
        assertEquals(LocalDate.of(2026, 11, 30), dec.first())
        assertEquals(LocalDate.of(2027, 1, 3), dec.last())
        assertEquals(35, dec.size)
        val sundays = monthDays(YearMonth.of(2026, 12), 7)
        assertEquals(DayOfWeek.SUNDAY, sundays.first().dayOfWeek)
        assertEquals(0, sundays.size % 7)
        // February 2027 starts on a Monday and has exactly four weeks.
        assertEquals(28, monthDays(YearMonth.of(2027, 2), 1).size)
    }

    private fun model(): CalendarModel {
        fun item(id: String, path: String, props: JSONObject, text: String? = null) =
            JSONObject().put("fileId", id).put("path", path).put("props", props).also { if (text != null) it.put("text", text) }
        return CalendarModel.from(
            JSONObject().put("Calendar Folders", org.json.JSONArray(listOf("Calendar"))),
            listOf(
                item("e1", "Calendar/My event.md", JSONObject().put("Start", "2026-12-09T19:22")),
                item("e2", "Calendar/Trip.md", JSONObject().put("Start", "2026-12-14").put("End", "2026-12-15")),
                item("out", "Elsewhere/Not mine.md", JSONObject().put("Start", "2026-12-09T08:00")),
                item("ink", "Calendar/Ink/2026-12-10.md", JSONObject().put("Start", "2026-12-10").put("Ink", true), "```oxidian-drawing\n{\"version\":1,\"day\":[100,150]}\n```"),
            ),
        )
    }

    @Test
    fun theModelKeepsOnlyTheCalendarsFoldersAndSeparatesHandwriting() {
        val m = model()
        assertEquals(listOf("e1", "e2"), m.events.map { it.fileId })
        assertEquals(150.0, m.ink[LocalDate.of(2026, 12, 10)]!!.height, 0.0)
    }

    @Test
    fun aMultiDayEventIsOnEachOfItsDays() {
        val byDay = model().byDay(LocalDate.of(2026, 12, 1), LocalDate.of(2026, 12, 31), ZoneId.of("UTC"))
        assertEquals(listOf("e1"), byDay[LocalDate.of(2026, 12, 9)]!!.map { it.entry.fileId })
        assertEquals(listOf("e2"), byDay[LocalDate.of(2026, 12, 14)]!!.map { it.entry.fileId })
        assertEquals(listOf("e2"), byDay[LocalDate.of(2026, 12, 15)]!!.map { it.entry.fileId })
    }

    @Test
    fun agendaListsDaysWithEventsAndOptionalWeekHeadings() {
        val from = LocalDate.of(2026, 12, 9)
        val byDay = model().byDay(from, from.plusDays(13), ZoneId.of("UTC"))
        val plain = agendaRows(byDay, from, 14, weeks = false, weekStart = 1)
        assertEquals(listOf("Day 2026-12-09", "Event e1", "Day 2026-12-14", "Event e2", "Day 2026-12-15", "Event e2"), plain.map(::label))
        val weeks = agendaRows(byDay, from, 14, weeks = true, weekStart = 1)
        assertTrue("Week 51 of 2026" in weeks.map(::label))
        assertEquals("Day 2026-12-14", weeks[weeks.indexOf(weeks.first { label(it) == "Week 51 of 2026" }) - 1].let(::label))
    }

    @Test
    fun agendaStopsAtTheRowLimitWithoutCuttingADay() {
        val from = LocalDate.of(2026, 12, 9)
        val byDay = model().byDay(from, from.plusDays(13), ZoneId.of("UTC"))
        // Full list: Day 09, e1, Day 14, e2, Day 15, e2. A limit of 3 lets day 14 start (2 rows so far), finishes it, then stops.
        val capped = agendaRows(byDay, from, 14, weeks = false, weekStart = 1, maxRows = 3)
        assertEquals(listOf("Day 2026-12-09", "Event e1", "Day 2026-12-14", "Event e2"), capped.map(::label))
        assertEquals(6, agendaRows(byDay, from, 14, weeks = false, weekStart = 1).size)
    }

    private fun label(row: AgendaRow): String = when (row) {
        is AgendaRow.Day -> "Day ${row.day}"
        is AgendaRow.Week -> "Week ${row.week} of ${row.year}"
        is AgendaRow.Event -> "Event ${row.shown.entry.fileId}"
    }
}
