import { afterEach, beforeEach, expect, test } from 'bun:test';
import { appendFile, mkdtemp, readdir, readFile, rename, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeValue, encodeValue, FileStore } from './store';

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'oxidian-store-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const big = (byte: number) => new Uint8Array(20_000).fill(byte);
const values = () => readdir(join(dir, 'values'));
/** What a store opened now holds for a key. */
const valueOf = async (key: string): Promise<unknown> => {
	const store = await FileStore.open(dir);
	try {
		return await store.get(key);
	} finally {
		await store.close();
	}
};

test('values come back as they were, typed arrays and all, and anything else is refused rather than changed', () => {
	for (const value of [1, 'a', null, true, [], {}, { a: [1, { b: new Uint8Array([0, 255, 7]) }] }, { $: 'u8', v: 'mine' }, { a: undefined }, new Uint8Array(0)]) expect(decodeValue(encodeValue(value))).toEqual(value);
	for (const value of [new Map(), new Set([1]), NaN, new Date(), 1n, () => 1]) expect(() => encodeValue(value)).toThrow('can\'t keep'.replace('\'', "'"));
});

test('it holds what was set after being opened again, large and small', async () => {
	const store = await FileStore.open(dir);
	await store.set('small', { a: 1 });
	await store.set('doc:x', big(1));
	await store.set('doc:x', big(2));
	await store.set('gone', 'x');
	await store.delete('gone');
	expect(await store.get<Uint8Array>('doc:x')).toEqual(big(2));
	await store.close();

	const again = await FileStore.open(dir);
	expect(await again.get('small')).toEqual({ a: 1 });
	expect(await again.get<Uint8Array>('doc:x')).toEqual(big(2));
	expect((await again.keys('')).sort()).toEqual(['doc:x', 'small']);
	expect(await values()).toHaveLength(1);
	await again.close();
});

test('changes made at once, without waiting, end as the last one', async () => {
	const store = await FileStore.open(dir);
	const all: Promise<void>[] = [];
	for (let i = 0; i < 50; i++) all.push(store.set('k', i % 2 ? big(i) : i), store.set(`k${i}`, i));
	expect(await store.get<Uint8Array>('k')).toEqual(big(49));
	await Promise.all(all);
	await store.close();
	const again = await FileStore.open(dir);
	expect(await again.get<Uint8Array>('k')).toEqual(big(49));
	expect(await again.keys('k')).toHaveLength(51);
	await again.close();
});

test('killed in the middle of a write: wherever the last line was cut off, all before it is there and nothing of it is', async () => {
	const store = await FileStore.open(dir);
	await store.set('a', 1);
	const before = (await readFile(join(dir, 'log'))).length;
	await store.set('a', 2);
	await store.close();
	const whole = await readFile(join(dir, 'log'));
	const cuts = Array.from({ length: whole.length - before }, (_, i) => before + i).filter((n, i) => i % 5 === 0 || n === whole.length - 1);
	for (const length of cuts) {
		await writeFile(join(dir, 'log'), whole);
		await truncate(join(dir, 'log'), length);
		const cut = await FileStore.open(dir);
		expect([length, await cut.get('a'), cut.damaged]).toEqual([length, 1, false]);
		// What is written next isn't hidden behind the cut line.
		await cut.set('b', 3);
		await cut.close();
		const after = await FileStore.open(dir);
		expect([length, await after.get('a'), await after.get('b')]).toEqual([length, 1, 3]);
		await after.close();
	}
});

test('a write that fails is told to who has the store open, and nothing more is taken until it\'s opened anew', async () => {
	const store = await FileStore.open(dir);
	await store.set('a', 1);
	const told: unknown[] = [];
	store.onBroken = (e) => told.push(e);
	await rename(join(dir, 'values'), join(dir, 'away'));
	await expect(store.set('big', big(1))).rejects.toThrow('ENOENT');
	await rename(join(dir, 'away'), join(dir, 'values'));
	await expect(store.set('a', 2)).rejects.toThrow('ENOENT');
	expect(told).toHaveLength(1);
	await store.close();
	expect(await valueOf('a')).toBe(1);
	const again = await FileStore.open(dir);
	await again.set('big', big(1));
	await again.close();
	expect(await valueOf('big')).toEqual(big(1));
});

test('what must be sure is on the disk itself before its write is done, and what comes along with it; the rest doesn\'t wait for that', async () => {
	const store = await FileStore.open(dir);
	const { file } = store as unknown as { file: { datasync: () => Promise<void> } };
	const sync = file.datasync.bind(file);
	let synced = 0;
	file.datasync = async () => {
		await sync();
		synced++;
	};
	await store.set('a', 1);
	expect(synced).toBe(0);
	await store.set('b', 2, true);
	expect(synced).toBe(1);
	await Promise.all([store.set('c', 3), store.set('d', big(4), true)]);
	expect(synced).toBe(2);

	// The disk refusing that is a failed write like any other.
	file.datasync = () => Promise.reject(new Error('EIO'));
	await expect(store.set('b', 5, true)).rejects.toThrow('EIO');
	await store.close();
	expect([await valueOf('b'), await valueOf('c'), await valueOf('d')]).toEqual([2, 3, big(4)]);
});

test('a value\'s file without its line is removed at the next start', async () => {
	await (await FileStore.open(dir)).close();
	await writeFile(join(dir, 'values', 'orphan'), 'x');
	await (await FileStore.open(dir)).close();
	expect(await values()).toEqual([]);
});

test('a log damaged in its middle begins anew, and keeps the damaged one aside', async () => {
	const store = await FileStore.open(dir);
	for (let i = 0; i < 5; i++) await store.set('k', i);
	await store.close();
	const text = await readFile(join(dir, 'log'), 'utf8');
	await writeFile(join(dir, 'log'), text.replace('"t":"2"', '"t":"9"'));
	const again = await FileStore.open(dir);
	expect(again.damaged).toBe(true);
	expect(await again.keys('')).toEqual([]);
	expect(await readdir(dir)).toContain('log.damaged');
	await again.set('k', 1);
	await again.close();
	expect(await valueOf('k')).toBe(1);
});

test('a value\'s file that a power cut lost makes the store begin anew, rather than never open again', async () => {
	const store = await FileStore.open(dir);
	await store.set('doc:x', big(1));
	await store.set('small', 1);
	await store.close();
	for (const name of await values()) await rm(join(dir, 'values', name));
	const again = await FileStore.open(dir);
	expect([again.damaged, await again.keys(''), await again.get('doc:x')]).toEqual([true, [], undefined]);
	await again.set('doc:x', big(2));
	await again.close();
	expect(await valueOf('doc:x')).toEqual(big(2));
});

test('the log is written anew once most of it is out of date', async () => {
	const store = await FileStore.open(dir);
	await store.set('big', big(1));
	for (let i = 0; i < 2500; i++) void store.set('counter', i);
	await store.set('last', 'x');
	await store.set('one more', 'x');
	expect((await readFile(join(dir, 'log'), 'utf8')).split('\n').length).toBeLessThan(100);
	await store.close();
	const again = await FileStore.open(dir);
	expect([await again.get('counter'), await again.get<Uint8Array>('big')]).toEqual([2499, big(1)]);
	await again.close();
	// A rewrite a kill left unfinished means nothing.
	await appendFile(join(dir, 'log.new'), 'half');
	expect(await valueOf('counter')).toBe(2499);
});
