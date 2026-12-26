package com.uidini.oxidian.companion.vault

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.util.Log
import com.uidini.oxidian.companion.core.CompanionException
import com.uidini.oxidian.companion.core.JoinLink
import com.uidini.oxidian.companion.core.vaultFolderName
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.ZipFile

/*
	──────────────────────────────
	   Installing the phone's vault
	──────────────────────────────
	Downloads `<server>/join/<vault>/<code>/vault.zip` (a ready vault: Oxidian's files, Oxidian switched on, and
	`.oxidian/join.json`) and writes it into a folder the person picked with Android's folder picker. The plugin
	reads join.json on its first start in Obsidian and joins by itself.

	→ KEY: only the folder the person picked is written to, through the Storage Access Framework: the app has no
	  "all files" permission and needs none.
	→ KEY: the vault goes into a NEW folder named after the vault (`Family`, or `Family 2` when that name is taken
	  by a file or a folder with anything in it). Nothing that was there is ever written over; an empty folder of
	  that name is used as it is.
	→ GOTCHA: Android's shared storage ignores case (`family` and `Family` are one folder), so names are compared
	  without it.
	→ Downloading never uses the code up: only the plugin's claim, later, does.
*/

object VaultInstaller {
    private const val TAG = "OxidianCompanion"

    /** The download's own limit: the files' limit plus room for the zip's headers. */
    private const val MAX_DOWNLOAD = MAX_VAULT_BYTES + 1024 * 1024

    /** A download or file bigger than a ready vault can be. */
    private class TooLarge(message: String) : IOException(message)

    /** Where the vault was written. */
    data class Written(
        /** The vault folder's name, which is its name in Obsidian. */
        val folder: String,
        /** The vault folder's document id in the picked tree, for reading note texts from it later (VaultLink.kt). */
        val folderId: String,
        /** Where it is, for people (`Documents/Family`). */
        val location: String,
        /** Its absolute path, or null when the picked folder isn't on the phone's own storage. */
        val path: String?,
    )

    /**
     * @description Downloads the ready vault for a join code and writes it into the picked folder.
     * @param context - for the cache folder and the content resolver
     * @param tree - the folder the person picked (ACTION_OPEN_DOCUMENT_TREE's answer)
     * @param link - the server, vault and code to download it with
     * @returns where it was written
     * @throws CompanionException `vault-missing` (the vault has no synced copy of Oxidian yet), `offline`,
     *   `server-error`, `vault-corrupt` (an unsafe or oversized download), `no-room` (every free name taken) or
     *   `vault-write` (the folder couldn't be written)
     */
    fun install(context: Context, tree: Uri, link: JoinLink): Written {
        val dir = File(context.cacheDir, "vault").apply { mkdirs() }
        // Its own name, so a second install (which `Core` prevents) could never write the same file.
        val download = File(dir, "download-${System.nanoTime()}.zip")
        try {
            download("${link.server}/join/${link.vault}/${link.code}/vault.zip", download)
            val zip = try {
                ZipFile(download)
            } catch (e: IOException) {
                throw CompanionException("vault-corrupt", "The vault’s download is damaged. Try again.", e)
            }
            return zip.use { write(context.contentResolver, tree, it) }
        } finally {
            download.delete()
        }
    }

