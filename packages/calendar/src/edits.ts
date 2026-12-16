/*
	──────────────────────────────
	   Changing repeating events
	──────────────────────────────
	Works out what to write when one occurrence is moved, deleted or split off.
	Returns small property edits (never a rewritten note), so the plugin applies
	them with `processFrontMatter` and the app sends them as `set-properties`.
*/

import { addDays, addMinutes, daysBetween, daysInMonth, dayTime, parts, weekday, type Day } from './dates';
import { endOf, listOf, prop, PROP, type CalEvent } from './event';
import { formatChange, formatPause, parseChange, type Change } from './exceptions';
import type { Occurrence } from './expand';
import { nameForSplit } from './names';
import { formatRule } from './repeat';

/** Edits to one note's properties. Lists are changed item by item, so two devices adding items both keep theirs. */
export interface PropertyPatch {
	/** Properties to set (replacing their value); a number stays a number (`Deadline: 7`). */
	set: Record<string, string | number | string[]>;
	/** Properties to remove. */
	remove: string[];
	/** Items to add to list properties. */
	add: Record<string, string[]>;
	/** Items to remove from list properties (matched as written). */
	drop: Record<string, string[]>;
}

/** A note to create alongside a patch. */
export interface NewEventNote {
	/** Note name without `.md`. */
	name: string;
	properties: Record<string, string | string[]>;
	body: string;
}

/** What an edit does: a patch to the event's own note, and maybe a new note. */
export interface EditResult {
	patch: PropertyPatch;
	create: NewEventNote | null;
}

/** Which repetitions a change applies to. */
export type EditScope = 'one' | 'following' | 'all';

/** Where an occurrence should be after the edit, in the event's own wall clock. */
export interface NewTimes {
	start: Day;
	/** Null for all-day. */
	startMinutes: number | null;
	/** For timed events: the end day and time. For all-day: the last day. */
	end: Day;
	endMinutes: number | null;
}

const emptyPatch = (): PropertyPatch => ({ set: {}, remove: [], add: {}, drop: {} });

/** Writes a day or a day and time as stored in `Start`/`End`. */
export const writeWhen = (day: Day, minutes: number | null): string => (minutes === null ? day : dayTime(day, minutes));

/** The `Repeat Changes` entries as written in the note, by the original day they name. */
function changesByDay(properties: Record<string, unknown>): Map<Day, string> {
	const out = new Map<Day, string>();
	for (const item of listOf(prop(properties, PROP.changes))) {
		const c = parseChange(item);
		if (c) out.set(c.original, item);
	}
	return out;
}

/**
 * @description Moves or retimes one occurrence of an event.
 * @param event - the event as read
 * @param properties - the note's raw properties (copied into a new note for "following")
 * @param noteName - the note's name, for `Repeat Of` links
 * @param occurrence - the occurrence being changed
 * @param to - where it should be
 * @param scope - only this one, this and the following, or all of them
 */
export function moveOccurrence(event: CalEvent, properties: Record<string, unknown>, noteName: string, occurrence: Occurrence, to: NewTimes, scope: EditScope): EditResult {
	if (!event.rule || scope === 'all') return moveAll(event, properties, occurrence, to);
	if (scope === 'one') return moveOne(event, properties, occurrence, to);
	return moveFollowing(event, properties, noteName, occurrence, to);
}

function moveOne(event: CalEvent, properties: Record<string, unknown>, occurrence: Occurrence, to: NewTimes): EditResult {
	const patch = emptyPatch();
	const old = changesByDay(properties).get(occurrence.original);
	if (old) patch.drop[PROP.changes] = [old];
	const sameTimes = event.allDay ? to.startMinutes === null : to.startMinutes === event.startMinutes && (to.endMinutes ?? 0) === endOf({ ...event, start: to.start }).minutes;
	const change: Change = {
		original: occurrence.original,
		day: to.start === occurrence.original ? null : to.start,
		times: to.startMinutes === null || sameTimes ? null : { start: to.startMinutes, end: to.endMinutes ?? to.startMinutes + 60 }
	};
	// Moving it back where it belongs just removes the change.
	if (change.day !== null || change.times !== null) patch.add[PROP.changes] = [formatChange(change)];
	return { patch, create: null };
}

function moveAll(event: CalEvent, properties: Record<string, unknown>, occurrence: Occurrence, to: NewTimes): EditResult {
	const patch = emptyPatch();
	// Measured from where this repetition really is (a moved one isn't on its original day),
	// and its own change is dropped, so the repetition that was dragged follows the series.
	const dayShift = daysBetween(ownTimes(event, occurrence).start, to.start);
	const old = changesByDay(properties).get(occurrence.original);
	if (old) patch.drop[PROP.changes] = [old];
	const start = addDays(event.start, dayShift);
	if (to.startMinutes === null) {
		const days = daysBetween(to.start, to.end) + 1;
		patch.set[PROP.start] = start;
		if (days > 1) patch.set[PROP.end] = addDays(start, days - 1);
		else patch.remove.push(PROP.end);
	} else {
		const length = daysBetween(to.start, to.end) * 1440 + (to.endMinutes ?? 0) - to.startMinutes;
		const end = addMinutes(start, to.startMinutes, length > 0 ? length : 60);
		patch.set[PROP.start] = writeWhen(start, to.startMinutes);
		patch.set[PROP.end] = writeWhen(end.day, end.minutes);
	}
	const moved = shiftRule(event, dayShift, to.start);
	if (moved) patch.set[PROP.repeat] = moved;
	return { patch, create: null };
}

