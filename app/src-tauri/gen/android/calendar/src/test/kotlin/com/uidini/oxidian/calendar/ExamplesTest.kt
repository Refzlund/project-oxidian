/*
    The shared example table, run against this port. Mirrors the `events`, `reminders`,
    `rules`, `reminderTexts`, `deadlines` and `deadlineTexts` parts of packages/calendar/src/examples.test.ts.
    (quickAdd and names belong to the TypeScript engine alone.)
*/
package com.uidini.oxidian.calendar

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
    }

    /** Proves the testNewYork run really ran in New York, so its pass means something. */
    @Test
    fun theDefaultZoneIsTheOneAskedFor() {
        val expected = System.getProperty("calendar.expectDefaultZone") ?: return
        assertEquals(expected, TimeZone.getDefault().id)
        assertEquals(ZoneId.of(expected), ZoneId.systemDefault())
    }
}
