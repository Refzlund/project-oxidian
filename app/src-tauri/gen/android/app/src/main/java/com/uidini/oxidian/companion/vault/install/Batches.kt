package com.uidini.oxidian.companion.vault.install

import java.io.DataInputStream
import java.io.EOFException
import java.io.InputStream

/*
	──────────────────────────────
	   Batches, bundles and intents
	──────────────────────────────
	The pure parts of the faster download (Presync.kt), apart from Android so `BatchesTest` checks them:
	  • Attachments come in BUNDLES: `POST presync/<code>/chunks/bundle {hashes ≤ 32}` answers frames in request order,
	    `[32 bytes hash][1 byte: 1 present, 0 absent][8 bytes big-endian length][bytes]`, at most 16 MiB of chunk bytes
	    a response (a hash beyond that is answered absent, and asked for again). `bundleGroups` packs whole small files
	    into requests; a file too large for one goes chunk by chunk (single GETs), as before.
	  • Notes come 500 ids a request (100 from a server that refuses 500).
	  • In a folder the install created, files are written at their final names with no part file. Before each batch an
	    INTENT line names the paths about to be written, with each file's size and SHA-256 and the time. A file no seed
	    line proves is deleted before join.json is written, ONLY when the storage shows it is the app's own write
	    (`removesBegun`: written in that batch's time, no larger than the app's file, and its very bytes when as large).
	    A file the app can't prove it wrote is never deleted, even when that leaves a half file of the app's beside
	    join.json (the plugin then meets it as a stranger: a conflict copy at worst).
*/

/** Hashes a bundle request may ask for (the server's limit). */
const val BUNDLE_HASHES = 32

/**
 * Chunk bytes the app asks for in one bundle: below the server's 16 MiB cap, so a request is normally answered whole,
 * and so a worker holds at most this much in memory.
 */
const val BUNDLE_BYTES = 4L shl 20

/** Note ids a `notes/texts` request asks for; a server that refuses that many is asked for `NOTE_IDS_OLD`. */
const val NOTE_IDS_BATCH = 500

/** The most note ids an older server takes (the protocol's `noteTextsBatch` before it rose). */
const val NOTE_IDS_OLD = NOTE_IDS_MAX

/** One frame of a bundle: a chunk's hash, and its bytes, or null when the server answered it absent. */
class Frame(
    val hash: String,
    val bytes: ByteArray?,
)

/**
 * @description Reads a bundle's frames, one per requested hash, in request order. The server may stop early (a
 * response cut short is an error, not fewer frames).
 * @param requested - the hashes asked for, in order (lower-case hex)
 * @param maxBytes - the most chunk bytes a response may carry (the server's cap): a frame past it is refused
 * @throws MalformedAnswer when a frame names another hash, has a bad flag, claims more than a chunk or the cap, or
 *   the stream ends mid-frame or before every hash was answered
 */
fun readFrames(input: InputStream, requested: List<String>, maxBytes: Long = 16L shl 20): List<Frame> {
    val data = DataInputStream(input)
    val frames = ArrayList<Frame>(requested.size)
    var total = 0L
    val hash = ByteArray(32)
    try {
        for (want in requested) {
            data.readFully(hash)
            val got = hex(hash)
            if (got != want) throw MalformedAnswer("a bundle frame for another chunk")
            val flag = data.readUnsignedByte()
            val length = data.readLong()
            if (flag != 0 && flag != 1) throw MalformedAnswer("a bundle frame with a bad flag")
            if (flag == 0) {
                if (length != 0L) throw MalformedAnswer("an absent bundle frame with bytes")
                frames += Frame(got, null)
                continue
            }
            if (length < 0 || length > CHUNK_MAX || total + length > maxBytes) throw MalformedAnswer("a bundle frame too large")
            total += length
            val bytes = ByteArray(length.toInt())
            data.readFully(bytes)
            frames += Frame(got, bytes)
        }
    } catch (e: EOFException) {
        throw MalformedAnswer("a bundle cut short")
    }
    return frames
}

/**
 * @description Packs files into bundle requests, in the order given: whole files only, at most `maxHashes` distinct
 * chunk hashes and `maxBytes` chunk bytes a request. A file that can't fit one request alone is left out of every
 * group (`single`), to come chunk by chunk.
 * @returns the groups, and the files left to single requests
 */
fun bundleGroups(files: List<FileMeta>, maxHashes: Int = BUNDLE_HASHES, maxBytes: Long = BUNDLE_BYTES): BundlePlan {
    val groups = mutableListOf<List<FileMeta>>()
    val single = mutableListOf<FileMeta>()
    var group = mutableListOf<FileMeta>()
    var hashes = LinkedHashSet<String>()
    var bytes = 0L
    for (file in files) {
        val own = file.chunks.distinctBy { it.hash }
        val ownBytes = own.sumOf { it.size }
        if (own.size > maxHashes || ownBytes > maxBytes) {
            single += file
            continue
        }
        val adds = own.filter { it.hash !in hashes }
        if (hashes.size + adds.size > maxHashes || bytes + adds.sumOf { it.size } > maxBytes) {
            groups += group
            group = mutableListOf()
            hashes = LinkedHashSet()
            bytes = 0
        }
        for (chunk in own) if (hashes.add(chunk.hash)) bytes += chunk.size
        group += file
    }
    if (group.isNotEmpty()) groups += group
    return BundlePlan(groups, single)
}

/** Attachments split into bundle requests and files that come chunk by chunk. */
data class BundlePlan(
    /** Each a request's files; their distinct chunk hashes are what is asked for. */
    val groups: List<List<FileMeta>>,
    /** Too large for one request: single GETs, chunk by chunk. */
    val single: List<FileMeta>,
)

