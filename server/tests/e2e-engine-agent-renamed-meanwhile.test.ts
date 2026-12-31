import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import type { SocketLike } from '@oxidian/sync-client';
import { joinAgent, makeAgent, type AgentDevice } from './agent-harness';
import { online, World, type JoinOptions, type TestDevice } from './harness';

/**
 * A file that an agent deletes before its machine has heard that somebody renamed it was deleted where it no longer is. It comes
 * back under its new name, as on a person's device, and stays in the vault for everyone, and `flush` says so once. One deleted under
 * its new name goes.
 */
let world: World;
afterEach(() => world.stop());

const deleteBrake = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };
/** Sockets that never open: nothing is heard but by asking. */
const noSocket = (_url: string): SocketLike => {
	const s: SocketLike = { binaryType: '', readyState: 0, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
	setTimeout(() => s.onclose?.({ code: 1006, reason: '' }), 0);
	return s;
};
const TEXT = { md: 'what it says\n', txt: 'what it says', png: '\u0000PNG a picture' };
type Kind = keyof typeof TEXT;

interface Place {
	ada: TestDevice;
	agent: AgentDevice;
	/** Another agent's machine, with the same files. */
	other: AgentDevice;
}
async function place(kind: Kind, options: JoinOptions = {}): Promise<Place> {
	world = new World();
	const ada = await world.setup('Ada');
	await online(ada);
	const files = { [`Work/a.${kind}`]: TEXT[kind], 'Work/one.md': 'one\n', 'Work/two.md': 'two\n', 'Work/three.md': 'three\n', 'Work/four.md': 'four\n' };
	for (const [path, text] of Object.entries(files)) ada.fs.put(path, text);
	await world.settle(2);
	const joined = async (name: string, more: JoinOptions) => {
		const d = await joinAgent(world, await makeAgent(ada, name, [{ path: 'Work', level: 'edit' }]), ['Work'], { socket: noSocket, ...more, agent: { deleteBrake } });
		await d.engine.flush();
		return d;
	};
	return { ada, agent: await joined('Claude', options), other: await joined('Codex', {}) };
}
/** The vault's files but for those that say nothing here, with their ids. */
const vault = async ({ ada }: Place) => Object.fromEntries((await ada.engine.api.snapshot()).files.flatMap((f) => (/\/(one|two|three|four)\.md$/.test(f.path) ? [] : [[f.path, f.fileId]])));
const here = ({ agent }: Place, path: string) => agent.fs.text(path);
async function rename(d: TestDevice, from: string, to: string): Promise<void> {
	await d.fs.rename(from, to);
	d.engine.fileRenamed(from, to);
	await d.engine.syncNow();
}
/** What flush says of files that are here again. */
const says = async ({ agent }: Place) => {
	const { done, waiting, refused, stopped } = await agent.engine.flush();
	expect([done, waiting, stopped]).toEqual([!refused.length, [], null]);
	return refused;
};
const renamed = (from: string, to: string) => ({ path: from, why: `It was renamed, moved, or given to somebody else in the vault before it was deleted here, so it's here again, at "${to}" now. If you still mean to delete it, delete it there.` });
const twice = async ({ agent }: Place) => {
	for (let i = 0; i < 2; i++) expect(await agent.engine.flush()).toMatchObject({ done: true, stopped: null });
};

for (const kind of Object.keys(TEXT) as Kind[])
	for (const who of ['its person', 'another agent'])
		test(`a file (.${kind}) deleted here before ${who}’s rename of it was heard of comes back under its new name`, async () => {
			const at = await place(kind);
			const [from, to] = [`Work/a.${kind}`, `Work/New/b.${kind}`];
			const id = (await vault(at))[from];
			await rename(who === 'its person' ? at.ada : at.other, from, to);
			at.agent.fs.files.delete(from);
			at.agent.engine.fileDeleted(from);
			expect(await says(at)).toEqual([renamed(from, to)]);
			await twice(at);
			expect(await vault(at)).toEqual({ [to]: id });
			expect([here(at, from), here(at, to)]).toEqual([undefined, TEXT[kind]]);
			// Deleted where it is now, it goes.
			at.agent.fs.files.delete(to);
			await twice(at);
			expect(await vault(at)).toEqual({});
		}, 30_000);

for (const kind of ['md', 'txt'] as const)
	test(`one (.${kind}) that can’t be written under its new name yet is no delete, now or at the next pass`, async () => {
		const at = await place(kind);
		const [from, to] = [`Work/a.${kind}`, `Work/b.${kind}`];
		const id = (await vault(at))[from];
		await rename(at.ada, from, to);
		at.agent.fs.files.delete(from);
		const fs = at.agent.fs as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
		const names = ['writeText', 'replaceText', 'write', 'rename', 'createText'].filter((name) => typeof fs[name] === 'function');
		for (const name of names) {
			const real = fs[name].bind(at.agent.fs);
			fs[name] = (...args) => (args.slice(0, 2).includes(to) ? Promise.reject(new Error(`EACCES: permission denied, open '${to}'`)) : real(...args));
		}
		for (let i = 0; i < 2; i++) expect((await at.agent.engine.flush()).waiting.map((f) => f.path)).toEqual([to]);
		expect(await vault(at)).toEqual({ [to]: id });
		for (const name of names) delete fs[name];
		expect(await says(at)).toEqual([renamed(from, to)]);
		await twice(at);
		expect([await vault(at), here(at, to)]).toEqual([{ [to]: id }, TEXT[kind]]);
	}, 30_000);

for (const wrote of [false, true])
	test(`a note deleted here in the moment its new name lands ${wrote ? 'comes back, as its person also wrote in it' : 'goes: it was deleted where it is'}`, async () => {
		const at = await place('md');
		await rename(at.ada, 'Work/a.md', 'Work/b.md');
		if (wrote) at.ada.fs.put('Work/b.md', `${TEXT.md}and more\n`);
		await at.ada.engine.syncNow();
		const { fs, engine } = at.agent;
		const real = fs.rename.bind(fs);
		let landed = 0;
		fs.rename = async (from, to) => {
			await real(from, to);
			landed++;
			fs.files.delete(to);
			engine.fileDeleted(to);
		};
		// (Deleted by the name it has, so what came back is what was written in it.)
		if (wrote) expect(await says(at)).toEqual([{ path: 'Work/b.md', why: expect.stringContaining('Someone else wrote in it') }]);
		await twice(at);
		expect(landed).toBe(1);
		expect([Object.keys(await vault(at)), here(at, 'Work/b.md')]).toEqual(wrote ? [['Work/b.md'], `${TEXT.md}and more\n`] : [[], undefined]);
	}, 30_000);

test('a note renamed there and back again before it was deleted here is here again too, and goes once it’s deleted once more', async () => {
	const at = await place('md');
	const before = await vault(at);
	await rename(at.ada, 'Work/a.md', 'Work/b.md');
	await rename(at.ada, 'Work/b.md', 'Work/a.md');
	at.agent.fs.files.delete('Work/a.md');
	expect(await says(at)).toEqual([{ path: 'Work/a.md', why: expect.stringContaining('delete it once more') }]);
	expect([await vault(at), here(at, 'Work/a.md')]).toEqual([before, TEXT.md]);
	at.agent.fs.files.delete('Work/a.md');
	await twice(at);
	expect(await vault(at)).toEqual({});
}, 30_000);

test('a note that was asked for again is no surprise under its new name', async () => {
	const at = await place('md');
	at.agent.fs.files.delete('Work/a.md');
	await rename(at.ada, 'Work/a.md', 'Work/b.md');
	// (As it's asked for, the rename is heard of first.)
	const end = at.agent.engine.wantBack(['Work']);
	await at.agent.engine.syncNow();
	await at.agent.engine.setDeviceMode('Work', 'keep');
	end();
	await twice(at);
	expect(here(at, 'Work/b.md')).toBe(TEXT.md);
}, 30_000);

test('a note deleted under the name this machine gave it itself goes, also when the answer to that move was lost', async () => {
	let lose = false;
	const at = await place('md', {
		fetch: (async (url: string, init?: RequestInit) => {
			const answer = await fetch(url, init);
			if (!lose || !/\/commit/.test(url)) return answer;
			lose = false;
			throw new TypeError('the connection was reset');
		}) as typeof fetch
	});
	const [from, to] = ['Work/a.md', 'Work/b.md'];
	lose = true;
	await at.agent.fs.rename(from, to);
	at.agent.engine.fileRenamed(from, to);
	await at.agent.engine.idle();
	expect([lose, Object.keys(await vault(at))]).toEqual([false, [to]]);
	at.agent.fs.files.delete(to);
	await at.agent.engine.flush();
	await twice(at);
	expect(await vault(at)).toEqual({});
	expect(here(at, to)).toBeUndefined();
}, 30_000);
