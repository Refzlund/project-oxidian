/*
	──────────────────────────────
	   Setup joins before Obsidian opens, end to end
	──────────────────────────────
	Runs the real release build of oxidian-setup.exe, in a sandbox, against a local Oxidian server (the Worker's
	router and vault code on Bun), where setup joins the vault itself: it claims the invite with its own key,
	downloads the files this computer keeps, and stores the plugin's pairing in Obsidian's localStorage, which a
	fresh sandbox doesn't have, so setup makes it (design setup-sync.md §4, §7, §11 "Installer e2e"). Then a real
	sync engine starts on what setup left, as Oxidian's first start would, and must adopt it: no conflict copies,
	no downloads, no writes.

	Run from the repository root, after `bun install`: `bun test ./installer/tests/presync.test.ts` (it builds the
	program with `cargo build --release` first).

	→ KEY: as in local-join.test.ts, OXIDIAN_SETUP_SANDBOX keeps the program away from the real computer,
	  OXIDIAN_SETUP_DRY_RUN launches nothing, OXIDIAN_SETUP_UNATTENDED shows nothing (answers come from the
	  environment), and OXIDIAN_SETUP_RELEASES is a release list this file serves itself.
	→ KEY: the pairing is read back with this folder's own LevelDB reader (leveldb-log.ts), and the engine runs over
	  a vault on disk that behaves as Obsidian's adapter does (disk-fs.ts: a BOM kept, `Math.round(mtimeMs)`).
	→ KEY: cases that must slow setup down, drop an answer or pose as an older server join through `standIn`
	  (stand-in.ts), a proxy in front of the real server; its WebSockets pass too, so the engine started on a
	  pairing that names the stand-in syncs through it.
	→ GOTCHA: Arthur's MemoryFs reads notes as Obsidian does (keeping a BOM, `keepBom`); MemoryFs's own `readText`
	  strips it, which would put a BOM-less note on the server while Arthur's file keeps it.
	→ GOTCHA: the server's sign-in checks a device's time against the REAL clock, while `World.settle` moves only
	  the vaults' clock, so settling never stops setup from signing in.
*/
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// By path: this folder isn't a workspace, so the packages aren't linked into a node_modules it can see.
import { installerFileName, JOIN_FILE, SETUP_PENDING_FILE, SETUP_SEED_FILE, type JoinFile } from '../../packages/protocol/src/join';
import { LIMITS } from '../../packages/protocol/src/limits';
import { claimInvite, generateKeys, keysFrom, type MemoryFs } from '../../packages/sync-client/src/index';
import { newPairing, type DeviceState } from '../../plugin/src/features/sync/device-store';
import { offline, online, randomBytes, World, type TestDevice } from '../../server/tests/harness';
import { DiskFs } from './disk-fs';
import { blinkText, localStorageKey, readLogDatabase } from './leveldb-log';
import { startStandIn, type StandIn } from './stand-in';

const CRATE = join(import.meta.dir, '..');
const EXE = join(CRATE, 'target', 'release', 'oxidian-setup.exe');
const PLUGIN = '.obsidian/plugins/project-oxidian';

/*
	──────────────────────────────
	       The inviter's vault
	──────────────────────────────
*/

/** Long enough to be kept in several segments on the server. */
const LONG = Array.from({ length: Math.ceil((LIMITS.segmentSplitAt * 1.2) / 32) }, (_, i) => `line ${String(i).padStart(8, '0')} of a long note\n`).join('');

/**
 * Arthur's vault: Oxidian's own code (new enough to import setup's list), notes of several shapes, attachments of a
 * few sizes, and two folders the newcomer leaves out (`Archive`, skipped) or keeps on demand (`Later`).
 */
const ARTHUR_FILES: Record<string, string | Uint8Array> = {
	[`${PLUGIN}/main.js`]: 'module.exports = class Oxidian {}\n',
	[`${PLUGIN}/manifest.json`]: '{"id":"project-oxidian","version":"9.9.9"}',
	[`${PLUGIN}/styles.css`]: '.oxidian{}',
	'.obsidian/community-plugins.json': '["project-oxidian"]',
	'.obsidian/types.json': '{"types":{}}',
	'Notes/a.md': 'alpha\nbeta\n',
	'Notes/crlf.md': 'one\r\ntwo  \r\n\tthree',
	'Notes/bom.md': '﻿---\ntitle: led by a BOM\n---\nbody\n',
	'Notes/empty.md': '',
	'Notes/unicode.md': 'Łódź 💻 é 中文 \u0000 end\n',
	'Notes/long.md': LONG,
	'Docs/readme.txt': 'read me\n',
	'Pics/small.png': randomBytes(3_000, 1),
	'Pics/mid.png': randomBytes(150_000, 2),
	'Pics/big.bin': randomBytes(1_500_000, 3),
	'Archive/old.md': 'archived\n',
	'Archive/scan.png': randomBytes(4_000, 4),
	'Later/book.png': randomBytes(4_000, 5)
};

