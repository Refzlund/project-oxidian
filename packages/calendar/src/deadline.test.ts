import { describe, expect, test } from 'bun:test';
import { toInstant } from './dates';
import { doneValueFor, isDoneValue, presentDeadlines } from './deadline';
import { readEvent } from './event';

const zone = 'Europe/Copenhagen';
const now = toInstant('2026-12-16', 12 * 60, zone);

describe('done', () => {
	test('a ticked checkbox and done words count, anything else does not', () => {
		for (const yes of [true, 'true', 'Done', ' completed ', 'FINISHED', ['Work', 'Done']]) expect(isDoneValue(yes)).toBe(true);
		for (const no of [false, 'false', 'In progress', '', null, undefined, 1]) expect(isDoneValue(no)).toBe(false);
	});

	test('marking done writes the word over text, adds it to a list, ticks a checkbox', () => {
		expect(doneValueFor('In progress')).toBe('Done');
		expect(doneValueFor(['Work', 'In progress'])).toEqual(['Work', 'In progress', 'Done']);
		expect(doneValueFor(false)).toBe(true);
		expect(doneValueFor('false')).toBe(true);
	});

	test('a property the note lacks: a tick for Done itself, the word for another (a Status)', () => {
		expect(doneValueFor(undefined)).toBe(true);
		expect(doneValueFor(undefined, true)).toBe('Done');
		expect(doneValueFor('', true)).toBe('Done');
	});
});

describe('presentDeadlines', () => {
	test('overdue first, then by when they are due; absent and done ones are left out', () => {
		const notes: Record<string, Record<string, unknown>> = {
			later: { Start: '2026-12-21', Deadline: 7 },
			sooner: { Start: '2026-12-17', Deadline: 7 },
			late: { Start: '2026-12-10', Deadline: 7 },
			done: { Start: '2026-12-10', Deadline: 7, Done: true },
			plain: { Start: '2026-12-17' }
		};
		const items = Object.entries(notes).map(([item, props]) => ({ item, event: readEvent(props, item)! }));
		expect(presentDeadlines(items, now, zone).map((d) => d.item)).toEqual(['late', 'sooner', 'later']);
	});
});
