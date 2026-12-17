package com.uidini.oxidian.companion.widgets

import androidx.compose.ui.graphics.Color
import com.uidini.oxidian.calendar.DeadlineStage
import com.uidini.oxidian.calendar.DeadlineState
import com.uidini.oxidian.calendar.ListedDeadline
import com.uidini.oxidian.companion.core.CalendarEntry
import java.time.LocalDate
import kotlin.math.floor
import kotlin.math.roundToInt

/*
	──────────────────────────────
	   Which deadlines show, and how
	──────────────────────────────
	The pure decisions behind the list widget's Deadlines section (W1) and the deadline strip (W3): which
	deadlines a widget shows and in what order, bars or rings, what folds into "+N more", how full a bar is
	and in which colour. No Android types, so every rule here has a unit test (DeadlineLayoutTest); the
	drawing is DeadlineKit.kt.

	→ KEY: two colours per deadline. `identity` is the note's own colour (the dot); `accent` is the
	  countdown's and the fill's: the urgency colour when the widget colours by urgency, else the identity.
	→ KEY: overdue is marked by the red "2d late" pill whatever the colour option; it never changes the
	  deadline's identity colour, and nothing draws a red border.
*/

/** Below this card opacity (percent) the widget's light text gets a soft shadow: the wallpaper shows through. */
const val SHADOW_BELOW_OPACITY = 50

/** @description Whether a widget's light text needs a shadow at a card opacity (percent). */
fun textShadow(opacity: Int): Boolean = opacity < SHADOW_BELOW_OPACITY

/**
 * The most items one widget row of deadlines holds (rings, month chips).
 * → GOTCHA: Glance 1.2 keeps a Row's first 10 children and drops the rest, logging only "Truncated … elements".
 *   So a row's fit stops here, and a row puts one child per item: its gaps are padding, never a Spacer between.
 */
const val ROW_MAX_ITEMS = 10

/** The strip shows bars for up to this many deadlines; more switch it to rings. */
const val STRIP_MAX_BARS = 3

/** The strip's gap between bar tiles, dp (the app icons' gap in the design). */
const val STRIP_BAR_GAP = 14f

/** The strip's gap between ring tiles, dp. */
const val STRIP_RING_GAP = 6f

/** A bar tile narrower than this, dp, can't hold its countdown and date: the strip uses rings instead. */
const val STRIP_MIN_BAR_TILE = 90f

/** The widest a ring tile gets, dp. */
const val RING_TILE_MAX = 76f

/** The narrowest a ring tile gets, dp. */
const val RING_TILE_MIN = 56f

/** The list widget's ring tile width, dp, and the least gap between two. */
const val LIST_RING_TILE = 70f

/** The list widget's least gap between ring tiles, dp: the design fits five 70 dp rings in 362 dp, 3 dp apart. */
const val LIST_RING_GAP = 3f

/** A ring's full size (stroke included), dp, where there's height for it. */
const val RING_MAX = 50f

/** The smallest ring drawn, dp. */
const val RING_MIN = 28f

/** What a ring tile needs besides its ring, dp: the gap, the title line, the gap and the dot. */
const val RING_TILE_EXTRA = 30f

/** Below this height, dp, a bar tile's title gets one line rather than two. */
const val TILE_TWO_LINE_HEIGHT = 72f

/** From this width, dp, a bar tile's title fits on one line (the design's 2-deadline strip). */
const val TILE_ONE_LINE_WIDTH = 180f

/** One deadline as a widget draws it: everything a bar, ring or tile needs, decided. */
data class DeadlineShown(
    /** The entry's note, for opening it. */
    val fileId: String,
    /** The due repetition's original day for a repeating entry, else null: what `Launches.event` takes. */
    val original: String?,
    /** The due occurrence's original day, matching it to its row in the day list. */
    val originalDay: LocalDate,
    /** The day it's due (the due occurrence's first day, in the phone's zone). */
    val due: LocalDate,
    val title: String,
    /** "14d", "Tomorrow", "Today", "2d late" or "Now". */
    val countdown: String,
    /** Whole days left; negative when overdue. */
    val daysLeft: Int,
    /** True when overdue: drawn with the red pill. */
    val overdue: Boolean,
    /** The note's own colour: the dot. */
    val identity: Color,
    /** The countdown's and the fill's colour. */
    val accent: Color,
    /** How full the bar or ring is, 0 to 1. */
    val fill: Float,
)

