package com.uidini.oxidian.companion.reminders

import org.json.JSONObject

/*
	──────────────────────────────
	   Which reminders already rang
	──────────────────────────────
	A reminder rings once: planning again, a reboot or a late copy must never ring it a second time. But
	"once" is per ring TIME, not per key. A key names the note, the repetition and which reminder it is,
	so moving an event to a new time keeps its key, and a key-only record silenced the moved reminder.
	That is what happened on 2026-12-17: an event rang at 23:11, was moved ten minutes later, and its new
	reminder never rang at all.

	→ KEY: `rang` maps a key to the time it rang FOR (the planned `at`, ms). A reminder counts as rung
	  only when both match, so a moved event rings again at its new time.
	→ KEY: a reminder that already rang and whose new time has passed is NOT shown late: correcting a
	  meeting's start while you sit in it must not pop up "Missed". Only a new time still ahead rings.
	→ NOTE: a time zone change moves the ring time of all-day and floating reminders, so one that rang can
	  ring again at the new local time if that is still ahead. Rare, and right for "09:00 where I am".
	→ NOTE: `shown` is the record before this, key → the time it was shown (at or after its ring time). A
	  legacy entry blocks the ring it was shown for and any earlier time, so an update doesn't ring the last
	  hour twice, while an event moved later still rings. Nothing writes it any more; it empties within
	  `KEEP_MS`.
*/
class RangLog(alarms: JSONObject) {
    /** Key → the `at` it rang for. */
    private val rang: JSONObject = alarms.optJSONObject(RANG) ?: JSONObject()

    /** The old key → shown-time record, read only. */
    private val legacy: JSONObject = alarms.optJSONObject(LEGACY) ?: JSONObject()

    /**
     * @description Whether the reminder with this key already rang for this ring time: a `rang` entry for
     * exactly `at`, or a legacy entry shown at or after `at`.
     * @param key - the reminder's `reminderKey`
     * @param at - when it is planned to ring now, ms since epoch
     */
    fun has(key: String, at: Long): Boolean =
        (rang.has(key) && rang.optLong(key) == at) || (legacy.has(key) && legacy.optLong(key) >= at)

    /**
     * @description Whether planning should leave this reminder out: it rang for this time, or it rang for
     * some time and its new time has already passed (no late "Missed" for an event moved while it runs).
     * @param key - the reminder's `reminderKey`
     * @param at - its planned ring time now, ms
     * @param nowMs - the time now, ms
     */
    fun skipWhenPlanning(key: String, at: Long, nowMs: Long): Boolean =
        has(key, at) || (at < nowMs && (rang.has(key) || legacy.has(key)))

    /**
     * @description Records a ring as rung for its own planned time, unless it already was.
     * @returns true the first time, false when it already rang (the caller stays quiet)
     */
    fun firstRing(ring: Ring): Boolean {
        if (has(ring.key, ring.at)) return false
        record(ring.key, ring.at)
        return true
    }

    /** @description Records that the reminder with this key rang for `at`. */
    fun record(key: String, at: Long) {
        rang.put(key, at)
    }

    /**
     * @description Writes the record into `alarms`, forgetting entries older than `KEEP_MS` (their
     * reminders are long past and can't come back).
     * @param alarms - the stored alarms object to write into
     * @param nowMs - the time now, ms since epoch
     */
    fun writeTo(alarms: JSONObject, nowMs: Long) {
        alarms.put(RANG, recent(rang, nowMs))
        val oldRecord = recent(legacy, nowMs)
        if (oldRecord.length() > 0) alarms.put(LEGACY, oldRecord) else alarms.remove(LEGACY)
    }

    /** @description The entries of a key → time map whose time is within `KEEP_MS` of now. */
    private fun recent(map: JSONObject, nowMs: Long): JSONObject {
        val keep = JSONObject()
        for (key in map.keys()) {
            val time = map.optLong(key, Long.MIN_VALUE)
            if (time != Long.MIN_VALUE && nowMs - time < KEEP_MS) keep.put(key, time)
        }
        return keep
    }

    companion object {
        private const val RANG = "rang"
        private const val LEGACY = "shown"

        /** Entries are forgotten after this long. */
        const val KEEP_MS = 3 * 86_400_000L
    }
}
