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
/** A drawing in a note: a whole element for each object, with an id and a box unless it says otherwise. */
const drawing = (...lines: unknown[]) =>
	`# Plan\n\n\`\`\`oxidian-drawing\n${lines.map((line, i) => (typeof line === 'string' ? line : JSON.stringify({ id: `e${i}`, x: 0, y: 0, w: 9, h: 9, ...(line as object) }))).join('\n')}\n\`\`\`\nAfter.\n`;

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
		expect(property('my%20cat.webp')).toEqual(['my cat.webp', 'my%20cat.webp|?']);
		expect(property('"[a cat](my%20cat.svg)"')).toEqual(['my cat.svg']);
		expect(property('["[[a.gif]]", b.avif, { more: "[[c.bmp]]" }]')).toEqual(['a.gif', 'b.avif', 'c.bmp|?']);
		expect(property('"a #1.png"')).toEqual(['a #1.png']);
		expect(property('"[a [small] cat](cat.png)"')).toEqual(['cat.png|?']);
	});

	test('a picture in a property that isn’t there for one is in doubt', () => {
		for (const name of ['Picture', 'IMAGE', 'covers', '"Banner "', 'photo', 'thumbnail', 'posters', 'avatar', 'logo', 'icon']) expect([name, shows(`---\n${name}: cat.png\n---\n`)]).toEqual([name, ['cat.png']]);
		for (const name of ['source', 'documents', 'aliases', 'pictured', 'cover image']) for (const value of ['cat.png', '"[[cat.png]]"', '["[](cat.png)"]', '{ cover: cat.png }']) expect([name, shows(`---\n${name}: ${value}\n---\n`)]).toEqual([name, doubted('cat.png')]);
		expect(shows('---\nmeta:\n  cover: cat.png\nsource: "![[dog.png]]"\ncover: see the.png\n---\n')).toEqual([...doubted('cat.png'), 'dog.png', 'see the.png']);
	});

	test('any embed that is written out', () => {
		expect(property('"see ![[Plan.pdf#page=2]] and ![](a%20b.canvas)"')).toEqual(['Plan.pdf', 'a b.canvas']);
		expect(property('"write `![[Plan.pdf]]`"')).toEqual(doubted('Plan.pdf'));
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
		expect(shows(drawing('{"type":"image","src":"Attach\\/caf\\u00e9 \\"1\\".png"}', '{"type":"image","\\u0073rc":"b\\\\c.png"}'))).toEqual(doubted('Attach/café "1".png', 'b\\c.png'));
		expect(shows(drawing('{"id":"a","type":"image","x":0,"y":0,"w":1,"h":1,"src":"Attach\\/caf\\u00e9 \\"1\\".png"}'))).toEqual(['Attach/café "1".png']);
	});

	test('an embed in a text, of any element and of a cell', () => {
		expect(shows(drawing({ type: 'rectangle', text: 'see ![[cat.png|100]]\nand ![](my%20dog.png) `![[code.png]]`' }))).toEqual(['cat.png', 'code.png|?', 'my dog.png']);
		for (const type of ['ellipse', 'diamond', 'text']) expect(shows(drawing({ type, text: '![[cat.png]]' }))).toEqual(['cat.png']);
		expect(shows(drawing({ type: 'arrow', points: [[0, 0], [1, 1]], text: '![[cat.png]]' }, { type: 'quote', link: '[[P.pdf]]', text: '![[dog.png]]' }))).toEqual(['cat.png', 'dog.png']);
		expect(shows('```oxidian-sheet\n{"type":"oxidian-sheet","version":1}\n{"sheet":"s","name":"Plan"}\n{"sheet":"s","cell":"B2","input":"![[cat.png]]"}\n{"sheet":"s","cell":"B3","input":"[[dog.png]]"}\n```')).toEqual(['cat.png']);
	});

	test('a region of a PDF, but not a quote from one', () => {
		const link = '[[Books/Paper.pdf#page=3&rect=1,2,3,4|p. 3]]';
		expect(shows(drawing({ type: 'pdf', link }))).toEqual(['Books/Paper.pdf']);
		expect(shows(drawing({ type: 'pdf', link: '[p. 3](My%20Paper.pdf#page=3)' }))).toEqual(['My Paper.pdf']);
		expect(shows(drawing({ type: 'pdf', link: '[\\[Draft\\] Plan, p. 2](%5BDraft%5D%20Plan.pdf#page=2)' }))).toEqual(['[Draft] Plan.pdf']);
		expect(shows(drawing({ type: 'pdf', link: '[a \\[b, p. 2](Plan.pdf#page=2)' }, { type: 'pdf', link: '[[Other.pdf]] [[Paper.pdf]]' }))).toEqual(['Other.pdf|?', 'Plan.pdf']);
		expect(shows(drawing({ type: 'quote', text: 'words', link }))).toEqual([]);
		expect(shows(drawing({ link, at: { type: 'x' }, type: 'quote' }))).toEqual([]);
		expect(shows('```oxidian-sheet\n{"sheet":"s","name":"Plan"}\n{"pdfPart":"p","on":"s","anchor":{},"link":"[[Paper.pdf#page=1]]"}\n{"sheet":"s","cell":"A1","input":"words","source":"[[Other.pdf#page=1]]"}\n```')).toEqual(['Paper.pdf']);
	});

	test('what may only be named is in doubt: by an element of another kind, or in a block that is text to the note', () => {
		expect(shows(drawing({ type: 'later', link: '[[Paper.pdf]]' }, { type: 'later', picture: 'cat.png' }))).toEqual(doubted('Paper.pdf', 'cat.png'));
		expect(shows(drawing({ link: '[[Paper.pdf]]' }, { type: 'pdf', link: '[[Paper.pdf]]' }))).toEqual(['Paper.pdf']);
		for (const type of ['frame', 'icon', 'chart', 'plot', 'stroke', 'comment', 'piece', 'rectangle']) expect([type, shows(drawing({ type, src: 'cat.png' }))]).toEqual([type, doubted('cat.png')]);
		for (const type of ['frame', 'image', 'embed', 'icon', 'chart', 'pdf', 'line']) expect([type, shows(drawing({ type, text: '![[cat.png]]' }))]).toEqual([type, doubted('cat.png')]);
		const block = drawing({ type: 'image', src: 'cat.png' });
		expect(shows(`\`\`\`\`md\n${block}\`\`\`\`\n`)).toEqual(doubted('cat.png'));
		expect(shows(`%%\n${block}%%\n`)).toEqual(doubted('cat.png'));
		expect(shows(`<!--\n${block}-->\n`)).toEqual(doubted('cat.png'));
		expect(shows(`\`\`\`\`md\n${block}\`\`\`\`\n${block}`)).toEqual(['cat.png']);
		expect(shows(`\`\`\`md\n<!-- oxidian-comments\n{"text":"![[cat.png]]"}\n-->\n`)).toEqual(doubted('cat.png'));
		expect(shows(`> [!note]\n${block.replace(/^/gm, '> ')}`)).toEqual(['cat.png']);
	});

	test("a line that isn't whole is in doubt, and a block that never closes is read to the end", () => {
		const lines = ['{"type":"image","src":"a.png","x":1', '"type":"image","src":"b.png"}', '{"type":"quote","link":"[[Paper.pdf]]"', '{"type":"pdf","link":"[[R.pdf]]"', '{"text":"a","src":"c.png'];
		expect(shows(drawing(...lines, { type: 'image', src: 'd.png' }))).toEqual([...doubted('R.pdf', 'a.png', 'b.png', 'c.png'), 'd.png']);
		for (const lacks of ['id', 'x', 'h']) expect([lacks, shows(drawing({ type: 'image', src: 'a.png', [lacks]: undefined }))]).toEqual([lacks, doubted('a.png')]);
		expect(shows(drawing({ type: 'image', src: 'a.png' }).replace(/\n```\nAfter\.\n$/, ''))).toEqual(['a.png']);
		const element = (src: string) => JSON.stringify({ id: src, type: 'image', x: 0, y: 0, w: 1, h: 1, src });
		expect(shows(`text\n\n> - ~~~~ oxidian-drawing wide\n> ${element('a.png')}\n> ~~~\n> ${element('b.png')}\n> ~~~~ \n> ${element('c.png')}`)).toEqual(['a.png', 'b.png']);
	});

	test('a second line for one thing is in doubt', () => {
		expect(shows(drawing({ id: 'a', type: 'rectangle' }, { id: 'a', type: 'image', src: 'cat.png' }, { type: 'image', src: 'dog.png' }))).toEqual([...doubted('cat.png'), 'dog.png']);
		const sheet = (...lines: string[]) => shows(['```oxidian-sheet', '{"sheet":"s","name":"Plan"}', ...lines, '```'].join('\n'));
		expect(sheet('{"sheet":"s","cell":"B2","input":"x"}', '{"sheet":"s","cell":"$b$2","input":"![[cat.png]]"}')).toEqual(doubted('cat.png'));
		expect(sheet('{"sheet":"t","cell":"B2","input":"![[cat.png]]"}', '{"sheet":"s","cell":"B2","input":"=\\"![[dog.png]]\\""}')).toEqual(doubted('cat.png', 'dog.png'));
		expect(sheet('{"sheet":"s","cell":"B2","input":"![[cat.png]]"}', '{"sheet":"s","cell":"B3","input":"![[dog.png]]"}')).toEqual(['cat.png', 'dog.png']);
		expect(shows(drawing(...Array.from({ length: 2100 }, () => ({ type: 'text' })), { type: 'image', src: 'cat.png' }))).toEqual(doubted('cat.png'));
		expect(shows(drawing(...Array.from({ length: 2100 }, () => ({ type: 'stroke', points: Array(20).fill([1, 1]) })).map((line, i) => `{"id":"s${i}",${JSON.stringify(line).slice(1)}`), { type: 'image', src: 'cat.png' }))).toEqual(['cat.png']);
	});

	test('a whole drawing on one line, and the notes beside a PDF', () => {
		const image = { id: 'a', type: 'image', x: 0, y: 0, w: 1, h: 1, src: 'cat.png' };
		expect(shows(drawing(JSON.stringify({ version: 1, elements: [image] }), JSON.stringify({ version: 1, elements: [{ ...image, id: 'b', src: 'dog.png' }] })))).toEqual(['cat.png', 'dog.png|?']);
		const beside = (line: object) => shows(`\`\`\`oxidian-pdf\n{"version":1}\n${JSON.stringify(line)}\n\`\`\``);
		expect(beside({ ...image, page: 2, map: 0 })).toEqual(['cat.png']);
		for (const other of [{}, { page: 2 }, { page: 0, map: 0 }, { page: 2, map: 0, unplaced: 'gone' }]) expect(beside({ ...image, ...other })).toEqual(doubted('cat.png'));
		expect(beside({ ...image, page: 1, map: 0, type: 'quote', link: '[[P.pdf]]', text: '![[dog.png]]' })).toEqual(doubted('cat.png', 'dog.png'));
		for (const other of ['plot', 'chart', 'drawings', 'drawing`']) expect(shows(drawing(image).replace('oxidian-drawing', `oxidian-${other}`))).toEqual(doubted('cat.png'));
	});

	// (mutant: read as any other line, which the plugin doesn't) The notes beside a PDF are read however deep they go, there too.
	test('a line nested too deep to be written again is left alone, as half a line is', () => {
		const more = (steps: number) => `,"more":${'['.repeat(steps)}${']'.repeat(steps)}`;
		const image = (id: string, src: string) => `{"id":"${id}","type":"image","x":0,"y":0,"w":1,"h":1,"page":1,"map":0,"src":"${src}"`;
		const [cat, dog] = [image('a', 'cat.png'), `${image('a', 'dog.png')}}`];
		for (const end of ['', `${more(2000)}}`]) {
			expect(shows(drawing(cat + end, dog))).toEqual([...doubted('cat.png'), 'dog.png']);
			// The drawing's own line, with the elements in it; the next one that can be read is its own then.
			expect(shows(drawing(`{"version":1,"elements":[${cat}}]${end}`, `{"version":1,"elements":[${dog}]}`))).toEqual([...doubted('cat.png'), 'dog.png']);
		}
		// In a sheet: a cell, and a tab, whose cells aren't there without it.
		const sheet = (tab: string, cell: string) => shows(`\`\`\`oxidian-sheet\n{"type":"oxidian-sheet","version":1}\n{"sheet":"s1","name":"One"${tab}}\n{"sheet":"s1","cell":"A1","input":"![[cat.png]]"${cell}}\n\`\`\`\n`);
		expect([sheet('', ''), sheet('', more(1400)), sheet('', more(2000)), sheet(more(2000), '')]).toEqual([['cat.png'], ['cat.png'], doubted('cat.png'), doubted('cat.png')]);
		expect(shows(drawing(`${cat}${more(1400)}}`))).toEqual(['cat.png']);
		expect(shows(drawing(`${cat}${more(2000)}}`).replace('oxidian-drawing', 'oxidian-pdf'))).toEqual(['cat.png']);
	});

	test('a fence that isn’t at its line’s start, or is a sample itself', () => {
		const block = drawing({ type: 'image', src: 'cat.png' });
		const each = (lead: string, first = lead) => shows(block.replace(/^(?=[`{])/gm, lead).replace(lead, first));
		for (const [lead, first] of [['  '], ['> '], ['>> '], ['>   > '], ['  ', '- '], ['   ', '1. ']] as [string, string?][]) expect([lead, each(lead, first)]).toEqual([lead, ['cat.png']]);
		for (const lead of ['    ', 'x ', '| ', '>     ']) expect([lead, each(lead)]).toEqual([lead, doubted('cat.png')]);
		expect(shows(`> \`\`\`\`md\n${block.replace(/^/gm, '> ')}> \`\`\`\`\n`)).toEqual(doubted('cat.png'));
		expect(shows(`- ~~~~\n${block.replace(/^/gm, '  ')}  ~~~~\n`)).toEqual(doubted('cat.png'));
		// The sample is over: with its closing fence, or with the quote. And a line of code is no fence.
		for (const before of ['> ````md\n> x\n> ````\n', '> ````md\n> x\n> ````\n> ', '> ````md\n> x\n', '> ```a``` b\n']) expect([before, shows(before + (before.endsWith("> ") ? block.replace(/\n(?=.)/g, "\n> ") : block))]).toEqual([before, ['cat.png']]);
		// The quote is over before the block is.
		expect(shows('> ```oxidian-drawing\n\n{"id":"a","type":"image","x":0,"y":0,"w":1,"h":1,"src":"cat.png"}\n')).toEqual(doubted('cat.png'));
		expect(shows('It begins with ```oxidian-drawing and has lines like {"src":"cat.png"}.\n')).toEqual(doubted('cat.png'));
	});

	test('a comment', () => {
		const message = (text: string, id = 'm') => `{"id":"${id}","type":"message","by":"a","name":"A","at":"x","thread":"t","text":${JSON.stringify(text).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')}}`;
		const section = (...texts: string[]) => `Text.\n\n<!-- oxidian-comments\n${texts.map((text) => message(text)).join('\n')}\n-->\n{"src":"after.png"}`;
		expect(shows(section('look: ![[cat.png|50]] <b>'))).toEqual(['cat.png']);
		// Which of two for one message is shown isn't told here; and one that never closes is no section.
		expect(shows(section('![[cat.png]]', 'x'))).toEqual(doubted('cat.png'));
		expect(shows(section('x', '![[cat.png]]'))).toEqual(doubted('cat.png'));
		expect(shows(section('![[cat.png]]').replace('-->', ''))).toEqual(doubted('after.png', 'cat.png'));
		expect(shows(section('![[cat.png]]').replace('<!--', '> <!--'))).toEqual(doubted('cat.png'));
		expect(shows(section('![[cat.png]]').replace('"thread":"t",', ''))).toEqual(doubted('cat.png'));
		expect(shows(section('`![[cat.png]]`'))).toEqual(doubted('cat.png'));
		expect(shows(section('look: [[cat.png]]'))).toEqual([]);
	});

	test('a value that is too long to read', () => {
		expect(shows(drawing({ type: 'embed', src: 'a'.repeat(5000) }))).toContain(SHOWS_ANY);
		expect(shows(drawing({ type: 'pdf', link: `[[${'a'.repeat(5000)}.pdf]]` }))).toContain(SHOWS_ANY);
		expect(shows(drawing({ type: 'rectangle', text: `${'words '.repeat(1000)}![[cat.png]]` }))).toEqual(['cat.png']);
	});
});

test('in a table a `|` is written `\\|`: neither is part of the name', () => {
	const read = readFacts('n.md', '| a | b |\n| - | - |\n| ![[pic.png\\|100]] | [[Note\\|words]] ![[a.png#x\\|1]] |\n');
	expect(read.ok && read.value).toMatchObject({ embeds: ['pic.png', 'a.png'], links: ['Note'] });
});

test("an Excalidraw note's list of files", () => {
	const note = (property: string) => `---\n${property}\ntags: [excalidraw]\n---\n\n# Excalidraw Data\n\n## Text Elements\nsee [[other.png]] ^a1\n\n## Embedded Files\n0a1b: [[Attach/cat.png]]\n0a1c: [[Paper.pdf#page=1|x]]\n0a1d: [[Meeting]]\n0a1e: [[Meeting.md]]\n\n%%\n## Drawing\n\`\`\`compressed-json\nN4KAk [[later.png]]\n\`\`\`\n%%`;
	expect(shows(note('excalidraw-plugin: parsed'))).toEqual(doubted('Attach/cat.png', 'Paper.pdf'));
	expect(shows(note('Excalidraw-Plugin: raw'))).toEqual(doubted('Attach/cat.png', 'Paper.pdf'));
	expect(shows(note('excalidraw-plugin: parsed\nexcalidraw-plugin: parsed'))).toEqual(doubted('Attach/cat.png', 'Paper.pdf'));
	expect(shows(note('plugin: none'))).toEqual([]);
});

test('a canvas: the picture behind a group, and what its texts show', () => {
	const canvas = { nodes: [{ type: 'group', background: 'Attach/cat.png' }, { type: 'file', file: 'a.png' }, { type: 'text', text: drawing({ type: 'image', src: 'b.png' }) }] };
	expect(shows(JSON.stringify(canvas), 'b.canvas')).toEqual(['Attach/cat.png|?', 'b.png']);
	expect(shows('{"nodes":[', 'b.canvas')).toEqual([SHOWS_ANY]);
	expect(shows('x'.repeat(CANVAS_MAX + 1), 'b.canvas')).toEqual([SHOWS_ANY]);
	canvas.nodes.push({ type: 'text', text: `[[${'a'.repeat(5000)}` }, { type: 'file', file: 'c.png' });
	expect(shows(JSON.stringify(canvas), 'b.canvas')).toEqual(['Attach/cat.png|?', 'a.png', 'b.png', 'c.png']);
});

describe("notes that can't be read list what they show all the same", () => {
	const body = 'text ![[pic.png]]\n```oxidian-drawing\n{"id":"b","type":"image","x":0,"y":0,"w":1,"h":1,"src":"b.png"}\n```\n';

	test('a property that Obsidian keeps no metadata for', () => {
		const read = readFacts('n.md', `---\nprivate: true\nsee: "[x]()"\ncover: cat.png\n---\n${body}`);
		expect(storedFacts(read)).toEqual({ error: 'frontmatter', saysPrivate: true, shows: ['cat.png', 'b.png', 'pic.png'], inText: { tags: [], links: [], embeds: ['pic.png'] }, properties: {}, tags: [], links: [], embeds: [], hasCode: false, reader: 3 });
	});

	test("a block that isn't YAML", () => {
		const text = '---\nprivate: true\na: 1\na: 2\ncover: "[[cat.png|20]]"\nmore: my dog.png # one\nlist:\n  - ![](c%20d.png)\n  - "e.png"\nf: { g: [h.png, "i.png"] }\nn: j.pngs\n';
		expect(shows(`${text}---\n${body}`)).toEqual(['b.png', ...doubted('c d.png', 'c%20d.png', 'cat.png', 'e.png', 'h.png', 'i.png', 'my dog.png')]);
		expect(embeds(`${text}---\n${body}`)).toEqual(['pic.png']);
		expect(shows(text)).toEqual(doubted('c%20d.png', 'cat.png', 'e.png', 'h.png', 'i.png', 'my dog.png'));
		expect(shows('---\na: 1\na: 2\ncover: "\\x63at.png"\n---\n')).toContain(SHOWS_ANY);
		expect(shows('---\na: 1\na: 2\ncover: my\n  cat.png\n---\n')).toContain(SHOWS_ANY);
	});

	test("a picture's name in such a block, whatever is in it or around it", () => {
		const named = (line: string) => shows(`---\na: 1\na: 2\n${line}\n---\n`);
		for (const name of ['cat (1).png', 'a, b.png', "it's.png", 'a - b.png', '(1).png', '[Draft] a.png', 'a #1.png', 'Pics/a {b}.png'])
			for (const line of [`cover: ${name}`, `cover: "${name}"`, `cover: '${name}'`, `cover: "[[${name}|200]]"`, `cover: ${name} # it`, `- ${name}`, `a: [x, "${name}"]`, `cover: ![](<${name}>)`])
				expect([line, named(line)]).toEqual([line, expect.arrayContaining([expect.stringMatching(new RegExp(`(^|<)${name.replace(/[^\w ]/g, '\\$&')}\\|\\?$`))])]);
		expect(named('cover: https://example.com/cat.png')).toEqual([]);
		expect(named(`cover: ${'(x '.repeat(30)}a.png`)).toEqual([SHOWS_ANY]);
		expect(named(`cover: ${'a.png '.repeat(200)}`)).toContain(SHOWS_ANY);
	});

	test('a link or a tag that is too long to read', () => {
		const long = 'a'.repeat(5000);
		expect(shows(`![[a.png]] [[${long}]] ${body}`)).toEqual(['a.png', 'b.png', 'pic.png']);
		expect(shows(`#${long} ${body}`)).toEqual(['b.png', 'pic.png']);
		expect(shows(`![[${long}]] ${body}`)).toEqual(['b.png', 'pic.png', SHOWS_ANY]);
		expect(embeds(`[[${long}]] ${body}`)).toBeUndefined();
		// (What looks like code until the note ends, as nothing closes it.)
		expect(shows(`\`![[${long}]] ![[a.png]]`)).toEqual(['a.png', SHOWS_ANY]);
	});

	test('a block that is too large to read, closed or not', () => {
		const large = `---\npaper: "![[Plan.pdf]]"\nnotes: ${'word '.repeat(14_000)}\ncover: "![[cat.png]]"\nprivate: true\n`;
		expect(shows(`${large}---\n${body}`)).toEqual(['Plan.pdf|?', 'b.png', 'cat.png|?', 'pic.png', SHOWS_ANY]);
		expect(shows(`${large}${body}`)).toEqual(['Plan.pdf|?', 'b.png|?', 'cat.png|?', 'pic.png|?', SHOWS_ANY]);
		const alias = `---\na: &a [${'1,'.repeat(200)}]\n${Array.from({ length: 200 }, (_, i) => `k${i}: [${'*a,'.repeat(100)}]`).join('\n')}\n---\n${body}`;
		expect(shows(alias)).toEqual(['b.png', 'pic.png', SHOWS_ANY]);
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

test('what no reader takes for an embed names its file in doubt', () => {
	for (const text of ['![a [b] c](cat.png)', '![a\nb](cat.png)', '![a [b](c.md) d](<cat.png>)', '![x](cat.png (A cat))', '![the cat][it]\n\n[it]: cat.png "A cat"', '![it]\n[it]: <cat.png>', '$photo = cat.png\n\n{{$photo|100}}', '$my.photo = "[[cat.png]]"'.replaceAll('"', '')]) {
		expect([text, shows(text)]).toEqual([text, doubted('cat.png')]);
	}
	for (const text of ['![a [b] c]\n\n(cat.png)', '![a\n\nb](cat.png)', '[a [b] c](cat.png)', '```sh\n$photo = cat.png\n```', '[^1]: cat.png', 'costs $5 = cat.png', '[it]: Meeting', '![a \\[b](cat.png)', '`![a [b] c](cat.png)`', '`` ` ![a [b] c](cat.png) ``']) expect([text, shows(text)]).toEqual([text, []]);
	expect(embeds('![a [b] c](cat.png) ![d](dog.png)')).toEqual(['dog.png']);
});

test('embeds behind a block of code in a list are in doubt, as the note is read', () => {
	for (const lead of ['- ', '1. ', '> - ']) {
		const code = `${lead}~~~js\nx ![[in.png]]\n~~~\n`.replace(/\n(?=.)/g, `\n${lead.replace(/[^>]/g, ' ')}`);
		expect([lead, shows(`${code}\n![[cat.png]] and \`![[dog.png]]\`\n`).filter((name) => !name.startsWith('dog'))]).toEqual([lead, lead.includes('>') ? [] : doubted('cat.png')]);
	}
	expect(shows('```js\n![[in.png]]\n```\n![[cat.png]]')).toEqual([]);
});

test('no link says that files couldn’t be told', () => {
	for (const text of ['![[*]]', '![[|*]]', '![](%7C*)', '![a [b]](%7C*)', `![[*${'|?'}]]`]) expect([text, shows(text)]).toEqual([text, []]);
	expect(shows(drawing({ type: 'embed', src: '|*' }, { type: 'embed', src: '*' }))).toEqual(['*']);
});

test("the lists of a note's pieces as one", () => {
	expect(joinShows([['a.png', 'b.png|?'], ['b.png', 'c.png|?', 'a.png|?'], []], new Set(['c.png']))).toEqual(['a.png', 'b.png']);
	expect(joinShows([['a.png'], [SHOWS_ANY, 'b.png|?']], new Set(['a.png']))).toEqual(['b.png|?', SHOWS_ANY]);
	expect(joinShows([['a.png'], []], new Set(['a.png']))).toBeUndefined();
	expect(['a.png', 'b.png|?'].map((name) => [withoutDoubt(name), isInDoubt(name)])).toEqual([['a.png', false], ['b.png', true]]);
});
