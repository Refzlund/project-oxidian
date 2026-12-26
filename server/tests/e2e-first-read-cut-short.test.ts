import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { join } from 'node:path';
import { generateKeys, keysFrom, MemoryStore, realClock, SyncEngine, type Clock, type Ports } from '@oxidian/sync-client';
import type { LogEntry } from '@oxidian/protocol';
import { FIRST_READ_PAGE } from '../src/core/first-read';
import { joinAgent, makeAgent } from './agent-harness';
import { offline, online, until, World, type TestDevice } from './harness';
import { pairingOf, startFrom, stateOf, type DeviceState, type Pairing } from './kill-at-every-step';
import { build, code, install, notJust, oldBuild } from './plugin-builds';
import { PRIVATE } from './updated-vault';

/**
 * A phone's first sync where Obsidian is never open long enough for a page of the server's log (500 files, a request or
 * more for each). Up to plugin 0.17.0 the place in the log was kept only at the end of a page, so every start began the same
 * page anew: nothing past it came, an update of Oxidian included, and nothing went up from that phone (reported 2026-12-26,
 * of a phone on 0.3.1). Today's plugin keeps its place within a page; an older one gets short pages from the server.
 */
setDefaultTimeout(60_000);
const stops: (() => Promise<unknown>)[] = [];
afterEach(async () => {
	for (const stop of stops.splice(0).reverse()) await stop();
});

/** Two seconds pass each time somebody looks: the place is kept at most once a second. */
const fast = (): Clock => {
	let now = Date.now();
	return { now: () => (now += 2_000), after: realClock.after };
};

/** Notes of the vault: fewer than fill one page. */
const NOTES = 120;

/** A vault with `NOTES` notes, then Oxidian's code (so last in the log) as `builds` name it, each put over the one before. */
async function vault(...builds: string[]): Promise<{ world: World; laptop: TestDevice }> {
	const world = new World();
	stops.push(() => world.stop());
	const laptop = await world.setup('Arthur', { agent: { chunking: undefined } as never });
	await online(laptop);
	for (let i = 0; i < NOTES; i++) laptop.fs.put(`Notes/${String(i).padStart(3, '0')}.md`, `note ${i}\n`);
	await world.settle();
	for (const version of builds) {
		install(laptop, version);
		await world.settle();
	}
	return { world, laptop };
}

/** A network that gives answers for `most` notes and then none at all, as when Obsidian is closed in the middle of it. */
function cutAfter(most: number) {
	let notes = 0;
	let cut!: () => void;
	const isCut = new Promise<void>((resolve) => (cut = resolve));
	const net = (async (url: string, init?: RequestInit) => {
		if (/\/notes\/[^/?]+\?/.test(String(url)) && ++notes > most) {
			cut();
			return new Promise<Response>(() => {});
		}
		return fetch(url, init);
	}) as typeof fetch;
	return { net, isCut, asked: () => Math.min(notes, most) };
}

test('each start goes on where the last one was cut off, within a page too, and then what was written on the phone goes up', async () => {
	const { world, laptop } = await vault('0.9.0');
	const phone = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's phone", 'Basia');
	const pairing: Pairing = pairingOf(phone);
	let state: DeviceState = stateOf(phone);
	const has = () => [...state.files.keys()].filter((path) => path.startsWith('Notes/')).length;
	let asked = 0;
	const cuts = [30, 30, 30];
	for (const [n, most] of cuts.entries()) {
		const { net, isCut, asked: made } = cutAfter(most);
		const run = startFrom(state, pairing, { ports: { fetch: net, clock: fast() } });
		void run.engine.start();
		await isCut;
		await Bun.sleep(20);
		state = stateOf(run);
		run.kill();
		asked += made();
		expect(has()).toBeGreaterThanOrEqual(30 * (n + 1) - n);
		if (n === 0) state.files.set('Notes/from the phone.md', { bytes: new TextEncoder().encode('typed there\n'), mtime: Date.now() });
	}
	const { net, asked: made } = cutAfter(Infinity);
	const last = startFrom(state, pairing, { ports: { fetch: net, clock: fast() } });
	stops.push(() => last.engine.stop());
	await last.done();
	await last.engine.syncNow();
	expect(last.engine.progress.first).toBeUndefined();
	expect(notJust(last.fs, '0.9.0')).toEqual([]);
	for (let i = 0; i < NOTES; i++) expect(last.fs.text(`Notes/${String(i).padStart(3, '0')}.md`)).toBe(`note ${i}\n`);
	// Hardly any note was asked for twice.
	expect(asked + made()).toBeLessThan(NOTES + 15);
	await world.settle();
	expect(laptop.fs.text('Notes/from the phone.md')).toBe('typed there\n');
});

