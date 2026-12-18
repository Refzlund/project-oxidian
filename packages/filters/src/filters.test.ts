import { describe, expect, test } from 'bun:test';
import type { FileFacts } from '@oxidian/protocol';
import { dependsOnTime, matchChange, matches, matchesLenient, matchesOrError, parseFilter, skippedLeaves, type FilterAst, type FilterFile } from './index';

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
		['file.fullname == "Plan.md"', true],
		['file.fullname == "Plan"', false],
		['file.basename == "Plan"', true],
		['file.file', true],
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

describe('file fields', () => {
	test('a file field the server can\'t read is refused when parsed, in rules and subscriptions alike', () => {
		for (const src of ['file.fullnam == "x"', 'file.ctime > 0', 'file.backlinks.contains("x")', 'file.CTime > 0', 'this.file.ctime > 0']) {
			for (const use of ['rule', 'subscription'] as const) {
				const r = parseFilter(src, use);
				expect(r.ok).toBe(false);
				if (!r.ok && !src.startsWith('this') && use === 'subscription') expect(r.error.error).toContain('unknown file field');
			}
		}
		for (const field of ['file', 'name', 'basename', 'fullname', 'path', 'folder', 'ext', 'size', 'mtime', 'tags', 'links', 'embeds', 'properties'])
			expect(parseFilter(`file.${field}`, 'subscription').ok).toBe(true);
	});
	test("a file field's name reads in any letter case, as in Obsidian", () => {
		expect(parseFilter('file.Name == "Plan.md"', 'rule').ok).toBe(true);
		expect(matches(ok('file.Name == "Plan.md"'), file('Work/Plan.md'))).toBe(true);
		expect(matches(ok('this.file.EXT == "md"'), file('a.png'), { this: file('Work/Plan.md') })).toBe(true);
	});
	test('file.name keeps its older reading in strict filters; lenient ones read it as Obsidian does', () => {
		const plan = file('Work/Plan.md');
		const cat = file('cat.png');
		const asObsidian = (source: string, at: FilterFile) => {
			const r = parseFilter(source, 'subscription', { lenient: true });
			if (!r.ok) throw new Error(r.error.error);
			return matchesLenient(r.value, at).value;
		};
		expect(matches(ok('file.name == "Plan.md"'), plan)).toBe(true);
		expect(asObsidian('file.name == "Plan"', plan)).toBe(true);
		expect(asObsidian('file.name == "cat.png"', cat)).toBe(true);
		expect(asObsidian('file.fullname == "Plan.md"', plan)).toBe(true);
		expect(matches(ok('file.folder == ""'), cat)).toBe(true);
		expect(asObsidian('file.folder == "/"', cat)).toBe(true);
		expect(matches(ok('file.ext.endsWith("MD")'), plan)).toBe(true);
		expect(asObsidian('file.ext.endsWith("MD")', plan)).toBe(false);
		expect(matches(ok('file.name.contains("")'), plan)).toBe(true);
		expect(asObsidian('file.name.contains("")', plan)).toBe(false);
	});
});

/**
 * The owner's Family.base (Info/People/Individuals/Family), its `filters:` and its Birthdays view's, as their YAML
 * reads. Its filter names `file.fullname`, which the server once threw on, dropping every family note.
 */
const FAMILY_FILTERS = {
	or: [
		{ or: ['file.fullname == "Malte Arthur Refslund.md"', 'file.fullname == "Barbara Mikołaszek.md"'] },
		{ and: ['file.inFolder("Info/People/Individuals/Family")', 'file.ext == "md"'] }
	]
};
const BIRTHDAYS_FILTERS = { and: ['file.inFolder("Info/People/Individuals/Family")', '!file.ext.endsWith("base")'] };

