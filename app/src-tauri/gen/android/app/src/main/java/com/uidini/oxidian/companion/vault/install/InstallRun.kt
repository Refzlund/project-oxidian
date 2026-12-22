package com.uidini.oxidian.companion.vault.install

import android.content.Context
import android.net.Uri
import android.os.StatFs
import android.provider.DocumentsContract
import android.util.Log
import com.uidini.oxidian.companion.core.ApiError
import com.uidini.oxidian.companion.core.CompanionException
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.joinTarget
import com.uidini.oxidian.companion.core.serverOrigin
import com.uidini.oxidian.companion.vault.DocumentTree
import com.uidini.oxidian.companion.vault.VaultInstaller
import com.uidini.oxidian.companion.vault.folderLocation
import com.uidini.oxidian.companion.vault.freeFolderName
import com.uidini.oxidian.companion.vault.primaryStoragePath
import com.uidini.oxidian.companion.vault.vaultLocation
import java.io.IOException

/*
	──────────────────────────────
	   Install your vault: one run of the job
	──────────────────────────────
	What the job does each time it runs (InstallJobs.kt), from wherever the stored state says it got to:
	  a. (Obsidian is the person's: Google Play, watched by ObsidianWatch.)
	  b. "Creating folder": the vault folder in the picked folder, and the ready vault's Oxidian in it (ReadyVault.kt);
	  c. "Syncing files": the files the phone keeps (Presync.kt), resumable;
	  d. "Linking Oxidian to your vault": the join file, then the vault is recorded as the phone's own (Core).

	→ KEY: an older server (no step-up keys, or no presync routes) gets today's install: the ready vault and its join
	  file (with the join link's code, `VaultSetup.pending`, when the server made none), and the plugin downloads the
	  files.
	→ KEY: the files come down only when the vault's Oxidian reads the phone's version-2 file list (PluginGate.kt); an
	  older one gets the ready vault alone too, so it never meets the downloaded files as strangers.
	→ KEY: no connection, the server's own trouble or the job being stopped (Wi-Fi gone) is RETRY: the job runs again
	  when the network is back and resumes. Anything the person must act on is FAILED, said in their words.
	→ KEY: the job never makes a code (that needs the identity check's signature, core/StepUpKey.kt): one that runs out
	  while the install waits (409 `invite-used`) fails it with "Try again", which checks and makes a new one. The join
	  file isn't written until the end, and the next run's seed names the new code.
*/

/** How a run ended, for the job. */
enum class RunOutcome {
    /** Installed (or nothing was waiting to run). */
    DONE,

    /** Run again when the network allows: nothing the person must do. */
    RETRY,

    /** Stopped; the state says why. */
    FAILED,
}

/**
 * @description Whether a run's end is a pause, run again when the network allows (the job was stopped, no connection,
 * the server's own trouble), rather than a stop the person must act on.
 */
fun pausesRun(e: Exception, cancelled: Boolean): Boolean =
    cancelled || e is InstallOffline || (e is ApiError && e.retryable) || (e is CompanionException && e.code == "offline")

/** @description A refusal from the server that stopped a run, in the person's words. */
fun refusalWords(e: ApiError): String = when (e.code) {
    "revoked" -> "This phone was removed from the vault. Pair the app again, then install the vault."
    "unauthorized", "not-paired" -> "The app isn’t signed in to the vault any more. Pair it again, then install the vault."
    "forbidden" -> "The server didn’t let this phone download the vault."
    "invite-used" -> "The install waited so long that its code for the vault ran out. Tap Try again to make a new one."
    else -> "The server refused the install (${e.code}). Try again later."
}

/** A run that can't go on until the person acts, with the words for the screen. */
private class Stop(message: String, cause: Throwable? = null) : Exception(message, cause)

/** One run of the install. */
object InstallRun {
    private const val TAG = "OxidianCompanion"

