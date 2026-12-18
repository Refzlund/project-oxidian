package com.uidini.oxidian.companion.core

import com.uidini.oxidian.calendar.DEFAULT_NAMES
import com.uidini.oxidian.calendar.Field
import com.uidini.oxidian.calendar.propertyNames
import com.uidini.oxidian.calendar.readCalendarSettings
import com.uidini.oxidian.calendar.viewSubscription
import org.json.JSONArray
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
    /**
     * A view's filter comes back from disk with its keys in another order: still the same question.
     * → NOTE: the JVM's org.json keeps keys in hash order, so here the key-order half passes even for a text
     *   comparison; Android's keeps them as inserted, where it matters. The rest of the case grades on both.
     */
    @Test
    fun sameSpecComparesNestedObjectsWhateverTheirKeyOrder() {
        val a = JSONObject().put("id", "v").put("filter", JSONObject().put("and", JSONArray(listOf(JSONObject().put("or", JSONArray(listOf("a", "b"))).put("not", JSONArray(listOf("c"))), "d"))))
        val b = JSONObject().put("filter", JSONObject().put("and", JSONArray(listOf(JSONObject().put("not", JSONArray(listOf("c"))).put("or", JSONArray(listOf("a", "b"))), "d")))).put("id", "v")
        assertTrue(sameSpec(a, b))
        assertTrue(sameSpec(a, JSONObject(b.toString())))
        // List order counts: an `or` of b, a is written differently (and could be cut differently).
        val swapped = JSONObject(b.toString())
        swapped.getJSONObject("filter").getJSONArray("and").getJSONObject(0).put("or", JSONArray(listOf("b", "a")))
        assertTrue(!sameSpec(a, swapped))
        // A nested value that changed is a new question.
        val changed = JSONObject(b.toString())
        changed.getJSONObject("filter").getJSONArray("and").put(1, "e")
        assertTrue(!sameSpec(a, changed))
        // 5 stored and 5L built are the same number.
        assertTrue(sameSpec(JSONObject().put("zoneOffset", 5), JSONObject().put("zoneOffset", 5L)))
    }

    /** The bases: every `.base` the phone sees, with its filters and views as JSON. */
    @Test
    fun theBasesSubscriptionAsksForEveryBasesFiltersAndViews() {
        val spec = basesSpec("Europe/Copenhagen")
        assertEquals("bases", spec.getString("id"))
        assertEquals("file.ext == \"base\"", spec.getString("filter"))
        assertEquals(listOf("filters", "views"), plain(spec.getJSONArray("props")))
        assertTrue(!spec.has("text"))
        // Lenient reads extensions in lower case, as Obsidian does, so `X.BASE` is found too.
        assertEquals(true, spec.getBoolean("lenient"))
    }

    private val birthdays = mapOf(
        "filters" to mapOf("and" to listOf("file.inFolder(\"Family\")")),
        "views" to listOf(
            mapOf(
                "type" to "oxidian-calendar", "name" to "Birthdays", "properties:start" to listOf("Date of Birth"),
                "repeatAll" to "Every year", "repeatUntil" to "note.Date of Passing",
                "entryStyles" to listOf(mapOf("conditions" to listOf(mapOf("property" to "note.Nationality", "operator" to "is", "value" to "Danish")), "icons" to listOf("🇩🇰"))),
            ),
            mapOf("type" to "oxidian-calendar", "name" to "Plans", "filters" to "Kind == \"plan\""),
        ),
    )

    /**
     * A view as a subscription: the base's and view's filters, Markdown notes, lenient; the date window only for a
     * view that doesn't repeat every entry; text only for the view shown.
     */
    @Test
    fun aViewSubscriptionAndsItsFiltersAndLeavesOutTheWindowWhenEveryEntryRepeats() {
        val sub = viewSubscription(birthdays, "Birthdays", emptyMap(), null)!!
        val spec = viewSpec("People/Family.base", "Birthdays", sub, main = false, zone = "Europe/Copenhagen")
        assertEquals(viewSubId("People/Family.base", "Birthdays"), spec.getString("id"))
        assertTrue(spec.getString("id").startsWith("v-") && spec.getString("id").length <= 64)
        val and = spec.getJSONObject("filter").getJSONArray("and")
        assertEquals(2, and.length())
        assertEquals("file.inFolder(\"Family\")", and.getJSONObject(0).getJSONArray("and").getString(0))
        assertEquals("file.ext == \"md\"", and.getString(1))
        assertEquals(true, spec.getBoolean("lenient"))
        assertTrue("a brought-in view's notes come without text", !spec.has("text"))
        val props = plain(spec.getJSONArray("props")) as List<*>
        assertTrue(props.containsAll(listOf("Date of Birth", "Start", "Date of Passing", "Nationality")))

        val plans = viewSpec("Calendar/Calendar.base", "Plans", viewSubscription(birthdays, "Plans", emptyMap(), null)!!, main = true, zone = "Europe/Copenhagen")
        val planParts = plain(plans.getJSONObject("filter").getJSONArray("and"))
        assertEquals(listOf(mapOf("and" to listOf("file.inFolder(\"Family\")")), "Kind == \"plan\"", "file.ext == \"md\"", "Start >= today() - \"400d\" || Repeat"), planParts)
        assertEquals(true, plans.getBoolean("text"))
    }

    /**
     * The server takes 50 properties: a view naming more asks for what most notes use first (each field's first and
     * standard names), then what its "Stop at", rules and Colour by read, then its other names; the rest is cut,
     * and named (the snapshot's warning line).
     */
    @Test
    fun aViewOverTheServersFiftyPropertiesKeepsTheOnesThatMatterAndNamesTheRest() {
        val many = (1..70).map { "Name $it" }
        val view = mapOf(
            "views" to listOf(
                mapOf(
                    "type" to "oxidian-calendar", "name" to "V", "properties:title" to many, "properties:start" to listOf("Born"),
                    "repeatAll" to "Every year", "repeatUntil" to "note.Died", "colorBy" to "note.Side",
                    "entryStyles" to listOf(mapOf("conditions" to listOf(mapOf("property" to "note.Nationality", "operator" to "is", "value" to "Danish")), "icons" to listOf("x"))),
                    "properties:location" to listOf("Place", "x".repeat(201)),
                ),
            ),
        )
        val sub = viewSubscription(view, "V", emptyMap(), null)!!
        val ranked = viewProps(sub)
        val spec = viewSpec("V.base", "V", sub, main = true, zone = "UTC")
        assertEquals(ranked.asked, plain(spec.getJSONArray("props")))
        assertEquals(50, ranked.asked.size)
        // Firsts (a location with its coordinates), then the standard names.
        assertEquals(listOf("Born", "End", "Name 1", "Repeat"), ranked.asked.take(4))
        assertTrue(ranked.asked.containsAll(listOf("Place", "Place Coordinates", "Start", "Title", "Location", "Location Coordinates", "Done")))
        // Then what the view's pattern, rules and Colour by read, before the other names.
        val after = ranked.asked.indexOf("Died")
        assertTrue(listOf("Start", "Title", "Location", "Location Coordinates", "Done").all { ranked.asked.indexOf(it) in 0 until after })
        assertEquals(listOf("Died", "Nationality", "Side", "Name 2"), ranked.asked.subList(after, after + 4))
        // Every property asked for or named as cut, once; the too-long name is cut.
        assertEquals(sub.props.toSet(), (ranked.asked + ranked.cut).toSet())
        assertEquals(sub.props.size, ranked.asked.size + ranked.cut.size)
        assertTrue(ranked.cut.contains("x".repeat(201)))
        assertTrue(ranked.cut.contains("Name 70"))
        assertTrue(viewSubId("V.base", "V") != viewSubId("V.base", "W"))
    }

    /** A view with a Limit is asked for without the date window: Obsidian limits all its results, old ones included. */
    @Test
    fun aViewWithALimitIsAskedForWithoutTheDateWindow() {
        val limited = mapOf("views" to listOf(mapOf("type" to "oxidian-calendar", "name" to "Top", "limit" to 5L, "sort" to listOf(mapOf("property" to "Priority", "direction" to "DESC")))))
        val sub = viewSubscription(limited, "Top", emptyMap(), null)!!
        assertEquals(5.0, sub.limit)
        assertTrue((plain(viewSpec("T.base", "Top", sub, main = true, zone = "UTC").getJSONArray("props")) as List<*>).contains("Priority"))
        assertEquals(listOf("file.ext == \"md\""), plain(viewSpec("T.base", "Top", sub, main = true, zone = "UTC").getJSONObject("filter").getJSONArray("and")))
    }
}
