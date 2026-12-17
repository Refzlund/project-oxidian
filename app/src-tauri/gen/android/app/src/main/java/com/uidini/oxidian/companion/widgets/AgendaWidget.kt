package com.uidini.oxidian.companion.widgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.ActionParameters
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.LazyListScope
import androidx.glance.appwidget.lazy.items
import androidx.glance.appwidget.lazy.itemsIndexed
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import com.uidini.oxidian.calendar.Occurrence
import com.uidini.oxidian.calendar.isoWeek
import com.uidini.oxidian.companion.R
import com.uidini.oxidian.companion.core.CalendarModel
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.Launches
import com.uidini.oxidian.companion.core.Shown
import com.uidini.oxidian.companion.reminders.clockText
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/*
	──────────────────────────────
	   The list (agenda) widget
	──────────────────────────────
	Samsung's agenda widget: the coming days that have events ("Today, Wed, Dec 9" / "19:22 My event" with
	the calendar's colour), and +. Its view option adds week headings ("Week 51 of 2026") on each week's
	first day. It scrolls; tapping an event opens it.

	Above the days, the Deadlines section (W1): a "DEADLINES" label, then the top deadlines as bars with the
	rest folded into "+N more", or one row of rings; each deadline also shows once on its due day in the list,
	flagged ⚑ with its countdown. Which ones, and how, is decided in DeadlineLayout.kt; the pieces are drawn by
	DeadlineKit.kt. A tap on a bar or ring selects that deadline (its bar or ring drawn thicker) for 15 seconds,
	or until the app leaves the screen; a tap on the selected one opens its entry. A due-day row is an event row,
	and opens at once.
	→ NOTE: the due-day countdown follows the section's `within`, not its `show`: turning the section off
	  leaves the countdowns on the due days.
*/

/**
 * The most rows the agenda widget sends.
 * → GOTCHA: Glance sends EVERY row of a LazyColumn to the launcher in one parcel. Sixty days of a daily
 *   standup plus a gym class came to ~115 rows and 565 KB, which killed the launcher's widget host with
 *   TransactionTooLargeException and left the widget on its loading spinner. A home-screen list shows a
 *   dozen rows; the app shows the rest.
 */
const val AGENDA_MAX_ROWS = 40

/** The agenda widget. */
class AgendaWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact

    /** @description Draws the widget from the local copy. */
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        Core.init(context)
        provideContent { AgendaContent(preview = false) }
    }

    /** @description The widget picker's preview, with made-up events. */
    override suspend fun providePreview(context: Context, widgetCategory: Int) {
        Core.init(context)
        provideContent { AgendaContent(preview = true) }
    }
}

/** The agenda widget's receiver. */
class AgendaWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = AgendaWidget()

    /** @description Android's own update (every 30 minutes, and when placed): also fetches, when due. */
    override fun onUpdate(context: android.content.Context, appWidgetManager: android.appwidget.AppWidgetManager, appWidgetIds: IntArray) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        Widgets.shown(context)
    }
}

/** Glance state: this agenda widget shows week headings. */
val WEEKS = booleanPreferencesKey("weeks")

/** The view option: week headings on or off. */
class ToggleWeeks : ActionCallback {
    /** @description Flips the widget's week headings and redraws it. */
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        updateAppWidgetState(context, glanceId) { prefs -> prefs[WEEKS] = !(prefs[WEEKS] ?: false) }
        AgendaWidget().update(context, glanceId)
    }
}

/** One row of the agenda. */
sealed class AgendaRow {
    /** A day's heading. */
    data class Day(val day: LocalDate) : AgendaRow()

    /** A week heading ("Week 51 of 2026"). */
    data class Week(val week: Int, val year: Int) : AgendaRow()

    /** An event, listed under `day` (a multi-day one is listed under each of its days). */
    data class Event(val shown: Shown, val day: LocalDate) : AgendaRow()
}

/**
 * @description The time an event's row shows under one of its days: the start time on its first day; "All day" on
 * the days between, as the owner asked and as the app's schedule says; "Until 11:00" on its last day; none for an
 * all-day event. So a trip from 03:00 on the 25th to 11:00 on the 1st no longer reads "03:00" every day.
 * @param o - the occurrence
 * @param day - the day the row is listed under
 * @param clock24 - 24-hour times
 */
fun eventTimeText(o: Occurrence, day: LocalDate, clock24: Boolean): String? = when {
    o.allDay -> null
    !day.isAfter(o.start) -> clockText(o.startMinutes ?: 0, clock24)
    day.isBefore(o.end) -> "All day"
    else -> "Until " + clockText(o.endMinutes ?: 0, clock24)
}

/**
 * @description The agenda's rows: each day with events, its heading then its events; with `weeks`, each
 * week's first day too, with a week heading, even without events.
 * @param byDay - the occurrences by day
 * @param from - the first day (today)
 * @param days - how many days
 * @param weeks - show week headings
 * @param weekStart - 1 Monday, 7 Sunday
 * @param maxRows - stop before starting another day once this many rows are made (a day is never cut short)
 */
