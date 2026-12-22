package com.uidini.oxidian.companion.vault.guard

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.InputStream

/*
	──────────────────────────────
	   Is Oxidian whole in a vault?
	──────────────────────────────
	What the files in `.obsidian/plugins/project-oxidian/` say about Oxidian there, and whether the vault's list of
	switched-on plugins names it. Pure: `PluginHealthTest` checks it, PluginFolder.kt reads the files.

	→ KEY: Obsidian skips a plugin folder without a manifest it can read, without a word. Oxidian then never runs, so it
	  can't mend itself; the app is what's left (OxidianGuard.kt).
	→ KEY: calling a whole Oxidian broken is far worse than missing a cut-off one: the app would write over it. So
	  `readMain` only names what Obsidian could not run, and anything in doubt counts as whole.
*/

/** Oxidian's plugin id: its folder's name, and its entry in the vault's plugin list. */
const val OXIDIAN_ID = "project-oxidian"

const val MAIN_FILE = "main.js"
const val STYLES_FILE = "styles.css"
const val MANIFEST_FILE = "manifest.json"

/**
 * The files the app may keep and write, in the order they are written.
 * → KEY: the manifest is LAST: Obsidian doesn't see the plugin without it, so a write cut short is never loaded.
 * → KEY: nothing else in the folder is ever written: `data.json` is the person's settings, and copies a sync conflict
 *   left there are the plugin's to tidy.
 */
val CODE_FILES = listOf(MAIN_FILE, STYLES_FILE, MANIFEST_FILE)

/** What a manifest says of the build it belongs to. */
data class Manifest(
    val version: String,
    /** The sync protocol it speaks; null when the field isn't a whole number (then it can't be vouched for). */
    val protocol: Long?,
)

/**
 * @description Oxidian's manifest, or null when the text isn't one Obsidian would load as Oxidian: not a JSON object,
 * another plugin's id, or no version. A manifest without `oxidianProtocol` speaks 1, as every build before the field
 * did (protocol's `manifestProtocol`).
 */
fun parseManifest(text: String): Manifest? {
    val json = try {
        JSONObject(text)
    } catch (e: JSONException) {
        // RECOVER: a manifest that can't be read is what this look is for; the caller calls it broken.
        return null
    }
    if (json.opt("id") != OXIDIAN_ID) return null
    val version = (json.opt("version") as? String)?.takeIf { it.isNotBlank() } ?: return null
    val protocol = if (!json.has("oxidianProtocol")) 1L else (json.opt("oxidianProtocol") as? Int)?.toLong()
    return Manifest(version, protocol)
}

/**
 * Every way a build tool writes a file's exports: `module.exports = X`, `module["exports"]`, `exports.default = X`,
 * `Object.defineProperty(exports, …)`.
 */
private val SETS_EXPORTS = Regex(
    """\bmodule\s*\.\s*exports\s*=(?!=)""" +
        """|\bmodule\s*\[""" +
        """|(?<![.\w$])exports\s*(\.\s*[\w$]+|\[[^\]]{1,40}\])\s*=(?!=)""" +
        """|\(\s*(module\s*\.\s*)?exports\s*[,)]""",
)

/** What every one of them holds. */
private const val EXPORTS = "exports"

/** How many characters around that word are looked at. */
private const val AROUND = 64

/**
 * Text only a build of Oxidian with the fix `FIRST_SAFE_OXIDIAN` is about holds: the key it keeps its own updates' marks
 * under (`MARKS_ITS_UPDATES`, packages/sync-client/src/plugin-code.ts, where a comment keeps it from being renamed).
 * → WHY look for it: a manifest only says which build it came with. An update cut short, or a mobile-data limit that held
 *   main.js back, leaves an old main.js under a new manifest.
 */
private const val FIX = "own-code-written"

/** What a look into a main.js finds. */
data class MainFile(
    /** What is wrong with it, for the log; null when it can be whole. */
    val problem: String?,
    /** It has the fix (`FIX`), so it may be kept and put back. */
    val fixed: Boolean,
)

/** @description Whether a part of a main.js sets its exports; the word is found first, as a pattern over megabytes is slow. */
private fun setsExports(text: String): Boolean {
    var at = text.indexOf(EXPORTS)
    while (at >= 0) {
        val near = text.substring(maxOf(0, at - AROUND), minOf(text.length, at + EXPORTS.length + AROUND))
        if (SETS_EXPORTS.containsMatchIn(near)) return true
        at = text.indexOf(EXPORTS, at + 1)
    }
    return false
}

/** How many zero bytes at its start or end make a file zeroed: a phone that lost power while writing leaves whole blocks. */
private const val ZEROS = 16

