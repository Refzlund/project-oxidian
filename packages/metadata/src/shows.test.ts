import { describe, expect, test } from 'bun:test';
import { isInDoubt, joinShows, readFacts, SHOWS_ANY, storedFacts, withoutDoubt } from './index';
import { CANVAS_MAX } from './state';

/** What a file shows in another way than by an embed. (`|?`: it may only name it.) */
function shows(text: string, path = 'n.md'): string[] {
	const read = readFacts(path, text);
	return [...((read.ok ? read.value : read.error).shows ?? [])].sort();
}
const doubted = (...names: string[]) => names.map((name) => `${name}|?`);
const embeds = (text: string) => {
	const read = readFacts('n.md', text);
	return read.ok ? read.value.embeds : read.error.facts?.embeds;
};
const drawing = (...lines: unknown[]) => `# Plan\n\n\`\`\`oxidian-drawing\n${lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}\n\`\`\`\nAfter.\n`;

test('a note without any has no such list, and its embeds are its embeds alone', () => {
	const read = readFacts('n.md', '---\nup: "[[Parent]]"\npaper: "[[Plan.pdf]]"\n---\n![[a.png]] [[b.png]] ![](c.png)\n```js\n{"src":"d.png"}\n```\n<!-- "src":"e.png" -->');
	expect(read.ok && read.value).not.toHaveProperty('shows');
	expect(read.ok && read.value.embeds).toEqual(['a.png', 'c.png']);
	expect(storedFacts(read)).not.toHaveProperty('shows');
});

describe('properties', () => {
	const property = (value: string) => shows(`---\ncover: ${value}\n---\n`);

	test('a picture: a link to it, a Markdown image, its path; in lists and maps too', () => {
		expect(property('"[[cat.png]]"')).toEqual(['cat.png']);
		expect(property('"[[Attach/cat.PNG|200]]"')).toEqual(['Attach/cat.PNG']);
		expect(property('Attach/my cat.jpeg')).toEqual(['Attach/my cat.jpeg']);
		expect(property('"![](my%20cat.png)"')).toEqual(['my cat.png']);
		expect(property('my%20cat.webp')).toEqual(['my cat.webp', 'my%20cat.webp']);
		expect(property('"[a cat](my%20cat.svg)"')).toEqual(['my cat.svg']);
		expect(property('["[[a.gif]]", b.avif, { more: "[[c.bmp]]" }]')).toEqual(['a.gif', 'b.avif', 'c.bmp']);
		expect(property('"a #1.png"')).toEqual(['a #1.png']);
	});

	test('any embed that is written out', () => {
		expect(property('"see ![[Plan.pdf#page=2]] and ![](a%20b.canvas)"')).toEqual(['Plan.pdf', 'a b.canvas']);
	});

	test('not what is only linked to, nor a web address', () => {
		for (const value of ['"[[Plan.pdf]]"', '"[[Meeting]]"', 'https://example.com/cat.png', '"[[song.mp3]]"', 'data:image/png;base64,AAAA', 'about cat.png and more']) expect(property(value)).toEqual([]);
		expect(shows('---\noxidian-pdf: "[[Paper.pdf]]"\n---\n')).toEqual([]);
	});
});

