/*
    The shared example table, run against this port. Mirrors the `events`, `reminders`,
    `rules`, `reminderTexts`, `deadlines`, `deadlineTexts`, `views` and `labels` parts of packages/calendar/src/examples.test.ts.
    (quickAdd and names belong to the TypeScript engine alone.)
*/
package com.uidini.oxidian.calendar

import org.json.JSONObject
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized
import java.time.LocalDate
import java.time.ZoneId
import java.util.TimeZone
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** An occurrence as the table writes it: `start/end`, days for all-day, `YYYY-MM-DDTHH:MM` for timed. */
private fun show(o: Occurrence): String =
    if (o.allDay) "${o.start}/${o.end}" else "${dayTime(o.start, o.startMinutes!!)}/${dayTime(o.end, o.endMinutes!!)}"

@RunWith(Parameterized::class)
class EventExamplesTest(private val example: Example) {
    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun data(): List<Array<Any>> = ExampleTable.section("events", "name")
    }

    @Test
    fun expands() {
        val ex = example.json
        val event = readEvent(ExampleTable.propsOf(ex.getString("frontmatter")), "Example")
        if (ex.optBoolean("notAnEvent")) {
            assertNull(event)
            return
        }
        assertNotNull(event)

        val occurrences = expand(event, LocalDate.parse(ex.getString("from")), LocalDate.parse(ex.getString("to")), ZoneId.of(ex.getString("zone")))
        assertEquals(ex.getJSONArray("occurrences").strings(), occurrences.map(::show), "occurrences")

        val problems = ex.optJSONArray("problems")?.strings() ?: emptyList()
        assertEquals(problems, event.problems.map { it.prop }, "problems")

        val unused = ex.optJSONArray("unusedChanges")
        if (unused != null) assertEquals(unused.strings(), unusedExceptions(event).changes.map(::formatChange), "unused changes")
    }
}

@RunWith(Parameterized::class)
class ReminderExamplesTest(private val example: Example) {
    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun data(): List<Array<Any>> = ExampleTable.section("reminders", "name")
    }

    @Test
    fun rings() {
        val ex = example.json
        val zone = ZoneId.of(ex.getString("zone"))
        val event = assertNotNull(readEvent(ExampleTable.propsOf(ex.getString("frontmatter")), "Example"))
        val settingsText = ex.optString("settings", "")
        val settings = readCalendarSettings(if (settingsText.isEmpty()) null else ExampleTable.propsOf(settingsText))

        val nowWhen = assertNotNull(parseWhen(ex.getString("now")))
        val now = toInstant(nowWhen.day, nowWhen.minutes ?: 0, zone)
        val planned = planReminders(listOf(event), { it }, now, ex.getInt("horizonDays"), zone, settings.defaultReminders)

        val rings = planned.map { fromInstant(it.at, zone).let { wall -> dayTime(wall.day, wall.minutes) } }
        assertEquals(ex.getJSONArray("rings").strings(), rings)
    }
}

@RunWith(Parameterized::class)
class RuleExamplesTest(private val example: Example) {
    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun data(): List<Array<Any>> = ExampleTable.section("rules", "text")
    }

    @Test
    fun readsBackToTheSameWords() {
        val ex = example.json
        val rule = parseRule(ex.getString("text"))
        if (ex.optBoolean("unreadable")) {
            assertNull(rule)
            return
        }
        assertNotNull(rule)
        assertEquals(ex.optString("canonical", ex.getString("text")), formatRule(rule))
    }
}

@RunWith(Parameterized::class)
class ReminderTextExamplesTest(private val example: Example) {
    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun data(): List<Array<Any>> = ExampleTable.section("reminderTexts", "text")
    }

    @Test
    fun readsBackToTheSameWords() {
        val ex = example.json
        val entry = parseReminder(ex.getString("text"))
        if (ex.optBoolean("unreadable")) {
            assertNull(entry)
            return
        }
        assertNotNull(entry)
        assertEquals(ex.optString("canonical", ex.getString("text")), formatReminder(entry))
    }
}

