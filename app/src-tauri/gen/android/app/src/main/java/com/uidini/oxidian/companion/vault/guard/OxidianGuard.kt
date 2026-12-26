package com.uidini.oxidian.companion.vault.guard

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.util.Log
import com.uidini.oxidian.companion.BuildConfig
import com.uidini.oxidian.companion.core.Api
import com.uidini.oxidian.companion.core.ApiError
import com.uidini.oxidian.companion.core.CompanionException
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.Store
import com.uidini.oxidian.companion.core.long
import com.uidini.oxidian.companion.core.str
import com.uidini.oxidian.companion.mobiledata.MobileData
import com.uidini.oxidian.companion.mobiledata.NetworkState
import com.uidini.oxidian.companion.mobiledata.installFitsMobileData
import com.uidini.oxidian.companion.update.Updater
import com.uidini.oxidian.companion.vault.EXTERNAL_STORAGE_AUTHORITY
import com.uidini.oxidian.companion.vault.KnownVault
import com.uidini.oxidian.companion.vault.install.InstallFlow
import com.uidini.oxidian.companion.vault.install.InstallNotices
import com.uidini.oxidian.companion.vault.install.InstallPhase
import com.uidini.oxidian.companion.vault.primaryDocumentId
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock

/*
	──────────────────────────────
	   Looking after Oxidian in the phone's vault
	──────────────────────────────
	Oxidian can't mend itself once its files are gone: Obsidian no longer loads it. This app still runs, so it looks at
	the vault's Oxidian when it starts, when the person comes back to it, and with the 15-minute refresh; it keeps the
	last good copy, puts Oxidian back when it breaks, and says so (GuardDecisions.kt decides, FolderGuard.kt does it).

	→ WHY: on 2026-12-20 a vault this app installed lost Oxidian's main.js and manifest.json: Oxidian's own sync had
	  renamed them away as conflict copies, and nothing on the phone could bring them back.
	→ KEY: what is kept lives in its own store (`oxidian-guard`), not `Core.store`: unpairing clears that one, and the
	  vault stays on the phone.
	→ A vault folder the app may only read (linked by app 0.2.x) is looked at too; putting Oxidian back then needs the
	  folder picked again, which the start screen's card asks for.
*/
object OxidianGuard {
    private const val TAG = "OxidianCompanion"

    /** The store's one file: each folder's record, the copy's index, and what the person closed. */
    private const val STATE = "guard"

    /** No file of Oxidian's is near this. */
    private const val MAX_FILE = 64L * 1024 * 1024

    /** How long a tapped Repair waits for a check under way, which may be downloading Oxidian. */
    private const val REPAIR_WAIT_S = 120L

    /** One check or repair at a time. */
    private val lock = ReentrantLock()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** The second look a check in the open app waits for. */
    @Volatile
    private var secondLook: Job? = null

    @Volatile
    private var opened: Store? = null

    private fun store(context: Context): Store = opened ?: Store(File(context.filesDir, "oxidian-guard")).also { opened = it }

    /** A vault folder the app can read. */
    private class Guarded(
        val tree: Uri,
        val root: String,
        /** Where it is, in words. */
        val location: String,
        val writable: Boolean,
    ) {
        /** Names the folder itself, whichever tree reaches it. */
        val key: String get() = "${tree.authority}|$root"
    }

    /**
     * @description The vault folders on this phone the app can read: the linked one and the installed one, one each, by
     * the tree that may write where there is one. The folder an install is writing now is left to the install, and one
     * the vault isn't in any more is nobody's: Oxidian put there would be Oxidian in an empty folder.
     */
    private fun folders(context: Context): List<Guarded> {
        val grants = context.contentResolver.persistedUriPermissions.filter { it.isReadPermission }.associate { it.uri.toString() to it.isWritePermission }
        val install = InstallFlow.load()
        val linked = Core.vaultSetup().linked
        val gone = KnownVault.gone(context)
        val all = listOfNotNull(
            linked?.takeUnless { gone.linked }?.let { Triple(it.tree, it.root, it.location) },
            install.folderId?.takeIf { install.phase == InstallPhase.DONE && !gone.installed }?.let { id -> install.tree?.let { Triple(it, id, install.location ?: install.folder.orEmpty()) } },
        ).mapNotNull { (tree, root, location) -> grants[tree]?.let { Guarded(Uri.parse(tree), root, location, it) } }
        val underway = install.phase == InstallPhase.WAITING || install.phase == InstallPhase.RUNNING
        return all.filterNot { underway && it.root == install.folderId }.sortedByDescending { it.writable }.distinctBy { it.key }
    }

