import { expect } from 'bun:test';
import { contentHash, hashChunk } from '@oxidian/content';
import { applyChange } from '@oxidian/notes';
import { LIMITS } from '@oxidian/protocol';
import type { Sql } from '../src/core/sql';
import { commitAs, joinAgent, makeAgent, type AgentDevice } from './agent-harness';
import { online, until, World, type TestDevice } from './harness';

/* What the tests of attachments that wait for their owner share: a vault, what is written in it, and what somebody is told of. */

export const DAY = 24 * 60 * 60 * 1000;
export const PRIVATE = '---\nPrivate: true\n---\n';
/** The vault of the test that runs, and the two who are in it from `start`. Ben isn't after `alone`. */
export let world: World;
export let ada: TestDevice;
export let ben: TestDevice;
/** How often each was told that something waits for them. */
let told: Map<TestDevice, number>;

/** A vault with Ada and Ben. */
export async function start(): Promise<void> {
	await alone();
	ben = await joins('Ben');
}
/** A vault with nobody but Ada. */
export async function alone(): Promise<void> {
	world = new World();
	told = new Map();
	ada = await world.setup('Ada');
	await starts(ada);
}
async function starts(d: TestDevice): Promise<void> {
	d.engine.on('waits-to-be-shared', () => void told.set(d, timesTold(d) + 1));
	await online(d);
}
export async function joins(name: string): Promise<TestDevice> {
	const d = await world.join(await ada.engine.api.invite('person'), name, `${name}'s laptop`, name);
	await starts(d);
	return d;
}
export const access = async (folder: string, includePrivate = false): Promise<AgentDevice> => joinAgent(world, await makeAgent(ada, 'Claude', [{ path: folder, level: 'edit' }], { includePrivate }), [folder]);

const core = () => world.server.core(world.vault);
export const sql = () => (core() as unknown as { sql: Sql }).sql;
export const timesTold = (d: TestDevice) => told.get(d) ?? 0;
/** Whether somebody is told of something as this is done, or soon after. */
export async function tells(d: TestDevice, change: () => Promise<unknown>): Promise<boolean> {
	await world.settle();
	told.clear();
	await change();
	await world.settle();
	return timesTold(d) > 0;
}

export const save = (d: TestDevice, path: string, text: string) => {
	d.fs.put(path, text);
	d.engine.fileChanged(path);
};
export async function write(d: TestDevice, path: string, text: string): Promise<void> {
	save(d, path, text);
	await world.settle();
}
/** Sends a file past the engine: a new one, or the next version of one. */
export async function send(d: TestDevice, path: string, text = path, over?: { fileId: string; version: number }) {
	const { bytes, hash, size } = await hashChunk(new TextEncoder().encode(text));
	await d.engine.api.putChunk(hash, bytes);
	const chunks = [{ hash, size }];
	return (await commitAs(world, d, { op: 'put', path, fileId: over?.fileId, base: over?.version ?? null, hash: await contentHash(chunks), size, mtime: 1, chunks }))[0];
}
export async function picture(path = 'Pics/boat.png', d = ada): Promise<void> {
	expect(await send(d, path)).toMatchObject({ ok: true });
	await world.settle();
}
/** Edits a note of Ada's by more than a note may hold, so that the text is kept on her device alone. `first`: what is done just before. */
export async function tooMuch(text: string, first?: () => Promise<void>): Promise<void> {
	await write(ada, 'Long.md', 'here\n');
	const note = (await ada.engine.openNote('Long.md'))!;
	const id = ada.engine.fileIdOf('Long.md')!;
	await until(() => (ada.engine as unknown as { notes: { isLive(id: string): boolean } }).notes.isLive(id));
	await first?.();
	applyChange(note.segments(), 0, 0, `${text}\n${'y'.repeat(LIMITS.segmentHardCap + 10)}`, 'editor');
	await until(() => ada.events.some((e) => e.type === 'refused'));
	note.close();
}
/** A note that was there with these in it, and goes on without. */
export async function letGo(embeds = '![[boat.png]]', d = ada): Promise<void> {
	await write(d, 'Trip.md', `${PRIVATE}${embeds}\n`);
	await write(d, 'Trip.md', PRIVATE);
}
export const embedsOf = (n: number) => Array.from({ length: n }, (_, i) => `![[p${i}.png]]`).join(' ');

export const list = async (d = ada) => (await d.engine.api.heldFiles()).map(({ path, reason, unshown }) => ({ path, reason, unshown }));
export const waits = (path = 'Pics/boat.png') => ({ path, reason: 'held', unshown: true }) as const;
export const has = (d: TestDevice, path = 'Pics/boat.png') => d.fs.files.has(path);
