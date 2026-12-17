package com.uidini.oxidian.companion.widgets

import com.uidini.oxidian.calendar.DeadlineStage
import com.uidini.oxidian.calendar.DeadlineState
import com.uidini.oxidian.calendar.ListedDeadline
import com.uidini.oxidian.companion.core.CalendarEntry
import com.uidini.oxidian.companion.core.CalendarModel
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import kotlin.math.pow

/*
	──────────────────────────────
	   Deadlines on the month widget
	──────────────────────────────
	What the month widget draws for deadlines, decided without drawing anything: which days each one covers
	in the grid shown, the lane rows, how bright each day is, the selected deadline, and what a chip tap does.
	MonthGrid.kt draws the result; MonthWidget.kt wires the taps. Two styles (DeadlineOptions.lanes):

	- Lanes: every deadline is a thin line in its own colour under the dates, from the day its lead-up began to
	  its due day, brightening toward the due day, where a dot ends it. An overdue one runs on past its due day,
	  dashed, to a "!" dot on today.
	- One at a time (the default): every deadline has a small flag on its due day; only the selected one tints
	  its days, up to its due day. Overdue shows only on its chip.

	→ KEY: the look is the approved design board's (oxidian-scratch-tools/deadline-designs/w5-grid.ts:
	  `lateLanes`, `focusSelected`, `colourFlags`, `lateLegend`); the brightness curves below are its numbers.
	→ KEY: the identity colour (the note's own, `CalendarEntry.color`) draws lines, dots, flags and tints. The
	  urgency colour (DEADLINE_COLORS) isn't used here: the only urgency mark is the red "2d late" pill.
*/

/** A deadline as the month widget lists it: the entry, and its state now (`CalendarModel.deadlines`). */
typealias MonthDeadline = ListedDeadline<CalendarEntry>

/**
 * The most lane rows drawn under the dates. Deadlines that would need more still have chips, just no line.
 * → NOTE: five is the design's busy case; every row takes room from the events below the dates.
 */
const val MAX_LANE_ROWS = 5

/** The days a deadline's lane covers: where its lead-up began, its due day, and where the line stops. */
data class LaneSpan(
    /** The day its lead-up began (the day of `presentFrom`). */
    val first: LocalDate,
    /** The day it's due (its occurrence's start). */
    val due: LocalDate,
    /** The last day drawn: the due day, or today for an overdue deadline (its tail runs on to today). */
    val last: LocalDate,
)

/** Which part of a lane a day holds. */
enum class LanePiece {
    /** The lead-up, up to and including the due day: a solid line. */
    LEAD,
    /** An overdue deadline's tail after its due day: dashed. */
    LATE,
}

/** What ends a lane on a day, if anything. */
enum class LaneEnd {
    NONE,
    /** The due day's dot. */
    DUE,
    /** Today's "!" dot, at the end of an overdue deadline's tail. */
    LATE,
}

/** One lane's piece on one day. */
data class LaneMark(
    /** The lane row, 0 nearest the date. */
    val row: Int,
    /** The identity colour, as written in the note (`#rrggbb`, usually). */
    val color: String,
    val piece: LanePiece,
    /** How bright the line is on this day, 0 to 1. */
    val alpha: Float,
    val end: LaneEnd,
)

/** The selected deadline's tint on one day (One at a time). */
data class DayTint(
    /** The identity colour. */
    val color: String,
    /** How strong the tint is on this day, 0 to 1: it deepens toward the due day. */
    val alpha: Float,
)

/** Everything deadline-related to draw in one day's cell. */
data class DayMarks(
    val lanes: List<LaneMark> = emptyList(),
    val tint: DayTint? = null,
    /** The colours of the deadlines due this day, one flag each (One at a time), in list order. */
    val flags: List<String> = emptyList(),
) {
    companion object {
        /** A day with nothing to draw. */
        val NONE = DayMarks()
    }
}

/** The deadline marks for a whole grid. */
data class MonthMarks(
    /** Each day's marks; a day with none isn't listed. */
    val byDay: Map<LocalDate, DayMarks>,
    /** How many lane rows the grid reserves under the dates: 0 when no lane is drawn. */
    val laneRows: Int,
) {
    companion object {
        /** No deadlines at all. */
        val NONE = MonthMarks(emptyMap(), 0)
    }
}

