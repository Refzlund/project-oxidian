package com.uidini.oxidian.companion.vault.install

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import com.uidini.oxidian.companion.AppActivity
import com.uidini.oxidian.companion.R
import com.uidini.oxidian.companion.core.LAUNCH_EXTRA
import com.uidini.oxidian.companion.core.Launches

/*
	──────────────────────────────
	   Install your vault: notifications
	──────────────────────────────
	Two channels of the install's own, made on first use (never changed after: Android won't let an app change a
	channel's importance):
	  • `vault_install`: the ongoing progress while the job runs (low importance: shown, never a sound);
	  • `vault_install_steps`: "Obsidian is installed — tap to continue", and the end, when the app isn't in front.
	Every tap opens the app on the install screen (Launch `install`).

	→ NOTE: the reminders' `sync` channel is silent and minimal, which an install of minutes must not be: the person is
	  told it is running and how far it has got.
*/
internal object InstallNotices {
    private const val TAG = "OxidianCompanion"

    const val CHANNEL_PROGRESS = "vault_install"
    const val CHANNEL_STEPS = "vault_install_steps"

    /** The progress notification's id (the job's own). */
    const val PROGRESS_ID = 41

    /** The steps' notification's id: a newer one replaces the older. */
    private const val STEP_ID = 42

    /** @description Makes the two channels (a no-op once they exist). */
    fun createChannels(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        val progress = NotificationChannel(CHANNEL_PROGRESS, "Installing your vault", NotificationManager.IMPORTANCE_LOW).apply {
            description = "How far installing the vault on this phone has got"
            setShowBadge(false)
        }
        val steps = NotificationChannel(CHANNEL_STEPS, "Vault install steps", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "When installing the vault needs you, or is done"
        }
        manager.createNotificationChannels(listOf(progress, steps))
    }

    /** @description Whether the app is on screen now (then the screen says it, and no notification is posted). */
    fun appInFront(): Boolean = ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

    /** @description The intent that opens the install screen; `kind` keeps each notification's intent apart. */
    private fun openInstall(context: Context, kind: String): PendingIntent {
        val intent = Intent(context, AppActivity::class.java)
            .setAction("com.uidini.oxidian.companion.OPEN_INSTALL")
            .setData(Uri.parse("oxidian-companion://install/$kind"))
            .putExtra(LAUNCH_EXTRA, Launches.install().toString())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(context, kind.hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /** @description The ongoing progress notification for the install as it stands. */
    fun progress(context: Context, state: InstallState): Notification {
        createChannels(context)
        val p = state.progress
        val text = when {
            state.phase == InstallPhase.WAITING && state.network == NetworkChoice.WIFI -> "Waiting for Wi-Fi"
            state.phase == InstallPhase.WAITING -> "Waiting for a connection"
            !state.folderDone -> "Creating folder"
            !state.filesDone && p != null -> progressText(p.filesDone, p.filesTotal, p.bytesDone, p.bytesTotal)
            !state.filesDone -> "Syncing files"
            else -> "Linking Oxidian to your vault"
        }
        val builder = NotificationCompat.Builder(context, CHANNEL_PROGRESS)
            .setSmallIcon(R.drawable.ic_stat_reminder)
            .setContentTitle("Installing your vault")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setContentIntent(openInstall(context, "progress"))
        if (state.folderDone && !state.filesDone && p != null) {
            builder.setProgress(100, progressPercent(p.filesDone, p.filesTotal, p.bytesDone, p.bytesTotal), false)
        } else {
            builder.setProgress(0, 0, true)
        }
        return builder.build()
    }

    /** @description Shows the progress notification (the WorkManager path: the job's own notification is the system's). */
    fun showProgress(context: Context, state: InstallState) = post(context, PROGRESS_ID, progress(context, state))

    /** @description Takes the progress notification away (a run without the foreground service ended). */
    fun clearProgress(context: Context) = NotificationManagerCompat.from(context).cancel(PROGRESS_ID)

    /** @description "Obsidian is installed — tap to continue", when it arrived while the app was in the background. */
    fun obsidianReady(context: Context) = step(context, "Obsidian is installed — tap to continue", "obsidian")

    /** @description The end of the install, when the app isn't in front. */
    fun finished(context: Context, state: InstallState) = when (state.phase) {
        InstallPhase.DONE -> step(context, "Vault installed on this phone", "done")
        InstallPhase.FAILED -> step(context, "Your vault couldn’t be installed — tap to see why", "failed")
        else -> Unit
    }

    /** @description Posts one steps notification that opens the install screen. */
    private fun step(context: Context, title: String, kind: String) {
        createChannels(context)
        val notification = NotificationCompat.Builder(context, CHANNEL_STEPS)
            .setSmallIcon(R.drawable.ic_stat_reminder)
            .setContentTitle(title)
            .setAutoCancel(true)
            .setContentIntent(openInstall(context, kind))
            .build()
        post(context, STEP_ID, notification)
    }

    /** @description Posts a notification; a refusal (notifications turned off) leaves the screen to say it. */
    @Suppress("MissingPermission")
    private fun post(context: Context, id: Int, notification: Notification) {
        try {
            NotificationManagerCompat.from(context).notify(id, notification)
        } catch (e: SecurityException) {
            // RECOVER: notifications are off; the install screen shows the same when the app is opened.
            Log.w(TAG, "[oxidian-companion] posting an install notification was refused", e)
        }
    }
}
