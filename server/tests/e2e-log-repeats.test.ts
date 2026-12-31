import { afterEach, expect, test } from 'bun:test';
import { ERROR_MESSAGES, LIMITS } from '@oxidian/protocol';
import { AgentApi } from '@oxidian/sync-client';
import type { LogPage } from '../src/core/files';
import { joinAgent, makeAgent, type AgentDevice } from './agent-harness';
import { offline, online, until, World, type TestDevice } from './harness';
import { WatchedNet } from './saved-meanwhile';

/**
 * Devices that read a log with one line for a file that was changed many times (src/core/log-repeats.ts): one that was away for a
 * month, one that is in the middle of reading as the log changes, and a new one.
 */

const DAY = 86_400_000;
const limits = LIMITS as unknown as { changesPage: number };
const PAGE = limits.changesPage;
let world: World;
afterEach(async () => {
	limits.changesPage = PAGE;
	await world?.stop();
});

/** What a device has, path → text, without its own folders. */
const has = (d: TestDevice) => Object.fromEntries([...d.fs.files.keys()].filter((path) => !path.startsWith('.')).sort().map((path) => [path, d.fs.text(path)!]));
/** A device has the files the server says it may have, and no others. */
async function agrees(d: TestDevice): Promise<void> {
	const { files } = await d.engine.api.snapshot();
	expect(Object.keys(has(d))).toEqual(files.map((f) => f.path).sort());
}
const conflicts = (d: TestDevice) => d.events.filter(({ type }) => type === 'conflict' || type === 'unsaved' || type === 'error');

/** What the vault's own tables say. */
const stored = <T>(q: string, ...p: string[]) => (world.server.core(world.vault) as unknown as { sql: { all<T>(q: string, ...p: string[]): T[] } }).sql.all<T>(q, ...p);

/**
 * A network that notes each content its device was told of and could no longer fetch, as somebody had changed or deleted that file in
 * between. Only the file's owner may read what it held before, so for anybody else that content is gone. The file is set aside then,
 * and comes as it is now with the next line about it.
 */
class OvertakenNet extends WatchedNet {
	/** The files' paths, one for each such content. */
	readonly overtaken: string[] = [];
	private readonly told = new Map<string, { fileId: string; version: number; path: string }>();
	readonly watched = (async (input: string | URL | Request, init?: RequestInit) => {
		const answer = await this.fetch(input, init);
		const url = String(input);
		if (answer.ok && url.includes('/changes')) {
			const { entries } = (await answer.clone().json()) as LogPage;
			for (const entry of entries) if (entry.action !== 'hidden') for (const { hash } of entry.file.chunks ?? []) this.told.set(hash, entry.file);
		}
		const file = answer.status === 404 ? this.told.get(/\/chunks\/([^?]+)/.exec(url)?.[1] ?? '') : undefined;
		if (file) {
			const [now] = stored<{ version: number; deleted: number }>('SELECT COALESCE(content_version, version) AS version, deleted FROM files WHERE file_id = ?', file.fileId);
			if (now.deleted || now.version > file.version) this.overtaken.push(file.path);
		}
		return answer;
	}) as typeof fetch;

	/** What went wrong at its device, but for one message about each of those. */
	otherwise(d: TestDevice): TestDevice['events'] {
		const left = [...this.overtaken];
		return conflicts(d).filter(({ type, value }) => {
			const { message, path } = value as { message?: string; path: string };
			const n = type === 'error' && message === ERROR_MESSAGES['not-found'] ? left.indexOf(path) : -1;
			if (n >= 0) left.splice(n, 1);
			return n < 0;
		});
	}
}

/** Somebody's work at their own computer: each is sent at once. */
class Work {
	private n = 0;
	constructor(private readonly d: TestDevice) {}
	async save(path: string, times = 1): Promise<void> {
		for (let i = 0; i < times; i++) {
			this.d.fs.put(path, JSON.stringify({ path, n: ++this.n }));
			await this.d.engine.syncNow();
		}
	}
	async move(from: string, to: string): Promise<void> {
		await this.d.fs.rename(from, to);
		this.d.engine.fileRenamed(from, to);
		await this.d.engine.syncNow();
	}
	async remove(path: string): Promise<void> {
		this.d.fs.files.delete(path);
		this.d.engine.fileDeleted(path);
		await this.d.engine.syncNow();
	}
}

