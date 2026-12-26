package com.uidini.oxidian.companion.ink

import kotlin.math.PI
import kotlin.math.acos
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/*
	──────────────────────────────
	     A pen stroke's outline
	──────────────────────────────
	A faithful port of `inkPath` in packages/drawing/src/ink.ts and of the parts of perfect-freehand 1.2.3
	(`getStrokeOutlinePoints`) it uses, so a day's handwriting on a widget has the same shape as in Obsidian and in the
	app's writing screen.

	→ KEY: port, don't improve. Every formula keeps the original's order of operations (even
	  `a + (b - a) * 1`, which isn't exactly `b` in floating point), so the outlines match the
	  TypeScript to the last rounded digit. The JVM test checks this against vectors made by the TS.
	→ GOTCHA: the noise uses 32-bit integer maths (`Math.imul`, `>>>`); here that's Int arithmetic,
	  which wraps the same way.
	→ Only the options inkPath passes are ported: streamline 0, no simulated pressure, no tapers,
	  round caps, identity easing.
	→ GOTCHA: perfect-freehand assumes screen-pixel units (it skips points within 3 units of a stroke's
	  end), so a thin pen is outlined scaled up to OUTLINE_SIZE and scaled back, as ink.ts does.
*/

/** What `inkPath` needs to know about a stroke (`InkOptions` in ink.ts). */
data class InkOptions(
    /** Its base width, in drawing units. */
    val size: Double,
    /** What its width follows: any of `pressure`, `speed`, `varied`; none is an even width. */
    val widthBy: List<String>,
    /** `clean`, `pencil` or `rough`. */
    val brush: String,
    /** The stroke's id: picks its own wander, so it looks the same each time. */
    val seed: String,
    /** False while it's still being drawn (its end isn't capped). */
    val complete: Boolean = true,
)

/** The turn, in degrees, past which a point of a saved stroke is a corner even without a mark. */
private const val SHARP_TURN = 75.0

/**
 * @description The closed outline(s) of a stroke: a polygon for each time its brush goes over the line (two for
 * `rough`), and a circle for each sharp turn, all to be filled together.
 * @param points - the stroke's points: x, y, width (0–1) and an optional fourth value 1 at a corner
 * @param options - the stroke's size, width sources, brush and seed
 */
fun inkOutlines(points: List<DoubleArray>, options: InkOptions): List<List<DoubleArray>> {
    // (A pen with no width has no ink, as in ink.ts: outlining it would scale by 16 / 0.)
    if (points.isEmpty() || !(options.size > 0.0)) return emptyList()
    val step = stepFor(options.size)
    var line = smoothLine(points, step)
    if (!recorded(options.widthBy)) line = line.map { doubleArrayOf(it[0], it[1], 0.5) }
    if ("varied" in options.widthBy) line = varied(line, options.seed, options.size)

    return passesOf(options.brush).flatMap { pass ->
        val followed = if (pass.stray > 0) wobbled(line, "${options.seed}:${pass.width}", pass.stray * options.size, options.size) else line
        outline(followed, options.size * pass.width, options)
    }
}

/** One time a brush goes over the line, in pens: how wide, and how far it strays to either side (`Pass` in ink.ts). */
private class Pass(val width: Double, val stray: Double)

/** How each brush goes over the line, as one path draws it (`passesOf` in ink.ts). */
private fun passesOf(brush: String) = when (brush) {
    "pencil" -> listOf(Pass(0.95, 0.0))
    "rough" -> listOf(Pass(0.6, 0.22), Pass(0.35, 0.6))
    else -> listOf(Pass(1.0, 0.0))
}

/**
 * @description The stroke's outline as SVG path data, exactly as `inkPath` in ink.ts writes it (for tests,
 * and anything that wants the same text).
 */
fun inkPath(points: List<DoubleArray>, options: InkOptions): String =
    inkOutlines(points, options).joinToString(" ") { svgPath(it) }.trim()

/** The distance between the smoothed line's points (`stepFor` in ink.ts). */
private fun stepFor(size: Double) = min(2.0, max(min(0.75, size / 2), size / 4))

/** The pen width perfect-freehand is given at least (`outlineSize` in ink.ts). */
private const val OUTLINE_SIZE = 16.0

/** Whether the recorded widths (pressure, speed) are used, rather than one even width. */
private fun recorded(widthBy: List<String>) = "pressure" in widthBy || "speed" in widthBy