    /**
     * @description Runs the install from where it got to. Blocking inside: the job calls it on Dispatchers.IO.
     * @param cancelled - whether the job was stopped (checked between steps and inside downloads)
     * @param onState - the state after each change and about twice a second while files come down
     */
    suspend fun run(context: Context, cancelled: () -> Boolean, onState: (InstallState) -> Unit): RunOutcome {
        Core.init(context)
        val start = InstallFlow.load()
        if (start.phase != InstallPhase.WAITING && start.phase != InstallPhase.RUNNING) return RunOutcome.DONE
        val begun = InstallFlow.update(context) {
            if (it.phase == InstallPhase.WAITING || it.phase == InstallPhase.RUNNING) it.copy(phase = InstallPhase.RUNNING, runs = it.runs + 1, error = null) else it
        }.also(onState)
        if (begun.phase != InstallPhase.RUNNING) return RunOutcome.DONE
        // Only a running install changes: "Cancel install" or an unpair may have ended it under this run, which must
        // not write its steps (or a pause) back over that.
        val set = { change: (InstallState) -> InstallState ->
            InstallFlow.update(context) { if (it.phase == InstallPhase.RUNNING) change(it) else it }.also(onState)
        }
        return try {
            install(context, cancelled, set)
            val done = set { it.copy(phase = InstallPhase.DONE, sealedCode = null, linkDone = true) }
            if (done.phase == InstallPhase.DONE && !InstallNotices.appInFront()) InstallNotices.finished(context, done)
            RunOutcome.DONE
        } catch (e: Exception) {
            ended(context, e, cancelled, set)
        }
    }

    /** @description Sorts a run's end: retry later, or failed with the person's words (told by notification when the app is closed). */
    private fun ended(context: Context, e: Exception, cancelled: () -> Boolean, set: ((InstallState) -> InstallState) -> InstallState): RunOutcome {
        if (pausesRun(e, cancelled())) {
            // RECOVER: the job runs again when the network is back, resuming where this one stopped.
            Log.w(TAG, "[oxidian-companion] the vault install paused; it goes on when the connection allows", e)
            set { it.copy(phase = InstallPhase.WAITING) }
            return RunOutcome.RETRY
        }
        val words = when (e) {
            is Stop -> e.message
            is CompanionException -> e.message
            is ApiError -> refusalWords(e)
            is SecurityException, is IOException, is IllegalStateException, is IllegalArgumentException ->
                "The app couldn’t write into the vault’s folder. Choose the folder again, in Documents say, and try again."
            else -> null
        } ?: "Installing the vault failed. Try again."
        // REPORT: the screen shows the words; the log keeps the cause (never a code or an address).
        Log.e(TAG, "[oxidian-companion] the vault install stopped", e)
        val failed = set { it.copy(phase = InstallPhase.FAILED, error = words) }
        if (failed.phase == InstallPhase.FAILED && !InstallNotices.appInFront()) InstallNotices.finished(context, failed)
        return RunOutcome.FAILED
    }