@RunWith(Parameterized::class)
class DeadlineExamplesTest(private val example: Example) {
    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun data(): List<Array<Any>> = ExampleTable.section("deadlines", "name")
    }

    @Test
    fun standsAsWritten() {
        val ex = example.json
        val zone = ZoneId.of(ex.getString("zone"))
        val event = assertNotNull(readEvent(ExampleTable.propsOf(ex.getString("frontmatter")), "Example"))
        val problems = ex.optJSONArray("problems")?.strings() ?: emptyList()
        assertEquals(problems, event.problems.map { it.prop }, "problems")

        val nowWhen = assertNotNull(parseWhen(ex.getString("now")))
        val state = deadlineState(event, toInstant(nowWhen.day, nowWhen.minutes ?: 0, zone), zone)
        if (ex.isNull("expect")) {
            assertNull(state)
            return
        }
        assertNotNull(state)
        val expect = ex.getJSONObject("expect")
        // As examples.test.ts compares them: the due day, stage, days left, countdown, and progress to 2 decimals.
        assertEquals(expect.getString("due"), state.occurrence.start.toString(), "due")
        assertEquals(expect.getString("stage"), state.stage.key, "stage")
        assertEquals(expect.getInt("daysLeft"), state.daysLeft, "daysLeft")
        assertEquals(expect.getString("countdown"), state.countdown, "countdown")
        assertEquals(expect.getDouble("progress"), Math.round(state.progress * 100) / 100.0, "progress")
    }
}

@RunWith(Parameterized::class)
class DeadlineTextExamplesTest(private val example: Example) {
    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun data(): List<Array<Any>> = ExampleTable.section("deadlineTexts", "text")
    }

    @Test
    fun readsAsMinutes() {
        val ex = example.json
        val expected = if (ex.isNull("minutes")) null else ex.getInt("minutes")
        assertEquals(expected, parseDeadline(ex.getString("text")))
    }
}

class TableTest {
    /** Pinned so a deleted example, or a table that silently loads empty, is noticed: raise these, never lower them. */
    @Test
    fun theTableIsBigEnoughToMeanSomething() {
        assertTrue(ExampleTable.count("events") >= 41, "events")
        assertTrue(ExampleTable.count("reminders") >= 14, "reminders")
        assertTrue(ExampleTable.count("rules") >= 28, "rules")
        assertTrue(ExampleTable.count("reminderTexts") >= 17, "reminderTexts")
        assertTrue(ExampleTable.count("deadlines") >= 27, "deadlines")
        assertTrue(ExampleTable.count("deadlineTexts") >= 10, "deadlineTexts")
        assertTrue(ExampleTable.count("views") >= 8, "views")
        assertTrue(ExampleTable.count("labels") >= 4, "labels")
    }

    /** Proves the testNewYork run really ran in New York, so its pass means something. */
    @Test
    fun theDefaultZoneIsTheOneAskedFor() {
        val expected = System.getProperty("calendar.expectDefaultZone") ?: return
        assertEquals(expected, TimeZone.getDefault().id)
        assertEquals(ZoneId.of(expected), ZoneId.systemDefault())
    }
}

/**
 * The `views` part: a base's calendar view read as the phone reads it (Views.kt). Mirrors the `views` block of
 * examples.test.ts: the layout it opens on, its calendars, its subscription (as `toMatchObject` compares it: only
 * the parts the example gives), its brought-in bases resolved, and its entries.
 */
