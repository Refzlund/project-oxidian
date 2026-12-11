package com.uidini.oxidian.companion.ink

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The Kotlin outline must be the TypeScript's. `ink-vectors.json` holds `inkPath`'s output for a set of
 * strokes, made by packages/drawing itself:
 *
 *   cd packages/drawing && bun -e 'import { inkPath } from "./src/ink"; …' > …/ink-vectors.json   (2026-12-11; remade the same day when thin pens were scaled up for perfect-freehand)
 *
 * Remade again on 2026-12-11 by reading this file and writing every `path` from `inkPath(points, o)`: the
 * first nine came out byte-identical, and three were added — a pen of 20 (outlined unscaled, the
 * `scale == 1` branch), a stroke being drawn (`complete: false`, read below), and a pen of 0 (no ink).
 * → With streamline 0, `complete` only decides whether the last point is taken exactly or by a lerp
 *   to it, so the being-drawn path matches the finished one to two decimals; its vector grades that
 *   the `complete = false` path runs and agrees, not that it differs.
 *
 * Numbers are compared to within 0.011 (they're printed to 2 decimals; the JVM's `hypot` may differ from
 * V8's in the last bit, which can flip a rounding).
 */
class InkPathTest {
    private val vectors = JSONArray(javaClass.classLoader!!.getResource("ink-vectors.json")!!.readText())

    private fun numbers(path: String): List<Double> = Regex("-?\\d+(?:\\.\\d+)?").findAll(path).map { it.value.toDouble() }.toList()
    private fun commands(path: String): String = path.replace(Regex("[-\\d.,]+"), "#")

    @Test
    fun matchesTheTypeScriptOutline() {
        for (i in 0 until vectors.length()) {
            val v = vectors.getJSONObject(i)
            val name = v.getString("name")
            val pointsJson = v.getJSONArray("points")
            val points = (0 until pointsJson.length()).map { p ->
                val a = pointsJson.getJSONArray(p)
                DoubleArray(a.length()) { a.getDouble(it) }
            }
            val o = v.getJSONObject("o")
            val widthBy = o.getJSONArray("widthBy").let { a -> (0 until a.length()).map { a.getString(it) } }
            val actual = inkPath(points, InkOptions(o.getDouble("size"), widthBy, o.getString("brush"), o.getString("seed"), o.optBoolean("complete", true)))
            val expected = v.getString("path")
            assertEquals("$name: shape of the path", commands(expected), commands(actual))
            val e = numbers(expected)
            val a = numbers(actual)
            assertEquals("$name: number count", e.size, a.size)
            for (k in e.indices) assertTrue("$name: number $k is ${a[k]}, expected ${e[k]}", Math.abs(e[k] - a[k]) <= 0.011)
        }
    }

    @Test
    fun anEmptyStrokeHasNoOutline() {
        assertEquals("", inkPath(emptyList(), InkOptions(2.0, listOf("pressure"), "clean", "x")))
    }
}
