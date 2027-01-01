import { afterEach, describe, expect, test } from 'bun:test';
import { LIMITS, type AgentFolder } from '@oxidian/protocol';
import { AgentApi, MemoryFs } from '@oxidian/sync-client';
import { joinAgent, makeAgent, type AgentDevice, type MadeAgent } from './agent-harness';
import { add, filesOn, waiting } from './fetching';
import { offline, online, World, type JoinOptions, type TestDevice } from './harness';

/**
 * A machine that keeps some folders asks for the server's list of those alone (`GET snapshot?below=`): the whole list of a large vault keeps
 * everybody else waiting. That a file isn't in such a list says nothing of a file elsewhere.
 */

let world: World;
afterEach(() => world.stop());

/** Lists that were asked for: each of some paths, or of everything. */
type Asked = (string[] | 'all')[];

/** A network that notes which lists are asked for. `older`: the server behind it doesn't know the question for some paths, and answers with everything. */
class Lists {
	asked: Asked = [];
	fails: RegExp | null = null;
	/** Runs before a list is asked for. */
	before: (paths: string[] | 'all') => unknown = () => {};
	constructor(private readonly older = false) {}

	readonly fetch = (async (url: string, init?: RequestInit) => {
		if (this.fails?.test(url)) return Response.json({ error: 'server-error' }, { status: 503 });
		const question = /\/snapshot(\?.*)?$/.exec(url);
		if (!question) return fetch(url, init);
		const paths = new URLSearchParams(question[1]).getAll('below');
		this.asked.push(paths.length ? paths : 'all');
		await this.before(this.asked.at(-1)!);
		return fetch(this.older ? url.replace(/\?.*/, '') : url, init);
	}) as typeof fetch;
	/** What was asked for since this was last called. */
	said(): Asked {
		return this.asked.splice(0).map((paths) => (paths === 'all' ? paths : paths.sort()));
	}
}

const FILES = { 'Work/In/a.txt': 'a', 'Work/In/b.txt': 'b', 'Work/In/c.md': 'c\n', 'Work/Two/d.txt': 'd', 'Work/Two/e.md': 'e\n', 'Work/f.txt': 'f', 'Else/g.md': 'g\n' };
const BRAKE = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };
const WORK: AgentFolder[] = [{ path: 'Work', level: 'edit' }];

async function laptopWith(files: Record<string, string>): Promise<TestDevice> {
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await world.settle(2);
	return laptop;
}
/** A machine of an access that keeps some folders, and is through with its first pass. */
async function machineOf(laptop: TestDevice, net: Lists, keep: string[], options: JoinOptions = {}): Promise<{ agent: AgentDevice; made: MadeAgent; edit: (folders: AgentFolder[]) => Promise<unknown> }> {
	const made = await makeAgent(laptop, 'Claude', WORK);
	const agent = await joinAgent(world, made, keep, { fetch: net.fetch, ...options });
	await agent.engine.syncNow();
	net.said();
	return { agent, made, edit: (folders) => new AgentApi(laptop.engine.api).edit(made.agent.agentId, { folders }) };
}
const only = (folder: string) => Object.fromEntries(Object.entries(FILES).filter(([path]) => path.startsWith(folder)));

