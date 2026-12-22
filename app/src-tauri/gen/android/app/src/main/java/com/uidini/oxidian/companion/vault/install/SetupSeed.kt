package com.uidini.oxidian.companion.vault.install

import com.uidini.oxidian.companion.core.long
import com.uidini.oxidian.companion.core.str
import org.json.JSONException
import org.json.JSONObject

/*
	──────────────────────────────
	   The setup seed (version 2)
	──────────────────────────────
	`.oxidian/setup-seed.jsonl` tells the plugin which files the app wrote, so its first pass records them instead of
	copying, duplicating or resurrecting them (packages/protocol/src/join.ts `SETUP_SEED_FILE`). The phone writes a
	VERSION 2 header, which names the join code by its SHA-256 instead of a device id: the phone installs before the
	vault's Oxidian has claimed the code, so no device exists yet. The plugin keeps sha256(code) when it joins
	(`JOINED_CODE_HASH`) and imports the seed only when they match.

	  {"v":2,"server":"https://sync.example.com","vault":"family","code":"<sha256 hex of the code>","made":1765584000123}
	  {"fileId":"…","path":"Notes/a.md","kind":"note","version":3,"hash":"<64 hex>","size":12,"mtime":1765584000000}

	Pure (no Android): `SetupSeedTest` checks the lines byte for byte and the resume decisions.

	→ KEY: at most one line per file id and per path in any letter case (`SeedBook.put` replaces, never doubles): the
	  plugin ignores every line of an id or path named twice.
	→ KEY: lines are written as JavaScript's `JSON.stringify` writes them (field order, escapes), by hand: org.json on
	  the JVM orders fields by hash and escapes `/`, so it can't be compared with the installer's golden file.
*/

/** Where the seed goes, relative to the vault (device-local: `.oxidian/` never syncs). */
const val SEED_FILE = ".oxidian/setup-seed.jsonl"

/** A file id as the server makes them (protocol `schemas.ts`'s `id`). */
private val FILE_ID = Regex("^[A-Za-z0-9_-]{1,64}$")

/** A SHA-256 in lower-case hex. */
private val HEX64 = Regex("^[0-9a-f]{64}$")

/** @description A string as JavaScript's `JSON.stringify` writes it: quotes, `\` and control characters escaped, lone surrogates as `\uXXXX`. */
fun jsonText(text: String): String = buildString(text.length + 2) {
    append('"')
    var i = 0
    while (i < text.length) {
        val c = text[i]
        when {
            c == '"' -> append("\\\"")
            c == '\\' -> append("\\\\")
            c == '\b' -> append("\\b")
            c == '\u000C' -> append("\\f")
            c == '\n' -> append("\\n")
            c == '\r' -> append("\\r")
            c == '\t' -> append("\\t")
            c.code < 0x20 -> append("\\u%04x".format(c.code))
            c.isHighSurrogate() && i + 1 < text.length && text[i + 1].isLowSurrogate() -> {
                append(c).append(text[i + 1])
                i++
            }
            c.isSurrogate() -> append("\\u%04x".format(c.code))
            else -> append(c)
        }
        i++
    }
    append('"')
}

/** The seed's first line: whose files these are. */
data class SeedHeader(
    /** The server's origin, as the pairing holds it. */
    val server: String,
    /** The vault's id on that server. */
    val vault: String,
    /** SHA-256 (lower-case hex) of the join code in the vault's join file. */
    val code: String,
    /** When the seed was started, ms since 1970. */
    val made: Long,
) {
    /** @description The header line, without its `\n`. */
    fun json(): String = """{"v":2,"server":${jsonText(server)},"vault":${jsonText(vault)},"code":${jsonText(code)},"made":$made}"""

    companion object {
        /** @description Reads a version-2 header line; null for anything else (a version-1 seed is the installer's, never the phone's). */
        fun parse(line: String): SeedHeader? {
            val json = jsonObject(line) ?: return null
            if (json.long("v") != 2L) return null
            val code = json.str("code")?.takeIf(HEX64::matches) ?: return null
            return SeedHeader(json.str("server") ?: return null, json.str("vault") ?: return null, code, json.long("made")?.takeIf { it >= 0 } ?: return null)
        }
    }
}

/** What kind of file a seed line is for: the words the plugin's importer reads. */
enum class SeedKind(val word: String) { BLOB("blob"), NOTE("note") }

