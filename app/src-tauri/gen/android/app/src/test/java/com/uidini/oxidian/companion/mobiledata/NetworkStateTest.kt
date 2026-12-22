package com.uidini.oxidian.companion.mobiledata

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The network file's contents, and when each vault folder is written. */
class NetworkStateTest {
    private val wifi = NetworkState(metered = false, roaming = false)
    private val mobile = NetworkState(metered = true, roaming = false)
    private val roaming = NetworkState(metered = true, roaming = true)
    private val folders = listOf("a|1", "b|2")

    @Test
    fun theStateComesFromTheCapabilities() {
        assertNull("no network: nothing to write", NetworkState.of(hasNetwork = false, notMetered = true, notRoaming = true))
        assertEquals(wifi, NetworkState.of(hasNetwork = true, notMetered = true, notRoaming = true))
        assertEquals(mobile, NetworkState.of(hasNetwork = true, notMetered = false, notRoaming = true))
        assertEquals(roaming, NetworkState.of(hasNetwork = true, notMetered = false, notRoaming = false))
        assertEquals(listOf("wifi", "mobile", "roaming"), listOf(wifi, mobile, roaming).map { it.word() })
    }

    @Test
    fun theFileIsTheContractsShape() {
        assertEquals(shape(JSONObject("""{"v":1,"at":1766200000000,"metered":true,"roaming":true}""")), shape(roaming.toJson(1_766_200_000_000)))
    }

    @Test
    fun aChangedStateWritesEveryFolder() {
        val written = NetworkWrites(wifi, folders.associateWith { 1_000L })
        assertEquals(folders, foldersToWrite(1_001, mobile, written, folders))
        assertEquals("never written", folders, foldersToWrite(1_001, mobile, NetworkWrites(), folders))
    }

    @Test
    fun anUnchangedStateWritesOnlyAFolderNewOrLongUnwritten() {
        val written = NetworkWrites(mobile, mapOf("a|1" to 10_000L))
        assertEquals("b was never written", listOf("b|2"), foldersToWrite(10_000 + REWRITE_MS - 1, mobile, written, folders))
        assertEquals("an hour on, restamped before the plugin's 6-hour stale limit", folders, foldersToWrite(10_000 + REWRITE_MS, mobile, written, folders))
        assertEquals("a clock that stepped back writes", folders, foldersToWrite(9_999, mobile, written, folders))
        assertEquals(emptyList<String>(), foldersToWrite(10_001, mobile, NetworkWrites(mobile, folders.associateWith { 10_000L }), folders))
    }

    @Test
    fun theRecordKeepsOnlyWhatWasWrittenAndFoldersStillThere() {
        val before = NetworkWrites(mobile, mapOf("a|1" to 5L, "gone|9" to 5L))
        assertEquals(NetworkWrites(mobile, mapOf("a|1" to 5L, "b|2" to 50L)), afterWrites(before, mobile, 50, listOf("b|2"), folders))
        assertEquals("a changed state that b failed to take leaves b to be written again", NetworkWrites(roaming, mapOf("a|1" to 50L)), afterWrites(before, roaming, 50, listOf("a|1"), folders))
        val record = NetworkWrites(roaming, mapOf("a|1" to 50L))
        assertEquals(record, NetworkWrites.fromStored(record.toStored()))
        assertEquals(NetworkWrites(), NetworkWrites.fromStored(null))
    }
}