@RunWith(Parameterized::class)
class ViewExamplesTest(private val example: Example) {
    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun data(): List<Array<Any>> = ExampleTable.section("views", "name")
    }

    /** @description A JSON value as the plain values Views.kt reads (`propsFromJsonObject`'s shapes). */
    private fun plain(value: Any?): Any? = propsFromJsonObject(JSONObject().put("v", value ?: JSONObject.NULL))["v"]

    /** @description An include as the example writes it. */
    private fun includeJson(include: Include): Map<String, Any?> = mapOf("base" to include.base, "view" to include.view)

    @Test
    fun readsTheView() {
        val ex = example.json
        val settingsJson = ex.optJSONObject("settings")
        val settings = readCalendarSettings(settingsJson?.let(::propsFromJsonObject))
        val base = plain(ex.getJSONObject("base"))
        val view = assertNotNull(viewIn(base, ex.getString("view")), "the example's base has no view \"${ex.getString("view")}\"")
        assertEquals(ex.getString("mode"), viewMode(view).key, "mode")

        ex.optJSONArray("calendars")?.let { expected ->
            assertEquals(plain(expected), calendarViewsOf(base).map { mapOf("name" to it.name, "hasReminderRules" to it.hasReminderRules) }, "calendars")
        }

        val subscription = viewSubscription(base, ex.getString("view"), settings.propertyNames, settings.colorBy)
        ex.optJSONObject("subscription")?.let { expected ->
            assertNotNull(subscription)
            val seen = mapOf(
                "filter" to subscription.filter,
                "props" to subscription.props,
                "formulas" to subscription.formulas,
                "shown" to subscription.shown,
                "unsupported" to subscription.unsupported,
                "repeatsAll" to subscription.repeatsAll,
                // As the example writes it: a whole number reads back as a Long.
                "limit" to plain(subscription.limit),
                "bringIn" to subscription.bringIn.map(::includeJson),
            )
            for (key in expected.keys()) assertEquals(plain(expected.get(key)), seen[key], "subscription.$key")
        }
        ex.optJSONArray("bringInPaths")?.let { expected ->
            val bases = ex.optJSONArray("bases")?.strings().orEmpty()
            val from = if (ex.has("basePath")) ex.getString("basePath") else null
            assertEquals(plain(expected), assertNotNull(subscription).bringIn.map { resolveBase(it.base, bases, from) }, "bringInPaths")
        }

        val notesJson = ex.getJSONArray("notes")
        val notes = (0 until notesJson.length()).map { i ->
            val note = notesJson.getJSONObject(i)
            ViewNote(note.getString("path"), note.getString("path"), note.optJSONObject("properties")?.let(::propsFromJsonObject))
        }
        val from = LocalDate.parse(ex.getString("from"))
        val to = LocalDate.parse(ex.getString("to"))
        val zone = ZoneId.of(ex.getString("zone"))
        val read = viewEntries(notes, readViewSetup(view, settings.propertyNames), settings.colorBy)
        ex.optJSONArray("sorted")?.let { expected ->
            assertEquals(plain(expected), read.sortedWith { a, b -> compareEntrySort(a.sort, b.sort) }.map { it.file }, "sorted")
        }
        val entries = read.map { entry ->
            mapOf(
                "path" to entry.file,
                "title" to entry.event.title,
                "keys" to entry.keys.entries.associate { (field, key) -> field.key to key },
                "pattern" to entry.pattern,
                "until" to entry.event.until?.toString(),
                "style" to entry.style?.let { mapOf("icons" to it.icons, "prefix" to it.prefix, "color" to it.color) },
                "colorValue" to entry.colorValue,
                "color" to eventColor(settings, entry),
                "ruleReminders" to entry.ruleReminders.map(::formatReminder),
                "occurrences" to expand(entry.event, from, to, zone).map(::show),
            )
        }
        assertEquals(plain(ex.getJSONArray("entries")), entries, "entries")
    }
}

/** The `labels` part: an entry's title as the phone writes it with its Style (`entryLabel`), as entry-label.ts does. */
@RunWith(Parameterized::class)
class LabelExamplesTest(private val example: Example) {
    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun data(): List<Array<Any>> = ExampleTable.section("labels", "name")
    }

    @Test
    fun writesTheLabel() {
        val ex = example.json
        val style = ex.optJSONObject("style")?.let {
            EntryStyle(it.getJSONArray("icons").strings(), it.getString("prefix"), if (it.isNull("color")) null else it.getString("color"))
        }
        assertEquals(ex.getString("label"), entryLabel(style, ex.getString("title")))
    }
}

/** The port's emoji table is the shared one (emoji-ranges.json), so the widgets and the app's screens agree on every icon. */
class EmojiTableTest {
    @Test
    fun theCopyIsTheSharedTable() {
        assertEquals(ExampleTable.emojiRanges(), EMOJI_RANGES.toList())
    }
}
