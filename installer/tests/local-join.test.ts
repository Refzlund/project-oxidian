/*
	──────────────────────────────
	   Setup program, end to end
	──────────────────────────────
	Runs the real release build of oxidian-setup.exe against a local Oxidian server (the same router and vault
	code as the Worker), in a sandbox folder, with no dialogs and nothing launched. Covers everything up to,
	not including, starting Obsidian.

	Run from the repository root, after `bun install`: `bun test ./installer/tests/local-join.test.ts`
	(it builds the program with `cargo build --release` first).

	→ KEY: OXIDIAN_SETUP_SANDBOX keeps the program away from the real AppData, Documents, registry and running
	  Obsidian; OXIDIAN_SETUP_DRY_RUN launches nothing; OXIDIAN_SETUP_UNATTENDED shows no dialog (src/places.rs).
	→ KEY: no case asks api.github.com. Each run gets OXIDIAN_SETUP_RELEASES, which only a sandboxed run
	  reads (src/places.rs): a release list this file serves itself, whose newest Obsidian version each case
	  picks (`/v/<version>`), or one that answers 503 (`/down`). A dry run downloads nothing, so the list's
	  GitHub addresses are never fetched.
	→ KEY: the `/folders` cases go through `standIn`, a server in front of the real one that answers `/folders`
	  itself for the codes a case lists in `folderAnswers` (every answer under test, 404 included) and passes
	  everything else through, its Host header too, so the ready vault's join file names the stand-in as it
	  would a real server. The other cases go to the real server and give no answers, so whatever it answers
	  on `/folders`, setup asks nothing there and their join files stay as the server wrote them.
	→ The installed Obsidian is a stand-in that is never run: a text file (its version can't be read, so it
	  counts as older), or a copy of Windows' whoami.exe, whose version resource (10.0.x) makes a real
	  "installed" version to compare.
*/
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// By path: this folder isn't a workspace, so the packages aren't linked into a node_modules it can see.
import { installerFileName, JOIN_FILE, type JoinFile } from '../../packages/protocol/src/join';
import { claimInvite, generateKeys, keysFrom } from '../../packages/sync-client/src/index';
import { online, World, type TestDevice } from '../../server/tests/harness';

const CRATE = join(import.meta.dir, '..');
const EXE = join(CRATE, 'target', 'release', 'oxidian-setup.exe');
const PLUGIN = '.obsidian/plugins/project-oxidian';

let world: World;
let arthur: TestDevice;
const sandboxes: string[] = [];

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

/** Obsidian's release list, served here: `/v/<version>` (and `/v/<version>/latest`), or `/down` (503). */
const releases = Bun.serve({
	hostname: '127.0.0.1',
	port: 0,
	fetch(request) {
		const path = new URL(request.url).pathname;
		const match = /^\/v\/([\d.]+)(\/latest)?$/.exec(path);
		if (!match) return new Response('down', { status: 503 });
		return Response.json(match[2] ? release(match[1]) : [release(match[1])]);
	}
});
const listing = (version: string) => `http://127.0.0.1:${releases.port}/v/${version}`;
/** The newest Obsidian every case sees unless it picks another. */
const NEWEST = '9.9.9';
/** A real program with a version resource, copied as the installed Obsidian.exe (never run). */
const VERSIONED = 'C:\\Windows\\System32\\whoami.exe';

beforeAll(async () => {
	const build = Bun.spawnSync(['cargo', 'build', '--release'], { cwd: CRATE, stdout: 'inherit', stderr: 'inherit' });
	if (build.exitCode !== 0) throw new Error('cargo build --release failed');

	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	arthur.fs.put(`${PLUGIN}/main.js`, 'module.exports = class Oxidian {}\n');
	arthur.fs.put(`${PLUGIN}/manifest.json`, '{"id":"project-oxidian","version":"9.9.9"}');
	arthur.fs.put(`${PLUGIN}/styles.css`, '.oxidian{}');
	await world.settle();
}, 600_000);

afterAll(async () => {
	await world?.stop();
	releases.stop(true);
	standIn.stop(true);
	for (const dir of sandboxes) rmSync(dir, { recursive: true, force: true });
});

