package com.uidini.oxidian.companion.vault

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.storage.StorageManager
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.util.Log
import com.uidini.oxidian.companion.core.CompanionException
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.InstalledVault
import com.uidini.oxidian.companion.core.VaultSetup
import com.uidini.oxidian.companion.core.serverOrigin
import com.uidini.oxidian.companion.vault.install.InstallFlow
import com.uidini.oxidian.companion.vault.install.InstallPhase
import java.io.File

/**
 * Looks whether the vault is still in the folders the app knows (VaultPresence.kt decides what that means): the one it
 * was installed into, and the one linked for note texts.
 *
 * → A folder is looked into with the permission the person gave for it; without one (they unlinked it in an older app),
 *   by its path, which Android 11 and later let any app do for whether something is there. Otherwise nothing is known.
 */
object KnownVault {
    private const val TAG = "OxidianCompanion"

    /**
     * How long a look is reused: the status is asked for many times in a row. Coming back to the app looks again, as does
     * whatever is about to open or write the vault.
     */
    private const val LOOK_MS = 30_000L

    private class Look(val gone: VaultGone, val at: Long)

    private val lock = Any()
    private var last: Look? = null

    /** Which look counts: `forget` moves it on, so a look under way then keeps nothing. */
    private var round = 0

    /** @description Forgets the last look (a folder was linked, installed or unlinked, or may have been deleted). */
    fun forget() = synchronized(lock) {
        last = null
        round++
    }

    /**
     * @description The known folders the vault is gone from.
     * @param fresh - look again now, rather than use a look of moments ago
     */
    fun gone(context: Context, fresh: Boolean = false): VaultGone {
        val now = System.currentTimeMillis()
        val mine = synchronized(lock) {
            last?.takeIf { !fresh && now - it.at in 0 until LOOK_MS }?.let { return it.gone }
            round
        }
        val setup = Core.vaultSetup()
        val install = InstallFlow.load().takeIf { it.phase == InstallPhase.DONE }
        val installed = setup.installed?.let { vault ->
            // The permission for the installed folder is the install's, or the link's when that is the same folder.
            val trees = listOfNotNull(
                install?.takeIf { it.path == vault.path && it.location == vault.location }?.let { state -> state.tree?.let { t -> state.folderId?.let { t to it } } },
                setup.linked?.takeIf { it.location == vault.location }?.let { it.tree to it.root },
            )
            look(context, trees, vault.path)
        }
        // One folder, looked at once.
        val linked = if (installed != null && setup.linked?.location == setup.installed.location) installed
        else setup.linked?.let { look(context, listOf(it.tree to it.root), primaryStoragePath(Uri.parse(it.tree).authority, it.root)) }
        val gone = VaultGone(installed == Presence.GONE, linked == Presence.GONE)
        synchronized(lock) { if (round == mine) last = Look(gone, now) }
        return gone
    }

    /** @description Where the vault was when it is in none of the known folders any more; null otherwise. */
    fun goneFrom(context: Context, fresh: Boolean = false): String? {
        val setup = Core.vaultSetup()
        return gone(context, fresh).from(setup.installed, setup.linked)
    }

    /**
     * @description Why the vault mustn't be opened in Obsidian now; null when it may. Either it is gone, so Obsidian would
     * open an empty vault where it was (from the folders the app knows, or from the one unlinked last when it knows none),
     * or it is being installed and would open half there, or Obsidian wasn't shown its folder yet and would open another.
     */
    fun openProblem(context: Context, fresh: Boolean = false): CompanionException? {
        val setup = Core.vaultSetup()
        val forgotten = forgotten(setup)
        val refusal = openRefusal(
            known = setup.installed != null || setup.linked != null,
            goneFrom = { goneFrom(context, fresh) },
            halfThere = InstallFlow.halfThere(forgotten?.path),
            forgottenGone = { forgotten?.let { place -> place.location.takeIf { look(context, emptyList(), place.path) == Presence.GONE } } },
            guideDue = { InstallFlow.guideDue(context) },
        )
        return refusal?.let { CompanionException(it.code, it.words) }
    }

    /** @description The folder of the paired vault that was unlinked last, if any. */
    private fun forgotten(setup: VaultSetup): InstalledVault? = Core.pairing()?.let { setup.forgottenOf(serverOrigin(it.server), it.vaultId) }

    /** @description Whether a path is somewhere inside an Obsidian vault; false where the phone doesn't let the app see. */
    fun insideVault(path: String?): Boolean {
        if (path == null || !seesPath(path)) return false
        return foldersAround(path, Environment.getExternalStorageDirectory().path).any { File(it, ".obsidian").exists() }
    }

