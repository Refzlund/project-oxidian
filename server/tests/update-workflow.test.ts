import { expect, test } from 'bun:test';
import { $ } from 'bun';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundle } from '../scripts/bundle';

/** For git, bash and Node, which have nothing to wait for but the machine: on a full one they took over a minute. */
const LIMIT_MS = 180_000;

const GIT_BASH = 'C:/Program Files/Git/bin/bash.exe';
const bash = process.platform === 'win32' ? ((await Bun.file(GIT_BASH).exists()) ? GIT_BASH : null) : '/bin/bash';

/** The workflow's first step, run with real bash and curl against a server: does a scheduled run update? */
test.skipIf(!bash)("a scheduled run updates unless the server's auto-update is off; a run by hand always does", async () => {
	const { UPDATE_WORKFLOW } = await import('../scripts/update-files');
	const { startLocalServer } = await import('../src/local/server');
	const step = (Bun.YAML.parse(UPDATE_WORKFLOW) as { jobs: { update: { steps: { id?: string; run: string }[] } } }).jobs.update.steps.find(
		(s) => s.id === 'allowed'
	)!.run;
	const dir = await mkdtemp(join(tmpdir(), 'oxidian-allowed-'));
	const s = startLocalServer({ setupKey: '' });
	const run = async (event: string, server: string) => {
		const out = join(dir, `out-${Math.random()}`);
		await Bun.write(out, '');
		await $`${bash!} -c ${step}`.env({ ...process.env, EVENT: event, SERVER: server, GITHUB_OUTPUT: out.replaceAll('\\', '/') }).quiet();
		return (await Bun.file(out).text()).trim();
	};
	try {
		expect(await run('schedule', s.url)).toBe('go=yes');
		await s.setup.setAutoUpdate(false);
		expect(await run('schedule', s.url + '/')).toBe('go=no');
		expect(await run('workflow_dispatch', s.url)).toBe('go=yes');
		// Without the repository variable, scheduled runs update (the default is on).
		expect(await run('schedule', '')).toBe('go=yes');
		await s.setup.setAutoUpdate(true);
		expect(await run('schedule', s.url)).toBe('go=yes');
	} finally {
		await s.stop();
		await rm(dir, { recursive: true, force: true });
	}
}, LIMIT_MS);

/**
 * What the "Update Oxidian server" workflow does in a deployed copy, run here with real git and Node: the copy's
 * Worker and bucket names (and comments Cloudflare may add) survive, and the server's files become the release's.
 */
test('updating a deployed copy keeps its names and takes the new server', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'oxidian-update-'));
	const upstream = join(dir, 'upstream');
	const copy = join(dir, 'copy');
	try {
		// The public repository, with a newer release.
		await bundle(upstream);
		const pkg = await Bun.file(join(upstream, 'package.json')).json();
		pkg.version = '9.9.9';
		await Bun.write(join(upstream, 'package.json'), JSON.stringify(pkg, null, '\t'));
		await Bun.write(join(upstream, 'worker.js'), '// newer server\n' + (await Bun.file(join(upstream, 'worker.js')).text()));
		await $`git init -q -b next && git add -A && git -c user.name=t -c user.email=t@t commit -q -m release`.cwd(upstream);

		// A user's copy as Cloudflare left it: renamed Worker and bucket, a comment, an account id, an old server.
		await bundle(copy);
		const wrangler = await Bun.file(join(copy, 'wrangler.jsonc')).json();
		wrangler.name = 'my-sync';
		wrangler.r2_buckets[0].bucket_name = 'my-bucket';
		wrangler.account_id = 'abc123';
		await Bun.write(join(copy, 'wrangler.jsonc'), '// set up by Cloudflare\n' + JSON.stringify(wrangler, null, 2).replace(/\n}$/, ',\n}'));
		await Bun.write(join(copy, 'worker.js'), '// old server\n');
		await $`git init -q -b main && git add -A && git -c user.name=t -c user.email=t@t commit -q -m deploy`.cwd(copy);

		// The workflow's steps.
		await $`git fetch -q ${upstream} next`.cwd(copy);
		await $`git show FETCH_HEAD:.github/oxidian-update.mjs > ${join(dir, 'u.mjs')}`.cwd(copy);
		const out = await $`node ${join(dir, 'u.mjs')} FETCH_HEAD`.cwd(copy).env({ ...process.env, GITHUB_REPOSITORY: 'someone/my-sync' }).text();
		expect(out).toContain('9.9.9');

		const merged = await Bun.file(join(copy, 'wrangler.jsonc')).json();
		expect(merged.name).toBe('my-sync');
		expect(merged.account_id).toBe('abc123');
		// The server learns its own repository, for the plugin's "Check for updates".
		expect(merged.vars.OXIDIAN_REPO).toBe('someone/my-sync');
		expect(merged.r2_buckets).toEqual([{ binding: 'CHUNKS', bucket_name: 'my-bucket' }]);
		expect(merged.durable_objects).toEqual(wrangler.durable_objects);
		expect(merged.migrations).toEqual(wrangler.migrations);
		expect((await Bun.file(join(copy, 'worker.js')).text()).startsWith('// newer server')).toBe(true);
		expect((await Bun.file(join(copy, 'package.json')).json()).version).toBe('9.9.9');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, LIMIT_MS);

/** The public release repository carries the workflow for copies to start from; it must not run there. */
test('the update job is skipped in the public release repository and runs in a copy', async () => {
	const { UPDATE_WORKFLOW } = await import('../scripts/update-files');
	const { SERVER_REPO } = await import('@oxidian/protocol');
	const job = (Bun.YAML.parse(UPDATE_WORKFLOW) as { jobs: { update: { if?: string } } }).jobs.update;
	expect(job.if).toBe(`github.repository != '${SERVER_REPO}'`);
});
