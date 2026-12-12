/*
	──────────────────────────────
	   Dates written in words
	──────────────────────────────
	`Oct 14`, `14 October 2027`, `Friday`, `next Monday`, `tomorrow`, `christmas`, `2026-12-24`: the dates
	questions in words ask about (`questions.ts`: `days until Oct 14`), as Tahoe Math read them. Ported from
	Tahoe Math's `parseDate` (src/main.js), under its licence:

	  MIT License
	  Copyright (c) 2026 Krishnan Adaikkappan
	  Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
	  associated documentation files (the "Software"), to deal in the Software without restriction,
	  including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense,
	  and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so,
	  subject to the following conditions: The above copyright notice and this permission notice shall be
	  included in all copies or substantial portions of the Software.
	  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
	  LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
	  NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
	  WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
	  SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

	→ KEY: a date written without a year is the next one (the one within the last 30 days counts as this
	  year's, so "days until Oct 14" on Oct 20 is -6, not 359); asked about the past ("days since Sep 1") it
	  is the most recent one. Holidays move with their rule (Thanksgiving is November's 4th Thursday).
	→ NOTE: Tahoe also read `12/25` as month/day, the US way. That is left out: in Denmark and most of
	  Europe `12/08` is the 12th of August, and the two readings would answer differently without a word.
	→ NOTE: the holidays are Tahoe's, which are American (with Easter); a holiday Oxidian doesn't know is no
	  date, so its question is no maths.
*/

import { dateParts, dateSerial, weekdayIndex } from '../../sheets/engine/dates'

/** A calendar day (month 1 = January). */
export interface CalendarDay {
	readonly year: number
	readonly month: number
	readonly day: number
}

const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

/** The `n`th given weekday (0 Sunday) of a month (1 January), or with a negative `n` the last one. */
function nthWeekday(year: number, month: number, weekday: number, n: number): CalendarDay {
	if (n < 0) {
		const last = dateSerial(year, month + 1, 0)
		return dayOf(last - ((weekdayIndex(last) - weekday + 7) % 7))
	}
	const first = dateSerial(year, month, 1)
	return dayOf(first + ((weekday - weekdayIndex(first) + 7) % 7) + 7 * (n - 1))
}

/** Easter Sunday of a year, by the anonymous Gregorian algorithm (as Tahoe's `easter`). */
function easter(year: number): CalendarDay {
	const a = year % 19
	const b = Math.floor(year / 100)
	const c = year % 100
	const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30
	const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7
	const m = Math.floor((a + 11 * h + 22 * l) / 451)
	return { year, month: Math.floor((h + l - 7 * m + 114) / 31), day: ((h + l - 7 * m + 114) % 31) + 1 }
}

/** A holiday on the same day every year. */
const fixed =
	(month: number, day: number) =>
	(year: number): CalendarDay => ({ year, month, day })

/** Tahoe's holidays by name (apostrophes and dots already dropped), each a rule for a year. */
const holidays: Readonly<Record<string, (year: number) => CalendarDay>> = {
	christmas: fixed(12, 25),
	'christmas day': fixed(12, 25),
	'christmas eve': fixed(12, 24),
	'new years': fixed(1, 1),
	'new years day': fixed(1, 1),
	'new year': fixed(1, 1),
	'new years eve': fixed(12, 31),
	halloween: fixed(10, 31),
	'valentines day': fixed(2, 14),
	valentines: fixed(2, 14),
	'st patricks day': fixed(3, 17),
	'independence day': fixed(7, 4),
	'fourth of july': fixed(7, 4),
	'4th of july': fixed(7, 4),
	'july 4th': fixed(7, 4),
	juneteenth: fixed(6, 19),
	'veterans day': fixed(11, 11),
	thanksgiving: (year) => nthWeekday(year, 11, 4, 4),
	'labor day': (year) => nthWeekday(year, 9, 1, 1),
	'memorial day': (year) => nthWeekday(year, 5, 1, -1),
	'mothers day': (year) => nthWeekday(year, 5, 0, 2),
	'fathers day': (year) => nthWeekday(year, 6, 0, 3),
	'mlk day': (year) => nthWeekday(year, 1, 1, 3),
	'martin luther king day': (year) => nthWeekday(year, 1, 1, 3),
	'presidents day': (year) => nthWeekday(year, 2, 1, 3),
	easter,
	'easter sunday': easter
}

