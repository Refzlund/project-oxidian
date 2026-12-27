import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { EDITED_NOTES, TOLD_MARK } from '../../packages/sync-client/src/live-notes';
import { online, until, World, type TestDevice } from './harness';
import { killedAtEveryStep, pairingOf, startFrom, stateOf, type DeviceState, type KillPoint, type Pairing, type Run } from './kill-at-every-step';

/**
 * What is written offline in a note that isn't open goes up after the device's next start, however that goes: "the server
 * has it" is only ever noted once the server has said so.
 */
// Well past what each takes, for a busy computer.
setDefaultTimeout(60_000);
const START: Record<string, string> = {
	'Note.md': 'one\n',
	'Other.md': 'two\n',
	'Sheet.md': '---\noxidian-sheet: true\n---\n```oxidian-sheet\n{"version":1}\n{"cell":"A1","v":40}\n```\n',
	'Drawing.md': '---\noxidian-drawing: true\n---\n```oxidian-drawing\n{"version":1}\n{"id":"e1","x":40}\n```\n',
	'Pic.png': 'the picture',
	'data.json': '{"a":1}'
};
/** What she writes in each offline. */
const HERS: Record<string, string> = {
	'Note.md': 'one\nhers\n',
	'Sheet.md': START['Sheet.md'].replace('"v":40}', '"v":41}\n{"cell":"A2","v":7}'),
	'Drawing.md': START['Drawing.md'].replace('"x":40}', '"x":41}\n{"id":"e2","x":7}'),
	'Pic.png': 'her picture',
	'data.json': '{"a":2}'
};
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let pairing: Pairing;
/** Her device as it was when she went offline. */
let before: DeviceState;
let runs: Run[];

/** A vault of two people with `START` in it, and her device offline. */
async function begin(): Promise<void> {
	runs = [];
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	for (const [path, text] of Object.entries(START)) arthur.fs.put(path, text);
	await world.settle();
	expect(basia.fs.text('Note.md')).toBe('one\n');
	pairing = pairingOf(basia);
	await leave();
}
async function end(): Promise<void> {
	for (const run of runs) await run.engine.stop().catch(() => {});
	await world.stop();
}
beforeEach(begin);
afterEach(end);

/** She goes offline, her device stopped as it is. */
async function leave(): Promise<void> {
	await basia.engine.stop();
	basia.online = false;
	before = stateOf(basia);
}

/** A network that can be down: every request fails then, so no socket is asked for either. */
function network(down: boolean, refuse?: (url: string, init?: RequestInit) => boolean) {
	const net = { down };
	const request = (async (url: string, init?: RequestInit) => {
		if (net.down || refuse?.(String(url), init)) throw new TypeError('offline');
		return fetch(url, init);
	}) as typeof fetch;
	return { net, ports: { fetch: request } };
}

/** What her device holds after she wrote `edits` offline and Obsidian ended, properly or not. */
async function wrote(edits: Record<string, string>, properly: boolean, from = before): Promise<DeviceState> {
	const run = startFrom(from, pairing, { ports: network(true).ports });
	await run.engine.start();
	for (const [path, text] of Object.entries(edits)) {
		run.fs.put(path, text);
		run.engine.fileChanged(path);
	}
	await run.engine.idle();
	if (properly) await run.engine.stop();
	else run.kill();
	return stateOf(run);
}

/**
 * Her device started on `from`, until it is done. The socket is up only once the first pass is through: over any real
 * distance it is (a ticket, the socket, a hello and a welcome), and on this computer only now and then. Or she starts
 * offline, and the connection comes later.
 */
async function startAgain(from: DeviceState, connected: 'from the start' | 'later' = 'from the start'): Promise<Run> {
	const { net, ports } = network(connected === 'later');
	let open = () => {};
	const passed = new Promise<void>((resolve) => (open = resolve));
	const request = (async (url: string, init?: RequestInit) => {
		if (new URL(url).pathname.endsWith('/ticket')) await passed;
		return ports.fetch(url, init);
	}) as typeof fetch;
	const run = startFrom(from, pairing, { ports: { fetch: connected === 'later' ? ports.fetch : request } });
	runs.push(run);
	await run.engine.start();
	if (connected === 'from the start') await run.engine.syncNow();
	await run.engine.idle();
	open();
	net.down = false;
	run.engine.nudge();
	await until(() => run.engine.connected, 20_000);
	await run.engine.syncNow();
	return run;
}

