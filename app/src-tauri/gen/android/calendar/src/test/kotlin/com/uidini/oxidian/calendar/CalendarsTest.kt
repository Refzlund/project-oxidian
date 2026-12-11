/*
    The Calendars note without named calendars: mirrors packages/calendar/src/edits.test.ts
    → "the Calendars note without named calendars", plus the parts of calendars.ts this port
    can get wrong on its own (the hash's trimming and capitals, presence vs emptiness).
*/
package com.uidini.oxidian.calendar

import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class CalendarsTest {
    @Test
    fun defaultRemindersPerKindADefaultColourAndThePropertyToColourBy() {
        val s = readCalendarSettings(
            mapOf(
                "Default Reminders" to listOf("15 minutes before"),
                "Default All-Day Reminders" to "None",
                "Default Color" to "2e7d32",
                "Color By" to "Project",
            )
        )
        assertEquals(DefaultReminders(listOf(Reminder.Before(15)), emptyList()), s.defaultReminders)
        assertEquals("#2e7d32", s.defaultColor)
        assertEquals("Project", s.colorBy)
    }

    @Test
    fun aNoteSetUpWithNamedCalendarsKeepsItsFirstCalendarsColourAndRemindersAsTheDefaults() {
        val s = readCalendarSettings(mapOf("Calendars" to listOf("Main, 4f6bed, 10 minutes before")))
        assertEquals(DefaultReminders(listOf(Reminder.Before(10)), listOf(Reminder.Before(10))), s.defaultReminders)
        assertEquals("#4f6bed", s.defaultColor)
        assertEquals(DefaultReminders(null, null), readCalendarSettings(mapOf("Calendars" to listOf("Main, 4f6bed"))).defaultReminders)
        // Its own defaults, once written, win over the old list.
        val own = readCalendarSettings(mapOf("Calendars" to listOf("Main, 4f6bed, 10 minutes before"), "Default Reminders" to emptyList<String>()))
        assertEquals(DefaultReminders(emptyList(), null), own.defaultReminders)
        assertEquals(DEFAULT_COLOR, readCalendarSettings(emptyMap()).defaultColor)
    }

    @Test
    fun namedCalendarsThatDifferedInRemindersLeaveOnlyThoseEveryCalendarHad() {
        // "Work" rang for nothing: its events must not start ringing 10 minutes before, as "Main" did.
        val s = readCalendarSettings(mapOf("Calendars" to listOf("Main, 4f6bed, 10 minutes before", "Work, 2e7d32, None")))
        assertEquals(DefaultReminders(emptyList(), emptyList()), s.defaultReminders)
        assertEquals("#4f6bed", s.defaultColor)
        // A calendar naming none had the built-in ones: 10 minutes before (timed), on the day at 09:00 (all-day).
        val shared = readCalendarSettings(mapOf("Calendars" to listOf("Main, 4f6bed, 10 minutes before, 1 hour before", "Birthdays, e8710a")))
        assertEquals(DefaultReminders(listOf(Reminder.Before(10)), emptyList()), shared.defaultReminders)
        // Calendars that agree keep their list.
        val same = readCalendarSettings(mapOf("Calendars" to listOf("Main, 10 minutes before", "Work, 10 minutes before")))
        assertEquals(DefaultReminders(listOf(Reminder.Before(10)), listOf(Reminder.Before(10))), same.defaultReminders)
    }

    @Test
    fun colourIsTheNotesOwnElseItsValuesSteadyColourElseTheDefault() {
        assertEquals("#f6bf26", colorOf("F6BF26", "Work", "#000000"))
        assertEquals(colorFor("work"), colorOf(null, "Work", "#000000"))
        assertEquals("#000000", colorOf(null, null, "#000000"))
        assertEquals("Projects/Garden", colorValue(listOf("[[Projects/Garden|Garden]]", "x")))
        assertEquals("work", colorValue("#work"))
        assertNull(colorValue(emptyList<String>()))
        assertNull(colorValue(null))
    }

    @Test
    fun theDefaultsForAKindFallBackToTheBuiltInOnes() {
        val defaults = DefaultReminders(listOf(Reminder.Before(5)), null)
        assertEquals(listOf(Reminder.Before(5)), defaultRemindersFor(defaults, allDay = false))
        assertEquals(BuiltInDefaults.allDay, defaultRemindersFor(defaults, allDay = true))
        assertEquals(BuiltInDefaults.timed, defaultRemindersFor(DefaultReminders(null, null), allDay = false))
    }

    /** The palette and hash calendars.ts uses, so a value has the same colour in Obsidian and on the phone. */
    @Test
    fun colorForMatchesTheTypeScriptHash() {
        // h = (h*31 + code) >>> 0 over "work" is 3655441; % 10 = 1 → the second colour (checked against calendars.ts).
        assertEquals("#2e7d32", colorFor("work"))
        assertEquals(colorFor("work"), colorFor("  Work "))
        assertEquals("#4f6bed", colorFor(""))
    }

    @Test
    fun aColourByValueIsOneTextWhateverShapeTheNoteGivesIt() {
        assertEquals("Garden", colorValue("[[Garden]]"))
        assertEquals("Garden", colorValue("[[Garden#Beds]]"))
        assertEquals("b", colorValue(listOf(null, " ", "b")))
        assertEquals("3", colorValue(3L))
        assertNull(colorValue(mapOf("a" to 1)))
        assertNull(colorValue("  "))
    }

    @Test
    fun aColourWrittenWithoutOrWithTheHashOrAsANameIsRead() {
        assertEquals("#abc", colorOf(" abc ", null, "#000000"))
        assertEquals("red", colorOf("red", "Work", "#000000"))
        assertEquals("#000000", colorOf("  ", "", "#000000"))
        assertEquals("#2e7d32", readCalendarSettings(mapOf("Default Color" to "#2E7D32")).defaultColor)
        // Not a colour: the default stays.
        assertEquals(DEFAULT_COLOR, readCalendarSettings(mapOf("Default Color" to "green")).defaultColor)
    }

    @Test
    fun aDefaultColourMadeOnlyOfDigitsWhichYamlReadsAsANumberIsStillRead() {
        assertEquals("#123456", readCalendarSettings(mapOf("Default Color" to 123456)).defaultColor)
        assertEquals("#123456", readCalendarSettings(mapOf("Default Color" to 123456L)).defaultColor)
        // `012345` unquoted is the number 12345: its leading zero comes back.
        assertEquals("#012345", readCalendarSettings(mapOf("Default Color" to 12345.0)).defaultColor)
        assertEquals(DEFAULT_COLOR, readCalendarSettings(mapOf("Default Color" to 1234567)).defaultColor)
        assertEquals(DEFAULT_COLOR, readCalendarSettings(mapOf("Default Color" to 1.5)).defaultColor)
    }

    @Test
    fun aDefaultListThatIsPresentButNullStillWinsOverTheOldCalendars() {
        val s = readCalendarSettings(mapOf("Calendars" to listOf("Main, 4f6bed, 10 minutes before"), "Default All-Day Reminders" to null))
        assertEquals(DefaultReminders(null, null), s.defaultReminders)
        // The legacy colour still applies: only reminders are decided by presence.
        assertEquals("#4f6bed", s.defaultColor)
    }

    @Test
    fun remindersOfUsesTheDefaultForTheEventsKind() {
        val timed = readEvent(mapOf("Start" to "2026-12-15T08:00", "Calendar" to "Work"), "A")!!
        val allDay = readEvent(mapOf("Start" to "2026-12-15"), "B")!!
        val defaults = DefaultReminders(listOf(Reminder.Before(15)), emptyList())
        assertEquals(listOf(Reminder.Before(15)), remindersOf(timed, defaults))
        assertEquals(emptyList(), remindersOf(allDay, defaults))
        assertEquals(BuiltInDefaults.timed, remindersOf(timed))
    }
}
