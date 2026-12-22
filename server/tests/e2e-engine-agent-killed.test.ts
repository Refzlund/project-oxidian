import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { MemoryFs, MemoryStore } from '@oxidian/sync-client';
import { joinAgent, makeAgent, sentTo, type AgentDevice } from './agent-harness';
import { offline, online, snapshot, World, type JoinOptions, type TestDevice } from './harness';

/**
 * An agent's program killed just before or after it writes a change to a note of its owner's own folder, and the note moved before it
 * starts again: it's still that note, or it waits, and nobody else gets a word of it.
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

async function vault(): Promise<{ ada: TestDevice; basia: TestDevice; join: (from?: Remains) => Promise<AgentDevice> }> {
	world = new World();
	const ada = await world.setup('Ada');
	await online(ada);
	ada.fs.put('Work/keep.md', 'keep\n');
	await world.settle(2);
	await ada.engine.api.setPathSetting('folder', 'Work/Quiet', 'hidden');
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
			const device = await joinAgent(world, made, ['Work'], { fs, store, agent: { deleteBrake: BRAKE, ...(former ? { formerDevice: former } : {}) } as JoinOptions['agent'] });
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

for (const [how, then] of Object.entries(THEN)) {
	for (const [when, what, meanwhile] of (['before', 'after'] as const).flatMap((when) => Object.keys(CHANGES).flatMap((what) => ['', ', and deleted by its owner meanwhile'].map((also) => [when, what as keyof typeof CHANGES, also] as const))))
			test(`killed just ${when} ${what} was written, then ${how}${meanwhile}`, async () => {
				const { ada, basia, join } = await vault();
				ada.fs.put(NOTE, TEXT);
				await world.settle(2);
				const first = await join();
				await first.engine.syncNow();
				expect(first.fs.text(NOTE)).toBe(TEXT);
				const before = await ids(ada);
				const killed = killedAt(first, when);
				ada.fs.put(NOTE, CHANGES[what]);
				await ada.engine.syncNow();
				world.server.advance(31_000);
				await first.engine.syncNow();
				await offline(first);
				const disk = new MemoryFs();
				for (const [path, file] of killed.left!.files) disk.files.set(path, file);
				await then(disk, NOTE);
				if (meanwhile) {
					ada.fs.files.delete(NOTE);
					await ada.engine.syncNow();
				}
				const { waiting, stopped } = await settled(ada, basia, await join({ files: disk.files, data: killed.left!.data }));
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
