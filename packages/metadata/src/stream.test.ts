import { describe, expect, test } from 'bun:test';
import type { FileFacts } from '@oxidian/protocol';
import { createFactsReader, isPrivate, joinShows, readFacts, START, type ParseError, type ParserState, type Result } from './index';

/** Facts read, sorted to compare; `error` beside them when only the frontmatter couldn't be read, with `saysPrivate` when it says that; `shows` when there are any. */
type Shown = { shows?: string[] };
type Facts = { properties: Record<string, unknown>; tags: string[]; links: string[]; embeds: string[]; hasCode: boolean } & Shown;
type Unread = { error: string; saysPrivate?: true; offTop?: true } & Shown;
type Norm = Unread | Facts | (Facts & Unread);

const sorted = (xs: string[]) => [...new Set(xs)].sort();

function norm(r: Result<FileFacts, ParseError>): Norm {
	const { shows } = r.ok ? r.value : r.error;
	const shown: Shown = shows ? { shows: sorted(shows) } : {};
	const unread: Unread = r.ok ? { error: '' } : { error: r.error.error, ...(r.error.saysPrivate && { saysPrivate: true }), ...(r.error.offTop && { offTop: true }), ...shown };
	const v = r.ok ? r.value : r.error.facts;
	if (!v) return unread;
	const facts = { properties: v.properties, tags: sorted(v.tags.map((t) => t.toLowerCase())), links: sorted(v.links), embeds: sorted(v.embeds), hasCode: v.hasCode };
	return r.ok ? { ...facts, ...shown } : { ...unread, ...facts };
}

/**
 * Two pieces' facts as one note's, as the server joins a note's segments: an error with nothing read wins, and the
 * properties are the piece's the frontmatter closed in (the only one with any). One that couldn't be read says Private when either piece does.
 * What either shows the note shows: as an embed, where the facts have those, and in `shows` where they don't.
 */
function union(a: Norm, b: Norm): Norm {
	const says = [a, b].some((x) => ('saysPrivate' in x && x.saysPrivate) || ('properties' in x && isPrivate(x.properties)));
	const embeds = sorted([a, b].flatMap((x) => ('embeds' in x ? x.embeds : [])));
	const shown = (listed: string[]): Shown => {
		const shows = joinShows([a.shows ?? [], b.shows ?? [], embeds], new Set(listed));
		return shows ? { shows: sorted(shows) } : {};
	};
	const unread = (error: string, listed: string[] = []): Unread => ({ error, ...(says && { saysPrivate: true }), ...([a, b].some((x) => 'offTop' in x) && { offTop: true }), ...shown(listed) });
	if (!('tags' in a)) return unread(a.error);
	if (!('tags' in b)) return unread(b.error);
	const facts = {
		properties: { ...a.properties, ...b.properties },
		tags: sorted([...a.tags, ...b.tags]),
		links: sorted([...a.links, ...b.links]),
		embeds,
		hasCode: a.hasCode || b.hasCode,
	};
	const error = ('error' in a ? a.error : undefined) ?? ('error' in b ? b.error : undefined);
	return error === undefined ? { ...facts, ...shown(embeds) } : { ...unread(error, embeds), ...facts };
}

const whole = (path: string, text: string) => norm(readFacts(path, text));

function pieces(path: string, parts: string[]): Norm {
	const r = createFactsReader(path);
	for (const p of parts) r.push(p);
	return norm(r.end(true).facts);
}

function cutAt(text: string, cuts: number[]): string[] {
	const out: string[] = [];
	let prev = 0;
	for (const c of cuts) {
		out.push(text.slice(prev, c));
		prev = c;
	}
	out.push(text.slice(prev));
	return out;
}

/** Read `a`, hand its end state (through JSON) to a reader of `b`. */
function chain(path: string, a: string, b: string) {
	const ra = createFactsReader(path);
	ra.push(a);
	const ea = ra.end();
	const json = JSON.stringify(ea.endState);
	const rb = createFactsReader(path, JSON.parse(json) as ParserState);
	rb.push(b);
	const eb = rb.end(true);
	return { a: norm(ea.facts), b: norm(eb.facts), both: union(norm(ea.facts), norm(eb.facts)), stateSize: json.length };
}

