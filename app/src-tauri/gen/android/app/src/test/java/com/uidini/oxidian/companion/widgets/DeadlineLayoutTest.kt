package com.uidini.oxidian.companion.widgets

import androidx.compose.ui.graphics.Color
import com.uidini.oxidian.calendar.ListedDeadline
import com.uidini.oxidian.companion.core.CalendarEntry
import com.uidini.oxidian.companion.core.CalendarModel
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * The deadline widgets' decisions (DeadlineLayout.kt): which deadlines show and in what order, their fill and
 * colours, the list widget's section and its "+N more", the due-day countdowns, and the strip's bars or rings.
 */
class DeadlineLayoutTest {
    private val zone = ZoneId.of("Europe/Copenhagen")
    private val today = LocalDate.of(2026, 12, 16)
    private val now: Instant = today.atTime(12, 0).atZone(zone).toInstant()

    /** @description A calendar item as the subscription stores it. */
    private fun item(id: String, props: JSONObject) =
        JSONObject().put("fileId", id).put("path", "Calendar/$id.md").put("props", props)

    /** @description An all-day deadline due `inDays` from today, present `lead` days before. */
    private fun due(id: String, inDays: Long, lead: Int, color: String = "4fc3f7") =
        item(id, JSONObject().put("Start", "${today.plusDays(inDays)}").put("Deadline", lead).put("Color", color))

    /** @description The present deadlines of a calendar made of `items`, as the widgets get them. */
    private fun listed(vararg items: JSONObject): List<ListedDeadline<CalendarEntry>> =
        CalendarModel.from(null, items.toList()).deadlines(now, zone)

    /** The five of the design: overdue, 2, 5, 14 and 16 days. */
    private val five = listed(
        due("borger", 16, 22), due("ips", 14, 16), due("insurance", -2, 12), due("gifts", 2, 17), due("dinero", 5, 14),
    )

    /** @description A drawn deadline with only what the layout reads filled in. */
    private fun shown(id: String, overdue: Boolean = false) = DeadlineShown(
        fileId = id, original = null, originalDay = today, due = today, title = id, countdown = if (overdue) "2d late" else "3d",
        daysLeft = if (overdue) -2 else 3, overdue = overdue, identity = Color.Blue, accent = Color.Blue, fill = 0.5f,
    )

    private fun ids(list: List<DeadlineShown>) = list.map { it.fileId }

    @Test
    fun `a tap selects a deadline, and a tap on the selected one opens it`() {
        assertEquals(DeadlineTap.Select("gifts"), deadlineTap("gifts", null, selected = null))
        assertEquals(DeadlineTap.Select("gifts"), deadlineTap("gifts", null, selected = "dinero"))
        assertEquals(DeadlineTap.Open("gifts", null), deadlineTap("gifts", null, selected = "gifts"))
        // A repeating entry opens on its due repetition.
        assertEquals(DeadlineTap.Open("weekly", "2026-12-18"), deadlineTap("weekly", "2026-12-18", selected = "weekly"))
    }

    @Test
    fun `a list widget's or strip's selection lapses once its second tap is due no more`() {
        val at = 1_000_000L
        assertEquals("gifts", passingSelection("gifts", at, at))
        assertEquals("gifts", passingSelection("gifts", at, at + SELECTION_LASTS_MS - 1))
        // The boundary: at exactly the wait it's gone, so a tap selects again rather than opening.
        assertNull(passingSelection("gifts", at, at + SELECTION_LASTS_MS))
        assertNull(passingSelection(null, at, at))
        // No time stored (a widget selected before 0.1.9), or a clock set back: not selected.
        assertNull(passingSelection("gifts", null, at))
        assertNull(passingSelection("gifts", at, at - 1))
    }

