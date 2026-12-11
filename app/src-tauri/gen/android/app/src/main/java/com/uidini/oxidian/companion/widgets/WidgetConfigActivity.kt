package com.uidini.oxidian.companion.widgets

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import com.uidini.oxidian.companion.core.Launches

/**
 * Every widget's configuration screen, which Android opens from the widget's Settings on the home screen
 * (long-press, Android 12+). It shows nothing itself: it accepts the widget at once, so the launcher keeps
 * it, and opens the app at the widget's settings (Launch `widget-settings`).
 * → NOTE: every widget is `configuration_optional`, so placing one skips this screen on Android 12+; on
 *   older Android it opens the settings once, when placed.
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
        startActivity(launchIntent(this, Launches.widgetSettings(widgetId)))
        finish()
    }
}
