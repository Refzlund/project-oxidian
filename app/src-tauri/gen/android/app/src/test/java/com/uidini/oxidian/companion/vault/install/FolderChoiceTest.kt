package com.uidini.oxidian.companion.vault.install

import com.uidini.oxidian.companion.vault.DocumentTree
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which folder is the vault, and the name the person types for it (FolderChoice.kt). */
class FolderChoiceTest {
    @Test
    fun anEmptyFolderIsTheVaultAndOneWithAnythingInItGetsAFolderInside() {
        // The owner made "Vault", went in, and tapped "Use this folder": not Vault/Vault.
        assertEquals(Placement.IN_PLACE, placement("primary:Documents/Vault", entries = 0, earlierFolderId = null, volumeRoot = false))
        assertEquals(Placement.SUBFOLDER, placement("primary:Documents", entries = 3, earlierFolderId = null, volumeRoot = false))
        assertEquals("one file is enough", Placement.SUBFOLDER, placement("primary:Documents/Vault", entries = 1, earlierFolderId = null, volumeRoot = false))
        // A whole storage is never the vault, even empty (a new SD card).
        assertEquals(Placement.SUBFOLDER, placement("1234-ABCD:", entries = 0, earlierFolderId = null, volumeRoot = true))
    }

    @Test
    fun whatAnEarlierRunOfThisInstallWroteDoesNotMakeItsFolderTaken() {
        // In place, partly written: picked again (Change, or after a failure), it is still the vault.
        assertEquals(Placement.IN_PLACE, placement("primary:Documents/Vault", entries = 12, earlierFolderId = "primary:Documents/Vault", volumeRoot = false))
        // Its folder inside the picked one is "ours", not taken by something else.
        val ours = DocumentTree.Child("primary:Documents/Family", "Family", isFolder = true)
        assertEquals(NameSlot.OURS, nameSlot(ours, empty = false, ownFolderId = "primary:Documents/Family"))
        assertEquals(NameSlot.TAKEN, nameSlot(ours, empty = false, ownFolderId = null))
        assertEquals(NameSlot.EMPTY_FOLDER, nameSlot(ours, empty = true, ownFolderId = null))
        assertEquals(NameSlot.TAKEN, nameSlot(DocumentTree.Child("primary:Documents/Family", "Family", isFolder = false), empty = true, ownFolderId = null))
        assertEquals(NameSlot.FREE, nameSlot(null, empty = false, ownFolderId = null))
    }

    @Test
    fun aVolumeRootIsAWholeStorageNotAFolderOnIt() {
        assertTrue(isVolumeRoot("primary:"))
        assertTrue(isVolumeRoot("1234-ABCD:/"))
        assertFalse(isVolumeRoot("primary:Documents"))
        assertFalse(isVolumeRoot("home:Vault"))
        assertFalse("not Android's own storage", isVolumeRoot("msf:42"))
    }

    @Test
    fun aTypedNameMustAlreadyBeAVaultFolderNameNeverSilentlyChanged() {
        assertEquals("Family Home", folderNameCheck("  Family Home ").name)
        assertEquals("Ærø Øst", folderNameCheck("Ærø Øst").name)
        for (bad in listOf("", "   ", "Family/Home", "Back\\slash", "a:b", ".hidden", "Trailing.", "CON", "x".repeat(81), "Pipe|", "Star*")) {
            val check = folderNameCheck(bad)
            assertNull(bad, check.name)
            assertNotNull(bad, check.problem)
        }
        assertEquals("x".repeat(80), folderNameCheck("x".repeat(80)).name)
    }

    @Test
    fun theTypedPathIsTheParentAndTheNameAndOlderStatesAreNotInPlace() {
        assertEquals("Documents", parentWords("Documents/Family", "Family", inPlace = false))
        assertNull("in place the name isn't typed", parentWords("Documents/Vault", "Vault", inPlace = true))
        assertNull("not on the phone's own storage: the name alone", parentWords("Family", "Family", inPlace = false))
        // A state stored before in-place installs existed reads as a folder inside the picked one.
        assertFalse(InstallState.fromStored(JSONObject().put("phase", "confirm").put("folder", "Family")).inPlace)
        val inPlace = InstallState(phase = InstallPhase.CONFIRM, folder = "Vault", folderId = "primary:Documents/Vault", inPlace = true)
        assertTrue(InstallState.fromStored(inPlace.toStored()).inPlace)
        val json = inPlace.copy(location = "Documents/Vault").toJson(obsidian = false, metered = false, vaultName = "Family")
        assertEquals("Vault", json.getString("vaultName"))
        assertTrue(json.getBoolean("inPlace"))
        assertTrue(json.isNull("parent"))
    }

    @Test
    fun theFolderStepUsesThePickedFolderInPlaceAndMakesNothing() {
        assertEquals(FolderStep.IN_PLACE, folderStep(knownExists = false, inPlace = true, emptyAtName = false))
        assertEquals("an empty folder of the vault's name inside it is not used in place", FolderStep.IN_PLACE, folderStep(knownExists = false, inPlace = true, emptyAtName = true))
        assertEquals(FolderStep.MAKE, folderStep(knownExists = false, inPlace = false, emptyAtName = false))
        assertEquals(FolderStep.USE_EMPTY, folderStep(knownExists = false, inPlace = false, emptyAtName = true))
        // Resuming: the folder an earlier run made or used, in place or not.
        assertEquals(FolderStep.REUSE, folderStep(knownExists = true, inPlace = true, emptyAtName = false))
        assertEquals(FolderStep.REUSE, folderStep(knownExists = true, inPlace = false, emptyAtName = true))
    }

    @Test
    fun aRenameOntoAnotherFolderStartsTheVaultFolderAfresh() {
        val progress = FilesProgress(10, 20, 1_000, 2_000)
        val earlier = InstallState(
            phase = InstallPhase.FAILED, folder = "Family", folderId = "primary:Documents/Family",
            folderDone = true, filesDone = true, seedMade = 5L, progress = progress, leftToPlugin = 3, notesOnly = true,
        )
        // An empty folder at the new name is used: nothing of the earlier run is in it.
        val fresh = renamedState(earlier, "Home", null, "Documents/Home", "/storage/emulated/0/Documents/Home")
        assertEquals("Home", fresh.folder)
        assertNull(fresh.folderId)
        assertFalse(fresh.folderDone)
        assertFalse(fresh.filesDone)
        assertNull(fresh.seedMade)
        assertNull(fresh.progress)
        assertEquals(0, fresh.leftToPlugin)
        assertFalse(fresh.notesOnly)
        assertEquals("Documents/Home", fresh.location)
        // The earlier run's own folder renamed: everything it did stays.
        val kept = renamedState(earlier, "Home", "primary:Documents/Home", "Documents/Home", null)
        assertEquals("primary:Documents/Home", kept.folderId)
        assertTrue(kept.folderDone && kept.filesDone && kept.notesOnly)
        assertEquals(5L, kept.seedMade)
        assertEquals(progress, kept.progress)
        assertEquals(3, kept.leftToPlugin)
    }

    @Test
    fun anInPlaceNameThatBreaksTheRulesIsWarnedAboutNotRefused() {
        assertNotNull(inPlaceNameWarning("Notes: 2024", inPlace = true))
        assertNull(inPlaceNameWarning("Vault", inPlace = true))
        assertNull("a folder inside is checked when named instead", inPlaceNameWarning("Notes: 2024", inPlace = false))
    }
}
