package com.uidini.oxidian.companion.vault

import com.uidini.oxidian.companion.core.InstalledVault
import com.uidini.oxidian.companion.core.LinkedVault
import com.uidini.oxidian.companion.core.PAIRED_FILE
import com.uidini.oxidian.companion.vault.guard.OXIDIAN_ID
import com.uidini.oxidian.companion.vault.install.JOIN_FILE

/*
	──────────────────────────────
	   Is the vault still in its folder
	──────────────────────────────
	The app remembers where it installed or linked the vault, but the folder is the person's: they delete it in a file
	manager, or move it. Decided here, without Android, so `VaultPresenceTest` checks it; KnownVault.kt looks.

	→ WHY: on 2026-12-26 a person deleted the vault's folder to start over. The app went on offering "Open Obsidian" for
	  it, and refused the new folder they made, as the old one was still "the vault".
	→ KEY: a folder of that name proves nothing. Obsidian, asked to open a vault whose folder is gone, makes the folder
	  again with only its own `.obsidian` in it. So the vault is there when something of Oxidian's is (`VAULT_MARKS`).
	→ KEY: what can't be seen is UNKNOWN, and the app then goes on as if the vault were there: a storage that isn't
	  mounted yet, or a folder the app may not look into, is no deleted vault.
*/

/** Whether the vault is in the folder the app knows. */
enum class Presence {
    HERE,

    /** The folder is gone, or holds nothing of Oxidian's: the vault isn't there. */
    GONE,

    /** It can't be seen now. */
    UNKNOWN,
}

/**
 * The file a synced folder's own id is in (sync-client `folder-identity.ts`): the plugin writes one, and so does an install.
 * → WHY an install does: Obsidian knows a vault by its folder's path, so a vault installed again where an old one was gets
 *   the old one's list of files. The id says it is another folder; without it, files not downloaded here could be taken
 *   for deleted, on the server too.
 */
const val FOLDER_ID_FILE = ".oxidian/folder-id"

/** @description A new folder's id, as its file's bytes: letters, digits and dashes, as the plugin reads it. */
fun newFolderId(): ByteArray = java.util.UUID.randomUUID().toString().toByteArray(Charsets.UTF_8)

/** Oxidian's own folder in a vault: it stays when its files go missing (vault/guard/), so that is no lost vault. */
const val OXIDIAN_FOLDER = ".obsidian/plugins/$OXIDIAN_ID"

/**
 * What only a folder with this app's kind of vault holds; one of them is enough.
 * → GOTCHA: not `.oxidian` itself, as the app writes its own files in there (mobiledata/VaultFiles.kt).
 */
val VAULT_MARKS = listOf(PAIRED_FILE, FOLDER_ID_FILE, JOIN_FILE, OXIDIAN_FOLDER)

/**
 * @description Whether a vault is in its folder.
 * @param storage - the storage the folder is on is there to be looked at
 * @param folder - the folder exists; null when that can't be told
 * @param marked - one of `VAULT_MARKS` is in it; null when that can't be told. Asked only of a folder that exists
 */
fun presenceOf(storage: Boolean, folder: Boolean?, marked: () -> Boolean?): Presence = when {
    !storage || folder == null -> Presence.UNKNOWN
    !folder -> Presence.GONE
    else -> when (marked()) {
        true -> Presence.HERE
        false -> Presence.GONE
        null -> Presence.UNKNOWN
    }
}

/**
 * @description Whether one of `VAULT_MARKS` is below a folder, one listing per folder on the way.
 * @param root - the vault folder's document id
 * @param listing - lists a folder; null when it can't be read
 * @returns null when a listing it needed can't be read and no other mark was found
 */
fun holdsMark(root: String, listing: (String) -> List<VaultEntry>?): Boolean? {
    val listed = HashMap<String, List<VaultEntry>?>()
    var unread = false
    for (mark in VAULT_MARKS) {
        var at: String? = root
        for (name in mark.split('/')) {
            val children = at?.let { id -> listed.getOrPut(id) { listing(id) } }
            if (at != null && children == null) unread = true
            at = children?.let { childNamed(it, name)?.id }
        }
        if (at != null) return true
    }
    return if (unread) null else false
}

/** Why the vault mustn't be opened in Obsidian now: the contract's code, and the words for the screen. */
data class OpenRefusal(val code: String, val words: String)

/**
 * @description Decides whether the vault may be opened in Obsidian.
 * @param known - the app knows a folder of the vault (installed or linked)
 * @param goneFrom - where the vault was, when it is in none of the known folders any more; asked only when one is known
 * @param halfThere - an install is under way, or one stopped before its end in the folder Obsidian knows
 * @param forgottenGone - where the folder unlinked last was, when that is gone; asked only when none is known
 * @param guideDue - Obsidian wasn't shown the vault's folder yet; asked only when one is known and there
 */
fun openRefusal(known: Boolean, goneFrom: () -> String?, halfThere: Boolean, forgottenGone: () -> String?, guideDue: () -> Boolean): OpenRefusal? {
    if (!known && halfThere) return OpenRefusal("installing", "Your vault isn’t fully installed yet. You can open it once the install is done.")
    val where = if (known) goneFrom() else forgottenGone()
    if (where == null) {
        if (!known || !guideDue()) return null
        return OpenRefusal("guide-due", "Obsidian doesn’t know your vault’s folder yet. Choose “Open Obsidian” in the app’s menu: it shows how to open it the first time.")
    }
    return OpenRefusal("vault-gone", "Your vault isn’t in $where any more. If you moved it, choose its folder in Settings → Vault and sync. Otherwise you can install it again there.")
}

/** @description Every folder a path is in, up to (not with) the storage's root: `/s/A/B/C` in `/s` is in `/s/A/B` and `/s/A`. */
fun foldersAround(path: String, root: String): List<String> =
    generateSequence(path.substringBeforeLast('/')) { it.substringBeforeLast('/') }.takeWhile { it.length > root.length && it.startsWith("$root/") }.toList()

/** Which of the folders the app knows the vault is gone from. */
data class VaultGone(val installed: Boolean = false, val linked: Boolean = false) {
    /**
     * @description Where the vault was, in words, when it is in none of the folders the app knows; null while it is in
     * one of them, or none is known.
     */
    fun from(installed: InstalledVault?, linked: LinkedVault?): String? = when {
        installed != null && !this.installed || linked != null && !this.linked -> null
        else -> installed?.location ?: linked?.location
    }
}
