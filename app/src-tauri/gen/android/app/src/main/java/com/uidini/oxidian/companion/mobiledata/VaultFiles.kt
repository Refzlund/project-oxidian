package com.uidini.oxidian.companion.mobiledata

import android.content.Context
import android.net.Uri
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.vault.DocumentTree
import com.uidini.oxidian.companion.vault.KnownVault
import com.uidini.oxidian.companion.vault.install.InstallFlow
import com.uidini.oxidian.companion.vault.install.InstallPhase
import java.io.IOException

/*
	──────────────────────────────
	   The vault folders the app can write
	──────────────────────────────
	Where `mobile-data.json` and `network.json` go: the installed vault (the install's folder) and the linked vault
	folder (Settings → Vault and sync), each only while the app holds a PERSISTED WRITE grant for its tree.

	→ KEY: the linked folder is kept writable since round 2 (PhoneVault.keep); a link made before that is read-only
	  and is skipped here until it is linked again.
	→ KEY: the install's folder only once the install is DONE: while it runs, the install lists and writes the folder
	  itself (VaultIndex.kt), and a `.oxidian/` made here meanwhile would make its own come out as `.oxidian (1)`.
	→ GOTCHA: a file is rewritten in place (`wt`), never through a part file and a rename: the storage never replaces a
	  name (DocumentTree.kt), so a rename would leave the plugin a moment with no file at all. The files are a few
	  hundred bytes, written in one call; a reader that catches one half-written reads it as absent (its parser
	  tolerates that), and the next write mends it.
*/

/** One vault folder the app can write. */
data class VaultFolder(
    /** The persisted tree it is reached through. */
    val tree: Uri,
    /** The vault folder's document id within that tree. */
    val rootId: String,
) {
    /** @description A key naming the folder itself, whichever tree reaches it (the provider and its document id). */
    val key: String get() = "${tree.authority}|$rootId"
}

/** Reading and writing the device-local files in the writable vault folders. */
internal object VaultFiles {
    /**
     * @description The vault folders the app may write now: the install's (once done) and the linked one's, each kept
     * only while a persisted write grant covers its tree and the vault is still in it, the same folder once.
     */
    fun writable(context: Context): List<VaultFolder> {
        val install = InstallFlow.load()
        val linked = Core.vaultSetup().linked
        val gone = KnownVault.gone(context)
        val candidates = listOfNotNull(
            install.tree?.takeIf { install.phase == InstallPhase.DONE && !gone.installed }?.let { tree -> install.folderId?.let { VaultFolder(Uri.parse(tree), it) } },
            linked?.takeUnless { gone.linked }?.let { VaultFolder(Uri.parse(it.tree), it.root) },
        )
        val grants = context.contentResolver.persistedUriPermissions.filter { it.isWritePermission }.map { it.uri }.toSet()
        return candidates.filter { it.tree in grants }.distinctBy { it.key }
    }

    /**
     * @description A device-local file's text, or null when the folder has none.
     * @param path - vault-relative, `.oxidian/<name>`
     * @throws IOException or SecurityException when the folder can't be read
     */
    fun read(context: Context, folder: VaultFolder, path: String): String? {
        val docs = DocumentTree(context.contentResolver, folder.tree)
        val id = find(docs, folder.rootId, path) ?: return null
        return docs.read(id).use { String(it.readBytes(), Charsets.UTF_8) }
    }

    /**
     * @description Writes a device-local file whole, making `.oxidian/` and the file where missing.
     * @param path - vault-relative, `.oxidian/<name>`
     * @throws IOException or SecurityException when the folder can't be written
     */
    fun write(context: Context, folder: VaultFolder, path: String, text: String) {
        val docs = DocumentTree(context.contentResolver, folder.tree)
        val (dir, name) = path.split('/').let { it[0] to it[1] }
        val dirId = docs.children(folder.rootId).firstOrNull { it.isFolder && it.name == dir }?.id ?: makeNamed(docs, dir) { docs.createFolder(folder.rootId, dir) }
        val fileId = docs.children(dirId).firstOrNull { !it.isFolder && it.name == name }?.id
            ?: makeNamed(docs, name) { android.provider.DocumentsContract.getDocumentId(docs.createFile(dirId, name)) }
        docs.write(fileId).use { it.write(text.toByteArray(Charsets.UTF_8)) }
    }

    /** @description The document at a two-part path (`.oxidian/<name>`), or null. */
    private fun find(docs: DocumentTree, rootId: String, path: String): String? {
        val (dir, name) = path.split('/').let { it[0] to it[1] }
        val dirId = docs.children(rootId).firstOrNull { it.isFolder && it.name == dir }?.id ?: return null
        return docs.children(dirId).firstOrNull { !it.isFolder && it.name == name }?.id
    }

    /**
     * @description Makes a document and checks the storage kept its name: one that renames it (`network (1).json`, the
     * name was taken meanwhile) is deleted again, as the plugin would never read it.
     * @throws IOException when the name wasn't kept
     */
    private fun makeNamed(docs: DocumentTree, name: String, make: () -> String): String {
        val id = make()
        if (docs.displayName(id) != name) {
            docs.delete(id)
            throw IOException("The storage wouldn’t name $name as asked.")
        }
        return id
    }
}
