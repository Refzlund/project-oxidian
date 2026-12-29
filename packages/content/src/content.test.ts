import { describe, expect, test } from 'bun:test';
import { checkStructured, chunkStream, contentHash, createChunker, longestRising, matchAlike, merge3, rebaseLines, rebaseOver, rebaseWords, sha256 } from './index';

const small = { min: 64, avg: 256, max: 1024 };

function random(n: number, seed = 1): Uint8Array {
	const out = new Uint8Array(n);
	let s = seed;
	for (let i = 0; i < n; i++) {
		s = (s * 1103515245 + 12345) >>> 0;
		out[i] = s >>> 24;
	}
	return out;
}

function cutAll(bytes: Uint8Array, pieceSize = bytes.length): Uint8Array[] {
	const c = createChunker(small);
	const out: Uint8Array[] = [];
	for (let i = 0; i < bytes.length; i += pieceSize) out.push(...c.push(bytes.subarray(i, i + pieceSize)));
	out.push(...c.end());
	return out;
}

const join = (chunks: Uint8Array[]) => {
	const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
	let o = 0;
	for (const c of chunks) {
		out.set(c, o);
		o += c.length;
	}
	return out;
};

describe('FastCDC chunker', () => {
	test('cuts as every device always has, however large a chunk becomes', () => {
		let s = 7;
		const data = new Uint8Array(12_000_000).map(() => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) >>> 24);
		const cuts = (bytes: Uint8Array, piece: number) => {
			const chunker = createChunker();
			const chunks: Uint8Array[] = [];
			for (let i = 0; i < bytes.length; i += piece) chunks.push(...chunker.push(bytes.subarray(i, i + piece)));
			chunks.push(...chunker.end());
			expect(Buffer.compare(Buffer.concat(chunks), bytes)).toBe(0);
			return chunks.map((chunk) => chunk.length);
		};
		for (const piece of [100_001, 12_000_000]) expect(cuts(data, piece)).toEqual([2162636, 2423890, 2100335, 909696, 2881298, 1522145]);
		expect(cuts(new Uint8Array(40_000_000), 1 << 20)).toEqual([16777216, 16777216, 6445568]);
	});

	const data = random(100_000);

	test('chunks join back to the input, within the size limits', () => {
		const chunks = cutAll(data);
		expect(join(chunks)).toEqual(data as Uint8Array<ArrayBuffer>);
		for (const c of chunks.slice(0, -1)) {
			expect(c.length).toBeGreaterThanOrEqual(small.min);
			expect(c.length).toBeLessThanOrEqual(small.max);
		}
	});

	test('boundaries do not depend on how the stream is cut into pieces', () => {
		const whole = cutAll(data).map((c) => c.length);
		for (const piece of [1, 7, 333, 4096]) expect(cutAll(data, piece).map((c) => c.length)).toEqual(whole);
	});

	test('an insert near the start only changes the chunks around it', async () => {
		const edited = new Uint8Array(data.length + 10);
		edited.set(data.subarray(0, 500));
		edited.set(random(10, 9), 500);
		edited.set(data.subarray(500), 510);
		const a = await Promise.all(cutAll(data).map(sha256));
		const b = new Set(await Promise.all(cutAll(edited).map(sha256)));
		const shared = a.filter((h) => b.has(h)).length;
		expect(shared).toBeGreaterThan(a.length - 4);
	});

	test('the empty input has no chunks', () => expect(cutAll(new Uint8Array(0))).toEqual([]));
});

describe('hashes', () => {
	test('sha256 of "abc"', async () =>
		expect(await sha256(new TextEncoder().encode('abc'))).toBe(
			'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
		));

	test('chunkStream gives the same content hash however the stream is split', async () => {
		const data = random(50_000, 3);
		async function* pieces(size: number) {
			for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size);
		}
		const hashOf = async (size: number) => {
			const refs = [];
			for await (const c of chunkStream(pieces(size), small)) refs.push({ hash: c.hash, size: c.size });
			return contentHash(refs);
		};
		expect(await hashOf(13)).toBe(await hashOf(50_000));
	});
});