/** Every file of `paths` as the others have it now. */
async function theirs(paths: string[]): Promise<Record<string, string | undefined>> {
	await arthur.engine.syncNow();
	return Object.fromEntries(paths.map((path) => [path, arthur.fs.text(path)]));
}

describe('written offline, then Obsidian ended', () => {
	for (const properly of [true, false])
		for (const connected of ['from the start', 'later'] as const)
			test(`${properly ? 'closed' : 'killed'}, and started with the connection there ${connected}: a note, a sheet, a drawing, a picture and a text file all go up`, async () => {
				const run = await startAgain(await wrote(HERS, properly), connected);
				expect(await theirs(Object.keys(HERS))).toEqual(HERS);
				for (const [path, text] of Object.entries(HERS)) expect(run.fs.text(path)).toBe(text);
			});

	test('and started again offline, twice, before the connection is there', async () => {
		let state = await wrote(HERS, true);
		for (let i = 0; i < 2; i++) state = await wrote({}, i === 0, state);
		await startAgain(state);
		expect(await theirs(Object.keys(HERS))).toEqual(HERS);
	});

	test('killed at any step while she writes: what is in her files goes up at the next start', async () => {
		const paths = ['Note.md', 'Sheet.md'];
		/** Her files saved, and her engine told of it, offline (so it never connects, which `killedAtEveryStep` would wait for). */
		const write = async (kill?: KillPoint | null): Promise<Run> => {
			const files = new Map(before.files);
			for (const path of paths) files.set(path, { bytes: new TextEncoder().encode(HERS[path]), mtime: Date.now() + 5000 });
			const run = startFrom({ files, data: before.data }, pairing, { kill, ports: network(true).ports });
			let done = false;
			void (async () => {
				await run.engine.start();
				for (const path of paths) run.engine.fileChanged(path);
				await run.engine.idle();
				done = true;
			})();
			await until(() => run.power.cut || done, 20_000);
			run.kill();
			return run;
		};
		// Each kill in a vault of its own, whose notes have other ids: a step is named by the note's path there.
		const ids = () => paths.map((path) => [arthur.engine.fileIdOf(path)!, path] as const);
		const named = (what: string) => ids().reduce((name, [id, path]) => name.replace(id, `<${path}>`), what);
		const { steps } = (await write()).power;
		const points = [null, ...steps.map((what, i) => ({ what: named(what), nth: steps.slice(0, i + 1).filter((s) => s === what).length }))];
		expect(points.map((p) => p?.what)).toContain('set edited-notes');

		const faults: string[] = [];
		for (const point of points) {
			await end();
			await begin();
			const kill = point && { what: ids().reduce((what, [id, path]) => what.replace(`<${path}>`, id), point.what), nth: point.nth };
			await startAgain(stateOf(await write(kill)));
			const got = await theirs(paths);
			for (const path of paths) if (got[path] !== HERS[path]) faults.push(`${point ? `${point.what} (${point.nth})` : 'before anything'}: ${path} is ${JSON.stringify(got[path])}`);
		}
		expect(faults).toEqual([]);
	});

	test('killed at any step of the start that sends it: it goes up at the one after', async () => {
		const faults: string[] = [];
		const state = await wrote({ 'Note.md': HERS['Note.md'], 'Drawing.md': HERS['Drawing.md'] }, false);
		// (The socket is up only after the first pass, as over any real distance: that pass took it for sent.)
		const late = (async (url: string, init?: RequestInit) => {
			if (new URL(url).pathname.endsWith('/ticket')) await Bun.sleep(400);
			return fetch(url, init);
		}) as typeof fetch;
		for await (const { run, at } of killedAtEveryStep(state, pairing, { ports: { fetch: late } })) {
			const again = await startAgain(stateOf(run));
			const got = await theirs(['Note.md', 'Drawing.md']);
			for (const path of ['Note.md', 'Drawing.md']) if (got[path] !== HERS[path]) faults.push(`${at}: ${path} is ${JSON.stringify(got[path])}`);
			await again.engine.stop();
		}
		expect(faults).toEqual([]);
	});
});

