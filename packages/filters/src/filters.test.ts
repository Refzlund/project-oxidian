import { describe, expect, test } from 'bun:test';
import type { FileFacts } from '@oxidian/protocol';
import { dependsOnTime, matchChange, matches, matchesOrError, parseFilter, type FilterFile } from './index';

const facts = (over: Partial<FileFacts> = {}): FileFacts => ({ properties: {}, tags: [], links: [], embeds: [], hasCode: false, ...over });
const file = (path: string, over: Partial<FileFacts> = {}): FilterFile => ({ path, facts: facts(over) });

const ok = (source: unknown, use: 'rule' | 'subscription' = 'subscription') => {
	const r = parseFilter(source, use);
	if (!r.ok) throw new Error(r.error.error);
	return r.value;
};

describe('expressions', () => {
	const plan = file('Work/Projects/Plan.md', {
		tags: ['secret/level1', 'Project'],
		properties: { Status: 'active', Priority: 3, 'Start Date': '2026-12-09', Owners: ['Arthur', 'Basia'], Done: false },
		links: ['Basia', 'Notes/Meeting'],
		embeds: ['cat.png']
	});
	const cases: [string, boolean][] = [
		['file.hasTag("secret")', true],
		['file.hasTag("SECRET/level1")', true],
		['file.hasTag("sec")', false],
		['file.hasTag("x", "project")', true],
		['file.inFolder("Work")', true],
		['file.inFolder("Work/Projects")', true],
		['file.inFolder("Wor")', false],
		['file.ext == "md"', true],
		['file.name == "Plan.md"', true],
		['file.basename == "Plan"', true],
		['file.folder == "Work/Projects"', true],
		['status == "active"', true],
		['note.status != "done"', true],
		['priority >= 3 && priority < 5', true],
		['priority > 3 || status == "active"', true],
		['!(priority > 3)', true],
		['note["Start Date"] == "2026-12-09"', true],
		['note["Start Date"] > date("2026-12-01")', true],
		['owners.contains("basia")', true],
		['owners.containsAll("Arthur", "Basia")', true],
		['owners.containsAny("Carl")', false],
		['file.hasProperty("priority")', true],
		['file.hasProperty("nope")', false],
		['file.hasLink("Meeting")', true],
		['file.hasLink("Notes/Meeting.md")', true],
		['file.hasLink("cat.png")', true],
		['missing.isEmpty()', true],
		['done == false', true],
		['file.tags.contains("project")', true],
		['status.startsWith("ACT")', true]
	];
	for (const [src, expected] of cases) test(`${src} → ${expected}`, () => expect(matches(ok(src), plan)).toBe(expected));
});

describe('groups', () => {
	const a = file('A/x.md', { tags: ['t'] });
	test('and / or / not, as in a .base file', () => {
		expect(matches(ok({ and: ['file.inFolder("A")', 'file.hasTag("t")'] }), a)).toBe(true);
		expect(matches(ok({ or: ['file.inFolder("B")', { not: ['file.hasTag("t")'] }] }), a)).toBe(false);
		expect(matches(ok({ not: ['file.inFolder("B")'] }), a)).toBe(true);
	});
	test('malformed filters are refused', () => {
		for (const bad of ['file.hasTag(', '"open', 'x ==', 'foo()', 'x.explode()', { all: [] }, { and: 'x' }, 42, 'formula.total > 1'])
			expect(parseFilter(bad, 'subscription').ok).toBe(false);
	});
});

describe('dates and this', () => {
	const ctx = { now: Date.UTC(2026, 11, 9, 23, 30), zoneOffset: 60 }; // 00:30 on the 10th in Copenhagen
	const event = (date: string) => file('Calendar/e.md', { properties: { 'Start Date': date } });
	test('today() is the local date', () => {
		expect(matches(ok('note["Start Date"] == today()'), event('2026-12-10'), ctx)).toBe(true);
		expect(matches(ok('note["Start Date"] == today()'), event('2026-12-09'), ctx)).toBe(false);
	});
	test('date arithmetic', () => {
		const week = ok('note["Start Date"] >= today() && note["Start Date"] < today() + "7d"');
		expect(matches(week, event('2026-12-16'), ctx)).toBe(true);
		expect(matches(week, event('2026-12-17'), ctx)).toBe(false);
		expect(matches(ok('note["Start Date"] > today() - "1 month"'), event('2026-11-11'), ctx)).toBe(true);
	});
	test('this refers to the file the subscription is about', () => {
		const project = file('Projects/Big.md');
		const task = file('Tasks/t.md', { links: ['Big'] });
		expect(matches(ok('file.hasLink(this.file)'), task, { this: project })).toBe(true);
		expect(matches(ok('file.hasLink(this.file)'), file('Tasks/u.md'), { this: project })).toBe(false);
	});
	test('which filters depend on the date', () => {
		expect(dependsOnTime(ok({ and: ['file.inFolder("C")', 'x < today()'] }))).toBe(true);
		expect(dependsOnTime(ok('x < date("2026-01-01")'))).toBe(false);
	});
});

describe('rules only see the file itself', () => {
	test('this, today(), now() and links are refused in rules', () => {
		for (const src of ['file.hasLink("x")', 'x == this.status', 'x < today()', 'x < now()']) expect(parseFilter(src, 'rule').ok).toBe(false);
		expect(parseFilter('file.hasTag("secret") || file.inFolder("Private")', 'rule').ok).toBe(true);
	});
	test('an evaluation error is reported, not taken as no match', () => {
		const r = matchesOrError(ok('x + "nonsense" > today()'), file('a.md', { properties: { x: { a: 1 } as never } }));
		expect(r.ok).toBe(true);
	});
});

test('matchChange', () => {
	const f = ok('file.hasTag("todo")');
	const on = file('a.md', { tags: ['todo'] });
	const off = file('a.md');
	expect(matchChange(f, null, on)).toBe('added');
	expect(matchChange(f, on, on)).toBe('changed');
	expect(matchChange(f, on, off)).toBe('removed');
	expect(matchChange(f, off, null)).toBe('none');
});

test("the companion app's calendar window: || and a date minus a duration, from the subscriber's today", () => {
	const window = ok('file.inFolder("Calendar") && (Start >= today() - "400d" || Repeat)');
	expect(dependsOnTime(window)).toBe(true);
	// 2026-12-11 in Copenhagen (UTC+1): 400 days back is 2025-11-06.
	const ctx = { now: Date.UTC(2026, 11, 11, 12), zoneOffset: 60 };
	const event = (path: string, properties: Record<string, unknown>) => matches(window, file(path, { properties }), ctx);
	expect(event('Calendar/a.md', { Start: '2026-12-01T10:00' })).toBe(true);
	expect(event('Calendar/a.md', { Start: '2025-11-06' })).toBe(true);
	expect(event('Calendar/a.md', { Start: '2025-11-05' })).toBe(false);
	expect(event('Calendar/a.md', { Start: '2024-01-01', Repeat: 'every week' })).toBe(true);
	expect(event('Calendar/a.md', { start: '2026-12-01' })).toBe(true);
	expect(event('Calendar/a.md', {})).toBe(false);
	expect(event('Lists/a.md', { Start: '2026-12-01' })).toBe(false);
});