describe("Family.base's own filter", () => {
	const family = 'Info/People/Individuals/Family';
	test('the base filter: the two people by full name, and every note in the family folder', () => {
		const base = ok(FAMILY_FILTERS);
		expect(matches(base, file('Info/People/Individuals/Malte Arthur Refslund.md'))).toBe(true);
		expect(matches(base, file('Elsewhere/Barbara Mikołaszek.md'))).toBe(true);
		expect(matches(base, file(`${family}/Mum.md`))).toBe(true);
		expect(matches(base, file(`${family}/Family.base`))).toBe(false);
		expect(matches(base, file('Info/People/Individuals/Someone.md'))).toBe(false);
	});
	test('a Birthdays subscription: the base filter, the view filter and notes only', () => {
		const view = ok({ and: [FAMILY_FILTERS, BIRTHDAYS_FILTERS, 'file.ext == "md"'] });
		expect(matches(view, file(`${family}/Mum.md`))).toBe(true);
		expect(matches(view, file(`${family}/Sub/Cousin.md`))).toBe(true);
		expect(matches(view, file(`${family}/Family.base`))).toBe(false);
		// Named in the base filter, but outside the view's folder.
		expect(matches(view, file('Info/People/Individuals/Malte Arthur Refslund.md'))).toBe(false);
		// The same, leniently: nothing is skipped, so it answers exactly the same.
		const lenient = parseFilter({ and: [FAMILY_FILTERS, BIRTHDAYS_FILTERS, 'file.ext == "md"'] }, 'subscription', { lenient: true });
		if (!lenient.ok) throw new Error(lenient.error.error);
		expect(skippedLeaves(lenient.value)).toEqual([]);
		for (const path of [`${family}/Mum.md`, `${family}/Family.base`, 'Info/People/Individuals/Malte Arthur Refslund.md'])
			expect(matchesLenient(lenient.value, file(path)).value).toBe(matches(view, file(path)));
	});
});

describe('lenient filters', () => {
	const lenient = (source: unknown): FilterAst => {
		const r = parseFilter(source, 'subscription', { lenient: true });
		if (!r.ok) throw new Error(r.error.error);
		return r.value;
	};
	const inA = file('A/x.md');
	const inB = file('B/y.md');
	// What Obsidian's grammar can't read either (or reads differently): never parsed, so skipped.
	const SKIPPED = ['x *** y', 'f(1)(2)', 'a === b', 'x.0', '"\\d"', 'a\u00A0== 1'];

	test('every part the server can\'t parse as Obsidian does is skipped, never refused', () => {
		const ast = lenient({ and: ['file.inFolder("A")', ...SKIPPED, { all: [] }, { or: 'x' }, null] });
		expect(skippedLeaves(ast)).toEqual([...SKIPPED, '{"all":[]}', '{"or":"x"}', 'null']);
	});
	test("the whole language parses leniently, where strict filters refuse what isn't theirs", () => {
		const LENIENT_ONLY = ['formula.age > 3', 'file.ctime > 0', 'nope(1)', 'x.explode()', 'a * 2 % 3 / 4 > 1', 'x[0]', '/a+/i.matches(x)'];
		expect(skippedLeaves(lenient({ and: [...LENIENT_ONLY, 'this.file.name == "x"'] }))).toEqual([]);
		for (const src of LENIENT_ONLY) expect(parseFilter(src, 'subscription').ok).toBe(false);
	});
	test('a skipped part counts as true under and / or', () => {
		const and = lenient({ and: ['file.inFolder("A")', 'formula.x'] });
		expect(matchesLenient(and, inA).value).toBe(true);
		expect(matchesLenient(and, inB).value).toBe(false);
		const or = lenient({ or: ['file.inFolder("A")', 'formula.x'] });
		expect(matchesLenient(or, inB).value).toBe(true);
	});
	test('and as false under not, true again under two nots: never fewer files than Obsidian shows', () => {
		const not = lenient({ not: ['formula.x', 'file.inFolder("B")'] });
		expect(matchesLenient(not, inA).value).toBe(true);
		expect(matchesLenient(not, inB).value).toBe(false);
		const twice = lenient({ not: [{ not: ['formula.x'] }] });
		expect(matchesLenient(twice, inA).value).toBe(true);
		// Under one not, the skipped part is false: the or is decided by the tag alone.
		const mixed = lenient({ and: ['file.inFolder("A")', { not: [{ or: ['formula.x', 'file.hasTag("t")'] }] }] });
		expect(matchesLenient(mixed, inA).value).toBe(true);
		expect(matchesLenient(mixed, file('A/t.md', { tags: ['t'] })).value).toBe(false);
	});
	test('a leaf the server is unsure of for one file counts the same way, and is reported', () => {
		const leaf = 'today() + note.Period > date("2000-01-01")';
		const good = file('A/good.md', { properties: { Period: '1d' } });
		// An ISO duration whose year part is no number: strictly an error, and Obsidian's date would be invalid.
		const bad = file('A/bad.md', { properties: { Period: 'P.YT' } });
		expect(matchesOrError(ok(leaf), bad).ok).toBe(false);
		expect(matchesLenient(lenient({ and: [leaf] }), good)).toEqual({ value: true, thrown: [] });
		expect(matchesLenient(lenient({ and: [leaf] }), bad)).toEqual({ value: true, thrown: [leaf] });
		// Under not it counts false, so the not lets the file through too.
		expect(matchesLenient(lenient({ not: [leaf] }), bad)).toEqual({ value: true, thrown: [leaf] });
		expect(matchesLenient(lenient({ not: [leaf] }), good)).toEqual({ value: false, thrown: [] });
		expect(skippedLeaves(lenient({ and: [leaf] }))).toEqual([]);
	});
	test('lenient reads file.name as Obsidian does; strict filters keep the older reading', () => {
		expect(matchesLenient(lenient('file.name == "x"'), inA).value).toBe(true);
		expect(matches(ok('file.name == "x"'), inA)).toBe(false);
		expect(matchesLenient(lenient('file.name == "x.md"'), inA).value).toBe(false);
	});
	test('strict filters are untouched: lenient is a subscription option, and a skipped part has no strict answer', () => {
		expect(parseFilter('formula.x > 1', 'subscription').ok).toBe(false);
		expect(parseFilter('formula.x > 1', 'rule', { lenient: true }).ok).toBe(false);
		const ast = lenient({ and: ['file.inFolder("A")', 'formula.x'] });
		expect(matches(ast, inA)).toBe(false);
		expect(matchesOrError(ast, inA).ok).toBe(false);
	});
	test('a skipped part never makes a filter depend on the date; a formula, or today() in any case, does', () => {
		expect(dependsOnTime(lenient({ and: ['x *** today()', 'file.inFolder("A")'] }))).toBe(false);
		expect(dependsOnTime(lenient({ and: ['x *** y', 'x < today()'] }))).toBe(true);
		expect(dependsOnTime(lenient('x < TODAY()'))).toBe(true);
		expect(dependsOnTime(lenient('formula.due'))).toBe(true);
		expect(dependsOnTime(lenient('this.formula.due'))).toBe(true);
		expect(dependsOnTime(lenient('x.today()'))).toBe(false);
	});
});

