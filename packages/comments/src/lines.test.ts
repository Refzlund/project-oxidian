import { describe, expect, test } from 'bun:test';
import { newId, parseLine, serializeLine, type MessageLine } from './lines';

const message: MessageLine = { id: 'm7d2p0qe', type: 'message', thread: 'k3a9x2m1', by: 'Xq3_vB8kLm2P', name: 'Arthur', at: '2026-12-12T21:40:05Z', text: 'hi' };

describe('serializeLine', () => {
	test('writes the fields in order, as one line of JSON', () =>
		expect(serializeLine(message)).toBe('{"id":"m7d2p0qe","type":"message","thread":"k3a9x2m1","by":"Xq3_vB8kLm2P","name":"Arthur","at":"2026-12-12T21:40:05Z","text":"hi"}'));

	test('< and > become \\u003c and \\u003e, so --> and <!-- cannot appear', () => {
		const text = 'end it --> or <!-- oxidian-comments or <!-- oxidian-format <b>';
		const raw = serializeLine({ ...message, text, name: '<Ann>' });
		expect(raw).not.toContain('<');
		expect(raw).not.toContain('>');
		expect(raw).toContain('"text":"end it --\\u003e or \\u003c!-- oxidian-comments or \\u003c!-- oxidian-format \\u003cb\\u003e"');
		expect(raw).toContain('"name":"\\u003cAnn\\u003e"');
	});

	test('a newline in the text stays inside the one line', () => {
		const raw = serializeLine({ ...message, text: 'a\nb\r\nc' });
		expect(raw).not.toMatch(/[\r\n]/);
		expect(raw).toContain('"text":"a\\nb\\r\\nc"');
	});

	test('round-trips: text with quotes, backslashes, emoji and markers parses back the same', () => {
		const text = 'say "hi" \\ 👍 --> <!-- x -->   [[Note|alias]]';
		expect(parseLine(serializeLine({ ...message, text }))).toEqual({ ...message, text });
	});

	test('unknown fields are kept through parse and serialize', () => {
		const raw = '{"id":"m7d2p0qe","type":"message","thread":"k3a9x2m1","by":"p","name":"A","at":"t","text":"x","future":{"a":[1,2]}}';
		const parsed = parseLine(raw)!;
		expect(parsed.future).toEqual({ a: [1, 2] });
		expect(serializeLine(parsed)).toBe(raw);
	});
});

describe('parseLine', () => {
	test('reads each kind of line', () => {
		expect(parseLine('{"id":"k3a9x2m1","type":"thread","by":"p","name":"A","at":"t"}')?.type).toBe('thread');
		expect(parseLine('{"id":"r5h1w9yu","type":"resolve","thread":"k3a9x2m1","by":"p","name":"A","at":"t"}')?.type).toBe('resolve');
		expect(parseLine('{"id":"r5h1w9yv","type":"reopen","thread":"k3a9x2m1","by":"p","name":"A","at":"t"}')?.type).toBe('reopen');
	});

	test('surrounding whitespace and a \\r line ending are fine', () =>
		expect(parseLine('  {"id":"k","type":"thread","by":"p","name":"A","at":"t"}\r')?.id).toBe('k'));

	test('junk is null', () => {
		for (const raw of ['', '   ', 'hello', '{"id":"k"', '[1,2]', 'null', '{"id":"k","type":"nope","by":"p","name":"A","at":"t"}']) expect(parseLine(raw)).toBeNull();
	});

	test('a line missing a field its kind needs is null', () => {
		expect(parseLine('{"id":"m","type":"message","thread":"k","by":"p","name":"A","at":"t"}')).toBeNull();
		expect(parseLine('{"id":"m","type":"resolve","by":"p","name":"A","at":"t"}')).toBeNull();
		expect(parseLine('{"type":"thread","by":"p","name":"A","at":"t"}')).toBeNull();
		expect(parseLine('{"id":"k","type":"thread","by":"p","name":"A","at":5}')).toBeNull();
		expect(parseLine('{"id":"m","type":"message","thread":"k","by":"p","name":"A","at":"t","text":"x","edited":1}')).toBeNull();
	});
});

describe('newId', () => {
	test('8 characters from [a-z0-9]', () => {
		for (let i = 0; i < 200; i++) expect(newId()).toMatch(/^[a-z0-9]{8}$/);
	});

	test('maps bytes onto the alphabet and drops bytes at or above 252', () => {
		// 0→a, 25→z, 26→0, 35→9, 36→a again; 252 and 255 are dropped.
		const bytes = [252, 0, 25, 26, 255, 35, 36, 1, 2, 3, 4, 5, 6, 7, 8, 9];
		expect(newId((out) => out.map((_, i) => bytes[i]))).toBe('az09abcd');
	});
});
