import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { MemoryFs, MemoryStore, type SocketLike } from '@oxidian/sync-client';
import { joinAgent, makeAgent, olderServer, sentTo, type AgentDevice } from './agent-harness';
import { offline, online, snapshot, World, type JoinOptions, type TestDevice } from './harness';

/**
 * An agent's program killed just before or after it writes a change to a note that is closed to others, and the note moved or written
 * to before it starts again: it's still that note, or it waits, and nobody else gets a word of it.
 * → NOTE: told by what the note held before, and by what was being written (`TreeRecord.swap`). One that had only just come down for
 *   the first time has no record yet, and isn't covered.
 */
let world: World;
afterEach(() => world.stop());

const FOLDERS = [{ path: 'Work', level: 'edit' as const }];
const BRAKE = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };
const NOTE = 'Work/Quiet/plan.md';
const TEXT = 'the zebra plan\nfor the winter\nwith the old boat and two oars\n';
/** What its owner made of it. */
const CHANGES = { 'a change to the note': `${TEXT}and for the spring\n`, 'another text in the note': '# The zebra again\n\nNothing of it stays as it was: the coast, a tent, and two weeks in June.\n' };
const ids = async (d: TestDevice) => Object.fromEntries((await d.engine.api.snapshot()).files.map((f) => [f.path, f.fileId]).sort());

/** What was done with the note while the program was off. */
const THEN: Record<string, (fs: MemoryFs, at: string) => Promise<void> | void> = {
	moved: (fs, at) => fs.rename(at, 'Work/Open/plan.md'),
	'moved to another name': (fs, at) => fs.rename(at, 'Work/Open/winter.md'),
	'moved to another name, and changed': (fs, at) => {
		fs.put('Work/Open/winter.md', `${fs.text(at)}one more line\n`);
		fs.files.delete(at);
	},
	'moved as another kind of file': (fs, at) => fs.rename(at, 'Work/Open/winter.txt'),
	'moved with only half of it written': (fs, at) => {
		fs.put('Work/Open/winter.md', fs.text(at)!.slice(0, 34));
		fs.files.delete(at);
	}
};

/** The machine as it was at the moment something happened: its disk and its store, and nothing of what was in memory. */
interface Remains {
	files: MemoryFs['files'];
	data: Map<string, unknown>;
}

/**
 * @param closed - what closes the note: its folder, or a mark of its own in a folder that is open to others
 * @param options - how its machine is joined. Otherwise with a server that leaves it to the machine what may go up as a new file
 */
async function vault(closed: 'folder' | 'file' = 'folder', options: JoinOptions = { fetch: olderServer() }): Promise<{ ada: TestDevice; basia: TestDevice; join: (from?: Remains) => Promise<AgentDevice> }> {
	world = new World();
	const ada = await world.setup('Ada');
	await online(ada);
	ada.fs.put('Work/keep.md', 'keep\n');
	ada.fs.put(NOTE, TEXT);
	await world.settle(2);
	await ada.engine.api.setPathSetting(closed, closed === 'folder' ? 'Work/Quiet' : (await ids(ada))[NOTE], 'hidden');
	const basia = await world.join(await ada.engine.api.invite('person'), 'Basia', 'laptop', 'Basia');
	await online(basia);
	const made = await makeAgent(ada, 'Claude', FOLDERS, { includePrivate: true });
	let former: string | undefined;
	return {
		ada,
		basia,
		async join(from) {
			const fs = new MemoryFs();
			const store = new MemoryStore();
			for (const [path, file] of from?.files ?? []) fs.files.set(path, file);
			for (const [key, value] of from?.data ?? []) store.data.set(key, value);
			const device = await joinAgent(world, made, ['Work'], { ...options, fs, store, agent: { deleteBrake: BRAKE, ...(former ? { formerDevice: former } : {}) } as JoinOptions['agent'] });
			former = device.info.deviceId;
			return device;
		}
	};
}

