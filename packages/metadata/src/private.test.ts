import { describe, expect, test } from 'bun:test';
import { createFactsReader, isPrivate, readFacts, readYaml, type ParserState } from './index';
import { ENTRY_MAX, linesSayPrivate, YAML_MAX } from './private';
import { FM_SIZE_MAX } from './state';

/** What a whole note's facts say of it: Private by its properties, or by a line of a block that couldn't be read. */
function says(note: string): 'private' | 'unread, says private' | 'unread' | 'open' {
	const read = readFacts('n.md', note);
	if (read.ok) return isPrivate(read.value.properties) ? 'private' : 'open';
	return read.error.saysPrivate ? 'unread, says private' : 'unread';
}
const block = (lines: string) => says(`---\n${lines}\n---\nbody\n`);

describe('a block YAML can’t read is Private when a line in it says so', () => {
	const PRIVATE: [string, string][] = [
		['the same line twice', 'private: true\nprivate: true'],
		['twice, the last not', 'Private: true\nPrivate: false'],
		['twice, the first not', 'Private: false\nPrivate: true'],
		['another property twice', 'status: a\nstatus: b\nPRIVATE: Yes'],
		['a bracket that never closes, above', 'list: [a, b\nprivate: true'],
		['a bracket that never closes, below', 'private: true\nlist: [a, b'],
		['a quote that never closes, above', 'title: "a\nprivate: 1'],
		['a template that isn’t YAML', '<% tp.file.title %>\nprivate: true'],
		['a comment after the value', 'a: 1\na: 2\nprivate: yes # no'],
		['quoted key and value', `a: 1\na: 2\n"private": '1'`],
		['a value on the next line', 'a: 1\na: 2\nprivate:\n  true'],
		['a value on the next line, not indented', 'private:\ntrue'],
		['a value in a block of text', 'a: 1\na: 2\nprivate: |\n  yes'],
		['a tag before the value', 'a: 1\na: 2\nprivate: !!bool "true"'],
		['a value named elsewhere', 'a: &x true\na: 2\nprivate: *x'],
		['an escaped key', 'a: 1\na: 2\n"\\x70rivate": true'],
		['a key on its own', 'a: 1\na: 2\n? private\n: true'],
		['a map in braces', '{a: 1, a: 2, private: true}'],
		['a map in braces that never closes', '{private: true, a: 1'],
		['no space after the colon', 'private:true'],
		['a value whose quote never closes', 'private: "true'],
		['a value with a second colon', 'private: true: x'],
		['a line out of step', 'status: open\n private: true'],
		['a tab before it', 'status: open\n\tprivate: true'],
		['a whole block that is indented', '  a: 1\n  a: 2\n  private: true'],
		['the only item of a list', '- private: true'],
		['after an empty line and a comment', 'a: 1\na: 2\n\n# private: no\n\nprivate: true'],
		['a text Obsidian’s reader throws on', 'private: true\nsee: "[x]()"'],
		['a key named elsewhere', 'a: &k private\na: 2\n*k : true'],
		['a key named elsewhere, on its own', 'a: &k "Private"\na: 2\n? *k\n: yes'],
		['a key named elsewhere, in braces', '{a: &k private, *k : true, a: 2}'],
		['a key named by an escape', 'a: &k "\\x70rivate"\na: 2\n*k : true'],
		['an escaped key, in braces', '{"\\x70rivate": true, a: 1, a: 2}'],
		['a longer escape, in braces', '{"\\U00000070riv\\u0061te": true, a: 1, a: 2}'],
		['an escaped value, in braces', '{private: "tr\\u0075e", a: 1, a: 2}'],
		['a key over two lines', 'a: 1\na: 2\n? "pri\\\n  vate"\n: true'],
		['a key over two lines, in braces', '{"pri\\\n  vate": true, a: 1, a: 2}'],
		['braces over some lines', '{a: 1,\nprivate: true,\na: 2}'],
		['braces over some lines, the last of them', '{a: 1,\na: 2,\nprivate: true}'],
		['braces over some lines, the value on the next', '{a: 1,\nprivate:\n  true,\na: 2}'],
		['braces over some lines, behind another on its line', '{\na: {b: "c"}, "private": true, a: 2\n}'],
		['the same with a comma behind it', '{\na: 1, private: true, b,\na: 2\n}'],
		['a list below it that lost its name', 'a: 1\na: 2\nprivate: true\n  - work'],
		['two properties on one line', 'a: 1 private: true'],
		['in doubt: a line of its own in another property', 'a: {b: 1,\n  private: true,'],
		['in doubt: a line inside another text', 'a: 1\na: 2\nnote: "x\nprivate: true\ny"'],
	];
	for (const [name, lines] of PRIVATE) test(name, () => expect(block(lines)).toBe('unread, says private'));

	const UNREAD: [string, string][] = [
		['no such line', 'status: a\nstatus: b'],
		['not Private, twice', 'private: false\nprivate: no'],
		['only its comment says otherwise', 'a: 1\na: 2\nprivate: no # yes'],
		['a comment', 'a: 1\na: 2\n# private: true'],
		['empty', 'private:\nprivate: ""'],
		['another word', 'a: 1\na: 2\nprivate: true story'],
		['another key', 'a: 1\na: 2\nprivately: true\nnot-private: yes\nnot private: 1'],
		['a property inside another', 'a: 1\na: 2\nmeta:\n  private: true'],
		['a property inside another, in braces', 'a: 1\na: 2\nmeta: {private: true}'],
		['a block of text', 'a: 1\na: 2\nnote: |\n  private: true\n  yes'],
		['a list', 'a: 1\na: 2\nprivate:\n  - true'],
		['a list on its line', 'a: 1\na: 2\nprivate: [true, no]'],
		['a key named elsewhere that is another', 'a: &k status\na: 2\n*k : true'],
		['bold text', 'a: 1\na: 2\n**Time** : 1'],
		['an alias that names nothing', 'a: [private,\n  *x : true'],
		['a property inside another, before its brackets close', 'about: {private: true, of: ['],
		['a property inside another in a list', 'about: [a, {"private": true}, '],
		['another property’s text, before its quotes close', 'title: "Private: yes'],
		['another property’s text and more', "title: 'Private: yes' it's: 1"],
		['a comment behind another property', 'title: a: b # private: yes'],
	];
	for (const [name, lines] of UNREAD) test(`and not otherwise: ${name}`, () => expect(block(lines)).toBe('unread'));

	test('line breaks of every kind, and a BOM', () => {
		for (const br of ['\n', '\r\n', '\r'])
			for (const bom of ['', '\uFEFF']) expect(says(bom + ['---', 'status: a', 'status: b', 'private: true', '---', ''].join(br))).toBe('unread, says private');
	});
});

