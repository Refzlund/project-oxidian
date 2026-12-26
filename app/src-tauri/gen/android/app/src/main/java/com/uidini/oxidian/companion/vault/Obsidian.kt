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
     * @description `obsidian://open?vault=…&file=…`: Obsidian opens the vault, and a note in it.
     * → KEY: always by the vault's name (its folder's), never by `path=`: Obsidian on Android only looks at the name
     *   (read in its 1.15.1). Given a path, no name, or one it doesn't know, it opens the vault it had open last, which
     *   can be an old one whose folder was deleted.
     * @param vault - the vault's name; null leaves the choice to Obsidian
     * @param file - a note's path in the vault; null opens just the vault
     */
    fun open(vault: String?, file: String? = null): Uri {
        val query = listOfNotNull(vault?.let { "vault=${Uri.encode(it)}" }, file?.let { "file=${Uri.encode(it)}" })
        return Uri.parse("obsidian://open?" + query.joinToString("&"))
    }

    /** @description `obsidian://daily`: Obsidian opens today's daily note in the vault, making it if needed. */
    fun daily(vault: String?): Uri = Uri.parse("obsidian://daily" + (vault?.let { "?vault=${Uri.encode(it)}" } ?: ""))

    /** Obsidian on Google Play, in the Play app. */
    val storeApp: Uri get() = Uri.parse("market://details?id=$PACKAGE")

    /** Obsidian on Google Play's web page, for a phone without the Play app. */
    val storeWeb: Uri get() = Uri.parse("https://play.google.com/store/apps/details?id=$PACKAGE")
}
