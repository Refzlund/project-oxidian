package com.uidini.oxidian.companion.vault.install

import com.uidini.oxidian.companion.core.jsTrim

/*
	──────────────────────────────
	   Which files the phone keeps
	──────────────────────────────
	What comes down is what the plugin itself would keep: a Kotlin port of `classifyPath`/`syncs`/`deviceFilesOf`
	(packages/paths/src/index.ts), as installer/src/presync.rs ports them, with the person's own `sync.exclusions` and
	`sync.deviceFiles` lines from Oxidian's data.json. The phone chooses no folder modes here: everything that syncs is
	kept (`modeFor` with no settings), and the plugin applies the device's own choices later. `PathRulesTest` carries
	the TS tests' vectors, copied.

	→ KEY: Android's shared storage compares names without case, and its storage provider changes a name it can't hold
	  (FAT's quote, star, slash, colon, angle brackets, question mark, backslash and bar, and control characters) or
	  one that is taken. So a file whose name can't be held as it is, or
	  that differs only in letter case from one planned before it, or whose first folder is `.oxidian` or the config
	  folder in another case, is left to the plugin, which syncs it by its own rules.
*/

/** The vault's config folder, as Obsidian names it by default (and the ready vault has it). */
const val CONFIG_DIR = ".obsidian"

/** The plugin's temp suffix (vault-fs.ts): files ending in it are never listed by the plugin. */
const val PART = ".oxidian-part"

/** Oxidian's plugin folder in the vault. */
const val OWN_PLUGIN = ".obsidian/plugins/project-oxidian"

/** Oxidian's settings, which hold the person's own exclusion and per-device lines. */
const val OWN_DATA = "$OWN_PLUGIN/data.json"

/** The plugin list, replaced from the server unless it turns on YAOS. */
const val PLUGIN_LIST = ".obsidian/community-plugins.json"

/** Plugin code files (paths' `PLUGIN_CODE`): never per device, and Oxidian's own are never overwritten. */
private val PLUGIN_CODE = setOf("main.js", "manifest.json", "styles.css")

/** Text extensions (paths/index.ts `TEXT_EXTENSIONS`). */
private val TEXT_EXTENSIONS = setOf(
    "txt", "json", "canvas", "base", "css", "js", "mjs", "cjs", "ts", "yaml", "yml", "csv", "tsv", "xml", "html", "htm", "svg", "toml", "ini", "sh", "py",
    "tex", "bib", "org", "rst", "log",
)

/** Files in the config folder that hold one device's layout (paths' `DEVICE_FILES`). */
private val DEVICE_FILES = setOf("workspace.json", "workspace-mobile.json", "workspaces.json")

/** Plugin files known to hold one device's state (paths/index.ts `DEVICE_PLUGIN_FILES`). */
private val DEVICE_PLUGIN_FILES = listOf("plugins/remember-cursor-position/cursor-positions.json", "plugins/recent-files-obsidian/data.json")

/** A path's class (paths/index.ts `PathClass`). */
enum class PathClass { NOTE, TEXT, BINARY, SHARED_PLUGIN_CODE, SHARED_CONFIG, PERSONAL, DEVICE, DEVICE_LOCAL, SKIPPED }

/** What deciding a path's class needs (paths/index.ts `PathContext`). */
data class PathContext(
    /** Obsidian's config folder, `.obsidian`. */
    val configDir: String = CONFIG_DIR,
    /** The person's own exclusions: a path equal to one, or inside one, is skipped. */
    val exclusions: List<String> = emptyList(),
    /** Folders holding a `.git` folder (none in a new vault; here for the TS vectors). */
    val gitRepos: List<String> = emptyList(),
    /** Files that stay on each device: `deviceFilesOf`. */
    val deviceFiles: List<String> = deviceFilesOf(CONFIG_DIR),
)

/** @description `path === dir || path.startsWith(dir ends with '/' ? dir : dir + '/')`, case-sensitive (paths' `within`). */
private fun within(path: String, dir: String): Boolean = path == dir || path.startsWith(if (dir.endsWith('/')) dir else "$dir/")

