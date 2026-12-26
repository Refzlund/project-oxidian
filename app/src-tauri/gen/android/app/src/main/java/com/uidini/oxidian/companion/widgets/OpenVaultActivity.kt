package com.uidini.oxidian.companion.widgets

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.lifecycle.lifecycleScope
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.Launches
import com.uidini.oxidian.companion.vault.KnownVault
import com.uidini.oxidian.companion.vault.Obsidian
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * A Note widget's tap that opens Obsidian: looks whether the vault is still there first, and shows nothing itself.
 *
 * → WHY: a widget's links are fixed when it is drawn, which may have been before the vault's folder was deleted; Obsidian
 *   would then open an empty vault in its place. The app shows the note instead, and says why.
 */
class OpenVaultActivity : ComponentActivity() {
    /** @description Opens the note or the daily note in the intent, or the app, once the look at the storage is done (off the main thread). */
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Core.init(this)
        lifecycleScope.launch {
            val refused = withContext(Dispatchers.IO) { KnownVault.openProblem(applicationContext, fresh = true)?.message }
            val problem = refused ?: open()
            if (problem != null) {
                Toast.makeText(applicationContext, problem, Toast.LENGTH_LONG).show()
                startActivity(launchIntent(this@OpenVaultActivity, intent.getStringExtra(EXTRA_FILE)?.let(Launches::note) ?: Launches.install()))
            }
            finish()
        }
    }

    /** @description Opens Obsidian. @returns why it couldn't be, in words; null when it did */
    private fun open(): String? {
        val vault = KnownVault.nameInObsidian(this)
        val link: Uri = intent.getStringExtra(EXTRA_PATH)?.let { Obsidian.open(vault, it) } ?: Obsidian.daily(vault)
        return try {
            startActivity(Intent(Intent.ACTION_VIEW, link).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            null
        } catch (e: ActivityNotFoundException) {
            // RECOVER: the app shows the note instead.
            "Obsidian isn’t installed on this phone."
        }
    }

    companion object {
        private const val EXTRA_PATH = "path"
        private const val EXTRA_FILE = "fileId"

        /** @description The tap on a note: its path in the vault, and its id for the app's own reader. */
        fun note(context: Context, path: String, fileId: String?): Intent = intent(context, "note:$path").putExtra(EXTRA_PATH, path).putExtra(EXTRA_FILE, fileId)

        /** @description The tap that makes or opens today's daily note. */
        fun daily(context: Context): Intent = intent(context, "daily")

        // → GOTCHA: the data makes each tap's intent its own: Android keeps one PendingIntent for intents that differ only in extras.
        private fun intent(context: Context, what: String): Intent =
            Intent(context, OpenVaultActivity::class.java).setData(Uri.fromParts("oxidian-tap", what, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}
