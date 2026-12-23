import { afterEach, expect, test } from 'bun:test';
import { LIMITS, SyncError, type AgentFolder } from '@oxidian/protocol';
import { AgentApi } from '@oxidian/sync-client';
import { changesBetween, type Look } from '../../packages/cli/src/looks';
import { joinAgent, makeAgent, sentTo, type AgentDevice } from './agent-harness';
import { offline, online, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * A new file on an agent's machine that may be a missing one waits there. It goes on waiting whatever its owner does with the original,
 * until whoever works there says that it's meant: with a folder that a rule keeps from a guest, in a workspace that others see.
 */
let world: World;
afterEach(() => world.stop());

const FOLDERS: AgentFolder[] = [{ path: 'Work', level: 'edit' }];
const NOTE = 'Work/Quiet/letter.md';
const LETTER = '# The zebra letter\n\nWe meet on Tuesday at the old mill, and nobody but us knows why. Bring the red folder and the keys.\n\nAnna pays the first half in May. The rest follows once the roof is done, whatever the bank says by then.\n';
/** So much of the agent's own that a file with a part of the letter in it isn't taken for the letter. */
const OWN = `${Array.from({ length: 12 }, (_, i) => `Page ${i} of what was found in the archive about roofs, slates and gutters in the year ${1800 + 7 * i}.`).join('\n')}\n`;
const LIST = 'zebra,1\nhorse,2\ncow,3\ndonkey,4\nmule,5\n';

interface Place {
	ada: TestDevice;
	guest: TestDevice;
	agent: AgentDevice;
	/** The machine starts again, with what it has on its disk by then. */
	again(): Promise<void>;
	/** What the workspace has, from now on. */
	give(folders: AgentFolder[]): Promise<unknown>;
}

/** What a rule hides from the guest. */
const hide = (ada: TestDevice, guest: TestDevice, ...folders: string[]) => ada.engine.api.setRules(folders.map((folder, i) => ({ id: `r${i}`, filter: `file.inFolder("${folder}")`, who: [guest.info.personId], level: 'hidden' })));

/** @param hidden - the folders that a rule hides from the guest */
async function place(options: JoinOptions = {}, hidden = ['Work/Quiet'], more: Record<string, string> = {}): Promise<Place> {
	world = new World();
	const ada = await world.setup('Ada');
	await online(ada);
	const guest = await world.join(await ada.engine.api.invite('person'), 'Guest', 'laptop', 'Guest');
	await online(guest);
	await hide(ada, guest, ...hidden);
	for (const [path, text] of Object.entries({ ...more, 'Work/one.md': 'one\n', 'Work/two.md': 'two\n', 'Work/three.md': 'three\n', [NOTE]: LETTER, 'Work/Quiet/list.csv': LIST })) ada.fs.put(path, text);
	await world.settle(2);
	const made = await makeAgent(ada, 'Claude', FOLDERS);
	const deleteBrake = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };
	const agent = await joinAgent(world, made, ['Work'], { ...options, agent: { deleteBrake } });
	await agent.engine.syncNow();
	const again = async () => {
		at.agent = await joinAgent(world, made, ['Work'], { ...options, fs: at.agent.fs, store: at.agent.store, agent: { deleteBrake, formerDevice: at.agent.info.deviceId } as JoinOptions['agent'] });
		await at.agent.engine.idle();
	};
	const at: Place = { ada, guest, agent, again, give: (folders) => new AgentApi(ada.engine.api).edit(made.agent.agentId, { folders }) };
	return at;
}

