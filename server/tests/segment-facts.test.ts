import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { FACTS_READER } from '@oxidian/metadata';
import { freshDocument } from '@oxidian/notes';
import { LIMITS } from '@oxidian/protocol';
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
	['a link Obsidian throws on, closed in the first: no segment keeps anything', ['---\nsee: "[x]()"\n---\n#a\n', '#b [[L]] ![[p.png]]\n', '```dataviewjs\n```\n', '#a [[L]] ![[p.png]]\n']],
	['a link Obsidian throws on, closed in a later segment', ['---\nsee:\n  - "[x]( )"\n', '---\n#a [[L]]\n', '#b\n']],
	['a link Obsidian throws on, in a Private note', ['---\nprivate: true\nsee: "[x]()"\n---\n#a\n', '#b\n']],
	['not YAML, and says nothing of Private', ['---\nstatus: a\nstatus: b\n---\n#t\n', '#u\n']],
	['a tag too long to read, after a block that says Private', ['---\nprivate: true\n---\n#a\n', `#${'b'.repeat(4200)}\n`, '#c\n']],
	['a tag too long to read, after a block that doesn’t', ['---\nstatus: a\n---\n#a\n', `#${'b'.repeat(4200)}\n`, '#c\n']],
	['a block too large to read that says Private at its end', ['---\n', ...Array.from({ length: 5 }, () => 'k: value\n'.repeat(2000)), 'priv', 'ate: true\n---\n#t\n', '#u\n']],
	['a block too large to read that says Private at its start', ['---\nprivate: yes\n', ...Array.from({ length: 5 }, () => 'k: value\n'.repeat(2000)), '---\n#t\n', '#u\n']],
	['a block too large to read that says nothing of Private', ['---\n', ...Array.from({ length: 5 }, () => 'k: value\n'.repeat(2000)), '---\nprivate: true\n#t\n', '#u\n']],
	['a second block behind the first that says Private, cut in two', ['---\ntags: a\n---\n', '---\npriv', 'ate: true\n---\n#t [[L]] ![[p.png]]\n']],
	['a block below a line, in a later segment', ['A line\n', '--', '- \nstatus: a\nprivate: true\n---\n#t\n', '#u\n']],
	['a drawing cut in two, with a picture that is embedded further down too', ['---\ncover: "[[a.png]]"\n---\n```oxidian-drawing\n{"type":"image","src":"b.p', 'ng"}\n{"type":"image","src":"c.png"}\n```\n', '![[c.png]]\n']],
	['a drawing after a tag too long to read', [`#${'b'.repeat(4200)}\n`, '```oxidian-drawing\n{"type":"stamp","link":"[[b.png]]"}\n', '```\n![[c.png]]\n']],
];

for (const [name, parts] of cases) {
	test(`${name}: as the note read whole`, () => {
		// A new note whose facts can't be read starts private, segmented or not.
		expect(segmented(parts)).toEqual(factsOf('Cut.md', parts.join(''), true));
	});
}

test('which of them say that they’re Private though they couldn’t be read', () => {
	const says = cases.map(([name, parts]) => [name, JSON.parse(segmented(parts).facts)] as const);
	expect(says.filter(([, facts]) => facts.saysPrivate).map(([name]) => name)).toEqual([
		'never closed: every line the body’s',
		'not YAML, closed in a later segment',
		'a link Obsidian throws on, in a Private note',
		'a tag too long to read, after a block that says Private',
		'a block too large to read that says Private at its end',
		'a block too large to read that says Private at its start',
		'a second block behind the first that says Private, cut in two',
		'a block below a line, in a later segment'
	]);
	expect(says.every(([, facts]) => !facts.saysPrivate || facts.error)).toBe(true);
});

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

test('reading a note again reads every segment, trusting none of the facts kept from before', () => {
	const sql = bunSql();
	migrate(sql);
	const segments = new NoteSegments(sql, new NoteHost(sql));
	const parts = ['---\nmeta:\n  source: x\n---\n#first\n', 'middle [[Link]]\n', 'end #last\n'];
	segments.create('n', parts.map((p) => freshDocument(p)), 'Again.md');
	// Facts kept from an older reader for the last segment, its start state as it is now: a read that stops at
	// the first unchanged start state would keep them.
	const keys = segments.layout('n').keys;
	sql.run('UPDATE seg_facts SET facts = ? WHERE seg_key = ?', JSON.stringify({ properties: {}, tags: [], links: [], embeds: [], hasCode: false }), keys[2]!);
	const read = segments.reread('n', 'Again.md');
	expect(read.facts).toEqual(factsOf('Again.md', parts.join(''), false));
	expect(JSON.parse(read.facts.facts).tags).toEqual(['first', 'last']);
	expect(read.chars).toBe(parts.join('').length);
});

test('an edit of a note that an older reader read, in one of its segments, reads all of them', () => {
	const sql = bunSql();
	migrate(sql);
	const segments = new NoteSegments(sql, new NoteHost(sql));
	const docs = ['---\nsee: "[x]()"\n---\n#first\n', 'middle [[Link]]\n', 'end #last\n'].map((p) => freshDocument(p));
	segments.create('n', docs, 'Again.md');
	sql.run("UPDATE seg_facts SET facts = json_set(json_remove(facts, '$.inText'), '$.by', 1)");
	const doc = new Y.Doc();
	Y.applyUpdate(doc, docs[2]!);
	const before = Y.encodeStateVector(doc);
	doc.getText('content').insert(0, '#more ');
	const { facts } = segments.apply(segments.layout('n').keys[2]!, Y.encodeStateAsUpdate(doc, before), 'Again.md', true, false, LIMITS.segmentHardCap)!;
	expect(JSON.parse(facts!.facts).inText).toEqual({ tags: ['first', 'more', 'last'], links: ['Link'], embeds: [] });
});

test('reading a note of one segment again reads its text whole', () => {
	const sql = bunSql();
	migrate(sql);
	const segments = new NoteSegments(sql, new NoteHost(sql));
	const text = '---\nmeta: {a: 1}\n---\n#t\n';
	segments.create('one', [freshDocument(text)], 'One.md');
	expect(segments.reread('one', 'One.md')).toEqual({ facts: factsOf('One.md', text, false), chars: text.length });
});

test("a note whose frontmatter Obsidian's reader throws on keeps no tags, links or embeds from any segment, but for what sharing rules ask of its text", () => {
	const r = segmented(cases.find(([name]) => name.startsWith('a link Obsidian throws on, closed in the first'))![1]);
	expect(JSON.parse(r.facts)).toEqual({ error: 'frontmatter', properties: {}, tags: [], links: [], embeds: [], shows: ['p.png'], inText: { tags: ['a', 'b'], links: ['L'], embeds: ['p.png'] }, hasCode: true, reader: FACTS_READER });
	expect(r.private).toBe(true);
});