/* ── Days ─────────────────────────────────────────────── */

/**
 * @description The days a deadline's lane covers. An overdue deadline's line runs on to today.
 * @param state - the deadline now
 * @param today - today, in the phone's zone
 * @param zone - the phone's zone; `presentFrom` is an instant, read as a day in it
 */
fun laneSpan(state: DeadlineState, today: LocalDate, zone: ZoneId): LaneSpan {
    val due = state.occurrence.start
    val first = minOf(state.presentFrom.atZone(zone).toLocalDate(), due)
    val last = if (state.stage == DeadlineStage.OVERDUE) maxOf(today, due) else due
    return LaneSpan(first, due, last)
}

/**
 * @description The days the selected deadline tints (One at a time): an upcoming one from today, an overdue one
 * its whole lead-up, both up to the due day and never past it. Null when no day is left to tint (a running entry
 * whose due day has passed).
 * @param state - the selected deadline now
 * @param today - today, in the phone's zone
 * @param zone - the phone's zone
 */
fun tintDays(state: DeadlineState, today: LocalDate, zone: ZoneId): ClosedRange<LocalDate>? {
    val span = laneSpan(state, today, zone)
    // The design's `focusSelected`: an upcoming deadline's past days aren't tinted; an overdue one's lead-up is all past.
    val from = if (state.stage == DeadlineStage.OVERDUE) span.first else maxOf(span.first, today)
    return if (from.isAfter(span.due)) null else from..span.due
}

/** @description How far through its lead-up a day is, 0 at the first day to 1 on the due day (1 for a same-day lead-up). */
private fun leadShare(day: LocalDate, first: LocalDate, due: LocalDate): Float {
    val length = ChronoUnit.DAYS.between(first, due)
    if (length <= 0) return 1f
    return (ChronoUnit.DAYS.between(first, day).toFloat() / length).coerceIn(0f, 1f)
}

/**
 * @description How bright a lane is on a day (the design's `lateLanes`): an overdue tail is full; an overdue
 * deadline's own lead-up stays at 0.6 so the tail visibly continues it; other past days are faint; from today it
 * brightens toward the due day.
 * @param day - the day drawn
 * @param span - the lane's days
 * @param today - today
 * @param overdue - true when the deadline is overdue
 */
fun laneAlpha(day: LocalDate, span: LaneSpan, today: LocalDate, overdue: Boolean): Float = when {
    day.isAfter(span.due) -> 1f
    overdue -> 0.6f
    day.isBefore(today) -> 0.12f
    else -> 0.15f + 0.85f * leadShare(day, span.first, span.due).pow(1.4f)
}

/**
 * @description How strong the selected deadline's tint is on a day (the design's `focusSelected`, transparent
 * variant): it deepens with the share of the lead-up used.
 * @param day - the day drawn
 * @param span - the deadline's days
 */
fun tintAlpha(day: LocalDate, span: LaneSpan): Float = 0.14f + 0.62f * leadShare(day, span.first, span.due).pow(1.5f)

/* ── Lanes ────────────────────────────────────────────── */

/**
 * @description Gives each lane a row: the lowest row none of its days overlap, so deadlines that never meet share
 * one and the band under the dates stays thin. Earlier lanes (overdue first, then by due day) get the rows nearer
 * the date.
 * @param spans - the lanes, in list order
 * @param maxRows - the most rows there may be
 * @returns each lane's row, or null when it would need a row past `maxRows`
 */
fun laneRows(spans: List<LaneSpan>, maxRows: Int): List<Int?> {
    val rows = ArrayList<MutableList<LaneSpan>>()
    return spans.map { span ->
        // Days are inclusive: one ending on the day another starts would share a cell, so they don't share a row.
        val free = rows.indexOfFirst { taken -> taken.none { !it.last.isBefore(span.first) && !span.last.isBefore(it.first) } }
        when {
            free >= 0 -> free.also { rows[it].add(span) }
            rows.size < maxRows -> rows.size.also { rows.add(mutableListOf(span)) }
            else -> null
        }
    }
}

/**
 * @description What to draw for the deadlines in a grid of days.
 * @param deadlines - the present deadlines, overdue first, then by due day (`CalendarModel.deadlines`)
 * @param gridFirst - the grid's first day (it can start in the previous month)
 * @param gridLast - the grid's last day
 * @param today - today, in the phone's zone
 * @param zone - the phone's zone
 * @param lanes - true for Lanes, false for One at a time
 * @param selected - the selected deadline's fileId (One at a time; see [selectedDeadline]), or null
 */