/** perfect-freehand with the options inkPath passes; a thin pen scaled up to OUTLINE_SIZE and back. Then its sharp turns' tips. */
private fun outline(line: List<DoubleArray>, size: Double, options: InkOptions): List<List<DoubleArray>> {
    val thinning = if (options.widthBy.isNotEmpty()) 0.6 else 0.0
    val scale = max(1.0, OUTLINE_SIZE / size)
    val scaled = if (scale == 1.0) line else line.map { p -> DoubleArray(p.size) { if (it < 2) p[it] * scale else p[it] } }
    val strokePoints = strokePoints(scaled)
    val shape = outlinePoints(strokePoints, size * scale, thinning, 0.2, options.complete)
    val ink = if (scale == 1.0) shape else shape.map { doubleArrayOf(it[0] / scale, it[1] / scale) }
    return listOf(ink) + tips(line, size, thinning)
}

/** How many points a round tip's circle has. */
private const val TIP_POINTS = 16

/** The least turn that gets one, as `tips` measures it: 60°. */
private const val LEAST_TURN = -0.5

/** The round tips of a line's sharp turns, as circles to fill with its outline (`tips` in ink.ts). */
private fun tips(line: List<DoubleArray>, size: Double, thinning: Double): List<List<DoubleArray>> {
    fun radius(p: DoubleArray) = size * (0.5 - thinning * (0.5 - p[2]))
    fun way(i: Int, by: Int): DoubleArray? {
        val reach = radius(line[i])
        var k = i + by
        var along = 0.0
        while (k >= 0 && k < line.size && along < 4 * reach) {
            along += hypot(line[k][0] - line[k - by][0], line[k][1] - line[k - by][1])
            val dx = line[k][0] - line[i][0]
            val dy = line[k][1] - line[i][1]
            val far = hypot(dx, dy)
            if (far >= reach) return doubleArrayOf(dx / far, dy / far)
            k += by
        }
        return null
    }

    val out = ArrayList<List<DoubleArray>>()
    var sharpest = -1
    var most = LEAST_TURN
    for (i in 1 until line.size) {
        val back = if (i < line.size - 1) way(i, -1) else null
        val on = if (i < line.size - 1) way(i, 1) else null
        val turn = if (back != null && on != null) back[0] * on[0] + back[1] * on[1] else -1.0
        if (turn > most) {
            sharpest = i
            most = turn
        }
        if (turn > LEAST_TURN || sharpest < 0) continue

        val at = line[sharpest]
        val r = radius(at) / cos(PI / TIP_POINTS)
        out.add(List(TIP_POINTS) { k -> doubleArrayOf(at[0] + r * cos((2 * PI * k) / TIP_POINTS), at[1] + r * sin((2 * PI * k) / TIP_POINTS)) })
        sharpest = -1
        most = LEAST_TURN
    }
    return out
}

/**
 * @description A closed path through outline points, smoothed with quadratic curves, as `svgPath` in
 * ink.ts writes it (numbers rounded to 2 decimals).
 */
fun svgPath(outline: List<DoubleArray>): String {
    if (outline.size < 2) return ""
    val first = outline[0]
    val d = StringBuilder("M${f(first[0])},${f(first[1])} Q")
    for (i in outline.indices) {
        val a = outline[i]
        val b = outline[(i + 1) % outline.size]
        d.append("${f(a[0])},${f(a[1])} ${f((a[0] + b[0]) / 2)},${f((a[1] + b[1]) / 2)} ")
    }
    return d.toString().trim() + "Z"
}

/** A number as JavaScript prints `Math.round(n * 100) / 100`. */
private fun f(n: Double): String {
    val cents = Math.round(n * 100)
    val sign = if (cents < 0) "-" else ""
    val abs = kotlin.math.abs(cents)
    val whole = abs / 100
    val frac = abs % 100
    return when {
        frac == 0L -> "$sign$whole"
        frac % 10 == 0L -> "$sign$whole.${frac / 10}"
        else -> "$sign$whole.${frac.toString().padStart(2, '0')}"
    }
}

// ── A smooth line through points (ink.ts) ──

/** Whether the line turns sharply at point `i`: marked as a corner, an end, or a turn over 75°. */
private fun isCorner(points: List<DoubleArray>, i: Int): Boolean {
    if (i <= 0 || i >= points.size - 1) return true
    if (points[i].getOrNull(3) == 1.0) return true
    return turnAt(points[i - 1], points[i], points[i + 1]) > SHARP_TURN
}

/** How far the line turns at `b`, coming from `a` and going to `c`, in degrees. */
private fun turnAt(a: DoubleArray, b: DoubleArray, c: DoubleArray): Double {
    val ux = b[0] - a[0]
    val uy = b[1] - a[1]
    val vx = c[0] - b[0]
    val vy = c[1] - b[1]
    val lengths = hypot(ux, uy) * hypot(vx, vy)
    if (lengths == 0.0) return 0.0
    return (acos(max(-1.0, min(1.0, (ux * vx + uy * vy) / lengths))) * 180) / PI
}

