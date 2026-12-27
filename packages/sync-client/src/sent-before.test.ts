import { beforeEach, expect, test } from 'bun:test';
import { textHash, type Ctx } from './context';
import { isHere, sending, sentText, unanswered } from './sent-before';

const note = 'Papers/Paper.pdf.annotations.md';

let kept: Map<string, unknown>;
const deviceOf = (forAgent = false) => ({ api: { forAgent }, store: { get: async (key: string) => kept.get(key), set: async (key: string, value: unknown) => void kept.set(key, value), delete: async (key: string) => void kept.delete(key) } }) as unknown as Ctx;
beforeEach(() => void (kept = new Map()));

const known = async (text: string) => (await sentText(deviceOf(), note, await textHash(text))) === text;

test('what an annotations note was sent with is known by its hash, until the note is here', async () => {
	const ctx = deviceOf();
	expect(await unanswered(ctx, note)).toEqual({});
	expect(await known('one')).toBe(false);
	const texts = ['one', 'two, longer', 'two 🖊️, longer', 'two 🖋️, longer', '', 'one', 'one'];
	for (const text of texts) await sending(ctx, note, text);
	expect(await unanswered(ctx, note)).toEqual({ unanswered: true });
	for (const text of texts) expect(await known(text)).toBe(true);
	expect(await known('three')).toBe(false);
	await isHere(ctx, note);
	expect(await unanswered(ctx, note)).toEqual({});
	expect(kept.size).toBe(0);
});

test('every one of them, however often it was sent, in little more than the last one takes', async () => {
	const ctx = deviceOf();
	const noteOf = (marks: number) => `begins\n${'a mark as long as they are\n'.repeat(marks)}ends`;
	for (let marks = 0; marks < 500; marks++) await sending(ctx, note, noteOf(marks));
	for (const marks of [0, 1, 250, 498, 499]) expect(await known(noteOf(marks))).toBe(true);
	expect(JSON.stringify([...kept.values()]).length).toBeLessThan(3 * noteOf(499).length);
});

test('of texts that are too much to keep, the oldest go', async () => {
	const ctx = deviceOf();
	const large = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(2_500_000));
	for (const text of large) await sending(ctx, note, text);
	expect(await Promise.all(large.map(known))).toEqual([false, true, true, true]);
});

test('nothing is kept of any other note, nor on an agent’s machine', async () => {
	await sending(deviceOf(), 'Papers/Other.md', 'words');
	await sending(deviceOf(true), note, 'one');
	expect(kept.size).toBe(0);
});
