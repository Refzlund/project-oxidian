package com.uidini.oxidian.companion.ink

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path

/*
	Drawing a day's handwriting for a widget. Colour names follow Obsidian's default theme, since a widget
	can't read the vault's theme; `default` is the widget's own text colour so ink reads on light and dark.
*/

/** Obsidian's default-theme colours for the drawing colour names, as ARGB. */
private val NAMED = mapOf(
    "red" to 0xFFE93147.toInt(),
    "orange" to 0xFFEC7500.toInt(),
    "yellow" to 0xFFE0AC00.toInt(),
    "green" to 0xFF08B94E.toInt(),
    "cyan" to 0xFF00BFBC.toInt(),
    "blue" to 0xFF086DDD.toInt(),
    "purple" to 0xFF7852EE.toInt(),
    "pink" to 0xFFD53984.toInt(),
    "accent" to 0xFF8A5CF5.toInt(),
)

/**
 * @description A drawing colour (`red`, `#ff8800`, `blue/50`) as ARGB.
 * @param value - the stroke's colour; null or `default` is the ink colour
 * @param ink - the default ink colour (the widget's text colour)
 * @param muted - the muted colour
 */
fun drawingColor(value: String?, ink: Int, muted: Int): Int {
    val m = value?.let { Regex("^(.+)/(\\d{1,3})$").find(it) }
    val base = m?.groupValues?.get(1) ?: value ?: "default"
    val alpha = m?.groupValues?.get(2)?.toIntOrNull()?.takeIf { it <= 100 } ?: 100
    val rgb = when {
        base == "default" -> ink
        base == "muted" -> muted
        base.startsWith("#") -> runCatching {
            val hex = base.drop(1)
            Color.parseColor("#" + if (hex.length == 3) hex.map { "$it$it" }.joinToString("") else hex)
        }.getOrDefault(ink)
        else -> NAMED[base] ?: ink
    }
    return Color.argb((Color.alpha(rgb) * alpha / 100), Color.red(rgb), Color.green(rgb), Color.blue(rgb))
}

/**
 * @description Draws a day's handwriting into a new transparent bitmap, evenly scaled to fit (see `inkFit`).
 * @param day - the handwriting
 * @param width - the bitmap's width, px
 * @param height - the bitmap's height, px
 * @param ink - the default ink colour
 * @param muted - the muted colour
 * @returns the bitmap, or null when the box is empty or the day has no strokes
 */
fun renderInk(day: InkDay, width: Int, height: Int, ink: Int, muted: Int): Bitmap? {
    if (width <= 0 || height <= 0 || day.strokes.isEmpty()) return null
    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    drawInk(Canvas(bitmap), day, 0f, 0f, width.toFloat(), height.toFloat(), ink, muted)
    return bitmap
}

/**
 * @description Draws a day's handwriting into a box of a canvas, evenly scaled to fit.
 * @param left - the box's left edge, px; `top`, `width`, `height` likewise
 */
fun drawInk(canvas: Canvas, day: InkDay, left: Float, top: Float, width: Float, height: Float, ink: Int, muted: Int) {
    val fit = inkFit(day, width.toDouble(), height.toDouble())
    if (fit.scale <= 0) return
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    for (stroke in day.strokes) {
        val outlines = inkOutlines(stroke.points, InkOptions(stroke.size, stroke.widthBy, stroke.brush, stroke.id))
        val path = Path()
        for (outline in outlines) appendOutline(path, outline, stroke.x, stroke.y, fit, left, top)
        val color = drawingColor(stroke.color, ink, muted)
        // A highlighter is see-through so writing under it stays readable.
        val opacity = stroke.opacity * (if (stroke.highlighter) 0.4 else 1.0)
        paint.color = Color.argb((Color.alpha(color) * opacity).toInt().coerceIn(0, 255), Color.red(color), Color.green(color), Color.blue(color))
        canvas.drawPath(path, paint)
    }
}

/** Adds one outline as a closed path smoothed with quadratic curves (the same shape `svgPath` writes). */
private fun appendOutline(path: Path, outline: List<DoubleArray>, x: Double, y: Double, fit: InkFit, left: Float, top: Float) {
    if (outline.size < 2) return
    fun px(p: DoubleArray) = (left + fit.dx + (x + p[0]) * fit.scale).toFloat()
    fun py(p: DoubleArray) = (top + fit.dy + (y + p[1]) * fit.scale).toFloat()
    path.moveTo(px(outline[0]), py(outline[0]))
    for (i in outline.indices) {
        val a = outline[i]
        val b = outline[(i + 1) % outline.size]
        val mid = doubleArrayOf((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        path.quadTo(px(a), py(a), px(mid), py(mid))
    }
    path.close()
}
