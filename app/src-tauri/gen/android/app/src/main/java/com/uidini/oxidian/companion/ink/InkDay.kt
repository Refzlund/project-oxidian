package com.uidini.oxidian.companion.ink

import org.json.JSONException
import org.json.JSONObject
import org.json.JSONTokener

/*
	──────────────────────────────
	     A day's handwriting, read
	──────────────────────────────
	An Ink note (`<Ink Folder>/<day>.md`) holds one `oxidian-drawing` block: a header line
	`{"version":1,"day":[100,H]}`, then one JSON element per line. The widgets only draw it, so only the
	pen strokes are read; everything else in the block is skipped. A port of the reading half of
	packages/drawing (`findDrawingBlocks`, `parseDrawing`, `parseInkDay`).
*/

/** One pen stroke, in day units (a day is 100 wide). */
data class InkStroke(
    val id: String,
    /** Where its points are measured from. */
    val x: Double,
    val y: Double,
    /** Points relative to (x, y): x, y, width 0–1, and 1 at a corner. */
    val points: List<DoubleArray>,
    /** Base thickness. */
    val size: Double,
    /** What its width follows (see `widthSourcesOf` in ink.ts). */
    val widthBy: List<String>,
    /** `clean`, `pencil` or `rough`. */
    val brush: String,
    /** A colour name (`red`), `#rrggbb`, optionally `/NN` percent; null = the default ink. */
    val color: String?,
    /** 0–1. */
    val opacity: Double,
    val highlighter: Boolean,
)

/** A day's handwriting: the shape of the day it was written in, and its strokes in drawing order. */
data class InkDay(
    /** The day's width and height in day units: `[100, height]`. */
    val width: Double,
    val height: Double,
    val strokes: List<InkStroke>,
)

/** The shape assumed when a note doesn't record one: a square day. */
private const val FALLBACK = 100.0

/**
 * @description The source of the first `oxidian-drawing` fenced block after the frontmatter, or null. A
 * port of `findDrawingBlocks` (only the first block is needed).
 * @param text - the whole note
 */
