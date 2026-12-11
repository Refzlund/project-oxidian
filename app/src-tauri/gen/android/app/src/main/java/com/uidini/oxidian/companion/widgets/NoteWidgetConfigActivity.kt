package com.uidini.oxidian.companion.widgets

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.os.Bundle
import com.uidini.oxidian.companion.core.Launches

/**
 * The Note widget's configuration screen, which Android opens when the widget is placed (and, on Android
 * 12+, when it's reconfigured). It shows nothing itself: it accepts the widget at once, so the launcher
 * places it ("Choose a note"), and opens the app's note picker for it (Launch `pick-note`), which ends by
 * calling `setNoteWidget`.
 */
class NoteWidgetConfigActivity : Activity() {
    /** @description Accepts the widget and hands over to the app's picker. */
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val widgetId = intent?.extras?.getInt(AppWidgetManager.EXTRA_APPWIDGET_ID, NO_WIDGET) ?: NO_WIDGET
        if (widgetId == NO_WIDGET) {
            setResult(RESULT_CANCELED)
            finish()
            return
        }
        setResult(RESULT_OK, android.content.Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId))
        startActivity(launchIntent(this, Launches.pickNote(widgetId)))
        finish()
    }
}
