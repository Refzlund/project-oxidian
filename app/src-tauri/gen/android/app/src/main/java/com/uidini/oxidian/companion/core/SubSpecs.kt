package com.uidini.oxidian.companion.core

import com.uidini.oxidian.calendar.DEFAULT_NAMES
import com.uidini.oxidian.calendar.Field
import com.uidini.oxidian.calendar.PROP
import com.uidini.oxidian.calendar.PropertyNames
import com.uidini.oxidian.calendar.SETTINGS_PROP
import com.uidini.oxidian.calendar.ViewSubscription
import com.uidini.oxidian.calendar.coordinatesOf
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Base64

/*
	──────────────────────────────
	   What the app subscribes to
	──────────────────────────────
	Standing questions, each answered by the server with every matching note:
	  • the calendar: notes in the Calendars note's `Calendar Folders`, from 400 days back, plus every
	    repeating event, with all their properties and their text (Ink notes are drawings in their text);
	  • the Calendars note itself (its settings, and the old `Calendars` list a vault set up before
	    named calendars were dropped still reads its defaults from);
	  • one per note shown on a Note widget, with its text;
	  • the bases, and one per Bases calendar view shown (see "A Bases calendar view" below);
	  • while the vault on this phone is linked (VaultLink.kt): the calendar and its views WITHOUT texts, and
	    the Ink notes with theirs (`inkSpec`).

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
 * @param text - with the notes' texts; false while the vault on this phone is linked (its texts are read there,
 *   the Ink notes' come with `inkSpec`)
 * @param textHash - without texts, each note's text fingerprint instead (`TEXT_HASH_KEY`, server 0.1.36+): tells
 *   whether the vault's copy is the server's, and makes an edit to a note's text alone a change
 */
fun calendarSpec(folders: List<String>, names: PropertyNames, zone: String, colorBy: String? = null, text: Boolean = true, textHash: Boolean = false): JSONObject {
    val spec = JSONObject().put("id", CALENDAR_SUB).put("filter", calendarFilter(folders, names)).put("props", JSONArray(eventProps(names, colorBy)))
    withText(spec, text, textHash)
    locationProps(names)?.let { spec.put("locationProps", JSONArray(it)) }
    return withZone(spec, zone)
}

/**
 * @description Asks for the notes' texts, or (without them) their fingerprints, or neither (changing `spec`).
 * @param text - the texts
 * @param textHash - without texts, `TEXT_HASH_KEY` (server 0.1.36+; older servers drop the key and send none)
 */
private fun withText(spec: JSONObject, text: Boolean, textHash: Boolean): JSONObject {
    if (text) spec.put("text", true) else if (textHash) spec.put(TEXT_HASH_KEY, true)
    return spec
}

/** The Ink notes subscription's id (only while the vault on this phone is linked). */
const val INK_SUB = "ink"

/**
 * @description The Ink notes subscription, while the vault on this phone is linked: every Ink note (any listed Ink
 * name set) starting at most 400 days back, anywhere a calendar or view may show it, with no properties (the
 * calendar and view subscriptions bring those). Asked at all so a drawing changed elsewhere, or by this phone's own
 * `ink` command, reaches the widgets while Obsidian on the phone is closed (VaultLink.kt).
 * @param names - the vault's property lists
 * @param zone - the phone's IANA zone
 * @param hashes - the server sends text fingerprints (0.1.36+): each note's `textHash` rather than its text (the
 *   vault's copy is read, the server's text fetched only for a note it doesn't match); else the texts, kept only
 *   where the vault's copy differs
 * @example inkSpec(DEFAULT_NAMES, "Europe/Copenhagen").getString("filter") == "(Ink) && (Start >= today() - \"400d\")"
 */