/**
 * A fresh sandbox: the folders the program would use on a real computer, all under one temp folder.
 * `obsidian`: none; `true`, a stand-in whose version can't be read; `versioned`, one carrying whoami.exe's
 * version; `everyone`, an unreadable stand-in in Program Files (installed for everyone).
 */
function sandbox(options: { obsidian: boolean | 'versioned' | 'everyone' }) {
	const root = mkdtempSync(join(tmpdir(), 'oxidian-setup-e2e-'));
	sandboxes.push(root);
	const at = (...parts: string[]) => join(root, ...parts);
	return { root, at, obsidian: options.obsidian };
}

async function prepare(box: ReturnType<typeof sandbox>) {
	const perUser = box.at('AppData', 'Local', 'Programs', 'Obsidian', 'Obsidian.exe');
	if (box.obsidian === true) await Bun.write(perUser, 'a stand-in, never run');
	if (box.obsidian === 'versioned') await Bun.write(perUser, Bun.file(VERSIONED));
	if (box.obsidian === 'everyone') await Bun.write(box.at('Program Files', 'Obsidian', 'Obsidian.exe'), 'a stand-in, never run');
}

/** whoami.exe's file version as setup shows it (`1.2.3`, a fourth number only when it isn't 0). */
function versionOf(file: string): string {
	const read = Bun.spawnSync(['powershell', '-NoProfile', '-Command', `(Get-Item '${file}').VersionInfo.FileVersionRaw.ToString()`]);
	const [a, b, c, d] = read.stdout.toString().trim().split('.');
	return d && d !== '0' ? `${a}.${b}.${c}.${d}` : `${a}.${b}.${c}`;
}

/** Copies the program into the sandbox's Downloads under `name` and runs it there. */
async function runSetup(box: ReturnType<typeof sandbox>, name: string, env: Record<string, string> = {}, zone?: string) {
	const exe = box.at('Downloads', name);
	await Bun.write(exe, Bun.file(EXE));
	if (zone !== undefined) await Bun.write(`${exe}:Zone.Identifier`, zone);
	const proc = Bun.spawn([exe], {
		env: { ...process.env, OXIDIAN_SETUP_SANDBOX: box.root, OXIDIAN_SETUP_DRY_RUN: '1', OXIDIAN_SETUP_UNATTENDED: '1', OXIDIAN_SETUP_RELEASES: listing(NEWEST), ...env },
		stdout: 'pipe',
		stderr: 'pipe'
	});
	const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
	return { exitCode, stderr };
}

/**
 * What the stand-in answers on `/folders`, by code (a code not listed goes to the real server: 404). Each answer is
 * given the request's address, so a case can answer the nested list only when setup asked for it (`?nested=1`).
 */
const folderAnswers = new Map<string, (url: URL) => Response>();
const standIn = Bun.serve({
	hostname: '127.0.0.1',
	port: 0,
	async fetch(request) {
		const url = new URL(request.url);
		const folders = /^\/join\/[^/]+\/([^/]+)\/folders$/.exec(url.pathname);
		const answer = folders && folderAnswers.get(folders[1]);
		if (answer) return answer(url);
		return fetch(`${world.server.url}${url.pathname}${url.search}`, { method: request.method, headers: request.headers });
	}
});
const standInTarget = (code: string) => ({ server: `http://127.0.0.1:${standIn.port}`, vault: world.vault, code });

const target = (code: string) => ({ server: world.server.url, vault: world.vault, code });
const invite = (vaultName: string) => arthur.engine.api.invite('person', false, undefined, { vaultName });
const peek = async (code: string) => (await fetch(`${world.server.url}/join/${world.vault}/${code}/info`)).status;

