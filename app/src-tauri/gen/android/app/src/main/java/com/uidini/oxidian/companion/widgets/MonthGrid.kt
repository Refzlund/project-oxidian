package com.uidini.oxidian.companion.widgets

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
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

	Deadlines (decided in MonthDeadlines.kt) are drawn in the same picture: the selected one's tint behind the
	day, lanes in a band between the number and the events, flags beside the number. Their chips under the grid
	are small pictures too, drawn here, so each can be measured, given a shadowed label, and tapped on its own.

	→ GOTCHA: the lane band pushes every cell's events down by the same amount, so the rows stay aligned; with
	  no lanes in the month shown it is 0 and the grid draws exactly as it did before deadlines.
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
    /** Its deadline marks (lanes, tint, flags). */
    val marks: DayMarks = DayMarks.NONE,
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

    /** A lane's line, and the distance from one lane row to the next (the design's 2.4 and 3.4 px). */
    val laneLine = dp(2f)
    val lanePitch = dp(3f)
    /** Where the lane band starts: just under the number box. */
    val laneTop = numberTop + numberBox + dp(1.5f)
    /** The due day's dot; today's "!" dot at the end of an overdue tail, and its "!". */
    val dueDot = dp(4.5f)
    val lateDot = dp(9f)
    val lateDotText = dp(8f)
    /** The gap between the dashes of an overdue tail (three dashes a day). */
    val dashGap = dp(3f)
    /** The selected deadline's tint: inset from the cell's edges, and its corners. */
    val tintInset = dp(2f)
    val tintRadius = dp(8f)
    /** A due-day flag: its height, its pennant's width, and how far apart two flags on one day sit. */
    val flagHeight = dp(9f)
    val flagWidth = dp(6f)
    val flagStep = dp(5f)

    /**
     * @description How far a band of lane rows pushes the events down (0 for none): from the events' usual top to
     * just under the last row.
     * @param rows - the lane rows ([MonthMarks.laneRows])
     */
    fun laneBand(rows: Int): Float = if (rows <= 0) 0f else (laneTop + rows * lanePitch + dp(1.5f) - eventTop).coerceAtLeast(0f)
}

/**
 * @description Draws the month grid.
 * @param cells - the grid's days in order, 7 per row
 * @param today - today (highlighted)
 * @param width - the bitmap's width, px
 * @param height - the bitmap's height, px
 * @param metrics - sizes for this screen
 * @param laneRows - the lane rows kept under the dates ([MonthMarks.laneRows]); 0 for none
 */
fun renderMonthGrid(cells: List<MonthCell>, today: LocalDate, width: Int, height: Int, metrics: GridMetrics, laneRows: Int = 0): Bitmap {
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
        drawCell(canvas, cell, today, RectF(left, top, left + cellW, top + cellH), metrics, laneRows)
        canvas.restore()
    }
    return bitmap
}

/**
 * @description Draws one day: the selected deadline's tint, its number and flags, the lane band, then its events,
 * then its handwriting in the room left.
 */
private fun drawCell(canvas: Canvas, cell: MonthCell, today: LocalDate, box: RectF, m: GridMetrics, laneRows: Int) {
    val dim = if (cell.inMonth) 255 else 110
    cell.marks.tint?.let { drawTint(canvas, it, box, m, dim) }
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
    drawFlags(canvas, cell.marks.flags, cx + m.numberBox / 2 + m.pad, numberCenterY, m, dim)
    drawLanes(canvas, cell.marks.lanes, box, m, dim)

    val area = RectF(box.left + m.pad, box.top + m.eventTop + m.laneBand(laneRows), box.right - m.pad, box.bottom - m.pad)
    if (area.height() <= 0) return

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

/* ── Deadlines in the grid ────────────────────────────── */

/** @description A Paint in a deadline's identity colour, at a strength (0–1) and the cell's dimming. */
private fun deadlinePaint(color: String, alpha: Float, dim: Int): Paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    this.color = calendarColor(color).toArgb()
    this.alpha = (alpha.coerceIn(0f, 1f) * dim).toInt()
}

/** @description The selected deadline's tint (One at a time): a rounded block behind the whole day. */
private fun drawTint(canvas: Canvas, tint: DayTint, box: RectF, m: GridMetrics, dim: Int) {
    val inner = RectF(box.left + m.tintInset, box.top + m.tintInset, box.right - m.tintInset, box.bottom - m.tintInset)
    canvas.drawRoundRect(inner, m.tintRadius, m.tintRadius, deadlinePaint(tint.color, tint.alpha, dim))
}

