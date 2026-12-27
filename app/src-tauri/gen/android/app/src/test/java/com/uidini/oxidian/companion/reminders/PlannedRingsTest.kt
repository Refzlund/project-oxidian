package com.uidini.oxidian.companion.reminders

import com.uidini.oxidian.calendar.viewSubscription
import com.uidini.oxidian.companion.core.AUTO_BASE
import com.uidini.oxidian.companion.core.CalendarModel
import com.uidini.oxidian.companion.core.SourceItems
import com.uidini.oxidian.companion.core.ViewSource
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId

/** Which reminders the phone sets and shows: the notes' own, and those the reminder rules of its calendar give. */
class PlannedRingsTest {
    private val zone = ZoneId.of("Europe/Copenhagen")
    private val now = moment("2026-12-20T12:00")

    private fun moment(local: String): Instant = LocalDateTime.parse(local).atZone(zone).toInstant()

    private fun note(id: String, path: String, vararg props: Pair<String, Any>) =
        JSONObject().put("fileId", id).put("path", path).put("props", JSONObject().apply { props.forEach { (name, value) -> put(name, value) } })

    /** A note in the Calendar folder. */
    private fun event(id: String, vararg props: Pair<String, Any>) = note(id, "Calendar/$id.md", *props)

    /** A person's note, outside the Calendar folder. */
    private fun person(id: String, born: String) = note(id, "People/$id.md", "Date of Birth" to born)

    /** A calendar view whose rule gives every entry `reminders`, and its notes. */
    private fun view(items: List<JSONObject>, reminders: List<String>, name: String = "Birthdays", from: String? = null, options: Map<String, Any?> = BIRTHDAYS): SourceItems {
        val view = mapOf("type" to "oxidian-calendar", "name" to name, "entryReminders" to listOf(mapOf("conditions" to emptyList<Any>(), "reminders" to reminders))) + options
        val subscription = viewSubscription(mapOf("views" to listOf(view)), name, emptyMap(), null)!!
        return SourceItems(ViewSource(if (from == null) AUTO_BASE else "People/$from.base", name, from, view, subscription), items)
    }

    private fun plan(folder: List<JSONObject>, vararg views: SourceItems, at: Instant = now, rang: RangLog = RangLog(JSONObject())) =
        planRings(CalendarModel.from(null, folder, views.toList()), rang, at, zone)

    @Test
    fun aBirthdayRingsByTheRuleOfItsCalendarAndNotByTheDefaults() {
        val plan = plan(emptyList(), view(listOf(person("Bo", "1990-12-23")), listOf("1 day before at 09:00")))

        val ring = plan.future.single()
        assertEquals(moment("2026-12-22T09:00").toEpochMilli(), ring.at)
        assertEquals("Bo", ring.title)
        // A tap opens this year's birthday on the person's page.
        assertEquals("Bo" to "2026-12-23", ring.fileId to ring.original)
        assertEquals(true, ring.allDay)
    }

    @Test
    fun aBirthdayOutsideTheCalendarFolderHasNoRemindersOfItsOwn() {
        // No rule gives it any: the defaults ("On the day", say) are for the Calendar Folders' notes alone.
        val plan = plan(emptyList(), view(listOf(person("Bo", "1990-12-23")), emptyList()))
        assertEquals(emptyList<Ring>(), plan.future + plan.late)
    }

    @Test
    fun aNoteKeepsItsOwnRemindersBesideTheRules() {
        val party = event("party", "Start" to "2026-12-24", "Reminders" to JSONArray(listOf("2 days before at 08:00")))
        val plan = plan(listOf(party), view(listOf(party), listOf("1 day before at 09:00"), options = emptyMap()))
        assertEquals(listOf(moment("2026-12-22T08:00"), moment("2026-12-23T09:00")).map { it.toEpochMilli() }, plan.future.map { it.at })
    }

    @Test
    fun aReminderBothTheNoteAndARuleGiveRingsOnceAsTheNotesOwn() {
        val own = event("party", "Start" to "2026-12-24T10:00", "Reminders" to JSONArray(listOf("30 minutes before")))
        val alone = plan(listOf(own)).future.single()

        assertEquals(listOf(alone), plan(listOf(own), view(listOf(own), listOf("30 minutes before"), options = emptyMap())).future)
        // The same moment in other words, and by the rules of two calendars.
        val at = "On the day at 09:30"
        val twice = plan(listOf(own), view(listOf(own), listOf(at), "One", options = emptyMap()), view(listOf(own), listOf(at), "Two", "Two", emptyMap()))
        assertEquals(listOf(alone), twice.future)
    }