/**
 * @description How full a deadline's bar or ring is.
 * @param progress - the share of the lead-up used, 0 to 1 (`DeadlineState.progress`)
 * @param timeUsed - fill with the share used (true), or with the share left
 */
fun deadlineFill(progress: Double, timeUsed: Boolean): Float {
    val used = progress.coerceIn(0.0, 1.0).toFloat()
    return if (timeUsed) used else 1f - used
}

/**
 * @description The countdown's and the fill's colour.
 * @param state - the deadline now; its `color` is the urgency colour, null for the text colour
 * @param identity - the note's own colour
 * @param urgency - colour by urgency (true), or by the note's own colour
 */
fun deadlineAccent(state: DeadlineState, identity: Color, urgency: Boolean): Color =
    if (!urgency) identity else state.color?.let(::calendarColor) ?: WidgetColors.text

/**
 * The "2d late" pill's red on every widget (the design's `#e5364b`). Deeper than the engine's overdue red
 * (`#ff4d5e`, still the overdue countdown's and fill's colour) so the pill's white text reads: about 4.2:1
 * against 3.2:1.
 */
val LATE_PILL: Color = calendarColor("#e5364b")

/**
 * @description One listed deadline, decided for drawing.
 * @param listed - the deadline and its entry
 * @param options - the widget's deadline options (`timeUsed`, `urgency`)
 */
fun deadlineShown(listed: ListedDeadline<CalendarEntry>, options: DeadlineOptions): DeadlineShown {
    val entry = listed.item
    val state = listed.state
    val identity = calendarColor(entry.color)
    val occurrence = state.occurrence
    return DeadlineShown(
        fileId = entry.fileId,
        original = if (entry.event.rule != null) occurrence.original.toString() else null,
        originalDay = occurrence.original,
        due = occurrence.start,
        title = entry.event.title,
        countdown = state.countdown,
        daysLeft = state.daysLeft,
        overdue = state.stage == DeadlineStage.OVERDUE,
        identity = identity,
        accent = deadlineAccent(state, identity, options.urgency),
        fill = deadlineFill(state.progress, options.timeUsed),
    )
}

/**
 * @description The deadlines a widget shows, in order: those due within `options.within` days (overdue ones
 * always), overdue first when `options.overdueFirst`, then by when they're due.
 * @param listed - the present deadlines (`CalendarModel.deadlines`)
 * @param options - the widget's deadline options
 */
fun pickDeadlines(listed: List<ListedDeadline<CalendarEntry>>, options: DeadlineOptions): List<DeadlineShown> {
    // An overdue deadline's days left are negative, below any `within` (at least 1): it's always kept.
    val kept = listed.filter { it.state.daysLeft <= options.within }
    val byDue = compareBy<ListedDeadline<CalendarEntry>> { it.state.dueAt }
    val order = if (options.overdueFirst) compareByDescending<ListedDeadline<CalendarEntry>> { it.state.stage == DeadlineStage.OVERDUE }.then(byDue) else byDue
    return kept.sortedWith(order).map { deadlineShown(it, options) }
}

/**
 * @description How many ring tiles fit side by side.
 * @param widthDp - the room, dp
 * @param tileDp - one tile's width, dp
 * @param gapDp - the least gap between two tiles, dp
 * @returns at least 1, at most [ROW_MAX_ITEMS]
 */
fun ringCapacity(widthDp: Float, tileDp: Float, gapDp: Float): Int =
    floor((widthDp + gapDp) / (tileDp + gapDp)).toInt().coerceIn(1, ROW_MAX_ITEMS)

/**
 * @description A ring tile's width: the row shared out among the rings shown, so a title gets all the room there
 * is (one ring in a wide strip isn't cut to a ring's width), and never narrower than `leastDp`.
 * @param widthDp - the room, dp
 * @param count - how many rings the row shows
 * @param gapDp - the least gap between two tiles, dp
 * @param leastDp - the narrowest a tile may be, dp
 */
