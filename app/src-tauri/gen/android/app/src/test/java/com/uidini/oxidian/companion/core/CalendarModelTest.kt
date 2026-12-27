package com.uidini.oxidian.companion.core

import com.uidini.oxidian.calendar.DEFAULT_COLOR
import com.uidini.oxidian.calendar.colorFor
import com.uidini.oxidian.calendar.formatReminder
import com.uidini.oxidian.calendar.viewSubscription
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId

/** The widgets' and reminders' calendar reads notes through the vault's `Property Names`, as the app's screens do. */
class CalendarModelTest {
    private fun item(id: String, props: JSONObject) = JSONObject().put("fileId", id).put("path", "Calendar/$id.md").put("props", props)

    private val calendars = JSONObject().put(
        "Property Names",
        JSONArray(listOf("Start: Start Date, Start", "Repeat: Recurrence", "Location: Place", "Reminders: Alerts")),
    )

    /**
     * With the vault on the phone linked, the calendar's items come without texts and the Ink notes' texts come from
     * their own subscription (`Core.inkTexts`): the widgets draw them all the same.
     */
    @Test
    fun anInkNoteWithoutItsTextIsDrawnFromTheInkTexts() {
        val note = "---\nStart: 2026-12-20\nInk: true\n---\n```oxidian-drawing\n{\"version\":1,\"day\":[100,100]}\n" +
            "{\"id\":\"s1\",\"type\":\"stroke\",\"x\":1,\"y\":1,\"w\":0,\"h\":0,\"points\":[[0,0,0.5],[5,5,0.5]],\"size\":2}\n```\n"
        val ink = item("ink", JSONObject().put("Start", "2026-12-20").put("Ink", true))
        val day = LocalDate.of(2026, 12, 20)
        assertNull("no text, no drawing", CalendarModel.from(null, listOf(ink)).ink[day])
        assertEquals(listOf("s1"), CalendarModel.from(null, listOf(ink), inkTexts = mapOf("ink" to note)).ink[day]?.strokes?.map { it.id })
        // An item's own text wins (no vault linked: the calendar's items carry it).
        assertEquals(listOf("s1"), CalendarModel.from(null, listOf(ink.put("text", note)), inkTexts = mapOf("ink" to "---\nInk: true\n---\n")).ink[day]?.strokes?.map { it.id })
    }

    @Test
    fun notesAreReadFromTheListedNamesWithTheStandardNamesAsFallback() {
        val model = CalendarModel.from(
            calendars,
            listOf(
                item("aliased", JSONObject().put("Start Date", "2026-12-07T09:00").put("Recurrence", "every week").put("Place", "Office").put("Alerts", JSONArray(listOf("None")))),
                item("standard", JSONObject().put("Start", "2026-12-08T10:00").put("Location", "Gym")),
                // A blank first-listed name wins over the standard one: this note has no start.
                item("blank", JSONObject().put("Start Date", "").put("Start", "2026-12-08T10:00")),
            ),
        )
        assertEquals(listOf("aliased", "standard"), model.events.map { it.fileId })
        val aliased = model.events[0].event
        assertEquals(LocalDate.of(2026, 12, 7), aliased.start)
        assertEquals("Office", aliased.location)
        assertEquals(emptyList<Any>(), aliased.reminders)
        val week = model.byDay(LocalDate.of(2026, 12, 14), LocalDate.of(2026, 12, 14), ZoneId.of("UTC"))
        assertEquals(listOf("aliased"), week[LocalDate.of(2026, 12, 14)]?.map { it.entry.fileId })
        assertEquals("Gym", model.events[1].event.location)
    }

    /** The widgets colour each event as Obsidian's views do (calendars.ts `colorOf`), with no named calendars. */
    @Test
    fun eventsAreColouredByTheirOwnColourElseTheirColourByValueElseTheDefault() {
        val settings = JSONObject().put("Color By", "Project").put("Default Color", "123abc")
        val model = CalendarModel.from(
            settings,
            listOf(
                item("own", JSONObject().put("Start", "2026-12-07").put("Color", "F6BF26").put("Project", "Garden")),
                item("project", JSONObject().put("Start", "2026-12-07").put("Project", JSONArray(listOf("[[Garden]]"))).put("Calendar", "Work")),
                item("plain", JSONObject().put("Start", "2026-12-07").put("Calendar", "Work")),
            ),
        )
        assertEquals(listOf("#f6bf26", colorFor("Garden"), "#123abc"), model.events.map { it.color })
        // Without `Color By`, a `Calendar` property is ordinary metadata: the default colour.
        val plain = CalendarModel.from(null, listOf(item("plain", JSONObject().put("Start", "2026-12-07").put("Calendar", "Work"))))
        assertEquals(listOf(DEFAULT_COLOR), plain.events.map { it.color })
    }

