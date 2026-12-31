import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { AgentApi, MemoryFs, type SocketLike } from '@oxidian/sync-client';
import { LIMITS, type AgentFolder, type Lane } from '@oxidian/protocol';
import type { Sharing } from '../src/core/sharing';
import type { Sql } from '../src/core/sql';
import { joinAgent, makeAgent, type AgentDevice, type MadeAgent } from './agent-harness';
import { online, snapshot, World, type TestDevice } from './harness';

/**
 * An agent's new machine that begins at the log's end (e2e-begins-at-the-end.test.ts) beside one that reads the whole log: the same things happen in two
 * vaults, in the same order, and after each step both machines hold the same files, were told the same, and gave the vault the same.
 */
setDefaultTimeout(120_000);
// (Short pages: so the log of a story has many, and the server looks through it for a machine in several portions.)
const { changesPage } = LIMITS;
beforeAll(() => void Object.assign(LIMITS, { changesPage: 6 }));
afterAll(() => void Object.assign(LIMITS, { changesPage }));
const worlds: World[] = [];
afterEach(async () => {
	for (const world of worlds.splice(0)) await world.stop();
});

const BRAKE = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };
/**
 * Nothing is heard but by asking, and asked only when a step does.
 * → KEY: it neither opens nor closes. One that closes is tried again after half a second, a second and so on of real time, and each try says that its
 *   machine is there still, which keeps the folder it holds: whether that ran out by a step (the server's time goes in leaps) would be by chance.
 */
const noSocket = (_url: string): SocketLike => ({ binaryType: '', readyState: 0, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null });
const never = { activeMs: 3_600_000, idleMs: 3_600_000 };
/** The person's and others' devices as well: else it's by chance which of them hears of something first. */
const quiet = { socket: noSocket, agent: { poll: never } };
const visible = (fs: MemoryFs) => Object.fromEntries(Object.entries(snapshot(fs)).filter(([path]) => !path.startsWith('.oxidian/')));

/** One vault with its person, somebody else, another workspace, and the machine the test is about. */
class Stage {
	readonly world = new World();
	ada!: TestDevice;
	basia!: TestDevice;
	/** A workspace beside it, which holds folders for itself. */
	codex!: AgentDevice;
	made!: MadeAgent;
	private makes!: (name: string) => Promise<MadeAgent>;
	machine!: AgentDevice;
	/** What the machine asked of the log, and others of its workspace: `end`, or after which line. */
	readonly asked: string[] = [];
	/** What it sent or asked the server about its files since the last look, and what it was answered. */
	private readonly said: string[] = [];
	/** Its lanes, whose ids and folders are called by their names here. */
	readonly lanes: Lane[] = [];
	/** What happens before or after its next request of a kind. */
	private readonly when: { word: string; side: 'before' | 'after'; act: () => Promise<void> }[] = [];

	constructor(private readonly fromEnd: boolean) {
		worlds.push(this.world);
	}

	async begin(folders: AgentFolder[], more: { includePrivate?: boolean } = {}): Promise<this> {
		this.ada = await this.world.setup('Ada', quiet);
		await online(this.ada);
		this.basia = await this.world.join(await this.ada.engine.api.invite('person'), 'Basia', 'laptop', 'Basia', quiet);
		await online(this.basia);
		this.makes = (name) => makeAgent(this.ada, name, folders, more);
		this.made = await this.makes('Claude');
		this.codex = await joinAgent(this.world, await makeAgent(this.ada, 'Codex', [{ path: '', level: 'edit' }]), [], quiet);
		return this;
	}

	/** It's a workspace made only now, with the same folders: none was told or given anything of what happened until here. */
	async anew(): Promise<void> {
		this.made = await this.makes('Claude anew');
	}

	/** Ada's calls about her workspaces. */
	get adaCalls(): AgentApi {
		return new AgentApi(this.ada.engine.api);
	}

	at(side: 'before' | 'after', word: string, act: () => Promise<void>): void {
		this.when.push({ side, word, act });
	}

	private readonly counting = (async (url: string, init?: RequestInit) => {
		const query = /\/changes\?(.*)$/.exec(url)?.[1];
		if (query !== undefined) this.asked.push(query.includes('end=1') ? 'end' : `after ${new URLSearchParams(query).get('since')}`);
		return fetch(url, init);
	}) as typeof fetch;

	private readonly fetch = (async (url: string, init?: RequestInit) => {
		const due = async (side: string) => {
			for (const one of this.when.filter((w) => w.side === side && url.includes(`/${w.word}`))) {
				this.when.splice(this.when.indexOf(one), 1);
				await one.act();
			}
		};
		await due('before');
		const answer = await this.counting(url, init);
		// (Had whole, before anything else happens.)
		const body = await answer.arrayBuffer();
		const what = /\/(files\/new|files\/closed|commit|claims|claims\/release|lanes)$/.exec(url)?.[1];
		if (what && init?.method === 'POST') this.heard(what, String(init.body), new TextDecoder().decode(body));
		await due('after');
		return new Response(body, answer);
	}) as typeof fetch;

