import { expect, test } from 'bun:test';
import { createFactsReader, FACTS_READER, readFacts, SHOWS_ANY, START, storedFacts, viewFacts, type ParserState } from './index';

const BODY = { tags: ['t'], links: ['L'], embeds: [], hasCode: false };

test('kept facts: what was read; an error beside the rest when only the frontmatter gave no properties; else the error alone', () => {
	const reader = FACTS_READER;
	expect(storedFacts(readFacts('n.md', '---\na: 1\n---\n#t [[L]]'))).toEqual({ properties: { a: 1 }, ...BODY, reader });
	expect(storedFacts(readFacts('n.md', '---\na: [\n---\n#t [[L]]'))).toEqual({ error: 'frontmatter', properties: {}, ...BODY, reader });
	expect(storedFacts(readFacts('n.md', '---\nstatus:open\n---\n#t [[L]]'))).toEqual({ error: 'frontmatter', properties: {}, ...BODY, reader });
	expect(storedFacts(readFacts('n.md', '---\nprivate:true\n---\n#t [[L]]'))).toEqual({ error: 'frontmatter', saysPrivate: true, properties: {}, ...BODY, reader });
	expect(storedFacts(readFacts('n.md', '---\nx: ' + 'y'.repeat(1 << 20) + '\n---\n#t'))).toEqual({ error: 'frontmatter', shows: [SHOWS_ANY], reader });
	expect(storedFacts(readFacts('n.md', '#' + 'a'.repeat(5000)))).toEqual({ error: 'unknown', reader });
	expect(storedFacts(readFacts('n.md', '---\nprivate: true\n---\n#' + 'a'.repeat(5000)))).toEqual({ error: 'unknown', saysPrivate: true, reader });
});

test('kept facts name the reader version last, which a view passes on when kept, and only then', () => {
	expect(FACTS_READER).toBe(3);
	expect(Object.keys(storedFacts(readFacts('n.md', '#t'))).at(-1)).toBe('reader');
	expect(viewFacts({ properties: { a: 1 }, ...BODY, reader: 3 })).toEqual({ properties: { a: 1 }, ...BODY, reader: 3 });
	expect(viewFacts({ error: 'frontmatter', properties: {}, ...BODY, reader: 3 })).toEqual({ properties: {}, ...BODY, reader: 3 });
	expect(viewFacts({ error: 'frontmatter', properties: {}, ...BODY })).toEqual({ properties: {}, ...BODY });
	expect(viewFacts({ error: 'frontmatter', properties: {}, ...BODY })).not.toHaveProperty('reader');
});

test("a frontmatter text Obsidian's reader throws on leaves the note no metadata, as in Obsidian, failing closed, and what its text has is kept apart", () => {
	const note = '---\nprivate: false\nsee:\n  - a: "[x]( )"\n---\n#t [[L]] ![[p.png]]\n```dataviewjs\n```\n';
	expect(storedFacts(readFacts('n.md', note))).toEqual({ error: 'frontmatter', shows: ['p.png'], inText: { tags: ['t'], links: ['L'], embeds: ['p.png'] }, properties: {}, tags: [], links: [], embeds: [], hasCode: true, reader: FACTS_READER });
	expect(storedFacts(readFacts('n.md', '---\nsee: "[x]()"\n---\nbody\n'))).not.toHaveProperty('inText');
	expect(viewFacts(storedFacts(readFacts('n.md', note)))).toEqual({ properties: {}, tags: [], links: [], embeds: [], hasCode: true, reader: FACTS_READER });
});

test('a view reads the rest beside a frontmatter error with no properties, and nothing from any other error', () => {
	expect(viewFacts({ properties: { a: 1 }, ...BODY })).toEqual({ properties: { a: 1 }, ...BODY });
	expect(viewFacts({ error: 'frontmatter', properties: { private: true }, ...BODY })).toEqual({ properties: {}, ...BODY });
	expect(viewFacts({ error: 'frontmatter', saysPrivate: true, properties: {}, ...BODY, reader: 3 })).toEqual({ properties: {}, ...BODY, reader: 3 });
	expect(viewFacts({ error: 'frontmatter' })).toBeNull();
	expect(viewFacts({ error: 'unknown', ...BODY, properties: {} })).toBeNull();
	expect(viewFacts({ error: 'unread' })).toBeNull();
	expect(viewFacts(null)).toBeNull();
	expect(viewFacts('text')).toBeNull();
	// What a note stored before this release kept: an error alone, still nothing for a view.
	expect(viewFacts(JSON.parse('{"error":"frontmatter"}'))).toBeNull();
});

/** A state as one stored before frontmatter was read as YAML (`v` 1), from its fields. */
const v1 = (fields: Partial<Record<keyof ParserState, unknown>>): ParserState =>
	({ ...structuredClone(START), v: 1, probe: null, fm: null, ...fields }) as unknown as ParserState;

test('a stored v1 state goes on where no frontmatter is open, and fails closed where one is', () => {
	const read = (start: ParserState, text: string) => {
		const r = createFactsReader('n.md', start);
		r.push(text);
		return r.end(true);
	};
	const plain = read(v1({ start: false }), 'more #t\n');
	expect(plain.facts).toEqual({ ok: true, value: { properties: {}, tags: ['t'], links: [], embeds: [], hasCode: false } });
	expect(plain.endState.v).toBe(2);
	const old = { props: { private: true }, line: '', size: 14, key: null, mode: 'none', style: '', indent: -1, lines: [] };
	expect(read(v1({ start: false, fm: old }), 'tags: [x]\n---\n#t').facts).toEqual({ ok: false, error: { error: 'frontmatter', message: 'the frontmatter is too large to read', shows: [SHOWS_ANY] } });
	expect(read(v1({ start: false, probe: { n: 2, sp: 0 } }), '-\na: 1\n---\n').facts.ok).toBe(false);
});
