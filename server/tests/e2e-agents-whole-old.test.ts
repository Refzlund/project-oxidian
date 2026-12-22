import { afterEach, describe, expect, test } from 'bun:test';
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentApi, SyncEngine } from '@oxidian/sync-client';
import { SyncError } from '@oxidian/protocol';
import { makeAgent } from './agent-harness';
import { Box, linkTo } from './e2e-cli-harness';
import { online, randomBytes, SMALL_CHUNKS, until, World, type JoinOptions } from './harness';

/**
 * Old and new together: the engine and the server of an earlier release, from a checkout of it, beside today's.
 *
 *   git worktree add ../old <commit of a release> && (cd ../old && bun install)
 *   OXIDIAN_OLD=../old bun test e2e-agents-whole-old
 *
 * Skipped without one. Run 2026-12-22 against plugin 0.8.0 with server 0.3.0, the last of both from before agents.
 */
const OLD = process.env.OXIDIAN_OLD;
const LONG = 600_000;
const SOON = 60_000;

/** What of the old checkout is used here. Its modules are its own, down to Yjs: nothing is shared with today's. */
interface Old {
	client: Record<string, any>;
	startLocalServer: (options: object) => { url: string; stop(): Promise<void>; advance(ms: number): void };
}
const old = async (): Promise<Old> => ({
	client: await import(join(OLD!, 'packages/sync-client/src/index.ts')),
	startLocalServer: (await import(join(OLD!, 'server/src/local/server.ts'))).startLocalServer
});

interface Device {
	fs: { put(path: string, content: string | Uint8Array): void; text(path: string): string | undefined; files: Map<string, { bytes: Uint8Array }>; remove?(path: string): void };
	engine: SyncEngine;
	events: { type: string; value: unknown }[];
}
const stops: (() => Promise<unknown>)[] = [];
afterEach(async () => {
	for (const stop of stops.splice(0).reverse()) await stop();
}, LONG);

/** A device of a release, today's or an older one, that joined with an invite. */
async function device(client: Record<string, any>, server: string, vault: string, code: string, name: string, personName?: string): Promise<Device> {
	const keys = client.keysFrom(await client.generateKeys());
	const info = await client.claimInvite(fetch, server, vault, { code, personName, deviceName: name }, keys);
	return started(client, info, keys, name);
}
async function started(client: Record<string, any>, info: unknown, keys: unknown, name: string): Promise<Device> {
	const fs = new client.MemoryFs();
	const engine: SyncEngine = new client.SyncEngine({ fs, store: new client.MemoryStore(), keys, device: info, fetch, socket: (url: string) => new WebSocket(url), presence: { name, color: '#0a0' }, chunking: SMALL_CHUNKS, liveBatchMs: 0 });
	const events: Device['events'] = [];
	for (const type of ['conflict', 'removed', 'refused', 'error', 'paused', 'unsaved'] as const) engine.on(type, (value) => events.push({ type, value }));
	await engine.start();
	stops.push(() => engine.stop());
	return { fs, engine, events };
}