/**
 * Two files take each other's name.
 * → NOTE: only where the log is read in one page. A device that has read half of it, and has the rest on its next page, makes a conflict
 *   copy of one of them, which it did before the log was kept short too: it makes room only for the moves of one page
 *   (`stageCrossingMoves` in the sync engine).
 */
async function takeEachOthersName(work: Work): Promise<void> {
	await work.move('Site/one.json', 'Site/between.json');
	await work.move('Site/two.json', 'Site/one.json');
	await work.move('Site/between.json', 'Site/two.json');
	await work.save('Site/one.json', 3);
	await work.save('Site/two.json', 3);
}

/** Everything else that can become of a file, with many changes before, between and after. */
async function aMonth(work: Work): Promise<void> {
	await work.save('Site/busy.json', 12);
	await work.remove('Site/gone.json');
	// Moved, then changed; and one there and back, changed at both places.
	await work.move('Site/plan.json', 'Site/Old/plan.json');
	await work.save('Site/Old/plan.json', 5);
	await work.save('Site/back.json', 3);
	await work.move('Site/back.json', 'Site/Old/back.json');
	await work.save('Site/Old/back.json', 3);
	await work.move('Site/Old/back.json', 'Site/back.json');
	await work.save('Site/back.json', 3);
	// Made anew under the name of one that was deleted, and of one that was moved.
	await work.save('Site/anew.json', 3);
	await work.remove('Site/anew.json');
	await work.save('Site/anew.json', 5);
	await work.move('Site/name.json', 'Site/Old/name.json');
	await work.save('Site/name.json', 5);
	await work.save('Site/Old/name.json', 5);
	await work.save('Site/busy.json', 12);
	// Came and went meanwhile.
	await work.save('Site/short.json', 5);
	await work.remove('Site/short.json');
}
const FILES = ['busy', 'gone', 'plan', 'back', 'anew', 'name', 'one', 'two', 'still'].map((name) => `Site/${name}.json`);

/** Ada, Basia, and an agent of Ada's at work in the folder Site, each with all the files. */
async function people(net = new OvertakenNet()): Promise<{ ada: TestDevice; basia: TestDevice; agent: AgentDevice; work: Work; agentId: string }> {
	world = new World();
	const ada = await world.setup('Ada');
	await online(ada);
	const work = new Work(ada);
	for (const path of FILES) await work.save(path);
	await ada.engine.syncNow();
	const basia = await world.join(await ada.engine.api.invite('person'), 'Basia', 'Phone', 'Basia', { fetch: net.watched });
	await online(basia);
	const made = await makeAgent(ada, 'Agent', [{ path: 'Site', level: 'edit' }], { days: 90 });
	const agent = await joinAgent(world, made, ['Site']);
	await world.settle(3);
	for (const d of [basia, agent]) expect(has(d)).toEqual(has(ada));
	return { ada, basia, agent, work, agentId: made.agent.agentId };
}
const lines = () => stored<{ n: number }>("SELECT COUNT(*) AS n FROM log WHERE action = 'put'")[0].n;

