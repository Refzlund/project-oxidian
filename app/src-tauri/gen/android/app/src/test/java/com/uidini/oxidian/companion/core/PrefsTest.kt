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
}
