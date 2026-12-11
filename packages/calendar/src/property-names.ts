/*
	──────────────────────────────
	   Which properties are read
	──────────────────────────────
	Every calendar field (Start, End, Repeat, …) is read from a LIST of property names, first one a
	note has wins: one person's vault says `Start`, another's `Start Date` or `Due`. The vault's lists
	live in the Calendars note (`Property Names`), and a Bases view can override them for itself.

	→ KEY: readers never see the note's own names. `canonical()` copies a note's properties under the
	  standard names (`PROP`) at the door, so every reader below keeps reading `PROP.start` etc.; writers
	  build patches in standard names too, and `toNoteKeys()` turns them back into the note's own names
	  at the last step (the name the note already uses, else the list's first name).
	→ KEY: the standard name is always the LAST fallback, listed or not. Notes made by other devices,
	  handwriting notes and notes made before the lists changed keep working.
	→ `Location Coordinates` follows `Location`: a note that keeps its place in `Place` keeps the
	  coordinates in `Place Coordinates`.
*/

import { PROP, readEvent, type CalEvent } from './event';
import type { PropertyPatch } from './edits';

/** A calendar field: a key of `PROP`. */
export type Field = keyof typeof PROP;

/** Every field, in `PROP`'s order (the order settings show them in). */
export const FIELDS = Object.keys(PROP) as Field[];

/** For each field, the property names to read it from, first match wins. */
export type PropertyNames = Readonly<Record<Field, readonly string[]>>;

/** The lists when nothing is configured: each field read from its standard name only. */
export const DEFAULT_NAMES: PropertyNames = Object.fromEntries(FIELDS.map((f) => [f, [PROP[f]]])) as unknown as PropertyNames;

/** The coordinates property that goes with a location property. */
export const coordinatesOf = (locationKey: string): string => `${locationKey.trim()} Coordinates`;

/**
 * @description The lists to use: `overrides` where they name something, `base` elsewhere, each with the
 * standard name added last when missing (see the file header).
 * @param overrides - per field, names to read in order; an empty or missing list keeps `base`'s
 * @param base - the lists overridden (the vault's, when a view overrides them)
 */
export function propertyNames(overrides?: Partial<Record<Field, readonly string[]>> | null, base: PropertyNames = DEFAULT_NAMES): PropertyNames {
	const out = {} as Record<Field, string[]>;
	for (const field of FIELDS) {
		const own = (overrides?.[field] ?? []).map((n) => n.trim()).filter(Boolean);
		const list = own.length ? own : [...base[field]];
		const unique: string[] = [];
		for (const name of [...list, PROP[field]]) if (!unique.some((u) => u.toLowerCase() === name.toLowerCase())) unique.push(name);
		out[field] = unique;
	}
	return out;
}

/** True when the lists are only the standard names: nothing to translate. */
export function isDefaultNames(names: PropertyNames): boolean {
	return FIELDS.every((f) => names[f].length === 1 && names[f][0] === PROP[f]);
}

/** A note's properties under the standard names, and the note's own key for each field it has. */
export interface Canonical {
	/** All the note's properties; each field's value is under its standard name (its own keys removed). */
	properties: Record<string, unknown>;
	/** The key the note uses for each field it has, as written in the note. */
	keys: Partial<Record<Field, string>>;
}

/** The note's actual key matching a name, regardless of capitals (as Obsidian matches properties). */
function keyFor(properties: Record<string, unknown>, name: string): string | undefined {
	if (Object.hasOwn(properties, name)) return name;
	const lower = name.toLowerCase();
	return Object.keys(properties).find((k) => k.toLowerCase() === lower);
}

/**
 * @description Copies a note's properties so each field sits under its standard name (see the header).
 * An empty value counts as present: a note that has `Start Date:` blank and `Start` set reads blank,
 * as the first-listed name says.
 * @param properties - the note's properties as written
 * @param names - the lists in effect
 * @example canonical({ 'Start Date': '2026-12-11' }, propertyNames({ start: ['Start Date'] })).properties
 *   // { Start: '2026-12-11' }
 */
export function canonical(properties: Record<string, unknown>, names: PropertyNames): Canonical {
	const out: Record<string, unknown> = { ...properties };
	const keys: Partial<Record<Field, string>> = {};
	const claimed = new Set<string>();
	for (const field of FIELDS) {
		let key: string | undefined;
		for (const name of names[field]) {
			key = keyFor(properties, name);
			if (key !== undefined) break;
		}
		// Every key this field could come from leaves `out`, so a lower-priority alias is never read as another field.
		for (const name of names[field]) {
			const k = keyFor(properties, name);
			if (k !== undefined && !claimed.has(k)) delete out[k];
		}
		if (key === undefined) continue;
		keys[field] = key;
		claimed.add(key);
		out[PROP[field]] = properties[key];
	}
	// The coordinates follow the location's key.
	if (keys.location && keys.location !== PROP.location) {
		const own = keyFor(properties, coordinatesOf(keys.location));
		const standard = keyFor(out, coordinatesOf(PROP.location));
		// Delete both, THEN write: `own` can be the very key `standard` names (a location key that differs
		// only in capitals, `location`), and deleting after writing lost the coordinates.
		if (standard !== undefined) delete out[standard];
		if (own !== undefined) {
			delete out[own];
			out[coordinatesOf(PROP.location)] = properties[own];
		}
	}
	return { properties: out, keys };
}