/** The width (third value) of a point, 0.5 when it has none. */
private fun DoubleArray.width(): Double = getOrNull(2) ?: 0.5

/**
 * @description Points along a smooth line through `points`, about `step` apart, sharp at corners; each
 * keeps its width, shared out along the way. A port of `smoothLine` in ink.ts.
 */
fun smoothLine(points: List<DoubleArray>, step: Double): List<DoubleArray> {
    val pts = points.filterIndexed { i, p -> i == 0 || p[0] != points[i - 1][0] || p[1] != points[i - 1][1] }
    if (pts.size < 2) return pts.map { doubleArrayOf(it[0], it[1], it.width()) }
    val corner = pts.indices.map { isCorner(pts, it) }
    val out = ArrayList<DoubleArray>()
    out.add(doubleArrayOf(pts[0][0], pts[0][1], pts[0].width()))

    for (i in 0 until pts.size - 1) {
        val a = pts[i]
        val b = pts[i + 1]
        val length = hypot(b[0] - a[0], b[1] - a[1])
        fun toward(from: DoubleArray, to: DoubleArray): DoubleArray {
            val d = hypot(to[0] - from[0], to[1] - from[1]).let { if (it == 0.0) 1.0 else it }
            return doubleArrayOf(((to[0] - from[0]) / d) * length, ((to[1] - from[1]) / d) * length)
        }
        var leave = if (corner[i]) toward(a, b) else toward(pts[i - 1], b)
        var arrive = if (corner[i + 1]) toward(a, b) else toward(a, pts[i + 2])
        val chord = doubleArrayOf(b[0] - a[0], b[1] - a[1])
        if (i == 0 && pts[0].getOrNull(3) != 1.0 && !corner[1]) leave = doubleArrayOf((3 * chord[0] - arrive[0]) / 2, (3 * chord[1] - arrive[1]) / 2)
        if (i == pts.size - 2 && pts[i + 1].getOrNull(3) != 1.0 && !corner[i]) arrive = doubleArrayOf((3 * chord[0] - leave[0]) / 2, (3 * chord[1] - leave[1]) / 2)
        val n = max(1.0, ceil(length / step)).toInt()
        for (k in 1..n) {
            val t = k.toDouble() / n
            val t2 = t * t
            val t3 = t2 * t
            val h00 = 2 * t3 - 3 * t2 + 1
            val h10 = t3 - 2 * t2 + t
            val h01 = -2 * t3 + 3 * t2
            val h11 = t3 - t2
            out.add(
                doubleArrayOf(
                    h00 * a[0] + h10 * leave[0] + h01 * b[0] + h11 * arrive[0],
                    h00 * a[1] + h10 * leave[1] + h01 * b[1] + h11 * arrive[1],
                    a.width() + (b.width() - a.width()) * t,
                )
            )
        }
    }
    return out
}

// ── Wobble: varied width, rough (ink.ts) ──

/** FNV-1a over UTF-16 code units, as `hash` in ink.ts (the 32 bits, as an Int). */
private fun hash(text: String): Int {
    var h = 2166136261L.toInt()
    for (ch in text) h = (h xor ch.code) * 16777619
    return h
}

/** Smooth noise 0–1 at `at`, one bump about every 1 (`noise` in ink.ts). */
private fun noise(seed: Int, at: Double): Double {
    fun value(k: Int): Double {
        val h = (seed xor (k * 374761393)) * 668265263
        return ((h xor (h ushr 13)).toLong() and 0xFFFFFFFFL).toDouble() / 4294967296.0
    }
    val k = floor(at)
    val t = at - k
    val eased = t * t * (3 - 2 * t)
    val ki = k.toLong().toInt()
    return value(ki) + (value(ki + 1) - value(ki)) * eased
}

/** The distance along the line at each point. */
private fun distances(line: List<DoubleArray>): DoubleArray {
    val out = DoubleArray(line.size)
    for (i in 1 until line.size) out[i] = out[i - 1] + hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1])
    return out
}

/** The line with widths that swell and thin along it, as a loosely held brush pen. */
private fun varied(line: List<DoubleArray>, seed: String, size: Double): List<DoubleArray> {
    val start = hash(seed)
    val along = distances(line)
    val span = size * 11.5
    return line.mapIndexed { i, p -> doubleArrayOf(p[0], p[1], min(1.0, max(0.05, p[2] * (0.3 + 1.6 * noise(start, along[i] / span))))) }
}

