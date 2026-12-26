package com.uidini.oxidian.companion

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PersistableBundle
import android.provider.DocumentsContract
import android.provider.Settings
import android.util.Log
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import androidx.fragment.app.FragmentActivity
import app.tauri.PermissionState
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.uidini.oxidian.companion.core.ApiError
import com.uidini.oxidian.companion.core.CompanionException
import com.uidini.oxidian.companion.core.StepUpKey
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.DeviceState
import com.uidini.oxidian.companion.core.IdentityCheck
import com.uidini.oxidian.companion.core.LINK_KINDS
import com.uidini.oxidian.companion.core.LAUNCH_EXTRA
import com.uidini.oxidian.companion.core.LaunchInbox
import com.uidini.oxidian.companion.core.Store
import com.uidini.oxidian.companion.core.long
import com.uidini.oxidian.companion.core.launchOf
import com.uidini.oxidian.companion.core.makeLink as makeInviteLink
import com.uidini.oxidian.companion.core.str
import com.uidini.oxidian.companion.mobiledata.Limits
import com.uidini.oxidian.companion.mobiledata.MobileData
import com.uidini.oxidian.companion.push.Push
import com.uidini.oxidian.companion.reminders.ReminderPlanner
import com.uidini.oxidian.companion.update.FlavorUpdates
import com.uidini.oxidian.companion.vault.EXTERNAL_STORAGE_AUTHORITY
import com.uidini.oxidian.companion.vault.KnownVault
import com.uidini.oxidian.companion.vault.Obsidian
import com.uidini.oxidian.companion.vault.guard.Asked
import com.uidini.oxidian.companion.vault.guard.OxidianGuard
import com.uidini.oxidian.companion.vault.install.DeviceMode
import com.uidini.oxidian.companion.vault.install.InstallFlow
import com.uidini.oxidian.companion.vault.install.QUIET_DAYS_MAX
import com.uidini.oxidian.companion.vault.install.InstallJobs
import com.uidini.oxidian.companion.vault.install.ObsidianWatch
import com.uidini.oxidian.companion.work.Background
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONObject

/*
	──────────────────────────────
	   The bridge to the webview
	──────────────────────────────
	Every method of `NativeMethods` in app/src/lib/native/contract.ts is a @Command here, reached through
	the Rust `companion_call` forwarder. Results are the contract's JSON shapes exactly (built in `Core`).

	→ KEY: commands arrive on Tauri's thread; anything that touches the network or disk runs in `scope`
	  on Dispatchers.IO (inside `Core`), and the Invoke is resolved from there.
	→ KEY: a failure is rejected with a person-readable message and a short `code`; the webview shows
	  the message as it is.
	→ Events (`changed`, `status`, `launch`) go out with `trigger`; `Core` emits the first two.
*/
/**
 * The Tauri plugin the webview calls through `companion_call`: one @Command per contract method, and the
 * native events. Created by Tauri (from the Rust side's `register_android_plugin`) with the main activity.
 */
