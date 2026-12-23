import { afterEach, expect, test } from 'bun:test';
import { AgentApi } from '@oxidian/sync-client';
import { contentHash } from '@oxidian/content';
import { textOf, Y } from '@oxidian/notes';
import { encodeFrame, FRAME, LIMITS, toBase64, type Claim, type FileMeta } from '@oxidian/protocol';
import type { Reader } from '../src/core/access';
import { joinAgent, makeAgent, rawAs, type AgentDevice, type MadeAgent } from './agent-harness';
import { offline, online, until, World, type TestDevice } from './harness';

/** Claims: one agent machine at a time in a folder, over every way to write, and never in a person's way. */
let world: World;
afterEach(() => world.stop());

const EDIT = [{ path: 'Work', level: 'edit' as const }];

/** Its laptop's files: a note and a data file in the folder that gets claimed, and one beside it. */
async function start(): Promise<TestDevice> {
	world = new World();
	const laptop = await world.setup('Arthur');
	await online(laptop);
	laptop.fs.put('Work/Log/a.md', 'start\n');
	laptop.fs.put('Work/Log/data.csv', 'a,b\n');
	laptop.fs.put('Work/beside.md', 'beside\n');
	await world.settle(2);
	return laptop;
}

/** A machine whose engine is off, so only what the test sends counts as hearing from it. */
async function machine(made: MadeAgent): Promise<AgentDevice> {
	const joined = await joinAgent(world, made);
	await offline(joined);
	return joined;
}

const codeOf = (call: Promise<unknown>) => call.then(() => 'ok', (e: { code: string }) => e.code);
const claimsSeenBy = async (d: TestDevice) => (await new AgentApi(d.engine.api).folders()).claims;
const filesOf = async (d: TestDevice) => Object.fromEntries((await d.engine.api.snapshot()).files.map((f) => [f.path, f])) as Record<string, FileMeta>;

/** An update that puts `text` at the start of a new, empty note. */
function typed(text: string): string {
	const doc = new Y.Doc();
	textOf(doc).insert(0, text);
	return toBase64(Y.encodeStateAsUpdate(doc));
}

test('one machine holds a folder; the others are refused over every route, and people never are', async () => {
	const laptop = await start();
	const made = await makeAgent(laptop, 'Claude', EDIT);
	const holder = await machine(made);
	const second = await machine(made);
	const other = await machine(await makeAgent(laptop, 'Other', EDIT));
	const claim = await holder.calls.claim('Work/Log');
	expect(claim).toMatchObject({ folder: 'Work/Log', name: 'Claude', machine: 'cloud-1', mine: true });

	const files = await filesOf(laptop);
	const note = files['Work/Log/a.md'];
	const data = files['Work/Log/data.csv'];
	const beside = files['Work/beside.md'];
	const hash = await contentHash([]);
	const ops: [string, object][] = [
		['a new note', { op: 'note', path: 'work/LOG/new.md', update: 'AAA=', mtime: 1 }],
		['a new file', { op: 'put', path: 'Work/Log/deep/new.txt', base: null, hash, size: 0, mtime: 1, chunks: [] }],
		['a new version', { op: 'put', path: data.path, fileId: data.fileId, base: data.version, hash, size: 0, mtime: 1, chunks: [] }],
		['a delete', { op: 'delete', fileId: data.fileId, base: data.version }],
		['a move out', { op: 'rename', fileId: data.fileId, to: 'Work/data.csv', base: data.version }],
		['a move in', { op: 'rename', fileId: beside.fileId, to: 'Work/Log/beside.md', base: beside.version }]
	];
	for (const [what, op] of ops) {
		// The other workspace's machine, and this workspace's second one alike.
		for (const d of [other, second]) {
			const [result] = (await rawAs(world, d, 'POST', 'commit', { ops: [op] })).body.results;
			expect([what, result.ok, result.code, result.current?.folder]).toEqual([what, false, 'claimed', 'Work/Log']);
		}
	}
	for (const d of [other, second]) {
		expect(await rawAs(world, d, 'POST', `notes/${note.fileId}`, { update: typed('other ') })).toMatchObject({ status: 409, body: { error: 'claimed', current: { folder: 'Work/Log', mine: false } } });
		const layout = { base: 0, replace: [note.fileId], svs: ['AA=='], segments: ['AAA='] };
		expect((await rawAs(world, d, 'POST', `notes/${note.fileId}/layout`, layout)).body.error).toBe('claimed');
	}

	// Its holder and a person write there as ever, and the others anywhere else.
	expect((await rawAs(world, holder, 'POST', `notes/${note.fileId}`, { update: typed('holder ') })).status).toBe(200);
	expect((await rawAs(world, laptop, 'POST', `notes/${note.fileId}`, { update: typed('person ') })).status).toBe(200);
	expect((await rawAs(world, other, 'POST', `notes/${beside.fileId}`, { update: typed('other ') })).status).toBe(200);
	const core = world.server.core(world.vault);
	expect(core.segments.text(note.fileId)).not.toContain('other');
	expect(core.segments.text(note.fileId)).toContain('holder');
	expect(core.segments.text(note.fileId)).toContain('person');
});