fun inkSpec(names: PropertyNames, zone: String, hashes: Boolean = false): JSONObject {
    val build = { inks: List<String>, starts: List<String> ->
        "(${inks.joinToString(" || ", transform = ::filterProp)}) && (${starts.joinToString(" || ") { "${filterProp(it)} >= today() - \"400d\"" }})"
    }
    val ends = { f: Field -> askable(names, f).let { l -> listOfNotNull(l.firstOrNull(), f.standard).distinct() } }
    val full = build(askable(names, Field.INK).ifEmpty { listOf(Field.INK.standard) }, askable(names, Field.START).ifEmpty { listOf(Field.START.standard) })
    // → GOTCHA: as `calendarFilter`: a filter over 4000 characters is refused, so very long lists keep their ends.
    val filter = if (full.length <= MAX_FILTER_LENGTH) full else build(ends(Field.INK), ends(Field.START))
    return withZone(withText(JSONObject().put("id", INK_SUB).put("filter", filter), !hashes, hashes), zone)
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
 * @description A Note widget's subscription: one note by path, with its text (while the vault on this phone is
 * linked, kept only where the vault's copy differs: VaultLink.kt).
 * @param fileId - the note's id (names the subscription, so the same note on two widgets is fetched once)
 * @param path - where the note is now
 * @param hashes - linked, and the server sends text fingerprints: its `textHash` instead of its text (`inkSpec`)
 */
fun noteSpec(fileId: String, path: String, zone: String, hashes: Boolean = false): JSONObject =
    withZone(withText(JSONObject().put("id", noteSubId(fileId)).put("filter", "file.path == ${filterString(path)}"), !hashes, hashes), zone)

/**
 * @description A Note widget subscription's id: `n-` and a hash of the file id, because ids are at most 64
 * characters and a file id may already be 64.
 */
fun noteSubId(fileId: String): String = hashedId(NOTE_SUB_PREFIX, fileId)

/** A Note widget subscription's id starts with this. */
const val NOTE_SUB_PREFIX = "n-"

/** The id of the subscription that fetches notes' texts and is dropped at once (`noteTextsSpec`). */
const val NOTE_TEXT_SUB = "note-text"

/**
 * @description Some notes' texts, while the vault on this phone is linked and doesn't hold them as the server does
 * (the event page's note, the Ink and Note widget notes whose fingerprint the vault's copy doesn't match): registered,
 * answered and dropped at once (`Core.serverTexts`). One id for all, so a drop that fails leaves at most one behind.
 * @param paths - where the notes are: one batch of `textBatches`
 */
fun noteTextsSpec(paths: List<String>, zone: String): JSONObject =
    withZone(JSONObject().put("id", NOTE_TEXT_SUB).put("filter", paths.joinToString(" || ") { "file.path == ${filterString(it)}" }).put("text", true), zone)

/**
 * @description Paths in batches whose `noteTextsSpec` filter fits the server's 4000 characters, in order; a path too
 * long to fit alone is left out (its text is then not fetched).
 */
fun textBatches(paths: List<String>): List<List<String>> {
    val out = ArrayList<List<String>>()
    var batch = ArrayList<String>()
    var length = 0
    for (path in paths.distinct()) {
        val leaf = "file.path == ${filterString(path)}".length
        if (leaf > MAX_FILTER_LENGTH) continue
        val added = if (batch.isEmpty()) leaf else length + 4 + leaf
        if (added > MAX_FILTER_LENGTH) {
            out.add(batch)
            batch = ArrayList()
            length = leaf
        } else {
            length = added
        }
        batch.add(path)
    }
    if (batch.isNotEmpty()) out.add(batch)
    return out
}

/** @description A subscription id: `prefix` and the first 24 characters of `key`'s SHA-256, base64url. */
private fun hashedId(prefix: String, key: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(key.toByteArray(Charsets.UTF_8))
    return prefix + Base64.getUrlEncoder().withoutPadding().encodeToString(digest).take(24)
}

/**
 * @description Whether two specs ask the same question (so the stored answer still stands); `id` included.
 * Compared by value, nested objects too, because JSON key order isn't stable (a view's filter is an object
 * read back from disk). Numbers compare as written (`5` and `5L` alike); list order counts.
 */
fun sameSpec(a: JSONObject?, b: JSONObject): Boolean {
    a ?: return false
    return comparable(a) == comparable(b)
}

/** @description A JSON value with objects as maps (key order ignored by `==`) and numbers as their text. */
private fun comparable(value: Any?): Any? = when (value) {
    null, JSONObject.NULL -> null
    is JSONObject -> value.keys().asSequence().associateWith { comparable(value.opt(it)) }
    is JSONArray -> List(value.length()) { comparable(value.opt(it)) }
    is Number -> value.toString()
    else -> value
}

