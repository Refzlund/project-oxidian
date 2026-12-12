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
	→ NOTE: setup asks GitHub's API for Obsidian's newest release (one GET, nothing downloaded) whenever it
	  must install Obsidian or check whether the installed one is older. The "Obsidian installed" stand-in
	  carries no version, so it counts as older and every case asks; when GitHub can't answer, setup goes on
	  with the Obsidian it has and a warning, so those cases pass offline too. The two cases that assert what
	  GitHub answered need the internet and are skipped in CI, where a shared runner address often has used up
	  GitHub's 60 unauthenticated requests an hour; the unit tests cover picking the installer and the versions.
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
	for (const dir of sandboxes) rmSync(dir, { recursive: true, force: true });
});

/** A fresh sandbox: the folders the program would use on a real computer, all under one temp folder. */
function sandbox(options: { obsidian: boolean }) {
	const root = mkdtempSync(join(tmpdir(), 'oxidian-setup-e2e-'));
	sandboxes.push(root);
	const at = (...parts: string[]) => join(root, ...parts);
	return { root, at, obsidian: options.obsidian };
}

async function prepare(box: ReturnType<typeof sandbox>) {
	if (box.obsidian) await Bun.write(box.at('AppData', 'Local', 'Programs', 'Obsidian', 'Obsidian.exe'), 'a stand-in, never run');
}

/** Copies the program into the sandbox's Downloads under `name` and runs it there. */
async function runSetup(box: ReturnType<typeof sandbox>, name: string, env: Record<string, string> = {}, zone?: string) {
	const exe = box.at('Downloads', name);
	await Bun.write(exe, Bun.file(EXE));
	if (zone !== undefined) await Bun.write(`${exe}:Zone.Identifier`, zone);
	const proc = Bun.spawn([exe], {
		env: { ...process.env, OXIDIAN_SETUP_SANDBOX: box.root, OXIDIAN_SETUP_DRY_RUN: '1', OXIDIAN_SETUP_UNATTENDED: '1', ...env },
		stdout: 'pipe',
		stderr: 'pipe'
	});
	const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
	return { exitCode, stderr };
}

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

	test.skipIf(!!process.env.CI)("with no Obsidian, it finds Obsidian's Windows installer on GitHub (and, in a dry run, stops there)", async () => {
		const code = await invite('Fresh');
		const box = sandbox({ obsidian: false });
		await prepare(box);
		const run = await runSetup(box, installerFileName(target(code)));
		expect(run.exitCode).toBe(0);
		expect(run.stderr).toMatch(/would download and run Obsidian-\d+(\.\d+)+\.exe \(\d+ bytes, sha256:[0-9a-f]{64}\) from https:\/\/github\.com\/obsidianmd\/obsidian-releases\/releases\/download\//);
		expect(await Bun.file(box.at('Documents', 'Fresh', JOIN_FILE)).exists()).toBe(true);
	}, 60_000);

	test.skipIf(!!process.env.CI)("with an Obsidian whose version can't be read, it updates it with the newest installer (and, in a dry run, stops there)", async () => {
		const code = await invite('Stale');
		const box = sandbox({ obsidian: true });
		await prepare(box);
		const run = await runSetup(box, installerFileName(target(code)));
		expect(run.exitCode).toBe(0);
		const obsidian = box.at('AppData', 'Local', 'Programs', 'Obsidian', 'Obsidian.exe');
		expect(run.stderr).toContain('progress: Obsidian (Updating)');
		expect(run.stderr).toContain("Dry run: Setup can't tell which Obsidian this is, so it installs the newest over it.");
		expect(run.stderr).toMatch(/Would download and run Obsidian-\d+(\.\d+)+\.exe \(\d+ bytes, sha256:[0-9a-f]{64}\) from https:\/\/github\.com\/obsidianmd\/obsidian-releases\/releases\/download\//);
		expect(run.stderr).toContain(`over ${obsidian}.`);
		expect(run.stderr).not.toContain('warning:');
		expect(await Bun.file(box.at('Documents', 'Stale', JOIN_FILE)).exists()).toBe(true);
	}, 60_000);
});
