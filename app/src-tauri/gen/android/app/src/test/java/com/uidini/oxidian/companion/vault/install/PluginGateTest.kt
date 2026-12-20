package com.uidini.oxidian.companion.vault.install

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The files come down only for an Oxidian that reads the version-2 seed: which manifest decides, and how. */
class PluginGateTest {
    private val min = MIN_SEED_V2_PLUGIN

    @Test
    fun versionsCompareNumberByNumber() {
        assertTrue(versionAtLeast(min, min))
        assertTrue(versionAtLeast("0.6.10", "0.6.1"))
        assertTrue(versionAtLeast("1", "0.6.1"))
        assertTrue("a missing part is 0", versionAtLeast("0.7", "0.6.1"))
        assertFalse("a missing part is 0", versionAtLeast("0.6", "0.6.1"))
        assertFalse(versionAtLeast("0.6.0", "0.6.1"))
        assertFalse(versionAtLeast("0.5.99", "0.6.1"))
        assertFalse("not plain numbers: the safe side", versionAtLeast("0.7.0-dev", "0.6.1"))
        assertFalse(versionAtLeast(null, "0.6.1"))
        assertFalse(versionAtLeast("", "0.6.1"))
    }

    @Test
    fun theManifestsVersionIsRead() {
        assertEquals("0.6.3", manifestVersion("""{"id":"project-oxidian","version":"0.6.3"}""".toByteArray()))
        assertNull(manifestVersion("""{"version":7}""".toByteArray()))
        assertNull(manifestVersion("not json".toByteArray()))
        assertNull(manifestVersion(null))
    }

    /** @description A synced blob the plan would keep. */
    private fun blob(path: String): FileMeta {
        val chunks = listOf(ChunkRef(sha256Hex(path.toByteArray()), path.length.toLong()))
        return FileMeta(path, path, FileKind.BLOB, 1, contentHash(chunks), path.length.toLong(), chunks = chunks)
    }

    @Test
    fun theSyncedManifestIsOxidiansOwn() {
        val files = listOf(blob(".obsidian/plugins/other/manifest.json"), blob(OWN_MANIFEST), blob(".obsidian/plugins/project-oxidian/main.js"))
        assertEquals(OWN_MANIFEST, syncedManifest(files)?.path)
        assertNull(syncedManifest(listOf(blob(".obsidian/plugins/other/manifest.json"))))
        assertNull("a deleted one isn't synced", syncedManifest(listOf(blob(OWN_MANIFEST).copy(deleted = true))))
    }

    @Test
    fun theReadyVaultsCopyDecidesWhenItIsOnDisk() {
        // The download never writes over Oxidian's own code, so the ready copy is what joins and imports the seed,
        // whatever the synced copy is: a synced plugin older than the zip's doesn't block the download...
        assertTrue(seedAllowed(readyPresent = true, readyVersion = min, syncedVersion = "0.6.0"))
        // ...and a newer synced one doesn't open it for a ready copy too old (the resumed-run case the review found).
        assertFalse(seedAllowed(readyPresent = true, readyVersion = "0.6.1", syncedVersion = "0.7.0"))
        assertFalse("a ready manifest that can't be read is too old", seedAllowed(readyPresent = true, readyVersion = null, syncedVersion = "0.7.0"))
    }

    @Test
    fun theSyncedCopyDecidesOnlyWhenTheReadyVaultHasNone() {
        assertTrue(seedAllowed(readyPresent = false, readyVersion = null, syncedVersion = min))
        assertFalse(seedAllowed(readyPresent = false, readyVersion = null, syncedVersion = "0.6.1"))
        assertFalse("no manifest at all", seedAllowed(readyPresent = false, readyVersion = null, syncedVersion = null))
        assertEquals("0.6.1 shipped without the seed's code hash", "0.6.2", MIN_SEED_V2_PLUGIN)
    }

    @Test
    fun theJoinFileAndTheSeedAlwaysNameTheSameCode() {
        val first = "AbCd1234-_efGH"
        val second = "ZyXw9876_-abcd"
        val header = SeedHeader("https://s.example", "family", sha256Hex(first.toByteArray()), 1)
        // The join file a run writes names its code, and the seed's header that code's hash.
        val join = joinFileBytes("https://s.example", "family", second, "Family")
        assertEquals(second, joinFileCode(join))
        assertFalse(seedNeedsRename(header, first))
        // "Try again" after the files were down made a new code: the header is rewritten to name it.
        assertTrue(seedNeedsRename(header, second))
        assertFalse(seedNeedsRename(header.copy(code = sha256Hex(joinFileCode(join)!!.toByteArray())), second))
        assertFalse("no seed, nothing to rename", seedNeedsRename(null, second))
        assertNull(joinFileCode("not json".toByteArray()))
    }
}