@TauriPlugin(permissions = [Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications")])
class CompanionPlugin(private val activity: Activity) : Plugin(activity) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val listener: (String, JSONObject) -> Unit = { event, payload -> trigger(event, JSObject.fromJSONObject(payload)) }

    /** When the app last fetched because it was opened or came back, so a quick switch away and back doesn't fetch twice. */
    private var lastResumeFetch = 0L

    /** @description Connects to the core's events and starts the background refresh. */
    override fun load(webView: WebView) {
        Core.init(activity)
        Core.listen(listener)
        if (Core.pairing() != null) Background.ensurePeriodic(activity)
    }

    /** @description Fetches when the app comes to the front (permissions may also have changed meanwhile). */
    override fun onResume(activity: AppCompatActivity) {
        val now = System.currentTimeMillis()
        val fetch = now - lastResumeFetch >= 60_000
        if (fetch) lastResumeFetch = now
        // The vault's folder may have been deleted or moved meanwhile.
        KnownVault.forget()
        // Apart from the fetch, which may wait on the network.
        scope.launch { OxidianGuard.check(activity) }
        scope.launch {
            try {
                Core.statusChanged()
                if (Core.pairing() == null || !fetch) return@launch
                ReminderPlanner.replan(activity)
                Core.refreshNow()
            } catch (e: Exception) {
                // REPORT: this is a boundary; the app stays usable and the next resume or refresh tries again.
                Log.e(TAG, "[oxidian-companion] refreshing on resume failed", e)
            }
        }
    }

    /** @description Stops sending events to a webview that's gone. */
    override fun onDestroy(activity: AppCompatActivity) {
        Core.unlisten(listener)
    }

    /**
     * @description A widget or notification tap, or a join link, while the app is open: sent as a `launch` event
     * when the webview listens, else kept for `takeLaunch`.
     */
    override fun onNewIntent(intent: Intent) {
        val launch = launchOf(intent.getStringExtra(LAUNCH_EXTRA), intent.dataString) ?: return
        if (hasListener("launch")) trigger("launch", JSObject.fromJSONObject(launch)) else LaunchInbox.offer(launch)
    }

    // ── Helpers ──

    /** @description Resolves with a JSON object. */
    private fun Invoke.ok(value: JSONObject) = resolve(JSObject.fromJSONObject(value))

    /** @description Rejects with a readable message and a code. */
    private fun Invoke.fail(e: Throwable) {
        when (e) {
            is CompanionException -> reject(e.message, e.code)
            else -> {
                Log.e(TAG, "[oxidian-companion] $command failed", e)
                reject(e.message ?: e.toString(), "error")
            }
        }
    }

    /** @description Runs a command's work off Tauri's thread and resolves or rejects with its outcome. */
    private fun run(invoke: Invoke, work: suspend () -> Unit) {
        scope.launch {
            try {
                work()
            } catch (e: Exception) {
                invoke.fail(e)
            }
        }
    }

    /** @description A string argument, or a rejection naming it. */
    private fun Invoke.text(name: String): String =
        getArgs().str(name) ?: throw CompanionException("bad-request", "`$command` needs `$name`.")

    // ── Commands ──

    /** @description The app's status (contract `Status`). */
    @Command
    fun status(invoke: Invoke) = run(invoke) { invoke.ok(Core.status()) }

    /** @description Pairs from a QR payload; resolves with the new status. */
    @Command
    fun pair(invoke: Invoke) = run(invoke) {
        val status = Core.pair(invoke.text("payload"), invoke.getArgs().str("deviceName").orEmpty())
        Background.ensurePeriodic(activity)
        invoke.ok(status)
    }

    // ── Join links and the phone's vault ──

    /** @description What a join link is for, before anything is used (contract `JoinPreview`). */
    @Command
    fun joinInfo(invoke: Invoke) = run(invoke) { invoke.ok(Core.joinInfo(invoke.text("link"))) }

    /** @description Redeems a join link (see `Core.join`); resolves with the new status. */
    @Command
    fun join(invoke: Invoke) = run(invoke) {
        val args = invoke.getArgs()
        val status = Core.join(invoke.text("link"), args.str("deviceName").orEmpty(), args.str("personName"), args.optBoolean("replace"))
        if (Core.pairing() != null) Background.ensurePeriodic(activity)
        invoke.ok(status)
    }

    /**
     * @description Asks for a folder with Android's folder picker (no storage permission needed), then installs the
     * phone's vault into it; resolves `{state: 'installed', vault}`, or `{state: 'cancelled', vault}` when no folder
     * was picked.
     */
    @Command
    fun installVault(invoke: Invoke) {
        // Persistable: the app keeps reading the vault's notes from it afterwards (Core.installVault, VaultLink.kt).
        val pick = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
        )
        // The picker starts in Documents, where Obsidian's own vaults usually are.
        pick.putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildDocumentUri(EXTERNAL_STORAGE_AUTHORITY, "primary:Documents"))
        activity.runOnUiThread {
            try {
                startActivityForResult(invoke, pick, "vaultFolderPicked")
            } catch (e: ActivityNotFoundException) {
                invoke.reject("This phone has no folder picker.", "no-app")
            }
        }
    }

    /** @description The folder picker closed: installs into the picked folder, or resolves as cancelled. */
    @ActivityCallback
    private fun vaultFolderPicked(invoke: Invoke, result: ActivityResult) = run(invoke) {
        val tree = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || tree == null) {
            invoke.ok(JSONObject().put("state", "cancelled").put("vault", Core.vaultJson()))
            return@run
        }
        invoke.ok(JSONObject().put("state", "installed").put("vault", Core.installVault(tree)))
    }

    /**
     * @description Opens the phone's vault in Obsidian (Obsidian.kt), else Obsidian's start, where "Open folder as
     * vault" finds it.
     */
    @Command
    fun openVault(invoke: Invoke) = run(invoke) {
        KnownVault.requireHere(activity)
        val obsidian = Obsidian.launchIntent(activity) ?: throw CompanionException("no-obsidian", "Obsidian isn’t installed on this phone.")
        val name = KnownVault.nameInObsidian(activity)
        if (name == null) {
            start(obsidian, "Obsidian isn’t installed on this phone.")
        } else {
            try {
                open(Obsidian.open(name), "")
            } catch (e: CompanionException) {
                // RECOVER: an Obsidian that doesn't take obsidian:// links still opens; the screen says how to open the folder.
                Log.w(TAG, "[oxidian-companion] obsidian://open was refused; opening Obsidian itself", e)
                start(obsidian, "Obsidian isn’t installed on this phone.")
            }
        }
        invoke.resolve()
    }

    /** @description Opens Obsidian's page on Google Play: in the Play app, else in the browser. */
    @Command
    fun getObsidian(invoke: Invoke) = run(invoke) {
        try {
            open(Obsidian.storeApp, "")
        } catch (e: CompanionException) {
            // RECOVER: a phone without the Play app gets Play's web page.
            open(Obsidian.storeWeb, "No app can open Google Play.")
        }
        invoke.resolve()
    }

    /** @description Forgets a kept vault code that ran out; resolves with the new status. */
    @Command
    fun forgetVaultCode(invoke: Invoke) = run(invoke) { invoke.ok(Core.forgetVaultCode()) }

    /**
     * @description Asks for the vault's folder with Android's folder picker (starting at the installed vault, else in
     * Documents), then reads note texts from it (`Core.linkVault`); resolves `{state: 'linked', vault}`,
     * `{state: 'cancelled', vault}` when no folder was picked, or `{state: 'install', vault}` for an empty folder: the
     * vault is to be installed there, and the install screen asks before anything is written.
     */
    @Command
    fun linkVault(invoke: Invoke) = pickVaultFolder(invoke, OxidianGuard.vaultFolderUri(), "linkFolderPicked")

    /**
     * @description Opens the folder picker on the vault's folder, for `callback`.
     * @param start - where it opens
     */
    private fun pickVaultFolder(invoke: Invoke, start: Uri, callback: String) {
        // Writable too: the app keeps the mobile-data files in the vault's `.oxidian/` (PhoneVault.keep), and puts
        // Oxidian's own files back when they are gone (vault/guard/).
        val pick = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
        )
        pick.putExtra(DocumentsContract.EXTRA_INITIAL_URI, start)
        activity.runOnUiThread {
            try {
                startActivityForResult(invoke, pick, callback)
            } catch (e: ActivityNotFoundException) {
                invoke.reject("This phone has no folder picker.", "no-app")
            }
        }
    }

    /** @description The folder picker closed: links the picked folder, or resolves as cancelled. */
    @ActivityCallback
    private fun linkFolderPicked(invoke: Invoke, result: ActivityResult) = run(invoke) {
        val tree = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || tree == null) {
            invoke.ok(JSONObject().put("state", "cancelled").put("vault", Core.vaultJson()))
            return@run
        }
        if (Core.pairing() != null && InstallFlow.emptyPicked(activity, tree)) {
            InstallFlow.folderPicked(activity, tree)
            invoke.ok(JSONObject().put("state", "install").put("vault", Core.vaultJson()))
            InstallFlow.prepare(activity)
            return@run
        }
        invoke.ok(JSONObject().put("state", "linked").put("vault", Core.linkVault(tree)))
        // The app may write there now, so it looks after Oxidian there from here on.
        OxidianGuard.check(activity)
    }

    // ── Oxidian in the vault (vault/guard/OxidianGuard.kt) ──

    /**
     * @description "Repair" on the start screen's card: puts Oxidian back in the vault and switches it on there; asks
     * for the vault's folder first when the app may not write to it. Resolves `{state, status}`: `repaired`, `fine`,
     * `switch-on`, or `cancelled` when no folder was picked.
     */
    @Command
    fun repairOxidian(invoke: Invoke) = run(invoke) {
        val pick = OxidianGuard.folderToPick(activity)
        if (pick != null) pickVaultFolder(invoke, pick, "repairFolderPicked") else repaired(invoke, OxidianGuard.repair(activity))
    }

    /** @description The folder picker closed: repairs in the picked folder, or resolves as cancelled. */
    @ActivityCallback
    private fun repairFolderPicked(invoke: Invoke, result: ActivityResult) = run(invoke) {
        val tree = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || tree == null) {
            invoke.ok(JSONObject().put("state", "cancelled").put("status", Core.status()))
            return@run
        }
        repaired(invoke, OxidianGuard.repairPicked(activity, tree))
    }

    /** @description Answers `repairOxidian`. */
    private fun repaired(invoke: Invoke, asked: Asked) = invoke.ok(JSONObject().put("state", asked.word).put("status", Core.status()))

    /** @description Closes a card about Oxidian in the vault, or the offer in Settings (`what`); resolves with the new status. */
    @Command
    fun dismissOxidian(invoke: Invoke) = run(invoke) {
        OxidianGuard.dismiss(activity, invoke.text("what"))
        invoke.ok(Core.status())
    }

    /** @description Forgets the vault on this phone (its folder stays as it is); resolves with the new status. */
    @Command
    fun unlinkVault(invoke: Invoke) = run(invoke) { invoke.ok(Core.unlinkVault()) }

    // ── Install your vault (vault/install/InstallFlow.kt) and the identity check ──

    /**
     * @description Where "Install your vault" is (contract `InstallState`). An install whose job Android dropped (a
     * reboot, a Force stop) is scheduled again first, while the app is in front (InstallJobs.resumeStranded).
     */
    @Command
    fun installState(invoke: Invoke) = run(invoke) {
        InstallJobs.resumeStranded(activity, inFront = true)
        invoke.ok(InstallFlow.json(activity))
    }

    /** @description "Cancel install": stops the job and goes back to the confirm screen, the folder kept. */
    @Command
    fun installCancel(invoke: Invoke) = run(invoke) { invoke.ok(InstallFlow.cancel(activity)) }

    /** @description Names the vault folder (the confirm screen's field; `name`), before the install starts. */
    @Command
    fun installName(invoke: Invoke) = run(invoke) { invoke.ok(InstallFlow.rename(activity, invoke.text("name"))) }

    /** @description Opens "Choose what to keep": reads the vault's file list (a code made after a passed check, or the kept one). */
    @Command
    fun installChoices(invoke: Invoke) = run(invoke) { invoke.ok(InstallFlow.openChoices(activity)) }

    /** @description One level of the vault's tree (`folder`), or the entries matching `query` (vault/install/KeepTree.kt). */
    @Command
    fun installTree(invoke: Invoke) = run(invoke) {
        val args = invoke.getArgs()
        invoke.ok(InstallFlow.tree(activity, args.str("folder").orEmpty(), args.str("query")))
    }

    /** @description What this phone keeps of a file or folder (`mode`: keep, demand, skip; absent: follow its folder). */
    @Command
    fun installKeep(invoke: Invoke) = run(invoke) {
        val args = invoke.getArgs()
        val word = args.str("mode")
        val mode = word?.let { DeviceMode.of(it) ?: throw CompanionException("bad-request", "`installKeep` needs a mode: keep, demand or skip.") }
        invoke.ok(InstallFlow.setKeep(activity, invoke.text("path"), mode))
    }

    /** @description Days unused before "On demand" files go back to placeholders (`days`, 0 to 90; absent: Oxidian's default). */
    @Command
    fun installQuietDays(invoke: Invoke) = run(invoke) {
        val args = invoke.getArgs()
        val days = if (args.has("days") && !args.isNull("days")) args.optInt("days", -1) else null
        if (days != null && days !in 0..QUIET_DAYS_MAX) throw CompanionException("bad-request", "Days must be 0 to $QUIET_DAYS_MAX.")
        invoke.ok(InstallFlow.setQuietDays(activity, days))
    }

    /**
     * @description Asks for the folder to put the vault in (the picker opens on Documents); resolves with the state
     * once one is picked (its size is then worked out in the background, as `install` events), or as it was when the
     * picker was closed.
     */
    @Command
    fun installPickFolder(invoke: Invoke) {
        // Persistable and writable: the job writes into it, and resumes after a restart.
        val pick = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
        )
        pick.putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildDocumentUri(EXTERNAL_STORAGE_AUTHORITY, "primary:Documents"))
        activity.runOnUiThread {
            try {
                startActivityForResult(invoke, pick, "installFolderPicked")
            } catch (e: ActivityNotFoundException) {
                invoke.reject("This phone has no folder picker.", "no-app")
            }
        }
    }

    /** @description The folder picker closed: names the vault folder in the picked one, then works out the size. */
    @ActivityCallback
    private fun installFolderPicked(invoke: Invoke, result: ActivityResult) = run(invoke) {
        val tree = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || tree == null) {
            invoke.ok(InstallFlow.json(activity))
            return@run
        }
        // Their vault is in there (they moved it, or never lost it): it is used from there rather than installed again.
        if (!InstallFlow.installing() && Core.holdsThisVault(tree)) {
            Core.linkVault(tree)
            InstallFlow.setAside(activity)
            OxidianGuard.check(activity)
            invoke.ok(InstallFlow.json(activity).put("found", Core.vaultSetup().linked?.location))
            return@run
        }
        invoke.ok(InstallFlow.folderPicked(activity, tree))
        InstallFlow.prepare(activity)
    }

    /**
     * @description "Confirm it's you" with the phone's lock (core/IdentityCheck.kt); with `kind` (an invite's: `device`,
     * `person`, `widget`) it also signs that invite with the step-up key. Resolves `{state}`: `passed`, `cancelled`,
     * `no-lock` (the phone has no screen lock), `key-lost` (pair again) or `failed`. A pass is used up by the action after it.
     * Rejects `key-conflict` (pair again) before asking, when the server holds another key for this phone.
     */
    @Command
    fun confirmIdentity(invoke: Invoke) {
        val args = invoke.getArgs()
        val title = args.str("title") ?: "Confirm it’s you"
        val answer = { outcome: IdentityCheck.Outcome -> invoke.ok(JSONObject().put("state", outcome.word)) }
        val pairing = Core.pairing()
        val kind = args.str("kind")
        if (kind != null && pairing == null) return answer(IdentityCheck.Outcome.FAILED)
        // A key the server refused (409) can sign nothing it accepts: "pair again" before any prompt.
        if (kind != null) {
            try {
                StepUpKey.refuseConflict()
            } catch (e: CompanionException) {
                return invoke.fail(e)
            }
        }
        val purpose = IdentityCheck.Purpose(kind, pairing?.vaultId.orEmpty(), pairing?.deviceId.orEmpty())
        activity.runOnUiThread {
            val host = activity as? FragmentActivity
            when {
                !IdentityCheck.hasLock(activity) -> answer(IdentityCheck.Outcome.NO_LOCK)
                Build.VERSION.SDK_INT >= 30 && host != null -> IdentityCheck.prompt(host, title, purpose, answer)
                else -> {
                    val confirm = IdentityCheck.keyguardIntent(activity, title)
                    if (confirm == null) {
                        answer(IdentityCheck.Outcome.NO_LOCK)
                    } else {
                        pendingPurpose = purpose
                        startActivityForResult(invoke, confirm, "identityConfirmed")
                    }
                }
            }
        }
    }

    /** What the lock's confirm screen (below Android 11) is open for: signed once it is passed. */
    private var pendingPurpose: IdentityCheck.Purpose? = null

    /** @description The lock's confirm screen closed (below Android 11): signs what it was for when it was passed. */
    @ActivityCallback
    private fun identityConfirmed(invoke: Invoke, result: ActivityResult) {
        val purpose = pendingPurpose
        pendingPurpose = null
        val outcome = if (result.resultCode == Activity.RESULT_OK && purpose != null) IdentityCheck.confirmed(purpose) else IdentityCheck.Outcome.CANCELLED
        invoke.ok(JSONObject().put("state", outcome.word))
    }

    /** @description Opens the system's screen to set a screen lock; resolves `{locked}` once the person comes back. */
    @Command
    fun openLockSettings(invoke: Invoke) {
        activity.runOnUiThread {
            val opened = IdentityCheck.lockSettings.any { screen ->
                try {
                    startActivityForResult(invoke, screen, "lockSettingsClosed")
                    true
                } catch (e: ActivityNotFoundException) {
                    false
                }
            }
            if (!opened) invoke.reject("This phone has no settings screen for its lock.", "no-app")
        }
    }

    /** @description The screen-lock settings closed: whether the phone has a lock now. */
    @ActivityCallback
    private fun lockSettingsClosed(invoke: Invoke, @Suppress("UNUSED_PARAMETER") result: ActivityResult) {
        invoke.ok(JSONObject().put("locked", IdentityCheck.hasLock(activity)))
    }

    /** @description Starts the install after a passed identity check (`mobileData`: don't wait for Wi-Fi). */
    @Command
    fun installStart(invoke: Invoke) = run(invoke) { invoke.ok(InstallFlow.start(activity, invoke.getArgs().optBoolean("mobileData"))) }

    /**
     * @description Opens Obsidian on Google Play (the Play app, else the page in any app that opens it), from this
     * screen so Back returns here, and watches for it to be installed.
     */
    @Command
    fun installGetObsidian(invoke: Invoke) {
        activity.runOnUiThread {
            val page = Intent(Intent.ACTION_VIEW, Obsidian.storeWeb)
            val opened = listOf(Intent(page).setPackage("com.android.vending"), page).any { intent ->
                try {
                    activity.startActivity(intent)
                    true
                } catch (e: ActivityNotFoundException) {
                    false
                }
            }
            if (!opened) return@runOnUiThread invoke.reject("No app can open Google Play.", "no-app")
            ObsidianWatch.start(activity)
            invoke.resolve()
        }
    }

    /**
     * @description Opens Obsidian after the install: the first time Obsidian itself (it doesn't know the vault until
     * the person opens the folder, as the guide shows), afterwards the vault.
     */
    @Command
    fun installOpenObsidian(invoke: Invoke) = run(invoke) {
        KnownVault.requireHere(activity)
        val obsidian = Obsidian.launchIntent(activity) ?: throw CompanionException("no-obsidian", "Obsidian isn’t installed on this phone.")
        val state = InstallFlow.load()
        val name = state.folder ?: Core.vaultSetup().installed?.folder
        if (!state.guideSeen || name == null) {
            InstallFlow.guideSeen(activity)
            start(obsidian, "Obsidian isn’t installed on this phone.")
        } else {
            open(Obsidian.open(name), "Obsidian isn’t installed on this phone.")
        }
        invoke.resolve()
    }

    // ── Links (core/Links.kt) ──

    /**
     * @description Makes a link right after a passed "Confirm it's you" for its `kind` (`device`, `person`, `widget`);
     * resolves `{kind, url, qr}`: the join page to share, and what the QR code carries.
     */
    @Command
    fun makeLink(invoke: Invoke) = run(invoke) {
        val kind = invoke.text("kind").takeIf { it in LINK_KINDS } ?: throw CompanionException("bad-request", "`makeLink` needs a kind: device, person or widget.")
        invoke.ok(makeInviteLink(kind))
    }

    /** @description Opens Android's share sheet with a text (a link), from this screen. */
    @Command
    fun shareText(invoke: Invoke) {
        val text = invoke.getArgs().str("text") ?: return invoke.reject("`shareText` needs `text`.", "bad-request")
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
        invoke.getArgs().str("title")?.let { send.putExtra(Intent.EXTRA_TITLE, it) }
        activity.runOnUiThread {
            try {
                activity.startActivity(Intent.createChooser(send, invoke.getArgs().str("title")))
                invoke.resolve()
            } catch (e: ActivityNotFoundException) {
                invoke.reject("No app can share it.", "no-app")
            }
        }
    }

    /** @description Copies a text (a link) to the clipboard, marked sensitive so Android doesn't show it in its preview. */
    @Command
    fun copyText(invoke: Invoke) {
        val text = invoke.getArgs().str("text") ?: return invoke.reject("`copyText` needs `text`.", "bad-request")
        activity.runOnUiThread {
            val clip = ClipData.newPlainText("Oxidian link", text)
            // A join link is a secret: Android 13+ hides a sensitive clip's text in its copy preview.
            clip.description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
            activity.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
            invoke.resolve()
        }
    }

    /** @description One note's text for a screen (`Core.noteText`): `{text}`, null when there's none to show. */
    @Command
    fun noteText(invoke: Invoke) = run(invoke) { invoke.ok(Core.noteText(invoke.text("fileId"))) }

    /** @description A live connection's address for the open app (contract `liveSocket`). */
    @Command
    fun liveSocket(invoke: Invoke) = run(invoke) {
        val url = try {
            Core.liveSocketUrl()
        } catch (e: ApiError) {
            // A value, not a bug: the code (`offline`, `forbidden` from a server before 0.1.26, …) tells LiveUpdates
            // whether to try again.
            throw CompanionException(e.code, "live-socket: ${e.code}")
        }
        invoke.ok(JSONObject().put("url", url))
    }

    /** @description Forgets the pairing (asking the server to revoke this phone first when online). */
    @Command
    fun unpair(invoke: Invoke) = run(invoke) {
        val status = Core.unpair()
        Background.cancelAll(activity)
        invoke.ok(status)
    }

    /** @description Everything the screens show, from the local copy. */
    @Command
    fun snapshot(invoke: Invoke) = run(invoke) { invoke.ok(Core.snapshot()) }

    /** @description Fetches now; resolves with the new snapshot. */
    @Command
    fun refresh(invoke: Invoke) = run(invoke) { invoke.ok(Core.refresh()) }

    /** @description Sends (or queues) one edit; resolves with the contract's `CommandResult`. */
    @Command
    fun command(invoke: Invoke) = run(invoke) {
        val cmd = invoke.getArgs().optJSONObject("cmd") ?: throw CompanionException("bad-request", "`command` needs `cmd`.")
        invoke.ok(Core.command(cmd))
    }

    /** @description One page of the notes this phone's person may see whose path contains `q`; `after` goes on. */
    @Command
    fun findNotes(invoke: Invoke) = run(invoke) {
        val args = invoke.getArgs()
        invoke.ok(Core.findNotes(args.str("q").orEmpty(), args.str("after")))
    }

    /** @description Shows a note on a Note widget. */
    @Command
    fun setNoteWidget(invoke: Invoke) = run(invoke) {
        val args = invoke.getArgs()
        val widgetId = args.long("widgetId")?.toInt() ?: throw CompanionException("bad-request", "`setNoteWidget` needs `widgetId`.")
        invoke.ok(Core.setNoteWidget(widgetId, invoke.text("fileId")))
    }

    /** @description A placed widget's options: `{kind, opacity, days}`. */
    @Command
    fun widgetOptions(invoke: Invoke) = run(invoke) {
        invoke.ok(com.uidini.oxidian.companion.widgets.WidgetSettings.read(activity, widgetIdOf(invoke)))
    }

    /** @description Changes a placed widget's opacity (percent), days ahead and/or deadline options; redraws it. */
    @Command
    fun setWidgetOptions(invoke: Invoke) = run(invoke) {
        val args = invoke.getArgs()
        invoke.ok(
            com.uidini.oxidian.companion.widgets.WidgetSettings.write(
                activity,
                widgetIdOf(invoke),
                args.long("opacity")?.toInt(),
                args.long("days")?.toInt(),
                args.optJSONObject("deadlines"),
            )
        )
    }

    /** @description This app's widgets on the home screen: `{widgets: [{widgetId, kind}]}`. */
    @Command
    fun placedWidgets(invoke: Invoke) = run(invoke) {
        invoke.ok(org.json.JSONObject().put("widgets", com.uidini.oxidian.companion.widgets.WidgetSettings.placed(activity)))
    }

    /** @description A command's `widgetId`, or a bad-request failure naming what's missing. */
    private fun widgetIdOf(invoke: Invoke): Int =
        invoke.getArgs().long("widgetId")?.toInt()?.takeIf { it > 0 } ?: throw CompanionException("bad-request", "A widget command needs `widgetId`.")

    /**
     * @description A Note widget shows today's daily note (`folder`, `format`), or nothing (`format` null). `format`
     * must be given, null included, so a call that forgot it can't clear a widget.
     */
    @Command
    fun setNoteWidgetSource(invoke: Invoke) = run(invoke) {
        val args = invoke.getArgs()
        val widgetId = widgetIdOf(invoke)
        if (!args.has("format")) throw CompanionException("bad-request", "`setNoteWidgetSource` needs `format` (null to clear).")
        if (com.uidini.oxidian.companion.widgets.WidgetSettings.kindOf(activity, widgetId) != "note") throw CompanionException("no-widget", "That isn’t a Note widget on the home screen.")
        val format = if (args.isNull("format")) null else args.str("format")
        invoke.ok(Core.setNoteWidgetSource(widgetId, args.str("folder").orEmpty(), format))
    }

    /** @description The per-phone preferences. */
    @Command
    fun getPrefs(invoke: Invoke) = run(invoke) { invoke.ok(Core.prefs().toJson()) }

    /** @description The mobile-data limits and the network now (contract `MobileDataView`), merged with the vault folders' copies. */
    @Command
    fun mobileData(invoke: Invoke) = run(invoke) { invoke.ok(MobileData.json(activity)) }

    /**
     * @description Saves the mobile-data limits (`home` and `roaming`, each whole) into the Store and every vault folder
     * the app can write; a field that isn't valid keeps its current value. Resolves with the view as `mobileData`.
     */
    @Command
    fun setMobileData(invoke: Invoke) = run(invoke) {
        val args = invoke.getArgs()
        val current = MobileData.current(activity)
        MobileData.set(activity, Limits.parse(args.optJSONObject("home"), current.home), Limits.parse(args.optJSONObject("roaming"), current.roaming))
        invoke.ok(MobileData.json(activity))
    }

    /** @description Changes some preferences; resolves with all of them. */
    @Command
    fun setPrefs(invoke: Invoke) = run(invoke) {
        val patch = invoke.getArgs().optJSONObject("prefs") ?: JSONObject()
        invoke.ok(Core.setPrefs(patch).toJson())
    }

    /** @description Shows another calendar (`Prefs.calendar`) and fetches it; resolves with the snapshot. */
    @Command
    fun setCalendarView(invoke: Invoke) = run(invoke) {
        val pref = com.uidini.oxidian.companion.core.CalendarPref.of(invoke.getArgs().opt("calendar"))
            ?: throw CompanionException("bad-request", "`setCalendarView` needs `calendar`: \"auto\", \"folders\" or {base, view}.")
        invoke.ok(Core.setCalendarView(pref))
    }

    /** @description Where the app was opened from, once. */
    @Command
    fun takeLaunch(invoke: Invoke) {
        val launch = LaunchInbox.take()
        if (launch == null) invoke.resolve() else invoke.ok(launch)
    }

    /** @description Opens a note in Obsidian (`obsidian://open`). */
    @Command
    fun openInObsidian(invoke: Invoke) = run(invoke) {
        val path = invoke.text("path")
        KnownVault.requireHere(activity)
        open(Obsidian.open(KnownVault.nameInObsidian(activity), path), "Obsidian isn’t installed on this phone.")
        invoke.resolve()
    }

    /** @description Opens a map app at the coordinates, or searching the address. */
    @Command
    fun openMaps(invoke: Invoke) = run(invoke) {
        val args = invoke.getArgs()
        val address = args.str("address").orEmpty()
        val coordinates = args.str("coordinates")?.let { COORDINATES.find(it) }
        val uri = if (coordinates != null) {
            val (lat, lng) = coordinates.destructured
            val label = if (address.isNotBlank()) "(${Uri.encode(address)})" else ""
            Uri.parse("geo:$lat,$lng?q=$lat,$lng$label")
        } else {
            Uri.parse("geo:0,0?q=${Uri.encode(address)}")
        }
        try {
            open(uri, "")
        } catch (e: CompanionException) {
            // RECOVER: no map app answers geo: links; the browser's Google Maps does the same job.
            val query = if (coordinates != null) "${coordinates.groupValues[1]},${coordinates.groupValues[2]}" else address
            open(Uri.parse("https://www.google.com/maps/search/?api=1&query=${Uri.encode(query)}"), "No app can show a map.")
        }
        invoke.resolve()
    }

    /** @description Opens a web page in the browser (http and https only). */
    @Command
    fun openUrl(invoke: Invoke) = run(invoke) {
        val uri = Uri.parse(invoke.text("url"))
        if (uri.scheme != "https" && uri.scheme != "http") throw CompanionException("bad-request", "Only web pages can be opened.")
        open(uri, "No browser is installed.")
        invoke.resolve()
    }

    /**
     * @description Asks the home screen to place one of the app's widgets (`month`, `day`, `list`, `note`
     * or `strip`). The launcher shows its own "Add to home screen" prompt and finds room itself.
     * Resolves `{ asked }`: false when this launcher can't place widgets for apps.
     */
    @Command
    fun addWidget(invoke: Invoke) = run(invoke) {
        val receiver = invoke.text("kind")?.let(com.uidini.oxidian.companion.widgets.WidgetKinds::named)?.receiver
            ?: throw CompanionException("bad-request", "`addWidget` needs a kind: month, day, list, note or strip.")
        val manager = android.appwidget.AppWidgetManager.getInstance(activity)
        val asked = manager.isRequestPinAppWidgetSupported &&
            manager.requestPinAppWidget(android.content.ComponentName(activity, receiver), null, null)
        invoke.ok(org.json.JSONObject().put("asked", asked))
    }

    /** @description Starts an app for a link; `missing` is the message when none can. */
    private fun open(uri: Uri, missing: String) {
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: ActivityNotFoundException) {
            throw CompanionException("no-app", missing, e)
        }
    }

    // ── Updates (this build's updater: update/StoreUpdates.kt) ──

    /**
     * @description What the updater knows (contract `UpdateInfo`); asks its source (GitHub, or Google Play) first
     * when `force`.
     */
    @Command
    fun checkUpdate(invoke: Invoke) = run(invoke) {
        invoke.ok(FlavorUpdates.check(activity, invoke.getArgs().optBoolean("force")))
    }

    /**
     * @description Installs the newer version with this build's updater (update/StoreUpdates.kt): the free APK
     * downloads and checks the release, then opens Android's installer (`installing`), or first Android's "Install
     * unknown apps" page (`permission`); the Play build starts Play's background download (`downloading`, or
     * `cancelled`) and, once it is ready, installs it and restarts the app (`restarting`).
     */
    @Command
    fun installUpdate(invoke: Invoke) = run(invoke) {
        invoke.ok(JSONObject().put("state", FlavorUpdates.install(activity)))
    }

    /** @description Starts one of Android's screens (installer, settings), as `open` does for a web page. */
    private fun start(intent: Intent, missing: String) {
        try {
            activity.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: ActivityNotFoundException) {
            throw CompanionException("no-app", missing, e)
        }
    }

    // ── Permissions ──

    /**
     * @description Opens Android's screen (or prompt) for one permission; resolves with the status once the
     * person comes back.
     */
    @Command
    fun requestPermission(invoke: Invoke) {
        val kind = invoke.getArgs().str("kind")
        val pkg = Uri.parse("package:${activity.packageName}")
        activity.runOnUiThread {
            try {
                when (kind) {
                    "notifications" -> requestNotifications(invoke, invoke.getArgs().optBoolean("promptOnly"))
                    "exactAlarm" ->
                        if (Build.VERSION.SDK_INT >= 31 && !DeviceState.exactAlarms(activity)) settings(invoke, Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, pkg))
                        else answered(invoke)
                    "fullScreen" ->
                        if (Build.VERSION.SDK_INT >= 34 && !DeviceState.fullScreen(activity)) settings(invoke, Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, pkg))
                        else answered(invoke)
                    // The app's own page: Battery → Unrestricted is one tap away (on One UI too).
                    "unrestricted" -> settings(invoke, Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg))
                    else -> invoke.reject("Unknown permission `$kind`.", "bad-request")
                }
            } catch (e: ActivityNotFoundException) {
                invoke.reject("This phone has no settings screen for that.", "no-app")
            }
        }
    }

    /**
     * @description The notification permission: the prompt when Android still offers it, else the app's
     * notification settings.
     * @param promptOnly - the app asking by itself: show the prompt or nothing, never a settings screen the
     *   person didn't ask for (below 13, or notifications turned off by hand, they chose "off")
     */
    private fun requestNotifications(invoke: Invoke, promptOnly: Boolean) {
        if (DeviceState.notifications(activity)) return answered(invoke)
        val needsPrompt = Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED
        val askedBefore = Core.store.readJson(Store.STATE)?.optBoolean("askedNotifications") == true
        // Recorded on either path: the app's one ask by itself (the layout) reads it, and must not repeat.
        Core.store.update(Store.STATE) { it.put("askedNotifications", true) }
        if (needsPrompt && !(askedBefore && getPermissionState("notifications") == PermissionState.DENIED)) {
            requestPermissionForAlias("notifications", invoke, "notificationsAnswered")
        } else if (promptOnly) {
            answered(invoke)
        } else {
            settings(invoke, Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName))
        }
    }

    /** @description Opens a settings screen and waits for the person to come back. */
    private fun settings(invoke: Invoke, intent: Intent) = startActivityForResult(invoke, intent, "settingsClosed")

    /** @description The notification prompt was answered. */
    @PermissionCallback
    private fun notificationsAnswered(invoke: Invoke) = answered(invoke)

    /** @description A settings screen was closed. */
    @ActivityCallback
    private fun settingsClosed(invoke: Invoke, @Suppress("UNUSED_PARAMETER") result: ActivityResult) = answered(invoke)

    /** @description After any permission change: plan reminders again (exact or not, which channel) and resolve with the status. */
    private fun answered(invoke: Invoke) = run(invoke) {
        ReminderPlanner.replan(activity)
        Push.register(activity)
        Core.statusChanged()
        invoke.ok(Core.status())
    }

    private companion object {
        const val TAG = "OxidianCompanion"
        /** `Location Coordinates`: `lat, lng`, optionally followed by `#fingerprint`. */
        val COORDINATES = Regex("^\\s*(-?\\d{1,2}(?:\\.\\d+)?)\\s*,\\s*(-?\\d{1,3}(?:\\.\\d+)?)")
    }
}