    /** @description The stored record of a folder, or null. */
    private fun recordOf(state: JSONObject, key: String): FolderRecord? = FolderRecord.fromStored(state.optJSONObject("folders")?.optJSONObject(key))

    /** @description Changes one folder's record in the store (`change` gets the one there now). */
    private fun updateRecord(context: Context, key: String, change: (FolderRecord?) -> FolderRecord?) {
        store(context).update(STATE) { state ->
            val folders = state.optJSONObject("folders") ?: JSONObject().also { state.put("folders", it) }
            change(recordOf(state, key))?.let { folders.put(key, it.toStored()) } ?: folders.remove(key)
        }
    }

    private fun guard(context: Context): FolderGuard {
        val store = store(context)
        val copy = KeptCopy(
            File(context.filesDir, "oxidian-copy"),
            load = { store.readJson(STATE)?.optJSONObject("copy") },
            save = { index -> store.update(STATE) { it.put("copy", index) } },
        )
        return FolderGuard(copy, GitHubReleases(context), StoredLists(store), System::currentTimeMillis, { what, e -> Log.e(TAG, "[oxidian-companion] $what", e) })
    }

    /** The old plugin lists, in the guard's own store (atomic, so one is kept whole or not at all). */
    private class StoredLists(private val store: Store) : ListJournal {
        override fun old(key: String): String? = store.readJson(STATE)?.optJSONObject("lists")?.str(key)

        override fun keep(key: String, text: String) {
            store.update(STATE) { state -> state.put("lists", (state.optJSONObject("lists") ?: JSONObject()).put(key, text)) }
        }

        override fun done(key: String) {
            store.updateIf(STATE) { it.optJSONObject("lists")?.remove(key) != null }
        }
    }

    // ── Checking ──

    /**
     * @description Looks at every vault folder and does what is due (a boundary: never throws; it logs, and the next
     * trigger looks again). Does nothing while another check or a repair is going on.
     */
    fun check(context: Context) {
        if (!lock.tryLock()) return
        try {
            val before = json(context).toString()
            var again = false
            for (folder in folders(context)) again = checkFolder(context, folder) || again
            if (json(context).toString() != before) Core.statusChanged()
            if (again) lookAgain(context)
        } catch (e: Exception) {
            // REPORT: a boundary; the vault stays as it is until the next trigger.
            Log.e(TAG, "[oxidian-companion] looking after Oxidian in the vault failed", e)
        } finally {
            File(context.cacheDir, DOWNLOADS).deleteRecursively()
            lock.unlock()
        }
    }

    /** @description Checks one folder. @returns whether it waits for a second look */
    private fun checkFolder(context: Context, folder: Guarded): Boolean {
        val state = store(context).readJson(STATE) ?: JSONObject()
        val checked = try {
            guard(context).check(folder.files(context), folder.key, recordOf(state, folder.key), folder.writable, InstallNotices.appInFront())
        } catch (e: Exception) {
            // REPORT: nothing is known of this folder now, so nothing is said of it either; the other folder is still checked.
            Log.e(TAG, "[oxidian-companion] couldn't look at Oxidian in a vault folder", e)
            updateRecord(context, folder.key) { it?.copy(help = false) }
            return false
        }
        // A card closed while the check ran stays closed.
        updateRecord(context, folder.key) { now -> checked.record?.let { it.copy(hidden = it.look.problem != null && (it.hidden || now?.hidden == true)) } }
        if (checked.repaired) {
            Log.w(TAG, "[oxidian-companion] Oxidian was broken in the vault and was put back")
            repairedIn(context, folder)
            GuardNotice.repaired(context)
        }
        return checked.again
    }

    /** @description Looks again once the second look may act, while the person is in the app; else the refresh does. */
    private fun lookAgain(context: Context) {
        if (!InstallNotices.appInFront() || secondLook?.isActive == true) return
        secondLook = scope.launch {
            delay(SETTLE_IN_FRONT_MS + 1_000)
            // Cleared first: the check may need to wait for another look itself.
            secondLook = null
            if (InstallNotices.appInFront()) check(context)
        }
    }

