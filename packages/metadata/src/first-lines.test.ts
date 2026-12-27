import { describe, expect, test } from 'bun:test';
import { createFactsReader, readFacts, storedFacts, viewFacts } from './index';

/** Properties that aren't quite at a note's top (first-lines.ts). */
const reads = (text: string): 'open' | 'off top' | 'private' | 'unread' => {
	const read = readFacts('n.md', text);
	if (read.ok) return read.value.properties.private === true ? 'private' : 'open';
	return read.error.offTop ? 'off top' : read.error.saysPrivate ? 'private' : 'unread';
};
const all = (texts: string[], is: string) => expect(texts.map((text) => [text, reads(text)])).toEqual(texts.map((text) => [text, is]));

describe('a block that says Private and is a little off the top', () => {
	test('its first line is nearly ---', () => {
		all(['---- ', '--', '-----', '--- ', '---\t', ' ---', '     ---', '\n---', '\n\n \n---', '\u2014-', '\u2013\u2013'].map((first) => `${first}\nprivate: true\n---\ntext\n`), 'off top');
		all(['----\nprivate: true', '--- \nstatus: a\nlist:\n- a\n  - b\n\n"Private": "yes" # so\ntext', '--\na: b\nsome text\nprivate: 1\n--\n', ' ---\n private: true\n ---\n'], 'off top');
	});

	test('it stands behind another, or a line stands above it', () => {
		all(['---\ntags: a\n---\n---\nprivate: true\n---\n', '---\ntags: a\n---\n\n---\nprivate: true\n', '---\na: 1\na: 2\n---\n---\nprivate: true\n---\n'], 'off top');
		all(['A line\n---\nprivate: true\n---\n', '#t\n\nx\n\n --- \nstatus: a\nPRIVATE: Yes\n---\n', `${'x\n'.repeat(9)}---\nprivate: true\n---\n`, '---\ntags: a\n---\nA line\n---\nprivate: true\n---\n', 'x\n---\ny\n---\nprivate: true\n----'], 'off top');
	});

	test('its first line is gone', () => {
		all(['private: true', 'Private: yes\n---\ntext', '\n\nprivate: true\ntext', 'title: Trip\ntags:\n- a\n  - b\nprivate: true\n---\n', `${'key: 1\n'.repeat(30)}private: true\n---\n`], 'off top');
	});

	test('one that does begin the note says it all, whatever stands behind it', () => {
		all(['---\nprivate: true\n---\n---\nprivate: true\n---\n', '---\nprivate: true\na: 1\na: 2\n---\n---\nprivate: true\n---\n', '---\nprivate: true\nprivate: true', '---\nprivate: true\n---\nx\n---\nprivate: true\n---\n'], 'private');
	});

	test('a view reads the note as Obsidian does, with the properties at its top', () => {
		const stored = storedFacts(readFacts('n.md', '---\ntags: a\n---\n---\nprivate: true\n---\n[[b]]'));
		expect(stored).toEqual({ error: 'frontmatter', saysPrivate: true, offTop: true, properties: { tags: 'a' }, tags: ['a'], links: ['b'], embeds: [], hasCode: false, reader: 3 });
		expect(viewFacts(stored)).toEqual({ properties: { tags: 'a' }, tags: ['a'], links: ['b'], embeds: [], hasCode: false, reader: 3 });
	});
});

describe('no such block', () => {
	test('it says something else, or not by itself', () => {
		all(['----\nprivate: false\n---\n', '--\nstatus: open\n--\n', '--- \nmeta:\n  private: true\n---\n', 'x\n---\n- private: true\n---\n', 'x\n---\nabout private: true\n---\n', 'x\n---\nPrivate: a true story\n---\n', 'x\n---\nprivate:: true\n---\n', '| private: true |\n| --- |\n'], 'open');
	});

	test('code, text far below, and a line that nothing closes', () => {
		all(['```yaml\n---\nprivate: true\n---\n```\n', 'x\n\n    ---\n    private: true\n    ---\n', 'x\n```\n---\n```\nprivate: true\n---\n', '> ---\n> private: true\n> ---\n', '~~~\nprivate: true\n~~~\n'], 'open');
		all([`${'x\n'.repeat(10)}---\nprivate: true\n---\n`, 'x\n---\nprivate: true\ntext\n', 'Name: x\ntext\nprivate: true\n---\n', '---\ntags: a\n---\nprivate: true\ntext', `x\n---\n${'word '.repeat(4000)}\nprivate: true\n---\n`], 'open');
	});

	/** A generator of numbers from 0 to 1, the same each time. */
	const random = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed / 2 ** 31);

	test('notes with rules, tables, headings, lists and code are read as ever', () => {
		const PARTS = [
			'---\n', '***\n', '----------\n', 'Title\n---\n', 'Title\n===\n', '# Heading\n', '| a | b |\n| --- | --- |\n| private | true |\n', 'Some words: and more.\n', 'Rooms: 2\nPrice: 100\n',
			'- item\n- key: value\n', '```yaml\n---\nprivate: true\n---\n```\n', '> quoted: true\n> ---\n', 'This is private: true or not.\n', 'Private rooms: yes\n', 'Private: no\n', 'Is it private? Yes.\n', '\n', '\n\n',
			'- [ ] private: true\n', '**Private:** yes\n', '1. private: true\n', '%% private: true %%\n', '-- \nArthur\n', '--\n', 'private:: true\n', '    private: true\n',
		];
		const next = random(7);
		for (let i = 0; i < 5000; i++) {
			const text = (i % 3 ? '' : '---\ntags: a\n---\n') + Array.from({ length: 1 + Math.floor(next() * 12) }, () => PARTS[Math.floor(next() * PARTS.length)]!).join('');
			if (reads(text) !== 'open' && !/^---\n/.test(text)) throw new Error(JSON.stringify(text));
		}
	});

	test('nothing of the first lines is held behind them', () => {
		const held = (text: string) => {
			const reader = createFactsReader('n.md');
			reader.push(text);
			return reader.end().endState.first;
		};
		const text = 'word word\n';
		expect(held(text.repeat(9))).toBeDefined();
		expect(held(text.repeat(10))).toBeUndefined();
		expect(held(`Title\n---\n${text.repeat(2000)}`)).toBeUndefined();
		expect(held('---\nprivate: true\n---\n')).toBeUndefined();
	});
});