test('devices that were away for a month learn of every delete and move, and of what was opened to them or closed', async () => {
	const { ada, basia, agent, work, agentId } = await people();
	await work.save('Diary/mine.json');
	await work.save('Diary/ours.json');
	await ada.engine.api.setRules([{ id: 'r', filter: 'file.name == "mine.json"', who: 'everyone', level: 'hidden' }]);
	await world.settle(3);
	expect(Object.keys(has(basia))).toContain('Diary/ours.json');
	expect(Object.keys(has(basia))).not.toContain('Diary/mine.json');
	for (const d of [basia, agent]) await offline(d);

	await aMonth(work);
	await takeEachOthersName(work);
	// What Basia may see is turned round, and each is changed on both sides of that.
	await work.save('Diary/mine.json', 3);
	await work.save('Diary/ours.json', 3);
	await ada.engine.api.setRules([{ id: 'r', filter: 'file.name == "ours.json"', who: 'everyone', level: 'hidden' }]);
	world.server.advance(60_000);
	await work.save('Diary/mine.json', 3);
	await work.save('Diary/ours.json', 3);
	// The agent's folder was another for a while.
	const agents = new AgentApi(ada.engine.api);
	await agents.edit(agentId, { folders: [{ path: 'Diary', level: 'read' }] });
	await work.save('Site/busy.json', 3);
	await agents.edit(agentId, { folders: [{ path: 'Site', level: 'edit' }] });
	await work.save('Site/busy.json', 3);
	world.server.advance(30 * DAY);
	await ada.engine.syncNow();
	expect(lines()).toBeLessThan(40);

	for (const d of [basia, agent]) await online(d);
	const fresh = await world.join(await ada.engine.api.invite('person'), 'Celia', 'Phone', 'Celia');
	await online(fresh);
	await world.settle(3);
	for (const d of [ada, basia, agent, fresh]) {
		await agrees(d);
		expect([d.name, conflicts(d)]).toEqual([d.name, []]);
	}
	const all = has(ada);
	expect(Object.keys(all)).toEqual(['Diary/mine.json', 'Diary/ours.json', 'Site/Old/name.json', 'Site/Old/plan.json', 'Site/anew.json', 'Site/back.json', 'Site/busy.json', 'Site/name.json', 'Site/one.json', 'Site/still.json', 'Site/two.json']);
	const { 'Diary/ours.json': _, ...hers } = all;
	for (const d of [basia, fresh]) expect([d.name, has(d)]).toEqual([d.name, hers]);
	expect(all['Site/one.json']).toContain('one.json');
});

for (const page of [2, 7])
	test(`a device in the middle of reading, ${page} lines at a time, as the same files go on being changed, moved and deleted`, async () => {
		const net = new OvertakenNet();
		const { ada, basia, work } = await people(net);
		await offline(basia);
		await aMonth(work);
		limits.changesPage = page;
		// After each of its first pages something else happens to files it has read of, or is about to.
		const meanwhile = [
			() => work.save('Site/busy.json', 3),
			() => work.move('Site/back.json', 'Site/Old/back.json'),
			() => work.save('Site/still.json', 2),
			() => work.remove('Site/anew.json'),
			() => work.save('Site/anew.json', 3),
			() => work.move('Site/Old/back.json', 'Site/back.json'),
			() => work.save('Site/back.json', 3),
			() => work.remove('Site/Old/plan.json'),
			() => work.move('Site/one.json', 'Site/Old/plan.json'),
			() => work.save('Site/one.json', 2),
			() => work.save('Site/busy.json', 3)
		];
		let pages = 0;
		net.onAnswer = async (url) => {
			if (!url.includes('/changes')) return;
			pages++;
			await meanwhile.shift()?.();
		};
		await online(basia);
		// (How often one pass reads the log is up to it. Each of them does once at least.)
		for (let passes = 0; meanwhile.length && passes < 12; passes++) await basia.engine.syncNow();
		net.onAnswer = null;
		await world.settle(3);
		expect(meanwhile).toHaveLength(0);
		// Nothing of the log is left unread.
		expect(await basia.engine.api.changes((basia.engine as unknown as { position: number }).position)).toMatchObject({ entries: [], more: false });
		expect(pages).toBeGreaterThan(11);
		for (const d of [ada, basia]) await agrees(d);
		expect(conflicts(ada)).toEqual([]);
		expect(net.otherwise(basia)).toEqual([]);
		expect(basia.engine.progress.incomplete.failed).toBe(0);
		expect(has(basia)).toEqual(has(ada));
	}, 30_000);

for (const [what, change] of [
	['saved again', (work) => work.save('Site/busy.json')],
	['deleted', (work) => work.remove('Site/busy.json')]
] as [string, (work: Work) => Promise<void>][])
	test(`a file that is ${what} after a device was told of it and before it has fetched it comes right by itself`, async () => {
		const net = new OvertakenNet();
		const { ada, basia, work } = await people(net);
		await offline(basia);
		await work.save('Site/busy.json');
		net.onAnswer = async (url) => {
			if (!url.includes('/changes')) return;
			net.onAnswer = null;
			await change(work);
		};
		await online(basia);
		// (No other look at everything is asked for, nor a restart.)
		await until(() => Bun.deepEquals(has(basia), has(ada)) && basia.engine.progress.incomplete.failed === 0);
		expect(net.overtaken).toEqual(['Site/busy.json']);
		expect(conflicts(basia)).toHaveLength(1);
		expect(net.otherwise(basia)).toEqual([]);
	});