describe('the setup program, against a local server', () => {
	test('named by the server: it writes the vault, lists it in Obsidian, and leaves the code unused', async () => {
		const code = await invite('Family: Home');
		const box = sandbox({ obsidian: true });
		await prepare(box);
		// A vault list Obsidian already has, with a key setup doesn't know, and a folder of the same name in use.
		await Bun.write(box.at('AppData', 'Roaming', 'obsidian', 'obsidian.json'), JSON.stringify({ vaults: { '0123456789abcdef': { path: 'C:\\Notes', ts: 1, open: true } }, frame: 'hidden' }));
		await Bun.write(box.at('Documents', 'Family Home', 'mine.md'), 'already here');

		const run = await runSetup(box, installerFileName(target(code)));
		expect(run.stderr).toContain('done:');
		// The first question leads with the server's address, the one line the server can't word.
		expect(run.stderr).toContain(`confirm → OK: The vault's server: ${world.server.url}  Arthur invited you to the Obsidian vault «Family: Home».`);
		expect(run.exitCode).toBe(0);

		const vault = box.at('Documents', 'Family Home 2');
		expect(await Bun.file(join(vault, PLUGIN, 'main.js')).text()).toBe('module.exports = class Oxidian {}\n');
		expect(await Bun.file(join(vault, PLUGIN, 'manifest.json')).text()).toContain('9.9.9');
		expect(await Bun.file(join(vault, PLUGIN, 'styles.css')).exists()).toBe(true);
		expect(await Bun.file(join(vault, '.obsidian', 'community-plugins.json')).json()).toEqual(['project-oxidian']);
		const joinFile = (await Bun.file(join(vault, JOIN_FILE)).json()) as JoinFile;
		expect(joinFile).toEqual({ ...target(code), vaultName: 'Family: Home' });
		// The folder that was in use is untouched.
		expect(await Bun.file(box.at('Documents', 'Family Home', 'mine.md')).text()).toBe('already here');

		const list = await Bun.file(box.at('AppData', 'Roaming', 'obsidian', 'obsidian.json')).json();
		expect(list.frame).toBe('hidden');
		// The person's own vault is kept exactly, still open: Obsidian reopens it beside the new one.
		expect(list.vaults['0123456789abcdef']).toEqual({ path: 'C:\\Notes', ts: 1, open: true });
		const added = Object.entries(list.vaults as Record<string, { path: string; open?: boolean }>).filter(([id]) => id !== '0123456789abcdef');
		expect(added).toHaveLength(1);
		expect(added[0][0]).toMatch(/^[0-9a-f]{16}$/);
		expect(added[0][1]).toMatchObject({ path: vault, open: true });
		expect(run.stderr).toContain(`would start ${box.at('AppData', 'Local', 'Programs', 'Obsidian', 'Obsidian.exe')} obsidian://open?path=${encodeURIComponent(vault)}`);

		// Setup only looked at the code; the plugin's claim is what uses it, and it still can.
		expect(await peek(code)).toBe(200);
		const joined = await claimInvite(fetch, world.server.url, world.vault, { code, deviceName: 'New laptop', personName: 'Basia' }, keysFrom(await generateKeys()));
		expect(joined.personId).toBeTruthy();
	}, 60_000);

	test("renamed: the download's Zone.Identifier still names the link", async () => {
		const code = await invite('Zone');
		const box = sandbox({ obsidian: true });
		await prepare(box);
		const zone = `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${world.server.url}/join/${world.vault}/${code}/setup.exe\r\n`;
		const run = await runSetup(box, 'oxidian-setup.exe', {}, zone);
		expect(run.exitCode).toBe(0);
		expect(((await Bun.file(box.at('Documents', 'Zone', JOIN_FILE)).json()) as JoinFile).code).toBe(code);
	}, 60_000);

	test('renamed, with no Zone.Identifier: it takes the link it is given', async () => {
		const code = await invite('Pasted');
		const box = sandbox({ obsidian: true });
		await prepare(box);
		const run = await runSetup(box, 'setup (2).exe', { OXIDIAN_SETUP_LINK: `Here: ${world.server.url}/join/${world.vault}/${code} :)` });
		expect(run.exitCode).toBe(0);
		expect(((await Bun.file(box.at('Documents', 'Pasted', JOIN_FILE)).json()) as JoinFile).code).toBe(code);

		const none = await runSetup(sandbox({ obsidian: true }), 'setup.exe');
		expect(none.exitCode).toBe(1);
		expect(none.stderr).toContain('No join link');
	}, 60_000);

	test('a used link stops it before anything is written', async () => {
		const code = await invite('Used');
		await claimInvite(fetch, world.server.url, world.vault, { code, deviceName: 'First', personName: 'Carl' }, keysFrom(await generateKeys()));
		const box = sandbox({ obsidian: true });
		await prepare(box);
		const run = await runSetup(box, installerFileName(target(code)));
		expect(run.exitCode).toBe(1);
		expect(run.stderr).toContain('used or has expired');
		expect(await Bun.file(box.at('AppData', 'Roaming', 'obsidian', 'obsidian.json')).exists()).toBe(false);
		expect(await Bun.file(box.at('Documents', 'Used', JOIN_FILE)).exists()).toBe(false);
	}, 60_000);

	test("with no Obsidian, it finds Obsidian's newest Windows installer (and, in a dry run, stops there)", async () => {
		const code = await invite('Fresh');
		const box = sandbox({ obsidian: false });
		await prepare(box);
		const run = await runSetup(box, installerFileName(target(code)));
		expect(run.exitCode).toBe(0);
		expect(run.stderr).toContain(`would download and run Obsidian-${NEWEST}.exe (339406872 bytes, sha256:218c7d30`);
		expect(run.stderr).toContain(`from https://github.com/obsidianmd/obsidian-releases/releases/download/v${NEWEST}/Obsidian-${NEWEST}.exe.`);
		expect(await Bun.file(box.at('Documents', 'Fresh', JOIN_FILE)).exists()).toBe(true);
	}, 60_000);

	test("with an Obsidian whose version can't be read, it updates it, for this user (in a dry run, it stops there)", async () => {
		const code = await invite('Stale');
		const box = sandbox({ obsidian: true });
		await prepare(box);
		const run = await runSetup(box, installerFileName(target(code)));
		expect(run.exitCode).toBe(0);
		const obsidian = box.at('AppData', 'Local', 'Programs', 'Obsidian', 'Obsidian.exe');
		expect(run.stderr).toContain('progress: Obsidian (Updating)');
		expect(run.stderr).toContain("Dry run: Setup can't tell which Obsidian this is, so it installs the newest over it.");
		expect(run.stderr).toContain(`Would download and run Obsidian-${NEWEST}.exe (339406872 bytes`);
		expect(run.stderr).toContain(`over ${obsidian}, for this user (/S /currentuser).`);
		expect(run.stderr).not.toContain('warning:');
		expect(await Bun.file(box.at('Documents', 'Stale', JOIN_FILE)).exists()).toBe(true);
	}, 60_000);

	test('an Obsidian not older than the newest is kept, never downgraded', async () => {
		const code = await invite('Current');
		const box = sandbox({ obsidian: 'versioned' });
		await prepare(box);
		const installed = versionOf(VERSIONED);
		expect(installed.startsWith('10.'), `premise: whoami.exe reads 10.x, newer than ${NEWEST} (${installed})`).toBe(true);
		const run = await runSetup(box, installerFileName(target(code)));
		expect(run.exitCode).toBe(0);
		expect(run.stderr).toContain(`kept Obsidian ${installed}: not older than the newest, ${NEWEST}`);
		expect(run.stderr).not.toContain('(Updating)');
		expect(run.stderr).not.toContain('Would download');
		expect(run.stderr).not.toContain('warning:');
	}, 60_000);

	test('an Obsidian older than the newest is updated, and the screen says from what', async () => {
		const code = await invite('Older');
		const box = sandbox({ obsidian: 'versioned' });
		await prepare(box);
		const run = await runSetup(box, installerFileName(target(code)), { OXIDIAN_SETUP_RELEASES: listing('99.0.0') });
		expect(run.exitCode).toBe(0);
		expect(run.stderr).toContain(`Dry run: Obsidian ${versionOf(VERSIONED)} is older than the newest, 99.0.0. Would download and run Obsidian-99.0.0.exe`);
	}, 60_000);

	test('unattended, an Obsidian installed for everyone is not updated (it would need an administrator): a warning instead', async () => {
		const code = await invite('Everyone');
		const box = sandbox({ obsidian: 'everyone' });
		await prepare(box);
		const run = await runSetup(box, installerFileName(target(code)));
		expect(run.exitCode).toBe(0);
		expect(run.stderr).not.toContain('Would download');
		expect(run.stderr).toMatch(/warning: .*Setup couldn't update this computer's Obsidian to the newest, 9\.9\.9 \(Obsidian is installed for everyone on this computer, and updating it needs an administrator/);
		expect(run.stderr).toContain(`would start ${box.at('Program Files', 'Obsidian', 'Obsidian.exe')}`);
	}, 60_000);

	test("when Obsidian's release list can't be read, the installed Obsidian is kept, with a warning", async () => {
		const code = await invite('Offline');
		const box = sandbox({ obsidian: 'versioned' });
		await prepare(box);
		const run = await runSetup(box, installerFileName(target(code)), { OXIDIAN_SETUP_RELEASES: `http://127.0.0.1:${releases.port}/down` });
		expect(run.exitCode).toBe(0);
		expect(run.stderr).toMatch(/warning: .*Setup couldn't check whether this computer's Obsidian [\d.]+ is the newest \(Obsidian's download list \(GitHub\) answered 503\)/);
		expect(run.stderr).not.toContain('Would download');
	}, 60_000);

	describe("the newcomer's questions (`/folders`)", () => {
		const folders = { folders: [{ name: 'Archive', files: 12, bytes: 3400000 }, { name: 'Notes', files: 2, bytes: 0 }, { name: 'Photos', files: 40, bytes: 99000000 }] };
		// With answers and a server and vault new enough, setup would join the vault itself (presync.test.ts covers
		// that): these cases grade today's flow, where Oxidian joins on its first start from the join file.
		const answers = {
			OXIDIAN_SETUP_PERSON_NAME: ' Basia ',
			OXIDIAN_SETUP_DEVICE_NAME: 'BASIA-LAPTOP',
			OXIDIAN_SETUP_FOLDERS: JSON.stringify({ Archive: 'skip', Photos: 'demand' }),
			OXIDIAN_SETUP_QUIET_DAYS: '14',
			OXIDIAN_SETUP_PRESYNC: '0'
		};
		const joinFile = async (box: ReturnType<typeof sandbox>, folder: string) => (await Bun.file(box.at('Documents', folder, JOIN_FILE)).json()) as JoinFile;

		test('200: the answers are written into the join file, and the ticked box turns the plugins on before Obsidian starts', async () => {
			const code = await invite('Answered');
			folderAnswers.set(code, () => Response.json(folders));
			const box = sandbox({ obsidian: true });
			await prepare(box);
			const run = await runSetup(box, installerFileName(standInTarget(code)), { ...answers, OXIDIAN_SETUP_TRUST_PLUGINS: '1' });
			expect(run.exitCode).toBe(0);
			expect(run.stderr).toContain('joining as before: OXIDIAN_SETUP_PRESYNC=0');
			expect(await joinFile(box, 'Answered')).toEqual({
				...standInTarget(code),
				vaultName: 'Answered',
				personName: 'Basia',
				deviceName: 'BASIA-LAPTOP',
				// Only the person's own choices: Notes, untouched, is kept by default.
				folders: [
					{ path: 'Archive', mode: 'skip' },
					{ path: 'Photos', mode: 'demand' }
				],
				quietDays: 14
			});
			// The plugins: Obsidian had never run in the sandbox, so setup made its localStorage, before the start.
			expect(await Bun.file(box.at('AppData', 'Roaming', 'obsidian', 'Local Storage', 'leveldb', 'CURRENT')).exists()).toBe(true);
			const turnedOn = run.stderr.indexOf('plugins=on (Created');
			expect(turnedOn).toBeGreaterThan(-1);
			expect(run.stderr.indexOf('dry run: would start')).toBeGreaterThan(turnedOn);
			expect(run.stderr).not.toContain('Trust author and enable plugins');
			// Setup still only looked at the code.
			expect(await peek(code)).toBe(200);
		}, 60_000);

		test("200 with the nested list: a subfolder's choice under its parent's is written after it, and a choice that repeats its parent's is not", async () => {
			const code = await invite('Nested');
			const nested = {
				folders: [
					{ path: 'Notes', name: 'Notes', files: 5, bytes: 0 },
					{ path: 'Notes/2024', name: '2024', files: 3, bytes: 0 },
					{ path: 'Notes/2024/Jan', name: 'Jan', files: 1, bytes: 0 },
					{ path: 'Notes/Old', name: 'Old', files: 2, bytes: 0, more: true }
				]
			};
			// An older server ignores `nested` and answers the flat list: answered only when setup asked for the nested one.
			folderAnswers.set(code, (url) => (url.searchParams.get('nested') === '1' ? Response.json(nested) : Response.json(folders)));
			const box = sandbox({ obsidian: true });
			await prepare(box);
			const chosen = { 'Notes/2024/Jan': 'keep', Notes: 'skip', 'Notes/Old': 'skip', 'Notes/2024': 'demand' };
			const run = await runSetup(box, installerFileName(standInTarget(code)), { ...answers, OXIDIAN_SETUP_FOLDERS: JSON.stringify(chosen) });
			expect(run.exitCode).toBe(0);
			expect((await joinFile(box, 'Nested')).folders).toEqual([
				{ path: 'Notes', mode: 'skip' },
				{ path: 'Notes/2024', mode: 'demand' },
				{ path: 'Notes/2024/Jan', mode: 'keep' }
			]);
			expect((await joinFile(box, 'Nested')).quietDays).toBe(14);
		}, 60_000);

		test('200 with no answers given (and the box unticked): nothing is asked, and the join file and settings stay as they were', async () => {
			const code = await invite('Unanswered');
			folderAnswers.set(code, () => Response.json(folders));
			const box = sandbox({ obsidian: true });
			await prepare(box);
			const run = await runSetup(box, installerFileName(standInTarget(code)));
			expect(run.exitCode).toBe(0);
			expect(await joinFile(box, 'Unanswered')).toEqual({ ...standInTarget(code), vaultName: 'Unanswered' });
			expect(await Bun.file(box.at('AppData', 'Roaming', 'obsidian', 'Local Storage', 'leveldb', 'CURRENT')).exists()).toBe(false);
			expect(run.stderr).toContain('plugins=not asked');
			expect(run.stderr).toContain('Trust author and enable plugins');
		}, 60_000);

		test("plugin-too-old: the vault's Oxidian would ignore the answers, so none are written", async () => {
			const code = await invite('TooOld');
			folderAnswers.set(code, () => Response.json({ error: 'plugin-too-old' }, { status: 409 }));
			const box = sandbox({ obsidian: true });
			await prepare(box);
			const run = await runSetup(box, installerFileName(standInTarget(code)), answers);
			expect(run.exitCode).toBe(0);
			expect(run.stderr).not.toContain('questions:');
			expect(await joinFile(box, 'TooOld')).toEqual({ ...standInTarget(code), vaultName: 'TooOld' });
		}, 60_000);

		test("forbidden (a device code for someone else's device): the device name only, no folders", async () => {
			const code = await arthur.engine.api.invite('device', false, undefined, { vaultName: 'Forbidden' });
			folderAnswers.set(code, () => Response.json({ error: 'forbidden' }, { status: 403 }));
			const box = sandbox({ obsidian: true });
			await prepare(box);
			const run = await runSetup(box, installerFileName(standInTarget(code)), answers);
			expect(run.exitCode).toBe(0);
			expect(await joinFile(box, 'Forbidden')).toEqual({ ...standInTarget(code), vaultName: 'Forbidden', deviceName: 'BASIA-LAPTOP' });
		}, 60_000);

		test('404 (a server older than the step): nothing is asked, even with answers to give', async () => {
			const code = await invite('Older server');
			folderAnswers.set(code, () => new Response('Not found', { status: 404 }));
			const box = sandbox({ obsidian: true });
			await prepare(box);
			const run = await runSetup(box, installerFileName(standInTarget(code)), answers);
			expect(run.exitCode).toBe(0);
			expect(run.stderr).not.toContain('questions:');
			expect(await joinFile(box, 'Older server')).toEqual({ ...standInTarget(code), vaultName: 'Older server' });
		}, 60_000);

		test('invite-used on `/folders`: setup stops before anything is written', async () => {
			const code = await invite('Used meanwhile');
			folderAnswers.set(code, () => Response.json({ error: 'invite-used' }, { status: 409 }));
			const box = sandbox({ obsidian: true });
			await prepare(box);
			const run = await runSetup(box, installerFileName(standInTarget(code)), answers);
			expect(run.exitCode).toBe(1);
			expect(run.stderr).toContain('used or has expired');
			expect(await Bun.file(box.at('Documents', 'Used meanwhile', JOIN_FILE)).exists()).toBe(false);
		}, 60_000);
	});
});
