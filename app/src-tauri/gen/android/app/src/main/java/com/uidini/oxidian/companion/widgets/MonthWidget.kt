package com.uidini.oxidian.companion.widgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.compose.ui.unit.DpSize
import androidx.glance.LocalSize
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.ContentScale
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import com.uidini.oxidian.companion.R
import com.uidini.oxidian.companion.core.CalendarModel
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.Launches
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.TextStyle as DateTextStyle
import java.util.Locale

/*
	──────────────────────────────
	      The month widget
	──────────────────────────────
	Samsung's month widget: ‹ DEC › to move between months (kept per widget), the pencil (write on the
	calendar), + (a new event) and today's number (open today); then the grid. Tapping a day opens the app
	on it; the smallest sizes show dots instead of titles.
*/

/** The month widget. */
class MonthWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact

    /** @description Draws the widget from the local copy. */
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        Core.init(context)
        provideContent { MonthContent(preview = false) }
    }

    /** @description The widget picker's preview, with made-up events. */
    override suspend fun providePreview(context: Context, widgetCategory: Int) {
        Core.init(context)
        provideContent { MonthContent(preview = true) }
    }
}

/** The month widget's receiver (what the manifest names). */
class MonthWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = MonthWidget()

    /** @description Android's own update (every 30 minutes, and when placed): also fetches, when due. */
    override fun onUpdate(context: android.content.Context, appWidgetManager: android.appwidget.AppWidgetManager, appWidgetIds: IntArray) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        Widgets.shown(context)
    }
}

/** ‹ and ›: moves the widget's month. */
class MonthStep : ActionCallback {
    /** @description Adds `delta` months to the widget's month, and redraws it. */
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val delta = parameters[STEP] ?: 0L
        updateAppWidgetState(context, glanceId) { prefs -> prefs[OFFSET] = if (delta == 0L) 0L else (prefs[OFFSET] ?: 0L) + delta }
        MonthWidget().update(context, glanceId)
    }

    companion object {
        /** How many months to move; 0 goes back to this month. */
        val STEP = ActionParameters.Key<Long>("step")
    }
}

/** @description The widget's whole content. */
@Composable
private fun MonthContent(preview: Boolean) {
    val context = LocalContext.current
    val state = widgetState()
    // Read so a bump of VERSION recomposes with the new local copy.
    state[VERSION]
    val offset = state[OFFSET] ?: 0L
    val zone = ZoneId.systemDefault()
    val today = LocalDate.now(zone)
    val month = YearMonth.from(today).plusMonths(offset)
    val prefs = Core.prefs()
    val paired = preview || Core.pairing() != null

    Column(
        modifier = GlanceModifier.fillMaxSize().background(WidgetOptions.card(WidgetOptions.opacity(state))).cornerRadius(20.dp).padding(horizontal = 6.dp, vertical = 4.dp),
    ) {
        MonthHeader(context, month, today, isThisMonth = offset == 0L)
        WeekdayLabels(prefs.weekStart)
        if (!paired) {
            NotPaired(context)
        } else {
            val model = if (preview) sampleModel(today) else CalendarModel.load()
            MonthGridBox(context, model, month, today, prefs.weekStart, preview)
        }
    }
}

/** @description The header row: ‹ MONTH › … pencil, +, today. */
@Composable
private fun MonthHeader(context: Context, month: YearMonth, today: LocalDate, isThisMonth: Boolean) {
    val name = month.month.getDisplayName(DateTextStyle.SHORT, Locale.getDefault()).uppercase().trimEnd('.') +
        if (month.year != today.year) " ${month.year}" else ""
    Row(modifier = GlanceModifier.fillMaxWidth().height(40.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(R.drawable.ic_chevron_left, "Previous month", actionRunCallback<MonthStep>(actionParametersOf(MonthStep.STEP to -1L)))
        Text(
            text = name,
            modifier = GlanceModifier.padding(horizontal = 4.dp).clickable(actionRunCallback<MonthStep>(actionParametersOf(MonthStep.STEP to 0L))),
            style = TextStyle(color = WidgetColors.of(WidgetColors.text), fontSize = 17.sp, fontWeight = FontWeight.Bold),
        )
        IconButton(R.drawable.ic_chevron_right, "Next month", actionRunCallback<MonthStep>(actionParametersOf(MonthStep.STEP to 1L)))
        Spacer(GlanceModifier.defaultWeight())
        IconButton(R.drawable.ic_pencil, "Write on the calendar", openApp(context, Launches.write(null)))
        IconButton(R.drawable.ic_add, "New event", openApp(context, Launches.new(if (isThisMonth) today.toString() else month.atDay(1).toString())))
        Box(
            modifier = GlanceModifier.size(32.dp).clickable(openApp(context, Launches.day(today.toString()))),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                modifier = GlanceModifier.size(22.dp).background(ImageProvider(R.drawable.bg_today_outline)),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = today.dayOfMonth.toString(),
                    style = TextStyle(color = WidgetColors.of(WidgetColors.text), fontSize = 12.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center),
                )
            }
        }
    }
}