describe('a folder is fetched', () => {
	for (const older of [false, true])
		test(`by a list of it, with what an earlier one left to come${older ? ', from a server that always lists everything' : ''}`, async () => {
			const laptop = await laptopWith(FILES);
			const net = new Lists(older);
			const { agent } = await machineOf(laptop, net, []);
			expect(await add(agent, 'Work/f.txt')).toEqual(['Work/f.txt']);
			expect(net.said()).toEqual([['Work/f.txt']]);

			net.fails = /\/chunks\//;
			await add(agent, 'Work/In');
			expect([filesOn(agent), waiting(agent)]).toEqual([{ 'Work/In/c.md': 'c\n', 'Work/f.txt': 'f' }, ['Work/In']]);
			net.said();
			// The next one fetches both, by one list that has both.
			net.before = () => void (net.fails = null);
			expect((await add(agent, 'Work/Two')).sort()).toEqual(['Work/In/a.txt', 'Work/In/b.txt', 'Work/Two/d.txt', 'Work/Two/e.md']);
			expect([net.said(), waiting(agent)]).toEqual([[['Work/In', 'Work/Two']], []]);
			expect(filesOn(agent)).toEqual(only('Work/'));
		});

	test('and a part that is found to be missing meanwhile isn’t off the list by one without it', async () => {
		class Locked extends MemoryFs {
			locked = '';
			override async stat(path: string) {
				if (path === this.locked) throw new Error('locked by another program');
				return super.stat(path);
			}
		}
		for (const older of [false, true]) {
			const laptop = await laptopWith(FILES);
			const net = new Lists(older);
			const fs = new Locked();
			const { agent } = await machineOf(laptop, net, ['Work/In'], { fs, agent: { deleteBrake: BRAKE } });
			// Missing here, and asked for again while nobody can look at its place.
			fs.files.delete('Work/In/a.txt');
			fs.locked = 'Work/In/a.txt';
			const end = agent.engine.wantBack(['Work/In']);
			await add(agent, 'Work/In');
			end();
			expect(Object.keys(filesOn(agent))).toEqual(['Work/In/b.txt', 'Work/In/c.md']);
			net.said();
			net.before = () => void (fs.locked = '');
			expect((await add(agent, 'Work/Two')).sort()).toEqual(['Work/In/a.txt', 'Work/Two/d.txt', 'Work/Two/e.md']);
			// (One that has everything is enough.)
			expect(net.said()).toEqual(older ? [['Work/Two']] : [['Work/Two'], ['Work/In/a.txt', 'Work/Two']]);
			expect([filesOn(agent), waiting(agent)]).toEqual([{ ...only('Work/In'), ...only('Work/Two') }, []]);
			await world.stop();
		}
	});

	test('by the whole list where its paths are too many, too long or none that a server takes', async () => {
		const laptop = await laptopWith(FILES);
		const net = new Lists();
		const { agent } = await machineOf(laptop, net, []);
		const list = async (...paths: string[]) => [(await agent.engine.api.snapshot(paths)).files.length, net.said()[0]];
		const many = Array.from({ length: LIMITS.belowMost }, (_, i) => `Work/${i}`);
		expect(await list('Work/In', 'Work/In')).toEqual([3, ['Work/In']]);
		expect(await list(...many)).toEqual([0, [...many].sort()]);
		for (const paths of [[...many, 'Work'], Array.from({ length: 10 }, (_, i) => `Work/${i}${'a'.repeat(900)}`), ['Work/In', ''], ['Work/In/'], ['Work/\ud800'], ['a'.repeat(1025)], []]) expect(await list(...paths)).toEqual([6, 'all']);
		// (In an address, a letter of these is nine.)
		expect(await list(...Array.from({ length: 10 }, (_, i) => `Work/${i}${'あ'.repeat(90)}`))).toEqual([6, 'all']);
	});
});

test('a person’s device that keeps a part asks for that, and for a folder that it renames and keeps only some of', async () => {
	const laptop = await laptopWith(FILES);
	const net = new Lists();
	const d = await world.join(await laptop.engine.api.invite('device'), 'Ada', "Ada's desktop", undefined, { fetch: net.fetch, joinChoices: { folders: [{ path: 'Work', mode: 'skip' }] } });
	await online(d);
	await d.engine.syncNow();
	net.said();
	const renamed = async (from: string, to: string) => {
		for (const path of Object.keys(filesOn(d)).filter((path) => path.startsWith(`${from}/`))) await d.fs.rename(path, to + path.slice(from.length));
		d.engine.folderRenamed(from, to);
		await d.engine.syncNow();
		await laptop.engine.syncNow();
	};
	expect((await d.engine.setDeviceMode('Work/In', 'keep')).downloaded.sort()).toEqual(Object.keys(only('Work/In')));
	expect(net.said()).toEqual([['Work/In']]);

	// What it doesn't keep goes along: at once, and later where it was out of reach.
	await renamed('Work', 'Job');
	expect([net.said(), Object.keys(filesOn(laptop)).sort()]).toEqual([[['Work']], Object.keys(FILES).map((path) => path.replace('Work/', 'Job/')).sort()]);
	net.fails = /./;
	await renamed('Job', 'Old');
	net.fails = null;
	await d.engine.syncNow();
	await laptop.engine.syncNow();
	expect([net.said(), Object.keys(filesOn(laptop)).sort()]).toEqual([[['Job']], Object.keys(FILES).map((path) => path.replace('Work/', 'Old/')).sort()]);
});

