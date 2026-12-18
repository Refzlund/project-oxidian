package com.uidini.oxidian.companion.core

import android.util.Log
import androidx.core.util.AtomicFile
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException

/**
 * The local copy: small JSON files in the app's private storage, one per concern, each written atomically
 * (to a side file, then renamed), so a crash or a killed process mid-write leaves the previous version.
 *
 * → WHY files rather than Room: the data is a handful of documents read whole (a subscription's answer,
 *   the prefs, the queue); every reader wants all of it, and JSON is already its wire shape.
 * → KEY: every read and write goes through one lock, so the plugin (main process thread pool), the
 *   refresh worker and the alarm receivers never interleave a read-modify-write.
 */
class Store(root: File) {
    private val dir = File(root, "companion").apply { mkdirs() }

    /** How many times this process wrote or deleted each file (`stamp`). */
    private val writes = HashMap<String, Long>()

    /**
     * @description A file's JSON object, or null when the file doesn't exist. A file that can't be parsed
     * is reported and read as missing (the next fetch rewrites it), so one bad write never bricks the app.
     * @param name - one of the names below, or `sub-<id>`
     */
    fun readJson(name: String): JSONObject? = synchronized(lock) {
        val file = AtomicFile(File(dir, "$name.json"))
        try {
            JSONObject(String(file.readFully(), Charsets.UTF_8))
        } catch (e: FileNotFoundException) {
            null
        } catch (e: JSONException) {
            Log.e(TAG, "[oxidian-companion] local file $name.json is unreadable; ignoring it", e)
            null
        }
    }

    /**
     * @description Replaces a file's contents atomically.
     * @param name - the file's name, without `.json`
     * @param value - the whole new contents
     */
    fun writeJson(name: String, value: JSONObject) = synchronized(lock) {
        writes[name] = (writes[name] ?: 0L) + 1
        val file = AtomicFile(File(dir, "$name.json"))
        val out = file.startWrite()
        try {
            out.write(value.toString().toByteArray(Charsets.UTF_8))
            file.finishWrite(out)
        } catch (e: Exception) {
            file.failWrite(out)
            throw e
        }
    }

    /**
     * @description Reads, changes and writes one file under the lock, so no other writer slips in between.
     * @param name - the file
     * @param change - gets the current contents (an empty object when missing) and changes it in place
     * @returns the contents as written
     */
    fun update(name: String, change: (JSONObject) -> Unit): JSONObject = synchronized(lock) {
        val json = readJson(name) ?: JSONObject()
        change(json)
        writeJson(name, json)
        json
    }

    /**
     * @description `update` for a file that may well need no change: written only when `change` says it changed
     * something, so a large file read to be checked isn't written back as it was (which would also make every cache
     * of it read it again).
     * @param name - the file
     * @param change - changes the current contents in place; true when it changed anything
     * @returns whether it was written (false too when the file doesn't exist)
     */
    fun updateIf(name: String, change: (JSONObject) -> Boolean): Boolean = synchronized(lock) {
        val json = readJson(name) ?: return@synchronized false
        if (!change(json)) return@synchronized false
        writeJson(name, json)
        true
    }

    /**
     * @description A stamp that changes whenever a file is written or deleted, for caches of what was read
     * from it: this process's own writes are counted, and the file's time and size catch any other.
     */
    fun stamp(name: String): String = synchronized(lock) {
        val file = File(dir, "$name.json")
        "${writes[name] ?: 0L}:${file.lastModified()}:${file.length()}"
    }

    /** @description Deletes one file (and its atomic-write side files). */
    fun delete(name: String) = synchronized(lock) {
        writes[name] = (writes[name] ?: 0L) + 1
        AtomicFile(File(dir, "$name.json")).delete()
    }

    /** @description The names of every stored file starting with `prefix`, without `.json`. */
    fun names(prefix: String): List<String> = synchronized(lock) {
        dir.listFiles().orEmpty().map { it.name }.filter { it.startsWith(prefix) && it.endsWith(".json") }.map { it.removeSuffix(".json") }
    }

    /** @description Deletes everything (unpairing). */
    fun clear() = synchronized(lock) {
        dir.listFiles().orEmpty().forEach { it.delete() }
    }

    companion object {
        private const val TAG = "OxidianCompanion"
        private val lock = Any()

        /** The encrypted device key (see `KeyVault`). */
        const val KEY = "key"
        /** The pairing: server, vault, device id, names. */
        const val PAIRING = "pairing"
        /** Sync state: last fetch, last error, the push token and what pushes have done. */
        const val STATE = "state"
        /** Per-phone preferences (`Prefs` in contract.ts). */
        const val PREFS = "prefs"
        /** Edits waiting to be sent, in order. */
        const val QUEUE = "queue"
        /** Per-widget settings: Note widgets' notes, month and day offsets, week headings. */
        const val WIDGETS = "widgets"
        /** Scheduled and already-shown reminders. */
        const val ALARMS = "alarms"
        /** The phone's own vault: a kept join code (sealed), where the vault was installed, and the folder note texts are read from (`VaultSetup`). */
        const val VAULT = "vault"
        /** Prefix of the files holding each subscription's spec and answer. */
        const val SUB_PREFIX = "sub-"
    }
}
