/*
	Runs the shared example table (examples/examples.json) against this engine.
	The app's Kotlin port runs the same file; see Docs/Calendar (design).md → One engine.
*/
import { describe, expect, test } from 'bun:test';
import { readFacts } from '@oxidian/metadata';
import examples from '../examples/examples.json';
import { readCalendarSettings } from './calendars';
import { dayTime, fromInstant, parseWhen, toInstant } from './dates';
import { deadlineState, parseDeadline } from './deadline';
import { readEvent } from './event';
import { expand, unusedExceptions, type Occurrence } from './expand';
import { formatChange } from './exceptions';
import { nameForEvent } from './names';
import { planReminders } from './plan';
import { parseQuickAdd } from './quick-add';
import { formatReminder, parseReminder } from './reminders';
import { formatRule, parseRule } from './repeat';

/** Reads frontmatter text the way the server does, so the examples test that reader too. */
function properties(frontmatter: string): Record<string, unknown> {
	const facts = readFacts('example.md', `---\n${frontmatter}\n---\n`);
	if (!facts.ok) throw new Error(`frontmatter didn't parse: ${frontmatter}`);
	return facts.value.properties as Record<string, unknown>;
}

const show = (o: Occurrence) => (o.allDay ? `${o.start}/${o.end}` : `${dayTime(o.start, o.startMinutes!)}/${dayTime(o.end, o.endMinutes!)}`);

const instantOf = (text: string, zone: string) => {
	const when = parseWhen(text)!;
	return toInstant(when.day, when.minutes ?? 0, zone);
};

describe('events', () => {
	for (const ex of examples.events) {
		test(ex.name, () => {
			const event = readEvent(properties(ex.frontmatter), 'Example');
			if ('notAnEvent' in ex) {
				expect(event).toBeNull();
				return;
			}
			expect(event).not.toBeNull();
			expect(expand(event!, ex.from, ex.to, ex.zone).map(show)).toEqual(ex.occurrences!);
			expect(event!.problems.map((p) => p.prop)).toEqual(('problems' in ex ? ex.problems : []) as string[]);
			if ('unusedChanges' in ex) expect(unusedExceptions(event!).changes.map(formatChange)).toEqual(ex.unusedChanges as string[]);
		});
	}
});

describe('reminders', () => {
	for (const ex of examples.reminders) {
		test(ex.name, () => {
			const event = readEvent(properties(ex.frontmatter), 'Example')!;
			const settings = readCalendarSettings('settings' in ex ? properties(ex.settings as string) : null);
			const planned = planReminders([event], instantOf(ex.now, ex.zone), ex.horizonDays, ex.zone, settings.defaultReminders);
			const rings = planned.map((p) => {
				const wall = fromInstant(p.at, ex.zone);
				return dayTime(wall.day, wall.minutes);
			});
			expect(rings).toEqual(ex.rings);
		});
	}
});

describe('repeat rules read back to the same words', () => {
	for (const ex of examples.rules) {
		test(ex.text, () => {
			const rule = parseRule(ex.text);
			if ('unreadable' in ex) {
				expect(rule).toBeNull();
				return;
			}
			expect(rule).not.toBeNull();
			expect(formatRule(rule!)).toBe('canonical' in ex ? (ex.canonical as string) : ex.text);
		});
	}
});

describe('reminder words read back to the same words', () => {
	for (const ex of examples.reminderTexts) {
		test(ex.text, () => {
			const r = parseReminder(ex.text);
			if ('unreadable' in ex) {
				expect(r).toBeNull();
				return;
			}
			expect(r).not.toBeNull();
			expect(formatReminder(r!)).toBe('canonical' in ex ? (ex.canonical as string) : ex.text);
		});
	}
});

describe('quick add', () => {
	for (const ex of examples.quickAdd) {
		test(ex.line, () => {
			const now = parseWhen(ex.now)!;
			expect(parseQuickAdd(ex.line, now.day, now.minutes!)).toEqual(ex.expect as never);
		});
	}
});

describe('note names', () => {
	for (const ex of examples.names) {
		test(`${JSON.stringify(ex.title)} with ${ex.taken.length} taken`, () => {
			const taken = new Set(ex.taken);
			expect(nameForEvent(ex.title, ex.day, ex.minutes, (n) => taken.has(n))).toEqual(ex.expect);
		});
	}
});

test('the table is big enough to mean something', () => {
	const total = examples.events.length + examples.reminders.length + examples.rules.length + examples.reminderTexts.length + examples.quickAdd.length + examples.names.length;
	// Pinned so a deleted example is noticed: raise it when adding examples, never lower it.
	expect(total).toBeGreaterThanOrEqual(120);
});

test('examples.props.json, the input of the Kotlin port, matches examples.json', async () => {
	const { buildSidecar } = await import('../scripts/props-sidecar');
	const onDisk = await Bun.file(new URL('../examples/examples.props.json', import.meta.url)).json();
	expect(onDisk).toEqual(await buildSidecar());
});

describe('deadlines', () => {
	for (const ex of examples.deadlines) {
		test(ex.name, () => {
			const event = readEvent(properties(ex.frontmatter), 'Example')!;
			expect(event.problems.map((p) => p.prop)).toEqual(('problems' in ex ? ex.problems : []) as string[]);
			const state = deadlineState(event, instantOf(ex.now, ex.zone), ex.zone);
			const seen = state && { due: state.occurrence.start, stage: state.stage, daysLeft: state.daysLeft, countdown: state.countdown, progress: Math.round(state.progress * 100) / 100 };
			expect(seen).toEqual(ex.expect as typeof seen);
		});
	}
});

describe('deadline texts', () => {
	for (const ex of examples.deadlineTexts) test(ex.text, () => expect(parseDeadline(ex.text)).toBe(ex.minutes));
});
