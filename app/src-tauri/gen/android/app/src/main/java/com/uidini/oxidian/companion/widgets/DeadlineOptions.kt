package com.uidini.oxidian.companion.widgets

import androidx.datastore.preferences.core.MutablePreferences
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import org.json.JSONObject

/*
	──────────────────────────────
	    How a widget shows deadlines
	──────────────────────────────
	Each placed widget's deadline options, kept in its Glance state beside its opacity (WidgetOptions.kt) and
	set from the app's widget settings screen. Every widget keeps all of them; each kind reads its own (see
	`DeadlineOptions` in app/src/lib/native/contract.ts, which these mirror field for field, except that the
	contract's words `style` and `monthStyle` are the booleans `rings` and `lanes` here; `toJson` and `apply`
	turn one into the other).
*/

/** Glance state keys of the deadline options, one per field of [DeadlineOptions]. */
private object Keys {
    val show = booleanPreferencesKey("deadlines.show")
    val style = stringPreferencesKey("deadlines.style")
    val max = intPreferencesKey("deadlines.max")
    val within = intPreferencesKey("deadlines.within")
    val timeUsed = booleanPreferencesKey("deadlines.timeUsed")
    val urgency = booleanPreferencesKey("deadlines.urgency")
    val overdueFirst = booleanPreferencesKey("deadlines.overdueFirst")
    val alwaysRings = booleanPreferencesKey("deadlines.alwaysRings")
    val monthStyle = stringPreferencesKey("deadlines.monthStyle")
}

/** How a widget shows deadlines; the defaults are what a widget nobody changed shows. */
data class DeadlineOptions(
    /** List widget: the Deadlines section above the days. Month widget: any deadline at all (flags, tints, lanes, chips). */
    val show: Boolean = true,
    /** List widget: a bar per deadline (`false`), or all of them as one row of rings. */
    val rings: Boolean = false,
    /** List widget with bars: how many show before the rest fold into "+2 more". */
    val max: Int = 3,
    /** Only deadlines due within this many days. */
    val within: Int = 30,
    /** Bars and rings fill with the share of the lead-up used (true), or the share left. */
    val timeUsed: Boolean = true,
    /** The countdown and the fill take the urgency colour (true), or the note's own colour. */
    val urgency: Boolean = true,
    /** Overdue deadlines first (true), or everything by when it's due. */
    val overdueFirst: Boolean = true,
    /** Strip: rings at any count; otherwise 1–3 deadlines show as bars and 4 or more as rings. */
    val alwaysRings: Boolean = false,
    /** Month widget: every deadline as a lane under the dates (`true`), or only the selected one (one at a time). */
    val lanes: Boolean = false,
) {
    /** @description These options as the contract's `DeadlineOptions`. */
    fun toJson(): JSONObject = JSONObject()
        .put("show", show)
        .put("style", if (rings) "rings" else "bars")
        .put("max", max)
        .put("within", within)
        .put("timeUsed", timeUsed)
        .put("urgency", urgency)
        .put("overdueFirst", overdueFirst)
        .put("alwaysRings", alwaysRings)
        .put("monthStyle", if (lanes) "lanes" else "one")

    companion object {
        /** The most bars the list widget may show before folding the rest (the settings offer 1–5). */
        const val MAX_BARS = 5

        /** The furthest ahead "due within" may reach, in days. */
        const val MAX_WITHIN = 365

        /** @description A widget's deadline options from its Glance state, each clamped to its limits. */
        fun of(state: Preferences): DeadlineOptions {
            val d = DeadlineOptions()
            return DeadlineOptions(
                show = state[Keys.show] ?: d.show,
                rings = state[Keys.style]?.let { it == "rings" } ?: d.rings,
                max = (state[Keys.max] ?: d.max).coerceIn(1, MAX_BARS),
                within = (state[Keys.within] ?: d.within).coerceIn(1, MAX_WITHIN),
                timeUsed = state[Keys.timeUsed] ?: d.timeUsed,
                urgency = state[Keys.urgency] ?: d.urgency,
                overdueFirst = state[Keys.overdueFirst] ?: d.overdueFirst,
                alwaysRings = state[Keys.alwaysRings] ?: d.alwaysRings,
                lanes = state[Keys.monthStyle]?.let { it == "lanes" } ?: d.lanes,
            )
        }

        /**
         * @description Saves the options a settings change names, clamped; an option it leaves out keeps its value,
         * and one of the wrong type or an unknown word is ignored.
         * @param prefs - the widget's Glance state, being changed
         * @param change - part of the contract's `DeadlineOptions`
         */
        fun apply(prefs: MutablePreferences, change: JSONObject) {
            fun bool(name: String): Boolean? = change.opt(name) as? Boolean
            fun int(name: String): Int? = (change.opt(name) as? Number)?.toInt()
            bool("show")?.let { prefs[Keys.show] = it }
            change.optString("style").takeIf { it == "bars" || it == "rings" }?.let { prefs[Keys.style] = it }
            int("max")?.let { prefs[Keys.max] = it.coerceIn(1, MAX_BARS) }
            int("within")?.let { prefs[Keys.within] = it.coerceIn(1, MAX_WITHIN) }
            bool("timeUsed")?.let { prefs[Keys.timeUsed] = it }
            bool("urgency")?.let { prefs[Keys.urgency] = it }
            bool("overdueFirst")?.let { prefs[Keys.overdueFirst] = it }
            bool("alwaysRings")?.let { prefs[Keys.alwaysRings] = it }
            change.optString("monthStyle").takeIf { it == "lanes" || it == "one" }?.let { prefs[Keys.monthStyle] = it }
        }
    }
}
