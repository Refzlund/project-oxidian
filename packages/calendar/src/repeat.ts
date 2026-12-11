/*
	──────────────────────────────
	      Plain-language rules
	──────────────────────────────
	Reads and writes `Repeat` values such as "Every week on Tue, Wed and Thu".
	Every rule this module writes, it reads back to the same rule.

	→ The words are English in the file whatever language the UI shows.
	→ GOTCHA: mirrored in the Kotlin port; add new forms to both and to the examples.
*/

import { MONTHS, WEEKDAYS } from './dates';

/** How often a rule repeats. */
export type Frequency = 'day' | 'week' | 'month' | 'year';

/**
 * A repeat rule. Fields not used by the frequency are absent.
 * The RFC 5545 equivalent is noted on each field.
 */
export interface Rule {
	/** FREQ. */
	freq: Frequency;
	/** INTERVAL: every `interval` days, weeks, months or years. */
	interval: number;
	/** BYDAY for weekly rules: ISO weekdays (1 = Monday), sorted. Absent means the start's weekday. */
	weekdays?: number[];
	/** "Every weekday": Monday to Friday, every day-frequency step. */
	workdays?: boolean;
	/** BYMONTHDAY for monthly rules: 1–31, or -1 for the last day. */
	monthDay?: number;
	/** BYDAY with a position for monthly rules: the `nth` (1–5, or -1 for last) `weekday`. */
	nth?: { n: number; weekday: number };
	/** BYMONTH + BYMONTHDAY for yearly rules ("on 24 July"). Absent means the start's day. */
	yearDate?: { month: number; day: number };
}

const SHORT = WEEKDAYS.map((w) => w.slice(0, 3));
const ORDINAL_WORDS = ['1st', '2nd', '3rd', '4th', '5th'];
const UNITS: Record<Frequency, [string, string]> = {
	day: ['day', 'days'],
	week: ['week', 'weeks'],
	month: ['month', 'months'],
	year: ['year', 'years']
};

/** The English ordinal suffix, as in "15th" or "22nd". */
export function ordinalWord(n: number): string {
	const tens = n % 100;
	if (tens >= 11 && tens <= 13) return `${n}th`;
	return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** Joins words as "a, b and c". */
export function joinAnd(words: string[]): string {
	if (words.length <= 1) return words.join('');
	return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/**
 * @description Writes a rule in the canonical plain-language form.
 * @param rule - a rule as read by `parseRule`, or built by the editor
 * @returns text that `parseRule` reads back to the same rule
 */
export function formatRule(rule: Rule): string {
	if (rule.workdays) return 'Every weekday';
	const [one, many] = UNITS[rule.freq];
	const head = rule.interval === 1 ? `Every ${one}` : `Every ${rule.interval} ${many}`;
	if (rule.freq === 'week' && rule.weekdays?.length) return `${head} on ${joinAnd(rule.weekdays.map((w) => SHORT[w - 1]))}`;
	if (rule.freq === 'month' && rule.monthDay !== undefined) {
		return `${head} on the ${rule.monthDay === -1 ? 'last day' : ordinalWord(rule.monthDay)}`;
	}
	if (rule.freq === 'month' && rule.nth) {
		const position = rule.nth.n === -1 ? 'last' : ORDINAL_WORDS[rule.nth.n - 1];
		return `${head} on the ${position} ${WEEKDAYS[rule.nth.weekday - 1]}`;
	}
	if (rule.freq === 'year' && rule.yearDate) return `${head} on ${rule.yearDate.day} ${MONTHS[rule.yearDate.month - 1]}`;
	return head;
}

/** Finds a weekday by any prefix of three letters or more ("tue", "Tuesday"); 0 when none. */
export function weekdayFromWord(word: string): number {
	const w = word.toLowerCase().replace(/[.,]$/, '');
	if (w.length < 3) return 0;
	return WEEKDAYS.findIndex((name) => name.toLowerCase().startsWith(w)) + 1;
}

/** Finds a month by any prefix of three letters or more; 0 when none. */
export function monthFromWord(word: string): number {
	const w = word.toLowerCase().replace(/[.,]$/, '');
	if (w.length < 3) return 0;
	return MONTHS.findIndex((name) => name.toLowerCase().startsWith(w)) + 1;
}

/**
 * @description Reads a `Repeat` value.
 * @param text - the value, any capitals
 * @returns the rule, or null when the text isn't a form this module writes
 */
export function parseRule(text: string): Rule | null {
	const words = text.trim().replace(/\s+/g, ' ').toLowerCase();
	if (words === 'every weekday') return { freq: 'day', interval: 1, workdays: true };
	const head = /^every (?:(\d+) )?(day|days|week|weeks|month|months|year|years)(?: on (.+))?$/.exec(words);
	if (!head) return null;
	const interval = head[1] ? Number(head[1]) : 1;
	const unit = head[2].replace(/s$/, '') as Frequency;
	// "Every 2 day" and "Every weeks" aren't forms we write.
	if ((interval === 1) !== !head[2].endsWith('s') || interval < 1 || interval > 999) return null;
	if (head[1] && interval === 1) return null;
	const rest = head[3];
	const rule: Rule = { freq: unit, interval };
	if (!rest) return rule;
	if (unit === 'week') {
		const days = rest.split(/, | and /).map(weekdayFromWord);
		if (days.some((d) => d === 0)) return null;
		rule.weekdays = [...new Set(days)].sort((a, b) => a - b);
		return rule;
	}
	if (unit === 'month') {
		if (rest === 'the last day') return { ...rule, monthDay: -1 };
		const day = /^the (\d{1,2})(?:st|nd|rd|th)$/.exec(rest);
		if (day) {
			const n = Number(day[1]);
			if (n < 1 || n > 31 || ordinalWord(n) !== rest.slice(4)) return null;
			return { ...rule, monthDay: n };
		}
		const nth = /^the (1st|2nd|3rd|4th|5th|last) (\w+)$/.exec(rest);
		if (!nth) return null;
		const w = weekdayFromWord(nth[2]);
		if (!w || WEEKDAYS[w - 1].toLowerCase() !== nth[2]) return null;
		return { ...rule, nth: { n: nth[1] === 'last' ? -1 : ORDINAL_WORDS.indexOf(nth[1]) + 1, weekday: w } };
	}
	if (unit === 'year') {
		const date = /^(\d{1,2}) (\w+)$/.exec(rest);
		if (!date) return null;
		const month = monthFromWord(date[2]);
		if (!month || MONTHS[month - 1].toLowerCase() !== date[2] || +date[1] < 1 || +date[1] > 31) return null;
		return { ...rule, yearDate: { month, day: +date[1] } };
	}
	return null;
}
