/*
	──────────────────────────────
	      Reading an event note
	──────────────────────────────
	Turns a note's properties into a `CalEvent`. Nothing here throws: anything
	unreadable is kept as written and reported in `problems`, and the event
	falls back to happening once, on its `Start`.
*/

import { addDays, addMinutes, daysBetween, isZone, parseWhen, type Day } from './dates';
import { isDoneValue, parseDeadline } from './deadline';
import { parseChange, parsePause, type Change, type Pause } from './exceptions';
import { parseReminder, type Reminder } from './reminders';
import { parseRule, type Rule } from './repeat';

/** The property names, fixed so the phone app reads the same ones. */
export const PROP = {
	start: 'Start',
	end: 'End',
	title: 'Title',
	repeat: 'Repeat',
	until: 'Repeat Until',
	pauses: 'Repeat Pauses',
	changes: 'Repeat Changes',
	repeatOf: 'Repeat Of',
	reminders: 'Reminders',
	location: 'Location',
	color: 'Color',
	zone: 'Time Zone',
	ink: 'Ink',
	deadline: 'Deadline',
	done: 'Done'
} as const;

/** One thing in a note's calendar properties that couldn't be read, kept for the editor to underline. */
export interface Problem {
	/** The property it's in. */
	prop: string;
	/** The text as written. */
	text: string;
}

/** An event, read from a note's properties. */
export interface CalEvent {
	/** The title shown: `Title` when set (even empty), otherwise the note's name. */
	title: string;
	/** First day, in the event's own zone. */
	start: Day;
	/** Start time in minutes after midnight; null for all-day events. */
	startMinutes: number | null;
	/** Length in minutes for timed events, or in days (at least 1) for all-day events. */
	length: number;
	/** True when `Start` holds a date alone. */
	allDay: boolean;
	/** The repeat rule; null when the event doesn't repeat or `Repeat` is unreadable. */
	rule: Rule | null;
	/** `Repeat Until`, the last day a repetition may fall on. */
	until: Day | null;
	pauses: Pause[];
	changes: Change[];
	/** The event's reminders; `'default'` when the note doesn't say, `[]` for none. */
	reminders: Reminder[] | 'default';
	color: string | null;
	/** `Time Zone`, when set and known; floating otherwise. Ignored for all-day events. */
	zone: string | null;
	/** True for handwriting notes, which never remind and are drawn inside their day. */
	ink: boolean;
	location: string | null;
	/** `Deadline`: the lead-up in minutes before the start that the entry is present as a deadline; null when it isn't one. */
	deadline: number | null;
	/** True when `Done` says the entry is done (see `isDoneValue`). */
	done: boolean;
	/** Everything that couldn't be read. */
	problems: Problem[];
}

/** Finds a property regardless of capitals, as Obsidian does. */
export function prop(properties: Record<string, unknown>, name: string): unknown {
	if (name in properties) return properties[name];
	const lower = name.toLowerCase();
	for (const [k, v] of Object.entries(properties)) if (k.toLowerCase() === lower) return v;
	return undefined;
}

/** A property as a list of non-empty strings: a lone string becomes one item. */
export function listOf(value: unknown): string[] {
	if (value === null || value === undefined) return [];
	const items = Array.isArray(value) ? value : [value];
	return items.filter((x) => x !== null && x !== undefined).map((x) => (x instanceof Date ? x.toISOString().slice(0, 10) : String(x).trim())).filter(Boolean);
}

const text = (value: unknown): string | null => {
	if (typeof value === 'string') return value.trim() || null;
	if (typeof value === 'number') return String(value);
	return null;
};

/**
 * @description Reads an event from a note's properties.
 * @param properties - the note's frontmatter, as Obsidian or `packages/metadata` read it
 * @param noteName - the note's name without `.md`, the title when `Title` isn't set
 * @returns the event, or null when the note has no readable `Start` (it isn't an event)
 */