/** What the newcomer answers in setup's questions, as the environment gives them to an unattended run. */
const ANSWERS = {
	OXIDIAN_SETUP_PERSON_NAME: 'Basia',
	OXIDIAN_SETUP_DEVICE_NAME: 'BASIA-PC',
	OXIDIAN_SETUP_FOLDERS: JSON.stringify({ Archive: 'skip', Later: 'demand' }),
	OXIDIAN_SETUP_QUIET_DAYS: '14'
};

/** The join choices those answers make, as the pairing must carry them. */
const CHOICES = { folders: [{ path: 'Archive', mode: 'skip' }, { path: 'Later', mode: 'demand' }], quietDays: 14 };

/** @description Whether this computer keeps `path` with `CHOICES` (`Archive` skipped, `Later` on demand). */
const keeps = (path: string) => !path.startsWith('Archive/') && !path.startsWith('Later/');

let world: World;
let arthur: TestDevice;
let standIn: StandIn;
const sandboxes: string[] = [];

/** @description Makes a MemoryFs read notes as Obsidian's adapter does: `readFile(…, 'utf8')`, keeping a BOM. */
function keepBom(fs: MemoryFs): void {
	fs.readText = async (path) => {
		const file = fs.files.get(path);
		if (!file) throw new Error(`no such file: ${path}`);
		return new TextDecoder('utf-8', { ignoreBOM: true }).decode(file.bytes);
	};
}

/** @description A world whose first person, Arthur, has `files` synced, settled. */
async function inviterWorld(files: Record<string, string | Uint8Array>): Promise<{ world: World; arthur: TestDevice }> {
	const made = new World();
	// As the plugin does for a pairing that joined.
	made.adoptConfig = true;
	const first = await made.setup('Arthur');
	keepBom(first.fs);
	for (const [path, content] of Object.entries(files)) first.fs.put(path, content);
	await online(first);
	await made.settle();
	return { world: made, arthur: first };
}

/*
	──────────────────────────────
	          Obsidian's releases
	──────────────────────────────
*/

/** A release as GitHub's API lists it, with one Windows installer of `version` (never downloaded: dry runs). */
const release = (version: string) => ({
	tag_name: `v${version}`,
	draft: false,
	prerelease: false,
	assets: [
		{
			name: `Obsidian-${version}.exe`,
			size: 339406872,
			digest: 'sha256:218c7d30acc065355ce94719dd996d5e2a2347cde3811ea5dc29380583f02b58',
			browser_download_url: `https://github.com/obsidianmd/obsidian-releases/releases/download/v${version}/Obsidian-${version}.exe`
		}
	]
});

/** Obsidian's release list, served here: the newest is 9.9.9, so the stand-in Obsidian below is updated (dry run). */
const releases = Bun.serve({
	hostname: '127.0.0.1',
	port: 0,
	fetch(request) {
		const latest = new URL(request.url).pathname.endsWith('/latest');
		return Response.json(latest ? release('9.9.9') : [release('9.9.9')]);
	}
});

beforeAll(async () => {
	const build = Bun.spawnSync(['cargo', 'build', '--release'], { cwd: CRATE, stdout: 'inherit', stderr: 'inherit' });
	if (build.exitCode !== 0) throw new Error('cargo build --release failed');
	({ world, arthur } = await inviterWorld(ARTHUR_FILES));
	standIn = startStandIn(() => world.server.url);
}, 600_000);

afterAll(async () => {
	await world?.stop();
	releases.stop(true);
	standIn?.stop();
	for (const dir of sandboxes) rmSync(dir, { recursive: true, force: true });
});

/*
	──────────────────────────────
	        Running setup, sandboxed
	──────────────────────────────
*/

/** A fresh sandbox, with a stand-in Obsidian (never run) installed for this user. */
async function sandbox() {
	const root = mkdtempSync(join(tmpdir(), 'oxidian-presync-e2e-'));
	sandboxes.push(root);
	const at = (...parts: string[]) => join(root, ...parts);
	await Bun.write(at('AppData', 'Local', 'Programs', 'Obsidian', 'Obsidian.exe'), 'a stand-in, never run');
	return { root, at };
}
type Sandbox = Awaited<ReturnType<typeof sandbox>>;

/** A join link's parts. */
interface Target {
	server: string;
	vault: string;
	code: string;
}

/**
 * @description Copies the program into the sandbox's Downloads, named for `target` as the server names it, and runs it
 *   there (the same file again on a re-run, as a person double-clicks it again).
 * @param env - answers, switches and test hooks for this run
 */
