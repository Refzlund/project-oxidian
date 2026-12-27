package com.uidini.oxidian.companion.core

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.DocumentsContract
import android.util.Log
import com.uidini.oxidian.calendar.CalendarSettings
import com.uidini.oxidian.calendar.propertyNames
import com.uidini.oxidian.calendar.propsFromJsonObject
import com.uidini.oxidian.calendar.readCalendarSettings
import com.uidini.oxidian.companion.BuildConfig
import com.uidini.oxidian.companion.push.Push
import com.uidini.oxidian.companion.reminders.ReminderPlanner
import com.uidini.oxidian.companion.vault.KnownVault
import com.uidini.oxidian.companion.vault.Obsidian
import com.uidini.oxidian.companion.vault.PhoneVault
import com.uidini.oxidian.companion.vault.guard.OxidianGuard
import com.uidini.oxidian.companion.vault.VaultInstaller
import com.uidini.oxidian.companion.vault.VaultReader
import com.uidini.oxidian.companion.vault.VaultUnreadable
import com.uidini.oxidian.companion.vault.folderLocation
import com.uidini.oxidian.companion.vault.install.InstallFlow
import com.uidini.oxidian.companion.vault.primaryStoragePath
import com.uidini.oxidian.companion.widgets.DailyNote
import com.uidini.oxidian.companion.widgets.Widgets
import com.uidini.oxidian.companion.work.Background
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.security.GeneralSecurityException
import java.security.SecureRandom
import java.time.ZoneId
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean

/**
 * A failure the screens show as it is: `code` is a short machine word (`offline`, `invite-used`, …) and
 * the message a sentence for a person.
 */
class CompanionException(val code: String, message: String, cause: Throwable? = null) : Exception(message, cause)

/*
	──────────────────────────────
	        The app's core
	──────────────────────────────
	Pairing (with a pairing code, or a join link that also brings a code for the phone's own vault), signing
	in, fetching the subscriptions into the local copy, sending edits, and telling the reminders, the widgets
	and the webview after every change. The plugin, the refresh worker, the
	push service and the widgets all go through here, so they always agree.

	→ KEY: every network call runs on Dispatchers.IO, inside `sync` (one refresh or edit at a time): an
	  edit never races a fetch. Inside one refresh, `fetchAll` asks for its subscriptions side by side,
	  one request per subscription, so no two requests write the same stored file.
	→ KEY: after every change to the local copy, `afterChange` tells the webview, then plans reminders
	  again and reports them to the server (in that order, so the report describes the plan just made),
	  then redraws the widgets.
	→ KEY: with the vault on this phone linked (VaultLink.kt, PhoneVault), note texts are read from its folder:
	  `fetchAll` asks the calendar without them, and stores Ink and Note widget texts only where the vault's
	  copy differs.
	→ GOTCHA: the session token lives in memory only; a new process signs in again (one request).
*/
object Core {
    private const val TAG = "OxidianCompanion"

    private lateinit var appContext: Context

    /** The local copy; usable once `init` ran (the Application does it first thing). */
    lateinit var store: Store
        private set

    private lateinit var keys: KeyVault

    private val sync = Mutex()

    @Volatile
    private var syncing = false

    /** The open session: its bearer token and when it expires (ms). */
    private data class Session(val token: String, val expires: Long, val deviceId: String)

    @Volatile
    private var session: Session? = null

    /** Paths seen in `findNotes` answers, by file id, so `setNoteWidget` knows where a picked note is. */
    private val knownPaths = HashMap<String, String>()

    /** Listeners for the webview's events (`changed`, `status`); the plugin is the only one. */
    private val listeners = CopyOnWriteArrayList<(String, JSONObject) -> Unit>()

    private val main = Handler(Looper.getMainLooper())

    /**
     * @description Sets up the core; safe to call more than once.
     * @param context - any context (the application context is kept)
     */
    fun init(context: Context) {
        if (::appContext.isInitialized) return
        appContext = context.applicationContext
        store = Store(appContext.filesDir)
        keys = KeyVault(store)
    }

    /** @description Adds a listener for native events; the plugin calls it once it's loaded. */
    fun listen(listener: (String, JSONObject) -> Unit) {
        listeners.add(listener)
    }

    /** @description Removes a listener added with `listen`. */
    fun unlisten(listener: (String, JSONObject) -> Unit) {
        listeners.remove(listener)
    }

    /** @description Tells the webview where "Install your vault" is (contract event `install`, vault/install/InstallFlow.kt). */
    fun installChanged(state: JSONObject) = emit("install", state)

    /** @description Seals a small secret with the Keystore key (`KeyVault.seal`): the install keeps its join code so. */
    fun seal(secret: ByteArray): JSONObject = keys.seal(secret)

    /**
     * @description Opens what `seal` made.
     * @throws GeneralSecurityException when it can't be decrypted (a restored backup on another phone)
     */
    fun unseal(sealed: JSONObject): ByteArray = keys.open(sealed)

    /** @description Tells the webview how far the update's download has got (contract event `updateProgress`). */
    fun updateProgress(received: Long, total: Long) = emit("updateProgress", JSONObject().put("received", received).put("total", total))

    /** @description Sends one event to the webview's listeners, on the main thread. */
    private fun emit(event: String, payload: JSONObject) {
        if (listeners.isEmpty()) return
        main.post { listeners.forEach { it(event, payload) } }
    }

    // ── Reading the local copy ──

    /** @description The pairing, or null when the phone isn't paired. */
    fun pairing(): Pairing? = Pairing.fromStored(store.readJson(Store.PAIRING))

    /** @description The per-phone preferences. */
    fun prefs(): Prefs = Prefs.fromStored(store.readJson(Store.PREFS))

    /**
     * @description Changes some preferences, then plans reminders again (alarm-style reminders change
     * which channel a reminder uses) and redraws the widgets (the clock, the week).
     * @param patch - a `Partial<Prefs>`
     * @returns the preferences as now stored
     */
    suspend fun setPrefs(patch: JSONObject): Prefs = withContext(Dispatchers.IO) {
        val next = prefs().merged(patch)
        store.writeJson(Store.PREFS, next.toJson())
        ReminderPlanner.replan(appContext)
        Widgets.updateAll(appContext)
        next
    }

    /**
     * @description Shows another calendar (Prefs.calendar): saves the choice, then fetches (which subscribes to the
     * chosen view and drops the old one), plans reminders and redraws the widgets. Offline, the fetch fails quietly
     * (its error is the status's) and the snapshot says what the stored copy can show.
     * @returns the snapshot afterwards
     */
    suspend fun setCalendarView(pref: CalendarPref): JSONObject {
        withContext(Dispatchers.IO) { store.update(Store.PREFS) { it.put("calendar", pref.toJson()) } }
        refreshNow()
        return snapshot()
    }

    /** @description A subscription's stored record (`spec`, `version`, `items`), or null before its first answer. */
    fun subscription(id: String): JSONObject? = store.readJson(Store.SUB_PREFIX + id)

