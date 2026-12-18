import { describe, expect, test } from 'bun:test';
import { EMPTY_FACTS } from '@oxidian/protocol';
import { BASE_READ_MAX, baseFactsText, isBasePath, jsonWithin, readBaseFacts, storedBaseFacts } from '../src/core/base-facts';

/**
 * A base's YAML read into facts (base-facts.ts), on the owner's own two bases (fixtures/, copied as they are in
 * his vault): Family.base, whose Birthdays view the phone shows, and Calendar.base, which brings it in.
 */
const fixture = (name: string) => Bun.file(new URL(`./fixtures/${name}`, import.meta.url)).text();

describe('reading a base', () => {
	test("Family.base: its filters and views, and nothing of Obsidian's own state", async () => {
		const facts = readBaseFacts(await fixture('Family.base'));
		if ('error' in facts) throw new Error(facts.error);
		expect(Object.keys(facts.properties)).toEqual(['filters', 'views', 'properties']);
		expect(facts.properties.filters).toEqual({
			or: [
				{ or: ['file.fullname == "Malte Arthur Refslund.md"', 'file.fullname == "Barbara Mikołaszek.md"'] },
				{ and: ['file.inFolder("Info/People/Individuals/Family")', 'file.ext == "md"'] }
			]
		});
		const views = facts.properties.views as Record<string, unknown>[];
		expect(views.map((v) => v.name)).toEqual(['Overview', 'Family', 'Birthdays']);
		const birthdays = views[2];
		expect(birthdays).toMatchObject({
			type: 'oxidian-calendar-month',
			filters: { and: ['file.inFolder("Info/People/Individuals/Family")', '!file.ext.endsWith("base")'] },
			'properties:start': ['Date of Birth'],
			repeatAll: 'Every year',
			repeatUntil: 'note.Date of Passing'
		});
		expect((birthdays.entryStyles as { icons: string[] }[]).map((s) => s.icons[0])).toEqual(['🇩🇰', '🇵🇱', '🇨🇳', '🇹🇭', '🇩🇪']);
		expect({ tags: facts.tags, links: facts.links, embeds: facts.embeds, hasCode: facts.hasCode }).toEqual({ tags: [], links: [], embeds: [], hasCode: false });
	});
	test('Calendar.base: the view that brings Birthdays in', async () => {
		const facts = readBaseFacts(await fixture('Calendar.base'));
		if ('error' in facts) throw new Error(facts.error);
		expect(facts.properties.filters).toEqual({ and: ['file.inFolder("Calendar")'] });
		expect(facts.properties.views).toEqual([
			{
				type: 'oxidian-calendar',
				mode: 'month',
				name: 'Main Calendar',
				order: ['file.name'],
				startDate: 'note.start date',
				weekNumbers: true,
				'properties:start': ['Start'],
				bringIn: ['Info/People/Individuals/Family/Family.base#Birthdays']
			}
		]);
	});
	test('a malformed base reads as an error, never a throw', () => {
		for (const text of ['views: [unclosed\n', 'filters:\n  and:\n - x\n   - y\n', 'a: 1\na: 2\n', '- a list\n- at the top\n', 'just text', '---\na: 1\n---\nb: 2\n'])
			expect(readBaseFacts(text)).toHaveProperty('error');
	});
	test('an alias bomb is refused by the parser, not expanded', () => {
		const lines = ['a: &a ["x","x","x","x","x","x","x","x","x"]'];
		for (let i = 1; i < 12; i++) lines.push(`${String.fromCharCode(97 + i)}: &${String.fromCharCode(97 + i)} [${Array(9).fill(`*${String.fromCharCode(96 + i)}`).join(',')}]`);
		lines.push('views: *l');
		expect(readBaseFacts(lines.join('\n'))).toEqual({ error: 'not YAML: Excessive alias count indicates a resource exhaustion attack' });
	});
	test('an empty base has no views; a key it lacks is left out', () => {
		expect(readBaseFacts('')).toEqual(EMPTY_FACTS);
		expect(readBaseFacts('views: []\n')).toEqual({ ...EMPTY_FACTS, properties: { views: [] } });
	});
});

describe('stored facts', () => {
	const row = { path: 'Family.base', hash: 'h1', base_facts: JSON.stringify({ ...EMPTY_FACTS, properties: { views: [] } }), base_hash: 'h1' };
	test('apply only to a base, read from the content it has now', () => {
		expect(storedBaseFacts(row)).toEqual({ ...EMPTY_FACTS, properties: { views: [] } });
		expect(storedBaseFacts({ ...row, hash: 'h2' })).toBeNull();
		expect(storedBaseFacts({ ...row, base_hash: null })).toBeNull();
		expect(storedBaseFacts({ ...row, path: 'Family.md' })).toBeNull();
		expect(storedBaseFacts({ ...row, base_facts: JSON.stringify({ error: 'not YAML' }) })).toBeNull();
		expect(storedBaseFacts({ ...row, base_facts: '{' })).toBeNull();
	});
	test('a base is known by its extension, any case', () => {
		expect(['a.base', 'A/B.BASE', 'x.Base'].map(isBasePath)).toEqual([true, true, true]);
		expect(['a.md', 'base', 'a.base.md', '.base'].map(isBasePath)).toEqual([false, false, false, false]);
	});
});

describe('facts too large to keep', () => {
	test('a base whose aliases repeat into more than the limit keeps none', () => {
		const long = 'v'.repeat(30_000);
		const text = `x: &v [{ name: "${long}" }]\nviews: [${Array(12).fill('*v').join(', ')}]\n`;
		expect(text.length).toBeLessThan(BASE_READ_MAX);
		expect(baseFactsText(text)).toBe(JSON.stringify({ error: 'too-large' }));
		expect(JSON.parse(baseFactsText('views: []\n'))).toEqual({ ...EMPTY_FACTS, properties: { views: [] } });
	});
	test('writing stops early once the estimate passes the limit', () => {
		let read = 0;
		const value: Record<string, string> = {};
		for (let i = 0; i < 10_000; i++) Object.defineProperty(value, `k${i}`, { enumerable: true, get: () => (read++, 'x'.repeat(100)) });
		expect(jsonWithin(value, 50_000)).toBeNull();
		expect(read).toBeLessThan(1_000);
	});
	test('the exact length decides what the estimate misses: escapes', () => {
		const quotes = '"'.repeat(60_000);
		expect(jsonWithin({ q: quotes }, 100_000)).toBeNull();
		expect(jsonWithin({ q: 'x'.repeat(60_000) }, 100_000)).not.toBeNull();
	});
});