async function runSetup(box: Sandbox, target: Target, env: Record<string, string> = {}) {
	const exe = box.at('Downloads', installerFileName(target));
	await Bun.write(exe, Bun.file(EXE));
	const proc = Bun.spawn([exe], {
		env: {
			...process.env,
			OXIDIAN_SETUP_SANDBOX: box.root,
			OXIDIAN_SETUP_DRY_RUN: '1',
			OXIDIAN_SETUP_UNATTENDED: '1',
			OXIDIAN_SETUP_RELEASES: `http://127.0.0.1:${releases.port}/v/9.9.9`,
			...env
		},
		stdout: 'pipe',
		stderr: 'pipe'
	});
	const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
	// DEBUG_PRESYNC=1 prints every run's log, for a case that fails on setup's side.
	if (process.env.DEBUG_PRESYNC) console.log(`---- exit ${exitCode}\n${stderr}`);
	return { exitCode, stderr };
}

/** @description The ids setup's claim got, from its log (`joined: person=… device=…`); null when it didn't join. */
function joinedIds(stderr: string): { personId: string; deviceId: string } | null {
	const found = /joined: person=(\S+) device=(\S+)/.exec(stderr);
	return found ? { personId: found[1], deviceId: found[2] } : null;
}

/** @description The journals setup keeps in the sandbox (`%LOCALAPPDATA%\Oxidian\setup`), lock files included. */
function journals(box: Sandbox): string[] {
	const folder = box.at('AppData', 'Local', 'Oxidian', 'setup');
	return existsSync(folder) ? readdirSync(folder) : [];
}

/** @description Every file of a folder on disk, path → bytes, `.oxidian/` aside. */
function filesOnDisk(root: string): Map<string, Buffer> {
	const out = new Map<string, Buffer>();
	const walk = (dir: string) => {
		for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
			const path = dir ? `${dir}/${entry.name}` : entry.name;
			if (entry.isDirectory()) walk(path);
			else if (!path.startsWith('.oxidian/')) out.set(path, readFileSync(join(root, path)));
		}
	};
	walk('');
	return out;
}

/** @description Every file of a test device's vault, path → bytes, `.oxidian/` aside. */
function filesOf(device: TestDevice): Map<string, Uint8Array> {
	return new Map([...device.fs.files].filter(([path]) => !path.startsWith('.oxidian/')).map(([path, f]) => [path, f.bytes]));
}

/**
 * @description Checks that `vault` holds exactly the files `expected` names, byte for byte (`extra` aside: paths
 *   allowed to be there too, such as on-demand placeholders).
 */
function expectSameFiles(vault: string, expected: Map<string, Uint8Array>, extra: string[] = []) {
	const disk = filesOnDisk(vault);
	expect([...disk.keys()].filter((p) => !extra.includes(p)).sort()).toEqual([...expected.keys()].sort());
	for (const [path, bytes] of expected) expect(Buffer.compare(disk.get(path)!, Buffer.from(bytes)), path).toBe(0);
}

/** What setup stored in the sandbox's Obsidian settings for a vault. */
interface Stored {
	/** The vault's id in Obsidian's list. */
	appId: string;
	/** The pairing item's text, exactly as stored. */
	text: string | null;
	/** The pairing, parsed. */
	pairing: DeviceState;
	/** The trust answer's text (`enable-plugin-<appId>`); null when none was stored. */
	trust: string | null;
}

/** @description Reads back, from the sandbox, the vault's id in obsidian.json and what Obsidian's localStorage holds for it. */
function storedFor(box: Sandbox, vault: string): Stored {
	const list = JSON.parse(readFileSync(box.at('AppData', 'Roaming', 'obsidian', 'obsidian.json'), 'utf8')) as { vaults: Record<string, { path: string }> };
	const ids = Object.entries(list.vaults).filter(([, v]) => v.path === vault).map(([id]) => id);
	expect(ids).toHaveLength(1);
	const appId = ids[0];
	const db = readLogDatabase(box.at('AppData', 'Roaming', 'obsidian', 'Local Storage', 'leveldb'));
	const pairing = db.get(localStorageKey(`${appId}-oxidian-sync-device`));
	const trust = db.get(localStorageKey(`enable-plugin-${appId}`));
	const text = pairing ? blinkText(pairing) : null;
	return { appId, text, pairing: text ? JSON.parse(text) : null, trust: trust ? blinkText(trust) : null };
}

/**
 * @description The network an engine is given: records every request, and can be cut off (`offline`).
 */
