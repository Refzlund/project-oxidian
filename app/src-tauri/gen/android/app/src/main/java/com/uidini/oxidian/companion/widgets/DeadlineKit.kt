package com.uidini.oxidian.companion.widgets

import android.appwidget.AppWidgetManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.text.SpannableString
import android.text.style.StyleSpan
import android.util.TypedValue
import android.widget.RemoteViews
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.action.Action
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.AndroidRemoteViews
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.ContentScale
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.uidini.oxidian.companion.R
import com.uidini.oxidian.companion.core.Launches
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.concurrent.TimeUnit

/*
	──────────────────────────────
	   Drawing deadlines in a widget
	──────────────────────────────
	The pieces the list widget's Deadlines section (AgendaWidget.kt) and the deadline strip (StripWidget.kt)
	are built from: text that can carry a shadow, the countdown (or the red "2d late" pill), the bar, the ring,
	a bar row, a bar tile and a ring tile. What to draw is decided in DeadlineLayout.kt.

	→ NOTE: shadowed text is a plain TextView layout (res/layout/deadline_text_*.xml) sent through
	  `AndroidRemoteViews`, because Glance's `Text` has no shadow. Drawing the text into bitmaps was the other
	  way; it would have sent a picture per line (far more of the payload a widget may send, see
	  `AGENDA_MAX_ROWS`) and lost the launcher's own text rendering and font scaling. The shadow's size is in
	  the style `DeadlineShadow`, given per screen density in values-*dpi/deadline_styles.xml, because a
	  TextView's shadow radius is in pixels and can't be set from a widget at run time.
	→ NOTE: a ring is a bitmap (Glance has no determinate circular indicator); only the ring and its countdown
	  are drawn, the title and the dot under it are views.
	→ GOTCHA: `cornerRadius` only rounds on Android 12+; older phones draw the pill and the bar square.
*/

/** The bar's empty part: white at 15%. */
private val TRACK = Color(0x26FFFFFF)

/** The most pixels per dp a ring is drawn at: enough to be sharp, and keeps five rings small to send. */
private const val RING_MAX_SCALE = 2.5f

/** A ring's stroke, dp. */
private const val RING_STROKE = 5f

/**
 * @description Text in a widget: Glance's own `Text`, or with `shadow` a TextView carrying a soft shadow
 * (`0 1px 3px #00000080`), for light text over a see-through card.
 * @param text - what it says
 * @param color - its colour
 * @param size - its size, sp
 * @param modifier - its box; the text sits at its start (or centre with `center`) and ellipsizes at its end
 * @param bold - bold
 * @param shadow - with a shadow (see [textShadow])
 * @param lines - 1 or 2
 * @param center - centred in its box
 */
@Composable
fun WidgetText(
    text: String,
    color: Color,
    size: TextUnit,
    modifier: GlanceModifier = GlanceModifier,
    bold: Boolean = false,
    shadow: Boolean = false,
    lines: Int = 1,
    center: Boolean = false,
) {
    if (!shadow) {
        Text(
            text = text,
            modifier = modifier,
            style = TextStyle(
                color = WidgetColors.of(color),
                fontSize = size,
                fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal,
                textAlign = if (center) TextAlign.Center else TextAlign.Start,
            ),
            maxLines = lines,
        )
        return
    }
    val context = LocalContext.current
    val views = RemoteViews(context.packageName, if (lines > 1) R.layout.deadline_text_lines else R.layout.deadline_text_line)
    val styled: CharSequence = if (bold) SpannableString(text).apply { setSpan(StyleSpan(Typeface.BOLD), 0, length, 0) } else text
    views.setTextViewText(R.id.deadline_text, styled)
    views.setTextColor(R.id.deadline_text, color.toArgb())
    views.setTextViewTextSize(R.id.deadline_text, TypedValue.COMPLEX_UNIT_SP, size.value)
    // The TextView wraps its text, so its box places it: at the start, or centred.
    Box(modifier = modifier, contentAlignment = if (center) Alignment.Center else Alignment.CenterStart) {
        AndroidRemoteViews(views)
    }
}

/** @description The due date as a tile writes it: "Dec 18". */
fun dueLabel(day: LocalDate): String = day.format(DateTimeFormatter.ofPattern("MMM d", Locale.getDefault()))

/** Glance state: the fileId of the deadline selected on this widget (any kind; each widget keeps its own). */
val SELECTED_DEADLINE = stringPreferencesKey("deadlines.selected")

/** Glance state: when [SELECTED_DEADLINE] was selected, epoch ms (a list widget's or strip's lapses: [passingSelection]). */
val SELECTED_AT = longPreferencesKey("deadlines.selectedAt")