/**
 * Each rule of Obsidian 1.15.1's own Bases code that the server follows when reading leniently (evaluate.ts,
 * "Reading as Obsidian does"): the answer matches Obsidian's where the server is sure, else the leaf is skipped.
 * Every row also states the strict answer, which stays as it always was.
 */
describe('read as Obsidian 1.15.1 does', () => {
	const ctx = { now: Date.UTC(2026, 11, 9, 12), zoneOffset: 60 };
	const props = (path: string, properties: Record<string, unknown> = {}, tags: string[] = []) => file(path, { properties, tags });
	const lenient = (source: string) => {
		const r = parseFilter({ and: [source] }, 'subscription', { lenient: true });
		if (!r.ok) throw new Error(r.error.error);
		return r.value;
	};
	type Row = [source: string, at: FilterFile, lenient: boolean | 'skipped', strict: boolean];
	const fmTags = (path: string, properties: Record<string, unknown>, tags: string[]) => props(path, properties, tags);
	const rows: Row[] = [
		// The review's five: each one dropped a note Obsidian shows.
		['file.inFolder("/Calendar")', props('Calendar/a.md'), true, false],
		['file.inFolder("/")', props('Notes/a.md'), true, false],
		['!file.hasProperty("status")', props('a.md', { Status: 'x' }), true, false],
		['!file.inFolder("archive")', props('Archive/a.md'), true, false],
		['!note.Count.isEmpty()', props('a.md', { Count: 0 }), true, false],
		// inFolder: slashes as Obsidian folds them, letter case counts.
		['file.inFolder("Calendar//")', props('Calendar/a.md'), true, false],
		['file.inFolder("")', props('a.md'), true, true],
		['file.inFolder("calendar")', props('Calendar/a.md'), false, true],
		// A list's contains: letter case counts; tags match any case and nested ones.
		['!note.Owners.contains("arthur")', props('a.md', { Owners: ['Arthur'] }), true, false],
		['note.Owners.containsAny(["Basia", "Arthur"])', props('a.md', { Owners: ['Arthur'] }), true, false],
		['file.tags.contains("PROJECT")', props('a.md', {}, ['project/x']), true, false],
		['note.tags.contains("Work")', props('a.md', { tags: ['work'] }), true, true],
		// Text: contains ignores case, but never contains ""; startsWith and endsWith mind case.
		['note.Title.contains("")', props('a.md', { Title: 'x' }), false, true],
		['!file.ext.endsWith("MD")', props('a.md'), true, false],
		// isEmpty by type.
		['note.Missing.isEmpty()', props('a.md'), true, true],
		['note.Title.isEmpty()', props('a.md', { Title: '' }), true, true],
		// A note's date text is a date: equal to its text, to date(), and by day when either has no time.
		['note.Born == "1960-03-02"', props('a.md', { Born: '1960-03-02' }), true, true],
		['note.When == "2026-12-09"', props('a.md', { When: '2026-12-09T10:00' }), true, false],
		['note.Day == today()', props('a.md', { Day: '2026-12-09' }), true, true],
		['note.Start >= today() - "400d"', props('a.md', { Start: '2025-11-05' }), true, true],
		// Arithmetic: a missing value makes null (never more than a date); + with text joins text.
		['today() + note.Period > date("2000-01-01")', props('a.md'), false, false],
		['note.A + "x" == "1x"', props('a.md', { A: 1 }), true, false],
		// Not a duration, so `+` joins text ("2026-12-093 fortnights"), and text against a date's instant is NaN.
		['today() + "3 fortnights" > date("2000-01-01")', props('a.md'), false, false],
		// == is loose between texts, numbers and yes/no; a missing value is never less or more.
		['note.Flag == 1', props('a.md', { Flag: true }), true, false],
		['note.Missing < 5', props('a.md'), false, false],
		['note.Name > "M"', props('a.md', { Name: 'Zed' }), true, true],
		// An extension is in lower case in Obsidian: `Meeting.MD` is a note.
		['file.ext == "md"', props('Notes/Meeting.MD'), true, false],
		['file.name == "Meeting"', props('Notes/Meeting.MD'), true, false],
		['file.ext == "base"', props('Calendar/Old.BASE'), true, false],
		// Frontmatter tags: where the server read them unlike Obsidian (a `tag` key, a comma or space, an
		// all-digit tag), every tag question is skipped; where they agree, it's answered.
		['file.hasTag("a")', fmTags('a.md', { tags: ['a', '#b'] }, ['a', 'b']), true, true],
		['file.hasTag("a")', fmTags('a.md', { tag: 'a' }, ['a']), 'skipped', true],
		['!file.hasTag("b")', fmTags('a.md', { tags: 'a, b' }, ['a', 'b']), 'skipped', false],
		['file.tags.contains("x")', fmTags('a.md', { tags: ['x y'] }, ['x', 'y']), 'skipped', true],
		['file.hasTag("a")', fmTags('a.md', { tags: ['a,b'] }, ['a', 'b']), 'skipped', true],
		['file.hasTag("123")', fmTags('a.md', { tags: ['123'] }, []), 'skipped', false],
		['file.hasTag("x")', fmTags('a.md', { tags: [7, 'x'] }, ['x']), 'skipped', true],
		// Obsidian reads only the first `tags` key in any case; the server reads both.
		['!file.hasTag("b")', fmTags('a.md', { tags: 'a', Tags: 'b' }, ['a', 'b']), 'skipped', false],
		// Obsidian keeps `##a` as it is (no match for "a"); the server strips it to `a`.
		['!file.hasTag("a")', fmTags('a.md', { tags: ['##a'] }, ['a']), 'skipped', false],
		// Obsidian keeps `#123`; the server drops an all-digit tag even after its `#`.
		['file.hasTag("123")', fmTags('a.md', { tags: ['#123'] }, []), 'skipped', false],
		// A bare `note` is the note's properties: an object, true when it has any.
		['note', props('a.md', { x: 1 }), true, false],
		// A link, a URL, a date-time with a zone, an object: typed as Obsidian types them, and answered.
		['note.Mum == "x"', { ...props('a.md', { Mum: '[[Mum]]' }), text: () => '---\nMum: "[[Mum]]"\n---\n' }, false, false],
		// Unquoted, YAML (and Obsidian) reads `[[Mum]]` as a list in a list; the server's parser as a link's text.
		['note.Mum == "x"', { ...props('a.md', { Mum: '[[Mum]]' }), text: () => '---\nMum: [[Mum]]\n---\n' }, 'skipped', false],
		['note.Site == "x"', props('a.md', { Site: 'https://x.dk' }), false, false],
		// 09:00 UTC against local midnight (23:00 UTC the day before).
		['note.At > today()', props('a.md', { At: '2026-12-09T10:00+01:00' }), true, true],
		// A date compares by its instant, which is a large negative number in 1960.
		['note.Born > 5', props('a.md', { Born: '1960-03-02' }), false, false],
		// 12:00 local against 10:00 local.
		['now() - "1h" > note.At', props('a.md', { At: '2026-12-09T10:00' }), true, true],
		['note.Meta == "x"', props('a.md', { Meta: { a: 1 } }), false, false],
		['file.links.contains("x")', { ...props('a.md'), text: () => 'No links here.' }, false, false],
		// Obsidian keeps a link to the note's own heading, which the server's facts drop: their links can't be trusted.
		['file.links.isEmpty()', { ...props('a.md'), text: () => 'See [[#Plan]].' }, 'skipped', true],
		// date() of text it can't read is null, and a comparison with null is null.
		['date("9 December 2026") < today()', props('a.md'), false, false],
		// `!` of null is null (false), not true: Obsidian leaves out a note without the property.
		['!note.Done', props('a.md'), false, true],
		// What the server can't answer as Obsidian would: skipped (true here, under no not).
		['file.hasLink("Mum")', props('a.md'), 'skipped', false],
		// No such method in Obsidian, but a plugin may add one.
		['note.Title.length() > 0', props('a.md', { Title: 'x' }), 'skipped', true],
		['note.At > today()', props('a.md', { At: '2026-12-09T10:00+0100' }), 'skipped', true]
	];
	for (const [source, at, wanted, strict] of rows) {
		test(`${source} → ${wanted} (strict: ${strict})`, () => {
			const ast = lenient(source);
			const got = matchesLenient(ast, at, ctx);
			if (wanted === 'skipped') expect(got).toEqual({ value: true, thrown: [source] });
			else expect(got).toEqual({ value: wanted, thrown: [] });
			expect(matches(ok(source), at, ctx)).toBe(strict);
		});
	}
	test('an empty group is skipped, not read as nothing matching', () => {
		const ast = parseFilter({ and: ['file.inFolder("A")', { or: [] }] }, 'subscription', { lenient: true });
		if (!ast.ok) throw new Error(ast.error.error);
		expect(skippedLeaves(ast.value)).toEqual(['{"or":[]}']);
		expect(matchesLenient(ast.value, props('A/x.md'), ctx)).toEqual({ value: true, thrown: [] });
		expect(matchesLenient(ast.value, props('B/x.md'), ctx).value).toBe(false);
		// Strictly, as always: an empty or matches nothing.
		expect(matches(ok({ and: ['file.inFolder("A")', { or: [] }] }), props('A/x.md'), ctx)).toBe(false);
	});
	test('a skipped leaf under not counts false, so the note stays', () => {
		const ast = parseFilter({ not: ['file.hasLink("Mum")'] }, 'subscription', { lenient: true });
		if (!ast.ok) throw new Error(ast.error.error);
		expect(matchesLenient(ast.value, props('a.md'), ctx)).toEqual({ value: true, thrown: ['file.hasLink("Mum")'] });
	});
});