/** Keeps what is there the moment the note is about to be written, or just was. */
function killedAt(agent: AgentDevice, when: 'before' | 'after'): { left: Remains | null } {
	const out: { left: Remains | null } = { left: null };
	const take = () => (out.left ??= { files: new Map(agent.fs.files), data: structuredClone(agent.store.data) });
	const { fs } = agent;
	const [replaceText, writeText] = [fs.replaceText.bind(fs), fs.writeText.bind(fs)];
	fs.replaceText = async (path, was, text) => {
		if (path === NOTE && when === 'before') take();
		const done = await replaceText(path, was, text);
		if (path === NOTE) take();
		return done;
	};
	fs.writeText = async (path, text) => {
		if (path === NOTE && when === 'before') take();
		await writeText(path, text);
		if (path === NOTE) take();
	};
	return out;
}

/** After the machine started again: nobody else has a word of the note, and its owner lost nothing. */
async function settled(ada: TestDevice, basia: TestDevice, agent: AgentDevice): Promise<{ waiting: string[]; stopped: string | null }> {
	await agent.engine.flush();
	const { waiting, stopped } = await agent.engine.flush();
	world.server.advance(31_000);
	await world.settle(4);
	expect(sentTo(world, basia)).not.toContain('zebra');
	expect(Object.values(snapshot(basia.fs)).join('\n')).not.toContain('zebra');
	return { waiting: waiting.map((f) => f.path), stopped };
}

