import { describe, expect, test } from 'bun:test';
import { isEditOf } from './blob-sync';

const lines = (...all: string[]) => all.map((line) => `${line}\n`).join('');
const WHOLE = lines('milk', 'eggs', 'bread', 'salt');

describe('a text that was written where the whole file stood is an edit of it', () => {
	const EDITS: [string, string, string][] = [
		['all of it, and more', WHOLE, `${WHOLE}rice\n`],
		['all of it, its last line without an end', 'milk', 'milk\neggs\n'],
		['more before it', WHOLE, `rice\n${WHOLE}`],
		['one line of four changed', WHOLE, lines('milk', 'eggs', 'butter', 'salt')],
		['one line of four taken out', WHOLE, lines('milk', 'bread', 'salt')],
		['anything, where nothing was in it', '', 'milk\n']
	];
	for (const [what, whole, text] of EDITS) test(what, () => expect(isEditOf(whole, text)).toBe(true));
});

describe('and none', () => {
	const OWN: [string, string, string][] = [
		['a line of its own', WHOLE, 'rice\n'],
		['a line that is in it too', WHOLE, 'salt\n'],
		['the next run of a program that writes nearly the same each time', lines('Backup', '3 files', 'done'), lines('Backup', '5 files', 'done')],
		['its lines in another order', WHOLE, lines('salt', 'bread', 'eggs', 'milk')],
		['two lines of four changed', WHOLE, lines('milk', 'cheese', 'butter', 'salt')],
		['a text that is another one from beginning to end', lines(...Array.from({ length: 5000 }, (_, i) => `a ${i}`)), lines(...Array.from({ length: 5000 }, (_, i) => `b ${i}`))]
	];
	for (const [what, whole, text] of OWN) test(what, () => expect(isEditOf(whole, text)).toBe(false));
});