/**
 * A tap on a deadline that isn't selected: selects it. Shared by every widget that draws deadlines.
 * → GOTCHA: only selecting runs here. Opening the selected one's entry is decided while drawing
 *   ([tapAction]): a callback runs in the background, and Android may refuse to start an activity from there.
 * → NOTE: so a double-tap doesn't open (the design allows it): a second tap before the redraw still carries
 *   this Select. Opening takes a tap on the one already drawn as selected, on every widget.
 */
class DeadlineSelect : ActionCallback {
    /**
     * @description Stores the tapped deadline as the widget's selected one and redraws that widget; on a list
     * widget or strip, also lets it go once its second tap is due no more ([SelectionLapse]).
     */
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val fileId = parameters[FILE_ID] ?: return
        val at = System.currentTimeMillis()
        updateAppWidgetState(context, glanceId) { prefs ->
            prefs[SELECTED_DEADLINE] = fileId
            prefs[SELECTED_AT] = at
        }
        val widgetId = GlanceAppWidgetManager(context).getAppWidgetId(glanceId)
        // RECOVER: no kind means the widget left the home screen since the tap; there is nothing to redraw.
        val kind = WidgetSettings.kindOf(context, widgetId)?.let(WidgetKinds::named) ?: return
        kind.make().update(context, glanceId)
        if (kind.name in Widgets.PASSING_SELECTION_KINDS) SelectionLapse.schedule(context, widgetId, fileId, at)
    }

    companion object {
        /** The tapped deadline's entry. */
        val FILE_ID = ActionParameters.Key<String>("fileId")
    }
}

/**
 * Lets a list widget's or strip's selected deadline go once its second tap is due no more ([SELECTION_LASTS_MS]),
 * and redraws the widget, unless something has been selected there since. Drawing already ignores a lapsed
 * selection ([passingSelection]); this redraw is what takes its mark away.
 * → GOTCHA: WorkManager, not a coroutine with a delay. The tap's callback leaves no screen open, so Android may end
 *   the app's process within the wait, and a redraw waiting in it would go with it.
 */
