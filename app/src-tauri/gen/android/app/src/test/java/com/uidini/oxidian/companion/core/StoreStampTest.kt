package com.uidini.oxidian.companion.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * A stored file's stamp, which the calendar cache (widgets and reminders) trusts to know when to read again.
 * → NOTE: only fresh writes and deletes: overwriting a file goes through AtomicFile's rename, which needs
 *   Android (on a desktop JVM it calls the unmocked android.util.Log).
 */
class StoreStampTest {
    @get:Rule
    val folder = TemporaryFolder()

    @Test
    fun `writing or deleting a file changes its stamp, another file write does not`() {
        val store = Store(folder.root)
        val missing = store.stamp("sub-calendar")
        store.writeJson("sub-calendar", JSONObject().put("items", 1))
        val written = store.stamp("sub-calendar")
        assertNotEquals(missing, written)
        assertEquals(written, store.stamp("sub-calendar"))
        store.writeJson("prefs", JSONObject())
        assertEquals(written, store.stamp("sub-calendar"))
        store.delete("sub-calendar")
        assertNotEquals(written, store.stamp("sub-calendar"))
    }

    @Test
    fun `the same contents written again, within the same moment, still change the stamp`() {
        val store = Store(folder.root)
        store.writeJson("sub-calendar", JSONObject().put("items", 1))
        val first = store.stamp("sub-calendar")
        store.delete("sub-calendar")
        store.writeJson("sub-calendar", JSONObject().put("items", 1))
        // Same size, and quite possibly the same modified time: only this process's write count tells them apart.
        assertNotEquals(first, store.stamp("sub-calendar"))
        assertEquals("3:", store.stamp("sub-calendar").substringBefore(':') + ":")
    }
}
