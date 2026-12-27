package com.uidini.oxidian.companion.core

import com.uidini.oxidian.calendar.CalendarMode
import com.uidini.oxidian.calendar.readCalendarSettings
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Which Bases calendar view the phone shows (Prefs.calendar), what it subscribes to, and what it says it can't
 * do (CalendarViews.kt). The bases are as the server sends them: each `.base` file's YAML as JSON.
 */
class CalendarViewsTest {
    private val settings = readCalendarSettings(null)

    private fun base(path: String, props: JSONObject) = JSONObject().put("fileId", path).put("path", path).put("props", props)

    private val calendarBase = base(
        AUTO_BASE,
        JSONObject().put("filters", JSONObject().put("and", JSONArray(listOf("file.inFolder(\"Calendar\")")))).put(
            "views",
            JSONArray(
                listOf(
                    JSONObject().put("type", "table").put("name", "Table"),
                    JSONObject().put("type", "oxidian-calendar").put("name", "Calendar").put("weekNumbers", false).put("firstHour", 9)
                        // Birthdays twice (a path, then a link) and the view itself: each subscribed to once.
                        .put("bringIn", JSONArray(listOf("Info/People/Family.base#Birthdays", "[[Gone]]", "Info/People/Family.base#Overview", "[[Family]]#Nope", "[[Family]]#Birthdays", "Calendar/Calendar.base#Calendar"))),
                    JSONObject().put("type", "oxidian-calendar-week").put("name", "Today").put("days", 1),
                ),
            ),
        ),
    )

    private val familyBase = base(
        "Info/People/Family.base",
        JSONObject().put(
            "views",
            JSONArray(
                listOf(
                    JSONObject().put("type", "table").put("name", "Overview"),
                    JSONObject().put("type", "oxidian-calendar-month").put("name", "Birthdays").put("properties:start", JSONArray(listOf("Date of Birth")))
                        .put("repeatAll", "Every year").put("repeatUntil", "note.Date of Passing")
                        .put("entryReminders", JSONArray(listOf(JSONObject().put("conditions", JSONArray(listOf(JSONObject().put("property", "formula.age").put("operator", "is not empty")))).put("reminders", JSONArray(listOf("On the day at 08:00")))))),
                ),
            ),
        ),
    )

    private val bases = listOf(calendarBase, familyBase)

    @Test
    fun autoShowsTheFirstCalendarViewOfCalendarBaseAndBringsInWhatItCan() {
        val plan = CalendarViews.plan(CalendarPref.Auto, bases, settings)
        val shown = plan.shown!!
        assertEquals("Calendar", shown.view)
        assertEquals(false, shown.options.weekNumbers)
        assertEquals(9, shown.options.firstHour)
        assertEquals(listOf(null, "Family"), shown.sources.map { it.from })
        assertEquals(listOf("Calendar", "Birthdays"), shown.sources.map { it.view })
        assertEquals(
            listOf(
                "Couldn't bring in Gone: the phone can't see it (is it shared with you?).",
                "Couldn't bring in Family › Overview: only a Calendar view can be brought in.",
                "Couldn't bring in Family: it has no view called Nope.",
            ),
            plan.warnings.map { it.text },
        )
        // Every calendar view, by base path; an old Week view with one day opens on Day.
        assertEquals(
            listOf("Calendar/Calendar.base#Calendar" to CalendarMode.MONTH, "Calendar/Calendar.base#Today" to CalendarMode.DAY, "Info/People/Family.base#Birthdays" to CalendarMode.MONTH),
            plan.choices.map { "${it.base}#${it.view}" to it.mode },
        )
        assertEquals(listOf(false, false, true), plan.choices.map { it.hasReminderRules })
    }

    @Test
    fun foldersAMissingViewAndAnOldServerShowTheCalendarFolders() {
        assertNull(CalendarViews.plan(CalendarPref.Folders, bases, settings).shown)
        // `auto` without a Calendar.base: the folders, nothing to say.
        val none = CalendarViews.plan(CalendarPref.Auto, listOf(familyBase), settings)
        assertNull(none.shown)
        assertTrue(none.warnings.isEmpty())
        // A chosen view that's gone (or can't be seen) says so.
        val gone = CalendarViews.plan(CalendarPref.View("Info/People/Family.base", "Gone"), bases, settings)
        assertNull(gone.shown)
        assertEquals(listOf("missing"), gone.warnings.map { it.kind })
        val table = CalendarViews.plan(CalendarPref.View("Info/People/Family.base", "Overview"), bases, settings)
        assertNull("a table is no calendar", table.shown)
        // A server before views sends the bases without their properties.
        val old = listOf(base(AUTO_BASE, JSONObject()), base("Info/People/Family.base", JSONObject()))
        val oldPlan = CalendarViews.plan(CalendarPref.Auto, old, settings)
        assertNull(oldPlan.shown)
        assertEquals(listOf("old-server"), oldPlan.warnings.map { it.kind })
    }

