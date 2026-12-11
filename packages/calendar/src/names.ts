/*
	──────────────────────────────
	    Titles and note names
	──────────────────────────────
	The title is normally the note's name. When it can't be (taken, characters a
	file name can't hold, empty), the note gets another name and `Title` holds the
	exact title. The server's `add-note` and the plugin both use this, so a
	note made on the phone is named as one made on the computer.
*/

import { clock, type Day } from './dates';

/** Characters a note name can't hold in Obsidian or on Windows, Android and iOS file systems. */
const FORBIDDEN = /[\\/:*?"<>|#^[\]]/g;

/** A title made safe to use as a note name (may be empty). */
export const cleanName = (title: string): string => title.replace(FORBIDDEN, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 180);

/** What a new event's note is called, and whether `Title` must hold the exact title. */
export interface NamedNote {
	/** The note name, without `.md`. */
	name: string;
	/** The exact title for `Title`, or null when the name already is the title. */
	title: string | null;
}

/**
 * @description Names a new event note.
 * @param title - the title as typed, possibly empty
 * @param day - the event's first day
 * @param minutes - its start time, for naming an untitled event; null for all-day
 * @param taken - whether a note of that name already exists in the target folder
 */
export function nameForEvent(title: string, day: Day, minutes: number | null, taken: (name: string) => boolean): NamedNote {
	const clean = cleanName(title);
	if (!clean) {
		const base = `Event ${day}${minutes === null ? '' : ` ${clock(minutes).replace(':', '.')}`}`;
		return { name: unique(base, taken), title };
	}
	if (!taken(clean)) return { name: clean, title: clean === title ? null : title };
	return { name: unique(`${clean} ${day}`, taken), title };
}

/**
 * @description Names a note split off from (or continuing) a repeating event. The name depends only on the
 * title and the day, so two devices splitting the same repetition reach the same note. `title` is ALWAYS
 * the exact title: the name carries the day, so without `Title` the note would show as "Gym 2026-12-17".
 */
export function nameForSplit(title: string, day: Day): { name: string; title: string } {
	const clean = cleanName(title) || 'Event';
	return { name: `${clean} ${day}`, title };
}

/** What a note already at a split's name is, as far as reusing it goes. */
export type ExistingSplit = 'free' | 'same' | 'other';

/**
 * @description Picks the note a split (or "this and the following") writes. A note already at the name is
 * reused ONLY when it is this very split (`same`: its `Repeat Of` names this event and its `Start` is the
 * day) — another device made it at the same time. Any other note there (`other`, say a one-off
 * "Gym 2026-12-17") is never touched; the split takes the next free name instead.
 * @param existing - what is at a name now
 * @returns the name, and whether to reuse the note there rather than create one
 */
export function pickSplitName(title: string, day: Day, existing: (name: string) => ExistingSplit): { name: string; title: string; reuse: boolean } {
	const named = nameForSplit(title, day);
	for (let n = 1; ; n++) {
		const name = n === 1 ? named.name : `${named.name} ${n}`;
		const state = existing(name);
		if (state === 'free') return { name, title, reuse: false };
		if (state === 'same') return { name, title, reuse: true };
	}
}

function unique(base: string, taken: (name: string) => boolean): string {
	if (!taken(base)) return base;
	for (let n = 2; ; n++) if (!taken(`${base} ${n}`)) return `${base} ${n}`;
}