	/** (Which files go in one request is chance: each by itself.) */
	private heard(what: string, asked: string, answer: string): void {
		if (what !== 'commit' || !answer.includes('"results"')) return void this.said.push(`${what} ${asked} → ${answer}`);
		const { results } = JSON.parse(answer) as { results: unknown[] };
		for (const [i, op] of (JSON.parse(asked) as { ops: unknown[] }).ops.entries()) this.said.push(`${JSON.stringify(op)} → ${JSON.stringify(results[i])}`);
	}

	private async joins(net: typeof fetch): Promise<AgentDevice> {
		const fs = new MemoryFs();
		const machine = await joinAgent(this.world, this.made, [], { fs, fetch: net, socket: noSocket, agent: { poll: never, deleteBrake: BRAKE, joinedEmpty: this.fromEnd ? async () => !Object.keys(visible(fs)).length : undefined } });
		await machine.engine.syncNow();
		return machine;
	}

	async join(): Promise<void> {
		this.machine = await this.joins(this.fetch);
	}

	/** One more machine of its workspace joins, makes these files, and is gone again. */
	async another(files: Record<string, string>): Promise<void> {
		const machine = await this.joins(this.counting);
		for (const [path, text] of Object.entries(files)) machine.fs.put(path, text);
		await machine.engine.flush();
		await machine.engine.stop();
		machine.online = false;
	}

	keep(...paths: string[]): Promise<string[]> {
		return this.machine.engine.keepTogether(paths, async () => () => []).then((down) => down.sort());
	}

	/** A person does something on their computer. */
	async person(d: TestDevice, act: (d: TestDevice) => Promise<unknown> | unknown): Promise<void> {
		await d.engine.syncNow();
		await act(d);
		await d.engine.syncNow();
	}

	/** Something is done to the files in the machine's folder, which the program sees when it looks. */
	async does(act: (fs: MemoryFs) => unknown): Promise<void> {
		const { fs, engine } = this.machine;
		const before = new Map(fs.files);
		await act(fs);
		for (const path of before.keys()) if (!fs.files.has(path)) engine.fileDeleted(path);
		for (const [path, file] of fs.files) if (before.get(path) !== file) engine.fileChanged(path);
		await engine.idle();
	}

	private get core(): { sql: Sql; sharing: Sharing } {
		return this.world.server.core(this.world.vault) as unknown as { sql: Sql; sharing: Sharing };
	}

	private get sql(): Sql {
		return this.core.sql;
	}

	/** The server is started anew: what it keeps of its reading for machines is gone. */
	startsAnew(): void {
		const { agentMade } = this.core.sharing;
		agentMade.forget();
		agentMade.startsOver(this.made.agent.agentId);
	}

	/** What the server has noted that the workspace was given of what somebody can't see (agent-made.ts). */
	private get given(): string[] {
		const [noted] = this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', `closed-given:${this.made.agent.agentId}`);
		return noted ? [JSON.parse(noted.value) as string | string[]].flat().map(String).sort() : [];
	}

	/** Names each file, wherever an id stands, by where it was made first: ids differ from one vault to the next. */
	named(text: string): string {
		const names = new Map<string, string>();
		const times = new Map<string, number>();
		for (const { file_id, path } of this.sql.all<{ file_id: string; path: string }>('SELECT file_id, path FROM log ORDER BY seq')) {
			if (names.has(file_id)) continue;
			times.set(path, (times.get(path) ?? 0) + 1);
			names.set(file_id, `<${path} no. ${times.get(path)}>`);
		}
		for (const lane of this.lanes) text = text.replaceAll(lane.laneId, lane.name).replaceAll(lane.folder, `Lanes/${lane.name}`);
		return text.replace(/"([A-Za-z0-9_-]{8,40})"/g, (all, id: string) => (names.has(id) ? `"${names.get(id)}"` : all));
	}

	/** All of it: what the machine holds and was told, what it can't send, and what everybody else has. */
	async all(): Promise<Record<string, unknown>> {
		// (A new file with something in it reaches others after a second: by now it has, however long the steps before took.)
		this.world.server.advance(LIMITS.newFileHoldMs + 100);
		const { done, waiting, refused, moves, stopped } = await this.machine.engine.flush();
		const people = [];
		for (const d of [this.ada, this.basia]) {
			await d.engine.syncNow();
			people.push(visible(d.fs));
		}
		return {
			here: visible(this.machine.fs),
			// (Several files go at once: which of them is told of first is chance, here and below.)
			flush: { done, waiting, refused: [...refused].sort((a, b) => (a.path < b.path ? -1 : 1)), moves, stopped },
			told: this.machine.events.map((e) => plain(JSON.stringify(e))).sort(),
			people,
			given: this.given,
			held: (await this.ada.engine.api.heldFiles()).map(({ path, reason }) => `${path} ${reason}`).sort(),
			trash: [...this.machine.fs.trash].sort(),
			// (What was refused may be tried once more or not, by when the next look comes: the same again counts once.)
			said: [...new Set(this.said.splice(0).map((one) => plain(this.named(one))))].sort()
		};
	}

