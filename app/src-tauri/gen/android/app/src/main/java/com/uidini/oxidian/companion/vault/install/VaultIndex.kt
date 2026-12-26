package com.uidini.oxidian.companion.vault.install

import android.provider.DocumentsContract
import android.util.Log
import com.uidini.oxidian.companion.vault.DocumentTree
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

/*
	──────────────────────────────
	   The vault folder, listed once
	──────────────────────────────
	Every document under the vault folder by its vault path (lower-cased: the storage ignores case), listed once when
	the download starts and kept current as it writes, so "what is at this path" never costs a query per file.

	→ KEY: only the download writes the folder while it runs; a change the person makes meanwhile is seen when the
	  download looks at that file again before replacing it (`Presync.spot` stats it afresh).
	→ GOTCHA: a folder is found in any letter case before one is made: making `notes` beside `Notes` would give
	  `notes (1)`, as the storage never reuses a name (DocumentTree.kt).
*/

/** The vault folder's documents by path. */
internal class VaultIndex(private val docs: DocumentTree, private val rootId: String) {
    /** One listed document: its id, its name as stored, whether it is a folder, its size and modified time. */
    data class Entry(val id: String, val name: String, val isFolder: Boolean, val size: Long, val modified: Long)

    private val entries = ConcurrentHashMap<String, Entry>()

    /** @description Whether the vault folder itself is still there. */
    fun folderThere(): Boolean = docs.stat(rootId) != null

    /** Part files (`*.oxidian-part`) an earlier run left, found by `load`. */
    val leftoverParts = mutableListOf<String>()

    /**
     * @description Lists the whole folder, depth first. One query per folder.
     * @throws IOException or SecurityException when a folder can't be listed (the permission is gone)
     */
    fun load() {
        entries.clear()
        leftoverParts.clear()
        val queue = ArrayDeque(listOf("" to rootId))
        while (queue.isNotEmpty()) {
            val (prefix, id) = queue.removeFirst()
            for (child in docs.children(id)) {
                val path = if (prefix.isEmpty()) child.name else "$prefix/${child.name}"
                if (!child.isFolder && child.name.endsWith(PART)) {
                    leftoverParts += child.id
                    continue
                }
                entries[path.lowercase()] = Entry(child.id, child.name, child.isFolder, child.size, child.modified)
                if (child.isFolder) queue.addLast(path to child.id)
            }
        }
    }

    /** How many documents are listed (for the timing log). */
    val size: Int get() = entries.size

    /**
     * @description How many entries are directly in a folder ("" for the vault folder), as listed and kept current.
     * One pass over the listing: cheap next to a storage query.
     */
    fun filesIn(folder: String): Int {
        val prefix = if (folder.isEmpty()) "" else folder.lowercase() + "/"
        return entries.keys.count { it.startsWith(prefix) && it.indexOf('/', prefix.length) < 0 }
    }

    /** @description The document at a vault path, in any letter case; null when there is none. */
    operator fun get(path: String): Entry? = entries[path.lowercase()]

    /** @description Records what is at a path now (written, or found afresh). */
    fun put(path: String, entry: Entry) {
        entries[path.lowercase()] = entry
    }

    /** @description Forgets a path (removed). */
    fun remove(path: String) {
        entries.remove(path.lowercase())
    }

    /**
     * @description The folder a file at `path` goes into, made (with every folder above it) where missing; the vault
     * folder itself for a file at the top.
     * @throws IOException when a folder can't be made, or a FILE has the name a folder needs
     */
    @Synchronized
    fun folderFor(path: String): String {
        val segments = path.split('/').dropLast(1)
        var parent = rootId
        for (depth in segments.indices) {
            val folderPath = segments.subList(0, depth + 1).joinToString("/")
            val found = this[folderPath]
            parent = when {
                found == null -> {
                    val id = docs.createFolder(parent, segments[depth])
                    val name = docs.displayName(id) ?: segments[depth]
                    // The storage named it otherwise (a name it can't hold): not this path's folder.
                    if (name != segments[depth]) {
                        docs.delete(id)
                        throw IOException("The storage wouldn't name a folder as the vault does.")
                    }
                    put(folderPath, Entry(id, name, true, 0, 0))
                    id
                }
                // In another letter case it is another folder to the plugin's rules: the file is left to the plugin.
                found.isFolder && found.name == segments[depth] -> found.id
                found.isFolder -> throw IOException("A folder differs only in letter case from one the vault needs.")
                else -> throw IOException("A file has the name of a folder the vault needs.")
            }
        }
        return parent
    }

    /**
     * @description Makes `<path>.oxidian-part` with its folders, for a file to be written and then renamed in; returns
     * its id.
     * @throws IOException when it can't be made, or the storage names it otherwise (one was left there)
     */
    fun createPart(path: String): String {
        val folder = folderFor(path)
        val name = path.substringAfterLast('/') + PART
        val id = DocumentsContract.getDocumentId(docs.createFile(folder, name))
        if (docs.displayName(id) != name) {
            docs.delete(id)
            throw IOException("The storage wouldn't name a part file as asked.")
        }
        return id
    }

    /**
     * @description Writes a small file whatever is there: anew where the path is free, else over the file's text.
     * @throws IOException when the storage refuses, or a folder has the name
     */
    fun place(path: String, bytes: ByteArray) {
        if (placeNew(path, bytes)) return
        // Also a file that came after the listing: `placeNew` found the name taken, and the index doesn't know it.
        val name = path.substringAfterLast('/')
        val there = docs.children(folderFor(path)).find { it.name.equals(name, ignoreCase = true) && !it.isFolder }
            ?: throw IOException("The storage wouldn't write $path.")
        docs.write(there.id).use { it.write(bytes) }
        put(path, Entry(there.id, there.name, false, bytes.size.toLong(), docs.stat(there.id)?.modified ?: 0))
    }

    /**
     * @description Writes a file where nothing is: through a part file, renamed in only while the path is still free.
     * @param bytes - the whole file
     * @returns true when it was written; false when something is at the path (left as it is)
     * @throws IOException when the storage refuses
     */
    fun placeNew(path: String, bytes: ByteArray): Boolean {
        if (this[path] != null) return false
        val part = createPart(path)
        var placed = false
        try {
            docs.write(part).use { it.write(bytes) }
            val name = path.substringAfterLast('/')
            val (id, stored) = docs.rename(part, name)
            if (stored != name) {
                // Something took the name meanwhile: it stays, this copy goes.
                docs.delete(id)
                placed = true
                return false
            }
            val stat = docs.stat(id)
            put(path, Entry(id, stored, false, stat?.size ?: bytes.size.toLong(), stat?.modified ?: 0))
            placed = true
            return true
        } finally {
            if (!placed) {
                try {
                    docs.delete(part)
                } catch (e: Exception) {
                    // RECOVER: the plugin never lists a part file, and the next run removes it; the write's own failure is what propagates.
                    Log.w("OxidianCompanion", "[oxidian-companion] couldn't remove a part file", e)
                }
            }
        }
    }
}
