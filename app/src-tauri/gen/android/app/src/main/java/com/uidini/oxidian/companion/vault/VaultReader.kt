package com.uidini.oxidian.companion.vault

import android.content.ContentResolver
import android.database.Cursor
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import com.uidini.oxidian.companion.core.PAIRED_FILE
import java.io.FileNotFoundException
import java.io.IOException

/** The linked folder can't be read at all: the permission or the folder is gone. */
class VaultUnreadable(message: String, cause: Throwable? = null) : Exception(message, cause)

/**
 * Reads notes from the vault folder on this phone through the Storage Access Framework, with the read permission
 * the person gave once (no storage permission). Finding a note by path is `locate` (VaultPaths.kt).
 *
 * → KEY: only the few notes asked for are read, never the whole vault: one listing per folder on the way (kept
 *   `LISTING_MS`), and a note's text kept in memory until its file's time or size changes. Nothing is written to
 *   the app's storage.
 * → GOTCHA: a SecurityException means the permission is gone; it is reported as `VaultUnreadable` so `Core` stops
 *   reading the folder. A file gone between its listing and its reading reads as missing.
 */
class VaultReader(private val resolver: ContentResolver, private val tree: Uri, private val root: String) : FolderListing {
    private val lock = Any()

    /** Folder listings by document id, with when they were made. */
    private val listings = HashMap<String, Pair<Long, List<VaultEntry>>>()

    /** Texts by document id, with the size they were read at (the time is the text's own); least recently used first. */
    private val texts = LinkedHashMap<String, Pair<Long, VaultText>>(16, 0.75f, true)
    private var cachedChars = 0L

    /** @description A document's address within the granted tree. */
    private fun uri(id: String): Uri = DocumentsContract.buildDocumentUriUsingTree(tree, id)

    /**
     * @description A folder's documents, from the last listing when it is recent.
     * @throws VaultUnreadable when the permission is gone
     */
    override fun children(folderId: String): List<VaultEntry> {
        val now = System.currentTimeMillis()
        synchronized(lock) { listings[folderId]?.takeIf { now - it.first < LISTING_MS }?.let { return it.second } }
        val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_LAST_MODIFIED, Document.COLUMN_SIZE)
        val cursor = guarded { resolver.documents(DocumentsContract.buildChildDocumentsUriUsingTree(tree, folderId), columns) }
        // A folder that's gone answers no cursor (the provider logs it).
        val list = cursor?.use(::entries).orEmpty()
        synchronized(lock) { listings[folderId] = now to list }
        return list
    }

    /** @description The rows of a children cursor. */
    private fun entries(cursor: Cursor): List<VaultEntry> = buildList {
        while (cursor.moveToNext()) {
            val id = cursor.getString(0) ?: continue
            add(
                VaultEntry(
                    id = id,
                    name = cursor.getString(1).orEmpty(),
                    isFolder = cursor.getString(2) == Document.MIME_TYPE_DIR,
                    modified = if (cursor.isNull(3)) 0L else cursor.getLong(3),
                    size = if (cursor.isNull(4)) 0L else cursor.getLong(4),
                )
            )
        }
    }

    /**
     * @description Whether the vault folder itself is still there (a deleted folder lists as empty, so it is asked
     * directly).
     * @throws VaultUnreadable when the permission is gone
     */
    fun exists(): Boolean = guarded { resolver.documents(uri(root), arrayOf(Document.COLUMN_DOCUMENT_ID)) }?.use { it.moveToFirst() } ?: false

    /**
     * @description The vault folder's name as the storage shows it, or null when it can't be read.
     * @throws VaultUnreadable when the permission is gone
     */
    fun name(): String? = guarded { resolver.documents(uri(root), arrayOf(Document.COLUMN_DISPLAY_NAME)) }?.use { if (it.moveToFirst()) it.getString(0) else null }

    /**
     * @description A note's text and time, or null when the path isn't one the app reads (`vaultPathSegments`), the
     * vault doesn't have it (not synced to this phone yet), or it's bigger than a note the app shows.
     * @param path - the note's vault path, as the server sent it
     * @throws VaultUnreadable when the permission is gone
     */
    fun read(path: String): VaultText? {
        val segments = vaultPathSegments(path) ?: return null
        val entry = locate(root, segments, this) ?: return null
        return readEntry(entry)
    }

    /**
     * @description The plugin's marker (`PAIRED_FILE`), or null when the folder has none.
     * @throws VaultUnreadable when the permission is gone
     */
    fun marker(): String? {
        val entry = locate(root, PAIRED_FILE.split('/'), this) ?: return null
        return readEntry(entry)?.text
    }

    /** @description Forgets the listings, so the next read sees the folder as it is now. */
    fun forgetListings() = synchronized(lock) { listings.clear() }

    /**
     * @description One file's text, from memory while its time and size are as read. A storage that doesn't say when a
     * file changed (0) is read every time: nothing would tell its kept text is old.
     */
    private fun readEntry(entry: VaultEntry): VaultText? {
        if (entry.size > MAX_NOTE_BYTES) return null
        synchronized(lock) {
            texts[entry.id]?.takeIf { entry.modified != 0L && it.second.modified == entry.modified && it.first == entry.size }?.let { return it.second }
        }
        val bytes = try {
            guarded { resolver.openInputStream(uri(entry.id)) }?.use { input ->
                val out = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(16 * 1024)
                while (true) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    if (out.size() + n > MAX_NOTE_BYTES) return null
                    out.write(buffer, 0, n)
                }
                out.toByteArray()
            } ?: return null
        } catch (e: FileNotFoundException) {
            // RECOVER: deleted (or moved by sync) since it was listed: the vault doesn't have it now.
            forgetListings()
            return null
        } catch (e: IllegalArgumentException) {
            // RECOVER: the same, in the words Android has for it inside a picked folder (DocumentTree.kt `documents`).
            forgetListings()
            return null
        } catch (e: IOException) {
            // RECOVER: reads as missing; the caller falls back to the server's text.
            android.util.Log.w(TAG, "[oxidian-companion] couldn't read a note from the vault on this phone", e)
            return null
        }
        val read = VaultText(String(bytes, Charsets.UTF_8), entry.modified)
        synchronized(lock) {
            texts.remove(entry.id)?.let { cachedChars -= it.second.text.length }
            texts[entry.id] = entry.size to read
            cachedChars += read.text.length
            val oldest = texts.entries.iterator()
            while (cachedChars > MAX_CACHED_CHARS && oldest.hasNext()) {
                cachedChars -= oldest.next().value.second.text.length
                oldest.remove()
            }
        }
        return read
    }

    /** @description Runs a storage call, turning a refused permission into `VaultUnreadable`. */
    private inline fun <T> guarded(block: () -> T): T = try {
        block()
    } catch (e: SecurityException) {
        throw VaultUnreadable("The app may no longer read the vault folder.", e)
    }

    private companion object {
        const val TAG = "OxidianCompanion"

        /** How long a folder listing is reused: widgets redraw in bursts, and a note synced meanwhile waits this long. */
        const val LISTING_MS = 10_000L

        /** The most characters of note text kept in memory (a few dozen Ink notes). */
        const val MAX_CACHED_CHARS = 8L * 1024 * 1024
    }
}
