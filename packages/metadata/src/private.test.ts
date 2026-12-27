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
	expect(says('--- \nprivate: true\n---\n')).toBe('open');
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

	test('a megabyte of such lines costs one pass', () => {
		for (const line of ['private: "no"\n', 'private: no\n', '"\\x61": 1\n', ' private \n', 'private#', '# private: true\n']) {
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