    @Test
    fun aChosenViewIsShownWithItsOwnOptions() {
        val plan = CalendarViews.plan(CalendarPref.View("Info/People/Family.base", "Birthdays"), bases, settings)
        val shown = plan.shown!!
        assertEquals("Birthdays", shown.view)
        assertEquals(listOf(null as String?), shown.sources.map { it.from })
        assertTrue(shown.sources[0].subscription.repeatsAll)
    }

    /** A stored answer from a server that runs views: it always carries `skipped`, maybe empty. */
    private fun record(vararg items: JSONObject, skipped: List<String> = emptyList()) =
        JSONObject().put("spec", JSONObject()).put("items", JSONArray(items.toList())).put(SKIPPED_KEY, JSONArray(skipped))

    @Test
    fun resolvingReadsTheStoredAnswersAndTheirWarnings() {
        val plan = CalendarViews.plan(CalendarPref.Auto, bases, settings)
        val (own, birthdays) = plan.shown!!.sources
        val note = JSONObject().put("fileId", "a").put("path", "Calendar/A.md").put("props", JSONObject().put("Start", "2026-12-18"))
        // A server before 0.1.36: the formula the reminder rule reads isn't in its notes' properties.
        val ada = JSONObject().put("fileId", "b").put("path", "Info/People/Ada.md").put("props", JSONObject().put("Date of Birth", "1815-12-10"))
        val records = mapOf(
            // The same part skipped in both: one line.
            own.subId to record(note, skipped = listOf("file.fullname == \"Ada.md\"")),
            birthdays.subId to record(ada, skipped = listOf("file.fullname == \"Ada.md\"")),
        )
        val resolved = CalendarViews.resolve(plan, records::get)
        assertEquals(2, resolved.sources.size)
        assertEquals(listOf("a"), resolved.sources[0].items.map { it.getString("fileId") })
        val lines = resolved.warnings.filter { it.kind != "missing" }
        assertEquals(
            listOf(
                "skipped" to "The phone can't apply «file.fullname == \"Ada.md\"»; it may show more.",
                "unsupported" to "The phone can't read «formula.age», so the rules, colours and sorting that use it act as if it were empty.",
            ),
            lines.map { it.kind to it.text },
        )
        // The snapshot's shape (contract.ts `CalendarView`).
        val json = CalendarViews.toJson(resolved) { it }
        assertEquals("auto", json.get("pref"))
        val shown = json.getJSONObject("shown")
        assertEquals("month", shown.getString("mode"))
        assertEquals(JSONObject.NULL, shown.get("days"))
        assertEquals("Family", shown.getJSONArray("sources").getJSONObject(1).getString("from"))
        assertEquals("Birthdays", shown.getJSONArray("sources").getJSONObject(1).getJSONObject("options").getString("name"))
    }

    /**
     * Server 0.1.36+ works out the base's formulas the view reads (`formula.X` in every note's properties, null where it
     * can't, then named in `skipped`): no line when answered, its own line when not for some notes.
     */
    @Test
    fun aFormulaTheServerAnswersSaysNothingAndOneItCouldntWorkOutSaysSo() {
        val plan = CalendarViews.plan(CalendarPref.View("Info/People/Family.base", "Birthdays"), bases, settings)
        val birthdays = plan.shown!!.sources.single()
        assertEquals(listOf("formula.age"), birthdays.subscription.formulas)
        assertTrue(birthdays.spec("UTC").getJSONArray("props").toString().contains("formula.age"))
        fun person(age: Any?) = JSONObject().put("fileId", "a").put("path", "Info/People/Ada.md")
            .put("props", JSONObject().put("Date of Birth", "1815-12-10").put("formula.age", age ?: JSONObject.NULL))
        fun lines(vararg items: JSONObject, skipped: List<String> = emptyList()) =
            CalendarViews.resolve(plan, mapOf(birthdays.subId to record(*items, skipped = skipped))::get).warnings.map { it.kind to it.text }

        assertEquals(emptyList<Pair<String, String>>(), lines(person(36)))
        assertEquals(
            listOf("unsupported" to "The server couldn't work out «formula.age» as Obsidian would for some notes, so the rules, colours and sorting that use it act as if it were empty for them."),
            lines(person(36), person(null), skipped = listOf("formula.age")),
        )
        // No notes tell nothing either way.
        assertEquals(emptyList<Pair<String, String>>(), lines())
    }