/** The standard name a property name stands for, with the field when it's one; the coordinates map to `location`. */
function fieldOf(standardName: string): { field: Field; coordinates: boolean } | null {
	const lower = standardName.toLowerCase();
	for (const field of FIELDS) {
		if (PROP[field].toLowerCase() === lower) return { field, coordinates: false };
	}
	if (lower === coordinatesOf(PROP.location).toLowerCase()) return { field: 'location', coordinates: true };
	return null;
}

/**
 * @description The note's own name for a standard property name: the key the note already uses for that
 * field, else the list's first name. Names that aren't a calendar field pass through.
 * @param standardName - a name from `PROP` (or `Location Coordinates`), or any other property
 * @param keys - the note's own keys (from `canonical`); empty for a new note
 * @param names - the lists in effect
 */
export function noteKey(standardName: string, keys: Partial<Record<Field, string>>, names: PropertyNames): string {
	const hit = fieldOf(standardName);
	if (!hit) return standardName;
	const base = keys[hit.field] ?? names[hit.field][0];
	return hit.coordinates ? coordinatesOf(base) : base;
}

/**
 * @description Every name a standard property can be read from: the field's whole list (in the coordinates
 * form for `Location Coordinates`). A REMOVAL must clear them all, or a lower-listed name the note also has
 * becomes the field's value. Empty for a name that isn't a calendar field.
 */
export function namesFor(standardName: string, names: PropertyNames): string[] {
	const hit = fieldOf(standardName);
	if (!hit) return [];
	return hit.coordinates ? names[hit.field].map(coordinatesOf) : [...names[hit.field]];
}

/** @description A patch written in standard names, in the note's own names (see `noteKey`). */
export function toNoteKeys(patch: PropertyPatch, keys: Partial<Record<Field, string>>, names: PropertyNames): PropertyPatch {
	const rename = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).map(([k, v]) => [noteKey(k, keys, names), v]));
	return {
		set: rename(patch.set),
		remove: patch.remove.map((k) => noteKey(k, keys, names)),
		add: rename(patch.add),
		drop: rename(patch.drop)
	};
}

/** @description A new note's properties, written in standard names, in the lists' first names. */
export function toNoteProperties<T>(properties: Record<string, T>, names: PropertyNames): Record<string, T> {
	return Object.fromEntries(Object.entries(properties).map(([k, v]) => [noteKey(k, {}, names), v]));
}

/** Writes one field's list as the Calendars note keeps it: `Start: Start, Start Date`. */
export function formatNamesEntry(field: Field, list: readonly string[]): string {
	return `${PROP[field]}: ${list.join(', ')}`;
}

/**
 * @description Reads the Calendars note's `Property Names` list (`Start: Start, Start Date`, one per field)
 * into overrides. A line naming no known field, or no names, is skipped.
 */
export function parseNamesEntries(items: readonly string[]): Partial<Record<Field, string[]>> {
	const out: Partial<Record<Field, string[]>> = {};
	for (const item of items) {
		const colon = item.indexOf(':');
		if (colon < 0) continue;
		const hit = fieldOf(item.slice(0, colon).trim());
		if (!hit || hit.coordinates) continue;
		const list = item
			.slice(colon + 1)
			.split(',')
			.map((n) => n.trim())
			.filter(Boolean);
		if (list.length) out[hit.field] = list;
	}
	return out;
}

/**
 * @description `readEvent` through the lists: the event, and the note's own key for each field (for writing back).
 * @param properties - the note's properties as written
 * @param noteName - the note's name (the title when there's no `Title`)
 * @param names - the lists in effect
 */
export function readEventIn(properties: Record<string, unknown>, noteName: string, names: PropertyNames): { event: CalEvent; canonical: Canonical } | null {
	const c = canonical(properties, names);
	const event = readEvent(c.properties, noteName);
	return event ? { event, canonical: c } : null;
}

/**
 * @description The `Property Names` value as `Field: names` lines, whatever shape YAML gave it. Written
 * quoted it's a list of strings; typed by hand unquoted (`- Start: Start, Start Date`) YAML reads each
 * item as a one-key map, and a bare map is possible too. All three mean the same.
 */
export function namesEntriesOf(value: unknown): string[] {
	const out: string[] = [];
	const add = (item: unknown) => {
		if (item === null || item === undefined) return;
		if (typeof item === 'object' && !Array.isArray(item)) {
			for (const [k, v] of Object.entries(item as Record<string, unknown>)) out.push(`${k}: ${Array.isArray(v) ? v.join(', ') : String(v ?? '')}`);
		} else if (typeof item === 'string') out.push(item);
	};
	if (Array.isArray(value)) value.forEach(add);
	else add(value);
	return out;
}
