/**
 * Publishes the plugin to its public repository, where devices update from (Settings → Updates).
 *
 *   bun scripts/release.ts          builds, commits "Plugin <version>" on `next`, and makes the GitHub release
 *                                   <version> with main.js, manifest.json and styles.css
 *   bun scripts/release.ts --init   first time only: creates the public repo with an empty first commit, on a single
 *                                   branch `next` (the default branch)
 *
 * The version is manifest.json's (copied from package.json by scripts/versions.ts). A version already released is
 * refused: add a changeset for @oxidian/plugin (`bun changeset`) and let the Version workflow raise it.
 */
import { $ } from 'bun';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLUGIN_REPO } from '../src/features/updates/updater';

const init = process.argv.includes('--init');
const root = join(import.meta.dir, '..');
const manifest = await Bun.file(join(root, 'manifest.json')).json();
const version: string = manifest.version;
const url = `https://github.com/${PLUGIN_REPO}.git`;

const released = (await $`gh release view ${version} --repo ${PLUGIN_REPO} --json tagName`.nothrow().quiet()).exitCode === 0;
if (released) throw new Error(`Plugin ${version} is already released: add a changeset for @oxidian/plugin ("bun changeset") first.`);

await $`bun run build`.cwd(root);
const main = await Bun.file(join(root, 'dist/main.js')).text();
if (main.length < 1000) throw new Error('dist/main.js looks empty.');

const dir = await mkdtemp(join(tmpdir(), 'oxidian-plugin-'));
try {
	if (init) {
		const exists = (await $`gh repo view ${PLUGIN_REPO} --json name`.nothrow().quiet()).exitCode === 0;
		if (!exists) await $`gh repo create ${PLUGIN_REPO} --public --description ${'Project Oxidian, an Obsidian plugin: releases (installed and updated from Oxidian itself).'}`;
		await $`git init -b main`.cwd(dir).quiet();
		await $`git commit --allow-empty -m ${'Initial commit'}`.cwd(dir).quiet();
	} else {
		await $`git clone --branch next --single-branch ${url} ${dir}`.quiet();
	}

	await Bun.write(join(dir, 'manifest.json'), JSON.stringify(manifest, null, '\t') + '\n');
	const versionsPath = join(dir, 'versions.json');
	const versions = (await Bun.file(versionsPath).exists()) ? await Bun.file(versionsPath).json() : {};
	versions[version] = manifest.minAppVersion;
	await Bun.write(versionsPath, JSON.stringify(versions, null, '\t') + '\n');
	await Bun.write(
		join(dir, 'README.md'),
		`<img src="app/src-tauri/icons/icon-source.svg" alt="Project Oxidian logo" width="128" align="right" />

# Project Oxidian

An Obsidian plugin. This repository holds its releases: each one has \`main.js\`, \`manifest.json\` and \`styles.css\`.

**Installing:** copy the three files of the [latest release](https://github.com/${PLUGIN_REPO}/releases/latest) into
\`<vault>/.obsidian/plugins/project-oxidian/\`, then enable Project Oxidian under Settings → Community plugins.

**Updating:** Oxidian updates itself (Settings → Project Oxidian → Updates; every 6 hours, or "Check now"). In a vault
that syncs with Oxidian, admins' devices install the update and sync brings it to everyone else.
`
	);
	await $`git add -A`.cwd(dir).quiet();
	await $`git commit -m ${`Plugin ${version}`}`.cwd(dir).quiet();
	if (init) {
		await $`git branch -m main next`.cwd(dir).quiet();
		await $`git remote add origin ${url}`.cwd(dir).quiet();
		await $`git push -u origin next`.cwd(dir);
		await $`gh repo edit ${PLUGIN_REPO} --default-branch next`;
	} else {
		await $`git push origin next`.cwd(dir);
	}
	// Marked latest outright: devices update from `releases/latest`, and the same repository holds releases that
	// aren't the plugin's (`ocr-assets-…`, marked not latest), which GitHub's own choice (by date and version) could
	// otherwise prefer.
	await $`gh release create ${version} ${join(root, 'dist/main.js')} ${join(root, 'manifest.json')} ${join(root, 'styles.css')} --repo ${PLUGIN_REPO} --target next --latest --title ${`Project Oxidian ${version}`} --notes ${`Project Oxidian ${version}.`}`;
	console.log(`Released plugin ${version}: https://github.com/${PLUGIN_REPO}/releases/tag/${version}`);
	console.log((await $`git log --oneline`.cwd(dir).text()).trim());
} finally {
	await rm(dir, { recursive: true, force: true });
}
