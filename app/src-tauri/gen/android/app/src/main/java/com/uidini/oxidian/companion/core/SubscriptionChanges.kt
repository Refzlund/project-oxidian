package com.uidini.oxidian.companion.core

import org.json.JSONArray
import org.json.JSONObject

/*
	──────────────────────────────
	   Fetching only what changed
	──────────────────────────────
	A push says only "something changed", so the phone used to download every subscription whole. Now it asks
	with the version it has (`?since=`) and the server answers with the items added or changed since and the ids
	removed, which are merged into the stored copy. A server that can't tell (or is older) answers whole.

	→ KEY: only a copy that holds exactly the server's items may be merged into. One showing an edit the server
	  hasn't confirmed (`overlay`) is fetched whole, or a refused edit would stay on the phone for good.
*/
object SubscriptionChanges {
    /** How long changes are merged before the whole answer is fetched again: a safety net, so a copy that drifted
     * (a change the server didn't record) is put right within a day. */
    const val WHOLE_EVERY_MS = 24 * 3_600_000L

    /**
     * @description The version to ask for changes since, or null to fetch the whole answer.
     * @param stored - the stored record (`spec`, `version`, `items`, `overlay`, `full`), or null when there is none
     * @param queueEmpty - no edit waits to be sent (one waiting is shown on the stored items)
     * @param now - the time now, in ms
     */
    fun base(stored: JSONObject?, queueEmpty: Boolean, now: Long): Long? {
        // A record without `overlay` was written by app 0.1.1, which showed edits without saying so: whole.
        if (stored == null || !queueEmpty || stored.optBoolean("overlay", true)) return null
        if (now - stored.optLong("full", 0L) > WHOLE_EVERY_MS) return null
        if (stored.optJSONArray("items") == null) return null
        val version = stored.opt("version") as? Number ?: return null
        return version.toLong()
    }

    /**
     * @description The stored items with a changes answer applied: removed ids dropped, each changed item put in
     * its old one's place, and new ones added at the end (the order is the stored one; nothing reads it).
     * @param items - the stored items
     * @param changes - the server's answer with `since`: `items` added or changed, `removed` file ids
     */
    fun merge(items: JSONArray, changes: JSONObject): JSONArray {
        val removed = HashSet<String>()
        changes.optJSONArray("removed")?.let { for (i in 0 until it.length()) removed.add(it.optString(i)) }
        val changed = LinkedHashMap<String, JSONObject>()
        changes.optJSONArray("items")?.let {
            for (i in 0 until it.length()) {
                val item = it.optJSONObject(i) ?: continue
                changed[item.optString("fileId")] = item
            }
        }
        val out = JSONArray()
        for (i in 0 until items.length()) {
            val item = items.optJSONObject(i) ?: continue
            val id = item.optString("fileId")
            when {
                id in changed -> out.put(changed.remove(id))
                id in removed -> {}
                else -> out.put(item)
            }
        }
        for (item in changed.values) out.put(item)
        return out
    }
}
