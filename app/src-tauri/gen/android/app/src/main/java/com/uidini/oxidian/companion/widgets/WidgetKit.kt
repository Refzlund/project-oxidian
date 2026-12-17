package com.uidini.oxidian.companion.widgets

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.text.format.DateFormat
import android.util.Log
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.action.Action
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.unit.ColorProvider
import com.uidini.oxidian.companion.MainActivity
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.LAUNCH_EXTRA
import com.uidini.oxidian.companion.core.Prefs
import com.uidini.oxidian.companion.core.Store
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject

/*
	──────────────────────────────
	      What the widgets share
	──────────────────────────────
	Colours, the intents that open the app, the per-widget state keys, and redrawing every widget.

	→ KEY: the widgets use one dark card (as Samsung's calendar widgets in the pictures), as see-through as
	  each widget's own opacity (WidgetOptions.kt), not the phone's light or dark theme. The month grid is a drawn picture, and a picture can't follow a
	  theme switch until it's redrawn; one look keeps the four widgets alike and readable on any wallpaper.
	→ KEY: data is read inside the composition, keyed by `VERSION`, which `updateAll` bumps: Glance keeps a
	  widget's session alive between updates, so data read before `provideContent` would go stale.
*/

/** The widgets' colours. */
object WidgetColors {
    val text = Color(0xFFF2F2F2)
    val muted = Color(0xFFA4A4A8)
    val faint = Color(0xFF6E6E73)
    val divider = Color(0x33FFFFFF)
    val sunday = Color(0xFFFF6B6B)
    val now = Color(0xFFFF5252)
    val todayFill = Color(0xFFF2F2F2)
    val todayText = Color(0xFF111111)
    val button = Color(0x24FFFFFF)

    /** @description A Glance colour from a Compose colour. */
    fun of(color: Color): ColorProvider = ColorProvider(color)
}

/** Glance state: bumped by `updateAll` so every open session reads the local copy again. */
val VERSION = longPreferencesKey("version")

/** Glance state: the month widget's month, and the day widget's day, relative to today. */
val OFFSET = longPreferencesKey("offset")

/** @description An Intent that opens the app at a Launch (unique per Launch, so PendingIntents don't merge). */
fun launchIntent(context: Context, launch: JSONObject): Intent =
    Intent(context, MainActivity::class.java)
        .setAction(Intent.ACTION_VIEW)
        .setData(Uri.parse("oxidian-companion://launch/" + Uri.encode(launch.toString())))
        .putExtra(LAUNCH_EXTRA, launch.toString())
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)

/** @description A Glance action that opens the app at a Launch. */
fun openApp(context: Context, launch: JSONObject): Action = actionStartActivity(launchIntent(context, launch))

/** @description A Glance action that just opens the app (no Launch). */
fun openAppPlain(context: Context): Action =
    actionStartActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))

/** @description Whether to show 24-hour times, by the app's clock pref (`auto` follows the phone). */
fun is24(context: Context, prefs: Prefs): Boolean = when (prefs.clock) {
    "24h" -> true
    "12h" -> false
    else -> DateFormat.is24HourFormat(context)
}

/** @description A colour from an event's `#rrggbb` (or `#rgb`, see `CalendarEntry.color`); the default blue when unreadable (a CSS name). */
fun calendarColor(hex: String): Color {
    val clean = hex.removePrefix("#")
    val full = if (clean.length == 3) clean.map { "$it$it" }.joinToString("") else clean
    return full.toLongOrNull(16)?.takeIf { full.length == 6 }?.let { Color(0xFF000000 or it) } ?: Color(0xFF4F6BED)
}

/** @description A small round icon button. */
@Composable
fun IconButton(icon: Int, description: String, onClick: Action, size: Dp = 32.dp) {
    Box(
        modifier = GlanceModifier.size(size).clickable(onClick),
        contentAlignment = Alignment.Center,
    ) {
        Image(provider = ImageProvider(icon), contentDescription = description, modifier = GlanceModifier.size(size - 12.dp).padding(0.dp))
    }
}

/** Redrawing every widget after the local copy changed. */
object Widgets {
    private const val TAG = "OxidianCompanion"
    private val mutex = Mutex()

    /**
     * @description Redraws every placed widget from the local copy. Never throws: one widget kind failing
     * is reported and the others still redraw.
     */
    suspend fun updateAll(context: Context) = mutex.withLock {
        val manager = GlanceAppWidgetManager(context)
        val now = System.currentTimeMillis()
        // By receiver, not by the Glance widget's class (see WidgetKinds).
        for (kind in WidgetKinds.all) {
            try {
                val widget = kind.make()
                for (appWidgetId in WidgetKinds.placedIds(context, kind)) bump(context, widget, manager.getGlanceIdBy(appWidgetId), now)
            } catch (e: kotlinx.coroutines.CancellationException) {
                // Not a failure: the caller stopped (`redrawAfterLeaving` replaced by a newer one).
                throw e
            } catch (e: Exception) {
                // REPORT: one widget kind failed to redraw (a bug); the rest still update.
                Log.e(TAG, "[oxidian-companion] redrawing the ${kind.name} widgets failed", e)
            }
        }
    }

