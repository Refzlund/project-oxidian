package com.uidini.oxidian.companion.vault

import android.content.Context
import android.content.Intent
import android.net.Uri

/**
 * Obsidian on this phone: whether it's installed, how to open a vault in it, and where to get it.
 *
 * → GOTCHA: since Android 11 an app sees another app only when its manifest names it (`<queries>` lists
 *   `md.obsidian`); without that, `installed` would read false on every phone.
 */
object Obsidian {
    /** Obsidian's Android package. */
    const val PACKAGE = "md.obsidian"

    /** @description Whether Obsidian is installed (and can be started). */
    fun installed(context: Context): Boolean = launchIntent(context) != null

    /** @description Obsidian's own start, or null when it isn't installed. */
    fun launchIntent(context: Context): Intent? = context.packageManager.getLaunchIntentForPackage(PACKAGE)

    /**
     * @description `obsidian://open?path=…`: Obsidian opens the vault holding that path.
     * → NOTE: whether it opens a vault folder it has never seen is not known (Docs/Easy setup (design).md), so
     *   the screen always also says how to open the folder by hand.
     * @param path - the vault folder's absolute path
     */
    fun openPath(path: String): Uri = Uri.parse("obsidian://open?path=${Uri.encode(path)}")

    /** Obsidian on Google Play, in the Play app. */
    val storeApp: Uri get() = Uri.parse("market://details?id=$PACKAGE")

    /** Obsidian on Google Play's web page, for a phone without the Play app. */
    val storeWeb: Uri get() = Uri.parse("https://play.google.com/store/apps/details?id=$PACKAGE")
}