fun ringTileWidth(widthDp: Float, count: Int, gapDp: Float, leastDp: Float): Float =
    if (count <= 0) leastDp else maxOf(leastDp, (widthDp - (count - 1) * gapDp) / count)

/**
 * @description The width of the fill inside a bar: its share of the bar, never less than a round dot of the
 * bar's height (so an empty bar still shows where it starts), never more than the bar.
 * @param fill - 0 to 1
 * @param widthDp - the bar's width, dp
 * @param heightDp - the bar's height, dp
 */
fun barFillWidth(fill: Float, widthDp: Float, heightDp: Float): Float =
    (widthDp * fill.coerceIn(0f, 1f)).roundToInt().toFloat().coerceAtLeast(heightDp).coerceAtMost(widthDp)

/**
 * @description The text inside a ring: the countdown, with an overdue one shortened to "2d!" (it sits in the red
 * pill, inside the ring, where "2d late" doesn't fit).
 */
fun ringLabel(d: DeadlineShown): String = if (d.overdue) "${-d.daysLeft}d!" else d.countdown

/* ── Taps ───────────────────────────────────────────────── */

/**
 * How strongly a selected month chip is filled with its deadline's own colour (alpha, 0 to 255): the design's
 * selected chip (`${color}55`). The list widget's and strip's bars and rings are drawn thicker instead
 * (DeadlineKit.kt), as a fill there sat under their text.
 */
const val SELECTED_ALPHA = 0x55

/** What tapping a deadline does, wherever a widget draws it: a bar, a ring or a month chip. */
sealed interface DeadlineTap {
    /** Select this deadline (stored in the widget's state, then redrawn). */
    data class Select(val fileId: String) : DeadlineTap

    /** Open the entry in the app: what `Launches.event` takes. */
    data class Open(val fileId: String, val original: String?) : DeadlineTap
}

/**
 * @description What tapping a deadline does, by the design's rule for every surface: a tap selects it, and a tap
 * on the one already selected opens its entry.
 * @param fileId - the tapped deadline's note
 * @param original - its due repetition's original day for a repeating entry, else null (what `Launches.event` takes)
 * @param selected - the widget's selected deadline's fileId, or null when none is
 */
fun deadlineTap(fileId: String, original: String?, selected: String?): DeadlineTap =
    if (fileId == selected) DeadlineTap.Open(fileId, original) else DeadlineTap.Select(fileId)

/**
 * How long a list widget's or strip's selected deadline waits for its second tap, ms. There, selecting only arms
 * the tap that opens; a selection left standing read to the owner as a stray border.
 */
const val SELECTION_LASTS_MS = 15_000L

/**
 * @description The list widget's or strip's selected deadline now: the stored one while its second tap may still
 * come, else none. (The month widget's selection lasts: there it picks which deadline tints the days.)
 * @param fileId - the stored selection (`SELECTED_DEADLINE`), or null
 * @param selectedAt - when it was selected (`SELECTED_AT`), epoch ms, or null
 * @param nowMs - now, epoch ms
 */
fun passingSelection(fileId: String?, selectedAt: Long?, nowMs: Long): String? =
    fileId?.takeIf { selectedAt != null && nowMs - selectedAt in 0 until SELECTION_LASTS_MS }

/* ── W1 · the list widget's Deadlines section ───────────── */

/**
 * The list widget's Deadlines section, decided.
 * @property rings - one row of rings (true), or a bar per deadline
 * @property shown - the deadlines drawn, in order
 * @property folded - the rest, named in the "+N more" line
 */
data class DeadlineSection(val rings: Boolean, val shown: List<DeadlineShown>, val folded: List<DeadlineShown>)

/**
 * @description The list widget's Deadlines section: the first `options.max` as bars, or as many rings as fit in
 * one row; the rest fold into "+N more". Null when the section is off or no deadline is present.
 * @param deadlines - the widget's deadlines, picked and ordered (`pickDeadlines`)
 * @param options - the widget's deadline options (`show`, `rings`, `max`)
 * @param ringRoom - how many rings fit in the row (`ringCapacity`)
 */
fun deadlineSection(deadlines: List<DeadlineShown>, options: DeadlineOptions, ringRoom: Int): DeadlineSection? {
    if (!options.show || deadlines.isEmpty()) return null
    val room = if (options.rings) ringRoom.coerceAtLeast(1) else options.max
    return DeadlineSection(options.rings, deadlines.take(room), deadlines.drop(room))
}

