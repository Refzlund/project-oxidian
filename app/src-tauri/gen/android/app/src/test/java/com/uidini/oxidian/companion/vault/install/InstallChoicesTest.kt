package com.uidini.oxidian.companion.vault.install

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

/** The confirm screen's choices, the network the job waits for, the progress line, and the stored state. */
class InstallChoicesTest {
    @Test
    fun theJobWaitsForAnUnmeteredNetworkUnlessMobileDataWasChosen() {
        assertEquals(NeededNetwork.UNMETERED, neededNetwork(NetworkChoice.WIFI))
        assertEquals(NeededNetwork.ANY, neededNetwork(NetworkChoice.MOBILE))
        assertEquals("anything unknown is the safe default", NetworkChoice.WIFI, NetworkChoice.of("satellite"))
        assertEquals(NetworkChoice.WIFI, NetworkChoice.of(null))
        assertEquals(NetworkChoice.MOBILE, NetworkChoice.of("mobile"))
    }

    @Test
    fun aMeteredNetworkOffersWifiFirstAndMobileData() {
        assertEquals(listOf(NetworkChoice.WIFI), confirmChoices(metered = false))
        assertEquals(listOf(NetworkChoice.WIFI, NetworkChoice.MOBILE), confirmChoices(metered = true))
    }

    @Test
    fun progressReadsAsTheOwnerWroteIt() {
        assertEquals("1,240 of 3,100 files · 180 of 340 MB", progressText(1240, 3100, 180_000_000, 340_000_000, Locale.US))
        assertEquals("notes only: no bytes to count", "3 of 12 files", progressText(3, 12, 0, 0, Locale.US))
        assertEquals("small totals keep a decimal", "0 of 12 files · 0 of 4.5 MB", progressText(0, 12, 0, 4_500_000, Locale.US))
        assertEquals("0 of 12 files · 1.2 of 4.5 MB", progressText(0, 12, 1_200_000, 4_500_000, Locale.US))
        assertEquals("the phone's own marks", "1.240 of 3.100 files · 180 of 340 MB", progressText(1240, 3100, 180_000_000, 340_000_000, Locale.GERMANY))
        assertEquals("never 0 for something that isn't empty", "0.1", megabytes(20_000, Locale.US))
    }

    @Test
    fun theBarFollowsBytesWhenThereAreAny() {
        assertEquals(50, progressPercent(1, 100, 170, 340))
        assertEquals(25, progressPercent(1, 4, 0, 0))
        assertEquals(0, progressPercent(0, 0, 0, 0))
        assertEquals("over the total is the whole, never more", 100, progressPercent(5, 4, 500, 340))
    }

    @Test
    fun retriesWaitLongerEachTimeUpToHalfAMinute() {
        assertEquals(listOf(1_000L, 2_000L, 4_000L, 8_000L, 16_000L, 30_000L, 30_000L), (0..6).map { Presync.backoffMs(it) })
    }

    @Test
    fun theStoredStateRoundTripsAndNeverShowsTheCode() {
        val sealed = JSONObject().put("iv", "IVIV").put("data", "SEALED")
        val state = InstallState(
            phase = InstallPhase.RUNNING,
            tree = "content://t",
            folder = "Family",
            folderId = "primary:Documents/Family",
            location = "Documents/Family",
            path = "/storage/emulated/0/Documents/Family",
            server = "https://s.example",
            vault = "family",
            network = NetworkChoice.MOBILE,
            sealedCode = sealed,
            codeHash = "c".repeat(64),
            seedMade = 5,
            estimate = 340_000_000,
            folderDone = true,
            progress = FilesProgress(1240, 3100, 180_000_000, 340_000_000),
            runs = 2,
        )
        val back = InstallState.fromStored(JSONObject(state.toStored().toString()))
        assertEquals(state.copy(sealedCode = null), back.copy(sealedCode = null))
        assertEquals("SEALED", back.sealedCode?.getString("data"))

        val shown = state.toJson(obsidian = false, metered = true, vaultName = "Ignored")
        assertFalse("neither the sealed code nor its hash crosses to the webview", shown.toString().contains("SEALED") || shown.toString().contains("c".repeat(64)))
        assertEquals("Family", shown.getString("vaultName"))
        val steps = shown.getJSONObject("steps")
        assertEquals(listOf("todo", "done", "active", "todo"), listOf("obsidian", "folder", "files", "link").map(steps::getString))
        assertEquals("mobile", shown.getString("network"))
        assertEquals(listOf("wifi", "mobile"), shown.getJSONArray("choices").let { a -> List(a.length()) { a.getString(it) } })
        assertTrue(shown.getJSONObject("progress").getString("text").endsWith("MB"))
    }

    @Test
    fun aFreshStateIsIdleAndShowsNoNetworkYet() {
        val shown = InstallState.fromStored(null).toJson(obsidian = true, metered = false, vaultName = "Family")
        assertEquals("idle", shown.getString("phase"))
        assertEquals("Family", shown.getString("vaultName"))
        assertTrue(shown.isNull("network") && shown.isNull("size") && shown.isNull("progress"))
        assertEquals("done", shown.getJSONObject("steps").getString("obsidian"))
        assertEquals("todo", shown.getJSONObject("steps").getString("folder"))
    }
}