test('a block that can be read goes by its properties alone', () => {
	expect(block('note: "x\n  private: true\n  y"')).toBe('open');
	expect(block('meta:\n  private: true')).toBe('open');
	expect(block('private: true')).toBe('private');
});

test('a block no line closes: no block, unless a line in it says Private', () => {
	expect(says('---\nstatus: open\n\nbody\n')).toBe('open');
	expect(says('---\nprivate: no\n\nbody\n')).toBe('open');
	expect(says('---\nstatus: open\nprivate: true\n\nbody #t\n')).toBe('unread, says private');
	expect(says('---\nprivate: true')).toBe('unread, says private');
});

test('what a property says by itself, it says in a block that can’t be read', () => {
	const KEYS = ['private', 'Private', '"private"', "'PRIVATE'", 'privat', 'private ', '? private\n', '!!str private', '"priv\\u0061te"'];
	const VALUES = ['true', 'True', 'tRUE', 'yes', '"yes"', "' true '", '1', '1.0', '0x1', '+1', '01', '"1"', '2', 'no', 'false', '~', '', 'on', 'true # x', 'no # true', '\n  true', '\n  yes # x', '|\n  true', '>-\n  1', '[true]', '{a: true}', '!!str true', '&a true', '"tr\\u0075e"', 'true story'];
	let told = 0;
	for (const key of KEYS)
		for (const value of VALUES) {
			const line = `${key}: ${value}`;
			const alone = readYaml(line);
			if (!alone.ok) continue;
			const isSo = isPrivate(alone.value as Record<string, unknown>);
			expect([line, linesSayPrivate(`a: 1\na: 2\n${line}\nb: 1`)]).toEqual([line, isSo]);
			if (isSo) told++;
		}
	expect(told).toBeGreaterThan(80);
});

