package com.uidini.oxidian.companion.core

import com.uidini.oxidian.calendar.DEFAULT_NAMES
import com.uidini.oxidian.calendar.Field
import com.uidini.oxidian.calendar.PROP
import com.uidini.oxidian.calendar.PropertyNames
import com.uidini.oxidian.calendar.SETTINGS_PROP
import com.uidini.oxidian.calendar.coordinatesOf
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Base64

/*
	──────────────────────────────
	   What the app subscribes to
	──────────────────────────────
	Three kinds of standing question, each answered by the server with every matching note:
	  • the calendar: notes in the Calendars note's `Calendar Folders`, from 400 days back, plus every
	    repeating event, with all their properties and their text (Ink notes are drawings in their text);
	  • the Calendars note itself (its settings, and the old `Calendars` list a vault set up before
	    named calendars were dropped still reads its defaults from);
	  • one per note shown on a Note widget, with its text.

	→ KEY: the filters are the Bases filter subset of packages/filters: `&&`/`||`, never `and`/`or`.
	→ KEY: the calendar's question follows the vault's `Property Names` (from the Calendars note): a note
	  counts when its start is under ANY listed start name, and every listed name of every field is asked
	  for, and so is the Calendars note's `Color By` property (events are coloured by its value). Lists
	  that change change the spec, so `Core.fetch` registers it again (`sameSpec`).
	→ GOTCHA: the filter language has no file-id field, so a Note widget's note is asked for by PATH.
	  A renamed note drops out of its subscription; `Core` then looks it up by id and asks again.
*/

/** The calendar subscription's id. */
const val CALENDAR_SUB = "calendar"
/** The Calendars note subscription's id. */
const val CALENDARS_SUB = "calendars"
/** The fixed path of the Calendars note (`CALENDARS_NOTE` in packages/calendar). */
const val CALENDARS_PATH = "Calendar/Calendars.md"

/**
 * @description A string as a filter-language string literal: double-quoted, with `\` and `"` escaped (the
 * filter lexer takes a backslash as "the next character as it is").
 */
fun filterString(text: String): String = "\"" + text.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

/** Words the filter language reads as something other than a property (`file.…`, `note[…]`, literals). */
private val FILTER_WORDS = setOf("file", "note", "this", "formula", "true", "false", "null")
private val FILTER_IDENT = Regex("^[A-Za-z_$][A-Za-z0-9_$]*$")

/**
 * @description A property as the filter language names it: bare when it's a plain word (`Start`), else
 * `note["Start Date"]`. Bare keeps the default filter exactly as older app versions sent it.
 */
fun filterProp(name: String): String =
    if (FILTER_IDENT.matches(name) && name.lowercase() !in FILTER_WORDS) name else "note[${filterString(name)}]"

/** The server's limits on a subscription (`SubscriptionSchema` in packages/protocol). */
private const val MAX_PROPS = 50
private const val MAX_PROP_LENGTH = 200
private const val MAX_FILTER_LENGTH = 4000
private const val MAX_LOCATION_PROPS = 10

/** A field's listed names the server can be asked for (a longer name would get the whole spec refused). */
private fun askable(names: PropertyNames, field: Field): List<String> = names[field].orEmpty().filter { it.length <= MAX_PROP_LENGTH }

/**
 * @description The calendar subscription's filter: a note in the folders whose start (under any listed
 * start name) is at most 400 days back, or that repeats (under any listed repeat name).
 * @param folders - the Calendars note's `Calendar Folders` (empty: the default `Calendar`)
 * @param names - the vault's property lists
 * @example calendarFilter(listOf("Calendar"), DEFAULT_NAMES) == "(file.inFolder(\"Calendar\")) && (Start >= today() - \"400d\" || Repeat)"
 */
fun calendarFilter(folders: List<String>, names: PropertyNames): String {
    val list = folders.map { it.trim('/') }.filter { it.isNotEmpty() }.ifEmpty { listOf("Calendar") }
    val inFolders = list.joinToString(" || ") { "file.inFolder(${filterString(it)})" }
    val build = { starts: List<String>, repeats: List<String> ->
        val matches = (starts.map { "${filterProp(it)} >= today() - \"400d\"" } + repeats.map(::filterProp)).joinToString(" || ")
        "($inFolders) && ($matches)"
    }
    val full = build(askable(names, Field.START), askable(names, Field.REPEAT))
    if (full.length <= MAX_FILTER_LENGTH) return full
    // → GOTCHA: the server refuses a filter over 4000 characters, which would stop the whole calendar.
    //   Very long lists fall back to each field's first and standard name.
    val ends = { f: Field -> askable(names, f).let { l -> listOfNotNull(l.firstOrNull(), f.standard).distinct() } }
    return build(ends(Field.START), ends(Field.REPEAT))
}

/**
 * @description The properties the calendar subscription asks for: every listed name of every field, each
 * location name's coordinates, and the property events are coloured by. Within the server's 50: first each
 * field's first and standard names (what most notes use), then the property coloured by, then the names
 * between, a rank at a time.
 * @param colorBy - the Calendars note's `Color By`; null when events aren't coloured by a property
 * → GOTCHA: the server sends ONLY the properties named in `props` (SubscriptionSpec in packages/protocol);
 *   leaving `props` out sends none, not all. Every event then read as having no `Start`.
 */