/**
 * @description The rule after every repetition moves `dayShift` days, landing the dragged one on `landed`;
 * null when the rule needs no change (it follows `Start`, or the shift is whole weeks for a weekly rule).
 * Weekly days shift ("Tue, Wed and Thu" one day later is "Wed, Thu and Fri"); a fixed day of the month
 * or year becomes the landed day's; "the 2nd Tuesday" becomes the landed day's weekday and position.
 */
function shiftRule(event: CalEvent, dayShift: number, landed: Day): string | null {
	const rule = event.rule;
	if (!rule || dayShift === 0) return null;
	if (rule.weekdays?.length) {
		if (dayShift % 7 === 0) return null;
		const weekdays = rule.weekdays.map((w) => ((((w - 1 + dayShift) % 7) + 7) % 7) + 1).sort((a, b) => a - b);
		return formatRule({ ...rule, weekdays });
	}
	const { m, d } = parts(landed);
	if (rule.freq === 'month' && rule.monthDay !== undefined) return formatRule({ ...rule, monthDay: rule.monthDay === -1 && d === daysInMonth(parts(landed).y, m) ? -1 : d });
	if (rule.freq === 'month' && rule.nth) {
		const n = d + 7 > daysInMonth(parts(landed).y, m) && rule.nth.n === -1 ? -1 : Math.ceil(d / 7);
		return formatRule({ ...rule, nth: { n: n > 5 ? -1 : n, weekday: weekday(landed) } });
	}
	if (rule.freq === 'year' && rule.yearDate) return formatRule({ ...rule, yearDate: { month: m, day: d } });
	return null;
}

function moveFollowing(event: CalEvent, properties: Record<string, unknown>, noteName: string, occurrence: Occurrence, to: NewTimes): EditResult {
	const patch = emptyPatch();
	patch.set[PROP.until] = addDays(occurrence.original, -1);
	const copy = copyProperties(properties);
	const dayShift = daysBetween(ownTimes(event, occurrence).start, to.start);
	copy[PROP.start] = writeWhen(to.start, to.startMinutes);
	if (to.startMinutes === null && to.end === to.start) delete copy[PROP.end];
	else copy[PROP.end] = writeWhen(to.end, to.endMinutes);
	const moved = shiftRule(event, dayShift, to.start);
	if (moved) copy[PROP.repeat] = moved;
	// Later pauses and changes move to the new note.
	const laterPauses = event.pauses.filter((p) => p.to >= occurrence.original);
	const changes = changesByDay(properties);
	// The dragged repetition's own change is replaced by the drag (the new note starts at `to`), not carried over.
	const ownChange = changes.get(occurrence.original);
	const laterChanges = [...changes].filter(([day]) => day > occurrence.original).map(([, text]) => text);
	if (ownChange) (patch.drop[PROP.changes] ??= []).push(ownChange);
	if (laterPauses.length) {
		patch.drop[PROP.pauses] = laterPauses.filter((p) => p.from >= occurrence.original).map(formatPause);
		copy[PROP.pauses] = laterPauses.map((p) => formatPause({ from: p.from < occurrence.original ? occurrence.original : p.from, to: p.to }));
	} else delete copy[PROP.pauses];
	if (laterChanges.length) {
		(patch.drop[PROP.changes] ??= []).push(...laterChanges);
		copy[PROP.changes] = laterChanges;
	} else delete copy[PROP.changes];
	copy[PROP.repeatOf] = `[[${noteName}]]`;
	const named = nameForSplit(event.title, to.start);
	copy[PROP.title] = named.title;
	return { patch, create: { name: named.name, properties: copy, body: `Continues [[${noteName}]].\n` } };
}

/**
 * @description Deletes one repetition: pauses its original day, and drops any change to it.
 */
export function deleteOccurrence(properties: Record<string, unknown>, occurrence: Occurrence): EditResult {
	const patch = emptyPatch();
	patch.add[PROP.pauses] = [occurrence.original];
	const old = changesByDay(properties).get(occurrence.original);
	if (old) patch.drop[PROP.changes] = [old];
	return { patch, create: null };
}

/**
 * @description Splits one repetition off into its own non-repeating note, and pauses it in the event.
 * The new note's name depends only on the title and day (see `nameForSplit`).
 */
