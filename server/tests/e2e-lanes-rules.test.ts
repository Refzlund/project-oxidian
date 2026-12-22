import { describe, expect, test } from 'bun:test';
import { contentKey, judge, type Content, type Sides } from '../src/core/lane-merge';

/**
 * What merging one file of a lane does (`judge`), a row per case. Each name says what the base and the lane each did since
 * the lane took the file. The rows marked KEEP are the ones a careless merge would overwrite something in.
 */
const note = (text: string): Content => ({ note: true, text });
const file = (hash: string): Content => ({ note: false, hash });
const taken = (c: Content) => ({ hash: contentKey(c), text: c.note ? c.text : null });

const TEXT = 'one\ntwo\nthree\nfour\nfive\n';
const LANE = 'one\ntwo\nthree\nfour\nFIVE\n';
const BASE = 'ONE\ntwo\nthree\nfour\nfive\n';
const sides = (more: Partial<Sides>): Sides => ({ path: 'Site/a.md', lane: note(LANE), base: { content: note(TEXT), is: 'taken' }, taken: taken(note(TEXT)), byLine: true, ...more });
const CONFLICT = { state: 'conflict' } as const;
const SAME = { state: 'same' } as const;

const CASES: [name: string, sides: Partial<Sides>, expected: object][] = [
	// Notes
	['only the lane changed it', {}, { state: 'ready', write: 'lane' }],
	['only the base changed it', { lane: note(TEXT), base: { content: note(BASE), is: 'taken' } }, SAME],
	['nobody changed it', { lane: note(TEXT) }, SAME],
	['KEEP both changed other lines', { base: { content: note(BASE), is: 'taken' } }, { state: 'ready', write: 'text', text: 'ONE\ntwo\nthree\nfour\nFIVE\n' }],
	['KEEP both changed one line', { base: { content: note(TEXT.replace('five', '5')), is: 'taken' } }, CONFLICT],
	['KEEP the base deleted the line the lane changed', { base: { content: note(TEXT.replace('five\n', '')), is: 'taken' } }, CONFLICT],
	['KEEP the lane deleted the line the base changed', { lane: note(TEXT.replace('one\n', '')), base: { content: note(BASE), is: 'taken' } }, CONFLICT],
	['KEEP both added different lines at the end', { lane: note(TEXT + 'lane\n'), base: { content: note(TEXT + 'base\n'), is: 'taken' } }, CONFLICT],
	['both made the same change', { base: { content: note(LANE), is: 'taken' } }, SAME],
	['the base has the lane’s change, and one of its own', { base: { content: note('ONE\ntwo\nthree\nfour\nFIVE\n'), is: 'taken' } }, SAME],
	['KEEP both changed other lines, in an exact folder', { base: { content: note(BASE), is: 'taken' }, byLine: false }, CONFLICT],
	['KEEP both changed a note too long to have been kept', { base: { content: note(BASE), is: 'taken' }, taken: { hash: contentKey(note(TEXT)), text: null } }, CONFLICT],
	['only the lane changed a note too long to have been kept', { taken: { hash: contentKey(note(TEXT)), text: null } }, { state: 'ready', write: 'lane' }],
	// Frontmatter
	[
		'each added its own property',
		{
			taken: taken(note('---\na: 1\nb: 2\n---\nx\n')),
			lane: note('---\nlane: 1\na: 1\nb: 2\n---\nx\n'),
			base: { content: note('---\na: 1\nb: 2\nbase: 1\n---\nx\n'), is: 'taken' }
		},
		{ state: 'ready', write: 'text', text: '---\nlane: 1\na: 1\nb: 2\nbase: 1\n---\nx\n' }
	],
	[
		'KEEP both added one property, on different lines',
		{
			taken: taken(note('---\na: 1\nb: 2\n---\nx\n')),
			lane: note('---\nPrivate: false\na: 1\nb: 2\n---\nx\n'),
			base: { content: note('---\na: 1\nb: 2\nPrivate: true\n---\nx\n'), is: 'taken' }
		},
		CONFLICT
	],
	// Other files
	['a file only the lane changed', { lane: file('b'), base: { content: file('a'), is: 'taken' }, taken: taken(file('a')) }, { state: 'ready', write: 'lane' }],
	['KEEP a file both changed', { lane: file('b'), base: { content: file('c'), is: 'taken' }, taken: taken(file('a')) }, CONFLICT],
	['a file both changed alike', { lane: file('b'), base: { content: file('b'), is: 'taken' }, taken: taken(file('a')) }, SAME],
	['KEEP a live note where a whole file was', { base: { content: file('a'), is: 'taken' }, taken: taken(file('a')) }, CONFLICT],
	// Gone, new, or another file
	['new in the lane', { base: null, taken: null }, { state: 'ready', write: 'move' }],
	['KEEP new on both sides', { base: { content: note(BASE), is: 'other' }, taken: null }, CONFLICT],
	['new on both sides, alike', { base: { content: note(LANE), is: 'other' }, taken: null }, SAME],
	['KEEP changed in the lane, deleted in the base', { base: null }, CONFLICT],
	['deleted in the base, unchanged in the lane', { base: null, lane: note(TEXT) }, SAME],
	['KEEP the base has another file there, the taken one lives elsewhere', { base: { content: note(TEXT), is: 'other' } }, CONFLICT],
	['the base’s file was replaced by one that says the same', { base: { content: note(TEXT), is: 'replaced' } }, { state: 'ready', write: 'lane' }],
	['KEEP the base’s file was replaced by one that doesn’t', { base: { content: note(BASE), is: 'replaced' } }, CONFLICT],
	// Deleted by the lane
	['deleted by the lane', { lane: null }, { state: 'ready', write: 'delete' }],
	['KEEP deleted by the lane, changed in the base', { lane: null, base: { content: note(BASE), is: 'taken' } }, CONFLICT],
	['KEEP deleted by the lane, another file there now', { lane: null, base: { content: note(TEXT), is: 'other' } }, CONFLICT],
	['deleted on both sides', { lane: null, base: null }, SAME]
];

describe('merging one file of a lane', () => {
	test.each(CASES)('%s', (_name, more, expected) => {
		expect(judge(sides(more))).toEqual(expected as never);
	});

	test('changes too many to compare cheaply are someone’s to choose', () => {
		const lines = (n: number, word: string) => Array.from({ length: n }, (_, i) => `${word} ${i}\n`).join('');
		const merge = (changed: number) => {
			const rest = lines(100, 'kept');
			const text = lines(changed, 'line') + rest;
			return judge(sides({ taken: taken(note(text)), lane: note(lines(changed, 'lane') + rest), base: { content: note(text + 'base\n'), is: 'taken' } })).state;
		};
		// A changed line is two edits, so 600 pass the limit of 1,000 and 400 don't.
		expect([merge(400), merge(600)]).toEqual(['ready', 'conflict']);
	});
});
