import { describe, expect, test } from 'bun:test';
import { readFacts } from './index';

const f = (text: string, path = 'n.md') => {
	const r = readFacts(path, text);
	if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r.error)}`);
	return r.value;
};
const tags = (text: string) => f(text).tags;
const links = (text: string) => f(text).links;
const embeds = (text: string) => f(text).embeds;

describe('tags', () => {
	test('inline tags follow Obsidian rules', () => {
		expect(tags('#one two #two/sub-x_y\n#three. (#no) a#no #123 #123a #_')).toEqual(['one', 'two/sub-x_y', 'three', '123a', '_']);
		expect(tags('# Heading\n## Sub\n##notag')).toEqual([]);
		expect(tags('\\#escaped #real')).toEqual(['real']);
		expect(tags('#Tag #tag #TAG')).toEqual(['Tag']);
		expect(tags('#été #日本 #𠀀x')).toEqual(['été', '日本', '𠀀x']);
		expect(tags('tab\t#t1 and end #t2')).toEqual(['t1', 't2']);
	});

	test('nothing counts inside code, comments or maths', () => {
		expect(tags('```\n#a\n```\n#ok1')).toEqual(['ok1']);
		expect(tags('~~~~md\n#a\n~~~\n#b\n~~~~\n#ok2')).toEqual(['ok2']);
		expect(tags('````\n```\n#a\n```\n#b\n````\n#ok3')).toEqual(['ok3']);
		expect(tags('  ```\n#a\n  ```\n#ok')).toEqual(['ok']);
		expect(tags('`#a` ``b ` #c`` #ok')).toEqual(['ok']);
		expect(tags('`multi\n#a line` #ok')).toEqual(['ok']);
		expect(tags('%% #a %% #ok %%\n#b\n%%\n#ok2')).toEqual(['ok', 'ok2']);
		expect(tags('<!-- #a\n#b --> #ok')).toEqual(['ok']);
		expect(tags('$$\n#a\n$$\n#ok $#b$ $$#c$$')).toEqual(['ok']);
		expect(tags('%%\n#a\n```\n%%\n#ok')).toEqual(['ok']);
	});

	test('unclosed inline code or maths is plain text', () => {
		expect(tags('a `b #t1\n\n#t2')).toEqual(['t1', 't2']);
		expect(tags('costs $5 and $10 #t')).toEqual(['t']);
		expect(tags('$x$5 #in $ #out')).toEqual(['in', 'out']);
		expect(tags('$a$ #out $b #c$')).toEqual(['out']);
		expect(tags('`open #x')).toEqual(['x']);
		expect(tags('use `x #y\n```\n#incode\n```\n#after')).toEqual(['y', 'after']);
	});
});

describe('links and embeds', () => {
	test('wiki links', () => {
		expect(links('[[A]] [[B|alias]] [[C#Head]] [[D#^block|x]] [[#Self]] [[ E ]] [[F/G.md]]')).toEqual(['A', 'B', 'C', 'D', 'E', 'F/G.md']);
		expect(links('\\[[NotLink]] [[broken\n]]')).toEqual([]);
		expect(links('[[a]b]]')).toEqual(['a]b']);
	});

	test('embeds are not links', () => {
		const r = f('![[img.png]] ![[Note#H|300]] ![](pic%201.png) ![alt](./a.png "title") [[L]]');
		expect(r.embeds).toEqual(['img.png', 'Note', 'pic 1.png', './a.png']);
		expect(r.links).toEqual(['L']);
	});

	test('markdown links are decoded and lose fragments and titles', () => {
		expect(links('[a](My%20Note.md) [b](Note.md#h) [c](<With Space.md>) [d](x.md "T") [e](#local) [f]( spaced.md ) [g](a(b).md)')).toEqual([
			'My Note.md',
			'Note.md',
			'With Space.md',
			'x.md',
			'spaced.md',
			'a(b).md',
		]);
		expect(links('[a] (not) [b]\n(no) ](x)')).toEqual([]);
	});

	test('external targets are not recorded', () => {
		const r = f('[a](https://x.org) [b](mailto:a@b.c) [[http://y]] ![](data:image/png;base64,AAAA) [c](ftp://h/f) ![x](HTTPS://Y) [ok](ok.md)');
		expect(r.links).toEqual(['ok.md']);
		expect(r.embeds).toEqual([]);
	});

	test('obsidian:// links give the file', () => {
		expect(links('[o](obsidian://open?vault=V&file=Some%2FNote) [p](obsidian://open?vault=V) [[obsidian://open?file=W]]')).toEqual(['Some/Note', 'W']);
	});

	test('links inside code and comments are ignored', () => {
		expect(links('`[[a]]`\n```\n[[b]]\n```\n%%[[c]]%% <!-- [d](d.md) --> $[[e]]$ [[ok]]')).toEqual(['ok']);
		expect(embeds('`![[a]]` ![[ok]]')).toEqual(['ok']);
	});
});

describe('hasCode', () => {
	test('code fences and scripts', () => {
		expect(f('```dataviewjs\nx\n```').hasCode).toBe(true);
		expect(f('~~~ js-engine extra\nx\n~~~').hasCode).toBe(true);
		expect(f('```templater\nx').hasCode).toBe(true);
		expect(f('```DataviewJS').hasCode).toBe(true);
		expect(f('```js\nx\n```\n`dataviewjs`').hasCode).toBe(false);
		expect(f('%%\n```dataviewjs\n```\n%%').hasCode).toBe(false);
		expect(f('anything', 'scripts/x.js').hasCode).toBe(true);
	});
});

describe('other files', () => {
	test('canvas', () => {
		const canvas = JSON.stringify({
			nodes: [
				{ id: '1', type: 'file', file: 'Notes/A.md' },
				{ id: '2', type: 'text', text: '#tag [[B]] ![[c.png]] `#no`' },
				{ id: '3', type: 'link', url: 'https://x' },
				{ id: '4', type: 'group' },
			],
			edges: [],
		});
		expect(f(canvas, 'board.canvas')).toEqual({ properties: {}, tags: ['tag'], links: ['B'], embeds: ['Notes/A.md', 'c.png'], hasCode: false });
		expect(f('{}', 'x.canvas').embeds).toEqual([]);
		const bad = readFacts('x.canvas', '{"nodes": [');
		expect(bad.ok).toBe(false);
		if (!bad.ok) expect(bad.error.error).toBe('unknown');
		expect(readFacts('x.canvas', '[1]').ok).toBe(false);
	});

	test('other files have empty facts', () => {
		expect(f('#tag [[x]]', 'a.txt')).toEqual({ properties: {}, tags: [], links: [], embeds: [], hasCode: false });
		expect(f('---\na: 1\n---', 'a.png').properties).toEqual({});
		expect(f('#tag', 'A.MD').tags).toEqual(['tag']);
	});
});