    private fun Guarded.files(context: Context) = PluginFolder(SafStorage(context, tree), root)

    private fun repairedIn(context: Context, folder: Guarded) {
        store(context).update(STATE) { it.put("repaired", folder.location) }
    }

    // ── What the screens show ──

    /** @description Contract `OxidianCare`, from what is stored: no vault folder is read. */
    fun json(context: Context): JSONObject {
        val state = store(context).readJson(STATE) ?: JSONObject()
        val folders = folders(context)
        val asking = askingAbout(state, folders)
        val setup = Core.vaultSetup()
        return careOf(
            asking = asking?.let { folder -> recordOf(state, folder.key)?.let { Asking(folder.location, folder.writable, it) } },
            repairedAt = state.str("repaired"),
            vaultHere = Core.pairing() != null && (setup.installed != null || setup.linked != null) && KnownVault.goneFrom(context) == null,
            guarded = folders.any { it.writable },
            offerHidden = state.optBoolean("offerHidden"),
        ).toJson()
    }

    /** @description The folder the "missing" card is about, or null. */
    private fun askingAbout(state: JSONObject, folders: List<Guarded>): Guarded? =
        folders.firstOrNull { folder -> recordOf(state, folder.key)?.let { it.help && !it.hidden } == true }

    /**
     * @description The person closed a card or the offer.
     * @param what - `missing`, `repaired` or `offer`
     * @throws CompanionException `bad-request` for anything else
     */
    fun dismiss(context: Context, what: String) {
        when (what) {
            "missing" -> askingAbout(store(context).readJson(STATE) ?: JSONObject(), folders(context))?.let { folder -> updateRecord(context, folder.key) { it?.copy(hidden = true) } }
            "repaired" -> store(context).update(STATE) { it.remove("repaired") }
            "offer" -> store(context).update(STATE) { it.put("offerHidden", true) }
            else -> throw CompanionException("bad-request", "`dismissOxidian` needs missing, repaired or offer.")
        }
        Core.statusChanged()
    }

    /** @description The person unlinked the vault: what was said and asked about it goes, so a new one starts afresh. */
    fun vaultForgotten(context: Context) {
        store(context).update(STATE) { state ->
            for (key in listOf("folders", "repaired", "offerHidden")) state.remove(key)
        }
    }

    // ── Repair ──

    /** @description Where the folder picker opens for a repair; null when the app may write to the folder already. */
    fun folderToPick(context: Context): Uri? {
        val asking = askingAbout(store(context).readJson(STATE) ?: JSONObject(), folders(context)) ?: return null
        return if (asking.writable) null else DocumentsContract.buildDocumentUri(asking.tree.authority, asking.root)
    }

    /**
     * @description The person picked the vault's folder for a repair: keeps the permission to write there (as linking a
     * vault does, `Core.linkVault`), then repairs.
     * @throws CompanionException `other-folder` (not the folder the card is about), `vault-write` (Android gave no
     *   permission to write), `Core.linkVault`'s refusals, or `repair`'s
     */
    suspend fun repairPicked(context: Context, tree: Uri): Asked {
        val asking = askingAbout(store(context).readJson(STATE) ?: JSONObject(), folders(context))
        if (asking != null && !sameFolder(tree.authority, DocumentsContract.getTreeDocumentId(tree), asking.tree.authority, asking.root)) {
            throw CompanionException("other-folder", "That’s another folder. Your vault is in ${asking.location}: pick that folder. To start over in a new one, unlink the vault first, in Settings → Vault and sync.")
        }
        Core.linkVault(tree, known = asking != null)
        return repair(context)
    }