	/** The waits of half a minute are over. */
	async later(): Promise<void> {
		for (let i = 0; i < 2; i++) {
			this.world.server.advance(31_000);
			await this.ada.engine.syncNow();
			await this.basia.engine.syncNow();
		}
	}
}

/** The same in both, and that the one began at the end and the other read all of it. */
async function both(folders: AgentFolder[], more: { includePrivate?: boolean }, story: (s: Stage, look: () => Promise<void>) => Promise<void>): Promise<Record<string, any>[]> {
	const seen = await Promise.all(
		[!process.env.BOTH_READ, false].map(async (fromEnd) => {
			const stage = await new Stage(fromEnd).begin(folders, more);
			const looks: Record<string, unknown>[] = [];
			await story(stage, async () => void looks.push(JSON.parse(plain(stage.named(JSON.stringify(await stage.all()))))));
			expect([stage.asked[0], stage.asked.includes('after 0')]).toEqual(fromEnd ? ['end', false] : ['after 0', true]);
			return looks;
		})
	);
	for (const [i, look] of seen[0].entries()) expect([i, look]).toEqual([i, seen[1][i]]);
	expect(seen[0].length).toBeGreaterThan(0);
	return seen[0] as Record<string, any>[];
}
/** Without what differs from one vault to the next: ids, and the time in a name. */
const plain = (text: string) =>
	text
		.replace(/\b\d{4}-\d\d-\d\d[ T]\d\d[-.:]?\d\d([-.:]?\d\d)?/g, 'TIME')
		.replace(/"(\w*Id|person|owner|id)":"[^"<]*"/g, '"$1":"ID"')
		.replace(/"(since|until|at|mtime|created)":\d+/g, '"$1":0')
		.replace(/"(update|text)":"[^"]*"/g, '"$1":""');

// ── Any order of events ──

/** The same numbers for the same seed (mulberry32). */
function numbers(seed: number): (below: number) => number {
	let a = seed * 2654435761;
	return (below) => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
	};
}
const WORK: AgentFolder[] = [
	{ path: 'Work', level: 'edit' },
	{ path: 'Read', level: 'read' }
];
const PLACES = ['Work', 'Work/A', 'Work/B', 'Work/C', 'Work/A/In', 'Read', 'Read/D', 'Else'];
const NAMES = ['a.md', 'b.md', 'c.md', 'd.txt', 'e.txt', 'f.png'];
const KEPT = [['Work'], ['Work', 'Read'], ['Work/A', 'Read/D'], ['Work/B', 'Work/a.md']];

