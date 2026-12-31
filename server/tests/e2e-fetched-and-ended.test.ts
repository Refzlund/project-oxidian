import { afterEach, describe, expect, test } from 'bun:test';
import type { MemoryStore } from '@oxidian/sync-client';
import { makeAgent, joinAgent } from './agent-harness';
import { add, deviceOf, Disk, filesOn, laptopWith, machineOf, Net, some, waiting } from './fetching';
import { offline, online, until, type JoinOptions, type TestDevice, type World } from './harness';
import { pairingOf, startFrom, stateOf, type KillPoint, type Run } from './kill-at-every-step';

/*
	A folder that comes down several files at once, many of them brought before their turn, and it ends in the middle: killed, out of room, or
	no longer let in. Nothing is half there or taken for here, the parts it was asked for stay listed, and the vault loses nothing.
*/
let last: { world: World };
afterEach(() => last.world.stop());

/** How far the vault's log is: as long as that is the same, nobody changed anything. */
const headOf = async (d: TestDevice) => (await d.engine.api.snapshot()).head;
const listOf = (store: MemoryStore) => (store.data.get('device-to-fetch') ?? []) as string[];
/** Files that a device takes for here, and aren't, or have something else in them than the vault has. */
const wrong = (d: { fs: TestDevice['fs']; store: MemoryStore }, all: Record<string, unknown>) => {
	const here = filesOn(d);
	const known = [...d.store.data.keys()].filter((key) => key.startsWith('tree:')).map((key) => key.slice('tree:'.length));
	return [...Object.keys(here).filter((path) => here[path] !== all[path]), ...known.filter((path) => path in all && !(path in here))];
};

describe('killed', () => {
	test('a person’s device, at every step: the next start brings the rest, and nobody else is told of anything', async () => {
		const files = some('Work', 10);
		const { laptop } = (last = await laptopWith({ ...files, 'Else.md': 'else\n' }));
		const d = await deviceOf(laptop, new Net());
		await offline(d);
		const [from, pairing, head] = [stateOf(d), pairingOf(d), await headOf(laptop)];
		/** Asks for the folder on a copy of the device, until it's here or the device is dead. */
		const asked = async (kill?: KillPoint): Promise<Run> => {
			const run = startFrom(from, pairing, { kill, ports: { transfers: 4 } });
			let isHere = false;
			void run.engine.start().then(() => run.engine.setDeviceMode('Work', 'keep')).then(() => (isHere = true));
			await until(() => isHere || run.power.cut, 20_000);
			run.kill();
			return run;
		};
		const whole = await asked();
		expect(filesOn(whole)).toEqual({ ...files, 'Else.md': 'else\n' });
		const { steps } = whole.power;
		expect(steps.length).toBeGreaterThan(30);

		let begun = 0;
		for (const [i, what] of steps.entries()) {
			const killed = await asked({ what, nth: steps.slice(0, i + 1).filter((step) => step === what).length });
			const at = `killed after "${what}" (${i})`;
			expect([at, wrong({ fs: killed.fs, store: killed.store }, { ...files, 'Else.md': 'else\n' })]).toEqual([at, []]);
			// (Before the choice is written down, nothing was asked for.)
			const isChosen = JSON.stringify(killed.store.data.get('device-modes')) !== JSON.stringify(from.data.get('device-modes'));
			if (isChosen && listOf(killed.store).length) begun++;
			const next = startFrom(stateOf(killed), pairing, { ports: { transfers: 4 } });
			await next.done();
			await next.engine.syncNow();
			await next.engine.stop();
			expect([at, filesOn(next), listOf(next.store)]).toEqual([at, isChosen ? { ...files, 'Else.md': 'else\n' } : { 'Else.md': 'else\n' }, []]);
		}
		expect(begun).toBeGreaterThan(20);
		expect(await headOf(laptop)).toBe(head);
	}, 120_000);

	test('an agent’s machine, at any moment: the next start brings the rest, and deletes nothing in the vault', async () => {
		const files = some('Work', 120);
		const { laptop, world } = (last = await laptopWith(files));
		const made = await makeAgent(laptop, 'Claude', [{ path: 'Work', level: 'edit' }]);
		const net = new Net(true);
		net.ms = () => 15;
		const d = await joinAgent(world, made, [], { fetch: net.fetch, transfers: 4 });
		await d.engine.syncNow();
		const head = await headOf(laptop);
		let isHere = false;
		const kept = add(d, 'Work').finally(() => (isHere = true));
		const moments: ReturnType<typeof stateOf>[] = [];
		while (!isHere) {
			moments.push(stateOf(d));
			await Bun.sleep(12);
		}
		await kept;
		await offline(d);
		expect(moments.length).toBeGreaterThan(8);
		for (const state of moments.filter((_, i) => i % Math.ceil(moments.length / 10) === 0)) {
			const store = d.store.constructor as new () => MemoryStore;
			const [fs, kept] = [new Disk(), new store()];
			for (const [path, file] of state.files) fs.files.set(path, { ...file });
			for (const [key, value] of state.data) kept.data.set(key, value);
			expect(wrong({ fs, store: kept }, files)).toEqual([]);
			const isAsked = listOf(kept).length || [...state.files.keys()].some((path) => path.startsWith('Work/'));
			const next = await joinAgent(world, made, [], { fs, store: kept, transfers: 4, agent: { formerDevice: d.info.deviceId } } as JoinOptions);
			await next.engine.syncNow();
			expect(filesOn(next)).toEqual(isAsked ? files : {});
			expect(waiting(next) ?? []).toEqual([]);
			await offline(next);
		}
		expect(await headOf(laptop)).toBe(head);
		expect(filesOn(laptop)).toEqual(files);
	}, 120_000);
});