describe('a start whose sending goes wrong', () => {
	test('the connection goes after the first of three notes, and Obsidian ends: the others go up at the next start', async () => {
		const edits = { 'Note.md': HERS['Note.md'], 'Sheet.md': HERS['Sheet.md'], 'Drawing.md': HERS['Drawing.md'] };
		const state = await wrote(edits, false);
		let sent = 0;
		// Every change of a note after the first is cut off; the count of her edits would still get through.
		const { ports } = network(false, (url, init) => init?.method === 'POST' && /\/notes\/(?!heads)[^/]+$/.test(new URL(url).pathname) && ++sent > 1);
		const run = startFrom(state, pairing, { ports });
		await run.engine.start();
		await run.engine.syncNow().catch(() => {});
		expect(sent).toBeGreaterThan(1);
		run.kill();
		await startAgain(stateOf(run));
		expect(await theirs(Object.keys(edits))).toEqual(edits);
	});

	test('one note she may only read by now: nothing of hers goes into it, and the others go up', async () => {
		const state = await wrote({ 'Other.md': 'two\nnot hers to write\n', 'Note.md': HERS['Note.md'] }, false);
		await arthur.engine.api.setRules([{ id: 'r1', filter: 'file.path == "Other.md"', who: [basia.info.personId], level: 'read' }]);
		await world.settle();
		const run = await startAgain(state);
		await world.settle();
		await run.engine.syncNow();
		expect(await theirs(['Other.md', 'Note.md'])).toEqual({ 'Other.md': START['Other.md'], 'Note.md': HERS['Note.md'] });
		expect(run.fs.text('Other.md')).toBe(START['Other.md']);
		// Her words are kept beside, on her device.
		expect([...run.fs.files.values()].some((f) => new TextDecoder().decode(f.bytes).includes('not hers to write'))).toBe(true);
	});
});

