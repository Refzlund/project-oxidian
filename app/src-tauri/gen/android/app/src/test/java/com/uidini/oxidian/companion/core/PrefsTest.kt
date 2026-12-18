package com.uidini.oxidian.companion.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The phone's prefs, now that alarm-style is one choice for every reminder rather than one per named calendar. */
class PrefsTest {
    @Test
    fun alarmsAreOneSwitchAndSurviveARoundTrip() {
        assertFalse(Prefs.fromStored(null).alarms)
        val on = Prefs().merged(JSONObject().put("alarms", true))
        assertTrue(on.alarms)
        assertTrue(Prefs.fromStored(on.toJson()).alarms)
        // A value outside the contract keeps the current one.
        assertTrue(on.merged(JSONObject().put("alarms", "yes")).alarms)
    }

    @Test
    fun theSupporterLookIsUnsetUntilSwitchedAndThenKept() {
        // Never switched: absent, so the build's default decides (LauncherIcon.wantsGold).
        assertEquals(null, Prefs.fromStored(null).supporter)
        assertFalse(Prefs().toJson().has("supporter"))
        // Switched off is a choice too, and must survive storing (the Play build's default is on).
        val off = Prefs().merged(JSONObject().put("supporter", false))
        assertEquals(false, Prefs.fromStored(off.toJson()).supporter)
        val on = off.merged(JSONObject().put("supporter", true))
        assertEquals(true, Prefs.fromStored(on.toJson()).supporter)
        // A patch that leaves it out, or sends something else, keeps it.
        assertEquals(true, on.merged(JSONObject().put("snoozeMinutes", 10)).supporter)
        assertEquals(true, on.merged(JSONObject().put("supporter", "no")).supporter)
    }

    @Test
    fun prefsStoredWithAlarmCalendarsTurnAlarmsOnUntilTheyAreChosenAgain() {
        val old = JSONObject().put("alarmCalendars", JSONArray(listOf("Work"))).put("hiddenCalendars", JSONArray(listOf("Main"))).put("snoozeMinutes", 10)
        val read = Prefs.fromStored(old)
        assertTrue(read.alarms)
        assertEquals(10, read.snoozeMinutes)
        assertFalse(read.toJson().has("alarmCalendars"))
        assertFalse(read.toJson().has("hiddenCalendars"))
        // An empty old list, or a choice made since, decides on its own.
        assertFalse(Prefs.fromStored(JSONObject().put("alarmCalendars", JSONArray())).alarms)
        assertFalse(Prefs.fromStored(JSONObject(old.toString()).put("alarms", false)).alarms)
    }

    /** Which calendar the phone shows: `auto` until chosen, kept as the contract writes it, a bad value ignored. */
    @Test
    fun theCalendarShownIsAutoUntilChosenAndSurvivesARoundTrip() {
        assertEquals(CalendarPref.Auto, Prefs.fromStored(null).calendar)
        assertEquals("auto", Prefs().toJson().get("calendar"))
        val view = Prefs().merged(JSONObject().put("calendar", JSONObject().put("base", "People/Family.base").put("view", "Birthdays")))
        assertEquals(CalendarPref.View("People/Family.base", "Birthdays"), view.calendar)
        assertEquals(view.calendar, Prefs.fromStored(JSONObject(view.toJson().toString())).calendar)
        val folders = view.merged(JSONObject().put("calendar", "folders"))
        assertEquals(CalendarPref.Folders, Prefs.fromStored(folders.toJson()).calendar)
        // Anything else keeps the choice: a base without a path, a word the contract doesn't have.
        assertEquals(view.calendar, view.merged(JSONObject().put("calendar", JSONObject().put("view", "X"))).calendar)
        assertEquals(view.calendar, view.merged(JSONObject().put("calendar", "everything")).calendar)
        assertEquals(view.calendar, view.merged(JSONObject().put("alarms", true)).calendar)
    }
}
