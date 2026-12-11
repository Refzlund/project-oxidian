package com.uidini.oxidian.companion.widgets

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.text.TextPaint
import android.text.TextUtils
import androidx.compose.ui.graphics.toArgb
import com.uidini.oxidian.companion.core.Shown
import com.uidini.oxidian.companion.ink.InkDay
import com.uidini.oxidian.companion.ink.drawInk
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.YearMonth

/*
	──────────────────────────────
	   The month widget's grid
	──────────────────────────────
	Drawn as one picture (Samsung's month widget): day numbers, events as coloured bars with their titles
	when there's room, each day's handwriting as a small picture keeping its shape, today highlighted.
	A widget can't lay text out this tightly with its own views, and one picture is also far fewer views.
	Taps go to a grid of invisible day buttons laid over it.
*/

/**
 * @description The days a month's grid shows: whole weeks from the week holding the 1st to the week
 * holding the last day.
 * @param month - the month
 * @param weekStart - 1 for Monday, 7 for Sunday
 */
fun monthDays(month: YearMonth, weekStart: Int): List<LocalDate> {
    val first = month.atDay(1)
    val startDow = if (weekStart == 7) DayOfWeek.SUNDAY else DayOfWeek.MONDAY
    val lead = Math.floorMod(first.dayOfWeek.value - startDow.value, 7)
    val gridStart = first.minusDays(lead.toLong())
    val last = month.atEndOfMonth()
    val days = ArrayList<LocalDate>()
    var d = gridStart
    while (!d.isAfter(last) || days.size % 7 != 0) {
        days.add(d)
        d = d.plusDays(1)
    }
    return days
}

/** One day of the grid, with what to draw in it. */
data class MonthCell(
    val day: LocalDate,
    /** False for the neighbouring months' days at the grid's edges (drawn faint). */
    val inMonth: Boolean,
    /** Its occurrences, all-day first. */
    val shown: List<Shown>,
    /** Its handwriting, or null. */
    val ink: InkDay?,
)

/** Sizes in pixels for drawing the grid, from the screen's density. */
class GridMetrics(private val density: Float, private val fontScale: Float) {
    private fun dp(v: Float) = v * density
    private fun sp(v: Float) = v * density * fontScale.coerceIn(0.85f, 1.3f)
    val numberTop = dp(3f)
    val numberBox = dp(20f)
    val numberText = sp(13f)
    val eventTop = dp(25f)
    val lineHeight = sp(10.5f) + dp(4f)
    val eventText = sp(10.5f)
    val bar = dp(2.5f)
    val pad = dp(2f)
    val dot = dp(2.5f)
    /** Below this cell height, events are dots. */
    val smallCell = dp(44f)
}

/**
 * @description Draws the month grid.
 * @param cells - the grid's days in order, 7 per row
 * @param today - today (highlighted)
 * @param width - the bitmap's width, px
 * @param height - the bitmap's height, px
 * @param metrics - sizes for this screen
 */
