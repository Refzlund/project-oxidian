import { describe, expect, test } from 'bun:test';
import type { FileFacts } from '@oxidian/protocol';
import { accessFor, attachmentAccess, compileRule, isPrivate, loosens, type AccessFile, type CompiledRule, type Rule } from './index';

const facts = (over: Partial<FileFacts> = {}): FileFacts => ({ properties: {}, tags: [], links: [], embeds: [], hasCode: false, ...over });
const note = (path: string, over: Partial<FileFacts> = {}, owner = 'arthur'): AccessFile => ({ path, owner, scope: 'vault', facts: facts(over) });
const rule = (r: Omit<Rule, 'id' | 'owner'> & { owner?: string }): CompiledRule => {
	const c = compileRule({ id: 'r', owner: 'arthur', ...r });
	if (!c.ok) throw new Error(c.error);
	return c.rule;
};

describe('accessFor', () => {
	const rules = [
		rule({ filter: 'file.hasTag("secret")', who: ['carl'], level: 'hidden' }),
		rule({ filter: 'file.inFolder("Family")', who: 'everyone', level: 'read' }),
		rule({ filter: 'file.inFolder("Family/Finance")', who: ['basia'], level: 'hidden' }),
		rule({ filter: 'file.hasTag("secret")', who: 'everyone', level: 'read', owner: 'basia' })
	];
	const cases: [string, AccessFile, string, string][] = [
		['the owner always edits', note('a.md', { tags: ['secret'] }), 'arthur', 'edit'],
		['no rule matches: editable', note('a.md'), 'basia', 'edit'],
		['a rule for Carl only', note('a.md', { tags: ['secret'] }), 'carl', 'hidden'],
		['…leaves Basia alone (Basia’s own rule is about her files)', note('a.md', { tags: ['secret'] }), 'basia', 'edit'],
		['read-only folder', note('Family/x.md'), 'basia', 'read'],
		['the strictest matching rule wins', note('Family/Finance/x.md'), 'basia', 'hidden'],
		['…and only for whom it names', note('Family/Finance/x.md'), 'carl', 'read'],
		['Private: true beats every rule', note('Family/x.md', { properties: { private: 'Yes' } }), 'basia', 'hidden']
	];
	for (const [name, file, person, level] of cases) test(name, () => expect(accessFor(person, file, rules, null)).toBe(level as never));

	test('personal files belong to their person', () => {
		const settings: AccessFile = { path: '.obsidian/app.json', owner: 'arthur', scope: 'person', facts: facts() };
		expect(accessFor('arthur', settings, [], null)).toBe('edit');
		expect(accessFor('basia', settings, [], null)).toBe('hidden');
	});

	test('facts that could not be read keep the previous level, and a new file is hidden', () => {
		const broken: AccessFile = { path: 'a.md', owner: 'arthur', scope: 'vault', facts: { error: 'frontmatter' } };
		expect(accessFor('basia', broken, [], 'read')).toBe('read');
		expect(accessFor('basia', broken, [], null)).toBe('hidden');
	});

	test('one that could not be read but says Private is hidden from everyone but its owner, whatever they had', () => {
		const broken: AccessFile = { path: 'Family/a.md', owner: 'arthur', scope: 'vault', facts: { error: 'frontmatter', saysPrivate: true } };
		for (const previous of ['edit', 'read', 'hidden', null] as const) expect(accessFor('basia', broken, rules, previous)).toBe('hidden');
		expect(accessFor('arthur', broken, rules, 'edit')).toBe('edit');
	});

	test('a rule with a bad filter is refused when saved', () => {
		expect(compileRule({ id: 'x', owner: 'a', filter: 'file.hasLink("x")', who: 'everyone', level: 'hidden' }).ok).toBe(false);
		expect(compileRule({ id: 'x', owner: 'a', filter: 'x ==', who: 'everyone', level: 'hidden' }).ok).toBe(false);
	});
});

describe('attachments follow the notes that embed them', () => {
	const pic = note('Pics/cat.png');
	test('embedded only in a hidden note: hidden', () => expect(attachmentAccess('basia', pic, [], ['hidden'], null)).toBe('hidden'));
	test('also in a shared note: shared', () => expect(attachmentAccess('basia', pic, [], ['hidden', 'edit'], null)).toBe('edit'));
	test('its own rules still apply', () =>
		expect(attachmentAccess('basia', pic, [rule({ filter: 'file.ext == "png"', who: 'everyone', level: 'read' })], ['edit'], null)).toBe('read'));
	test('never embedded: its own rules', () => expect(attachmentAccess('basia', pic, [], null, null)).toBe('edit'));
	test('orphaned: keeps what it had, never looser', () => {
		expect(attachmentAccess('basia', pic, [], [], 'hidden')).toBe('hidden');
		expect(attachmentAccess('basia', pic, [], [], 'read')).toBe('read');
		expect(attachmentAccess('carl', pic, [], [], null)).toBe('hidden');
	});
	test('the owner always has their attachment', () => expect(attachmentAccess('arthur', pic, [], ['hidden'], null)).toBe('edit'));
});

test('helpers', () => {
	expect(loosens('hidden', 'read')).toBe(true);
	expect(loosens('edit', 'read')).toBe(false);
	expect(isPrivate({ PRIVATE: 'true' })).toBe(true);
});
