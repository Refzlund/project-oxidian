package com.uidini.oxidian.companion.mobiledata

import com.uidini.oxidian.companion.vault.install.InstallState
import com.uidini.oxidian.companion.vault.install.NetworkChoice
import com.uidini.oxidian.companion.vault.install.confirmChoices
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The install's default on a metered network follows the mobile-data limits. */
class InstallFitTest {
    private val home = MobileDataSettings.HOME_DEFAULTS

    @Test
    fun aDownloadWithinEveryLimitFits() {
        assertTrue(installFitsMobileData(home, 20 * MB, 40))
        assertTrue("exactly at each limit", installFitsMobileData(home, 25 * MB, 100))
    }

    @Test
    fun anyLimitExceededMeansWifi() {
        assertFalse("over the size", installFitsMobileData(home, 25 * MB + 1, 1))
        assertFalse("more files than wait-for-Wi-Fi", installFitsMobileData(home, 1 * MB, 101))
        assertFalse("over an hour's allowance", installFitsMobileData(Limits(FileCap.Always, 100 * MB, null), 100 * MB + 1, 1))
        assertFalse("never on mobile data", installFitsMobileData(Limits(FileCap.Never, null, null), 0, 0))
    }

    @Test
    fun noLimitsFitAnything() {
        assertTrue(installFitsMobileData(Limits(FileCap.Always, null, null), 50_000 * MB, 1_000_000))
    }

    @Test
    fun anUnknownSizeOrCountIsNotAFit() {
        assertFalse(installFitsMobileData(Limits(FileCap.Always, null, null), null, 3))
        assertFalse(installFitsMobileData(Limits(FileCap.Always, null, null), 3, null))
    }

    @Test
    fun roamingUsesItsStricterDefaults() {
        assertFalse("abroad's defaults: never", installFitsMobileData(MobileDataSettings.DEFAULTS.limitsFor(roaming = true), 1, 1))
        assertTrue(installFitsMobileData(MobileDataSettings.DEFAULTS.limitsFor(roaming = false), 1, 1))
    }

    @Test
    fun theConfirmScreenPutsTheDefaultFirst() {
        assertEquals(listOf(NetworkChoice.WIFI), confirmChoices(metered = false, fitsMobileData = true))
        assertEquals(listOf(NetworkChoice.MOBILE, NetworkChoice.WIFI), confirmChoices(metered = true, fitsMobileData = true))
        assertEquals(listOf(NetworkChoice.WIFI, NetworkChoice.MOBILE), confirmChoices(metered = true, fitsMobileData = false))
        val json = InstallState(estimate = 1, estimateFiles = 1).toJson(obsidian = true, metered = true, vaultName = "V", fitsMobileData = true)
        assertEquals("[\"mobile\",\"wifi\"]", json.getJSONArray("choices").toString())
    }

    @Test
    fun theFileCountIsKeptWithTheEstimate() {
        val state = InstallState(estimate = 5_000_000, estimateFiles = 12)
        assertEquals(12, InstallState.fromStored(state.toStored()).estimateFiles)
        assertEquals(null, InstallState.fromStored(InstallState().toStored()).estimateFiles)
    }
}
