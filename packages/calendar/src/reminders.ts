/*
	──────────────────────────────
	          Reminders
	──────────────────────────────
	`Reminders` entries: `10 minutes before`, `1 hour before`, `2 days before`,
	`At the start`, `1 day before at 09:00`, `On the day at 08:00`, or `None`.

	→ For ALL-DAY events, "N days/weeks before" without "at" means at 09:00 that
	  day, and minute/hour offsets count back from midnight at the start of the day.
*/

import { clock, parseClock } from './dates';

/** One reminder. */
export type Reminder =
	/** A fixed time before the start. */
	| { kind: 'before'; minutes: number }
	/** On a day before (0 = the event's own day), at a clock time. For all-day events. */
	| { kind: 'dayAt'; days: number; at: number };

const UNIT_MINUTES: Record<string, number> = { minute: 1, hour: 60, day: 1440, week: 10080 };

/** The clock time an all-day "N days before" reminder rings at. */
export const ALL_DAY_REMINDER_TIME = 9 * 60;

/** Reads one entry: a reminder, `'none'` for `None`, or null when unreadable. */
export function parseReminder(text: string): Reminder | 'none' | null {
	const t = text.trim().replace(/\s+/g, ' ').toLowerCase();
	if (t === 'none') return 'none';
	if (t === 'at the start') return { kind: 'before', minutes: 0 };
	const onDay = /^on the day at (\d{1,2}:\d{2})$/.exec(t);
	if (onDay) {
		const at = parseClock(onDay[1]);
		return at === null ? null : { kind: 'dayAt', days: 0, at };
	}
	const daysAt = /^(\d+) (day|days|week|weeks) before at (\d{1,2}:\d{2})$/.exec(t);
	if (daysAt) {
		const at = parseClock(daysAt[3]);
		if (at === null || !pluralOk(+daysAt[1], daysAt[2])) return null;
		const days = +daysAt[1] * (daysAt[2].startsWith('week') ? 7 : 1);
		return { kind: 'dayAt', days, at };
	}
	const before = /^(\d+) (minute|minutes|hour|hours|day|days|week|weeks) before$/.exec(t);
	if (!before || !pluralOk(+before[1], before[2])) return null;
	return { kind: 'before', minutes: +before[1] * UNIT_MINUTES[before[2].replace(/s$/, '')] };
}

const pluralOk = (n: number, unit: string) => n >= 1 && n <= 9999 && (n === 1) === !unit.endsWith('s');

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;

/** Writes a reminder in its canonical form. */
export function formatReminder(r: Reminder | 'none'): string {
	if (r === 'none') return 'None';
	if (r.kind === 'dayAt') {
		if (r.days === 0) return `On the day at ${clock(r.at)}`;
		const span = r.days % 7 === 0 ? plural(r.days / 7, 'week') : plural(r.days, 'day');
		return `${span} before at ${clock(r.at)}`;
	}
	const m = r.minutes;
	if (m === 0) return 'At the start';
	if (m % 10080 === 0) return `${plural(m / 10080, 'week')} before`;
	if (m % 1440 === 0) return `${plural(m / 1440, 'day')} before`;
	if (m % 60 === 0) return `${plural(m / 60, 'hour')} before`;
	return `${plural(m, 'minute')} before`;
}

/** The built-in defaults when neither the note nor the Calendars note sets reminders. */
export const BUILT_IN_DEFAULTS = {
	timed: [{ kind: 'before', minutes: 10 }] as Reminder[],
	allDay: [{ kind: 'dayAt', days: 0, at: ALL_DAY_REMINDER_TIME }] as Reminder[]
};

/** The choices the editors offer, in order, for timed and all-day events. */
export const REMINDER_CHOICES = {
	timed: ['At the start', '5 minutes before', '10 minutes before', '15 minutes before', '30 minutes before', '1 hour before', '2 hours before', '1 day before', '2 days before', '1 week before'],
	allDay: ['On the day at 09:00', 'On the day at 08:00', '1 day before at 09:00', '2 days before at 09:00', '1 week before at 09:00']
};
