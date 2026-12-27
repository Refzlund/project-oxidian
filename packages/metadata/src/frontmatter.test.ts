import { describe, expect, test } from 'bun:test';
import { parse } from 'yaml';
import { breaksObsidianReader, frontmatterLink, frontmatterTags, jsonWithin, readProperties, readYaml } from './frontmatter';
import { frontmatterBlock, isPrivate, readFacts, SHOWS_ANY } from './index';
import { FM_SIZE_MAX } from './state';

/** What Obsidian shows of a note's frontmatter (see `obsidian`). */
type Shown = 'none' | 'invalid' | 'not-a-mapping' | 'no-metadata' | Record<string, unknown>;

/** Obsidian 1.15.1's markdown-link pattern (`ia` in its worker.js): its group 5 is the address. */
const LINK = /^(!?\[)(.*?)(]\(\s*)((<[^>]*?>|[^ "]+?)(\s+([^ ]+|"[^"]+"|'[^']+'|\([^']+\)))?)?(\s*\))$/;

/**
 * Whether Obsidian's frontmatter-link walk (`sa` in its worker.js) throws on a frontmatter: it reads
 * `.startsWith` of group 5 for every text starting `[` and ending `)` that the pattern matches, and a match may
 * leave group 5 unset. Its walk: texts at any depth, through lists by index and objects by their own keys.
 */
function saThrows(value: unknown): boolean {
	if (typeof value === 'string') {
		const m = value.startsWith('[') && value.endsWith(')') ? LINK.exec(value) : null;
		return !!m && m[5] === undefined;
	}
	if (value && typeof value === 'object') return Object.values(value).some(saThrows);
	return false;
}

/**
 * Obsidian 1.15.1's properties of a note, re-written from its metadata cache as read in `obsidian-1.15.1.asar`
 * (`worker.js`; never run): its markdown reader's text (line breaks made `\n`, one BOM dropped), its frontmatter
 * rule (opens on `---\n`, closes at the first line starting `---`), then yaml's `parse(text, null, {})`, kept only
 * when it is a mapping, and none on any error. Its faster reader is left out: it answers as `parse` does or defers.
 * Warnings aren't logged (`logLevel`), which changes nothing it returns or throws.
 * @returns 'none' with no frontmatter, 'invalid' when parse throws, 'not-a-mapping' for YAML that is a text or a
 *   list (no properties either), 'no-metadata' when its link walk then throws (the worker posts null: nothing at
 *   all for the note), else the properties as JSON
 */
