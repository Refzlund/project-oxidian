package com.uidini.oxidian.companion.vault.install

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The seed the phone writes (version 2), byte for byte, and what a resumed install keeps of an earlier run's. */
class SetupSeedTest {
    /** The installer's golden seed, which the plugin's own parser reads in join.test.ts (one source for both). */
    private val golden = File("../../../../../installer/tests/fixtures/setup-seed.jsonl").readText().replace("\r\n", "\n").split('\n')

    private val blob = SeedLine("f1", "Pics/Łódź café.png", SeedKind.BLOB, 3, contentHash(emptyList()), 0, 1_700_000_000_123)
    private val note = SeedLine("f2", "Notes/\"quoted\".md", SeedKind.NOTE, 9, sha256Hex("\uFEFFa\r\n".toByteArray(Charsets.UTF_8)), 6, 1_700_000_000_124)

    @Test
    fun fileLinesAreTheInstallersGoldenByteForByte() {
        assertEquals(golden[1], blob.json())
        assertEquals(golden[2], note.json())
        assertEquals(blob, SeedLine.parse(golden[1]))
        assertEquals(note, SeedLine.parse(golden[2]))
    }

    @Test
    fun theHeaderIsVersionTwoAndNamesTheCodeByItsHash() {
        val code = sha256Hex("AbCd1234efgh".toByteArray())
        val header = SeedHeader("https://sync.example.com", "family", code, 1_765_584_000_000)
        assertEquals("""{"v":2,"server":"https://sync.example.com","vault":"family","code":"$code","made":1765584000000}""", header.json())
        assertEquals(header, SeedHeader.parse(header.json()))
        assertNull("a version-1 seed is the installer's", SeedHeader.parse(golden[0]))
        assertNull("the code itself, not its hash, is refused", SeedHeader.parse("""{"v":2,"server":"s","vault":"v","code":"AbCd1234efgh","made":1}"""))
        assertTrue("the code itself never appears", !header.json().contains("AbCd1234efgh"))
    }

    /** packages/protocol join.test.ts `SEED_CODE_HASH_GOLDEN`: the plugin keeps this hash when it joins with the code. */
    @Test
    fun theCodesHashIsTheProtocolsGolden() {
        val hash = "76a0646fe066eae43ff982230d79b9b6ea6348069ce639572de98a9ca6b553f5"
        assertEquals(hash, sha256Hex("AbCd1234-_efGH".toByteArray(Charsets.UTF_8)))
        assertTrue("no trimming", sha256Hex(" AbCd1234-_efGH".toByteArray(Charsets.UTF_8)) != hash)
        assertTrue("letter case kept", sha256Hex("abcd1234-_efgh".toByteArray(Charsets.UTF_8)) != hash)
    }

    /** packages/protocol join.test.ts `SETUP_SEED_V2_GOLDEN`, byte for byte: the header and a line as the phone writes them. */
    @Test
    fun aVersionTwoSeedIsTheProtocolsGolden() {
        val golden =
            "{\"v\":2,\"server\":\"https://sync.example.com\",\"vault\":\"family\",\"code\":\"76a0646fe066eae43ff982230d79b9b6ea6348069ce639572de98a9ca6b553f5\",\"made\":1765584000123}\n" +
                "{\"fileId\":\"f_note-1\",\"path\":\"Notes/Ł ü 😀.md\",\"kind\":\"note\",\"version\":3,\"hash\":\"${"a".repeat(64)}\",\"size\":12,\"mtime\":1765584000000}\n"
        val header = SeedHeader("https://sync.example.com", "family", sha256Hex("AbCd1234-_efGH".toByteArray(Charsets.UTF_8)), 1_765_584_000_123)
        val line = SeedLine("f_note-1", "Notes/Ł ü 😀.md", SeedKind.NOTE, 3, "a".repeat(64), 12, 1_765_584_000_000)
        assertEquals(golden, SeedBook(header, listOf(line)).text())
        assertEquals(ReadSeed(header, listOf(line)), parseSeed(golden))
    }

    @Test
    fun jsonTextEscapesAsJavaScriptDoes() {
        assertEquals("\"a/b\"", jsonText("a/b"))
        assertEquals("\"\\\"\\\\\\n\\r\\t\\b\\f\\u0001\"", jsonText("\"\\\n\r\t\b\u000C\u0001"))
        assertEquals("\"é😀\"", jsonText("é😀"))
        assertEquals("a lone surrogate as its escape", "\"\\ud83d\"", jsonText("\uD83D"))
    }

