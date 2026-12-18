package com.uidini.oxidian.companion.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Finding a note in the vault folder on the phone by its path, and refusing a path that could leave it. */
class VaultPathsTest {
    /**
     * A small vault as the storage lists it: the folder `root` holds `Calendar/` (with `Ink/` and two notes),
     * `.oxidian/` (the plugin's marker and a join file) and a note at the top. Every folder listed is recorded.
     */
    private class Vault : FolderListing {
        val listed = mutableListOf<String>()
        private val tree = mapOf(
            "root" to listOf(
                VaultEntry("cal", "Calendar", true, 0, 0),
                VaultEntry("ox", ".oxidian", true, 0, 0),
                VaultEntry("top", "Groceries.md", false, 10, 5),
            ),
            "cal" to listOf(
                VaultEntry("ink", "Ink", true, 0, 0),
                VaultEntry("dentist", "2026-12-18 Dentist.md", false, 20, 7),
                VaultEntry("lunch", "lunch.md", false, 30, 9),
            ),
            "ink" to listOf(VaultEntry("day", "2026-12-18.md", false, 40, 11)),
            "ox" to listOf(VaultEntry("marker", "paired.json", false, 50, 3), VaultEntry("join", "join.json", false, 60, 3)),
        )

        override fun children(folderId: String): List<VaultEntry> {
            listed += folderId
            return tree[folderId].orEmpty()
        }
    }

    private fun find(path: String, vault: Vault = Vault()): VaultEntry? = vaultPathSegments(path)?.let { locate("root", it, vault) }

    @Test
    fun aNoteIsFoundByWalkingItsFoldersFromTheVaultFolder() {
        assertEquals("dentist", find("Calendar/2026-12-18 Dentist.md")?.id)
        assertEquals("day", find("Calendar/Ink/2026-12-18.md")?.id)
        assertEquals("top", find("Groceries.md")?.id)
        val vault = Vault()
        find("Calendar/Ink/2026-12-18.md", vault)
        assertEquals("one listing per folder on the way, from the vault folder down", listOf("root", "cal", "ink"), vault.listed)
    }

    @Test
    fun theStorageIgnoresCaseSoANameIsFoundWithoutIt() {
        assertEquals("lunch", find("calendar/Lunch.md")?.id)
        assertEquals("dentist", find("CALENDAR/2026-12-18 dentist.MD")?.id)
    }

    @Test
    fun aNoteTheVaultDoesntHaveYetIsMissingNotAnError() {
        assertNull(find("Calendar/2026-12-19 Later.md"))
        assertNull(find("Elsewhere/Note.md"))
        // A folder where a note was expected, or a note where a folder was.
        assertNull(locate("root", listOf("Calendar", "Ink"), Vault()))
        assertNull(find("Groceries.md/x.md"))
    }

    /** A path is the server's: one that could leave the vault folder, or reach its settings, is never looked up. */
    @Test
    fun aPathThatCouldLeaveTheVaultOrReachItsSettingsIsRefused() {
        for (bad in listOf(
            "../secret.md",
            "Calendar/../../secret.md",
            "Calendar/./Dentist.md",
            "/storage/emulated/0/Documents/x.md",
            "Calendar//Dentist.md",
            "C:/Users/x.md",
            "content://evil/x.md",
            "Calendar\\..\\x.md",
            "Calendar/x\u0000.md",
            ".oxidian/join.json",
            ".obsidian/plugins/project-oxidian/data.md",
            "Calendar/.hidden.md",
            "Calendar/Dentist.json",
            "Calendar/",
            "",
        )) {
            assertNull(bad, vaultPathSegments(bad))
        }
        val vault = Vault()
        assertNull(find("../Groceries.md", vault))
        assertTrue("nothing was listed for a refused path", vault.listed.isEmpty())
    }

    @Test
    fun aPlainNotePathIsItsParts() {
        assertEquals(listOf("Calendar", "Ink", "2026-12-18.md"), vaultPathSegments("Calendar/Ink/2026-12-18.md"))
        assertEquals(listOf("Ünïcode café.md"), vaultPathSegments("Ünïcode café.md"))
        assertEquals(listOf("a..b", "c.MD"), vaultPathSegments("a..b/c.MD"))
    }

    @Test
    fun theMarkerIsFoundByItsFixedPath() {
        assertEquals("marker", locate("root", listOf(".oxidian", "paired.json"), Vault())?.id)
        assertNull(locate("root", emptyList(), Vault()))
    }

    @Test
    fun aPickedFolderIsNamedWhereItIs() {
        assertEquals("Documents/Family", folderLocation(EXTERNAL_STORAGE_AUTHORITY, "primary:Documents/Family", "Family"))
        assertEquals("Family", folderLocation("com.example.cloud", "x:Family", "Family"))
        assertEquals("primary:Documents/Family", primaryDocumentId("/storage/emulated/0/Documents/Family"))
        assertNull(primaryDocumentId("/storage/ABCD-1234/Family"))
        assertNull(primaryDocumentId("/storage/emulated/0/../x"))
    }

    /** The values the server's `textHash` (server/src/core/text-hash.ts) gives for the same texts, worked out there. */
    @Test
    fun aTextsFingerprintIsTheServersSha256Hex() {
        assertEquals("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", textHash(""))
        assertEquals("5a370f2fa09cb3011c47a96d157258de55350ac57c65e9c839b029bf4532a138", textHash("- [ ] Grüße \uD83D\uDE42\n"))
        assertEquals(textHash("a"), VaultText("a", 1).hash)
    }
}
