package com.uidini.oxidian.companion

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.util.Log
import com.uidini.oxidian.companion.core.Core

/**
 * The launcher icon: the purple bull, or the supporter look's gold-horned one. The manifest has a launcher
 * entry for each (two activity aliases of AppActivity); this enables the one the supporter look asks for and
 * disables the other.
 *
 * → KEY: a build's manifest already enables the entry of the look it starts with (build.gradle.kts sets it from
 *   the same rule as `wantsGold(null, flavor)`), so an install where nothing was switched never switches. Only
 *   ten taps on About do, and most launchers then remove a home-screen icon whose entry was disabled (the app
 *   drawer shows the other one): Android has no way to change an icon in place.
 * → NOTE: switched as the app's screen stops (AppActivity.onStop), not the moment the look changes: the launcher
 *   shows the new icon once it is back anyway, and changing the entry a task was opened through while it is in
 *   front has been reported to close the app on some phones. `onStop` also runs when another app's screen opens
 *   over this one (Android's settings behind Allow, the installer); a switch then is not known to do harm with
 *   DONT_KILL_APP, but it is the one case this timing doesn't avoid.
 */
object LauncherIcon {
    private const val TAG = "OxidianCompanion"

    /** The purple entry, under the activity's name from before the aliases, so earlier home-screen icons still open the app. */
    const val PURPLE = "MainActivity"

    /** The gold-horned entry. */
    const val GOLD = "MainActivityGold"

    /**
     * @description Whether the gold icon is wanted.
     * @param supporter - the choice made by tapping About ten times, or null when never made
     * @param flavor - BuildConfig.FLAVOR_NAME: the paid Play build (`play`) shows the supporter look until switched off
     */
    fun wantsGold(supporter: Boolean?, flavor: String): Boolean = supporter ?: (flavor == "play")

    /**
     * @description The entries to change, in order, so that only the wanted one is enabled: the wanted one first,
     * so the app is never without an entry. An entry already in the wanted state is left out (asking the package
     * manager for nothing would still make the launcher refresh).
     * @param state - each entry's `PackageManager.COMPONENT_ENABLED_STATE_*`; DEFAULT means as the manifest says
     * @returns each entry to change and whether it gets enabled
     */
    fun changes(gold: Boolean, flavor: String, state: (entry: String) -> Int): List<Pair<String, Boolean>> {
        val (wanted, unwanted) = if (gold) GOLD to PURPLE else PURPLE to GOLD
        return listOf(wanted to true, unwanted to false).filter { (entry, enabled) -> isEnabled(entry, flavor, state(entry)) != enabled }
    }

    /** @description Whether an entry is enabled now: as set, or as the build's manifest enables it (see the KEY above). */
    private fun isEnabled(entry: String, flavor: String, state: Int): Boolean = when (state) {
        PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
        PackageManager.COMPONENT_ENABLED_STATE_DEFAULT -> (entry == GOLD) == wantsGold(null, flavor)
        else -> false
    }

    /**
     * @description Makes the enabled launcher entry match the supporter look; does nothing when it already does.
     * Reads the stored prefs (disk) and asks the package manager, so it runs off the main thread.
     */
    fun apply(context: Context) {
        val pm = context.packageManager
        // The aliases live in the namespace's package; the app's own package differs in a debug build (`.debug`).
        val component = { entry: String -> ComponentName(context, "${AppActivity::class.java.`package`!!.name}.$entry") }
        val gold = wantsGold(Core.prefs().supporter, BuildConfig.FLAVOR_NAME)
        for ((entry, enabled) in changes(gold, BuildConfig.FLAVOR_NAME) { pm.getComponentEnabledSetting(component(it)) }) {
            val state = if (enabled) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED
            pm.setComponentEnabledSetting(component(entry), state, PackageManager.DONT_KILL_APP)
            Log.i(TAG, "[oxidian-companion] launcher entry $entry ${if (enabled) "enabled" else "disabled"}")
        }
    }

    /**
     * @description Starts `apply` on a background thread: called as the app's screen stops.
     * → REPORT: a failure is logged and the icon stays as it was; the app itself is unaffected.
     */
    fun applySoon(context: Context) {
        val app = context.applicationContext
        Thread {
            try {
                apply(app)
            } catch (e: RuntimeException) {
                Log.e(TAG, "[oxidian-companion] switching the launcher icon failed", e)
            }
        }.start()
    }
}
