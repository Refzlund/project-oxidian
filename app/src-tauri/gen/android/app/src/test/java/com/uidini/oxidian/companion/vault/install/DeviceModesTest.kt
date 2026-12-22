package com.uidini.oxidian.companion.vault.install

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The port of packages/sync-client/src/device-modes.ts, with that file's test vectors (device-modes.test.ts). */
class DeviceModesTest {
    private val settings = listOf(
        ModeSetting("Archive", DeviceMode.SKIP),
        ModeSetting("Archive/Keep me", DeviceMode.KEEP),
        ModeSetting("Videos/big.mp4", DeviceMode.SKIP),
    )

    @Test
    fun aFileFollowsItsNearestFolderWithNoneItIsKept() {
        assertEquals(DeviceMode.SKIP, modeFor("Archive/old.md", settings))
        assertEquals(DeviceMode.KEEP, modeFor("Archive/Keep me/new.md", settings))
        assertEquals(DeviceMode.KEEP, modeFor("Archive/Keep me/Deeper/x.png", settings))
        assertEquals(DeviceMode.KEEP, modeFor("Notes/a.md", settings))
    }

    @Test
    fun aFileCanHaveItsOwnSetting() {
        assertEquals(DeviceMode.SKIP, modeFor("Videos/big.mp4", settings))
        assertEquals(DeviceMode.KEEP, modeFor("Videos/small.mp4", settings))
    }

    @Test
    fun anyLetterCaseNeverALookalikeFolder() {
        assertEquals(DeviceMode.SKIP, modeFor("archive/old.md", settings))
        assertEquals(DeviceMode.KEEP, modeFor("Archived/old.md", settings))
        assertTrue(modeWithin("Archive", "archive"))
        assertFalse(modeWithin("Archive2/x", "Archive"))
    }

    @Test
    fun withModeSetsReplacesAndClearsASetting() {
        assertEquals(listOf(ModeSetting("Archive", DeviceMode.SKIP)), withMode(emptyList(), "Archive/", DeviceMode.SKIP))
        assertFalse(withMode(settings, "archive", DeviceMode.KEEP).any { it.path == "Archive" })
        assertEquals(listOf("Archive/Keep me", "Videos/big.mp4"), withMode(settings, "Archive", null).map { it.path })
    }

    @Test
    fun aSettingThatOnlyRepeatsWhatItWouldInheritIsDropped() {
        assertEquals(emptyList<ModeSetting>(), withMode(emptyList(), "Notes", DeviceMode.KEEP))
        assertFalse(withMode(settings, "Archive/Sub", DeviceMode.SKIP).any { it.path == "Archive/Sub" })
    }

    @Test
    fun theInstallDownloadsOnlyWhatIsKeptAndAlwaysTheConfigFolder() {
        val choices = listOf(ModeSetting("Library", DeviceMode.DEMAND), ModeSetting("Archive", DeviceMode.SKIP))
        assertTrue(installKeeps("Notes/a.md", choices))
        assertFalse(installKeeps("Library/book.pdf", choices))
        assertFalse(installKeeps("archive/x.md", choices))
        // Never the person's to choose: join.json refuses a path starting with ".".
        assertTrue(installKeeps(".obsidian/plugins/project-oxidian/main.js", listOf(ModeSetting(".obsidian", DeviceMode.SKIP))))
        assertEquals("keep", DeviceMode.KEEP.word)
        assertEquals(DeviceMode.DEMAND, DeviceMode.of("demand"))
        assertEquals(null, DeviceMode.of("later"))
    }
}
