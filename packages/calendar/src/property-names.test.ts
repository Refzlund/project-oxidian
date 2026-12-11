import { describe, expect, test } from 'bun:test';
import { readCalendarSettings } from './calendars';
import { PROP } from './event';
import {
	canonical,
	DEFAULT_NAMES,
	FIELDS,
	formatNamesEntry,
	isDefaultNames,
	namesFor,
	noteKey,
	parseNamesEntries,
	propertyNames,
	readEventIn,
	toNoteKeys,
	toNoteProperties
} from './property-names';

describe('property lists', () => {
	test('the defaults are the standard names, and the standard name is always the last fallback', () => {
		expect(FIELDS.length).toBe(Object.keys(PROP).length);
		expect(isDefaultNames(DEFAULT_NAMES)).toBe(true);
		const names = propertyNames({ start: ['Start Date', 'Date'] });
		expect(names.start).toEqual(['Start Date', 'Date', 'Start']);
		expect(names.end).toEqual(['End']);
		expect(isDefaultNames(names)).toBe(false);
		// Listing the standard name first keeps it first, once.
		expect(propertyNames({ start: ['start', 'Start Date'] }).start).toEqual(['start', 'Start Date']);
	});

	test('a view overrides the vault, and an empty list keeps the vault’s', () => {
		const vault = propertyNames({ start: ['Start Date'] });
		expect(propertyNames({ start: ['Due'] }, vault).start).toEqual(['Due', 'Start']);
		expect(propertyNames({ start: [] }, vault).start).toEqual(['Start Date', 'Start']);
		expect(propertyNames(null, vault).start).toEqual(['Start Date', 'Start']);
	});
});

describe('canonical', () => {
	test('reads the first listed name a note has, under the standard name, and remembers the note’s key', () => {
		const names = propertyNames({ start: ['Start Date', 'Date'] });
		const c = canonical({ 'start date': '2026-12-11 09:00', Date: '2026-01-01', tags: ['x'] }, names);
		expect(c.properties).toEqual({ Start: '2026-12-11 09:00', tags: ['x'] });
		expect(c.keys).toEqual({ start: 'start date' });
	});

	test('an unlisted property is not read as a field; the standard name still is, as the last fallback', () => {
		const names = propertyNames({ start: ['Due'] });
		expect(canonical({ Start: '2026-12-11' }, names).properties.Start).toBe('2026-12-11');
		expect(canonical({ Due: '2026-12-12', Start: '2026-12-11' }, names).properties).toEqual({ Start: '2026-12-12' });
	});

	test('the location’s coordinates follow its key', () => {
		const names = propertyNames({ location: ['Place'] });
		const c = canonical({ Place: 'Rome', 'Place Coordinates': '41.9, 12.5' }, names);
		expect(c.properties).toEqual({ Location: 'Rome', 'Location Coordinates': '41.9, 12.5' });
		expect(c.keys.location).toBe('Place');
	});

	test('readEventIn reads an event whose start is under another name', () => {
		const names = propertyNames({ start: ['Start Date'], end: ['End Date'] });
		const r = readEventIn({ 'Start Date': '2026-12-11 09:00', 'End Date': '2026-12-11 10:30' }, 'Dentist', names);
		expect(r?.event.start).toBe('2026-12-11');
		expect(r?.event.length).toBe(90);
		expect(readEventIn({ 'Start Date': '2026-12-11' }, 'x', DEFAULT_NAMES)).toBeNull();
	});
});

describe('writing back', () => {
	test('a patch goes to the key the note uses, else to the list’s first name; other properties pass through', () => {
		const names = propertyNames({ start: ['Start Date'], pauses: ['Skip'] });
		const patch = toNoteKeys(
			{ set: { Start: '2026-12-12', tags: 'a' }, remove: ['End'], add: { 'Repeat Pauses': ['2026-12-20'] }, drop: {} },
			{ start: 'start date' },
			names
		);
		expect(patch).toEqual({ set: { 'start date': '2026-12-12', tags: 'a' }, remove: ['End'], add: { Skip: ['2026-12-20'] }, drop: {} });
		expect(noteKey('Location Coordinates', { location: 'Place' }, names)).toBe('Place Coordinates');
	});

	test('a new note is written in the lists’ first names', () => {
		const names = propertyNames({ start: ['Start Date'] });
		expect(toNoteProperties({ Start: '2026-12-11', Repeat: 'Every day' }, names)).toEqual({ 'Start Date': '2026-12-11', Repeat: 'Every day' });
	});

	test('canonical then toNoteKeys round-trips the note’s own keys', () => {
		const names = propertyNames({ start: ['Start Date'], location: ['Place'] });
		const c = canonical({ 'Start Date': 'x', Place: 'Rome' }, names);
		const patch = toNoteKeys({ set: { Start: 'y', Location: 'Paris', 'Location Coordinates': '1, 2' }, remove: [], add: {}, drop: {} }, c.keys, names);
		expect(Object.keys(patch.set)).toEqual(['Start Date', 'Place', 'Place Coordinates']);
	});
});

describe('the Calendars note', () => {
	test('reads Property Names, skipping lines that name no field', () => {
		expect(parseNamesEntries(['Start: Start Date, Date', 'Nonsense: x', 'End:', 'no colon', 'location: Place'])).toEqual({
			start: ['Start Date', 'Date'],
			location: ['Place']
		});
		expect(formatNamesEntry('start', ['Start Date', 'Date'])).toBe('Start: Start Date, Date');
		expect(readCalendarSettings({ 'Property Names': ['Start: Start Date'] }).propertyNames).toEqual({ start: ['Start Date'] });
		expect(readCalendarSettings({}).propertyNames).toEqual({});
	});
});

import table from '../examples/property-names.json';

describe('examples/property-names.json (shared with the Kotlin port)', () => {
	for (const c of table.cases) {
		test(c.name, () => {
			const names = propertyNames(c.overrides as Record<string, string[]>);
			const got = canonical(c.properties as Record<string, unknown>, names);
			expect(got.properties).toEqual(c.canonical);
			expect(got.keys as Record<string, string>).toEqual(c.keys as unknown as Record<string, string>);
			for (const [standard, key] of Object.entries(c.writes)) expect(noteKey(standard, got.keys, names)).toBe(key);
		});
	}
});

describe('Property Names typed by hand without quotes', () => {
	test('a list of one-key maps and a bare map read like the quoted strings', () => {
		const quoted = readCalendarSettings({ 'Property Names': ['Start: Start Date, Date'] }).propertyNames;
		expect(readCalendarSettings({ 'Property Names': [{ Start: 'Start Date, Date' }] }).propertyNames).toEqual(quoted);
		expect(readCalendarSettings({ 'Property Names': { Start: ['Start Date', 'Date'] } }).propertyNames).toEqual(quoted);
	});
});

describe('examples/property-names.json settings forms (shared with the Kotlin port)', () => {
	for (const form of table.settings.forms) {
		test(form.name, () => {
			expect(readCalendarSettings({ 'Property Names': form.value }).propertyNames).toEqual(table.settings.expected);
		});
	}
});

describe('namesFor', () => {
	test('a removal reaches every name of the field, coordinates included; other names none', () => {
		const names = propertyNames({ end: ['End Date'], location: ['Place'] });
		expect(namesFor('End', names)).toEqual(['End Date', 'End']);
		expect(namesFor('location coordinates', names)).toEqual(['Place Coordinates', 'Location Coordinates']);
		expect(namesFor('tags', names)).toEqual([]);
	});
});
