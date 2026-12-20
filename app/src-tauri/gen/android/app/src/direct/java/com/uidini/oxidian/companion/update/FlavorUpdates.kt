package com.uidini.oxidian.companion.update

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import com.uidini.oxidian.companion.core.CompanionException
import com.uidini.oxidian.companion.core.Core

/*
	The free APK's updater behind `StoreUpdates` (src/direct only): GitHub's releases through Updater.kt, its download
	checked against the release's checksums and this app's signature, then Android's installer.
*/

/** The free APK's updates. */
object FlavorUpdates : StoreUpdates {
    override suspend fun check(activity: Activity, force: Boolean): org.json.JSONObject = Updater.check(activity, force)

    override suspend fun install(activity: Activity): String {
        if (!Updater.enabled) throw CompanionException("no-update", "This version is updated by Google Play.")
        if (!Updater.canInstall(activity)) {
            start(activity, Updater.allowInstallsIntent(activity), "This phone has no setting for installing apps.")
            return "permission"
        }
        val apk = Updater.download(activity) { received, total -> Core.updateProgress(received, total) }
        start(activity, Updater.installIntent(activity, apk), "This phone has no app installer.")
        return "installing"
    }

    /** @description Starts one of Android's screens (the installer, a setting), or says it is missing. */
    private fun start(activity: Activity, intent: Intent, missing: String) {
        try {
            activity.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: ActivityNotFoundException) {
            throw CompanionException("no-app", missing, e)
        }
    }
}