class SelectionLapse(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    /** @description Clears the selection if it's still the one scheduled, then redraws the widget. */
    override suspend fun doWork(): Result {
        val app = applicationContext
        val widgetId = inputData.getInt(WIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val fileId = inputData.getString(FILE_ID)
        val selectedAt = inputData.getLong(SELECTED_AT_MS, 0L)
        // RECOVER: no kind means the widget left the home screen within the wait; there is nothing to clear.
        val kind = WidgetSettings.kindOf(app, widgetId)?.let(WidgetKinds::named) ?: return Result.success()
        val id = GlanceAppWidgetManager(app).getGlanceIdBy(widgetId)
        var lapsed = false
        updateAppWidgetState(app, id) { prefs ->
            if (prefs[SELECTED_DEADLINE] == fileId && prefs[SELECTED_AT] == selectedAt) {
                prefs.remove(SELECTED_DEADLINE)
                prefs.remove(SELECTED_AT)
                lapsed = true
            }
        }
        if (lapsed) kind.make().update(app, id)
        return Result.success()
    }

    companion object {
        private const val WIDGET_ID = "widgetId"
        private const val FILE_ID = "fileId"
        private const val SELECTED_AT_MS = "selectedAt"

        /**
         * @description Schedules the lapse of one widget's selection, replacing the one before (a newer tap's wins).
         * @param widgetId - the app widget id
         * @param fileId - the deadline selected
         * @param selectedAt - when it was selected (`SELECTED_AT`), epoch ms
         */
        fun schedule(context: Context, widgetId: Int, fileId: String, selectedAt: Long) {
            val work = OneTimeWorkRequestBuilder<SelectionLapse>()
                .setInitialDelay(SELECTION_LASTS_MS, TimeUnit.MILLISECONDS)
                .setInputData(workDataOf(WIDGET_ID to widgetId, FILE_ID to fileId, SELECTED_AT_MS to selectedAt))
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork("deadline-selection-$widgetId", ExistingWorkPolicy.REPLACE, work)
        }
    }
}

/** @description The action a deadline's tap runs: selecting it in the background, or opening its entry. */
fun tapAction(context: Context, tap: DeadlineTap): Action = when (tap) {
    is DeadlineTap.Open -> openApp(context, Launches.event(tap.fileId, tap.original))
    is DeadlineTap.Select -> actionRunCallback<DeadlineSelect>(actionParametersOf(DeadlineSelect.FILE_ID to tap.fileId))
}

/*
	The selected look: a selected deadline's bar or ring is drawn thicker, and nothing is drawn round or behind it.
	→ GOTCHA: the owner rejected both boxes. 0.1.7 put a block in the note's own colour behind the deadline: its
	  countdown, in that same colour, couldn't be read, and on a see-through widget it read as a background. 0.1.8
	  drew a thin outline instead, which read as a border. Keep the cue on the bar or ring itself.
*/

/** A bar's thickness, dp, and a selected deadline's. */
private const val BAR_DP = 4f
private const val BAR_SELECTED_DP = 6f

/**
 * How much thicker a selected deadline's ring is drawn.
 * → NOTE: it thickens inward, so a countdown that only just fits ("Tomorrow", an overdue pill) is drawn a little
 *   smaller while its ring is selected.
 */
private const val RING_SELECTED_STROKE = 1.4f

/** @description A round dot in a deadline's own colour. */
@Composable
fun DeadlineDot(color: Color, size: Dp) {
    Box(modifier = GlanceModifier.size(size).background(color).cornerRadius(size / 2)) {}
}

/**
 * @description The countdown in its accent colour, or for an overdue deadline the solid red pill with white
 * "2d late".
 * @param d - the deadline
 * @param size - the countdown's size; the pill's text is a little smaller so the pill stays the same height
 * @param shadow - the countdown's shadow (the pill needs none)
 */
@Composable
fun Countdown(d: DeadlineShown, size: TextUnit, shadow: Boolean) {
    if (!d.overdue) {
        WidgetText(d.countdown, d.accent, size, bold = true, shadow = shadow)
        return
    }
    Box(modifier = GlanceModifier.background(LATE_PILL).cornerRadius(7.dp).padding(horizontal = 6.dp, vertical = 1.dp)) {
        Text(d.countdown, style = TextStyle(color = WidgetColors.of(Color.White), fontSize = (size.value * 0.8f).sp, fontWeight = FontWeight.Bold), maxLines = 1)
    }
}

/**
 * @description A thin bar: the track, and the fill in the deadline's accent colour from the left. A selected
 * deadline's is thicker; every bar sits in a box as tall as a selected one, so selecting moves nothing.
 * @param fill - 0 to 1
 * @param width - the bar's width (Glance has no fractional width, so the fill's is worked out from it)
 * @param selected - the deadline is the widget's selected one
 */
@Composable
fun DeadlineBar(fill: Float, color: Color, width: Dp, selected: Boolean) {
    val height = (if (selected) BAR_SELECTED_DP else BAR_DP).dp
    Box(modifier = GlanceModifier.width(width).height(BAR_SELECTED_DP.dp), contentAlignment = Alignment.CenterStart) {
        Box(modifier = GlanceModifier.width(width).height(height).background(TRACK).cornerRadius(height / 2)) {
            Box(modifier = GlanceModifier.width(barFillWidth(fill, width.value, height.value).dp).height(height).background(color).cornerRadius(height / 2)) {}
        }
    }
}

/**
 * @description The list widget's bar row: the dot, centred on the whole row; the title with the countdown at
 * the right; the bar under them. A tap selects it; a tap on the selected one opens the entry.
 * @param width - the row's width
 * @param selected - the widget's selected deadline's fileId, or null
 */
@Composable
fun DeadlineBarRow(d: DeadlineShown, width: Dp, shadow: Boolean, selected: String?) {
    val context = LocalContext.current
    Row(
        modifier = GlanceModifier.fillMaxWidth().padding(vertical = 5.dp)
            .clickable(tapAction(context, deadlineTap(d.fileId, d.original, selected))),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        DeadlineDot(d.identity, 8.dp)
        Spacer(GlanceModifier.width(8.dp))
        Column(modifier = GlanceModifier.defaultWeight()) {
            Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                WidgetText(d.title, WidgetColors.text, 15.sp, GlanceModifier.defaultWeight(), bold = true, shadow = shadow)
                Spacer(GlanceModifier.width(6.dp))
                Countdown(d, 14.sp, shadow)
            }
            Spacer(GlanceModifier.height(5.dp))
            DeadlineBar(d.fill, d.accent, width - 16.dp, d.fileId == selected)
        }
    }
}

/**
 * @description The strip's bar tile: the title, the countdown with the dot and due date at the right, and the
 * bar, all from the left edge and centred vertically. Overdue: the pill, and the dot alone at the right. A tap
 * selects it; a tap on the selected one opens the entry.
 * @param width - the tile's width (`StripLayout.tileWidth`): the bar's
 * @param titleLines - 1 or 2
 * @param selected - the widget's selected deadline's fileId, or null
 */
