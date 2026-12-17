package com.uidini.oxidian.companion

import android.content.pm.PackageManager.COMPONENT_ENABLED_STATE_DEFAULT
import android.content.pm.PackageManager.COMPONENT_ENABLED_STATE_DISABLED
import android.content.pm.PackageManager.COMPONENT_ENABLED_STATE_ENABLED
import com.uidini.oxidian.companion.LauncherIcon.GOLD
import com.uidini.oxidian.companion.LauncherIcon.PURPLE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which launcher icon the supporter look asks for, and how the entries get there. */
class LauncherIconTest {
    /** Every entry as its build's manifest leaves it (never switched). */
    private val untouched = { _: String -> COMPONENT_ENABLED_STATE_DEFAULT }

    @Test
    fun thePaidBuildShowsGoldUntilSwitchedOffAndTheFreeOneOnlyOnceSwitchedOn() {
        assertTrue(LauncherIcon.wantsGold(null, "play"))
        assertFalse(LauncherIcon.wantsGold(null, "direct"))
        // Ten taps on About switch it either way, whether or not the user paid.
        assertFalse(LauncherIcon.wantsGold(false, "play"))
        assertTrue(LauncherIcon.wantsGold(true, "direct"))
    }

    @Test
    fun aBuildNobodySwitchedChangesNothingSoNoHomeScreenIconIsLost() {
        // The Play build's manifest already enables gold; switching it on first launch removed Play's icon.
        assertEquals(emptyList<Pair<String, Boolean>>(), LauncherIcon.changes(true, "play", untouched))
        assertEquals(emptyList<Pair<String, Boolean>>(), LauncherIcon.changes(false, "direct", untouched))
    }

    @Test
    fun switchingEnablesTheWantedEntryBeforeDisablingTheOther() {
        assertEquals(listOf(GOLD to true, PURPLE to false), LauncherIcon.changes(true, "direct", untouched))
        assertEquals(listOf(PURPLE to true, GOLD to false), LauncherIcon.changes(false, "play", untouched))
    }

    @Test
    fun anEntryAlreadySetIsLeftAlone() {
        val switchedToGold = { entry: String -> if (entry == GOLD) COMPONENT_ENABLED_STATE_ENABLED else COMPONENT_ENABLED_STATE_DISABLED }
        assertEquals(emptyList<Pair<String, Boolean>>(), LauncherIcon.changes(true, "direct", switchedToGold))
        assertEquals(listOf(PURPLE to true, GOLD to false), LauncherIcon.changes(false, "direct", switchedToGold))
        // Half done (the app stopped between the two calls): only the rest is changed.
        val bothOn = { _: String -> COMPONENT_ENABLED_STATE_ENABLED }
        assertEquals(listOf(PURPLE to false), LauncherIcon.changes(true, "direct", bothOn))
    }
}
