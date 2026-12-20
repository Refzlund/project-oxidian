package com.uidini.oxidian.companion.vault.install

import android.util.Log
import com.uidini.oxidian.companion.core.ApiError
import com.uidini.oxidian.companion.vault.DocumentTree
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.security.MessageDigest
import java.util.concurrent.ConcurrentLinkedDeque
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/*
	──────────────────────────────
	   Downloading the vault's files
	──────────────────────────────
	The install's "Syncing files" step: the files the phone keeps (PathRules.kt) come down into the vault folder
	before Obsidian first opens it, and `.oxidian/setup-seed.jsonl` tells the plugin which files the app wrote, so its
	first pass records them instead of copying, duplicating or resurrecting them. The Windows installer's working
	model, ported: installer/src/presync.rs.

	→ KEY: a file is checked as Transfers.download checks it (transfers.ts): the chunk list adds up to the file's size
	  and `contentHash`; each chunk's size and SHA-256 as it streams into `<path>.oxidian-part` (the plugin's own temp
	  suffix, which it never lists). Then the part's size and time are read back, the seed line appended, and only
	  then the part renamed into place: a line whose rename never happened just doesn't prove (the plugin checks size
	  and time, or a note's hash).
	→ KEY: anything left is the plugin's to fetch: a name the storage can't hold, a second name differing only in
	  case, a file given up after 5 tries, a note too large for one answer, attachments when the phone has no room.
	→ KEY: Oxidian's own code is never overwritten: the ready vault's copy gets a seed line when it matches the
	  snapshot's chunks, and is left alone when it doesn't. The server's plugin list replaces the ready vault's unless
	  it turns on YAOS (then the plugin decides, as when it joins by itself).
	→ KEY: resumable: a run finds the seed lines an earlier run of THIS install wrote (its `made`), keeps those the
	  storage still proves and skips their files, removes its own untouched copies at paths the server moved or
	  deleted since, and removes `*.oxidian-part` leftovers.
	→ KEY: the app puts a file only into an empty spot, over its own earlier copy that is still exactly as it wrote
	  it, or over the ready vault's plugin list as the server made it. Anything else is left as it is, with no line.
	→ GOTCHA: the storage can't set a file's modified time, so a line carries the time the storage gives the part file
	  (`COLUMN_LAST_MODIFIED`, read after writing; a rename keeps it). The plugin proves an attachment's line by size and
	  EXACT mtime (sync-client setup-seed.ts `recordIfProven`: `stat.mtime !== line.mtime` refuses it), read through
	  Obsidian's `adapter.stat`. Evidence the two agree: Android's own storage provider fills COLUMN_LAST_MODIFIED with
	  `java.io.File.lastModified()` (FileSystemProvider), and Capacitor's Filesystem `stat`, which Obsidian's Android
	  adapter is built on, answers `mtime` with the same `File.lastModified()` of the same file: whole milliseconds both.
	  → NOTE: not measured on a phone (Obsidian's adapter isn't open source). If they ever differ, only attachments are
	    hit (notes are proven by their hash), and a line that doesn't prove is skipped: the plugin then meets the file as
	    it would without the app, never wrongly trusts it.
	→ KEY: no connection for 5 tries stops the whole run (`InstallOffline`): the job waits for the network and runs
	  again, resuming. A refusal (401/403/409) stops it too and is the caller's to handle.
*/

/** The connection went for good: the job runs again when there is a network, resuming. */
class InstallOffline : Exception("the install lost its connection")

/** What the download did. */
data class PresyncReport(
    val progress: FilesProgress,
    /** Files left to the plugin: names the storage can't hold, case clashes, given up, too large. */
    val leftToPlugin: Int,
    /** The phone had no room for the attachments: notes only. */
    val notesOnly: Boolean,
)

