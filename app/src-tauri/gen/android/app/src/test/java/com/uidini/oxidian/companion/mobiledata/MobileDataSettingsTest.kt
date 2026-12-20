package com.uidini.oxidian.companion.mobiledata

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** The `mobile-data.json` format (round-2 contract, section C), its defaults, and which copy wins. */
class MobileDataSettingsTest {
    /** The contract's defaults, as the plugin writes them too (decimal MB). */
    private val goldenDefaults = """
        { "v": 1, "changedAt": 0,
          "home":    { "maxFileBytes": 25000000, "bytesPerHour": 200000000, "waitAboveFiles": 100 },
          "roaming": { "maxFileBytes": "never",  "bytesPerHour": 0,         "waitAboveFiles": 0 } }
    """.trimIndent()

    /** Every word form at once: no limits at home, any size abroad. */
    private val goldenWords = """
        { "v": 1, "changedAt": 1766200000000,
          "home":    { "maxFileBytes": "always", "bytesPerHour": "unlimited", "waitAboveFiles": "never" },
          "roaming": { "maxFileBytes": 5000000,  "bytesPerHour": 50000000,    "waitAboveFiles": 10 } }
    """.trimIndent()

    @Test
    fun theDefaultsAreTheContractsAndWriteAsItsGoldenJson() {
        assertEquals(Limits(FileCap.Bytes(25_000_000), 200_000_000, 100), MobileDataSettings.HOME_DEFAULTS)
        assertEquals(Limits(FileCap.Never, 0, 0), MobileDataSettings.ROAMING_DEFAULTS)
        assertEquals("written exactly as the contract's shape", shape(JSONObject(goldenDefaults)), shape(MobileDataSettings.DEFAULTS.toJson()))
        assertEquals(MobileDataSettings.DEFAULTS, MobileDataSettings.parse(JSONObject(goldenDefaults)))
    }

    @Test
    fun theWordsReadAndWriteBack() {
        val read = MobileDataSettings.parse(JSONObject(goldenWords))!!
        assertEquals(MobileDataSettings(1_766_200_000_000, Limits(FileCap.Always, null, null), Limits(FileCap.Bytes(5_000_000), 50_000_000, 10)), read)
        assertEquals(shape(JSONObject(goldenWords)), shape(read.toJson()))
    }

    @Test
    fun aBadFieldTakesItsDefaultAndKeepsTheRest() {
        val json = JSONObject("""{"v":1,"changedAt":5,"home":{"maxFileBytes":"huge","bytesPerHour":-1,"waitAboveFiles":30},"roaming":{"bytesPerHour":"unlimited"}}""")
        val read = MobileDataSettings.parse(json)!!
        assertEquals(Limits(FileCap.Bytes(25_000_000), 200_000_000, 30), read.home)
        assertEquals("a missing field is its place's default", Limits(FileCap.Never, null, 0), read.roaming)
        assertEquals("no roaming object at all: roaming's defaults", MobileDataSettings.ROAMING_DEFAULTS, MobileDataSettings.parse(JSONObject("""{"v":1,"changedAt":5}"""))!!.roaming)
    }

    @Test
    fun aFileOfAnotherFormatReadsAsAbsent() {
        assertNull("another version", MobileDataSettings.parse(JSONObject("""{"v":2,"changedAt":5}""")))
        assertNull("no stamp to compare", MobileDataSettings.parse(JSONObject("""{"v":1}""")))
        assertNull("half written", MobileDataSettings.parseText("""{"v":1,"changedAt":5,"ho"""))
        assertNull(MobileDataSettings.parseText(null))
        assertEquals(5L, MobileDataSettings.parseText("""{"v":1,"changedAt":5}""")!!.changedAt)
    }

    @Test
    fun theNewerCopyWinsAndTheStoreWinsATie() {
        val store = MobileDataSettings.DEFAULTS.copy(changedAt = 100)
        val obsidian = MobileDataSettings(200, Limits(FileCap.Always, null, null), MobileDataSettings.ROAMING_DEFAULTS)
        assertSame("a change made in Obsidian shows in the app", obsidian, newer(store, obsidian))
        assertSame(obsidian, newer(obsidian, store))
        val tie = obsidian.copy(changedAt = 100)
        assertSame("a tie keeps the first (the Store's)", store, newer(store, tie))
        assertSame(store, newer(store, null))
        assertSame(obsidian, newer(null, obsidian))
        assertEquals("neither: the defaults", MobileDataSettings.DEFAULTS, newer(null, null))
    }

    @Test
    fun aChangeIsStampedLaterThanWhatItReplacesEvenWhenTheClockSteppedBack() {
        val current = MobileDataSettings.DEFAULTS.copy(changedAt = 1_000)
        assertEquals(2_000L, changed(current, current.home, current.roaming, now = 2_000).changedAt)
        assertEquals("the clock is behind the copy", 1_001L, changed(current, current.home, current.roaming, now = 500).changedAt)
    }

    @Test
    fun eachPlaceHasItsOwnLimits() {
        val sizeAbroad = MobileDataSettings.DEFAULTS.copy(roaming = Limits(FileCap.Bytes(1_000_000), 0, 0))
        assertEquals(sizeAbroad.roaming, sizeAbroad.limitsFor(roaming = true))
        assertEquals(sizeAbroad.home, sizeAbroad.limitsFor(roaming = false))
    }
}
