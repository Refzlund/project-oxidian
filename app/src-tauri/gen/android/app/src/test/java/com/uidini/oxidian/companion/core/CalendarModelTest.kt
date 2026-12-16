package com.uidini.oxidian.companion.core

import com.uidini.oxidian.calendar.DEFAULT_COLOR
import com.uidini.oxidian.calendar.colorFor
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
}
