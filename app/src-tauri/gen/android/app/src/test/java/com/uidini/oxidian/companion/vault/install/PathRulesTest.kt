package com.uidini.oxidian.companion.vault.install

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which files the phone keeps: the TS tests' vectors (packages/paths, as installer/src/presync.rs carries them), and the storage's own name rules. */
class PathRulesTest {
    /** A context like the TS tests' (`ctx` in paths/index.test.ts). */
    private val tsCtx = PathContext(exclusions = listOf("Private stuff"), gitRepos = listOf("Code/repo"), deviceFiles = emptyList())

    @Test
    fun classifyVectorsFromTheTsTests() {
        val table = listOf(
            "Notes/Plan.md" to PathClass.NOTE,
            "Notes/data.JSON" to PathClass.TEXT,
            "Board.canvas" to PathClass.TEXT,
            "Pics/cat.png" to PathClass.BINARY,
            "Video" to PathClass.BINARY,
            ".oxidian/unsaved/x.md" to PathClass.DEVICE_LOCAL,
            "Code/repo/src/a.ts" to PathClass.SKIPPED,
            "Code/repo" to PathClass.SKIPPED,
            "Code/other/node_modules/x/index.js" to PathClass.SKIPPED,
            "a/.git/HEAD" to PathClass.SKIPPED,
            "Private stuff/a.md" to PathClass.SKIPPED,
            "Private stuffing.md" to PathClass.NOTE,
            ".obsidian/workspace.json" to PathClass.DEVICE,
            ".obsidian/community-plugins.json" to PathClass.SHARED_PLUGIN_CODE,
            ".obsidian/plugins/dataview/main.js" to PathClass.SHARED_PLUGIN_CODE,
            ".obsidian/plugins/dataview/data.json" to PathClass.PERSONAL,
            ".obsidian/plugins/dataview/cache/x.bin" to PathClass.PERSONAL,
            ".obsidian/types.json" to PathClass.SHARED_CONFIG,
            ".obsidian/themes/Minimal/theme.css" to PathClass.SHARED_CONFIG,
            ".obsidian/snippets/wide.css" to PathClass.SHARED_CONFIG,
            ".obsidian/appearance.json" to PathClass.PERSONAL,
            ".obsidian/hotkeys.json" to PathClass.PERSONAL,
            ".trash/old.md" to PathClass.PERSONAL,
            ".hidden/notes.md" to PathClass.PERSONAL,
            ".smart-connections/embeddings.json" to PathClass.PERSONAL,
            ".hidden" to PathClass.BINARY,
        )
        assertEquals("the row count in index.test.ts", 26, table.size)
        for ((path, cls) in table) assertEquals(path, cls, classifyPath(path, tsCtx))
        assertTrue(!syncs(PathClass.DEVICE_LOCAL) && !syncs(PathClass.SKIPPED) && !syncs(PathClass.DEVICE) && syncs(PathClass.NOTE) && syncs(PathClass.PERSONAL))

        // An exclusion written with a trailing slash (`within`'s other branch): what is inside it, not itself.
        val slash = PathContext(exclusions = listOf("Big/"), deviceFiles = emptyList())
        assertEquals(PathClass.SKIPPED, classifyPath("Big/a.png", slash))
        assertEquals(PathClass.BINARY, classifyPath("Big", slash))
        assertEquals(PathClass.BINARY, classifyPath("Bigger/a.png", slash))
    }

    @Test
    fun deviceFileVectorsFromTheTsTests() {
        assertEquals(
            listOf(".config/plugins/remember-cursor-position/cursor-positions.json", ".config/plugins/recent-files-obsidian/data.json", "Scratch", "x.md"),
            deviceFilesOf(".config", listOf(" Scratch/ ", "", "/x.md")),
        )
        val c = PathContext(deviceFiles = deviceFilesOf(".obsidian", listOf(".obsidian/plugins/p", "Scratch")))
        assertEquals(PathClass.DEVICE, classifyPath(".obsidian/plugins/remember-cursor-position/cursor-positions.json", c))
        assertEquals(PathClass.PERSONAL, classifyPath(".obsidian/plugins/remember-cursor-position/data.json", c))
        assertEquals(PathClass.DEVICE, classifyPath(".obsidian/plugins/p/data.json", c))
        assertEquals("plugin code is never per device", PathClass.SHARED_PLUGIN_CODE, classifyPath(".obsidian/plugins/p/main.js", c))
        assertEquals(PathClass.DEVICE, classifyPath("Scratch/a.md", c))
        assertEquals(PathClass.NOTE, classifyPath("Scratchpad.md", c))
        assertFalse(syncs(classifyPath("Scratch/a.md", c)))
        val server = PathContext(deviceFiles = emptyList())
        assertEquals(PathClass.PERSONAL, classifyPath(".obsidian/plugins/remember-cursor-position/cursor-positions.json", server))
        assertEquals("device-store.ts's `lines`", listOf("Private", "Videos/big.mp4"), settingLines(" Private \r\n\n  Videos/big.mp4\n"))
    }

