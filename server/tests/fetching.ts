import { MemoryFs, realClock, type Clock, type Landing } from '@oxidian/sync-client';
import { joinAgent, makeAgent, type AgentDevice } from './agent-harness';
import { online, snapshot, World, type JoinOptions, type TestDevice } from './harness';

/*
	What the tests of a fetched folder share: a network and a disk that say what was under way at once, and the devices.
*/

/**
 * A network whose downloads are counted, slowed down, and failed as a test says. The server behind it doesn't know the questions for many
 * files at once, and gives one with each request, unless `many`.
 */
export class Net {
	/** Each file's own request, in order: the last part of its address. */
	readonly asked: string[] = [];
	/** What was asked for many at once: the notes (ids) or chunks (hashes) of each request. */
	readonly together: string[][] = [];
	/** Of those for notes: how many bytes each answer might have. */
	readonly room: number[] = [];
	private now = 0;
	/** The most files under way at once that were asked for by themselves. */
	most = 0;
	lists = 0;
	/** How long each of them takes, and the server's list. */
	ms: () => number = () => 5;
	/** How long each takes by `clock`, which only they move: what a device learns of the line by it is the same on a machine that has a lot to do. */
	takes: () => number = () => 5;
	private time = 0;
	private readonly began = Date.now();
	readonly clock: Clock = { now: () => this.began + this.time, after: realClock.after };
	/** What a file's own request comes to instead of the server's answer; it throws (rejects) for one that gets none. */
	instead: (asked: string, nth: number) => Response | void | Promise<Response | void> = () => {};
	/** The same for each request, whatever it asks for: the server's own trouble, or the line's. */
	always: (url: string) => Response | void = () => {};
	/** Changes the list before the device reads it. */
	list: (files: any[]) => any[] = (files) => files;

	/** @param many - whether it gives many files with one request; or what it answers instead */
	constructor(public many: boolean | (() => Response | Promise<Response>) = false) {}

	readonly fetch = (async (url: string, init?: RequestInit) => {
		const [, what] = /\/((?:chunks|notes)\/[^/?]+)(?:\?.*)?$/.exec(url) ?? [];
		const isFile = !!what && (init?.method ?? 'GET') === 'GET';
		const instead = isFile ? undefined : this.always(url);
		if (instead) return instead;
		if (/\/snapshot\b/.test(url)) {
			this.lists++;
			const through = this.goesBy();
			await Bun.sleep(this.ms());
			const answer = (await (await fetch(url, init)).json()) as { files: any[] };
			through();
			return Response.json({ ...answer, files: this.list(answer.files) });
		}
		if (/\/(notes\/states|chunks\/bundle)$/.test(url)) {
			const { ids, hashes, most } = JSON.parse(init!.body as string) as { ids?: string[]; hashes?: string[]; most: number };
			this.together.push(ids ?? hashes!);
			if (ids) this.room.push(most);
			// (It takes `states` for a note, and says that this is no change to one.)
			const older = () => Response.json({ error: ids ? 'bad-request' : 'not-found' }, { status: ids ? 400 : 404 });
			const through = this.goesBy();
			await Bun.sleep(this.ms());
			const { many } = this;
			try {
				return await (typeof many === 'function' ? many() : many ? fetch(url, init) : older());
			} finally {
				through();
			}
		}
		if (!isFile) return fetch(url, init);
		const nth = this.asked.push(what);
		this.most = Math.max(this.most, ++this.now);
		const through = this.goesBy();
		try {
			await Bun.sleep(this.ms());
			return this.always(url) ?? (await this.instead(what, nth)) ?? (await fetch(url, init));
		} finally {
			this.now--;
			through();
		}
	}) as typeof fetch;

	/** One begins. To be called once it's through. */
	private goesBy(): () => void {
		const end = this.time + this.takes();
		return () => void (this.time = Math.max(this.time, end));
	}
}

/** A disk that says when two writes to one path meet, and refuses one path as long as it's told to. */
export class Disk extends MemoryFs {
	readonly met: string[] = [];
	refuses: string | null = null;
	/** How long a write takes. */
	ms = 3;
	readonly writing = new Set<string>();

