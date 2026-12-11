package com.uidini.oxidian.companion.widgets

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.util.Log
import com.uidini.oxidian.companion.core.CompanionException
import androidx.compose.ui.graphics.Color
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.state.getAppWidgetState
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.state.PreferencesGlanceStateDefinition
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject

/*
	──────────────────────────────
	      One widget's options
	──────────────────────────────
	What each placed widget may set for itself: how see-through its card is, and (the list widget) how
	many days ahead it shows. Kept in that widget's Glance state, so two widgets of a kind can differ, and
	set from the app's widget settings screen (Launch `widget-settings`), opened from the widget's own
	Settings on the home screen (`WidgetConfigActivity`).
*/

/** Glance state: the card's opacity, in percent (0 = only the text, 100 = solid). */
val OPACITY = intPreferencesKey("opacity")

/** Glance state: how many days ahead the list widget shows, today included. */
val DAYS = intPreferencesKey("days")

/** The options' defaults and limits, and reading them from a widget's state. */
object WidgetOptions {
    /** The card's opacity before anyone changes it: the original `#D91C1B1F` (0xD9 ≈ 85%). */
    const val DEFAULT_OPACITY = 85

    /** The list widget's days ahead before anyone changes it. */
    const val DEFAULT_DAYS = 60

    /**
     * The most days ahead the list widget may show (its rows are capped anyway, `AGENDA_MAX_ROWS`).
     * → KEY: the settings screen offers up to the same: `DAY_CHOICES` in app/src/lib/settings/widget-options.ts.
     */
    const val MAX_DAYS = 60

    /** The card's colour, without its alpha. */
    private const val CARD_RGB = 0x1C1B1FL

    /** @description A widget's opacity, the default when unset, clamped to 0–100. */
    fun opacity(state: Preferences): Int = (state[OPACITY] ?: DEFAULT_OPACITY).coerceIn(0, 100)

    /** @description A list widget's days ahead, the default when unset, clamped to 1–`MAX_DAYS`. */
    fun days(state: Preferences): Int = (state[DAYS] ?: DEFAULT_DAYS).coerceIn(1, MAX_DAYS)

    /** @description The card's colour at an opacity in percent. */
    fun card(opacity: Int): Color {
        val alpha = Math.round(opacity.coerceIn(0, 100) * 255 / 100f).toLong()
        return Color((alpha shl 24) or CARD_RGB)
    }
}

/** Reading and changing a placed widget's options, by its app widget id. */
object WidgetSettings {
    private const val TAG = "OxidianCompanion"

    /**
     * One change at a time, in the order they came: two quick slider releases otherwise run side by side and
     * the earlier one can land last, losing the setting chosen last.
     */
    private val writing = kotlinx.coroutines.sync.Mutex()

    /**
     * @description Which widget an app widget id is: `month`, `day`, `list` or `note` (contract.ts `WidgetKind`).
     * @returns null when the id isn't one of this app's placed widgets
     */
    fun kindOf(context: Context, widgetId: Int): String? {
        val provider = AppWidgetManager.getInstance(context).getAppWidgetInfo(widgetId)?.provider ?: return null
        if (provider.packageName != context.packageName) return null
        return when (provider.className) {
            MonthWidgetReceiver::class.java.name -> "month"
            DayWidgetReceiver::class.java.name -> "day"
            AgendaWidgetReceiver::class.java.name -> "list"
            NoteWidgetReceiver::class.java.name -> "note"
            else -> null
        }
    }

    /**
     * @description This app's widgets on the home screen, in the order they were placed: `[{widgetId, kind}]`. The
     * app's Settings lists them, the way to a widget's settings where the home screen has none (Android 8–11, or
     * a launcher without "Settings" on a widget).
     */
    fun placed(context: Context): JSONArray {
        val manager = AppWidgetManager.getInstance(context)
        val out = JSONArray()
        for ((kind, receiver) in listOf("month" to MonthWidgetReceiver::class.java, "day" to DayWidgetReceiver::class.java, "list" to AgendaWidgetReceiver::class.java, "note" to NoteWidgetReceiver::class.java)) {
            for (id in manager.getAppWidgetIds(ComponentName(context, receiver))) out.put(JSONObject().put("widgetId", id).put("kind", kind))
        }
        return out
    }

