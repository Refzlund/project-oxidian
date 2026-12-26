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

    /** How long a look is reused: the status is asked for many times in a row. */
    private const val LOOK_MS = 5_000L

    private class Look(val gone: VaultGone, val at: Long)

    @Volatile
    private var last: Look? = null

    /** @description Forgets the last look (a folder was linked, installed or unlinked). */
    fun forget() {
        last = null
    }

    /**
     * @description The known folders the vault is gone from.
     * @param fresh - look again now, rather than use a look of moments ago
     */
    fun gone(context: Context, fresh: Boolean = false): VaultGone {
        val now = System.currentTimeMillis()
        last?.takeIf { !fresh && now - it.at in 0 until LOOK_MS }?.let { return it.gone }
        val setup = Core.vaultSetup()
        val install = InstallFlow.load().takeIf { it.phase == InstallPhase.DONE }
        val installed = setup.installed?.let { vault ->
            // The permission for the installed folder is the install's, or the link's when that is the same folder.
            val tree = install?.takeIf { it.path == vault.path && it.location == vault.location }?.let { state -> state.tree?.let { t -> state.folderId?.let { t to it } } }
                ?: setup.linked?.takeIf { it.location == vault.location }?.let { it.tree to it.root }
            look(context, tree, vault.path)
        }
        val linked = setup.linked?.let { look(context, it.tree to it.root, primaryStoragePath(Uri.parse(it.tree).authority, it.root)) }
        return VaultGone(installed == Presence.GONE, linked == Presence.GONE).also { last = Look(it, now) }
    }

    /** @description Where the vault was when it is in none of the known folders any more; null otherwise. */
    fun goneFrom(context: Context, fresh: Boolean = false): String? {
        val setup = Core.vaultSetup()
        return gone(context, fresh).from(setup.installed, setup.linked)
    }

    /**
     * @description Where the vault was when a link to it would only open an empty vault in Obsidian: it is gone from the
     * folders the app knows, or it knows none any more and the one unlinked last is gone. Null otherwise.
     */
    fun missingFrom(context: Context, fresh: Boolean = false): String? {
        goneFrom(context, fresh)?.let { return it }
        val setup = Core.vaultSetup()
        val forgotten = setup.forgotten?.takeIf { setup.installed == null && setup.linked == null } ?: return null
        return forgotten.location.takeIf { look(context, null, forgotten.path) == Presence.GONE }
    }

    /** @description The vault's name in Obsidian on this phone, for a link to it; null when not even the pairing says. */
    fun nameInObsidian(context: Context): String? = Core.vaultSetup().nameInObsidian(gone(context), Core.pairing()?.vaultName)

    /**
     * @description Checked right before the vault is opened in Obsidian, which would open an empty vault where it was.
     * @throws CompanionException `vault-gone`
     */
    fun requireHere(context: Context) {
        val where = missingFrom(context, fresh = true) ?: return
        Core.statusChanged()
        throw CompanionException("vault-gone", "Your vault isn’t in $where any more. You can install it again from the app’s start screen or menu.")
    }

    /** @description Looks into one folder: with its permission, else by its path. Never throws. */
    private fun look(context: Context, tree: Pair<String, String>?, path: String?): Presence = try {
        val granted = tree?.takeIf { (t, _) -> context.contentResolver.persistedUriPermissions.any { it.isReadPermission && it.uri.toString() == t } }
        when {
            granted != null -> throughTree(context, Uri.parse(granted.first), granted.second)
            path != null -> byPath(path)
            else -> Presence.UNKNOWN
        }
    } catch (e: RuntimeException) {
        // RECOVER: a refused or failing storage says nothing about the vault; it is taken to be there.
        Log.w(TAG, "[oxidian-companion] couldn't look whether the vault is still in its folder", e)
        Presence.UNKNOWN
    }

    /** @description Looks through the folder's permission. Only Android's own storage: another app's may just be offline. */
    private fun throughTree(context: Context, tree: Uri, root: String): Presence {
        if (tree.authority != EXTERNAL_STORAGE_AUTHORITY) return Presence.UNKNOWN
        val docs = DocumentTree(context.contentResolver, tree)
        return presenceOf(volumeThere(context, root), docs.stat(root)?.isFolder ?: false) { holdsMark(root) { list(context, tree, it) } }
    }

    /** @description A folder's documents; null when the storage gave no listing, which an empty folder does give. */
    private fun list(context: Context, tree: Uri, id: String): List<VaultEntry>? {
        val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE)
        val cursor = context.contentResolver.query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, id), columns, null, null, null) ?: return null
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
        val root = Environment.getExternalStorageDirectory()
        val sees = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && path.startsWith("${root.path}/") && root.exists()
        if (!sees) return Presence.UNKNOWN
        return presenceOf(Environment.getExternalStorageState() == Environment.MEDIA_MOUNTED, File(path).isDirectory) {
            when {
                VAULT_MARKS.any { File(path, it).exists() } -> true
                // Its files may not show without permission; the folder they are in does.
                File(path, PAIRED_FOLDER).exists() -> null
                else -> false
            }
        }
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