/**
 * @description Looks into a main.js: whether it can be whole, and whether it has the fix. Obsidian runs the file and takes
 * what it put in `module.exports`, so one that never puts anything there can't be a plugin, whatever else it holds.
 *
 * → WHY this and not how the file ends: a build ends as its tool likes. A `bun run dev` build ends in an inline source map,
 *   one line of 36 MB without a `;`; judged by its end it was called broken, and would have been written over.
 * → A release sets its exports in its very last statement, so one cut off anywhere has lost them. A cut this can't see (a
 *   dev build's bundled modules set theirs earlier too) counts as whole: missed, never a good file written over.
 * → One without the fix is whole all the same: it loads, and is no reason to write over it.
 * @param input - the file, read once in parts
 * @throws java.io.IOException when it can't be read
 */
fun readMain(input: InputStream): MainFile {
    val buffer = ByteArray(256 * 1024)
    var size = 0L
    var startZeros = 0L
    var endZeros = 0L
    var exported = false
    var fixed = false
    var before = ""
    while (true) {
        val n = input.read(buffer)
        if (n < 0) break
        // Only the ends of a part can touch the ends of the file.
        val leading = leadingZeros(buffer, n)
        val trailing = trailingZeros(buffer, n)
        if (startZeros == size) startZeros += leading
        endZeros = if (trailing == n) endZeros + n else trailing.toLong()
        size += n

        if (!exported || !fixed) {
            // One byte, one character: what is looked for is plain ASCII. The part before's end is looked at again, for
            // what lies across the border.
            val part = before + String(buffer, 0, n, Charsets.ISO_8859_1)
            exported = exported || setsExports(part)
            fixed = fixed || FIX in part
            before = part.takeLast(2 * AROUND)
        }
    }
    val problem = when {
        size == 0L -> "main.js is empty"
        startZeros >= ZEROS || endZeros >= ZEROS -> "main.js has empty blocks"
        !exported -> "main.js exports nothing: it is cut off"
        else -> null
    }
    return MainFile(problem, fixed)
}

/** @description How many of the first `n` bytes are zero, from the start. */
private fun leadingZeros(bytes: ByteArray, n: Int): Int = (0 until n).firstOrNull { bytes[it] != 0.toByte() } ?: n

/** @description How many of the first `n` bytes are zero, from the end. */
private fun trailingZeros(bytes: ByteArray, n: Int): Int = n - 1 - ((n - 1 downTo 0).firstOrNull { bytes[it] != 0.toByte() } ?: -1)

/** Whether the vault's list of switched-on community plugins names Oxidian. */
enum class Listed(val word: String) {
    YES("yes"),

    /** It doesn't: the person switched Oxidian off or uninstalled it (Obsidian takes it off the list), or never had it. */
    NO("no"),

    /** The list can't be read as one: nothing is taken from it, and it is never written over. */
    UNREADABLE("unreadable");

    companion object {
        /** @description The value a stored word names; unreadable (which allows nothing) for anything else. */
        fun of(word: String?): Listed = entries.firstOrNull { it.word == word } ?: UNREADABLE
    }
}

/** @description What the plugin list (`community-plugins.json`) says of Oxidian; a missing or empty file lists nothing. */
fun listedIn(text: String?): Listed = when {
    text.isNullOrBlank() -> Listed.NO
    else -> pluginList(text)?.let { if (it.contains(OXIDIAN_ID)) Listed.YES else Listed.NO } ?: Listed.UNREADABLE
}

/** What switching Oxidian on takes in the plugin list. */
sealed interface ListEdit {
    /** It is on already. */
    data object Unchanged : ListEdit

    /** The list to write: every other entry as it was, Oxidian added at the end. */
    data class Write(val text: String) : ListEdit

    /** The file holds something that isn't a list: it stays as it is, and the person switches Oxidian on in Obsidian. */
    data object Unreadable : ListEdit
}

/** @description How the plugin list changes to switch Oxidian on, keeping every other entry and its place. */
fun switchedOn(text: String?): ListEdit {
    val list = if (text.isNullOrBlank()) JSONArray() else pluginList(text) ?: return ListEdit.Unreadable
    if (list.contains(OXIDIAN_ID)) return ListEdit.Unchanged
    // Two spaces, as Obsidian writes the file itself.
    return ListEdit.Write(list.put(OXIDIAN_ID).toString(2))
}

/** @description The plugin list as JSON, or null when the text isn't a JSON array. */
private fun pluginList(text: String): JSONArray? = try {
    JSONArray(text)
} catch (e: JSONException) {
    // RECOVER: said as "unreadable" by both callers; neither writes over it.
    null
}

/** @description Whether a JSON array holds a text. */
private fun JSONArray.contains(text: String): Boolean = (0 until length()).any { opt(it) == text }
