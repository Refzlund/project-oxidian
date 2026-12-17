package com.uidini.oxidian.companion.widgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.items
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
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import com.uidini.oxidian.calendar.Occurrence
import com.uidini.oxidian.calendar.lastsADay
import com.uidini.oxidian.companion.R
import com.uidini.oxidian.companion.core.CalendarModel
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.Launches
import com.uidini.oxidian.companion.core.Shown
import com.uidini.oxidian.companion.reminders.clockText
import com.uidini.oxidian.companion.reminders.dayText
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/*
	──────────────────────────────
	       The day widget
	──────────────────────────────
	One day's hours, each event as a block in the hour it starts (and a strip in the hours it runs on), the
	now-line in the current hour, arrows to the next and previous days, and +.

	→ KEY: a timed entry lasting a day or more ([lastsADay]) is a bar above the hours, like an all-day one, with
	  its start time on its first day and its end time on its last ([dayPlan], [barTimes]). As a block it filled
	  every hour of every day it covered and read its start time each day. One under a day crossing midnight
	  (22:00 to 20:00) stays a block, reading `Until 20:00` on its second day ([blockTimeText]).

	→ GOTCHA: a widget's list can't be scrolled by the app, so "starts at the current hour" is done by
	  starting the list there (one hour back); a row at the top shows the earlier hours when tapped.
*/

/** The day widget. */
class DayWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact

    /** @description Draws the widget from the local copy. */
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        Core.init(context)
        provideContent { DayContent(preview = false) }
    }

    /** @description The widget picker's preview, with made-up events. */
    override suspend fun providePreview(context: Context, widgetCategory: Int) {
        Core.init(context)
        provideContent { DayContent(preview = true) }
    }
}

/** The day widget's receiver. */
class DayWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = DayWidget()

    /** @description Android's own update (every 30 minutes, and when placed): also fetches, when due. */
    override fun onUpdate(context: android.content.Context, appWidgetManager: android.appwidget.AppWidgetManager, appWidgetIds: IntArray) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        Widgets.shown(context)
    }
}

/** Glance state: the day widget shows every hour, not from the current one. */
val EARLIER = booleanPreferencesKey("earlier")

/** ‹ and ›: moves the widget's day; and the "earlier hours" row. */
class DayStep : ActionCallback {
    /** @description Moves the day by `step` (0: back to today), or toggles the earlier hours. */
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val step = parameters[STEP]
        updateAppWidgetState(context, glanceId) { prefs ->
            if (step == null) prefs[EARLIER] = !(prefs[EARLIER] ?: false)
            else {
                prefs[OFFSET] = if (step == 0L) 0L else (prefs[OFFSET] ?: 0L) + step
                prefs[EARLIER] = false
            }
        }
        DayWidget().update(context, glanceId)
    }

    companion object {
        /** Days to move; 0 goes back to today; absent toggles the earlier hours. */
        val STEP = ActionParameters.Key<Long>("step")
    }
}

/** One row of the day's list. */
internal sealed class DayRow {
    /** The "earlier hours" toggle. */
    data class Earlier(val shown: Boolean) : DayRow()

    /** An hour, with the events starting in it and the ones running through it. */
    data class Hour(val hour: Int, val starts: List<Shown>, val through: List<Shown>, val nowMinute: Int?) : DayRow()
}

/** What the day widget draws for one day. */
internal data class DayPlan(
    /** All-day entries and timed ones lasting a day or more ([lastsADay]): bars above the hours, not blocks. */
    val allDay: List<Shown>,
    /** The hour list, led by the "earlier hours" toggle when hours before the first are hidden or shown. */
    val rows: List<DayRow>,
)

/**
 * @description Lays out one day for the day widget: the all-day bars, and the hours from the first worth showing
 * (an hour back from now today; else the first event's hour, at most 8; every hour when `earlier`).
 * @param shown - the occurrences touching `day` (`byDay`)
 * @param now - the wall clock, for the now-line and today's first hour
 */
internal fun dayPlan(shown: List<Shown>, day: LocalDate, today: LocalDate, now: LocalTime, earlier: Boolean): DayPlan {
    val (allDay, timed) = shown.partition { it.occurrence.allDay || lastsADay(it.occurrence) }
    val firstHour = when {
        earlier -> 0
        day == today -> maxOf(0, now.hour - 1)
        else -> minOf(8, timed.minOfOrNull { startHour(it, day) } ?: 8)
    }
    val rows = ArrayList<DayRow>()
    if (firstHour > 0 || earlier) rows.add(DayRow.Earlier(earlier))
    for (h in firstHour..23) {
        val starts = timed.filter { startHour(it, day) == h }
        val through = timed.filter { startHour(it, day) < h && endsAfterHour(it, day, h) }
        rows.add(DayRow.Hour(h, starts, through, if (day == today && now.hour == h) now.minute else null))
    }
    return DayPlan(allDay, rows)
}

