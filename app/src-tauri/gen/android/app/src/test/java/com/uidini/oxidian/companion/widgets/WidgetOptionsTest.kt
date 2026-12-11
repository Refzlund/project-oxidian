package com.uidini.oxidian.companion.widgets

import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.preferencesOf
import org.junit.Assert.assertEquals
import org.junit.Test

/** A widget's own options: defaults, limits, and the card colour they give. */
class WidgetOptionsTest {
    @Test
    fun `an untouched widget keeps the original look and 60 days`() {
        assertEquals(85, WidgetOptions.opacity(emptyPreferences()))
        assertEquals(60, WidgetOptions.days(emptyPreferences()))
        // The card the widgets had before options existed: #D91C1B1F.
        assertEquals(0xD91C1B1FL.toInt(), WidgetOptions.card(85).value.shr(32).toInt())
    }

    @Test
    fun `saved options are read back, and out-of-range ones are clamped`() {
        val state = preferencesOf(OPACITY to 40, DAYS to 14)
        assertEquals(40, WidgetOptions.opacity(state))
        assertEquals(14, WidgetOptions.days(state))
        assertEquals(100, WidgetOptions.opacity(preferencesOf(OPACITY to 250)))
        assertEquals(0, WidgetOptions.opacity(preferencesOf(OPACITY to -5)))
        assertEquals(1, WidgetOptions.days(preferencesOf(DAYS to 0)))
        assertEquals(60, WidgetOptions.days(preferencesOf(DAYS to 365)))
    }

    @Test
    fun `the card's alpha follows the opacity, its colour stays`() {
        assertEquals(0x001C1B1FL.toInt(), WidgetOptions.card(0).value.shr(32).toInt())
        assertEquals(0xFF1C1B1FL.toInt(), WidgetOptions.card(100).value.shr(32).toInt())
        assertEquals(0x801C1B1FL.toInt(), WidgetOptions.card(50).value.shr(32).toInt())
    }
}
