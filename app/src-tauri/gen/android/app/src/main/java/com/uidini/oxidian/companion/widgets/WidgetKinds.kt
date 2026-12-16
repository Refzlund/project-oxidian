package com.uidini.oxidian.companion.widgets

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver

/*
	──────────────────────────────
	       The widget kinds
	──────────────────────────────
	Every home-screen widget this app has: its name in the contract (`WidgetKind` in contract.ts), the receiver
	Android knows it by, and the Glance widget that draws it. Everything that needs "which widgets are placed,
	and of what kind" asks here.

	→ GOTCHA: find placed widgets by their RECEIVER (Android's own record), never by the Glance widget's class
	  (`GlanceAppWidgetManager.getGlanceIds`). Release builds are shrunk by R8, which merged all four widget
	  classes into one (0.1.2), so a lookup by class returned every placed widget for each kind: a redraw then
	  drew the month into the list widget. proguard-rules.pro also keeps the classes apart now.
*/

/**
 * One kind of widget.
 * @property name - the contract's name: `month`, `day`, `list`, `note` or `strip`
 * @property receiver - the receiver in the manifest, by which Android lists the placed widgets of this kind
 * @property make - a new Glance widget that draws this kind
 */
class WidgetKind(
    val name: String,
    val receiver: Class<out GlanceAppWidgetReceiver>,
    val make: () -> GlanceAppWidget,
)

/** The kinds, and finding them. */
object WidgetKinds {
    /** Every kind, in the order the app's Settings lists placed widgets. */
    val all: List<WidgetKind> = listOf(
        WidgetKind("month", MonthWidgetReceiver::class.java, ::MonthWidget),
        WidgetKind("day", DayWidgetReceiver::class.java, ::DayWidget),
        WidgetKind("list", AgendaWidgetReceiver::class.java, ::AgendaWidget),
        WidgetKind("note", NoteWidgetReceiver::class.java, ::NoteWidget),
        WidgetKind("strip", StripWidgetReceiver::class.java, ::StripWidget),
    )

    /** @description The kind with a contract name, or null for an unknown one. */
    fun named(name: String): WidgetKind? = all.firstOrNull { it.name == name }

    /** @description The kind whose receiver has this class name (an `AppWidgetProviderInfo.provider`), or null. */
    fun ofReceiver(className: String): WidgetKind? = all.firstOrNull { it.receiver.name == className }

    /** @description The app widget ids placed of a kind, as Android lists them. */
    fun placedIds(context: Context, kind: WidgetKind): IntArray =
        AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, kind.receiver))
}