    /** @description The vault's name in Obsidian on this phone, for a link to it; null when not even the pairing says. */
    fun nameInObsidian(context: Context): String? = Core.vaultSetup().let { it.nameInObsidian(gone(context), Core.pairing()?.vaultName, forgotten(it)) }

    /**
     * @description Checked right before the vault is opened in Obsidian.
     * @param guiding - this is the guide's own "Open Obsidian", which starts Obsidian for the person to show it the folder
     * @throws CompanionException `vault-gone`, `installing` or `guide-due` (`openProblem`)
     */
    fun requireHere(context: Context, guiding: Boolean = false) {
        val problem = openProblem(context, fresh = true)?.takeUnless { guiding && it.code == "guide-due" } ?: return
        Core.statusChanged()
        throw problem
    }

    /**
     * @description Looks into one folder: with a permission for it, else by its path. Never throws.
     * @param trees - the trees it is in and its id in each; the first the app may still read is used
     */
    private fun look(context: Context, trees: List<Pair<String, String>>, path: String?): Presence = try {
        val granted = trees.firstOrNull { (t, _) -> context.contentResolver.persistedUriPermissions.any { it.isReadPermission && it.uri.toString() == t } }
        when {
            granted != null -> throughTree(context, Uri.parse(granted.first), granted.second, path)
            path != null -> byPath(path)
            else -> Presence.UNKNOWN
        }
    } catch (e: RuntimeException) {
        // RECOVER: a refused or failing storage says nothing about the vault; it is taken to be there.
        Log.w(TAG, "[oxidian-companion] couldn't look whether the vault is still in its folder", e)
        Presence.UNKNOWN
    }

    /**
     * @description Looks through the folder's permission. Only Android's own storage: another app's may just be offline.
     * → GOTCHA: a storage that fails to answer and a folder that is gone read the same through a permission (no answer).
     *   Where the phone lets the app see the path, that decides; without it, no answer counts as gone.
     */
    private fun throughTree(context: Context, tree: Uri, root: String, path: String?): Presence {
        if (tree.authority != EXTERNAL_STORAGE_AUTHORITY) return Presence.UNKNOWN
        val docs = DocumentTree(context.contentResolver, tree)
        val folder = docs.stat(root)?.isFolder ?: (path != null && seesPath(path) && File(path).isDirectory).let { there -> if (there) null else false }
        return presenceOf(volumeThere(context, root), folder) { holdsMark(root) { list(context, tree, it) } }
    }

    /** @description A folder's documents; null when the storage gave no listing, which an empty folder does give. */
    private fun list(context: Context, tree: Uri, id: String): List<VaultEntry>? {
        val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE)
        val cursor = context.contentResolver.documents(DocumentsContract.buildChildDocumentsUriUsingTree(tree, id), columns) ?: return null
        return cursor.use {
            buildList {
                while (it.moveToNext()) add(VaultEntry(it.getString(0), it.getString(1).orEmpty(), it.getString(2) == Document.MIME_TYPE_DIR, 0, 0))
            }
        }
    }

    /**
     * @description Looks by path, on the phone's own storage.
     * → GOTCHA: before Android 11 an app without a storage permission sees nothing there at all, and a second user
     *   (Samsung's Secure Folder) has its storage elsewhere: neither says anything about the vault.
     */
    private fun byPath(path: String): Presence {
        if (!seesPath(path)) return Presence.UNKNOWN
        return presenceOf(Environment.getExternalStorageState() == Environment.MEDIA_MOUNTED, File(path).isDirectory) {
            when {
                VAULT_MARKS.any { File(path, it).exists() } -> true
                // Its files may not show without permission; the folder they are in does.
                File(path, PAIRED_FOLDER).exists() -> null
                else -> false
            }
        }
    }

    /** @description Whether this phone lets the app see if something is at a path (see `byPath`). */
    private fun seesPath(path: String): Boolean {
        val root = Environment.getExternalStorageDirectory()
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && path.startsWith("${root.path}/") && root.exists()
    }

    /** The folder Oxidian keeps its own files of a vault in. */
    private const val PAIRED_FOLDER = ".oxidian"

    /** @description Whether the storage a document is on is there now: the phone's own, or a card by its id. */
    private fun volumeThere(context: Context, documentId: String): Boolean {
        val volume = documentId.substringBefore(':')
        if (volume == "primary" || volume == "home") return Environment.getExternalStorageState() == Environment.MEDIA_MOUNTED
        val volumes = context.getSystemService(StorageManager::class.java)?.storageVolumes.orEmpty()
        return volumes.any { it.uuid.equals(volume, ignoreCase = true) && it.state == Environment.MEDIA_MOUNTED }
    }
}