    @Test
    fun unreadableLinesAreSkippedAsThePluginSkipsThem() {
        val code = "a".repeat(64)
        val text = SeedHeader("s", "v", code, 1).json() + "\n" + blob.json() + "\n{\"fileId\":\"x\"\n" + note.json().replace("\"version\":9", "\"version\":0") + "\r\n\n"
        val read = parseSeed(text)
        assertEquals(code, read.header?.code)
        assertEquals("a torn line and version 0 are skipped", listOf(blob), read.lines)
        assertNull(parseSeed("not json\n" + blob.json()).header)
        assertNull("a path with a backslash", SeedLine.parse(blob.json().replace("Pics/", "Pics\\\\")))
    }

    @Test
    fun theBookHoldsOneLinePerFileAndPathInAnyCase() {
        val book = SeedBook(SeedHeader("s", "v", "a".repeat(64), 1), listOf(blob, blob.copy(path = "other.png"), note))
        assertEquals("a second line for f1 is dropped", listOf(blob, note), book.lines)
        assertEquals("nothing named: appended", emptyList<SeedLine>(), book.put(SeedLine("f3", "c.md", SeedKind.NOTE, 1, "b".repeat(64), 1, 1)))
        val newer = blob.copy(fileId = "f9", path = "PICS/łódź café.png")
        val replaced = book.put(newer)
        assertEquals("the same path in another case replaces", listOf(blob), replaced)
        assertEquals(listOf("f2", "f3", "f9"), book.lines.map { it.fileId })
        book.takeBack(newer, replaced)
        assertEquals(listOf("f2", "f3", "f1"), book.lines.map { it.fileId })
        book.rename("c".repeat(64))
        val text = book.text()
        assertTrue(text.startsWith("""{"v":2,"server":"s","vault":"v","code":"${"c".repeat(64)}","made":1}""" + "\n"))
        assertTrue(text.endsWith(blob.json() + "\n"))
        assertEquals(4, text.count { it == '\n' })
    }

    /** @description A snapshot file for the resume tests. */
    private fun meta(id: String, path: String, kind: FileKind, hash: String = "") = FileMeta(id, path, kind, 1, hash)

    @Test
    fun aResumeKeepsWhatTheStorageStillProvesAndRemovesWhatTheServerMoved() {
        val h = "d".repeat(64)
        val lines = listOf(
            SeedLine("same", "a.md", SeedKind.NOTE, 1, h, 1, 1),
            SeedLine("older", "b.png", SeedKind.BLOB, 1, h, 1, 1),
            SeedLine("recased", "C.png", SeedKind.BLOB, 1, h, 1, 1),
            SeedLine("moved", "old/d.md", SeedKind.NOTE, 1, h, 1, 1),
            SeedLine("gone", "e.md", SeedKind.NOTE, 1, h, 1, 1),
            SeedLine("edited", "f.md", SeedKind.NOTE, 1, h, 1, 1),
            SeedLine("unsafe", "a:b.md", SeedKind.NOTE, 1, h, 1, 1),
        )
        val byId = listOf(
            meta("same", "a.md", FileKind.NOTE),
            meta("older", "b.png", FileKind.BLOB, "e".repeat(64)),
            meta("recased", "c.png", FileKind.BLOB, h),
            meta("moved", "new/d.md", FileKind.NOTE),
            meta("edited", "f.md", FileKind.NOTE),
            meta("unsafe", "a:b.md", FileKind.NOTE),
        ).associateBy { it.fileId }
        val resume = resumeFrom(lines, byId) { it.fileId != "edited" }
        assertEquals("only the same file, at the same path, with the same hash for a blob", setOf("same"), resume.already)
        assertEquals("an older copy may be replaced; one in another case is matched without case", listOf("same", "older", "recased"), resume.kept.map { it.fileId })
        assertEquals(setOf("a.md", "b.png", "c.png"), resume.earlier.keys)
        assertEquals("moved or gone on the server: removed, never uploaded again as new", listOf("moved", "gone"), resume.remove.map { it.fileId })
    }

    @Test
    fun theJoinFileIsTheServersReadyVaultsShape() {
        val text = joinFileBytes("https://s.example", "family", "AbCd1234", "Family \"Home\"").toString(Charsets.UTF_8)
        assertEquals("{\n\t\"server\": \"https://s.example\",\n\t\"vault\": \"family\",\n\t\"code\": \"AbCd1234\",\n\t\"vaultName\": \"Family \\\"Home\\\"\"\n}", text)
        assertEquals("AbCd1234", org.json.JSONObject(text).getString("code"))
    }
}
