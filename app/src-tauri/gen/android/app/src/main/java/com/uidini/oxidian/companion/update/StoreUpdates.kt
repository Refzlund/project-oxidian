package com.uidini.oxidian.companion.update

import android.app.Activity

/*
	──────────────────────────────
	   Updating the app, either build
	──────────────────────────────
	One interface for both builds, so the plugin's `checkUpdate` and `installUpdate` hold no flavour code:
	  • the free APK (src/direct): GitHub's releases, downloaded, checked and handed to Android's installer (Updater.kt);
	  • the Google Play build (src/play): Play's In-App Updates, a FLEXIBLE update that downloads in the background and
	    then asks to restart (`completeUpdate`).
	Exactly one `FlavorUpdates` object is compiled in, by the build's flavour (build.gradle.kts adds src/direct/java or
	src/play/java), so the free APK never carries the Play library.
*/

/** What one build's updater does: tell what is newer, and install it. */
interface StoreUpdates {
    /**
     * @description What the updater knows (contract `UpdateInfo`), asking its source first when `force`; otherwise its
     * last answer (the free APK asks GitHub once a day by itself; the Play build only when forced, or never yet).
     * @param force - ask now (the app was opened and its 20-minute wait is over, Settings asked, or an install moved on)
     */
    suspend fun check(activity: Activity, force: Boolean): org.json.JSONObject

    /**
     * @description Installs the newer version, or the next step of it.
     * @returns the contract's state: `installing` (Android's installer is open), `permission` (Android's "Install
     *   unknown apps" page is open first), `downloading` (Play downloads it in the background), `restarting` (Play
     *   installs what it downloaded and restarts the app), `cancelled` (the person declined Play's prompt)
     * @throws com.uidini.oxidian.companion.core.CompanionException `no-update` and the updater's own refusals
     */
    suspend fun install(activity: Activity): String
}

/** Where an update stands, as the Play build's updater sees it (the free APK's is "available" or not). */
enum class StoreUpdateState(
    /** Whether a newer version is offered at all. */
    val offered: Boolean,
) {
    /** Nothing newer (or this build can't update itself there). */
    NONE(false),

    /** Newer, and may be installed in the background. */
    AVAILABLE(true),

    /** Being downloaded in the background. */
    DOWNLOADING(true),

    /** Downloaded: a restart installs it ("Restart to update"). */
    READY(true),
}

/**
 * @description Where a Play update stands, from its answer (kept free of Play's types so it is tested in both builds).
 * @param available - Play has a newer version for this app
 * @param flexibleAllowed - it may be installed in the background (FLEXIBLE)
 * @param downloading - an update is downloading (or waiting to)
 * @param downloaded - an update was downloaded and waits for a restart
 */
fun storeUpdateState(available: Boolean, flexibleAllowed: Boolean, downloading: Boolean, downloaded: Boolean): StoreUpdateState = when {
    downloaded -> StoreUpdateState.READY
    downloading -> StoreUpdateState.DOWNLOADING
    available && flexibleAllowed -> StoreUpdateState.AVAILABLE
    else -> StoreUpdateState.NONE
}

/**
 * @description A version name's code by Tauri's default formula (`major×1,000,000 + minor×1,000 + patch`), or null for
 * a name that isn't three plain numbers with minor and patch under 1,000.
 */
fun tauriVersionCode(name: String): Int? {
    val parts = Regex("""^(\d{1,4})\.(\d{1,3})\.(\d{1,3})$""").matchEntire(name)?.groupValues?.drop(1)?.map(String::toInt) ?: return null
    return parts[0] * 1_000_000 + parts[1] * 1_000 + parts[2]
}

/**
 * @description The version name behind Google Play's version code, decoded by Tauri's formula, but only when the
 * running build's own name and code fit that formula (so the scheme is checked on this very build, not assumed).
 * @returns "0.3.0" for 3000, or null when the formula can't be trusted here
 */
fun versionNameOf(code: Int, ownName: String, ownCode: Int): String? {
    if (code < 0 || tauriVersionCode(ownName) != ownCode) return null
    return "${code / 1_000_000}.${code / 1_000 % 1_000}.${code % 1_000}"
}

/**
 * @description The contract's `UpdateInfo` for the Play build's answer. Play gives the newer version's code; its name
 * is decoded when this build's own name and code show the formula (`versionNameOf`), else the screens say "Update
 * Oxidian to the latest version".
 * @param current - this app's version name
 * @param ownCode - this app's version code
 * @param versionCode - the newer version's code; null when nothing is offered
 * @param size - its download size in bytes (0 unknown)
 * @param error - why the check failed (`unavailable`: no Play Store, or not installed from it), or null
 */
fun playUpdateInfo(current: String, ownCode: Int, state: StoreUpdateState, versionCode: Int?, size: Long, checkedAt: Long, error: String?): org.json.JSONObject {
    val latest = if (state.offered && versionCode != null) {
        org.json.JSONObject().put("version", versionNameOf(versionCode, current, ownCode) ?: org.json.JSONObject.NULL).put("versionCode", versionCode).put("notes", "").put("page", "").put("size", size)
    } else {
        null
    }
    return org.json.JSONObject()
        .put("enabled", error == null)
        .put("source", "play")
        .put("current", current)
        .put("latest", latest ?: org.json.JSONObject.NULL)
        .put("checkedAt", checkedAt)
        .put("error", error ?: org.json.JSONObject.NULL)
        .put("canInstall", true)
        .put("downloading", state == StoreUpdateState.DOWNLOADING)
        .put("ready", state == StoreUpdateState.READY)
}
