package com.uidini.oxidian.companion.core

import android.Manifest
import android.app.ActivityManager
import android.app.AlarmManager
import android.app.NotificationManager
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * What Android currently allows this app, read fresh each time (the person can change any of it in
 * Settings while the app runs).
 */
object DeviceState {
    /** @description Whether notifications can be shown at all (the runtime permission on 13+, and the app's switch). */
    fun notifications(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return false
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    /**
     * @description Whether exact alarms may be set. Below Android 12 they always may; on 13+ this build
     * holds `USE_EXACT_ALARM`, which is granted at install, so this reads false only on Android 12 (or if
     * Play's review ever forces the user-granted permission).
     */
    fun exactAlarms(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < 31) return true
        return context.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()
    }

    /** @description Whether a reminder may open its full-screen screen (Android 14 made it a user choice). */
    fun fullScreen(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < 34) return true
        return context.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()
    }

    /**
     * @description Whether Android or One UI has put the app to sleep: "Restricted" battery use (background
     * restricted) or the restricted standby bucket. Either stops the 15-minute refresh and can delay
     * alarms and widgets.
     */
    fun sleeping(context: Context): Boolean {
        val restricted = Build.VERSION.SDK_INT >= 28 && context.getSystemService(ActivityManager::class.java).isBackgroundRestricted
        val bucket = Build.VERSION.SDK_INT >= 30 &&
            context.getSystemService(UsageStatsManager::class.java).appStandbyBucket >= UsageStatsManager.STANDBY_BUCKET_RESTRICTED
        return restricted || bucket
    }

    /**
     * @description Whether battery optimisation applies to the app (Android's default for every app). Reported
     * apart from `sleeping`: on its own it only means Doze rules apply, which exact alarms and urgent
     * pushes already get through.
     */
    fun batteryOptimized(context: Context): Boolean =
        !context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)
}