    @Test
    fun `overdue comes first, then by due date, and without overdueFirst it's by due date only`() {
        assertEquals(listOf("insurance", "gifts", "dinero", "ips", "borger"), ids(pickDeadlines(five, DeadlineOptions())))
        // A deadline due later today sorts before one due tomorrow, and an overdue one by its (past) due date.
        assertEquals(listOf("insurance", "gifts", "dinero", "ips", "borger"), ids(pickDeadlines(five.reversed(), DeadlineOptions(overdueFirst = false))))
        val timed = listed(
            item("late", JSONObject().put("Start", "${today.minusDays(1)}").put("Deadline", 3)),
            item("tonight", JSONObject().put("Start", "${today}T20:00").put("Deadline", 3)),
            item("tomorrow", JSONObject().put("Start", "${today.plusDays(1)}").put("Deadline", 3)),
        )
        assertEquals(listOf("late", "tonight", "tomorrow"), ids(pickDeadlines(timed.reversed(), DeadlineOptions(overdueFirst = false))))
        assertEquals(listOf("late", "tonight", "tomorrow"), ids(pickDeadlines(timed.reversed(), DeadlineOptions())))
    }

    @Test
    fun `overdueFirst lifts an overdue deadline above one due earlier`() {
        // A running entry with an End ("Now") is due at its start, two days ago: earlier than yesterday's overdue one.
        val both = listed(
            item("running", JSONObject().put("Start", "${today.minusDays(2)}T09:00").put("End", "${today.plusDays(1)}T09:00").put("Deadline", 7)),
            item("late", JSONObject().put("Start", "${today.minusDays(1)}").put("Deadline", 3)),
        )
        assertEquals(listOf("late", "running"), ids(pickDeadlines(both, DeadlineOptions(overdueFirst = true))))
        assertEquals(listOf("running", "late"), ids(pickDeadlines(both, DeadlineOptions(overdueFirst = false))))
        assertEquals("Now", pickDeadlines(both, DeadlineOptions()).last().countdown)
    }

    @Test
    fun `within keeps deadlines due within N days, and overdue ones always`() {
        assertEquals(listOf("insurance", "gifts", "dinero"), ids(pickDeadlines(five, DeadlineOptions(within = 5))))
        // The boundary: due in exactly `within` days is in, one more is out.
        assertEquals(listOf("insurance", "gifts", "dinero", "ips"), ids(pickDeadlines(five, DeadlineOptions(within = 14))))
        assertEquals(listOf("insurance"), ids(pickDeadlines(five, DeadlineOptions(within = 1))))
    }

    @Test
    fun `the fill is the share used, or with timeUsed off the share left`() {
        assertEquals(0.25f, deadlineFill(0.25, timeUsed = true), 1e-6f)
        assertEquals(0.75f, deadlineFill(0.25, timeUsed = false), 1e-6f)
        assertEquals(1f, deadlineFill(1.4, timeUsed = true), 1e-6f)
        assertEquals(0f, deadlineFill(1.0, timeUsed = false), 1e-6f)
        val gifts = pickDeadlines(five, DeadlineOptions()).first { it.fileId == "gifts" }
        // Present 17 days before it's due (midnight starting its day, 1.5 days from noon today): 15.5 of 17 used.
        assertEquals(15.5f / 17f, gifts.fill, 1e-3f)
        assertEquals(1f - 15.5f / 17f, pickDeadlines(five, DeadlineOptions(timeUsed = false)).first { it.fileId == "gifts" }.fill, 1e-3f)
    }

    @Test
    fun `the accent is the urgency colour, the text colour when far, or the identity without urgency`() {
        val byId = pickDeadlines(five, DeadlineOptions()).associateBy { it.fileId }
        assertEquals(calendarColor("#ff8a4c"), byId.getValue("gifts").accent)
        assertEquals(calendarColor("#f5b14c"), byId.getValue("dinero").accent)
        assertEquals(WidgetColors.text, byId.getValue("ips").accent)
        assertEquals(calendarColor("#ff4d5e"), byId.getValue("insurance").accent)
        val plain = pickDeadlines(five, DeadlineOptions(urgency = false)).associateBy { it.fileId }
        assertEquals(calendarColor("4fc3f7"), plain.getValue("gifts").accent)
        assertEquals(calendarColor("4fc3f7"), plain.getValue("insurance").accent)
    }

