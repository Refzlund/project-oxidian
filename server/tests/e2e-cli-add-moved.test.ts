import { afterEach, expect, test } from 'bun:test';
import { rename } from 'node:fs/promises';
import { LIMITS } from '@oxidian/protocol';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { linkTo, type Box } from './e2e-cli-harness';
import { clearStage, inVault, LONG, newBox, start, toStop, world } from './e2e-cli-stage';
import type { TestDevice } from './harness';

/**
 * What the built program's `add` says of a file that isn't where the server listed it: moved or deleted by others while it ran, or moved here. It
 * tells nobody to put one back or to remove it, as they'd do that for everyone, and calls nothing missing that isn't.
 */
afterEach(clearStage, LONG);
const { newFileHoldMs } = LIMITS;
afterEach(() => void Object.assign(LIMITS, { newFileHoldMs }));

const PLAN = 'Site/Claude/plan';
/** The advice that undoes for everybody what somebody did. */
const UNDOING = /move it back|remove it|run this again|run the command again/i;

/** A way to the server, sockets too, that lets something happen before the next request for `word` goes on: the machine has heard of it by then. */
async function wayTo(url: string): Promise<{ url: string; before(word: string, act: () => Promise<void>): void; stop(): Promise<void> }> {
	const { hostname, port } = new URL(url);
	let next: { word: string; act: () => Promise<void> } | null = null;
	const open = new Set<Socket>();
	const server = createServer((near) => {
		const far = connect(Number(port), hostname);
		far.pipe(near);
		let turn = Promise.resolve();
		near.on('data', (piece) => {
			turn = turn.then(async () => {
				if (next && new RegExp(`/${next.word}(\\?\\S*)? HTTP/`).test(piece.toString('latin1'))) {
					const { act } = next;
					next = null;
					await act();
					await Bun.sleep(1_000);
				}
				far.write(piece);
			});
		});
		for (const [one, other] of [[near, far], [far, near]]) {
			open.add(one);
			one.on('error', () => other.destroy());
			one.on('close', () => (open.delete(one), other.destroy()));
		}
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	return {
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		before: (word, act) => void (next = { word, act }),
		async stop() {
			for (const socket of open) socket.destroy();
			await new Promise((resolve) => server.close(resolve));
		}
	};
}

/** Another person's changes, sent. */
async function others(laptop: TestDevice, { files = {}, folders = {}, deleted = [] }: { files?: Record<string, string>; folders?: Record<string, string>; deleted?: string[] }): Promise<void> {
	for (const [from, to] of Object.entries(files)) {
		await laptop.fs.rename(from, to);
		laptop.engine.fileRenamed(from, to);
	}
	for (const [from, to] of Object.entries(folders)) {
		for (const path of [...laptop.fs.files.keys()].filter((p) => p.startsWith(`${from}/`))) await laptop.fs.rename(path, to + path.slice(from.length));
		laptop.engine.folderRenamed(from, to);
	}
	for (const path of deleted) laptop.fs.files.delete(path);
	await laptop.engine.syncNow();
}

const numbered = (folder: string, n: number, type = 'txt') => Array.from({ length: n }, (_, i) => `${folder}/${String(i).padStart(3, '0')}.${type}`);
const filled = (paths: readonly string[]) => Object.fromEntries(paths.map((path) => [path, `${path}\n`]));

/** What `add` answered, and that it advises nobody to undo anything. */
async function added(box: Box, ...paths: string[]): Promise<any> {
	const { json, code } = await box.ask('add', ...paths);
	expect(code).toBe(json.exit);
	expect(JSON.stringify(json)).not.toMatch(UNDOING);
	return json;
}

test(
	'moved in the vault just before the list was had, and not heard of here yet: nothing is missing, and all is at its new place once `add` is done',
	async () => {
		const sub = numbered(`${PLAN}/sub`, 3);
		const [within, out, gone, stays] = numbered(PLAN, 4);
		const { laptop, made } = await start(filled([within, out, gone, stays, ...sub, 'Site/Claude/a.txt']));
		const way = toStop(await wayTo(world.server.url));
		const box = await newBox();
		await box.ask('join', linkTo(world, made, way.url), 'vault', '--no-watch');
		expect(await added(box, PLAN, 'Site/Claude/a.txt')).toMatchObject({ ok: true, missing: [] });

		way.before('snapshot', () => others(laptop, { files: { [within]: `${PLAN}/one.txt`, [out]: 'Site/Claude/out.txt', 'Site/Claude/a.txt': `${PLAN}/a.txt` }, folders: { [`${PLAN}/sub`]: `${PLAN}/more` }, deleted: [gone] }));
		const json = await added(box, PLAN);
		expect(json).toMatchObject({ ok: true, exit: 0, missing: [], movedOrDeleted: [] });
		// All of it is at the place it was asked for by, once that is said.
		expect(await box.text(`${PLAN}/a.txt`)).toBe('Site/Claude/a.txt\n');

		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		const now = [`${PLAN}/one.txt`, `${PLAN}/a.txt`, stays, ...sub.map((path) => path.replace('/sub/', '/more/')), 'Site/Claude/out.txt'].sort();
		expect([(await inVault(laptop, 'Site/Claude/')).filter((path) => path !== 'Site/Claude/notes.md'), await box.vault()]).toEqual([now, now]);
	},
	LONG
);

for (const [what, to] of [['into a folder that isn\'t kept here', 'Site/Claude/ideas'], ['within the folder that was asked for', `${PLAN}/more`]] as const)
	test(
		`others move files and a whole folder ${what} while \`add\` runs: they are where the vault has them, and nobody is told to undo that`,
		async () => {
			const stay = numbered(PLAN, 4);
			const sub = numbered(`${PLAN}/sub`, 3);
			const [one, two] = numbered(`${PLAN}/x`, 2);
			const { laptop, made } = await start(filled([...stay, ...sub, one, two]));
			const way = toStop(await wayTo(world.server.url));
			const box = await newBox();
			await box.ask('join', linkTo(world, made, way.url));
			way.before('lanes', () => others(laptop, { files: { [one]: `${to} 1.txt` }, folders: { [`${PLAN}/sub`]: to }, deleted: [two] }));
			const json = await added(box, PLAN);
			const moved = Object.fromEntries([[one, `${to} 1.txt`], ...sub.map((path) => [path, path.replace(`${PLAN}/sub`, to)])]);
			expect(json).toMatchObject({ ok: true, exit: 0, missing: [], downloaded: [...stay, ...Object.values(moved)].sort() });
			const said = Object.fromEntries(json.movedOrDeleted.map((f: { path: string; why: string }) => [f.path, f.why]));
			const out = to.startsWith(PLAN) ? {} : Object.fromEntries(Object.entries(moved).map(([path, at]) => [path, expect.stringContaining(`moved in the vault to "${at}" while this ran`)]));
			expect(said).toEqual({ ...out, [two]: expect.stringContaining('was deleted in the vault') });

			expect((await box.ask('flush')).json).toMatchObject({ ok: true });
			const now = [...stay, `${to} 1.txt`, ...sub.map((path) => path.replace(`${PLAN}/sub`, to))].sort();
			expect([(await inVault(laptop, 'Site/Claude/')).filter((path) => path !== 'Site/Claude/notes.md'), await box.vault()]).toEqual([now, now]);
		},
		LONG
	);

test(
	'deleted by others, or moved to where this workspace may not see, before it came down: it isn\'t called missing, and nothing is to be run again',
	async () => {
		const [stays, gone, closed] = numbered(PLAN, 3, 'md');
		const { laptop, made } = await start(filled([stays, gone, closed]));
		const way = toStop(await wayTo(world.server.url));
		const box = await newBox();
		await box.ask('join', linkTo(world, made, way.url), 'vault', '--no-watch');
		way.before('lanes', () => others(laptop, { files: { [closed]: 'Diary/closed.md' }, deleted: [gone] }));
		const json = await added(box, PLAN);
		expect(json).toMatchObject({ ok: true, exit: 0, downloaded: [stays], missing: [] });
		expect(json.movedOrDeleted.map((f: { path: string }) => f.path).sort()).toEqual([gone, closed]);
		// Where it went is nothing this workspace may know.
		expect(JSON.stringify(json)).not.toContain('Diary');
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		expect(await box.vault()).toEqual([stays]);

		// Out of its sight with nothing else asked for: whoever goes by the exit code mustn't go on without it.
		await box.ask('drop', stays);
		way.before('lanes', () => others(laptop, { files: { [stays]: 'Diary/stays.md' } }));
		const none = await box.ask('add', stays);
		expect(none).toMatchObject({ code: 1, json: { ok: false, code: 'not-found', downloaded: [], missing: [], movedOrDeleted: [{ path: stays }] } });
		expect(JSON.stringify(none.json)).not.toContain('Diary');
	},
	LONG
);

test(
	'others rename the whole folder asked for, and make a new file at the name of one that they deleted: the folder is said to need adding, and the new file is here',
	async () => {
		const [one, two] = numbered(PLAN, 2);
		const note = 'Site/Claude/spec.md';
		const { laptop, made } = await start(filled([one, two, note]));
		const way = toStop(await wayTo(world.server.url));
		const box = await newBox();
		await box.ask('join', linkTo(world, made, way.url));
		// (Else one that others only just made is kept from this machine for a moment.)
		Object.assign(LIMITS, { newFileHoldMs: 0 });
		way.before('lanes', async () => {
			await others(laptop, { folders: { [PLAN]: 'Site/Claude/ideas' }, deleted: [note] });
			laptop.fs.put(note, 'made anew\n');
			await laptop.engine.syncNow();
		});
		const json = await added(box, PLAN, note);
		expect(json).toMatchObject({ ok: true, exit: 0, missing: [], downloaded: ['Site/Claude/ideas/000.txt', 'Site/Claude/ideas/001.txt', note], movedOrDeleted: [{ path: PLAN, why: expect.stringMatching(/files were moved in the vault to "Site\/Claude\/ideas".* add "Site\/Claude\/ideas"/) }] });
		expect(await box.text(note)).toBe('made anew\n');
	},
	LONG
);

test(
	'moved here with the vault not having that yet: said with where it is, and that `flush` sends it',
	async () => {
		const many = numbered('Site/Claude/many', 4, 'md');
		const { laptop, made } = await start(filled(many));
		const box = await newBox();
		await box.ask('join', linkTo(world, made), 'vault');
		await added(box, many[0]);
		const before = await inVault(laptop, 'Site/');
		await Bun.sleep(2_500);
		// Its move waits for a yes, as others' files would go along.
		await rename(box.at('Site/Claude/many'), box.at('Site/Claude/drafts'));
		expect(await box.ask('flush')).toMatchObject({ code: 8, json: { code: 'move-held' } });

		const why = expect.stringMatching(/"Site\/Claude\/drafts\/000\.md": it was moved there here.* flush` sends it/);
		expect(await added(box, many[0])).toMatchObject({ ok: true, exit: 0, downloaded: [], missing: [{ path: many[0], why }], movedOrDeleted: [] });
		expect(await inVault(laptop, 'Site/')).toEqual(before);
		// All that was asked for is here, that one under its new name.
		expect(await added(box, 'Site/Claude')).toMatchObject({ ok: true, exit: 0, missing: [], movedOrDeleted: [{ path: many[0], why }] });
		expect((await box.run(['add', 'Site/Claude'])).out).not.toMatch(UNDOING);

		// With the others here too, nobody else's files go along any more: it goes as the one file it is.
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		expect(await inVault(laptop, 'Site/')).toEqual(before.map((path) => (path === many[0] ? 'Site/Claude/drafts/000.md' : path)).sort());
	},
	LONG
);
