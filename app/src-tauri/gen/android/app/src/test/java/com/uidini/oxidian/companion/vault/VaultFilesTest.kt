package com.uidini.oxidian.companion.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

/** Which zip entries may be written, the vault folder's free name, and where a picked folder really is. */
class VaultFilesTest {
    /** The entries the server's `readyVault` writes (server/src/http/join.ts). */
    private val served = listOf(
        "Family Home/.obsidian/plugins/project-oxidian/main.js",
        "Family Home/.obsidian/plugins/project-oxidian/manifest.json",
        "Family Home/.obsidian/plugins/project-oxidian/styles.css",
        "Family Home/.obsidian/community-plugins.json",
        "Family Home/.oxidian/join.json",
    ).map { it to false }

    @Test
    fun theServersReadyVaultIsOneFolderOfFiles() {
        val plan = readyVaultPlan(served)
        assertEquals("Family Home", plan.folder)
        assertEquals(
            listOf(".obsidian/plugins/project-oxidian/main.js", ".obsidian/plugins/project-oxidian/manifest.json", ".obsidian/plugins/project-oxidian/styles.css", ".obsidian/community-plugins.json", ".oxidian/join.json"),
            plan.files.map { it.first.joinToString("/") },
        )
        assertEquals("Family Home/.oxidian/join.json", plan.files.last().second)
        // Folder entries (other zip tools write them) are allowed and add nothing.
        assertEquals(plan, readyVaultPlan(listOf("Family Home/" to true, "Family Home/.obsidian/" to true) + served))
    }

    @Test
    fun anEntryOutsideTheVaultFolderRefusesTheWholeZip() {
        for (bad in listOf(
            "../evil.js",
            "Family/../../evil.js",
            "Family/./x",
            "/etc/passwd",
            "Family//x",
            "C:/Windows/x",
            "Family\\..\\x",
            "Family/x\u0000.js",
            "",
        )) {
            assertNull(bad, zipEntrySegments(bad))
            assertThrows(bad, VaultZipException::class.java) { readyVaultPlan(served + (bad to false)) }
        }
    }

    @Test
    fun aZipThatIsntOneVaultFolderIsRefused() {
        // Two top folders.
        assertThrows(VaultZipException::class.java) { readyVaultPlan(served + ("Other/x.md" to false)) }
        // A file beside the folder.
        assertThrows(VaultZipException::class.java) { readyVaultPlan(listOf("readme.txt" to false)) }
        // Nothing to write.
        assertThrows(VaultZipException::class.java) { readyVaultPlan(emptyList()) }
        assertThrows(VaultZipException::class.java) { readyVaultPlan(listOf("Family/" to true)) }
        // The same file twice, by a name Android's storage reads as the same.
        assertThrows(VaultZipException::class.java) { readyVaultPlan(served + ("Family Home/.OXIDIAN/Join.json" to false)) }
        // More files than a vault download has.
        assertThrows(VaultZipException::class.java) { readyVaultPlan((0..MAX_VAULT_FILES).map { "Family/n$it.md" to false }) }
    }

    @Test
    fun theVaultFolderTakesTheFirstFreeName() {
        assertEquals("Family", freeFolderName("Family", { false }))
        val taken = setOf("family", "family 2")
        assertEquals("Family 3", freeFolderName("Family", { it.lowercase() in taken }))
        // Still within 80 characters, without a trailing space or dot before the number.
        val long = "x".repeat(78) + ". "
        assertEquals("x".repeat(78) + " 2", freeFolderName(long.trimEnd('.', ' '), { it == "x".repeat(78) }))
        assertEquals(80, freeFolderName("y".repeat(80), { it == "y".repeat(80) })!!.length)
        // An emoji at the cut is kept or dropped whole, never halved.
        val emoji = "y".repeat(77) + "😀😀"
        assertEquals("y".repeat(77) + "😀 2", freeFolderName(emoji, { it == emoji }))
        // Everything taken.
        assertNull(freeFolderName("Family", { true }, tries = 3))
    }

    @Test
    fun aFolderOnThePhonesOwnStorageHasAPathObsidianCanOpen() {
        assertEquals("/storage/emulated/0/Documents", primaryStoragePath(EXTERNAL_STORAGE_AUTHORITY, "primary:Documents"))
        assertEquals("/storage/emulated/0/Documents/Vaults", primaryStoragePath(EXTERNAL_STORAGE_AUTHORITY, "primary:Documents/Vaults/"))
        assertEquals("/storage/emulated/0", primaryStoragePath(EXTERNAL_STORAGE_AUTHORITY, "primary:"))
        assertEquals("/storage/emulated/0/Documents/Notes", primaryStoragePath(EXTERNAL_STORAGE_AUTHORITY, "home:Notes"))
        // An SD card, a cloud drive, the Downloads provider, or a path that climbs out: no path.
        assertNull(primaryStoragePath(EXTERNAL_STORAGE_AUTHORITY, "1A2B-3C4D:Vaults"))
        assertNull(primaryStoragePath("com.google.android.apps.docs.storage", "primary:Documents"))
        assertNull(primaryStoragePath("com.android.providers.downloads.documents", "raw:/storage/emulated/0/Download"))
        assertNull(primaryStoragePath(EXTERNAL_STORAGE_AUTHORITY, "primary:Documents/../../data"))
        assertNull(primaryStoragePath(EXTERNAL_STORAGE_AUTHORITY, "nocolon"))
    }

    @Test
    fun theVaultsPlaceIsSaidInWords() {
        assertEquals("Documents/Family", vaultLocation(EXTERNAL_STORAGE_AUTHORITY, "primary:Documents", "Family"))
        assertEquals("Family", vaultLocation(EXTERNAL_STORAGE_AUTHORITY, "primary:", "Family"))
        assertEquals("Documents/Notes/Family", vaultLocation(EXTERNAL_STORAGE_AUTHORITY, "home:Notes", "Family"))
        assertEquals("Family", vaultLocation("com.google.android.apps.docs.storage", "x", "Family"))
    }
}