describe('merge3', () => {
	const base = 'a\nb\nc\nd\ne\n';
	test('changes to different lines both apply', () =>
		expect(merge3(base, 'A\nb\nc\nd\ne\n', 'a\nb\nc\nd\nE\n')).toEqual({ text: 'A\nb\nc\nd\nE\n' }));
	test('inserts on both sides', () =>
		expect(merge3(base, 'a\nx\nb\nc\nd\ne\n', 'a\nb\nc\nd\ne\ny\n')).toEqual({ text: 'a\nx\nb\nc\nd\ne\ny\n' }));
	test('one side deletes, the other edits elsewhere', () =>
		expect(merge3(base, 'a\nc\nd\ne\n', 'a\nb\nc\nD\ne\n')).toEqual({ text: 'a\nc\nD\ne\n' }));
	test('the same change on both sides', () =>
		expect(merge3(base, 'a\nB\nc\nd\ne\n', 'a\nB\nc\nd\ne\n')).toEqual({ text: 'a\nB\nc\nd\ne\n' }));
	test('different changes to the same line conflict', () =>
		expect(merge3(base, 'a\nX\nc\nd\ne\n', 'a\nY\nc\nd\ne\n')).toEqual({ conflict: true }));
	test('no final newline', () => expect(merge3('a\nb\n', 'a\nb\nc', 'z\nb\n')).toEqual({ text: 'z\nb\nc' }));
	test('empty base', () => expect(merge3('', 'x', 'y')).toEqual({ conflict: true }));
	test('CRLF lines', () =>
		expect(merge3('a\r\nb\r\nc\r\n', 'A\r\nb\r\nc\r\n', 'a\r\nb\r\nC\r\n')).toEqual({ text: 'A\r\nb\r\nC\r\n' }));
});

