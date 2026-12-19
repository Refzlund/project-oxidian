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
     * @param vaultReadable - the vault on this phone is linked and readable: a record whose texts are there
     *   (`DEDUPED_KEY`, VaultLink.kt) is fetched whole otherwise, so its texts come back
     */
    fun base(stored: JSONObject?, queueEmpty: Boolean, now: Long, vaultReadable: Boolean = false): Long? {
        // A record without `overlay` was written by app 0.1.1, which showed edits without saying so: whole.
        if (stored == null || !queueEmpty || stored.optBoolean("overlay", true)) return null
        if (stored.optBoolean(DEDUPED_KEY) && !vaultReadable) return null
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

    /**
     * @description The record a whole answer is stored as. `full` (when the whole answer last came) bounds how
     * long changes are merged (`WHOLE_EVERY_MS`); `overlay` says the items show an edit the server hasn't confirmed.
     * @param spec - the subscription as registered
     * @param version - the answer's `version` (null when it had none)
     * @param items - every page's items, queued edits already shown on them
     * @param now - the time now, in ms
     * @param queueEmpty - no edit waits to be sent
     */
    fun wholeRecord(spec: JSONObject, version: Any?, items: JSONArray, now: Long, queueEmpty: Boolean): JSONObject = JSONObject()
        .put("spec", spec)
        .put("version", version ?: JSONObject.NULL)
        .put("items", items)
        .put("fetched", now)
        .put("overlay", !queueEmpty)
        .put("full", now)

    /**
     * @description A stored record with a changes answer merged in (`merge`), changing `record` itself and
     * returning it. It keeps `full` (a changes answer isn't a whole one) and `overlay` once set: an edit shown on
     * the record while this fetch ran stays marked, so the next fetch is whole.
     * @param record - the stored record as it is now (read under the store's lock)
     * @param spec - the subscription as registered
     * @param changes - the server's answer with `since`, queued edits already shown on its `items`
     * @param now - the time now, in ms
     * @param queueEmpty - no edit waits to be sent
     */
    fun applyChanges(record: JSONObject, spec: JSONObject, changes: JSONObject, now: Long, queueEmpty: Boolean): JSONObject = record
        .put("spec", spec)
        .put("version", changes.opt("version") ?: JSONObject.NULL)
        .put("items", merge(record.optJSONArray("items") ?: JSONArray(), changes))
        .put("fetched", now)
        .put("overlay", record.optBoolean("overlay", true) || !queueEmpty)

    /**
     * @description Keeps on a stored record (changing it) what a lenient subscription's answer says about how far it
     * could be trusted, for the view's warning lines (CalendarViews.kt): the filter parts the server skipped (an answer
     * without `skipped`, from an older server or a changes answer that doesn't repeat it, keeps what the record had),
     * and how many matched notes it couldn't read yet (`UNREAD_KEY`, recomputed on every answer, so an answer without
     * it, or with 0, clears it).
     * @param answer - the server's answer, whole or changes
     * @returns the record
     */
    fun withAnswerNotes(record: JSONObject, answer: JSONObject): JSONObject {
        answer.optJSONArray(SKIPPED_KEY)?.let { record.put(SKIPPED_KEY, it) }
        val unread = (answer.opt(UNREAD_KEY) as? Number)?.toInt() ?: 0
        if (unread > 0) record.put(UNREAD_KEY, unread) else record.remove(UNREAD_KEY)
        return record
    }
}