    /**
     * A server before `unread` listed every property of a note it couldn't read yet in `skipped`: those say nothing
     * (a line per property otherwise). The count it sends instead is one line per view; none when 0 or absent.
     */
    @Test
    fun theNotesTheServerCouldntReadYetAreOneLinePerViewAndPropertyNamesInSkippedSayNothing() {
        val plan = CalendarViews.plan(CalendarPref.Auto, bases, settings)
        val (own, birthdays) = plan.shown!!.sources
        val note = JSONObject().put("fileId", "a").put("path", "Calendar/A.md").put("props", JSONObject().put("Start", "2026-12-18"))
        // As registered: `Start` is both a filter part and a property asked for; `Title` and `Group` only properties.
        val spec = JSONObject()
            .put("filter", JSONObject().put("and", JSONArray(listOf(JSONObject().put("and", JSONArray(listOf("file.inFolder(\"Calendar\")"))), "Start"))))
            .put("props", JSONArray(listOf("Start", "Title", "Group")))
        val ownRecord = record(note, skipped = listOf("Title", "Group", "Start", "file.fullname == \"Ada.md\"", "formula.age")).put("spec", spec).put(UNREAD_KEY, 3)
        assertEquals(listOf("Start", "file.fullname == \"Ada.md\"", "formula.age"), CalendarViews.skippedParts(ownRecord))
        val lines = CalendarViews.resolve(plan, mapOf(own.subId to ownRecord, birthdays.subId to record().put(UNREAD_KEY, 1))::get)
            .warnings.filter { it.kind != "missing" }.map { it.kind to it.text }
        assertEquals(
            listOf(
                "skipped" to "The phone can't apply «Start»; it may show more.",
                "skipped" to "The phone can't apply «file.fullname == \"Ada.md\"»; it may show more.",
                "skipped" to "The phone can't apply «formula.age»; it may show more.",
                "skipped" to "3 notes couldn't be read yet; the phone may show more.",
                "skipped" to "1 note in Family couldn't be read yet; the phone may show more.",
            ),
            lines,
        )
        // None: 0, or no count at all (a server before it).
        for (stored in listOf(record(note).put(UNREAD_KEY, 0), record(note))) {
            val quiet = CalendarViews.resolve(plan, mapOf(own.subId to stored, birthdays.subId to record())::get).warnings.filter { it.kind != "missing" }
            assertEquals(emptyList<ViewWarning>(), quiet)
        }
    }

    @Test
    fun theViewIsShownOnlyOnceItsNotesAreStoredAndNotRefused() {
        val plan = CalendarViews.plan(CalendarPref.Auto, bases, settings)
        val (own, birthdays) = plan.shown!!.sources
        // Not fetched yet (just chosen, offline): the folders, no line.
        val unfetched = CalendarViews.resolve(plan) { null }
        assertNull(unfetched.shown)
        assertTrue(unfetched.sources.isEmpty())
        // Refused: the folders, with a line naming why; "update the server" only for a server before views.
        val refused = CalendarViews.resolve(plan, mapOf(own.subId to JSONObject().put(REFUSED_KEY, "bad-request"))::get)
        assertNull(refused.shown)
        assertTrue(refused.warnings.none { it.kind == "old-server" })
        assertTrue(refused.warnings.any { it.text == "The phone couldn't load Calendar/Calendar.base › Calendar (the server refused its filter), so it shows the Calendar Folders." })
        val full = CalendarViews.resolve(plan, mapOf(own.subId to record(), birthdays.subId to JSONObject().put(REFUSED_KEY, "too-large"))::get)
        assertEquals(listOf(own.subId), full.sources.map { it.source.subId })
        assertTrue(full.warnings.any { it.text == "Couldn't bring in Family › Birthdays: this phone already has the server's 50 subscriptions." })
        // An answer without `skipped`: a server before views ran the filter strictly. The folders, with a line.
        val strict = CalendarViews.resolve(plan, mapOf(own.subId to JSONObject().put("spec", JSONObject()).put("items", JSONArray()))::get)
        assertNull(strict.shown)
        assertEquals(listOf("old-server"), strict.warnings.filter { it.kind != "missing" }.map { it.kind })
        // A brought-in calendar refused is left out, with a line; the view's own notes still show.
        val partly = CalendarViews.resolve(plan, mapOf(own.subId to record(), birthdays.subId to JSONObject().put(REFUSED_KEY, "bad-request"))::get)
        assertEquals(listOf(own.subId), partly.sources.map { it.source.subId })
        assertTrue(partly.warnings.any { it.text.startsWith("Couldn't bring in Family › Birthdays") })
    }

