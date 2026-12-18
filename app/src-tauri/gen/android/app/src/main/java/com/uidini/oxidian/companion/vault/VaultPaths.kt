package com.uidini.oxidian.companion.vault

import java.security.MessageDigest

/*
	──────────────────────────────
	   Reading the phone's vault: paths
	──────────────────────────────
	When the vault is on this phone too (Obsidian mobile, synced by Oxidian), the app reads note texts from its
	folder rather than keeping copies of them (Docs/Phone sees the whole vault (plan).md, part 4). Finding a note
	by its vault path is decided here, without Android, so the JVM tests (`VaultPathsTest`) check it;
	`VaultReader` supplies the folder listings through Android's Storage Access Framework.

	→ KEY: a note's path comes from the server, so it is outside input. Only a plain relative path to a Markdown
	  note is looked up (`vaultPathSegments`): no `..`, `.`, empty or absolute part, no backslash, NUL or drive,
	  and no part starting with a dot (`.obsidian` and `.oxidian` hold settings and this phone's join code, never
	  notes Obsidian shows).
	→ KEY: a lookup walks folder listings by name from the vault folder down (`locate`) and never builds a
	  document id from the path, so even a path that slipped past the check could only name something inside the
	  vault folder.
	→ GOTCHA: Android's shared storage ignores case, so a name not found as written is looked for without it.
*/

/** The most bytes of a note read from the vault: an Ink note's text may be 256 KB (the server's own limit), with room. */
const val MAX_NOTE_BYTES = 512 * 1024

/**
 * @description A text's fingerprint: SHA-256 of its UTF-8, in lower-case hex, the same as the server's `textHash` on a
 * subscription item (server/src/core/text-hash.ts) and a device's sync engine keeps. What tells whether the vault on
 * this phone holds a note's text as the server has it (VaultLink.kt).
 * @example textHash("") == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
 */
fun textHash(text: String): String =
    MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

/** A note as the vault holds it. */
data class VaultText(
    val text: String,
    /** When the file last changed, ms since epoch (0 when the storage doesn't say). */
    val modified: Long,
) {
    /** Its fingerprint (`textHash`), worked out once. */
    val hash: String by lazy { textHash(text) }
}

/**
 * @description The parts of a note's vault path, or null when it isn't one the app reads: empty, absolute (`/x`,
 * `C:…`), with a backslash or a NUL, a `.`/`..`/empty part, a part starting with a dot, or not a `.md` file.
 * @param path - the note's path as the server sent it (`Calendar/2026-12-18 Dentist.md`)
 * @example vaultPathSegments("Calendar/Dentist.md") == listOf("Calendar", "Dentist.md")
 * @example vaultPathSegments("../Dentist.md") == null
 */
fun vaultPathSegments(path: String): List<String>? {
    if (path.isEmpty() || path.startsWith("/") || '\\' in path || '\u0000' in path) return null
    val segments = path.split('/')
    if (segments.any { it.isEmpty() || it == "." || it == ".." || it.startsWith(".") }) return null
    // A drive (`C:`) or a scheme-like first part is no folder of the vault.
    if (':' in segments[0]) return null
    if (!segments.last().lowercase().endsWith(".md")) return null
    return segments
}

/** One document in a vault folder, as a listing names it. */
data class VaultEntry(
    /** Its document id, for reading it or listing it (a folder). */
    val id: String,
    /** Its name as the storage shows it. */
    val name: String,
    val isFolder: Boolean,
    /** When it last changed, ms since epoch (0 when the storage doesn't say). */
    val modified: Long,
    /** Its size in bytes (0 for a folder, or when the storage doesn't say). */
    val size: Long,
)

/** Lists one folder of the vault; `VaultReader` answers through the Storage Access Framework, tests with a map. */
fun interface FolderListing {
    /**
     * @description The documents directly in a folder; empty when it has none or is gone.
     * @param folderId - the folder's document id
     */
    fun children(folderId: String): List<VaultEntry>
}

/**
 * @description The entry named `name` among a folder's children: as written first, else ignoring case (the
 * storage does).
 */
fun childNamed(children: List<VaultEntry>, name: String): VaultEntry? =
    children.firstOrNull { it.name == name } ?: children.firstOrNull { it.name.equals(name, ignoreCase = true) }

/**
 * @description The file at `segments` below the vault folder, walking one listing per folder; null when any part is
 * missing, a folder part is a file, or the last part is a folder.
 * @param root - the vault folder's document id
 * @param segments - the path's parts (`vaultPathSegments`, or a fixed internal path such as `PAIRED_FILE`'s)
 * @param listing - lists a folder
 */
fun locate(root: String, segments: List<String>, listing: FolderListing): VaultEntry? {
    if (segments.isEmpty()) return null
    var folder = root
    for ((i, segment) in segments.withIndex()) {
        val child = childNamed(listing.children(folder), segment) ?: return null
        if (i == segments.lastIndex) return child.takeIf { !it.isFolder }
        if (!child.isFolder) return null
        folder = child.id
    }
    return null
}