    /**
     * @description Streams the ready vault into a file, refusing one bigger than a ready vault can be.
     * @throws CompanionException `vault-missing` (404), `server-error`, `vault-corrupt` (too large) or `offline`
     */
    internal fun download(url: String, file: File) {
        val connection = try {
            URL(url).openConnection() as HttpURLConnection
        } catch (e: IOException) {
            throw offline(e)
        }
        try {
            connection.connectTimeout = 15_000
            connection.readTimeout = 30_000
            connection.useCaches = false
            val status = connection.responseCode
            // The join page answers 404 for a code it can't use too; `Core` asked about the code just before.
            if (status == HttpURLConnection.HTTP_NOT_FOUND) {
                throw CompanionException(
                    "vault-missing",
                    "The vault doesn’t have Oxidian’s files yet. Ask whoever invited you to open the vault in Obsidian once, with Oxidian’s sync on, then try again.",
                )
            }
            if (status !in 200..299) throw CompanionException("server-error", "The server couldn’t make the vault (HTTP $status). Try again later.")
            if (connection.contentLengthLong > MAX_DOWNLOAD) throw TooLarge("The download is ${connection.contentLengthLong} bytes.")
            var received = 0L
            connection.inputStream.use { input ->
                file.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        received += n
                        if (received > MAX_DOWNLOAD) throw TooLarge("The download passed $MAX_DOWNLOAD bytes.")
                        output.write(buffer, 0, n)
                    }
                }
            }
        } catch (e: TooLarge) {
            throw CompanionException("vault-corrupt", "The vault’s download is bigger than a new vault can be, so it wasn’t written.", e)
        } catch (e: IOException) {
            throw offline(e)
        } finally {
            connection.disconnect()
        }
    }

    private fun offline(e: IOException) = CompanionException("offline", "The vault couldn’t be downloaded. Check the connection and try again.", e)

    /**
     * @description Writes the zip's vault folder into the picked folder under a free name. When anything fails,
     * what was written is removed again, so a retry starts clean.
     */
    private fun write(resolver: ContentResolver, tree: Uri, zip: ZipFile): Written {
        val plan = try {
            readyVaultPlan(zip.entries().toList().map { it.name to it.isDirectory })
        } catch (e: VaultZipException) {
            throw CompanionException("vault-corrupt", e.message ?: "The vault’s download is damaged.", e)
        }
        val docs = DocumentTree(resolver, tree)
        val rootId = DocumentsContract.getTreeDocumentId(tree)
        val base = vaultFolderName(plan.folder)
        // Every listing (the picked folder's, and a same-named folder's to see whether it's empty) may be refused.
        val (free, here) = try {
            val here = docs.children(rootId).associateBy { it.name.lowercase() }
            freeFolderName(base, { n -> here[n.lowercase()]?.let { !it.isFolder || docs.children(it.id).isNotEmpty() } ?: false }) to here
        } catch (e: SecurityException) {
            throw CompanionException("vault-write", "The app may not write into that folder. Pick another one, in Documents say.", e)
        }
        val name = free ?: throw CompanionException("no-room", "Every name like “$base” is taken in that folder. Pick another folder.")
        // An empty folder of that name is used as it is (the person may have made it for the vault).
        val reused = here[name.lowercase()]

        val written = mutableListOf<String>()
        val folderId = try {
            reused?.id ?: docs.createFolder(rootId, name).also(written::add)
        } catch (e: IOException) {
            throw CompanionException("vault-write", "The vault couldn’t be made in that folder. Pick another one, in Documents say.", e)
        }
        try {
            // Folders made so far, by their path below the vault folder (lower-case: the storage ignores case).
            val folders = HashMap<String, String>()
            var bytes = 0L
            for ((segments, entryName) in plan.files) {
                var parent = folderId
                for (depth in 1 until segments.size) {
                    val key = segments.subList(0, depth).joinToString("/").lowercase()
                    val inside = parent
                    parent = folders.getOrPut(key) { docs.createFolder(inside, segments[depth - 1]).also { if (reused != null && depth == 1) written += it } }
                }
                val file = docs.createFile(parent, segments.last())
                if (reused != null && segments.size == 1) written += DocumentsContract.getDocumentId(file)
                val entry = zip.getEntry(entryName) ?: throw IOException("The zip lost its entry $entryName.")
                zip.getInputStream(entry).use { input ->
                    (resolver.openOutputStream(file, "w") ?: throw IOException("No stream for $entryName.")).use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val n = input.read(buffer)
                            if (n < 0) break
                            bytes += n
                            if (bytes > MAX_VAULT_BYTES) throw TooLarge("The vault's files passed $MAX_VAULT_BYTES bytes.")
                            output.write(buffer, 0, n)
                        }
                    }
                }
            }
            val (idFolder, idName) = FOLDER_ID_FILE.split('/')
            folders[idFolder]?.let { parent -> docs.write(DocumentsContract.getDocumentId(docs.createFile(parent, idName))).use { it.write(newFolderId()) } }
        } catch (e: Exception) {
            // PROPAGATE, after removing what this install wrote: a half-written vault would join with a broken plugin.
            for (id in written.asReversed()) {
                try {
                    docs.delete(id)
                } catch (cleanup: Exception) {
                    // REPORT: the person may see a half-made folder; the install's own failure is what's shown.
                    Log.e(TAG, "[oxidian-companion] couldn't remove a half-written vault file", cleanup)
                }
            }
            throw when (e) {
                is CompanionException -> e
                is TooLarge -> CompanionException("vault-corrupt", "The vault’s files are bigger than a new vault can be, so they weren’t kept.", e)
                is IOException, is SecurityException, is IllegalArgumentException, is IllegalStateException ->
                    CompanionException("vault-write", "The vault couldn’t be written into that folder. Pick another one, in Documents say, and try again.", e)
                else -> e
            }
        }
        // The storage may have adjusted the name (characters it can't hold); Obsidian sees the stored one.
        val folder = docs.displayName(folderId) ?: name
        return Written(
            folder = folder,
            folderId = folderId,
            location = vaultLocation(tree.authority, rootId, folder),
            path = primaryStoragePath(tree.authority, rootId)?.let { "$it/$folder" },
        )
    }
}
