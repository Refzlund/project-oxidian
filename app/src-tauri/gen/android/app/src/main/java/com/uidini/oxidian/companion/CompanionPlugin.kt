package com.uidini.oxidian.companion

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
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
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.DeviceState
import com.uidini.oxidian.companion.core.LAUNCH_EXTRA
import com.uidini.oxidian.companion.core.LaunchInbox
import com.uidini.oxidian.companion.core.Store
import com.uidini.oxidian.companion.core.long
import com.uidini.oxidian.companion.core.parseLaunch
import com.uidini.oxidian.companion.core.str
import com.uidini.oxidian.companion.push.Push
import com.uidini.oxidian.companion.reminders.ReminderPlanner
import com.uidini.oxidian.companion.update.Updater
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
     * @description A widget or notification tap while the app is open: sent as a `launch` event when the
     * webview listens, else kept for `takeLaunch`.
     */
    override fun onNewIntent(intent: Intent) {
        val launch = parseLaunch(intent.getStringExtra(LAUNCH_EXTRA)) ?: return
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

    /** @description Notes within the app's folders whose path contains `q`. */
    @Command
    fun findNotes(invoke: Invoke) = run(invoke) {
        invoke.resolveObject(Core.findNotes(invoke.getArgs().str("q").orEmpty()))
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

    /** @description Changes a placed widget's opacity (percent) and/or days ahead; redraws it. */
    @Command
    fun setWidgetOptions(invoke: Invoke) = run(invoke) {
        val args = invoke.getArgs()
        invoke.ok(com.uidini.oxidian.companion.widgets.WidgetSettings.write(activity, widgetIdOf(invoke), args.long("opacity")?.toInt(), args.long("days")?.toInt()))
    }

    /** @description This app's widgets on the home screen: `{widgets: [{widgetId, kind}]}`. */
    @Command
    fun placedWidgets(invoke: Invoke) = run(invoke) {
        invoke.ok(org.json.JSONObject().put("widgets", com.uidini.oxidian.companion.widgets.WidgetSettings.placed(activity)))
    }

    /** @description Draws a placed widget again as it is now (its settings screen closing). */
    @Command
    fun refreshWidget(invoke: Invoke) = run(invoke) {
        com.uidini.oxidian.companion.widgets.WidgetSettings.refresh(activity, widgetIdOf(invoke))
        invoke.ok(org.json.JSONObject())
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

    /** @description Changes some preferences; resolves with all of them. */
    @Command
    fun setPrefs(invoke: Invoke) = run(invoke) {
        val patch = invoke.getArgs().optJSONObject("prefs") ?: JSONObject()
        invoke.ok(Core.setPrefs(patch).toJson())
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
        val vault = Core.pairing()?.vaultName
        val url = StringBuilder("obsidian://open?")
        if (vault != null) url.append("vault=").append(Uri.encode(vault)).append('&')
        url.append("file=").append(Uri.encode(path))
        open(Uri.parse(url.toString()), "Obsidian isn’t installed on this phone.")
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
     * @description Asks the home screen to place one of the app's widgets (`month`, `day`, `list` or
     * `note`). The launcher shows its own "Add to home screen" prompt and finds room itself.
     * Resolves `{ asked }`: false when this launcher can't place widgets for apps.
     */
    @Command
    fun addWidget(invoke: Invoke) = run(invoke) {
        val receiver = invoke.text("kind")?.let(com.uidini.oxidian.companion.widgets.WidgetKinds::named)?.receiver
            ?: throw CompanionException("bad-request", "`addWidget` needs a kind: month, day, list or note.")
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

    // ── Updates (the free APK) ──

    /**
     * @description What the updater knows (contract `UpdateInfo`); asks GitHub first when `force`, or when
     * the last check is a day old.
     */
    @Command
    fun checkUpdate(invoke: Invoke) = run(invoke) {
        invoke.ok(Updater.check(activity, invoke.getArgs().optBoolean("force")))
    }

    /**
     * @description Downloads and checks the newer release, then opens Android's installer on it (`installing`).
     * When Android doesn't yet allow this app to install, opens that settings page instead (`permission`): the
     * person allows it there and taps Install again.
     */
    @Command
    fun installUpdate(invoke: Invoke) = run(invoke) {
        if (!Updater.enabled) throw CompanionException("no-update", "This version is updated by Google Play.")
        if (!Updater.canInstall(activity)) {
            start(Updater.allowInstallsIntent(activity), "This phone has no setting for installing apps.")
            invoke.ok(JSONObject().put("state", "permission"))
            return@run
        }
        val apk = Updater.download(activity) { received, total -> Core.updateProgress(received, total) }
        start(Updater.installIntent(activity, apk), "This phone has no app installer.")
        invoke.ok(JSONObject().put("state", "installing"))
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
                    "notifications" -> requestNotifications(invoke)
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

    /** @description The notification permission: the prompt when Android still offers it, else the app's notification settings. */
    private fun requestNotifications(invoke: Invoke) {
        if (DeviceState.notifications(activity)) return answered(invoke)
        val needsPrompt = Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED
        val askedBefore = Core.store.readJson(Store.STATE)?.optBoolean("askedNotifications") == true
        if (needsPrompt && !(askedBefore && getPermissionState("notifications") == PermissionState.DENIED)) {
            Core.store.update(Store.STATE) { it.put("askedNotifications", true) }
            requestPermissionForAlias("notifications", invoke, "notificationsAnswered")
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
