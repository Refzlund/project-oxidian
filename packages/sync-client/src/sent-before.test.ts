import { beforeEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { textHash, type Ctx } from './context';
import { answered, sending, sentText, unanswered } from './sent-before';

const note = 'Papers/Paper.pdf.annotations.md';

let kept: Map<string, unknown>;
const deviceOf = (forAgent = false) => ({ api: { forAgent }, store: { get: async (key: string) => kept.get(key), set: async (key: string, value: unknown) => void kept.set(key, value), delete: async (key: string) => void kept.delete(key) } }) as unknown as Ctx;
beforeEach(() => void (kept = new Map()));

test('what an annotations note was sent with is named by its hash, until an answer comes', async () => {
	const ctx = deviceOf();
	expect(await unanswered(ctx, note)).toEqual({});
	for (const text of ['one', 'two', 'one']) await sending(ctx, note, text);
	expect(await unanswered(ctx, note)).toEqual({ unanswered: [await textHash('two'), await textHash('one')] });
	expect(await sentText(ctx, note, await textHash('two'))).toBe('two');
	expect(await sentText(ctx, note, await textHash('three'))).toBeNull();
	await answered(ctx, note);
	expect(await unanswered(ctx, note)).toEqual({});
	expect(kept.size).toBe(0);
});

test('the latest ones, no more than an op may name', async () => {
	const ctx = deviceOf();
	for (let n = 0; n < LIMITS.unanswered + 3; n++) await sending(ctx, note, `text ${n}`);
	const named = (await unanswered(ctx, note)).unanswered!;
	expect(named).toHaveLength(LIMITS.unanswered);
	expect(named.at(-1)).toBe(await textHash(`text ${LIMITS.unanswered + 2}`));
});

test('nothing is kept of any other note, nor on an agent’s machine', async () => {
	await sending(deviceOf(), 'Papers/Other.md', 'words');
	await sending(deviceOf(true), note, 'one');
	expect(kept.size).toBe(0);
});