/** Something is done on the agent's machine between two looks of the program, which then tells the engine what it told apart. */
async function does({ agent }: Place, act: (fs: AgentDevice['fs']) => unknown): Promise<void> {
	const inos = new Map([...agent.fs.files.keys()].map((path, i) => [path, i + 1]));
	const rename = agent.fs.rename.bind(agent.fs);
	agent.fs.rename = async (from, to) => (inos.set(to, inos.get(from)!), rename(from, to));
	const look = (): Look => ({ files: new Map([...agent.fs.files].filter(([path]) => !path.startsWith('.oxidian/')).map(([path, f]) => [path, { path, size: f.bytes.length, mtime: f.mtime, ino: inos.get(path) ?? inos.set(path, inos.size + 100).get(path)! }])), folders: new Map() });
	const before = look();
	await act(agent.fs);
	agent.fs.rename = rename;
	const { files, changed, deleted } = changesBetween(before, look());
	for (const { from, to } of files) agent.engine.fileRenamed(from, to);
	for (const path of changed) agent.engine.fileChanged(path);
	for (const path of deleted) agent.engine.fileDeleted(path);
	await agent.engine.idle();
}
const paths = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).sort();
const waiting = async ({ agent }: Place) => (await agent.engine.flush({ waitMs: 0 })).waiting.map((f) => f.path);
/** Whether the guest got any of what is closed to them. */
async function leaked({ guest }: Place): Promise<boolean> {
	world.server.advance(31_000);
	await world.settle(3);
	return sentTo(world, guest).includes('zebra');
}

for (const [from, to] of [[NOTE, 'Work/letter.txt'], [NOTE, 'Work/letter.mdx'], ['Work/Quiet/list.csv', 'Work/list.md']])
	test(`${from} renamed to ${to}, and nothing else, waits at once`, async () => {
		const at = await place();
		await does(at, (fs) => fs.rename(from, to));
		expect(await paths(at.ada)).not.toContain(to);
		expect(await waiting(at)).toEqual([to]);
		expect(await paths(at.ada)).not.toContain(to);
		expect(await leaked(at)).toBe(false);
	}, 40_000);

const TAKEN: AgentFolder[] = [...FOLDERS, { path: 'Work/Quiet', level: 'hidden' }];
for (const again of [false, true])
	test(`what was deleted is written to a new file, and waits: also once its folder is taken from the workspace${again ? ', and given back' : ''}`, async () => {
		const at = await place();
		await does(at, (fs) => fs.files.delete(NOTE));
		await at.agent.engine.syncNow();
		expect(await paths(at.ada)).not.toContain(NOTE);
		await does(at, (fs) => fs.put('Work/again.md', LETTER.replace('Tuesday', 'Friday')));
		expect(await waiting(at)).toEqual(['Work/again.md']);
		await at.give(TAKEN);
		await at.agent.engine.syncNow();
		expect(at.agent.engine.api.oneAudience).toBe(true);
		if (again) {
			await at.give(FOLDERS);
			await at.agent.engine.syncNow();
		}
		expect(await waiting(at)).toEqual(['Work/again.md']);
		expect(await leaked(at)).toBe(false);
	}, 40_000);

test('a part of a file waits also once the folder of that one was taken from the workspace and given back', async () => {
	const at = await place();
	await does(at, (fs) => {
		fs.put('Work/part.md', `${OWN}${LETTER.split('\n').slice(4).join('\n')}`);
		fs.files.delete(NOTE);
	});
	expect(await waiting(at)).toEqual(['Work/part.md']);
	await at.give(TAKEN);
	await at.agent.engine.syncNow();
	expect(await waiting(at)).toEqual(['Work/part.md']);
	await at.give(FOLDERS);
	await at.agent.engine.syncNow();
	expect(at.agent.fs.text(NOTE)).toBe(LETTER);
	expect(await waiting(at)).toEqual(['Work/part.md']);
	expect(await leaked(at)).toBe(false);
}, 40_000);