    // ── Whose reminder rules the phone may say it rings ──

    /** A base of birthdays with a reminder rule, its options changed or added to, and the one view's source and plan. */
    private fun birthdays(vararg options: Pair<String, Any>, conditions: List<JSONObject> = emptyList(), filters: String? = null, baseFilters: Any? = null): Pair<ViewPlan, ViewSource> {
        val view = JSONObject().put("type", "oxidian-calendar").put("name", "Birthdays").put("properties:start", JSONArray(listOf("Date of Birth")))
            .put("repeatAll", "Every year")
            .put("entryReminders", JSONArray(listOf(JSONObject().put("conditions", JSONArray(conditions)).put("reminders", JSONArray(listOf("1 day before at 09:00"))))))
        filters?.let { view.put("filters", JSONObject().put("and", JSONArray(listOf(it)))) }
        for ((key, value) in options) view.put(key, value)
        val plan = CalendarViews.plan(CalendarPref.View("Family.base", "Birthdays"), listOf(base("Family.base", JSONObject().put("views", JSONArray(listOf(view))).putOpt("filters", baseFilters))), settings)
        return plan to plan.shown!!.sources.single()
    }

    private val bo = JSONObject().put("fileId", "bo").put("path", "People/Bo.md").put("props", JSONObject().put("Date of Birth", "1990-12-23"))

    /** An answer stored for what the source asks now (read back from disk, as `Core` does). */
    private fun answered(source: ViewSource, vararg items: JSONObject, skipped: List<String> = emptyList()) =
        record(*items, skipped = skipped).put("spec", JSONObject(source.spec("Europe/Copenhagen", text = false, textHash = true).toString()))

    private fun certain(plan: ViewPlan, source: ViewSource, stored: JSONObject): Boolean =
        CalendarViews.resolve(plan, mapOf(source.subId to stored)::get).sources.single().rulesCertain

    private fun condition(property: String) = JSONObject().put("property", property).put("operator", "is not empty")

    @Test
    fun aViewsRulesAreCertainOnceItsNotesAreAnsweredInFull() {
        val (plan, source) = birthdays(conditions = listOf(condition("note.Nationality"), condition("file.name")))
        assertTrue(certain(plan, source, answered(source, bo)))
        // A filter part the server skipped only shows more notes: none of Obsidian's is missed.
        assertTrue(certain(plan, source, answered(source, bo, skipped = listOf("file.fullname == \"Bo.md\""))))
        // Nor does a sort by what the phone can't read lose any.
        val (sortedPlan, sorted) = birthdays("sort" to JSONArray(listOf(JSONObject().put("property", "file.mtime").put("direction", "ASC"))))
        assertTrue(certain(sortedPlan, sorted, answered(sorted, bo)))
    }

    @Test
    fun aViewWithoutRulesThatRemindIsNotNamed() {
        val (plan, source) = birthdays("entryReminders" to JSONArray())
        assertFalse(certain(plan, source, answered(source, bo)))
        val (emptyPlan, empty) = birthdays("entryReminders" to JSONArray(listOf(JSONObject().put("reminders", JSONArray()))))
        assertFalse(certain(emptyPlan, empty, answered(empty, bo)))
    }

    @Test
    fun rulesThatCouldMissAReminderAreNotCertain() {
        val (plan, source) = birthdays()
        // Notes the server couldn't read yet: a birthday may be among them.
        assertFalse(certain(plan, source, answered(source, bo).put(UNREAD_KEY, 1)))
        // The notes are those of the view as it was before its base changed; or nobody knows of which.
        val (_, before) = birthdays(filters = "Family == true")
        assertFalse(certain(plan, source, answered(before, bo)))
        val (_, otherStart) = birthdays("properties:start" to JSONArray(listOf("Born")))
        assertFalse(certain(plan, source, answered(otherStart, bo)))
        assertFalse(certain(plan, source, record(bo)))

        // A rule compares what the phone can't read, or a formula: it may go by the date, and the phone can't tell.
        val (mtimePlan, mtime) = birthdays(conditions = listOf(condition("file.mtime")))
        assertFalse(certain(mtimePlan, mtime, answered(mtime, bo)))
        val (agePlan, age) = birthdays(conditions = listOf(condition("formula.age")))
        val withAge = JSONObject(bo.toString()).apply { getJSONObject("props").put("formula.age", 36) }
        assertFalse(certain(agePlan, age, answered(age, bo)))
        assertFalse(certain(agePlan, age, answered(age, withAge)))

        // More properties than the server answers.
        val (manyPlan, many) = birthdays(conditions = (1..60).map { condition("note.P$it") })
        assertFalse(certain(manyPlan, many, answered(many, bo)))
    }

