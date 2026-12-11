package com.uidini.oxidian.companion.widgets

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDate

/**
 * A daily note's path from a pattern. The same cases are in `app/src/lib/settings/daily-note.test.ts`: the
 * settings screen previews the path the widget will look for, so the two must agree.
 */
class DailyNoteTest {
    private val day = LocalDate.of(2026, 12, 11)

    @Test
    fun `the vault's own pattern, a folder and Obsidian's date format`() {
        assertEquals("Calendar/Notes/11. Dec 2026.md", DailyNote.pathFor("/Calendar/Notes/DD. MMM YYYY", day))
    }

    @Test
    fun `Obsidian's default, and every token`() {
        assertEquals("2026-12-11.md", DailyNote.pathFor(DailyNote.DEFAULT_PATTERN, day))
        assertEquals("26 12 12 Dec December 11 11 11th Fri Friday.md", DailyNote.pathFor("YY MM M MMM MMMM DD D Do ddd dddd", day))
    }

    @Test
    fun `bracketed text is kept as written, and ordinals follow English`() {
        assertEquals("Journal/Day 2026-12-01.md", DailyNote.pathFor("Journal/[Day] YYYY-MM-DD", LocalDate.of(2026, 12, 1)))
        assertEquals("1st 2nd 3rd 4th 11th 12th 13th 21st 22nd.md", listOf(1, 2, 3, 4, 11, 12, 13, 21, 22).joinToString(" ") { DailyNote.pathFor("Do", day.withDayOfMonth(it)).removeSuffix(".md") } + ".md")
    }
}
