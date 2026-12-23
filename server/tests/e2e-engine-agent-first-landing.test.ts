import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { MemoryFs, MemoryStore } from '@oxidian/sync-client';
import { joinAgent, makeAgent, type AgentDevice } from './agent-harness';
import { offline, online, snapshot, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * A file that comes down to an agent's machine for the first time has no record until it's there. What the machine knows of it has to
 * outlive a program that is killed in between, or the file is a new one at the next start: back in the vault though its owner deleted
 * it, or where its owner took it away from. `Shared` is open to a guest and `Work` isn't, and the workspace has both.
 */
let world: World;
afterEach(() => world.stop());

const BRAKE = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };
const TEXT = 'the zebra plan\nfor the winter\nwith the old boat and two oars\n';
const KEEP = { 'Shared/keep.md': 'keep\n', 'Work/keep.md': 'keep\n' };
/** What is left of the machine: its disk and its store. */
type Left = Pick<AgentDevice, 'fs' | 'store'>;

const paths = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).sort();
const filesOn = (d: { fs: MemoryFs }) => Object.fromEntries(Object.entries(snapshot(d.fs)).filter(([path]) => path !== '.oxidian/folder-id'));
const later = async (): Promise<void> => {
	world.server.advance(31_000);
	await world.settle(3);
};

async function vault(files: Record<string, string> = {}): Promise<{ ada: TestDevice; guest: TestDevice; join: (left?: Left, options?: JoinOptions) => Promise<AgentDevice> }> {
	world = new World();
	const ada = await world.setup('Ada');
	await online(ada);
	for (const [path, text] of Object.entries({ ...KEEP, ...files })) ada.fs.put(path, text);
	await world.settle(2);
	const guest = await world.join(await ada.engine.api.invite('person'), 'Guest', 'laptop', 'Guest');
	await online(guest);
	await ada.engine.api.setRules([{ id: 'r', filter: '!file.inFolder("Shared")', who: [guest.info.personId], level: 'hidden' }]);
	await later();
	const made = await makeAgent(ada, 'Claude', [{ path: 'Work', level: 'edit' }, { path: 'Shared', level: 'edit' }]);
	let formerDevice: string | undefined;
	return {
		ada,
		guest,
		async join({ fs, store } = { fs: new MemoryFs(), store: new MemoryStore() }, options = {}) {
			const device = await joinAgent(world, made, ['Work', 'Shared'], { ...options, fs, store, agent: { deleteBrake: BRAKE, ...(formerDevice ? { formerDevice } : {}) } as JoinOptions['agent'] });
			formerDevice = device.info.deviceId;
			return device;
		}
	};
}

/**
 * A file comes down for the first time, and the program is killed the moment it is at its path, or just before.
 * @param mine - a file whoever works there made at that path: before it came, or while it goes up itself
 */
async function killedAsItCame(ada: TestDevice, join: (left?: Left, options?: JoinOptions) => Promise<AgentDevice>, path: string, when: 'before' | 'after' = 'after', mine?: 'made before' | 'going up'): Promise<Left> {
	let goesUp: (() => Promise<void>) | null = null;
	const first = await join(undefined, {
		fetch: (async (url: string, init?: RequestInit) => {
			const act = init?.method === 'POST' && /\/commit$/.test(url) ? goesUp : null;
			if (act) goesUp = null;
			await act?.();
			return fetch(url, init);
		}) as typeof fetch
	});
	await first.engine.syncNow();
	let left: Left | null = null;
	const take = () => {
		if (left) return;
		left = { fs: new MemoryFs(), store: new MemoryStore() };
		for (const [at, file] of first.fs.files) left.fs.files.set(at, file);
		for (const [key, value] of structuredClone(first.store.data)) left.store.data.set(key, value);
	};
	const [replaceText, write] = [first.fs.replaceText.bind(first.fs), first.fs.write.bind(first.fs)];
	first.fs.replaceText = async (at, was, text) => {
		if (at === path && when === 'before') take();
		const done = await replaceText(at, was, text);
		if (at === path) take();
		return done;
	};
	first.fs.write = async (at, content, where) => {
		const landed = await write(at, content, where && (async () => {
			const landing = await where();
			if (at === path && when === 'before') take();
			return landing;
		}));
		if (at === path) take();
		return landed;
	};
	const comes = async (): Promise<void> => {
		ada.fs.put(path, TEXT);
		await ada.engine.syncNow();
		world.server.advance(31_000);
	};
	if (mine === 'going up') goesUp = comes;
	if (mine) first.fs.put(path, 'mine\n');
	if (mine !== 'going up') await comes();
	await first.engine.syncNow();
	// A picture or table may still be held on the server then, until its device has said what embeds it, or for half a minute more.
	for (let i = 0; i < 20 && left === null; i++) {
		await world.settle(1);
		world.server.advance(31_000);
		await first.engine.syncNow();
	}
	await offline(first);
	expect([left === null, goesUp]).toEqual([false, null]);
	return left!;
}

