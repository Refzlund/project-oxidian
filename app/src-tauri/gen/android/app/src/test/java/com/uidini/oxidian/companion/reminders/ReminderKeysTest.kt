package com.uidini.oxidian.companion.reminders

import com.uidini.oxidian.calendar.Reminder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class ReminderKeysTest {
    private val day = LocalDate.of(2026, 12, 9)

    @Test
    fun keysNameTheNoteTheRepetitionAndTheReminder() {
        assertEquals("f1|2026-12-09|b10", reminderKey("f1", day, Reminder.Before(10)))
        assertEquals("f1|2026-12-09|d1@540", reminderKey("f1", day, Reminder.DayAt(1, 540)))
        assertNotEquals(reminderKey("f1", day, Reminder.Before(10)), reminderKey("f1", day.plusDays(7), Reminder.Before(10)))
    }

    @Test
    fun aKeyAlwaysGetsTheSameCode() {
        val key = reminderKey("abc", day, Reminder.Before(15))
        assertEquals(preferredCode(key), preferredCode(key))
        assertEquals(assignCodes(listOf(key, "other")), assignCodes(listOf("other", key)))
        // Pinned, so a change to the hash (which would orphan every set alarm on update) is noticed.
        // (539237061 computed independently: FNV-1a over the UTF-8 bytes, then 16 + h mod (2^30 - 16).)
        assertEquals(539237061, preferredCode("f1|2026-12-09|b10"))
    }

    @Test
    fun codesStayInTheirRangesAndNeverCollide() {
        val keys = (0 until 5000).map { "file$it|2026-12-${(it % 28 + 1).toString().padStart(2, '0')}|b${it % 60}" }
        val codes = assignCodes(keys)
        assertEquals(keys.size, codes.values.toSet().size)
        assertTrue(codes.values.all { it in 16 until SNOOZE_BASE })
        assertTrue(keys.map(::snoozeCode).all { it >= SNOOZE_BASE })
        assertTrue(MIDNIGHT_CODE < 16)
    }

    @Test
    fun aCollisionMovesToTheNextFreeCode() {
        // Find two keys with the same preferred code by brute force, then check they're kept apart.
        val seen = HashMap<Int, String>()
        var pair: Pair<String, String>? = null
        var i = 0
        while (pair == null) {
            val key = "k${i++}"
            val code = preferredCode(key)
            seen[code]?.let { pair = it to key }
            seen[code] = key
        }
        val (a, b) = pair!!
        val codes = assignCodes(listOf(a, b))
        assertEquals(preferredCode(minOf(a, b)), codes[minOf(a, b)])
        assertEquals(preferredCode(a) + 1, codes[maxOf(a, b)])
    }
}
