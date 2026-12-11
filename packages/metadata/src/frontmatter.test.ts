import { describe, expect, test } from 'bun:test';
import { isPrivate, readFacts } from './index';

const props = (text: string) => {
	const r = readFacts('n.md', text);
	if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r.error)}`);
	return r.value.properties;
};
const failsFrontmatter = (text: string) => {
	const r = readFacts('n.md', text);
	expect(r.ok).toBe(false);
	if (!r.ok) expect(r.error.error).toBe('frontmatter');
};

describe('frontmatter', () => {
	test('scalars keep Obsidian types', () => {
		expect(
			props('---\ntitle: Hello world\nn: 42\nf: -1.5\nyes: yes\nno: no\nt: true\nF: False\nnil:\ntilde: ~\nq: "a: b # c"\ns: \'it\'\'s\'\nurl: https://x.org/a?b=c\n---\nbody'),
		).toEqual({
			title: 'Hello world',
			n: 42,
			f: -1.5,
			yes: 'yes',
			no: 'no',
			t: true,
			F: false,
			nil: null,
			tilde: null,
			q: 'a: b # c',
			s: "it's",
			url: 'https://x.org/a?b=c',
		});
	});

	test('keys are kept as written, with spaces and case', () => {
		expect(props('---\nMy Key: v\nPrivate: true\n"quoted: key": 1\n---\n')).toEqual({ 'My Key': 'v', Private: true, 'quoted: key': 1 });
	});

	test('inline and block lists', () => {
		expect(props('---\na: [x, "y, z", 3, [[Note]]]\nb:\n  - one\n  - "two"\n  -\nc: []\nd:\n- top\n---\n')).toEqual({
			a: ['x', 'y, z', 3, '[[Note]]'],
			b: ['one', 'two', null],
			c: [],
			d: ['top'],
		});
	});

	test('comments, blank lines, trailing comments and block scalars', () => {
		expect(props('---\n# comment\n\na: b # trailing\nlit: |\n  line 1\n  line 2\nfold: >-\n  one\n  two\nend: 1\n---\n')).toEqual({
			a: 'b',
			lit: 'line 1\nline 2\n',
			fold: 'one two',
			end: 1,
		});
	});

	test('`...` closes, CRLF works, BOM is skipped, empty frontmatter is fine', () => {
		expect(props('---\na: 1\n...\nbody')).toEqual({ a: 1 });
		expect(props('---\r\na: 1\r\nb: [x]\r\n---\r\nbody')).toEqual({ a: 1, b: ['x'] });
		expect(props('\uFEFF---\na: 1\n---\n')).toEqual({ a: 1 });
		expect(props('---\n---\nbody')).toEqual({});
		expect(props('---\na: 1\n---')).toEqual({ a: 1 });
	});

	test('only at the very start of the file', () => {
		expect(props('\n---\na: 1\n---\n')).toEqual({});
		expect(props(' ---\na: 1\n---\n')).toEqual({});
		expect(props('----\na: 1\n----\n')).toEqual({});
		expect(props('--- x\na: 1\n---\n')).toEqual({});
		expect(props('---')).toEqual({});
	});

	test('malformed frontmatter fails closed', () => {
		failsFrontmatter('---\nprivate: true\nnot a pair\n---\n');
		failsFrontmatter('---\n- orphan item\n---\n');
		failsFrontmatter('---\nprivate: true\n');
		failsFrontmatter('---\nprivate: true\nbody without end');
		failsFrontmatter('---\na:\n  nested: map\n---\n');
		failsFrontmatter('---\na: 1\na: 2\n---\n');
		failsFrontmatter('---\na: b: c\n---\n');
		failsFrontmatter('---\na: [x, y\n---\n');
		failsFrontmatter('---\na: "unterminated\n---\n');
		failsFrontmatter('---\nkey:value\n---\n');
		failsFrontmatter('---\na: 1\n  continuation\n---\n');
	});

	test('tags and links from properties', () => {
		const r = readFacts('n.md', '---\ntags: [one, "#two", 2024]\ntag: three, four five\nup: "[[Parent|p]]"\nrel: [[Sib#h]]\nmore:\n  - "[[A]] and [[B]]"\n---\n');
		expect(r.ok && r.value.tags).toEqual(['one', 'two', 'three', 'four', 'five']);
		expect(r.ok && r.value.links).toEqual(['Parent', 'Sib', 'A', 'B']);
		const b = readFacts('n.md', '---\ntags:\n  - x/y\n  - "#z"\n---\n#X/Y');
		expect(b.ok && b.value.tags).toEqual(['x/y', 'z']);
	});
});

describe('isPrivate', () => {
	const priv = (text: string) => isPrivate(props(text));
	test('true variants', () => {
		expect(priv('---\nPrivate: true\n---\n')).toBe(true);
		expect(priv('---\nprivate: yes\n---\n')).toBe(true);
		expect(priv('---\nPRIVATE: "True"\n---\n')).toBe(true);
		expect(priv('---\nprivate: 1\n---\n')).toBe(true);
		expect(priv('---\nprivate: "1"\n---\n')).toBe(true);
		expect(priv('---\nprivate: YES\n---\n')).toBe(true);
		expect(priv('---\nPrivate: false\nprivate: true\n---\n')).toBe(true);
	});
	test('false variants', () => {
		expect(priv('---\nPrivate: false\n---\n')).toBe(false);
		expect(priv('---\nprivate: no\n---\n')).toBe(false);
		expect(priv('---\nprivate: 0\n---\n')).toBe(false);
		expect(priv('---\nprivate:\n---\n')).toBe(false);
		expect(priv('---\nprivately: true\n---\n')).toBe(false);
		expect(priv('no frontmatter\nprivate: true')).toBe(false);
		expect(isPrivate({})).toBe(false);
	});
});
