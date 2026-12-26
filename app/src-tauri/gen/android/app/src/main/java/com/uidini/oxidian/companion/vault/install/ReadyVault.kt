package com.uidini.oxidian.companion.vault.install

import android.content.Context
import com.uidini.oxidian.companion.core.CompanionException
import com.uidini.oxidian.companion.core.JoinLink
import com.uidini.oxidian.companion.vault.FOLDER_ID_FILE
import com.uidini.oxidian.companion.vault.MAX_VAULT_BYTES
import com.uidini.oxidian.companion.vault.VaultInstaller
import com.uidini.oxidian.companion.vault.VaultZipException
import com.uidini.oxidian.companion.vault.newFolderId
import com.uidini.oxidian.companion.vault.readyVaultPlan
import java.io.File
import java.io.IOException
import java.util.zip.ZipFile

/*
	──────────────────────────────
	   The ready vault, without its join file
	──────────────────────────────
	The install's folder step writes the server's ready vault (`vault.zip`: Oxidian's code, Oxidian switched on) into
	the vault folder, and holds its join file back until the files are down (the link step): Oxidian joins only once
	the join file is there, so it can't start syncing a half-downloaded vault if Obsidian is opened early.

	→ KEY: a file already at a path is left as it is (a resumed run wrote it, or it is the person's own).
	→ KEY: the join file is written from the install's own code rather than taken from the zip: a code that ran out
	  while the install waited for Wi-Fi is replaced, and the zip's copy would name the old one.
*/

/** The ready vault's join file, relative to the vault (join.ts `JOIN_FILE`). */
const val JOIN_FILE = ".oxidian/join.json"

/**
 * @description The join file's bytes as the server's `readyVault` writes them (`JSON.stringify(join, null, '\t')`):
 * the server, the vault, the code and the vault's name; and what this phone keeps (`folders`, only settings that
 * differ from what they inherit) and `quietDays`, when the person chose them.
 * → The code is a secret: these bytes go only into the vault folder, never into a log.
 */
fun joinFileBytes(server: String, vault: String, code: String, vaultName: String, keep: List<ModeSetting> = emptyList(), quietDays: Int? = null): ByteArray {
    val fields = mutableListOf(
        "\"server\": ${jsonText(server)}",
        "\"vault\": ${jsonText(vault)}",
        "\"code\": ${jsonText(code)}",
        "\"vaultName\": ${jsonText(vaultName)}",
    )
    // What this phone keeps, as the plugin applies it on join (protocol join.ts `folders`, `quietDays`).
    if (keep.isNotEmpty()) fields += "\"folders\": [" + keep.joinToString(", ") { "{\"path\": ${jsonText(it.path)}, \"mode\": \"${it.mode.word}\"}" } + "]"
    if (quietDays != null) fields += "\"quietDays\": $quietDays"
    return fields.joinToString(",\n\t", prefix = "{\n\t", postfix = "\n}").toByteArray(Charsets.UTF_8)
}

/** One file of the ready vault as the install writes it: where, and its name in the zip (null: the folder's own id, made here). */
data class ReadyFile(val path: String, val entry: String?)

/**
 * @description What of the ready vault is written, in order: the folder's own id, without which the plugin could take a new
 * folder for an old one at the same path (`FOLDER_ID_FILE`), then everything but the join file (see the file note).
 * → KEY: the id first. An Obsidian opened meanwhile, which knows an old vault at this path, runs Oxidian from its code on.
 * → GOTCHA: over an id that is there already (`VaultIndex.place`): an Oxidian still running for the old vault marks an emptied
 * folder as its own again, and under its id this vault would sync as the old one.
 * @param files - the zip's files: their path in the vault, and their entry's name
 */
fun readyFiles(files: List<Pair<String, String>>): List<ReadyFile> =
    listOf(ReadyFile(FOLDER_ID_FILE, null)) + files.filterNot { (path, _) -> path.equals(JOIN_FILE, ignoreCase = true) }.map { (path, entry) -> ReadyFile(path, entry) }

/** Writing the ready vault. */
internal object ReadyVault {
    /**
     * @description Downloads the ready vault for a code and writes its files, but the join file, into the vault folder,
     * with an id of its own (`FOLDER_ID_FILE`).
     * @throws CompanionException `vault-missing` (the vault has no synced copy of Oxidian yet), `offline`,
     *   `server-error` or `vault-corrupt` (an unsafe or oversized download)
     * @throws IOException or SecurityException when the folder can't be written
     */
    fun write(context: Context, index: VaultIndex, link: JoinLink) {
        val dir = File(context.cacheDir, "vault").apply { mkdirs() }
        val download = File(dir, "ready-${System.nanoTime()}.zip")
        try {
            VaultInstaller.download("${link.server}/join/${link.vault}/${link.code}/vault.zip", download)
            val zip = try {
                ZipFile(download)
            } catch (e: IOException) {
                throw CompanionException("vault-corrupt", "The vault’s download is damaged. Try again.", e)
            }
            zip.use {
                val plan = try {
                    readyVaultPlan(it.entries().toList().map { entry -> entry.name to entry.isDirectory })
                } catch (e: VaultZipException) {
                    throw CompanionException("vault-corrupt", e.message ?: "The vault’s download is damaged.", e)
                }
                var left = MAX_VAULT_BYTES
                for ((path, name) in readyFiles(plan.files.map { (segments, name) -> segments.joinToString("/") to name })) {
                    if (name == null) {
                        index.place(path, newFolderId())
                        continue
                    }
                    val entry = it.getEntry(name) ?: throw CompanionException("vault-corrupt", "The vault’s download is damaged. Try again.")
                    // Read with the ready vault's own limit: a zip entry can unpack to far more than it downloads as.
                    val bytes = it.getInputStream(entry).use { input -> readUpTo(input, (left + 1).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()) }
                    left -= bytes.size
                    if (left < 0) throw CompanionException("vault-corrupt", "The vault’s files are bigger than a new vault can be, so they weren’t kept.")
                    index.placeNew(path, bytes)
                }
            }
        } finally {
            download.delete()
        }
    }
}