/** One file the app wrote. */
data class SeedLine(
    val fileId: String,
    val path: String,
    val kind: SeedKind,
    /** The snapshot's version (a blob), or the notes answer's (a note). */
    val version: Long,
    /** A blob: its `contentHash`. A note: SHA-256 hex of the bytes written. */
    val hash: String,
    /** The bytes written, read back from the storage. */
    val size: Long,
    /** The file's modified time read back from the storage, ms since 1970. */
    val mtime: Long,
) {
    /** @description The line, without its `\n`. */
    fun json(): String =
        """{"fileId":${jsonText(fileId)},"path":${jsonText(path)},"kind":"${kind.word}","version":$version,"hash":${jsonText(hash)},"size":$size,"mtime":$mtime}"""

    companion object {
        /** @description Reads one file line, checked field by field as the plugin checks it (join.ts `seedLine`); null when any field can't be used. */
        fun parse(line: String): SeedLine? {
            val json = jsonObject(line) ?: return null
            val fileId = json.str("fileId")?.takeIf(FILE_ID::matches) ?: return null
            val path = json.str("path")?.takeIf { it.isNotEmpty() && '\\' !in it } ?: return null
            val kind = SeedKind.entries.firstOrNull { it.word == json.str("kind") } ?: return null
            val version = json.long("version")?.takeIf { it >= 1 } ?: return null
            val hash = json.str("hash")?.takeIf(HEX64::matches) ?: return null
            val size = json.long("size")?.takeIf { it >= 0 } ?: return null
            val mtime = json.long("mtime")?.takeIf { it >= 0 } ?: return null
            return SeedLine(fileId, path, kind, version, hash, size, mtime)
        }
    }
}

/** @description One JSON line as an object, or null when it isn't one (a line torn by a crash mid-write). */
private fun jsonObject(line: String): JSONObject? = try {
    JSONObject(line)
} catch (e: JSONException) {
    // RECOVER: the caller skips a line it can't read, as the plugin does.
    null
}

/** A seed file read back: its header (null when it isn't the phone's version 2) and every line that could be read. */
data class ReadSeed(
    val header: SeedHeader?,
    val lines: List<SeedLine>,
    /** The files intent lines say were begun at their final names (Batches.kt), to vouch for or delete. */
    val intents: List<Begun> = emptyList(),
)

/**
 * @description The files an intent line names (Batches.kt `intentJson`), or null for any other line. Sizes, hashes
 * and the time are kept only when the line carries them whole (an older line's files are never deleted).
 */
fun begunOf(line: String): List<Begun>? {
    val json = jsonObject(line) ?: return null
    val paths = json.optJSONArray("intent") ?: return null
    val sizes = json.optJSONArray("size")?.takeIf { it.length() == paths.length() }
    val hashes = json.optJSONArray("sha256")?.takeIf { it.length() == paths.length() }
    val at = json.long("at")
    return List(paths.length()) { i ->
        val path = paths.opt(i) as? String ?: return null
        val size = sizes?.opt(i)?.let { (it as? Number)?.toLong() }?.takeIf { it >= 0 }
        val hash = (hashes?.opt(i) as? String)?.takeIf(HEX64::matches)
        Begun(path, size?.takeIf { hash != null }, hash?.takeIf { size != null }, at)
    }.filter { it.path.isNotEmpty() }
}

/** @description Reads a seed file's text (`\n` or `\r\n` lines). */
fun parseSeed(text: String): ReadSeed {
    val rows = text.split('\n').map { it.removeSuffix("\r") }
    val header = SeedHeader.parse(rows.firstOrNull().orEmpty()) ?: return ReadSeed(null, emptyList())
    val body = rows.drop(1).filter { it.isNotBlank() }
    return ReadSeed(header, body.mapNotNull(SeedLine::parse), body.flatMap { begunOf(it).orEmpty() })
}

/**
 * The seed's lines in memory: at most one per file id and per path in any letter case. The file on the storage
 * follows it (`Presync`): appended for a new line, rewritten whole when a line replaces another.
 */
class SeedBook(header: SeedHeader, lines: List<SeedLine> = emptyList()) {
    /** The header the file starts with. */
    var header: SeedHeader = header
        private set

    private val kept = mutableListOf<SeedLine>()