/** A story made of one seed: what happens is chosen by what is there, so both vaults go the same way as long as they are alike. */
async function random(s: Stage, look: () => Promise<void>, seed: number): Promise<void> {
	const below = numbers(seed);
	const one = <T>(list: readonly T[]): T => list[below(list.length)];
	const once = new Set<string>();
	let n = 0;
	const text = () => `${++n}: ${'what it says '.repeat(1 + below(4))}\n`;
	const files = (fs: MemoryFs) => Object.keys(visible(fs)).sort();
	const place = () => `${one(PLACES)}/${one(NAMES)}`;
	const move = async (d: TestDevice, from: string, to: string) => {
		await d.fs.rename(from, to);
		d.engine.fileRenamed(from, to);
	};

	/** Something that others do in the vault. */
	const others = async (): Promise<void> => {
		const what = below(12);
		const who = one([s.ada, s.ada, s.basia]);
		if (what < 8)
			return s.person(who, async (d) => {
				const [path, to] = [one(files(d.fs)) as string | undefined, place()];
				if (path === undefined || what < 2) return void (d.fs.files.has(to) || d.fs.put(to, text()));
				once.add(path);
				if (what === 2) return d.fs.put(path, d.fs.text(path) + text());
				if (what === 3) {
					d.fs.files.delete(path);
					return d.engine.fileDeleted(path);
				}
				if (what === 4) {
					const folder = path.slice(0, path.lastIndexOf('/'));
					for (const file of files(d.fs).filter((p) => p.startsWith(`${folder}/`))) {
						once.add(file);
						d.fs.files.delete(file);
						d.engine.fileDeleted(file);
					}
					return;
				}
				if (what < 7) return d.fs.files.has(to) ? undefined : move(d, path, to);
				const from = path.slice(0, path.lastIndexOf('/'));
				const into = one(['Work/Moved', 'Work/A', 'Work/C', 'Else/Moved', 'Read/D']);
				if (!from.includes('/') || `${into}/`.startsWith(`${from}/`) || files(d.fs).some((p) => p.startsWith(`${into}/`))) return;
				for (const file of files(d.fs).filter((p) => p.startsWith(`${from}/`))) {
					once.add(file);
					await d.fs.rename(file, into + file.slice(from.length));
				}
				d.engine.folderRenamed(from, into);
			});
		if (what === 8) return void (await s.ada.engine.api.setPathSetting('folder', one(PLACES.slice(1)), one(['hidden', null])));
		if (what === 9) {
			const file = one((await s.ada.engine.api.snapshot()).files.filter((f) => f.path.includes('/')).sort((a, b) => (a.path < b.path ? -1 : 1)));
			return file && void (await s.ada.engine.api.setPathSetting('file', file.fileId, one(['hidden', null])).catch(() => null));
		}
		if (what === 10) {
			const folders = one([WORK, [...WORK, { path: 'Work/B', level: 'read' as const }], [...WORK, { path: 'Work/A', level: 'hidden' as const }], [{ path: 'Work', level: 'read' as const }], [...WORK, { path: 'Else', level: 'edit' as const }]]);
			return void (await s.adaCalls.edit(s.made.agent.agentId, { folders }));
		}
		const folder = one(['Work/A', 'Work/C']);
		return void (await (below(2) ? s.codex.calls.claim(folder) : s.codex.calls.releaseClaim(folder)).catch(() => null));
	};
	const some = async (most: number) => {
		for (let i = below(most + 1); i > 0; i--) await others();
	};

	/** What the agent does in its folder: often under a name that the vault had once. */
	const agent = () =>
		s.does((fs) => {
			const here = files(fs);
			const [what, path] = [below(7), one(here) as string | undefined];
			const to = below(3) && once.size ? one([...once].sort()) : place();
			if (path === undefined || what < 2) return void (fs.files.has(to) || fs.put(to, text()));
			if (what < 4) return fs.put(path, fs.text(path) + text());
			if (what === 4) return void fs.files.delete(path);
			if (what === 5) return void (fs.files.has(to) || fs.rename(path, to));
			const from = path.slice(0, path.lastIndexOf('/'));
			const into = one(['Work/Agent', 'Work/A', 'Work/B']);
			if (!from.includes('/') || `${into}/`.startsWith(`${from}/`) || here.some((p) => p.startsWith(`${into}/`))) return;
			for (const file of here.filter((p) => p.startsWith(`${from}/`))) void fs.rename(file, into + file.slice(from.length));
		});

	for (let i = 0; i < 10; i++) await s.person(s.ada, (d) => d.fs.put(place(), text()));
	await s.later();
	for (let i = 0; i < 8; i++) await others();
	if (below(2)) await s.later();
	if (below(2)) await s.anew();
	// In each gap of the join, and then of the first `add`. (One that reads all may ask for a list while it joins, as well.)
	for (const side of ['before', 'after'] as const) s.at(side, 'changes?', () => some(2));
	await s.join();
	// Other machines of its workspace come now and then, and make a file of their own.
	const another = async () => void (below(3) || (await s.another({ [`Work/${one(['A', 'B', 'New'])}/m${++n}.md`]: text() })));
	for (let i = below(3); i > 0; i--) {
		await agent();
		await another();
		await look();
	}
	await some(1);
	for (const side of ['before', 'after'] as const) s.at(side, 'snapshot', () => some(2));
	await s.keep(...one(KEPT));
	await look();
	for (let i = 0; i < 8; i++) {
		await some(2);
		if (below(4)) await agent();
		if (!below(5)) await s.keep(...one(KEPT)).catch(() => null);
		if (!below(3)) await s.later();
		await another();
		await look();
	}
	await s.later();
	await look();
	await look();
}

// `SEEDS=100-200` tries others. A difference that shows with `BOTH_READ=1` too is chance: two things that a machine does at once.
const [from, to] = (process.env.SEEDS ?? '7-12').split('-').map(Number);
for (let seed = from; seed <= to; seed++)
	test(`anything in any order (${seed})`, () => both(WORK, { includePrivate: seed % 2 === 0 }, (s, look) => random(s, look, seed)).then(() => {}));

// ── What was at a name before it joined ──

const OLD = 'Work/Old';
const gone = async (d: TestDevice, path: string) => {
	d.fs.files.delete(path);
	d.engine.fileDeleted(path);
};
const renamed = async (d: TestDevice, from: string, to: string) => {
	await d.fs.rename(from, to);
	d.engine.fileRenamed(from, to);
};
const folderRenamed = async (d: TestDevice, from: string, to: string) => {
	for (const path of [...d.fs.files.keys()].filter((p) => p.startsWith(`${from}/`))) await d.fs.rename(path, to + path.slice(from.length));
	d.engine.folderRenamed(from, to);
};
const inOld = (d: TestDevice) => [...d.fs.files.keys()].filter((path) => path.startsWith(`${OLD}/`)).sort();
const BEFORE: Record<string, (d: TestDevice) => Promise<void>> = {
	deleted: async (d) => {
		for (const path of inOld(d)) await gone(d, path);
	},
	'renamed one by one': async (d) => {
		for (const path of inOld(d)) await renamed(d, path, path.replace(OLD, 'Work/Kept'));
	},
	'renamed with their folder': (d) => folderRenamed(d, OLD, 'Work/New'),
	'moved to where the machine sees nothing': (d) => folderRenamed(d, OLD, 'Else/Old')
};
const filled = async (d: TestDevice, files: Record<string, string>) => {
	for (const [path, text] of Object.entries(files)) d.fs.put(path, text);
};
const long = (what: string) => `# About ${what}\n\nA text of some length, so that it can be told from others: ${what}, and what became of it in the end.\n`;
const OF_OLD = Object.fromEntries(['same.md', 'same.txt', 'other.md', 'other.txt', 'moved.md', 'moved.txt', 'left.md'].map((name) => [`${OLD}/${name}`, long(name)]));

