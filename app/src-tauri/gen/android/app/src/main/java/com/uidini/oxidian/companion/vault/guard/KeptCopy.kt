package com.uidini.oxidian.companion.vault.guard

import com.uidini.oxidian.companion.core.str
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.MessageDigest

/*
	──────────────────────────────
	   The last good copy
	──────────────────────────────
	One whole Oxidian in the app's private storage, to put back when a vault loses its own, offline too.

	→ KEY: whole or not at all: the files go into a new folder, and only the index (written in one step) makes it THE
	  copy. One cut short is a folder nothing names: removed at once, or the next time when the app was killed.
	→ KEY: each file's SHA-256 is in the index and checked before use, so a damaged copy is never put in a vault.
*/

/** @param dir - the folder the copies are in; its index is kept through `load` and `save` (atomic) */
class KeptCopy(private val dir: File, private val load: () -> JSONObject?, private val save: (JSONObject) -> Unit) {
    /** The vault folder the copy came from (`FolderGuard`'s key); null without one. */
    val from: String? get() = load()?.str("from")

    /** The version kept; null without one. */
    val version: String? get() = load()?.str("version")

    /**
     * @description Keeps a folder's Oxidian in place of the copy before.
     * @param folder - the vault folder, just looked at
     * @param look - that look: whole
     * @param key - the folder's key
     * @returns false when the files changed while they were read: the copy before stays
     */
    fun keep(folder: PluginFolder, look: Look, key: String): Boolean {
        val version = look.version ?: return false
        val id = "copy-${System.nanoTime()}"
        // One the app was killed in the middle of goes before another needs its room.
        removeUnnamed()
        try {
            val next = File(dir, id)
            if (!next.mkdirs()) throw IOException("Couldn't make a folder for the copy of Oxidian.")
            val names = folder.copyTo(next, look.folder)
            // Looked at again: an update that began meanwhile would leave a mix of two versions here.
            if (folder.look(look)?.files != look.files) return false
            val sums = JSONObject()
            for (name in names) sums.put(name, sha256Of(File(next, name)))
            save(JSONObject().put("id", id).put("from", key).put("version", version).put("files", sums))
            return true
        } finally {
            // Whichever isn't THE copy now: the one before, or this one when anything stopped it (no room, say).
            removeUnnamed()
        }
    }

    /** @description Removes every copy but the one the index names. */
    private fun removeUnnamed() {
        val id = load()?.str("id")
        dir.listFiles().orEmpty().filter { it.name != id }.forEach { it.deleteRecursively() }
    }

    /** @description The copy's files by name, each checked; null when there is none or any of it is missing or damaged. */
    fun intact(): Map<String, File>? {
        val index = load() ?: return null
        val folder = File(dir, index.str("id") ?: return null)
        val sums = index.optJSONObject("files") ?: return null
        val files = CODE_FILES.filter(sums::has).associateWith { File(folder, it) }
        val whole = MAIN_FILE in files && MANIFEST_FILE in files && files.all { (name, file) -> file.isFile && sha256Of(file) == sums.optString(name) }
        return files.takeIf { whole }
    }
}

/** @description A file's SHA-256, lower-case hex. */
fun sha256Of(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            digest.update(buffer, 0, n)
        }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
}
