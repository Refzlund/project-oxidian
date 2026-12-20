package com.uidini.oxidian.companion.vault.install

import com.uidini.oxidian.companion.core.long
import com.uidini.oxidian.companion.core.str
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Base64

/*
	──────────────────────────────
	   The vault's files, as the server lists them
	──────────────────────────────
	The answers of `presync/<code>/snapshot` and `presync/<code>/notes/texts` (the same shapes as `GET snapshot` and
	`POST notes/texts`: installer/src/vault_api.rs, packages/sync-client/src/api.ts), read into plain values, and the
	checks a download makes against them (content/hash.ts). Pure, so `SnapshotTest` checks them.
*/

/** The largest chunk a server stores (`LIMITS.chunkMax`). */
const val CHUNK_MAX = 16L * 1024 * 1024

/** Most ids one `notes/texts` request may carry (`LIMITS.noteTextsBatch`). */
const val NOTE_IDS_MAX = 100

/** A file's kind on the server: a note (Yjs text), a blob (chunks), or one this app doesn't know (left to the plugin). */
enum class FileKind { NOTE, BLOB, OTHER }

/** One chunk of a blob. */
data class ChunkRef(
    /** SHA-256 of its bytes, lower-case hex. */
    val hash: String,
    /** Its length in bytes. */
    val size: Long,
)

/** A file as the snapshot lists it (fields the app doesn't read are ignored). */
data class FileMeta(
    val fileId: String,
    /** Its path in the vault, `/`-separated. */
    val path: String,
    val kind: FileKind,
    /** Its version; a seed line records it. */
    val version: Long,
    /** Blob: `contentHash` of its chunks. Note: empty. */
    val hash: String = "",
    /** Blob: its length in bytes. A note's isn't known to the server (0). */
    val size: Long = 0,
    val deleted: Boolean = false,
    /** Blob: its chunks, in order. */
    val chunks: List<ChunkRef> = emptyList(),
)

/** One note's text as `notes/texts` sends it. */
class NoteText(
    val fileId: String,
    /** The note's version when its text was read. */
    val version: Long,
    /** The text exactly as the plugin writes it to disk: UTF-8, nothing added or changed. */
    val bytes: ByteArray,
)

/** A `notes/texts` answer. */
class NoteTexts(
    val notes: List<NoteText>,
    /** Ids the server won't give as notes: gone, deleted, hidden, or not a note (the plugin's replay handles each). */
    val missing: List<String>,
    /** Ids past the answer's size budget: ask again. */
    val later: List<String>,
    /** Notes over the route's per-note cap: never sent here; the plugin syncs them. */
    val large: List<String>,
)

/** An answer that isn't one the app understands. */
class MalformedAnswer(message: String) : Exception(message)

/**
 * @description Reads a snapshot answer's files. A file missing its id, path or version is refused with the whole
 * answer: the server always sends them, so one without is not an answer to trust.
 * @throws MalformedAnswer when `files` is missing or a file can't be read
 */
fun parseSnapshot(json: JSONObject): List<FileMeta> {
    val files = json.optJSONArray("files") ?: throw MalformedAnswer("the snapshot has no file list")
    return List(files.length()) { index ->
        val file = files.optJSONObject(index) ?: throw MalformedAnswer("a snapshot entry isn't an object")
        val chunks = file.optJSONArray("chunks") ?: JSONArray()
        FileMeta(
            fileId = file.str("fileId") ?: throw MalformedAnswer("a file without an id"),
            path = file.str("path") ?: throw MalformedAnswer("a file without a path"),
            kind = when (file.str("kind")) {
                "note" -> FileKind.NOTE
                "blob" -> FileKind.BLOB
                else -> FileKind.OTHER
            },
            version = file.long("version") ?: throw MalformedAnswer("a file without a version"),
            hash = file.str("hash").orEmpty(),
            size = file.long("size") ?: 0L,
            deleted = file.optBoolean("deleted"),
            chunks = List(chunks.length()) { c ->
                val chunk = chunks.optJSONObject(c) ?: throw MalformedAnswer("a chunk entry isn't an object")
                ChunkRef(chunk.str("hash") ?: throw MalformedAnswer("a chunk without a hash"), chunk.long("size") ?: throw MalformedAnswer("a chunk without a size"))
            },
        )
    }
}

/**
 * @description Reads a `notes/texts` answer; each note's text comes as base64 of its UTF-8 bytes (`utf8`).
 * @throws MalformedAnswer when `notes` is missing, or a note's fields or base64 can't be read
 */
fun parseNoteTexts(json: JSONObject): NoteTexts {
    val notes = json.optJSONArray("notes") ?: throw MalformedAnswer("the note texts have no list")
    val decoder = Base64.getDecoder()
    val texts = List(notes.length()) { index ->
        val note = notes.optJSONObject(index) ?: throw MalformedAnswer("a note text isn't an object")
        val bytes = try {
            decoder.decode(note.str("utf8") ?: throw MalformedAnswer("a note without its text"))
        } catch (e: IllegalArgumentException) {
            throw MalformedAnswer("a note text that isn't base64")
        }
        NoteText(note.str("fileId") ?: throw MalformedAnswer("a note without an id"), note.long("version") ?: throw MalformedAnswer("a note without a version"), bytes)
    }
    val ids = { key: String -> json.optJSONArray(key)?.let { a -> List(a.length()) { a.optString(it) }.filter(String::isNotEmpty) } ?: emptyList() }
    return NoteTexts(texts, ids("missing"), ids("later"), ids("large"))
}

/** @description Bytes as lower-case hex. */
fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it.toInt() and 0xff) }

/** @description SHA-256 as lower-case hex. */
fun sha256Hex(bytes: ByteArray): String = hex(MessageDigest.getInstance("SHA-256").digest(bytes))

/** @description A file's hash from its chunk list: SHA-256 of the chunk hashes joined by `\n` (content/hash.ts). */
fun contentHash(chunks: List<ChunkRef>): String = sha256Hex(chunks.joinToString("\n") { it.hash }.toByteArray(Charsets.UTF_8))

/**
 * @description Whether a blob's chunk list is the file the snapshot says: sizes adding up to its size and
 * `contentHash` equal to its hash, and no chunk larger than a server stores or below 0. Transfers.download's first
 * check.
 * → Every chunk is at most `CHUNK_MAX` (2^24) and a list holds at most 2^31 of them, so the sum can't overflow a Long.
 */
fun chunksMatch(meta: FileMeta): Boolean {
    var total = 0L
    for (chunk in meta.chunks) {
        if (chunk.size < 0 || chunk.size > CHUNK_MAX) return false
        total += chunk.size
    }
    return total == meta.size && contentHash(meta.chunks) == meta.hash
}

/** @description Whether a text is a chunk hash: 64 lower-case hex digits (so it is safe in a route). */
fun isChunkHash(hash: String): Boolean = hash.length == 64 && hash.all { it in '0'..'9' || it in 'a'..'f' }

/**
 * @description Reads up to `max` bytes, fewer only at the stream's end.
 * → `InputStream.readNBytes` would do, but Android has it only from API 33.
 */
fun readUpTo(input: java.io.InputStream, max: Int): ByteArray {
    val out = java.io.ByteArrayOutputStream(minOf(max, 64 * 1024))
    val buffer = ByteArray(64 * 1024)
    var left = max
    while (left > 0) {
        val n = input.read(buffer, 0, minOf(buffer.size, left))
        if (n < 0) break
        out.write(buffer, 0, n)
        left -= n
    }
    return out.toByteArray()
}
