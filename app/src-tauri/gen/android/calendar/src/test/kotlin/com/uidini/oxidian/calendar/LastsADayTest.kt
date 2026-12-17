/*
    lastsADay (the port of packages/calendar/src/expand.ts's), against the cases the app's week view tests it
    with (app/src/lib/calendar/time-grid.test.ts): the 24-hour line from both sides, an overnight entry under a
    day, and an all-day one.
*/
package com.uidini.oxidian.calendar

import org.junit.Test
import java.time.LocalDate
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class LastsADayTest {
    /** A timed occurrence from `start` at `from` minutes to `end` at `until` minutes. */
    private fun timed(start: String, from: Int, end: String, until: Int) =
        Occurrence(LocalDate.parse(start), LocalDate.parse(start), from, LocalDate.parse(end), until, allDay = false, changed = false, first = true)

    /** The owner's trip, 03:00 on Dec 25 to 11:00 on Jan 1, lasts a day; 22:00 to 20:00 the next day doesn't. */
    @Test
    fun aWeekLongTripLastsADayAndAnOvernightEntryDoesNot() {
        assertTrue(lastsADay(timed("2026-12-25", 180, "2027-01-01", 660)))
        assertFalse(lastsADay(timed("2026-12-20", 1320, "2026-12-21", 1200)))
    }

    /** Exactly 24 hours counts; one minute less doesn't. */
    @Test
    fun theLineIsExactlyTwentyFourHours() {
        assertTrue(lastsADay(timed("2026-12-10", 600, "2026-12-11", 600)))
        assertFalse(lastsADay(timed("2026-12-10", 600, "2026-12-11", 599)))
    }

    /** An all-day occurrence is never one, however many days it covers. */
    @Test
    fun anAllDayOccurrenceNeverIs() {
        val week = LocalDate.parse("2026-12-14")
        assertFalse(lastsADay(Occurrence(week, week, null, week.plusDays(6), null, allDay = true, changed = false, first = true)))
    }
}