/** @description A plugin code file or the plugin list (paths' `isPluginCode`). */
private fun isPluginCode(path: String, configDir: String): Boolean {
    val parts = path.split('/')
    return parts[0] == configDir && ((parts.size == 4 && parts[1] == "plugins" && parts[3] in PLUGIN_CODE) || (parts.size == 2 && parts[1] == "community-plugins.json"))
}

/** @description A path's extension, lower case, '' for none or a leading-dot name (paths' `extensionOf`). */
fun extensionOf(path: String): String {
    val name = path.substring(path.lastIndexOf('/') + 1)
    val dot = name.lastIndexOf('.')
    return if (dot <= 0) "" else name.substring(dot + 1).lowercase()
}

/** @description One answer for every question about a path (paths/index.ts `classifyPath`, ported line by line). */
fun classifyPath(path: String, ctx: PathContext): PathClass {
    val parts = path.split('/')
    if (parts[0] == ".oxidian") return PathClass.DEVICE_LOCAL
    if (parts.any { it == ".git" || it == "node_modules" }) return PathClass.SKIPPED
    if (ctx.gitRepos.any { within(path, it) } || ctx.exclusions.any { within(path, it) }) return PathClass.SKIPPED
    // Plugin code is never per device: every device runs the same plugins.
    if (ctx.deviceFiles.any { within(path, it) } && !isPluginCode(path, ctx.configDir)) return PathClass.DEVICE
    if (parts[0] == ctx.configDir) {
        val rest = parts.drop(1)
        return when {
            rest.size == 1 && rest[0] in DEVICE_FILES -> PathClass.DEVICE
            rest.size == 1 && rest[0] == "community-plugins.json" -> PathClass.SHARED_PLUGIN_CODE
            rest.size == 1 && rest[0] == "types.json" -> PathClass.SHARED_CONFIG
            rest.size == 3 && rest[0] == "plugins" && rest[2] in PLUGIN_CODE -> PathClass.SHARED_PLUGIN_CODE
            rest.firstOrNull() == "themes" || (rest.firstOrNull() == "snippets" && rest.size > 1) -> PathClass.SHARED_CONFIG
            else -> PathClass.PERSONAL
        }
    }
    if (parts[0] == ".trash" || (parts[0].startsWith('.') && parts.size > 1)) return PathClass.PERSONAL
    val ext = extensionOf(path)
    return when {
        ext == "md" -> PathClass.NOTE
        ext in TEXT_EXTENSIONS -> PathClass.TEXT
        else -> PathClass.BINARY
    }
}

/** @description Whether a path of this class goes to the server at all (paths' `syncs`). */
fun syncs(cls: PathClass): Boolean = cls != PathClass.SKIPPED && cls != PathClass.DEVICE_LOCAL && cls != PathClass.DEVICE

/**
 * @description The files that stay on this device: the built-in plugin files, then the person's own lines, trimmed
 * of spaces and of slashes at either end, blank ones dropped (paths' `deviceFilesOf`).
 */
fun deviceFilesOf(configDir: String, own: List<String> = emptyList()): List<String> =
    DEVICE_PLUGIN_FILES.map { "$configDir/$it" } + own.map { jsTrim(it).trim('/') }.filter { it.isNotEmpty() }

/** @description A settings text's lines, trimmed, blank ones dropped (device-store.ts `engineOptions`'s `lines`). */
fun settingLines(text: String): List<String> = text.split('\n').map(::jsTrim).filter { it.isNotEmpty() }

/** Characters Android's storage provider won't keep in a name (FileUtils `isValidFatFilenameChar`). */
private fun unsafeChar(c: Char): Boolean = c.code < 0x20 || c.code == 0x7f || c in "\"*/:<>?\\|"

/**
 * @description Whether every component of a vault path is a name Android's shared storage holds as it is: not
 * empty, `.` or `..`, none of FAT's unsafe characters, at most 255 UTF-8 bytes with `.oxidian-part` added; and not
 * itself a part file.
 */
