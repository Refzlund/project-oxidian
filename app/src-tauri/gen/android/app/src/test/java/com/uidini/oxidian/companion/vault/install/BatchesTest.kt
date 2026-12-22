package com.uidini.oxidian.companion.vault.install

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer

/** The faster download's pure parts: bundle frames, bundle and note batches, intent lines (Batches.kt). */
class BatchesTest {
    /** @description A frame as the server writes it: hash, flag, big-endian length, bytes. */
    private fun frame(hash: String, bytes: ByteArray?): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(hash.chunked(2).map { it.toInt(16).toByte() }.toByteArray())
        out.write(if (bytes == null) 0 else 1)
        out.write(ByteBuffer.allocate(8).putLong(bytes?.size?.toLong() ?: 0L).array())
        if (bytes != null) out.write(bytes)
        return out.toByteArray()
    }

    private val a = "a".repeat(64)
    private val b = "b".repeat(64)

    @Test
    fun framesAreReadInRequestOrderAndAnAbsentOneHasNoBytes() {
        val stream = frame(a, byteArrayOf(1, 2, 3)) + frame(b, null)
        val frames = readFrames(ByteArrayInputStream(stream), listOf(a, b))
        assertEquals(listOf(a, b), frames.map { it.hash })
        assertArrayEquals(byteArrayOf(1, 2, 3), frames[0].bytes)
        assertNull("absent: asked again chunk by chunk", frames[1].bytes)
    }

    @Test
    fun aCutShortWrongOrderBadFlagOrOversizedBundleIsRefused() {
        val whole = frame(a, byteArrayOf(1, 2, 3))
        // Cut mid-bytes, mid-header, and before every hash was answered.
        assertThrows(MalformedAnswer::class.java) { readFrames(ByteArrayInputStream(whole.copyOf(whole.size - 1)), listOf(a)) }
        assertThrows(MalformedAnswer::class.java) { readFrames(ByteArrayInputStream(whole.copyOf(20)), listOf(a)) }
        assertThrows(MalformedAnswer::class.java) { readFrames(ByteArrayInputStream(whole), listOf(a, b)) }
        // Another chunk than asked, in that place.
        assertThrows(MalformedAnswer::class.java) { readFrames(ByteArrayInputStream(frame(b, byteArrayOf(1))), listOf(a)) }
        // A flag that is neither 0 nor 1; an absent frame with bytes.
        val badFlag = whole.copyOf().also { it[32] = 2 }
        assertThrows(MalformedAnswer::class.java) { readFrames(ByteArrayInputStream(badFlag), listOf(a)) }
        val absentWithBytes = frame(a, null).also { it[40] = 5 }
        assertThrows(MalformedAnswer::class.java) { readFrames(ByteArrayInputStream(absentWithBytes), listOf(a)) }
        // Past the response cap, or claiming more than any chunk is.
        assertThrows(MalformedAnswer::class.java) { readFrames(ByteArrayInputStream(frame(a, ByteArray(10)) + frame(b, ByteArray(10))), listOf(a, b), maxBytes = 15) }
        val huge = frame(a, null).also { ByteBuffer.wrap(it, 33, 8).putLong(CHUNK_MAX + 1); it[32] = 1 }
        assertThrows(MalformedAnswer::class.java) { readFrames(ByteArrayInputStream(huge), listOf(a)) }
    }

    @Test
    fun aRepeatedHashHasItsOwnFrameAndAnswersPastTheCapAreAbsentFromThereOn() {
        // The server answers a repeat with a frame of its own, in request order.
        val repeated = frame(a, byteArrayOf(1)) + frame(b, byteArrayOf(2)) + frame(a, byteArrayOf(1))
        val frames = readFrames(ByteArrayInputStream(repeated), listOf(a, b, a))
        assertEquals(listOf(a, b, a), frames.map { it.hash })
        assertArrayEquals(byteArrayOf(1), frames[2].bytes)
        // Past 16 MiB the server stops sending bytes: the chunk that didn't fit and every later one are absent.
        val capped = frame(a, ByteArray(10)) + frame(b, null) + frame(a, null)
        assertEquals(listOf(true, false, false), readFrames(ByteArrayInputStream(capped), listOf(a, b, a)).map { it.bytes != null })
    }

    @Test
    fun aStreamCutOffMidAnswerHandsOverNoFrameAtAll() {
        // Two whole frames, then the stream stops inside the third: nothing of it may be used (Presync then asks chunk
        // by chunk for the rest of the run).
        val c = "c".repeat(64)
        val stream = frame(a, byteArrayOf(1, 2)) + frame(b, byteArrayOf(3)) + frame(c, byteArrayOf(4, 5, 6)).let { it.copyOf(it.size - 2) }
        var handed: List<Frame>? = null
        assertThrows(MalformedAnswer::class.java) { handed = readFrames(ByteArrayInputStream(stream), listOf(a, b, c)) }
        assertNull(handed)
    }

    /** @description A file of `sizes` chunks, each hash named `id`-n. */
    private fun file(id: String, vararg sizes: Long) = FileMeta(
        id, "$id.png", FileKind.BLOB, 1, size = sizes.sum(),
        chunks = sizes.mapIndexed { n, s -> ChunkRef(sha256Hex("$id/$n".toByteArray()), s) },
    )

    @Test
    fun bundlesPackWholeSmallFilesWithinTheHashAndByteLimits() {
        val small = List(40) { file("f$it", 1000) }
        val plan = bundleGroups(small, maxHashes = 32, maxBytes = 1L shl 20)
        assertEquals(listOf(32, 8), plan.groups.map { it.size })
        assertTrue(plan.single.isEmpty())
        // By bytes: three 400 KB files to a 1 MB request.
        val mid = List(5) { file("m$it", 400_000) }
        assertEquals(listOf(2, 2, 1), bundleGroups(mid, maxBytes = 1_000_000).groups.map { it.size })
        // Too large (or too many chunks) for one request alone: chunk by chunk.
        val big = file("big", 2_000_000)
        val many = file("many", *LongArray(33) { 10 })
        val mixed = bundleGroups(listOf(file("s", 10), big, many), maxBytes = 1_000_000)
        assertEquals(listOf("big", "many"), mixed.single.map { it.fileId })
        assertEquals(listOf(listOf("s")), mixed.groups.map { g -> g.map { it.fileId } })
        // A chunk two files share is asked for once.
        val shared = ChunkRef("c".repeat(64), 10)
        val twins = listOf(FileMeta("x", "x.png", FileKind.BLOB, 1, size = 10, chunks = listOf(shared)), FileMeta("y", "y.png", FileKind.BLOB, 1, size = 10, chunks = listOf(shared)))
        assertEquals(listOf("c".repeat(64)), bundleHashes(twins))
    }

    @Test
    fun notesGoFiveHundredARequestAndAHundredFromAnOlderServer() {
        val ids = List(1_234) { "n$it" }
        assertEquals(listOf(500, 500, 234), noteBatches(ids, NOTE_IDS_BATCH).map { it.size })
        assertEquals(13, noteBatches(ids, NOTE_IDS_OLD).size)
        assertTrue("an older server refusing 500", tooManyNotes(400, 500))
        assertFalse("100 refused is another refusal", tooManyNotes(400, 100))
        assertFalse(tooManyNotes(409, 500))
    }

    private fun line(path: String, size: Long = 5, mtime: Long = 7) = SeedLine("file${path.length}x${path.hashCode().toUInt()}", path, SeedKind.BLOB, 1, "a".repeat(64), size, mtime)

    @Test
    fun aBegunFileIsLookedAtOnlyWhenNoSeedLineProvesIt() {
        val begun = listOf("Notes/a.md", "Notes/b.md", "img/c.png", "notes/A.md").map { Begun(it, 5, "a".repeat(64), 1_000) }
        val lines = listOf(line("Notes/a.md"), line("img/c.png", size = 6))
        // c.png's line no longer proves (another size on the storage); b.md never got a line (a crash mid-batch).
        val unproven = unprovenBegun(begun, lines) { it.size == 5L }
        assertEquals(listOf("Notes/b.md", "img/c.png"), unproven.map { it.path })
        assertTrue(unprovenBegun(emptyList(), lines) { true }.isEmpty())
    }

    @Test
    fun onlyAFileTheStorageShowsIsTheAppsOwnWriteIsEverDeleted() {
        val ours = Begun("Notes/b.md", 100, "f".repeat(64), 1_000_000)
        // Cut off mid-write, in the batch's time: the app's half file.
        assertTrue(removesBegun(ours, 40, 1_000_500) { null })
        assertTrue("an empty file just made", removesBegun(ours, 0, 1_000_000) { null })
        // Whole: only when its bytes are the app's.
        assertTrue(removesBegun(ours, 100, 1_000_500) { "f".repeat(64) })
        assertFalse("another file as large", removesBegun(ours, 100, 1_000_500) { "e".repeat(64) })
        assertFalse("unreadable", removesBegun(ours, 100, 1_000_500) { null })
        // Someone else's, written at that path later (after a restart, hours on), or larger, or from before the batch.
        assertFalse(removesBegun(ours, 40, 1_000_000 + BEGUN_WINDOW_MS + 1) { null })
        assertFalse(removesBegun(ours, 101, 1_000_500) { "f".repeat(64) })
        // FAT keeps times to 2 s, rounded down: a write just after `at` may read up to 2 s before it.
        assertTrue(removesBegun(ours, 40, 1_000_000 - STORAGE_TIME_SLACK_MS) { null })
        assertFalse(removesBegun(ours, 40, 1_000_000 - STORAGE_TIME_SLACK_MS - 1) { null })
        assertTrue("the window's last moment", removesBegun(ours, 40, 1_000_000 + BEGUN_WINDOW_MS) { null })
        // A line from before sizes and hashes were recorded: never deleted.
        assertFalse(removesBegun(Begun("Notes/b.md", null, null, null), 0, 1_000_500) { null })
        assertFalse(removesBegun(ours.copy(at = null), 40, 1_000_500) { null })
    }

    @Test
    fun anIntentLineCarriesWhatEachFileIsToBeAndIsNoSeedLineToThePlugin() {
        val header = SeedHeader("https://s.example", "family", "a".repeat(64), 1)
        val book = SeedBook(header)
        val batch = listOf(Begun("Notes/a \"quoted\".md", 7, "b".repeat(64), 42), Begun("b.md", 0, "c".repeat(64), 42))
        book.intend(batch)
        book.put(line("b.md"))
        val read = parseSeed(book.text())
        assertEquals(batch, read.intents)
        assertEquals(listOf("b.md"), read.lines.map { it.path })
        // The plugin reads seed lines with the same rules: an intent line parses as none.
        assertNull(SeedLine.parse(intentJson(batch)))
        // An older line, paths only: read, but with nothing to prove a file by.
        assertEquals(listOf(Begun("x.md", null, null, null)), begunOf("""{"intent":["x.md"]}"""))
        // Sizes and hashes that don't match the paths in number are dropped whole.
        assertEquals(listOf(Begun("x.md", null, null, 5)), begunOf("""{"intent":["x.md"],"at":5,"size":[1,2],"sha256":["dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"]}"""))
        book.clearIntents()
        assertTrue(parseSeed(book.text()).intents.isEmpty())
    }

    @Test
    fun aLargeFolderIsAskedPerFileNotListedForEveryBatch() {
        assertTrue("a small folder: one listing", listsFolder(written = 32, inFolder = 200))
        assertTrue(listsFolder(written = 32, inFolder = LIST_FOLDER_MAX))
        assertFalse("10,000 files: a query per written file", listsFolder(written = 32, inFolder = 10_000))
        assertTrue("most of the folder written in this batch", listsFolder(written = 500, inFolder = 3_000))
        assertFalse(listsFolder(written = 1, inFolder = LIST_FOLDER_MAX + 1))
    }

    @Test
    fun theCleanUpDeletesOnlyInItsOwnFolderAndNeverWhereSomeoneElsesFileWas() {
        val ours = Begun("b.md", 100, "f".repeat(64), 1_000_000)
        val half = OnDisk(40, 1_000_500, false)
        assertTrue(deletesBegun(direct = true, notOurs = false, onDisk = half, begun = ours) { null })
        assertFalse("not a folder the install made", deletesBegun(direct = false, notOurs = false, onDisk = half, begun = ours) { null })
        assertFalse("the write met someone else's file there", deletesBegun(direct = true, notOurs = true, onDisk = half, begun = ours) { null })
        assertFalse("nothing there", deletesBegun(direct = true, notOurs = false, onDisk = null, begun = ours) { null })
        assertFalse("a folder", deletesBegun(direct = true, notOurs = false, onDisk = half.copy(isFolder = true), begun = ours) { null })
        assertFalse("written hours later", deletesBegun(direct = true, notOurs = false, onDisk = half.copy(modified = 1_000_000 + BEGUN_WINDOW_MS + 1), begun = ours) { null })
    }

    @Test
    fun reIntendedFilesKeepOneLinePerBatchTime() {
        val again = listOf(Begun("a.md", 1, "a".repeat(64), 10), Begun("b.md", 1, "b".repeat(64), 20), Begun("c.md", 1, "c".repeat(64), 10))
        assertEquals(listOf(listOf("a.md", "c.md"), listOf("b.md")), intentLines(again).map { line -> line.map { it.path } })
        assertTrue(intentLines(again).all { line -> line.map { it.at }.distinct().size == 1 })
    }
}
