import { describe, expect, test } from 'bun:test';
import { LIMITS, type Principal } from '@oxidian/protocol';
import { PRIVATE, updatedVault, type UpdatedVault } from './updated-vault';

/** Files that notes show in another way than by an embed (@oxidian/metadata shows.ts): who gets them, asked of the vault itself. */

const OPEN = '---\ntopic: trips\n---\n';
const box = { id: 'a', x: 0, y: 0, w: 9, h: 9 };
const drawing = (...elements: object[]) => ['```oxidian-drawing', ...[{ version: 1 }, ...elements].map((e) => JSON.stringify(e)), '```', ''].join('\n');
/** What a note says that shows Pics/cat.png, after its properties. */
const WAYS: Record<string, string> = {
	'an embed': '![[Pics/cat.png]]\n',
	'an image in a drawing': drawing({ ...box, type: 'image', src: 'Pics/cat.png' }),
	'an embed in a drawing': drawing({ ...box, type: 'embed', src: 'Pics/cat.png' }),
	'an embed in a drawing’s text': drawing({ ...box, type: 'text', text: 'See ![[cat.png|100]]' }),
	'an embed in a table': '| a |\n| - |\n| ![[Pics/cat.png\\|100]] |\n',
	'a cell of a sheet': ['```oxidian-sheet', '{"version":1,"name":"Plan"}', '{"cell":"A1","value":"![[Pics/cat.png]]"}', '```', ''].join('\n')
};
const cover = (value: string, isPrivate: boolean) => `---\n${isPrivate ? 'private: true\n' : ''}cover: "${value}"\n---\nx\n`;

/** All that somebody gets, but for notes. */
const files = (v: UpdatedVault, who: Principal) => v.core.snapshot(who).files.map((f) => f.path).filter((path) => !path.endsWith('.md')).sort();
/** Who gets a vault’s files: Basia, and an access without Private files. */
function readers(v: UpdatedVault) {
	const access = v.agent('One');
	return () => ({ basia: files(v, v.basia!), access: files(v, access) });
}
const nobody = { basia: [], access: [] };
const both = (...paths: string[]) => ({ basia: paths, access: paths });

describe('a picture that a note shows by', () => {
	for (const [way, text] of Object.entries(WAYS)) {
		test(`${way} is as closed as that note, whichever comes first`, () => {
			for (const files of [{ 'Notes/a.md': PRIVATE + text, 'Pics/cat.png': 'cat' }, { 'Pics/cat.png': 'cat', 'Notes/a.md': PRIVATE + text }]) {
				const v = updatedVault();
				const get = readers(v);
				v.put({ 'Pics/dog.png': 'dog', 'Notes/z.md': '![[dog.png]]' });
				v.put(files);
				expect(get()).toEqual(both('Pics/dog.png'));
			}
		});

		test(`${way} in an open note stays open, also when a Private one embeds it`, () => {
			const v = updatedVault();
			const get = readers(v);
			v.put({ 'Pics/cat.png': 'cat', 'Notes/open.md': OPEN + text });
			v.put({ 'Notes/a.md': `${PRIVATE}![[Pics/cat.png]]` });
			expect(get()).toEqual(both('Pics/cat.png'));
		});
	}

	test('its properties is as closed as that note, and stays open by an open one', () => {
		for (const value of ['[[Pics/cat.png]]', '[[cat.png|small]]', 'Pics/cat.png', '![](Pics/cat.png)']) {
			const v = updatedVault();
			const get = readers(v);
			v.put({ 'Notes/a.md': cover(value, true), 'Pics/cat.png': 'cat' });
			expect([value, get()]).toEqual([value, nobody]);
			v.put({ 'Pics/dog.png': 'dog', 'Notes/open.md': cover(value.replace('cat', 'dog'), false), 'Notes/b.md': `${PRIVATE}![[Pics/dog.png]]` });
			expect([value, get()]).toEqual([value, both('Pics/dog.png')]);
		}
	});
});

test('what a Private note only links to is shared as any file', () => {
	const v = updatedVault();
	const get = readers(v);
	v.put({ 'Notes/a.md': `---\nprivate: true\nsource: "[[Paper.pdf]]"\noxidian-pdf: "[[Paper.pdf]]"\n---\n[[cat.png]] and [it](cat.png)\n`, 'cat.png': 'cat', 'Paper.pdf': 'paper' });
	expect(get()).toEqual(both('Paper.pdf', 'cat.png'));
});