fun monthMarks(
    deadlines: List<MonthDeadline>,
    gridFirst: LocalDate,
    gridLast: LocalDate,
    today: LocalDate,
    zone: ZoneId,
    lanes: Boolean,
    selected: String?,
): MonthMarks {
    val out = HashMap<LocalDate, DayMarks>()
    fun change(day: LocalDate, how: (DayMarks) -> DayMarks) {
        if (day.isBefore(gridFirst) || day.isAfter(gridLast)) return
        out[day] = how(out[day] ?: DayMarks.NONE)
    }

    if (lanes) {
        // Only lanes the grid shows take a row, so a month after the deadlines needs no band.
        val shown = deadlines
            .map { it to laneSpan(it.state, today, zone) }
            .filter { (_, span) -> !span.last.isBefore(gridFirst) && !span.first.isAfter(gridLast) }
        val rows = laneRows(shown.map { it.second }, MAX_LANE_ROWS)
        shown.forEachIndexed { i, (deadline, span) ->
            val row = rows[i] ?: return@forEachIndexed
            val overdue = deadline.state.stage == DeadlineStage.OVERDUE
            var day = maxOf(span.first, gridFirst)
            while (!day.isAfter(minOf(span.last, gridLast))) {
                val end = when {
                    day == span.due -> LaneEnd.DUE
                    overdue && day == span.last -> LaneEnd.LATE
                    else -> LaneEnd.NONE
                }
                val piece = if (day.isAfter(span.due)) LanePiece.LATE else LanePiece.LEAD
                val mark = LaneMark(row, deadline.item.color, piece, laneAlpha(day, span, today, overdue), end)
                change(day) { it.copy(lanes = it.lanes + mark) }
                day = day.plusDays(1)
            }
        }
        return MonthMarks(out, (rows.filterNotNull().maxOrNull() ?: -1) + 1)
    }

    for (deadline in deadlines) {
        change(deadline.state.occurrence.start) { it.copy(flags = it.flags + deadline.item.color) }
    }
    val chosen = deadlines.firstOrNull { it.item.fileId == selected }
    if (chosen != null) {
        val span = laneSpan(chosen.state, today, zone)
        tintDays(chosen.state, today, zone)?.let { range ->
            var day = range.start
            while (!day.isAfter(range.endInclusive)) {
                val tint = DayTint(chosen.item.color, tintAlpha(day, span))
                change(day) { it.copy(tint = tint) }
                day = day.plusDays(1)
            }
        }
    }
    return MonthMarks(out, 0)
}

/* ── Selection and chips ──────────────────────────────── */

/**
 * @description The deadlines the month widget draws: every present one, or none when its "Show deadlines"
 * (`DeadlineOptions.show`) is off, which leaves no flag, tint, lane, selection or chip row.
 * @param present - the present deadlines (`CalendarModel.deadlines`)
 * @param options - the widget's deadline options
 */
fun monthDeadlines(present: List<MonthDeadline>, options: DeadlineOptions): List<MonthDeadline> =
    if (options.show) present else emptyList()

/**
 * @description The deadline selected when none is stored: the most pressing upcoming one (the first that isn't
 * overdue and is due today or later; the list is by due day), else the first.
 * → GOTCHA: an entry running now that began before today ("Now", a trip under way) sorts ahead of every upcoming
 *   one, but its due day has passed, so it has no day to tint ([tintDays]): selected by default, the grid would
 *   show no selection at all.
 * @param deadlines - the present deadlines, overdue first, then by due day
 * @param today - today, in the phone's zone
 * @returns its fileId, or null when there are none
 */
fun defaultSelection(deadlines: List<MonthDeadline>, today: LocalDate): String? {
    val upcoming = deadlines.firstOrNull { it.state.stage != DeadlineStage.OVERDUE && !it.state.occurrence.start.isBefore(today) }
    return (upcoming ?: deadlines.firstOrNull())?.item?.fileId
}

/**
 * @description The selected deadline: the stored one while it's still present, else the default. A stored one
 * goes when it's done, deleted, or past and gone.
 * @param stored - the fileId in the widget's state, or null
 * @param deadlines - the present deadlines
 * @param today - today, in the phone's zone
 */
