package com.uidini.oxidian.companion.update

import android.app.Activity
import android.util.Log
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability
import com.uidini.oxidian.companion.BuildConfig
import com.uidini.oxidian.companion.core.CompanionException
import com.uidini.oxidian.companion.core.Core
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext

/*
	The Google Play build's updater behind `StoreUpdates` (src/play only): Play's In-App Updates, FLEXIBLE.
	"Install now" asks Play to download the newer version in the background (Play shows its own prompt first); its
	progress reaches the screens as `updateProgress` events; once downloaded, "Restart to update" calls
	`completeUpdate`, which installs it and restarts the app.

	→ NOTE: Play gives the newer version's CODE (`availableVersionCode`), not its name: the name is decoded by Tauri's
	  formula when this build's own name and code fit it (`versionNameOf`), else the screens say "Update Oxidian to the
	  latest version".
	→ KEY: Play is asked only when `force` (the app opened past its 20 minutes, Settings, an install moving on) or
	  never yet; otherwise the last answer stands, as the free APK's does.
	→ NOTE: unverified without a Play install: an app not installed from Play answers "no update" or fails, which is
	  reported as `unavailable` (the screens then offer nothing).
*/

/** The Google Play build's updates. */
object FlavorUpdates : StoreUpdates {
    private const val TAG = "OxidianCompanion"

    /** Play's update manager, made once. */
    @Volatile
    private var manager: AppUpdateManager? = null

    /** Play's last answer, for a check that isn't forced. */
    @Volatile
    private var last: org.json.JSONObject? = null

    /** The download's listener, registered once. */
    @Volatile
    private var listening = false

    /** @description Play's update manager. */
    private fun manager(activity: Activity): AppUpdateManager = manager ?: AppUpdateManagerFactory.create(activity.applicationContext).also { manager = it }

    override suspend fun check(activity: Activity, force: Boolean): org.json.JSONObject {
        if (!force) last?.let { return it }
        val now = System.currentTimeMillis()
        return try {
            val info = manager(activity).appUpdateInfo.await()
            val state = storeUpdateState(
                available = info.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE,
                flexibleAllowed = info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE),
                downloading = info.installStatus() == InstallStatus.DOWNLOADING || info.installStatus() == InstallStatus.PENDING,
                downloaded = info.installStatus() == InstallStatus.DOWNLOADED,
            )
            playUpdateInfo(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE, state, info.availableVersionCode(), info.totalBytesToDownload(), now, null)
        } catch (e: Exception) {
            // REPORT: no Play Store, not installed from Play, or Play unreachable; the screens offer nothing.
            Log.w(TAG, "[oxidian-companion] Google Play's update check failed", e)
            playUpdateInfo(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE, StoreUpdateState.NONE, null, 0, now, "unavailable")
        }.also { last = it }
    }

    override suspend fun install(activity: Activity): String {
        val updates = manager(activity)
        val info = updates.appUpdateInfo.await()
        if (info.installStatus() == InstallStatus.DOWNLOADED) {
            updates.completeUpdate().await()
            return "restarting"
        }
        if (info.updateAvailability() != UpdateAvailability.UPDATE_AVAILABLE || !info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE)) {
            throw CompanionException("no-update", "Google Play has no update for this app right now.")
        }
        listen(updates)
        val result = withContext(Dispatchers.Main) {
            updates.startUpdateFlow(info, activity, AppUpdateOptions.newBuilder(AppUpdateType.FLEXIBLE).build()).await()
        }
        return if (result == Activity.RESULT_OK) "downloading" else "cancelled"
    }

    /** @description Passes the background download's progress on as `updateProgress` events (once). */
    private fun listen(updates: AppUpdateManager) {
        if (listening) return
        listening = true
        updates.registerListener(
            InstallStateUpdatedListener { state ->
                when (state.installStatus()) {
                    InstallStatus.DOWNLOADING -> Core.updateProgress(state.bytesDownloaded(), state.totalBytesToDownload())
                    // Done: the screens ask again and offer "Restart to update".
                    InstallStatus.DOWNLOADED -> Core.updateProgress(state.totalBytesToDownload(), state.totalBytesToDownload())
                    // Ended without it: (0, 0) tells the screens to drop "Downloading… n%" and ask again.
                    InstallStatus.FAILED, InstallStatus.CANCELED -> Core.updateProgress(0, 0)
                    else -> Unit
                }
            },
        )
    }
}
