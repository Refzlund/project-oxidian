package com.uidini.oxidian.companion.vault

import android.content.ContentResolver
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream

/*
	──────────────────────────────
	   A picked folder's documents
	──────────────────────────────
	Everything the app writes into a folder the person picked goes through DocumentsContract (no extra library):
	the ready vault (VaultInstaller) and the vault's files (vault/install/Presync.kt).

	→ GOTCHA: Android's own storage provider never replaces a name: creating or renaming onto a name that is taken
	  gives a NEW name (`main (1).js`). So a caller looks before it writes, and checks the name it got (`rename`).
	→ GOTCHA: `application/octet-stream` for files, because the provider keeps such a file's name as it is; with
	  another type it may add that type's extension (`main.js.txt`).
*/

/**
 * @description Asks the storage about documents in a picked folder; null when they are gone.
 * → GOTCHA: Android answers no cursor for the picked folder itself once it is deleted, but THROWS for anything deleted
 *   inside it ("Failed to determine if … is child of …"). A deleted vault folder is the second when it was installed into
 *   Documents: uncaught, it failed the app's whole status, and with it every screen.
 * @throws SecurityException when the permission is gone
 */
internal fun ContentResolver.documents(uri: Uri, columns: Array<String>): Cursor? = try {
    query(uri, columns, null, null, null)
} catch (e: IllegalArgumentException) {
    // RECOVER: the provider says the document isn't one of its own any more: read as gone.
    null
}

/** @description Runs a storage call that needs the document, saying "gone" (see `documents`) as any failed read or write. */
private inline fun <T> needing(block: () -> T): T = try {
    block()
} catch (e: IllegalArgumentException) {
    throw IOException("The document isn't there any more.", e)
}

/** The picked folder's documents, by document id within the tree. */
internal class DocumentTree(private val resolver: ContentResolver, private val tree: Uri) {
    /** One document in a folder, as listed. */
    data class Child(
        /** Its document id, for building its address in the tree. */
        val id: String,
        /** Its name as the storage shows it. */
        val name: String,
        val isFolder: Boolean,
        /** Its size in bytes (0 for a folder, or when the provider doesn't say). */
        val size: Long = 0,
        /** When it was last written, ms since 1970 (0 when the provider doesn't say). */
        val modified: Long = 0,
    )

    /** @description A document's address within the picked tree. */
    fun uri(id: String): Uri = DocumentsContract.buildDocumentUriUsingTree(tree, id)

    /** @description The documents directly in a folder. */
    fun children(id: String): List<Child> {
        val columns = arrayOf(
            Document.COLUMN_DOCUMENT_ID,
            Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE,
            Document.COLUMN_SIZE,
            Document.COLUMN_LAST_MODIFIED,
        )
        val cursor = resolver.documents(DocumentsContract.buildChildDocumentsUriUsingTree(tree, id), columns) ?: return emptyList()
        return cursor.use {
            buildList {
                while (it.moveToNext()) {
                    val size = if (it.isNull(3)) 0L else it.getLong(3)
                    val modified = if (it.isNull(4)) 0L else it.getLong(4)
                    add(Child(it.getString(0), it.getString(1).orEmpty(), it.getString(2) == Document.MIME_TYPE_DIR, size, modified))
                }
            }
        }
    }

    /** @description One document's listing as it is now, or null when it is gone. */
    fun stat(id: String): Child? {
        val columns = arrayOf(Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED)
        return resolver.documents(uri(id), columns)?.use {
            if (!it.moveToFirst()) null
            else Child(id, it.getString(0).orEmpty(), it.getString(1) == Document.MIME_TYPE_DIR, if (it.isNull(2)) 0 else it.getLong(2), if (it.isNull(3)) 0 else it.getLong(3))
        }
    }

    /** @description Makes a folder; returns its document id. */
    fun createFolder(parentId: String, name: String): String =
        DocumentsContract.getDocumentId(create(parentId, Document.MIME_TYPE_DIR, name))

    /** @description Makes an empty file; returns its address. */
    fun createFile(parentId: String, name: String): Uri = create(parentId, "application/octet-stream", name)

    /** @description Makes a document of a type under a folder. */
    private fun create(parentId: String, mime: String, name: String): Uri =
        needing { DocumentsContract.createDocument(resolver, uri(parentId), mime, name) } ?: throw IOException("The storage didn't make $name.")

    /** @description A document's name as stored, or null when it can't be read. */
    fun displayName(id: String): String? =
        resolver.documents(uri(id), arrayOf(Document.COLUMN_DISPLAY_NAME))?.use { if (it.moveToFirst()) it.getString(0) else null }

    /**
     * @description Renames a document. The provider gives another name when `name` is taken (see the file note), so
     * the caller compares the returned name with the one it asked for.
     * @returns the document's new id and its name as stored
     * @throws IOException when the provider refuses
     */
    fun rename(id: String, name: String): Pair<String, String> {
        val renamed = needing { DocumentsContract.renameDocument(resolver, uri(id), name) }
        // A provider that keeps the id across a rename answers null.
        val newId = renamed?.let(DocumentsContract::getDocumentId) ?: id
        return newId to (displayName(newId) ?: throw IOException("The storage lost a file while renaming it."))
    }

    /** @description Opens a file for writing from the start (`append` false) or at its end. */
    fun write(id: String, append: Boolean = false): OutputStream =
        needing { resolver.openOutputStream(uri(id), if (append) "wa" else "wt") } ?: throw IOException("No stream to write a file.")

    /**
     * @description Opens a file to read and write in place (`rw`), for a download that cuts a failed part off again
     * (`FileOutputStream(fd).channel.truncate`). The caller closes it.
     */
    fun openReadWrite(id: String): ParcelFileDescriptor =
        needing { resolver.openFileDescriptor(uri(id), "rw") } ?: throw IOException("No file to write a download into.")

    /** @description Opens a file for reading. */
    fun read(id: String): InputStream = needing { resolver.openInputStream(uri(id)) } ?: throw IOException("No stream to read a file.")

    /** @description Deletes a document (a folder with everything in it). */
    fun delete(id: String) {
        needing { DocumentsContract.deleteDocument(resolver, uri(id)) }
    }
}
