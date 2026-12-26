import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { join } from 'node:path';
import { realClock, type Clock } from '@oxidian/sync-client';
import type { LogEntry } from '@oxidian/protocol';
import { FIRST_READ_PAGE } from '../src/core/first-read';
import { online, until, World, type TestDevice } from './harness';
import { pairingOf, startFrom, stateOf, type DeviceState, type Pairing } from './kill-at-every-step';
import { build, code, install, notJust } from './plugin-builds';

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
});