/** @description M T W T F S S (or from Sunday), Sunday in red. */
@Composable
private fun WeekdayLabels(weekStart: Int) {
    val first = if (weekStart == 7) DayOfWeek.SUNDAY else DayOfWeek.MONDAY
    Row(modifier = GlanceModifier.fillMaxWidth().height(20.dp), verticalAlignment = Alignment.CenterVertically) {
        for (i in 0 until 7) {
            val dow = first.plus(i.toLong())
            Text(
                text = dow.getDisplayName(DateTextStyle.NARROW, Locale.getDefault()),
                modifier = GlanceModifier.defaultWeight(),
                style = TextStyle(
                    color = WidgetColors.of(if (dow == DayOfWeek.SUNDAY) WidgetColors.sunday else WidgetColors.muted),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    textAlign = TextAlign.Center,
                ),
            )
        }
    }
}

/** @description The drawn grid, with a tappable day laid over each cell. */
@Composable
private fun MonthGridBox(context: Context, model: CalendarModel, month: YearMonth, today: LocalDate, weekStart: Int, preview: Boolean) {
    // → GOTCHA: a generated picker preview reports a tiny LocalSize, so its picture came out a few pixels
    //   wide and was stretched into a blur. Draw previews at the widget's 4×4 default size instead.
    val size = if (preview) DpSize(300.dp, 300.dp) else LocalSize.current
    val density = context.resources.displayMetrics.density
    // Capped so a big widget's picture stays well inside what a widget may hold in memory.
    val scale = minOf(density, 2.5f)
    val gridW = ((size.width.value - 12f) * scale).toInt()
    val gridH = ((size.height.value - 8f - 40f - 20f) * scale).toInt()
    val days = monthDays(month, weekStart)
    val zone = ZoneId.systemDefault()
    val byDay = model.byDay(days.first(), days.last(), zone)
    val cells = days.map { MonthCell(it, YearMonth.from(it) == month, byDay[it].orEmpty(), model.ink[it]) }
    val metrics = GridMetrics(scale, context.resources.configuration.fontScale)
    val rows = days.size / 7

    Box(modifier = GlanceModifier.fillMaxSize()) {
        if (gridW > 0 && gridH > 0) {
            Image(
                provider = ImageProvider(renderMonthGrid(cells, today, gridW, gridH, metrics)),
                contentDescription = null,
                modifier = GlanceModifier.fillMaxSize(),
                contentScale = ContentScale.FillBounds,
            )
        }
        Column(modifier = GlanceModifier.fillMaxSize()) {
            for (r in 0 until rows) {
                Row(modifier = GlanceModifier.fillMaxWidth().defaultWeight()) {
                    for (c in 0 until 7) {
                        val day = days[r * 7 + c]
                        Box(modifier = GlanceModifier.defaultWeight().fillMaxHeight().clickable(openApp(context, Launches.day(day.toString())))) {}
                    }
                }
            }
        }
    }
}

/** @description What a widget shows before the phone is paired: a tap opens the app's pairing screen. */
@Composable
fun NotPaired(context: Context) {
    Box(
        modifier = GlanceModifier.fillMaxSize().clickable(openAppPlain(context)),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = "Open the app to pair it with your vault",
            modifier = GlanceModifier.padding(12.dp).width(220.dp),
            style = TextStyle(color = WidgetColors.of(WidgetColors.muted), fontSize = 13.sp, textAlign = TextAlign.Center),
        )
    }
}