function obsidian(note: string): Shown {
	let t = note.indexOf('\r') === -1 ? note : note.replace(/\r\n|\r/g, '\n');
	if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
	if (t.slice(0, 3) !== '---' || t.charAt(3) !== '\n') return 'none';
	let i = t.indexOf('---', 3);
	while (i !== -1 && t.charAt(i - 1) !== '\n') i = t.indexOf('---', i + 3);
	if (i === -1) return 'none';
	let value: unknown;
	try {
		// `parse(text, options)` is `parse(text, null, options)`: no reviver.
		value = parse(t.slice(4, i - 1), { logLevel: 'error' });
	} catch (e) {
		// RECOVER: Obsidian's own catch-all around this read (no properties); the oracle answers what it shows.
		if (e instanceof Error) return 'invalid';
		throw e;
	}
	if (value === null) return {};
	if (typeof value !== 'object' || Array.isArray(value)) return 'not-a-mapping';
	if (saThrows(value)) return 'no-metadata';
	return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

/**
 * What the facts reader makes of a note's frontmatter, in the oracle's terms. Both kinds of YAML that give no
 * properties read as an error with the note's other facts (properties none, as Obsidian shows it).
 */
function ours(note: string): Shown {
	const r = readFacts('n.md', note);
	if (!r.ok) {
		expect(r.error.error).toBe('frontmatter');
		expect(r.error.facts?.properties).toEqual({});
		if (r.error.message.includes('Obsidian keeps no metadata')) {
			expect(r.error.facts).toMatchObject({ tags: [], links: [], embeds: [] });
			return 'no-metadata';
		}
		return r.error.message.endsWith('not a mapping of properties') ? 'not-a-mapping' : 'invalid';
	}
	// No properties and no block: none. The reader decides, not frontmatterBlock: properties it read where the block
	// finds none are a difference to see.
	return frontmatterBlock(note) === '' && Object.keys(r.value.properties).length === 0 ? 'none' : r.value.properties;
}

/** Note text → what Obsidian 1.15.1 shows as its properties (by hand, from its rules; checked by `obsidian` too). */
const TABLE: [string, string, Shown][] = [
	['nested map', '---\nStart: 2026-12-20\nmeta:\n  source: x\n  deep:\n    n: 1\n---\n', { Start: '2026-12-20', meta: { source: 'x', deep: { n: 1 } } }],
	['flow map', '---\nloc: {lat: 1, lng: -2.5}\n---\n', { loc: { lat: 1, lng: -2.5 } }],
	['flow lists and maps inside', '---\na: [x, "y, z", [1, 2], {k: v}]\n---\n', { a: ['x', 'y, z', [1, 2], { k: 'v' }] }],
	['block lists, indented or not', '---\nb:\n  - one\n  - "two"\n  -\nd:\n- top\n---\n', { b: ['one', 'two', null], d: ['top'] }],
	['list of maps', '---\nrem:\n  - at: 10\n    how: push\n  - at: 60\n---\n', { rem: [{ at: 10, how: 'push' }, { at: 60 }] }],
	['block scalars', '---\nlit: |\n  line 1\n  line 2\nstrip: |-\n  s\nfold: >\n  one\n  two\nkeep: >+\n  k\n\nend: 1\n---\n', { lit: 'line 1\nline 2\n', strip: 's', fold: 'one two\n', keep: 'k\n\n', end: 1 }],
	['a plain text over two lines folds', '---\ntitle: a long\n  title\n---\n', { title: 'a long title' }],
	['comments', '---\n# c\na: b # trailing\n\n---\n', { a: 'b' }],
	['quoted and unquoted dates and times stay text', '---\nd: 2026-12-20\nq: "2026-12-20"\nt: 12:30\ndt: 2026-12-20T10:00\n---\n', { d: '2026-12-20', q: '2026-12-20', t: '12:30', dt: '2026-12-20T10:00' }],
	['numbers, YAML 1.2 core', '---\ny: 2026\ne: 1e3\nh: 0x1F\no: 0o17\nz: 017\np: +12\nu: 1_000\nf: .5\nbig: 12345678901234567890\n---\n', { y: 2026, e: 1000, h: 31, o: 15, z: 17, p: 12, u: '1_000', f: 0.5, big: 12345678901234567000 }],
	['infinity and NaN read as JSON null', '---\ni: .inf\nn: -.Inf\nx: .nan\n---\n', { i: null, n: null, x: null }],
	['booleans: only true and false', '---\na: true\nb: True\nc: FALSE\nd: yes\ne: no\nf: on\ng: tRue\n---\n', { a: true, b: true, c: false, d: 'yes', e: 'no', f: 'on', g: 'tRue' }],
	['nulls', '---\na:\nb: ~\nc: null\nd: Null\ne: NULL\nf: nUll\n---\n', { a: null, b: null, c: null, d: null, e: null, f: 'nUll' }],
	['quoting', '---\nq: "a: b # c"\ns: \'it\'\'s\'\nesc: "\\x41\\u00e9\\n"\n"quoted: key": 1\nMy Key: v\n---\n', { q: 'a: b # c', s: "it's", esc: 'Aé\n', 'quoted: key': 1, 'My Key': 'v' }],
	['links: quoted is text, unquoted is a list in a list', '---\nq: "[[Note]]"\nu: [[Note]]\n---\n', { q: '[[Note]]', u: [['Note']] }],
	['anchors and aliases', '---\na: &x [1, 2]\nb: *x\n---\n', { a: [1, 2], b: [1, 2] }],
	['merge keys are plain keys (YAML 1.2)', '---\nbase: &b {x: 1}\nm:\n  <<: *b\n---\n', { base: { x: 1 }, m: { '<<': { x: 1 } } }],
	['tags on values', '---\na: !!str 123\nb: !foo bar\n---\n', { a: '123', b: 'bar' }],
	['keys that are not text', '---\n1: a\ntrue: b\n? [x, y]\n: c\n---\n', { '1': 'a', true: 'b', '[ x, y ]': 'c' }],
	['empty frontmatter', '---\n---\nbody', {}],
	['only comments', '---\n# nothing\n---\n', {}],
	['YAML that is a text: no properties', '---\njust text\n---\n', 'not-a-mapping'],
	['a key with no space after its colon is a text', '---\nprivate:true\n---\n', 'not-a-mapping'],
	['a list: no properties', '---\n- a\n- b\n---\n', 'not-a-mapping'],
	['`...` ends the YAML document, not the frontmatter', '---\na: 1\n...\n---\n', { a: 1 }],
	['CRLF', '---\r\na: 1\r\nb: [x]\r\n---\r\nbody', { a: 1, b: ['x'] }],
	['CR alone', '---\ra: 1\r---\rbody', { a: 1 }],
	['one BOM', '\uFEFF---\na: 1\n---\n', { a: 1 }],
	['closes at a line starting ---, whatever follows', '---\na: 1\n----\n', { a: 1 }],
	['closes at ---x, its rest the body', '---\na: 1\n---x #t\n', { a: 1 }],
	['closes at the end of the file', '---\na: 1\n---', { a: 1 }],
	['invalid: a key twice', '---\nprivate: true\nprivate: false\n---\n', 'invalid'],
	['invalid: a key twice in a flow map', '---\nm: {a: 1, a: 2}\n---\n', 'invalid'],
	['invalid: 1.0 and 1 are one key', '---\n1.0: a\n1: b\n---\n', 'invalid'],
	['invalid: not a pair', '---\nprivate: true\nnot a pair\n---\n', 'invalid'],
	['invalid: a: b: c', '---\na: b: c\n---\n', 'invalid'],
	['invalid: unclosed flow list', '---\na: [x, y\n---\n', 'invalid'],
	['invalid: unclosed quote', '---\na: "unterminated\n---\n', 'invalid'],
	['invalid: tab indentation', '---\na:\n\t- x\n---\n', 'invalid'],
	['invalid: a second document after ...', '---\na: 1\n...\nb: 2\n---\n', 'invalid'],
	['invalid: an alias to no anchor', '---\na: *nope\n---\n', 'invalid'],
	['invalid: bad indentation', '---\na: 1\n  b: 2\n---\n', 'invalid'],
	['none: a space after the opening ---', '--- \na: 1\n---\n', 'none'],
	['none: --- x', '--- x\na: 1\n---\n', 'none'],
	['none: ----', '----\na: 1\n----\n', 'none'],
	['none: not at the very start', '\n---\na: 1\n---\n', 'none'],
	['none: indented', ' ---\na: 1\n---\n', 'none'],
	['none: two BOMs', '\uFEFF\uFEFF---\na: 1\n---\n', 'none'],
	['none: never closes', '---\na: 1\nno end\n', 'none'],
	['none: `...` alone does not close', '---\na: 1\n...\nbody', 'none'],
	['none: --- alone', '---', 'none'],
	['no metadata: a markdown link with no address', '---\na: "[x]()"\n---\n#t [[L]]', 'no-metadata'],
	['no metadata: only spaces where the address goes', '---\na: "[x]( \t)"\n---\n', 'no-metadata'],
	['no metadata: in a list', '---\na:\n  - ok\n  - "[x]()"\n---\n', 'no-metadata'],
	['no metadata: in a map in a list', '---\na:\n  - b: "[x]( )"\n---\n', 'no-metadata'],
	['no metadata: before the link that has an address', '---\na: "[](  )"\nb: "[y](z)"\n---\n', 'no-metadata'],
	['a markdown link with an address is a property', '---\na: "[x](y)"\n---\n', { a: '[x](y)' }],
	['an embed with no address is a property (not starting `[`)', '---\na: "![x]()"\n---\n', { a: '![x]()' }],
	['a second `](` with an address comes after the first', '---\na: "[x]() ](y)"\n---\n', { a: '[x]() ](y)' }],
	['a key with no address is a key', '---\n"[x]()": 1\n---\n', { '[x]()': 1 }],
];

describe('frontmatter as Obsidian 1.15.1 reads it', () => {
	for (const [name, note, expected] of TABLE) {
		test(name, () => {
			expect(obsidian(note)).toEqual(expected);
			expect(ours(note)).toEqual(expected);
		});
	}

	test('the note behind an invalid or unclosed frontmatter is still read', () => {
		const bad = readFacts('n.md', '---\nprivate: true\nprivate: no\ntags: [x]\n---\n#body [[Link]] ![[pic.png]]');
		expect(bad).toEqual({
			ok: false,
			error: {
				error: 'frontmatter',
				message: 'the frontmatter gives no properties: Map keys must be unique',
				saysPrivate: true,
				facts: { properties: {}, tags: ['body'], links: ['Link'], embeds: ['pic.png'], hasCode: false },
			},
		});
		// Never closed: its lines are the body's, tags and links included.
		expect(readFacts('n.md', '---\ntags: [x]\n#open [[In]]\n')).toEqual({
			ok: true,
			value: { properties: {}, tags: ['open'], links: ['In'], embeds: [], hasCode: false },
		});
		// The rest of the closing line is the body's.
		expect(readFacts('n.md', '---\na: 1\n---#t [[L]]\n')).toMatchObject({ ok: true, value: { properties: { a: 1 }, tags: ['t'], links: ['L'] } });
	});

	test('`__proto__` is a property like any other', () => {
		const p = ours('---\n__proto__: x\nb: 1\n---\n') as Record<string, unknown>;
		expect(Object.keys(p)).toEqual(['__proto__', 'b']);
		expect(Object.getPrototypeOf(p)).toBe(Object.prototype);
	});
});

describe('the same answer as Obsidian, over generated YAML', () => {
	/** A seeded random source, so a failure repeats. */
	function rng(seed: number) {
		return () => {
			seed = (seed + 0x6d2b79f5) | 0;
			let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
	}
	// Lines and pieces of YAML, valid and not; no YAML 1.1 tags (read as untagged here, by design).
	const LINES = [
		'a: 1', 'a: 2', 'b: x', '"a": 3', "'b': y", 'c:', '  - i', '  - [j, k]', '- top', '  d: 1', '    e: [1, {f: g}]', 'h: {a: 1, a: 2}',
		'i: &n [1]', 'j: *n', 'k: *m', 'l: |', '  text', 'm: >-', '  folded', '...', '# note', '', '\ta: tab', 'n: "open', 'o: [x, y',
		'p: [[Link]]', 'q: "[[Link]]"', '1: one', '1.0: also one', 'r: yes', 's: .inf', '? [x]', ': complex', 't: a: b', 'u: 0x10', 'v: ~',
		'w: "[x]( )"', 'x: "[a](b)"', '  - "[]()"',
	];
	test('2000 generated frontmatters', () => {
		const rand = rng(20261219);
		let invalid = 0;
		let read = 0;
		let unread = 0;
		for (let n = 0; n < 2000; n++) {
			const lines = Array.from({ length: 1 + Math.floor(rand() * 6) }, () => LINES[Math.floor(rand() * LINES.length)]!);
			const note = `---\n${lines.join('\n')}\n---\nbody`;
			const expected = obsidian(note);
			expect({ note, got: ours(note) }).toEqual({ note, got: expected });
			if (expected === 'invalid') invalid++;
			else if (expected === 'no-metadata') unread++;
			else read++;
		}
		// Every outcome is well represented, or the comparison grades little.
		expect(invalid).toBeGreaterThan(400);
		expect(read).toBeGreaterThan(400);
		// 47 with this seed: invalid YAML around the link hides most of them.
		expect(unread).toBeGreaterThan(30);
	});

	const PIECES = ['---', '--- ', '----', '---x', '...', 'a: 1', 'b: [x]', '#t', '\n', '\r\n', '\r', '\uFEFF', ' '];
	test('3000 generated note starts: where the frontmatter is', () => {
		const rand = rng(77);
		for (let n = 0; n < 3000; n++) {
			const note = Array.from({ length: 1 + Math.floor(rand() * 10) }, () => PIECES[Math.floor(rand() * PIECES.length)]!).join('');
			const expected = obsidian(note);
			expect({ note, got: ours(note) }).toEqual({ note, got: expected });
			// The placeholder block holds the same frontmatter.
			expect({ note, block: obsidian(frontmatterBlock(note)) }).toEqual({ note, block: expected });
		}
	});
});

describe('guards against a note made to cost minutes', () => {
	// Through readYaml: a base is read with it up to 256 KB (server base-facts.ts); a frontmatter stops at FM_SIZE_MAX.
	const timed = (text: string) => {
		const t = performance.now();
		const r = readYaml(text);
		return { r, ms: performance.now() - t };
	};

	test('many keys are checked for duplicates in one pass', () => {
		const keys = Array.from({ length: 30000 }, (_, i) => `key${i}: v`).join('\n');
		const { r, ms } = timed(keys);
		expect(r.ok && Object.keys(r.value as object).length).toBe(30000);
		// yaml's own check takes minutes here (quadratic); one pass, well under a second even on a slow runner.
		expect(ms).toBeLessThan(5000);
		expect(readYaml(keys + '\nkey123: again')).toMatchObject({ ok: false, error: 'invalid' });
		expect(readProperties('a: 1\nb: 2\na: 3')).toMatchObject({ ok: false, error: 'invalid' });
	});

	test('YAML 1.1 tags read as untagged: a big !!set costs one pass and stays JSON', () => {
		const set = 's: !!set\n' + Array.from({ length: 20000 }, (_, i) => `  ? k${i}`).join('\n');
		const { r, ms } = timed(set);
		expect(r.ok && Object.keys((r.value as { s: object }).s).length).toBe(20000);
		expect(ms).toBeLessThan(5000);
		expect(readProperties('t: !!timestamp 2020-01-01\nb: !!binary aGk=')).toEqual({ ok: true, properties: { t: '2020-01-01', b: 'aGk=' } });
	});

	test('anchors and aliases past ANCHORS_MAX, or nesting past DEPTH_MAX, are too large', () => {
		const pairs = (n: number) => Array.from({ length: n }, (_, i) => `a${i}: &x${i} v\nb${i}: *x${i}`).join('\n');
		expect(readProperties(pairs(100)).ok).toBe(true);
		expect(readProperties(pairs(101))).toEqual({ ok: false, error: 'too-large' });
		expect(timed(pairs(5000)).ms).toBeLessThan(5000);
		expect(readProperties('a: ' + '['.repeat(250) + ']'.repeat(250)).ok).toBe(true);
		expect(readProperties('a: ' + '['.repeat(300) + ']'.repeat(300))).toEqual({ ok: false, error: 'too-large' });
	});

	test('aliases repeating a large value, or containing themselves, are too large to hold', () => {
		const big = 'a: &a "' + 'y'.repeat(20000) + '"\n' + Array.from({ length: 60 }, (_, i) => `b${i}: *a`).join('\n');
		expect(readProperties(big)).toEqual({ ok: false, error: 'too-large' });
		expect(readProperties('a: &x [*x]')).toEqual({ ok: false, error: 'too-large' });
		// yaml's own limit on alias uses (as Obsidian's): invalid, as Obsidian shows none.
		const bomb = ['a: &a [x, x, x, x, x, x, x, x, x, x]', ...'bcdefgh'.split('').map((c, i) => `${c}: &${c} [${Array(10).fill('*' + 'abcdefgh'[i]).join(', ')}]`)].join('\n');
		expect(readProperties(bomb)).toMatchObject({ ok: false, error: 'invalid' });
	});

	test('the JSON limit counts escapes: a short text of control characters is long as JSON', () => {
		// 12 000 characters: 48 KB of YAML, under the limit, and 72 KB as JSON (each written `\u0001` there), over it.
		const text = (n: number) => 'a: "' + '\\x01'.repeat(n) + '"';
		expect(text(12000).length).toBeLessThan(FM_SIZE_MAX);
		expect(readProperties(text(12000))).toEqual({ ok: false, error: 'too-large' });
		expect(readProperties(text(8000)).ok).toBe(true);
	});

	test('writing JSON stops as soon as it passes the limit, so repeats cost no more than the limit', () => {
		let written = 0;
		const item = { toJSON: () => (written++, 'x'.repeat(1000)) };
		expect(jsonWithin(Array(1000).fill(item), 10000)).toBeNull();
		expect(written).toBeLessThan(20);
		expect(jsonWithin({ a: [1, 'b'] }, 100)).toBe('{"a":[1,"b"]}');
	});

	test('a markdown-link text Obsidian\'s pattern takes minutes over is read at once, as the pattern reads it', () => {
		const t = performance.now();
		expect(frontmatterLink('[' + '](< '.repeat(100000) + ')')).toBe('<');
		expect(frontmatterLink('[a](b' + '\t'.repeat(100000) + ' "t")')).toBe('b');
		expect(performance.now() - t).toBeLessThan(1000);
		expect(frontmatterLink('[a](b](c)')).toBe('b](c');
	});

	test('a megabyte of short frontmatter lines is collected in one pass, closed or not', () => {
		// Built a character at a time, a text tested on every line took time growing with its square (6.8 s in bun,
		// 20 s in V8, at 640 KB); one pass is about 0.1 s.
		const lines = 'abc\n'.repeat(160_000);
		for (const note of ['---\n' + lines, '---\n' + lines + '---\n#t']) {
			const t = performance.now();
			readFacts('n.md', note);
			expect(performance.now() - t).toBeLessThan(2000);
		}
	});

	test('a frontmatter over FM_SIZE_MAX (64 KB) fails, nothing read; one exactly at it is read', () => {
		const note = (yaml: string) => '---\n' + yaml + '\n---\n#t';
		// What is held counts its lines with their line breaks, and the closing `---`: here 5 + (1 + n + 1) + 3. A
		// comment, so the properties' JSON stays short (it has the same limit).
		const at = 'x: 1\n#' + 'y'.repeat(FM_SIZE_MAX - 10);
		expect(FM_SIZE_MAX).toBe(64 * 1024);
		expect(readFacts('n.md', note(at))).toMatchObject({ ok: true, value: { tags: ['t'] } });
		const r = readFacts('n.md', note(at + 'y'));
		expect(r).toEqual({ ok: false, error: { error: 'frontmatter', message: 'the frontmatter is too large to read', shows: [SHOWS_ANY] } });
	});
});

describe('tags and links from properties, as Obsidian reads them', () => {
	test('tags: the first `tags` key, texts only, no spaces, no splitting, one `#` dropped', () => {
		expect(frontmatterTags({ tags: ['one', '#two', 2024, '2024', ' padded ', 'a b', 'c,d', '##e', '', null] })).toEqual(['one', 'two', '2024', 'padded', 'c,d', '#e']);
		expect(frontmatterTags({ Tags: 'x' })).toEqual(['x']);
		expect(frontmatterTags({ tags: 'a, b' })).toEqual([]);
		expect(frontmatterTags({ tags: 'a,b' })).toEqual(['a,b']);
		expect(frontmatterTags({ tag: 'x' })).toEqual([]);
		expect(frontmatterTags({ tags: 7 })).toEqual([]);
		expect(frontmatterTags({ tags: '' })).toEqual([]);
		expect(frontmatterTags({ tags: null, TAGS: ['later'] })).toEqual([]);
		expect(frontmatterTags({ TAGS: ['first'], tags: ['second'] })).toEqual(['first']);
		expect(frontmatterTags({ tags: { a: 'b' } })).toEqual([]);
	});

	test('links: a whole [[…]] or a markdown link to a note, without #heading', () => {
		expect(frontmatterLink('[[Note]]')).toBe('Note');
		expect(frontmatterLink('[[Folder/Note#Heading|alias]]')).toBe('Folder/Note');
		expect(frontmatterLink('[[ spaced ]]')).toBe('spaced');
		expect(frontmatterLink('[[|alias]]')).toBe('|alias');
		expect(frontmatterLink('[[#Heading]]')).toBeNull();
		expect(frontmatterLink('[[a]] and [[b]]')).toBe('a]] and [[b');
		expect(frontmatterLink('see [[a]]')).toBeNull();
		expect(frontmatterLink('[[a]] and more')).toBeNull();
		expect(frontmatterLink('![[pic.png]]')).toBeNull();
		expect(frontmatterLink('[[Cafe\u0301\u00A0x]]')).toBe('Caf\u00E9 x');
		expect(frontmatterLink('[text](Some%20Note.md#part)')).toBe('Some Note.md');
		expect(frontmatterLink('[text](<My Note.md>)')).toBe('My Note.md');
		expect(frontmatterLink('[text](./a:b.md)')).toBe('./a:b.md');
		expect(frontmatterLink('[text](https://x.org)')).toBeNull();
		expect(frontmatterLink('[text]()')).toBeNull();
		expect(frontmatterLink('![text](a.md)')).toBeNull();
		expect(frontmatterLink('plain')).toBeNull();
	});

	test('read into a note’s facts, from maps and lists at any depth', () => {
		const r = readFacts('n.md', '---\ntags: [one, "#two"]\ntag: three\nup: "[[Parent|p]]"\nrel: [[Sib]]\nmore:\n  - "[[A]]"\n  - deep: {x: "[t](B.md)"}\n---\n#body');
		expect(r.ok && r.value.tags).toEqual(['one', 'two', 'body']);
		expect(r.ok && r.value.links).toEqual(['Parent', 'A', 'B.md']);
	});
});

describe('isPrivate', () => {
	const priv = (text: string) => {
		const r = readFacts('n.md', text);
		if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r.error)}`);
		return isPrivate(r.value.properties);
	};
	test('true variants', () => {
		expect(priv('---\nPrivate: true\n---\n')).toBe(true);
		expect(priv('---\nprivate: yes\n---\n')).toBe(true);
		expect(priv('---\nPRIVATE: "True"\n---\n')).toBe(true);
		expect(priv('---\nprivate: 1\n---\n')).toBe(true);
		expect(priv('---\nprivate: "1"\n---\n')).toBe(true);
		expect(priv('---\nprivate: YES\n---\n')).toBe(true);
		expect(priv('---\nPrivate: false\nprivate: true\n---\n')).toBe(true);
		expect(priv('---\nprivate: true\nmeta:\n  nested: map\n---\n')).toBe(true);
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
	test('a private note whose frontmatter is not YAML reads as an error, never as "not private"', () => {
		const r = readFacts('n.md', '---\nprivate: true\nbroken: [\n---\nbody');
		expect(r.ok).toBe(false);
	});
});