    @Test
    fun withoutListsOnlyTheStandardNamesCount() {
        val model = CalendarModel.from(null, listOf(item("aliased", JSONObject().put("Start Date", "2026-12-07T09:00"))))
        assertNull(model.events.firstOrNull())
    }

    /** The widgets' deadlines: read through the lists (a `Status` stands in for `Done`), overdue first, then by due day. */
    @Test
    fun deadlinesAreReadThroughTheListsAndOverdueComesFirst() {
        val lists = JSONObject().put("Property Names", JSONArray(listOf("Deadline: Lead-up, Deadline", "Done: Status, Done")))
        val model = CalendarModel.from(
            lists,
            listOf(
                item("soon", JSONObject().put("Start", "2026-12-20").put("Deadline", 14)),
                item("aliased", JSONObject().put("Start", "2026-12-17").put("Lead-up", "3 days")),
                item("overdue", JSONObject().put("Start", "2026-12-14").put("Deadline", 7)),
                item("done", JSONObject().put("Start", "2026-12-18").put("Deadline", 7).put("Status", "Done")),
                item("plain", JSONObject().put("Start", "2026-12-17")),
            ),
        )
        val zone = ZoneId.of("Europe/Copenhagen")
        val now = LocalDate.of(2026, 12, 16).atTime(12, 0).atZone(zone).toInstant()
        val listed = model.deadlines(now, zone)
        assertEquals(listOf("overdue", "aliased", "soon"), listed.map { it.item.fileId })
        assertEquals(listOf("2d late", "Tomorrow", "4d"), listed.map { it.state.countdown })
    }
    /**
     * A Bases calendar view: the widgets draw its own entries, then the brought-in birthdays (outside the Calendar
     * Folders, flagged, repeating yearly until a Date of Passing), a note shown twice kept where it first appears;
     * `events` stays the folders' notes, for the reminders.
     */
    @Test
    fun aViewShowsItsOwnEntriesThenTheBroughtInBirthdaysAndLeavesEventsAlone() {
        val calendarView = mapOf(
            "type" to "oxidian-calendar", "name" to "Calendar",
            "entryStyles" to listOf(mapOf("conditions" to emptyList<Any>(), "prefix" to "• ")),
        )
        val birthdaysView = mapOf(
            "type" to "oxidian-calendar-month", "name" to "Birthdays", "properties:start" to listOf("Date of Birth"),
            "repeatAll" to "Every year", "repeatUntil" to "note.Date of Passing",
            "entryStyles" to listOf(
                mapOf("conditions" to listOf(mapOf("property" to "note.Nationality", "operator" to "is", "value" to "Polish")), "icons" to listOf("🇵🇱", "cake"), "color" to "#c8102e"),
            ),
            "entryReminders" to listOf(mapOf("conditions" to emptyList<Any>(), "reminders" to listOf("1 day before at 09:00"))),
        )
        fun source(base: String, view: Map<String, Any?>, from: String?) =
            ViewSource(base, view["name"] as String, from, view, viewSubscription(mapOf("views" to listOf(view)), view["name"] as String, emptyMap(), null)!!)
        fun person(id: String, props: JSONObject) = JSONObject().put("fileId", id).put("path", "Info/People/$id.md").put("props", props)

        val folderItems = listOf(item("gym", JSONObject().put("Start", "2026-12-14T07:00").put("Repeat", "Every week")))
        val own = SourceItems(
            source(AUTO_BASE, calendarView, null),
            listOf(
                item("gym", JSONObject().put("Start", "2026-12-14T07:00").put("Repeat", "Every week")),
                person("Ada", JSONObject().put("Start", "2026-12-20")),
                // Handwriting and the Calendars note are never event lines, in a view as in the folders.
                item("ink", JSONObject().put("Start", "2026-12-20").put("Ink", true)),
                JSONObject().put("fileId", "cals").put("path", CALENDARS_PATH).put("props", JSONObject().put("Start", "2026-12-20")),
            ),
        )
        val brought = SourceItems(
            source("Info/People/Family.base", birthdaysView, "Family"),
            listOf(
                person("Ada", JSONObject().put("Date of Birth", "1950-12-21")),
                person("Jan", JSONObject().put("Date of Birth", "1940-12-22").put("Date of Passing", "2020-02-10").put("Nationality", "Polish")),
                person("Bo", JSONObject().put("Date of Birth", "1990-12-23").put("Nationality", "Polish")),
                person("Mei", JSONObject().put("Nationality", "Chinese")),
            ),
        )
        val model = CalendarModel.from(null, folderItems, listOf(own, brought))

        // The reminders' events: exactly what folder mode reads.
        assertEquals(CalendarModel.from(null, folderItems).events, model.events)
        // Own first, then brought-in; Ada once, as the view's own (not a birthday); Mei has no birthday.
        assertEquals(listOf("gym", "Ada", "Jan", "Bo"), model.shown.map { it.fileId })
        assertEquals(listOf("• gym", "• Ada", "🇵🇱 Jan", "🇵🇱 Bo"), model.shown.map { it.label })
        assertEquals(listOf(null, null, "Family", "Family"), model.shown.map { it.from })
        assertEquals(listOf(null, null, "Every year", "Every year"), model.shown.map { it.pattern })
        assertEquals("#c8102e", model.shown[3].color)

        // Jan's birthdays stopped at his passing; Bo's repeats every year.
        val zone = ZoneId.of("Europe/Copenhagen")
        val days = model.byDay(LocalDate.of(2026, 12, 21), LocalDate.of(2026, 12, 23), zone)
        assertEquals(listOf("Bo"), days[LocalDate.of(2026, 12, 23)].orEmpty().map { it.entry.fileId })
        assertNull(days[LocalDate.of(2026, 12, 22)])
        // Ada's own entry (Dec 20) is drawn, not her birthday on the 21st (a Monday: the gym only).
        assertEquals(listOf("gym"), days[LocalDate.of(2026, 12, 21)].orEmpty().map { it.entry.fileId })

        // The rule's reminders, for the reminder planner: for every birthday it matches, Ada's too, whom the widgets
        // draw as the view's own (Obsidian runs the brought-in calendar by itself, and rings hers).
        assertEquals(listOf("Ada" to false, "Jan" to true, "Bo" to true), model.ruleEntries.map { it.entry.fileId to it.shown })
        assertEquals(LocalDate.of(1950, 12, 21), model.ruleEntries[0].entry.event.start)
        assertEquals(listOf("1 day before at 09:00"), model.ruleEntries[0].reminders.map(::formatReminder))
        // The views it may say it rings: only those known to give it all their rules' reminders.
        assertEquals(emptyList<RuleView>(), model.ruleViews)
        assertEquals(listOf(RuleView("Info/People/Family.base", "Birthdays")), CalendarModel.from(null, folderItems, listOf(own, brought.copy(rulesCertain = true))).ruleViews)
    }

