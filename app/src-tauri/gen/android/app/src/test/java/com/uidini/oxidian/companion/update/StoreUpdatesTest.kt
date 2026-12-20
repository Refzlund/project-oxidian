package com.uidini.oxidian.companion.update

import com.uidini.oxidian.companion.core.Prefs
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Play build's update states and answer (StoreUpdates.kt), and the two update settings (Prefs). */
class StoreUpdatesTest {
    @Test
    fun aPlayUpdateIsOfferedOnlyWhenItMayDownloadInTheBackgroundAndReadyWinsOverEverything() {
        assertEquals(StoreUpdateState.AVAILABLE, storeUpdateState(available = true, flexibleAllowed = true, downloading = false, downloaded = false))
        assertEquals("immediate only: not ours to start", StoreUpdateState.NONE, storeUpdateState(available = true, flexibleAllowed = false, downloading = false, downloaded = false))
        assertEquals(StoreUpdateState.NONE, storeUpdateState(available = false, flexibleAllowed = true, downloading = false, downloaded = false))
        assertEquals(StoreUpdateState.DOWNLOADING, storeUpdateState(available = true, flexibleAllowed = true, downloading = true, downloaded = false))
        // Downloaded: Play may already answer "not available" (it is on the phone), and it still waits for a restart.
        assertEquals(StoreUpdateState.READY, storeUpdateState(available = false, flexibleAllowed = false, downloading = false, downloaded = true))
    }

    @Test
    fun thePlayAnswerHasNoVersionNameAndSaysWhenItIsReady() {
        val offered = playUpdateInfo("0.2.2", 2002, StoreUpdateState.AVAILABLE, 30, 18_000_000, 5, null)
        assertEquals("play", offered.getString("source"))
        assertTrue(offered.getBoolean("enabled"))
        val latest = offered.getJSONObject("latest")
        assertEquals("0.0.30, decoded: this build's 0.2.2 is 2002 by the formula", "0.0.30", latest.getString("version"))
        assertEquals(30, latest.getInt("versionCode"))
        assertFalse(offered.getBoolean("ready"))
        assertTrue(playUpdateInfo("0.2.2", 2002, StoreUpdateState.READY, 30, 0, 5, null).getBoolean("ready"))
        assertTrue(playUpdateInfo("0.2.2", 2002, StoreUpdateState.NONE, 30, 0, 5, null).isNull("latest"))
        val failed = playUpdateInfo("0.2.2", 2002, StoreUpdateState.NONE, null, 0, 5, "unavailable")
        assertFalse("no Play Store, or not installed from it: nothing is offered", failed.getBoolean("enabled"))
    }

    @Test
    fun bothUpdateSettingsAreOnUntilSwitchedAndKeptAfter() {
        val fresh = Prefs()
        assertTrue(fresh.updateCheck && fresh.updateAsk)
        assertTrue(Prefs.fromStored(JSONObject().put("alarms", true)).updateCheck)
        val off = Prefs().merged(JSONObject().put("updateAsk", false))
        assertFalse(off.updateAsk)
        assertTrue(off.updateCheck)
        assertFalse(Prefs.fromStored(off.toJson()).updateAsk)
        assertTrue("a wrong type keeps the value", Prefs().merged(JSONObject().put("updateCheck", "no")).updateCheck)
    }

    @Test
    fun playsCodeIsReadAsANameOnlyWhenThisBuildFitsTauriFormula() {
        assertEquals(2_002, tauriVersionCode("0.2.2"))
        assertEquals(1_006, tauriVersionCode("0.1.6"))
        assertEquals(12_034_005, tauriVersionCode("12.34.5"))
        assertEquals(null, tauriVersionCode("0.2.2-beta"))
        assertEquals(null, tauriVersionCode("0.1000.0"))
        assertEquals("0.3.0", versionNameOf(3_000, "0.2.2", 2_002))
        assertEquals("1.2.3", versionNameOf(1_002_003, "0.2.2", 2_002))
        // This build's own code doesn't follow the formula: the name can't be trusted, so none is given.
        assertEquals(null, versionNameOf(3_000, "0.2.2", 7))
        assertEquals(null, versionNameOf(3_000, "0.2.2-beta", 2_002))
        val decoded = playUpdateInfo("0.2.2", 2_002, StoreUpdateState.AVAILABLE, 3_000, 0, 1, null).getJSONObject("latest")
        assertEquals("0.3.0", decoded.getString("version"))
        assertTrue(playUpdateInfo("0.2.2", 9, StoreUpdateState.AVAILABLE, 3_000, 0, 1, null).getJSONObject("latest").isNull("version"))
    }
}