test('a part of a PDF in a Private note closes the PDF, and a quote from it doesn’t', () => {
	const v = updatedVault();
	const get = readers(v);
	v.put({ 'Plan.pdf': 'plan', 'Paper.pdf': 'paper', 'Map.pdf': 'map' });
	expect(get()).toEqual(both('Map.pdf', 'Paper.pdf', 'Plan.pdf'));
	v.put({
		'Notes/a.md': PRIVATE + drawing({ ...box, type: 'pdf', link: '[[Plan.pdf#page=2&rect=1,2,3,4]]' }, { ...box, type: 'quote', text: 'As it says', link: '[[Paper.pdf#page=1]]' }),
		'Notes/b.md': `${PRIVATE}![[Map.pdf#page=3]]`
	});
	expect(get()).toEqual(both('Paper.pdf'));
	// An open note shows it too.
	v.put({ 'Notes/open.md': OPEN + drawing({ ...box, type: 'pdf', link: '[[Plan.pdf#page=1]]' }) });
	expect(get()).toEqual(both('Paper.pdf', 'Plan.pdf'));
});

describe('a picture that a note shows only perhaps', () => {
	/** An element of a kind that the reader doesn't know. */
	const perhaps = drawing({ ...box, type: 'stamp', link: '[[Pics/cat.png]]' });

	test('is as closed as a Private one of them, but for a note that surely shows it', () => {
		const v = updatedVault();
		const get = readers(v);
		v.put({ 'Pics/cat.png': 'cat', 'Notes/open.md': OPEN + perhaps });
		expect(get()).toEqual(both('Pics/cat.png'));
		v.put({ 'Notes/a.md': PRIVATE + perhaps });
		expect(get()).toEqual(nobody);
		v.put({ 'Notes/b.md': '![[Pics/cat.png]]' });
		expect(get()).toEqual(both('Pics/cat.png'));
	});

	test('isn’t opened by an open one', () => {
		const v = updatedVault();
		const get = readers(v);
		v.put({ 'Notes/a.md': `${PRIVATE}![[Pics/cat.png]]`, 'Pics/cat.png': 'cat' });
		v.move('Notes/a.md', null);
		v.put({ 'Notes/open.md': OPEN + perhaps });
		v.put({ 'Notes/z.md': 'x ![[dog.png]]' });
		expect(get()).toEqual(nobody);
	});
});

describe('files that a note shows and that can’t be told', () => {
	const untold = `---\nprivate: true\nx: "${'x'.repeat(1 << 20)}"\n---\n`;
	const waiting = (v: UpdatedVault) => v.core.heldFiles(v.arthur).map(({ path, unshown }) => ({ path, unshown }));

	test('a new attachment waits for its owner while such a note is closed, and one that others have stays', () => {
		const v = updatedVault();
		const get = readers(v);
		v.put({ 'Pics/dog.png': 'dog' });
		v.put({ 'Notes/a.md': untold });
		v.put({ 'Pics/cat.png': 'cat' });
		expect(get()).toEqual(both('Pics/dog.png'));
		expect(waiting(v)).toEqual([{ path: 'Pics/cat.png', unshown: true }]);
		expect(v.core.heldFiles(v.basia!)).toEqual([]);
		// Shared by its owner, or shown by a note that others read.
		v.put({ 'Pics/owl.png': 'owl', 'Notes/open.md': '![[owl.png]]' });
		expect(get()).toEqual(both('Pics/dog.png', 'Pics/owl.png'));
		v.core.release(v.arthur, v.core.snapshot(v.arthur).files.find((f) => f.path === 'Pics/cat.png')!.fileId);
		expect(get()).toEqual(both('Pics/cat.png', 'Pics/dog.png', 'Pics/owl.png'));
	});

	test('none waits once the note is gone, nor for a note of somebody else’s', () => {
		const v = updatedVault();
		const get = readers(v);
		v.put({ 'Notes/hers.md': untold }, v.basia!);
		v.put({ 'Pics/cat.png': 'cat' });
		v.put({ 'Notes/a.md': untold });
		v.move('Notes/a.md', null);
		v.put({ 'Pics/dog.png': 'dog' });
		expect(get()).toEqual(both('Pics/cat.png', 'Pics/dog.png'));
		expect(waiting(v)).toEqual([]);
	});

	test('one that came just before the note was closed waits too', () => {
		const v = updatedVault();
		const get = readers(v);
		// (An overlong link alone, as a note whose properties can't be read is closed from the start.)
		const text = `x ![[${'x'.repeat(5000)}.png]]\n`;
		v.put({ 'Notes/a.md': OPEN + text });
		v.add({ 'Pics/cat.png': 'cat' });
		v.write('Notes/a.md', PRIVATE + text);
		v.wait();
		expect(get()).toEqual(nobody);
		expect(waiting(v)).toEqual([{ path: 'Pics/cat.png', unshown: true }]);
	});
});

test('a long note shows what any of its pieces does', () => {
	const v = updatedVault();
	const get = readers(v);
	const filler = `${'word '.repeat(20)}\n`.repeat(Math.ceil((LIMITS.segmentSplitAt * 3) / 100));
	v.put({ 'Pics/cat.png': 'cat', 'Pics/dog.png': 'dog', 'Notes/a.md': PRIVATE + WAYS['an image in a drawing'] + filler + drawing({ ...box, type: 'image', src: 'Pics/dog.png' }) });
	expect(get()).toEqual(nobody);
});
