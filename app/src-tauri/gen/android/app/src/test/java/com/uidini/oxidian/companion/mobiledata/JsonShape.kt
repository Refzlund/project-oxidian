package com.uidini.oxidian.companion.mobiledata

import com.uidini.oxidian.companion.core.plain
import org.json.JSONObject

/**
 * @description A JSON object as plain maps with every number a Long, so two objects compare by content whatever
 * number types org.json chose (25000000 parsed is an Int, written from a Long is a Long). `JSONObject.similar` isn't on
 * the compile classpath: Android's stub lacks it.
 */
fun shape(json: JSONObject): Any? = canon(plain(json))

/** @description `shape`'s recursion: maps and lists walked, numbers widened. */
private fun canon(value: Any?): Any? = when (value) {
    is Map<*, *> -> value.mapValues { canon(it.value) }
    is List<*> -> value.map(::canon)
    is Number -> value.toLong()
    else -> value
}
