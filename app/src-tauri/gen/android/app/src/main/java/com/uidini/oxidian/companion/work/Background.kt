package com.uidini.oxidian.companion.work

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.uidini.oxidian.companion.R
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.mobiledata.MobileData
import com.uidini.oxidian.companion.reminders.MIDNIGHT_CODE
import com.uidini.oxidian.companion.reminders.Notifier
import com.uidini.oxidian.companion.vault.guard.OxidianGuard
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.TimeUnit

/*
	──────────────────────────────
	   Work while the app is closed
	──────────────────────────────
	  • every 15 minutes (Android's shortest period), when there's a network: fetch;
	  • after a push: fetch at once (expedited, so Doze doesn't hold it);
	  • at midnight: plan reminders again and redraw the widgets (today moved), no network needed.
	Each fetch plans reminders, reports them, and redraws the widgets (see `Core.afterChange`).

	→ KEY: these fetches are ALWAYS exempt from the mobile-data limits (mobiledata/), roaming included: they are small
	  JSON fetches, and the limits are for files. Holding them while roaming (abroad's default is "never") would
	  silently stop a traveller's calendar and reminders updating.
*/
object Background {
    private const val PERIODIC = "refresh-periodic"
    private const val NOW = "refresh-now"

    /** @description Makes sure the 15-minute refresh is scheduled (keeps an existing schedule). */
    fun ensurePeriodic(context: Context) {
        val request = PeriodicWorkRequestBuilder<RefreshWorker>(15, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, request)
    }

    /**
     * @description Fetches as soon as there's a network, once (a push woke the app, or it was opened).
     * @param expedited - true after a push: runs right away even in Doze, within the app's expedited quota
     * @param replace - true: a fetch already waiting or running is replaced (a push brings news it may have
     *   missed); false: one already waiting or running is enough (a widget was merely shown)
     */
    fun refreshSoon(context: Context, expedited: Boolean, replace: Boolean = expedited) {
        val builder = OneTimeWorkRequestBuilder<RefreshWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        if (expedited) builder.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
        val policy = if (replace) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.KEEP
        WorkManager.getInstance(context).enqueueUniqueWork(NOW, policy, builder.build())
    }

    /** @description Sets the alarm for the coming midnight (inexact is enough: the widgets only show the date). */
    fun scheduleMidnight(context: Context) {
        val zone = ZoneId.systemDefault()
        val at = LocalDate.now(zone).plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli() + 5_000
        val intent = Intent(context, MidnightReceiver::class.java).setAction(SystemEventsReceiver.ACTION_MIDNIGHT)
        val pending = PendingIntent.getBroadcast(context, MIDNIGHT_CODE, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        context.getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending)
    }

    /** @description Stops the scheduled work (unpairing leaves nothing to fetch). */
    fun cancelAll(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(PERIODIC)
        WorkManager.getInstance(context).cancelUniqueWork(NOW)
    }

    /** The silent notification an expedited fetch shows on Android below 12 (12+ never shows it). */
    internal fun foregroundInfo(context: Context): ForegroundInfo {
        val notification = NotificationCompat.Builder(context, Notifier.CHANNEL_SYNC)
            .setSmallIcon(R.drawable.ic_stat_reminder)
            .setContentTitle("Fetching your calendar")
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setSilent(true)
            .build()
        return if (Build.VERSION.SDK_INT >= 29) ForegroundInfo(FOREGROUND_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        else ForegroundInfo(FOREGROUND_ID, notification)
    }

    private const val FOREGROUND_ID = 7
}

/** The background fetch: sends queued edits, fetches, plans reminders, redraws widgets. */
class RefreshWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    /** @description One fetch; a failure is kept in the status and the next run tries again. */
    override suspend fun doWork(): Result {
        Core.init(applicationContext)
        if (Core.pairing() == null) return Result.success()
        Core.refreshNow()
        MobileData.refreshQuietly(applicationContext)
        // Oxidian in the vault can't mend itself once its files are gone (vault/guard/).
        OxidianGuard.check(applicationContext)
        return Result.success()
    }

    /** @description Needed for expedited work on Android below 12. */
    override suspend fun getForegroundInfo(): ForegroundInfo = Background.foregroundInfo(applicationContext)
}
