package com.uidini.oxidian.companion.widgets

import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.preferencesOf
import androidx.datastore.preferences.core.stringPreferencesKey
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * A widget's deadline options as the settings screen sees them: the defaults, a change saved and read back,
 * the limits, and changes that are ignored.
 */
class DeadlineOptionsTest {
    /** @description A JSON object's fields as a map, so two compare whatever their key order. */
    private fun JSONObject.fields(): Map<String, Any> = keys().asSequence().associateWith { get(it) }

    /** @description The options a fresh widget's state holds once `change` is applied to it, as the app reads them. */
    private fun applied(change: JSONObject): Map<String, Any> {
        val prefs = emptyPreferences().toMutablePreferences()
        DeadlineOptions.apply(prefs, change)
        return DeadlineOptions.of(prefs).toJson().fields()
    }

    /** The same literal as `DEADLINE_DEFAULTS` in app/src/lib/settings/widget-options.ts: the two must agree. */
    private val defaults = mapOf(
        "show" to true,
        "style" to "bars",
        "max" to 3,
        "within" to 30,
        "timeUsed" to true,
        "urgency" to true,
        "overdueFirst" to true,
        "alwaysRings" to false,
        "monthStyle" to "one",
    )

    @Test
    fun `an untouched widget reads as the settings screen's defaults`() {
        assertEquals(defaults, DeadlineOptions.of(emptyPreferences()).toJson().fields())
    }

    @Test
    fun `every option saved is read back`() {
        // Each one away from its default, so an option saved under another's key or not saved at all shows.
        val change = JSONObject()
            .put("show", false)
            .put("style", "rings")
            .put("max", 5)
            .put("within", 7)
            .put("timeUsed", false)
            .put("urgency", false)
            .put("overdueFirst", false)
            .put("alwaysRings", true)
            .put("monthStyle", "lanes")
        // Premise: the change covers every option and differs from the defaults in each.
        assertEquals(defaults.keys, change.fields().keys)
        assertEquals(emptyList<String>(), defaults.keys.filter { defaults[it] == change.get(it) })

        assertEquals(change.fields(), applied(change))
    }

    @Test
    fun `a change keeps the options it doesn't name`() {
        val prefs = emptyPreferences().toMutablePreferences()
        DeadlineOptions.apply(prefs, JSONObject().put("urgency", false).put("style", "rings"))
        DeadlineOptions.apply(prefs, JSONObject().put("max", 5))
        val read = DeadlineOptions.of(prefs)
        assertEquals(false, read.urgency)
        assertEquals(true, read.rings)
        assertEquals(5, read.max)
    }

    @Test
    fun `numbers are kept to their limits, saved and read`() {
        assertEquals(DeadlineOptions.MAX_BARS, applied(JSONObject().put("max", 99))["max"])
        assertEquals(1, applied(JSONObject().put("max", 0))["max"])
        assertEquals(DeadlineOptions.MAX_WITHIN, applied(JSONObject().put("within", 9999))["within"])
        assertEquals(1, applied(JSONObject().put("within", -3))["within"])
        // A state that holds a number past its limit anyway is read clamped.
        val stored = preferencesOf(intPreferencesKey("deadlines.max") to 50, intPreferencesKey("deadlines.within") to 0)
        assertEquals(DeadlineOptions.MAX_BARS, DeadlineOptions.of(stored).max)
        assertEquals(1, DeadlineOptions.of(stored).within)
    }

    @Test
    fun `a value of the wrong type or an unknown word changes nothing`() {
        val change = JSONObject()
            .put("show", "false")
            .put("style", "circles")
            .put("max", "4")
            .put("within", true)
            .put("urgency", 0)
            .put("monthStyle", "grid")
        assertEquals(defaults, applied(change))
    }

    @Test
    fun `the state keys are pinned, as placed widgets keep their choices under them`() {
        // Once released, renaming a key would quietly reset every placed widget's choice to the default.
        val stored = preferencesOf(
            booleanPreferencesKey("deadlines.show") to false,
            stringPreferencesKey("deadlines.style") to "rings",
            intPreferencesKey("deadlines.max") to 2,
            intPreferencesKey("deadlines.within") to 14,
            booleanPreferencesKey("deadlines.timeUsed") to false,
            booleanPreferencesKey("deadlines.urgency") to false,
            booleanPreferencesKey("deadlines.overdueFirst") to false,
            booleanPreferencesKey("deadlines.alwaysRings") to true,
            stringPreferencesKey("deadlines.monthStyle") to "lanes",
        )
        assertEquals(
            DeadlineOptions(
                show = false,
                rings = true,
                max = 2,
                within = 14,
                timeUsed = false,
                urgency = false,
                overdueFirst = false,
                alwaysRings = true,
                lanes = true,
            ),
            DeadlineOptions.of(stored),
        )
    }
}
