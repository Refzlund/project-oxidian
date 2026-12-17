package com.uidini.oxidian.companion.widgets

import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

/**
 * The widget-kind table every "which widgets are placed" question goes through: each kind's receiver and the widget
 * it draws must belong together, or a redraw draws one kind into another's widget (the 0.1.2 list → month bug).
 * The release build keeping the classes apart is proguard-rules.pro's job; this checks the table itself.
 */
class WidgetKindsTest {
    @Test
    fun `each kind pairs its own receiver with its own widget`() {
        val expected = mapOf(
            "month" to (MonthWidgetReceiver::class.java to MonthWidget::class.java),
            "day" to (DayWidgetReceiver::class.java to DayWidget::class.java),
            "list" to (AgendaWidgetReceiver::class.java to AgendaWidget::class.java),
            "note" to (NoteWidgetReceiver::class.java to NoteWidget::class.java),
            "strip" to (StripWidgetReceiver::class.java to StripWidget::class.java),
        )
        assertEquals(expected.keys.toList(), WidgetKinds.all.map { it.name })
        for (kind in WidgetKinds.all) {
            val (receiver, widget) = expected.getValue(kind.name)
            assertSame(kind.name, receiver, kind.receiver)
            assertSame(kind.name, widget, kind.make().javaClass)
            // The receiver's own widget is the one the table draws with.
            assertSame(kind.name, widget, receiver.getDeclaredConstructor().newInstance().glanceAppWidget.javaClass)
        }
    }

    @Test
    fun `the kinds whose selection lapses are the list widget and the strip, by names the table knows`() {
        // A name the table doesn't know would silently leave that kind's selection standing.
        assertEquals(setOf("list", "strip"), Widgets.PASSING_SELECTION_KINDS)
        for (name in Widgets.PASSING_SELECTION_KINDS) assertEquals(name, WidgetKinds.named(name)?.name)
    }

    @Test
    fun `a kind is found by its name and by its receiver's class name`() {
        for (kind in WidgetKinds.all) {
            assertSame(kind, WidgetKinds.named(kind.name))
            assertSame(kind, WidgetKinds.ofReceiver(kind.receiver.name))
        }
        assertEquals(null, WidgetKinds.named("week"))
        assertEquals(null, WidgetKinds.ofReceiver("com.example.OtherReceiver"))
    }
}