/**
 * @description The day's lane pieces, each on its own row of the band under the number: a solid line for the
 * lead-up (stopping at the dot on the due day), three dashes for an overdue tail, and the dots that end them.
 */
private fun drawLanes(canvas: Canvas, lanes: List<LaneMark>, box: RectF, m: GridMetrics, dim: Int) {
    for (lane in lanes) {
        val y = box.top + m.laneTop + lane.row * m.lanePitch + m.laneLine / 2
        val half = m.laneLine / 2
        val line = deadlinePaint(lane.color, lane.alpha, dim)
        val dueX = box.right - m.pad - m.dueDot / 2
        when (lane.piece) {
            LanePiece.LEAD -> {
                val right = if (lane.end == LaneEnd.DUE) dueX else box.right - 1
                canvas.drawRect(box.left + 1, y - half, right, y + half, line)
            }
            LanePiece.LATE -> {
                val step = (box.width() - 2 * m.pad) / 3
                for (i in 0 until 3) {
                    val x = box.left + m.pad + i * step
                    canvas.drawRect(x, y - half, x + step - m.dashGap, y + half, line)
                }
            }
        }
        when (lane.end) {
            LaneEnd.NONE -> Unit
            LaneEnd.DUE -> canvas.drawCircle(dueX, y, m.dueDot / 2, deadlinePaint(lane.color, 1f, dim))
            LaneEnd.LATE -> {
                val r = m.lateDot / 2
                val x = box.right - r - 1
                canvas.drawCircle(x, y, r, deadlinePaint(lane.color, 1f, dim))
                val bang = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
                    textSize = m.lateDotText
                    textAlign = Paint.Align.CENTER
                    typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
                    color = LATE_DOT_TEXT
                }
                canvas.drawText("!", x, y - (bang.descent() + bang.ascent()) / 2, bang)
            }
        }
    }
}

/** The "!" on today's dot: the design's near-black, so it reads on any identity colour. */
private const val LATE_DOT_TEXT = 0xFF1D1A3A.toInt()

/** The most flags drawn on one day; more would cover the next day's number. */
private const val MAX_FLAGS = 3

/**
 * @description The day's due flags (One at a time), beside the day number: a pole and a pennant in each deadline's
 * colour. The first (the most pressing) is drawn last, so it sits on top.
 * @param x - where the first flag's pole stands
 * @param centerY - the day number's middle
 */
private fun drawFlags(canvas: Canvas, colors: List<String>, x: Float, centerY: Float, m: GridMetrics, dim: Int) {
    val top = centerY - m.flagHeight / 2
    val pole = m.laneLine * 0.6f
    for (i in minOf(colors.size, MAX_FLAGS) - 1 downTo 0) {
        val paint = deadlinePaint(colors[i], 1f, dim)
        val left = x + i * m.flagStep
        canvas.drawRect(left, top, left + pole, top + m.flagHeight, paint)
        val pennant = Path().apply {
            moveTo(left + pole, top)
            lineTo(left + pole + m.flagWidth, top + m.flagHeight * 0.28f)
            lineTo(left + pole, top + m.flagHeight * 0.56f)
            close()
        }
        canvas.drawPath(pennant, paint)
    }
}

/* ── Deadline chips ───────────────────────────────────── */

/** One deadline chip under the grid, as it looks. */
data class ChipLook(
    /** The entry's title (cut short to fit). */
    val title: String,
    /** The identity colour, for the dot. */
    val color: String,
    /** The red pill's text ("2d late") for an overdue deadline, else null. */
    val late: String?,
    /** True for the selected deadline (One at a time). */
    val selected: Boolean,
    /** True while another chip is selected: this one's name is dimmer. Never in Lanes, which selects none. */
    val dimmed: Boolean,
)

/** Sizes in pixels for a chip (the design's legend: 11px bold label, 7px dot, pill radius, 7/3 padding). */
class ChipMetrics(private val density: Float, private val fontScale: Float) {
    private fun dp(v: Float) = v * density
    private fun sp(v: Float) = v * density * fontScale.coerceIn(0.85f, 1.3f)
    val height = sp(11f) + dp(8f)
    val padX = dp(7f)
    val inner = dp(4f)
    val dot = dp(7f)
    /** The selected chip's dot, bigger than [dot] (the design's W5 "One at a time"). */
    val selectedDot = dp(10f)
    val text = sp(11f)
    val pillText = sp(10f)
    val pillPadX = dp(5f)
    val pillHeight = sp(10f) + dp(3f)
    /** The longest a title may be before it's cut with "…". */
    val maxTitle = dp(96f)
    val stroke = dp(1f)
}

