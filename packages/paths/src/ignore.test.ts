import { describe, expect, test } from 'bun:test';
import { BUILT_IN_IGNORES, ignoredBy, parseIgnore, remembered } from './ignore';

/** Whether a `.oxidianignore` holding `text` leaves `path` out. A path ending in `/` is asked as a folder. */
const out = (text: string, path: string): boolean => ignoredBy(parseIgnore(text), path.replace(/\/$/, ''), path.endsWith('/')) !== null;

describe('patterns, as Git reads them', () => {
	const table: [text: string, path: string, ignored: boolean][] = [
		// A name anywhere, or tied to the top by a slash at its start or inside.
		['*.log', 'a.log', true],
		['*.log', 'deep/down/a.log', true],
		['*.log', 'a.log.md', false],
		['/a.md', 'a.md', true],
		['/a.md', 'sub/a.md', false],
		['docs/a.md', 'docs/a.md', true],
		['docs/a.md', 'x/docs/a.md', false],
		// Folders only.
		['tmp/', 'tmp/', true],
		['tmp/', 'tmp/deep/a.md', true],
		['tmp/', 'x/tmp/a.md', true],
		['tmp/', 'tmp', false],
		['tmp', 'tmp', true],
		// One name at a time.
		['a?c', 'abc', true],
		['a?c', 'a/c', false],
		['docs/*', 'docs/a.md', true],
		['docs/*', 'docs/sub/a.md', true],
		['docs/*.md', 'docs/sub/a.md', false],
		['a*b*c', 'aXbYbZc', true],
		['a*b*c', 'aXbYbZ', false],
		// Across folders.
		['**/foo', 'foo', true],
		['**/foo', 'a/b/foo', true],
		['**/a/foo', 'x/a/foo', true],
		['**/a/foo', 'x/b/foo', false],
		['foo/**', 'foo/a/b.md', true],
		['foo/**', 'foo', false],
		['a/**/b', 'a/b', true],
		['a/**/b', 'a/x/y/b', true],
		['a/**/b', 'a/x/y/c', false],
		// Sets of characters.
		['[ab].md', 'a.md', true],
		['[!ab].md', 'a.md', false],
		['[!ab].md', 'c.md', true],
		['[0-9]x', '7x', true],
		['[]]x', ']x', true],
		['[abc', '[abc', true],
		// Order, and taking back in.
		['*.log\n!keep.log', 'keep.log', false],
		['!keep.log\n*.log', 'keep.log', true],
		['tmp/\n!tmp/keep.md', 'tmp/keep.md', true],
		['tmp/*\n!tmp/keep.md', 'tmp/keep.md', false],
		// Comments, blanks, escapes, line ends, a byte order mark.
		['# *.md\n\n', 'a.md', false],
		['\\#a', '#a', true],
		['\\!a', '!a', true],
		['a.md  ', 'a.md', true],
		['a\\ ', 'a ', true],
		['a.md\r\nb.md\r\n', 'a.md', true],
		['\uFEFFa.md', 'a.md', true],
		['/', 'a', false],
		['', 'a', false],
		['a[[:space:]]b', 'a b', true],
		['a[[:space:]]b', 'a:b', false],
		['v[[:digit:]_].md', 'v7.md', true],
		['v[[:digit:]_].md', 'v_.md', true],
		['v[![:digit:]].md', 'v7.md', false],
		['v[[:nothing:]].md', 'vn.md', false],
		// Letter case counts, as in Git on Linux.
		['A.md', 'a.md', false]
	];
	for (const [text, path, ignored] of table) test(`${JSON.stringify(text)} and ${path}: ${ignored ? 'left out' : 'synced'}`, () => expect(out(text, path)).toBe(ignored));
});

test('a pattern full of stars is answered at once', () => {
	const started = performance.now();
	expect(out(`${'*a'.repeat(60)}b`, 'a'.repeat(1000))).toBe(false);
	expect(out(`${'**/'.repeat(60)}b`, 'a/'.repeat(500) + 'a')).toBe(false);
	expect(performance.now() - started).toBeLessThan(2000);
});

test('it says which line left a file out', () => {
	expect(ignoredBy(parseIgnore('*.md\n/drafts/'), 'drafts/a.txt')?.line).toBe('/drafts/');
});

test('what is always left out, and what looks like it and is not', () => {
	const left = (path: string) => ignoredBy(BUILT_IN_IGNORES, path) !== null;
	for (const path of ['.git/config', 'code/.git/HEAD', 'code/.git', 'node_modules/x/index.js', 'a/__pycache__/x.pyc', '.DS_Store', 'a/~$Plan.docx', '.oxidianignore', 'a/.x.oxidian-part']) expect([path, left(path)]).toEqual([path, true]);
	for (const path of ['Projects/build/index.html', 'dist/a.md', 'target/a.md', 'Notes/env/a.md', 'git/a.md', 'log.md', '.env']) expect([path, left(path)]).toEqual([path, false]);
	expect(ignoredBy([...BUILT_IN_IGNORES, ...parseIgnore('!.vscode/')], '.vscode/settings.json')).toBeNull();
});

test('what is remembered of folders never changes an answer, whatever was asked before', () => {
	let seed = 7;
	const upTo = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
	const of = <T>(all: readonly T[]): T => all[upTo(all.length)];
	const some = (all: readonly string[], most: number) => Array.from({ length: 1 + upTo(most) }, () => of(all)).join('/');
	const counts = { out: 0, in: 0, back: 0 };
	for (let round = 0; round < 400; round++) {
		const lines = Array.from({ length: upTo(6) }, () => of(['', '', '!']) + of(['', '', '/']) + some(['a', 'b', 'ab', 'x.log', '*', '**', '*.log', 'a*', '[ab]', '?'], 3) + of(['', '/']));
		const rules = parseIgnore(lines.join('\n'));
		const quick = remembered(rules);
		for (let i = 0; i < 60; i++) {
			const [path, folder] = [some(['a', 'b', 'ab', 'c', 'x.log', ''], 5), upTo(2) === 0];
			const rule = ignoredBy(rules, path, folder);
			// (The rule itself, not one like it.)
			if (quick(path, folder) !== rule) throw new Error(`${JSON.stringify(lines)}: ${path}${folder ? '/' : ''} is left out by ${rule?.line}, not by ${quick(path, folder)?.line}`);
			counts[rule ? 'out' : ignoredBy(rules.filter((r) => !r.negated), path, folder) ? 'back' : 'in']++;
		}
	}
	// None of the three went untried.
	for (const count of Object.values(counts)) expect(count).toBeGreaterThan(100);
});

test('a file and a folder of one name are two things to a rule for folders, in whatever order they are asked about', () => {
	const quick = remembered(parseIgnore('tmp/'));
	expect([quick('tmp'), quick('tmp', true)?.line, quick('tmp'), quick('tmp/a')?.line]).toEqual([null, 'tmp/', null, 'tmp/']);
});

test('more folders than are remembered are answered as well', () => {
	const quick = remembered(parseIgnore('out/\n!a/out/'));
	const left = Array.from({ length: 50_000 }, (_, i) => `${i % 7 ? 'b' : 'a'}/${i}/${i % 3 ? 'out' : 'in'}/x.md`).filter((path) => quick(path) !== null);
	expect(left).toHaveLength(33_333);
	expect(quick('b/1/out/x.md')?.line).toBe('out/');
});
