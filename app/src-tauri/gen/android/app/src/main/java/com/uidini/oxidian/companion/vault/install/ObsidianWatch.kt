package com.uidini.oxidian.companion.vault.install

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.ContextCompat
import com.uidini.oxidian.companion.vault.Obsidian

/**
 * Watches for Obsidian being installed from Google Play while the install runs: the checklist ticks its first line
 * at once, and when the app is in the background the person is told to come back ("Obsidian is installed — tap to
 * continue"). The install screen also looks again whenever it comes back to the front, for a process that wasn't
 * alive to hear it.
 *
 * → KEY: registered at run time on the application context: a manifest receiver can't hear PACKAGE_ADDED since
 *   Android 8, and an activity's context would stop hearing it when the person leaves for Google Play.
 * → Obsidian is visible to the app (the manifest's `<queries>`), so Android delivers its PACKAGE_ADDED.
 */
internal object ObsidianWatch {
    @Volatile
    private var receiver: BroadcastReceiver? = null

    /** @description Starts watching, once; stops by itself when Obsidian arrives. */
    @Synchronized
    fun start(context: Context) {
        if (receiver != null) return
        val app = context.applicationContext
        val watcher = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.data?.schemeSpecificPart != Obsidian.PACKAGE) return
                stop(app)
                InstallFlow.publish(app)
                if (!InstallNotices.appInFront()) InstallNotices.obsidianReady(app)
            }
        }
        val filter = IntentFilter(Intent.ACTION_PACKAGE_ADDED).apply { addDataScheme("package") }
        // A system broadcast: delivered to a receiver that isn't exported too.
        ContextCompat.registerReceiver(app, watcher, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        receiver = watcher
    }

    /** @description Stops watching. */
    @Synchronized
    fun stop(context: Context) {
        receiver?.let { context.applicationContext.unregisterReceiver(it) }
        receiver = null
    }
}