/** The calendar day of a serial number. */
const dayOf = (serial: number): CalendarDay => dateParts(serial)

/** A calendar day's serial number (Sheets' day count). */
export const serialOf = (day: CalendarDay): number => dateSerial(day.year, day.month, day.day)

/** Whether a year, month and day name a real day (`Feb 30` doesn't). */
function realDay(day: CalendarDay): boolean {
	const back = dayOf(serialOf(day))
	return back.year === day.year && back.month === day.month && back.day === day.day
}

/**
 * The day a date in words stands for, or null when the words are no date this reader knows.
 * @param words - the date as written (`Oct 14`, `next Friday`, `christmas 2027`), in any case
 * @param today - the day the question is asked on
 * @param past - asked about the past (`since`): a date without a year is the most recent one, not the next
 * @example spokenDate('Oct 14', { year: 2026, month: 12, day: 12 }) // { year: 2027, month: 10, day: 14 }
 */
export function spokenDate(words: string, today: CalendarDay, past = false): CalendarDay | null {
	const raw = words.toLowerCase().replace(/[’'.]/g, '').replace(/\s+/g, ' ').trim()
	const isNext = /^(?:the |my |our |this )?next\b/.test(raw)
	const phrase = raw.replace(/^(?:the|my|our|this|next)\s+/, '').replace(/^next\s+/, '')
	const todaySerial = serialOf(today)
	const add = (days: number) => dayOf(todaySerial + days)
	// A day written without a year: this year's, else the next (or, for the past, the last) one.
	const nearest = (day: (year: number) => CalendarDay, window: number): CalendarDay => {
		const thisYear = day(today.year)
		if (!past && serialOf(thisYear) < todaySerial - window) return day(today.year + 1)
		if (past && serialOf(thisYear) > todaySerial) return day(today.year - 1)
		return thisYear
	}

	if (phrase === 'today' || phrase === 'now') return today
	if (phrase === 'tomorrow') return add(1)
	if (phrase === 'yesterday') return add(-1)

	const holiday = /^(.+?)(?: (\d{4}))?$/.exec(phrase)
	if (holiday && holidays[holiday[1]]) {
		const rule = holidays[holiday[1]]
		return holiday[2] ? rule(Number(holiday[2])) : nearest(rule, 0)
	}

	const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(phrase)
	if (iso) {
		const day = { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) }
		return realDay(day) ? day : null
	}

	for (let i = 0; i < 12; i++) {
		const name = `(?:${months[i]}|${months[i].slice(0, 3)})`
		const written = new RegExp(`^(?:${name} (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?|(\\d{1,2})(?:st|nd|rd|th)? (?:of )?${name}(?:,? (\\d{4}))?)$`).exec(phrase)
		if (!written) continue
		const day = Number(written[1] ?? written[3])
		const year = written[2] ?? written[4]
		const on = (y: number): CalendarDay => ({ year: y, month: i + 1, day })
		const found = year ? on(Number(year)) : nearest(on, 30)
		return realDay(found) ? found : null
	}

	const weekday = weekdays.findIndex((name) => phrase === name || phrase === name.slice(0, 3) || phrase === `last ${name}`)
	if (weekday !== -1) {
		const todayIndex = weekdayIndex(todaySerial)
		if (past) return add(-((todayIndex - weekday + 7) % 7 || (phrase.startsWith('last ') ? 7 : 0)))
		const ahead = (weekday - todayIndex + 7) % 7
		return add(ahead === 0 && isNext ? 7 : ahead)
	}
	if (phrase === 'week' && isNext) return add((8 - weekdayIndex(todaySerial)) % 7 || 7)
	return null
}