fun firstDrawingBlock(text: String): String? {
    var inFrontmatter = false
    var fence: Pair<String, String>? = null
    val body = StringBuilder()
    for ((index, line) in text.split('\n').withIndex()) {
        val content = line.removeSuffix("\r")
        if (index == 0 && content == "---") {
            inFrontmatter = true
            continue
        }
        if (inFrontmatter) {
            if (content == "---" || content == "...") inFrontmatter = false
            continue
        }
        val open = fence
        if (open != null) {
            val marker = open.first
            val close = Regex("^\\s{0,3}${if (marker[0] == '`') "`" else "~"}{${marker.length},}\\s*$")
            if (!close.matches(content)) {
                if (open.second == "oxidian-drawing") body.append(line).append('\n')
                continue
            }
            if (open.second == "oxidian-drawing") return body.toString().removeSuffix("\n")
            fence = null
            continue
        }
        val m = Regex("^\\s{0,3}(`{3,}|~{3,})\\s*([^\\s`]*)").find(content)
        if (m != null) fence = m.groupValues[1] to m.groupValues[2].lowercase()
    }
    return if (fence?.second == "oxidian-drawing") body.toString().removeSuffix("\n") else null
}

/**
 * @description Reads a day's handwriting from its note. Never throws: lines that don't parse are skipped,
 * and a note without a block is an empty square day.
 * @param text - the whole note, frontmatter included
 */
fun parseInkDay(text: String): InkDay {
    val source = firstDrawingBlock(text) ?: return InkDay(FALLBACK, FALLBACK, emptyList())
    var width = FALLBACK
    var height = FALLBACK
    var sawHeader = false
    val strokes = ArrayList<InkStroke>()
    val seen = HashSet<String>()
    fun take(value: Any?) {
        val o = value as? JSONObject ?: return
        val stroke = strokeOf(o) ?: return
        if (seen.add(stroke.id)) strokes.add(stroke)
    }
    for (raw in source.split('\n')) {
        val line = raw.trim()
        if (line.isEmpty()) continue
        val value = try {
            JSONTokener(line).nextValue()
        } catch (e: JSONException) {
            continue
        }
        val o = value as? JSONObject ?: continue
        if (o.opt("id") is String && o.opt("type") is String) {
            take(o)
        } else if (!sawHeader && o.has("version")) {
            sawHeader = true
            val day = o.optJSONArray("day")
            val w = (day?.opt(0) as? Number)?.toDouble()
            val h = (day?.opt(1) as? Number)?.toDouble()
            if (w != null && h != null && w.isFinite() && h.isFinite() && w > 0 && h > 0) {
                width = w
                height = h
            }
            o.optJSONArray("elements")?.let { arr -> for (i in 0 until arr.length()) take(arr.opt(i)) }
        }
    }
    return InkDay(width, height, strokes)
}

/** @description A stroke element, or null when the element isn't a stroke or is malformed. */
private fun strokeOf(o: JSONObject): InkStroke? {
    if (o.optString("type") != "stroke") return null
    val pointsJson = o.optJSONArray("points") ?: return null
    val points = (0 until pointsJson.length()).mapNotNull { i ->
        val p = pointsJson.optJSONArray(i) ?: return@mapNotNull null
        if (p.length() < 2) return@mapNotNull null
        DoubleArray(p.length()) { p.optDouble(it, 0.5) }.takeIf { it[0].isFinite() && it[1].isFinite() }
    }
    if (points.isEmpty()) return null
    val widthBy = o.optJSONArray("widthBy")?.let { arr -> (0 until arr.length()).map { arr.optString(it) } }
        ?: listOf(if (o.optBoolean("pressure")) "pressure" else "speed")
    return InkStroke(
        id = o.optString("id"),
        x = o.optDouble("x", 0.0).takeIf { it.isFinite() } ?: 0.0,
        y = o.optDouble("y", 0.0).takeIf { it.isFinite() } ?: 0.0,
        points = points,
        size = o.optDouble("size", 2.0).takeIf { it.isFinite() && it > 0 } ?: 2.0,
        widthBy = widthBy,
        brush = o.optString("brush", "clean").ifEmpty { "clean" },
        color = (o.opt("stroke") as? String),
        opacity = o.optDouble("opacity", 1.0).takeIf { it.isFinite() }?.coerceIn(0.0, 1.0) ?: 1.0,
        highlighter = o.optBoolean("highlighter"),
    )
}

/** Where a day's drawing lands in a box: scale, then offset (in the box's pixels). */
data class InkFit(val scale: Double, val dx: Double, val dy: Double)

/**
 * @description How to draw a day's handwriting into a box so all of it shows, evenly scaled ("contain"):
 * the day's own shape, grown to take in any stroke drawn past its edges, scaled to fit, and centred.
 * @param day - the handwriting
 * @param boxWidth - the box's width, in pixels
 * @param boxHeight - the box's height, in pixels
 */
fun inkFit(day: InkDay, boxWidth: Double, boxHeight: Double): InkFit {
    var minX = 0.0
    var minY = 0.0
    var maxX = day.width
    var maxY = day.height
    for (s in day.strokes) {
        val pad = s.size
        for (p in s.points) {
            minX = minOf(minX, s.x + p[0] - pad)
            minY = minOf(minY, s.y + p[1] - pad)
            maxX = maxOf(maxX, s.x + p[0] + pad)
            maxY = maxOf(maxY, s.y + p[1] + pad)
        }
    }
    val w = maxX - minX
    val h = maxY - minY
    if (w <= 0 || h <= 0 || boxWidth <= 0 || boxHeight <= 0) return InkFit(0.0, 0.0, 0.0)
    val scale = minOf(boxWidth / w, boxHeight / h)
    return InkFit(scale, (boxWidth - w * scale) / 2 - minX * scale, (boxHeight - h * scale) / 2 - minY * scale)
}