fun androidSafe(path: String): Boolean =
    path.isNotEmpty() && !path.endsWith(PART) && path.split('/').all { part ->
        part.isNotEmpty() && part != "." && part != ".." && part.none(::unsafeChar) && part.toByteArray(Charsets.UTF_8).size + PART.length <= 255
    }

/**
 * @description Whether a path's first folder is `.oxidian` or the config folder in another letter case: the same
 * folder on this storage, another to the plugin's rules.
 */
fun lookalike(path: String, configDir: String = CONFIG_DIR): Boolean {
    val first = path.substringBefore('/')
    return (first.equals(".oxidian", ignoreCase = true) || first.equals(configDir, ignoreCase = true)) && first != configDir
}

/** @description Whether a path is one of Oxidian's code files, in any letter case (this storage ignores case). */
fun isOwnCode(path: String): Boolean {
    val lower = path.lowercase()
    return lower.startsWith("$OWN_PLUGIN/") && lower.removePrefix("$OWN_PLUGIN/") in PLUGIN_CODE
}

/** Names already taken, in any letter case: files and the folders above them. The first wins. */
class TakenNames {
    private val files = HashSet<String>()

    /** Lower-cased folder → its spelling as first seen. */
    private val folders = HashMap<String, String>()

    /** @description Takes `path` if neither it nor a folder above it clashes, in letter case, with one taken. */
    fun admit(path: String): Boolean {
        val lower = path.lowercase()
        if (lower in files || lower in folders) return false
        val prefixes = path.indices.filter { path[it] == '/' }.map { path.substring(0, it) }
        for (prefix in prefixes) {
            val key = prefix.lowercase()
            if (key in files || folders[key]?.let { it != prefix } == true) return false
        }
        prefixes.forEach { folders.putIfAbsent(it.lowercase(), it) }
        files += lower
        return true
    }
}

/** What to download, and what is left to the plugin and why. */
data class InstallPlan(
    /** Notes to fetch as text, in snapshot order. */
    val notes: List<FileMeta> = emptyList(),
    /** Blobs to fetch, smallest first. */
    val blobs: List<FileMeta> = emptyList(),
    /** Oxidian's own code files: checked against the ready vault's copy, fetched only when absent. */
    val ownCode: List<FileMeta> = emptyList(),
    /** Files the phone keeps whose names its storage can't hold. */
    val invalidNames: Int = 0,
    /** Files whose name differs only in letter case from one planned before, or whose first folder is a lookalike. */
    val caseClashes: Int = 0,
) {
    /** @description Every file in the plan. */
    val files: Int get() = notes.size + blobs.size + ownCode.size

    /** @description The blobs' bytes (notes count 0, as the plugin's progress does). */
    val blobBytes: Long get() = (blobs + ownCode).sumOf { it.size }
}

/**
 * @description Decides what comes down: per file in snapshot order, skipped when deleted or of an unknown kind, when
 * it doesn't sync, when the storage can't hold its name, or when it clashes in letter case with an earlier one.
 */
fun planInstall(files: List<FileMeta>, ctx: PathContext): InstallPlan {
    val names = TakenNames()
    val notes = mutableListOf<FileMeta>()
    val blobs = mutableListOf<FileMeta>()
    val own = mutableListOf<FileMeta>()
    var invalid = 0
    var clashes = 0
    for (file in files) {
        if (file.deleted || file.kind == FileKind.OTHER || !syncs(classifyPath(file.path, ctx))) continue
        if (!androidSafe(file.path)) {
            invalid++
            continue
        }
        if (lookalike(file.path, ctx.configDir) || !names.admit(file.path)) {
            clashes++
            continue
        }
        when {
            isOwnCode(file.path) -> own += file
            file.kind == FileKind.NOTE -> notes += file
            else -> blobs += file
        }
    }
    return InstallPlan(notes, blobs.sortedBy { it.size }, own, invalid, clashes)
}
