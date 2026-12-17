package com.uidini.oxidian.companion.reminders

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.text.format.DateFormat
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.uidini.oxidian.companion.MainActivity
import com.uidini.oxidian.companion.R
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.DeviceState
import com.uidini.oxidian.companion.core.LAUNCH_EXTRA
import com.uidini.oxidian.companion.core.Launches
import java.time.Instant
import java.time.ZoneId

/*
	──────────────────────────────
	   Reminder notifications
	──────────────────────────────
	Two channels, made once and never changed (Android doesn't let an app change a channel's importance
	or sound after it exists, so they are planned up front):
	  • `reminders`: the notification sound, with Snooze and Dismiss; tapping opens the event.
	  • `alarm_reminders`: the same with the alarm sound and alarm category, when the person turned on
	    alarm-style reminders.
	A third, `sync`, is silent: Android below 12 shows it briefly while a push's fetch runs.

	→ KEY: every reminder that rings on time carries the full-screen intent, so a locked or dark phone
	  wakes and shows the reminder screen over the lock screen (Android shows a heads-up instead while the
	  phone is in use). The notification stays in the shade either way. Without Android's full-screen
	  permission it is only a heads-up, which can't wake the screen; Settings says so.
	→ NOTE: with the full-screen intent, a heads-up shown while the phone is in use stays until it's acted
	  on (stock Android) instead of fading after a few seconds. Deliberate: a reminder is meant to be seen.
*/
object Notifier {
    private const val TAG = "OxidianCompanion"
    const val CHANNEL_REMINDERS = "reminders"
    const val CHANNEL_ALARMS = "alarm_reminders"
    const val CHANNEL_SYNC = "sync"

    /** @description Creates the channels (a no-op once they exist). */
    fun createChannels(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        val reminders = NotificationChannel(CHANNEL_REMINDERS, "Reminders", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Event reminders, with Snooze and Dismiss"
            enableVibration(true)
        }
        val alarmSound: Uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        val alarms = NotificationChannel(CHANNEL_ALARMS, "Alarm-style reminders", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Reminders when they are set to ring with the alarm sound"
            enableVibration(true)
            setSound(alarmSound, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            setBypassDnd(false)
        }
        val sync = NotificationChannel(CHANNEL_SYNC, "Fetching", NotificationManager.IMPORTANCE_MIN).apply {
            description = "Shown briefly on older Android versions while the app fetches after a push"
            setShowBadge(false)
        }
        manager.createNotificationChannels(listOf(reminders, alarms, sync))
    }

    /** @description Whether reminders ring alarm-style, by the phone's prefs at ring time. */
    fun isAlarm(): Boolean = Core.prefs().alarms

    /** @description The intent that opens the event in the app. */
    private fun openEvent(context: Context, ring: Ring): PendingIntent {
        val launch = Launches.event(ring.fileId, ring.original)
        val intent = Intent(context, MainActivity::class.java)
            .setAction("com.uidini.oxidian.companion.OPEN_EVENT")
            // Distinct per reminder, so two notifications don't share one PendingIntent's extras.
            .setData(Uri.parse("oxidian-companion://reminder/${ring.notificationId}"))
            .putExtra(LAUNCH_EXTRA, launch.toString())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(context, ring.notificationId, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /** @description A Snooze or Dismiss button's intent. */
    private fun action(context: Context, ring: Ring, action: String): PendingIntent {
        val intent = Intent(context, ReminderReceiver::class.java)
            .setAction(action)
            .setData(Uri.parse("oxidian-companion://reminder/${ring.notificationId}/$action"))
            .putExtra(Ring.EXTRA, ring.toJson().toString())
        return PendingIntent.getBroadcast(context, ring.notificationId, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /** @description The full-screen reminder screen's intent. */
    fun fullScreen(context: Context, ring: Ring): PendingIntent {
        val intent = Intent(context, ReminderActivity::class.java)
            .setData(Uri.parse("oxidian-companion://reminder/${ring.notificationId}/screen"))
            .putExtra(Ring.EXTRA, ring.toJson().toString())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)
        return PendingIntent.getActivity(context, ring.notificationId, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /**
     * @description Shows a reminder's notification, with the full-screen reminder screen when Android allows it.
     * Quietly does nothing when notifications are off: the status already says reminders are off.
     */
    fun show(context: Context, ring: Ring) {
        if (!DeviceState.notifications(context)) {
            Log.w(TAG, "[oxidian-companion] a reminder rang but notifications are off: ${ring.key}")
            return
        }
        val now = Instant.now()
        val zone = ZoneId.systemDefault()
        val is24 = when (Core.prefs().clock) {
            "24h" -> true
            "12h" -> false
            else -> DateFormat.is24HourFormat(context)
        }
        val start = Instant.ofEpochMilli(ring.startsAt)
        val whenLine = whenText(start, ring.allDay, now, zone, is24)
        val text = when {
            ring.missed -> "Missed · $whenLine"
            ring.allDay -> whenLine
            else -> "$whenLine · ${startsInText(start, now)}"
        }
        val alarm = isAlarm()
        val snooze = Core.prefs().snoozeMinutes
        val builder = NotificationCompat.Builder(context, if (alarm) CHANNEL_ALARMS else CHANNEL_REMINDERS)
            .setSmallIcon(R.drawable.ic_stat_reminder)
            .setContentTitle(ring.title.ifBlank { "Event" })
            .setContentText(text)
            .setWhen(ring.startsAt)
            .setShowWhen(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(if (alarm) NotificationCompat.CATEGORY_ALARM else NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setContentIntent(openEvent(context, ring))
            .addAction(0, "Snooze $snooze mins", action(context, ring, ReminderReceiver.ACTION_SNOOZE))
            .addAction(0, "Dismiss", action(context, ring, ReminderReceiver.ACTION_DISMISS))
        // A missed reminder (the phone was off) doesn't take the screen over; it waits in the shade.
        if (!ring.missed && DeviceState.fullScreen(context)) builder.setFullScreenIntent(fullScreen(context, ring), true)
        notify(context, ring.notificationId, builder.build())
    }

    /** @description Posts a notification (the permission was checked by the caller). */
    @Suppress("MissingPermission")
    private fun notify(context: Context, id: Int, notification: Notification) {
        try {
            NotificationManagerCompat.from(context).notify(id, notification)
        } catch (e: SecurityException) {
            // RECOVER: the permission was revoked between the check and the post; the status shows it.
            Log.e(TAG, "[oxidian-companion] posting a reminder was refused", e)
        }
    }

    /** @description Removes a reminder's notification, and closes its reminder screen if that is up. */
    fun cancel(context: Context, ring: Ring) {
        NotificationManagerCompat.from(context).cancel(ring.notificationId)
        ReminderActivity.closeFor(ring.key)
    }
}
