import { expect, test } from 'bun:test';
import { formatMention, mentionedIds, parseMentions } from './mentions';

test('writes a mention', () => expect(formatMention('Dev Gupta', 'a9-Rt4wZcQ1e')).toBe('@[Dev Gupta](oxidian-person:a9-Rt4wZcQ1e)'));

test('parses mentions with their positions', () => {
	const text = 'Can you @[Dev Gupta](oxidian-person:a9-Rt4wZcQ1e) and @[Ann](oxidian-person:Xq3_vB8kLm2P) look?';
	expect(parseMentions(text)).toEqual([
		{ name: 'Dev Gupta', id: 'a9-Rt4wZcQ1e', from: 8, to: 49 },
		{ name: 'Ann', id: 'Xq3_vB8kLm2P', from: 54, to: 89 }
	]);
});

test('a name with brackets and a backslash round-trips', () => {
	const name = 'Ann [ops] \\ x';
	const written = formatMention(name, 'id1');
	expect(written).toBe('@[Ann \\[ops\\] \\\\ x](oxidian-person:id1)');
	expect(parseMentions(`hi ${written}!`)).toEqual([{ name, id: 'id1', from: 3, to: 3 + written.length }]);
});

test('ordinary links and other schemes are not mentions', () =>
	expect(parseMentions('[Ann](oxidian-person:x) @[Ann](https://x) @[Ann](oxidian-person:)')).toEqual([]));

test('mentioned ids, each once, in order of first mention', () =>
	expect(mentionedIds('@[B](oxidian-person:b) @[A](oxidian-person:a) @[B again](oxidian-person:b)')).toEqual(['b', 'a']));
