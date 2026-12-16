/*
    ──────────────────────────────
       Which properties are read
    ──────────────────────────────
    Mirrors packages/calendar/src/property-names.ts — change one, change both. Both
    pass packages/calendar/examples/property-names.json.

    Every calendar field (Start, End, Repeat, …) is read from a LIST of property
    names, first one a note has wins: one vault says `Start`, another `Start Date`.
    The vault's lists live in the Calendars note (`Property Names`).

    → KEY: readers never see the note's own names. [canonical] copies a note's
      properties under the standard names ([PROP]) at the door, so [readEvent] and
      every reader after it stay as they are.
    → KEY: the standard name is always the LAST fallback, listed or not, so notes
      made elsewhere (handwriting notes, notes from before the lists changed) still read.
    → `Location Coordinates` follows `Location`: a note keeping its place in `Place`
      keeps the coordinates in `Place Coordinates`.
    → NOTE: the phone writes nothing in Kotlin: its edits come from the app's screens
      already in the note's own names, so only the reading half and [noteKey] are ported.
*/
package com.uidini.oxidian.calendar

import java.util.Locale

/**
 * A calendar field: one property of [PROP], named by `key` as in the TypeScript engine's
 * `keyof typeof PROP` (the keys `Property Names` overrides and the example table use).
 */
enum class Field(
    /** The engine's field name, such as `start` or `repeatOf`. */
    val key: String,
    /** The standard property name, such as `Start`. */
    val standard: String,
) {
    START("start", PROP.START),
    END("end", PROP.END),
    TITLE("title", PROP.TITLE),
    REPEAT("repeat", PROP.REPEAT),
    UNTIL("until", PROP.UNTIL),
    PAUSES("pauses", PROP.PAUSES),
    CHANGES("changes", PROP.CHANGES),
    REPEAT_OF("repeatOf", PROP.REPEAT_OF),
    REMINDERS("reminders", PROP.REMINDERS),
    LOCATION("location", PROP.LOCATION),
    COLOR("color", PROP.COLOR),
    ZONE("zone", PROP.ZONE),
    INK("ink", PROP.INK),
    DEADLINE("deadline", PROP.DEADLINE),
    DONE("done", PROP.DONE);

    companion object {
        /** @return the field with this engine name (`start`), or null */
        fun ofKey(key: String): Field? = entries.firstOrNull { it.key == key }
    }
}

/** For each field, the property names to read it from, first match wins; every field has a list. */
typealias PropertyNames = Map<Field, List<String>>

/** The lists when nothing is configured: each field read from its standard name only. */
val DEFAULT_NAMES: PropertyNames = Field.entries.associateWith { listOf(it.standard) }

/** The coordinates property that goes with a location property (`Place` → `Place Coordinates`). */
fun coordinatesOf(locationKey: String): String = "${jsTrim(locationKey)} Coordinates"

private fun lower(text: String) = text.lowercase(Locale.ROOT)

/**
 * The lists to use: `overrides` where they name something, `base` elsewhere, each with the
 * standard name added last when missing (see the file header).
 *
 * @param overrides - per field, names to read in order; an empty or missing list keeps `base`'s
 * @param base - the lists overridden
 */
fun propertyNames(overrides: Map<Field, List<String>>?, base: PropertyNames = DEFAULT_NAMES): PropertyNames =
    Field.entries.associateWith { field ->
        val own = overrides?.get(field).orEmpty().map(::jsTrim).filter { it.isNotEmpty() }
        val list = own.ifEmpty { base[field].orEmpty() }
        val unique = ArrayList<String>()
        for (name in list + field.standard) if (unique.none { lower(it) == lower(name) }) unique.add(name)
        unique
    }

/** A note's properties under the standard names, and the note's own key for each field it has. */
data class Canonical(
    /** All the note's properties; each field's value under its standard name (its own keys removed). */
    val properties: Map<String, Any?>,
    /** The key the note uses for each field it has, as written in the note. */
    val keys: Map<Field, String>,
)

/** The note's actual key matching a name: the exact key first, else one equal ignoring capitals (as Obsidian matches). */
private fun keyFor(props: Map<String, Any?>, name: String): String? =
    if (props.containsKey(name)) name else Props.keyOf(props, name)