    /**
     * The widget kinds whose selected deadline only waits for its second tap: let go after [SELECTION_LASTS_MS]
     * ([SelectionLapse]) and when the app leaves the screen. Names from [WidgetKinds] (WidgetKindsTest checks each
     * resolves).
     */
    internal val PASSING_SELECTION_KINDS = setOf("list", "strip")

    /**
     * @description Lets go of the selected deadline on every list widget and strip, so a deadline opened from one
     * isn't still drawn as selected once the home screen is back. The month widget keeps its
     * selection: there it picks which deadline tints the days. Writes the state only; the redraws that follow
     * draw it.
     */
    private suspend fun forgetDeadlineSelections(context: Context) {
        val manager = GlanceAppWidgetManager(context)
        for (kind in WidgetKinds.all.filter { it.name in PASSING_SELECTION_KINDS }) {
            try {
                for (appWidgetId in WidgetKinds.placedIds(context, kind)) {
                    updateAppWidgetState(context, manager.getGlanceIdBy(appWidgetId)) { prefs ->
                        prefs.remove(SELECTED_DEADLINE)
                        prefs.remove(SELECTED_AT)
                    }
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                // REPORT: the selection stays drawn until the next tap; the redraws below still run.
                Log.e(TAG, "[oxidian-companion] clearing the ${kind.name} widgets' selected deadline failed", e)
            }
        }
    }

    /** @description Bumps one widget's version and redraws it. */
    private suspend fun bump(context: Context, widget: GlanceAppWidget, id: GlanceId, now: Long) {
        updateAppWidgetState(context, id) { prefs -> prefs[VERSION] = now }
        widget.update(context, id)
    }

    /**
     * How long after the app leaves the screen its widgets are drawn again, each wait counted from the one before:
     * once the home screen is surely back, and once more in case it was slow to come back (the recent-apps
     * screen first, say).
     */
    private val LEAVING_REDRAWS_MS = listOf(800L, 2_200L)

    private val leavingScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** The redraws after the app last left the screen, replaced when it leaves again. */
    private var leaving: Job? = null

    /**
     * @description Draws every widget again soon after the app left the screen (`MainActivity.onStop`), first
     * letting go of the list widgets' and strips' selected deadline ([forgetDeadlineSelections]).
     * → KEY: on the owner's Samsung phone (One UI), a new opacity from a widget's settings showed only at the next
     *   redraw made while the home screen was showing: the next calendar change, or a background fetch 30–60 s
     *   later. The Pixel home screen shows it at once. Suspected, not seen in One UI's code: its home screen
     *   doesn't show a widget redrawn while an app is in front of it. So the widgets are drawn again once the home
     *   screen is back, as such a redraw does, which also covers changes fetched while the app was open.
     */
    fun redrawAfterLeaving(context: Context) {
        val app = context.applicationContext
        leaving?.cancel()
        leaving = leavingScope.launch {
            forgetDeadlineSelections(app)
            for (wait in LEAVING_REDRAWS_MS) {
                delay(wait)
                updateAll(app)
                Log.i(TAG, "[oxidian-companion] widgets drawn again after the app left the screen")
            }
        }
    }

    /**
     * @description Publishes the widget picker's generated previews (Android 15+; the system limits how often).
     */
    suspend fun publishPreviews(context: Context) {
        if (Build.VERSION.SDK_INT < 35) return
        // Once per app version: the previews only change with the code, and every process start (each
        // alarm, each fetch) would otherwise render all four again just to be rate-limited.
        val version = com.uidini.oxidian.companion.BuildConfig.VERSION_CODE.toLong()
        if (Core.store.readJson(Store.STATE)?.optLong("previewsVersion") == version) return
        val manager = GlanceAppWidgetManager(context)
        var all = true
        for (receiver in WidgetKinds.all.map { it.receiver.kotlin }) {
            try {
                if (manager.setWidgetPreviews(receiver) != GlanceAppWidgetManager.SET_WIDGET_PREVIEWS_RESULT_SUCCESS) all = false
            } catch (e: Exception) {
                // RECOVER: refused; the picker keeps the XML preview, and the next start tries again.
                Log.w(TAG, "[oxidian-companion] widget preview for ${receiver.simpleName} not published", e)
                all = false
            }
        }
        if (all) Core.store.update(Store.STATE) { it.put("previewsVersion", version) }
    }

    @Volatile
    private var lastShownFetch = 0L

    /**
     * @description A widget was (re)drawn by Android: fetch in the background, at most every 10 minutes,
     * so a widget looked at after a quiet spell isn't older than it has to be.
     */
    fun shown(context: Context) {
        Core.init(context)
        val now = System.currentTimeMillis()
        if (Core.pairing() == null || now - lastShownFetch < 10 * 60_000L) return
        lastShownFetch = now
        com.uidini.oxidian.companion.work.Background.refreshSoon(context, expedited = false)
    }
}

/**
 * @description The widget's saved Glance state, or empty state while drawing the picker's preview.
 * → GOTCHA: `currentState<Preferences>()` casts a null to Preferences in a generated preview and throws,
 *   so no preview was published for any widget.
 */
@Composable
fun widgetState(): androidx.datastore.preferences.core.Preferences =
    androidx.glance.LocalState.current as? androidx.datastore.preferences.core.Preferences
        ?: androidx.datastore.preferences.core.emptyPreferences()