test('a part of a file waits also while the workspace’s files can’t be read anew, though its folder was taken from it', async () => {
	const at = await place();
	await does(at, (fs) => {
		fs.put('Work/part.md', `${OWN}${LETTER.split('\n').slice(4).join('\n')}`);
		fs.files.delete(NOTE);
	});
	expect(await waiting(at)).toEqual(['Work/part.md']);
	const { api } = at.agent.engine;
	const list = api.snapshot;
	let failed = 0;
	api.snapshot = async () => {
		await list();
		failed++;
		throw new SyncError('network');
	};
	await at.give(TAKEN);
	await until(() => failed > 0);
	expect(api.oneAudience).toBe(true);
	await does(at, (fs) => fs.put('Work/part.md', `${fs.text('Work/part.md')}One line more.\n`));
	expect(await paths(at.ada)).not.toContain('Work/part.md');
	api.snapshot = list;
	await at.agent.engine.syncNow();
	expect(await waiting(at)).toEqual(['Work/part.md']);
	expect(await leaked(at)).toBe(false);
}, 40_000);

test('a new file made of a table waits also once the owner of that one renamed it', async () => {
	const at = await place();
	await does(at, (fs) => {
		fs.put('Work/list.md', `${LIST}goat,6\n`);
		fs.files.delete('Work/Quiet/list.csv');
	});
	expect(await waiting(at)).toEqual(['Work/list.md']);
	await at.ada.fs.rename('Work/Quiet/list.csv', 'Work/Quiet/animals.csv');
	at.ada.engine.fileRenamed('Work/Quiet/list.csv', 'Work/Quiet/animals.csv');
	await at.ada.engine.syncNow();
	await at.agent.engine.syncNow();
	expect(at.agent.fs.files.has('Work/Quiet/animals.csv')).toBe(true);
	expect(await waiting(at)).toEqual(['Work/list.md']);
	expect(await leaked(at)).toBe(false);
}, 40_000);

for (const [when, part] of [['before', 'Work/part 2.md'], ['before', 'Work/part 2.csv'], ['as', 'Work/part 2.md'], ['together with the agent before', 'Work/part 2.md'], ['together with the agent before', 'Work/part 2.csv']] as const)
	test(`${part}, a part that others wrote in ${when} its original is deleted, is theirs too, and stays in the vault`, async () => {
		let meanwhile: (() => Promise<void>) | null = null;
		const at = await place({
			fetch: (async (url: string, init?: RequestInit) => {
				const answer = await fetch(url, init);
				if (meanwhile && /\/changes\?/.test(url)) {
					const act = meanwhile;
					meanwhile = null;
					await act();
				}
				return answer;
			}) as typeof fetch
		});
		const lines = LETTER.split('\n');
		await does(at, (fs) => (fs.put('Work/part 1.md', lines.slice(0, 4).join('\n')), fs.put(part, lines.slice(4).join('\n'))));
		expect(await waiting(at)).toEqual([]);
		await at.ada.engine.syncNow();
		const writes = async () => {
			at.ada.fs.put(part, `${at.ada.fs.text(part)}Her own words.\n`);
			await at.ada.engine.syncNow();
		};
		if (when === 'as') meanwhile = writes;
		else {
			await writes();
			if (when !== 'before') at.agent.fs.put(part, `The agent’s own line.\n${at.agent.fs.text(part)}`);
			await at.agent.engine.syncNow();
			await at.agent.engine.syncNow();
			expect(at.agent.fs.text(part)).toContain('Her own words.');
		}
		await does(at, (fs) => fs.files.delete(NOTE));
		await waiting(at);
		await waiting(at);
		expect(meanwhile).toBeNull();
		await at.ada.engine.syncNow();
		expect(await paths(at.ada)).toContain(part);
		expect(at.ada.fs.text(part)).toContain('Her own words.');
		if (when.startsWith('together')) expect(at.ada.fs.text(part)).toContain('The agent’s own line.');
	}, 40_000);

