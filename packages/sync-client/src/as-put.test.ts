import { expect, test } from 'bun:test';
import { AsPut } from './as-put';

const put = (text: string) => ({ hash: `hash of ${text}`, size: text.length, text });
/** What a new note at a path goes up with first: everything that was put there counts as still in it. */
const firstAt = (files: AsPut, path: string, now = 'now') => files.firstOf({ mayBe: { isStillIn: () => true } } as never, path, now);

test('what a file held as it was put there goes with it, and not with its place', () => {
	const files = new AsPut();
	files.set('Open/a.md', put('hers'));
	files.moved('Open/a.md', 'Open/b.md');
	expect([firstAt(files, 'Open/a.md'), firstAt(files, 'Open/b.md')]).toEqual(['now', 'hers']);
	files.moved('Open/', 'Old/');
	expect([firstAt(files, 'Open/b.md'), firstAt(files, 'Old/b.md')]).toEqual(['now', 'hers']);
	files.forget('Old/b.md');
	expect(firstAt(files, 'Old/b.md')).toBe('now');
});

test('another file gets the name of one that was put there: nothing of that is known of it', () => {
	const files = new AsPut();
	files.set('Open/a.md', put('hers'));
	files.moved('Open/Untitled.md', 'Open/a.md');
	expect(firstAt(files, 'Open/a.md')).toBe('now');
});

test('a name that sync gave it itself is told of by Obsidian as well, before or after: it’s still that file', () => {
	for (const order of [[true, false], [false, true]]) {
		const files = new AsPut();
		files.set('Open/a.md', put('hers'));
		for (const bySync of order) files.moved('Open/a.md', 'Open/a 1.md', bySync);
		expect(firstAt(files, 'Open/a 1.md')).toBe('hers');
	}
	// (Later on that is another file.)
	const files = new AsPut();
	files.set('Open/a.md', put('hers'));
	for (const bySync of [true, false, false]) files.moved('Open/a.md', 'Open/a 1.md', bySync);
	expect(firstAt(files, 'Open/a 1.md')).toBe('now');
});

test('one that was no other file after all is let go of, wherever it is by then', () => {
	const [files, it] = [new AsPut(), put('hers')];
	files.set('Open/a.md', it);
	files.moved('Open/a.md', 'Open/b.md');
	files.takeBack(it);
	expect(firstAt(files, 'Open/b.md')).toBe('now');
});
