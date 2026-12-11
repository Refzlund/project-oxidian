/*
    ──────────────────────────────
         Reading note properties
    ──────────────────────────────
    Mirrors `prop` and `listOf` in packages/calendar/src/event.ts — change one,
    change both.

    The server sends a note's frontmatter already parsed, as JSON; these turn that
    JSON into the plain values the rest of the engine reads: String, Long, Double,
    Boolean, null, List<Any?> and Map<String, Any?>.

    → GOTCHA: key ORDER decides which of two differently-capitalised keys wins.
      Android's org.json keeps the file's order; the desktop org.json jar used by
      the tests does not. It only matters for a note that writes both `Start` and
      `start`.
*/
package com.uidini.oxidian.calendar

import org.json.JSONArray
import org.json.JSONObject
import java.math.BigDecimal
import java.math.BigInteger
import java.util.Locale

/** Property lookups with Obsidian's rules. */
object Props {
    /**
     * Finds a property regardless of capitals, as Obsidian does.
     *
     * @param name - the property name; an exact match wins over a differently-capitalised one
     * @returns the value; null both when the property is missing and when it is empty
     */
    fun get(props: Map<String, Any?>, name: String): Any? {
        if (props.containsKey(name)) return props[name]
        return props[keyOf(props, name)]
    }

    /**
     * The key a property is stored under, ignoring capitals.
     *
     * @returns the first key, in the map's order, equal to `name` ignoring capitals; null when
     *   the property is missing (a key holding null still counts as present)
     */
    fun keyOf(props: Map<String, Any?>, name: String): String? {
        val lower = name.lowercase(Locale.ROOT)
        return props.keys.firstOrNull { it.lowercase(Locale.ROOT) == lower }
    }

    /**
     * A property as a list of non-empty, trimmed strings: a lone value becomes one item,
     * null items are dropped, numbers and booleans are written as JavaScript writes them.
     */
    fun list(value: Any?): List<String> {
        if (value == null) return emptyList()
        val items = if (value is List<*>) value else listOf(value)
        return items.filterNotNull().map { jsTrim(jsString(it)) }.filter { it.isNotEmpty() }
    }
}

/**
 * Parses a JSON object of properties, as the server sends them.
 *
 * @throws org.json.JSONException when `json` isn't a JSON object
 */
fun propsFromJson(json: String): Map<String, Any?> = propsFromJsonObject(JSONObject(json))

/**
 * Converts an org.json object into plain property values, keeping its key order.
 */
fun propsFromJsonObject(obj: JSONObject): Map<String, Any?> {
    val out = LinkedHashMap<String, Any?>()
    val keys = obj.keys()
    while (keys.hasNext()) {
        val key = keys.next()
        out[key] = plain(obj.opt(key))
    }
    return out
}

/** One JSON value as a plain value. Numbers become Long when whole and Double otherwise, as JavaScript holds them. */
private fun plain(value: Any?): Any? = when (value) {
    null, JSONObject.NULL -> null
    is JSONObject -> propsFromJsonObject(value)
    is JSONArray -> (0 until value.length()).map { plain(value.opt(it)) }
    is Int, is Long, is Short, is Byte -> (value as Number).toLong()
    is BigInteger -> if (value.bitLength() < 64) value.toLong() else value.toDouble()
    is BigDecimal -> wholeOrDouble(value.toDouble())
    is Double -> wholeOrDouble(value)
    is Float -> wholeOrDouble(value.toDouble())
    else -> value
}

private fun wholeOrDouble(value: Double): Any =
    if (value == Math.rint(value) && !value.isInfinite() && Math.abs(value) < 9.007199254740992E15) value.toLong() else value
