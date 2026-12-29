import { describe, expect, test } from 'bun:test';
import { EMPTY_FACTS, type FileFacts } from '@oxidian/protocol';
import { accessFor, attachmentAccess, compileRule, ruleMatches, type AccessFile, type CompiledRule, type Rule } from './index';

/** A note whose properties can't be read, and what stands in its text. */
const unread = (path: string, text: Partial<FileFacts> = {}): AccessFile => ({ path, owner: 'arthur', scope: 'vault', facts: { error: 'frontmatter', tags: [], links: [], embeds: [], ...text } });
/** One of which not even that is known, by a link in it that is too long to read, say. */
const unknown = (path: string): AccessFile => ({ path, owner: 'arthur', scope: 'vault', facts: { error: 'unknown' } });
const rule = (filter: unknown, over: Partial<Rule> = {}): CompiledRule => {
	const compiled = compileRule({ id: 'r', owner: 'arthur', who: 'everyone', level: 'hidden', ...over, filter });
	if (!compiled.ok) throw new Error(compiled.error);
	return compiled.rule;
};
const says = (filter: unknown, file: AccessFile) => ruleMatches(rule(filter), file);

const LATE = 'date("2026-12-01") + every > date("2026-12-24")';

describe("what a rule says of a note whose properties can't be read", () => {
	const file = unread('Clients/Offer.md', { tags: ['plan/next'], links: ['Home'], embeds: ['fig.png'] });
	const cases: [string, unknown, boolean | null][] = [
		['a folder that it is in', 'file.inFolder("Clients")', true],
		['one that it is not in', 'file.inFolder("Family")', false],
		['its name', 'file.name.contains("offer")', true],
		['a property', 'status == "draft"', null],
		['a property it may lack', '!file.hasProperty("public")', null],
		['its properties', 'file.properties.contains("status")', null],
		['a tag of its text', 'file.hasTag("other", "plan")', true],
		['…and that it has none', '!file.hasTag("plan")', false],
		['a tag that its properties may have', 'file.hasTag("secret")', null],
		['tags as a list', 'file.tags.contains("plan/next")', true],
		['tags in other letters', 'file.Tags.contains("Plan/Next")', true],
		['all of some tags, each of which it has', 'file.tags.containsAll("plan/next", "PLAN/next")', true],
		['all of some tags, one of which it may have', 'file.tags.containsAll("plan/next", "secret")', null],
		['a link of its text', 'file.links.contains("home")', true],
		['a picture of its text', 'file.embeds.containsAny("a.png", "fig.png")', true],
		['how many tags it has, as it may have more', 'file.tags.length() == 1', null],
		['a tag that a property names', 'file.tags.contains(status)', null],
		['a place and a property', 'file.inFolder("Clients") && status == "draft"', null],
		['another place and a property', 'status == "draft" && file.inFolder("Family")', false],
		['its place or a property', 'status == "draft" || file.inFolder("Clients")', true],
		['another place or a property', 'file.inFolder("Family") || status == "draft"', null],
		['neither of them', '!(file.inFolder("Family") || status == "draft")', null],
		['a row of them', 'a == 1 && b == 2 && file.ext == "txt" && c == 3', false],
		['groups: all', { and: ['file.inFolder("Clients")', { not: ['status == "open"'] }] }, null],
		['groups: all, elsewhere', { and: [{ not: ['status == "open"'] }, 'file.inFolder("Family")'] }, false],
		['groups: one', { or: ['status == "open"', 'file.hasTag("plan")'] }, true],
		['groups: none', { not: ['status == "open"', 'file.inFolder("Clients")'] }, false],
		['whatever it is', 'true', true],
		// A date and a text that is no time span can't be added up: the rule can't be worked out then, and hides the note.
		['a time that a property names', `${LATE}`, null],
		['such a time and another place', `${LATE} && file.inFolder("Family")`, null],
		['another place first', `file.inFolder("Family") && ${LATE}`, false],
		['such a time or its place', `${LATE} || file.inFolder("Clients")`, true],
		['its place first', `file.inFolder("Clients") || ${LATE}`, true],
		['none of them', `!(${LATE} || file.inFolder("Clients"))`, null],
		['such a time as a part of another', `(due == null || ${LATE}) == true && file.inFolder("Family")`, null],
		['groups: all, with such a time', { and: [LATE, 'file.inFolder("Family")'] }, null],
		['groups: one, with such a time', { or: [LATE, 'file.inFolder("Clients")'] }, true],
		['a time that is none, and another place', 'date("2026-12-01") + "soon" > date("2026-12-24") && file.inFolder("Family")', true],
		['another place, and a time that is none', 'file.inFolder("Family") && date("2026-12-01") + "soon" > date("2026-12-24")', false],
		['a time that is none, of a date that a property names', 'date(due) + "soon" > date("2026-12-24") && file.inFolder("Family")', null],
		['a week before a date that a property names, and another place', 'date(due) - "7d" > date("2026-12-24") && file.inFolder("Family")', false],
		['days before it, and another place', 'date(due) - 7 > 1 && file.inFolder("Family")', false],
		['the sum of two properties, and another place', 'count + every > 3 && file.inFolder("Family")', false],
		['a number that a property names, and another place', 'count + 1 > 3 && file.inFolder("Family")', false]
	];
	for (const [name, filter, answer] of cases) test(name, () => expect(says(filter, file)).toBe(answer));

	test('without what is known of its text, its place still answers', () => {
		const long = unknown('Clients/Offer.md');
		expect(['file.inFolder("Clients")', 'file.hasTag("plan")', 'file.links.contains("home")', '!file.hasTag("plan")'].map((filter) => says(filter, long))).toEqual([true, null, null, null]);
	});

	test('whether it has none at all is left open, also where its text has one', () => {
		expect([says('file.tags.isEmpty()', file), says('file.tags.isEmpty()', unread('a.md', { tags: [] }))]).toEqual([null, null]);
	});

	/** The note as it is once its properties can be read, whatever they turn out to be. */
	const properties: FileFacts['properties'][] = [
		{}, { status: 'draft' }, { status: 'open' }, { status: 'plan/next' }, { public: true }, { a: 1, b: 2, c: 3 }, { every: 'so often' }, { every: '30d' }, { every: '1d' }, { due: '2026-12-31' }, { due: '2026-12-31', every: 'so often' },
		{ due: '2026-12-31', every: '1d' }, { count: 3 }
	];
	const readable: AccessFile[] = properties.flatMap((props) =>
		[[], ['secret'], ['plan']].map((tags) => ({ ...file, facts: { ...EMPTY_FACTS, tags: ['plan/next', ...tags], links: ['Home'], embeds: ['fig.png'], properties: props } }))
	);

	test('what it answers holds whatever the properties turn out to be, and what it leaves open does depend on them', () => {
		for (const [name, filter, answer] of cases) {
			const answers = new Set(readable.map((note) => says(filter, note)));
			expect([name, [...answers].sort()]).toEqual([name, answer === null ? [false, true] : [answer]]);
		}
	});

	test('somebody has what they have of it whatever they turn out to be; where that depends on them, nothing if the rule is new to it, and else what they had', () => {
		for (const [name, filter] of cases) {
			for (const level of ['hidden', 'read'] as const) {
				const asked = rule(filter, { level });
				const later = new Set(readable.map((note) => accessFor('basia', note, [asked], 'edit')));
				const [sure] = later;
				const has = (['hides', 'keeps'] as const).map((unanswered) => accessFor('basia', file, [asked], 'edit', unanswered));
				expect([name, level, has]).toEqual([name, level, later.size === 1 ? [sure, sure] : ['hidden', 'edit']]);
			}
		}
	});
});