    init {
        lines.forEach { if (!clashesWithAny(it)) kept += it }
    }

    /** @description Every line, in order. */
    val lines: List<SeedLine> get() = kept.toList()

    /** @description Whether a line names a file id or path (any case) that a kept line names. */
    private fun clashesWithAny(line: SeedLine): Boolean = kept.any { clash(it, line) }

    /** @description Whether two lines name the same file id or the same path in any letter case. */
    private fun clash(a: SeedLine, b: SeedLine): Boolean = a.fileId == b.fileId || a.path.lowercase() == b.path.lowercase()

    /**
     * @description Puts a line in: appended when nothing names its file id or path, else in place of the line(s) that do.
     * @returns the lines it replaced (empty: the file can simply be appended to; else it must be rewritten)
     */
    fun put(line: SeedLine): List<SeedLine> {
        val replaced = kept.filter { clash(it, line) }
        kept.removeAll(replaced)
        kept += line
        return replaced
    }

    /** @description Undoes `put`: removes `line` and puts back what it replaced. */
    fun takeBack(line: SeedLine, replaced: List<SeedLine>) {
        kept.removeAll { it.fileId == line.fileId }
        kept += replaced
    }

    /** @description Another code went into the join file (the first one ran out): the header names it from now on. */
    fun rename(code: String) {
        header = header.copy(code = code)
    }

    /** The intent lines (Batches.kt), one batch each, kept through a rewrite until `clearIntents` after the clean-up. */
    private val intents = mutableListOf<List<Begun>>()

    /** @description Records an intent line (written by the caller as it is appended). */
    fun intend(begun: List<Begun>) {
        intents += begun
    }

    /** Every file the intent lines say was begun. */
    val begun: List<Begun> get() = intents.flatten()

    /** @description Forgets the intent lines: their files were vouched for or deleted. */
    fun clearIntents() {
        intents.clear()
    }

    /** @description The whole file. */
    fun text(): String = buildString {
        append(header.json()).append('\n')
        intents.forEach { append(intentJson(it)).append('\n') }
        kept.forEach { append(it.json()).append('\n') }
    }
}

/** What an earlier run's seed leaves for this one (`resumeFrom`). */
data class Resume(
    /** Files already here as the app wrote them, for the snapshot's same file at the same path: not fetched again. */
    val already: Set<String>,
    /** The app's own earlier lines whose file is still as it wrote it, by lower-cased path: those may be replaced. */
    val earlier: Map<String, SeedLine>,
    /** The lines the new seed starts with. */
    val kept: List<SeedLine>,
    /** Copies the app wrote at a path the snapshot no longer lists for their file (moved or gone on the server): to remove. */
    val remove: List<SeedLine>,
)

/**
 * @description Decides what an earlier run's lines mean for this run (presync.rs `start_seed`):
 *   - a line whose file is still as the app wrote it (`proves`), for the snapshot's same file at the same path, is
 *     kept and that file isn't fetched again (a blob also needs the snapshot's same hash; a newer note version is the
 *     plugin's to bring, as with the installer);
 *   - a file still as the app wrote it whose file moved or went on the server is removed, so the plugin never uploads
 *     it again as a new file;
 *   - a line whose file the person changed (or that is gone) is dropped, and that file is never replaced.
 * @param lines - the earlier seed's lines
 * @param byId - the snapshot's files that aren't deleted, by id
 * @param proves - whether the storage still holds a line's file exactly as it was written
 */
fun resumeFrom(lines: List<SeedLine>, byId: Map<String, FileMeta>, proves: (SeedLine) -> Boolean): Resume {
    val already = HashSet<String>()
    val earlier = HashMap<String, SeedLine>()
    val kept = mutableListOf<SeedLine>()
    val remove = mutableListOf<SeedLine>()
    for (line in lines) {
        if (!androidSafe(line.path) || lookalike(line.path) || !proves(line)) continue
        val meta = byId[line.fileId]
        if (meta != null && meta.path.lowercase() == line.path.lowercase()) {
            if (meta.path == line.path && (line.kind == SeedKind.NOTE || line.hash == meta.hash)) already += line.fileId
            kept += line
            earlier[line.path.lowercase()] = line
        } else {
            remove += line
        }
    }
    return Resume(already, earlier, kept, remove)
}
