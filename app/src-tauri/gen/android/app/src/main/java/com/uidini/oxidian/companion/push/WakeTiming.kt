package com.uidini.oxidian.companion.push

import org.json.JSONObject

/*
	How long the last wake-up push took, so the app's Settings can say where an update's time went: Google's
	delivery (from when the relay sent it, the `sent` in the push, to when this phone got it), and the phone's own
	fetch and redraw. Kept in the state file as `lastWake`.
*/
object WakeTiming {
    /**
     * @description The record kept for one wake.
     * @param sent - when the relay handed it to Google (ms, the relay's clock), or null from an older relay
     * @param received - when this phone got it
     * @param done - when the fetch and the widgets' redraw finished, or the push stopped waiting for them
     * @param ok - the fetch finished in time and got through
     */
    fun record(sent: Long?, received: Long, done: Long, ok: Boolean): JSONObject = JSONObject()
        .put("sent", sent ?: JSONObject.NULL)
        .put("received", received)
        .put("done", done)
        .put("ok", ok)

    /**
     * @description The contract's `push.lastWake` from the stored record: `{at, deliveryMs, fetchMs, ok}`, or null
     * when there is none. `deliveryMs` is null without a `sent` time, and never below 0 (two clocks).
     * @param stored - the `lastWake` record, or null
     */
    fun status(stored: JSONObject?): JSONObject? {
        if (stored == null || !stored.has("received")) return null
        val received = stored.optLong("received")
        val sent = if (stored.isNull("sent")) null else stored.optLong("sent")
        return JSONObject()
            .put("at", received)
            .put("deliveryMs", sent?.let { (received - it).coerceAtLeast(0) } ?: JSONObject.NULL)
            .put("fetchMs", (stored.optLong("done") - received).coerceAtLeast(0))
            .put("ok", stored.optBoolean("ok"))
    }
}