    /** @description The steps, each skipped when the state says it is done. */
    private suspend fun install(context: Context, cancelled: () -> Boolean, set: ((InstallState) -> InstallState) -> InstallState) {
        var state = InstallFlow.load()
        val pairing = Core.pairing() ?: throw Stop("The app isn’t paired with the vault any more. Pair it again, then install the vault.")
        val server = serverOrigin(pairing.server) ?: throw Stop("The app’s server address can’t be read. Pair it again.")
        if (server != state.server || pairing.vaultId != state.vault) throw Stop("The app is paired with another vault now. Choose the folder again to install that one.")
        val tree = Uri.parse(state.tree ?: throw Stop("Choose where to put the vault first."))
        val writable = context.contentResolver.persistedUriPermissions.any { it.uri == tree && it.isWritePermission }
        if (!writable) throw Stop("The app may no longer write to the folder you chose. Choose it again.")
        val docs = DocumentTree(context.contentResolver, tree)
        val api = PresyncApi(pairing)

        // The install's own code (made at Install, after the check); on an older server, the join link's.
        val code = InstallFlow.keptCode() ?: (if (state.olderServer) InstallFlow.pendingCode() else null) ?: throw Stop(
            if (state.olderServer) "This server can’t install the vault from the phone yet. Ask whoever runs it to update it, or open a new join link on this phone."
            else "The code for the vault is gone. Tap Try again to make a new one.",
        )
        var files: List<FileMeta>? = null
        if (!state.olderServer && !state.filesDone) {
            files = try {
                api.snapshot(code)
            } catch (e: OlderServer) {
                state = set { it.copy(olderServer = true) }
                null
            }
        }
        if (cancelled()) throw InstallOffline()

        // b. The folder, and the ready vault's Oxidian in it.
        val folderId = folder(docs, tree, set)
        state = InstallFlow.load()
        val index = VaultIndex(docs, folderId)
        if (!state.folderDone) {
            index.load()
            val link = joinTarget(server, pairing.vaultId, code, state.folder) ?: throw Stop("The code for the vault can’t be used. Try again.")
            ReadyVault.write(context, index, link)
            state = set { it.copy(folderDone = true) }
        }
        if (cancelled()) throw InstallOffline()

        // Before any file comes down: only an Oxidian that reads the version-2 seed gets them (PluginGate.kt).
        if (!state.filesDone && files != null && !mayDownload(files, api, code, docs, index)) {
            // RECOVER: the ready vault alone, as with an older server; Oxidian downloads the files itself.
            Log.w(TAG, "[oxidian-companion] the vault's Oxidian is older than one that reads the phone's file list; it downloads the files itself")
            state = set { it.copy(oldPlugin = true) }
            files = null
        }

        // c. The files.
        if (!state.filesDone && files != null) {
            val made = state.seedMade ?: System.currentTimeMillis().also { now -> set { it.copy(seedMade = now) } }
            // From the code itself, never a stored copy: the seed and the join file must name the same one.
            val hash = sha256Hex(code.toByteArray(Charsets.UTF_8))
            val presync = Presync(docs, index, api, { code }, freeBytes(context, state.path), cancelled, state.keep, state.freshFolder)
            val report = presync.run(files, SeedHeader(server, pairing.vaultId, hash, made), resumes = state.seedMade != null) { progress ->
                set { it.copy(progress = progress) }
            }
            state = set { it.copy(filesDone = true, progress = report.progress, leftToPlugin = report.leftToPlugin, notesOnly = report.notesOnly) }
        } else if (!state.filesDone) {
            // An older server: the plugin downloads every file when Obsidian opens the vault.
            state = set { it.copy(filesDone = true) }
        }
        if (cancelled()) throw InstallOffline()

        // d. The join file, then the vault is the phone's own. Both name the code made last.
        // A cancel or an unpair can reach a run after its last `cancelled()` check: the join file and the recording
        // each check again first, and stop without writing (read as a pause, which `set` then ignores: the install is no longer running).
        if (!InstallFlow.mayFinish(pairing.deviceId)) throw InstallOffline()
        index.load()
        alignSeed(docs, index, code)
        writeJoinFile(docs, index, joinFileBytes(server, pairing.vaultId, code, state.folder ?: "Vault", state.keep, state.quietDays), code)
        val folder = docs.displayName(folderId) ?: state.folder ?: "Vault"
        val written = VaultInstaller.Written(folder, folderId, state.location ?: folder, state.path)
        if (!InstallFlow.mayFinish(pairing.deviceId)) throw InstallOffline()
        Core.recordInstalledVault(tree, written, server, pairing.vaultId)
        // The permission to WRITE the folder is kept too: the app writes its own files into the installed vault
        // (`.oxidian/mobile-data.json`, `.oxidian/network.json`). A cancel, an unpair or another folder picked gives it back.
    }

    /**
     * @description Makes the seed's header name `code` when it names another (a "Try again" made a new code after the
     * files were down): the plugin imports the seed only when the header names the code it joined with.
     */
    private fun alignSeed(docs: DocumentTree, index: VaultIndex, code: String) {
        val read = SeedFile(docs, index, SeedHeader("", "", "", 0)).read() ?: return
        val header = read.header ?: return
        if (!seedNeedsRename(header, code)) return
        SeedFile(docs, index, header.copy(code = sha256Hex(code.toByteArray(Charsets.UTF_8)))).start(read.lines)
    }

    /**
     * @description Writes the join file, replacing one an earlier run wrote with another code (it never joined: the
     * install wasn't done), and leaving one with this code as it is.
     */
    private fun writeJoinFile(docs: DocumentTree, index: VaultIndex, bytes: ByteArray, code: String) {
        index[JOIN_FILE]?.let { entry ->
            if (joinFileCode(docs.read(entry.id).use { readUpTo(it, 1 shl 16) }) == code) return
            docs.delete(entry.id)
            index.remove(JOIN_FILE)
        }
        if (!index.placeNew(JOIN_FILE, bytes)) throw Stop("The join file couldn’t be written. Try again.")
    }

