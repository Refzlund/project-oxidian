package com.uidini.oxidian.companion.core

import org.json.JSONArray
import org.json.JSONObject

/*
	What the phone tells the server about its reminders (`POST reminder-status`), for Obsidian's "only when my phone
	isn't reminding me": whether they're on, how far ahead they're planned, and which calendar views' reminder rules it rings.

	→ KEY: what the phone doesn't say, Obsidian rings itself. So a view is named only when its rules are sure to ring here.
	→ KEY: and what it has said, Obsidian goes by until it hears otherwise, up to a day. So the phone goes on ringing a
	  view it named until a report without that view is accepted (`Told`, `planRings`). One whose answer never came
	  (`sendingReport`) may have been taken as well.
	→ KEY: a report says how old what it knows is (`fetchedAgo`): a note that changed at the server while the phone still
	  fetched and planned may be missing from it, so Obsidian rings that one.
	→ An older server drops `ruleViews` and takes the rest; Obsidian then rings every rule's reminder, as before.
*/

/** The most views a report names, and the longest path and name of one: the server's limits (`ReminderStatusRequest`). */
private const val MAX_VIEWS = 50
private const val MAX_BASE = 1024
private const val MAX_VIEW = 500

/** How long Obsidian may go by a report after a newer one (the plugin's `PHONE_STATUS_MAX_AGE_MS`). */
private const val HEARD_LATER_MS = 5 * 60_000L

/** The same is said again after this long: Obsidian goes by a report for a day. */
private const val AGAIN_MS = 6 * 3_600_000L

/** What a report says; the rest of the stored one is when it was sent, and the views it named no more. */
private val SAID = listOf("on", "plannedUntil", "ruleViews")

/**
 * @description A report's body.
 * @param on - reminders can ring
 * @param plannedUntil - how far ahead they're planned, ms since epoch; null when nothing could be planned
 * @param ruleViews - the views whose reminder rules ring here; those the server wouldn't take are left out
 */
fun reminderReport(on: Boolean, plannedUntil: Long?, ruleViews: List<RuleView>): JSONObject {
    val views = ruleViews.filter { it.base.length in 1..MAX_BASE && it.view.length in 1..MAX_VIEW }.take(MAX_VIEWS)
    return JSONObject()
        .put("on", on)
        .put("plannedUntil", plannedUntil ?: JSONObject.NULL)
        .put("ruleViews", ruleViewsJson(views))
}

/**
 * @description A report as it's sent.
 * @param fetchedAgo - ms since the fetch it was planned from began, by a clock that goes on while the phone sleeps and that
 *   nobody sets. The server takes it off its own time; one it can't believe (`ReminderStatusRequest`) names no views to it.
 */
fun reportBody(report: JSONObject, fetchedAgo: Long): JSONObject = JSONObject(report.toString()).put("fetchedAgo", fetchedAgo)

/** @description Views as a report and a stored ring name them. */
fun ruleViewsJson(views: Collection<RuleView>): JSONArray = JSONArray(views.map { JSONObject().put("base", it.base).put("view", it.view) })

/** @description Views read back; none from anything else. */
fun ruleViewsFrom(json: JSONArray?): List<RuleView> = (0 until (json?.length() ?: 0)).mapNotNull { i ->
    val view = json?.optJSONObject(i)
    RuleView(view?.str("base") ?: return@mapNotNull null, view.str("view") ?: return@mapNotNull null)
}

/** For which views' rules Obsidian may be keeping quiet, by what the phone told the server last. */
class Told(private val views: Set<RuleView>, private val left: Set<RuleView>, private val at: Long) {
    /**
     * @description Whether Obsidian may keep quiet at a moment for a view's reminders, so that the phone has to ring them.
     * @param ringAt - the reminder's moment, ms since epoch
     */
    fun quietFor(view: RuleView, ringAt: Long): Boolean = view in views || (view in left && ringAt <= at + HEARD_LATER_MS)

    companion object {
        /** @description What the last accepted report told; nothing when there is none. */
        fun from(last: JSONObject?): Told =
            Told(named(last).toSet(), ruleViewsFrom(last?.optJSONArray("left")).toSet(), last?.long("at") ?: 0L)

        /** @description The views the server may know this phone to ring: the last accepted report's, and those of one sent since. */
        fun named(last: JSONObject?): List<RuleView> = ruleViewsFrom(last?.optJSONArray("ruleViews")) + ruleViewsFrom(last?.optJSONArray(SENDING))
    }
}

/** Under this, the views of a report that is on its way, or whose answer never came. */
private const val SENDING = "sending"

/**
 * @description The last accepted report as stored while the next is on its way.
 * @param last - as stored; null for none
 */
fun sendingReport(last: JSONObject?, report: JSONObject): JSONObject =
    JSONObject(last?.toString() ?: "{}").put(SENDING, ruleViewsJson((ruleViewsFrom(last?.optJSONArray(SENDING)) + ruleViewsFrom(report.optJSONArray("ruleViews"))).distinct()))

/**
 * @description An accepted report as stored: with when, and the views the one before it named and it doesn't.
 * @param last - the one before it, as stored; null for none
 */
fun acceptedReport(last: JSONObject?, report: JSONObject, now: Long): JSONObject {
    val named = ruleViewsFrom(report.optJSONArray("ruleViews"))
    val before = Told.from(last)
    val left = (Told.named(last) + ruleViewsFrom(last?.optJSONArray("left"))).distinct()
    return JSONObject(report.toString()).put("at", now).put("left", ruleViewsJson(left.filter { it !in named && before.quietFor(it, now) }))
}

/**
 * @description Whether a report says what the last one did, and no other was sent since whose answer never came.
 * @param last - the last one, as stored; null for none
 */
fun sameReport(last: JSONObject?, report: JSONObject): Boolean =
    last != null && !last.has(SENDING) && sameSpec(JSONObject(SAID.associateWith { last.opt(it) }), JSONObject(SAID.associateWith { report.opt(it) }))

/** @description Whether a report is to be sent: it says something new, or the last one is `AGAIN_MS` old. */
fun reportDue(last: JSONObject?, report: JSONObject, now: Long): Boolean = !sameReport(last, report) || now - (last?.long("at") ?: 0L) >= AGAIN_MS

/** @description Whether an accepted report (`acceptedReport`) left out views named before: their rings, kept until then, are planned anew. */
fun handsOver(accepted: JSONObject): Boolean = accepted.optJSONArray("left")?.length() != 0