describe('merge3 comments rule', () => {
	const T1 = '{"id":"t1","type":"thread","by":"a","name":"A","at":"1"}\n';
	const M1 = '{"id":"m1","type":"message","thread":"t1","by":"a","name":"A","at":"1","text":"hi"}\n';
	const T2 = '{"id":"t2","type":"thread","by":"b","name":"B","at":"2"}\n';
	const R1 = '{"id":"r1","type":"message","thread":"t1","by":"a","name":"A","at":"3","text":"one"}\n';
	const R2 = '{"id":"r2","type":"message","thread":"t1","by":"b","name":"B","at":"4","text":"two"}\n';
	const section = (...lines: string[]) => `<!-- oxidian-comments\n${lines.join('')}-->\n`;
	const format = '<!-- oxidian-format\no-1: red\n-->\n';

	test('two replies appended in one section are both kept, ours first', () => {
		const base = `Note\n\n${section(T1, M1)}`;
		expect(merge3(base, `Note\n\n${section(T1, M1, R1)}`, `Note\n\n${section(T1, M1, R2)}`)).toEqual({ text: `Note\n\n${section(T1, M1, R1, R2)}` });
	});

	test('the first comments section created on both sides: two sections', () => {
		const ours = `Note\n\n${section(T1, M1)}`;
		const theirs = `Note\n\n${section(T2)}`;
		expect(merge3('Note\n', ours, theirs)).toEqual({ text: `Note\n\n${section(T1, M1)}\n${section(T2)}` });
	});

	test('the first comments section created on both sides, before a format section', () => {
		const ours = `Note\n\n${section(T1)}\n${format}`;
		const theirs = `Note\n\n${section(T2)}\n${format}`;
		expect(merge3(`Note\n\n${format}`, ours, theirs)).toEqual({ text: `Note\n\n${section(T1)}\n${section(T2)}\n${format}` });
	});

	test('a section added on one side, note text appended on the other: the text, then the section', () => {
		const withSection = `Note\n\n${section(T1, M1)}`;
		const expected = { text: `Note\nMore\n\n${section(T1, M1)}` };
		expect(merge3('Note\n', withSection, 'Note\nMore\n')).toEqual(expected);
		expect(merge3('Note\n', 'Note\nMore\n', withSection)).toEqual(expected);
	});

	test('a note with no final line ending: first comments on both sides, and text on the other side', () => {
		expect(merge3('Note', `Note\n\n${section(T1)}`, `Note\n\n${section(T2)}`)).toEqual({ text: `Note\n\n${section(T1)}\n${section(T2)}` });
		expect(merge3('Note', 'Note\nMore', `Note\n\n${section(T1)}`)).toEqual({ text: `Note\nMore\n\n${section(T1)}` });
		expect(merge3('Note', `Note\n\n${section(T1)}`.slice(0, -1), 'Note\nMore')).toEqual({ text: `Note\nMore\n\n${section(T1)}`.slice(0, -1) });
	});

	test('everything else at one place still conflicts', () => {
		// Plain lines on both sides.
		expect(merge3('a\n', 'a\nx\n', 'a\ny\n')).toEqual({ conflict: true });
		// A JSON line that isn't a comment line.
		expect(merge3('a\n', 'a\n{"id":"x","type":"other","by":"a","name":"A","at":"1"}\n', 'a\ny\n')).toEqual({ conflict: true });
		// A section with a non-comment line in it, and one with no end.
		expect(merge3('a\n', `a\n${section('note text\n')}`, 'a\ny\n')).toEqual({ conflict: true });
		expect(merge3('a\n', `a\n<!-- oxidian-comments\n${T1}`, 'a\ny\n')).toEqual({ conflict: true });
		// Comment lines beside a line the other side changed, when this side also changed that line.
		expect(merge3('a\nb\n', `a\nb2\n${T1}`, 'a\nB\n')).toEqual({ conflict: true });
	});

	test('comment lines added beside lines the other side changed are kept around the change', () => {
		// A reply below a message edited on the other device.
		const edited = M1.replace('"hi"', '"hi!"');
		expect(merge3(section(T1, M1), section(T1, M1, R1), section(T1, edited))).toEqual({ text: section(T1, edited, R1) });
		expect(merge3(section(T1, M1), section(T1, edited), section(T1, M1, R1))).toEqual({ text: section(T1, edited, R1) });
		// A first comments section below a last paragraph edited on the other device, line ending or not.
		expect(merge3('Note\n', `Note\n\n${section(T1)}`, 'Note, edited\n')).toEqual({ text: `Note, edited\n\n${section(T1)}` });
		expect(merge3('Note', `Note\n\n${section(T1)}`, 'Note, edited')).toEqual({ text: `Note, edited\n\n${section(T1)}` });
		// Comment lines before a changed line.
		expect(merge3('a\nb\n', `a\n${T1}b\n`, 'a\nB\n')).toEqual({ text: `a\n${T1}B\n` });
	});

	test('one message edited on two offline devices keeps both lines; an edit racing a deleted thread keeps the edit', () => {
		const ours = M1.replace('"hi"', '"hi from ours"');
		const theirs = M1.replace('"hi"', '"hi from theirs"');
		expect(merge3(section(T1, M1), section(T1, ours), section(T1, theirs))).toEqual({ text: section(T1, ours, theirs) });
		// The thread was deleted on one side (every line of it gone) while the message was edited on the other:
		// no conflict copy, and the edited message survives (folding brings its thread back).
		const merged = merge3(section(T1, M1, R1), section(), section(T1, ours, R1));
		expect('text' in merged && merged.text.includes(ours)).toBe(true);
	});

	test('the line-ending retry is used only for comments: other merges are unchanged', () =>
		expect(merge3('a\nb', 'a\nbX', 'a\nb\nc')).toEqual({ conflict: true }));
});

