package com.uidini.oxidian.companion.vault

import com.uidini.oxidian.companion.core.InstalledVault
import com.uidini.oxidian.companion.core.LinkedVault
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Test

/** Whether the vault is still in the folder the app knows (`presenceOf`, `holdsMark`, `VaultGone`). */
class VaultPresenceTest {
    /** Obsidian opens an empty vault where one was deleted, and half a one while it is being installed: neither is opened. */
    @Test
    fun theVaultIsOpenedOnlyWhereItReallyIs() {
        val gone = "Documents/Family"
        fun code(known: Boolean, goneFrom: String? = null, half: Boolean = false, forgottenGone: String? = null, guide: Boolean = false) =
            openRefusal(known, { goneFrom }, half, { forgottenGone }, { guide })?.code
        assertNull(code(known = true, forgottenGone = gone))
        assertNull(code(known = false, goneFrom = gone, guide = true))
        assertEquals("vault-gone", code(known = true, goneFrom = gone, guide = true))
        assertEquals("vault-gone", code(known = false, forgottenGone = gone))
        assertEquals("installing", code(known = false, half = true))
        // Another vault picked meanwhile doesn't close the one that is there.
        assertNull(code(known = true, half = true))
        // There, but Obsidian wasn't shown it yet: it would open another vault.
        assertEquals("guide-due", code(known = true, guide = true))
    }

    @Test
    fun aFolderIsLookedAtInEveryFolderAroundIt() {
        assertEquals(listOf("/s/0/Documents/Him", "/s/0/Documents"), foldersAround("/s/0/Documents/Him/New", "/s/0"))
        assertEquals(emptyList<String>(), foldersAround("/s/0/Documents", "/s/0"))
        assertEquals(emptyList<String>(), foldersAround("/elsewhere/A/B", "/s/0"))
    }

    /** The plugin reads a folder's id by this rule (sync-client `FOLDER_ID`); one it can't read would be no id at all. */
    @Test
    fun anInstalledFolderGetsAnIdOfItsOwnThatThePluginReads() {
        val ids = List(50) { String(newFolderId(), Charsets.UTF_8) }
        assertEquals(50, ids.toSet().size)
        assertTrue(ids.all { Regex("[A-Za-z0-9_-]{8,64}").matches(it) })
    }

    @Test
    fun aDeletedFolderAndOneObsidianMadeAnewHoldNoVault() {
        assertEquals(Presence.GONE, presenceOf(storage = true, folder = false) { fail("a folder that is gone isn't looked into"); null })
        assertEquals(Presence.GONE, presenceOf(true, true) { false })
        assertEquals(Presence.HERE, presenceOf(true, true) { true })
    }

    @Test
    fun whatCannotBeSeenIsNotTakenForGone() {
        // The storage isn't mounted yet, or the card is out: a folder not found there says nothing.
        assertEquals(Presence.UNKNOWN, presenceOf(storage = false, folder = false) { false })
        assertEquals(Presence.UNKNOWN, presenceOf(true, null) { false })
        assertEquals(Presence.UNKNOWN, presenceOf(true, true) { null })
    }

    /** A folder tree by path (`.obsidian/app.json`), listed by document id; `refused` folders give no listing. */
    private fun mark(vararg paths: String, refused: Set<String> = emptySet()): Boolean? = holdsMark("") { id ->
        if (id in refused) return@holdsMark null
        val under = if (id.isEmpty()) "" else "$id/"
        paths.filter { it.startsWith(under) }.map { it.removePrefix(under).substringBefore('/') }.distinct().map { name ->
            VaultEntry("$under$name", name, paths.any { it.startsWith("$under$name/") }, 0, 0)
        }
    }

    @Test
    fun oneThingOfOxidiansIsEnough() {
        assertEquals(true, mark("Note.md", ".oxidian/paired.json"))
        assertEquals(true, mark(".oxidian/folder-id"))
        // Installed, and not opened in Obsidian yet.
        assertEquals(true, mark(".oxidian/join.json"))
        // Its files went missing: Oxidian is to be put back there, so the vault isn't gone (vault/guard/).
        assertEquals(true, mark(".obsidian/plugins/project-oxidian/data.json"))
        // Uninstalled in Obsidian: still the person's vault.
        assertEquals(true, mark("Note.md", ".obsidian/app.json", ".oxidian/folder-id"))
    }

    @Test
    fun obsidiansOwnEmptyVaultAndTheAppsOwnFilesAreNoMark() {
        assertEquals(false, mark())
        assertEquals(false, mark(".obsidian/app.json", ".obsidian/workspace.json"))
        assertEquals(false, mark(".obsidian/app.json", ".obsidian/plugins/other/main.js", ".oxidian/network.json", ".oxidian/mobile-data.json"))
    }

    @Test
    fun aFolderThatGivesNoListingLeavesItOpen() {
        assertNull(mark(refused = setOf("")))
        assertNull(mark(".oxidian/paired.json", ".obsidian/app.json", refused = setOf(".oxidian")))
        // Another mark is there all the same.
        assertEquals(true, mark(".oxidian/x", ".obsidian/plugins/project-oxidian/main.js", refused = setOf(".oxidian")))
    }

    @Test
    fun theVaultIsGoneOnlyFromEveryFolderTheAppKnows() {
        val installed = InstalledVault("Family", "Documents/Family", null, "", "", 0)
        val linked = LinkedVault("content://x", "primary:Vaults/Home", "Home", "Vaults/Home", 0)
        assertNull(VaultGone().from(null, null))
        assertNull(VaultGone().from(installed, null))
        assertEquals("Documents/Family", VaultGone(installed = true).from(installed, null))
        assertEquals("Vaults/Home", VaultGone(linked = true).from(null, linked))
        // One of the two is still there.
        assertNull(VaultGone(installed = true).from(installed, linked))
        assertNull(VaultGone(linked = true).from(installed, linked))
        assertEquals("Documents/Family", VaultGone(installed = true, linked = true).from(installed, linked))
    }
}
