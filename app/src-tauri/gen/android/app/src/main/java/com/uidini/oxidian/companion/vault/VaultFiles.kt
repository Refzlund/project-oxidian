package com.uidini.oxidian.companion.vault

import com.uidini.oxidian.companion.core.takeCharacters

/*
	──────────────────────────────
	   Writing a ready vault: decisions
	──────────────────────────────
	The server's `vault.zip` holds ONE folder (the vault's name) with Oxidian's files and `.oxidian/join.json`.
	The app writes it into a folder the person picked. Everything decided about that, without Android, so the
	JVM tests (`VaultFilesTest`) check it: which zip entries are safe to write, the folder's free name, and the
	picked folder's real path.

	→ KEY: a zip entry's name is outside input. A name with `..`, an absolute path, a drive or a backslash could
	  write outside the new vault folder; `readyVaultPlan` refuses the whole archive rather than skip one entry,
	  since a server that sends one is not to be trusted with the rest.
*/

/** The most files a ready vault may hold: the server sends five. */
const val MAX_VAULT_FILES = 200

/** The most bytes a ready vault's files may hold together: Oxidian's code is a few MB. */
const val MAX_VAULT_BYTES = 64L * 1024 * 1024

/** A ready vault that can't be written, in words for the screen. */
class VaultZipException(message: String) : Exception(message)

/** What a ready vault's zip holds, checked. */
data class ReadyVaultPlan(
    /** The zip's one top folder: the vault's suggested folder name. */
    val folder: String,
    /** Each file's path below that folder, as segments, with the zip entry it comes from. */
    val files: List<Pair<List<String>, String>>,
)

/**
 * @description The segments of a zip entry's name, or null when it isn't a plain relative path: empty, absolute
 * (`/x`, `C:…`), with a backslash, a NUL, or a `.`/`..`/empty segment. A folder entry's trailing `/` is allowed.
 * @param name - the entry's name as the zip stores it
 */
fun zipEntrySegments(name: String): List<String>? {
    if (name.isEmpty() || name.startsWith("/") || '\\' in name || '\u0000' in name) return null
    val segments = name.removeSuffix("/").split('/')
    if (segments.any { it.isEmpty() || it == "." || it == ".." }) return null
    // A drive (`C:`) or a scheme-like first name is not a folder of the vault.
    if (':' in segments[0]) return null
    return segments
}

/**
 * @description Checks a ready vault's zip entries and lists the files to write.
 * @param entries - each entry's name and whether it is a folder entry, in the zip's order
 * @returns the top folder and the files below it
 * @throws VaultZipException when an entry is unsafe, the entries don't share one top folder, two files would land
 *   on one name (Android's storage ignores case), there are too many, or there is no file at all
 */
fun readyVaultPlan(entries: List<Pair<String, Boolean>>): ReadyVaultPlan {
    if (entries.size > MAX_VAULT_FILES) throw VaultZipException("The vault’s download holds more files than a new vault has.")
    var top: String? = null
    val files = mutableListOf<Pair<List<String>, String>>()
    val seen = HashSet<String>()
    for ((name, isFolder) in entries) {
        val segments = zipEntrySegments(name) ?: throw VaultZipException("The vault’s download has a file in an unsafe place, so nothing was written.")
        if (top == null) top = segments[0]
        if (segments[0] != top) throw VaultZipException("The vault’s download doesn’t hold one vault folder, so nothing was written.")
        if (isFolder) continue
        if (segments.size < 2) throw VaultZipException("The vault’s download doesn’t hold one vault folder, so nothing was written.")
        val below = segments.drop(1)
        if (!seen.add(below.joinToString("/").lowercase())) throw VaultZipException("The vault’s download holds the same file twice, so nothing was written.")
        files += below to name
    }
    if (top == null || files.isEmpty()) throw VaultZipException("The vault’s download is empty.")
    return ReadyVaultPlan(top, files)
}

