import { makeAgent, type MadeAgent } from './agent-harness';
import { Box, inFront, type Runtime } from './e2e-cli-harness';
import { online, until, World, type JoinOptions, type TestDevice } from './harness';

/*
	What the tests of the built program start from: a laptop with a few files, a workspace on them, and machines to run it on.
	Each file of such tests calls `afterEach(clearStage, LONG)` and is short enough to run whole on a slow computer (each command
	is a process, so a test takes a minute or more there).
*/
export const LONG = 600_000;
export const FOLDERS = [
	{ path: 'Site', level: 'read' as const },
	{ path: 'Site/Claude', level: 'edit' as const }
];

/** The server of the test that runs, once it called `start`. */
export let world: World;
const boxes: Box[] = [];
const fronts: { stop(): Promise<void> }[] = [];

/** Ends and removes everything a test started. */
export async function clearStage(): Promise<void> {
	for (const box of boxes.splice(0)) await box.destroy();
	for (const f of fronts.splice(0)) await f.stop();
	await world?.stop();
}

export async function start(files: Record<string, string | Uint8Array> = {}): Promise<{ laptop: TestDevice; made: MadeAgent }> {
	world = new World();
	// Cuts files as every real device does, the program among them: with the tests' small pieces the same bytes would have
	// another content hash here, and each side would send the other's file back as changed.
	const laptop = await world.setup('Arthur', { agent: { chunking: undefined } as JoinOptions['agent'] });
	await online(laptop);
	for (const [path, content] of Object.entries({ 'Site/readme.md': '# Site\n', 'Site/Claude/notes.md': 'start\n', 'Diary/monday.md': 'secret diary words\n', ...files })) laptop.fs.put(path, content);
	await world.settle();
	return { laptop, made: await makeAgent(laptop, 'Claude', FOLDERS) };
}

export async function newBox(runtime?: Runtime): Promise<Box> {
	const box = await Box.make(runtime);
	boxes.push(box);
	return box;
}

/** Something to be stopped when the test ends: a server in front of the real one, or a proxy. */
export function toStop<T extends { stop(): Promise<void> }>(f: T): T {
	fronts.push(f);
	return f;
}
export const front = (...args: Parameters<typeof inFront>): ReturnType<typeof inFront> => toStop(inFront(...args));

/** Waits until a file has come to the laptop as `text`. */
export const has = (laptop: TestDevice, path: string, text: string): Promise<void> => until(async () => (await laptop.engine.syncNow(), laptop.fs.text(path) === text), 60_000);

/** The files the vault has now below a folder. */
export const inVault = async (laptop: TestDevice, below: string): Promise<string[]> => (await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted && f.path.startsWith(below)).map((f) => f.path).sort();
