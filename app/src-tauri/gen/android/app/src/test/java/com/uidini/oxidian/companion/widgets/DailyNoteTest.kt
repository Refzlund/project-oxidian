package com.uidini.oxidian.companion.widgets

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDate
import java.util.Locale

/**
 * A daily note's path from a folder and a date format. The same cases are in
 * `app/src/lib/settings/daily-note.test.ts`: the settings screen previews the path the widget will look for.
 */
class DailyNoteTest {
    private val day = LocalDate.of(2026, 12, 11)

    @Test
    fun `the vault's own settings, a folder and Obsidian's date format`() {
        assertEquals("Calendar/Notes/11. Dec 2026.md", DailyNote.pathFor("/Calendar/Notes", "DD. MMM YYYY", day))
        assertEquals("2026-12-11.md", DailyNote.pathFor("", DailyNote.DEFAULT_FORMAT, day))
    }

    @Test
    fun `the folder is kept as written, even with letters that are date tokens`() {
        assertEquals("Daily Notes/2026-12-11.md", DailyNote.pathFor("Daily Notes", "YYYY-MM-DD", day))
        assertEquals("Dagbog/Monday Mood/2026-12-11.md", DailyNote.pathFor("Dagbog/Monday Mood/", "YYYY-MM-DD", day))
    }

    @Test
    fun `every token, bracketed text, and slashes in the format making subfolders`() {
        assertEquals("26 12 12 Dec December 11 11 11th Fri Friday.md", DailyNote.pathFor("", "YY MM M MMM MMMM DD D Do ddd dddd", day))
        assertEquals("Journal/2026/12/Day 11.md", DailyNote.pathFor("Journal", "YYYY/MM/[Day] DD", day))
        assertEquals("1st 2nd 3rd 4th 11th 12th 13th 21st 22nd", listOf(1, 2, 3, 4, 11, 12, 13, 21, 22).joinToString(" ") { DailyNote.pathFor("", "Do", day.withDayOfMonth(it)).removeSuffix(".md") })
    }

    @Test
    fun `digits stay Western on a phone set to Arabic`() {
        val before = Locale.getDefault()
        Locale.setDefault(Locale.forLanguageTag("ar-EG"))
        try {
            assertEquals("2026-12-11.md", DailyNote.pathFor("", "YYYY-MM-DD", day))
        } finally {
            Locale.setDefault(before)
        }
    }

    @Test
    fun `only notes inside the paired folders are seen, the vault root never is`() {
        val folders = listOf("Calendar", "Journal/")
        assertEquals(false, DailyNote.seesPath("2026-12-11.md", folders))
        assertEquals(true, DailyNote.seesPath("Calendar/Notes/11. Dec 2026.md", folders))
        assertEquals(true, DailyNote.seesPath("journal/2026-12-11.md", folders))
        assertEquals(false, DailyNote.seesPath("Journals/2026-12-11.md", folders))
        assertEquals(true, DailyNote.seesPath("2026-12-11.md", emptyList()))
    }
}
