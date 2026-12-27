import { afterAll, beforeAll, expect, test } from 'bun:test';
import { conflictName } from '@oxidian/paths';
import { LIMITS } from '@oxidian/protocol';
import { offline, online, randomBytes, World, type TestDevice } from './harness';

/**
 * Conflict copies are capped so a bug or a loop can't flood the vault (YAOS once made 3,800): at most 3 a day for
 * one file and 200 in the vault. Past a cap the file waits, unchanged on its device, and the person is asked;
 * allowing more lets a few through.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let seed = 10;

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
	await online(phone);
	await world.settle();
});
afterAll(() => world.stop());

const copiesOf = (d: TestDevice, base: string) => [...d.fs.files.keys()].filter((p) => p.startsWith(`${base} (conflict`));

/** The phone, offline, changes the picture while the laptop does too: one clash. */
async function clash(path: string): Promise<Uint8Array> {
	await offline(phone);
	laptop.fs.put(path, randomBytes(3000, seed++));
	await world.settle();
	const mine = randomBytes(3000, seed++);
	phone.fs.put(path, mine);
	await online(phone);
	await world.settle();
	return mine;
}

test('a file that keeps clashing gets three copies a day, then waits unchanged and the person is asked', async () => {
	laptop.fs.put('Pics/loop.png', randomBytes(3000, seed++));
	await world.settle();
	for (let i = 0; i < LIMITS.conflictsPerFileDay; i++) await clash('Pics/loop.png');
	expect(copiesOf(phone, 'Pics/loop')).toHaveLength(3);
	const mine = await clash('Pics/loop.png');
	// No fourth copy; the phone's own version stays where it is, unsent and not overwritten.
	expect(copiesOf(phone, 'Pics/loop')).toHaveLength(3);
	expect(copiesOf(laptop, 'Pics/loop')).toHaveLength(3);
	expect(phone.fs.files.get('Pics/loop.png')?.bytes).toEqual(mine);
	expect(phone.events.filter((e) => e.type === 'conflict-cap').map((e) => e.value)).toEqual([{ path: 'Pics/loop.png', kind: 'file' }]);
	expect(phone.engine.progress.conflictCap).toEqual({ kind: 'file', paths: ['Pics/loop.png'] });
	expect(phone.engine.progress.state).toBe('incomplete');
	// More passes don't make one either.
	await world.settle();
	expect(copiesOf(phone, 'Pics/loop')).toHaveLength(3);

	// The person allows more: the clash is kept as a copy after all, and both devices agree again.
	phone.engine.allowConflicts();
	await world.settle();
	expect(copiesOf(phone, 'Pics/loop')).toHaveLength(4);
	expect(copiesOf(laptop, 'Pics/loop')).toHaveLength(4);
	expect(phone.fs.files.get('Pics/loop.png')?.bytes).toEqual(laptop.fs.files.get('Pics/loop.png')?.bytes);
	expect(phone.engine.progress.conflictCap).toBeNull();
});

test('a waiting file whose two versions are made the same is synced again, and nothing is asked any more', async () => {
	const path = 'Pics/same.png';
	laptop.fs.put(path, randomBytes(3000, seed++));
	await world.settle();
	for (let i = 0; i <= LIMITS.conflictsPerFileDay; i++) await clash(path);
	await clash('Pics/other.png');
	for (let i = 0; i < 3; i++) await phone.engine.flush({ waitMs: 0 });
	expect(phone.engine.progress.conflictCap).toEqual({ kind: 'file', paths: [path] });
	expect(phone.events.filter((e) => e.type === 'conflict-cap' && (e.value as { path: string }).path === path)).toHaveLength(1);

	phone.fs.put(path, laptop.fs.files.get(path)!.bytes);
	await world.settle();
	expect(phone.engine.progress.conflictCap).toBeNull();
	expect(phone.engine.progress.state).toBe('idle');
	// The next clash of that day waits again, and is told anew.
	await clash(path);
	expect(phone.engine.progress.conflictCap?.paths).toEqual([path]);
	expect(phone.events.filter((e) => e.type === 'conflict-cap' && (e.value as { path: string }).path === path)).toHaveLength(2);
	phone.engine.allowConflicts();
	await world.settle();
	expect(phone.engine.progress.conflictCap).toBeNull();
});

test('a day later the file gets copies again by itself', async () => {
	const realNow = Date.now;
	Date.now = () => realNow() + 25 * 60 * 60_000;
	try {
		laptop.fs.put('Pics/later.png', randomBytes(3000, seed++));
		await world.settle();
		// The phone's log still holds the four from "yesterday" for another file; this one is new.
		await clash('Pics/later.png');
		expect(copiesOf(phone, 'Pics/later')).toHaveLength(1);
		const log = await phone.store.get<{ path: string; at: number }[]>('conflict-log');
		expect(log!.some((c) => c.path === 'Pics/loop.png')).toBe(false);
	} finally {
		Date.now = realNow;
	}
});