fun renderMonthGrid(cells: List<MonthCell>, today: LocalDate, width: Int, height: Int, metrics: GridMetrics): Bitmap {
    val bitmap = Bitmap.createBitmap(width.coerceAtLeast(1), height.coerceAtLeast(1), Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val rows = (cells.size + 6) / 7
    if (rows == 0) return bitmap
    val cellW = width / 7f
    val cellH = height / rows.toFloat()

    val divider = Paint().apply { color = WidgetColors.divider.toArgb(); strokeWidth = 1f }
    for (r in 0 until rows) canvas.drawLine(0f, r * cellH, width.toFloat(), r * cellH, divider)

    cells.forEachIndexed { i, cell ->
        val left = (i % 7) * cellW
        val top = (i / 7) * cellH
        canvas.save()
        canvas.clipRect(left, top, left + cellW, top + cellH)
        drawCell(canvas, cell, today, RectF(left, top, left + cellW, top + cellH), metrics)
        canvas.restore()
    }
    return bitmap
}

/** @description Draws one day: its number, then its events, then its handwriting in the room left. */
private fun drawCell(canvas: Canvas, cell: MonthCell, today: LocalDate, box: RectF, m: GridMetrics) {
    val sunday = cell.day.dayOfWeek == DayOfWeek.SUNDAY
    val isToday = cell.day == today
    val numberPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        textSize = m.numberText
        textAlign = Paint.Align.CENTER
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        color = when {
            isToday -> WidgetColors.todayText.toArgb()
            !cell.inMonth -> WidgetColors.faint.toArgb()
            sunday -> WidgetColors.sunday.toArgb()
            else -> WidgetColors.text.toArgb()
        }
        if (!cell.inMonth && sunday) alpha = 110
    }
    val cx = box.centerX()
    val numberCenterY = box.top + m.numberTop + m.numberBox / 2
    if (isToday) {
        val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = WidgetColors.todayFill.toArgb() }
        val half = m.numberBox / 2
        canvas.drawRoundRect(RectF(cx - half, numberCenterY - half, cx + half, numberCenterY + half), half / 2.5f, half / 2.5f, fill)
    }
    val baseline = numberCenterY - (numberPaint.descent() + numberPaint.ascent()) / 2
    canvas.drawText(cell.day.dayOfMonth.toString(), cx, baseline, numberPaint)

    val area = RectF(box.left + m.pad, box.top + m.eventTop, box.right - m.pad, box.bottom - m.pad)
    if (area.height() <= 0) return
    val dim = if (cell.inMonth) 255 else 110

    if (box.height() < m.smallCell) {
        drawDots(canvas, cell, area, m, dim)
        return
    }
    val total = (area.height() / m.lineHeight).toInt().coerceAtLeast(0)
    // With handwriting, events get at most half the room, so the writing stays big enough to read.
    val forEvents = if (cell.ink != null && cell.shown.isNotEmpty()) maxOf(1, (area.height() * 0.5f / m.lineHeight).toInt()) else total
    val lines = minOf(forEvents, total)
    val overflow = cell.shown.size > lines
    val visible = if (overflow) (lines - 1).coerceAtLeast(0) else cell.shown.size
    var y = area.top
    for (shown in cell.shown.take(visible)) {
        drawEvent(canvas, shown, RectF(area.left, y, area.right, y + m.lineHeight - 1), m, dim)
        y += m.lineHeight
    }
    if (overflow && lines > 0) {
        val more = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { textSize = m.eventText; color = WidgetColors.muted.toArgb() }
        canvas.drawText("+${cell.shown.size - visible}", area.left + m.bar, y + m.eventText, more)
        y += m.lineHeight
    }
    cell.ink?.let { ink ->
        if (area.bottom - y > m.lineHeight * 0.8f) {
            drawInk(canvas, ink, area.left, y, area.width(), area.bottom - y, WidgetColors.text.toArgb(), WidgetColors.muted.toArgb())
        }
    }
}

/** @description One event line: a filled bar for all-day and multi-day, a colour mark and the title for timed ones. */
private fun drawEvent(canvas: Canvas, shown: Shown, line: RectF, m: GridMetrics, dim: Int) {
    val color = calendarColor(shown.entry.color).toArgb()
    val text = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { textSize = m.eventText; this.color = WidgetColors.text.toArgb(); alpha = dim }
    val o = shown.occurrence
    val spans = o.allDay || o.end.isAfter(o.start)
    val title = shown.entry.event.title
    if (spans) {
        val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color; alpha = (200 * dim) / 255 }
        canvas.drawRoundRect(line, m.bar, m.bar, fill)
        val room = line.width() - 2 * m.bar
        val label = TextUtils.ellipsize(title, text, room, TextUtils.TruncateAt.END).toString()
        canvas.drawText(label, line.left + m.bar, line.centerY() - (text.descent() + text.ascent()) / 2, text)
    } else {
        val mark = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color; alpha = dim }
        canvas.drawRoundRect(RectF(line.left, line.top + 1, line.left + m.bar, line.bottom - 1), m.bar / 2, m.bar / 2, mark)
        val room = line.width() - 2 * m.bar
        val label = TextUtils.ellipsize(title, text, room, TextUtils.TruncateAt.END).toString()
        canvas.drawText(label, line.left + 2 * m.bar, line.centerY() - (text.descent() + text.ascent()) / 2, text)
    }
}

/** @description The smallest size: up to four dots in the events' colours, a grey one for handwriting. */
private fun drawDots(canvas: Canvas, cell: MonthCell, area: RectF, m: GridMetrics, dim: Int) {
    val colors = cell.shown.take(3).map { calendarColor(it.entry.color).toArgb() }.toMutableList()
    if (cell.ink != null) colors.add(WidgetColors.muted.toArgb())
    if (colors.isEmpty()) return
    val gap = m.dot * 3
    var x = area.centerX() - (colors.size - 1) * gap / 2
    val y = minOf(area.top + m.dot * 2, area.bottom - m.dot)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    for (c in colors) {
        paint.color = c
        paint.alpha = dim
        canvas.drawCircle(x, y, m.dot, paint)
        x += gap
    }
}