describe('rebaseLines (moving one side’s edits onto the other’s newer text)', () => {
	const base = 'a\nb\nc\nd\ne\n';

	test('changes to neighbouring lines both apply, where merge3 clashes', () => {
		expect(merge3(base, 'a\nB\nc\nd\ne\n', 'a\nb\nC\nd\ne\n')).toEqual({ conflict: true });
		expect(rebaseLines(base, 'a\nB\nc\nd\ne\n', 'a\nb\nC\nd\ne\n')).toEqual({ text: 'a\nB\nC\nd\ne\n' });
		// Either side first, and a deletion next to a change.
		expect(rebaseLines(base, 'a\nb\nC\nd\ne\n', 'a\nB\nc\nd\ne\n')).toEqual({ text: 'a\nB\nC\nd\ne\n' });
		expect(rebaseLines(base, 'a\nc\nd\ne\n', 'a\nb\nC\nd\ne\n')).toEqual({ text: 'a\nC\nd\ne\n' });
	});

	test('an insertion right before or after a line the other side changed keeps both', () => {
		expect(rebaseLines(base, 'a\nb\nnew\nc\nd\ne\n', 'a\nb\nC\nd\ne\n')).toEqual({ text: 'a\nb\nnew\nC\nd\ne\n' });
		expect(rebaseLines(base, 'a\nb\nC\nd\ne\n', 'a\nb\nnew\nc\nd\ne\n')).toEqual({ text: 'a\nb\nnew\nC\nd\ne\n' });
		expect(rebaseLines(base, 'a\nb\nc\nnew\nd\ne\n', 'a\nb\nC\nd\ne\n')).toEqual({ text: 'a\nb\nC\nnew\nd\ne\n' });
	});

	test('two insertions at one place are both kept, theirs first; the same insertion once', () => {
		expect(rebaseLines(base, 'a\nmine\nb\nc\nd\ne\n', 'a\ntheirs\nb\nc\nd\ne\n')).toEqual({ text: 'a\ntheirs\nmine\nb\nc\nd\ne\n' });
		expect(rebaseLines(base, 'a\nsame\nb\nc\nd\ne\n', 'a\nsame\nb\nc\nd\nE\n')).toEqual({ text: 'a\nsame\nb\nc\nd\nE\n' });
	});

	test('far apart, and one side unchanged, as merge3', () => {
		expect(rebaseLines(base, 'A\nb\nc\nd\ne\n', 'a\nb\nc\nd\nE\n')).toEqual({ text: 'A\nb\nc\nd\nE\n' });
		expect(rebaseLines(base, base, 'x\n')).toEqual({ text: 'x\n' });
		expect(rebaseLines(base, 'x\n', base)).toEqual({ text: 'x\n' });
	});

	test('both sides changing one line differently is a clash, also inside a longer change of the other side', () => {
		expect(rebaseLines(base, 'a\nX\nc\nd\ne\n', 'a\nY\nc\nd\ne\n')).toEqual({ conflict: true });
		expect(rebaseLines(base, 'a\nX\nc\nd\ne\n', 'a\nY\nZ\nd\ne\n')).toEqual({ conflict: true });
		// An insertion inside a stretch the other side replaced has nowhere to go.
		expect(rebaseLines(base, 'a\nb\nnew\nc\nd\ne\n', 'a\nB\nC\nd\ne\n')).toEqual({ conflict: true });
		// The same change of one line on both sides is no clash.
		expect(rebaseLines(base, 'a\nX\nc\nd\ne\n', 'a\nX\nc\nd\nE\n')).toEqual({ text: 'a\nX\nc\nd\nE\n' });
	});

	test('a last line without a line ending appended to on both sides: both lines kept, no ending added', () => {
		expect(rebaseLines('a\nb', 'a\nb\nc', 'a\nb\nd')).toEqual({ text: 'a\nb\nd\nc' });
		expect(rebaseLines('a\nb', 'a\nb\nc\n', 'A\nb')).toEqual({ text: 'A\nb\nc\n' });
	});

	test('comment lines follow merge3’s rule: a reply beside a message edited on the other side', () => {
		const T1 = '{"id":"t1","type":"thread","by":"a","name":"A","at":"1"}\n';
		const M1 = '{"id":"m1","type":"message","thread":"t1","by":"a","name":"A","at":"1","text":"hi"}\n';
		const R1 = '{"id":"r1","type":"message","thread":"t1","by":"a","name":"A","at":"3","text":"one"}\n';
		const section = (...lines: string[]) => `<!-- oxidian-comments\n${lines.join('')}-->\n`;
		const edited = M1.replace('"hi"', '"hi!"');
		expect(rebaseLines(section(T1, M1), section(T1, M1, R1), section(T1, edited))).toEqual({ text: section(T1, edited, R1) });
		// Note text inserted at the same place as a comment section: the text first, whichever side wrote which.
		expect(rebaseLines('Note\n', `Note\n\n${section(T1)}`, 'Note\nMore\n')).toEqual({ text: `Note\nMore\n\n${section(T1)}` });
		expect(rebaseLines('Note\n', 'Note\nMore\n', `Note\n\n${section(T1)}`)).toEqual({ text: `Note\nMore\n\n${section(T1)}` });
	});
});

test('rebaseOver: as rebaseLines, and of a line that both changed theirs stays, with all else that ours changed', () => {
	expect(rebaseOver('a\nb\nc\nd\n', 'a\nX\nc\nD\nnew\n', 'a\nY\nc\nd\n')).toBe('a\nY\nc\nD\nnew\n');
	expect(rebaseOver('a\nb', 'a\nX', 'a\nY')).toBe('a\nY');
	for (const [ours, theirs] of [['a\nB\nc\n', 'a\nb\nC\n'], ['a\nmine\nb\nc\n', 'a\ntheirs\nb\nc\n']])
		expect<unknown>({ text: rebaseOver('a\nb\nc\n', ours, theirs) }).toEqual(rebaseLines('a\nb\nc\n', ours, theirs));
});

