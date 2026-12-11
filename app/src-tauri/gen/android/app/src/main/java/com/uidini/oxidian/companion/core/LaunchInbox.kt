package com.uidini.oxidian.companion.core

import android.content.Intent
import org.json.JSONObject

/**
 * The one Launch waiting for the webview (`takeLaunch`), from the intent that opened the app.
 * A newer tap replaces an older one: only the latest place asked for matters.
 */
object LaunchInbox {
    @Volatile
    private var pending: JSONObject? = null

    /** @description Keeps the intent's Launch, when it carries a valid one. */
    fun offer(intent: Intent?) {
        parseLaunch(intent?.getStringExtra(LAUNCH_EXTRA))?.let { pending = it }
    }

    /** @description Keeps a Launch made in-process (a configuration screen). */
    fun offer(launch: JSONObject) {
        pending = launch
    }

    /** @description The waiting Launch, consumed: a second call returns null. */
    @Synchronized
    fun take(): JSONObject? = pending.also { pending = null }
}