/** @description The distinct chunk hashes a bundle request asks for, in the files' order. */
fun bundleHashes(files: List<FileMeta>): List<String> = files.flatMap { f -> f.chunks.map { it.hash } }.distinct()

/**
 * @description Splits ids into request batches of `size`.
 * @param size - `NOTE_IDS_BATCH`, or `NOTE_IDS_OLD` once a server refused that many
 */
fun noteBatches(ids: List<String>, size: Int): List<List<String>> = ids.chunked(size)

/**
 * @description Whether a refusal of a `notes/texts` request of `asked` ids means "too many for this server": a 400
 * to more than an older server takes. The caller then asks `NOTE_IDS_OLD` at a time from then on.
 */
fun tooManyNotes(status: Int, asked: Int): Boolean = status == 400 && asked > NOTE_IDS_OLD

/** How long after an intent line's time a file it names may have been written by that batch. */
const val BEGUN_WINDOW_MS = 10 * 60_000L

/**
 * How far BEFORE an intent line's time a file it names may still read as written: FAT storage (an SD card) keeps times
 * to 2 seconds, rounded down. Nothing else writes into a folder the install just made in the 2 s before its batch.
 */
const val STORAGE_TIME_SLACK_MS = 2_000L

/** A file an intent line says the app began to write at its final name: what it was to be, and when it began. */
data class Begun(
    val path: String,
    /** Its full size in bytes; null in a line from before sizes were recorded (then never deleted). */
    val size: Long?,
    /** SHA-256 hex of its full bytes; null as above. */
    val sha256: String?,
    /** When the batch began (ms, the phone's clock, as the storage's times); null as above. */
    val at: Long?,
)

/**
 * @description The begun files no seed line proves (case ignored, the first of each path): the ones to look at
 * before join.json is written.
 * @param proves - whether a seed line's file is on the storage exactly as written
 */
fun unprovenBegun(begun: Collection<Begun>, lines: List<SeedLine>, proves: (SeedLine) -> Boolean): List<Begun> {
    val proven = lines.filter(proves).mapTo(HashSet()) { it.path.lowercase() }
    return begun.distinctBy { it.path.lowercase() }.filter { it.path.lowercase() !in proven }
}

/**
 * @description Whether a file at a begun, unproven path is provably the app's own write, so it may be deleted:
 * written within `BEGUN_WINDOW_MS` after its batch began, no larger than the app's file, and, when exactly as large,
 * the app's very bytes. Anything else (an older line without the record, someone's file written later, another
 * file's bytes) is never deleted.
 * @param size - the file's size on the storage now
 * @param modified - its time on the storage (ms)
 * @param readSha256 - reads its bytes' SHA-256 (asked only when it is as large as the app's file); null when unreadable
 */
fun removesBegun(begun: Begun, size: Long, modified: Long, readSha256: () -> String?): Boolean {
    val full = begun.size ?: return false
    val at = begun.at ?: return false
    if (begun.sha256 == null || size > full || modified < at - STORAGE_TIME_SLACK_MS || modified > at + BEGUN_WINDOW_MS) return false
    return size < full || readSha256() == begun.sha256
}

/** A file on the storage, as a fresh look shows it. */
data class OnDisk(val size: Long, val modified: Long, val isFolder: Boolean)

/**
 * @description Whether the clean-up deletes what is at a begun path: only in the install's own folder (`direct`),
 * never at a path where the app's own write met someone else's file (`notOurs`), never a folder or something gone,
 * and only what `removesBegun` proves is the app's write.
 * @param onDisk - what is there now; null when nothing is
 */
fun deletesBegun(direct: Boolean, notOurs: Boolean, onDisk: OnDisk?, begun: Begun, readSha256: () -> String?): Boolean {
    if (!direct || notOurs || onDisk == null || onDisk.isFolder) return false
    return removesBegun(begun, onDisk.size, onDisk.modified, readSha256)
}

/** @description Begun files as intent lines: one per batch time (a line's files share their batch's `at`). */
fun intentLines(begun: List<Begun>): List<List<Begun>> = begun.groupBy { it.at }.values.toList()

/**
 * @description A seed intent line, `{"intent":[paths],"at":ms,"size":[…],"sha256":[…]}` (the plugin skips it: it
 * is no seed line). One batch's files share its `at`.
 */
fun intentJson(begun: List<Begun>): String {
    val at = begun.firstNotNullOfOrNull { it.at }
    return buildString {
        append(begun.joinToString(",", prefix = """{"intent":[""", postfix = "]") { jsonText(it.path) })
        if (at != null) append(""","at":$at""")
        if (begun.all { it.size != null && it.sha256 != null }) {
            append(begun.joinToString(",", prefix = ""","size":[""", postfix = "]") { it.size.toString() })
            append(begun.joinToString(",", prefix = ""","sha256":[""", postfix = "]") { jsonText(it.sha256!!) })
        }
        append('}')
    }
}

/** A folder up to this many entries is listed once for a batch's sizes and times; a larger one is asked per file. */
const val LIST_FOLDER_MAX = 256

/**
 * @description Whether a batch reads its files' sizes and times by listing the folder they went into (one query)
 * rather than one query per file: only while the folder is small next to what the batch wrote there, since a listing
 * costs a row for every file in the folder and a large flat folder is listed again for every batch.
 * @param written - files the batch wrote into the folder
 * @param inFolder - entries the folder holds (as the install's listing knows it)
 */
fun listsFolder(written: Int, inFolder: Int): Boolean = inFolder <= maxOf(LIST_FOLDER_MAX, written * 8)
