import { describe, expect, test } from 'bun:test';
import { folderOfAll, modeFor, withMode, within, type DeviceModeSetting } from './device-modes';

const settings: DeviceModeSetting[] = [
	{ path: 'Archive', mode: 'skip' },
	{ path: 'Archive/Keep me', mode: 'keep' },
	{ path: 'Videos/big.mp4', mode: 'skip' }
];

describe('modeFor (the nearest setting wins)', () => {
	test('a file follows its nearest folder; with none it is kept', () => {
		expect(modeFor('Archive/old.md', settings)).toBe('skip');
		expect(modeFor('Archive/Keep me/new.md', settings)).toBe('keep');
		expect(modeFor('Archive/Keep me/Deeper/x.png', settings)).toBe('keep');
		expect(modeFor('Notes/a.md', settings)).toBe('keep');
	});

	test('a file can have its own setting', () => {
		expect(modeFor('Videos/big.mp4', settings)).toBe('skip');
		expect(modeFor('Videos/small.mp4', settings)).toBe('keep');
	});

	test('any letter case; never a lookalike folder', () => {
		expect(modeFor('archive/old.md', settings)).toBe('skip');
		expect(modeFor('Archived/old.md', settings)).toBe('keep');
		expect(within('Archive', 'archive')).toBe(true);
		expect(within('Archive2/x', 'Archive')).toBe(false);
	});
});

describe("the whole vault ('')", () => {
	const nothing = withMode([], '', 'skip');

	test('is what everything follows, and any other setting is nearer', () => {
		expect(nothing).toEqual([{ path: '', mode: 'skip' }]);
		const some = withMode(withMode(nothing, 'Site', 'keep'), 'Site/Big', 'skip');
		expect(['a.md', 'Other/a.md', 'Site/a.md', 'Site/Big/a.bin', 'Site2/a.md'].map((p) => modeFor(p, some))).toEqual(['skip', 'skip', 'keep', 'skip', 'skip']);
	});

	test('going back to keeping everything leaves the exceptions', () => {
		const some = withMode(withMode(nothing, 'Site', 'keep'), 'Archive', 'demand');
		const all = withMode(some, '', 'keep');
		expect(all.map((s) => s.path)).toEqual(['Site', 'Archive']);
		expect(modeFor('Other/a.md', all)).toBe('keep');
		expect(modeFor('Archive/a.md', all)).toBe('demand');
	});
});

describe('withMode', () => {
	test('sets, replaces and clears a setting', () => {
		expect(withMode([], 'Archive/', 'skip')).toEqual([{ path: 'Archive', mode: 'skip' }]);
		expect(withMode(settings, 'archive', 'keep').some((s) => s.path === 'Archive')).toBe(false);
		expect(withMode(settings, 'Archive', null).map((s) => s.path)).toEqual(['Archive/Keep me', 'Videos/big.mp4']);
	});

	test('a setting that only repeats what it would inherit is dropped', () => {
		expect(withMode([], 'Notes', 'keep')).toEqual([]);
		expect(withMode(settings, 'Archive/Sub', 'skip').some((s) => s.path === 'Archive/Sub')).toBe(false);
	});
});

test('folderOfAll: the nearest folder that all of the files are in, and none when that is the vault', () => {
	expect(folderOfAll(['A/B/1.md', 'A/B/2.md'])).toBe('A/B');
	expect(folderOfAll(['A/B/1.md', 'A/B/C/2.md', 'A/BC/3.md'])).toBe('A');
	expect(folderOfAll(['A/1.md', '2.md'])).toBeNull();
	expect(folderOfAll(['A/1.md', 'B/2.md', 'A/3.md'])).toBeNull();
	expect(folderOfAll([])).toBeNull();
});