export function splitOff(event: CalEvent, properties: Record<string, unknown>, noteName: string, occurrence: Occurrence): EditResult {
	const result = deleteOccurrence(properties, occurrence);
	const copy = copyProperties(properties);
	for (const key of [PROP.repeat, PROP.until, PROP.pauses, PROP.changes]) delete copy[key];
	// The occurrence is in the VIEWER's clock; the note keeps `Time Zone`, so write the event's own clock.
	const own = ownTimes(event, occurrence);
	copy[PROP.start] = writeWhen(own.start, own.startMinutes);
	if (own.startMinutes === null && own.end === own.start) delete copy[PROP.end];
	else copy[PROP.end] = writeWhen(own.end, own.endMinutes);
	copy[PROP.repeatOf] = `[[${noteName}]]`;
	const named = nameForSplit(event.title, own.start);
	copy[PROP.title] = named.title;
	return { patch: result.patch, create: { name: named.name, properties: copy, body: '' } };
}

/** A note's properties as plain strings and string lists, for copying into a new note. */
function copyProperties(properties: Record<string, unknown>): Record<string, string | string[]> {
	const out: Record<string, string | string[]> = {};
	for (const [k, v] of Object.entries(properties)) {
		if (v === null || v === undefined) continue;
		if (Array.isArray(v)) out[k] = listOf(v);
		else if (v instanceof Date) out[k] = v.toISOString().slice(0, 16).replace(/T00:00$/, '');
		else out[k] = String(v);
	}
	// Normalise the calendar keys to their canonical capitals.
	for (const name of Object.values(PROP)) {
		const key = Object.keys(out).find((k) => k.toLowerCase() === name.toLowerCase() && k !== name);
		if (key) {
			out[name] = out[key];
			delete out[key];
		}
	}
	return out;
}

/**
 * @description Applies a patch to a plain properties object (the plugin uses this inside `processFrontMatter`,
 * the server on its parsed frontmatter, tests directly).
 */
export function applyPatch(target: Record<string, unknown>, patch: PropertyPatch): void {
	const keyOf = (name: string) => Object.keys(target).find((k) => k.toLowerCase() === name.toLowerCase()) ?? name;
	for (const name of patch.remove) delete target[keyOf(name)];
	for (const [name, value] of Object.entries(patch.set)) target[keyOf(name)] = value;
	for (const [name, items] of Object.entries(patch.drop)) {
		const key = keyOf(name);
		if (!(key in target)) continue;
		const kept = listOf(target[key]).filter((x) => !items.includes(x));
		if (kept.length) target[key] = kept;
		else delete target[key];
	}
	for (const [name, items] of Object.entries(patch.add)) {
		const key = keyOf(name);
		const list = listOf(target[key]);
		for (const item of items) if (!list.includes(item)) list.push(item);
		target[key] = list;
	}
}

/**
 * @description Where an occurrence is in the EVENT's own wall clock (its `Time Zone`, or floating), rebuilt
 * from its original day and any `Repeat Changes` entry. Occurrences from `expand` are in the viewer's
 * clock; anything written back into the note (and every `NewTimes` passed in) must be in this one.
 */
export function ownTimes(event: CalEvent, occurrence: Occurrence): NewTimes {
	const change = occurrence.changed ? event.changes.find((c) => c.original === occurrence.original) : undefined;
	const day = change?.day ?? occurrence.original;
	if (event.allDay && !change?.times) return { start: day, startMinutes: null, end: addDays(day, event.length - 1), endMinutes: null };
	const startMinutes = change?.times?.start ?? event.startMinutes ?? 0;
	let length = event.allDay ? 60 : event.length;
	if (change?.times) length = change.times.end > change.times.start ? change.times.end - change.times.start : change.times.end + 1440 - change.times.start;
	const end = addMinutes(day, startMinutes, length);
	return { start: day, startMinutes, end: end.day, endMinutes: end.minutes };
}

/** Properties for a brand-new event, as the editor and quick add write them. */
export function newEventProperties(input: {
	start: Day;
	startMinutes: number | null;
	end?: { day: Day; minutes: number | null } | null;
	title?: string | null;
	repeat?: string | null;
	reminders?: string[] | null;
	location?: string | null;
}): Record<string, string | string[]> {
	const props: Record<string, string | string[]> = { [PROP.start]: writeWhen(input.start, input.startMinutes) };
	if (input.end) props[PROP.end] = writeWhen(input.end.day, input.end.minutes);
	if (input.title !== null && input.title !== undefined) props[PROP.title] = input.title;
	if (input.repeat) props[PROP.repeat] = input.repeat;
	if (input.reminders) props[PROP.reminders] = input.reminders;
	if (input.location) props[PROP.location] = input.location;
	return props;
}

/** The end of a quick-add or editor time range: an end before the start is the next day. */
export function rangeEnd(start: Day, startMinutes: number, endMinutes: number): { day: Day; minutes: number } {
	return { day: endMinutes > startMinutes ? start : addDays(start, 1), minutes: endMinutes };
}