/*
	──────────────────────────────
	   A Bases calendar view
	──────────────────────────────
	The phone shows a calendar view of a `.base` file (Prefs.calendar): it asks for every base it can see
	(`bases`: each base's YAML as JSON), then one subscription per view it shows, the chosen one and each
	view it brings in (`v-` and a hash). Views.kt (the calendar module) says what a view asks for.

	→ KEY: the server field names of the views protocol live here only: `lenient` on a spec (a filter part
	  the server can't run is skipped rather than refusing the whole subscription) and `skipped` on its
	  answer (those parts, as text; on EVERY answer to a lenient subscription, empty when nothing was
	  skipped). A server before views ignores `lenient`, answers without `skipped` and sends the bases with
	  no properties; the phone then shows the Calendar Folders (CalendarViews.resolve).
	→ Always lenient: a strict subscription is refused (400) for a file field the server doesn't know.
	→ The server reads an old base's properties on the first page of any subscription answer (POST, GET or
	  `since`), 20 bases per answer, so a phone registered against an older server catches up after the
	  server is updated.
	→ The bases subscription is lenient too: lenient reads a file's extension in lower case, as Obsidian
	  does, so `X.BASE` is found as well. Its one leaf is answered exactly, so its `skipped` stays empty.
	→ Server 0.1.36+: a view's spec names its `base`, so the base's formulas and `this` work in its filter, and
	  each `formula.X` it lists in `props` (what the view's Sort, rules, Colour by and Properties read) comes
	  back in every item's properties, null where the server can't work it out as Obsidian would (then named in
	  `skipped`). An older server drops `base`, answers no `formula.X`, and the view warns as before
	  (CalendarViews.resolve).
*/

/** The bases subscription's id. */
const val BASES_SUB = "bases"

/** A view subscription's id starts with this. */
const val VIEW_SUB_PREFIX = "v-"

/** The spec key asking the server to skip filter parts it can't run (a superset of the notes). */
const val LENIENT_KEY = "lenient"

/** The spec key naming a lenient subscription's `.base` file (server 0.1.36+): its formulas, and `this`. */
const val BASE_KEY = "base"

/** The spec key asking for each note's text fingerprint, and the item key holding it (server 0.1.36+). */
const val TEXT_HASH_KEY = "textHash"

/** The answer key listing the filter parts the server skipped, as text. */
const val SKIPPED_KEY = "skipped"

/**
 * The answer key (and stored record key) saying how many of the notes a lenient subscription matched the server
 * couldn't read yet, or read with an older reader, so they may be matched wrongly: recomputed on every answer; absent
 * or 0 for none. Newer servers send it instead of listing the properties of such notes in `skipped`.
 */
const val UNREAD_KEY = "unread"

/** The base properties the bases subscription asks for. */
val BASE_PROPS = listOf("filters", "views")

/** @description The bases subscription: every `.base` file the phone can see, with its filters and views. */
fun basesSpec(zone: String): JSONObject =
    withZone(
        JSONObject().put("id", BASES_SUB).put("filter", "file.ext == \"base\"").put("props", JSONArray(BASE_PROPS))
            .put(LENIENT_KEY, true),
        zone
    )

/**
 * @description A view subscription's id: `v-` and a hash of `base#view` (ids are at most 64 characters).
 * @param base - the `.base` file's path
 * @param view - the view's name
 */
fun viewSubId(base: String, view: String): String = hashedId(VIEW_SUB_PREFIX, "$base#$view")

/**
 * @description A view's date window, as the calendar's: a start (under any of the view's start names) at
 * most 400 days back, or a repeat (under any of its repeat names).
 * @param names - the view's property lists
 */
fun viewWindow(names: PropertyNames): String {
    val matches = askable(names, Field.START).map { "${filterProp(it)} >= today() - \"400d\"" } + askable(names, Field.REPEAT).map(::filterProp)
    return matches.joinToString(" || ")
}

