package com.uidini.oxidian.companion.core

import com.uidini.oxidian.calendar.DEFAULT_NAMES
import com.uidini.oxidian.calendar.Field
import com.uidini.oxidian.calendar.propertyNames
import com.uidini.oxidian.calendar.readCalendarSettings
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SubSpecsTest {
    @Test
    fun calendarFilterJoinsFoldersAndTheWindow() {
        assertEquals("(file.inFolder(\"Calendar\")) && (Start >= today() - \"400d\" || Repeat)", calendarFilter(listOf("Calendar"), DEFAULT_NAMES))
        assertEquals(
            "(file.inFolder(\"Calendar\") || file.inFolder(\"Work/Events\")) && (Start >= today() - \"400d\" || Repeat)",
            calendarFilter(listOf("/Calendar/", "Work/Events"), DEFAULT_NAMES),
        )
        assertEquals(calendarFilter(listOf("Calendar"), DEFAULT_NAMES), calendarFilter(emptyList(), DEFAULT_NAMES))
    }

    @Test
    fun stringsAreEscapedForTheFilterLexer() {
        assertEquals("\"a\\\"b\\\\c\"", filterString("a\"b\\c"))
    }

    @Test
    fun calendarSpecsNameTheirProperties() {
        val spec = calendarSpec(listOf("Calendar"), DEFAULT_NAMES, "Europe/Copenhagen")
        assertEquals(CALENDAR_SUB, spec.getString("id"))
        assertTrue(spec.getBoolean("text"))
        val props = spec.getJSONArray("props").let { a -> List(a.length()) { a.getString(it) } }
        assertEquals(EVENT_PROPS, props)
        assertEquals(
            listOf("Start", "End", "Title", "Repeat", "Repeat Until", "Repeat Pauses", "Repeat Changes", "Repeat Of", "Reminders", "Location", "Location Coordinates", "Color", "Time Zone", "Ink", "Deadline", "Done"),
            props,
        )
        // Only the standard Location: no locationProps, so the spec is what an older server already knew.
        assertTrue(!spec.has("locationProps"))
        val settings = calendarsSpec("UTC").getJSONArray("props").let { a -> List(a.length()) { a.getString(it) } }
        assertEquals(
            listOf("Calendar Folders", "New Events Folder", "Ink Folder", "Default Reminders", "Default All-Day Reminders", "Default Color", "Color By", "Property Names", "Calendars"),
            settings,
        )
        assertEquals("Europe/Copenhagen", spec.getString("zone"))
        assertEquals("file.path == \"Calendar/Calendars.md\"", calendarsSpec("UTC").getString("filter"))
    }

    /** The lists as the Calendars note writes them, read the way `Core` reads them. */
    private fun names(vararg items: String) = propertyNames(readCalendarSettings(mapOf("Property Names" to items.toList())).propertyNames)

    @Test
    fun theCalendarFollowsTheVaultsPropertyNames() {
        val names = names("Start: Start Date, Start", "Repeat: Recurrence", "Location: Place")
        assertEquals(
            "(file.inFolder(\"Calendar\")) && (note[\"Start Date\"] >= today() - \"400d\" || Start >= today() - \"400d\" || Recurrence || Repeat)",
            calendarFilter(listOf("Calendar"), names),
        )
        val spec = calendarSpec(listOf("Calendar"), names, "UTC")
        val props = spec.getJSONArray("props").let { a -> List(a.length()) { a.getString(it) } }
        for (name in listOf("Start Date", "Start", "Recurrence", "Repeat", "Place", "Place Coordinates", "Location", "Location Coordinates")) assertTrue(name, name in props)
        assertEquals(props.map { it.lowercase() }.toSet().size, props.size)
        assertEquals(listOf("Place", "Location"), spec.getJSONArray("locationProps").let { a -> List(a.length()) { a.getString(it) } })
        // A change of the lists is a different question, so Core registers it again.
        assertTrue(!sameSpec(calendarSpec(listOf("Calendar"), DEFAULT_NAMES, "UTC"), spec))
        assertTrue(sameSpec(calendarSpec(listOf("Calendar"), names("Start: Start Date, Start", "Repeat: Recurrence", "Location: Place"), "UTC"), spec))
    }

    /** Events are coloured by their value of the Calendars note's `Color By`, so the server must send it. */
    @Test
    fun thePropertyColouredByIsAskedForWithinTheServersLimits() {
        val props = { spec: JSONObject -> spec.getJSONArray("props").let { a -> List(a.length()) { a.getString(it) } } }
        val withProject = props(calendarSpec(listOf("Calendar"), DEFAULT_NAMES, "UTC", "Project"))
        assertEquals(EVENT_PROPS + "Project", withProject)
        // Already asked for (any capitals): not asked twice.
        assertEquals(EVENT_PROPS, props(calendarSpec(listOf("Calendar"), DEFAULT_NAMES, "UTC", "color")))
        // Longer than the server takes: left out rather than the whole spec refused.
        assertEquals(EVENT_PROPS, props(calendarSpec(listOf("Calendar"), DEFAULT_NAMES, "UTC", "x".repeat(201))))
        // A different property coloured by is a different question, so Core registers it again.
        assertTrue(!sameSpec(calendarSpec(listOf("Calendar"), DEFAULT_NAMES, "UTC"), calendarSpec(listOf("Calendar"), DEFAULT_NAMES, "UTC", "Project")))
        // Never past the server's 50, even with every list full.
        val full = propertyNames(Field.entries.associateWith { f -> (1..10).map { "${f.key} $it" } })
        val asked = eventProps(full, "Project")
        assertTrue(asked.size <= 50)
        assertTrue("Project" in asked)
    }

    @Test
    fun wordsTheFilterReadsOtherwiseAreQuoted() {
        assertEquals("Due", filterProp("Due"))
        assertEquals("note[\"file\"]", filterProp("file"))
        assertEquals("note[\"Start \\\"Date\\\"\"]", filterProp("Start \"Date\""))
    }

    @Test
    fun longListsStayWithinTheServersFiftyProperties() {
        val items = Field.entries.filter { it != Field.INK }.map { f -> "${f.standard}: " + (1..6).joinToString(", ") { "${f.key} alias $it" } }
        val props = eventProps(names(*items.toTypedArray()))
        assertEquals(50, props.size)
        // Each field's first and standard name always make it in; the ranks between fill the rest.
        for (f in Field.entries.filter { it != Field.INK }) {
            assertTrue("${f.key} alias 1" in props)
            assertTrue(f.standard in props)
        }
        assertTrue("location alias 1 Coordinates" in props && "Location Coordinates" in props)
    }

    @Test
    fun aZoneTheServerWouldRefuseIsSentAsAnOffset() {
        assertEquals("Europe/Copenhagen", withZone(JSONObject(), "Europe/Copenhagen").getString("zone"))
        val custom = withZone(JSONObject(), "GMT+05:30")
        assertTrue(!custom.has("zone"))
        assertEquals(330, custom.getInt("zoneOffset"))
    }

    @Test
    fun noteSubscriptionIdsFitTheServersLimit() {
        val id = noteSubId("x".repeat(64))
        assertTrue(id.length <= 64)
        assertTrue(Regex("^[A-Za-z0-9_-]{1,64}$").matches(id))
        assertEquals(id, noteSubId("x".repeat(64)))
        assertTrue(id != noteSubId("y"))
    }

    @Test
    fun sameSpecIgnoresFieldOrder() {
        val a = JSONObject().put("id", "c").put("filter", "f").put("text", true)
        val b = JSONObject().put("text", true).put("filter", "f").put("id", "c")
        assertTrue(sameSpec(a, b))
        assertTrue(!sameSpec(a, JSONObject(b.toString()).put("zone", "UTC")))
        assertTrue(!sameSpec(null, b))
    }
}