fun agendaRows(byDay: Map<LocalDate, List<Shown>>, from: LocalDate, days: Long, weeks: Boolean, weekStart: Int, maxRows: Int = AGENDA_MAX_ROWS): List<AgendaRow> {
    val rows = ArrayList<AgendaRow>()
    val firstDow = if (weekStart == 7) DayOfWeek.SUNDAY else DayOfWeek.MONDAY
    for (i in 0 until days) {
        val day = from.plusDays(i)
        val events = byDay[day].orEmpty()
        val weekHead = weeks && day.dayOfWeek == firstDow
        if (events.isEmpty() && !weekHead) continue
        if (rows.size >= maxRows) break
        rows.add(AgendaRow.Day(day))
        if (weekHead) {
            val (week, year) = isoWeek(day)
            rows.add(AgendaRow.Week(week, year))
        }
        events.forEach { rows.add(AgendaRow.Event(it, day)) }
    }
    return rows
}

/** @description The widget's whole content. */
@Composable
private fun AgendaContent(preview: Boolean) {
    val context = LocalContext.current
    val state = widgetState()
    state[VERSION]
    val weeks = state[WEEKS] ?: false
    val days = WidgetOptions.days(state).toLong()
    val opacity = WidgetOptions.opacity(state, WidgetOptions.defaultOpacity("list"))
    val shadow = textShadow(opacity)
    val zone = ZoneId.systemDefault()
    val today = LocalDate.now(zone)
    val prefs = Core.prefs()
    val clock24 = is24(context, prefs)
    val paired = preview || Core.pairing() != null
    // → GOTCHA: a generated picker preview reports a tiny LocalSize (see MonthWidget); its bars are sized for 4×3.
    val width = (if (preview) AGENDA_PREVIEW_WIDTH else LocalSize.current.width) - 24.dp

    Column(modifier = GlanceModifier.fillMaxSize().background(WidgetOptions.card(opacity)).cornerRadius(20.dp).padding(horizontal = 12.dp, vertical = 6.dp)) {
        Row(modifier = GlanceModifier.fillMaxWidth().height(36.dp), verticalAlignment = Alignment.CenterVertically) {
            WidgetText(
                text = dayHeading(today, today),
                color = WidgetColors.text,
                size = 16.sp,
                modifier = GlanceModifier.defaultWeight().clickable(openApp(context, Launches.day(today.toString()))),
                bold = true,
                shadow = shadow,
            )
            IconButton(R.drawable.ic_weeks, if (weeks) "Hide week headings" else "Show week headings", actionRunCallback<ToggleWeeks>())
            IconButton(R.drawable.ic_add, "New event", openApp(context, Launches.new(today.toString())))
        }
        if (!paired) {
            NotPaired(context)
            return@Column
        }
        val model = if (preview) sampleModel(today) else CalendarModel.load()
        val options = DeadlineOptions.of(state)
        val deadlines = pickDeadlines(model.deadlines(Instant.now(), zone), options)
        val section = deadlineSection(deadlines, options, ringCapacity(width.value, LIST_RING_TILE, LIST_RING_GAP))
        val byDay = model.byDay(today, today.plusDays(days - 1), zone)
        // Today's heading is the widget's own header, so the list starts with today's events.
        val rows = agendaRows(byDay, today, days, weeks, prefs.weekStart, AGENDA_MAX_ROWS - sectionRowCount(section)).let { all ->
            if ((all.firstOrNull() as? AgendaRow.Day)?.day == today) all.drop(1) else all
        }
        val empty = if (days == 1L) "Nothing more today" else "Nothing in the next $days days"
        if (rows.isEmpty() && section == null) {
            Box(modifier = GlanceModifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                WidgetText(empty, WidgetColors.muted, 13.sp, shadow = shadow)
            }
            return@Column
        }
        val due = dueRowDeadlines(rows, today, deadlines)
        LazyColumn(modifier = GlanceModifier.fillMaxSize()) {
            val selected = passingSelection(state[SELECTED_DEADLINE], state[SELECTED_AT], System.currentTimeMillis())
            if (section != null) deadlineSectionItems(section, width, shadow, selected)
            if (rows.isEmpty()) item { WidgetText(empty, WidgetColors.muted, 13.sp, GlanceModifier.padding(vertical = 8.dp), shadow = shadow) }
            itemsIndexed(rows) { index, row ->
                when (row) {
                    is AgendaRow.Day -> DayHeadingRow(context, row.day, today, shadow)
                    is AgendaRow.Week -> MarkRow("Week ${row.week} of ${row.year}", WidgetColors.muted, null, shadow)
                    is AgendaRow.Event -> EventRow(context, row.shown, row.day, clock24, shadow, due[index])
                }
            }
        }
    }
}