for (const [what, before] of Object.entries(BEFORE))
	for (const who of ['open to all', 'Private', 'held for itself by another workspace'])
		test(`files ${what} before it joined, and its agent makes files of those names and moves others there (${who})`, async () => {
			const looks = await both([{ path: 'Work', level: 'edit' }], { includePrivate: who === 'Private' }, async (s, look) => {
				if (who === 'Private') await s.ada.engine.api.setPathSetting('folder', OLD, 'hidden');
				await s.person(s.ada, (d) => filled(d, { ...OF_OLD, 'Work/one.md': long('one'), 'Work/two.txt': long('two'), 'Work/three.md': long('three') }));
				await s.later();
				if (who.startsWith('held')) await s.codex.calls.claim(OLD);
				await s.person(s.ada, before);
				await s.later();
				await s.join();
				await s.keep('Work');
				await look();
				await s.does((fs) => {
					fs.put(`${OLD}/same.md`, OF_OLD[`${OLD}/same.md`]);
					fs.put(`${OLD}/same.txt`, OF_OLD[`${OLD}/same.txt`]);
				});
				await look();
				await s.does((fs) => {
					fs.put(`${OLD}/other.md`, long('something else'));
					fs.put(`${OLD}/other.txt`, long('something else'));
					fs.put('Work/New/later.md', long('later'));
				});
				await look();
				await s.does(async (fs) => {
					await fs.rename('Work/one.md', `${OLD}/moved.md`);
					await fs.rename('Work/two.txt', `${OLD}/moved.txt`);
				});
				await look();
				await s.later();
				await look();
			});
			const last = looks.at(-1)!;
			expect(Object.keys(last.here)).toContain(`${OLD}/other.md`);
			// (A folder that is held is held under its new name.)
			const refused = [...last.flush.refused, ...last.flush.waiting].map(({ path }) => path);
			const isAt = what === 'renamed with their folder' ? 'Work/New/later.md' : what.startsWith('moved to') ? null : `${OLD}/other.md`;
			expect(refused.includes(isAt)).toBe(who.startsWith('held') && isAt !== null);
		});

test('a lane on a folder with a file that was deleted, and one that was renamed, before it joined', () =>
	both([{ path: 'Work', level: 'edit' }], {}, async (s, look) => {
		await s.person(s.ada, (d) => filled(d, { ...OF_OLD, 'Work/one.md': long('one') }));
		await s.later();
		const theirs = await s.codex.calls.openLane({ name: 'theirs', base: 'Work' });
		s.lanes.push(theirs);
		await s.codex.calls.laneTake(theirs.laneId, ['Old/same.md', 'Old/moved.md', 'Old/other.md']);
		await s.person(s.ada, async (d) => {
			await gone(d, `${OLD}/same.md`);
			await renamed(d, `${OLD}/other.md`, `${OLD}/another.md`);
		});
		await s.later();
		await s.join();
		const mine = await s.machine.calls.openLane({ name: 'mine', base: 'Work' });
		s.lanes.push(mine);
		await s.keep(theirs.folder);
		await look();
		await s.machine.engine.setDeviceMode(mine.folder, 'keep');
		await s.machine.calls.laneTake(mine.laneId, ['Old/another.md', 'Old/moved.md']);
		await s.machine.engine.syncNow();
		await look();
		await s.does((fs) => {
			fs.put(`${mine.folder}/Old/same.md`, long('the same name again'));
			fs.put(`${mine.folder}/Old/other.md`, long('the name before'));
			fs.put(`${mine.folder}/Old/moved.md`, `${long('moved.md')}and more\n`);
		});
		await look();
		await s.machine.calls.laneMerge(mine.laneId);
		await s.keep('Work');
		await look();
		await s.later();
		await look();
	}).then((looks) => expect(looks.at(-1)!.here).toMatchObject({ [`${OLD}/same.md`]: long('the same name again'), [`${OLD}/other.md`]: long('the name before'), [`${OLD}/another.md`]: OF_OLD[`${OLD}/other.md`] })));

// ── What an access with Private files makes before its machine keeps anything ──