    @Test
    fun `overdue keeps its identity colour and is flagged for the pill`() {
        val late = pickDeadlines(listed(due("late", -2, 7, color = "b388ff")), DeadlineOptions()).single()
        assertTrue(late.overdue)
        assertEquals(calendarColor("b388ff"), late.identity)
        assertEquals("2d late", late.countdown)
        assertEquals("2d!", ringLabel(late))
        assertEquals("Tomorrow", ringLabel(pickDeadlines(listed(due("t", 1, 7)), DeadlineOptions()).single()))
    }

    @Test
    fun `a repeating deadline opens its due repetition, a one-off opens with no day`() {
        val weekly = listed(item("weekly", JSONObject().put("Start", "2026-12-04").put("Repeat", "every week").put("Deadline", 3)))
        val d = pickDeadlines(weekly, DeadlineOptions()).single()
        assertEquals("2026-12-18", d.original)
        assertEquals(LocalDate.of(2026, 12, 18), d.due)
        assertNull(pickDeadlines(listed(due("once", 3, 7)), DeadlineOptions()).single().original)
    }

    @Test
    fun `the section shows the top max as bars and folds the rest`() {
        val all = pickDeadlines(five, DeadlineOptions())
        val bars = deadlineSection(all, DeadlineOptions(max = 3), ringRoom = 5)!!
        assertFalse(bars.rings)
        assertEquals(listOf("insurance", "gifts", "dinero"), ids(bars.shown))
        assertEquals(listOf("ips", "borger"), ids(bars.folded))
        assertEquals(6, sectionRowCount(bars))
        assertEquals("+2 more · ips · borger", moreLine(bars.folded))
        assertNull(moreLine(deadlineSection(all, DeadlineOptions(max = 5), 5)!!.folded))
    }

    @Test
    fun `rings show as many as fit in the row, whatever max is`() {
        val all = pickDeadlines(five, DeadlineOptions())
        val rings = deadlineSection(all, DeadlineOptions(rings = true, max = 1), ringRoom = 5)!!
        assertTrue(rings.rings)
        assertEquals(5, rings.shown.size)
        assertTrue(rings.folded.isEmpty())
        assertEquals(3, sectionRowCount(rings))
        assertEquals(listOf("ips", "borger"), ids(deadlineSection(all, DeadlineOptions(rings = true), ringRoom = 3)!!.folded))
        // The list widget at 4 cells (about 362 dp of row): five 70 dp rings fit, as in the design.
        assertEquals(5, ringCapacity(362f, LIST_RING_TILE, LIST_RING_GAP))
        assertEquals(4, ringCapacity(300f, LIST_RING_TILE, LIST_RING_GAP))
        assertEquals(1, ringCapacity(10f, LIST_RING_TILE, LIST_RING_GAP))
    }

    @Test
    fun `the section is hidden when off or when nothing is present`() {
        val all = pickDeadlines(five, DeadlineOptions())
        assertNull(deadlineSection(all, DeadlineOptions(show = false), 5))
        assertNull(deadlineSection(emptyList(), DeadlineOptions(), 5))
        assertEquals(0, sectionRowCount(null))
    }