function rng(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const DOCS: [string, string][] = [
	[
		'full.md',
		'---\r\ntitle: "Hello: world"\r\ntags: [alpha, "#beta"]\r\nPrivate: yes\r\nup: "[[Parent|p]]"\r\nlist:\r\n  - one\r\n  - 2\r\n---\r\n' +
			'# Heading #h1\r\nText #tag/sub and [[Link#Head|alias]] plus ![[img.png]] and [md](My%20Note.md#x).\r\n' +
			'![alt](pic.png "t") [ext](https://example.org/a_(b)) ![](data:image/png;base64,iVBORw0KGgo=) [o](obsidian://open?vault=V&file=Deep%2FNote)\r\n' +
			'Inline `#nottag [[nolink]]` and ``double ` #no`` then #yes. Escaped \\#no \\[[no]]\r\n' +
			'%% hidden #c [[c]] %% visible #v <!-- #html\r\n[[htmllink]] --> after #after\r\n' +
			'$$\r\n#math [[m]]\r\n$$\r\nInline $#m2 [[m2]]$ and costs $5 and $10 #money\r\n' +
			'```dataviewjs\r\n#code [[code]]\r\n```\r\n~~~~\r\n~~~\r\n#still\r\n~~~~\r\n#end',
	],
	[
		'fence.md',
		'Intro [[Before]]\n\n```js\nconst x = "#notatag [[nolink]]";\n``` not a close\n```\n\nAfter the fence #secret and [[After]] ![[emb.png]]\n',
	],
	[
		'spans.md',
		'para `open code #t1 [[l1]]\nstill para #t2\n\nnew para #t3 `closed #no` #t4\n' +
			'`a\n```\n#infence\n```\n#t5 $x$5 #t6 $ #t7\n$$ #no $$ #t8 %% #no\n%% #t9 <!-- #no --> #t10',
	],
	[
		'uni.md',
		'#😀no #日本語 #𠀀𠀁 text\u00a0#nbsp é#no [[Ünïcødé/𠀀 Note]] ![[𝒳.png]] [a](%E6%97%A5.md) #end-\u0301x',
	],
	[
		'trail.md',
		'---\nkey: value\nblock: |\n  #notatag\n  [[notalink]]\n---\nLast line with #trailing',
	],
	['badfm.md', '---\nprivate: true\nnot valid\n---\n#tag [[x]]\n'],
	['unterminated.md', '---\nprivate: true\nstill open #open [[In]]\n'],
	[
		'board.canvas',
		JSON.stringify({ nodes: [{ id: 'a', type: 'file', file: 'A.md' }, { id: 'b', type: 'text', text: '#t [[L]] `#no`' }] }),
	],
	['misc.md', 'a\rb #cr\r\n\r\n- [ ] task #todo [[T]]\n> quote #q\n\t```\n#x\n\t```\n<!-->#h -->\n<!--#c--> ! [[x]] !![[y]] [![[z]]](w.md)'],
	[
		'nested.md',
		'\uFEFF---\r\nStart: 2026-12-20\r\nmeta:\r\n  source: "[[Src]]"\r\n  loc: {lat: 1}\r\ntags:\r\n  - one\r\nnotes: |\r\n  #notatag\r\n---\r\nBody #two [[B]]',
	],
	['fmtail.md', '---\ra: [x]\r---```\r#hidden\r```\r#shown'],
	['twice.md', '\uFEFF---\r\nstatus: a\r\nstatus: b\r\n"Private" : # yes\r\n  "yes"\r\n---\r\n#t'],
	['twice open.md', '---\rstatus: a\rstatus: b\rmeta:\r  private: true\rprivate: no # yes\r---\r#t'],
	['long tag.md', `---\nprivate: 1\n---\n#t #${'a'.repeat(4100)}`],
	[
		'blocks.md',
		'---\ncover: "[[a.png]]"\n---\n| ![[t.png\\|1]] |\r\n\r\n> ~~~ Oxidian-Drawing\r\n> {"type":"image","src":"caf\\u00e9\\/b.png"}\r\n> {"o":{"link":"[[P.pdf#page=1|x]]"},"link":"[[Q.pdf]]","type":"quote"}\n> {"text":"![[c.png\\n ![](d%20.png)", "src":"e.png\n> ~~~ \n' +
			'x `` ```oxidian-sheet\n{"input":"![[f.png]]"\n```x\n{"pdfPart":"\ud83d\ude00","link":"[y](R.pdf)"}\n````\n<!-- oxidian-comments\n{"text":"![[g.png]]"}\n --> \n{"src":"h.png"}',
	],
	['files.md', '---\nexcalidraw-plugin: x\nexcalidraw-plugin: x\n---\n![[a.png]]\n## Embedded Files\n1: [[b.png]]\r\n2: [[c.pdf#p|d]]\n%%\n3: [[e.png]]'],
	[
		'surely.md',
		'---\nsource: a.png\nCover: "[[b.png|1]]"\n---\n - x\n   ```oxidian-drawing\n   {"version":1}\n   {"id":"a","type":"image","src":"c.png","x":1,"y":2,"w":3,"h":4}\n   {"id":"a","type":"embed","src":"d.png","x":1,"y":2,"w":3,"h":4}\r\n   ```\n' +
			'> 1. ~~~~md\n> ```oxidian-drawing\n> {"id":"a","type":"image","src":"e.png","x":1,"y":2,"w":3,"h":4}\n> ```\n\n$p = f.png\n[r]: <g.png> "G"\n![h [i\nj]](h%20.png)\n' +
			'> ```oxidian-sheet\n>{"sheet":"s","name":"x"}\n> {"sheet":"s","cell":"A1","input":"`![[i.png]]` ![[j.png]]"}\n> ```\n' +
			'<!-- oxidian-comments\n{"type":"message","id":"1","by":"x","name":"x","at":"x","thread":"t","text":"![[k.png]]"}\n{"type":"message","id":"2","by":"x","name":"x","at":"x","thread":"t","text":"![[l.png]]"}\n{"type":"message","id":"2","by":"x","name":"x","at":"x","thread":"t","text":"x"}\n-->\n   ```oxidian-pdf\n{"id":"a","type":"image","src":"m.png","x":1,"y":2,"w":3,"h":4,"page":1,"map":0}',
	],
	['list code.md', '1. ~~~js\n   x ![[a.png]]\n   ~~~\n\n![[b.png]] ![c [d]\ne](f.png)\n```oxidian-drawing\n{"id":"a","type":"image","src":"g.png","x":1,"y":2,"w":3,"h":4}\n```\n~~~\n![[h.png]]'],
	['off top.md', '---\r\ntags: a\r\n---\r\n\r\n A line #b\r\n --- \r\nstatus: x\r\nsome text\r\n"Private" : yes # so\r\n----\r\n![[a.png]]\n---\nprivate: true\n---'],
	['behind.md', '---\ntags: a\n---\n\u2014-\nprivate: "true"\nx #b'],
	['bare.md', '\uFEFF\n\ntags:\n- b\nprivate: 1\n---\n#c'],
	['rules.md', 'Title\n---\n```\nprivate: true\n```\n---\nmeta:\n  private: true\n- private: true\n---\nprivate: no\n\n---\nprivate: true'],
	['no metadata.md', '---\nsee: "[x]()"\ncover: a.png\n---\n![[b.png]] #t\n```oxidian-drawing\n{"src":"c.png"}\n```'],
];

describe('streaming gives the same facts as one read', () => {
	for (const [path, doc] of DOCS) {
		const expected = whole(path, doc);

		test(`${path}: every single cut`, () => {
			for (let i = 0; i <= doc.length; i++) expect(pieces(path, cutAt(doc, [i]))).toEqual(expected);
		});

		test(`${path}: char by char`, () => {
			expect(pieces(path, [...doc.split('')])).toEqual(expected);
		});

		test(`${path}: 300 random multi-cuts`, () => {
			const rand = rng(1234 + doc.length);
			for (let n = 0; n < 300; n++) {
				const k = 1 + Math.floor(rand() * 8);
				const cuts = Array.from({ length: k }, () => Math.floor(rand() * (doc.length + 1))).sort((x, y) => x - y);
				expect(pieces(path, cutAt(doc, cuts))).toEqual(expected);
			}
		});

		test(`${path}: end state of A continues into B at every cut`, () => {
			for (let i = 0; i <= doc.length; i++) {
				const c = chain(path, doc.slice(0, i), doc.slice(i));
				expect(c.both).toEqual(expected);
			}
		});
	}

	test('sample expectations', () => {
		expect(whole('full.md', DOCS[0]![1])).toEqual({
			properties: { title: 'Hello: world', tags: ['alpha', '#beta'], Private: 'yes', up: '[[Parent|p]]', list: ['one', 2] },
			tags: sorted(['alpha', 'beta', 'h1', 'tag/sub', 'yes', 'v', 'after', 'money', 'end']),
			links: sorted(['Parent', 'Link', 'My Note.md', 'Deep/Note']),
			embeds: sorted(['img.png', 'pic.png']),
			hasCode: true,
		});
		expect(whole('fence.md', DOCS[1]![1])).toMatchObject({ tags: ['secret'], links: ['After', 'Before'], embeds: ['emb.png'] });
		expect(whole('spans.md', DOCS[2]![1])).toMatchObject({ tags: ['t1', 't10', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9'], links: ['l1'] });
		// Text in a block scalar is no link: only a text that is one whole `[[…]]` is (Obsidian's frontmatter links).
		expect(whole('trail.md', DOCS[4]![1])).toMatchObject({ tags: ['trailing'], links: [] });
		expect(whole('badfm.md', DOCS[5]![1])).toEqual({ error: 'frontmatter', saysPrivate: true, properties: {}, tags: ['tag'], links: ['x'], embeds: [], hasCode: false });
		// Never closed: no frontmatter, its lines the body's, but one of them says Private.
		expect(whole('unterminated.md', DOCS[6]![1])).toEqual({ error: 'frontmatter', saysPrivate: true, properties: {}, tags: ['open'], links: ['In'], embeds: [], hasCode: false });
		expect(whole('board.canvas', DOCS[7]![1])).toMatchObject({ tags: ['t'], links: ['L'], embeds: ['A.md'] });
		expect(whole('misc.md', DOCS[8]![1])).toMatchObject({ tags: ['cr', 'q', 'todo'], links: ['T', 'w.md', 'x'], embeds: ['y', 'z'] });
		expect(whole('nested.md', DOCS[9]![1])).toEqual({
			properties: { Start: '2026-12-20', meta: { source: '[[Src]]', loc: { lat: 1 } }, tags: ['one'], notes: '#notatag\n' },
			tags: ['one', 'two'],
			links: ['B', 'Src'],
			embeds: [],
			hasCode: false,
		});
		// The rest of the closing line starts the body: here a fence, hiding the tag inside it.
		expect(whole('fmtail.md', DOCS[10]![1])).toEqual({ properties: { a: ['x'] }, tags: ['shown'], links: [], embeds: [], hasCode: false });
		expect(whole('twice.md', DOCS[11]![1])).toMatchObject({ error: 'frontmatter', saysPrivate: true, tags: ['t'] });
		expect(whole('twice open.md', DOCS[12]![1])).toEqual({ error: 'frontmatter', properties: {}, tags: ['t'], links: [], embeds: [], hasCode: false });
		expect(whole('long tag.md', DOCS[13]![1])).toEqual({ error: 'unknown', saysPrivate: true });
		expect(whole('blocks.md', DOCS[14]![1])).toMatchObject({ embeds: ['t.png'], shows: sorted(['a.png', ...['café/b.png', 'P.pdf', 'd .png', 'e.png', 'f.png', 'R.pdf', 'g.png'].map((name) => `${name}|?`)]) });
		const surely = whole('surely.md', DOCS.find(([path]) => path === 'surely.md')![1]) as Facts;
		expect(surely.shows).toEqual(sorted(['b.png', 'c.png', 'j.png', 'k.png', 'm.png', ...['a.png', 'd.png', 'e.png', 'f.png', 'g.png', 'h .png', 'i.png', 'l.png'].map((name) => `${name}|?`)]));
		const read = (path: string) => whole(path, DOCS.find(([of]) => of === path)![1]);
		expect(read('off top.md')).toEqual({ error: 'frontmatter', saysPrivate: true, offTop: true, properties: { tags: 'a' }, tags: ['a', 'b'], links: [], embeds: ['a.png'], hasCode: false });
		expect(read('behind.md')).toMatchObject({ saysPrivate: true, offTop: true, tags: ['a', 'b'] });
		expect(read('bare.md')).toMatchObject({ saysPrivate: true, offTop: true, tags: ['c'] });
		expect(read('rules.md')).toEqual({ properties: {}, tags: [], links: [], embeds: [], hasCode: false });
		expect(whole('files.md', DOCS[15]![1])).toMatchObject({ error: 'frontmatter', embeds: ['a.png'], shows: ['b.png|?', 'c.pdf|?'] });
		expect(whole('no metadata.md', DOCS.at(-1)![1])).toMatchObject({ error: 'frontmatter', embeds: [], shows: ['a.png', 'b.png', 'c.png|?'] });
	});
});

describe('end state', () => {
	test('START is plain JSON and frozen', () => {
		expect(JSON.parse(JSON.stringify(START))).toEqual(START);
		expect(Object.isFrozen(START.inl)).toBe(true);
		const r = createFactsReader('a.md');
		r.push('#x');
		expect(START.inl.m).toBe('text');
	});

	test('holds the partial token, not the text', () => {
		const r = createFactsReader('a.md');
		r.push('lots of text '.repeat(1000) + 'see [[Some/Pa');
		const { facts, endState } = r.end();
		expect(facts.ok && facts.value.links).toEqual([]);
		expect(endState.inl.m).toBe('wiki');
		expect(endState.inl.buf).toBe('Some/Pa');
		expect(JSON.stringify(endState).length).toBeLessThan(1000);
		const t = createFactsReader('a.md');
		t.push('x #ta');
		expect(t.end().endState.inl.buf).toBe('ta');
	});

	test('frontmatter open across the cut', () => {
		const c = chain('a.md', '---\npriv', 'ate: true\ntags: [x]\n---\n#y');
		expect(c.a).toEqual({ properties: {}, tags: [], links: [], embeds: [], hasCode: false });
		expect(c.b).toEqual({ properties: { private: true, tags: ['x'] }, tags: ['x', 'y'], links: [], embeds: [], hasCode: false });
	});

	test('a code fence opened before the cut hides text after it', () => {
		const doc = 'x\n```\n#hidden [[h]]\n';
		const rest = '#alsohidden\n```\n#secret';
		const c = chain('a.md', doc, rest);
		expect(c.both).toMatchObject({ tags: ['secret'], links: [] });
	});

	test('a cut inside 5 KB of inline code', () => {
		const code = '`' + 'x #in [[l]] '.repeat(430) + '`';
		const doc = 'start ' + code + ' #secret\n';
		expect(code.length).toBeGreaterThan(5000);
		for (const cut of [7, 100, 2500, 5000, 6 + code.length - 1]) {
			const c = chain('a.md', doc.slice(0, cut), doc.slice(cut));
			expect(c.both).toMatchObject({ tags: ['secret'], links: [] });
			expect(c.stateSize).toBeLessThan(4096);
		}
	});

	test('5 MB inline base64 image', () => {
		const doc = 'a ![](data:image/png;base64,' + 'QUJD'.repeat(1_250_000) + ') #secret [[after]]\n';
		expect(whole('a.md', doc)).toMatchObject({ tags: ['secret'], links: ['after'], embeds: [] });
		const c = chain('a.md', doc.slice(0, 2_500_000), doc.slice(2_500_000));
		expect(c.both).toMatchObject({ tags: ['secret'], links: ['after'], embeds: [] });
		expect(c.stateSize).toBeLessThan(2000);
		const parts: string[] = [];
		for (let i = 0; i < doc.length; i += 65_521) parts.push(doc.slice(i, i + 65_521));
		expect(pieces('a.md', parts)).toMatchObject({ tags: ['secret'] });
		expect(whole('a.md', '[[https://' + 'x'.repeat(1_000_000) + ']] #t')).toMatchObject({ tags: ['t'] });
	});

	test('a partial link longer than 4096 fails closed', () => {
		const c = chain('a.md', 'x [[' + 'a'.repeat(5000), ']] #t');
		expect(c.a).toEqual({ error: 'unknown' });
		expect(c.b).toEqual({ error: 'unknown' });
		expect(whole('a.md', 'x [[' + 'a'.repeat(5000) + ']] #t')).toEqual({ error: 'unknown' });
		const late = chain('a.md', '[[' + 'a'.repeat(3000), 'a'.repeat(2000) + ']]');
		expect(late.a).toMatchObject({ links: [] });
		expect(late.b).toEqual({ error: 'unknown' });
		const ok = chain('a.md', '[[' + 'a'.repeat(4000), ']]');
		expect(ok.both).toMatchObject({ links: ['a'.repeat(4000)] });
		expect(whole('a.md', '#' + 'a'.repeat(5000))).toEqual({ error: 'unknown' });
		expect(whole('a.md', '`[[' + 'a'.repeat(5000) + ']]` #ok')).toMatchObject({ tags: ['ok'] });
	});
});
