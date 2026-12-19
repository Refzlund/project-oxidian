/*
	──────────────────────────────
	      Linked locations
	──────────────────────────────
	`Location: [[Work]]` means "where the note Work is". A subscription answer carries that place
	(address and coordinates) so the phone can show and open it without the note Work itself.

	Mirrors the plugin's `features/locations/note-locations.ts` and `geo.ts` (the fingerprint and the
	coordinates format must match theirs byte for byte, or the phone ignores coordinates the plugin saved).

	→ KEY: every note on the way must be readable by the subscriber's person, or nothing is sent. Only
	  the address and coordinates leave a linked note, never anything else from it.
	→ NOTE: which properties hold a place is the vault's choice (`Calendar/Calendars.md` → `Property Names`),
	  which the server never reads: the subscriber sends its list (`locationProps`), and without one the server
	  reads `Location` alone. The plugin also reads properties of the location type a person chose in their
	  own settings, which the server never sees.
*/

import { propertyNames } from '@oxidian/calendar';

/** The standard location property: the one read when a subscription names none (`locationNames` ends in it). */
export const LOCATION_PROP = 'Location';

/**
 * @description The property names a place is read from, in order: the subscriber's list as the calendar reads
 * it (`propertyNames`: names trimmed, blanks and repeats dropped, `Location` added last when missing, as the
 * vault's own lists always end in it).
 * @param locationProps - the subscription's `locationProps`; absent or empty means `Location` alone
 * @returns at least one name, `Location` last
 */
export function locationNames(locationProps?: readonly string[]): readonly string[] {
	return propertyNames({ location: locationProps }).location;
}

/**
 * @description A note's place property: the first of `names` the note has (any capitals), even when its value is
 * empty, as the calendar reads a field (a blank first name hides a later one).
 * @param properties - the note's properties
 * @param names - from `locationNames`
 * @returns the note's own key and its value, or null when it has none of them
 */
export function locationIn(properties: Record<string, unknown>, names: readonly string[]): { key: string; value: unknown } | null {
	for (const name of names) {
		const found = propIn(properties, name);
		if (found) return found;
	}
	return null;
}

/** How many notes a chain of location links may pass through (`[[Meeting room]]` → `[[Work]]` → address). */
export const MAX_HOPS = 5;

/** A place: an address, and coordinates when the note has them for that address. */
export interface Place {
	address: string;
	coordinates: { lat: number; lng: number } | null;
}

/** A note as the resolver sees it: its id, path and properties. */
export interface LocationNote {
	fileId: string;
	path: string;
	properties: Record<string, unknown>;
}

/** What the resolver needs from the vault. */
export interface LocationLookup {
	/**
	 * The note a link names, as Obsidian finds it (by path, else by name nearest the linking note), among the
	 * notes the subscriber's person can read; else a note with a location whose alias is the link text.
	 */
	find(target: string, fromPath: string): LocationNote | null;
}

const WHOLE_LINK = /^\[\[([^[\]|]+?)(?:\|([^[\]]*))?\]\]$/;
const COORDINATES = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*(?:#([0-9a-f]{8}))?\s*$/i;

/** A property found regardless of capitals: its key in the note and its value. */
export function propIn(properties: Record<string, unknown>, name: string): { key: string; value: unknown } | null {
	// Obsidian takes the exact key first, then any spelling in another letter case (its `wr`), as subscriptions do.
	if (Object.hasOwn(properties, name)) return { key: name, value: properties[name] };
	const lower = name.toLowerCase();
	const key = Object.keys(properties).find((k) => k.toLowerCase() === lower);
	return key === undefined ? null : { key, value: properties[key] };
}

/** The text of a location value; `[[Work]]` written unquoted (a list holding a list) reads as the link. */
export function locationText(value: unknown): string | null {
	const plain = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() || null : null);
	const text = plain(value);
	if (text) return text;
	if (Array.isArray(value) && value.length === 1 && Array.isArray(value[0]) && value[0].length === 1) {
		const inner = plain(value[0][0]);
		if (inner) return `[[${inner}]]`;
	}
	return null;
}

/** The note a location value links to, when the whole value is one `[[link]]`; null for an address. */
export function linkTarget(value: unknown): string | null {
	const text = locationText(value);
	const m = text ? WHOLE_LINK.exec(text) : null;
	const target = m?.[1].split('#')[0].trim();
	return target || null;
}

/** FNV-1a of the trimmed address, as 8 hex digits (`geo.ts` → `addressFingerprint`). */
export function addressFingerprint(address: string): string {
	let hash = 0x811c9dc5;
	for (const char of address.trim()) {
		hash ^= char.codePointAt(0)!;
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(16).padStart(8, '0');
}

/**
 * The coordinates saved for `address` (`52.3731, 4.8926 #1a2b3c4d`), or null for anything else, and when
 * they were saved for another address (`geo.ts` → `parseCoordinates`).
 */
export function parseCoordinates(value: unknown, address: string): { lat: number; lng: number } | null {
	if (typeof value !== 'string') return null;
	const m = COORDINATES.exec(value);
	if (!m || m[3]?.toLowerCase() !== addressFingerprint(address)) return null;
	const lat = Number(m[1]);
	const lng = Number(m[2]);
	if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
	return { lat, lng };
}

/** A note's aliases (`aliases`/`alias` in any case; a list, or text separated by commas), like Obsidian. */
export function aliasesOf(properties: Record<string, unknown>): string[] {
	const found: string[] = [];
	for (const [key, value] of Object.entries(properties)) {
		if (!/^alias(es)?$/i.test(key)) continue;
		const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
		for (const item of items) {
			if (typeof item !== 'string' && typeof item !== 'number') continue;
			const alias = String(item).trim();
			if (alias && !found.includes(alias)) found.push(alias);
		}
	}
	return found;
}

/**
 * @description Where a note's place property leads when it links to another note: that note's address and
 * coordinates (from `<key> Coordinates`, the key the address was found under), following links up to
 * `MAX_HOPS` notes. Every note on the way is read with the same names: they are the vault's, not the note's.
 * @param properties - the linking note's properties
 * @param path - the linking note's path (links are found from there)
 * @param lookup - finds linked notes among those the subscriber's person may read
 * @param locationProps - the subscription's `locationProps` (read through `locationNames`, so a list it already
 *   returned reads the same); `Location` alone when absent or empty
 * @returns the place and every note passed on the way (a change to any of them changes the answer), or null
 *   with the notes passed when the value isn't a link, a link leads nowhere readable, or the chain loops
 */
export function linkedLocation(
	properties: Record<string, unknown>,
	path: string,
	lookup: LocationLookup,
	locationProps?: readonly string[]
): { place: Place | null; via: string[] } {
	const via: string[] = [];
	const names = locationNames(locationProps);
	let target = linkTarget(locationIn(properties, names)?.value);
	if (!target) return { place: null, via };
	const seen = new Set<string>([path.toLowerCase()]);
	let from = path;
	while (target && via.length < MAX_HOPS) {
		const note = lookup.find(target, from);
		if (!note || seen.has(note.path.toLowerCase())) return { place: null, via };
		via.push(note.fileId);
		seen.add(note.path.toLowerCase());
		const found = locationIn(note.properties, names);
		const text = locationText(found?.value);
		if (!found || !text) return { place: null, via };
		const next = linkTarget(found.value);
		if (!next) {
			const coordinates = propIn(note.properties, `${found.key.trim()} Coordinates`)?.value;
			return { place: { address: text, coordinates: parseCoordinates(coordinates, text) }, via };
		}
		target = next;
		from = note.path;
	}
	return { place: null, via };
}
