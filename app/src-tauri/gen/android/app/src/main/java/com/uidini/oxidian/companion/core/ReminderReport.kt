package com.uidini.oxidian.companion.core

import org.json.JSONArray
import org.json.JSONObject

/*
	What the phone tells the server about its reminders (`POST reminder-status`), for Obsidian's "only when my phone
	isn't reminding me": whether they're on, how far ahead they're planned, and which calendar views' reminder rules it rings.

	→ KEY: what the phone doesn't say, Obsidian rings itself. So a view is named only when its rules are sure to ring here.
	→ An older server drops `ruleViews` and takes the rest; Obsidian then rings every rule's reminder, as before.
*/

/** The most views a report names, and the longest path and name of one: the server's limits (`ReminderStatusRequest`). */
private const val MAX_VIEWS = 50
private const val MAX_BASE = 1024
private const val MAX_VIEW = 500

/** What a report says; the rest of the stored one is when it was sent. */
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
        .put("ruleViews", JSONArray(views.map { JSONObject().put("base", it.base).put("view", it.view) }))
}

/**
 * @description Whether a report says what the last one did.
 * @param last - the last one, as stored; null for none
 */
fun sameReport(last: JSONObject?, report: JSONObject): Boolean =
    last != null && sameSpec(JSONObject(SAID.associateWith { last.opt(it) }), JSONObject(SAID.associateWith { report.opt(it) }))