    @Test
    fun `a deadline's countdown goes on its due day's row only`() {
        val model = CalendarModel.from(
            null,
            listOf(
                due("gifts", 2, 17),
                // Three days long and due on its first: marked there, not on the other two.
                item("trip", JSONObject().put("Start", "${today.plusDays(3)}").put("End", "${today.plusDays(5)}").put("Deadline", 7)),
                item("plain", JSONObject().put("Start", "${today.plusDays(2)}")),
                due("today", 0, 3),
            ),
        )
        val deadlines = pickDeadlines(model.deadlines(now, zone), DeadlineOptions())
        val rows = agendaRows(model.byDay(today, today.plusDays(9), zone), today, 10, weeks = false, weekStart = 1).drop(1)
        val marked = dueRowDeadlines(rows, today, deadlines)
        val markedRows = marked.map { (index, d) -> ((rows[index] as AgendaRow.Event).shown.entry.fileId) to d.fileId }.toSet()
        assertEquals(setOf("today" to "today", "gifts" to "gifts", "trip" to "trip"), markedRows)
        val tripRows = rows.withIndex().filter { (it.value as? AgendaRow.Event)?.shown?.entry?.fileId == "trip" }
        assertEquals(3, tripRows.size)
        assertEquals(listOf(true, false, false), tripRows.map { it.index in marked })
    }

    @Test
    fun `a deadline filtered out by within gets no countdown on its due day`() {
        val model = CalendarModel.from(null, listOf(due("far", 20, 30)))
        val deadlines = pickDeadlines(model.deadlines(now, zone), DeadlineOptions(within = 10))
        val rows: List<AgendaRow> = listOf(AgendaRow.Day(today.plusDays(20))) +
            model.byDay(today.plusDays(20), today.plusDays(20), zone).values.flatten().map { AgendaRow.Event(it, today.plusDays(20)) }
        assertTrue(dueRowDeadlines(rows, today, deadlines).isEmpty())
        assertEquals(1, dueRowDeadlines(rows, today, pickDeadlines(model.deadlines(now, zone), DeadlineOptions())).size)
    }

    @Test
    fun `the strip shows 1 to 3 as bars and 4 or more as rings`() {
        val four = (1..4).map { shown("d$it") }
        for (n in 1..3) {
            val layout = stripLayout(four.take(n), alwaysRings = false, widthDp = 386f, heightDp = 92f)
            assertFalse("$n", layout.rings)
            assertEquals(n, layout.shown.size)
        }
        // Three bar tiles share the row less two 14 dp gaps, edge to edge, as the app icons' columns do.
        assertEquals((386f - 2 * 14f) / 3, stripLayout(four.take(3), false, 386f, 92f).tileWidth, 1e-3f)
        val rings = stripLayout(four, alwaysRings = false, widthDp = 386f, heightDp = 92f)
        assertTrue(rings.rings)
        assertEquals(4, rings.shown.size)
        // Four rings share out the row (less three 6 dp gaps): 92 dp each, wider than a 72 dp ring tile.
        assertEquals(92f, rings.tileWidth, 1e-3f)
    }

    @Test
    fun `a ring's title gets the room there is`() {
        // The owner's one-cell strip: a single ring in about 76 dp took a 56 dp tile, cutting its title short.
        val one = stripLayout(listOf(shown("ips")), alwaysRings = false, widthDp = 76f, heightDp = 92f)
        assertTrue(one.rings)
        assertEquals(76f, one.tileWidth, 1e-3f)
        // One ring alone in a 4-cell strip gets the whole row.
        assertEquals(386f, stripLayout(listOf(shown("ips")), true, 386f, 92f).tileWidth, 1e-3f)
        // Never narrower than the tile the count was made at, and none shown leaves that tile.
        assertEquals(LIST_RING_TILE, ringTileWidth(300f, 5, LIST_RING_GAP, LIST_RING_TILE), 0f)
        assertEquals((362f - 4 * LIST_RING_GAP) / 5, ringTileWidth(362f, 5, LIST_RING_GAP, LIST_RING_TILE), 1e-3f)
        assertEquals(LIST_RING_TILE, ringTileWidth(362f, 0, LIST_RING_GAP, LIST_RING_TILE), 0f)
    }

    @Test
    fun `alwaysRings keeps rings at any count`() {
        assertTrue(stripLayout(listOf(shown("one")), alwaysRings = true, widthDp = 386f, heightDp = 92f).rings)
        assertTrue(stripLayout(listOf(shown("one"), shown("two")), alwaysRings = true, widthDp = 386f, heightDp = 92f).rings)
    }