/** One vault folder's download. */
internal class Presync(
    private val docs: DocumentTree,
    private val index: VaultIndex,
    private val api: PresyncApi,
    /** The code to download with (it can change mid-install when the first one runs out). */
    private val code: () -> String,
    /** Free bytes on the vault's storage; null when unknown (then everything is tried). */
    private val freeBytes: Long?,
    /** Whether the run is to stop (the job was stopped): checked between files and inside a chunk. */
    private val cancelled: () -> Boolean,
) {
    /** The run's seed. */
    private lateinit var seed: SeedFile

    /** The app's own earlier lines still proven, by lower-cased path (see `resumeFrom`). */
    private var earlier: Map<String, SeedLine> = emptyMap()

    /** One lock for a seed line and its file's rename, and for the seed itself. */
    private val lock = Any()

    /** Why the run stopped early (a refusal, the connection, the seed), the first one only. */
    private val stopped = AtomicReference<Exception?>(null)

    private val filesDone = AtomicInteger()
    private val bytesDone = AtomicLong()
    private val left = AtomicInteger()

    /**
     * @description Downloads what the phone keeps into the vault folder, writing the seed as it goes. Oxidian's
     * data.json first (its lines decide what syncs), then notes on one worker and attachments on three, smallest first.
     * @param files - the snapshot's files
     * @param header - the seed's header for this install
     * @param resumes - true when an earlier run of this install may have left a seed (same `made`)
     * @param progress - called about twice a second, and at the end
     * @throws InstallOffline, ApiError (a refusal: 401, 403, 409), or IOException/SecurityException (the storage)
     */
    fun run(files: List<FileMeta>, header: SeedHeader, resumes: Boolean, progress: (FilesProgress) -> Unit): PresyncReport {
        index.load()
        tidyParts()
        seed = SeedFile(docs, index, header)
        val byId = files.filter { !it.deleted }.associateBy { it.fileId }
        val resume = startSeed(byId, header, resumes)
        earlier = resume.earlier

        // data.json first: the person's own exclusions and per-device lines.
        val base = PathContext()
        val data = planInstall(files, base).blobs.firstOrNull { it.path.equals(OWN_DATA, ignoreCase = true) }
        if (data != null && data.fileId !in resume.already) {
            blob(data)
            stopped.get()?.let { throw it }
        }
        val ctx = data?.let(::contextFrom) ?: base
        val plan = planInstall(files, ctx)

        // What is still to come; notes only when the phone has no room for it with 256 MB to spare.
        val toCome = { file: FileMeta -> file.fileId !in resume.already && file.fileId != data?.fileId && !(isOwnCode(file.path) && index[file.path] != null) }
        val blobBytes = (plan.blobs + plan.ownCode).filter(toCome).sumOf { it.size }
        val notesOnly = freeBytes != null && blobBytes + SPARE_BYTES > freeBytes
        val planned = if (notesOnly) plan.copy(blobs = plan.blobs.filterNot(toCome), ownCode = plan.ownCode.filterNot(toCome)) else plan
        left.addAndGet(plan.invalidNames + plan.caseClashes + if (notesOnly) (plan.blobs + plan.ownCode).count(toCome) else 0)

        val dataPlanned = data != null && planned.blobs.any { it.fileId == data.fileId }
        val total = FilesProgress(
            filesTotal = planned.files + if (data != null && data.fileId !in resume.already && !dataPlanned) 1 else 0,
            bytesTotal = planned.blobBytes + if (data != null && data.fileId !in resume.already && !dataPlanned) data.size else 0,
        )
        val blobs = ConcurrentLinkedDeque<FileMeta>()
        for (file in planned.blobs + planned.ownCode) {
            when {
                file.fileId in resume.already -> count(file)
                file.fileId == data?.fileId -> Unit
                isOwnCode(file.path) && index[file.path] != null -> ownCodeHere(file)
                else -> blobs += file
            }
        }
        val notes = planned.notes.filter { it.fileId !in resume.already }
        filesDone.addAndGet(planned.notes.size - notes.size)

        val report = { PresyncReport(total.copy(filesDone = filesDone.get(), bytesDone = bytesDone.get()), left.get(), notesOnly) }
        drive(listOf({ notes(notes) }) + List(WORKERS) { { while (!stopping()) blob(blobs.pollFirst() ?: break) } }) { progress(report().progress) }
        stopped.get()?.let { throw it }
        if (cancelled()) throw InstallOffline()
        return report().also { progress(it.progress) }
    }

    /** @description Whether the run is stopping: a fatal stop, or the job was stopped. */
    private fun stopping(): Boolean = stopped.get() != null || cancelled()

    /** @description Stops the run for good with the first reason given. */
    private fun stop(reason: Exception) {
        stopped.compareAndSet(null, reason)
    }

    /** @description Counts a file as done (here already, or the ready vault's own). */
    private fun count(file: FileMeta) {
        filesDone.incrementAndGet()
        bytesDone.addAndGet(file.size)
    }

    /** @description Runs the jobs on threads of their own, calling `tick` about twice a second until all are done. */
    private fun drive(jobs: List<() -> Unit>, tick: () -> Unit) {
        val pool = Executors.newFixedThreadPool(jobs.size)
        try {
            val futures = jobs.map { job ->
                pool.submit {
                    try {
                        job()
                    } catch (e: Exception) {
                        // PROPAGATE: anything a job didn't handle stops the run; `run` rethrows it.
                        stop(e)
                    }
                }
            }
            for (future in futures) {
                while (!future.isDone) {
                    tick()
                    try {
                        future.get(500, TimeUnit.MILLISECONDS)
                    } catch (e: java.util.concurrent.TimeoutException) {
                        // RECOVER: not done yet; tick again.
                    }
                }
            }
        } finally {
            pool.shutdownNow()
        }
    }

    /** @description Removes `*.oxidian-part` files an earlier run left; one that can't go is never listed by the plugin. */
    private fun tidyParts() {
        for (id in index.leftoverParts) {
            try {
                docs.delete(id)
            } catch (e: Exception) {
                // RECOVER: the plugin never lists a part file, and the next run tries again.
                Log.w(TAG, "[oxidian-companion] couldn't remove a part file an earlier install left", e)
            }
        }
    }

    /**
     * @description Starts the seed from an earlier run's, for this same install (`resumeFrom`): removes the app's own
     * copies the server moved or deleted, and rewrites the seed whole.
     */
    private fun startSeed(byId: Map<String, FileMeta>, header: SeedHeader, resumes: Boolean): Resume {
        val earlierSeed = if (resumes) seed.read()?.takeIf { it.header?.made == header.made && it.header.server == header.server && it.header.vault == header.vault } else null
        val resume = resumeFrom(earlierSeed?.lines.orEmpty(), byId, ::proves)
        val kept = resume.kept.toMutableList()
        val already = resume.already.toMutableSet()
        for (line in resume.remove) {
            val entry = index[line.path] ?: continue
            try {
                docs.delete(entry.id)
                index.remove(line.path)
            } catch (e: Exception) {
                // RECOVER: it keeps its line, so the plugin's first pass moves it (a moved file, then not fetched here)
                // or removes it (a deleted one), never uploads it as new.
                Log.w(TAG, "[oxidian-companion] couldn't remove an old copy the install wrote", e)
                kept += line
                if (byId.containsKey(line.fileId)) already += line.fileId
            }
        }
        seed.start(kept)
        return resume.copy(already = already, kept = kept)
    }

    /** @description Whether the storage still holds a line's file exactly as written: size and time, and a note's bytes. */
    private fun proves(line: SeedLine): Boolean {
        val entry = index[line.path] ?: return false
        if (entry.isFolder || entry.size != line.size || entry.modified != line.mtime) return false
        return line.kind == SeedKind.BLOB || readHash(entry.id) == line.hash
    }

    /** @description SHA-256 hex of a file's bytes; null when it can't be read. */
    private fun readHash(id: String): String? = try {
        val digest = MessageDigest.getInstance("SHA-256")
        docs.read(id).use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        hex(digest.digest())
    } catch (e: IOException) {
        // RECOVER: an unreadable file proves nothing; it is treated as the person's own.
        null
    }

    /** @description The paths context with data.json's own lines, or null when it isn't here or can't be read. */
    private fun contextFrom(data: FileMeta): PathContext? {
        val entry = index[data.path] ?: return null
        val settings = try {
            JSONObject(docs.read(entry.id).use { it.readBytes() }.toString(Charsets.UTF_8))
        } catch (e: Exception) {
            // RECOVER: no lines of the person's own: every file that syncs comes down, which the plugin then sorts out.
            Log.w(TAG, "[oxidian-companion] Oxidian's settings in the vault couldn't be read; downloading without its exclusions", e)
            return null
        }
        val sync = settings.optJSONObject("sync")
        val lines = { key: String -> (sync?.opt(key) as? String)?.let(::settingLines).orEmpty() }
        return PathContext(exclusions = lines("exclusions"), deviceFiles = deviceFilesOf(CONFIG_DIR, lines("deviceFiles")))
    }

    // ── One file ──

    /** How one file went. */
    private enum class Outcome {
        /** It is here, with its seed line (or the ready vault's own plugin list stays). */
        HERE,

        /** A file found at the target stays as it was. */
        LEFT,

        /** Left to the plugin. */
        GAVE_UP,

        /** The run is stopping: nothing to count. */
        STOPPED,
    }

    /** @description Downloads one blob and counts how it went. */
    private fun blob(meta: FileMeta) {
        val outcome = try {
            tryBlob(meta)
        } catch (e: ApiError) {
            // `stream` throws only a refusal that stops the run (STOPPING_STATUSES).
            stop(e)
            Outcome.STOPPED
        }
        tally(meta, outcome)
    }

    /** @description Counts a file's outcome; a file left or given up is the plugin's. */
    private fun tally(meta: FileMeta, outcome: Outcome) {
        when (outcome) {
            Outcome.HERE -> filesDone.incrementAndGet()
            Outcome.LEFT, Outcome.GAVE_UP -> {
                filesDone.incrementAndGet()
                left.incrementAndGet()
            }
            Outcome.STOPPED -> Unit
        }
    }

    /** @description `blob`'s work: checks, streams into a part file, vetoes a YAOS plugin list, finishes. */
    private fun tryBlob(meta: FileMeta): Outcome {
        if (!chunksMatch(meta) || meta.chunks.any { !isChunkHash(it.hash) }) return giveUp(meta, "its chunk list doesn't add up to its size and hash")
        // Looked at before downloading too, so a file that stays costs no download.
        if (spot(meta.path) == null) return Outcome.LEFT
        val part = try {
            index.createPart(meta.path)
        } catch (e: IOException) {
            return giveUp(meta, e.javaClass.simpleName)
        }
        var renamed = false
        try {
            val streamed = stream(meta, part)
            if (streamed != Outcome.HERE) return streamed
            // The server's plugin list turning on YAOS is never written: the ready vault's stays, and the plugin asks.
            if (meta.path.equals(PLUGIN_LIST, ignoreCase = true) && turnsOnYaos(part)) return Outcome.HERE
            val outcome = finish(part, meta.path, SeedLine(meta.fileId, meta.path, SeedKind.BLOB, meta.version, meta.hash, 0, 0), meta.size)
            renamed = outcome == Outcome.HERE
            return outcome
        } finally {
            if (!renamed) removePart(part)
        }
    }

    /** @description Gives a file up to the plugin, saying why in the log (never its address: no code in it here). */
    private fun giveUp(meta: FileMeta, why: String): Outcome {
        // REPORT: the plugin fetches this file itself; the count reaches the done screen.
        Log.w(TAG, "[oxidian-companion] left ${meta.fileId} to Oxidian: $why")
        return Outcome.GAVE_UP
    }

    /**
     * @description Streams every chunk into the part, checking each; a failed chunk is cut off and tried again, up to
     * `TRIES` times with a growing wait. No connection all along stops the run (`InstallOffline`).
     */
    private fun stream(meta: FileMeta, part: String): Outcome {
        docs.openReadWrite(part).use { descriptor ->
            FileOutputStream(descriptor.fileDescriptor).use { out ->
                val channel = out.channel
                channel.truncate(0)
                for (chunk in meta.chunks) {
                    val start = channel.position()
                    var failures = 0
                    while (true) {
                        if (stopping()) return Outcome.STOPPED
                        val sink = HashingSink(out)
                        val error: ApiError = try {
                            api.chunk(code(), chunk.hash, chunk.size, sink)
                            if (sink.written == chunk.size && hex(sink.digest.digest()) == chunk.hash) break
                            ApiError("server-error", 200)
                        } catch (e: SinkFailed) {
                            bytesDone.addAndGet(-sink.written)
                            // The sink refuses once the run stops; only a real write failure gives the file up.
                            return if (stopping()) Outcome.STOPPED else giveUp(meta, "couldn't write it")
                        } catch (e: ApiError) {
                            e
                        }
                        bytesDone.addAndGet(-sink.written)
                        // Signed out, removed, or the code spent: the whole run stops, and the caller decides.
                        if (error.status in STOPPING_STATUSES) throw error
                        // Anything else that won't change by asking again (a chunk the server lacks): the plugin's.
                        if (!error.retryable) return giveUp(meta, "the server answered ${error.code}")
                        failures++
                        if (failures >= TRIES) {
                            if (error.code == "offline") throw InstallOffline()
                            return giveUp(meta, "the server answered ${error.code}")
                        }
                        channel.truncate(start)
                        channel.position(start)
                        pause(failures - 1)
                    }
                }
                out.fd.sync()
            }
        }
        return Outcome.HERE
    }

    /** @description Waits before try `attempt` + 1: 1 s doubling to 30 s, waking early when the run stops. */
    private fun pause(attempt: Int) {
        val until = System.currentTimeMillis() + backoffMs(attempt)
        while (System.currentTimeMillis() < until && !stopping()) Thread.sleep(50)
    }

    /** A sink that hashes and counts what it passes to the part, and refuses to go on once the run is stopping. */
    private inner class HashingSink(private val out: OutputStream) : OutputStream() {
        val digest: MessageDigest = MessageDigest.getInstance("SHA-256")
        var written = 0L

        override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)

        override fun write(b: ByteArray, off: Int, len: Int) {
            if (stopping()) throw IOException("the install is stopping")
            out.write(b, off, len)
            digest.update(b, off, len)
            written += len
            bytesDone.addAndGet(len.toLong())
        }
    }

    /** @description The notes worker: batches of up to 100 ids, one request at a time. */
    private fun notes(notes: List<FileMeta>) {
        val byId = notes.associateBy { it.fileId }
        val queue = ArrayDeque(notes.map { it.fileId })
        var failures = 0
        while (queue.isNotEmpty() && !stopping()) {
            val ids = List(minOf(NOTE_IDS_MAX, queue.size)) { queue.removeFirst() }
            val answer = try {
                api.noteTexts(code(), ids)
            } catch (e: ApiError) {
                if (e.status in STOPPING_STATUSES) {
                    stop(e)
                    return
                }
                if (!e.retryable) {
                    ids.forEach { tally(byId.getValue(it), giveUp(byId.getValue(it), "the server answered ${e.code}")) }
                    continue
                }
                failures++
                if (failures >= TRIES) {
                    if (e.code == "offline") stop(InstallOffline()) else ids.forEach { tally(byId.getValue(it), giveUp(byId.getValue(it), "the server answered ${e.code}")) }
                    if (e.code == "offline") return
                    failures = 0
                    continue
                }
                ids.asReversed().forEach(queue::addFirst)
                pause(failures - 1)
                continue
            }
            failures = 0
            answer.later.asReversed().filter(byId::containsKey).forEach(queue::addFirst)
            // Over the route's per-note cap, or gone: the plugin's.
            for (id in answer.large + answer.missing) byId[id]?.let { tally(it, Outcome.GAVE_UP) }
            for (note in answer.notes) {
                val meta = byId[note.fileId] ?: continue
                tally(meta, writeNote(meta, note))
                if (stopping()) return
            }
        }
    }

    /** @description Writes one note's bytes through a part file, with its seed line. */
    private fun writeNote(meta: FileMeta, note: NoteText): Outcome {
        val part = try {
            index.createPart(meta.path).also { id -> docs.write(id).use { it.write(note.bytes) } }
        } catch (e: IOException) {
            return giveUp(meta, e.javaClass.simpleName)
        }
        val outcome = finish(part, meta.path, SeedLine(meta.fileId, meta.path, SeedKind.NOTE, note.version, sha256Hex(note.bytes), 0, 0), note.bytes.size.toLong())
        if (outcome != Outcome.HERE) removePart(part)
        return outcome
    }

    /** @description Removes a part file that won't be renamed in. */
    private fun removePart(id: String) {
        try {
            docs.delete(id)
        } catch (e: Exception) {
            // RECOVER: the plugin never lists a part file, and the next run removes it.
            Log.w(TAG, "[oxidian-companion] couldn't remove a part file", e)
        }
    }

    /** Where a downloaded file may go. */
    private enum class Spot {
        /** Nothing is there. */
        EMPTY,

        /** The app's own copy is there (or the ready vault's plugin list), which it may replace. */
        OURS,
    }

    /**
     * @description Where the app may put a file: `EMPTY` when nothing is at `path`; `OURS` when what is there is still
     * exactly what the app wrote there in an earlier run, or the ready vault's plugin list as the server made it; null
     * for anything else, which is never replaced. Looks at the storage afresh, not the listing.
     */
    private fun spot(path: String): Spot? {
        val listed = index[path] ?: return Spot.EMPTY
        val entry = docs.stat(listed.id)?.let { VaultIndex.Entry(listed.id, it.name, it.isFolder, it.size, it.modified) }
        if (entry == null) {
            index.remove(path)
            return Spot.EMPTY
        }
        index.put(path, entry)
        if (entry.isFolder) return null
        val line = earlier[path.lowercase()]
        val ours = line != null && entry.size == line.size && entry.modified == line.mtime && (line.kind == SeedKind.BLOB || readHash(entry.id) == line.hash)
        val readyList = path.equals(PLUGIN_LIST, ignoreCase = true) && isReadyPluginList(entry.id)
        return if (ours || readyList) Spot.OURS else null
    }

    /**
     * @description Reads the part's size and time, appends the seed line, then renames the part into place, unless the
     * target became the person's own meanwhile.
     * @param line - the seed line, its `size` and `mtime` still to be read from the part
     * @param size - the size the part must have
     */
    private fun finish(part: String, path: String, line: SeedLine, size: Long): Outcome {
        val stat = docs.stat(part) ?: return Outcome.GAVE_UP
        if (stat.size != size) return Outcome.GAVE_UP
        val written = line.copy(size = stat.size, mtime = stat.modified)
        synchronized(lock) {
            val spot = spot(path) ?: return Outcome.LEFT
            val replaced = seed.put(written)
            val name = path.substringAfterLast('/')
            try {
                if (spot == Spot.OURS) index[path]?.let { docs.delete(it.id) }
                val (id, stored) = docs.rename(part, name)
                if (stored != name) {
                    // Something took the name between the look and the rename: the person's, never replaced.
                    docs.delete(id)
                    seed.takeBack(written, replaced)
                    return Outcome.LEFT
                }
                index.put(path, VaultIndex.Entry(id, stored, false, written.size, written.mtime))
                return Outcome.HERE
            } catch (e: IOException) {
                seed.takeBack(written, replaced)
                return Outcome.GAVE_UP
            } catch (e: IllegalStateException) {
                // The storage provider throws this for a rename it refuses.
                seed.takeBack(written, replaced)
                return Outcome.GAVE_UP
            }
        }
    }

    /**
     * @description Oxidian's own code, already in the vault (the ready vault's): a seed line when it is the listed file,
     * else left as it is. Either way it is done.
     */
    private fun ownCodeHere(file: FileMeta) {
        val entry = index[file.path] ?: return
        if (sameAsListed(entry.id, file) && entry.name == file.path.substringAfterLast('/')) {
            synchronized(lock) { seed.put(SeedLine(file.fileId, file.path, SeedKind.BLOB, file.version, file.hash, entry.size, entry.modified)) }
        }
        count(file)
    }

    /** @description Whether a file's bytes, cut at the listed chunk sizes, hash to the listed chunks. */
    private fun sameAsListed(id: String, meta: FileMeta): Boolean {
        if (!chunksMatch(meta)) return false
        return try {
            docs.read(id).use { input ->
                meta.chunks.all { chunk ->
                    val bytes = readUpTo(input, chunk.size.toInt())
                    bytes.size.toLong() == chunk.size && sha256Hex(bytes) == chunk.hash
                } && input.read() < 0
            }
        } catch (e: IOException) {
            // RECOVER: unreadable: left as it is, without a line.
            false
        }
    }

    /** @description Whether a plugin list (a JSON array of ids) turns on YAOS, or can't be read (then it isn't written). */
    private fun turnsOnYaos(id: String): Boolean = pluginIds(id)?.contains("yaos") ?: true

    /** @description Whether the plugin list in a file is still exactly the ready vault's: Oxidian alone. */
    private fun isReadyPluginList(id: String): Boolean = pluginIds(id) == READY_PLUGIN_LIST

    /** @description A plugin list's ids, or null when it isn't a JSON array of strings. */
    private fun pluginIds(id: String): List<String>? = try {
        val array = JSONArray(docs.read(id).use { it.readBytes() }.toString(Charsets.UTF_8))
        List(array.length()) { array.get(it) as? String ?: return null }
    } catch (e: IOException) {
        null
    } catch (e: JSONException) {
        null
    }

    companion object {
        private const val TAG = "OxidianCompanion"

        /** Tries per file (per note batch) before it is left to the plugin. */
        const val TRIES = 5

        /** Refusals that stop the whole run: signed out (401), removed or not allowed (403), the code spent (409). */
        private val STOPPING_STATUSES = setOf(401, 403, 409)

        /** Attachment workers. */
        private const val WORKERS = 3

        /** Room kept free beyond what the download needs. */
        const val SPARE_BYTES = 256L shl 20

        /** The ready vault's plugin list, as the server writes it (server/src/http/join.ts `readyVault`). */
        private val READY_PLUGIN_LIST = listOf("project-oxidian")

        /** @description How long to wait before try `attempt` + 1 (0-based): 1 s doubling to 30 s. */
        fun backoffMs(attempt: Int): Long = minOf(1000L shl minOf(attempt, 5), 30_000L)
    }
}