test('a live edit over the socket is refused in a claimed folder, and the note named', async () => {
	const laptop = await start();
	const holder = await machine(await makeAgent(laptop, 'Claude', EDIT));
	const other = await machine(await makeAgent(laptop, 'Other', EDIT));
	await holder.calls.claim('Work/Log');
	const note = (await filesOf(laptop))['Work/Log/a.md'];

	const ws = new WebSocket(other.engine.api.socketUrl(await other.engine.api.ticket()));
	const heard: { t: string; code?: string; file?: string }[] = [];
	ws.onmessage = (ev) => {
		if (typeof ev.data === 'string') heard.push(JSON.parse(ev.data));
	};
	await new Promise((resolve) => (ws.onopen = resolve));
	ws.send(JSON.stringify({ t: 'hello', v: 1 }));
	ws.send(JSON.stringify({ t: 'open', file: note.fileId, sv: 'AA==' }));
	const doc = new Y.Doc();
	textOf(doc).insert(0, 'other ');
	ws.send(encodeFrame({ type: FRAME.update, file: note.fileId, payload: Y.encodeStateAsUpdate(doc) }) as Uint8Array<ArrayBuffer>);
	await until(() => heard.some((m) => m.t === 'error'));
	ws.close();
	expect(heard.find((m) => m.t === 'error')).toMatchObject({ code: 'claimed', file: note.fileId });
	expect(world.server.core(world.vault).segments.text(note.fileId)).toBe('start\n');
});

test('claims never overlap, above or below, in any letter case; a machine’s own are joined', async () => {
	const laptop = await start();
	const holder = await machine(await makeAgent(laptop, 'Claude', EDIT));
	const other = await machine(await makeAgent(laptop, 'Other', EDIT));
	await holder.calls.claim('Work/Log');

	for (const folder of ['Work/Log', 'work/log', 'Work', 'Work/Log/deep']) expect([folder, await codeOf(other.calls.claim(folder))]).toEqual([folder, 'claimed']);
	const inTheWay = await other.calls.claim('WORK').catch((e: { detail: Claim }) => e.detail);
	expect(inTheWay).toMatchObject({ folder: 'Work/Log', name: 'Claude', mine: false });
	expect(await codeOf(other.calls.claim('Work/Logs'))).toBe('ok');

	// Below its own: the one it has. Above: the larger takes its place.
	expect((await holder.calls.claim('Work/Log/deep')).folder).toBe('Work/Log');
	expect(await codeOf(holder.calls.claim('Work'))).toBe('claimed');
	await other.calls.releaseClaim('Work/Logs');
	expect((await holder.calls.claim('Work')).folder).toBe('Work');
	expect((await claimsSeenBy(laptop)).map((c) => c.folder)).toEqual(['Work']);
});

test('a claim frees itself when its machine isn’t heard from, and lasts while it is', async () => {
	const laptop = await start();
	const holder = await machine(await makeAgent(laptop, 'Claude', EDIT));
	const other = await machine(await makeAgent(laptop, 'Other', EDIT));
	const first = await holder.calls.claim('Work/Log');
	expect(first.until - first.since).toBe(LIMITS.claimMs);

	// Any request of its machine is hearing from it.
	world.server.advance(4 * 60_000);
	await holder.calls.me();
	world.server.advance(4 * 60_000);
	expect(await codeOf(other.calls.claim('Work/Log'))).toBe('claimed');

	world.server.advance(61_000);
	// Heard from again only after it ran out: its folder is free, and stays so.
	await holder.calls.me();
	expect(await claimsSeenBy(laptop)).toEqual([]);
	expect((await other.calls.claim('Work/Log')).mine).toBe(true);
	expect(await codeOf(holder.calls.claim('Work/Log'))).toBe('claimed');
});