/** The line moved a little to and fro across itself, slowly along its length. */
private fun wobbled(line: List<DoubleArray>, seed: String, amount: Double, size: Double): List<DoubleArray> {
    val start = hash(seed)
    val along = distances(line)
    return line.mapIndexed { i, p ->
        val a = line[max(0, i - 1)]
        val b = line[min(line.size - 1, i + 1)]
        val d = hypot(b[0] - a[0], b[1] - a[1]).let { if (it == 0.0) 1.0 else it }
        val shift = (noise(start, along[i] / (size * 8)) - 0.5) * 2 * amount
        doubleArrayOf(p[0] - ((b[1] - a[1]) / d) * shift, p[1] + ((b[0] - a[0]) / d) * shift, p[2])
    }
}

// ── perfect-freehand 1.2.3: getStrokeOutlinePoints ──

private const val FIXED_PI = PI + 0.0001
private const val START_CAP_SEGMENTS = 13
private const val END_CAP_SEGMENTS = 29
private const val CORNER_CAP_SEGMENTS = 13
private const val END_NOISE_THRESHOLD = 3.0
private const val MIN_RADIUS = 0.01

/** A point of a stroke after perfect-freehand's first pass. */
private class StrokePoint(val point: DoubleArray, val pressure: Double, var vector: DoubleArray, val distance: Double, val runningLength: Double)

private fun add(a: DoubleArray, b: DoubleArray) = doubleArrayOf(a[0] + b[0], a[1] + b[1])
private fun sub(a: DoubleArray, b: DoubleArray) = doubleArrayOf(a[0] - b[0], a[1] - b[1])
private fun mul(a: DoubleArray, n: Double) = doubleArrayOf(a[0] * n, a[1] * n)
private fun per(a: DoubleArray) = doubleArrayOf(a[1], -a[0])
private fun neg(a: DoubleArray) = doubleArrayOf(-a[0], -a[1])
private fun dpr(a: DoubleArray, b: DoubleArray) = a[0] * b[0] + a[1] * b[1]
private fun uni(a: DoubleArray): DoubleArray = hypot(a[0], a[1]).let { doubleArrayOf(a[0] / it, a[1] / it) }
private fun dist(a: DoubleArray, b: DoubleArray) = hypot(a[1] - b[1], a[0] - b[0])
private fun dist2(a: DoubleArray, b: DoubleArray): Double {
    val dx = a[0] - b[0]
    val dy = a[1] - b[1]
    return dx * dx + dy * dy
}
private fun lrp(a: DoubleArray, b: DoubleArray, t: Double) = add(a, mul(sub(b, a), t))
private fun prj(a: DoubleArray, b: DoubleArray, c: Double) = add(a, mul(b, c))
private fun rotAround(a: DoubleArray, c: DoubleArray, r: Double): DoubleArray {
    val s = sin(r)
    val co = cos(r)
    val px = a[0] - c[0]
    val py = a[1] - c[1]
    val nx = px * co - py * s
    val ny = px * s + py * co
    return doubleArrayOf(nx + c[0], ny + c[1])
}

/** The line's points as the outliner takes them (`strokePoints` in ink.ts), already scaled. */
private fun strokePoints(line: List<DoubleArray>): List<StrokePoint> {
    val out = ArrayList<StrokePoint>()
    var runningLength = 0.0
    for (p in line) {
        val point = doubleArrayOf(p[0], p[1])
        val last = out.lastOrNull()
        val distance = if (last != null) hypot(point[0] - last.point[0], point[1] - last.point[1]) else 0.0
        if (last != null && distance == 0.0) continue
        runningLength += distance
        val vector = if (last != null) doubleArrayOf((last.point[0] - point[0]) / distance, (last.point[1] - point[1]) / distance) else doubleArrayOf(1.0, 1.0)
        out.add(StrokePoint(point, p.width(), vector, distance, runningLength))
    }
    if (out.size > 1) out[0].vector = out[1].vector
    return out
}