    @Test
    fun namesTheStorageCantHoldAreLeftToThePlugin() {
        for (good in listOf("a.md", "a~b.md", "Notes/Plan (draft).md", "über/ß.md", "CON.md", ".obsidian/app.json", "x".repeat(242))) {
            assertTrue(good, androidSafe(good))
        }
        for (bad in listOf("", "a/", "/a", "a//b", "a/./b", "a/../b", "a:b.md", "a\\b.md", "a<b", "a>b", "a\"b", "a|b", "a?b", "a*b", "tab\there", "del\u007f", "x.oxidian-part", "x".repeat(243))) {
            assertFalse(bad, androidSafe(bad))
        }
        // 255 bytes of UTF-8 with the part suffix: a two-byte letter counts twice.
        assertTrue(androidSafe("é".repeat(121)))
        assertFalse(androidSafe("é".repeat(122)))
    }

    @Test
    fun caseClashesTheFirstWins() {
        val names = TakenNames()
        assertTrue(names.admit("Notes/a.md"))
        assertFalse("a folder spelt otherwise", names.admit("notes/b.md"))
        assertFalse("the same file in another case", names.admit("Notes/A.md"))
        assertTrue(names.admit("Notes/b.md"))
        assertFalse("a file named as a folder", names.admit("notes"))
        assertTrue(names.admit("x"))
        assertFalse("a folder named as a file", names.admit("X/y.md"))
        assertTrue(names.admit("Über/a.md"))
        assertFalse("beyond ASCII too", names.admit("über/b.md"))
    }

    /** @description A snapshot file for tests: a blob in chunks of 4 bytes, or a note. */
    private fun meta(id: String, path: String, kind: FileKind, data: ByteArray = ByteArray(0), deleted: Boolean = false): FileMeta {
        val chunks = if (kind == FileKind.BLOB) data.toList().chunked(4).map { ChunkRef(sha256Hex(it.toByteArray()), it.size.toLong()) } else emptyList()
        return FileMeta(id, path, kind, 1, if (kind == FileKind.BLOB) contentHash(chunks) else "", if (kind == FileKind.BLOB) data.size.toLong() else 0, deleted, chunks)
    }

    @Test
    fun thePlanKeepsWhatThePluginKeepsAndCountsWhatItLeaves() {
        val files = listOf(
            meta("1", "Notes/a.md", FileKind.NOTE),
            meta("2", "Pics/big.png", FileKind.BLOB, ByteArray(40) { 1 }),
            meta("3", "Pics/small.png", FileKind.BLOB, ByteArray(4) { 1 }),
            meta("6", ".obsidian/workspace.json", FileKind.BLOB, "{}".toByteArray()),
            meta("7", "a:b.md", FileKind.NOTE),
            meta("8", "notes/A.md", FileKind.NOTE),
            meta("9", "NOTES/b.md", FileKind.NOTE),
            meta("10", ".obsidian/plugins/project-oxidian/main.js", FileKind.BLOB, "code".toByteArray()),
            meta("11", "x", FileKind.OTHER),
            meta("12", "gone.md", FileKind.NOTE, deleted = true),
            meta("13", ".Oxidian/setup-seed.jsonl", FileKind.BLOB, "x".toByteArray()),
            meta("14", ".OBSIDIAN/community-plugins.json", FileKind.BLOB, "[]".toByteArray()),
        )
        val plan = planInstall(files, PathContext())
        assertEquals("a:b.md invalid, notes/ and NOTES/ clash with Notes/", listOf("1"), plan.notes.map { it.fileId })
        assertEquals("smallest first; per-device left", listOf("3", "2"), plan.blobs.map { it.fileId })
        assertEquals("Oxidian's code is never overwritten", listOf("10"), plan.ownCode.map { it.fileId })
        assertEquals(1, plan.invalidNames)
        assertEquals("two case clashes and two lookalike first folders", 4, plan.caseClashes)
        assertEquals(4, plan.files)
        assertEquals(4L + 40 + 4, plan.blobBytes)
    }

    @Test
    fun lookalikesAndOwnCode() {
        assertTrue(lookalike(".Oxidian/x"))
        assertTrue(lookalike(".OBSIDIAN/app.json"))
        assertFalse(lookalike(".obsidian/app.json"))
        assertFalse(lookalike("Notes/.Oxidian"))
        assertTrue(isOwnCode(".obsidian/plugins/project-oxidian/main.js"))
        assertTrue(isOwnCode(".obsidian/plugins/Project-Oxidian/MANIFEST.json"))
        assertFalse(isOwnCode(".obsidian/plugins/project-oxidian/data.json"))
        assertFalse(isOwnCode(".obsidian/plugins/project-oxidian-2/main.js"))
    }
}
