package com.uidini.oxidian.companion.widgets

import com.uidini.oxidian.companion.core.CalendarModel
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalTime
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

    /**
     * The owner's Poland trip, Fri 25 Dec 03:00 to Fri 1 Jan 11:00; a night under a day across midnight; a
     * two-day all-day entry; and a lunch within one day.
     */
    private fun longEntries(): CalendarModel {
        fun item(id: String, start: String, end: String) =
            JSONObject().put("fileId", id).put("path", "Calendar/$id.md").put("props", JSONObject().put("Start", start).put("End", end))
        return CalendarModel.from(
            JSONObject().put("Calendar Folders", org.json.JSONArray(listOf("Calendar"))),
            listOf(
                item("trip", "2026-12-25T03:00", "2027-01-01T11:00"),
                item("night", "2026-12-20T22:00", "2026-12-21T20:00"),
                item("lunch", "2026-12-22T12:00", "2026-12-22T13:00"),
                item("sun", "2026-12-23", "2026-12-24"),
            ),
        )
    }

    @Test
    fun aLongTimedEventShowsItsStartOnItsFirstDayAndUntilOnItsLastNotTheStartEveryDay() {
        val zone = ZoneId.of("UTC")
        val from = LocalDate.of(2026, 12, 20)
        val rows = agendaRows(longEntries().byDay(from, from.plusDays(12), zone), from, 13, weeks = false, weekStart = 1)
        val times = rows.filterIsInstance<AgendaRow.Event>().map { "${it.shown.entry.fileId} ${it.day}: ${eventTimeText(it.shown.occurrence, it.day, true)}" }
        assertEquals(
            listOf(
                "night 2026-12-20: 22:00",
                "night 2026-12-21: Until 20:00",
                "lunch 2026-12-22: 12:00",
                "sun 2026-12-23: null",
                "sun 2026-12-24: null",
                "trip 2026-12-25: 03:00",
                "trip 2026-12-26: All day",
                "trip 2026-12-27: All day",
                "trip 2026-12-28: All day",
                "trip 2026-12-29: All day",
                "trip 2026-12-30: All day",
                "trip 2026-12-31: All day",
                "trip 2027-01-01: Until 11:00",
            ),
            times,
        )
    }

    @Test
    fun theDayWidgetDrawsADayLongEntryAsABarWithItsTimesAndKeepsShorterOnesAsBlocks() {
        val zone = ZoneId.of("UTC")
        val model = longEntries()
        val today = LocalDate.of(2026, 12, 1)
        fun plan(day: LocalDate) = dayPlan(model.byDay(day, day, zone)[day].orEmpty(), day, today, LocalTime.NOON, earlier = false)
        fun hours(day: LocalDate) = plan(day).rows.filterIsInstance<DayRow.Hour>()
        fun startHours(day: LocalDate) = hours(day).filter { it.starts.isNotEmpty() }.map { it.hour }

        // The trip on its first, a middle and its last day: a bar with its start, then nothing, then its end; never
        // a block or a strip, so the hours start at 08 as on an empty day.
        for ((day, times) in listOf(
            LocalDate.of(2026, 12, 25) to BarTimes(180, null),
            LocalDate.of(2026, 12, 28) to BarTimes(null, null),
            LocalDate.of(2027, 1, 1) to BarTimes(null, 660),
        )) {
            val bars = plan(day).allDay
            assertEquals("$day", listOf("trip"), bars.map { it.entry.fileId })
            assertEquals("$day", times, barTimes(bars.single().occurrence, day))
            assertTrue("$day", hours(day).all { it.starts.isEmpty() && it.through.isEmpty() })
            assertEquals("$day", 8, hours(day).first().hour)
        }

        // An all-day entry's bar shows no times.
        val sunDay = LocalDate.of(2026, 12, 23)
        assertEquals(BarTimes(null, null), barTimes(plan(sunDay).allDay.single().occurrence, sunDay))

        // The night stays a block: at 22 reading its start, then at 00 reading "Until 20:00" with a strip to 19.
        val eve = LocalDate.of(2026, 12, 20)
        val morning = eve.plusDays(1)
        assertTrue(plan(eve).allDay.isEmpty() && plan(morning).allDay.isEmpty())
        assertEquals(listOf(22), startHours(eve))
        assertEquals(listOf(0), startHours(morning))
        assertEquals((1..19).toList(), hours(morning).filter { it.through.isNotEmpty() }.map { it.hour })
        val occurrence = hours(eve).single { it.hour == 22 }.starts.single().occurrence
        assertEquals("22:00", blockTimeText(occurrence, eve, true))
        assertEquals("Until 20:00", blockTimeText(occurrence, morning, true))

        // Within one day, a block reads its start and end.
        val lunchDay = LocalDate.of(2026, 12, 22)
        val lunch = hours(lunchDay).single { it.hour == 12 }.starts.single().occurrence
        assertEquals("12:00–13:00", blockTimeText(lunch, lunchDay, true))
    }

    private fun label(row: AgendaRow): String = when (row) {
        is AgendaRow.Day -> "Day ${row.day}"
        is AgendaRow.Week -> "Week ${row.week} of ${row.year}"
        is AgendaRow.Event -> "Event ${row.shown.entry.fileId}"
    }
}