    /**
     * @description Puts Oxidian back in the folder the card is about, and switches it on in Obsidian's plugin list.
     * @throws CompanionException `busy`, `vault-write`, `offline`, or why Oxidian couldn't be had
     */
    fun repair(context: Context): Asked {
        // Coming back from the folder picker also starts a check, which may already be putting Oxidian back: waited for.
        if (!lock.tryLock(REPAIR_WAIT_S, TimeUnit.SECONDS)) throw CompanionException("busy", "The app is looking at Oxidian in your vault right now. Try again in a moment.")
        try {
            val state = store(context).readJson(STATE) ?: JSONObject()
            val all = folders(context)
            val folder = askingAbout(state, all) ?: all.firstOrNull { it.writable } ?: throw notWritable(null)
            if (!folder.writable) throw notWritable(null)
            val (asked, record) = try {
                guard(context).repairAsked(folder.files(context), folder.key, recordOf(state, folder.key))
            } catch (e: IOException) {
                throw notWritable(e)
            } catch (e: SecurityException) {
                throw notWritable(e)
            }
            updateRecord(context, folder.key) { record }
            if (asked == Asked.REPAIRED) repairedIn(context, folder)
            // The check just before did it: the same to the person who tapped Repair.
            return if (asked == Asked.FINE && state.has("repaired")) Asked.REPAIRED else asked
        } finally {
            File(context.cacheDir, DOWNLOADS).deleteRecursively()
            lock.unlock()
            Core.statusChanged()
        }
    }

    private fun notWritable(e: Exception?) =
        CompanionException("vault-write", "The app couldn’t write Oxidian into your vault. Check that the phone has room, then try again.", e)

    // ── The latest release ──

    /** The cache folder a release is downloaded into, emptied after every use. */
    private const val DOWNLOADS = "oxidian-release"

    /** Oxidian's newest release on GitHub: every file checked against its digest, and the whole against the vault's server. */
    private class GitHubReleases(private val context: Context) : ReleaseSource {
        override fun newest(): PluginRelease = online {
            val answer = Updater.fetchText("${BuildConfig.UPDATE_API.trimEnd('/')}/repos/$PLUGIN_REPO/releases/latest", api = true)
            answer?.let { parsePluginRelease(JSONObject(it), BuildConfig.UPDATE_DOWNLOADS) }
                ?: throw CompanionException("bad-release", "The newest release on GitHub isn’t a whole Oxidian. Try again later.")
        }

        override fun fetch(release: PluginRelease, asked: Boolean): Map<String, File> = online {
            val server = Core.pairing()?.server ?: Core.vaultSetup().installed?.server?.takeIf { it.isNotEmpty() }
                ?: throw CompanionException("not-paired", "Pair the app with your vault first.")
            if (!asked && !mayDownload(context, release.bytes)) throw CompanionException("wifi", "Oxidian is downloaded again on Wi-Fi.")
            val protocol = Api.request("GET", "${server.trimEnd('/')}/api/health").long("protocol") ?: throw IOException("The server didn't say which protocol it speaks.")

            val dir = File(context.cacheDir, DOWNLOADS).apply { deleteRecursively(); mkdirs() }
            val files = fetchRelease(release, dir) { url, into -> Updater.downloadTo(url, into, MAX_FILE) { _, _ -> } }
            releaseRefusal(files.getValue(MANIFEST_FILE).readText(), release.version, protocol)?.let { throw CompanionException("bad-release", it) }
            files
        }

        /** @description Runs a request; one that can't be made, or answers nonsense, is `offline`. */
        private fun <T> online(request: () -> T): T = try {
            request()
        } catch (e: IOException) {
            throw offline(e)
        } catch (e: ApiError) {
            throw offline(e)
        } catch (e: JSONException) {
            throw offline(e)
        }
    }

    private fun offline(e: Exception) = CompanionException("offline", "Oxidian couldn’t be downloaded. Check the connection and try again.", e)

    /** @description Whether a download nobody waits for fits the network: any Wi-Fi, or within the mobile-data limits. */
    private fun mayDownload(context: Context, bytes: Long): Boolean {
        val network = MobileData.network(context) ?: return false
        return !network.metered || installFitsMobileData(MobileData.stored().limitsFor(network.roaming), bytes, 1)
    }

    /** @description Where the picker opens for the offer in Settings: the vault's own folder when it is known, else Documents. */
    fun vaultFolderUri(): Uri {
        val setup = Core.vaultSetup()
        setup.linked?.let { return DocumentsContract.buildDocumentUri(Uri.parse(it.tree).authority, it.root) }
        return DocumentsContract.buildDocumentUri(EXTERNAL_STORAGE_AUTHORITY, setup.installed?.path?.let(::primaryDocumentId) ?: "primary:Documents")
    }
}