@Composable
fun DeadlineTile(d: DeadlineShown, width: Dp, titleLines: Int, shadow: Boolean, selected: String?, modifier: GlanceModifier) {
    val context = LocalContext.current
    Column(
        modifier = modifier.fillMaxHeight().clickable(tapAction(context, deadlineTap(d.fileId, d.original, selected))),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        WidgetText(d.title, WidgetColors.text, 12.sp, GlanceModifier.fillMaxWidth(), bold = true, shadow = shadow, lines = titleLines)
        Spacer(GlanceModifier.height(4.dp))
        Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Countdown(d, 19.sp, shadow)
            Spacer(GlanceModifier.defaultWeight())
            DeadlineDot(d.identity, 7.dp)
            if (!d.overdue) {
                Spacer(GlanceModifier.width(5.dp))
                WidgetText(dueLabel(d.due), WidgetColors.muted, 11.sp, shadow = shadow)
            }
        }
        Spacer(GlanceModifier.height(5.dp))
        DeadlineBar(d.fill, d.accent, width, d.fileId == selected)
    }
}

/**
 * @description A ring tile: the ring with the countdown inside, the title under it, and the dot. A tap selects it;
 * a tap on the selected one opens the entry.
 * @param width - the tile's width
 * @param ring - the ring's full size
 * @param selected - the widget's selected deadline's fileId, or null
 */
@Composable
fun DeadlineRingTile(d: DeadlineShown, width: Dp, ring: Dp, shadow: Boolean, selected: String?, modifier: GlanceModifier = GlanceModifier) {
    val context = LocalContext.current
    Column(
        modifier = modifier.width(width).clickable(tapAction(context, deadlineTap(d.fileId, d.original, selected))),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Image(
            provider = ImageProvider(renderRing(context, d, ring.value, shadow, d.fileId == selected)),
            contentDescription = "${d.title}, ${d.countdown}",
            modifier = GlanceModifier.size(ring),
            contentScale = ContentScale.Fit,
        )
        Spacer(GlanceModifier.height(3.dp))
        WidgetText(d.title, WidgetColors.text, 11.sp, GlanceModifier.width(width - 4.dp), bold = true, shadow = shadow, center = true)
        Spacer(GlanceModifier.height(3.dp))
        DeadlineDot(d.identity, 6.dp)
    }
}

/**
 * @description Draws a ring: the track, the arc of the fill from 12 o'clock clockwise in the accent colour, and
 * the countdown inside (in the red pill when overdue).
 * @param sizeDp - the ring's full size, stroke included, dp
 * @param shadow - a shadow under the countdown, as the widget's other light text has
 * @param selected - the deadline is the widget's selected one: its ring is drawn thicker
 * @returns a square bitmap at the screen's density (capped at [RING_MAX_SCALE])
 */
fun renderRing(context: Context, d: DeadlineShown, sizeDp: Float, shadow: Boolean, selected: Boolean): Bitmap {
    val metrics = context.resources.displayMetrics
    val scale = minOf(metrics.density, RING_MAX_SCALE)
    val fontScale = context.resources.configuration.fontScale.coerceIn(0.85f, 1.3f)
    val px = (sizeDp * scale).toInt().coerceAtLeast(1)
    val bitmap = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)

    val stroke = RING_STROKE * scale * (sizeDp / RING_MAX).coerceIn(0.7f, 1f) * (if (selected) RING_SELECTED_STROKE else 1f)
    val inset = stroke / 2 + 1
    val oval = RectF(inset, inset, px - inset, px - inset)
    val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = stroke
        strokeCap = Paint.Cap.ROUND
    }
    canvas.drawArc(oval, 0f, 360f, false, line.apply { color = TRACK.toArgb() })
    // A sliver at least, so an empty ring still shows where it starts (the design's 8°).
    canvas.drawArc(oval, -90f, maxOf(8f, d.fill * 359.9f), false, line.apply { color = d.accent.toArgb() })

    val label = ringLabel(d)
    val room = oval.width() - stroke - 4 * scale
    val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        textAlign = Paint.Align.CENTER
        textSize = (if (label.length > 4) 11f else 14f) * scale * fontScale * (sizeDp / RING_MAX).coerceIn(0.7f, 1f)
    }
    // "Tomorrow" in a small ring: shrunk until it fits inside.
    val pad = if (d.overdue) 8 * scale else 0f
    while (text.measureText(label) + pad > room && text.textSize > 6 * scale) text.textSize *= 0.92f
    val cx = px / 2f
    val baseline = px / 2f - (text.descent() + text.ascent()) / 2
    if (d.overdue) {
        val half = text.measureText(label) / 2 + 4 * scale
        val h = text.textSize * 0.75f
        val pill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = LATE_PILL.toArgb() }
        canvas.drawRoundRect(RectF(cx - half, px / 2f - h, cx + half, px / 2f + h), h, h, pill)
        text.color = Color.White.toArgb()
    } else {
        text.color = d.accent.toArgb()
        if (shadow) text.setShadowLayer(3 * scale, 0f, 1 * scale, 0x80000000.toInt())
    }
    canvas.drawText(label, cx, baseline, text)
    return bitmap
}
