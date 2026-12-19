import { expect, mock, test } from 'bun:test';
import * as yaml from 'yaml';

/**
 * Typing in a note reads it whole again at every edit (server notes.ts, segments.ts): a frontmatter read lately is
 * remembered with what it read as, so typing in the body never reads its YAML again (frontmatter.ts, the banner's
 * "typing"). Counted at yaml's `parseDocument`, which this file wraps with a counter and passes on unchanged.
 */
let parses = 0;
const parseDocument = yaml.parseDocument;
mock.module('yaml', () => ({
	...yaml,
	parseDocument: (...args: Parameters<typeof parseDocument>) => {
		parses++;
		return parseDocument(...args);
	}
}));
const { readFacts } = await import('./index');
const { readProperties } = await import('./frontmatter');

/** A frontmatter of about `kb` KB, its first line `id` so two can differ. */
const frontmatter = (id: string, kb: number) => `id: ${id}\nlist:\n${'  - an item of the list\n'.repeat(Math.ceil((kb * 1024) / 24))}`;

test('typing in the body of a note with a large frontmatter reads its YAML once', () => {
	const fm = frontmatter('a', 8);
	const before = parses;
	const first = readFacts('n.md', `---\n${fm}---\nbody #one`);
	const second = readFacts('n.md', `---\n${fm}---\nbody #one #two`);
	expect(parses - before).toBe(1);
	expect(first.ok && first.value.properties.id).toBe('a');
	expect(second.ok && second.value.tags).toEqual(['one', 'two']);
	expect(second.ok && second.value.properties).toEqual(first.ok && first.value.properties);
	// A change to the frontmatter reads it again.
	readFacts('n.md', `---\n${fm.replace('id: a', 'id: b')}---\nbody`);
	expect(parses - before).toBe(2);
});

test('a small frontmatter is read each time: remembering it would cost more', () => {
	const before = parses;
	readProperties('a: 1');
	readProperties('a: 1');
	expect(parses - before).toBe(2);
});

test('each read gets its own properties: a change to one is never seen by the next', () => {
	const fm = frontmatter('c', 4);
	const first = readProperties(fm);
	if (!first.ok) throw new Error('not read');
	first.properties.id = 'changed';
	(first.properties.list as string[]).push('more');
	const second = readProperties(fm);
	expect(second.ok && second.properties.id).toBe('c');
	expect(second.ok && (second.properties.list as string[]).includes('more')).toBe(false);
});

test('what is remembered is bounded: past about a million characters the longest unread is read again', () => {
	const first = frontmatter('first', 60);
	readProperties(first);
	const before = parses;
	readProperties(first);
	expect(parses - before).toBe(0);
	// Twenty more of about 60 KB each: well past what is kept, so the first is forgotten.
	for (let i = 0; i < 20; i++) readProperties(frontmatter(`other ${i}`, 60));
	const after = parses;
	readProperties(first);
	expect(parses - after).toBe(1);
});