    @Test
    fun `a strip too narrow for its bar tiles uses rings, and rings beyond the row are left off`() {
        val three = (1..3).map { shown("d$it") }
        assertTrue(stripLayout(three, alwaysRings = false, widthDp = 250f, heightDp = 92f).rings)
        assertFalse(stripLayout(three.take(2), alwaysRings = false, widthDp = 250f, heightDp = 92f).rings)
        val seven = (1..7).map { shown("d$it") }
        assertEquals(listOf("d1", "d2", "d3", "d4", "d5"), ids(stripLayout(seven, false, 386f, 92f).shown))
        assertEquals(3, stripLayout(seven, false, 200f, 92f).shown.size)
    }

    @Test
    fun `a row never holds more rings than Glance keeps, however wide`() {
        // Glance drops a row's 11th child: a 1200 dp strip has room for 14 rings but shows 10, the first 10.
        val twelve = (1..12).map { shown("d$it") }
        assertEquals(twelve.take(ROW_MAX_ITEMS).map { it.fileId }, ids(stripLayout(twelve, false, 1200f, 92f).shown))
        assertEquals(ROW_MAX_ITEMS, ringCapacity(2000f, LIST_RING_TILE, LIST_RING_GAP))
        // Just under the cap is still the width's own answer: 9 list rings need 9 × 70 + 8 × 3 = 654 dp.
        assertEquals(9, ringCapacity(654f, LIST_RING_TILE, LIST_RING_GAP))
    }

    @Test
    fun `the ring and the tile title fit the strip's height`() {
        assertEquals(RING_MAX, stripLayout(listOf(shown("a")), true, 386f, 92f).ring, 0f)
        assertEquals(40f, stripLayout(listOf(shown("a")), true, 386f, 70f).ring, 0f)
        assertEquals(RING_MIN, stripLayout(listOf(shown("a")), true, 386f, 40f).ring, 0f)
        // Three tiles at 92 dp tall wrap their titles to two lines; two wide tiles, or a short strip, keep one.
        assertEquals(2, stripLayout((1..3).map { shown("d$it") }, false, 386f, 92f).titleLines)
        assertEquals(1, stripLayout((1..2).map { shown("d$it") }, false, 386f, 92f).titleLines)
        assertEquals(1, stripLayout((1..3).map { shown("d$it") }, false, 386f, 64f).titleLines)
    }

    @Test
    fun `an empty strip shows nothing`() {
        val layout = stripLayout(emptyList(), alwaysRings = false, widthDp = 386f, heightDp = 92f)
        assertTrue(layout.shown.isEmpty())
        assertFalse(layout.rings)
    }

    @Test
    fun `a bar's fill is its share, at least a dot, at most the bar`() {
        assertEquals(50f, barFillWidth(0.5f, 100f, 4f), 0f)
        assertEquals(4f, barFillWidth(0f, 100f, 4f), 0f)
        assertEquals(100f, barFillWidth(1.5f, 100f, 4f), 0f)
    }

    @Test
    fun `light text gets a shadow on a see-through card`() {
        assertTrue(textShadow(0))
        assertTrue(textShadow(SHADOW_BELOW_OPACITY - 1))
        assertFalse(textShadow(SHADOW_BELOW_OPACITY))
        assertFalse(textShadow(WidgetOptions.DEFAULT_OPACITY))
        assertTrue(textShadow(WidgetOptions.opacity(androidx.datastore.preferences.core.emptyPreferences(), WidgetOptions.defaultOpacity("strip"))))
    }

    @Test
    fun `the preview calendar has deadlines, one of them overdue`() {
        val deadlines = pickDeadlines(sampleModel(LocalDate.now()).deadlines(Instant.now(), ZoneId.systemDefault()), DeadlineOptions())
        assertEquals(4, deadlines.size)
        assertTrue(deadlines.first().overdue)
        assertEquals(1, deadlines.count { it.overdue })
    }
}
