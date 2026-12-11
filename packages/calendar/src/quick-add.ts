/*
	──────────────────────────────
	          Quick add
	──────────────────────────────
	One line to an event: "7 AM jogging", "Lunch with Oliver friday 12-13 at Café Ny",
	"Dentist 3/2 14:30 remind 1 day before", "Gym every tue thu 18:00".
	English only for now. Numeric dates are DAY first (3/2 is 3 February).

	→ The same parser runs in Obsidian and in the phone app, so a line means the same on both.
*/

import { addDays, clock, dayOf, daysInMonth, parts, weekday, type Day } from './dates';
import { formatReminder, parseReminder } from './reminders';
import { formatRule, monthFromWord, weekdayFromWord, type Rule } from './repeat';

/** What a quick-add line means. */
export interface QuickEvent {
	title: string;
	start: Day;
	/** Null for all-day. */
	startMinutes: number | null;
	/** End time when a range was given (may be before start: the next day). */
	endMinutes: number | null;
	/** `Repeat` text, when the line asked to repeat. */
	repeat: string | null;
	/** `Reminders` entries, when the line set any. */
	reminders: string[] | null;
	/** What to search for as the location. */
	location: string | null;
}

const TIME = String.raw`(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?`;
const UNIT = String.raw`(?:minute|minutes|min|mins|hour|hours|h|day|days|week|weeks)`;

function toMinutes(h: string, m: string | undefined, ampm: string | undefined): number | null {
	let hour = Number(h);
	const minute = m ? Number(m) : 0;
	if (minute > 59) return null;
	if (ampm) {
		if (hour < 1 || hour > 12) return null;
		const pm = ampm.startsWith('p');
		hour = (hour % 12) + (pm ? 12 : 0);
	} else if (hour > 23) return null;
	return hour * 60 + minute;
}

/**
 * @description Reads a quick-add line.
 * @param line - what was typed
 * @param today - the device's current day
 * @param nowMinutes - minutes after midnight now, so "7 AM" after 07:00 means tomorrow
 * @returns the event, or null when no title is left
 */
