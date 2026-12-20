package com.uidini.oxidian.companion.core

import org.json.JSONException
import org.json.JSONObject

/*
	──────────────────────────────
	   Where a tap wants the app to go
	──────────────────────────────
	A widget or a notification opens AppActivity with a `Launch` (contract.ts) as a JSON string extra; a
	join link (`oxidian://join?…`) opens it with the link as its address (`launchOf`). The webview asks for
	it once with `takeLaunch`, or gets it as a `launch` event when it's already open.

	→ KEY: an extra from an Intent is outside input (any app can start the exported AppActivity), so it
	  is checked against the contract's shapes and rebuilt field by field before it reaches the webview.
*/

/** The Intent extra holding a Launch, as JSON text. */
const val LAUNCH_EXTRA = "com.uidini.oxidian.companion.LAUNCH"

private val DAY = Regex("^\\d{4}-\\d{2}-\\d{2}$")
private val ID = Regex("^[A-Za-z0-9_-]{1,64}$")

/** Builders for each Launch the native side makes, so every one has the contract's exact shape. */
object Launches {
    /** @description Open the calendar on a day (`YYYY-MM-DD`). */
    fun day(day: String): JSONObject = JSONObject().put("to", "day").put("day", day)

    /** @description Open an event; `original` is the repetition's original day, null for a one-off. */
    fun event(fileId: String, original: String?): JSONObject =
        JSONObject().put("to", "event").put("fileId", fileId).put("original", original ?: JSONObject.NULL)

    /** @description Open the new-event editor, on a day or none. */
    fun new(day: String?): JSONObject = JSONObject().put("to", "new").put("day", day ?: JSONObject.NULL)

    /** @description Open the writing screen, on a day or none. */
    fun write(day: String?): JSONObject = JSONObject().put("to", "write").put("day", day ?: JSONObject.NULL)

    /** @description Open the Note widget picker for a widget. */
    fun pickNote(widgetId: Int): JSONObject = JSONObject().put("to", "pick-note").put("widgetId", widgetId)

    /** @description Open a placed widget's settings (opacity, days ahead). */
    fun widgetSettings(widgetId: Int): JSONObject = JSONObject().put("to", "widget-settings").put("widgetId", widgetId)

    /** @description Open a note in the app's reader. */
    fun note(fileId: String): JSONObject = JSONObject().put("to", "note").put("fileId", fileId)

    /** @description Open "Install your vault" where it is (its notifications: Obsidian installed, the vault installed). */
    fun install(): JSONObject = JSONObject().put("to", "install")

    /** @description Open the join screen on a join link, rebuilt from its checked fields. */
    fun join(link: JoinLink): JSONObject = JSONObject().put("to", "join").put("link", appJoinLink(link))
}

/**
 * @description Where an Intent wants the app to go: its Launch extra (a widget or notification), else its
 * address when that is a join link (`oxidian://join?…`, the join page's "Open in the app").
 * → KEY: the address is outside input like the extra (any app or web page can open it). Only a link that parses
 *   reaches the webview, rebuilt; the join screen asks the person before anything is used.
 * @param extra - the `LAUNCH_EXTRA` text, or null
 * @param data - the Intent's address (`getDataString()`), or null
 * @returns the Launch, or null when the Intent carries neither
 */
fun launchOf(extra: String?, data: String?): JSONObject? =
    parseLaunch(extra) ?: data?.let(::parseAppJoinLink)?.let(Launches::join)

/**
 * @description Checks a Launch from an Intent extra and rebuilds it with only the contract's fields.
 * @param text - the extra's JSON text, or null
 * @returns the Launch, or null when it's missing or isn't one of the contract's shapes
 */
fun parseLaunch(text: String?): JSONObject? {
    if (text.isNullOrBlank()) return null
    val json = try {
        JSONObject(text)
    } catch (e: JSONException) {
        return null
    }
    val day = json.str("day")
    val dayOrNull = if (json.isNull("day")) null else day
    return when (json.str("to")) {
        "day" -> day?.takeIf(DAY::matches)?.let(Launches::day)
        "event" -> {
            val fileId = json.str("fileId")?.takeIf(ID::matches) ?: return null
            val original = if (json.isNull("original")) null else json.str("original")?.takeIf(DAY::matches) ?: return null
            Launches.event(fileId, original)
        }
        "new" -> if (dayOrNull == null || DAY.matches(dayOrNull)) Launches.new(dayOrNull) else null
        "write" -> if (dayOrNull == null || DAY.matches(dayOrNull)) Launches.write(dayOrNull) else null
        "pick-note" -> (json.opt("widgetId") as? Number)?.toInt()?.takeIf { it > 0 }?.let(Launches::pickNote)
        "widget-settings" -> (json.opt("widgetId") as? Number)?.toInt()?.takeIf { it > 0 }?.let(Launches::widgetSettings)
        "note" -> json.str("fileId")?.takeIf(ID::matches)?.let(Launches::note)
        "install" -> Launches.install()
        else -> null
    }
}