/**
 * Copies a note's properties so each field sits under its standard name (see the file header).
 * An empty value counts as present: a note with `Start Date:` blank and `Start` set reads blank,
 * as the first-listed name says.
 *
 * @param props - the note's properties as written
 * @param names - the lists in effect
 */
fun canonical(props: Map<String, Any?>, names: PropertyNames): Canonical {
    val out = LinkedHashMap(props)
    val keys = LinkedHashMap<Field, String>()
    val claimed = HashSet<String>()
    for (field in Field.entries) {
        val list = names[field].orEmpty()
        val key = list.firstNotNullOfOrNull { keyFor(props, it) }
        // Every key this field could come from leaves `out`, so a lower-priority alias is never read as another field.
        for (name in list) keyFor(props, name)?.let { if (it !in claimed) out.remove(it) }
        if (key == null) continue
        keys[field] = key
        claimed.add(key)
        out[field.standard] = props[key]
    }
    // The coordinates follow the location's key.
    val location = keys[Field.LOCATION]
    if (location != null && location != PROP.LOCATION) {
        val own = keyFor(props, coordinatesOf(location))
        // Remove both, THEN write: `own` can be the very key the standard one names (a location key that
        // differs only in capitals, `location`), and removing after writing lost the coordinates.
        keyFor(out, coordinatesOf(PROP.LOCATION))?.let(out::remove)
        if (own != null) {
            out.remove(own)
            out[coordinatesOf(PROP.LOCATION)] = props[own]
        }
    }
    return Canonical(out, keys)
}

/** The field a standard name stands for, and whether it is the location's coordinates; null for any other name. */
private fun fieldOf(standardName: String): Pair<Field, Boolean>? {
    val name = lower(standardName)
    Field.entries.firstOrNull { lower(it.standard) == name }?.let { return it to false }
    if (name == lower(coordinatesOf(PROP.LOCATION))) return Field.LOCATION to true
    return null
}

/**
 * The note's own name for a standard property name: the key the note already uses for that
 * field, else the list's first name. Names that aren't a calendar field pass through.
 *
 * @param standardName - a [PROP] name (or `Location Coordinates`), or any other property
 * @param keys - the note's own keys (from [canonical]); empty for a new note
 * @param names - the lists in effect
 */
fun noteKey(standardName: String, keys: Map<Field, String>, names: PropertyNames): String {
    val (field, coordinates) = fieldOf(standardName) ?: return standardName
    val base = keys[field] ?: names[field]?.firstOrNull() ?: field.standard
    return if (coordinates) coordinatesOf(base) else base
}

/**
 * Reads the Calendars note's `Property Names` items (`Start: Start, Start Date`, one per field)
 * into overrides. An item naming no known field, or no names, is skipped.
 */
fun parseNamesEntries(items: List<String>): Map<Field, List<String>> {
    val out = LinkedHashMap<Field, List<String>>()
    for (item in items) {
        val colon = item.indexOf(':')
        if (colon < 0) continue
        val (field, coordinates) = fieldOf(jsTrim(item.substring(0, colon))) ?: continue
        if (coordinates) continue
        val list = item.substring(colon + 1).split(',').map(::jsTrim).filter { it.isNotEmpty() }
        if (list.isNotEmpty()) out[field] = list
    }
    return out
}

/**
 * [readEvent] through the lists.
 *
 * @param props - the note's properties as written
 * @param noteName - the note's name (the title when there's no `Title`)
 * @param names - the lists in effect
 */
fun readEventIn(props: Map<String, Any?>, noteName: String, names: PropertyNames): CalEvent? =
    readEvent(canonical(props, names).properties, noteName)

/**
 * The `Property Names` value as `Field: names` lines, whatever shape YAML gave it (as `namesEntriesOf`
 * in property-names.ts). Written quoted it is a list of strings; typed by hand unquoted
 * (`- Start: Start, Start Date`) YAML reads each item as a one-key map, and a bare map is possible
 * too. All three mean the same.
 */
fun namesEntriesOf(value: Any?): List<String> {
    val out = ArrayList<String>()
    fun add(item: Any?) {
        when (item) {
            is Map<*, *> -> for ((k, v) in item) {
                val names = if (v is List<*>) v.joinToString(", ") { it?.toString() ?: "" } else v?.toString() ?: ""
                out.add("$k: $names")
            }
            is String -> out.add(item)
        }
    }
    if (value is List<*>) value.forEach(::add) else add(value)
    return out
}