describe('what is Private while it can be read stays so when it can’t', () => {
	const isSo = (text: string) => {
		const read = readYaml(text);
		return read.ok && !!read.value && typeof read.value === 'object' && !Array.isArray(read.value) && isPrivate(read.value as Record<string, unknown>);
	};
	/** Every text made of one of each. */
	const each = (...of: string[][]) => of.reduce<string[]>((made, next) => made.flatMap((before) => next.map((one) => before + one)), ['']);
	const KEYS = ['private', '"Private"', "'private'", '"\\x70rivate"', '"pri\\\n vate"', '? private', '? "priv\\\n  ate"', '!!str private', '&b private', '*k ', '? *k'];
	const VALUES = ['true', ' yes', '"true"', "'1'", ' "tr\\u0075e"', ' !!str true', ' &c true', ' *t', '\n true', '\n\n  # so\n  true'];

	test('in braces, wherever the lines break', () => {
		let told = 0;
		const missed: string[] = [];
		for (const text of each(['{', '{\n'], ['a: {x: [&k private, "b"]}, t: &t true'], [', ', ',\n'], KEYS, [':', ' :', ' # why\n :'], VALUES, ['}', ', b: "c"}', ',\nb: c}'])) {
			if (!isSo(text)) continue;
			told++;
			missed.push(...[text.replace('{', '{z: 1, z: 2, '), text.replace(/\}$/, ', a: 2}'), text.replace(/\}$/, '\n')].filter((broken) => !linesSayPrivate(broken)));
		}
		expect(missed).toEqual([]);
		expect(told).toBeGreaterThan(500);
	});

	test('in lines, beside another that stands twice', () => {
		let told = 0;
		const missed: string[] = [];
		for (const text of each(['a: &k private\n', 'a:\n  - &k private\n'], ['t: &t true\n'], KEYS, [':', ' :', '\n:'], VALUES.map((value) => (/^\s/.test(value) ? value : ` ${value}`)), ['', '\n', ' # c\nb: 1', '\nb: [1, {c: 2}]'])) {
			if (!isSo(text)) continue;
			told++;
			missed.push(...[`z: 1\nz: 2\n${text}`, `${text}\nz: 1\nz: 2`, `${text}\nz: [`].filter((broken) => !linesSayPrivate(broken)));
		}
		expect(missed).toEqual([]);
		expect(told).toBeGreaterThan(500);
	});

	test('behind a long property, wherever the lines break', () => {
		let told = 0;
		const missed: string[] = [];
		for (const [begin, more, end] of [['{a: &k private, t: &t true, l: "', 'x', '",'], ['{a: &k private, t: &t true, l: [', 'x,\n', '],']] as const)
			for (const rest of each(['', '\n'], KEYS, [':', '\n # why\n # so\n :', ` # ${'y'.repeat(100)}\n:`], VALUES.slice(3), [', b: "c"'])) {
				if (!isSo(`${begin}${more}${end}${rest}}`)) continue;
				told++;
				for (const at of [ENTRY_MAX - 60, ENTRY_MAX, 3 * ENTRY_MAX]) {
					const broken = `${begin}${more.repeat(at / more.length)}${end}${rest}, a: 2}`;
					if (!linesSayPrivate(broken)) missed.push(`${at} ${rest}`);
				}
			}
		expect(missed).toEqual([]);
		expect(told).toBeGreaterThan(200);
	});
});

test('typed key by key in a block that says nothing of Private, a property that ends up as another’s says nothing on the way', () => {
	for (const line of ['about: {private: true, by: [x, y], of: "z"}', 'about: { "private" : yes, of: [1] }', 'title: "Private: yes"', "title: 'private: it''s 1'", 'tags: [a, {private: 1}, b]', '"about": {private: true, x: {y: 1}}', 'list: # private: 1, x: y'])
		for (let to = 1; to <= line.length; to++) {
			const text = `status: a\n${line.slice(0, to)}\ntags: [a, b]`;
			expect([text, linesSayPrivate(text)]).toEqual([text, false]);
		}
});

test('typed key by key in a block that says Private, nothing takes that back on the way', () => {
	for (const line of ['about: {private: false, by: [x, y], of: "z"}', 'title: "a: b # c"', "title: 'it''s'", '- a', '? b', '*k : 1', '&k no', 'private: false', '}', ']', '|', '"', "'"])
		for (const [before, after] of [['', 'private: true\nb: 1'], ['b: 1\n', 'private: true'], ['private: true\n', 'b: 1'], ['private: true\n  ', 'b: 1'], ['{b: 1,\n', ',\nprivate: true\n}']] as const)
			for (let to = 1; to <= line.length; to++) {
				const text = `${before}${line.slice(0, to)}\n${after}`;
				const read = readYaml(text);
				if (read.ok && read.value && typeof read.value === 'object') continue;
				expect([text, linesSayPrivate(text)]).toEqual([text, true]);
			}
});