describe('what a start and a pass ask for', () => {
	/** A request for one note's state, or with an edit of it. */
	const ofNote = (url: string) => /\/notes\/(?!heads|texts)[^/]+$/.exec(new URL(url).pathname)?.[0].slice('/notes/'.length);

	test('without a connection it tries once, not once for every note; nor again and again after a tab closed', async () => {
		const state = await wrote({ 'Note.md': HERS['Note.md'], 'Sheet.md': HERS['Sheet.md'], 'Drawing.md': HERS['Drawing.md'], 'Other.md': 'two\nhers\n' }, false);
		let tried = 0;
		const ports = {
			fetch: (async () => {
				tried++;
				throw new TypeError('offline');
			}) as unknown as typeof fetch
		};
		const run = startFrom(state, pairing, { ports });
		runs.push(run);
		await run.engine.start();
		await run.engine.syncNow();
		await run.engine.idle();
		expect(tried).toBeGreaterThan(0);
		expect(tried).toBeLessThan(12);

		const note = (await run.engine.openNote('Note.md'))!;
		await Bun.sleep(100);
		note.close();
		run.engine.noteLeft(run.engine.fileIdOf('Note.md')!);
		await Bun.sleep(500);
		tried = 0;
		await Bun.sleep(2000);
		expect(tried).toBeLessThan(4);
	});

	test('a list whose edits were all sent long ago: once the welcome says so, no more of them is asked about', async () => {
		const run0 = startFrom(before, pairing);
		runs.push(run0);
		const paths = Array.from({ length: 40 }, (_, i) => `Old/${i}.md`);
		await run0.engine.start();
		for (const path of paths) {
			run0.fs.put(path, 'old\n');
			run0.engine.fileChanged(path);
		}
		await run0.engine.syncNow();
		world.server.advance(31_000);
		for (const path of paths) {
			run0.fs.put(path, 'old\nand edited\n');
			run0.engine.fileChanged(path);
		}
		await run0.engine.syncNow();
		await run0.engine.idle();
		await until(() => run0.engine.connected, 20_000);
		await Bun.sleep(300);
		await run0.engine.stop();
		const state = stateOf(run0);
		const count = state.data.get('edit-mark') as number;
		state.data.set(EDITED_NOTES, paths.map((path, i) => [run0.engine.fileIdOf(path), count - i]));

		const asked = new Set<string>();
		const slow = (async (url: string, init?: RequestInit) => {
			const note = ofNote(url);
			if (note) asked.add(note);
			await Bun.sleep(20);
			return fetch(url, init);
		}) as typeof fetch;
		const run = startFrom(state, pairing, { ports: { fetch: slow } });
		runs.push(run);
		await run.engine.start();
		await run.engine.syncNow();
		await until(() => run.engine.connected, 20_000);
		await run.engine.idle();
		expect(asked.size).toBeLessThan(paths.length / 2);
		expect(run.store.data.get(EDITED_NOTES)).toEqual([]);
	});

	/** Her device started on `from`, whose requests go through `answer` (null: as ever); the socket is up only after the first pass, or first of all. */
	async function startWith(from: DeviceState, answer: (url: string) => Response | null, socket: 'late' | 'first'): Promise<Run> {
		let connected = () => socket === 'late';
		const ports = {
			fetch: (async (url: string, init?: RequestInit) => {
				const { pathname } = new URL(url);
				if (socket === 'late' && pathname.endsWith('/ticket')) await Bun.sleep(400);
				if (!/\/(ticket|session)$/.test(pathname)) await until(connected, 20_000);
				return answer(url) ?? fetch(url, init);
			}) as typeof fetch
		};
		const run = startFrom(from, pairing, { ports });
		runs.push(run);
		connected = () => socket === 'late' || run.engine.connected;
		await run.engine.start();
		await run.engine.syncNow();
		await until(() => run.engine.connected, 20_000);
		await Bun.sleep(300);
		await run.engine.idle();
		return run;
	}
	const failed = () => new Response('{"error":"server-error"}', { status: 500 });

	for (const socket of ['late', 'first'] as const) {
		test(`a note the server fails only as Obsidian starts, just being updated say (the socket ${socket}): it is sent all the same`, async () => {
			const state = await wrote({ 'Note.md': HERS['Note.md'] }, false);
			const id = arthur.engine.fileIdOf('Note.md');
			let once = true;
			const starting = () => (socket === 'late' ? !runs.at(-1)!.engine.connected : once && !(once = false));
			const run = await startWith(state, (url) => (ofNote(url) === id && starting() ? failed() : null), socket);
			// (The next pass, a minute later at most; and the next start.)
			await run.engine.syncNow();
			await run.engine.stop();
			await startAgain(stateOf(run));
			expect(await theirs(['Note.md'])).toEqual({ 'Note.md': HERS['Note.md'] });
		});

		test(`a picture pasted offline into her private note, and the server fails that note (the socket ${socket}): nobody gets the picture`, async () => {
			await online(basia);
			basia.fs.put('Diary.md', '---\nprivate: true\n---\nmine\n');
			basia.engine.fileChanged('Diary.md');
			await world.settle();
			await leave();
			const id = basia.engine.fileIdOf('Diary.md');
			const state = await wrote({ 'Diary.md': '---\nprivate: true\n---\nmine\n![[secret.png]]\n', 'secret.png': 'her secret' }, false);
			let failing = true;
			const run = await startWith(state, (url) => (failing && ofNote(url) === id ? failed() : null), socket);
			for (const works of [false, true]) {
				failing = !works;
				await run.engine.syncNow();
				await run.engine.idle();
				world.server.advance(61_000);
				await Bun.sleep(100);
				expect(await theirs(['Diary.md', 'secret.png'])).toEqual({ 'Diary.md': undefined, 'secret.png': undefined });
			}
			expect((await run.engine.api.snapshot()).files.map((f) => f.path)).toContain('secret.png');
		});
	}

	test('one note whose request is cut off every time: those behind it go up, and it does once it gets through', async () => {
		const state = await wrote({ 'Note.md': HERS['Note.md'], 'Other.md': 'two\nhers\n', 'Sheet.md': HERS['Sheet.md'] }, false);
		const [first] = (state.data.get(EDITED_NOTES) as [string, number][])[0];
		expect(first).toBe(arthur.engine.fileIdOf('Note.md')!);
		let cut = true;
		const run = await startWith(
			state,
			(url) => {
				if (cut && ofNote(url) === first) throw new TypeError('cut off');
				return null;
			},
			'late'
		);
		await run.engine.syncNow();
		expect(await theirs(['Note.md', 'Other.md', 'Sheet.md'])).toEqual({ 'Note.md': START['Note.md'], 'Other.md': 'two\nhers\n', 'Sheet.md': HERS['Sheet.md'] });
		cut = false;
		await run.engine.syncNow();
		expect(await theirs(['Note.md'])).toEqual({ 'Note.md': HERS['Note.md'] });
	});

	test("the device's own count is behind the server's (its folder was replaced, or the count wasn't written down): the edit goes up", async () => {
		const run0 = startFrom(before, pairing);
		runs.push(run0);
		await run0.engine.start();
		await until(() => run0.engine.connected, 20_000);
		for (let i = 0; i < 5; i++) {
			run0.fs.put('Other.md', `two\n${i}\n`);
			run0.engine.fileChanged('Other.md');
			await run0.engine.idle();
		}
		await Bun.sleep(300);
		await run0.engine.stop();
		const behind = stateOf(run0);
		behind.data.delete('edit-mark');
		behind.data.set(EDITED_NOTES, []);
		// The welcome comes before the first pass gets anywhere.
		let open = () => {};
		const welcome = new Promise<void>((resolve) => (open = resolve));
		const ports = {
			fetch: (async (url: string, init?: RequestInit) => {
				if (!/\/(ticket|session)$/.test(new URL(url).pathname)) await welcome;
				return fetch(url, init);
			}) as typeof fetch
		};
		const run = startFrom(await wrote({ 'Note.md': HERS['Note.md'] }, false, behind), pairing, { ports });
		runs.push(run);
		await run.engine.start();
		await until(() => run.engine.connected, 20_000);
		await Bun.sleep(50);
		open();
		await run.engine.syncNow();
		await run.engine.idle();
		expect(await theirs(['Note.md', 'Other.md'])).toEqual({ 'Note.md': HERS['Note.md'], 'Other.md': 'two\n4\n' });
	});

	describe('an older copy of the device is put back, and she writes on offline, more than the server counted since', () => {
		/** Her device goes on from `state` for a while, so that the server counts five more edits than that knows of. */
		async function goesOnFrom(state: DeviceState): Promise<void> {
			const run = startFrom(state, pairing);
			runs.push(run);
			await run.engine.start();
			await until(() => run.engine.connected, 20_000);
			for (let i = 0; i < 5; i++) {
				run.fs.put('Other.md', `two\n${i}\n`);
				run.engine.fileChanged('Other.md');
				await run.engine.idle();
			}
			await Bun.sleep(300);
			await run.engine.stop();
		}

		/** The copy with `edits` in it, and then eight more to her drawing, a start of Obsidian for each; and what her device is once it's connected. */
		async function writesOnIn(copy: DeviceState, edits: Record<string, string>): Promise<Run> {
			let state = await wrote(edits, true, copy);
			for (let x = 41; x < 49; x++) state = await wrote({ 'Drawing.md': START['Drawing.md'].replace('"x":40', `"x":${x}`) }, true, state);
			// The welcome comes before the first pass gets anywhere.
			let open = () => {};
			const welcome = new Promise<void>((resolve) => (open = resolve));
			const request = (async (url: string, init?: RequestInit) => {
				if (!/\/(ticket|session)$/.test(new URL(url).pathname)) await welcome;
				return fetch(url, init);
			}) as typeof fetch;
			const run = startFrom(state, pairing, { ports: { fetch: request } });
			runs.push(run);
			await run.engine.start();
			await until(() => run.engine.connected, 20_000);
			await Bun.sleep(50);
			open();
			await run.engine.syncNow();
			await run.engine.idle();
			return run;
		}
		const moved = START['Drawing.md'].replace('"x":40', '"x":48');

		for (const kept of [true, false])
			test(`all of it goes up${kept ? '' : ', also from a copy of a version that did not keep what the server was told, when this one wrote it'}`, async () => {
				const copy = structuredClone({ files: before.files, data: before.data }) as DeviceState;
				expect(copy.data.has(TOLD_MARK)).toBe(true);
				if (!kept) copy.data.delete(TOLD_MARK);
				await goesOnFrom(before);
				await writesOnIn(copy, { 'Note.md': HERS['Note.md'] });
				expect(await theirs(['Note.md', 'Drawing.md'])).toEqual({ 'Note.md': HERS['Note.md'], 'Drawing.md': moved });
			});

		test('a note of hers that is Private: it goes up for her phone, and nobody else has it', async () => {
			await online(basia);
			const phone = await world.join(await basia.engine.api.invite('device'), 'Basia', "Basia's phone");
			await online(phone);
			const own = '---\nprivate: true\n---\nmine\n';
			basia.fs.put('Diary.md', own);
			basia.engine.fileChanged('Diary.md');
			await world.settle();
			expect(phone.fs.text('Diary.md')).toBe(own);
			await leave();
			const copy = structuredClone({ files: before.files, data: before.data }) as DeviceState;
			await goesOnFrom(before);
			await writesOnIn(copy, { 'Diary.md': `${own}hers\n` });
			await phone.engine.syncNow();
			expect(phone.fs.text('Diary.md')).toBe(`${own}hers\n`);
			expect(await theirs(['Diary.md', 'Drawing.md'])).toEqual({ 'Diary.md': undefined, 'Drawing.md': moved });
			expect([...arthur.fs.files.keys()].filter((path) => arthur.fs.text(path)?.includes('mine'))).toEqual([]);
		});
	});

	test('written in again between the start and the welcome, and in a pane open since the start: all of it goes up', async () => {
		const state = await wrote({ 'Note.md': 'one\nhers\n', 'Other.md': 'two\nhers\n' }, false);
		let open = () => {};
		const passed = new Promise<void>((resolve) => (open = resolve));
		const ports = {
			fetch: (async (url: string, init?: RequestInit) => {
				if (new URL(url).pathname.endsWith('/ticket')) await passed;
				return fetch(url, init);
			}) as typeof fetch
		};
		const run = startFrom(state, pairing, { ports });
		runs.push(run);
		await run.engine.start();
		const pane = (await run.engine.openNote('Other.md'))!;
		pane.text.insert(pane.text.length, 'and in the pane\n');
		run.fs.put('Note.md', 'one\nhers\nand more\n');
		run.engine.fileChanged('Note.md');
		await Bun.sleep(100);
		open();
		await until(() => run.engine.connected, 20_000);
		await run.engine.syncNow();
		const want = { 'Note.md': 'one\nhers\nand more\n', 'Other.md': 'two\nhers\nand in the pane\n' };
		await until(async () => JSON.stringify(await theirs(Object.keys(want))) === JSON.stringify(want), 10_000).catch(() => {});
		expect(await theirs(Object.keys(want))).toEqual(want);
		pane.close();
	});

	test('a reader who tried once is told once: not at the next start, nor for edits that went up while she still might write', async () => {
		// (A note some word was once deleted from: an exchange carries that deletion each time.)
		await online(basia);
		for (const text of ['o\n', 'one\n']) {
			arthur.fs.put('Note.md', text);
			arthur.engine.fileChanged('Note.md');
			await world.settle();
		}
		await leave();
		const state = await wrote({ 'Other.md': 'two\nnot hers to write\n' }, false);
		const readOnly = () => arthur.engine.api.setRules([{ id: 'r1', filter: 'file.path == "Other.md" || file.path == "Note.md"', who: [basia.info.personId], level: 'read' }]);
		await readOnly();
		await world.settle();
		const refusals = (run: Run) => {
			const told: string[] = [];
			run.engine.on('refused', ({ path }) => told.push(path));
			return told;
		};
		const start = async (from: DeviceState) => {
			const { ports } = network(false);
			const run = startFrom(from, pairing, { ports });
			const told = refusals(run);
			runs.push(run);
			await run.engine.start();
			await run.engine.syncNow();
			await until(() => run.engine.connected, 20_000);
			await run.engine.idle();
			run.kill();
			return { run, told };
		};
		const first = await start(state);
		expect(first.told).toEqual(['Other.md']);
		const again = stateOf(first.run);
		expect((again.data.get(EDITED_NOTES) as unknown[]).length).toBe(0);
		// Listed, though the server has it all, a deletion too: nothing is refused, so nothing is said.
		again.data.set(EDITED_NOTES, [[arthur.engine.fileIdOf('Note.md')!, 1000]]);
		expect((await start(again)).told).toEqual([]);
	});
});

