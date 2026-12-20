package com.uidini.oxidian.companion.vault.install

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.util.Base64

/** The server's answers read, and a download's checks against them (content/hash.ts vectors, as the installer carries them). */
class SnapshotTest {
    @Test
    fun contentHashVectorsFromTheTsCode() {
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", sha256Hex("abc".toByteArray()))
        assertEquals("the empty list", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", contentHash(emptyList()))
        val refs = listOf(
            ChunkRef("5e3235a8346e5a4585f8c58562f5052b8fe26a3bb122e1e96c76784964dfc461", 6),
            ChunkRef("486ea46224d1bb4fb680f34f7c9ad96a8f24ec88be73ea8e5a6c65260e9cb8a7", 5),
        )
        assertEquals(refs[0].hash, sha256Hex("hello ".toByteArray()))
        assertEquals("d93312160a12cb0c75316487d495710241e23bbfbff9d71037d8fb3976b75aed", contentHash(refs))
        val good = FileMeta("f", "a.bin", FileKind.BLOB, 1, contentHash(refs), 11, chunks = refs)
        assertTrue(chunksMatch(good))
        assertFalse("a total that isn't the sum", chunksMatch(good.copy(size = 12)))
        assertFalse("a hash that isn't the list's", chunksMatch(good.copy(hash = "0".repeat(64))))
        val big = listOf(ChunkRef("0".repeat(64), CHUNK_MAX + 1))
        assertFalse("a chunk larger than a server stores", chunksMatch(FileMeta("f", "a.bin", FileKind.BLOB, 1, contentHash(big), CHUNK_MAX + 1, chunks = big)))
        val negative = listOf(ChunkRef("0".repeat(64), -1), ChunkRef("0".repeat(64), 12))
        assertFalse("a negative chunk can't make the sum come right", chunksMatch(FileMeta("f", "a.bin", FileKind.BLOB, 1, contentHash(negative), 11, chunks = negative)))
    }

    @Test
    fun chunkHashesAreHexOnly() {
        assertTrue(isChunkHash("a".repeat(64)))
        assertFalse(isChunkHash("A".repeat(64)))
        assertFalse("a route-changing hash", isChunkHash("../" + "a".repeat(61)))
        assertFalse(isChunkHash("a".repeat(63)))
    }

    @Test
    fun aSnapshotIsReadAndAnUnknownKindIsKeptAsOther() {
        val json = JSONObject(
            """{"head":3,"files":[
                {"fileId":"n","path":"a.md","kind":"note","version":2,"mtime":1.5},
                {"fileId":"b","path":"p.png","kind":"blob","version":1,"hash":"h","size":4,"deleted":false,"chunks":[{"hash":"c","size":4}]},
                {"fileId":"x","path":"y","kind":"folder","version":1,"deleted":true}
            ]}""",
        )
        val files = parseSnapshot(json)
        assertEquals(listOf(FileKind.NOTE, FileKind.BLOB, FileKind.OTHER), files.map { it.kind })
        assertEquals(listOf(ChunkRef("c", 4)), files[1].chunks)
        assertTrue(files[2].deleted)
        assertThrows(MalformedAnswer::class.java) { parseSnapshot(JSONObject("""{"files":[{"path":"a.md","kind":"note","version":1}]}""")) }
        assertThrows(MalformedAnswer::class.java) { parseSnapshot(JSONObject("{}")) }
    }

    @Test
    fun noteTextsComeAsBase64BytesExactly() {
        val text = "\uFEFF---\r\nline\rlast"
        val utf8 = Base64.getEncoder().encodeToString(text.toByteArray(Charsets.UTF_8))
        val answer = parseNoteTexts(JSONObject("""{"notes":[{"fileId":"n","version":7,"utf8":"$utf8"}],"missing":["m"],"later":["l"],"large":["g"]}"""))
        assertArrayEquals(text.toByteArray(Charsets.UTF_8), answer.notes.single().bytes)
        assertEquals(7L, answer.notes.single().version)
        assertEquals(listOf("m", "l", "g"), answer.missing + answer.later + answer.large)
        assertThrows(MalformedAnswer::class.java) { parseNoteTexts(JSONObject("""{"notes":[{"fileId":"n","version":1,"utf8":"%%%"}]}""")) }
    }

    @Test
    fun readUpToStopsAtItsLimitOrTheEnd() {
        assertEquals(3, readUpTo(ByteArrayInputStream(ByteArray(10)), 3).size)
        assertEquals(10, readUpTo(ByteArrayInputStream(ByteArray(10)), 100_000).size)
        assertEquals(200_000, readUpTo(ByteArrayInputStream(ByteArray(300_000)), 200_000).size)
    }
}