/** What its owner did with the file before the program ran again. */
const THEN: Record<string, (ada: TestDevice, path: string) => Promise<unknown>> = {
	'made it Private': async (ada, path) => ada.engine.api.setPathSetting('file', (await ada.engine.api.snapshot()).files.find((f) => f.path === path)!.fileId, 'hidden'),
	'moved it to a folder the guest has not': async (ada, path) => {
		await ada.fs.rename(path, path.replace('Shared', 'Work'));
		ada.engine.fileRenamed(path, path.replace('Shared', 'Work'));
	},
	'deleted it': async (ada, path) => ada.fs.files.delete(path)
};
for (const [how, then] of Object.entries(THEN))
	for (const path of ['Shared/plan.md', 'Shared/plan.csv'])
		for (const [also, write] of [['', null], [', and written to there', (text: string) => `${text}mine\n`]] as const)
			test(`killed as ${path} came down the first time, its owner then ${how}${also}: it isn’t a new file`, async () => {
				const { ada, guest, join } = await vault();
				const left = await killedAsItCame(ada, join, path);
				await then(ada, path);
				await ada.engine.syncNow();
				await later();
				const before = await paths(ada);
				await until(() => !guest.fs.files.has(path));
				if (write) left.fs.put(path, write(TEXT));

				const agent = await join(left);
				expect((await agent.engine.flush()).stopped).toBeNull();
				await later();
				expect(await paths(ada)).toEqual(before);
				expect(filesOn(guest)).toEqual({ 'Shared/keep.md': 'keep\n' });
				// What was written there isn't lost.
				if (write) expect([...agent.fs.files.keys()].some((at) => new TextDecoder().decode(agent.fs.files.get(at)!.bytes).includes('mine'))).toBe(true);
			}, 40_000);

for (const mine of ['made before', 'going up'] as const)
	for (const path of ['Shared/plan.md', 'Shared/plan.csv'])
		test(`the same where one of its own was at ${path}, ${mine}`, async () => {
			const { ada, guest, join } = await vault();
			const left = await killedAsItCame(ada, join, path, 'after', mine);
			expect(left.fs.text(path)).toBe(TEXT);
			ada.fs.files.delete(path);
			await ada.engine.syncNow();
			await later();

			const agent = await join(left);
			await agent.engine.flush();
			await later();
			expect(await paths(ada)).not.toContain(path);
			expect(JSON.stringify(filesOn(guest))).not.toContain('zebra');
			expect(Object.values(snapshot(agent.fs))).toContainEqual(path.endsWith('md') ? 'mine\n' : '<5 bytes>');
		}, 40_000);

for (const when of ['before', 'after'] as const)
	for (const path of ['Work/plan.md', 'Work/plan.csv'])
		test(`killed just ${when} ${path} came down the first time, it’s the same file at the next start, moved to a folder the guest has or not`, async () => {
			const { ada, guest, join } = await vault();
			const left = await killedAsItCame(ada, join, path, when);
			const before = await paths(ada);
			const to = path.replace('Work', 'Shared');
			if (when === 'after') await left.fs.rename(path, to);

			const agent = await join(left);
			const { waiting, stopped } = await agent.engine.flush();
			expect([waiting.map((f) => f.path), stopped]).toEqual([when === 'after' ? [to] : [], null]);
			await later();
			expect(await paths(ada)).toEqual(before);
			expect(filesOn(guest)).toEqual({ 'Shared/keep.md': 'keep\n' });
			expect(new TextDecoder().decode(agent.fs.files.get(path)?.bytes)).toBe(TEXT);
			// Nothing of it is left to look at the next time.
			expect(await agent.store.keys('coming:')).toEqual([]);
		}, 40_000);

test('killed as a table came down with another text, and moved before the next start, it waits', async () => {
	const { ada, guest, join } = await vault({ 'Work/list.csv': 'horse,2\ncow,3\n' });
	const left = await killedAsItCame(ada, join, 'Work/list.csv');
	const before = await paths(ada);
	await left.fs.rename('Work/list.csv', 'Shared/animals.csv');

	const agent = await join(left);
	expect((await agent.engine.flush()).waiting.map((f) => f.path)).toEqual(['Shared/animals.csv']);
	await later();
	expect(await paths(ada)).toEqual(before);
	expect(JSON.stringify(filesOn(guest))).toBe(JSON.stringify({ 'Shared/keep.md': 'keep\n' }));
}, 40_000);

test('a file its owner moves goes along here too where another file has its new path, and isn’t sent again where it was', async () => {
	const { ada, guest, join } = await vault({ 'Shared/list.csv': 'zebra,1\n' });
	const agent = await join();
	await agent.engine.syncNow();
	await offline(agent);
	await ada.fs.rename('Shared/list.csv', 'Work/list.csv');
	ada.engine.fileRenamed('Shared/list.csv', 'Work/list.csv');
	await ada.engine.syncNow();
	await later();
	// The very same text, so nothing clashes.
	agent.fs.put('Work/list.csv', 'zebra,1\n');

	const again = await join(agent);
	await again.engine.flush();
	await later();
	expect((await paths(ada)).filter((path) => !path.includes('(conflict'))).toEqual(['Shared/keep.md', 'Work/keep.md', 'Work/list.csv']);
	expect(filesOn(guest)).toEqual({ 'Shared/keep.md': 'keep\n' });
	expect(again.fs.files.has('Shared/list.csv')).toBe(false);
}, 40_000);