describe('a block too large to read', () => {
	const filler = 'k: vvvvvvvvvvvvvvvvvvvvvvvvvvvvv\n'.repeat(Math.ceil(FM_SIZE_MAX / 30));

	test('its lines still say Private, before the limit, after it, and across it', () => {
		expect(block(`${filler}z: 1`)).toBe('unread');
		expect(block(`private: true\n${filler}`)).toBe('unread, says private');
		expect(block(`${filler}private: true\nz: 1`)).toBe('unread, says private');
		expect(block(`${filler}private: true`)).toBe('unread, says private');
		expect(block(`${filler}private: no\nmeta: "private"`)).toBe('unread');
		// Past the block nothing counts, nor is anything read.
		expect(says(`---\n${filler}---\nprivate: true\n`)).toBe('unread');
		// Never closed: the note's last line counts too.
		expect(says(`---\n${filler}private: true`)).toBe('unread, says private');
		const line = 'private: true\n';
		for (let i = 0; i <= line.length + 4; i++) {
			const to = FM_SIZE_MAX - i;
			expect([i, block(`${'#'.repeat(to - 1)}\n${line}z: 1`)]).toEqual([i, 'unread, says private']);
		}
	});

	test('read in pieces, each going on from the state of the one before, it says the same, and holds no more than a line and a property', () => {
		const note = `---\n${filler}${'y'.repeat(3 * ENTRY_MAX)}\nprivate:\n  # so\n  true\nz: 1\n---\nbody`;
		const at = note.indexOf('private:');
		for (const cuts of [[at - 1], [at], [at + 4], [at + 9], [at + 20], [100, 70_000, at + 3, at + 12]]) {
			let state: ParserState | undefined;
			let told = false;
			for (const [i, end] of [...cuts, note.length].entries()) {
				const r = createFactsReader('n.md', state);
				r.push(note.slice(i ? cuts[i - 1] : 0, end));
				const { facts, endState } = r.end(end === note.length);
				if (!facts.ok && facts.error.saysPrivate) told = true;
				state = JSON.parse(JSON.stringify(endState)) as ParserState;
				if (state.skim) expect(state.skim.text.length + state.skim.line.length).toBeLessThan(3 * ENTRY_MAX);
			}
			expect([cuts, told]).toEqual([cuts, true]);
			expect(state!.skim).toBeUndefined();
		}
	});

	test('a line of it that is too long to hold is looked at to its end', () => {
		const long = 'x'.repeat(3 * ENTRY_MAX);
		expect(block(`${filler}{t: "${long}", private: true, a: 1}`)).toBe('unread, says private');
		expect(block(`${filler}{t: "${long}", private:\n  true}`)).toBe('unread, says private');
		expect(block(`{t: "${long.repeat(8)}", private: true, a: 1}`)).toBe('unread, says private');
		for (let i = 0; i < 30; i++) expect([i, block(`${filler}{t: "${'x'.repeat(ENTRY_MAX - i)}", private: true}`)]).toEqual([i, 'unread, says private']);
		for (let i = 0; i < 90; i++) expect([i, block(`${filler}{t: "${'x'.repeat(ENTRY_MAX - 20)} at: ", ${'y'.repeat(i)}, private: true}`)]).toEqual([i, 'unread, says private']);
		expect(block(`${filler}{t: "${long}", private: no, a: b}`)).toBe('unread');
		// A comment stays one, and `---` in the middle of a line closes nothing.
		expect(block(`${filler}#${long} private: true\nz: b`)).toBe('unread');
		expect(block(`${filler}{t: ${long.slice(0, ENTRY_MAX - 4)}---\nprivate: true}`)).toBe('unread, says private');
	});

	test('a megabyte of such lines costs one pass', () => {
		for (const line of ["private# ", 'private ', '{private', ' *a ', 'a: &k private\n*k : no\n', 'private: "no"\n', 'private: no\n', '"\\x61": 1\n', ' private \n', 'private#', '# private: true\n']) {
			const started = performance.now();
			readFacts('n.md', `---\n${line.repeat((1 << 20) / line.length)}\n---\n`);
			expect([line, performance.now() - started < 2000]).toEqual([line, true]);
		}
	});

	test('past YAML_MAX the rest is taken in doubt', () => {
		const list = `private: [${'"no", '.repeat(300)}"no"]\n`;
		const last = list.replace('[', '[true, ');
		expect(linesSayPrivate(list.repeat(2) + last)).toBe(false);
		expect(linesSayPrivate(list.repeat(Math.floor(YAML_MAX / list.length)) + last)).toBe(true);
	});
});