describe("Oxidian's own blocks", () => {
	test('an image and an embed of a drawing', () => {
		expect(shows(drawing({ id: 'a', type: 'image', src: 'Attach/cat.png', x: 1 }, { id: 'b', type: 'embed', src: 'Meeting#^a1' }, { id: 'c', type: 'embed', src: 'song.mp3' }))).toEqual(['Attach/cat.png', 'Meeting', 'song.mp3']);
		expect(shows(drawing({ type: 'embed', src: 'https://example.com/a.png' }, { type: 'image', src: `data:image/png;base64,${'QUJD'.repeat(3000)}` }))).toEqual([]);
	});

	test('escapes in a value', () => {
		expect(shows(drawing('{"type":"image","src":"Attach\\/caf\\u00e9 \\"1\\".png"}', '{"type":"image","\\u0073rc":"b\\\\c.png"}'))).toEqual(['Attach/café "1".png', 'b\\c.png']);
	});

	test('an embed in a text, of any element and of a cell', () => {
		expect(shows(drawing({ type: 'rectangle', text: 'see ![[cat.png|100]]\nand ![](my%20dog.png) `![[code.png]]`' }))).toEqual(['cat.png', 'code.png', 'my dog.png']);
		expect(shows('```oxidian-sheet\n{"sheet":"s","cell":"B2","input":"![[cat.png]]"}\n{"sheet":"s","cell":"B3","input":"[[dog.png]]"}\n```')).toEqual(['cat.png']);
	});

	test('a region of a PDF, but not a quote from one', () => {
		const link = '[[Books/Paper.pdf#page=3&rect=1,2,3,4|p. 3]]';
		expect(shows(drawing({ type: 'pdf', link }))).toEqual(['Books/Paper.pdf']);
		expect(shows(drawing({ type: 'pdf', link: '[p. 3](My%20Paper.pdf#page=3)' }))).toEqual(['My Paper.pdf']);
		expect(shows(drawing({ type: 'quote', text: 'words', link }))).toEqual([]);
		expect(shows(drawing({ link, at: { type: 'x' }, type: 'quote' }))).toEqual([]);
		expect(shows('```oxidian-sheet\n{"pdfPart":"p","on":"s","link":"[[Paper.pdf#page=1]]"}\n{"sheet":"s","cell":"A1","input":"words","source":"[[Other.pdf#page=1]]"}\n```')).toEqual(['Paper.pdf']);
	});

	test('what may only be named is in doubt: by an element of another kind, or in a block that is text to the note', () => {
		expect(shows(drawing({ type: 'later', link: '[[Paper.pdf]]' }, { type: 'later', picture: 'cat.png' }))).toEqual(doubted('Paper.pdf', 'cat.png'));
		expect(shows(drawing({ link: '[[Paper.pdf]]' }, { type: 'pdf', link: '[[Paper.pdf]]' }))).toEqual(['Paper.pdf']);
		const block = drawing({ type: 'image', src: 'cat.png' });
		expect(shows(`\`\`\`\`md\n${block}\`\`\`\`\n`)).toEqual(doubted('cat.png'));
		expect(shows(`%%\n${block}%%\n`)).toEqual(doubted('cat.png'));
		expect(shows(`<!--\n${block}-->\n`)).toEqual(doubted('cat.png'));
		expect(shows(`\`\`\`\`md\n${block}\`\`\`\`\n${block}`)).toEqual(['cat.png']);
		expect(shows(`\`\`\`md\n<!-- oxidian-comments\n{"text":"![[cat.png]]"}\n-->\n`)).toEqual(doubted('cat.png'));
		expect(shows(`> [!note]\n${block.replace(/^/gm, '> ')}`)).toEqual(['cat.png']);
	});

	test("lines that aren't whole, and a block that never closes", () => {
		expect(shows(drawing('{"type":"image","src":"a.png","x":1', '"type":"image","src":"b.png"}', '{"type":"quote","link":"[[Paper.pdf]]"', '{"type":"pdf","link":"[[R.pdf]]"', '{"text":"a","src":"c.png', { type: 'image', src: 'd.png' }))).toEqual(['R.pdf', 'a.png', 'b.png', 'c.png', 'd.png']);
		expect(shows('```oxidian-drawing\n{"type":"image","src":"a.png"}\n')).toEqual(['a.png']);
		expect(shows('text\n\n> - ~~~~ oxidian-drawing wide\n> {"src":"a.png"}\n> ~~~\n> {"src":"b.png"}\n> ~~~~ \n> {"src":"c.png"}')).toEqual(['a.png', 'b.png']);
	});

	test('a comment', () => {
		const section = (text: string) => `Text.\n\n<!-- oxidian-comments\n{"type":"message","by":"a","text":${JSON.stringify(text).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')}}\n-->\n{"src":"after.png"}`;
		expect(shows(section('look: ![[cat.png|50]] <b>'))).toEqual(['cat.png']);
		expect(shows(section('look: [[cat.png]]'))).toEqual([]);
	});

	test('a value that is too long to read', () => {
		expect(shows(drawing({ type: 'embed', src: 'a'.repeat(5000) }))).toEqual([SHOWS_ANY]);
		expect(shows(drawing({ type: 'pdf', link: `[[${'a'.repeat(5000)}.pdf]]` }))).toEqual([SHOWS_ANY]);
		expect(shows(drawing({ type: 'rectangle', text: `${'words '.repeat(1000)}![[cat.png]]` }))).toEqual(['cat.png']);
	});
});

