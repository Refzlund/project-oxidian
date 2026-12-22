package com.uidini.oxidian.companion.vault.guard

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.uidini.oxidian.companion.AppActivity
import com.uidini.oxidian.companion.R

/** The notification that Oxidian was put back, on a channel of its own (so it can be turned off apart from reminders). */
internal object GuardNotice {
    private const val TAG = "OxidianCompanion"
    private const val CHANNEL = "oxidian_guard"

    /** Its id: a newer one replaces the older. */
    private const val ID = 43

    /** @description Says that Oxidian was repaired; a tap opens the app, whose start screen says the same. */
    @Suppress("MissingPermission")
    fun repaired(context: Context) {
        val channel = NotificationChannel(CHANNEL, "Oxidian in your vault", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "When the app had to put Oxidian back in the vault on this phone"
        }
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        val open = Intent(context, AppActivity::class.java)
            .setAction("com.uidini.oxidian.companion.OPEN_REPAIRED")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val text = "Restart Obsidian to use it."
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_reminder)
            .setContentTitle("Oxidian was repaired in your vault")
            .setContentText(text)
            .setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(context, ID, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            .build()
        try {
            NotificationManagerCompat.from(context).notify(ID, notification)
        } catch (e: SecurityException) {
            // RECOVER: notifications are off; the start screen's card says the same.
            Log.w(TAG, "[oxidian-companion] posting the repair notification was refused", e)
        }
    }
}