describe("what somebody has of a note whose properties can't be read", () => {
	const has = (rules: CompiledRule[], previous: 'edit' | 'read' | 'hidden' | null, anew: boolean, file = unread('Clients/Offer.md')) => accessFor('basia', file, rules, previous, anew ? 'hides' : 'keeps');
	const place = rule('file.inFolder("Clients")');
	const property = rule('status == "draft"');

	test('a rule that goes by its place is asked as ever', () => {
		for (const anew of [true, false]) {
			expect(has([place], 'edit', anew)).toBe('hidden');
			expect(has([rule('file.inFolder("Clients")', { level: 'read' })], 'edit', anew)).toBe('read');
			expect(has([rule('file.inFolder("Family")')], 'edit', anew)).toBe('edit');
		}
	});

	test('one that only its properties could answer counts as hiding when it is new to the note, whatever its level, and else the note stays as it was', () => {
		for (const level of ['hidden', 'read'] as const) {
			expect(has([rule('status == "draft"', { level })], 'edit', true)).toBe('hidden');
			expect(has([rule('status == "draft"', { level })], 'edit', false)).toBe('edit');
		}
		expect(has([property], 'read', false)).toBe('read');
		expect(has([property, place], 'edit', false)).toBe('hidden');
		expect(has([rule('status == "draft"', { level: 'edit' })], 'edit', true)).toBe('edit');
	});

	test('while nothing of its text is known, it stays as it was for a block that is too large, as one is that is just being opened, and not for a link that is too long; what goes by its place is asked as ever', () => {
		const open = { ...unknown('Clients/Offer.md'), facts: { error: 'frontmatter' } };
		for (const [file, stays] of [[unknown('Clients/Offer.md'), false], [open, true]] as const) {
			for (const anew of [true, false]) {
				for (const asked of [property, rule('!file.hasTag("ok")'), rule('file.hasTag("secret")')]) {
					expect(has([asked], 'edit', anew, file)).toBe(stays && !anew ? 'edit' : 'hidden');
					expect(has([asked], 'hidden', anew, file)).toBe('hidden');
				}
				expect([has([], 'edit', anew, file), has([rule('file.inFolder("Family") && status == "draft"')], 'edit', anew, file)]).toEqual(['edit', 'edit']);
				expect(has([rule('file.inFolder("Clients")', { level: 'read' })], 'edit', anew, file)).toBe('read');
			}
		}
	});

	test('a tag that its text has no more may stand in its properties: the note stays as it was', () => {
		const ok = rule('!file.hasTag("ok")');
		expect(has([ok], 'edit', false, unread('a.md', { tags: ['ok'] }))).toBe('edit');
		expect([has([ok], 'edit', false), has([ok], 'edit', true)]).toEqual(['edit', 'hidden']);
	});

	test('what stands in its text answers where Obsidian keeps nothing of the note', () => {
		const empty = { ...unread('a.md'), facts: { error: 'frontmatter', tags: [], links: [], embeds: [], inText: { tags: ['secret'], links: ['Home'], embeds: ['fig.png'] } } };
		expect(['file.hasTag("secret")', 'file.links.contains("home")', 'file.embeds.contains("fig.png")', 'file.hasTag("other")'].map((filter) => says(filter, empty))).toEqual([true, true, true, null]);
	});

	test('what the note says for sure is asked without the rules that only its properties could answer', () => {
		const sure = (rules: CompiledRule[], file: AccessFile) => accessFor('basia', file, rules, 'edit', 'says-nothing');
		for (const file of [unread('Clients/Offer.md'), unknown('Clients/Offer.md')]) expect([sure([property], file), sure([property, place], file)]).toEqual(['edit', 'hidden']);
	});

	test('nothing opens it: neither a rule that is gone nor one that is looser than what they had', () => {
		for (const anew of [true, false]) {
			expect(has([], 'hidden', anew)).toBe('hidden');
			expect(has([], 'read', anew)).toBe('read');
			expect(has([], null, anew)).toBe('hidden');
			expect(has([rule('file.inFolder("Clients")', { level: 'read' })], 'hidden', anew)).toBe('hidden');
		}
	});

	test("rules for others, and other people's, aren't asked", () => {
		expect(has([rule('status == "draft"', { who: ['carl'] }), rule('status == "draft"', { owner: 'carl' })], 'edit', true)).toBe('edit');
		expect(accessFor('arthur', unread('a.md'), [property], null, 'hides')).toBe('edit');
	});

	test('one that can be read goes by what it says, new or not', () => {
		const open: AccessFile = { path: 'a.md', owner: 'arthur', scope: 'vault', facts: { ...EMPTY_FACTS, properties: { status: 'open' } } };
		for (const anew of [true, false]) expect(has([property], 'hidden', anew, open)).toBe('edit');
	});

	test('one that can be read, by a rule that cannot be worked out for it, is hidden, new or not', () => {
		const every: AccessFile = { path: 'a.md', owner: 'arthur', scope: 'vault', facts: { ...EMPTY_FACTS, properties: { every: 'so often' } } };
		expect(says(LATE, every)).toBe(true);
		for (const anew of [true, false]) expect(has([rule(LATE, { level: 'read' })], 'edit', anew, every)).toBe('hidden');
	});

	test('a picture goes by its own rules and the notes that show it', () => {
		const pic: AccessFile = { path: 'pics/fig.png', owner: 'arthur', scope: 'vault', facts: EMPTY_FACTS };
		expect(attachmentAccess('basia', pic, [property], ['hidden'], 'edit')).toBe('hidden');
		expect(attachmentAccess('basia', pic, [property], ['edit'], 'hidden')).toBe('edit');
	});
});
