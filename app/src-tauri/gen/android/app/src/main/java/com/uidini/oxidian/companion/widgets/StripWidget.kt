package com.uidini.oxidian.companion.widgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.padding
import androidx.glance.layout.width
import com.uidini.oxidian.companion.core.CalendarModel
import com.uidini.oxidian.companion.core.Core
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/*
	──────────────────────────────
	   The deadline strip (W3)
	──────────────────────────────
	A 4×1 widget for the free row of the home screen: the present deadlines, 1–3 as bar tiles sharing the row
	(title, countdown, bar from the left edge; the dot by the due date at the right), 4 or more as rings, or
	rings always with "Always show rings". No background by default, so its light text has a shadow. Which
	deadlines and which layout is decided in DeadlineLayout.kt (`pickDeadlines`, `stripLayout`). A tap selects
	a deadline (kept per widget, drawn on a block in its own colour); a tap on the selected one opens its entry.
*/

/** The size a generated picker preview is drawn for: the design's row, 386 by 92 dp. */
private val PREVIEW_SIZE = DpSize(386.dp, 92.dp)

/** The strip's inner padding while it has a card behind it, so the text doesn't touch the card's edge. */
private val CARD_PADDING = 10.dp

/** The deadline strip widget. */
class StripWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact

    /** @description Draws the widget from the local copy. */
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        Core.init(context)
        provideContent { StripContent(preview = false) }
    }

    /** @description The widget picker's preview, with made-up deadlines. */
    override suspend fun providePreview(context: Context, widgetCategory: Int) {
        Core.init(context)
        provideContent { StripContent(preview = true) }
    }
}

/** The deadline strip's receiver. */
class StripWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = StripWidget()

    /** @description Android's own update (every 30 minutes, and when placed): also fetches, when due. */
    override fun onUpdate(context: Context, appWidgetManager: android.appwidget.AppWidgetManager, appWidgetIds: IntArray) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        Widgets.shown(context)
    }
}

/** @description The widget's whole content. */
@Composable
private fun StripContent(preview: Boolean) {
    val context = LocalContext.current
    val state = widgetState()
    state[VERSION]
    // → NOTE: the picker's preview is on the card: the picker's own background is often light, and the strip's
    //   light text would vanish on it. Placed, the strip has none until its settings give it one.
    val opacity = if (preview) WidgetOptions.DEFAULT_OPACITY else WidgetOptions.opacity(state, WidgetOptions.defaultOpacity("strip"))
    val shadow = textShadow(opacity)
    val pad = if (opacity > 0) CARD_PADDING else 0.dp
    val size = if (preview) PREVIEW_SIZE else LocalSize.current
    val paired = preview || Core.pairing() != null

    Box(
        modifier = GlanceModifier.fillMaxSize().background(WidgetOptions.card(opacity)).cornerRadius(20.dp).padding(horizontal = pad),
        contentAlignment = Alignment.Center,
    ) {
        if (!paired) {
            StripMessage(context, "Open the app to pair it with your vault", shadow)
            return@Box
        }
        val zone = ZoneId.systemDefault()
        val model = if (preview) sampleModel(LocalDate.now(zone)) else CalendarModel.load()
        val options = DeadlineOptions.of(state)
        val deadlines = pickDeadlines(model.deadlines(Instant.now(), zone), options)
        val layout = stripLayout(deadlines, options.alwaysRings, size.width.value - 2 * pad.value, size.height.value)
        when {
            layout.shown.isEmpty() -> StripMessage(context, "No deadlines coming up", shadow)
            layout.rings -> StripRings(layout, shadow, state[SELECTED_DEADLINE])
            else -> StripBars(layout, shadow, state[SELECTED_DEADLINE])
        }
    }
}

/**
 * @description The bar tiles, sharing the row with the app icons' gap between them.
 * @param selected - the widget's selected deadline's fileId, or null
 */
@Composable
private fun StripBars(layout: StripLayout, shadow: Boolean, selected: String?) {
    Row(modifier = GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
        layout.shown.forEachIndexed { i, d ->
            // Spacers are safe here only because bars stop at STRIP_MAX_BARS: 3 bars are 5 children (see ROW_MAX_ITEMS).
            // Each tile has its own TILE_PAD margin, so the text columns stay STRIP_BAR_GAP apart.
            if (i > 0) Spacer(GlanceModifier.width((STRIP_BAR_GAP - 2 * TILE_PAD).dp))
            DeadlineTile(d, layout.tileWidth.dp, layout.titleLines, shadow, selected, GlanceModifier.defaultWeight())
        }
    }
}

/**
 * @description The ring tiles, centred in the row.
 * @param selected - the widget's selected deadline's fileId, or null
 */
@Composable
private fun StripRings(layout: StripLayout, shadow: Boolean, selected: String?) {
    Row(
        modifier = GlanceModifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        layout.shown.forEachIndexed { i, d ->
            // The gap is padding round the tile, not a Spacer, which would be a second child per ring (see ROW_MAX_ITEMS).
            Box(modifier = GlanceModifier.padding(start = if (i > 0) STRIP_RING_GAP.dp else 0.dp)) {
                DeadlineRingTile(d, layout.tileWidth.dp, layout.ring.dp, shadow, selected)
            }
        }
    }
}

/** @description A line in place of the deadlines (not paired, or none present); a tap opens the app. */
@Composable
private fun StripMessage(context: Context, text: String, shadow: Boolean) {
    Box(modifier = GlanceModifier.fillMaxSize().clickable(openAppPlain(context)), contentAlignment = Alignment.Center) {
        WidgetText(text, WidgetColors.muted, 13.sp, shadow = shadow, center = true)
    }
}
