package com.uidini.oxidian.companion.widgets

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.Launches

/**
 * Every widget's configuration screen, which Android opens from the widget's Settings on the home screen
 * (long-press, Android 12+) and, for a Note widget, when it's placed. It shows nothing itself: it accepts
 * the widget at once, so the launcher keeps it, and opens the app at the right screen. A Note widget
 * without a note goes to the note picker (Launch `pick-note`, which ends by calling `setNoteWidget`);
 * every other case goes to the widget's settings (Launch `widget-settings`).
 * → NOTE: the Month, Day and List widgets are `configuration_optional`, so placing them skips this screen
 *   on Android 12+; on older Android it opens their settings once, when placed.
 */
class WidgetConfigActivity : Activity() {
    /** @description Accepts the widget and hands over to the app. */
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val widgetId = intent?.extras?.getInt(AppWidgetManager.EXTRA_APPWIDGET_ID, NO_WIDGET) ?: NO_WIDGET
        if (widgetId == NO_WIDGET) {
            setResult(RESULT_CANCELED)
            finish()
            return
        }
        setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId))
        Core.init(this)
        val needsNote = WidgetSettings.kindOf(this, widgetId) == "note" && Core.noteWidgets()[widgetId] == null
        val launch = if (needsNote) Launches.pickNote(widgetId) else Launches.widgetSettings(widgetId)
        startActivity(launchIntent(this, launch))
        finish()
    }
}
