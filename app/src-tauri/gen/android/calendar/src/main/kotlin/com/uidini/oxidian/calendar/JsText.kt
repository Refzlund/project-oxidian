/*
    ──────────────────────────────
          JavaScript text rules
    ──────────────────────────────
    The TypeScript engine (packages/calendar/src) reads text with JavaScript's
    `trim()`, `\s`, `.` and `String(value)`. Java's versions differ (`\s` is
    ASCII-only, `trim()` skips U+FEFF, `.` refuses U+0085), so this port spells
    JavaScript's sets out and every other file uses these instead.

    → GOTCHA: never use Kotlin's `trim()` or a bare `\s` in this module.
    → Every regex here is used with `matchEntire`, never `^…$`: Java's `$`
      also matches before a final line terminator, JavaScript's does not.
*/
package com.uidini.oxidian.calendar

import java.math.BigDecimal

/** JavaScript's `\s` set (WhiteSpace + LineTerminator), as a regex character-class body. */
private const val WS_CHARS = "\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF"

/** JavaScript's `\s`. */
internal const val WS = "[$WS_CHARS]"

/** JavaScript's `\S`. */
internal const val NON_WS = "[^$WS_CHARS]"

/** JavaScript's `.` without the `s` flag: anything but a line terminator. */
internal const val ANY = "[^\\n\\r\\u2028\\u2029]"

private val WS_RUN = Regex("$WS+")
private val EDGE_WS = Regex("^$WS+|$WS+\\z")

/** JavaScript's `String.prototype.trim`. */
internal fun jsTrim(text: String): String = text.replace(EDGE_WS, "")

/** `text.trim().replace(/\s+/g, ' ')`: trims and collapses every whitespace run to one space. */
internal fun collapseSpaces(text: String): String = jsTrim(text).replace(WS_RUN, " ")

/**
 * JavaScript's `String(value)` for a property value as decoded from JSON.
 *
 * @param value - a String, Long, Double, Boolean, null, List or Map
 * @returns the text JavaScript would show: lists join with ",", maps read "[object Object]"
 */
internal fun jsString(value: Any?): String = when (value) {
    null -> "null"
    is String -> value
    is Double -> jsNumber(value)
    is Float -> jsNumber(value.toDouble())
    is Number -> value.toString()
    is List<*> -> value.joinToString(",") { if (it == null) "" else jsString(it) }
    is Map<*, *> -> "[object Object]"
    else -> value.toString()
}

/**
 * JavaScript's `Number.prototype.toString()` for a double: integral values print with no
 * fraction, and values outside 1e-6 to 1e21 print in `1e+21` form.
 *
 * → NOTE: digits come from Java's `Double.toString`, which before JDK 19 is not always the
 *   shortest round-trip form JavaScript prints; only absurd property values can tell.
 */
internal fun jsNumber(value: Double): String {
    if (value.isNaN()) return "NaN"
    if (value.isInfinite()) return if (value > 0) "Infinity" else "-Infinity"
    if (value == 0.0) return "0"

    val exact = BigDecimal(value.toString()).stripTrailingZeros()
    val magnitude = Math.abs(value)
    if (magnitude >= 1e-6 && magnitude < 1e21) return exact.toPlainString()

    val digits = exact.unscaledValue().abs().toString()
    val exponent = exact.precision() - exact.scale() - 1
    val mantissa = if (digits.length == 1) digits else "${digits[0]}.${digits.substring(1)}"
    val sign = if (value < 0) "-" else ""
    return "$sign${mantissa}e${if (exponent >= 0) "+" else "-"}${Math.abs(exponent)}"
}

/**
 * Reads a run of ASCII digits as JavaScript's `Number(...)` would for range checks.
 *
 * @returns the value, or [Long.MAX_VALUE] when it is too long for a Long (always out of range)
 */
internal fun digitsValue(digits: String): Long = digits.toLongOrNull() ?: Long.MAX_VALUE