const fileId = async (d: TestDevice, path: string) => (await d.engine.api.snapshot()).files.find((f) => f.path === path)!.fileId;
const close = (s: Stage, kind: 'file' | 'folder', path: string, level: 'hidden' | null = 'hidden') =>
	(kind === 'folder' ? Promise.resolve(path) : fileId(s.ada, path)).then((target) => s.ada.engine.api.setPathSetting(kind, target, level)).then(() => {});
const ALL = ['first', 'second', 'third'];
/** What is closed when the first machine joins, and which of the files its machines make wait for their person. (A note made empty is in its first hold for half a minute.) */
const CLOSED: Record<string, { act: (s: Stage) => Promise<void>; waits: string[] }> = {
	'a file closed by itself': { act: (s) => close(s, 'file', 'Work/secret.md').then(() => s.later()), waits: ALL },
	'a file closed by its own words': { act: (s) => s.person(s.ada, (d) => d.fs.put('Work/secret.md', `---\nPrivate: true\n---\n${long('secret')}`)).then(() => s.later()), waits: ALL },
	'files closed by their folder': { act: (s) => close(s, 'folder', 'Work/Shut').then(() => s.later()), waits: ALL },
	// (Such a line of the log has a machine that reads it compare all it has with the server's list, once it's through. One that began at the end isn't told.)
	'files closed by their folder, and one that was moved out of its folders': {
		act: (s) => close(s, 'folder', 'Work/Shut').then(() => s.person(s.ada, (d) => renamed(d, 'Work/secret.md', 'Else/secret.md'))).then(() => s.later()),
		waits: ALL
	},
	'one closed by its folder that is in its first hold': { act: (s) => close(s, 'folder', 'Work/New').then(() => s.person(s.ada, (d) => d.fs.put('Work/New/just.md', ''))), waits: ALL },
	'one closed by itself that is in its first hold': { act: (s) => s.person(s.ada, (d) => d.fs.put('Work/just.md', '')).then(() => close(s, 'file', 'Work/just.md')), waits: ALL },
	'one in its first hold, and none closed': { act: (s) => s.person(s.ada, (d) => d.fs.put('Work/just.md', '')), waits: [] },
	'none closed': { act: async () => {}, waits: [] }
};
for (const [what, { act, waits }] of Object.entries(CLOSED))
	test(`a new file of an access with Private files waits the same, whether its machine began at the end or read everything: with ${what}`, async () => {
		const looks = await both([{ path: 'Work', level: 'edit' }], { includePrivate: true }, async (s, look) => {
			await s.person(s.ada, (d) => filled(d, { 'Work/open.md': long('open'), 'Work/secret.md': long('secret'), 'Work/Shut/in.md': long('in'), 'Else/out.md': long('out') }));
			await s.later();
			await act(s);
			await s.anew();
			await s.join();
			await s.does((fs) => filled({ fs } as TestDevice, { 'Work/first.md': long('first'), 'Work/first.txt': long('first') }));
			await look();
			await s.later();
			await s.does((fs) => fs.put('Work/Shut/first.md', long('first, in there')));
			await look();
			// More machines of the same access.
			await s.another({ 'Work/second.md': long('second'), 'Work/New/second.md': long('second, in there') });
			await look();
			await s.later();
			await s.another({ 'Work/third.md': long('third') });
			await s.later();
			await look();
			// What waits in a folder that is closed as a whole goes by what else the access was given.
			for (const folder of ['Work/Shut', 'Work/New']) await close(s, 'folder', folder, null);
			await s.later();
			await look();
			await s.keep('Work');
			await look();
		});
		const { held, people } = looks[4];
		for (const name of ALL) {
			expect([name, (held as string[]).some((one) => one.startsWith(`Work/${name}.md`))]).toEqual([name, waits.includes(name)]);
			expect([name, `Work/${name}.md` in people[1]]).toEqual([name, !waits.includes(name)]);
		}
	});

/** What an access is given once its first machine is there. */
const BETWEEN: Record<string, (s: Stage) => Promise<unknown>> = {
	'a file is made in a closed folder of its': (s) => s.person(s.ada, (d) => d.fs.put('Work/Shut/new.md', long('new'))),
	'it’s given one more folder, with a closed file in it': (s) => s.adaCalls.edit(s.made.agent.agentId, { folders: [{ path: 'Work', level: 'edit' }, { path: 'Else', level: 'edit' }] })
};
for (const [what, act] of Object.entries(BETWEEN))
	test(`an access with Private files wasn’t given any, and then ${what}: what its next machine makes waits as well`, async () => {
		const looks = await both([{ path: 'Work', level: 'edit' }], { includePrivate: true }, async (s, look) => {
			await s.person(s.ada, (d) => filled(d, { 'Work/open.md': long('open'), 'Else/Shut/in.md': long('in') }));
			for (const folder of ['Work/Shut', 'Else/Shut']) await close(s, 'folder', folder);
			await s.later();
			await s.join();
			await s.another({ 'Work/first.md': long('first') });
			await s.later();
			await look();
			await act(s);
			await s.another({ 'Work/second.md': long('second') });
			await look();
		});
		expect(looks.map(({ held }) => held)).toEqual([[], [expect.stringMatching(/^Work\/second\.md /)]]);
	});

