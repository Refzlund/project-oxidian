package com.uidini.oxidian.companion.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertSame
import org.junit.Test

/**
 * The calendar cache the widgets AND the reminders read: a stale hit would mean wrong alarms, so these pin when
 * it reads again.
 */
class StampedCacheTest {
    @Test
    fun `kept while the stamp is unchanged, read again as soon as it changes`() {
        var stamp = "a"
        var reads = 0
        val cache = StampedCache(stamp = { stamp }, read = { reads++; Any() })
        val first = cache.get()
        assertSame(first, cache.get())
        assertEquals(1, reads)
        stamp = "b"
        assertNotEquals(first, cache.get())
        assertEquals(2, reads)
    }

    @Test
    fun `a write while reading is read again next time, never kept as current`() {
        var stamp = "1"
        // The file changes during the read (a fetch writing it): the value belongs to the older stamp.
        val cache = StampedCache(stamp = { stamp }, read = { stamp = "2"; Any() })
        val during = cache.get()
        assertNotEquals("the next get reads again", during, cache.get())
    }

    @Test
    fun `the calendar's stamp covers both of its files`() {
        val stamps = mutableMapOf("sub-calendars" to "x", "sub-calendar" to "y")
        val before = CalendarModel.calendarStamp { stamps.getValue(it) }
        stamps["sub-calendars"] = "x2"
        val afterCalendarsNote = CalendarModel.calendarStamp { stamps.getValue(it) }
        assertNotEquals(before, afterCalendarsNote)
        stamps["sub-calendar"] = "y2"
        assertNotEquals(afterCalendarsNote, CalendarModel.calendarStamp { stamps.getValue(it) })
    }
}