/**
 * @description The vault folder's name in the picked folder: `base` when it's free, else `base 2`, `base 3`, …
 * (each shortened so the name stays within 80 characters, as `vaultFolderName` keeps it).
 * @param base - the vault's folder name
 * @param taken - whether a name is in use (a file, or a folder that isn't empty); Android's storage ignores
 *   case, so the caller compares without it
 * @param tries - how many numbers to try
 * @returns the free name, or null when every one tried is taken
 */
fun freeFolderName(base: String, taken: (String) -> Boolean, tries: Int = 99): String? {
    if (!taken(base)) return base
    for (n in 2..tries + 1) {
        val suffix = " $n"
        val name = takeCharacters(base, 80 - suffix.length).trimEnd(' ', '.') + suffix
        if (!taken(name)) return name
    }
    return null
}

/** Android's own document provider for the phone's storage (and SD cards). */
const val EXTERNAL_STORAGE_AUTHORITY = "com.android.externalstorage.documents"

/** Where Android mounts the phone's own storage (the "primary" volume) for apps such as Obsidian. */
private const val PRIMARY_ROOT = "/storage/emulated/0"

/**
 * @description The absolute path of a folder the person picked, when it is on the phone's own storage:
 * `primary:Documents/Vaults` is `/storage/emulated/0/Documents/Vaults`; `home:x` (the Documents root some phones
 * offer) is `Documents/x`. Null for any other provider or volume (an SD card, a cloud drive), where Obsidian
 * can't be sent to a path.
 * @param authority - the picked tree's authority
 * @param treeDocumentId - `DocumentsContract.getTreeDocumentId` of the picked tree
 */
fun primaryStoragePath(authority: String?, treeDocumentId: String): String? {
    if (authority != EXTERNAL_STORAGE_AUTHORITY) return null
    val colon = treeDocumentId.indexOf(':')
    if (colon < 0) return null
    val root = when (treeDocumentId.substring(0, colon)) {
        "primary" -> PRIMARY_ROOT
        "home" -> "$PRIMARY_ROOT/Documents"
        else -> return null
    }
    val relative = treeDocumentId.substring(colon + 1).trim('/')
    if (relative.isEmpty()) return root
    if (relative.split('/').any { it.isEmpty() || it == "." || it == ".." }) return null
    return "$root/$relative"
}

/**
 * @description Where a picked folder is, in words for people: its place on the phone's own storage
 * (`Documents/Family`), else its name.
 * @param authority - the picked tree's authority
 * @param treeDocumentId - `DocumentsContract.getTreeDocumentId` of the picked tree (the folder itself)
 * @param name - the folder's name, for anywhere else
 */
fun folderLocation(authority: String?, treeDocumentId: String, name: String): String {
    val path = primaryStoragePath(authority, treeDocumentId) ?: return name
    return path.removePrefix(PRIMARY_ROOT).trim('/').ifEmpty { name }
}

/**
 * @description The phone's own storage's document id for an absolute path on it (`/storage/emulated/0/Documents/Family`
 * → `primary:Documents/Family`), for starting the folder picker there; null for a path elsewhere.
 */
fun primaryDocumentId(path: String): String? {
    if (!path.startsWith("$PRIMARY_ROOT/")) return null
    val relative = path.removePrefix("$PRIMARY_ROOT/").trim('/')
    if (relative.isEmpty() || relative.split('/').any { it.isEmpty() || it == "." || it == ".." }) return null
    return "primary:$relative"
}

/**
 * @description Where a vault folder is, in words for people: the picked folder's place on the phone's storage
 * and the vault's name (`Documents/Vaults/Family`), or only the vault's name elsewhere.
 * @param authority - the picked tree's authority
 * @param treeDocumentId - `DocumentsContract.getTreeDocumentId` of the picked tree
 * @param folder - the vault's folder name inside it
 */
fun vaultLocation(authority: String?, treeDocumentId: String, folder: String): String {
    val path = primaryStoragePath(authority, treeDocumentId) ?: return folder
    val relative = path.removePrefix(PRIMARY_ROOT).trim('/')
    return if (relative.isEmpty()) folder else "$relative/$folder"
}