/**
 * What happens once the server has looked through the first lines of its log for a new machine, and not yet through the last.
 * `closed`: what is closed before that. `waits`: whether what is made there waits for its person.
 */
const HALFWAY: Record<string, { closed?: ['file' | 'folder', string]; act: (s: Stage) => unknown; waits: boolean }> = {
	'nothing': { act: () => {}, waits: false },
	'a file that it was past is closed by itself': { act: (s) => close(s, 'file', 'Work/n0.md'), waits: true },
	'a file that it wasn’t at yet is closed by itself': { act: (s) => close(s, 'file', 'Work/n23.md'), waits: true },
	'files that it was past are closed by their folder': { act: (s) => close(s, 'folder', 'Work/First'), waits: true },
	'a closed file that it was past is opened': { closed: ['folder', 'Work/First'], act: (s) => close(s, 'folder', 'Work/First', null), waits: true },
	'a closed file that it wasn’t at yet is opened': { closed: ['file', 'Work/n23.md'], act: (s) => close(s, 'file', 'Work/n23.md', null), waits: true },
	'a file is moved into a closed folder': { act: (s) => s.person(s.ada, (d) => renamed(d, 'Work/n1.md', 'Work/Shut/n1.md')), waits: true },
	'a file is made in a closed folder': { act: (s) => s.person(s.ada, (d) => d.fs.put('Work/Shut/made.md', long('made'))), waits: true },
	'files are made and changed': { act: (s) => s.person(s.ada, (d) => filled(d, { 'Work/made.md': long('made'), 'Work/n2.md': long('changed'), 'Work/n22.md': long('changed') })), waits: false },
	'it’s given one more folder, with a closed file in it': { act: (s) => s.adaCalls.edit(s.made.agent.agentId, { folders: [{ path: 'Work', level: 'edit' }, { path: 'Else', level: 'edit' }] }), waits: true },
	'a folder with a closed file in it is renamed to one of its': { act: (s) => s.person(s.ada, (d) => folderRenamed(d, 'Else', 'Work/Else')), waits: true },
	'the server starts anew': { act: (s) => s.startsAnew(), waits: false },
	'another workspace is made, and a request is refused': { act: (s) => makeAgent(s.ada, 'Another', [{ path: 'Work', level: 'edit' }], { includePrivate: true }).then(() => close(s, 'file', 'Work/none.md').catch(() => {})), waits: false }
};
for (const [what, { closed, act, waits }] of Object.entries(HALFWAY))
	test(`between two questions of a new machine with Private files, ${what}: the same as when it reads everything`, async () => {
		const looks = await both([{ path: 'Work', level: 'edit' }], { includePrivate: true }, async (s, look) => {
			await s.person(s.ada, (d) => filled(d, { 'Else/Shut/in.md': long('in'), 'Work/First/one.md': long('one') }));
			for (const folder of ['Work/Shut', 'Else/Shut']) await close(s, 'folder', folder);
			for (let i = 0; i < 24; i++) await s.person(s.ada, (d) => d.fs.put(`Work/n${i}.md`, long(`n${i}`)));
			if (closed) await close(s, ...closed);
			await s.later();
			await s.anew();
			s.at('after', 'changes?', async () => void (await act(s)));
			await s.join();
			if (s.asked[0] === 'end') expect(s.asked[1]).toBe('end');
			await s.does((fs) => fs.put('Work/first.md', long('first')));
			await look();
			await s.another({ 'Work/second.md': long('second') });
			await s.later();
			await look();
			await s.keep('Work');
			await look();
		});
		expect((looks[0].held as string[]).some((one) => one.startsWith('Work/first.md '))).toBe(waits);
	});

test('somebody is kept from a folder by a rule: a new file that may be a missing one is asked about first, also before its machine keeps anything', async () => {
	const looks = await both([{ path: 'Work', level: 'edit' }], {}, async (s, look) => {
		await s.ada.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Work/Kept")', who: 'everyone', level: 'hidden' }]);
		await s.person(s.ada, (d) => filled(d, { 'Work/open.md': long('open'), 'Work/Kept/in.md': long('in') }));
		await s.later();
		await s.join();
		await s.does((fs) => fs.put('Work/Kept/made.md', long('made')));
		await look();
		await s.does((fs) => {
			fs.files.delete('Work/Kept/made.md');
			fs.put('Work/again.md', `${long('made')}${'and more of it, '.repeat(20)}\n`);
		});
		await look();
		await s.later();
		await s.keep('Work');
		await look();
	});
	expect(looks[1].said).toContainEqual(expect.stringMatching(/^files\/new /));
});

// ── What happens between its place in the log and what it keeps ──