    @Test
    fun withoutAViewTheWidgetsDrawTheFolders() {
        val model = CalendarModel.from(null, listOf(item("gym", JSONObject().put("Start", "2026-12-14T07:00"))))
        assertEquals(model.events, model.shown)
        assertEquals("gym", model.shown.single().label)
        assertTrue(model.ruleEntries.isEmpty())
    }

    /** A widget lists entries starting at the same moment by their view's Sort (Priority high first), then by title. */
    @Test
    fun entriesAtTheSameMomentFollowTheViewsSort() {
        val view = mapOf("type" to "oxidian-calendar", "name" to "Plans", "sort" to listOf(mapOf("property" to "Priority", "direction" to "DESC")))
        val source = ViewSource(AUTO_BASE, "Plans", null, view, viewSubscription(mapOf("views" to listOf(view)), "Plans", emptyMap(), null)!!)
        val own = SourceItems(
            source,
            listOf(
                item("a", JSONObject().put("Start", "2026-12-15T09:00").put("Priority", 1)),
                item("b", JSONObject().put("Start", "2026-12-15T09:00").put("Priority", 3)),
                item("c", JSONObject().put("Start", "2026-12-15T09:00")),
                item("d", JSONObject().put("Start", "2026-12-15T08:00").put("Priority", 0)),
                item("e", JSONObject().put("Start", "2026-12-15T09:00").put("Priority", 3)),
            ),
        )
        val model = CalendarModel.from(null, emptyList(), listOf(own))
        val day = LocalDate.of(2026, 12, 15)
        // 08:00 first whatever its Priority; at 09:00 by Priority (3, 3 by title, 1), no Priority last.
        assertEquals(listOf("d", "b", "e", "a", "c"), model.byDay(day, day, ZoneId.of("Europe/Copenhagen"))[day].orEmpty().map { it.entry.fileId })
    }
}
