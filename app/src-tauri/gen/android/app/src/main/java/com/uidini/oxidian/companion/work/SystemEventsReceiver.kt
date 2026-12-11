package com.uidini.oxidian.companion.work

import android.app.AlarmManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.reminders.ReminderPlanner
import com.uidini.oxidian.companion.widgets.Widgets
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Plans reminders again when the phone's clock or alarms were reset: after a restart, an app update, a
 * time or time-zone change, the exact-alarm permission changing, and at midnight (which also redraws the
 * widgets, whose "today" moved).
 *
 * → KEY: a restart and an app update wipe every alarm; this is the only thing that puts them back.
 */
open class SystemEventsReceiver : BroadcastReceiver() {
    /** @description Plans again and redraws, off the main thread, within the broadcast's time. */
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action !in HANDLED) return
        replanAndRedraw(context, action)
    }

    /** @description The work: plan reminders, redraw widgets; after a boot or update, schedule the refresh again. */
    protected fun replanAndRedraw(context: Context, action: String) {
        Core.init(context)
        val pending = goAsync()
        scope.launch {
            try {
                ReminderPlanner.replan(context)
                Widgets.updateAll(context)
                if (action == Intent.ACTION_BOOT_COMPLETED || action == Intent.ACTION_MY_PACKAGE_REPLACED) Background.ensurePeriodic(context)
                // A new day is a new daily note to fetch.
                if (action == ACTION_MIDNIGHT && Core.dailyNoteWidgets().isNotEmpty()) Background.refreshSoon(context, expedited = false)
            } catch (e: Exception) {
                // REPORT: this broadcast is the boundary; the next one (or opening the app) tries again.
                Log.e("OxidianCompanion", "[oxidian-companion] re-planning after $action failed", e)
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        const val ACTION_MIDNIGHT = "com.uidini.oxidian.companion.MIDNIGHT"

        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

        private val HANDLED = setOf(
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            Intent.ACTION_TIMEZONE_CHANGED,
            Intent.ACTION_TIME_CHANGED,
            AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED,
        )
    }
}

/**
 * The daily midnight alarm (today moved: plan again, redraw the widgets). Its own receiver, not exported,
 * so no other app can trigger it; the system broadcasts above need an exported one.
 */
class MidnightReceiver : SystemEventsReceiver() {
    /** @description Plans again and redraws for the new day. */
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == ACTION_MIDNIGHT) replanAndRedraw(context, ACTION_MIDNIGHT)
    }
}
