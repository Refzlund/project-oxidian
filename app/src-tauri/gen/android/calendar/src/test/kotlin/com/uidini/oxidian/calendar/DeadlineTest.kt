/*
    What the shared example table can't hold: limits only this port has (JavaScript numbers don't overflow).
*/
package com.uidini.oxidian.calendar

import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class DeadlineTest {
    /** A lead-up past an Int of minutes (~4,085 years) is unreadable here, never wrapped around to a negative one. */
    @Test
    fun aLeadUpPastAnIntOfMinutesIsUnreadable() {
        assertNull(parseDeadline(1e12))
        assertNull(parseDeadline("9999999999 days"))
        // The largest whole number of days that fits.
        assertEquals(1_491_308 * 1440, parseDeadline(1_491_308L))
        assertNull(parseDeadline(1_491_309L))
    }
}