test('a vault already holding 200 conflict copies makes no more until allowed', async () => {
	const at = Date.now();
	for (let i = 0; i < LIMITS.conflictsInVault; i++) laptop.fs.put(conflictName(`Old/file${i}.txt`, 'Someone', '', at), `old ${i}\n`);
	await world.settle();
	laptop.fs.put('Pics/vault.png', randomBytes(3000, seed++));
	await world.settle();
	const mine = await clash('Pics/vault.png');
	expect(copiesOf(phone, 'Pics/vault')).toHaveLength(0);
	expect(phone.fs.files.get('Pics/vault.png')?.bytes).toEqual(mine);
	expect(phone.events.some((e) => e.type === 'conflict-cap' && (e.value as { kind: string }).kind === 'vault')).toBe(true);
	phone.engine.allowConflicts();
	await world.settle();
	expect(copiesOf(phone, 'Pics/vault')).toHaveLength(1);
});

type Inner = {
	ctx: { conflictLog: { path: string; at: number }[]; clock: { now(): number }; fs: { writeText(p: string, t: string): Promise<void> } };
	notes: { layoutConflict(id: string, t: string): void };
	tree: { get(p: string): { fileId: string } };
};
const fill = (d: TestDevice, path: string) => {
	const e = d.engine as unknown as Inner;
	const now = e.ctx.clock.now();
	for (let i = 0; i < LIMITS.conflictsPerFileDay; i++) e.ctx.conflictLog.push({ path, at: now });
};

test('edits that clash with a note�s new segments, past a cap, are kept in .oxidian/unsaved and the person is asked', async () => {
	laptop.fs.put('Segs.md', 'hello\n');
	await world.settle();
	const e = laptop.engine as unknown as Inner;
	fill(laptop, 'Segs.md');
	e.notes.layoutConflict(e.tree.get('Segs.md').fileId, 'MY OFFLINE PARAGRAPH that did not merge\n');
	await world.settle();
	const kept = [...laptop.fs.files.keys()].filter((p) => p.startsWith('.oxidian/unsaved/') && (laptop.fs.text(p) ?? '').includes('MY OFFLINE PARAGRAPH'));
	expect(kept).toHaveLength(1);
	expect(laptop.events.some((x) => x.type === 'unsaved')).toBe(true);
	expect(laptop.engine.progress.conflictCap?.paths).toContain('Segs.md');
	laptop.engine.allowConflicts();
	await world.settle();
});

test('a note waiting past a cap is not bound to an editor, so opening it never overwrites the waiting version', async () => {
	laptop.fs.put('Clash.md', 'x = 1\n');
	await world.settle();
	const fs = (phone.engine as unknown as Inner).ctx.fs;
	const write = fs.writeText.bind(fs);
	// The phone's file is busy (another program has it), so the laptop's change can't be written there yet...
	fs.writeText = async (p, t) => {
		if (p === 'Clash.md') throw new Error('EBUSY');
		return write(p, t);
	};
	laptop.fs.put('Clash.md', 'x = 2\n');
	await world.settle();
	// ...and that program writes its own change.
	phone.fs.put('Clash.md', 'x = 3 PHONE version I care about\n');
	fs.writeText = write;
	fill(phone, 'Clash.md');
	await world.settle();
	expect(phone.fs.text('Clash.md')).toBe('x = 3 PHONE version I care about\n');
	expect(phone.engine.progress.conflictCap?.paths).toContain('Clash.md');
	expect(await phone.engine.openNote('Clash.md')).toBeNull();
	await world.settle();
	expect(phone.fs.text('Clash.md')).toBe('x = 3 PHONE version I care about\n');
	// Allowed: the phone's version becomes a conflict copy, and the note follows the server.
	phone.engine.allowConflicts();
	await world.settle();
	expect(copiesOf(phone, 'Clash').some((p) => phone.fs.text(p) === 'x = 3 PHONE version I care about\n')).toBe(true);
	expect(phone.fs.text('Clash.md')).toBe(laptop.fs.text('Clash.md'));
});

test('a note left for the next pass (this pass made its copies) gets its copy when it is opened, never overwritten', async () => {
	laptop.fs.put('Pass.md', 'x = 1\n');
	await world.settle();
	const e = phone.engine as unknown as Inner & { ctx: { conflicts: number } };
	const fs = e.ctx.fs;
	const write = fs.writeText.bind(fs);
	fs.writeText = async (p, t) => {
		if (p === 'Pass.md') throw new Error('EBUSY');
		return write(p, t);
	};
	laptop.fs.put('Pass.md', 'x = 2\n');
	await world.settle();
	phone.fs.put('Pass.md', 'x = 3 PHONE version\n');
	fs.writeText = write;
	// A pass already made its 20 copies (the vault's cap, from the test before, is allowed past for this file).
	e.ctx.conflicts = LIMITS.conflictsPerPass;
	(e.ctx as unknown as { conflictAllowed: Set<string> }).conflictAllowed.add('Pass.md');
	const live = await phone.engine.openNote('Pass.md');
	expect(live).not.toBeNull();
	live!.close();
	await world.settle();
	expect(copiesOf(phone, 'Pass').some((p) => phone.fs.text(p) === 'x = 3 PHONE version\n')).toBe(true);
	expect(phone.fs.text('Pass.md')).toBe('x = 2\n');
});