    @Test
    fun anOrdinaryCalendarsRulesAreCertain() {
        // Nothing repeated for it and no Limit: the phone asks for a window of dates, which is none of the view's own filter.
        val (plan, source) = birthdays("repeatAll" to "", filters = "file.inFolder(\"Calendar\")")
        assertTrue(source.spec("UTC").getJSONObject("filter").toString().contains("today()"))
        assertTrue(certain(plan, source, answered(source, bo)))
    }

    @Test
    fun aFilterThatGoesByTheDateIsNotCertain() {
        // Its notes are those of the last fetch: another day has others.
        for (filter in listOf("date(Start) == today()", "file.mtime > now () - \"7d\"", "formula.isDue", "note.Start.isEmpty() || TODAY() > date(Start)")) {
            val (plan, source) = birthdays(filters = filter)
            assertFalse(filter, certain(plan, source, answered(source, bo)))
        }
        // Neither a property nor a folder that is called so.
        for (filter in listOf("today == true", "file.inFolder(\"What I know\")", "Formulas == 1")) {
            val (plan, source) = birthdays(filters = filter)
            assertTrue(filter, certain(plan, source, answered(source, bo)))
        }
    }

    @Test
    fun aFilterThatGoesByOtherNotesIsNotCertain() {
        // Another note may change, and the birthday's own tells nothing of it.
        val reading = listOf("Group.asFile().properties.Kind == \"family\"", "file(\"Family\").tags.contains(\"on\")", "link(Group).asFile ().hasTag(\"family\")", "(Group.asFile)().hasTag(\"family\")")
        // Nor of a note that is made or moved, so that a link leads there from then on.
        val linking = listOf(
            "Group == link(\"Family\")", "Group != \"[[Family]]\"", "[Group].contains(Link (\"Groups/Family\"))", "Group.linksTo(this)",
            "file.hasLink(\"Family\")", "file.links.contains(Group)", "file . embeds.contains(Group)", "file[\"links\"].contains(Group)",
        )
        for (filter in reading + linking) {
            val (plan, source) = birthdays(filters = filter)
            assertFalse(filter, certain(plan, source, answered(source, bo)))
        }
        // For the whole base, and deep inside.
        val deep = JSONObject().put("or", JSONArray(listOf("Family == true", JSONObject().put("not", JSONArray(listOf("file.hasLink(\"Family\")"))))))
        for (filter in listOf(linking.first(), deep)) {
            val (plan, source) = birthdays(baseFilters = filter)
            assertFalse(filter.toString(), certain(plan, source, answered(source, bo)))
        }
        // The note's own file, and names that only look like it.
        for (filter in listOf("file.hasTag(\"family\")", "file.hasProperty(\"links\")", "Profile == 1", "link == true", "file.inFolder(\"My links\")")) {
            val (plan, source) = birthdays(filters = filter)
            assertTrue(filter, certain(plan, source, answered(source, bo)))
        }
    }

    @Test
    fun aLimitThatLeavesNotesOutIsNotCertain() {
        fun person(id: String) = JSONObject(bo.toString()).put("fileId", id).put("path", "People/$id.md")
        val (plan, source) = birthdays("limit" to 2)
        assertTrue(certain(plan, source, answered(source, person("a"), person("b"))))
        // Of notes its Sort finds equal, Obsidian may keep others.
        assertFalse(certain(plan, source, answered(source, person("a"), person("b"), person("c"))))
    }

    @Test
    fun rulesOfACalendarThatIsntShownAreNotRung() {
        // Refused, the phone shows the Calendar Folders: nothing of the view rings, and none is named.
        val (plan, source) = birthdays()
        val resolved = CalendarViews.resolve(plan, mapOf(source.subId to JSONObject().put(REFUSED_KEY, "bad-request"))::get)
        val model = CalendarModel.from(null, emptyList(), resolved.sources)
        assertTrue(model.ruleEntries.isEmpty() && model.ruleViews.isEmpty())
        val shown = CalendarModel.from(null, emptyList(), CalendarViews.resolve(plan, mapOf(source.subId to answered(source, bo))::get).sources)
        assertEquals(listOf(RuleView("Family.base", "Birthdays")), shown.ruleViews)
    }
}
