package com.uidini.oxidian.companion.vault.install

import com.uidini.oxidian.companion.core.long
import com.uidini.oxidian.companion.core.str
import org.json.JSONObject

/*
	──────────────────────────────
	   Install your vault: the stored state
	──────────────────────────────
	One record (`Store` file `install`) carries the flow from the folder picker to "Vault installed on this phone",
	across the app being closed and the process killed: the job reads it to resume, the screens read it as the
	contract's `InstallState`. Pure, so `InstallStateTest` checks it.

	→ KEY: the join code is kept only SEALED (`KeyVault.seal`) and never crosses the bridge or reaches a log; the
	  seed's header names it by its SHA-256 (`codeHash`), which isn't a secret.
	→ Phases: `idle` (nothing picked) → `confirm` (a folder picked, its size being worked out) → `waiting` (started,
	  waiting for the network chosen) → `running` → `done`; or `failed`, which says why and can be started again.
*/

/** The `Store` file holding the install's state. */
const val INSTALL_STORE = "install"

/** Where the install is. */
enum class InstallPhase(val word: String) {
    IDLE("idle"),
    CONFIRM("confirm"),
    WAITING("waiting"),
    RUNNING("running"),
    DONE("done"),
    FAILED("failed");

    companion object {
        /** @description The phase a word names; idle for anything else. */
        fun of(word: String?): InstallPhase = entries.firstOrNull { it.word == word } ?: IDLE
    }
}

/** How far the files step has got. */
data class FilesProgress(
    val filesDone: Int = 0,
    val filesTotal: Int = 0,
    /** Attachments' bytes only (notes count 0). */
    val bytesDone: Long = 0,
    val bytesTotal: Long = 0,
)

/** How long a code made for "Choose what to keep" stays good for Install without a new check (codes last 24 h). */
const val CODE_FRESH_MS = 12 * 3_600_000L

/** @description The stored `keep` choices; an entry that can't be read is dropped. */
fun keepFrom(array: org.json.JSONArray?): List<ModeSetting> {
    if (array == null) return emptyList()
    return List(array.length()) { array.optJSONObject(it) }.mapNotNull { o ->
        val path = o?.optString("path")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
        val mode = DeviceMode.of(o.optString("mode")) ?: return@mapNotNull null
        ModeSetting(path, mode)
    }
}

/** How long a passed "Confirm it's you" lets Install start without asking again. */
const val RECHECK_MS = 5 * 60_000L