test('stopped in the middle of a page, it stops there, and the same engine started again goes on from there', async () => {
	const { world, laptop } = await vault();
	let notes = 0;
	const phone = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's phone", 'Basia', {
		fetch: (async (url: string, init?: RequestInit) => {
			if (/\/notes\/[^/?]+\?/.test(String(url)) && ++notes === 20) void phone.engine.stop();
			return fetch(url, init);
		}) as typeof fetch
	});
	await phone.engine.start();
	await until(() => notes >= 20);
	await phone.engine.stop();
	const here = [...phone.fs.files.keys()].filter((path) => path.startsWith('Notes/')).length;
	expect(here).toBeGreaterThanOrEqual(19);
	expect(here).toBeLessThan(30);
	const asked = notes;
	await online(phone);
	await world.settle();
	expect([...phone.fs.files.keys()].filter((path) => path.startsWith('Notes/'))).toHaveLength(NOTES);
	expect(notes).toBeLessThan(asked + NOTES - here + 5);
});

/** How many of the vault's notes are there. */
const notesIn = (fs: { files: Map<string, unknown> }) => [...fs.files.keys()].filter((path) => path.startsWith('Notes/')).length;

test("closed between a plugin's last file and its going in: it goes in first at the next start, not after the rest of the page", async () => {
	const world = new World();
	stops.push(() => world.stop());
	const laptop = await world.setup('Arthur');
	await online(laptop);
	install(laptop, '0.9.0');
	await laptop.engine.syncNow();
	for (let i = 0; i < NOTES; i++) laptop.fs.put(`Notes/${i}.md`, `note ${i}\n`);
	await world.settle();
	/** A store that never answers once the plugin's files are about to go in: that is where Obsidian is closed. */
	class ClosedThere extends MemoryStore {
		isClosed = false;
		override async set(key: string, value: unknown): Promise<void> {
			this.isClosed ||= key === 'placing-plugins';
			return this.isClosed ? new Promise<void>(() => {}) : super.set(key, value);
		}
	}
	const store = new ClosedThere();
	const phone = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's phone", 'Basia', { store, clock: fast() });
	void phone.engine.start();
	await until(() => store.isClosed);
	const state = stateOf(phone);
	expect(state.data.get('staged-plugins')).toHaveLength(3);
	expect(state.data.get('position')).toBeGreaterThan(0);
	expect([code(phone.fs)['main.js'], notesIn(phone.fs)]).toEqual([undefined, 0]);

	const next = startFrom(state, pairingOf(phone));
	let had = -1;
	next.engine.on('self-updated', () => (had = notesIn(next.fs)));
	await next.done();
	await next.engine.stop();
	expect(had).toBe(0);
	expect(notJust(next.fs, '0.9.0')).toEqual([]);
	expect(notesIn(next.fs)).toBe(NOTES);
});