test('in a table a `|` is written `\\|`: neither is part of the name', () => {
	const read = readFacts('n.md', '| a | b |\n| - | - |\n| ![[pic.png\\|100]] | [[Note\\|words]] ![[a.png#x\\|1]] |\n');
	expect(read.ok && read.value).toMatchObject({ embeds: ['pic.png', 'a.png'], links: ['Note'] });
});

test("an Excalidraw note's list of files", () => {
	const note = (property: string) => `---\n${property}\ntags: [excalidraw]\n---\n\n# Excalidraw Data\n\n## Text Elements\nsee [[other.png]] ^a1\n\n## Embedded Files\n0a1b: [[Attach/cat.png]]\n0a1c: [[Paper.pdf#page=1|x]]\n0a1d: [[Meeting]]\n0a1e: [[Meeting.md]]\n\n%%\n## Drawing\n\`\`\`compressed-json\nN4KAk [[later.png]]\n\`\`\`\n%%`;
	expect(shows(note('excalidraw-plugin: parsed'))).toEqual(['Attach/cat.png', 'Paper.pdf']);
	expect(shows(note('Excalidraw-Plugin: raw'))).toEqual(['Attach/cat.png', 'Paper.pdf']);
	expect(shows(note('excalidraw-plugin: parsed\nexcalidraw-plugin: parsed'))).toEqual(['Attach/cat.png', 'Paper.pdf']);
	expect(shows(note('plugin: none'))).toEqual([]);
});

test('a canvas: the picture behind a group, and what its texts show', () => {
	const canvas = { nodes: [{ type: 'group', background: 'Attach/cat.png' }, { type: 'file', file: 'a.png' }, { type: 'text', text: drawing({ type: 'image', src: 'b.png' }) }] };
	expect(shows(JSON.stringify(canvas), 'b.canvas')).toEqual(['Attach/cat.png', 'b.png']);
	expect(shows('{"nodes":[', 'b.canvas')).toEqual([SHOWS_ANY]);
	expect(shows('x'.repeat(CANVAS_MAX + 1), 'b.canvas')).toEqual([SHOWS_ANY]);
	canvas.nodes.push({ type: 'text', text: `[[${'a'.repeat(5000)}` }, { type: 'file', file: 'c.png' });
	expect(shows(JSON.stringify(canvas), 'b.canvas')).toEqual(['Attach/cat.png', 'a.png', 'b.png', 'c.png']);
});

