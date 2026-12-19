import { expect, test } from 'bun:test';
import { freshDocument } from '@oxidian/notes';
import { factsOf, NoteHost } from '../src/core/notes';
import { migrate } from '../src/core/schema';
import { NoteSegments, splitPoint } from '../src/core/segments';
import { bunSql } from '../src/local/bun-sql';

/**
 * A note's facts read segment by segment are the facts of the note read whole, even where a device cut a segment
 * inside the frontmatter (an older layout rule, or a frontmatter longer than a segment): privacy included.
 */
function segmented(parts: string[]) {
	const sql = bunSql();
	migrate(sql);
	const segments = new NoteSegments(sql, new NoteHost(sql));
	return segments.create('n', parts.map((p) => freshDocument(p)), 'Cut.md');
}

const cases: [string, string[]][] = [
	['closed in a later segment, by a line starting ---', ['---\nprivate: true\nnotes: |\n  one\n', '  two\n----\n#tag body\n', 'more [[Link]]\n']],
	['never closed: every line the body’s', ['---\nprivate: true\n#x\n', 'still open #y\n']],
	['not YAML, closed in a later segment', ['---\nprivate: true\n', 'private: true\n---\n#t [[L]]\n']],
	['closed in the first', ['---\nprivate: true\n---\n#a\n', '#b\n']],
];

for (const [name, parts] of cases) {
	test(`${name}: as the note read whole`, () => {
		// A new note whose facts can't be read starts private, segmented or not.
		expect(segmented(parts)).toEqual(factsOf('Cut.md', parts.join(''), true));
	});
}

test('a private note cut inside its frontmatter stays private', () => {
	const r = segmented(cases[0]![1]);
	expect(r.private).toBe(true);
	expect(JSON.parse(r.facts)).toMatchObject({ properties: { private: true, notes: 'one\ntwo\n' }, tags: ['tag'], links: ['Link'] });
});

test('the server cuts a first segment after its frontmatter, found where the reader finds it', () => {
	// Longer than half the text, closed by `----`: a cut near the middle would fall inside it.
	const fm = '---\nlong: ' + 'x'.repeat(200) + '\n----\n';
	const text = fm + 'line\n'.repeat(10);
	// After the first line break at or past its end: here the first body line's.
	expect(splitPoint(text, true)).toBe(fm.length + 'line\n'.length);
	expect(splitPoint('\uFEFF' + text, true)).toBe(1 + fm.length + 'line\n'.length);
});