/** The width a generated picker preview is drawn for: a 4-cell-wide widget. */
private val AGENDA_PREVIEW_WIDTH = 320.dp

/**
 * @description The Deadlines section's rows, above the days: the "DEADLINES" label, then a bar per deadline or one
 * row of rings, the "+N more" line for the rest, and a divider.
 * @param width - the list's width
 * @param selected - the widget's selected deadline's fileId, or null: a tap selects, a tap on the selected one opens
 */
private fun LazyListScope.deadlineSectionItems(section: DeadlineSection, width: Dp, shadow: Boolean, selected: String?) {
    item {
        WidgetText("DEADLINES", WidgetColors.muted, 11.sp, GlanceModifier.padding(top = 4.dp, bottom = 2.dp), bold = true, shadow = shadow)
    }
    if (section.rings) {
        item {
            // The rings share out the row, so a title gets the room there is.
            val tile = ringTileWidth(width.value, section.shown.size, LIST_RING_GAP, LIST_RING_TILE)
            Row(modifier = GlanceModifier.fillMaxWidth().padding(vertical = 4.dp)) {
                section.shown.forEach { d ->
                    Box(modifier = GlanceModifier.defaultWeight(), contentAlignment = Alignment.TopCenter) {
                        DeadlineRingTile(d, tile.dp, RING_MAX.dp, shadow, selected)
                    }
                }
            }
        }
    } else {
        items(section.shown) { d -> DeadlineBarRow(d, width, shadow, selected) }
    }
    moreLine(section.folded)?.let { line ->
        item { WidgetText(line, WidgetColors.muted, 13.sp, GlanceModifier.fillMaxWidth().padding(vertical = 4.dp), shadow = shadow) }
    }
    item { Box(modifier = GlanceModifier.fillMaxWidth().padding(top = 6.dp, bottom = 2.dp)) { Box(modifier = GlanceModifier.fillMaxWidth().height(1.dp).background(SECTION_DIVIDER)) {} } }
}

/** The line under the Deadlines section: a little brighter than the days' dividers, as it ends a section. */
private val SECTION_DIVIDER = androidx.compose.ui.graphics.Color(0x55FFFFFF)

/** @description A day's heading, with a divider above it. */
@Composable
private fun DayHeadingRow(context: Context, day: LocalDate, today: LocalDate, shadow: Boolean) {
    Column(modifier = GlanceModifier.fillMaxWidth().clickable(openApp(context, Launches.day(day.toString())))) {
        Box(modifier = GlanceModifier.fillMaxWidth().height(1.dp).background(WidgetColors.divider)) {}
        WidgetText(dayHeading(day, today), WidgetColors.text, 15.sp, GlanceModifier.padding(top = 8.dp, bottom = 2.dp), bold = true, shadow = shadow)
    }
}

/**
 * @description A line with a colour bar in front (an event, or a week heading).
 * @param deadline - for a deadline on its due day: its countdown at the right, and the title flagged ⚑
 */
@Composable
private fun MarkRow(text: String, color: androidx.compose.ui.graphics.Color, time: String?, shadow: Boolean, onClick: androidx.glance.action.Action? = null, deadline: DeadlineShown? = null) {
    val modifier = GlanceModifier.fillMaxWidth().padding(vertical = 4.dp)
    Row(modifier = if (onClick != null) modifier.clickable(onClick) else modifier, verticalAlignment = Alignment.CenterVertically) {
        Box(modifier = GlanceModifier.width(3.dp).height(18.dp).background(color).cornerRadius(2.dp)) {}
        Spacer(GlanceModifier.width(8.dp))
        if (time != null) {
            WidgetText(time, WidgetColors.text, 14.sp, bold = true, shadow = shadow)
            Spacer(GlanceModifier.width(6.dp))
        }
        if (deadline == null) {
            WidgetText(text, WidgetColors.text, 14.sp, shadow = shadow)
            return@Row
        }
        // Bold from a week out, as the design's due rows: a far one reads like any event.
        WidgetText("\u2691 $text", WidgetColors.text, 14.sp, GlanceModifier.defaultWeight(), bold = deadline.daysLeft <= 7, shadow = shadow)
        Spacer(GlanceModifier.width(6.dp))
        Countdown(deadline, 14.sp, shadow)
    }
}

/**
 * @description An event: its time under this day ([eventTimeText]) and title, in its calendar's colour.
 * @param day - the day the row is listed under
 * @param deadline - when this is a deadline on its due day, the deadline (its countdown shows)
 */
@Composable
private fun EventRow(context: Context, s: Shown, day: LocalDate, clock24: Boolean, shadow: Boolean, deadline: DeadlineShown?) {
    val o = s.occurrence
    val color = calendarColor(s.entry.color)
    val time = eventTimeText(o, day, clock24)
    MarkRow(s.entry.event.title, color, time, shadow, openApp(context, Launches.event(s.entry.fileId, if (s.entry.event.rule != null) o.original.toString() else null)), deadline)
}