for (const many of [true, false])
	test(`the access of an agent’s machine ends halfway${many ? ', with many brought before their turn' : ''}: nothing more is asked for, and what came is all it takes for here`, async () => {
		const files = some('Work', 120);
		const { laptop, world } = (last = await laptopWith(files));
		const [net, fs] = [new Net(many), new Disk()];
		const d = await machineOf(laptop, net, { fs });
		const ended: unknown[] = [];
		d.engine.events.on('signed-out', (value) => ended.push(value));
		fs.ms = 10;
		const kept = add(d, 'Work');
		const here = () => Object.keys(filesOn(d)).length;
		await until(() => here() > 20, 20_000);
		await laptop.engine.api.call('device');
		const { AgentApi } = await import('@oxidian/sync-client');
		const calls = new AgentApi(laptop.engine.api);
		await calls.end((await calls.list())[0].agentId);
		const asked = net.asked.length + net.together.length;
		await kept;
		expect(ended).toEqual([{ code: 'agent-ended' }]);
		expect(here()).toBeLessThan(120);
		// (Those that were under way, and the portion that comes next.)
		expect(net.asked.length + net.together.length - asked).toBeLessThanOrEqual(4 + 5);
		expect(wrong(d, files)).toEqual([]);
		expect(waiting(d)).toEqual(['Work']);
		const { notes, ctx } = d.engine as unknown as Record<'notes', { ahead: { bytes: number } }> & { ctx: { transfers: { ahead: { bytes: number } } } };
		expect([notes.ahead.bytes, ctx.transfers.ahead.bytes]).toEqual([0, 0]);
		await world.settle(1);
		expect(filesOn(laptop)).toEqual(files);
	}, 60_000);

for (const person of [false, true])
	test(`${person ? 'a person’s device' : 'an agent’s machine'} runs out of room halfway: what came is whole, each of the others is told of as missing, and all come once there is room`, async () => {
		const files = some('Work', 60);
		const { laptop, world } = (last = await laptopWith(files));
		const fs = new (class extends Disk {
			isFull = false;
			private room() {
				if (this.isFull) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
			}
			override async write(...args: Parameters<Disk['write']>) {
				this.room();
				return super.write(...args);
			}
			override async replaceText(...args: Parameters<Disk['replaceText']>) {
				this.room();
				return super.replaceText(...args);
			}
		})();
		const net = new Net(true);
		const d = await (person ? deviceOf : machineOf)(laptop, net, { fs });
		const head = await headOf(laptop);
		const kept = add(d, 'Work');
		await until(() => Object.keys(filesOn(d)).length > 15, 20_000);
		fs.isFull = true;
		const came = await kept;
		expect(came.sort()).toEqual(Object.keys(filesOn(d)).sort());
		expect(came.length).toBeLessThan(60);
		expect(wrong(d, files)).toEqual([]);
		expect(d.engine.progress.incomplete.failed).toBe(60 - came.length);
		await d.engine.syncNow();
		expect(Object.keys(filesOn(d)).length).toBe(came.length);
		fs.isFull = false;
		await d.engine.syncNow();
		await world.settle(1);
		expect([filesOn(d), d.engine.progress.incomplete.failed, waiting(d)]).toEqual([files, 0, []]);
		expect(await headOf(laptop)).toBe(head);
	}, 60_000);

test('others close the folder while a portion of it is here before its turn: in the end the machine has nothing of it, as with one that fetches each by itself', async () => {
	for (const many of [true, false]) {
		const files = some('Work', 80);
		const { laptop, world } = (last = await laptopWith({ ...files, 'Open/a.md': 'open\n' }));
		const [net, fs] = [new Net(many), new Disk()];
		const made = await makeAgent(laptop, 'Claude', [{ path: 'Work', level: 'edit' }, { path: 'Open', level: 'edit' }]);
		const d = await joinAgent(world, made, [], { fetch: net.fetch, transfers: 4, fs });
		await d.engine.syncNow();
		fs.ms = 10;
		const kept = add(d, 'Work');
		await until(() => Object.keys(filesOn(d)).length > 12, 20_000);
		await laptop.engine.api.setPathSetting('folder', 'Work', 'hidden');
		await kept;
		await world.settle(2);
		await d.engine.syncNow();
		expect([many, filesOn(d)]).toEqual([many, {}]);
		expect(filesOn(laptop)).toEqual({ ...files, 'Open/a.md': 'open\n' });
		if (many) await world.stop();
	}
}, 60_000);