function network() {
	const requests: string[] = [];
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		requests.push(`${init?.method ?? 'GET'} ${String(input)}`);
		return fetch(input, init);
	}) as typeof fetch;
	return { fetch: fetcher, requests, chunkGets: () => requests.filter((r) => /^GET .*\/chunks\//.test(r)).length };
}

/** @description The devices the server has for a person (Arthur asks). */
async function devicesOf(personId: string) {
	return (await arthur.engine.api.people()).devices.filter((d) => d.personId === personId);
}

const invite = (vaultName: string, by = arthur) => by.engine.api.invite('person', false, undefined, { vaultName });
/** @description The status of a code's `/info` at the server the link names: 200 while the code is unused. */
const peek = async (target: Target) => (await fetch(`${target.server}/join/${target.vault}/${target.code}/info`)).status;
const direct = (code: string): Target => ({ server: world.server.url, vault: world.vault, code });
const viaStandIn = (code: string): Target => ({ server: standIn.url, vault: world.vault, code });

/**
 * @description An intercept for the stand-in that holds each answer with chunks `ms` before passing it (setup's progress
 *   is reported at most every 200 ms, so a test hook can land mid-download).
 * → GOTCHA: both ways setup asks for chunks: many in one `POST chunks/bundle`, or a GET each (an older server's way). Holding
 *   only the GETs held nothing once setup asked for bundles, and everything was here before a hook could land.
 */
const slowChunks =
	(ms: number) =>
	async (request: Request, url: URL, forward: () => Promise<Response>): Promise<Response> => {
		if (url.pathname.includes('/chunks/')) await Bun.sleep(ms);
		return forward();
	};

/** The files this computer keeps of Arthur's vault, with the choices above. */
const keptOf = (device: TestDevice) => new Map([...filesOf(device)].filter(([path]) => keeps(path)));

/*
	──────────────────────────────
	               Cases
	──────────────────────────────
*/

describe('setup joins the vault before Obsidian opens', () => {
	test('happy path: one claim, the pairing in Obsidian, the files here, and the engine adopts them with no copies, downloads or writes', async () => {
		const code = await invite('Happy');
		const box = await sandbox();
		const run = await runSetup(box, direct(code), { ...ANSWERS, OXIDIAN_SETUP_TRUST_PLUGINS: '1' });
		expect(run.exitCode, run.stderr).toBe(0);
		const kept = keptOf(arthur);
		expect(run.stderr).not.toContain('joining as before');
		expect(run.stderr).toContain(`files: ${kept.size} of ${kept.size} here, Finished`);
		expect(run.stderr).toContain(`info: `);
		expect(run.stderr).toContain(`All ${kept.size} files are here.`);
		const ids = joinedIds(run.stderr)!;
		expect(ids).not.toBeNull();

		// The code is used, once: by this computer, now one device of a new person.
		expect(await peek(direct(code))).not.toBe(200);
		await expect(claimInvite(fetch, world.server.url, world.vault, { code, deviceName: 'Someone else', personName: 'Eve' }, keysFrom(await generateKeys()))).rejects.toMatchObject({ code: 'invite-used' });
		const devices = await devicesOf(ids.personId);
		expect(devices.map((d) => ({ deviceId: d.deviceId, name: d.name, revoked: d.revoked }))).toEqual([{ deviceId: ids.deviceId, name: 'BASIA-PC', revoked: false }]);

		// Nothing of the join is left over: no journal, no join file (it held the code), no pending marker.
		expect(journals(box)).toEqual([]);
		const vault = box.at('Documents', 'Happy');
		expect(existsSync(join(vault, JOIN_FILE))).toBe(false);
		expect(existsSync(join(vault, SETUP_PENDING_FILE))).toBe(false);

		// The pairing, read back from Obsidian's localStorage under the id the vault list gives the vault, is exactly
		// what the plugin itself would have stored for this join; and its keys are a working pair for that device.
		const stored = storedFor(box, vault);
		expect(run.stderr).toContain(`listed=${stored.appId} plugins=on (Created`);
		const device = { server: world.server.url, vault: world.vault, personId: ids.personId, deviceId: ids.deviceId };
		expect(stored.text).toBe(JSON.stringify(newPairing({ device, keys: stored.pairing.keys, deviceName: 'BASIA-PC', joined: true, joinChoices: CHOICES as DeviceState['joinChoices'] })));
		const keys = keysFrom(stored.pairing.keys);
		expect(await keys.publicKey()).toBe(stored.pairing.keys.publicKey);
		expect(stored.trust).toBe('true');

		// The files this computer keeps, byte for byte as Arthur has them; Archive (skipped) and Later (on demand) absent.
		expectSameFiles(vault, kept);
		// The seed: one line per file setup wrote, at most one per id and per path, for this device.
		const [header, ...lines] = readFileSync(join(vault, SETUP_SEED_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
		expect(header).toMatchObject({ v: 1, server: world.server.url, vault: world.vault, deviceId: ids.deviceId });
		expect(lines.map((l) => l.path).sort()).toEqual([...kept.keys()].sort());
		expect(new Set(lines.map((l) => l.fileId)).size).toBe(lines.length);

		// Oxidian's first start, on this pairing and this folder.
		const net = network();
		const disk = new DiskFs(vault);
		const basia = await world.joined('Basia', stored.pairing.device, keys, { fs: disk as unknown as MemoryFs, fetch: net.fetch, joinChoices: stored.pairing.joinChoices });
		await online(basia);
		await world.settle();
		await offline(basia);

		expect(basia.events.filter((e) => e.type === 'conflict' || e.type === 'error')).toEqual([]);
		expect(net.chunkGets()).toBe(0);
		// The one write: the on-demand file's placeholder, which setup never writes.
		expect(disk.writes).toEqual(['write Later/book.png']);
		expect(existsSync(join(vault, SETUP_SEED_FILE))).toBe(false);
		expect(basia.store.data.get('setup-seed-done')).toBe(true);
		expectSameFiles(vault, kept, ['Later/book.png']);
		expect(statSync(join(vault, 'Later', 'book.png')).size).toBe(0);
		// Arthur's vault is as it was.
		expect([...filesOf(arthur).keys()].sort()).toEqual(Object.keys(ARTHUR_FILES).sort());
	}, 180_000);

	test("the box unticked: the pairing is stored, the trust answer isn't; and the engine's counters see a change setup didn't make", async () => {
		const code = await invite('Unticked');
		const box = await sandbox();
		const run = await runSetup(box, direct(code), ANSWERS);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(run.stderr).toContain('plugins=not asked');
		const vault = box.at('Documents', 'Unticked');
		const stored = storedFor(box, vault);
		expect(stored.pairing.device.deviceId).toBe(joinedIds(run.stderr)!.deviceId);
		expect(stored.trust).toBeNull();

		// A negative control for the happy path's zeros: a picture replaced on disk before Oxidian first starts no
		// longer matches its seed line, so the engine keeps it as a conflict copy, downloads the server's and writes it.
		await Bun.write(join(vault, 'Pics', 'small.png'), randomBytes(3_000, 99));
		const net = network();
		const disk = new DiskFs(vault);
		const basia = await world.joined('Basia 2', stored.pairing.device, keysFrom(stored.pairing.keys), { fs: disk as unknown as MemoryFs, fetch: net.fetch, joinChoices: stored.pairing.joinChoices });
		await online(basia);
		await world.settle();
		await offline(basia);
		expect(basia.events.filter((e) => e.type === 'conflict').map((e) => (e.value as { path: string }).path)).toEqual(['Pics/small.png']);
		expect(net.chunkGets()).toBeGreaterThan(0);
		expect(disk.writes.filter((w) => w.startsWith('write Pics/'))).not.toEqual([]);
		expect(Buffer.compare(readFileSync(join(vault, 'Pics', 'small.png')), Buffer.from(ARTHUR_FILES['Pics/small.png'] as Uint8Array))).toBe(0);
	}, 180_000);

	describe('setup leaves joining to Oxidian, with the code unused and the answers in the join file', () => {
		/** @description Runs setup for a fresh code and checks today's flow: why in the log, the code unused, the answers kept. */
		async function asBefore(name: string, why: string, options: { env?: Record<string, string>; target?: (code: string) => Target; by?: TestDevice; prepare?: (box: Sandbox) => Promise<void> } = {}) {
			const code = await invite(name, options.by);
			const target = (options.target ?? direct)(code);
			const box = await sandbox();
			await options.prepare?.(box);
			const run = await runSetup(box, target, options.env ?? ANSWERS);
			expect(run.exitCode, run.stderr).toBe(0);
			expect(run.stderr).toContain(`joining as before: ${why}`);
			expect(joinedIds(run.stderr)).toBeNull();
			expect(journals(box)).toEqual([]);
			expect(await peek(target)).toBe(200);
			const joinFile: JoinFile | Record<string, unknown> = await Bun.file(box.at('Documents', name, JOIN_FILE)).json();
			expect(existsSync(box.at('Documents', name, SETUP_PENDING_FILE))).toBe(false);
			return { joinFile, target, box };
		}
		const answered = (target: Target, vaultName: string) => ({ ...target, vaultName, personName: 'Basia', deviceName: 'BASIA-PC', folders: CHOICES.folders, quietDays: 14 });

		test('an older server (0.1.32)', async () => {
			standIn.intercept = (_request, url) => (url.pathname === '/api/health' ? Response.json({ ok: true, version: '0.1.32', protocol: 1 }) : undefined);
			try {
				const { joinFile, target } = await asBefore('Old server', 'the server is 0.1.32 (protocol 1), older than 0.1.33', { target: viaStandIn });
				expect(joinFile).toEqual(answered(target, 'Old server'));
			} finally {
				standIn.intercept = null;
			}
		}, 120_000);

		test("the vault's Oxidian older than 0.2.1", async () => {
			const old = await inviterWorld({ ...ARTHUR_FILES, [`${PLUGIN}/manifest.json`]: '{"id":"project-oxidian","version":"0.2.0"}' });
			try {
				const { joinFile, target } = await asBefore('Old plugin', "the vault's Oxidian is 0.2.0, older than 0.2.1", { by: old.arthur, target: (code) => ({ server: old.world.server.url, vault: old.world.vault, code }) });
				expect(joinFile).toEqual(answered(target, 'Old plugin'));
			} finally {
				await old.world.stop();
			}
		}, 120_000);

		test('no answers', async () => {
			const { joinFile, target } = await asBefore('No answers', 'no answers to join with', { env: {} });
			expect(joinFile).toEqual({ ...target, vaultName: 'No answers' });
		}, 120_000);

		test("Obsidian keeps its localStorage in SQLite (a `LocalStorage` file): left alone", async () => {
			const sqlite = 'SQLite format 3\0 (a stand-in)';
			const { joinFile, target, box } = await asBefore('SQLite', 'This Obsidian keeps its settings in a newer form', {
				prepare: (box) => Bun.write(box.at('AppData', 'Roaming', 'obsidian', 'LocalStorage'), sqlite).then(() => {})
			});
			expect(joinFile).toEqual(answered(target, 'SQLite'));
			expect(readFileSync(box.at('AppData', 'Roaming', 'obsidian', 'LocalStorage'), 'utf8')).toBe(sqlite);
			expect(existsSync(box.at('AppData', 'Roaming', 'obsidian', 'Local Storage'))).toBe(false);
		}, 120_000);

		test('a claim refused with 400 after the folder is written: that one folder is listed, its join file with the answers', async () => {
			standIn.intercept = (request, url) =>
				request.method === 'POST' && url.pathname.endsWith('/claim') ? Response.json({ error: 'bad-request' }, { status: 400 }) : undefined;
			try {
				const { joinFile, target, box } = await asBefore('Refused claim', 'the claim was refused (the server answered 400 (bad-request))', { target: viaStandIn });
				expect(joinFile).toEqual(answered(target, 'Refused claim'));
				// One folder, the one written before the claim, listed in Obsidian's vault list (not a second copy).
				expect(readdirSync(box.at('Documents'))).toEqual(['Refused claim']);
				const list = await Bun.file(box.at('AppData', 'Roaming', 'obsidian', 'obsidian.json')).json();
				const vaults = Object.values(list.vaults as Record<string, { path: string }>);
				expect(vaults.map((v) => v.path)).toEqual([box.at('Documents', 'Refused claim')]);
			} finally {
				standIn.intercept = null;
			}
		}, 120_000);

		test('OXIDIAN_SETUP_PRESYNC=0', async () => {
			const { joinFile, target } = await asBefore('Switched off', 'OXIDIAN_SETUP_PRESYNC=0', { env: { ...ANSWERS, OXIDIAN_SETUP_PRESYNC: '0' } });
			expect(joinFile).toEqual(answered(target, 'Switched off'));
		}, 120_000);
	});

	test('a crash mid-download: the same file run again resumes with the same device and finishes', async () => {
		const code = await invite('Crashed');
		const box = await sandbox();
		const kept = keptOf(arthur);
		standIn.intercept = slowChunks(200);
		let first;
		try {
			first = await runSetup(box, viaStandIn(code), { ...ANSWERS, OXIDIAN_SETUP_PERSON_NAME: 'Crash', OXIDIAN_SETUP_TEST_EXIT_AFTER_FILES: String(kept.size - 2) });
		} finally {
			standIn.intercept = null;
		}
		expect(first.exitCode, first.stderr).toBe(3);
		expect(first.stderr).toContain('test: ends here, as a crash would');
		const ids = joinedIds(first.stderr)!;
		expect(journals(box).filter((f) => f.endsWith('.oxidian-setup'))).toHaveLength(1);
		const vault = box.at('Documents', 'Crashed');
		expect(existsSync(join(vault, SETUP_PENDING_FILE))).toBe(true);
		// Premise: the crash came partway, so the re-run has files left to fetch.
		const whole = [...filesOnDisk(vault)].filter(([path, bytes]) => kept.has(path) && Buffer.compare(bytes, Buffer.from(kept.get(path)!)) === 0);
		expect(whole.length).toBeLessThan(kept.size);

		const again = await runSetup(box, viaStandIn(code), ANSWERS);
		expect(again.exitCode, again.stderr).toBe(0);
		expect(again.stderr).toContain('resuming a join from Claimed');
		expect(again.stderr).toContain(`files: ${kept.size} of ${kept.size} here, Finished`);
		expect((await devicesOf(ids.personId)).map((d) => d.deviceId)).toEqual([ids.deviceId]);
		expect(storedFor(box, vault).pairing.device).toEqual({ server: standIn.url, vault: world.vault, personId: ids.personId, deviceId: ids.deviceId });
		expectSameFiles(vault, kept);
		expect(journals(box)).toEqual([]);
		expect(existsSync(join(vault, SETUP_PENDING_FILE))).toBe(false);
	}, 180_000);

	test('a device removed between the crash and the re-run: setup stops, lets the journal go, and stores no pairing', async () => {
		const code = await invite('Removed');
		const box = await sandbox();
		standIn.intercept = slowChunks(200);
		let first;
		try {
			first = await runSetup(box, viaStandIn(code), { ...ANSWERS, OXIDIAN_SETUP_PERSON_NAME: 'Removed', OXIDIAN_SETUP_TEST_EXIT_AFTER_FILES: String(keptOf(arthur).size - 2) });
		} finally {
			standIn.intercept = null;
		}
		expect(first.exitCode, first.stderr).toBe(3);
		await arthur.engine.api.revokeDevice(joinedIds(first.stderr)!.deviceId);

		const again = await runSetup(box, viaStandIn(code), ANSWERS);
		expect(again.exitCode, again.stderr).toBe(1);
		expect(again.stderr).toContain('resuming a join from Claimed');
		expect(again.stderr).toContain('error: This computer was removed from the vault meanwhile');
		expect(journals(box)).toEqual([]);
		expect(existsSync(box.at('AppData', 'Roaming', 'obsidian', 'Local Storage'))).toBe(false);
		expect(existsSync(box.at('AppData', 'Roaming', 'obsidian', 'obsidian.json'))).toBe(false);
	}, 180_000);

	test("the claim's answer lost: setup stops, resumable; run again, it finishes with the device the server recorded", async () => {
		const code = await invite('Lost answer');
		const box = await sandbox();
		const claims: number[] = [];
		standIn.intercept = async (request, url, forward) => {
			if (request.method !== 'POST' || !url.pathname.endsWith('/claim')) return undefined;
			// The server takes the claim; its answer never reaches setup.
			claims.push((await forward()).status);
			return new Response('bad gateway', { status: 502 });
		};
		let first;
		try {
			first = await runSetup(box, viaStandIn(code), { ...ANSWERS, OXIDIAN_SETUP_PERSON_NAME: 'Lost', OXIDIAN_SETUP_TEST_QUICK: '1' });
		} finally {
			standIn.intercept = null;
		}
		expect(first.exitCode, first.stderr).toBe(1);
		expect(first.stderr).toMatch(/error: .*no answer came back.*Run this setup file again/);
		expect(claims.length).toBeGreaterThan(1);
		expect(claims.every((status) => status === 200)).toBe(true);
		expect(journals(box).filter((f) => f.endsWith('.oxidian-setup'))).toHaveLength(1);
		const people = (await arthur.engine.api.people()).people.filter((p) => p.name === 'Lost');
		expect(people).toHaveLength(1);
		const recorded = await devicesOf(people[0].personId);
		expect(recorded).toHaveLength(1);

		const again = await runSetup(box, viaStandIn(code), ANSWERS);
		expect(again.exitCode, again.stderr).toBe(0);
		expect(again.stderr).toContain('resuming a join from Claiming');
		expect(joinedIds(again.stderr)).toEqual({ personId: people[0].personId, deviceId: recorded[0].deviceId });
		expect((await devicesOf(people[0].personId)).map((d) => d.deviceId)).toEqual([recorded[0].deviceId]);
		expectSameFiles(box.at('Documents', 'Lost answer'), keptOf(arthur));
		expect(journals(box)).toEqual([]);
	}, 180_000);

	test('Skip: some files here, the finish says so, and the engine downloads the rest with no copies', async () => {
		const code = await invite('Skipped');
		const box = await sandbox();
		const kept = keptOf(arthur);
		standIn.intercept = slowChunks(200);
		let run;
		try {
			run = await runSetup(box, viaStandIn(code), { ...ANSWERS, OXIDIAN_SETUP_PERSON_NAME: 'Skipper', OXIDIAN_SETUP_TEST_SKIP_AFTER_FILES: String(kept.size - 2) });
		} finally {
			standIn.intercept = null;
		}
		expect(run.exitCode, run.stderr).toBe(0);
		const files = /files: (\d+) of (\d+) here, Skipped/.exec(run.stderr);
		expect(files, run.stderr).not.toBeNull();
		const [here, total] = [Number(files![1]), Number(files![2])];
		expect(total).toBe(kept.size);
		expect(here).toBeLessThan(total);
		expect(run.stderr).toContain(`${here} of ${total} files are here; Oxidian downloads the rest when Obsidian opens.`);

		const vault = box.at('Documents', 'Skipped');
		const stored = storedFor(box, vault);
		const net = network();
		const disk = new DiskFs(vault);
		const basia = await world.joined('Skipper', stored.pairing.device, keysFrom(stored.pairing.keys), { fs: disk as unknown as MemoryFs, fetch: net.fetch, joinChoices: stored.pairing.joinChoices });
		await online(basia);
		await world.settle();
		await offline(basia);
		expect(basia.events.filter((e) => e.type === 'conflict' || e.type === 'error')).toEqual([]);
		expect(net.chunkGets()).toBeGreaterThan(0);
		expectSameFiles(vault, kept, ['Later/book.png']);
		expect(existsSync(join(vault, SETUP_SEED_FILE))).toBe(false);
	}, 180_000);

	test("names Windows can't hold and names differing only in case are left to the plugin, and counted", async () => {
		const odd = {
			'Odd/CON.md': 'a reserved name\n',
			'Odd/a:b.md': 'a colon\n',
			'Odd/what?.md': 'a question mark\n',
			'Odd/trailing.': 'a trailing dot\n',
			'Odd/space /x.md': 'a folder with a trailing space\n'
		};
		// The server refuses two files whose paths differ only in case, but not two folders: `NOTES/` and `Notes/` are one
		// folder on this disk.
		const clash = { 'Notes/x.md': 'in Notes\n', 'NOTES/y.md': 'in NOTES\n' };
		const files = { [`${PLUGIN}/main.js`]: ARTHUR_FILES[`${PLUGIN}/main.js`], [`${PLUGIN}/manifest.json`]: ARTHUR_FILES[`${PLUGIN}/manifest.json`], [`${PLUGIN}/styles.css`]: ARTHUR_FILES[`${PLUGIN}/styles.css`], '.obsidian/community-plugins.json': '["project-oxidian"]', 'Docs/ok.md': 'fine\n', 'Pics/ok.png': randomBytes(2_000, 7), ...odd, ...clash };
		const other = await inviterWorld(files);
		try {
			// Premise: the server took every one of these names.
			const listed = (await other.arthur.engine.api.snapshot()).files.filter((f) => !f.deleted).map((f) => f.path);
			expect(listed).toEqual(expect.arrayContaining(Object.keys(files)));

			const code = await invite('Odd names', other.arthur);
			const box = await sandbox();
			const run = await runSetup(box, { server: other.world.server.url, vault: other.world.vault, code }, { ...ANSWERS, OXIDIAN_SETUP_FOLDERS: '{}' });
			expect(run.exitCode, run.stderr).toBe(0);
			expect(run.stderr).toContain(`${Object.keys(odd).length} files have names Windows can't use.`);
			const plain = Object.keys(files).length - Object.keys(odd).length - 1;
			expect(run.stderr).toContain(`files: ${plain} of ${plain} here, Finished`);
			// The finish counts the clashing name as not here yet (the plugin fetches it): never "All".
			expect(run.stderr).toContain(`${plain} of ${plain + 1} files are here; Oxidian downloads the rest when Obsidian opens.`);
			expect(run.stderr).not.toContain('All ');

			const disk = filesOnDisk(box.at('Documents', 'Odd names'));
			expect([...disk.keys()].filter((p) => p.toLowerCase().startsWith('odd/'))).toEqual([]);
			expect(disk.get('Docs/ok.md')?.toString('utf8')).toBe('fine\n');
			// One of the two, the first the server lists, in its own folder's spelling and with its own text.
			const won = [...disk.keys()].filter((p) => p.toLowerCase().startsWith('notes/'));
			expect(won).toHaveLength(1);
			const kept = won[0] as keyof typeof clash;
			expect(Object.keys(clash)).toContain(kept);
			expect(disk.get(kept)!.toString('utf8')).toBe(clash[kept]);
			expect(Buffer.compare(disk.get('Pics/ok.png')!, Buffer.from(files['Pics/ok.png'] as Uint8Array))).toBe(0);
		} finally {
			await other.world.stop();
		}
	}, 180_000);

	test("a computer clock 10 minutes behind: setup signs in at the server's time, and the finish warns about the clock", async () => {
		const code = await invite('Late clock');
		const box = await sandbox();
		const run = await runSetup(box, direct(code), { ...ANSWERS, OXIDIAN_SETUP_PERSON_NAME: 'Tardy', OXIDIAN_SETUP_TEST_CLOCK_MS: '-600000' });
		expect(run.exitCode, run.stderr).toBe(0);
		const kept = keptOf(arthur);
		expect(run.stderr).toContain(`files: ${kept.size} of ${kept.size} here, Finished`);
		expect(run.stderr).toMatch(/warning: .*This computer's clock is 10 minutes behind the vault's server/);
		expectSameFiles(box.at('Documents', 'Late clock'), kept);
	}, 180_000);
});