/** @description The "+2 more · IPS status · Borger.dk" line for folded deadlines; null when none are folded. */
fun moreLine(folded: List<DeadlineShown>): String? =
    if (folded.isEmpty()) null else (listOf("+${folded.size} more") + folded.map { it.title }).joinToString(" · ")

/**
 * @description The day list's rows that are a deadline on its due day, by row index: those rows get the
 * deadline's countdown. A deadline is marked once, on the occurrence that's due, on its due day; the other days
 * a multi-day entry covers stay plain.
 * @param rows - the day list (`agendaRows`), possibly without its first day's heading
 * @param firstDay - the day the rows begin on before any heading (today, whose heading is the widget's own)
 * @param deadlines - the widget's deadlines
 */
fun dueRowDeadlines(rows: List<AgendaRow>, firstDay: LocalDate, deadlines: List<DeadlineShown>): Map<Int, DeadlineShown> {
    val byOccurrence = deadlines.associateBy { it.fileId to it.originalDay }
    val marked = HashMap<Int, DeadlineShown>()
    var day = firstDay
    rows.forEachIndexed { index, row ->
        when (row) {
            is AgendaRow.Day -> day = row.day
            is AgendaRow.Event -> {
                val deadline = byOccurrence[row.shown.entry.fileId to row.shown.occurrence.original]
                if (deadline != null && deadline.due == day) marked[index] = deadline
            }
            is AgendaRow.Week -> Unit
        }
    }
    return marked
}

/** @description How many list-widget rows the Deadlines section takes (label, bars or the ring row, "+N more", divider). */
fun sectionRowCount(section: DeadlineSection?): Int {
    if (section == null) return 0
    val body = if (section.rings) 1 else section.shown.size
    return 1 + body + (if (section.folded.isEmpty()) 0 else 1) + 1
}

/* ── W3 · the deadline strip ────────────────────────────── */

/**
 * The strip, decided.
 * @property rings - rings (true), or bar tiles filling the row
 * @property shown - the deadlines drawn, in order
 * @property tileWidth - each tile's width, dp
 * @property ring - a ring's full size, dp (rings only)
 * @property titleLines - the bar tiles' title lines, 1 or 2
 */
data class StripLayout(val rings: Boolean, val shown: List<DeadlineShown>, val tileWidth: Float, val ring: Float, val titleLines: Int)

/**
 * @description The strip's layout: 1–3 deadlines as bar tiles sharing the row, 4 or more as rings (or rings
 * at any count with `alwaysRings`, or when bar tiles would be too narrow). Rings are as many as fit; the rest
 * are left off, the most pressing first. The rings shown share the whole row, so their titles get the room.
 * @param deadlines - the strip's deadlines, picked and ordered
 * @param alwaysRings - the strip's "Always show rings"
 * @param widthDp - the room, dp
 * @param heightDp - the room, dp
 */
fun stripLayout(deadlines: List<DeadlineShown>, alwaysRings: Boolean, widthDp: Float, heightDp: Float): StripLayout {
    val n = deadlines.size
    val barTile = if (n == 0) widthDp else (widthDp - (n - 1) * STRIP_BAR_GAP) / n
    val rings = n > 0 && (alwaysRings || n > STRIP_MAX_BARS || barTile < STRIP_MIN_BAR_TILE)
    val ring = (heightDp - RING_TILE_EXTRA).coerceIn(RING_MIN, RING_MAX)
    if (!rings) {
        val lines = if (barTile >= TILE_ONE_LINE_WIDTH || heightDp < TILE_TWO_LINE_HEIGHT) 1 else 2
        return StripLayout(false, deadlines, barTile, ring, lines)
    }
    // How many fit is counted at the design's tile width; the rings shown then share out the row.
    val tile = floor((widthDp - 4 * STRIP_RING_GAP) / 5).coerceIn(RING_TILE_MIN, RING_TILE_MAX)
    val shown = deadlines.take(ringCapacity(widthDp, tile, STRIP_RING_GAP))
    return StripLayout(true, shown, ringTileWidth(widthDp, shown.size, STRIP_RING_GAP, tile), ring, 1)
}
