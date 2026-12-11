package com.uidini.oxidian.companion.reminders

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale

class ReminderTextTest {
    private val zone = ZoneId.of("Europe/Copenhagen")
    private val now = LocalDate.of(2026, 12, 9).atTime(19, 14).atZone(zone).toInstant()

    @Test
    fun saysWhenLikeThePicture() {
        val start = LocalDate.of(2026, 12, 9).atTime(19, 24).atZone(zone).toInstant()
        assertEquals("Today 19:24", whenText(start, false, now, zone, true, Locale.ENGLISH))
        assertEquals("Starts in 10 mins", startsInText(start, now))
        assertEquals("Today 7:24 PM", whenText(start, false, now, zone, false, Locale.ENGLISH))
    }

    @Test
    fun otherDaysAndAllDay() {
        val tomorrow = LocalDate.of(2026, 12, 10).atStartOfDay(zone).toInstant()
        assertEquals("Tomorrow · All day", whenText(tomorrow, true, now, zone, true, Locale.ENGLISH))
        val later = LocalDate.of(2026, 12, 19).atTime(8, 0).atZone(zone).toInstant()
        assertEquals("Sat 19 Dec 08:00", whenText(later, false, now, zone, true, Locale.ENGLISH))
    }

    @Test
    fun startsInRoundsUpAndSaysWhenItsLate() {
        assertEquals("Starts in 1 min", startsInText(now.plusSeconds(20), now))
        assertEquals("Starts now", startsInText(now, now))
        assertEquals("Starts in 1 hr 5 mins", startsInText(now.plusSeconds(65 * 60), now))
        assertEquals("Starts in 2 hrs", startsInText(now.plusSeconds(120 * 60), now))
        assertEquals("Starts in 2 days", startsInText(now.plusSeconds(2 * 86400), now))
        assertEquals("Started 5 mins ago", startsInText(now.minusSeconds(5 * 60), now))
    }

    @Test
    fun clockTextPads() {
        assertEquals("08:05", clockText(8 * 60 + 5, true))
        assertEquals("12:00 AM", clockText(0, false, Locale.ENGLISH))
        assertEquals("12:30 PM", clockText(12 * 60 + 30, false, Locale.ENGLISH))
    }
}
