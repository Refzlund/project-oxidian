package com.uidini.oxidian.companion.vault.install

import org.json.JSONObject

/*
	──────────────────────────────
	   "Choose what to keep": the vault's tree
	──────────────────────────────
	The screen lists the vault's folders and files from the install's file list (the presync snapshot), one level at a
	time (a folder opens on a tap) or by search, each with the mode it has here: its own choice, or the one it inherits
	(shown dimmed). Apart from Android so `KeepTreeTest` checks it.

	→ KEY: only what the person may choose: files that sync to a phone (PathRules.kt), never a path starting with `.`
	  (Oxidian's and the config folder: join.json refuses such a choice, and the install always downloads them).
*/

/** The most search results one answer lists (the screen asks to narrow the search beyond). */
const val TREE_SEARCH_MAX = 200

/** The most choices join.json carries (protocol `LIMITS.joinFoldersMax`). */
const val KEEP_CHOICES_MAX = 500

/** The most days "On demand" files may stay unused (protocol `LIMITS.demandDaysMax`). */
const val QUIET_DAYS_MAX = 90

/** One row of the tree: a folder or a file, and what this phone does with it. */
data class TreeEntry(
    /** Its vault path. */
    val path: String,
    /** Its last name. */
    val name: String,
    val folder: Boolean,
    /** Files in it (a folder), or 1. */
    val files: Int,
    /** Bytes in it (attachments and notes as the snapshot lists them). */
    val size: Long,
    /** What this phone does with it: its own choice, or the nearest folder's. */
    val mode: DeviceMode,
    /** The mode is its own choice (else inherited: shown dimmed). */
    val own: Boolean,
) {
    /** @description The contract's `KeepEntry`. */
    fun json(): JSONObject = JSONObject()
        .put("path", path)
        .put("name", name)
        .put("folder", folder)
        .put("files", files)
        .put("size", size)
        .put("mode", mode.word)
        .put("own", own)
}

/** @description The files the person may choose for: those that sync to a phone, without Oxidian's and the config folder's. */
fun choosableFiles(files: List<FileMeta>): List<FileMeta> {
    val plan = planInstall(files, PathContext())
    return (plan.notes + plan.blobs).filter { !it.path.startsWith(".") }
}

/** @description A row for `path` with the mode it has under `settings`. */
private fun entry(path: String, folder: Boolean, files: Int, size: Long, settings: List<ModeSetting>): TreeEntry {
    val own = settings.firstOrNull { it.path.equals(path, ignoreCase = true) }
    return TreeEntry(path, path.substringAfterLast('/'), folder, files, size, own?.mode ?: modeFor(path, settings), own != null)
}

/**
 * @description The rows directly inside `folder` ("" for the vault's top): its folders first, then its files, each by
 * name (any letter case).
 */
fun treeLevel(files: List<FileMeta>, folder: String, settings: List<ModeSetting>): List<TreeEntry> {
    val prefix = if (folder.isEmpty()) "" else "${folder.trimEnd('/')}/"
    val folders = LinkedHashMap<String, Pair<Int, Long>>()
    val here = mutableListOf<TreeEntry>()
    for (file in files) {
        if (!file.path.startsWith(prefix)) continue
        val rest = file.path.substring(prefix.length)
        val slash = rest.indexOf('/')
        if (slash < 0) {
            here += entry(file.path, false, 1, file.size, settings)
        } else {
            val sub = prefix + rest.substring(0, slash)
            val (count, bytes) = folders[sub] ?: (0 to 0L)
            folders[sub] = (count + 1) to (bytes + file.size)
        }
    }
    val byName = compareBy<TreeEntry> { it.name.lowercase() }
    return folders.map { (path, sum) -> entry(path, true, sum.first, sum.second, settings) }.sortedWith(byName) + here.sortedWith(byName)
}

/**
 * @description The folders and files whose name holds `query` (any letter case), folders first, at most `limit`.
 */
fun treeSearch(files: List<FileMeta>, query: String, settings: List<ModeSetting>, limit: Int): List<TreeEntry> {
    val needle = query.trim().lowercase()
    if (needle.isEmpty()) return emptyList()
    val folders = LinkedHashMap<String, Pair<Int, Long>>()
    val matches = mutableListOf<TreeEntry>()
    for (file in files) {
        val parts = file.path.split('/')
        for (depth in 1 until parts.size) {
            if (!parts[depth - 1].lowercase().contains(needle)) continue
            val path = parts.subList(0, depth).joinToString("/")
            val (count, bytes) = folders[path] ?: (0 to 0L)
            folders[path] = (count + 1) to (bytes + file.size)
        }
        if (matches.size < limit && parts.last().lowercase().contains(needle)) matches += entry(file.path, false, 1, file.size, settings)
    }
    val found = folders.map { (path, sum) -> entry(path, true, sum.first, sum.second, settings) }.sortedBy { it.path.lowercase() }
    return (found + matches.sortedBy { it.path.lowercase() }).take(limit)
}