/** The install, as stored. */
data class InstallState(
    val phase: InstallPhase = InstallPhase.IDLE,
    /** The picked folder (a persisted SAF tree address); null before one is picked. */
    val tree: String? = null,
    /** The vault folder's name: inside the picked folder (decided when picked; made in the folder step), or in place its own. */
    val folder: String? = null,
    /** The vault folder's document id once it is made (in place: the picked folder's). */
    val folderId: String? = null,
    /** The picked folder is the vault itself (it was empty when picked, FolderChoice.kt); false for a state stored before. */
    val inPlace: Boolean = false,
    /**
     * The vault folder is the install's own: made by it, or empty when chosen (Presync.kt writes new files there at
     * their final names, with intent lines); false for a state stored before, which keeps the part files.
     */
    val freshFolder: Boolean = false,
    /** What the person chose to keep on this phone ("Choose what to keep", DeviceModes.kt); empty: everything. */
    val keep: List<ModeSetting> = emptyList(),
    /** Days unused before "On demand" files go back to placeholders (join.json `quietDays`); null: the plugin's default. */
    val quietDays: Int? = null,
    /** When the kept code was made (ms): a code made for "Choose what to keep" is used by Install within `CODE_FRESH_MS`. */
    val codeMadeAt: Long? = null,
    /** When "Confirm it's you" last passed for this install (ms): Install asks again past `RECHECK_MS`. */
    val checkedAt: Long? = null,
    /** Where the vault folder is, in words (`Documents/Family`). */
    val location: String? = null,
    /** The vault folder's absolute path, or null when the picked folder isn't on the phone's own storage. */
    val path: String? = null,
    /** The pairing's server origin and vault id when the folder was picked: the install is for that pairing only. */
    val server: String? = null,
    val vault: String? = null,
    /** The network the person chose. */
    val network: NetworkChoice = NetworkChoice.WIFI,
    /** The join code, sealed (`{iv, data}`); null before one is made and after the join file is written. */
    val sealedCode: JSONObject? = null,
    /** SHA-256 hex of the code, for the seed's header. */
    val codeHash: String? = null,
    /** When the seed was started (its header's `made`): a seed in the folder with another is not this install's. */
    val seedMade: Long? = null,
    /** The download's size in bytes, once the snapshot was read; null before. */
    val estimate: Long? = null,
    /** How many attachment files the download brings, worked out with `estimate`; null before (mobile-data's "wait for Wi-Fi" count). */
    val estimateFiles: Int? = null,
    /** Steps done: the folder (and the ready vault's Oxidian in it), the files, the join file. */
    val folderDone: Boolean = false,
    val filesDone: Boolean = false,
    val linkDone: Boolean = false,
    val progress: FilesProgress? = null,
    /** The server has no presync (older than this feature): only the ready vault was written; the plugin downloads the files. */
    val olderServer: Boolean = false,
    /** The vault's Oxidian is older than one that reads the phone's file list (PluginGate.kt): the plugin downloads the files. */
    val oldPlugin: Boolean = false,
    /** The phone hadn't room for the attachments: notes only, the plugin brings the rest. */
    val notesOnly: Boolean = false,
    /** Files left for the plugin to bring (names this storage can't hold, given up, too large). */
    val leftToPlugin: Int = 0,
    /** Why the install stopped, in words for the screen; null unless failed. */
    val error: String? = null,
    /** The person has seen the guide to Obsidian's first-run taps (Open Obsidian then opens the vault directly). */
    val guideSeen: Boolean = false,
    /** The vault was found in another folder than it was installed in (the person moved it), which Obsidian doesn't know yet. */
    val moved: Boolean = false,
    /** How many runs started (a second one resumes). */
    val runs: Int = 0,
) {
    /**
     * @description Whether a code is kept that Install may use without asking again: one made within `CODE_FRESH_MS`
     * (for "Choose what to keep", which needs the vault's file list, so the code and its check, first).
     */
    fun codeReady(now: Long): Boolean = sealedCode != null && codeMadeAt != null && now - codeMadeAt in 0 until CODE_FRESH_MS

    /**
     * @description Whether "Confirm it's you" passed recently enough that Install starts without asking again (the
     * owner: "when the sync starts, re-verify the phone user"); past `RECHECK_MS` Install asks again, a local check
     * only: a kept code is still used, no new one is made.
     */
    fun checkFresh(now: Long): Boolean = checkedAt != null && now - checkedAt in 0 until RECHECK_MS

    /** @description Everything, for the local file. */
    fun toStored(): JSONObject = JSONObject()
        .put("phase", phase.word)
        .putOpt("tree", tree)
        .putOpt("folder", folder)
        .putOpt("folderId", folderId)
        .put("inPlace", inPlace)
        .put("freshFolder", freshFolder)
        .put("keep", org.json.JSONArray(keep.map { JSONObject().put("path", it.path).put("mode", it.mode.word) }))
        .putOpt("quietDays", quietDays)
        .putOpt("codeMadeAt", codeMadeAt)
        .putOpt("checkedAt", checkedAt)
        .putOpt("location", location)
        .putOpt("path", path)
        .putOpt("server", server)
        .putOpt("vault", vault)
        .put("network", network.word)
        .putOpt("code", sealedCode)
        .putOpt("codeHash", codeHash)
        .putOpt("seedMade", seedMade)
        .putOpt("estimate", estimate)
        .putOpt("estimateFiles", estimateFiles)
        .put("folderDone", folderDone)
        .put("filesDone", filesDone)
        .put("linkDone", linkDone)
        .putOpt("progress", progress?.let { JSONObject().put("filesDone", it.filesDone).put("filesTotal", it.filesTotal).put("bytesDone", it.bytesDone).put("bytesTotal", it.bytesTotal) })
        .put("olderServer", olderServer)
        .put("oldPlugin", oldPlugin)
        .put("notesOnly", notesOnly)
        .put("leftToPlugin", leftToPlugin)
        .putOpt("error", error)
        .put("guideSeen", guideSeen)
        .put("moved", moved)
        .put("runs", runs)

    /**
     * @description The contract's `InstallState`. The code itself is never in it.
     * @param obsidian - Obsidian is installed on this phone now
     * @param metered - the phone's network now is metered, or there is none
     * @param vaultName - the vault's name, for a flow not started yet (the pairing's)
     * @param serverReady - the server took this phone's step-up key (true), can't take one (false), or not known (null)
     * @param fitsMobileData - the download fits the mobile-data limits that apply now: "Use mobile data" is the default
     */
    fun toJson(obsidian: Boolean, metered: Boolean, vaultName: String, serverReady: Boolean? = null, fitsMobileData: Boolean = false): JSONObject {
        val running = phase == InstallPhase.RUNNING || phase == InstallPhase.WAITING
        /** A step's word: done, being done (the first not done while running), or still to do. */
        fun step(done: Boolean, first: Boolean): String = when {
            done -> "done"
            running && first -> "active"
            else -> "todo"
        }
        val p = progress
        return JSONObject()
            .put("phase", phase.word)
            .put("vaultName", folder ?: vaultName)
            .put("location", location ?: JSONObject.NULL)
            .put("inPlace", inPlace)
            .put("parent", parentWords(location, folder, inPlace) ?: JSONObject.NULL)
            .put("keep", org.json.JSONArray(keep.map { JSONObject().put("path", it.path).put("mode", it.mode.word) }))
            .put("quietDays", quietDays ?: JSONObject.NULL)
            .put("codeReady", codeReady(System.currentTimeMillis()))
            .put("checkFresh", checkFresh(System.currentTimeMillis()))
            .put("size", estimate ?: JSONObject.NULL)
            .put("metered", metered)
            .put("choices", org.json.JSONArray(confirmChoices(metered, fitsMobileData).map { it.word }))
            .put("network", if (phase == InstallPhase.IDLE || phase == InstallPhase.CONFIRM) JSONObject.NULL else network.word)
            .put("obsidian", obsidian)
            .put(
                "steps",
                JSONObject()
                    .put("obsidian", if (obsidian) "done" else "todo")
                    .put("folder", step(folderDone, true))
                    .put("files", step(filesDone, folderDone))
                    .put("link", step(linkDone, folderDone && filesDone)),
            )
            .put(
                "progress",
                p?.let {
                    JSONObject().put("filesDone", it.filesDone).put("filesTotal", it.filesTotal).put("bytesDone", it.bytesDone).put("bytesTotal", it.bytesTotal)
                        .put("text", progressText(it.filesDone, it.filesTotal, it.bytesDone, it.bytesTotal))
                } ?: JSONObject.NULL,
            )
            .put("olderServer", olderServer)
            .put("serverReady", serverReady ?: JSONObject.NULL)
            .put("oldPlugin", oldPlugin)
            .put("notesOnly", notesOnly)
            .put("leftToPlugin", leftToPlugin)
            .put("error", error ?: JSONObject.NULL)
            .put("guideSeen", guideSeen)
    }

    companion object {
        /** @description Reads the local file; a missing one is a flow not started. */
        fun fromStored(json: JSONObject?): InstallState {
            json ?: return InstallState()
            val progress = json.optJSONObject("progress")?.let {
                FilesProgress(it.optInt("filesDone"), it.optInt("filesTotal"), it.optLong("bytesDone"), it.optLong("bytesTotal"))
            }
            return InstallState(
                phase = InstallPhase.of(json.str("phase")),
                tree = json.str("tree"),
                folder = json.str("folder"),
                folderId = json.str("folderId"),
                inPlace = json.optBoolean("inPlace"),
                freshFolder = json.optBoolean("freshFolder"),
                keep = keepFrom(json.optJSONArray("keep")),
                quietDays = json.long("quietDays")?.toInt(),
                codeMadeAt = json.long("codeMadeAt"),
                checkedAt = json.long("checkedAt"),
                location = json.str("location"),
                path = json.str("path"),
                server = json.str("server"),
                vault = json.str("vault"),
                network = NetworkChoice.of(json.str("network")),
                sealedCode = json.optJSONObject("code"),
                codeHash = json.str("codeHash"),
                seedMade = json.long("seedMade"),
                estimate = json.long("estimate"),
                estimateFiles = json.long("estimateFiles")?.toInt(),
                folderDone = json.optBoolean("folderDone"),
                filesDone = json.optBoolean("filesDone"),
                linkDone = json.optBoolean("linkDone"),
                progress = progress,
                olderServer = json.optBoolean("olderServer"),
                oldPlugin = json.optBoolean("oldPlugin"),
                notesOnly = json.optBoolean("notesOnly"),
                leftToPlugin = json.optInt("leftToPlugin"),
                error = json.str("error"),
                guideSeen = json.optBoolean("guideSeen"),
                moved = json.optBoolean("moved"),
                runs = json.optInt("runs"),
            )
        }
    }
}
