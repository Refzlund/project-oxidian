package com.uidini.oxidian.companion.widgets

import com.uidini.oxidian.companion.core.CalendarModel
import org.json.JSONObject
import java.time.LocalDate

/*
	What the widget picker's previews show: a few made-up events around today, so a preview looks like a
	used calendar rather than an empty grid. Never stored, never sent.
*/

/** @description A preview calendar: a timed event today, an all-day one in two days, a repeating one. */
fun sampleModel(today: LocalDate): CalendarModel {
    fun item(id: String, name: String, props: JSONObject) =
        JSONObject().put("fileId", id).put("path", "Calendar/$name.md").put("props", props)
    val items = listOf(
        item("s1", "My event", JSONObject().put("Start", "${today}T19:22").put("End", "${today}T20:00")),
        item("s2", "Pick up ekg", JSONObject().put("Start", "${today.plusDays(2)}")),
        item("s3", "Meeting with Morten", JSONObject().put("Start", "${today.plusDays(1)}T10:00").put("End", "${today.plusDays(1)}T11:00").put("Color", "2e7d32")),
        item("s4", "Gym", JSONObject().put("Start", "${today.minusDays(3)}T07:00").put("End", "${today.minusDays(3)}T08:00").put("Repeat", "every week")),
    )
    return CalendarModel.from(null, items)
}

/** @description A preview note for the Note widget. */
const val SAMPLE_NOTE = "# Groceries\n- [ ] Milk\n- [x] Bread\n- [ ] Apples\n- [ ] Coffee\n"