/** Each on files of its own, done at once. */
const MEANWHILE: Record<string, (s: Stage) => Promise<void>> = {
	'files made, changed, moved in and out, and deleted': (s) =>
		s.person(s.ada, async (d) => {
			d.fs.put(`${OLD}/made.md`, long('made'));
			d.fs.put(`${OLD}/left.md`, `${OF_OLD[`${OLD}/left.md`]}and more\n`);
			d.fs.put(`${OLD}/same.txt`, long('changed'));
			await renamed(d, 'Else/in.md', `${OLD}/in.md`);
			await renamed(d, `${OLD}/moved.md`, 'Else/moved.md');
			await renamed(d, `${OLD}/moved.txt`, `${OLD}/Deeper/again.txt`);
			await gone(d, `${OLD}/other.md`);
			await gone(d, `${OLD}/other.txt`);
		}),
	'its folder renamed': (s) => s.person(s.ada, (d) => folderRenamed(d, OLD, 'Work/New')),
	'its folder closed to it by its person': (s) => s.ada.engine.api.setPathSetting('folder', OLD, 'hidden').then(() => {}),
	'a file closed to it, and one shared with it anew': async (s) => {
		const ids = Object.fromEntries((await s.ada.engine.api.snapshot()).files.map((f) => [f.path, f.fileId]));
		await s.ada.engine.api.setPathSetting('file', ids[`${OLD}/same.md`], 'hidden');
		await s.ada.engine.api.setPathSetting('folder', 'Work/Shut', null);
	},
	'its folder only to be read from now on': (s) => s.adaCalls.edit(s.made.agent.agentId, { folders: [{ path: 'Work', level: 'edit' }, { path: OLD, level: 'read' }] }).then(() => {}),
	'its folder taken from it': (s) => s.adaCalls.edit(s.made.agent.agentId, { folders: [{ path: 'Work', level: 'edit' }, { path: OLD, level: 'hidden' }] }).then(() => {}),
	'its folder held by another workspace': (s) => s.codex.calls.claim(OLD).then(() => {})
};
const GAPS = [['before', 'changes?'], ['after', 'changes?'], ['before', 'snapshot'], ['after', 'snapshot']] as const;
for (const [what, act] of Object.entries(MEANWHILE))
	test(`${what}, in each gap of a join and its first \`add\``, async () => {
		for (const [side, word] of GAPS)
			await both([{ path: 'Work', level: 'edit' }], {}, async (s, look) => {
				await s.ada.engine.api.setPathSetting('folder', 'Work/Shut', 'hidden');
				await s.person(s.ada, (d) => filled(d, { ...OF_OLD, 'Else/in.md': long('in'), 'Work/Shut/shared.md': long('shared'), 'Work/one.md': long('one') }));
				await s.later();
				if (word === 'changes?') s.at(side, word, () => act(s));
				await s.join();
				if (word === 'snapshot') s.at(side, word, () => act(s));
				// By its name from before, as whoever asks for it knows it.
				await s.keep(OLD, 'Work/Shut').catch(() => null);
				await look();
				await s.keep('Work');
				await look();
				await s.later();
				await look();
				// What the agent does with what it has: written in, made beside it, deleted.
				await s.does((fs) => {
					for (const path of Object.keys(visible(fs)).filter((p) => p.endsWith('/same.md') || p.endsWith('/shared.md'))) fs.put(path, `${fs.text(path)}by the agent\n`);
					fs.put(`${OLD}/same.md`, long('by the agent'));
					fs.put(`${OLD}/new.txt`, long('new'));
					for (const path of Object.keys(visible(fs)).filter((p) => p.endsWith('/same.txt'))) fs.files.delete(path);
				});
				await look();
				await s.later();
				await look();
			});
	});

test('a file it has under the name of one in the vault is neither written over nor sent as a new one', async () => {
	const looks = await both([{ path: 'Work', level: 'edit' }], {}, async (s, look) => {
		await s.person(s.ada, (d) => filled(d, OF_OLD));
		await s.later();
		await s.join();
		// Put there after its place was taken, and before the folder is kept.
		await s.does((fs) => {
			for (const name of ['same.md', 'same.txt']) fs.put(`${OLD}/${name}`, OF_OLD[`${OLD}/${name}`]);
			for (const name of ['other.md', 'other.txt']) fs.put(`${OLD}/${name}`, long('of its own'));
		});
		await look();
		await s.keep('Work');
		await look();
		await s.later();
		await look();
	});
	const { here, people } = looks.at(-1)!;
	const kept = Object.entries(here as Record<string, string>).filter(([, text]) => text === long('of its own'));
	expect(kept.length).toBe(2);
	for (const [path, text] of Object.entries(OF_OLD)) expect([path, people[0][path]]).toEqual([path, text]);
	expect(Object.values(people[0] as Record<string, string>).filter((text) => text === OF_OLD[`${OLD}/same.md`]).length).toBe(1);
});
