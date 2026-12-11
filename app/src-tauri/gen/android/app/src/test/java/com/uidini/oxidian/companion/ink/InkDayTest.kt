package com.uidini.oxidian.companion.ink

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class InkDayTest {
    private val note = """
        ---
        Start: 2026-12-10
        Ink: true
        oxidian-drawing: true
        ---
        ```oxidian-drawing
        {"version":1,"day":[100,243]}
        {"id":"s1","type":"stroke","x":10,"y":20,"w":0,"h":0,"points":[[0,0,0.5],[5,5,0.6]],"size":2.2,"widthBy":["pressure"],"stroke":"red"}
        {"id":"r1","type":"rectangle","x":0,"y":0,"w":10,"h":10}
        not json
        {"id":"s1","type":"stroke","x":0,"y":0,"w":0,"h":0,"points":[[1,1,0.5]],"size":1}
        {"id":"s2","type":"stroke","x":0,"y":0,"w":0,"h":0,"points":[[1,1,0.5]],"size":1,"pressure":true,"highlighter":true,"opacity":0.5}
        ```
        Text under it.
    """.trimIndent()

    @Test
    fun readsTheDaysShapeAndItsStrokesOnly() {
        val day = parseInkDay(note)
        assertEquals(100.0, day.width, 0.0)
        assertEquals(243.0, day.height, 0.0)
        // The duplicate id is dropped (the first wins), the rectangle and the broken line skipped.
        assertEquals(listOf("s1", "s2"), day.strokes.map { it.id })
        assertEquals("red", day.strokes[0].color)
        assertEquals(listOf("pressure"), day.strokes[1].widthBy)
        assertTrue(day.strokes[1].highlighter)
        assertEquals(0.5, day.strokes[1].opacity, 0.0)
    }

    @Test
    fun aNoteWithoutABlockIsAnEmptySquareDay() {
        val day = parseInkDay("---\nInk: true\n---\nnothing")
        assertEquals(100.0, day.height, 0.0)
        assertTrue(day.strokes.isEmpty())
    }

    @Test
    fun aBlockInsideFrontmatterDoesNotCount() {
        assertEquals(null, firstDrawingBlock("---\na: |\n  ```oxidian-drawing\n---\ntext"))
    }

    @Test
    fun fitScalesEvenlyToContainTheDay() {
        val day = InkDay(100.0, 200.0, emptyList())
        // A wide box: the height limits it; centred across.
        val wide = inkFit(day, 400.0, 100.0)
        assertEquals(0.5, wide.scale, 1e-9)
        assertEquals((400.0 - 50.0) / 2, wide.dx, 1e-9)
        assertEquals(0.0, wide.dy, 1e-9)
        // A tall box: the width limits it.
        val tall = inkFit(day, 50.0, 400.0)
        assertEquals(0.5, tall.scale, 1e-9)
        assertEquals((400.0 - 100.0) / 2, tall.dy, 1e-9)
    }

    @Test
    fun writingPastTheDaysEdgeIsNeverClipped() {
        val stroke = InkStroke("s", 90.0, 0.0, listOf(doubleArrayOf(30.0, 0.0, 0.5)), 2.0, emptyList(), "clean", null, 1.0, false)
        val day = InkDay(100.0, 100.0, listOf(stroke))
        val fit = inkFit(day, 100.0, 100.0)
        // The stroke reaches x = 122 (with its size), so everything fits only below scale 1.
        val right = fit.dx + (90.0 + 30.0 + 2.0) * fit.scale
        assertTrue(right <= 100.0 + 1e-9)
        assertTrue(fit.scale < 1.0)
    }
}