/** The properties a view subscription asks for, and those the server's limits leave out. */
data class ViewProps(
    /** At most 50, most needed first. */
    val asked: List<String>,
    /** Left out: past the 50, or a name longer than the server takes (200 characters); empty when none. */
    val cut: List<String>,
)

/**
 * @description The properties a view asks the server for, ranked as `eventProps` ranks the calendar's, so the
 * server's 50 keep what most notes use: each field's first and standard names (a location with its
 * coordinates), then what the view's "Stop at", rules, Colour by and Sort read (formulas included), then the
 * fields' other names in the view's order, and last the properties only its chosen Properties show (`shown`):
 * a cut field name loses events (a note dated by the vault's second Start name drops out), a cut column only a
 * row on the event's page.
 * @param sub - what the view asks for (`viewSubscription`); its `props` are the whole list
 */
fun viewProps(sub: ViewSubscription): ViewProps {
    val ranked = ArrayList<String>()
    val add = { name: String -> if (ranked.none { it.equals(name, ignoreCase = true) }) ranked.add(name) }
    val addName = { field: Field, name: String ->
        add(name)
        if (field == Field.LOCATION) add(coordinatesOf(name))
    }
    for (field in Field.entries) sub.names[field].orEmpty().firstOrNull()?.let { addName(field, it) }
    for (field in Field.entries) addName(field, field.standard)
    val names = Field.entries.flatMap { field -> sub.names[field].orEmpty().flatMap { if (field == Field.LOCATION) listOf(it, coordinatesOf(it)) else listOf(it) } }
        .map { it.lowercase() }.toSet()
    val shown = sub.shown.map { it.lowercase() }.toSet()
    for (prop in sub.props) if (prop.lowercase() !in names && prop.lowercase() !in shown) add(prop)
    for (prop in sub.props) if (prop.lowercase() !in shown) add(prop)
    for (prop in sub.props) add(prop)
    val fits = ranked.filter { it.length <= MAX_PROP_LENGTH }
    return ViewProps(fits.take(MAX_PROPS), ranked.filter { it.length > MAX_PROP_LENGTH } + fits.drop(MAX_PROPS))
}

/**
 * @description One calendar view as a subscription: its base's and its own filters, Markdown notes only, and
 * the date window (left out when the view repeats every entry: birthdays start decades ago; and when it has a
 * Limit: Obsidian limits ALL its results, so the phone needs all of them to keep the same ones), the properties
 * its entries are read with (the server's first 50), lenient, in the phone's zone.
 * @param base - the `.base` file's path
 * @param view - the view's name
 * @param sub - what the view asks for (`viewSubscription`)
 * @param main - the view the phone shows (its notes come with their text: Ink notes are drawings in it); false
 *   for a brought-in calendar
 * @param zone - the phone's IANA zone
 * @param text - false while the vault on this phone is linked: the main view's notes come without texts too
 * @param textHash - each note's text fingerprint instead, where no text is asked (`calendarSpec`)
 * → KEY: it names its `base` (server 0.1.36+): the base's formulas then work in the filter and come back as
 *   `formula.X` properties (Views.kt `answeredValue`), and `this` is the base. Older servers drop the key.
 * → NOTE: a view naming more than the server's 50 properties asks for the ones that matter most (`viewProps`);
 *   the snapshot names the rest in a warning line.
 */
fun viewSpec(base: String, view: String, sub: ViewSubscription, main: Boolean, zone: String, text: Boolean = true, textHash: Boolean = false): JSONObject {
    val parts = JSONArray()
    for (part in sub.filter["and"].orEmpty()) parts.put(jsonValue(part))
    parts.put("file.ext == \"md\"")
    if (!sub.repeatsAll && sub.limit == null) parts.put(viewWindow(sub.names))
    val props = viewProps(sub).asked
    val spec = JSONObject()
        .put("id", viewSubId(base, view))
        .put("filter", JSONObject().put("and", parts))
        .put("props", JSONArray(props))
        .put(LENIENT_KEY, true)
        .put(BASE_KEY, base)
    withText(spec, main && text, textHash)
    locationProps(sub.names)?.let { spec.put("locationProps", JSONArray(it)) }
    return withZone(spec, zone)
}
