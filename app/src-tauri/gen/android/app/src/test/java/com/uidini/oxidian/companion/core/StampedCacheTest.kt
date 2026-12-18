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
    fun `the calendar's stamp covers every file it is read from`() {
        val stamps = mutableMapOf("sub-calendars" to "x", "sub-calendar" to "y", "sub-bases" to "b", "sub-ink" to "i", "prefs" to "p", "sub-v-one" to "v")
        var last = CalendarModel.calendarStamp(listOf("sub-v-one")) { stamps.getValue(it) }
        // Each file it reads, written, reads the calendar again: the Calendars note, the folders' notes, the bases,
        // the Ink notes (their texts, while the vault on the phone is linked), the prefs (the calendar shown) and a
        // view's notes.
        for (file in listOf("sub-calendars", "sub-calendar", "sub-bases", "sub-ink", "prefs", "sub-v-one")) {
            stamps[file] = stamps.getValue(file) + "2"
            val now = CalendarModel.calendarStamp(listOf("sub-v-one")) { stamps.getValue(it) }
            assertNotEquals(file, last, now)
            last = now
        }
        // A view subscription added or dropped changes it too.
        stamps["sub-v-two"] = "w"
        assertNotEquals(last, CalendarModel.calendarStamp(listOf("sub-v-one", "sub-v-two")) { stamps.getValue(it) })
    }
}