fun eventProps(names: PropertyNames, colorBy: String? = null): List<String> {
    val out = ArrayList<String>()
    val add = { name: String -> if (out.size < MAX_PROPS && out.none { it.equals(name, ignoreCase = true) }) out.add(name) }
    val addName = { field: Field, name: String ->
        add(name)
        if (field == Field.LOCATION && coordinatesOf(name).length <= MAX_PROP_LENGTH) add(coordinatesOf(name))
    }
    for (field in Field.entries) askable(names, field).firstOrNull()?.let { addName(field, it) }
    for (field in Field.entries) addName(field, field.standard)
    colorBy?.takeIf { it.length <= MAX_PROP_LENGTH }?.let(add)
    val longest = Field.entries.maxOf { askable(names, it).size }
    for (rank in 1 until longest) for (field in Field.entries) askable(names, field).getOrNull(rank)?.let { addName(field, it) }
    return out
}

/**
 * @description Which properties hold a note's location, for the server's linked locations (`[[Work]]` →
 * the place Work names); null when it's only the standard `Location`, so the spec stays as before.
 * Servers before 0.1.22 ignore it and read `Location`.
 */
fun locationProps(names: PropertyNames): List<String>? {
    val list = askable(names, Field.LOCATION).take(MAX_LOCATION_PROPS)
    return if (list == listOf(PROP.LOCATION)) null else list
}

/**
 * @description The calendar subscription: the calendar properties, with text, in the phone's zone so
 * `today()` is the phone's today.
 * @param folders - the calendar's folders
 * @param names - the vault's property lists (`propertyNames(settings.propertyNames)`)
 * @param zone - the phone's IANA zone, such as `Europe/Copenhagen`
 * @param colorBy - the Calendars note's `Color By` (`settings.colorBy`), asked for too
 */
fun calendarSpec(folders: List<String>, names: PropertyNames, zone: String, colorBy: String? = null): JSONObject {
    val spec = JSONObject().put("id", CALENDAR_SUB).put("filter", calendarFilter(folders, names)).put("props", JSONArray(eventProps(names, colorBy))).put("text", true)
    locationProps(names)?.let { spec.put("locationProps", JSONArray(it)) }
    return withZone(spec, zone)
}

/** @description The Calendars note subscription (properties only). */
fun calendarsSpec(zone: String): JSONObject =
    withZone(JSONObject().put("id", CALENDARS_SUB).put("filter", "file.path == ${filterString(CALENDARS_PATH)}").put("props", JSONArray(SETTINGS_PROPS)), zone)

/** The properties the calendar subscription asks for when the vault lists nothing: the standard names. */
val EVENT_PROPS = eventProps(DEFAULT_NAMES)

/**
 * The Calendars note's properties: its settings, and the old `Calendars` list, whose first calendar a vault
 * set up before named calendars were dropped reads its defaults from (calendars.ts → the GOTCHA).
 */
val SETTINGS_PROPS = listOf(
    SETTINGS_PROP.FOLDERS,
    SETTINGS_PROP.NEW_EVENTS_FOLDER,
    SETTINGS_PROP.INK_FOLDER,
    SETTINGS_PROP.DEFAULT_REMINDERS,
    SETTINGS_PROP.DEFAULT_ALL_DAY_REMINDERS,
    SETTINGS_PROP.DEFAULT_COLOR,
    SETTINGS_PROP.COLOR_BY,
    SETTINGS_PROP.PROPERTY_NAMES,
    SETTINGS_PROP.LEGACY_CALENDARS,
)

/** The zone ids the server's schema accepts (`zone` in SubscriptionSchema). */
private val ZONE_ID = Regex("^[A-Za-z0-9_+\\-/]{1,64}$")

/**
 * @description A spec with the phone's zone: its IANA id when the server accepts it, else (a custom
 * offset id such as `GMT+05:30`) the current offset in minutes, so the spec is never refused.
 */
fun withZone(spec: JSONObject, zone: String): JSONObject {
    if (ZONE_ID.matches(zone)) return spec.put("zone", zone)
    val offset = java.time.ZoneId.of(zone).rules.getOffset(java.time.Instant.now()).totalSeconds / 60
    return spec.put("zoneOffset", offset)
}

/**
 * @description A Note widget's subscription: one note by path, with its text.
 * @param fileId - the note's id (names the subscription, so the same note on two widgets is fetched once)
 * @param path - where the note is now
 */
fun noteSpec(fileId: String, path: String, zone: String): JSONObject =
    withZone(JSONObject().put("id", noteSubId(fileId)).put("filter", "file.path == ${filterString(path)}").put("text", true), zone)

/**
 * @description A Note widget subscription's id: `n-` and a hash of the file id, because ids are at most 64
 * characters and a file id may already be 64.
 */
fun noteSubId(fileId: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(fileId.toByteArray(Charsets.UTF_8))
    return "n-" + Base64.getUrlEncoder().withoutPadding().encodeToString(digest).take(24)
}

/**
 * @description Whether two specs ask the same question (so the stored answer still stands); `id` included.
 * Compared field by field, because JSON text order isn't stable.
 */
fun sameSpec(a: JSONObject?, b: JSONObject): Boolean {
    a ?: return false
    val keys = a.keys().asSequence().toSet() + b.keys().asSequence().toSet()
    return keys.all { a.opt(it)?.toString() == b.opt(it)?.toString() }
}