    /** @description The Glance widget that draws a kind. */
    private fun widgetFor(kind: String): GlanceAppWidget = when (kind) {
        "month" -> MonthWidget()
        "day" -> DayWidget()
        "list" -> AgendaWidget()
        else -> NoteWidget()
    }

    /**
     * @description A widget's options, as the settings screen shows them: `{kind, opacity, days}`.
     * @throws CompanionException (`no-widget`) when the id isn't one of this app's placed widgets
     */
    suspend fun read(context: Context, widgetId: Int): JSONObject {
        val kind = kindOf(context, widgetId) ?: throw CompanionException("no-widget", "That widget is no longer on the home screen.")
        val id = GlanceAppWidgetManager(context).getGlanceIdBy(widgetId)
        val state = getAppWidgetState(context, PreferencesGlanceStateDefinition, id)
        return JSONObject()
            .put("kind", kind)
            .put("opacity", WidgetOptions.opacity(state))
            .put("days", WidgetOptions.days(state))
            .put("note", if (kind == "note") com.uidini.oxidian.companion.core.Core.noteWidgetChoice(widgetId) ?: JSONObject.NULL else JSONObject.NULL)
    }

    /**
     * @description Changes a widget's options and redraws it. Each option is clamped to its limits; an
     * absent one is left as it was.
     * @param opacity - percent, 0–100
     * @param days - days ahead, 1–`MAX_DAYS` (only the list widget uses it)
     * @returns the options as now saved, as `read` gives them
     * @throws CompanionException (`no-widget`) when the id isn't one of this app's placed widgets
     */
    suspend fun write(context: Context, widgetId: Int, opacity: Int?, days: Int?): JSONObject = writing.withLock {
        val kind = kindOf(context, widgetId) ?: throw CompanionException("no-widget", "That widget is no longer on the home screen.")
        val id = GlanceAppWidgetManager(context).getGlanceIdBy(widgetId)
        updateAppWidgetState(context, id) { prefs ->
            if (opacity != null) prefs[OPACITY] = opacity.coerceIn(0, 100)
            if (days != null) prefs[DAYS] = days.coerceIn(1, WidgetOptions.MAX_DAYS)
            prefs[VERSION] = System.currentTimeMillis()
        }
        redraw(context, widgetId, kind)
        read(context, widgetId)
    }

    /**
     * @description Makes sure the home screen shows a widget as it is now: when its settings screen closes, and
     * after each change. Two ways, because one alone was seen not to reach every home screen while the app was in
     * front: Glance's own redraw, and Android's `APPWIDGET_UPDATE` for this one widget, which any home screen
     * acts on (it's how a widget is first drawn), and which makes Glance draw it again from its saved state.
     * @throws CompanionException (`no-widget`) when the id isn't one of this app's placed widgets
     */
    suspend fun refresh(context: Context, widgetId: Int) {
        val kind = kindOf(context, widgetId) ?: throw CompanionException("no-widget", "That widget is no longer on the home screen.")
        val id = GlanceAppWidgetManager(context).getGlanceIdBy(widgetId)
        updateAppWidgetState(context, id) { prefs -> prefs[VERSION] = System.currentTimeMillis() }
        redraw(context, widgetId, kind)
    }

    /** @description Glance's redraw of one widget, then Android's update broadcast to its receiver. */
    private suspend fun redraw(context: Context, widgetId: Int, kind: String) {
        try {
            widgetFor(kind).update(context, GlanceAppWidgetManager(context).getGlanceIdBy(widgetId))
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            // REPORT: the options are saved; the broadcast below, or the next update, draws them.
            Log.e(TAG, "[oxidian-companion] redrawing widget $widgetId failed", e)
        }
        val receiver = when (kind) {
            "month" -> MonthWidgetReceiver::class.java
            "day" -> DayWidgetReceiver::class.java
            "list" -> AgendaWidgetReceiver::class.java
            else -> NoteWidgetReceiver::class.java
        }
        context.sendBroadcast(
            Intent(AppWidgetManager.ACTION_APPWIDGET_UPDATE)
                .setComponent(ComponentName(context, receiver))
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, intArrayOf(widgetId))
        )
    }
}