/** Sockets that never open: the log is read once a pass. */
const noSocket = (_url: string): SocketLike => {
	const s: SocketLike = { binaryType: '', readyState: 0, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
	setTimeout(() => s.onclose?.({ code: 1006, reason: '' }), 0);
	return s;
};

/** The machine's program killed as it wrote the owner's change to the note: what is left of it. */
async function killedWriting(ada: TestDevice, join: (from?: Remains) => Promise<AgentDevice>, when: 'before' | 'after', change: string): Promise<{ disk: MemoryFs; data: Remains['data'] }> {
	const first = await join();
	await first.engine.syncNow();
	expect(first.fs.text(NOTE)).toBe(TEXT);
	const killed = killedAt(first, when);
	ada.fs.put(NOTE, change);
	await ada.engine.syncNow();
	world.server.advance(31_000);
	await first.engine.syncNow();
	await offline(first);
	const disk = new MemoryFs();
	for (const [path, file] of killed.left!.files) disk.files.set(path, file);
	return { disk, data: killed.left!.data };
}

for (const [how, then] of Object.entries(THEN)) {
	for (const [when, what, meanwhile] of (['before', 'after'] as const).flatMap((when) => Object.keys(CHANGES).flatMap((what) => ['', ', and deleted by its owner meanwhile'].map((also) => [when, what as keyof typeof CHANGES, also] as const))))
			test(`killed just ${when} ${what} was written, then ${how}${meanwhile}`, async () => {
				const { ada, basia, join } = await vault();
				const before = await ids(ada);
				const { disk, data } = await killedWriting(ada, join, when, CHANGES[what]);
				await then(disk, NOTE);
				if (meanwhile) {
					ada.fs.files.delete(NOTE);
					await ada.engine.syncNow();
				}
				const { waiting, stopped } = await settled(ada, basia, await join({ files: disk.files, data }));
				const after = await ids(ada);
				expect(stopped).toBeNull();
				const at = [...disk.files.keys()].find((path) => path.startsWith('Work/Open/'))!;
				if (meanwhile) return expect(Object.keys(after)).toEqual(['Work/keep.md']);
				// It is the same note, moved; or, where that isn't sure, it's where it was, and the other one waits. Nothing is new.
				if (at in after) expect(after).toEqual({ 'Work/keep.md': before['Work/keep.md'], [at]: before[NOTE] });
				else expect([after, waiting]).toEqual([before, [at]]);
				if (at in after && what === 'a change to the note' && !how.includes('half')) expect(ada.fs.text(at)?.startsWith(TEXT)).toBe(true);
			}, 40_000);
}

// (What is new then waits for its owner at the server, so nothing has to wait here.)
for (const [how, then] of Object.entries(THEN))
	test(`killed just before another text in the note was written, then ${how}: with a server that says what it keeps, nothing waits here, and nobody else gets it`, async () => {
		const { ada, basia, join } = await vault('folder', {});
		const { disk, data } = await killedWriting(ada, join, 'before', CHANGES['another text in the note']);
		await then(disk, NOTE);
		const { waiting, stopped } = await settled(ada, basia, await join({ files: disk.files, data }));
		expect({ waiting, stopped }).toEqual({ waiting: [], stopped: null });
		const at = [...disk.files.keys()].find((path) => path.startsWith('Work/Open/'))!;
		await ada.engine.syncNow();
		expect([...ada.fs.files.keys()].some((path) => path === at || path.startsWith(`${at.replace(/\.\w+$/, '')} (conflict`))).toBe(true);
	}, 40_000);

/** What whoever works there made of the note, where it is, while the program was off. */
const WROTE: Record<string, (text: string) => string> = {
	'a line added': (text) => `a line of my own\n${text}`,
	'cut off after two lines': (text) => `${text.split('\n').slice(0, 2).join('\n')}\n`,
	emptied: () => ''
};
for (const [how, write] of Object.entries(WROTE))
	for (const when of ['before', 'after'] as const)
		for (const meanwhile of ['', ', and deleted by its owner meanwhile'])
			test(`killed just ${when} a change to the note was written, then ${how} where it is${meanwhile}`, async () => {
				const { ada, basia, join } = await vault('file');
				const before = await ids(ada);
				const { disk, data } = await killedWriting(ada, join, when, CHANGES['a change to the note']);
				const mine = write(disk.text(NOTE)!);
				disk.put(NOTE, mine);
				if (meanwhile) {
					ada.fs.files.delete(NOTE);
					await ada.engine.syncNow();
				}
				const agent = await join({ files: disk.files, data });
				const { waiting, stopped } = await settled(ada, basia, agent);
				expect(stopped).toBeNull();
				// Nothing is new in the vault, or back there, and what was written is merged or kept.
				if (meanwhile) {
					expect([Object.keys(await ids(ada)), waiting]).toEqual([['Work/keep.md'], []]);
					return expect(agent.fs.text(`.oxidian/unsaved/${NOTE}`)).toBe(mine);
				}
				expect(await ids(ada)).toEqual(before);
				const theirs = CHANGES['a change to the note'];
				if (how === 'a line added') return expect([ada.fs.text(NOTE), waiting]).toEqual([`a line of my own\n${theirs}`, []]);
				expect(ada.fs.text(NOTE)).toBe(theirs);
				expect(waiting).toEqual([expect.stringContaining('Work/Quiet/plan (conflict')]);
				expect(agent.fs.text(waiting[0])).toBe(mine);
			}, 40_000);

/** Tries at writing it back that fail: at the third, the pass that would delete it is over. */
const FAILS: Record<string, number> = { 'the first try fails': 1, 'three tries fail': 3, 'the first try is cut short as the program is killed': 0 };
for (const [how, tries] of Object.entries(FAILS))
	test(`deleted there just after its owner changed it, a note is put back, also when ${how}`, async () => {
		const { ada, basia, join } = await vault('folder', { socket: noSocket, fetch: olderServer() });
		const before = await ids(ada);
		let agent = await join();
		await agent.engine.syncNow();
		const killed = killedAt(agent, 'before');
		let left = tries;
		if (tries) {
			const { fs } = agent;
			const replaceText = fs.replaceText.bind(fs);
			fs.replaceText = (path, was, text) => {
				if (path !== NOTE || !left) return replaceText(path, was, text);
				left--;
				throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
			};
		}
		agent.fs.files.delete(NOTE);
		ada.fs.put(NOTE, CHANGES['a change to the note']);
		await ada.engine.syncNow();
		world.server.advance(31_000);
		agent.engine.fileDeleted(NOTE);
		await agent.engine.syncNow();
		if (tries > 1) expect(await ids(ada)).toEqual(before);
		if (!tries) {
			await offline(agent);
			expect(killed.left!.files.has(NOTE)).toBe(false);
			agent = await join(killed.left!);
		}
		expect((await settled(ada, basia, agent)).stopped).toBeNull();
		expect([await ids(ada), left]).toEqual([before, 0]);
		for (const { fs } of [ada, agent]) expect(fs.text(NOTE)).toBe(CHANGES['a change to the note']);
	}, 40_000);