/** The times an all-day bar shows, in minutes after midnight. */
data class BarTimes(
    /** A timed entry's start, on its first day; else null. */
    val from: Int?,
    /** A timed entry's end, on its last day; else null. */
    val until: Int?,
)

/** @description The times a bar shows on `day`: none for an all-day entry, as the week view's all-day row does. */
fun barTimes(o: Occurrence, day: LocalDate): BarTimes =
    if (o.allDay) BarTimes(null, null)
    else BarTimes(if (o.start == day) o.startMinutes ?: 0 else null, if (o.end == day) o.endMinutes ?: 0 else null)

/**
 * @description A block's times on `day`: `09:00–10:00` within one day; its start on the first of two days and
 * `Until 20:00` on the second, never the start again.
 */
fun blockTimeText(o: Occurrence, day: LocalDate, clock24: Boolean): String {
    val start = clockText(o.startMinutes ?: 0, clock24)
    return when {
        o.start == o.end -> o.endMinutes?.let { "$start–${clockText(it, clock24)}" } ?: start
        day == o.start -> start
        else -> "Until " + clockText(o.endMinutes ?: 0, clock24)
    }
}

/** @description The widget's whole content. */
@Composable
private fun DayContent(preview: Boolean) {
    val context = LocalContext.current
    val state = widgetState()
    state[VERSION]
    val offset = state[OFFSET] ?: 0L
    val earlier = state[EARLIER] ?: false
    val zone = ZoneId.systemDefault()
    val today = LocalDate.now(zone)
    val day = today.plusDays(offset)
    val prefs = Core.prefs()
    val clock24 = is24(context, prefs)
    val paired = preview || Core.pairing() != null

    Column(modifier = GlanceModifier.fillMaxSize().background(WidgetOptions.card(WidgetOptions.opacity(state))).cornerRadius(20.dp).padding(horizontal = 8.dp, vertical = 4.dp)) {
        Row(modifier = GlanceModifier.fillMaxWidth().height(40.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(R.drawable.ic_chevron_left, "Previous day", actionRunCallback<DayStep>(actionParametersOf(DayStep.STEP to -1L)))
            Text(
                text = dayHeading(day, today),
                modifier = GlanceModifier.defaultWeight().clickable(actionRunCallback<DayStep>(actionParametersOf(DayStep.STEP to 0L))),
                style = TextStyle(color = WidgetColors.of(WidgetColors.text), fontSize = 15.sp, fontWeight = FontWeight.Bold),
                maxLines = 1,
            )
            IconButton(R.drawable.ic_chevron_right, "Next day", actionRunCallback<DayStep>(actionParametersOf(DayStep.STEP to 1L)))
            IconButton(R.drawable.ic_add, "New event", openApp(context, Launches.new(day.toString())))
        }
        if (!paired) {
            NotPaired(context)
            return@Column
        }
        val model = if (preview) sampleModel(today) else CalendarModel.load()
        val plan = dayPlan(model.byDay(day, day, zone)[day].orEmpty(), day, today, LocalTime.now(zone), earlier)
        for (s in plan.allDay.take(3)) AllDayBar(context, s, day, clock24)
        if (plan.allDay.size > 3) Text("+${plan.allDay.size - 3} more", style = TextStyle(color = WidgetColors.of(WidgetColors.muted), fontSize = 11.sp))

        LazyColumn(modifier = GlanceModifier.fillMaxSize()) {
            items(plan.rows) { row ->
                when (row) {
                    is DayRow.Earlier -> EarlierRow(row.shown)
                    is DayRow.Hour -> HourRow(context, row, day, clock24)
                }
            }
        }
    }
}

/** @description `Today, Wed, Dec 9` (or `Tomorrow, …`, or just `Thu, Dec 10`). */
fun dayHeading(day: LocalDate, today: LocalDate): String {
    val date = day.format(DateTimeFormatter.ofPattern("EEE, MMM d", Locale.getDefault()))
    val word = dayText(day, today)
    return if (word == "Today" || word == "Tomorrow" || word == "Yesterday") "$word, $date" else date
}

/** @description The hour an occurrence starts in on `day`; 0 when it began on an earlier day. */
private fun startHour(s: Shown, day: LocalDate): Int =
    if (s.occurrence.start == day) (s.occurrence.startMinutes ?: 0) / 60 else 0

/** @description Whether an occurrence is still running after the start of hour `h` on `day`. */
private fun endsAfterHour(s: Shown, day: LocalDate, h: Int): Boolean {
    val o = s.occurrence
    if (o.end.isAfter(day)) return true
    return (o.endMinutes ?: 0) > h * 60
}

/** @description An all-day event, or a timed one lasting a day or more, as a filled bar: its start time at the left on its first day, its end time at the right on its last. */
@Composable
private fun AllDayBar(context: Context, s: Shown, day: LocalDate, clock24: Boolean) {
    val color = calendarColor(s.entry.color)
    val times = barTimes(s.occurrence, day)
    val title = TextStyle(color = WidgetColors.of(Color.White), fontSize = 12.sp, fontWeight = FontWeight.Medium)
    val time = TextStyle(color = WidgetColors.of(Color.White), fontSize = 12.sp, fontWeight = FontWeight.Bold)
    Box(
        modifier = GlanceModifier.fillMaxWidth().padding(bottom = 2.dp)
            .clickable(openApp(context, Launches.event(s.entry.fileId, if (s.entry.event.rule != null) s.occurrence.original.toString() else null))),
    ) {
        Row(
            modifier = GlanceModifier.fillMaxWidth().background(color.copy(alpha = 0.85f)).cornerRadius(6.dp).padding(horizontal = 6.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            times.from?.let { Text(clockText(it, clock24) + " ", style = time, maxLines = 1) }
            Text(text = s.entry.event.title, modifier = GlanceModifier.defaultWeight(), style = title, maxLines = 1)
            times.until?.let { Text(" " + clockText(it, clock24), style = time, maxLines = 1) }
        }
    }
}

/** @description The "earlier hours" toggle row. */
@Composable
private fun EarlierRow(shown: Boolean) {
    Text(
        text = if (shown) "Hide earlier hours" else "Earlier hours",
        modifier = GlanceModifier.fillMaxWidth().padding(vertical = 4.dp, horizontal = 4.dp).clickable(actionRunCallback<DayStep>()),
        style = TextStyle(color = WidgetColors.of(WidgetColors.muted), fontSize = 12.sp),
    )
}

/** @description One hour: its label, the now-line, and its events. */
@Composable
private fun HourRow(context: Context, row: DayRow.Hour, day: LocalDate, clock24: Boolean) {
    Row(modifier = GlanceModifier.fillMaxWidth().padding(vertical = 2.dp)) {
        Text(
            text = clockText(row.hour * 60, clock24),
            modifier = GlanceModifier.width(46.dp).padding(top = 1.dp),
            style = TextStyle(color = WidgetColors.of(WidgetColors.faint), fontSize = 11.sp),
        )
        Column(modifier = GlanceModifier.defaultWeight()) {
            Box(modifier = GlanceModifier.fillMaxWidth().height(1.dp).background(WidgetColors.divider)) {}
            if (row.nowMinute != null) NowLine(row.nowMinute, clock24, row.hour)
            for (s in row.through) {
                val color = calendarColor(s.entry.color)
                Box(modifier = GlanceModifier.fillMaxWidth().height(4.dp).padding(top = 1.dp).background(color.copy(alpha = 0.6f)).cornerRadius(2.dp)) {}
            }
            for (s in row.starts) EventBlock(context, s, day, clock24)
            Spacer(GlanceModifier.height(if (row.starts.isEmpty()) 24.dp else 2.dp))
        }
    }
}

/** @description The red now-line with the time. */
@Composable
private fun NowLine(minute: Int, clock24: Boolean, hour: Int) {
    Row(modifier = GlanceModifier.fillMaxWidth().padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(modifier = GlanceModifier.size(7.dp).background(WidgetColors.now).cornerRadius(4.dp)) {}
        Box(modifier = GlanceModifier.defaultWeight().height(2.dp).background(WidgetColors.now)) {}
        Text(
            text = " " + clockText(hour * 60 + minute, clock24),
            style = TextStyle(color = WidgetColors.of(WidgetColors.now), fontSize = 10.sp, fontWeight = FontWeight.Bold),
        )
    }
}

/** @description An event starting in this hour (or carried over from yesterday): a tinted block with its times and title. */
@Composable
private fun EventBlock(context: Context, s: Shown, day: LocalDate, clock24: Boolean) {
    val color = calendarColor(s.entry.color)
    val o = s.occurrence
    val times = blockTimeText(o, day, clock24)
    Row(
        modifier = GlanceModifier.fillMaxWidth().padding(top = 2.dp)
            .clickable(openApp(context, Launches.event(s.entry.fileId, if (s.entry.event.rule != null) o.original.toString() else null))),
    ) {
        Box(modifier = GlanceModifier.width(3.dp).height(36.dp).background(color).cornerRadius(2.dp)) {}
        Column(modifier = GlanceModifier.defaultWeight().background(color.copy(alpha = 0.28f)).cornerRadius(6.dp).padding(horizontal = 6.dp, vertical = 3.dp)) {
            Text(s.entry.event.title, style = TextStyle(color = WidgetColors.of(WidgetColors.text), fontSize = 13.sp, fontWeight = FontWeight.Medium), maxLines = 1)
            Text(times + (s.entry.event.location?.let { " · $it" } ?: ""), style = TextStyle(color = WidgetColors.of(WidgetColors.muted), fontSize = 11.sp), maxLines = 1)
        }
    }
}