describe('rebaseWords (as rebaseLines, and word by word where both changed one line)', () => {
	test('two changes in one line both stay', () => {
		expect(rebaseWords('- [ ] milk\n- [ ] eggs\n', '- [x] milk\n- [ ] eggs\n', '- [ ] milk and bread\n- [ ] eggs\n')).toEqual({ text: '- [x] milk and bread\n- [ ] eggs\n' });
		expect(rebaseWords('the plan for all\n', 'the plan for its own\n', 'the plan for all and hers\n')).toEqual({ text: 'the plan for its own and hers\n' });
	});

	test('one word changed differently on both sides, or taken out on one, is a clash', () => {
		expect(rebaseWords('the plan for all\n', 'the plan for us\n', 'the plan for them\n')).toEqual({ conflict: true });
		expect(rebaseWords('a\nthe plan for all\n', 'a\n', 'a\nthe big plan for all\n')).toEqual({ conflict: true });
		// (A sign on a letter is a part of its word.)
		expect(rebaseWords('यह किताब है\n', 'यह कीताब है\n', 'यह किताबें है\n')).toEqual({ conflict: true });
	});

	test('an addition that one side has more of by now is there once', () => {
		for (const [base, ours, theirs, both] of [
			['a\n', 'a\none two ', 'a\none two three ', 'a\none two three '],
			['a\n', 'a\none\ntwo ', 'a\none\ntwo three\nfour ', 'a\none\ntwo three\nfour '],
			['a b\n', 'a c b\n', 'a c d b\n', 'a c d b\n'],
			['a\n', 'a\n- ', 'a\n- its own\n', 'a\n- its own\n- ']
		])
			expect(rebaseWords(base, ours, theirs)).toEqual({ text: both });
	});

	test('a line that only begins with what somebody else has begun to type stays whole, beside it', () => {
		for (const [typed, line] of [['T', 'Task: call Bob'], ['call', 'call Bob'], ['milk', 'bread']]) {
			expect(rebaseWords('a\n', `a\n${line}\n`, `a\n${typed}`)).toEqual({ text: `a\n${line}\n${typed}` });
			expect(rebaseWords('a\n', `a\n${line}\n`, `a\n${typed}\n`)).toEqual({ text: `a\n${typed}\n${line}\n` });
			for (const base of ['a', 'a\n']) expect(rebaseWords(base, `a\n${line}`, `a\n${typed}`)).toEqual({ text: `a\n${typed}\n${line}` });
			expect(rebaseWords('a', `a\n${line}\n`, `a\n${typed}`)).toMatchObject({ text: expect.stringMatching(new RegExp(`^a\n(${line}\n${typed}|${typed}\n${line})\n?$`)) });
		}
	});

	test('where whole lines will do, as rebaseLines', () => {
		for (const [base, ours, theirs] of [
			['a\nb', 'a\nb\nc', 'a\nb\nd'],
			['a\nhers', 'a\nhers\ncaptured\n', 'a\nhers and more\n'],
			['a\nb\nc\n', 'a\nB\nc\n', 'a\nb\nC\n']
		])
			expect(rebaseWords(base, ours, theirs)).toEqual(rebaseLines(base, ours, theirs));
	});
});

test('structured checks', () => {
	expect(checkStructured('a.json', '{"a":1}')).toBe(true);
	expect(checkStructured('a.canvas', '{"a":')).toBe(false);
	expect(checkStructured('a.txt', '{')).toBe(true);
});

test('the most numbers that rise', () => {
	expect([...longestRising([5, 1, 2, 9, 3, 4])]).toEqual([4, 3, 2, 1]);
	expect([...longestRising([])]).toEqual([]);
});

test('lines that are the same are matched however many differ, the most that stand in one order', () => {
	expect([...matchAlike(['a', 'b', 'c', 'd'], ['d', 'a', 'x', 'c'])]).toEqual([1, -1, 3, -1]);
	// (Two alike: the first with the first.)
	expect([...matchAlike(['a', 'a', 'b'], ['b', 'a', 'a'])]).toEqual([1, 2, -1]);
	expect([...matchAlike([], ['a'])]).toEqual([]);
	expect([...matchAlike(['a'], [])]).toEqual([-1]);
});
