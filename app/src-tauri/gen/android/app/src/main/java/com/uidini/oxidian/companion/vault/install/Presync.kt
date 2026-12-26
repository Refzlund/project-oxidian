package com.uidini.oxidian.companion.vault.install

import android.util.Log
import com.uidini.oxidian.companion.core.CompanionException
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
	→ KEY: speed (Batches.kt): one queue of JOBS that `WORKERS` threads take in turn, so one fetches while another
	  writes: note batches of 500 ids (100 from an older server), BUNDLES of whole small attachments (one request for up
	  to 32 chunks; single GETs from a server without the route), and large files chunk by chunk. A batch is written
	  together: its files, then ONE listing of each folder it wrote into (size and time for every line), then its seed
	  lines in one append, then (part files only) the renames. The seed stays open for the run (SeedFile.kt).
	→ KEY: in a folder the install created (`direct`), a file at an empty spot is written at its FINAL name, without a
	  part file or a rename: an intent line names the batch's files first (size, SHA-256, time), and a file no seed line
	  proves is deleted before the run ends (and at the next run's start, after a crash) when the storage shows it is that
	  write (Batches.kt `removesBegun`). A file the app can't prove it wrote is never deleted, even if that leaves a file
	  without a line beside join.json. Anywhere else, and over an existing file, it goes through a part file as before.
	→ KEY: what the person chose not to keep here (DeviceModes.kt: `demand` and `skip`) never comes down; the plugin
	  applies the same choice from join.json.
	→ NOTE: timing per phase is logged (Log.i, counts and milliseconds only), to measure on a real phone.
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
    /** What the person chose to keep on this phone: only `keep` comes down (`installKeeps`). */
    private val keep: List<ModeSetting> = emptyList(),
    /** The vault folder is the install's own (made, or empty when chosen): new files go in at their final names. */
    private val direct: Boolean = false,
) {
    /** Note ids a request asks for: `NOTE_IDS_BATCH`, `NOTE_IDS_OLD` once the server refused that many. */
    private val noteSize = AtomicInteger(NOTE_IDS_BATCH)

    /** Whether the server has the bundle route (false after a 404 or 400: chunks one request each). */
    private val bundles = java.util.concurrent.atomic.AtomicBoolean(true)

    /** Paths an intent line named that turned out to hold someone else's file: never deleted by the clean-up. */
    private val notOurs: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()

    /** Milliseconds spent per kind of job, for the timing log. */
    private val spent = java.util.concurrent.ConcurrentHashMap<String, AtomicLong>()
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
     * data.json first (its lines decide what syncs), then the jobs on `WORKERS` threads: note batches, bundles of small
     * attachments (smallest first), large files.
     * @param all - the snapshot's files (only what this phone keeps comes down)
     * @param header - the seed's header for this install
     * @param resumes - true when an earlier run of this install may have left a seed (same `made`)
     * @param progress - called about twice a second, and at the end
     * @throws InstallOffline, ApiError (a refusal: 401, 403, 409), or IOException/SecurityException (the storage)
     */
    fun run(all: List<FileMeta>, header: SeedHeader, resumes: Boolean, progress: (FilesProgress) -> Unit): PresyncReport {
        val started = System.currentTimeMillis()
        // Only what this phone keeps (the person's choice); the rest is the plugin's, as join.json says.
        val files = all.filter { installKeeps(it.path, keep) }
        index.load()
        tidyParts()
        seed = SeedFile(docs, index, header)
        val byId = files.filter { !it.deleted }.associateBy { it.fileId }
        val resume = startSeed(byId, header, resumes)
        earlier = resume.earlier
        timing("listed and resumed", started, "${index.size} entries, ${resume.already.size} done before")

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
        val blobs = mutableListOf<FileMeta>()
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
        noteMeta = notes.associateBy { it.fileId }

        // The jobs: notes first (they are what Obsidian opens), then bundles smallest first, then large files.
        // The plugin list is vetted alone (a YAOS list is never written: `tryBlob`).
        val (alone, small) = blobs.partition { it.path.equals(PLUGIN_LIST, ignoreCase = true) }
        val packed = bundleGroups(small)
        jobs.clear()
        noteBatches(notes.map { it.fileId }, noteSize.get()).forEach { jobs += Job.Notes(it) }
        packed.groups.forEach { jobs += Job.Bundle(it) }
        (alone + packed.single).forEach { jobs += Job.Single(it) }

        val report = { PresyncReport(total.copy(filesDone = filesDone.get(), bytesDone = bytesDone.get()), left.get(), notesOnly) }
        val downloading = System.currentTimeMillis()
        try {
            drive(List(WORKERS) { { while (!stopping()) work(jobs.pollFirst() ?: break) } }) { progress(report().progress) }
            stopped.get()?.let { throw it }
            if (cancelled()) throw InstallOffline()
            timing("downloaded", downloading, "${notes.size} notes, ${blobs.size} attachments, ${bytesDone.get()} bytes, " + spent.entries.joinToString { "${it.key} ${it.value.get()} ms" })
            val cleaning = System.currentTimeMillis()
            cleanUpIntents()
            timing("cleaned up", cleaning, "")
        } finally {
            seed.close()
        }
        timing("presync", started, "${filesDone.get()} files")
        return report().also { progress(it.progress) }
    }

    /** @description Logs how long a phase took (counts and times only: never a path, an address or a code). */
    private fun timing(phase: String, since: Long, what: String) {
        Log.i(TAG, "[oxidian-companion] install timing: $phase in ${System.currentTimeMillis() - since} ms${if (what.isEmpty()) "" else " ($what)"}")
    }

    // ── Jobs ──

    /** One piece of work a worker takes from the queue. */
    private sealed class Job {
        /** Notes' texts, one request. */
        class Notes(val ids: List<String>) : Job()

        /** Whole small attachments, one bundle request. */
        class Bundle(val files: List<FileMeta>) : Job()

        /** One file chunk by chunk, through a part file (large, or the plugin list). */
        class Single(val file: FileMeta) : Job()
    }

    /** The jobs still to take: notes batches, bundles, single files. */
    private val jobs = ConcurrentLinkedDeque<Job>()

    /** The notes still to come, by file id. */
    private var noteMeta: Map<String, FileMeta> = emptyMap()

    /** @description Runs one job, adding its time to its kind's total. */
    private fun work(job: Job) {
        val start = System.currentTimeMillis()
        val kind = when (job) {
            is Job.Notes -> { notesJob(job.ids); "notes" }
            is Job.Bundle -> { bundleJob(job.files); "bundles" }
            is Job.Single -> { blob(job.file); "single files" }
        }
        spent.getOrPut(kind) { AtomicLong() }.addAndGet(System.currentTimeMillis() - start)
    }

    /** A fetch's end: the answer, a refusal that won't change (the files are the plugin's), or the run stopping. */
    private sealed class Fetched<out T> {
        class Got<T>(val value: T) : Fetched<T>()
        class Refused(val error: ApiError) : Fetched<Nothing>()
        object Stopped : Fetched<Nothing>()
    }

    /**
     * @description Asks the server, trying again with a growing wait up to `TRIES` times. A refusal in
     * `STOPPING_STATUSES`, or no connection all along, stops the whole run.
     */
    private fun <T> fetch(call: () -> T): Fetched<T> {
        var failures = 0
        while (true) {
            if (stopping()) return Fetched.Stopped
            val error = try {
                return Fetched.Got(call())
            } catch (e: ApiError) {
                e
            }
            if (error.status in STOPPING_STATUSES) {
                stop(error)
                return Fetched.Stopped
            }
            if (!error.retryable) return Fetched.Refused(error)
            failures++
            if (failures >= TRIES) {
                if (error.code == "offline") {
                    stop(InstallOffline())
                    return Fetched.Stopped
                }
                return Fetched.Refused(error)
            }
            pause(failures - 1)
        }
    }

    /** @description One notes request and its batch written; an older server's "too many" splits it into 100s. */
    private fun notesJob(ids: List<String>) {
        val answer = when (val got = fetch { api.noteTexts(code(), ids) }) {
            is Fetched.Got -> got.value
            Fetched.Stopped -> return
            is Fetched.Refused -> {
                if (tooManyNotes(got.error.status, ids.size)) {
                    // An older server: 100 at a time from now on.
                    noteSize.set(NOTE_IDS_OLD)
                    noteBatches(ids, NOTE_IDS_OLD).asReversed().forEach { jobs.addFirst(Job.Notes(it)) }
                    return
                }
                ids.forEach { id -> noteMeta[id]?.let { tally(it, giveUp(it, "the server answered ${got.error.code}")) } }
                return
            }
        }
        // Asked again later (the answer's size cap), and the plugin's: over the per-note cap, or gone.
        answer.later.filter(noteMeta::containsKey).takeIf { it.isNotEmpty() }?.let { jobs.addFirst(Job.Notes(it)) }
        for (id in answer.large + answer.missing) noteMeta[id]?.let { tally(it, Outcome.GAVE_UP) }
        val pending = answer.notes.mapNotNull { note ->
            val meta = noteMeta[note.fileId] ?: return@mapNotNull null
            Pending(meta, note.bytes, SeedLine(meta.fileId, meta.path, SeedKind.NOTE, note.version, sha256Hex(note.bytes), 0, 0), counts = false)
        }
        writeBatch(pending)
    }

    /**
     * @description One bundle of whole small attachments: the chunks in one request (absent ones, and all of them
     * from a server without the route, one request each), checked, then the files written as one batch.
     */
    private fun bundleJob(files: List<FileMeta>) {
        val usable = files.filter { meta ->
            val ok = chunksMatch(meta) && meta.chunks.all { isChunkHash(it.hash) }
            if (!ok) tally(meta, giveUp(meta, "its chunk list doesn't add up to its size and hash"))
            ok
        }
        if (usable.isEmpty()) return
        val sizes = usable.flatMap { it.chunks }.associate { it.hash to it.size }
        val chunks = HashMap<String, ByteArray>()
        // Bundles while they work: the absent ones (past the server's 16 MiB, which answers every hash from the first
        // that doesn't fit as absent) are asked for again until an answer brings none of them.
        var remaining = bundleHashes(usable)
        while (bundles.get() && remaining.isNotEmpty() && !stopping()) {
            val frames = try {
                api.bundle(code(), remaining)
            } catch (e: ApiError) {
                // Signed out, removed, or the code spent: single requests would be refused too; the run stops.
                if (e.status in STOPPING_STATUSES) {
                    stop(e)
                    return
                }
                // RECOVER: ANY other failure (a stream cut off mid-answer, a 5xx, the connection): none of the answer's
                // frames are used (`readFrames` throws before handing any over), and chunks come one request each
                // for the rest of the run: the server's streamed path can't be tested locally, so it is never retried.
                Log.w(TAG, "[oxidian-companion] a bundle failed (${e.code}); chunks one request each from now on")
                bundles.set(false)
                break
            } catch (e: NoBundles) {
                // RECOVER: an older server (404 or 400): every chunk one request each, from now on.
                bundles.set(false)
                break
            }
            val brought = frames.count { frame ->
                val bytes = frame.bytes ?: return@count false
                val ok = bytes.size.toLong() == sizes[frame.hash] && sha256Hex(bytes) == frame.hash
                if (ok) chunks[frame.hash] = bytes
                ok
            }
            if (brought == 0) break
            remaining = remaining.filter { it !in chunks }
        }
        // Absent from every bundle (unreadable, or a bundle that brought none), or no bundles: one request each.
        val failed = HashMap<String, String>()
        for ((hash, size) in sizes) {
            if (hash in chunks || stopping()) continue
            when (val got = fetch { java.io.ByteArrayOutputStream().also { api.chunk(code(), hash, size, it) }.toByteArray() }) {
                is Fetched.Got -> if (got.value.size.toLong() == size && sha256Hex(got.value) == hash) chunks[hash] = got.value else failed[hash] = "server-error"
                is Fetched.Refused -> failed[hash] = got.error.code
                Fetched.Stopped -> return
            }
        }
        val pending = usable.mapNotNull { meta ->
            val missing = meta.chunks.firstOrNull { it.hash !in chunks }
            if (missing != null) {
                tally(meta, giveUp(meta, "the server answered ${failed[missing.hash] ?: "nothing"}"))
                return@mapNotNull null
            }
            val bytes = java.io.ByteArrayOutputStream(meta.size.toInt()).apply { meta.chunks.forEach { write(chunks.getValue(it.hash)) } }.toByteArray()
            Pending(meta, bytes, SeedLine(meta.fileId, meta.path, SeedKind.BLOB, meta.version, meta.hash, 0, 0), counts = true)
        }
        writeBatch(pending)
    }

    /** A downloaded file to write: its bytes and its seed line (size and time still to read from the storage). */
    private class Pending(
        val meta: FileMeta,
        val bytes: ByteArray,
        val line: SeedLine,
        /** Its bytes count towards the progress (attachments; notes count as files only). */
        val counts: Boolean,
    )

    /** A file written in a batch: where, and whether at its final name (`direct`) or as a part file. */
    private class Written(val pending: Pending, val id: String, val folder: String, val name: String, val atFinal: Boolean)

    /**
     * @description Writes a batch: each file at its final name (an empty spot in the install's own folder, after an
     * intent line) or as a part file; then ONE listing of each folder written into, for every line's size and time;
     * then the seed lines in one append; then the parts' renames.
     */
    private fun writeBatch(batch: List<Pending>) {
        if (batch.isEmpty() || stopping()) return
        // Each file's SHA-256, outside the lock the writers share (only those at final names need it).
        val sums = if (direct) batch.associateWith { sha256Hex(it.bytes) } else emptyMap()
        // Where each goes: looked at under the lock, with the intent line for those at their final names.
        val plans = synchronized(lock) {
            val placed = batch.mapNotNull { p ->
                when (spot(p.meta.path)) {
                    null -> {
                        tally(p.meta, Outcome.LEFT)
                        null
                    }
                    Spot.EMPTY -> p to direct
                    Spot.OURS -> p to false
                }
            }
            // What each is to be, and when: the clean-up deletes only a file the storage shows is this write.
            val at = System.currentTimeMillis()
            seed.intend(placed.filter { it.second }.map { (p, _) -> Begun(p.meta.path, p.bytes.size.toLong(), sums[p] ?: sha256Hex(p.bytes), at) })
            placed
        }

        val written = mutableListOf<Written>()
        for ((p, atFinal) in plans) {
            if (stopping()) break
            val name = p.meta.path.substringAfterLast('/') + if (atFinal) "" else PART
            try {
                val folder = index.folderFor(p.meta.path)
                val id = android.provider.DocumentsContract.getDocumentId(docs.createFile(folder, name))
                docs.write(id).use { it.write(p.bytes) }
                written += Written(p, id, folder, name, atFinal)
            } catch (e: IOException) {
                tally(p.meta, giveUp(p.meta, e.javaClass.simpleName))
            }
        }

        // Every file's name, size and time as the storage keeps them: one listing of a folder, or a query per file in a
        // large one (listing 10,000 rows for every batch of 32 grows with the square of the folder).
        val listed = HashMap<String, DocumentTree.Child>()
        for ((folder, files) in written.groupBy { it.folder }) {
            if (listsFolder(files.size, index.filesIn(files.first().pending.meta.path.substringBeforeLast('/', "")))) {
                docs.children(folder).forEach { listed[it.id] = it }
            } else {
                for (w in files) docs.stat(w.id)?.let { listed[w.id] = it.copy(id = w.id) }
            }
        }
        val ready = mutableListOf<Pair<Written, SeedLine>>()
        for (w in written) {
            val child = listed[w.id]
            when {
                // The storage named it otherwise ("x (1)"): something took the name meanwhile, which stays.
                child == null || child.name != w.name -> {
                    removePart(w.id)
                    if (w.atFinal) notOurs += w.pending.meta.path.lowercase()
                    tally(w.pending.meta, Outcome.LEFT)
                }
                child.size != w.pending.bytes.size.toLong() -> {
                    removePart(w.id)
                    tally(w.pending.meta, giveUp(w.pending.meta, "the storage kept another size"))
                }
                else -> ready += w to w.pending.line.copy(size = child.size, mtime = child.modified)
            }
        }

        synchronized(lock) {
            // The lines in one append; then each part is renamed in (a line whose rename fails is taken back).
            val replaced = seed.putAll(ready.map { it.second })
            for ((w, line) in ready) {
                val outcome = if (w.atFinal) {
                    index.put(w.pending.meta.path, VaultIndex.Entry(w.id, w.name, false, line.size, line.mtime))
                    Outcome.HERE
                } else {
                    renameIn(w.id, w.pending.meta.path, line, replaced[line].orEmpty())
                }
                if (outcome == Outcome.HERE && w.pending.counts) bytesDone.addAndGet(line.size)
                tally(w.pending.meta, outcome)
            }
        }
    }

    /**
     * @description Renames a written part into place over an empty spot or the app's own copy, its line already in the
     * seed (taken back when the rename doesn't happen). Under `lock`.
     */
    private fun renameIn(part: String, path: String, line: SeedLine, replaced: List<SeedLine>): Outcome {
        val spot = spot(path)
        if (spot == null) {
            seed.takeBack(line, replaced)
            removePart(part)
            return Outcome.LEFT
        }
        val name = path.substringAfterLast('/')
        return try {
            if (spot == Spot.OURS) index[path]?.let { docs.delete(it.id) }
            val (id, stored) = docs.rename(part, name)
            if (stored != name) {
                docs.delete(id)
                seed.takeBack(line, replaced)
                return Outcome.LEFT
            }
            index.put(path, VaultIndex.Entry(id, stored, false, line.size, line.mtime))
            Outcome.HERE
        } catch (e: IOException) {
            seed.takeBack(line, replaced)
            removePart(part)
            Outcome.GAVE_UP
        } catch (e: IllegalStateException) {
            // The storage provider throws this for a rename it refuses.
            seed.takeBack(line, replaced)
            removePart(part)
            Outcome.GAVE_UP
        }
    }

    /**
     * @description Before the run ends (and join.json is written): a file begun at its final name that no seed line
     * proves is deleted when the storage shows it is the app's own write (`removesBegun`), then the intent lines go.
     * A file the app can't prove it wrote stays.
     */
    private fun cleanUpIntents() {
        val begun = seed.book.begun
        if (begun.isEmpty()) return
        val unproven = unprovenBegun(begun, seed.book.lines) { line ->
            index[line.path]?.let { it.size == line.size && it.modified == line.mtime } == true
        }
        var deleted = 0
        for (b in unproven) if (removeIfOurs(b)) deleted++
        seed.clearIntents()
        if (deleted > 0) Log.w(TAG, "[oxidian-companion] removed $deleted files the install began and couldn't vouch for")
    }

    /**
     * @description Deletes the file at a begun path when it is provably the app's own write (`removesBegun`), stat'd
     * afresh. Only in the install's own folder (`direct`).
     * @returns whether it was deleted
     */
    private fun removeIfOurs(begun: Begun): Boolean {
        val listed = index[begun.path] ?: return false
        val now = if (direct) docs.stat(listed.id)?.let { OnDisk(it.size, it.modified, it.isFolder) } else null
        if (!deletesBegun(direct, begun.path.lowercase() in notOurs, now, begun) { readHash(listed.id) }) return false
        docs.delete(listed.id)
        index.remove(begun.path)
        return true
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
        // An earlier run that stopped mid-batch: what it began at final names, its seed doesn't prove and the storage
        // shows is its own write goes. One that can't go now keeps its intent line, so a later run tries again.
        val again = mutableListOf<Begun>()
        if (direct && earlierSeed != null) {
            for (b in unprovenBegun(earlierSeed.intents, kept, ::proves)) {
                try {
                    removeIfOurs(b)
                } catch (e: Exception) {
                    // REPORT: it stays, without a line, until a later run removes it (the plugin meets it as a stranger meanwhile).
                    Log.e(TAG, "[oxidian-companion] couldn't remove a file an earlier install began", e)
                    again += b
                }
            }
        }
        seed.start(kept)
        // One line per batch time, as written: a line's files share its `at`.
        intentLines(again).forEach(seed::intend)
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

    /**
     * @description Gives a file up to the plugin, saying why in the log (never its address: no code in it here).
     * @throws CompanionException `vault-write` when the whole vault folder is gone: every other file would only be
     *   downloaded for nothing, on mobile data maybe
     */
    private fun giveUp(meta: FileMeta, why: String): Outcome {
        if (!index.folderThere()) throw CompanionException("vault-write", "The vault’s folder was deleted while your vault was being installed. Choose a folder and install it again.")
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

        /** Workers taking jobs (notes batches, bundles, large files): one fetches while others write. */
        private const val WORKERS = 4

        /** Room kept free beyond what the download needs. */
        const val SPARE_BYTES = 256L shl 20

        /** The ready vault's plugin list, as the server writes it (server/src/http/join.ts `readyVault`). */
        private val READY_PLUGIN_LIST = listOf("project-oxidian")

        /** @description How long to wait before try `attempt` + 1 (0-based): 1 s doubling to 30 s. */
        fun backoffMs(attempt: Int): Long = minOf(1000L shl minOf(attempt, 5), 30_000L)
    }
}
