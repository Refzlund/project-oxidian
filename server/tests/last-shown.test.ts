import { expect, test } from 'bun:test';
import { Y } from '@oxidian/notes';
import { embeddedNames, looseNames, namesInEdit, namesInFacts } from '../src/core/last-shown';
import { factsOf } from '../src/core/notes';

const holds = (text: string, ...names: string[]) => expect(embeddedNames(text)).toEqual(expect.arrayContaining(names));

test('the names of the files a text embeds, however that is written', () => {
	holds('![[Pic.png]] and ![[Folder/Other pic.PNG|200]], ![[a.pdf#page=2]]', 'pic.png', 'other pic.png', 'a.pdf');
	holds('![x](a%20b.png "title") ![y](<c d.png>) ![z](e(1).png) ![a [b](c) d](Dir/f.png)', 'a b.png', 'c d.png', 'e(1).png', 'f.png');
	holds('![[100%.png]] ![x](100%.png)', '100%.png');
	// (NFD, as a Mac may name it.)
	holds('![[cafe\u0301.png]]', 'caf\u00e9.png');
});

test('also in a block of code, as a piece of a note may begin within one', () => {
	holds('```\n![[pic.png]]\n![x](other.png)\n```', 'pic.png', 'other.png');
});

test('links and addresses on the web are none', () => {
	expect(embeddedNames('[[pic.png]] [x](other.png) ![x](https://example.org/y.png) ![[')).toEqual([]);
});

test('also a name outside of its brackets, whatever word it begins with', () => {
	expect(looseNames(['![[', ']]', 'pic.png'])).toContain('pic.png');
	expect(looseNames(['see ', '![[]]', 'Dir/My pic.PNG|200'])).toEqual(expect.arrayContaining(['my pic.png', 'pic.png']));
	expect(looseNames(['![[', 'image (1).png', ']]'])).toContain('image (1).png');
	expect(looseNames(['Boats/plan.canvas and C# notes (old).geojson'])).toEqual(expect.arrayContaining(['plan.canvas', 'c# notes (old).geojson']));
	expect(looseNames(['![x](one.png) v1.2 two.tar.gz'])).toEqual(expect.arrayContaining(['one.png', 'two.tar.gz', 'v1.2 two.tar.gz']));
	expect(looseNames(['no name in here', 'x.md'])).toEqual([]);
	expect(looseNames(['![](', ')', 'my%20pic.png'])).toContain('my pic.png');
});

test('a line with many pictures names each of them', () => {
	const doc = new Y.Doc();
	doc.getText().insert(0, Array.from({ length: 30 }, (_, i) => `![](p${i}.png)`).join(' '));
	const names = namesInEdit(null as never, 'a', [['a', Y.encodeStateAsUpdate(doc)]], false);
	expect(names).toEqual(expect.arrayContaining(['p0.png', 'p29.png']));
});

test('one edit of many parts stands for any name', () => {
	const doc = new Y.Doc();
	doc.getText().insert(0, Array.from({ length: 80 }, (_, i) => `![](p${i}.png)`).join(' '));
	const part = Y.encodeStateAsUpdate(doc);
	const before = performance.now();
	expect(namesInEdit(null as never, 'a', Array.from({ length: 60 }, () => ['a', part] as const), false)).toBe('any');
	expect(performance.now() - before).toBeLessThan(2_000);
});

test('too many places to look at stand for any name', () => {
	expect(embeddedNames('![[pic.png]] '.repeat(5000))).toEqual(['pic.png']);
	expect(embeddedNames('![[pic.png]] '.repeat(5001))).toBe('any');
	expect(embeddedNames('![x](pic.png) '.repeat(5001))).toBe('any');
});

test('the names in facts', () => {
	const { facts } = factsOf('x.md', '---\na: [\n---\n![[Dir/Pic.png|100]]\n', true);
	expect(JSON.parse(facts)).toHaveProperty('error');
	expect(namesInFacts(facts)).toContain('pic.png');
});