/**
 * @description The paint for a chip's title: bold, with the soft shadow light text gets on a wallpaper; pure white
 * on the selected chip, dimmer on the others while one is selected, and the usual light text when none is (Lanes).
 */
private fun chipTitlePaint(m: ChipMetrics, look: ChipLook): TextPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
    textSize = m.text
    typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    color = when {
        look.selected -> android.graphics.Color.WHITE
        look.dimmed -> WidgetColors.text.copy(alpha = 0.75f).toArgb()
        else -> WidgetColors.text.toArgb()
    }
    // The design's `0 1px 3px #00000080`; a widget's own Text can't carry a shadow, which is one reason chips are pictures.
    setShadowLayer(m.stroke * 1.5f, 0f, m.stroke, 0x80000000.toInt())
}

/** @description The paint for the "2d late" pill's white text. */
private fun chipPillPaint(m: ChipMetrics): TextPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
    textSize = m.pillText
    typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    color = android.graphics.Color.WHITE
}

/** @description A chip's title as drawn: cut with "…" to [ChipMetrics.maxTitle]. */
private fun chipTitle(look: ChipLook, paint: TextPaint, m: ChipMetrics): String =
    TextUtils.ellipsize(look.title, paint, m.maxTitle, TextUtils.TruncateAt.END).toString()

/** @description A chip's dot diameter in pixels: bigger on the selected chip. */
private fun chipDot(look: ChipLook, m: ChipMetrics): Float = if (look.selected) m.selectedDot else m.dot

/** @description A chip's width in pixels: dot, title, the pill when overdue, and the padding. */
fun chipWidth(look: ChipLook, m: ChipMetrics): Float {
    val title = chipTitlePaint(m, look)
    var width = m.padX + chipDot(look, m) + m.inner + title.measureText(chipTitle(look, title, m)) + m.padX
    look.late?.let { width += m.inner + chipPillPaint(m).measureText(it) + 2 * m.pillPadX }
    return width
}

/**
 * @description Draws one chip: a faint pill (white at 8%), its colour dot, its title, and for an overdue deadline a
 * solid red "2d late" pill with white text, never a red outline.
 *
 * → KEY: the selected chip (One at a time) has the same pill as the others, never a colour fill or an outline (the
 *   owner turned those down as "borders" on the ring widget); only its dot is bigger and its name white while the
 *   others' dim ([ChipLook.dimmed]), as the design's W5 draws it. In Lanes nothing is selected and no name dims.
 */
fun renderChip(look: ChipLook, m: ChipMetrics): Bitmap {
    val width = kotlin.math.ceil(chipWidth(look, m)).toInt().coerceAtLeast(1)
    val height = kotlin.math.ceil(m.height).toInt().coerceAtLeast(1)
    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val color = calendarColor(look.color).toArgb()
    val r = height / 2f

    val body = RectF(0f, 0f, width.toFloat(), height.toFloat())
    val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = android.graphics.Color.WHITE; alpha = 0x14 }
    canvas.drawRoundRect(body, r, r, fill)

    val cy = height / 2f
    val dot = chipDot(look, m)
    var x = m.padX
    canvas.drawCircle(x + dot / 2, cy, dot / 2, Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color })
    x += dot + m.inner
    val titlePaint = chipTitlePaint(m, look)
    val title = chipTitle(look, titlePaint, m)
    canvas.drawText(title, x, cy - (titlePaint.descent() + titlePaint.ascent()) / 2, titlePaint)
    x += titlePaint.measureText(title)

    look.late?.let { late ->
        x += m.inner
        val pillPaint = chipPillPaint(m)
        val pillW = pillPaint.measureText(late) + 2 * m.pillPadX
        val pill = RectF(x, cy - m.pillHeight / 2, x + pillW, cy + m.pillHeight / 2)
        val red = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = LATE_PILL.toArgb() }
        canvas.drawRoundRect(pill, m.pillHeight / 2, m.pillHeight / 2, red)
        canvas.drawText(late, x + m.pillPadX, cy - (pillPaint.descent() + pillPaint.ascent()) / 2, pillPaint)
    }
    return bitmap
}