describe.skipIf(!OLD)('beside an earlier release', () => {
	test(
		'an old plugin on a new server syncs as before while an agent works, with its folders exact, claimed and in a lane',
		async () => {
			const { client } = await old();
			const world = new World();
			stops.push(() => world.stop());
			// One device is up to date: agents are made from it. The person's other one and another person's are not.
			const laptop = await world.setup('Arthur', { agent: { chunking: SMALL_CHUNKS } as JoinOptions['agent'] });
			await online(laptop);
			laptop.fs.put('Site/readme.md', '# Site\n');
			laptop.fs.put('Site/Claude/notes.md', 'start\n');
			laptop.fs.put('Site/Claude/Logs/old.md', 'from before\n');
			await world.settle();
			const { api } = laptop.engine;
			const desktop = await device(client, world.server.url, world.vault, await api.invite('device'), 'Desktop');
			const basia = await device(client, world.server.url, world.vault, await api.invite('person'), 'Hers', 'Basia');
			const olds = [desktop, basia];
			const both = (path: string, text: string | undefined) =>
				until(async () => {
					world.server.advance(31_000);
					for (const d of olds) await d.engine.syncNow();
					return olds.every((d) => d.fs.text(path) === text);
				}, SOON);
			await both('Site/readme.md', '# Site\n');

			const calls = new AgentApi(api);
			const made = await makeAgent(laptop, 'Claude', [{ path: 'Site', level: 'read' }, { path: 'Site/Claude', level: 'edit' }]);
			const box = await Box.make();
			stops.push(() => box.destroy());
			await box.ask('join', linkTo(world, made));
			await box.ask('add', 'Site');

			// The agent's work reaches them, notes and files; theirs reaches it.
			const bytes = randomBytes(150_000, 3);
			await box.put('Site/Claude/result.md', 'done\n');
			await box.put('Site/Claude/data.bin', bytes);
			expect((await box.ask('flush')).code).toBe(0);
			await both('Site/Claude/result.md', 'done\n');
			for (const d of olds) await until(async () => (await d.engine.syncNow(), Bun.deepEquals(d.fs.files.get('Site/Claude/data.bin')?.bytes, bytes)), SOON);
			desktop.fs.put('Site/Claude/result.md', 'done\nseen from the desktop\n');
			await desktop.engine.syncNow();
			await until(async () => (await box.text('Site/Claude/result.md')) === 'done\nseen from the desktop\n', SOON);

			// Live, in a note open in the old editor.
			const open = (await desktop.engine.openNote('Site/Claude/notes.md'))!;
			await appendFile(box.at('Site/Claude/notes.md'), 'from the agent\n');
			await until(() => open.text.toString() === 'start\nfrom the agent\n', SOON);
			open.text.insert(0, 'typed ');
			await until(async () => (await box.text('Site/Claude/notes.md')) === 'typed start\nfrom the agent\n', SOON);
			open.close();

			// A folder kept exact, claimed by the agent: what is in it still comes to an old device as it is, and goes.
			await calls.setExact('Site/Claude/Logs', true);
			expect((await box.ask('claim', 'Site/Claude/Logs')).code).toBe(0);
			await mkdir(box.at('Site/Claude/Logs'), { recursive: true });
			await box.put('Site/Claude/Logs/session.md', 'one\r\ntwo');
			expect((await box.ask('flush')).code).toBe(0);
			await both('Site/Claude/Logs/session.md', 'one\r\ntwo');
			desktop.fs.put('Site/Claude/Logs/old.md', 'from before\nand changed\n');
			await desktop.engine.syncNow();
			await until(async () => (await laptop.engine.syncNow(), laptop.fs.text('Site/Claude/Logs/old.md') === 'from before\nand changed\n'), SOON);
			expect(olds.flatMap((d) => d.events)).toEqual([]);
			// The one thing it can't: a new note there. It stays where it is, whole, and the rest goes on.
			desktop.fs.put('Site/Claude/Logs/new.md', 'made on the desktop\n');
			desktop.fs.put('Site/after.md', 'and this goes\n');
			await desktop.engine.syncNow();
			await until(async () => (await laptop.engine.syncNow(), laptop.fs.text('Site/after.md') === 'and this goes\n'), SOON);
			expect(desktop.fs.text('Site/Claude/Logs/new.md')).toBe('made on the desktop\n');
			expect((await api.snapshot()).files.map((f) => f.path)).not.toContain('Site/Claude/Logs/new.md');
			console.log('the old device said of a new note in an exact folder:', JSON.stringify(desktop.events));

			// A lane is a folder of files to them.
			const { folder } = (await box.ask('lane', 'open', 'better', '--base', 'Site')).json.lanes[0];
			await box.ask('lane', 'take', 'Site/readme.md');
			await box.put(`${folder}/readme.md`, '# Site\n\nbetter\n');
			expect((await box.ask('lane', 'diff')).json).toMatchObject({ ok: true });
			await both(`${folder}/readme.md`, '# Site\n\nbetter\n');
			const [lane] = await calls.lanes();
			const seen = Object.fromEntries((await calls.laneDiff(lane.laneId)).files.map((f) => [f.path, f.version]));
			expect((await calls.laneMerge(lane.laneId, { seen })).merged).toEqual(['readme.md']);
			await both('Site/readme.md', '# Site\n\nbetter\n');
			await both(`${folder}/readme.md`, undefined);
			expect(basia.events).toEqual([]);
			expect(olds.every((d) => d.engine.connected)).toBe(true);
		},
		LONG
	);

	test(
		'a new plugin on an old server syncs as before, and is told there are no agents',
		async () => {
			const { startLocalServer } = await old();
			const client = (await import('@oxidian/sync-client')) as Record<string, any>;
			const server = startLocalServer({ setupKey: 'setup-key', secret: 'test-secret', noteLogMs: 0 });
			stops.push(() => server.stop());
			const keys = client.keysFrom(await client.generateKeys());
			const laptop = await started(client, await client.setupVault(fetch, server.url, 'v', { setupKey: 'setup-key', personName: 'Arthur', deviceName: 'Laptop' }, keys), keys, 'Laptop');
			const phone = await device(client, server.url, 'v', await laptop.engine.api.invite('device'), 'Phone');
			const sync = async () => {
				for (const d of [laptop, phone, laptop, phone]) await d.engine.syncNow();
			};
			laptop.fs.put('Site/readme.md', '# Site\n');
			laptop.fs.put('Site/data.bin', randomBytes(100_000, 9));
			await sync();
			expect(phone.fs.text('Site/readme.md')).toBe('# Site\n');
			expect(phone.fs.files.get('Site/data.bin')?.bytes.length).toBe(100_000);
			const open = (await phone.engine.openNote('Site/readme.md'))!;
			open.text.insert(0, 'typed ');
			await until(async () => (await laptop.engine.syncNow(), laptop.fs.text('Site/readme.md') === 'typed # Site\n'), SOON);
			open.close();
			laptop.fs.put('Site/more.md', 'more\n');
			await sync();
			expect(phone.fs.text('Site/more.md')).toBe('more\n');
			expect([...laptop.events, ...phone.events]).toEqual([]);

			// What the plugin takes for "update your server" (`isOldServer`), for everything about agents it asks.
			const calls = new AgentApi(laptop.engine.api);
			for (const ask of [() => calls.list(), () => calls.lanes(), () => calls.folders(), () => calls.setExact('Site', true), () => calls.create({ name: 'Claude', folders: [{ path: 'Site', level: 'edit' }] })]) {
				const e = await ask().then(() => null, (e: unknown) => e);
				expect([e instanceof SyncError, (e as SyncError).code]).toEqual([true, 'not-found']);
			}
			expect(laptop.engine.folderState()).toEqual({ exact: [], claims: [] });
		},
		LONG
	);
});
