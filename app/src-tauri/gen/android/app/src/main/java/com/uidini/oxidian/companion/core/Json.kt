package com.uidini.oxidian.companion.core

import org.json.JSONArray
import org.json.JSONObject

/*
	──────────────────────────────
	        JSON helpers
	──────────────────────────────
	Everything on disk, on the wire and over the bridge is JSON through Android's org.json, so values
	from the server pass through untouched (a property is whatever YAML made it).

	→ GOTCHA: org.json reads a JSON `null` as `JSONObject.NULL`, never Kotlin `null`. Every reader here
	  turns it into `null`, so no caller has to remember.
*/

/**
 * @description A JSON value as plain Kotlin: objects as `Map<String, Any?>`, arrays as `List<Any?>`,
 * `JSONObject.NULL` as null; strings, numbers and booleans as they are.
 * @param value - anything org.json hands out
 */
fun plain(value: Any?): Any? = when (value) {
    null, JSONObject.NULL -> null
    is JSONObject -> value.keys().asSequence().associateWith { plain(value.opt(it)) }
    is JSONArray -> List(value.length()) { plain(value.opt(it)) }
    else -> value
}

/**
 * @description A plain Kotlin value as something org.json writes: maps and lists become JSON objects and
 * arrays, null becomes `JSONObject.NULL`.
 * @param value - a value built from maps, lists, strings, numbers, booleans and null
 */
fun jsonValue(value: Any?): Any = when (value) {
    null -> JSONObject.NULL
    is JSONObject, is JSONArray -> value
    is Map<*, *> -> JSONObject().also { obj -> value.forEach { (k, v) -> obj.put(k.toString(), jsonValue(v)) } }
    is Iterable<*> -> JSONArray().also { arr -> value.forEach { arr.put(jsonValue(it)) } }
    is Array<*> -> JSONArray().also { arr -> value.forEach { arr.put(jsonValue(it)) } }
    else -> value
}

/** @description A string field, or null when it's missing, `null` or not a string. */
fun JSONObject.str(key: String): String? = (opt(key) as? String)

/** @description A number field as a Long, or null when it's missing or not a number. */
fun JSONObject.long(key: String): Long? = (opt(key) as? Number)?.toLong()

/** @description A string-list field; anything not a string inside it is skipped. */
fun JSONObject.strings(key: String): List<String> {
    val arr = optJSONArray(key) ?: return emptyList()
    return List(arr.length()) { arr.opt(it) as? String }.filterNotNull()
}

/** @description A JSON array of strings. */
fun jsonStrings(values: Iterable<String>): JSONArray = JSONArray().also { arr -> values.forEach { arr.put(it) } }

/** @description A deep copy of a JSON object (org.json has no clone). */
fun JSONObject.copy(): JSONObject = JSONObject(toString())
