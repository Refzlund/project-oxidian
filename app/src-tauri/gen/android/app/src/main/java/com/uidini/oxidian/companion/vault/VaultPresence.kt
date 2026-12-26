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

/** The file the plugin keeps a synced folder's id in. */
private const val FOLDER_ID_FILE = ".oxidian/folder-id"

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