	private async alone<T>(path: string, write: () => Promise<T>): Promise<T> {
		const key = path.toLowerCase();
		if (path === this.refuses) throw new Error('locked by another program');
		if (this.writing.has(key)) this.met.push(path);
		this.writing.add(key);
		try {
			await Bun.sleep(this.ms);
			return await write();
		} finally {
			this.writing.delete(key);
		}
	}
	override write(path: string, pieces: AsyncIterable<Uint8Array>, where?: () => Promise<Landing | null>): Promise<string | null> {
		return this.alone(path, () => super.write(path, pieces, where));
	}
	override replaceText(path: string, expected: string | null, text: string): Promise<boolean> {
		return this.alone(path, () => super.replaceText(path, expected, text));
	}
}

/** A note's text, by its first line: so many letters. */
export const long = (first: string, letters: number): string => `${first}\n`.padEnd(letters - 1, 'words of a note ') + '\n';
/**
 * Files of a folder, small ones and notes by turns, each with a text of its own. The notes are as long as people's are, 2,000 and 5,000 letters:
 * the server's list doesn't say how long, and how many of them one answer has room for goes by that.
 */
export const some = (folder: string, n: number): Record<string, string> =>
	Object.fromEntries(Array.from({ length: n }, (_, i) => [`${folder}/${String(i).padStart(3, '0')}.${i % 2 ? 'md' : 'txt'}`, i % 2 ? long(`${folder} ${i}`, i % 4 === 1 ? 2000 : 5000) : `${folder} ${i}\n`]));

/** Each of these notes edited so often that its state is many times its text: ten bytes for each of so many letters. */
export async function editMuch(d: TestDevice, paths: string[], letters: number): Promise<void> {
	for (const path of paths) {
		const note = (await d.engine.openNote(path))!;
		await note.ready;
		// (Typed backwards, no letter is one piece with the one before.)
		note.doc.transact(() => {
			for (let i = 0; i < letters; i++) note.text.insert(0, 'abcdefg'[i % 7]);
		});
		await note.close();
	}
}

/** A laptop with files that the server has too. */
export async function laptopWith(files: Record<string, string | Uint8Array>, caseInsensitive = false, serverOptions: { noteLogMs?: number } = {}): Promise<{ world: World; laptop: TestDevice }> {
	const world = new World(undefined, caseInsensitive, serverOptions);
	const laptop = await world.setup('Ada');
	for (const [path, content] of Object.entries(files)) laptop.fs.put(path, content);
	await online(laptop);
	await world.settle(2);
	return { world, laptop };
}

/** An agent's machine that keeps nothing yet, and is through with its first pass. */
export async function machineOf(laptop: TestDevice, net: Net, options: JoinOptions = {}): Promise<AgentDevice> {
	const agent = await joinAgent(World.of(laptop), await makeAgent(laptop, 'Claude', [{ path: 'Work', level: 'edit' }]), [], { fetch: net.fetch, transfers: 4, ...options });
	await agent.engine.syncNow();
	net.lists = net.asked.length = net.together.length = net.room.length = 0;
	return agent;
}

/** A person's device that has the vault but for the folder `Work`. */
export async function deviceOf(laptop: TestDevice, net: Net, options: JoinOptions = {}): Promise<TestDevice> {
	const d = await World.of(laptop).join(await laptop.engine.api.invite('device'), 'Ada', "Ada's desktop", undefined, { fetch: net.fetch, transfers: 4, ...options, joinChoices: { folders: [{ path: 'Work', mode: 'skip' }] } });
	await online(d);
	await d.engine.syncNow();
	net.lists = net.asked.length = net.together.length = net.room.length = 0;
	return d;
}

/** What the program does for `oxidian add`. */
export const add = (d: TestDevice, ...paths: string[]) => d.engine.keepTogether(paths, async () => () => []);
export const filesOn = (d: Pick<TestDevice, 'fs'>) => Object.fromEntries(Object.entries(snapshot(d.fs)).filter(([path]) => !path.startsWith('.')));
/** The parts that a device still has to fetch. */
export const waiting = (d: TestDevice) => d.store.data.get('device-to-fetch');
/** The same with each conflict copy's name without the day and the minute it was made in. */
export const undated = <T>(files: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(files).map(([path, is]) => [path.replace(/ \(conflict ([^)]*?) [\d-]+ \d+\)/, ' (conflict $1)'), is]));
