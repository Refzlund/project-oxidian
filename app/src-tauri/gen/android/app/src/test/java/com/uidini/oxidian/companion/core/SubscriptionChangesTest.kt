package com.uidini.oxidian.companion.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Fetching only what changed: when the phone may ask, and merging the answer into its copy. */
class SubscriptionChangesTest {
    private fun item(id: String, title: String) = JSONObject().put("fileId", id).put("path", "Calendar/$id.md").put("props", JSONObject().put("title", title))
    private fun titles(items: JSONArray) = (0 until items.length()).map { items.getJSONObject(it).getJSONObject("props").getString("title") }
    private val now = 1_000_000_000L
    /** A record as a whole fetch writes it: no edit shown, fetched whole just now. */
    private fun record(vararg extra: Pair<String, Any>) =
        JSONObject().put("version", 7).put("items", JSONArray()).put("overlay", false).put("full", now).also { r -> extra.forEach { r.put(it.first, it.second) } }

    @Test
    fun `asks with the stored version only when the copy holds exactly the server's items`() {
        assertEquals(7L, SubscriptionChanges.base(record(), queueEmpty = true, now = now))
        assertNull("nothing stored yet", SubscriptionChanges.base(null, queueEmpty = true, now = now))
        assertNull("an edit waits to be sent, and shows on the items", SubscriptionChanges.base(record(), queueEmpty = false, now = now))
        assertNull("an edit was shown before the server had it", SubscriptionChanges.base(record("overlay" to true), queueEmpty = true, now = now))
        assertNull("no version", SubscriptionChanges.base(record().apply { remove("version") }, queueEmpty = true, now = now))
        assertNull("written by app 0.1.1, which didn't say whether it showed an edit", SubscriptionChanges.base(record().apply { remove("overlay") }, queueEmpty = true, now = now))
    }

    @Test
    fun `the whole answer is fetched again at least once a day`() {
        val day = SubscriptionChanges.WHOLE_EVERY_MS
        assertEquals(7L, SubscriptionChanges.base(record("full" to now - day + 1), queueEmpty = true, now = now))
        assertNull(SubscriptionChanges.base(record("full" to now - day - 1), queueEmpty = true, now = now))
        assertNull("never fetched whole by this app", SubscriptionChanges.base(record().apply { remove("full") }, queueEmpty = true, now = now))
    }

    @Test
    fun `removed ones go, changed ones replace theirs in place, new ones are added`() {
        val stored = JSONArray().put(item("a", "A")).put(item("b", "B")).put(item("c", "C"))
        val changes = JSONObject()
            .put("since", 7)
            .put("items", JSONArray().put(item("b", "B2")).put(item("d", "D")))
            .put("removed", JSONArray().put("a"))
        assertEquals(listOf("B2", "C", "D"), titles(SubscriptionChanges.merge(stored, changes)))
    }

    @Test
    fun `no changes leave the copy as it was`() {
        val stored = JSONArray().put(item("a", "A"))
        assertEquals(listOf("A"), titles(SubscriptionChanges.merge(stored, JSONObject().put("since", 7).put("items", JSONArray()).put("removed", JSONArray()))))
    }
}
