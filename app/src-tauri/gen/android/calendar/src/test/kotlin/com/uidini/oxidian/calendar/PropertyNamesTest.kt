/*
    packages/calendar/examples/property-names.json, run against this port. Mirrors the
    TypeScript engine's property-names.test.ts run of the same file: the lists from the
    overrides, the note's properties under the standard names, the note's own key per
    field, and where a change to each standard name is written.
*/
package com.uidini.oxidian.calendar

import org.json.JSONObject
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized
import kotlin.test.assertEquals
import kotlin.test.assertTrue

@RunWith(Parameterized::class)
class PropertyNamesExamplesTest(private val example: Example) {
    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun data(): List<Array<Any>> = ExampleTable.propertyNameCases()
    }

    /** The case's lists: its overrides by field name, through [propertyNames]. */
    private fun names(case: JSONObject): PropertyNames {
        val overrides = case.getJSONObject("overrides")
        val byField = overrides.keys().asSequence().associate { key ->
            (Field.ofKey(key) ?: error("unknown field in overrides: $key")) to overrides.getJSONArray(key).strings()
        }
        return propertyNames(byField)
    }

    @Test
    fun readsAndWritesAsTheEngineDoes() {
        val case = example.json
        val names = names(case)
        val result = canonical(propsFromJsonObject(case.getJSONObject("properties")), names)

        assertEquals(propsFromJsonObject(case.getJSONObject("canonical")), result.properties, "canonical")

        val keys = case.getJSONObject("keys")
        val expectedKeys = keys.keys().asSequence().associate { (Field.ofKey(it) ?: error("unknown field in keys: $it")) to keys.getString(it) }
        assertEquals(expectedKeys, result.keys, "keys")

        val writes = case.getJSONObject("writes")
        for (standard in writes.keys()) assertEquals(writes.getString(standard), noteKey(standard, result.keys, names), "write of $standard")
    }
}

class PropertyNamesTest {
    /** Pinned so a table that silently loads empty is noticed: raise it, never lower it. */
    @Test
    fun theTableIsBigEnoughToMeanSomething() {
        assertTrue(ExampleTable.propertyNameCount() >= 6)
    }

    @Test
    fun theStandardNameIsAlwaysTheLastFallbackAndRepeatsCollapse() {
        val names = propertyNames(mapOf(Field.START to listOf(" Start Date ", "start", ""), Field.END to emptyList()))
        assertEquals(listOf("Start Date", "start"), names[Field.START])
        assertEquals(listOf("End"), names[Field.END])
        assertEquals(Field.entries.toSet(), names.keys)
    }

    @Test
    fun propertyNamesReadTheSameInEveryShapeYamlGivesThem() {
        val settings = ExampleTable.propertyNameSettings()
        val expected = settings.getJSONObject("expected")
        val want = expected.keys().asSequence().associate { key -> Field.entries.first { it.key == key } to expected.getJSONArray(key).strings() }
        val forms = settings.getJSONArray("forms")
        assertEquals(3, forms.length())
        for (i in 0 until forms.length()) {
            val form = forms.getJSONObject(i)
            val props = propsFromJsonObject(JSONObject().put("Property Names", form.get("value")))
            assertEquals(want, readCalendarSettings(props).propertyNames, form.getString("name"))
        }
    }

    @Test
    fun theCalendarsNoteListsAreRead() {
        val settings = readCalendarSettings(mapOf("Property Names" to listOf("Start: Start, Start Date", "Location Coordinates: X", "Nonsense: Y", "Repeat:", "location: Place")))
        assertEquals(mapOf(Field.START to listOf("Start", "Start Date"), Field.LOCATION to listOf("Place")), settings.propertyNames)
        assertEquals(emptyMap(), readCalendarSettings(null).propertyNames)
    }

    @Test
    fun anEventReadsThroughTheLists() {
        val names = propertyNames(mapOf(Field.START to listOf("Due"), Field.REPEAT to listOf("Recurrence")))
        val event = readEventIn(mapOf("Due" to "2026-12-11T09:00", "Recurrence" to "every day"), "Gym", names)
        assertEquals("2026-12-11", event?.start.toString())
        assertTrue(event?.rule != null)
    }
}
