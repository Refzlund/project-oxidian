/**
 * Publishes the self-contained server to the public repository the Deploy button points at.
 *
 *   bun scripts/release.ts          builds, commits "Server <version>" on `next`, pushes
 *   bun scripts/release.ts --init   first time only: creates the public repo with an empty first commit, then
 *                                   the server, on a single branch `next` (the default branch)
 *
 * People who deployed get the update by pressing "Sync fork" on their copy; Cloudflare then redeploys it.
 */
import { $ } from 'bun';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SERVER_REPO } from '@oxidian/protocol';
import { SERVER_VERSION } from '../src/version';
import { bundle } from './bundle';

const init = process.argv.includes('--init');
const dir = await mkdtemp(join(tmpdir(), 'oxidian-server-'));
const url = `https://github.com/${SERVER_REPO}.git`;

try {
	if (init) {
		const exists = (await $`gh repo view ${SERVER_REPO} --json name`.nothrow().quiet()).exitCode === 0;
		if (!exists) await $`gh repo create ${SERVER_REPO} --public --description ${'Sync server for Project Oxidian (Obsidian), deployable to your own Cloudflare account.'}`;
		await $`git init -b main`.cwd(dir).quiet();
		await $`git commit --allow-empty -m ${'Initial commit'}`.cwd(dir).quiet();
	} else {
		await $`git clone --branch next --single-branch ${url} ${dir}`.quiet();
		for (const name of await readdir(dir)) if (name !== '.git') await rm(join(dir, name), { recursive: true, force: true });
	}

	await bundle(dir);
	await $`git add -A`.cwd(dir).quiet();
	const changed = (await $`git status --porcelain`.cwd(dir).text()).trim();
	if (!changed) {
		console.log(`Nothing new: ${SERVER_REPO} already has server ${SERVER_VERSION}.`);
	} else {
		// A change under a version already published would never show as "update available".
		const published = init ? '' : (await $`git log --format=%s`.cwd(dir).text());
		if (published.split('\n').includes(`Server ${SERVER_VERSION}`)) {
			throw new Error(`Server ${SERVER_VERSION} is already published with different files: add a changeset for @oxidian/server ("bun changeset") first.`);
		}
		await $`git commit -m ${`Server ${SERVER_VERSION}`}`.cwd(dir).quiet();
		if (init) {
			await $`git branch -m main next`.cwd(dir).quiet();
			await $`git remote add origin ${url}`.cwd(dir).quiet();
			await $`git push -u origin next`.cwd(dir);
			await $`gh repo edit ${SERVER_REPO} --default-branch next`;
		} else {
			await $`git push origin next`.cwd(dir);
		}
		console.log(`Published server ${SERVER_VERSION} to https://github.com/${SERVER_REPO} (branch next).`);
	}
	console.log((await $`git log --oneline`.cwd(dir).text()).trim());
} finally {
	await rm(dir, { recursive: true, force: true });
}