/** `getStrokeOutlinePoints` without simulated pressure, tapers or custom easing; caps round. */
private fun outlinePoints(points: List<StrokePoint>, size: Double, thinning: Double, smoothing: Double, isComplete: Boolean): List<DoubleArray> {
    if (points.isEmpty() || size <= 0) return emptyList()
    val totalLength = points.last().runningLength
    val minDistance = Math.pow(size * smoothing, 2.0)
    val leftPts = ArrayList<DoubleArray>()
    val rightPts = ArrayList<DoubleArray>()
    fun radiusAt(pressure: Double) = size * (0.5 - thinning * (0.5 - pressure))

    var radius = radiusAt(points.last().pressure)
    var firstRadius: Double? = null
    var prevVector = points[0].vector
    var prevLeft = points[0].point
    var prevRight = prevLeft
    var tempLeft = prevLeft
    var tempRight = prevRight
    var isPrevSharp = false

    for (i in points.indices) {
        val pressure = points[i].pressure
        val point = points[i].point
        val vector = points[i].vector
        val runningLength = points[i].runningLength
        val isLast = i == points.size - 1
        if (!isLast && totalLength - runningLength < END_NOISE_THRESHOLD) continue

        radius = if (thinning != 0.0) radiusAt(pressure) else size / 2
        if (firstRadius == null) firstRadius = radius
        // No tapers: both strengths are 1.
        radius = max(MIN_RADIUS, radius * min(1.0, 1.0))

        val nextVector = (if (!isLast) points[i + 1] else points[i]).vector
        val nextDpr = if (!isLast) dpr(vector, nextVector) else 1.0
        val prevDpr = dpr(vector, prevVector)
        val isSharp = prevDpr < 0 && !isPrevSharp
        val isNextSharp = nextDpr < 0

        if (isSharp || isNextSharp) {
            val offset = mul(per(prevVector), radius)
            val step = 1.0 / CORNER_CAP_SEGMENTS
            var t = 0.0
            while (t <= 1) {
                tempLeft = rotAround(sub(point, offset), point, FIXED_PI * t)
                leftPts.add(tempLeft)
                tempRight = rotAround(add(point, offset), point, FIXED_PI * -t)
                rightPts.add(tempRight)
                t += step
            }
            prevLeft = tempLeft
            prevRight = tempRight
            if (isNextSharp) isPrevSharp = true
            continue
        }
        isPrevSharp = false

        if (isLast) {
            val offset = mul(per(vector), radius)
            leftPts.add(sub(point, offset))
            rightPts.add(add(point, offset))
            continue
        }

        // lrpInto(_offset, nextVector, vector, nextDpr), then perInto, then mulInto.
        val lerped = doubleArrayOf(nextVector[0] + (vector[0] - nextVector[0]) * nextDpr, nextVector[1] + (vector[1] - nextVector[1]) * nextDpr)
        val offset = mul(doubleArrayOf(lerped[1], -lerped[0]), radius)

        tempLeft = sub(point, offset)
        if (i <= 1 || dist2(prevLeft, tempLeft) > minDistance) {
            leftPts.add(tempLeft)
            prevLeft = tempLeft
        }
        tempRight = add(point, offset)
        if (i <= 1 || dist2(prevRight, tempRight) > minDistance) {
            rightPts.add(tempRight)
            prevRight = tempRight
        }
        prevVector = vector
    }

    val firstPoint = doubleArrayOf(points[0].point[0], points[0].point[1])
    val lastPoint = if (points.size > 1) doubleArrayOf(points.last().point[0], points.last().point[1]) else add(points[0].point, doubleArrayOf(1.0, 1.0))

    if (points.size == 1) {
        // No tapers: always a dot.
        return drawDot(firstPoint, firstRadius?.takeIf { it != 0.0 } ?: radius)
    }
    val startCap = ArrayList<DoubleArray>()
    run {
        val step = 1.0 / START_CAP_SEGMENTS
        val right = rightPts.firstOrNull() ?: firstPoint
        var t = step
        while (t <= 1) {
            startCap.add(rotAround(right, firstPoint, FIXED_PI * t))
            t += step
        }
    }
    val endCap = ArrayList<DoubleArray>()
    run {
        val direction = per(neg(points.last().vector))
        val start = prj(lastPoint, direction, radius)
        val step = 1.0 / END_CAP_SEGMENTS
        var t = step
        while (t < 1) {
            endCap.add(rotAround(start, lastPoint, FIXED_PI * 3 * t))
            t += step
        }
    }
    @Suppress("UNUSED_VARIABLE") val complete = isComplete
    return leftPts + endCap + rightPts.reversed() + startCap
}

/** A round dot, for a stroke of one point. */
private fun drawDot(center: DoubleArray, radius: Double): List<DoubleArray> {
    val offsetPoint = add(center, doubleArrayOf(1.0, 1.0))
    val start = prj(center, uni(per(sub(center, offsetPoint))), -radius)
    val out = ArrayList<DoubleArray>()
    val step = 1.0 / START_CAP_SEGMENTS
    var t = step
    while (t <= 1) {
        out.add(rotAround(start, center, FIXED_PI * 2 * t))
        t += step
    }
    return out
}
