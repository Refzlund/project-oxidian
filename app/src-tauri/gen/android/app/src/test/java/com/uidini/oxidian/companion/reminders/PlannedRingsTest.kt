package com.uidini.oxidian.companion.reminders

import com.uidini.oxidian.calendar.viewSubscription
import com.uidini.oxidian.companion.core.AUTO_BASE
import com.uidini.oxidian.companion.core.CalendarModel
import com.uidini.oxidian.companion.core.SourceItems
import com.uidini.oxidian.companion.core.Told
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

    /** By default nothing was set or told before: a phone's first planning. */
    private fun plan(
        folder: List<JSONObject>,
        vararg views: SourceItems,
        at: Instant = now,
        rang: RangLog = RangLog(JSONObject()),
        scheduled: List<Ring> = emptyList(),
        told: Told = Told.from(null),
    ) = planRings(CalendarModel.from(null, folder, views.toList()), rang, at, zone, scheduled, told)

    /** What the phone told: at `sent`, that it rings `views`' rules, and that it no longer rings those of `left`. */
    private fun told(vararg views: SourceItems, left: List<SourceItems> = emptyList(), sent: Instant = now) =
        Told(views.map { it.source.ruleView }.toSet(), left.map { it.source.ruleView }.toSet(), sent.toEpochMilli())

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

        val late = plan(listOf(note), rule, rang = rang, scheduled = before.future).late.single()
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

    // ── Handing over between Obsidian and the phone ──

    @Test
    fun aRulesReminderFromBeforeThePhoneRangItIsNotShownLate() {
        // Due 40 minutes ago, when Obsidian rang it: the app was updated since, or this calendar chosen.
        val rule = view(listOf(person("Bo", "1990-12-21")), listOf("1 day before at 11:20"))
        val first = plan(emptyList(), rule)
        assertEquals(emptyList<Ring>(), first.late)
        // It is given back to be recorded, so that it isn't shown once the phone has said that it rings the view.
        assertEquals(listOf(moment("2026-12-20T11:20").toEpochMilli()), first.past.map { it.at })
        // A note's own is, as ever.
        val own = event("own", "Start" to "2026-12-20T12:00", "Reminders" to JSONArray(listOf("40 minutes before")))
        assertEquals(listOf("own"), plan(listOf(own), rule).late.map { it.fileId })
    }

    @Test
    fun aRulesReminderThatWasThePhonesToRingIsShownLate() {
        val rule = view(listOf(person("Bo", "1990-12-21")), listOf("1 day before at 11:20"))
        // Obsidian kept quiet, and the birthday reached the phone just now.
        assertEquals(listOf(true), plan(emptyList(), rule, told = told(rule)).late.map { it.missed })
        // It was set, and the phone was off.
        val before = plan(emptyList(), rule, at = moment("2026-12-20T09:00"))
        assertEquals(listOf(true), plan(emptyList(), rule, scheduled = before.future).late.map { it.missed })
    }

    @Test
    fun aReminderThatWasSetIsShownLateAlsoAfterAFlight() {
        val rule = view(listOf(person("Bo", "1990-12-21")), listOf("1 day before at 09:00"))
        val before = plan(emptyList(), rule, at = moment("2026-12-20T08:30")).future
        val east = ZoneId.of("Europe/Helsinki")
        // 09:00 there was half an hour ago.
        val there = planRings(CalendarModel.from(null, emptyList(), listOf(rule)), RangLog(JSONObject()), moment("2026-12-20T08:30"), east, before, Told.from(null))
        assertEquals(listOf(moment("2026-12-20T08:00").toEpochMilli()), there.late.map { it.at })
    }

    @Test
    fun aViewObsidianIsQuietForRingsUntilItKnowsBetter() {
        val rule = view(listOf(person("Bo", "1990-12-23")), listOf("1 day before at 09:00")).copy(rulesCertain = true)
        val before = plan(emptyList(), rule, told = told(rule)).future
        // Another calendar was chosen, offline: the server still says that this phone rings it.
        assertEquals(before, plan(emptyList(), scheduled = before, told = told(rule)).future)
        // Also when its time comes with the phone off.
        assertEquals(before.map { it.copy(missed = true) }, plan(emptyList(), at = moment("2026-12-22T09:30"), scheduled = before, told = told(rule)).late)
        // The server knows: Obsidian rings it, but for the first minutes.
        assertEquals(emptyList<Ring>(), plan(emptyList(), scheduled = before, told = told(left = listOf(rule))).future)
        assertEquals(before, plan(emptyList(), scheduled = before, told = told(left = listOf(rule), sent = moment("2026-12-22T08:56"))).future)
        // Never told of, it was Obsidian's all along.
        assertEquals(emptyList<Ring>(), plan(emptyList(), scheduled = before).future)
    }

    @Test
    fun aBirthdayTakenOutOfAViewThePhoneIsSureOfRingsNoMore() {
        val rule = view(listOf(person("Bo", "1990-12-23")), listOf("1 day before at 09:00")).copy(rulesCertain = true)
        val before = plan(emptyList(), rule, told = told(rule)).future
        assertEquals(emptyList<Ring>(), plan(emptyList(), rule.copy(items = emptyList()), scheduled = before, told = told(rule)).future)
        // Not sure of it, its rule names another hour: both, as nobody knows which Obsidian keeps quiet for.
        val moved = view(listOf(person("Bo", "1990-12-23")), listOf("1 day before at 10:00"))
        assertEquals(
            listOf(moment("2026-12-22T09:00"), moment("2026-12-22T10:00")).map { it.toEpochMilli() },
            plan(emptyList(), moved, scheduled = before, told = told(rule)).future.map { it.at },
        )
        assertEquals(before, plan(emptyList(), rule.copy(rulesCertain = false), scheduled = before, told = told(rule)).future)
    }

    @Test
    fun aStoredRingKeepsTheViewsThatGiveIt() {
        val note = person("Bo", "1990-12-23")
        val at = listOf("1 day before at 09:00")
        val ring = plan(emptyList(), view(listOf(note), at), view(listOf(note), at, from = "Family")).future.single()
        assertEquals(listOf(AUTO_BASE, "People/Family.base"), ring.ruledBy.map { it.base })
        assertEquals(ring, Ring.from(ring.toJson().toString()))
        // One set by an app before this has none.
        assertEquals(emptyList<Any>(), Ring.from(ring.toJson().apply { remove("ruledBy") })!!.ruledBy)
    }

    companion object {
        /** A view of birthdays: an entry for each person, every year. */
        private val BIRTHDAYS = mapOf("properties:start" to listOf("Date of Birth"), "repeatAll" to "Every year")
    }
}
