package com.uidini.oxidian.companion.vault.install

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** "Choose what to keep": the tree, the search, and what join.json then carries (KeepTree.kt, ReadyVault.kt). */
class KeepTreeTest {
    private fun note(path: String, size: Long = 10) = FileMeta("id-$path", path, FileKind.NOTE, 1, "a".repeat(64), size)

    private val files = listOf(
        note("Notes/a.md"),
        note("Notes/Deep/b.md", 20),
        note("Archive/old.md", 30),
        note("readme.md"),
        note(".obsidian/app.json"),
    )

    @Test
    fun aLevelListsItsFoldersThenItsFilesWithWhatTheyHoldAndTheirInheritedMode() {
        val choosable = choosableFiles(files)
        assertFalse("the config folder is never the person's to choose", choosable.any { it.path.startsWith(".") })
        val settings = listOf(ModeSetting("Archive", DeviceMode.SKIP))
        val top = treeLevel(choosable, "", settings)
        assertEquals(listOf("Archive", "Notes", "readme.md"), top.map { it.name })
        val archive = top.first()
        assertTrue(archive.folder && archive.own)
        assertEquals(DeviceMode.SKIP, archive.mode)
        assertEquals(2, top[1].files)
        assertEquals(30L, top[1].size)
        val inside = treeLevel(choosable, "Archive", settings).single()
        assertEquals(DeviceMode.SKIP, inside.mode)
        assertFalse("inherited, shown dimmed", inside.own)
        assertEquals(listOf("Deep", "a.md"), treeLevel(choosable, "Notes", settings).map { it.name })
    }

    @Test
    fun aSearchFindsFoldersAndFilesByNameAnyLetterCase() {
        val found = treeSearch(choosableFiles(files), "DEEP", emptyList(), 10)
        assertEquals(listOf("Notes/Deep"), found.map { it.path })
        assertEquals(listOf("Notes/a.md", "readme.md"), treeSearch(choosableFiles(files), "a", emptyList(), 10).filter { !it.folder }.map { it.path }.sorted().take(2))
        assertEquals(1, treeSearch(choosableFiles(files), "md", emptyList(), 1).size)
        assertTrue(treeSearch(choosableFiles(files), "  ", emptyList(), 10).isEmpty())
    }

    @Test
    fun theJoinFileCarriesTheChoiceAndQuietDaysOnlyWhenChosen() {
        val plain = JSONObject(joinFileBytes("https://s.example", "family", "AbCd", "Family").toString(Charsets.UTF_8))
        assertFalse(plain.has("folders"))
        assertFalse(plain.has("quietDays"))
        val keep = withMode(withMode(emptyList(), "Archive", DeviceMode.SKIP), "Library/book.pdf", DeviceMode.DEMAND)
        val chosen = JSONObject(joinFileBytes("https://s.example", "family", "AbCd", "Family", keep, 14).toString(Charsets.UTF_8))
        val folders = chosen.getJSONArray("folders")
        assertEquals(2, folders.length())
        assertEquals("Library/book.pdf", folders.getJSONObject(1).getString("path"))
        assertEquals("demand", folders.getJSONObject(1).getString("mode"))
        assertEquals(14, chosen.getInt("quietDays"))
        assertEquals("AbCd", chosen.getString("code"))
    }

    @Test
    fun theChoiceIsStoredAndOlderStatesKeepEverything() {
        val keep = listOf(ModeSetting("Archive", DeviceMode.SKIP))
        val state = InstallState(phase = InstallPhase.CONFIRM, keep = keep, quietDays = 3, freshFolder = true, codeMadeAt = 5)
        val back = InstallState.fromStored(state.toStored())
        assertEquals(keep, back.keep)
        assertEquals(3, back.quietDays)
        assertTrue(back.freshFolder)
        val older = InstallState.fromStored(JSONObject().put("phase", "confirm"))
        assertTrue(older.keep.isEmpty())
        assertFalse("a folder from before keeps the part files", older.freshFolder)
        // A code made for the choice is good for Install within CODE_FRESH_MS only (and only with a code kept).
        val withCode = state.copy(sealedCode = JSONObject().put("iv", "x"), codeMadeAt = 1_000)
        assertTrue(withCode.codeReady(1_000 + CODE_FRESH_MS - 1))
        assertFalse(withCode.codeReady(1_000 + CODE_FRESH_MS))
        assertFalse(state.codeReady(6))
    }

    @Test
    fun installStartsWithoutAskingAgainOnlyWithinFiveMinutesOfACheck() {
        val checked = InstallState(checkedAt = 10_000)
        assertTrue(checked.checkFresh(10_000))
        assertTrue(checked.checkFresh(10_000 + RECHECK_MS - 1))
        assertFalse("at 5 minutes the person is asked again", checked.checkFresh(10_000 + RECHECK_MS))
        assertFalse("a clock set back", checked.checkFresh(9_999))
        assertFalse(InstallState().checkFresh(10_000))
        assertEquals(5 * 60_000L, RECHECK_MS)
        assertEquals(10_000L, InstallState.fromStored(checked.toStored()).checkedAt)
    }
}
