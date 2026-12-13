import { describe, expect, test } from 'bun:test';
import { claimEdits, localLinesBy } from './claim';
import { parseLine } from './lines';
import { applyEdits, readLines } from './section';

/*
	Claiming the `local` comments a person wrote before joining sync: only theirs (by name), every kind of line,
	nothing else in the note touched.
*/

const line = (fields: Record<string, unknown>) => JSON.stringify({ at: '2026-12-12T10:00:00.000Z', ...fields });
const note = [
	'Body text stays.',
	'',
	'<!-- oxidian-comments',
	line({ id: 'tttttt01', type: 'thread', by: 'local', name: 'Ada' }),
	line({ id: 'mmmmmm01', type: 'message', thread: 'tttttt01', by: 'local', name: 'Ada', text: 'first' }),
	line({ id: 'mmmmmm02', type: 'message', thread: 'tttttt01', by: 'local', name: 'Bob', text: 'not hers' }),
	line({ id: 'mmmmmm03', type: 'message', thread: 'tttttt01', by: 'p-other', name: 'Ada', text: 'another Ada, synced' }),
	line({ id: 'rrrrrr01', type: 'resolve', thread: 'tttttt01', by: 'local', name: ' Ada ' }),
	'not a line',
	'-->',
	''
].join('\r\n');

describe('claiming local comments', () => {
	test('finds every line written without sync under the name, of every kind', () => {
		expect(localLinesBy(note, 'Ada').map((l) => l.id)).toEqual(['tttttt01', 'mmmmmm01', 'rrrrrr01']);
		expect(localLinesBy(note, 'Bob').map((l) => l.id)).toEqual(['mmmmmm02']);
		expect(localLinesBy(note, '')).toEqual([]);
		expect(localLinesBy('No comments here', 'Ada')).toEqual([]);
	});

	test('claiming puts the person id on those lines only, and changes nothing else', () => {
		const claimed = applyEdits(note, claimEdits(note, 'Ada', 'p-ada'));
		const by = Object.fromEntries(readLines(claimed).map((l) => [l.id, l.by]));
		expect(by).toEqual({ tttttt01: 'p-ada', mmmmmm01: 'p-ada', mmmmmm02: 'local', mmmmmm03: 'p-other', rrrrrr01: 'p-ada' });

		const before = note.split('\r\n');
		const after = claimed.split('\r\n');
		expect(after).toHaveLength(before.length);
		for (let i = 0; i < before.length; i++) {
			const was = parseLine(before[i]);
			if (was && after[i] !== before[i]) expect({ ...parseLine(after[i]), by: was.by }).toEqual(was);
			else expect(after[i]).toBe(before[i]);
		}
		// Nothing left to claim, so claiming twice changes nothing.
		expect(claimEdits(claimed, 'Ada', 'p-ada')).toEqual([]);
	});

	test('duplicate lines of one id are each claimed, not merged', () => {
		const dup = line({ id: 'mmmmmm09', type: 'message', thread: 't', by: 'local', name: 'Ada', text: 'x' });
		const text = `<!-- oxidian-comments\n${dup}\n${dup.replace('"x"', '"y"')}\n-->\n`;
		const claimed = applyEdits(text, claimEdits(text, 'Ada', 'p-ada'));
		expect(readLines(claimed).map((l) => [l.by, (l as { text?: string }).text])).toEqual([
			['p-ada', 'x'],
			['p-ada', 'y']
		]);
	});
});