    /**
     * @description Whether the Oxidian on disk when Obsidian first starts the vault reads a version-2 seed
     * (`seedAllowed`): the ready vault's manifest, read from the folder; only without one, the synced copy's.
     * @throws ApiError when the synced manifest can't be fetched (offline: the run is tried again)
     */
    private fun mayDownload(files: List<FileMeta>, api: PresyncApi, code: String, docs: DocumentTree, index: VaultIndex): Boolean {
        index.load()
        val ready = index[OWN_MANIFEST]?.takeIf { !it.isFolder }
        val readyVersion = ready?.let { entry -> manifestVersion(docs.read(entry.id).use { readUpTo(it, 1 shl 20) }) }
        // The synced copy only matters when the ready vault has none: then it comes down and is the one that runs.
        val syncedVersion = if (ready == null) syncedManifest(files)?.let { manifestVersion(api.blobBytes(code, it)) } else null
        return seedAllowed(ready != null, readyVersion, syncedVersion)
    }

    /**
     * @description The vault folder: the one made by an earlier run, else made now under a free name (another may have
     * taken the name picked since), and its place recorded.
     * @returns its document id
     */
    private fun folder(docs: DocumentTree, tree: Uri, set: ((InstallState) -> InstallState) -> InstallState): String {
        val state = InstallFlow.load()
        val known = state.folderId?.takeIf { id -> docs.stat(id)?.isFolder == true }
        val rootId = DocumentsContract.getTreeDocumentId(tree)
        // Only read when it matters: a folder inside the picked one.
        val here = if (known == null && !state.inPlace) docs.children(rootId).associateBy { it.name.lowercase() } else emptyMap()
        val base = state.folder ?: "Vault"
        val name = if (known == null && !state.inPlace) {
            freeFolderName(base, { n -> here[n.lowercase()]?.let { !it.isFolder || docs.children(it.id).isNotEmpty() } ?: false })
                ?: throw Stop("Every name like “$base” is taken in that folder. Choose another folder.")
        } else {
            base
        }
        val id = when (folderStep(known != null, state.inPlace, here[name.lowercase()] != null)) {
            FolderStep.REUSE -> return known!!
            FolderStep.IN_PLACE -> {
                // The picked folder is the vault (FolderChoice.kt): no folder is made, and its own name is the vault's.
                if (docs.stat(rootId)?.isFolder != true) throw Stop("The app can’t find the folder you chose any more. Choose it again.")
                val own = docs.displayName(rootId) ?: base
                set {
                    it.copy(
                        folderId = rootId,
                        folder = own,
                        location = folderLocation(tree.authority, rootId, own),
                        path = primaryStoragePath(tree.authority, rootId),
                        folderDone = false,
                        seedMade = null,
                        freshFolder = true,
                    )
                }
                return rootId
            }
            // An empty folder of that name is used as it is (the person may have made it for the vault).
            FolderStep.USE_EMPTY -> here.getValue(name.lowercase()).id
            FolderStep.MAKE -> docs.createFolder(rootId, name)
        }
        val stored = docs.displayName(id) ?: name
        set {
            it.copy(
                folderId = id,
                folder = stored,
                location = vaultLocation(tree.authority, rootId, stored),
                path = primaryStoragePath(tree.authority, rootId)?.let { p -> "$p/$stored" },
                // A new folder: nothing of an earlier run's is in it.
                folderDone = false,
                seedMade = null,
                freshFolder = true,
            )
        }
        return id
    }

    /** @description Free bytes where the vault is, when it is on the phone's own storage (the app's own folder there tells); else unknown. */
    private fun freeBytes(context: Context, path: String?): Long? {
        if (path == null) return null
        val own = context.getExternalFilesDir(null) ?: return null
        return try {
            StatFs(own.path).availableBytes
        } catch (e: IllegalArgumentException) {
            // RECOVER: unknown room: everything is tried, and a file that doesn't fit is given up to the plugin.
            null
        }
    }
}