    /** @description A subscription's stored items. */
    fun items(id: String): List<JSONObject> {
        val arr = subscription(id)?.optJSONArray("items") ?: return emptyList()
        return (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
    }

    /** @description The Calendars note as stored, or null when the vault has none (yet). */
    fun calendarsItem(): JSONObject? = items(CALENDARS_SUB).firstOrNull()

    /** @description The Note widgets' notes: widget id → the note's file id. */
    fun noteWidgets(): Map<Int, String> {
        val notes = store.readJson(Store.WIDGETS)?.optJSONObject("notes") ?: return emptyMap()
        return notes.keys().asSequence().mapNotNull { key ->
            val id = key.toIntOrNull() ?: return@mapNotNull null
            val fileId = notes.optJSONObject(key)?.str("fileId") ?: return@mapNotNull null
            id to fileId
        }.toMap()
    }

    /** @description The Note widgets showing today's daily note: widget id → (folder, date format) (`DailyNote`). */
    fun dailyNoteWidgets(): Map<Int, Pair<String, String>> {
        val notes = store.readJson(Store.WIDGETS)?.optJSONObject("notes") ?: return emptyMap()
        return notes.keys().asSequence().mapNotNull { key ->
            val id = key.toIntOrNull() ?: return@mapNotNull null
            val o = notes.optJSONObject(key) ?: return@mapNotNull null
            val format = o.str("dailyFormat") ?: return@mapNotNull null
            id to (o.optString("dailyFolder") to format)
        }.toMap()
    }

    /**
     * @description Today's daily note: its path, and its stored item (null when there's no such note yet, or
     * it hasn't been fetched).
     */
    fun dailyNote(folder: String, format: String): Pair<String, JSONObject?> {
        val path = DailyNote.pathFor(folder, format, java.time.LocalDate.now())
        val subId = noteSubId(dailyKey(path))
        return path to items(subId).firstOrNull()?.let { PhoneVault.withText(appContext, subId, it) }
    }

    /**
     * @description What a Note widget shows, for its settings screen: `{kind: 'note', fileId, path}`, `{kind:
     * 'daily', folder, format, path}` (today's path), or null when nothing is picked.
     */
    fun noteWidgetChoice(widgetId: Int): JSONObject? {
        val o = store.readJson(Store.WIDGETS)?.optJSONObject("notes")?.optJSONObject(widgetId.toString()) ?: return null
        o.str("dailyFormat")?.let { format ->
            val folder = o.optString("dailyFolder")
            return JSONObject().put("kind", "daily").put("folder", folder).put("format", format)
                .put("path", DailyNote.pathFor(folder, format, java.time.LocalDate.now()))
        }
        val fileId = o.str("fileId") ?: return null
        return JSONObject().put("kind", "note").put("fileId", fileId).put("path", o.optString("path"))
    }

    /** @description The key a daily note's subscription is named by (its path: the note may not exist yet). */
    private fun dailyKey(path: String): String = "daily:$path"

    /**
     * @description The stored item of a Note widget's note, or null when it isn't (or is no longer) available. Its
     * text is the vault's when it's kept there (VaultLink.kt).
     */
    fun noteItem(fileId: String): JSONObject? = items(noteSubId(fileId)).firstOrNull { it.str("fileId") == fileId }?.let { PhoneVault.withText(appContext, noteSubId(fileId), it) }

    /**
     * @description The Ink notes' texts by file id while the vault on this phone is linked (their own subscription's,
     * stored or the vault's copy); empty otherwise, when the calendar's items carry them.
     */
    fun inkTexts(): Map<String, String> = PhoneVault.inkTexts(appContext)

    /**
     * @description A subscription item as the contract's `NoteItem`: `props` becomes `properties`.
     * @param inks - Ink notes' texts by file id (`inkTexts`), for an item that came without its text
     */
    fun noteItemJson(item: JSONObject, inks: Map<String, String> = emptyMap()): JSONObject {
        val out = JSONObject()
            .put("fileId", item.str("fileId"))
            .put("path", item.str("path"))
            .put("properties", item.optJSONObject("props") ?: JSONObject())
        (item.str("text") ?: item.str("fileId")?.let(inks::get))?.let { out.put("text", it) }
        // Passed on as the server sent it: `{address, coordinates: {lat, lng} | null}`.
        if (item.has("linkedLocation")) out.put("linkedLocation", item.opt("linkedLocation"))
        return out
    }

    /**
     * @description The Bases calendar view the phone shows (Prefs.calendar), from the local copy: the plan from the
     * stored bases and Calendars note, with the stored answers of its view subscriptions (CalendarViews.kt).
     */
    fun calendarView(): ResolvedView =
        CalendarViews.resolve(CalendarViews.plan(prefs().calendar, items(BASES_SUB), storedCalendarSettings()), ::subscription)

    /** @description The contract's `Snapshot`, from the local copy. */
    fun snapshot(): JSONObject {
        val inks = inkTexts()
        val asItem = { item: JSONObject -> noteItemJson(item, inks) }
        val events = JSONArray()
        items(CALENDAR_SUB).filter { it.str("path") != CALENDARS_PATH }.forEach { events.put(asItem(it)) }
        val calendars = calendarsItem()
        val notes = JSONObject()
        for (fileId in noteWidgets().values.toSet()) noteItem(fileId)?.let { notes.put(fileId, noteItemJson(it)) }
        val updated = store.readJson(Store.STATE)?.long("lastSync")
        return JSONObject()
            .put("events", events)
            .put("calendar", CalendarViews.toJson(calendarView(), asItem))
            .put("calendars", calendars?.optJSONObject("props") ?: JSONObject.NULL)
            .put("calendarsFileId", calendars?.str("fileId") ?: JSONObject.NULL)
            .put("notes", notes)
            .put("updated", updated ?: JSONObject.NULL)
    }

    /** @description The contract's `Status`, read fresh (permissions can change at any time). */
    fun status(): JSONObject {
        val state = store.readJson(Store.STATE) ?: JSONObject()
        val plan = ReminderPlanner.summary(appContext)
        val reminders = JSONObject()
            .put("notifications", DeviceState.notifications(appContext))
            .put("exactAlarms", DeviceState.exactAlarms(appContext))
            .put("fullScreen", DeviceState.fullScreen(appContext))
            .put("askedNotifications", state.optBoolean("askedNotifications"))
            .put("plannedUntil", plan.plannedUntil ?: JSONObject.NULL)
            .put("scheduled", plan.scheduled)
        val push = JSONObject()
            .put("available", Push.available(appContext))
            .put("registered", state.optBoolean("pushRegistered"))
            .put("delayed", Push.delayed(state))
            .put("lastWake", com.uidini.oxidian.companion.push.WakeTiming.status(state.optJSONObject("lastWake")) ?: JSONObject.NULL)
        return JSONObject()
            .put("pairing", pairing()?.toJson() ?: JSONObject.NULL)
            .put("lastSync", state.long("lastSync") ?: JSONObject.NULL)
            .put("syncing", syncing)
            .put("syncError", state.str("syncError") ?: JSONObject.NULL)
            .put("push", push)
            .put("reminders", reminders)
            .put("sleeping", DeviceState.sleeping(appContext))
            // Beyond the contract: battery optimisation alone isn't "asleep", but settings may want to say it.
            .put("batteryOptimized", DeviceState.batteryOptimized(appContext))
            .put("queued", CommandQueue.fromJson(store.readJson(Store.QUEUE)).items.size)
            .put("vault", vaultJson())
            .put("oxidian", OxidianGuard.json(appContext))
            .put("flavor", BuildConfig.FLAVOR_NAME)
            .put("version", BuildConfig.VERSION_NAME)
    }

    /** @description Tells the webview the status changed (permissions, pushes, a sync starting or ending). */
    fun statusChanged() = emit("status", status())

    // ── Pairing ──

    /**
     * @description Pairs with a vault from a QR payload, replacing any earlier pairing, then fetches.
     * @param payload - the QR code's text (`oxidian://pair?…`, or the same as an https link)
     * @param deviceName - this phone's name, as Obsidian will list it
     * @returns the new status
     * @throws CompanionException with a sentence for the pairing screen when the payload is wrong or the
     *   server refuses (`invite-used`: the code was used or expired)
     */
    suspend fun pair(payload: String, deviceName: String): JSONObject = withContext(Dispatchers.IO) {
        val parsed = try {
            parsePairPayload(payload)
        } catch (e: PairPayloadException) {
            throw CompanionException("bad-payload", e.message ?: "That isn’t a pairing link.", e)
        }
        val name = deviceName.trim().take(80).ifEmpty { "Phone" }
        claimAndPair(parsed.server, parsed.vaultId, parsed.vaultName, JSONObject().put("code", parsed.code).put("deviceName", name), ::pairingMessage)
        afterPairing()
    }

    /**
     * @description Claims a code with a new device key and stores the pairing, replacing any earlier one. Runs
     * under `sync`.
     * @param claim - the claim's body (`code`, `deviceName`, …) without the key, which is added here
     * @param refusal - words for the screen when the server refuses
     * @returns the server's answer (`personId`, `deviceId`, `personName`, and `vaultCode` for a join link)
     * @throws CompanionException when the server refuses or can't be reached; the old pairing is then untouched
     */
    private suspend fun claimAndPair(server: String, vaultId: String, vaultName: String?, claim: JSONObject, refusal: (ApiError) -> String): JSONObject = sync.withLock {
        // The new claim goes first: an expired code or no connection must leave the old pairing intact.
        val key = DeviceKey.generate()
        val joined = try {
            Api(server, vaultId).call("POST", "claim", claim.put("publicKey", key.publicKeyBase64))
        } catch (e: ApiError) {
            throw CompanionException(e.code, refusal(e), e)
        }
        val pairing = Pairing(
            server = server,
            vaultId = vaultId,
            vaultName = vaultName,
            deviceId = joined.str("deviceId") ?: throw CompanionException("server-error", "The server’s answer was incomplete. Try again."),
            personId = joined.str("personId").orEmpty(),
            personName = joined.str("personName").orEmpty(),
            deviceName = claim.str("deviceName").orEmpty(),
        )
        if (pairing() != null) forget(revoke = true)
        keys.save(key)
        store.writeJson(Store.PAIRING, pairing.toStored())
        store.writeJson(Store.STATE, JSONObject())
        session = null
        joined
    }

    /** @description After a new pairing: tells the webview, fetches, and registers for pushes. @returns the new status */
    private suspend fun afterPairing(): JSONObject {
        statusChanged()
        // The pairing stands even if this first fetch fails; the status says why, and the next refresh retries.
        refreshNow()
        Push.register(appContext)
        // The step-up key, before anything could register another for this device (StepUpKey.kt).
        StepUpKey.registerQuietly()
        return status()
    }

    /** @description A pairing refusal in words for the pairing screen. */
    private fun pairingMessage(e: ApiError): String = when (e.code) {
        "invite-used" -> "That pairing code was already used or has expired. Show a new QR code in Obsidian."
        "not-found" -> "The server doesn’t know that vault. Check the server address."
        "offline" -> "Couldn’t reach the server. Check the connection and try again."
        "outdated-client" -> "The server needs a newer version of this app."
        "forbidden" -> "The server refused this pairing."
        else -> "Pairing failed (${e.code}). Try again."
    }

    /**
     * @description Forgets the pairing and every local note: asks the server to remove this phone first
     * when it can (a failure there doesn't stop the forgetting), cancels every reminder, blanks the widgets.
     * @returns the new status
     */
    suspend fun unpair(): JSONObject = withContext(Dispatchers.IO) {
        sync.withLock { forget(revoke = true) }
        Widgets.updateAll(appContext)
        statusChanged()
        emit("changed", JSONObject().put("updated", System.currentTimeMillis()))
        status()
    }

    /** @description Unpairs locally; with `revoke`, first asks the server to revoke this device. Runs inside `sync`. */
    private fun forget(revoke: Boolean) {
        if (revoke) {
            try {
                authed { api, token -> api.call("POST", "device/unpair", JSONObject(), token) }
            } catch (e: Exception) {
                // RECOVER: an offline or already-removed phone is forgotten anyway; the device stays listed in
                // Obsidian until someone removes it there, which settings tells the person.
                Log.w(TAG, "[oxidian-companion] couldn't revoke this device on the server; forgetting it locally", e)
            }
        }
        session = null
        // The step-up key was this pairing's: a new pairing registers a fresh one (and a dead one must go).
        StepUpKey.forget()
        // An install going on was for this pairing: its job stops (InstallFlow.kt).
        InstallFlow.forget(appContext)
        ReminderPlanner.cancelAll(appContext)
        // The linked vault folder was trusted for this pairing: its permission goes back (`afterForget` drops it).
        // So does an install's, finished or not.
        val trees = setOfNotNull(vaultSetup().linked?.tree, InstallFlow.load().tree)
        PhoneVault.forget()
        // Everything goes but the phone's own preferences (alarm-style calendars, snooze, clock) and where the
        // phone's own vault is (a kept vault code goes: it is a secret of the pairing being forgotten).
        val prefs = store.readJson(Store.PREFS)
        val vault = vaultSetup().afterForget()
        store.clear()
        prefs?.let { store.writeJson(Store.PREFS, it) }
        if (vault != VaultSetup()) store.writeJson(Store.VAULT, vault.toStored())
        // After the install's state went: an unfinished install would keep its folder (`release`).
        for (tree in trees) PhoneVault.release(appContext, tree)
    }

    // ── Joining with a join link, and the phone's own vault ──

    /** How long a vault code lasts when its own info can't be read (`LIMITS.inviteMs`). */
    private const val VAULT_CODE_MS = 24 * 60 * 60 * 1000L

    /** One vault install at a time: a second tap must not write a second vault. */
    private val installing = AtomicBoolean(false)

    /** @description A join link, or a refusal in words for the join screen. */
    private fun joinLinkOf(link: String): JoinLink = parseJoinLink(link)
        ?: throw CompanionException("bad-payload", "That isn’t a join link. It starts with oxidian://join, or is an address with /join/ in it.")

    /** @description What the server says a join code is for. Asking never uses the code up. */
    private fun fetchJoinInfo(link: JoinLink): JoinInfo {
        val answer = try {
            Api.request("GET", "${link.server}/join/${link.vault}/${link.code}/info")
        } catch (e: ApiError) {
            throw CompanionException(e.code, joinMessage(e), e)
        }
        return JoinInfo.fromJson(answer) ?: throw CompanionException("server-error", "The server’s answer about this link was incomplete. Try again.")
    }

    /** @description A join refusal in words for the join screen. */
    private fun joinMessage(e: ApiError): String = when (e.code) {
        "invite-used" -> "This link no longer works: it has been used, it has expired, or it was cancelled. Ask for a new one."
        // The join routes answer 409 for anything unusable, so a 404 is a server from before join links.
        "not-found" -> "This server doesn’t take join links yet. Ask whoever runs it to update it."
        "offline" -> "Couldn’t reach the server. Check the connection and try again."
        "outdated-client" -> "The server needs a newer version of this app."
        "rate-limited" -> "The server is busy. Try again in a minute."
        "bad-request" -> "The server refused this link for the app. Ask for a new join link."
        else -> "Joining failed (${e.code}). Try again."
    }

    /**
     * @description The join screen's look at a link before anything is used: where it goes, what the code is for,
     * and what joining does to the pairing (contract `JoinPreview`).
     * @param link - `oxidian://join?…` or `https://<server>/join/<vault>/<code>`
     * @throws CompanionException `bad-payload` for a link that isn't one, or the server's refusal
     */
    suspend fun joinInfo(link: String): JSONObject = withContext(Dispatchers.IO) {
        val target = joinLinkOf(link)
        val info = fetchJoinInfo(target)
        JSONObject()
            .put("server", target.server)
            .put("vault", target.vault)
            .put("info", info.toJson())
            .put("plan", joinPlan(pairing(), target, info).word)
    }

    /**
     * @description Redeems a join link (`joinPlan`): pairs (or, when allowed, replaces the pairing) as a phone app
     * with a limited key, and keeps the answer's vault code for the phone's own vault; or, already paired as the
     * link's person in its vault, keeps the pairing and keeps the link's own code for the vault.
     * @param link - the join link
     * @param deviceName - this phone's name, as Obsidian will list it
     * @param personName - the person's name, for a link that invites someone new
     * @param replace - the person agreed that joining replaces the current pairing
     * @returns the new status
     * @throws CompanionException `needs-confirmation` when it would replace the pairing without `replace`,
     *   `bad-request` without a name for a new person, or the server's refusal
     */
    suspend fun join(link: String, deviceName: String, personName: String?, replace: Boolean): JSONObject = withContext(Dispatchers.IO) {
        val target = joinLinkOf(link)
        val info = fetchJoinInfo(target)
        when (joinPlan(pairing(), target, info)) {
            JoinPlan.KEEP -> {
                keepVaultCode(target, info)
                statusChanged()
                return@withContext status()
            }
            JoinPlan.REPLACE -> if (!replace) throw CompanionException("needs-confirmation", "This phone is paired with another vault or person. Joining replaces that; confirm it first.")
            JoinPlan.PAIR -> Unit
        }
        val person = personName?.trim()?.take(80)?.ifEmpty { null }
        if (info.kind == "person" && person == null) throw CompanionException("bad-request", "Type your name, so the others in the vault can tell who joined.")
        val claim = JSONObject()
            .put("code", target.code)
            .put("deviceName", deviceName.trim().take(80).ifEmpty { "Phone" })
            .put("phone", true)
        if (info.kind == "person") claim.put("personName", person)
        val joined = claimAndPair(target.server, target.vault, info.vaultName, claim, ::joinMessage)

        val vaultCode = joined.str("vaultCode")?.let { joinTarget(target.server, target.vault, it, info.vaultName) }
        if (vaultCode == null) {
            // REPORT: an older server pairs the app without a code for the phone's vault; the app works, the start
            // screen just has no vault to offer.
            Log.e(TAG, "[oxidian-companion] the server's claim answer had no usable vault code")
        } else {
            val expires = try {
                fetchJoinInfo(vaultCode).expires
            } catch (e: CompanionException) {
                // RECOVER: the code was just made, so it lasts a device invite's 24 hours from about now.
                Log.w(TAG, "[oxidian-companion] couldn't read the vault code's own info (${e.code}); assuming 24 hours", e)
                System.currentTimeMillis() + VAULT_CODE_MS
            }
            // Only the expiry is the vault code's own: its maker is the person themselves for a new person's link,
            // while "ask … for a new link" means whoever invited them.
            keepVaultCode(vaultCode, info.copy(kind = "device", expires = expires))
        }
        afterPairing()
    }

    /**
     * @description Keeps a join code (sealed) for the phone's own vault, replacing any kept before.
     * → NOTE: a code replaced here stays open on the server until it expires (24 hours) or someone cancels it in
     *   Obsidian's list of open links: the app's limited key may not cancel invites.
     */
    private fun keepVaultCode(link: JoinLink, info: JoinInfo) {
        val sealed = keys.seal(link.code.toByteArray(Charsets.UTF_8))
        updateVault { it.keeping(PendingVault(link.server, link.vault, info.vaultName, info.by, info.expires, sealed)) }
    }

    /** @description The phone's vault, as stored. */
    fun vaultSetup(): VaultSetup = VaultSetup.fromStored(store.readJson(Store.VAULT))

    /** @description Changes the stored vault record under the store's lock. @returns the record as written */
    private fun updateVault(change: (VaultSetup) -> VaultSetup): VaultSetup {
        var next = VaultSetup()
        store.update(Store.VAULT) { json ->
            next = change(VaultSetup.fromStored(json))
            val stored = next.toStored()
            json.keys().asSequence().toList().forEach(json::remove)
            stored.keys().forEach { json.put(it, stored.get(it)) }
        }
        return next
    }

    /** @description The contract's `VaultSetup`, read fresh (Obsidian may have been installed meanwhile). */
    fun vaultJson(): JSONObject = vaultSetup().toJson(System.currentTimeMillis(), Obsidian.installed(appContext), PhoneVault.state(appContext), KnownVault.gone(appContext))

    /**
     * @description Installs the phone's vault into a picked folder with the kept code, then forgets the code (it
     * is in the vault's join file now) and remembers where the vault is. The pairing's vault name becomes the
     * folder's, since that is the vault's name in Obsidian on this phone.
     * @param tree - the folder the person picked
     * @returns the contract's `VaultSetup` afterwards
     * @throws CompanionException `busy`, `no-vault-code` (none kept, it ran out, or it can't be read: then it is dropped), `invite-used` (the server says
     *   the code can't be used: shown as expired from now on), or `VaultInstaller.install`'s refusals
     */
    suspend fun installVault(tree: Uri): JSONObject = withContext(Dispatchers.IO) {
        if (!installing.compareAndSet(false, true)) throw CompanionException("busy", "The vault is already being installed.")
        try {
            val pending = vaultSetup().pending?.takeIf { System.currentTimeMillis() < it.expires }
                ?: throw CompanionException("no-vault-code", "There’s no code for a vault on this phone any more. Ask for a new join link.")
            val code = try {
                String(keys.open(pending.sealedCode), Charsets.UTF_8)
            } catch (e: GeneralSecurityException) {
                // A backup restored onto another phone: the Keystore key that sealed it isn't here.
                throw unreadableVaultCode(e)
            } catch (e: JSONException) {
                // The stored record lost its `iv` or `data`.
                throw unreadableVaultCode(e)
            } catch (e: IllegalArgumentException) {
                // Its `iv` or `data` isn't base64 any more.
                throw unreadableVaultCode(e)
            }
            val link = joinTarget(pending.server, pending.vault, code, pending.vaultName) ?: throw unreadableVaultCode(null)
            // Asked first, so a used or expired code is said as such rather than as a missing download.
            try {
                fetchJoinInfo(link)
            } catch (e: CompanionException) {
                if (e.code != "invite-used") throw e
                updateVault { it.codeSpent(System.currentTimeMillis()) }
                statusChanged()
                throw CompanionException("invite-used", "The code for the vault no longer works: it was used, it expired, or it was cancelled. Ask ${pending.by.ifEmpty { "whoever invited you" }} for a new join link.", e)
            }
            val written = VaultInstaller.install(appContext, tree, link)
            recordInstalledVault(tree, written, pending.server, pending.vault)
            vaultJson()
        } finally {
            installing.set(false)
        }
    }

    /**
     * @description Records a vault written into a picked folder (`installVault`, and the install job in
     * vault/install/InstallRun.kt): where it is (the kept code goes), the folder linked for note texts, and the
     * pairing's vault name as the folder's, since that is the vault's name in Obsidian on this phone.
     * @param server - the server origin the vault joins
     * @param vault - the vault's id there
     */
    suspend fun recordInstalledVault(tree: Uri, written: VaultInstaller.Written, server: String, vault: String) {
        updateVault { it.installedAt(InstalledVault(written.folder, written.location, written.path, server, vault, System.currentTimeMillis())) }
        KnownVault.forget()
        // Its texts are read from it once Oxidian there has joined and says so (VaultLink.kt): nothing changes before.
        // A folder already linked and in use stays: the new one may never join.
        val inUse = PhoneVault.state(appContext, fresh = true) == LinkState.LINKED
        if (!inUse && PhoneVault.keep(appContext, tree)) linkFolder(LinkedVault(tree.toString(), written.folderId, written.folder, written.location, System.currentTimeMillis()))
        sync.withLock {
            val paired = pairing()?.takeIf { serverOrigin(it.server) == server && it.vaultId == vault }
            if (paired != null) store.writeJson(Store.PAIRING, paired.copy(vaultName = written.folder).toStored())
        }
        statusChanged()
    }

    /**
     * @description A kept vault code that can't be opened or isn't a code: reported, then dropped, so the start
     * screen stops offering an install that can never work.
     * @param cause - why it couldn't be opened; null when it opened to something that isn't a code
     * @returns the refusal for the screen
     */
    private fun unreadableVaultCode(cause: Exception?): CompanionException {
        // REPORT: the person can only ask for a new link; the log keeps why.
        Log.e(TAG, "[oxidian-companion] the kept vault code can't be used; dropping it", cause)
        updateVault { it.withoutCode() }
        statusChanged()
        return CompanionException("no-vault-code", "The code for the vault can’t be read on this phone. Ask for a new join link.", cause)
    }

    /** @description Forgets a kept vault code (the person hid the notice that it ran out). @returns the new status */
    fun forgetVaultCode(): JSONObject {
        updateVault { it.withoutCode() }
        statusChanged()
        return status()
    }

    // ── Reading note texts from the vault on this phone ──

    /**
     * @description Reads note texts from a vault folder the person picked (Settings → Vault and sync), once Oxidian
     * there is seen to sync this vault as this person (VaultLink.kt): keeps the permission to read it, then fetches,
     * which asks the calendar again without texts and drops the stored texts the vault holds.
     * @param tree - the folder picked (ACTION_OPEN_DOCUMENT_TREE's answer): the vault's own folder
     * @param known - the app knows this folder as the phone's vault (it installed it, or had it linked): one Oxidian
     *   hasn't joined yet is then taken too
     * @returns the contract's `VaultSetup` afterwards
     * @throws CompanionException `not-paired`; `vault-read` (the folder can't be read); `other-vault` (another vault,
     *   or this one synced as someone else); `not-synced` (Oxidian there hasn't joined, or is too old to say)
     */
    suspend fun linkVault(tree: Uri, known: Boolean = false): JSONObject = withContext(Dispatchers.IO) {
        val pairing = pairing() ?: throw CompanionException("not-paired", "Pair the app with your vault first.")
        val root = DocumentsContract.getTreeDocumentId(tree)
        val reader = VaultReader(appContext.contentResolver, tree, root)
        val (marker, name) = try {
            reader.marker() to reader.name()
        } catch (e: VaultUnreadable) {
            throw CompanionException("vault-read", "The app can’t read that folder. Pick the vault’s folder again.", e)
        }
        when (markerVerdict(marker, pairing)) {
            LinkState.LINKED -> Unit
            LinkState.OTHER -> throw CompanionException(
                "other-vault",
                "That folder holds another vault, or this vault synced as someone else. Pick the folder of ${pairing.vaultName ?: "the vault this phone is paired with"}.",
            )
            else -> if (!known) throw CompanionException(
                "not-synced",
                "Your vault isn’t in that folder. Pick the vault’s own folder (the one Obsidian opens); if Oxidian there hasn’t synced yet, open it in Obsidian first. To put your vault in a new folder, pick an empty one.",
            )
        }
        if (!PhoneVault.keep(appContext, tree)) throw CompanionException("vault-read", "Android didn’t let the app keep reading that folder. Pick it again.")
        val folder = name ?: root.substringAfterLast(':').substringAfterLast('/').ifEmpty { "Vault" }
        val location = folderLocation(tree.authority, root, folder)
        // Picked because the vault was moved or renamed: this is where it is installed now.
        val moved = vaultSetup().installed?.takeIf { KnownVault.gone(appContext, fresh = true).installed }
        linkFolder(LinkedVault(tree.toString(), root, folder, location, System.currentTimeMillis()))
        if (moved != null) {
            val path = primaryStoragePath(tree.authority, root)
            updateVault { it.installedAt(moved.copy(folder = folder, location = location, path = path)) }
            KnownVault.forget()
            val old = InstallFlow.moved(appContext, tree, VaultInstaller.Written(folder, root, location, path), serverOrigin(pairing.server) ?: moved.server, pairing.vaultId)
            if (old != null && old != tree.toString()) PhoneVault.release(appContext, old)
        } else InstallFlow.setAside(appContext)
        // Asked again without texts, and the texts the vault holds dropped (offline, `linkFolder` dropped what it could).
        refreshNow()
        vaultJson()
    }

    /**
     * @description A new install starts: the folders the vault is gone from are forgotten, or the new vault would count as
     * the old one while it is only half there (it may well go to the same place).
     * @param tree - the folder the install writes to, whose permission stays
     */
    fun dropGoneVault(tree: String) {
        val gone = KnownVault.gone(appContext, fresh = true)
        if (!gone.installed && !gone.linked) return
        val link = vaultSetup().linked?.tree?.takeIf { gone.linked }
        updateVault { it.withoutGone(gone, placeOf(it.linked)) }
        PhoneVault.forget()
        KnownVault.forget()
        if (link != null && link != tree) PhoneVault.release(appContext, link)
        OxidianGuard.vaultForgotten(appContext)
        statusChanged()
    }

    /**
     * @description Whether a picked folder is this phone's vault already: Oxidian in it says it syncs this vault as this
     * person. A folder that can't be read is not.
     */
    fun holdsThisVault(tree: Uri): Boolean {
        val pairing = pairing() ?: return false
        return try {
            markerVerdict(VaultReader(appContext.contentResolver, tree, DocumentsContract.getTreeDocumentId(tree)).marker(), pairing) == LinkState.LINKED
        } catch (e: VaultUnreadable) {
            // RECOVER: what picked it says so itself when it can't be used.
            Log.w(TAG, "[oxidian-companion] couldn't look whether the picked folder holds the vault", e)
            false
        }
    }

    /**
     * @description Forgets the vault on this phone, installed or linked: gives back the permissions for its folder, then
     * fetches, which asks for the note texts again as without a vault. The folder and what is in it stay as they are,
     * and the vault can be installed again. An install that isn't finished goes on.
     * → WHY both: a person who unlinks the vault is done with that folder. Only the link was forgotten before, so the
     *   app went on opening the folder in Obsidian, after it was deleted too, and offered no new install.
     * @returns the new status
     */
    suspend fun unlinkVault(): JSONObject = withContext(Dispatchers.IO) {
        val link = vaultSetup().linked
        val installed = InstallFlow.forgetFinished(appContext)
        updateVault { it.withoutVault(placeOf(link)) }
        PhoneVault.forget()
        KnownVault.forget()
        for (tree in setOfNotNull(link?.tree, installed)) PhoneVault.release(appContext, tree)
        OxidianGuard.vaultForgotten(appContext)
        statusChanged()
        // In the background: the screen shouldn't wait for the network to say it is done.
        Background.refreshSoon(appContext, expedited = true)
        status()
    }

    /** @description A linked folder as an installed one is kept: with its path, on the phone's own storage, and the vault in it. */
    private fun placeOf(link: LinkedVault?): InstalledVault? = link?.let {
        val pairing = pairing()
        InstalledVault(it.folder, it.location, primaryStoragePath(Uri.parse(it.tree).authority, it.root), pairing?.let { p -> serverOrigin(p.server) }.orEmpty(), pairing?.vaultId.orEmpty(), it.at)
    }

    /**
     * @description Records the folder note texts are read from (replacing, and giving back the permission of, any
     * other), and, when it can be read now, drops the stored texts it holds: the calendar's and views' (but Ink
     * notes', until their own subscription has them) and the Ink and Note widget texts it holds exactly.
     */
    private suspend fun linkFolder(folder: LinkedVault) {
        val old = vaultSetup().linked
        updateVault { it.linking(folder) }
        KnownVault.forget()
        if (old != null && old.tree != folder.tree) PhoneVault.release(appContext, old.tree)
        PhoneVault.forget()
        if (PhoneVault.state(appContext, fresh = true) == LinkState.LINKED) {
            sync.withLock {
                PhoneVault.dropEventTexts()
                PhoneVault.dedupeStored(appContext)
            }
        }
        statusChanged()
    }

    /**
     * @description One note's text for a screen (the event page): the stored one; else, while the vault on this phone
     * is linked, the vault's, or (the vault lacks the note, holds only its properties, or is behind the server's
     * version: `vaultCopyServing`) the server's, fetched for this once and not kept. Without a linked vault, only what
     * is stored, as before.
     * @param fileId - the note's id
     * @returns `{text, stale}`: text null when there is none to show; stale when it is the vault's copy, which couldn't
     *   be checked against the server's (offline, refused, or a text the server doesn't send)
     */
    suspend fun noteText(fileId: String): JSONObject = withContext(Dispatchers.IO) {
        val found = storedItems(fileId)
        val own = found.firstNotNullOfOrNull { it.str("text") }
        val linked = if (own == null) found.firstOrNull()?.let { linkedText(it) } else null
        JSONObject().put("text", own ?: linked?.text ?: JSONObject.NULL).put("stale", linked?.stale == true)
    }

    /** A note's text for a screen, and whether it may be out of date (see `noteText`). */
    private data class ScreenText(
        /** The text. */
        val text: String,
        /** The vault's copy, shown because the server's couldn't be had. */
        val stale: Boolean,
    )

    /** @description Every stored item of a note, across the subscriptions (the calendar's, a view's, a widget's). */
    private fun storedItems(fileId: String): List<JSONObject> = store.names(Store.SUB_PREFIX).flatMap { name ->
        val arr = store.readJson(name)?.optJSONArray("items") ?: return@flatMap emptyList()
        (0 until arr.length()).mapNotNull { i -> arr.optJSONObject(i)?.takeIf { it.str("fileId") == fileId } }
    }

    /** @description A stored item's text from the linked vault, or the server's when the vault's copy won't do (see `noteText`). */
    private suspend fun linkedText(item: JSONObject): ScreenText? {
        if (PhoneVault.reader(appContext) == null) return null
        val path = item.str("path") ?: return null
        val copy = PhoneVault.text(appContext, path)
        vaultCopyServing(item, copy)?.let { return ScreenText(it, stale = false) }
        val fromServer = try {
            serverTexts(listOf(path))[path]
        } catch (e: ApiError) {
            // RECOVER: offline or refused: the vault's older copy, when it has one, is better than nothing; the screen
            // says it may be out of date.
            Log.w(TAG, "[oxidian-companion] couldn't fetch a note's text (${e.code}); showing the vault's copy if any", e)
            null
        }
        return fromServer?.let { ScreenText(it, stale = false) } ?: copy?.let { ScreenText(it.text, stale = true) }
    }

    /** One texts subscription at a time (`noteTextsSpec` has one id). */
    private val noteTextLock = Mutex()

    /**
     * @description Some notes' texts from the server, by path: for each batch of paths (`textBatches`), a subscription
     * registered, answered (every page) and dropped, so the server keeps none of it. A note the server sends no text
     * for (too big, gone, hidden) is missing from the answer.
     * @throws ApiError when it can't be asked
     */
    private suspend fun serverTexts(paths: List<String>): Map<String, String> = noteTextLock.withLock {
        val out = HashMap<String, String>()
        for (batch in textBatches(paths)) {
            val spec = noteTextsSpec(batch, ZoneId.systemDefault().id)
            var page = authed { api, token -> api.call("POST", "subscriptions", JSONObject().put("sub", spec), token) }
            try {
                while (true) {
                    val items = page.optJSONArray("items") ?: JSONArray()
                    for (i in 0 until items.length()) {
                        val item = items.optJSONObject(i) ?: continue
                        val text = item.str("text") ?: continue
                        item.str("path")?.let { out[it] = text }
                    }
                    val cursor = page.str("cursor") ?: break
                    page = authed { api, token -> api.call("GET", "subscriptions/$NOTE_TEXT_SUB?cursor=${Api.query(cursor)}", null, token) }
                }
            } finally {
                try {
                    authed { api, token -> api.call("DELETE", "subscriptions/$NOTE_TEXT_SUB", null, token) }
                } catch (e: ApiError) {
                    // RECOVER: it stays registered until the next one replaces and drops it; it keeps nothing here.
                    Log.w(TAG, "[oxidian-companion] couldn't drop the texts subscription (${e.code})", e)
                }
            }
        }
        out
    }

    /**
     * @description With the server's fingerprints (VaultLink.kt): each Ink and Note widget note whose vault copy isn't the
     * server's version, and that holds no text, gets the server's text, kept on its item until the vault catches up.
     * Fetched for all of them at once (`afterTextFetch`): a note the ANSWER leaves without its text is marked tried for
     * its fingerprint, so neither this nor a widget asks again until the note changes; a fetch that FAILS marks them
     * failed, tried again after a growing wait (15 minutes to a day, VaultLink.kt `textRetryDelay`). Never fails the sync.
     * → NOTE: `offline` leaves the notes unmarked: the next fetch tries again, and can't loop (a fetch offline fails
     *   before it reaches here).
     */
    private suspend fun fillServerTexts() {
        val now = System.currentTimeMillis()
        val wanted = LinkedHashMap<String, List<String>>()
        for (name in store.names(Store.SUB_PREFIX)) {
            val id = name.removePrefix(Store.SUB_PREFIX)
            if (id != INK_SUB && !id.startsWith(NOTE_SUB_PREFIX)) continue
            val items = store.readJson(name)?.optJSONArray("items") ?: continue
            val paths = textsToFetch(items, PhoneVault.vaultHashes(appContext, items), now)
            if (paths.isNotEmpty()) wanted[name] = paths
        }
        if (wanted.isEmpty()) return
        val texts = try {
            serverTexts(wanted.values.flatten())
        } catch (e: ApiError) {
            // RECOVER: those notes show nothing until the fetch is tried again (offline: at the next fetch).
            Log.w(TAG, "[oxidian-companion] couldn't fetch the texts the vault on this phone doesn't hold (${e.code}); trying again later", e)
            if (e.code == "offline") return
            null
        }
        val missing = texts?.let { got -> wanted.values.flatten().count { it !in got } } ?: 0
        if (missing > 0) Log.w(TAG, "[oxidian-companion] the server sent no text for $missing note(s) the vault on this phone doesn't hold; not asked again until they change")
        for ((name, paths) in wanted) {
            store.updateIf(name) { record ->
                val (items, changed) = afterTextFetch(record.optJSONArray("items") ?: JSONArray(), paths, texts, now)
                if (changed) record.put("items", items)
                changed
            }
        }
    }

    // ── Signing in ──

    /** @description The pairing and the device key together, or an error that says the phone isn't paired. */
    private fun credentials(): Pair<Pairing, DeviceKey> {
        val pairing = pairing() ?: throw ApiError("not-paired", 0)
        return pairing to deviceKey()
    }

    /**
     * @description The device key from the Keystore-sealed store: slow (a Keystore decryption), so `token` asks for it
     * only when no session token is in memory (a download makes thousands of calls on one token).
     */
    private fun deviceKey(): DeviceKey {
        return try {
            keys.load()
        } catch (e: GeneralSecurityException) {
            // A backup restored onto another phone: the key can't be read here, so the phone must pair again.
            Log.e(TAG, "[oxidian-companion] the device key can't be decrypted; pair again", e)
            null
        } ?: throw ApiError("not-paired", 0)
    }

    /** @description A session token, from memory while it's valid (with 30 s to spare), else by signing in. */
    private fun token(api: Api, pairing: Pairing, key: () -> DeviceKey): String {
        session?.takeIf { it.deviceId == pairing.deviceId && it.expires - 30_000 > System.currentTimeMillis() }?.let { return it.token }
        val at = System.currentTimeMillis()
        val signature = key().sign(sessionChallenge(pairing.vaultId, pairing.deviceId, at))
        val answer = api.call("POST", "session", JSONObject().put("deviceId", pairing.deviceId).put("at", at).put("signature", signature))
        val token = answer.str("token") ?: throw ApiError("server-error", 200)
        session = Session(token, answer.long("expires") ?: (at + 9 * 60_000), pairing.deviceId)
        return token
    }

    /**
     * @description `authed` for calls outside the core (the install's presync routes, vault/install/PresyncApi.kt).
     * Blocking: the caller runs it on Dispatchers.IO.
     */
    fun <T> signedIn(block: (Api, String) -> T): T = authed(block)

    /**
     * @description Runs a signed-in call; when the token was refused (expired early, server restarted),
     * signs in once more and tries again.
     */
    private fun <T> authed(block: (Api, String) -> T): T {
        // The cached token first: the Keystore key is loaded only to sign in (it was loaded per call before).
        val pairing = pairing() ?: throw ApiError("not-paired", 0)
        val api = Api(pairing.server, pairing.vaultId)
        return try {
            block(api, token(api, pairing, ::deviceKey))
        } catch (e: ApiError) {
            if (e.code != "unauthorized") throw e
            session = null
            block(api, token(api, pairing, ::deviceKey))
        }
    }

    // ── Fetching ──

    /**
     * @description Fetches everything now (sending queued edits first), then tells the webview, plans
     * reminders and redraws the widgets. Never throws: a failure is kept as the status's `syncError`.
     * @returns the snapshot afterwards
     */
    suspend fun refresh(): JSONObject {
        refreshNow()
        return snapshot()
    }

    /** @description `refresh` without building a snapshot; true when the fetch succeeded. */
    suspend fun refreshNow(): Boolean = withContext(Dispatchers.IO) {
        if (pairing() == null) return@withContext false
        val fetchBegan = sync.withLock {
            // Unpaired while this waited for the lock: nothing to fetch, and no error to record.
            if (pairing() == null) return@withLock null
            syncing = true
            statusChanged()
            try {
                val started = System.currentTimeMillis()
                flushQueue()
                val flushed = System.currentTimeMillis()
                // → KEY: after this phone's own edits went, and before anything is asked. Taken later, a note that changes
                // meanwhile would count as one the phone has, and nobody would ring it.
                val began = SystemClock.elapsedRealtime()
                fetchAll()
                Log.i(TAG, "[oxidian-companion] timing: flush ${flushed - started} ms, fetch ${System.currentTimeMillis() - flushed} ms")
                store.update(Store.STATE) { it.put("lastSync", System.currentTimeMillis()).remove("syncError") }
                began
            } catch (e: kotlinx.coroutines.CancellationException) {
                // Not a failure: the caller stopped waiting (a newer refresh replaced this one).
                throw e
            } catch (e: ApiError) {
                Log.w(TAG, "[oxidian-companion] fetch failed: ${e.code}", e)
                store.update(Store.STATE) { it.put("syncError", e.code) }
                null
            } catch (e: Exception) {
                // REPORT: a bug, not a network state; the status shows it and the next refresh tries again.
                Log.e(TAG, "[oxidian-companion] fetch failed unexpectedly", e)
                store.update(Store.STATE) { it.put("syncError", "server-error") }
                null
            } finally {
                syncing = false
            }
        }
        afterChange(fetchBegan)
        fetchBegan != null
    }

    /**
     * @description Fetches the device record, the Calendars note, the calendar, the bases and the Bases calendar view
     * shown (with every view it brings in), and every Note widget's note. Runs
     * inside `sync`. The requests go out side by side, not one after another: each is a round trip to the server,
     * and a push waits for all of them before the widgets are drawn.
     */
    private suspend fun fetchAll() = coroutineScope {
        val zone = ZoneId.systemDefault().id
        // Signed in once, before the requests that share the session (each would otherwise sign in).
        credentials().let { (pairing, key) -> token(Api(pairing.server, pairing.vaultId), pairing) { key } }
        // The vault on this phone, looked at afresh: linked, the calendar and its views come without texts, with their
        // fingerprints; with a server known to send those (VaultLink.kt), the Ink and Note widget notes too.
        val linked = PhoneVault.state(appContext, fresh = true) == LinkState.LINKED
        val hashes = linked && store.readJson(Store.STATE)?.optBoolean(TEXT_HASHES_KEY) == true
        fetchLinked = linked
        fetchHashes = hashes

        // The calendar as the stored Calendars note describes it; asked again below if the fetched note differs.
        fun calendarSpecNow(): JSONObject {
            val settings = storedCalendarSettings()
            return calendarSpec(calendarFolders(), propertyNames(settings.propertyNames), zone, settings.colorBy, text = !linked, textHash = linked)
        }
        val calendarAsked = calendarSpecNow()
        // The Ink notes, while linked (likewise asked again if the Calendars note's lists changed).
        fun inkSpecNow(): JSONObject? = if (linked) inkSpec(propertyNames(storedCalendarSettings().propertyNames), zone, hashes) else null
        val inkAsked = inkSpecNow()
        if (inkAsked == null) dropSubscriptions { it == INK_SUB }
        val keep = java.util.Collections.synchronizedSet(HashSet<String>())
        // The views as the stored bases and Calendars note describe them, asked with the rest; any the fetched
        // ones change are asked below.
        fun viewSpecsNow(): List<JSONObject> = viewSpecs(zone, text = !linked, textHash = linked)
        val viewsAsked = viewSpecsNow()
        // Views no longer shown go FIRST: the server allows 50 subscriptions per device, and registering a newly
        // chosen view before dropping the old ones could cross that for a moment and be refused.
        dropSubscriptions { id -> id.startsWith(VIEW_SUB_PREFIX) && viewsAsked.none { it.getString("id") == id } }
        val requests = mutableListOf(
            async { refreshDevice() },
            async { fetch(calendarsSpec(zone)) },
            async { fetch(calendarAsked) },
            async { fetch(basesSpec(zone)) },
        )
        inkAsked?.let { requests += async { fetchInk(it) } }
        for (spec in viewsAsked) requests += async { fetchView(spec) }
        // One request per subscription: two widgets on one note (even under two stored paths, after a rename
        // this phone hasn't seen) share its subscription, and two requests for it would race on its record.
        for ((fileId, path) in noteWidgetsStored().values.distinctBy { it.first }) {
            keep.add(noteSubId(fileId))
            requests += async {
                val record = fetch(noteSpec(fileId, path, zone, hashes))
                if (record.optJSONArray("items")?.length() == 0) relocate(fileId, zone)
            }
        }
        // Today's daily notes, by path: a new day asks for a new note (the midnight alarm fetches).
        val today = java.time.LocalDate.now()
        for (path in dailyNoteWidgets().values.map { (folder, format) -> DailyNote.pathFor(folder, format, today) }.distinct()) {
            keep.add(noteSubId(dailyKey(path)))
            requests += async { fetch(noteSpec(dailyKey(path), path, zone, hashes)) }
        }
        requests.awaitAll()
        // Changed folders or lists in the Calendars note just fetched re-register the calendar now.
        val calendarNow = calendarSpecNow()
        if (!sameSpec(calendarAsked, calendarNow)) fetch(calendarNow)
        inkSpecNow()?.let { inkNow -> if (!sameSpec(inkAsked, inkNow)) fetchInk(inkNow) }
        // A view chosen, edited or brought in by the bases or Calendars note just fetched.
        val viewsNow = viewSpecsNow()
        dropSubscriptions { id -> id.startsWith(VIEW_SUB_PREFIX) && viewsNow.none { it.getString("id") == id } }
        viewsNow.filter { now -> viewsAsked.none { sameSpec(it, now) } }.map { async { fetchView(it) } }.awaitAll()
        // Subscriptions for notes no widget shows any more.
        dropSubscriptions { id -> id.startsWith(NOTE_SUB_PREFIX) && id !in keep }
        // The server's texts of the notes the vault doesn't hold as it does; then those kept because the vault hadn't
        // caught up, which it has since, go.
        if (hashes) fillServerTexts()
        if (linked) PhoneVault.dedupeStored(appContext)
        PhoneVault.fetched()
    }

    /**
     * @description Fetches the Ink notes subscription. One the server refuses (the device already has its 50
     * subscriptions, `fetchView`'s refusals) doesn't stop the sync: the drawings it would bring are missing meanwhile,
     * and the next fetch asks again.
     */
    private fun fetchInk(spec: JSONObject) {
        try {
            fetch(spec)
        } catch (e: ApiError) {
            if (e.code !in VIEW_REFUSALS) throw e
            // REPORT: the drawings stay off the calendar until a subscription is freed (a Note widget removed).
            Log.e(TAG, "[oxidian-companion] the server refused the Ink notes subscription (${e.code})", e)
        }
    }

    /**
     * Whether the fetch running now found the vault on this phone linked (set at its start, under `sync`): its Ink
     * and Note widget answers are then stored without the texts the vault holds (`fetch`).
     */
    @Volatile
    private var fetchLinked = false

    /** Whether the fetch running now asks the Ink and Note widget notes for fingerprints, not texts (`fetchAll`). */
    @Volatile
    private var fetchHashes = false

    /** @description The vault's text of each of `paths` it holds, for `itemsToStore` (VaultLink.kt). */
    private fun vaultTexts(paths: List<String>): Map<String, String> = PhoneVault.vaultTexts(appContext, paths)

    /**
     * @description Removes the stored subscriptions `unwanted` picks, on the server and on the phone.
     * @param unwanted - picks a subscription by id
     */
    private fun dropSubscriptions(unwanted: (String) -> Boolean) {
        for (name in store.names(Store.SUB_PREFIX)) {
            val id = name.removePrefix(Store.SUB_PREFIX)
            if (!unwanted(id)) continue
            try {
                authed { api, token -> api.call("DELETE", "subscriptions/$id", null, token) }
            } catch (e: ApiError) {
                // RECOVER: keep the file, so the next fetch tries the removal again; this fetch still counts.
                if (e.retryable) {
                    Log.w(TAG, "[oxidian-companion] couldn't remove subscription $id yet (${e.code})", e)
                    continue
                }
            }
            store.delete(name)
        }
    }

    /** The server's answers that refuse a view subscription itself rather than the sync (`fetchView`). */
    private val VIEW_REFUSALS = setOf("bad-request", "too-large")

    /**
     * @description The subscriptions of the Bases calendar view shown and the views it brings in (none for the folders).
     * @param text - false while the vault on this phone is linked
     * @param textHash - the notes' text fingerprints where no text is asked (linked)
     */
    private fun viewSpecs(zone: String, text: Boolean, textHash: Boolean): List<JSONObject> {
        val plan = CalendarViews.plan(prefs().calendar, items(BASES_SUB), storedCalendarSettings())
        return plan.shown?.sources.orEmpty().map { it.spec(zone, text, textHash) }
    }

    /**
     * @description Fetches one view subscription. One the server refuses (`bad-request`: a filter it can't take;
     * `too-large`: the device already has its 50 subscriptions) leaves a record saying so, without a spec, so the
     * next fetch asks again; the snapshot then shows the Calendar Folders (or leaves that brought-in calendar out)
     * with a line naming why (CalendarViews.resolve). The rest of the sync goes on.
     */
    private fun fetchView(spec: JSONObject) {
        try {
            fetch(spec)
        } catch (e: ApiError) {
            if (e.code !in VIEW_REFUSALS) throw e
            // RECOVER: the folders are shown instead, and the warning line says why.
            Log.w(TAG, "[oxidian-companion] the server refused view subscription ${spec.getString("id")}", e)
            store.writeJson(Store.SUB_PREFIX + spec.getString("id"), JSONObject().put(REFUSED_KEY, e.code).put("items", JSONArray()))
        }
    }

    /** @description The calendar's folders, from the stored Calendars note (default `Calendar`). */
    private fun calendarFolders(): List<String> {
        val props = calendarsItem()?.optJSONObject("props") ?: return listOf("Calendar")
        val value = props.keys().asSequence().firstOrNull { it.equals("Calendar Folders", ignoreCase = true) }?.let { props.opt(it) }
        val list = when (value) {
            is JSONArray -> (0 until value.length()).mapNotNull { value.opt(it) as? String }
            is String -> listOf(value)
            else -> emptyList()
        }.map { it.trim().trim('/') }.filter { it.isNotEmpty() }
        return list.ifEmpty { listOf("Calendar") }
    }

    /** @description The stored Calendars note, read (the defaults without one). */
    private fun storedCalendarSettings(): CalendarSettings =
        readCalendarSettings(calendarsItem()?.optJSONObject("props")?.let(::propsFromJsonObject))

    /**
     * @description Re-reads this device's record: its name and its person's, which can change in Obsidian. The
     * `folders` an older server still sends are ignored; the picker and widgets show whatever the server answers.
     */
    private fun refreshDevice() {
        val device = try {
            authed { api, token -> api.call("GET", "device", null, token) }
        } catch (e: ApiError) {
            // An older server without the route: the names from pairing stand.
            if (e.code == "not-found" || e.code == "bad-request") return
            throw e
        }
        val current = pairing() ?: return
        val next = current.copy(
            deviceName = device.str("name") ?: current.deviceName,
            personName = device.str("personName") ?: current.personName,
        )
        if (next != current) store.writeJson(Store.PAIRING, next.toStored())
    }

    /**
     * @description Fetches one subscription and stores it: only what changed since the stored version when the
     * server can tell (merged in, `SubscriptionChanges`), otherwise the whole answer (every page). A spec that
     * changed (or was never registered, or the server lost) is registered again first.
     * @returns the stored record
     */
    private fun fetch(spec: JSONObject): JSONObject {
        val id = spec.getString("id")
        val stored = subscription(id)
        var registered = sameSpec(stored?.optJSONObject("spec"), spec)
        var attempts = 0
        while (true) {
            attempts++
            // Changes only on the first try: a retry (the answer moved, or a registration) takes it whole.
            val since = if (attempts == 1 && registered) SubscriptionChanges.base(stored, queueEmpty(), System.currentTimeMillis(), fetchLinked) else null
            val first = try {
                if (registered) authed { api, token -> api.call("GET", "subscriptions/$id" + (since?.let { "?since=$it" } ?: ""), null, token) }
                else authed { api, token -> api.call("POST", "subscriptions", JSONObject().put("sub", spec), token) }
            } catch (e: ApiError) {
                if (registered && e.code == "not-found") {
                    registered = false
                    continue
                }
                throw e
            }
            if (since != null && first.has("since")) {
                // Merged into the record as it is NOW, under the store's lock: an edit tapped on a widget during
                // this fetch (shown on the record, marked `overlay`) stays shown, and the next fetch is whole.
                // The changed items are the server's: queued edits are shown on them once.
                learnHashes(spec, first.optJSONArray("items"), whole = false)
                val changed = withQueuedEdits(first.optJSONArray("items") ?: JSONArray())
                val changes = JSONObject(first.toString()).put("items", itemsToStore(id, fetchLinked, changed) { vaultTexts(it) })
                return store.update(Store.SUB_PREFIX + id) { record ->
                    SubscriptionChanges.applyChanges(record, spec, changes, System.currentTimeMillis(), queueEmpty())
                    SubscriptionChanges.withAnswerNotes(record, first)
                    markDeduped(record)
                }
            }
            val items = JSONArray()
            val page = first.optJSONArray("items") ?: JSONArray()
            for (i in 0 until page.length()) items.put(page.get(i))
            var cursor = first.str("cursor")
            var moved = false
            while (cursor != null) {
                val next = try {
                    authed { api, token -> api.call("GET", "subscriptions/$id?cursor=${Api.query(cursor!!)}", null, token) }
                } catch (e: ApiError) {
                    // The answer changed between pages: start over from the first page.
                    if (e.code == "conflict" && attempts < 4) {
                        moved = true
                        break
                    }
                    throw e
                }
                val more = next.optJSONArray("items") ?: JSONArray()
                for (i in 0 until more.length()) items.put(more.get(i))
                cursor = next.str("cursor")
            }
            if (moved) {
                registered = true
                continue
            }
            learnHashes(spec, items, whole = true)
            val all = withQueuedEdits(items)
            val record = SubscriptionChanges.wholeRecord(spec, first.opt("version"), itemsToStore(id, fetchLinked, all) { vaultTexts(it) }, System.currentTimeMillis(), queueEmpty())
            SubscriptionChanges.withAnswerNotes(record, first)
            markDeduped(record)
            store.writeJson(Store.SUB_PREFIX + id, record)
            return record
        }
    }

    /**
     * @description Remembers whether the server sends text fingerprints (`hashesAnswered`), from an answer to the
     * calendar or a view subscription that asked for them; an answer that can't tell changes nothing. The next fetch
     * asks the Ink and Note widget notes accordingly.
     * → GOTCHA: a note over a million characters comes without one even from a newer server. So the Ink and Note
     *   widget answers, whose ask follows this flag, never teach it (one such note would flip it back and forth), and
     *   an answer of changes (it may hold only that note) only ever says yes. An older server never answers with
     *   changes to a new ask: a registration's first answer is whole, which is where it says no.
     * @param whole - the whole answer, not changes since the stored version
     */
    private fun learnHashes(spec: JSONObject, items: JSONArray?, whole: Boolean) {
        val id = spec.getString("id")
        if (!spec.optBoolean(TEXT_HASH_KEY) || (id != CALENDAR_SUB && !id.startsWith(VIEW_SUB_PREFIX))) return
        val sends = hashesAnswered(items ?: return) ?: return
        if (!sends && !whole) return
        if (store.readJson(Store.STATE)?.opt(TEXT_HASHES_KEY) == sends) return
        store.update(Store.STATE) { it.put(TEXT_HASHES_KEY, sends) }
    }

    /** @description Whether no edit waits to be sent. */
    private fun queueEmpty(): Boolean = CommandQueue.fromJson(store.readJson(Store.QUEUE)).items.isEmpty()

    /** @description Items with every still-queued edit shown on them, so a fetch doesn't undo an offline edit on screen. */
    private fun withQueuedEdits(items: JSONArray): JSONArray {
        val queued = CommandQueue.fromJson(store.readJson(Store.QUEUE)).items
        if (queued.isEmpty()) return items
        val out = JSONArray()
        for (i in 0 until items.length()) {
            var item: JSONObject? = items.optJSONObject(i) ?: continue
            for (q in queued) item = item?.let { appliedTo(it, q.cmd) }
            item?.let(out::put)
        }
        return out
    }

    /**
     * @description A Note widget's note that dropped out of its subscription may have been renamed: look
     * it up by id among the notes the key sees, and ask again at its new path. A note that's gone (deleted,
     * made private) stays empty, and its widget says so.
     */
    private fun relocate(fileId: String, zone: String) {
        val path = findNoteById(fileId) ?: return
        setStoredNotePath(fileId, path)
        fetch(noteSpec(fileId, path, zone, fetchHashes))
    }

    // ── Sending edits ──

    /**
     * @description Sends one edit (or queues it when the phone is offline), then fetches so the local
     * copy shows the server's result.
     * @param cmd - a contract `Command` (a widget command)
     * @param fetchAfter - fetch before returning (the app's screens); false hands the fetch to background
     *   work, for a widget tap that must finish within a broadcast's time
     * @returns the contract's `CommandResult`
     */
    suspend fun command(cmd: JSONObject, fetchAfter: Boolean = true): JSONObject = withContext(Dispatchers.IO) {
        if (pairing() == null) return@withContext JSONObject().put("ok", false).put("error", "not-paired")
        if (!fetchAfter) return@withContext queueQuietly(cmd)
        var changedLocally = false
        val result = sync.withLock {
            val queued = enqueue(cmd)
            when (val outcome = flushQueue()[queued.id]) {
                is SendOutcome.Sent -> JSONObject().put("ok", true).put("queued", false).put("value", outcome.value)
                is SendOutcome.Refused -> refusal(outcome.error)
                // Not sent: show it locally now, send it with the next refresh.
                is SendOutcome.Later, null -> {
                    showLocally(queued.cmd)
                    changedLocally = true
                    JSONObject().put("ok", true).put("queued", true)
                }
            }
        }
        if (result.optBoolean("ok") && !result.optBoolean("queued")) refreshNow()
        else if (changedLocally) afterChange(fetchBegan = null)
        result
    }

    /**
     * @description A widget's edit: queued and shown at once, sent by background work right after. No
     * network and no waiting for a running fetch, because a widget tap has a broadcast's few seconds.
     * @returns `{ok: true, queued: true}`
     */
    private suspend fun queueQuietly(cmd: JSONObject): JSONObject {
        val queued = enqueue(cmd)
        showLocally(queued.cmd)
        afterChange(fetchBegan = null)
        Background.refreshSoon(appContext, expedited = true, replace = true)
        return JSONObject().put("ok", true).put("queued", true)
    }

    /** @description Adds an edit to the stored queue (under the store's lock, so a running flush keeps it). */
    private fun enqueue(cmd: JSONObject): QueuedCommand {
        var queued: QueuedCommand? = null
        store.update(Store.QUEUE) { json ->
            val queue = CommandQueue.fromJson(json)
            queued = queue.enqueue(cmd, System.currentTimeMillis(), ::newCommandId)
            json.put("items", queue.toJson().getJSONArray("items"))
        }
        return queued!!
    }

    /** @description A refused command as the contract's failure (`changed` carries the server's current values). */
    private fun refusal(error: ApiError): JSONObject {
        val out = JSONObject().put("ok", false).put("error", error.code)
        if (error.code == "changed") out.put("current", error.body?.optJSONObject("current") ?: JSONObject())
        return out
    }

    /**
     * @description Sends the queued edits in order (inside `sync`), stopping at the first that can't be sent
     * yet. A refused edit is dropped: it would be refused again.
     * @returns what happened to each edit tried, by id
     */
    private fun flushQueue(): Map<String, SendOutcome> {
        val queue = CommandQueue.fromJson(store.readJson(Store.QUEUE))
        if (queue.items.isEmpty()) return emptyMap()
        val results = queue.flush { item ->
            try {
                SendOutcome.Sent(authed { api, token -> api.call("POST", "widget", JSONObject().put("cmd", item.cmd), token) })
            } catch (e: ApiError) {
                if (refusesTheCommand(e.code)) SendOutcome.Refused(e) else SendOutcome.Later(e)
            } catch (e: Exception) {
                // REPORT, and keep the edit: a local fault (an unreadable key file) says nothing about the edit.
                Log.e(TAG, "[oxidian-companion] sending edit ${item.id} failed locally; kept for the next try", e)
                SendOutcome.Later(ApiError("local-error", 0, cause = e))
            }
        }
        // Only the edits this flush settled leave the queue: one queued meanwhile (a widget tap) stays.
        val settled = results.filterValues { it !is SendOutcome.Later }.keys
        store.update(Store.QUEUE) { json ->
            val now = CommandQueue(CommandQueue.fromJson(json).items.filter { it.id !in settled })
            json.put("items", now.toJson().getJSONArray("items"))
        }
        for ((id, outcome) in results) {
            if (outcome is SendOutcome.Refused) Log.e(TAG, "[oxidian-companion] edit $id was refused (${outcome.error.code}); dropped")
        }
        return results
    }

    /** @description Shows a queued edit on every stored subscription item it touches. */
    private fun showLocally(cmd: JSONObject) {
        val fileId = cmd.str("fileId") ?: return
        // A to-do edit on a note whose text is the vault's: shown on that text, which is kept until the server answers.
        val vaultText = if (cmd.str("t") == "toggle-task" || cmd.str("t") == "add-task") vaultBackedText(fileId) else null
        for (name in store.names(Store.SUB_PREFIX)) {
            store.update(name) { record ->
                val items = record.optJSONArray("items") ?: return@update
                val next = JSONArray()
                for (i in 0 until items.length()) {
                    val item = items.optJSONObject(i) ?: continue
                    if (item.str("fileId") != fileId) next.put(item) else appliedTo(withVaultText(item, vaultText), cmd)?.let(next::put)
                }
                record.put("items", next)
                // Shown before the server has it: the next fetch must take the whole answer, not changes merged
                // into this (an edit the server refuses would otherwise stay on the phone).
                record.put("overlay", true)
            }
        }
    }

    /**
     * @description The vault's text of a Note widget's note read from there (`TEXT_HASH_KEY` or `IN_VAULT_KEY` without a
     * text), while the vault holds the server's version; null otherwise.
     */
    private fun vaultBackedText(fileId: String): String? {
        for (name in store.names(Store.SUB_PREFIX + NOTE_SUB_PREFIX)) {
            val subId = name.removePrefix(Store.SUB_PREFIX)
            val item = items(subId).firstOrNull { it.str("fileId") == fileId && readsFromVault(it) } ?: continue
            return PhoneVault.withText(appContext, subId, item).str("text")
        }
        return null
    }

    /** @description Whether an item's text is read from the vault (it has a fingerprint and no text of its own). */
    private fun readsFromVault(item: JSONObject): Boolean = item.str("text") == null && (item.has(TEXT_HASH_KEY) || item.has(IN_VAULT_KEY))

    /**
     * @description An item whose text is read from the vault given `text`, so an edit can be shown on it. The server's
     * fingerprint stays: the edited text no longer matches it, so nothing drops it before the server answers.
     */
    private fun withVaultText(item: JSONObject, text: String?): JSONObject =
        if (text == null || !readsFromVault(item)) item else item.copy().put("text", text).apply { remove(IN_VAULT_KEY) }

    /** @description A fresh command id: 16 random bytes, base64url (22 characters). */
    private fun newCommandId(): String {
        val bytes = ByteArray(16).also(SecureRandom()::nextBytes)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }

    // ── Notes for Note widgets ──

    /**
     * @description One page of the notes this phone's person may see whose path contains `q` (any case): names
     * only, nothing downloaded.
     * @param after - the previous page's `next`; null for the first page
     * @returns the contract's `FoundNotes`: `{notes: [{fileId, path}], next, capped}`
     * @throws CompanionException when the server can't be asked (offline, not paired)
     */
    suspend fun findNotes(q: String, after: String?): JSONObject = withContext(Dispatchers.IO) {
        val found = try {
            findNotesNow(q, after)
        } catch (e: ApiError) {
            throw CompanionException(e.code, if (e.code == "offline") "Couldn’t reach the server to search notes." else "Searching notes failed (${e.code}).", e)
        }
        val notes = JSONArray().also { arr -> found.notes.forEach { (id, path) -> arr.put(JSONObject().put("fileId", id).put("path", path)) } }
        JSONObject().put("notes", notes).put("next", found.next ?: JSONObject.NULL).put("capped", found.capped)
    }

    /** One page of `notes/find`, as `findNotesNow` reads it. */
    private data class FoundPage(
        /** (file id, path) of each note, in the server's order. */
        val notes: List<Pair<String, String>>,
        /** The `after` for the next page; null on the last one. */
        val next: String?,
        /** Other notes match that no page will list (a server before 0.1.36 lists only its first page). */
        val capped: Boolean,
    )

    /**
     * @description `findNotes` without the bridge's shape; remembers each path for `setNoteWidget`.
     * @param after - a page's `next`
     * @param id - only that note (a server before 0.1.36 ignores it and lists its first page)
     */
    private fun findNotesNow(q: String, after: String? = null, id: String? = null): FoundPage {
        val query = StringBuilder("notes/find?q=").append(Api.query(q))
        if (after != null) query.append("&after=").append(Api.query(after))
        if (id != null) query.append("&id=").append(Api.query(id))
        val answer = authed { api, token -> api.call("GET", query.toString(), null, token) }
        val arr = answer.optJSONArray("notes") ?: JSONArray()
        val out = (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            (o.str("fileId") ?: return@mapNotNull null) to (o.str("path") ?: return@mapNotNull null)
        }
        synchronized(knownPaths) { out.forEach { (fileId, path) -> knownPaths[fileId] = path } }
        val next = answer.str("next")
        return FoundPage(out, next, next == null && answer.optBoolean("more"))
    }

    /** @description Where a note the person may see is now, by its id; null when it's gone or hidden from them. */
    private fun findNoteById(fileId: String): String? =
        findNotesNow("", id = fileId).notes.firstOrNull { it.first == fileId }?.second

    /** @description Every Note widget's note as stored: widget id → (file id, path). */
    private fun noteWidgetsStored(): Map<Int, Pair<String, String>> {
        val notes = store.readJson(Store.WIDGETS)?.optJSONObject("notes") ?: return emptyMap()
        return notes.keys().asSequence().mapNotNull { key ->
            val o = notes.optJSONObject(key) ?: return@mapNotNull null
            val id = key.toIntOrNull() ?: return@mapNotNull null
            id to ((o.str("fileId") ?: return@mapNotNull null) to o.optString("path"))
        }.toMap()
    }

    /** @description Records a note's new path for every widget that shows it. */
    private fun setStoredNotePath(fileId: String, path: String) {
        store.update(Store.WIDGETS) { json ->
            val notes = json.optJSONObject("notes") ?: return@update
            for (key in notes.keys()) notes.optJSONObject(key)?.takeIf { it.str("fileId") == fileId }?.put("path", path)
        }
    }

    /**
     * @description Shows a note on a Note widget: remembers the choice, subscribes to the note and redraws.
     * @param widgetId - the app widget id (from the `pick-note` launch)
     * @param fileId - the picked note (from `findNotes`)
     * @returns the snapshot afterwards
     * @throws CompanionException when the note's path can't be found
     */
    suspend fun setNoteWidget(widgetId: Int, fileId: String): JSONObject = withContext(Dispatchers.IO) {
        var path = synchronized(knownPaths) { knownPaths[fileId] } ?: noteItem(fileId)?.str("path")
        if (path == null) {
            path = try {
                sync.withLock { findNoteById(fileId) }
            } catch (e: ApiError) {
                null
            } ?: throw CompanionException("not-found", "That note can’t be found. It may have been deleted or made private.")
        }
        store.update(Store.WIDGETS) { json ->
            val notes = json.optJSONObject("notes") ?: JSONObject().also { json.put("notes", it) }
            notes.put(widgetId.toString(), JSONObject().put("fileId", fileId).put("path", path))
        }
        Widgets.updateAll(appContext)
        refreshNow()
        snapshot()
    }

    /**
     * @description Makes a Note widget show today's daily note (`DailyNote`), or nothing (`format` null), then
     * redraws and fetches.
     * @param widgetId - the app widget id
     * @param folder - the daily notes' folder, kept as written; blank for the vault's root
     * @param format - Obsidian's date format, e.g. `DD. MMM YYYY`; null clears the widget's note
     * @returns the snapshot afterwards
     * @throws CompanionException (`bad-request`) for a blank or over-long format or folder
     */
    suspend fun setNoteWidgetSource(widgetId: Int, folder: String, format: String?): JSONObject = withContext(Dispatchers.IO) {
        val cleanFormat = format?.trim()
        val cleanFolder = folder.trim().trim('/')
        if (cleanFormat != null && (cleanFormat.isEmpty() || cleanFormat.length > 100 || cleanFolder.length > 200)) {
            throw CompanionException("bad-request", "A daily note needs a date format, such as YYYY-MM-DD.")
        }
        store.update(Store.WIDGETS) { json ->
            val notes = json.optJSONObject("notes") ?: JSONObject().also { json.put("notes", it) }
            if (cleanFormat == null) notes.remove(widgetId.toString())
            else notes.put(widgetId.toString(), JSONObject().put("dailyFolder", cleanFolder).put("dailyFormat", cleanFormat))
        }
        Widgets.updateAll(appContext)
        refreshNow()
        snapshot()
    }

    /** @description Forgets the Note widgets that were removed from the home screen. */
    fun forgetWidgets(widgetIds: IntArray) {
        store.update(Store.WIDGETS) { json ->
            for (key in listOf("notes", "month", "day", "agenda")) {
                val map = json.optJSONObject(key) ?: continue
                widgetIds.forEach { map.remove(it.toString()) }
            }
        }
    }

    // ── Push ──

    /**
     * @description The address of a live connection to the server for the open app (`LiveUpdates` in the webview):
     * a fresh one-minute ticket, signed in as this phone. The server sends this phone's subscription changes over it
     * the moment they happen; the socket only listens.
     * @returns the `wss://` (or `ws://`) address, ticket included
     * @throws ApiError when not paired, offline, or the server refuses (a server before 0.1.26 refuses a phone)
     */
    suspend fun liveSocketUrl(): String = withContext(Dispatchers.IO) {
        val pairing = pairing() ?: throw ApiError("not-paired", 0)
        val ticket = authed { api, token -> api.call("POST", "ticket", JSONObject(), token) }.str("ticket")
            ?: throw ApiError("server-error", 200)
        "${pairing.server.trimEnd('/')}/api/vaults/${pairing.vaultId}/socket?ticket=${Api.query(ticket)}".replaceFirst(Regex("^http"), "ws")
    }

    /**
     * @description Sends the push token to the server (null stops pushes); remembers whether it worked.
     * @param token - FCM's registration token
     */
    suspend fun sendPushToken(token: String?) = withContext(Dispatchers.IO) {
        if (pairing() == null) return@withContext
        try {
            sync.withLock { authed { api, t -> api.call("POST", "push-token", JSONObject().put("token", token ?: JSONObject.NULL), t) } }
            store.update(Store.STATE) { it.put("pushRegistered", token != null).put("pushToken", token ?: JSONObject.NULL) }
        } catch (e: ApiError) {
            Log.w(TAG, "[oxidian-companion] couldn't send the push token (${e.code}); trying again with the next refresh", e)
            store.update(Store.STATE) { it.put("pushRegistered", false).put("pushToken", token ?: JSONObject.NULL) }
        }
        statusChanged()
    }

    // ── After every change ──

    /**
     * @description Tells the webview, then plans reminders from the new local copy, reports them to the server
     * (after a fetch, i.e. the phone is online) and redraws the widgets.
     * @param fetchBegan - when the fetch that brought the change began, by `SystemClock.elapsedRealtime`; null for a
     *   change made here, or a fetch that failed
     */
    private suspend fun afterChange(fetchBegan: Long?) {
        // The screen first: it reads only the local copy, which is ready. Planning reminders (0.3–1.2 s for 1,500
        // events on an emulator) and reporting them (a round trip) used to come before it.
        emit("changed", JSONObject().put("updated", store.readJson(Store.STATE)?.long("lastSync") ?: System.currentTimeMillis()))
        val t0 = System.currentTimeMillis()
        val plan = try {
            ReminderPlanner.replan(appContext)
        } catch (e: Exception) {
            // REPORT: planning failed (a bug); the old alarms stay, and the widgets still redraw.
            Log.e(TAG, "[oxidian-companion] planning reminders failed", e)
            null
        }
        val t1 = System.currentTimeMillis()
        if (fetchBegan != null && plan != null) reportReminders(reminderReport(plan.on, plan.plannedUntil, plan.ruleViews), fetchBegan)
        val t2 = System.currentTimeMillis()
        val state = store.readJson(Store.STATE)
        if (fetchBegan != null && state != null && state.str("pushToken") != null && !state.optBoolean("pushRegistered")) {
            sendPushToken(state.str("pushToken"))
        }
        val t3 = System.currentTimeMillis()
        Widgets.updateAll(appContext)
        val t4 = System.currentTimeMillis()
        Log.i(TAG, "[oxidian-companion] timing: reminders ${t1 - t0} ms, report ${t2 - t1} ms, push token ${t3 - t2} ms, widgets ${t4 - t3} ms")
        statusChanged()
    }

    /**
     * @description Tells the server whether this phone's reminders are on, how far ahead they're planned and which
     * calendar views' rules they include (`reminderReport`), for Obsidian's "only when my phone isn't reminding me".
     * Sent when it changed, and at least every 6 hours.
     * @param fetchBegan - as `afterChange` has it: the report knows of nothing that changed at the server after it
     */
    private suspend fun reportReminders(report: JSONObject, fetchBegan: Long) = withContext(Dispatchers.IO) {
        val state = store.readJson(Store.STATE) ?: JSONObject()
        val last = state.optJSONObject("reminderReport")
        val now = System.currentTimeMillis()
        if (!reportDue(last, report, now)) return@withContext
        store.update(Store.STATE) { it.put("reminderReport", sendingReport(last, report)) }
        try {
            sync.withLock {
                // The time that passed is taken last: after the wait for `sync`, and after signing in.
                authed { api, token -> api.call("POST", "reminder-status", reportBody(report, SystemClock.elapsedRealtime() - fetchBegan), token) }
            }
            val accepted = acceptedReport(sendingReport(last, report), report, now)
            store.update(Store.STATE) { it.put("reminderReport", accepted) }
            // Their rings were kept until the server knew (`planRings`); Obsidian rings them from here on.
            if (handsOver(accepted)) ReminderPlanner.replan(appContext)
        } catch (e: ApiError) {
            Log.w(TAG, "[oxidian-companion] couldn't report reminder status (${e.code}); trying again with the next refresh", e)
        }
    }
}