export function parseQuickAdd(line: string, today: Day, nowMinutes: number): QuickEvent | null {
	let rest = ` ${line.trim().replace(/\s+/g, ' ')} `;
	const take = (re: RegExp): RegExpExecArray | null => {
		const m = re.exec(rest);
		if (m) rest = rest.slice(0, m.index) + ' ' + rest.slice(m.index + m[0].length);
		return m;
	};

	// Reminders: "remind 1 day before", "remind me 10 min before".
	let reminders: string[] | null = null;
	const remind = take(new RegExp(String.raw` remind(?: me)? (\d+) ?(${UNIT}) before(?: at (\d{1,2}:\d{2}))? `, 'i'));
	if (remind) {
		const unit = remind[2].toLowerCase().replace(/^mins?$/, 'minute').replace(/^h$/, 'hour').replace(/s$/, '');
		const n = Number(remind[1]);
		const text = `${n} ${unit}${n === 1 ? '' : 's'} before${remind[3] ? ` at ${remind[3]}` : ''}`;
		const r = parseReminder(text);
		if (r && r !== 'none') reminders = [formatReminder(r)];
	}

	// Repeating: "every day", "every weekday", "every tue thu", "every 2 weeks on mon", "every month", "every year".
	let rule: Rule | null = null;
	const every = take(/ every(?: (\d+))?(?: (days?|weekdays?|weeks?|months?|years?))?((?:,? (?:and |on )?(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*)*) /i);
	if (every) {
		const interval = every[1] ? Number(every[1]) : 1;
		const unit = every[2]?.toLowerCase().replace(/s$/, '');
		const days = (every[3] ?? '').split(/[ ,]+/).map(weekdayFromWord).filter(Boolean);
		if (unit === 'weekday') rule = { freq: 'day', interval: 1, workdays: true };
		else if (days.length) rule = { freq: 'week', interval, weekdays: [...new Set(days)].sort((a, b) => a - b) };
		else if (unit === 'day' || unit === 'week' || unit === 'month' || unit === 'year') rule = { freq: unit, interval };
	}

	// All day.
	const allDayWords = take(/ all[- ]day /i);

	// Times: "12-13", "12:00-13:30", "7-9pm", "7 AM", "at 19:00", "kl 7".
	let startMinutes: number | null = null;
	let endMinutes: number | null = null;
	const range = take(new RegExp(String.raw` (?:at |from )?${TIME} ?(?:-|–|to) ?${TIME} `, 'i'));
	if (range) {
		const endAmPm = range[6]?.toLowerCase();
		startMinutes = toMinutes(range[1], range[2], range[3]?.toLowerCase() ?? endAmPm);
		endMinutes = toMinutes(range[4], range[5], endAmPm);
		// "7-9pm" where 7pm would be after the end is unusual; "11-1pm" means 11 am.
		if (startMinutes !== null && endMinutes !== null && !range[3] && endAmPm && startMinutes > endMinutes) startMinutes -= 12 * 60;
	} else {
		const single = take(new RegExp(String.raw` (?:at )?(\d{1,2}[:.]\d{2}|\d{1,2} ?(?:am|pm|a\.m\.|p\.m\.)) `, 'i'));
		if (single) {
			const m = new RegExp(`^${TIME}$`, 'i').exec(single[1].replace(' ', ''));
			if (m) startMinutes = toMinutes(m[1], m[2], m[3]?.toLowerCase());
		}
	}
	if (startMinutes === null) endMinutes = null;

	// Dates: "today", "tomorrow", weekdays, "3/2", "3/2/2027", "2027-02-03", "24 dec", "dec 24".
	let day: Day | null = null;
	const iso = take(/ (\d{4})-(\d{2})-(\d{2}) /);
	const numeric = !iso && take(/ (?:on )?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))? /);
	const named = !iso && !numeric && takeNamedDate();
	const relative = !iso && !numeric && !named && take(/ (today|tonight|tomorrow|(?:on |next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)) /i);
	function takeNamedDate(): { day: number; month: number; year?: number } | null {
		// "24 dec" or "dec 24", only where the word really is a month ("dinner 24" isn't).
		const re = / (?:on )?(?:(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3,9})|([a-z]{3,9}) (\d{1,2})(?:st|nd|rd|th)?)(?: (\d{4}))?(?= )/gi;
		for (let m = re.exec(rest); m; m = re.exec(rest)) {
			const month = monthFromWord(m[2] ?? m[3]);
			// Matches can overlap ("dinner 24 dec"): retry one character on.
			if (!month) {
				re.lastIndex = m.index + 1;
				continue;
			}
			rest = rest.slice(0, m.index) + ' ' + rest.slice(m.index + m[0].length);
			return { day: Number(m[1] ?? m[4]), month, year: m[5] ? Number(m[5]) : undefined };
		}
		return null;
	}
	const t = parts(today);
	const futureDay = (d: number, m: number, y?: number): Day | null => {
		if (y !== undefined) return d >= 1 && d <= daysInMonth(y, m) ? dayOf(y, m, d) : null;
		for (const year of [t.y, t.y + 1]) {
			if (m < 1 || m > 12 || d < 1 || d > daysInMonth(year, m)) continue;
			const candidate = dayOf(year, m, d);
			if (candidate >= today) return candidate;
		}
		return null;
	};
	if (iso) day = futureDay(+iso[3], +iso[2], +iso[1]);
	else if (numeric) {
		const year = numeric[3] ? (numeric[3].length === 2 ? 2000 + +numeric[3] : +numeric[3]) : undefined;
		day = futureDay(+numeric[1], +numeric[2], year);
	} else if (named) {
		day = futureDay(named.day, named.month, named.year);
	} else if (relative) {
		const word = relative[1].toLowerCase().replace(/^(on|next) /, '');
		if (word === 'today' || word === 'tonight') day = today;
		else if (word === 'tomorrow') day = addDays(today, 1);
		else {
			// "friday" on a Friday is today; "next friday" is a week on.
			const ahead = (weekdayFromWord(word) - weekday(today) + 7) % 7;
			const next = relative[1].toLowerCase().startsWith('next');
			day = addDays(today, next && ahead === 0 ? 7 : ahead);
		}
	}

	// Location: "at Café Ny" (whatever follows "at", after times were taken).
	let location: string | null = null;
	const at = take(/ (?:at|@) (.+?) $/i);
	if (at) location = at[1].trim() || null;

	const title = rest.replace(/\s+/g, ' ').trim();
	if (!title) return null;

	if (!day) {
		if (rule?.weekdays?.length) {
			// Start on the first matching weekday from today.
			const ahead = Math.min(...rule.weekdays.map((w) => (w - weekday(today) + 7) % 7));
			day = addDays(today, ahead);
		} else day = startMinutes !== null && startMinutes <= nowMinutes && !rule ? addDays(today, 1) : today;
	}
	if (allDayWords) {
		startMinutes = null;
		endMinutes = null;
	}
	return { title, start: day, startMinutes, endMinutes, repeat: rule ? formatRule(rule) : null, reminders, location };
}

/** A one-line summary of what a quick-add line understood, for showing before saving. */
export function describeQuick(q: QuickEvent): string {
	const p = parts(q.start);
	const weekdayName = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][weekday(q.start) - 1];
	const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][p.m - 1];
	const when = q.startMinutes === null ? 'All day' : q.endMinutes !== null ? `${clock(q.startMinutes)}–${clock(q.endMinutes)}` : clock(q.startMinutes);
	return [`${q.title}`, `${weekdayName} ${p.d} ${month}, ${when}`, q.repeat, q.location, q.reminders?.join(', ')].filter(Boolean).join(' · ');
}