fun selectedDeadline(stored: String?, deadlines: List<MonthDeadline>, today: LocalDate): String? =
    stored?.takeIf { id -> deadlines.any { it.item.fileId == id } } ?: defaultSelection(deadlines, today)

/**
 * @description What tapping a deadline's chip does: in One at a time, a tap selects it and a tap on the selected one
 * opens its entry ([deadlineTap]); in Lanes nothing is selected, so a tap opens it.
 * @param deadline - the chip's deadline
 * @param selected - the selected deadline's fileId (see [selectedDeadline])
 * @param lanes - true for Lanes
 */
fun chipAction(deadline: MonthDeadline, selected: String?, lanes: Boolean): DeadlineTap {
    val fileId = deadline.item.fileId
    // A repeating entry opens on its due repetition, as the agenda's rows open theirs.
    val original = if (deadline.item.event.rule != null) deadline.state.occurrence.original.toString() else null
    return if (lanes) DeadlineTap.Open(fileId, original) else deadlineTap(fileId, original, selected)
}

/**
 * @description The red pill's text on a deadline's chip: its countdown ("2d late") when it's overdue, else null.
 * Only overdue chips carry one; the others show their name alone, as the design's legend does.
 */
fun chipLate(deadline: MonthDeadline): String? =
    deadline.state.countdown.takeIf { deadline.state.stage == DeadlineStage.OVERDUE }

/**
 * @description How each chip looks: in One at a time the selected one is marked and the others dim; in Lanes, or
 * with nothing selected, none is marked or dimmed (the design keeps every name bright there).
 * @param deadlines - the present deadlines, in chip order
 * @param selected - the selected deadline's fileId (see [selectedDeadline]), or null
 * @param lanes - true for Lanes, which selects nothing
 * @returns one look per deadline, in the same order
 */
fun chipLooks(deadlines: List<MonthDeadline>, selected: String?, lanes: Boolean): List<ChipLook> {
    val chosen = selected.takeIf { !lanes && deadlines.any { d -> d.item.fileId == it } }
    return deadlines.map {
        val isChosen = chosen != null && it.item.fileId == chosen
        ChipLook(it.item.event.title, it.item.color, chipLate(it), selected = isChosen, dimmed = chosen != null && !isChosen)
    }
}

/**
 * @description Which chips fit in one row: in list order until one doesn't fit, and never more than
 * [ROW_MAX_ITEMS]. When the selected chip is past the fit, chips come off the end until it fits last, so the
 * selection is never hidden.
 * @param widths - each chip's width, in list order
 * @param available - the row's width
 * @param gap - the space between two chips
 * @param selected - the selected chip's index, or null
 * @returns the indexes of the chips to show, in the order to show them
 */
fun visibleChips(widths: List<Float>, available: Float, gap: Float, selected: Int?): List<Int> {
    fun widthOf(chips: List<Int>) = chips.sumOf { widths[it].toDouble() }.toFloat() + gap * (chips.size - 1).coerceAtLeast(0)
    fun fits(chips: List<Int>) = chips.size <= ROW_MAX_ITEMS && widthOf(chips) <= available
    val taken = ArrayList<Int>()
    for (i in widths.indices) {
        if (!fits(taken + i)) break
        taken.add(i)
    }
    if (selected == null || selected !in widths.indices || selected in taken) return taken
    // A selected chip too wide for the row even alone can't be shown; emptying the row for it would show nothing.
    if (widths[selected] > available) return taken
    while (taken.isNotEmpty() && !fits(taken + selected)) taken.removeAt(taken.lastIndex)
    taken.add(selected)
    return taken
}

/**
 * @description Whether the widget has room for the chip row under the grid: only with deadlines to list, and not
 * at the smallest sizes, where the grid itself is already down to dots.
 * @param count - how many deadlines are present
 * @param widgetHeightDp - the widget's height
 */
fun chipRowShown(count: Int, widgetHeightDp: Float): Boolean = count > 0 && widgetHeightDp >= CHIP_ROW_MIN_WIDGET_DP

/** The smallest widget height, in dp, that shows the chip row (the grid keeps at least ~90dp). */
const val CHIP_ROW_MIN_WIDGET_DP = 180f
