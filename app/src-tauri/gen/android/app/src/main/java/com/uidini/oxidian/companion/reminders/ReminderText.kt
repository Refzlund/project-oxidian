package com.uidini.oxidian.companion.reminders

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

/*
	The words on a reminder: "Today 19:24" and "Starts in 10 mins", as in Samsung's alarm screen.
	Pure, so they're tested without a phone.
*/

/**
 * @description A clock time as the phone shows it: `19:24`, or `7:24 PM` on a 12-hour phone.
 * @param minutes - minutes after midnight
 * @param is24 - the 24-hour clock
 */
fun clockText(minutes: Int, is24: Boolean, locale: Locale = Locale.getDefault()): String {
    val h = Math.floorMod(minutes / 60, 24)
    val m = Math.floorMod(minutes, 60)
    if (is24) return "%02d:%02d".format(h, m)
    val hour12 = if (h % 12 == 0) 12 else h % 12
    val half = java.text.DateFormatSymbols.getInstance(locale).amPmStrings[if (h < 12) 0 else 1]
    return "$hour12:%02d $half".format(m)
}

/**
 * @description The day word: `Today`, `Tomorrow`, `Yesterday`, else `Fri 19 Dec`.
 * @param day - the day
 * @param today - today
 */
fun dayText(day: LocalDate, today: LocalDate, locale: Locale = Locale.getDefault()): String = when (ChronoUnit.DAYS.between(today, day)) {
    0L -> "Today"
    1L -> "Tomorrow"
    -1L -> "Yesterday"
    else -> day.format(DateTimeFormatter.ofPattern("EEE d MMM", locale))
}

/**
 * @description When the event starts: `Today 19:24`, or `Tomorrow · All day`.
 * @param startsAt - the occurrence's start
 * @param allDay - an all-day occurrence (no time shown)
 * @param now - the moment the words are for
 * @param zone - the phone's zone
 */
fun whenText(startsAt: Instant, allDay: Boolean, now: Instant, zone: ZoneId, is24: Boolean, locale: Locale = Locale.getDefault()): String {
    val at = startsAt.atZone(zone)
    val day = dayText(at.toLocalDate(), now.atZone(zone).toLocalDate(), locale)
    return if (allDay) "$day · All day" else "$day ${clockText(at.hour * 60 + at.minute, is24, locale)}"
}

/**
 * @description How long until the start, rounded up to the minute: `Starts in 10 mins`, `Starts in 1 hr
 * 5 mins`, `Starts in 2 days`, `Starts now`, or `Started 5 mins ago` (a late or snoozed reminder).
 */
fun startsInText(startsAt: Instant, now: Instant): String {
    val seconds = ChronoUnit.SECONDS.between(now, startsAt)
    if (seconds in -59..0) return "Starts now"
    if (seconds < 0) return "Started ${span((-seconds) / 60)} ago"
    return "Starts in ${span((seconds + 59) / 60)}"
}

/** A span of minutes in words: `1 min`, `10 mins`, `1 hr 5 mins`, `2 days`. */
private fun span(minutes: Long): String {
    fun plural(n: Long, one: String, many: String) = "$n ${if (n == 1L) one else many}"
    return when {
        minutes < 60 -> plural(minutes, "min", "mins")
        minutes < 24 * 60 -> {
            val h = minutes / 60
            val m = minutes % 60
            plural(h, "hr", "hrs") + if (m > 0) " " + plural(m, "min", "mins") else ""
        }
        else -> plural((minutes + 12 * 60) / (24 * 60), "day", "days")
    }
}
