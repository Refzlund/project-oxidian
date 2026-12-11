package com.uidini.oxidian.companion.reminders

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.uidini.oxidian.companion.core.Core

/**
 * A reminder's alarm ringing, and its notification's Snooze and Dismiss buttons.
 *
 * → Not exported: only this app's own PendingIntents reach it.
 */
class ReminderReceiver : BroadcastReceiver() {
    /** @description Rings, snoozes or dismisses the reminder the intent carries. */
    override fun onReceive(context: Context, intent: Intent) {
        Core.init(context)
        val ring = Ring.from(intent.getStringExtra(Ring.EXTRA))
        if (ring == null) {
            Log.e(TAG, "[oxidian-companion] reminder intent without a readable reminder: ${intent.action}")
            return
        }
        when (intent.action) {
            ACTION_RING -> if (ReminderPlanner.ringing(ring)) Notifier.show(context, ring)
            ACTION_SNOOZE -> ReminderPlanner.snooze(context, ring, Core.prefs().snoozeMinutes)
            ACTION_DISMISS -> ReminderPlanner.dismiss(context, ring)
        }
    }

    companion object {
        private const val TAG = "OxidianCompanion"
        const val ACTION_RING = "com.uidini.oxidian.companion.RING"
        const val ACTION_SNOOZE = "com.uidini.oxidian.companion.SNOOZE"
        const val ACTION_DISMISS = "com.uidini.oxidian.companion.DISMISS"
    }
}