test("an engine that ends late, beside the one a reload started, doesn't put that one's place in the log back", async () => {
	const { world, laptop } = await vault();
	let notes = 0;
	let answer!: () => void;
	const late = new Promise<void>((resolve) => (answer = resolve));
	const phone = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's phone", 'Basia', {
		clock: fast(),
		fetch: (async (url: string, init?: RequestInit) => {
			if (/\/notes\/[^/?]+\?/.test(String(url)) && ++notes === 40) await late;
			return fetch(url, init);
		}) as typeof fetch
	});
	await phone.engine.start();
	await until(() => notes >= 40);
	const stopped = phone.engine.stop();
	const { ports } = phone.engine as unknown as { ports: Ports };
	const next = new SyncEngine({ ...ports, fetch });
	stops.push(() => next.stop());
	await next.start();
	await until(() => next.connected);
	await next.syncNow();
	expect(notesIn(phone.fs)).toBe(NOTES);
	const place = phone.store.data.get('position') as number;
	answer();
	await stopped;
	expect(phone.store.data.get('position')).toBe(place);
});

test("an agent's machine, killed in the middle of a page that also says it may see something no more: that isn't lost, and the file goes", async () => {
	const world = new World();
	stops.push(() => world.stop());
	const ada = await world.setup('Ada');
	await online(ada);
	ada.fs.put('Work/plan.md', 'the plan\n');
	await world.settle();
	const machine = await joinAgent(world, await makeAgent(ada, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work']);
	await world.settle();
	expect(machine.fs.text('Work/plan.md')).toBe('the plan\n');
	await offline(machine);
	ada.fs.put('Work/plan.md', `${PRIVATE}the plan\n`);
	await world.settle();
	for (let i = 0; i < 60; i++) ada.fs.put(`Work/${i}.md`, `${i}\n`);
	await world.settle();

	let applied = 0;
	const cut = startFrom(stateOf(machine), pairingOf(machine), {
		ports: {
			clock: fast(),
			trace: (event) => void (event === 'applied' && applied++),
			fetch: (async (url: string, init?: RequestInit) => (applied >= 20 ? new Promise<Response>(() => {}) : fetch(url, init))) as typeof fetch
		}
	});
	void cut.engine.start();
	await until(() => applied >= 20);
	await Bun.sleep(20);
	const state = stateOf(cut);
	cut.kill();
	const has = (files: Map<string, unknown>) => [...files.keys()].filter((path) => /^Work\/\d+\.md$/.test(path)).length;
	expect(has(state.files)).toBeLessThan(60);
	expect(state.files.has('Work/plan.md')).toBe(true);

	const next = startFrom(state, pairingOf(machine));
	await next.done();
	await next.engine.syncNow();
	await next.engine.stop();
	expect(next.fs.text('Work/plan.md')).toBeUndefined();
	expect(has(next.fs.files)).toBe(60);
});

describe('a plugin that keeps its place only between pages', () => {
	/** A page of the log as such a plugin asks for it. */
	const page = async (d: TestDevice, since: number, query = '') =>
		(d.engine.api as unknown as { authed(rest: string): Promise<{ entries: LogEntry[]; next: number; more: boolean }> }).authed(`changes?since=${since}${query}`);

	test('gets short pages until it has read the log to its end once, and from then on as long as ever; one that asks for long pages gets them at once', async () => {
		const { world, laptop } = await vault();
		const phone = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's phone", 'Basia');
		const seen: string[] = [];
		let since = 0;
		for (let more = true; more; ) {
			const got = await page(phone, since);
			expect(got.entries.length).toBeLessThanOrEqual(FIRST_READ_PAGE);
			if (got.more) expect(got.next).toBe(got.entries.at(-1)!.seq);
			seen.push(...got.entries.flatMap((e) => (e.action === 'hidden' ? [] : [e.file.path])));
			({ next: since, more } = got);
		}
		expect(new Set(seen.filter((path) => path.startsWith('Notes/'))).size).toBe(NOTES);
		// It is through: whatever it reads next comes in one go, however much that is.
		expect((await page(phone, 0)).more).toBe(false);

		const other = await world.join(await laptop.engine.api.invite('person'), 'Celina', "Celina's phone", 'Celina');
		expect((await page(other, 0, '&most=500')).more).toBe(false);
		const third = await world.join(await laptop.engine.api.invite('person'), 'Dora', "Dora's phone", 'Dora');
		expect((await page(third, 0)).entries).toHaveLength(FIRST_READ_PAGE);
		for (const most of ['0', '-1', 'x', '1.5']) await expect(page(third, 0, `&most=${most}`)).rejects.toThrow();
	});

	const OLD = process.env.OXIDIAN_OLD;
	/**
	 * The reported phone itself: `OXIDIAN_OLD` names a checkout of the release it ran (`git worktree add ../old f20360ce`, plugin 0.3.1,
	 * and `bun install` there). Skipped without one.
	 */
	test.skipIf(!OLD)('0.3.1, never open for a whole long page: it gets the vault, its own update, and sends what it has', async () => {
		const client = (await import(join(OLD!, 'packages/sync-client/src/index.ts'))) as Record<string, any>;
		const { world, laptop } = await vault('0.3.1', '0.17.0');
		const keys = client.keysFrom(await client.generateKeys());
		const device = await client.claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('person'), personName: 'Basia', deviceName: "Basia's phone" }, keys);
		const fs = new client.MemoryFs();
		const store = new client.MemoryStore();
		install({ fs }, '0.3.1');
		let starts = 0;
		for (; starts < 6 && code(fs)['manifest.json'] !== build('0.17.0')['manifest.json']; starts++) {
			const { net, isCut } = cutAfter(70);
			const engine = new client.SyncEngine({ fs, store, keys, device, fetch: net, socket: (url: string) => new WebSocket(url), presence: { name: 'Phone', color: '#0a0' }, adoptConfig: true, build: '0.3.1' });
			fs.put('Notes/from the phone.md', 'typed there\n');
			await engine.start();
			await Promise.race([isCut, engine.idle()]);
			await Bun.sleep(20);
			engine.started = false;
			engine.conn.stop();
		}
		expect(starts).toBeLessThan(6);
		expect(notJust(fs, '0.17.0')).toEqual([]);
		for (let i = 0; i < NOTES; i++) expect(fs.text(`Notes/${String(i).padStart(3, '0')}.md`)).toBe(`note ${i}\n`);
		await world.settle();
		expect(laptop.fs.text('Notes/from the phone.md')).toBe('typed there\n');
	});

	/** An admin's phone as 0.3.1 left it: its own store in the middle of a first sync, in which its updater then put 0.17.0 in place. */
	test.skipIf(!OLD)("0.3.1's updater put 0.17.0 in place in the middle of its first sync, on an admin's phone: it stays there, and goes to the vault", async () => {
		const client = (await import(join(OLD!, 'packages/sync-client/src/index.ts'))) as Record<string, any>;
		const { world, laptop } = await vault();
		install(laptop, oldBuild('0.3.1'));
		await world.settle();
		const raw = await generateKeys();
		const device = await client.claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('device'), deviceName: 'Phone' }, client.keysFrom(raw));
		const fs = new client.MemoryFs();
		const store = new client.MemoryStore();
		install({ fs }, oldBuild('0.3.1'));
		const { net, isCut } = cutAfter(70);
		const engine = new client.SyncEngine({ fs, store, keys: client.keysFrom(raw), device, fetch: net, socket: (url: string) => new WebSocket(url), presence: { name: 'Phone', color: '#0a0' }, adoptConfig: true, build: '0.3.1' });
		await engine.start();
		await isCut;
		await Bun.sleep(20);
		engine.started = false;
		engine.conn.stop();
		install({ fs }, '0.17.0');
		const run = startFrom({ files: new Map(fs.files), data: structuredClone(store.data) }, { info: device, keys: keysFrom(raw) }, { ports: { ownCodeByUpdaterOnly: true, adoptConfig: true } });
		await run.done();
		await run.engine.syncNow();
		await run.engine.stop();
		expect(notJust(run.fs, '0.17.0')).toEqual([]);
		expect(notesIn(run.fs)).toBe(NOTES);
		await world.settle();
		expect(notJust(laptop.fs, '0.17.0')).toEqual([]);
	});
});