for (const fails of [0, 1])
	test(`moved while the program was off, and edited and renamed after ${fails ? 'a first read that failed' : 'the start'}, a file is still that one or waits`, async () => {
		let left = 0;
		const at = await place({ fetch: (async (url: string, init?: RequestInit) => (left && /\/changes\?/.test(url) ? (left--, new Response('{}', { status: 503 })) : fetch(url, init))) as typeof fetch });
		const before = await at.ada.engine.api.snapshot();
		await offline(at.agent);
		await at.agent.fs.rename(NOTE, 'Work/b.md');
		left = fails;
		await at.again();
		await does(at, async (fs) => {
			fs.put('Work/b.md', `${LETTER}One line more.\n`);
			await fs.rename('Work/b.md', 'Work/c.md');
		});
		expect(await leaked(at)).toBe(false);
		await waiting(at);
		expect(await leaked(at)).toBe(false);
		const after = await at.ada.engine.api.snapshot();
		expect(after.files.map((f) => f.fileId).sort()).toEqual(before.files.map((f) => f.fileId).sort());
	}, 40_000);

test('a file moved out of a folder that a rule hides meanwhile, with another text in its place, waits once the server is reached again', async () => {
	let down = false;
	const at = await place(
		{
			fetch: (async (url: string, init?: RequestInit) => {
				if (down) throw new TypeError('fetch failed');
				return fetch(url, init);
			}) as typeof fetch
		},
		[]
	);
	expect(at.agent.engine.api.oneAudience).toBe(true);
	down = true;
	(at.agent.engine as unknown as { conn: { stop(): void } }).conn.stop();
	const changed = does(at, async (fs) => {
		await fs.rename(NOTE, 'Work/out.md');
		fs.put(NOTE, 'Moved.\n');
	});
	await changed;
	await hide(at.ada, at.guest, 'Work/Quiet');
	down = false;
	await at.agent.engine.syncNow();
	expect(await waiting(at)).toEqual(['Work/out.md']);
	expect(await paths(at.ada)).not.toContain('Work/out.md');
}, 40_000);

test('what she wrote is hers also where the look at the agent’s own save merges it: its copy stays in the vault', async () => {
	const at = await place();
	const part = 'Work/part 2.md';
	await does(at, (fs) => fs.put(part, `${OWN}${LETTER.split('\n').slice(4).join('\n')}`));
	expect(await waiting(at)).toEqual([]);
	await at.ada.engine.syncNow();
	const inside = at.agent.engine as unknown as { conn: { stop(): void }; notes: { sync(id: string): Promise<unknown> }; enqueue(task: () => Promise<void>): void; syncPath(path: string): Promise<void> };
	inside.conn.stop();
	at.ada.fs.put(part, `${at.ada.fs.text(part)}Her own words.\n`);
	await at.ada.engine.syncNow();
	const id = at.agent.engine.fileIdOf(part)!;
	inside.enqueue(async () => {
		at.agent.fs.put(part, `The agent’s own line.\n${at.agent.fs.text(part)}`);
		await inside.notes.sync(id);
		await inside.syncPath(part);
	});
	await at.agent.engine.idle();
	at.agent.fs.files.delete(NOTE);
	for (let i = 0; i < 2; i++) await waiting(at);
	await at.ada.engine.syncNow();
	expect(at.ada.fs.text(part)).toContain('Her own words.');
}, 40_000);

test('pictures that were changed and moved with their names are still those, though they can’t be compared', async () => {
	const at = await place({}, ['Work/Quiet'], { 'Work/cow.png': '\u0000PNG a cow', 'Work/horse.png': '\u0000PNG a horse' });
	const idOf = async (path: string) => (await at.ada.engine.api.snapshot()).files.find((f) => f.path === path)?.fileId;
	const before = [await idOf('Work/cow.png'), await idOf('Work/horse.png')];
	await does(at, async (fs) => {
		for (const name of ['cow', 'horse']) {
			fs.put(`Work/${name}.png`, `\u0000PNG a ${name}, smaller`);
			await fs.rename(`Work/${name}.png`, `Work/Pictures/${name}.png`);
		}
	});
	expect(await waiting(at)).toEqual([]);
	expect([await idOf('Work/Pictures/cow.png'), await idOf('Work/Pictures/horse.png')]).toEqual(before);
}, 40_000);