export function readEvent(properties: Record<string, unknown>, noteName: string): CalEvent | null {
	const problems: Problem[] = [];
	const start = parseWhen(prop(properties, PROP.start));
	if (!start) return null;

	const rawEnd = prop(properties, PROP.end);
	const end = rawEnd === undefined || rawEnd === null || rawEnd === '' ? null : parseWhen(rawEnd);
	if (rawEnd !== undefined && rawEnd !== null && rawEnd !== '' && !end) problems.push({ prop: PROP.end, text: String(rawEnd) });
	const allDay = start.minutes === null;
	let length = allDay ? 1 : 60;
	if (end) {
		if (allDay) {
			const days = daysBetween(start.day, end.day) + 1;
			if (days >= 1) length = days;
			else problems.push({ prop: PROP.end, text: String(rawEnd) });
		} else {
			const endMinutes = end.minutes ?? 0;
			const minutes = daysBetween(start.day, end.day) * 1440 + endMinutes - (start.minutes ?? 0);
			if (minutes > 0) length = minutes;
			else problems.push({ prop: PROP.end, text: String(rawEnd) });
		}
	}

	const repeatText = text(prop(properties, PROP.repeat));
	const rule = repeatText ? parseRule(repeatText) : null;
	if (repeatText && !rule) problems.push({ prop: PROP.repeat, text: repeatText });

	const untilRaw = prop(properties, PROP.until);
	const untilWhen = untilRaw === undefined || untilRaw === null || untilRaw === '' ? null : parseWhen(untilRaw);
	if (untilRaw !== undefined && untilRaw !== null && untilRaw !== '' && !untilWhen) problems.push({ prop: PROP.until, text: String(untilRaw) });

	const pauses: Pause[] = [];
	for (const item of listOf(prop(properties, PROP.pauses))) {
		const p = parsePause(item);
		if (p) pauses.push(p);
		else problems.push({ prop: PROP.pauses, text: item });
	}
	const changes: Change[] = [];
	for (const item of listOf(prop(properties, PROP.changes))) {
		const c = parseChange(item);
		if (c) changes.push(c);
		else problems.push({ prop: PROP.changes, text: item });
	}

	const reminders = readReminders(properties, problems);

	const zoneText = text(prop(properties, PROP.zone));
	let zone: string | null = null;
	if (zoneText && !allDay) {
		if (isZone(zoneText)) zone = zoneText;
		else problems.push({ prop: PROP.zone, text: zoneText });
	}

	const deadlineRaw = prop(properties, PROP.deadline);
	const hasDeadline = deadlineRaw !== undefined && deadlineRaw !== null && deadlineRaw !== '';
	const deadline = hasDeadline ? parseDeadline(deadlineRaw) : null;
	if (hasDeadline && deadline === null) problems.push({ prop: PROP.deadline, text: String(deadlineRaw) });

	const titleValue = prop(properties, PROP.title);
	const title = typeof titleValue === 'string' ? titleValue : noteName;
	const inkValue = prop(properties, PROP.ink);
	return {
		title,
		start: start.day,
		startMinutes: start.minutes,
		length,
		allDay,
		rule,
		until: untilWhen?.day ?? null,
		pauses,
		changes,
		reminders,
		color: text(prop(properties, PROP.color)),
		zone,
		ink: inkValue === true || inkValue === 'true',
		location: text(prop(properties, PROP.location)),
		deadline,
		done: isDoneValue(prop(properties, PROP.done)),
		problems
	};
}

function readReminders(properties: Record<string, unknown>, problems: Problem[]): Reminder[] | 'default' {
	const lower = PROP.reminders.toLowerCase();
	const key = Object.keys(properties).find((k) => k.toLowerCase() === lower);
	// A missing property uses the defaults; a property with no value (a cleared list) means none.
	if (key === undefined) return 'default';
	const out: Reminder[] = [];
	for (const item of listOf(properties[key])) {
		const r = parseReminder(item);
		if (r === 'none') return [];
		if (r) out.push(r);
		else problems.push({ prop: PROP.reminders, text: item });
	}
	return out;
}

/** The day and time an event ends, in its own zone (all-day: the last day, minutes null). */
export function endOf(event: Pick<CalEvent, 'start' | 'startMinutes' | 'length' | 'allDay'>): { day: Day; minutes: number | null } {
	if (event.allDay) return { day: addDays(event.start, event.length - 1), minutes: null };
	const end = addMinutes(event.start, event.startMinutes ?? 0, event.length);
	return { day: end.day, minutes: end.minutes };
}