describe("notes that can't be read list what they show all the same", () => {
	const body = 'text ![[pic.png]]\n```oxidian-drawing\n{"type":"image","src":"b.png"}\n```\n';

	test('a property that Obsidian keeps no metadata for', () => {
		const read = readFacts('n.md', `---\nprivate: true\nsee: "[x]()"\ncover: cat.png\n---\n${body}`);
		expect(storedFacts(read)).toEqual({ error: 'frontmatter', saysPrivate: true, shows: ['cat.png', 'b.png', 'pic.png'], properties: {}, tags: [], links: [], embeds: [], hasCode: false, reader: 3 });
	});

	test("a block that isn't YAML", () => {
		const text = '---\nprivate: true\na: 1\na: 2\ncover: "[[cat.png|20]]"\nmore: my dog.png # one\nlist:\n  - ![](c%20d.png)\n  - "e.png"\nf: { g: [h.png, "i.png"] }\nn: j.pngs\n';
		expect(shows(`${text}---\n${body}`)).toEqual(['b.png', ...doubted('c d.png', 'c%20d.png', 'cat.png', 'e.png', 'h.png', 'i.png', 'my dog.png')]);
		expect(embeds(`${text}---\n${body}`)).toEqual(['pic.png']);
		expect(shows(text)).toEqual(doubted('c%20d.png', 'cat.png', 'e.png', 'h.png', 'i.png', 'my dog.png'));
		expect(shows('---\na: 1\na: 2\ncover: "\\x63at.png"\n---\n')).toContain(SHOWS_ANY);
		expect(shows('---\na: 1\na: 2\ncover: my\n  cat.png\n---\n')).toContain(SHOWS_ANY);
	});

	test('a link or a tag that is too long to read', () => {
		const long = 'a'.repeat(5000);
		expect(shows(`![[a.png]] [[${long}]] ${body}`)).toEqual(['a.png', 'b.png', 'pic.png']);
		expect(shows(`#${long} ${body}`)).toEqual(['b.png', 'pic.png']);
		expect(shows(`![[${long}]] ${body}`)).toEqual([SHOWS_ANY, 'b.png', 'pic.png']);
		expect(embeds(`[[${long}]] ${body}`)).toBeUndefined();
		// (What looks like code until the note ends, as nothing closes it.)
		expect(shows(`\`![[${long}]] ![[a.png]]`)).toEqual([SHOWS_ANY, 'a.png']);
	});

	test('a block that is too large to read, closed or not', () => {
		const large = `---\npaper: "![[Plan.pdf]]"\nnotes: ${'word '.repeat(14_000)}\ncover: "![[cat.png]]"\nprivate: true\n`;
		expect(shows(`${large}---\n${body}`)).toEqual([SHOWS_ANY, 'Plan.pdf', 'b.png', 'cat.png', 'pic.png']);
		expect(shows(`${large}${body}`)).toEqual([SHOWS_ANY, 'Plan.pdf', 'b.png', 'cat.png', 'pic.png']);
		const alias = `---\na: &a [${'1,'.repeat(200)}]\n${Array.from({ length: 200 }, (_, i) => `k${i}: [${'*a,'.repeat(100)}]`).join('\n')}\n---\n${body}`;
		expect(shows(alias)).toEqual([SHOWS_ANY, 'b.png', 'pic.png']);
	});
});

test('past the most that is listed, it says so', () => {
	const many = Array.from({ length: 3000 }, (_, i) => ({ type: 'image', src: `Attach/${'long '.repeat(20)}${i}.png` }));
	const list = shows(drawing(...many));
	expect(list).toContain(SHOWS_ANY);
	expect(list.length).toBeGreaterThan(2000);
	expect(list.join('').length).toBeLessThan(300_000);
	expect(shows(drawing(...many.slice(0, 2000)))).toHaveLength(2000);
});

test("the lists of a note's pieces as one", () => {
	expect(joinShows([['a.png', 'b.png|?'], ['b.png', 'c.png|?', 'a.png|?'], []], new Set(['c.png']))).toEqual(['a.png', 'b.png']);
	expect(joinShows([['a.png'], [SHOWS_ANY, 'b.png|?']], new Set(['a.png']))).toEqual(['b.png|?', SHOWS_ANY]);
	expect(joinShows([['a.png'], []], new Set(['a.png']))).toBeUndefined();
	expect(['a.png', 'b.png|?'].map((name) => [withoutDoubt(name), isInDoubt(name)])).toEqual([['a.png', false], ['b.png', true]]);
});
