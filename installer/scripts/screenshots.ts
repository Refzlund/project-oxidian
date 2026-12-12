/*
	──────────────────────────────
	  Screenshots of the setup window
	──────────────────────────────
	Builds oxidian-setup.exe with the `screenshots` feature (into its own target folder, so the shipped build
	and the end-to-end test are untouched), then saves PNGs of its screens into <dir>:
	  • setup-ui-<look>-<scale>-<nn>-<screen>.png: every screen with sample words (`--screenshots`);
	  • setup-ui-run-<join|used-link>-<nn>-<screen>.png: a real run against a local server, which joins a
	    vault, and one with a used link, which fails. Each screen is captured once it settles, then its
	    primary button is pressed, so the runs finish by themselves.

	Run from the repository root, after `bun install`: `bun installer/scripts/screenshots.ts <dir>`. It opens
	windows on this desktop for a few seconds.

	→ KEY: the runs use OXIDIAN_SETUP_SANDBOX and OXIDIAN_SETUP_DRY_RUN, like the end-to-end test: no real
	  AppData, no Obsidian installer, no Obsidian started (src/places.rs).
*/
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { installerFileName } from '../../packages/protocol/src/join';
import { claimInvite, generateKeys, keysFrom } from '../../packages/sync-client/src/index';
import { online, World } from '../../server/tests/harness';

const out = resolve(process.argv[2] ?? 'setup-screenshots');
mkdirSync(out, { recursive: true });
const CRATE = join(import.meta.dir, '..');
const TARGET = join(CRATE, 'target', 'shots');
const EXE = join(TARGET, 'release', 'oxidian-setup.exe');

const build = Bun.spawnSync(['cargo', 'build', '--release', '--features', 'screenshots'], { cwd: CRATE, env: { ...process.env, CARGO_TARGET_DIR: TARGET }, stdout: 'inherit', stderr: 'inherit' });
if (build.exitCode !== 0) throw new Error('cargo build --features screenshots failed');

const samples = Bun.spawnSync([EXE, '--screenshots', out], { stdout: 'inherit', stderr: 'inherit' });
if (samples.exitCode !== 0) throw new Error(`--screenshots exited ${samples.exitCode}`);

const world = new World();
const sandboxes: string[] = [];
try {
	const arthur = await world.setup('Arthur');
	await online(arthur);
	const plugin = '.obsidian/plugins/project-oxidian';
	arthur.fs.put(`${plugin}/main.js`, 'module.exports = class Oxidian {}\n');
	arthur.fs.put(`${plugin}/manifest.json`, '{"id":"project-oxidian","version":"9.9.9"}');
	await world.settle();
	const invite = async (vaultName: string) => arthur.engine.api.invite('person', false, undefined, { vaultName });

	/** Runs the program in a fresh sandbox (Obsidian "installed"); its screens become setup-ui-run-<label>-…png. */
	const run = async (label: string, code: string) => {
		const root = mkdtempSync(join(tmpdir(), 'oxidian-setup-shots-'));
		sandboxes.push(root);
		await Bun.write(join(root, 'AppData', 'Local', 'Programs', 'Obsidian', 'Obsidian.exe'), 'a stand-in, never run');
		const exe = join(root, 'Downloads', installerFileName({ server: world.server.url, vault: world.vault, code }));
		await Bun.write(exe, Bun.file(EXE));
		const shots = join(root, 'shots');
		const proc = Bun.spawn([exe], {
			env: { ...process.env, OXIDIAN_SETUP_SANDBOX: root, OXIDIAN_SETUP_DRY_RUN: '1', OXIDIAN_SETUP_SHOTS: shots },
			stdout: 'inherit',
			stderr: 'inherit'
		});
		const timer = setTimeout(() => proc.kill(), 60_000);
		const exitCode = await proc.exited;
		clearTimeout(timer);
		for (const file of readdirSync(shots)) renameSync(join(shots, file), join(out, file.replace('setup-ui-run-', `setup-ui-run-${label}-`)));
		return exitCode;
	};

	console.log(`joined: exit ${await run('join', await invite('Family Home'))}`);
	const used = await invite('Used');
	await claimInvite(fetch, world.server.url, world.vault, { code: used, deviceName: 'First', personName: 'Carl' }, keysFrom(await generateKeys()));
	console.log(`used link: exit ${await run('used-link', used)}`);
} finally {
	await world.stop();
	for (const dir of sandboxes) rmSync(dir, { recursive: true, force: true });
}
console.log(`screenshots in ${out}`);