test('who may claim and who may free', async () => {
	const laptop = await start();
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	const made = await makeAgent(laptop, 'Claude', [...EDIT, { path: 'Read', level: 'read' }]);
	const holder = await machine(made);
	const second = await machine(made);
	for (const folder of ['Read', 'Diary', 'Work/.hidden', '.obsidian']) expect([folder, await codeOf(holder.calls.claim(folder))]).toEqual([folder, 'forbidden']);
	expect(await codeOf(new AgentApi(laptop.engine.api).claim('Work'))).toBe('forbidden');

	const calls = new AgentApi(laptop.engine.api);
	await world.settle(2);
	await holder.calls.claim('Work/Log');
	expect((await claimsSeenBy(basia)).map((c) => c.folder)).toEqual(['Work/Log']);
	expect(await codeOf(new AgentApi(basia.engine.api).releaseClaim('Work/Log'))).toBe('forbidden');
	expect(await codeOf(second.calls.releaseClaim('Work/Log'))).toBe('forbidden');
	expect(await claimsSeenBy(laptop)).toHaveLength(1);
	expect(await codeOf(calls.releaseClaim('work/log'))).toBe('ok');
	expect(await claimsSeenBy(laptop)).toEqual([]);
	// An admin frees another person's agent's too, as for one whose person is away.
	const hers = await machine(await makeAgent(basia, 'Hers', EDIT));
	await hers.calls.claim('Work/Log');
	expect(await codeOf(calls.releaseClaim('Work/Log'))).toBe('ok');
	expect(await claimsSeenBy(basia)).toEqual([]);
	// None there: fine.
	expect(await codeOf(calls.releaseClaim('Work/Log'))).toBe('ok');

	// A folder it may only read from now on isn't kept from the others; one it still edits is.
	await holder.calls.claim('Work/Log');
	await second.calls.claim('Work/Site');
	await calls.edit(made.agent.agentId, { folders: [{ path: 'Work', level: 'read' }, { path: 'Work/Site', level: 'edit' }] });
	expect((await claimsSeenBy(laptop)).map((c) => c.folder)).toEqual(['Work/Site']);
	await calls.edit(made.agent.agentId, { folders: EDIT });
	expect((await claimsSeenBy(laptop)).map((c) => c.folder)).toEqual(['Work/Site']);

	// A machine that's gone holds nothing.
	await holder.calls.claim('Work/Log');
	await calls.end(made.agent.agentId);
	expect(await claimsSeenBy(laptop)).toEqual([]);
});

test('a claim names its folder only to someone who may know of it', async () => {
	const laptop = await start();
	laptop.fs.put('Work/Secret plan/a.md', '---\nPrivate: true\n---\nmine\n');
	await world.settle(2);
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	const holder = await machine(await makeAgent(laptop, 'Trusted', EDIT, { includePrivate: true }));
	const other = await machine(await makeAgent(laptop, 'Other', EDIT));
	await holder.calls.claim('Work/Secret plan');

	expect((await claimsSeenBy(laptop)).map((c) => c.folder)).toEqual(['Work/Secret plan']);
	expect(await claimsSeenBy(other)).toEqual([]);
	expect(await claimsSeenBy(basia)).toEqual([]);
	// It is in the way all the same, by the folder the caller named.
	const inTheWay = await other.calls.claim('Work').catch((e: { detail: Claim }) => e.detail);
	expect(inTheWay).toMatchObject({ folder: 'Work', name: 'Trusted' });
	const heard = new TextDecoder().decode(Buffer.concat(world.server.sentToDevice(other.info.deviceId)));
	expect(heard).not.toContain('Secret plan');
});

test('a folder renamed by its person takes the claim along; a rename by someone else doesn’t', async () => {
	const laptop = await start();
	const holder = await machine(await makeAgent(laptop, 'Claude', EDIT));
	await holder.calls.claim('Work/Log/deep');
	const { folderState } = world.server.core(world.vault);
	folderState.folderMoved('Work/Log', 'Work/Journal', 'someone-else');
	expect((await claimsSeenBy(laptop)).map((c) => c.folder)).toEqual(['Work/Log/deep']);
	folderState.folderMoved('work/log', 'Work/Journal', laptop.info.personId);
	expect((await claimsSeenBy(laptop)).map((c) => [c.folder, c.machine])).toEqual([['Work/Journal/deep', expect.any(String)]]);
});

test('an agent’s write whose machine isn’t known counts as another’s', async () => {
	const laptop = await start();
	const holder = await machine(await makeAgent(laptop, 'Claude', EDIT));
	await holder.calls.claim('Work/Log');
	const { folderState } = world.server.core(world.vault);
	const reader: Reader = { person: laptop.info.personId, admin: false, agent: { agentId: holder.session.agent.agentId, folders: EDIT, hidden: [], includePrivate: false } };
	expect(() => folderState.beforeWrite(reader, null, 'Work/Log/a.md', 'edit')).toThrow('Another agent');
	expect(() => folderState.beforeWrite(reader, holder.info.deviceId, 'Work/Log/a.md', 'edit')).not.toThrow();
	expect(() => folderState.beforeWrite({ person: laptop.info.personId, admin: false }, null, 'Work/Log/a.md', 'edit')).not.toThrow();
});