    @Test
    fun aReminderThatRangRingsNoSecondTimeAlsoWhenOnlyTheRuleIsLeft() {
        val own = event("party", "Start" to "2026-12-20T12:20", "Reminders" to JSONArray(listOf("30 minutes before")))
        val rule = view(listOf(own), listOf("30 minutes before"), options = emptyMap())
        val rang = RangLog(JSONObject())
        val late = plan(listOf(own), rule, rang = rang).late.single()
        assertEquals(moment("2026-12-20T11:50").toEpochMilli() to true, late.at to late.missed)
        assertEquals(true, rang.firstRing(late))

        assertEquals(emptyList<Ring>(), plan(listOf(own), rule, rang = rang).late)
        val without = event("party", "Start" to "2026-12-20T12:20", "Reminders" to JSONArray(listOf("None")))
        assertEquals(emptyList<Ring>(), plan(listOf(without), view(listOf(without), listOf("30 minutes before"), options = emptyMap()), rang = rang).late)
    }

    @Test
    fun manyBirthdaysDontPushOutAnOrdinaryEventThatComesSooner() {
        val birthdays = (1..150).map { person("P$it", "1990-12-27") }
        val soon = event("soon", "Start" to "2026-12-26T10:00", "Reminders" to JSONArray(listOf("10 minutes before")))
        val after = event("after", "Start" to "2026-12-30T10:00", "Reminders" to JSONArray(listOf("10 minutes before")))
        val plan = plan(listOf(after, soon), view(birthdays, listOf("On the day at 09:00")))

        assertEquals(ReminderPlanner.LIMIT, plan.future.size)
        assertEquals("soon", plan.future.first().fileId)
        // It reaches no further than the last one set, so Obsidian knows that the rest don't ring here.
        assertEquals(moment("2026-12-27T09:00").toEpochMilli(), plan.plannedUntil)
    }

    @Test
    fun remindersGivenTwiceTakeNoPlaceFromTheRest() {
        // 90 notes with a rule's copy of each, and one after them all: 91 rings, all planned.
        val notes = (1..90).map { event("n$it", "Start" to "2026-12-22T10:00", "Reminders" to JSONArray(listOf("10 minutes before"))) }
        val last = event("last", "Start" to "2026-12-23T10:00", "Reminders" to JSONArray(listOf("10 minutes before")))
        val plan = plan(notes + last, view(notes, listOf("10 minutes before"), options = emptyMap()))

        assertEquals(91, plan.future.size)
        assertEquals("last", plan.future.last().fileId)
        assertEquals(now.plusSeconds(14 * 86_400L).toEpochMilli(), plan.plannedUntil)
    }

    @Test
    fun twoHoursOfTheSameNoteAndDayHaveAnAlarmEach() {
        // The note's own date and the one the view reads differ in the hour alone.
        val note = event("both", "Start" to "2026-12-22T10:00", "Doors" to "2026-12-22T18:00", "Reminders" to JSONArray(listOf("30 minutes before")))
        val plan = plan(listOf(note), view(listOf(note), listOf("30 minutes before"), options = mapOf("properties:start" to listOf("Doors"))))

        assertEquals(listOf(moment("2026-12-22T09:30"), moment("2026-12-22T17:30")).map { it.toEpochMilli() }, plan.future.map { it.at })
        assertEquals(2, plan.future.map { it.code }.toSet().size)
        assertEquals(2, plan.future.map { it.key }.toSet().size)
    }

    @Test
    fun theLaterOfTwoHoursIsStillShownLateOnceTheEarlierRang() {
        // The earlier rang long ago; the phone was off when the later was due.
        val note = event("both", "Start" to "2026-12-20T10:00", "Doors" to "2026-12-20T12:20", "Reminders" to JSONArray(listOf("30 minutes before")))
        val rule = view(listOf(note), listOf("30 minutes before"), options = mapOf("properties:start" to listOf("Doors")))
        val rang = RangLog(JSONObject())
        val before = plan(listOf(note), rule, at = moment("2026-12-20T09:00"), rang = rang)
        assertEquals(2, before.future.size)
        rang.firstRing(before.future.first())

        val late = plan(listOf(note), rule, rang = rang).late.single()
        assertEquals(before.future.last().copy(missed = true), late)
        rang.firstRing(late)
        assertEquals(emptyList<Ring>(), plan(listOf(note), rule, rang = rang).late)
    }

    @Test
    fun aBroughtInRuleRingsForANoteTheViewShowsItselfAndATapOpensTheNoteAsShown() {
        // Ada has a lunch in the view's own calendar, and her birthday in the one it brings in.
        val ada = note("ada", "People/Ada.md", "Start" to "2026-12-21", "Date of Birth" to "1950-12-24")
        val plan = plan(emptyList(), view(listOf(ada), emptyList(), "Main", options = emptyMap()), view(listOf(ada), listOf("1 day before at 09:00"), from = "Family"))

        val ring = plan.future.single()
        assertEquals(moment("2026-12-23T09:00").toEpochMilli(), ring.at)
        assertEquals("the page has no birthday to open", null, ring.original)
    }

    companion object {
        /** A view of birthdays: an entry for each person, every year. */
        private val BIRTHDAYS = mapOf("properties:start" to listOf("Date of Birth"), "repeatAll" to "Every year")
    }
}