describe('when what an access may see has changed, its machine asks', () => {
	/** A machine that keeps `Work/In`, out of reach while the vault changes; and what it asks for once it is back. `asks`: what happens as it first asks for a list. */
	async function away(change: (laptop: TestDevice, edit: (folders: AgentFolder[]) => Promise<unknown>) => Promise<unknown>, how: { keep?: string[]; older?: boolean; asks?: (laptop: TestDevice) => Promise<unknown> } = {}) {
		const laptop = await laptopWith(FILES);
		const net = new Lists(how.older);
		const { agent, edit } = await machineOf(laptop, net, how.keep ?? ['Work/In']);
		await offline(agent);
		await change(laptop, edit);
		await laptop.engine.syncNow();
		world.server.advance(31_000);
		net.before = async () => {
			net.before = () => {};
			await how.asks?.(laptop);
		};
		await online(agent);
		await agent.engine.syncNow();
		return { laptop, net, agent, files: filesOn(agent), asked: net.said() };
	}
	const more: AgentFolder[] = [...WORK, { path: 'Else', level: 'read' }];
	const moved = async (laptop: TestDevice, from: string, to: string) => {
		await laptop.fs.rename(from, to);
		laptop.engine.fileRenamed(from, to);
		await laptop.engine.syncNow();
	};

	const { 'Work/In/a.txt': _, ...withoutA } = only('Work/In');

	test('for what it keeps, and for nothing else where all of it is there', async () => {
		const { files, asked } = await away((_, edit) => edit(more));
		expect([asked, files]).toEqual([[['Work/In']], only('Work/In')]);
	});

	test('for a file beside that by its name: one that was moved out is here where it is now', async () => {
		for (const first of ['the move', 'the change']) {
			const { files, asked, agent } = await away(async (laptop, edit) => {
				if (first === 'the change') await edit(more);
				await moved(laptop, 'Work/In/a.txt', 'Work/Two/a.txt');
				if (first === 'the move') await edit(more);
			});
			expect([first, asked, files, agent.events]).toEqual([first, [['Work/In', 'Work/Two/a.txt']], { ...withoutA, 'Work/Two/a.txt': 'a' }, []]);
			await world.stop();
		}
	});

	for (const older of [false, true])
		test(`for everything before one is gone that isn't there${older ? ', but where the server listed everything at once' : ''}`, async () => {
			const twice: Asked = older ? [['Work/In']] : [['Work/In'], 'all'];
			// Moved out just before it's asked: the log it read says nothing of that.
			const out = await away((_, edit) => edit(more), { older, asks: (laptop) => moved(laptop, 'Work/In/a.txt', 'Work/Two/a.txt') });
			expect([out.asked, out.files, out.agent.events]).toEqual([twice, { ...withoutA, 'Work/Two/a.txt': 'a' }, []]);
			await world.stop();

			// Lost: its person marked it, and what it may see changed.
			const lost = await away(async (laptop, edit) => {
				const file = (await laptop.engine.api.snapshot()).files.find(({ path }) => path === 'Work/In/a.txt')!;
				await laptop.engine.api.setPathSetting('file', file.fileId, 'hidden');
				await edit(more);
			}, { older });
			expect([lost.asked, lost.files, lost.agent.events.map(({ type }) => type)]).toEqual([twice, withoutA, ['file-removed']]);
		});

	test('and gets what is new there', async () => {
		const { files, asked } = await away(async (laptop, edit) => {
			await edit([...WORK, { path: 'Work/In', level: 'hidden' }]);
			laptop.fs.put('Work/In/new.txt', 'new');
			await laptop.engine.syncNow();
			world.server.advance(31_000);
			await edit(more);
		});
		expect([asked, files]).toEqual([[['Work/In']], { ...only('Work/In'), 'Work/In/new.txt': 'new' }]);
	});

	test('for everything at once, where it keeps everything but some folders', async () => {
		const { files, asked } = await away((_, edit) => edit(more), { keep: [''] });
		expect([asked, files]).toEqual([['all'], FILES]);
	});
});
