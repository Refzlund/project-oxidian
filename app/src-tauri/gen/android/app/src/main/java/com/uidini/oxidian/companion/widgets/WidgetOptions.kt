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
	What each placed widget may set for itself: how see-through its card is, (the list widget) how many
	days ahead it shows, and how it shows deadlines (DeadlineOptions.kt). Kept in that widget's Glance
	state, so two widgets of a kind can differ, and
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

    /** The deadline strip's opacity before anyone changes it: none, as it was designed (text with a shadow). */
    const val STRIP_DEFAULT_OPACITY = 0

    /** @description The opacity a widget of a kind (`WidgetKind` name) has before anyone changes it. */
    fun defaultOpacity(kind: String): Int = if (kind == "strip") STRIP_DEFAULT_OPACITY else DEFAULT_OPACITY

    /** The list widget's days ahead before anyone changes it. */
    const val DEFAULT_DAYS = 60

    /**
     * The most days ahead the list widget may show (its rows are capped anyway, `AGENDA_MAX_ROWS`).
     * → KEY: the settings screen offers up to the same: `DAY_CHOICES` in app/src/lib/settings/widget-options.ts.
     */
    const val MAX_DAYS = 60

    /** The card's colour, without its alpha. */
    private const val CARD_RGB = 0x1C1B1FL

    /**
     * @description A widget's opacity, clamped to 0–100.
     * @param default - what it is while unset: its kind's `defaultOpacity`
     */
    fun opacity(state: Preferences, default: Int = DEFAULT_OPACITY): Int = (state[OPACITY] ?: default).coerceIn(0, 100)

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
     * @description Which widget an app widget id is: `month`, `day`, `list`, `note` or `strip` (contract.ts `WidgetKind`).
     * @returns null when the id isn't one of this app's placed widgets
     */
    fun kindOf(context: Context, widgetId: Int): String? {
        val provider = AppWidgetManager.getInstance(context).getAppWidgetInfo(widgetId)?.provider ?: return null
        if (provider.packageName != context.packageName) return null
        return WidgetKinds.ofReceiver(provider.className)?.name
    }

    /**
     * @description This app's widgets on the home screen, in the order they were placed: `[{widgetId, kind}]`. The
     * app's Settings lists them, the way to a widget's settings where the home screen has none (Android 8–11, or
     * a launcher without "Settings" on a widget).
     */
    fun placed(context: Context): JSONArray {
        val out = JSONArray()
        for (kind in WidgetKinds.all) {
            for (id in WidgetKinds.placedIds(context, kind)) out.put(JSONObject().put("widgetId", id).put("kind", kind.name))
        }
        return out
    }

    /**
     * @description A widget's options, as the settings screen shows them: `{kind, opacity, days, note, deadlines}`.
     * @throws CompanionException (`no-widget`) when the id isn't one of this app's placed widgets
     */
    suspend fun read(context: Context, widgetId: Int): JSONObject {
        val kind = kindOf(context, widgetId) ?: throw CompanionException("no-widget", "That widget is no longer on the home screen.")
        val id = GlanceAppWidgetManager(context).getGlanceIdBy(widgetId)
        val state = getAppWidgetState(context, PreferencesGlanceStateDefinition, id)
        return JSONObject()
            .put("kind", kind)
            .put("opacity", WidgetOptions.opacity(state, WidgetOptions.defaultOpacity(kind)))
            .put("days", WidgetOptions.days(state))
            .put("note", if (kind == "note") com.uidini.oxidian.companion.core.Core.noteWidgetChoice(widgetId) ?: JSONObject.NULL else JSONObject.NULL)
            .put("deadlines", DeadlineOptions.of(state).toJson())
    }

    /**
     * @description Changes a widget's options and redraws it. Each option is clamped to its limits; an
     * absent one is left as it was.
     * @param opacity - percent, 0–100
     * @param days - days ahead, 1–`MAX_DAYS` (only the list widget uses it)
     * @param deadlines - part of the contract's `DeadlineOptions` (see [DeadlineOptions.apply]); null for none
     * @returns the options as now saved, as `read` gives them
     * @throws CompanionException (`no-widget`) when the id isn't one of this app's placed widgets
     */
    suspend fun write(context: Context, widgetId: Int, opacity: Int?, days: Int?, deadlines: JSONObject? = null): JSONObject = writing.withLock {
        val kind = kindOf(context, widgetId) ?: throw CompanionException("no-widget", "That widget is no longer on the home screen.")
        val id = GlanceAppWidgetManager(context).getGlanceIdBy(widgetId)
        updateAppWidgetState(context, id) { prefs ->
            if (opacity != null) prefs[OPACITY] = opacity.coerceIn(0, 100)
            if (days != null) prefs[DAYS] = days.coerceIn(1, WidgetOptions.MAX_DAYS)
            if (deadlines != null) DeadlineOptions.apply(prefs, deadlines)
            prefs[VERSION] = System.currentTimeMillis()
        }
        redraw(context, widgetId, kind)
        read(context, widgetId)
    }

    /**
     * @description Glance's redraw of one widget, then Android's update broadcast to its receiver: two ways,
     * because one alone was seen not to reach every home screen while the app was in front.
     * → NOTE: on the owner's Samsung phone neither showed while the app was in front; the widgets are drawn again
     *   once the app leaves the screen (`Widgets.redrawAfterLeaving`).
     */
    private suspend fun redraw(context: Context, widgetId: Int, kindName: String) {
        // kindOf gave the name, from the same table: never unknown here.
        val kind = WidgetKinds.named(kindName) ?: error("unknown widget kind $kindName")
        try {
            kind.make().update(context, GlanceAppWidgetManager(context).getGlanceIdBy(widgetId))
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            // REPORT: the options are saved; the broadcast below, or the next update, draws them.
            Log.e(TAG, "[oxidian-companion] redrawing widget $widgetId failed", e)
        }
        context.sendBroadcast(
            Intent(AppWidgetManager.ACTION_APPWIDGET_UPDATE)
                .setComponent(ComponentName(context, kind.receiver))
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, intArrayOf(widgetId))
        )
    }
}