describe('a long list at the start', () => {
	const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`Many/${i}.md`, `${i}\n`]));
	const theirsNow = async () => Object.values(await theirs(Object.keys(many)));

	test('60 notes written in offline all go up; and at the next start, the server having said so, none is asked about again', async () => {
		await online(basia);
		for (const [path, text] of Object.entries(many)) arthur.fs.put(path, text);
		await world.settle();
		await leave();
		const run = await startAgain(await wrote(Object.fromEntries(Object.keys(many).map((path) => [path, 'hers\n'])), false), 'later');
		expect(new Set(await theirsNow())).toEqual(new Set(['hers\n']));
		await run.engine.stop();

		// The list may still name them (the server's word on a mark comes with its next welcome): with that first, nothing is asked.
		let asked = 0;
		const { ports } = network(false, (url) => (/\/notes\/(?!heads)[^/]+$/.test(new URL(url).pathname) && asked++, false));
		const next = startFrom(stateOf(run), pairing, { ports });
		runs.push(next);
		await next.engine.start();
		await until(() => next.engine.connected, 20_000);
		await next.engine.syncNow();
		await next.engine.idle();
		expect(asked).toBeLessThan(5);
	});
});

describe('the note changed for everyone meanwhile', () => {
	test('it is not shared with her any more: nothing of hers goes into it, and the others go up', async () => {
		const state = await wrote({ 'Other.md': 'two\nnot hers to write any more\n', 'Note.md': HERS['Note.md'] }, false);
		await arthur.engine.api.setRules([{ id: 'r1', filter: 'file.path == "Other.md"', who: [basia.info.personId], level: 'hidden' }]);
		await world.settle();
		const run = await startAgain(state);
		await world.settle();
		await run.engine.syncNow();
		expect(await theirs(['Other.md', 'Note.md'])).toEqual({ 'Other.md': START['Other.md'], 'Note.md': HERS['Note.md'] });
	});

	test('he wrote in it too: both are in it, for both', async () => {
		const state = await wrote({ 'Note.md': 'one\nhers\n' }, false);
		arthur.fs.put('Note.md', 'his\none\n');
		arthur.engine.fileChanged('Note.md');
		await arthur.engine.syncNow();
		const run = await startAgain(state);
		expect(await theirs(['Note.md'])).toEqual({ 'Note.md': 'his\none\nhers\n' });
		await run.engine.syncNow();
		expect(run.fs.text('Note.md')).toBe('his\none\nhers\n');
	});

	test('it grew into several segments: hers goes up into those', async () => {
		const state = await wrote({ 'Note.md': 'hers\none\n' }, false);
		const line = 'a line of what he pasted into the note, long enough\n';
		const big = 'one\n' + line.repeat(Math.ceil((LIMITS.segmentSplitAt * 1.2) / line.length));
		arthur.fs.put('Note.md', big);
		arthur.engine.fileChanged('Note.md');
		await arthur.engine.syncNow();
		const id = arthur.engine.fileIdOf('Note.md')!;
		await until(async () => ((arthur.store.data.get(`layout:${id}`) as { keys: string[] } | undefined)?.keys.length ?? 1) > 1, 20_000);
		await startAgain(state);
		const { 'Note.md': now } = await theirs(['Note.md']);
		expect(now?.length).toBe(big.length + 'hers\n'.length);
		expect(now?.startsWith('hers\none\n')).toBe(true);
	});

	test('two devices of hers, both written on offline: both go up, and end alike', async () => {
		await online(basia);
		const phone = await world.join(await basia.engine.api.invite('device'), 'Basia', "Basia's phone");
		await online(phone);
		await world.settle();
		await leave();
		await phone.engine.stop();
		phone.online = false;
		const laptop = await wrote({ 'Note.md': 'laptop\none\n' }, false);
		const [mine, laptopPairing] = [before, pairing];
		pairing = pairingOf(phone);
		const second = await wrote({ 'Note.md': 'one\nphone\n' }, false, stateOf(phone));
		const b = await startAgain(second, 'later');
		pairing = laptopPairing;
		before = mine;
		const a = await startAgain(laptop, 'later');
		await b.engine.syncNow();
		await a.engine.syncNow();
		expect(await theirs(['Note.md'])).toEqual({ 'Note.md': 'laptop\none\nphone\n' });
		expect([a, b].map((run) => run.fs.text('Note.md'))).toEqual(['laptop\none\nphone\n', 'laptop\none\nphone\n']);
	});

	test('he deleted it: the others still go up, and her device settles', async () => {
		const state = await wrote({ 'Note.md': HERS['Note.md'], 'Sheet.md': HERS['Sheet.md'] }, false);
		arthur.fs.files.delete('Note.md');
		arthur.engine.fileDeleted('Note.md');
		await world.settle();
		const run = await startAgain(state);
		expect(await theirs(['Sheet.md'])).toEqual({ 'Sheet.md': HERS['Sheet.md'] });
		await run.engine.stop();
		// The next start has nothing left to send, for a note that is gone neither.
		const again = await startAgain(stateOf(run));
		expect(again.store.data.get(EDITED_NOTES)).toEqual([]);
	});
});
