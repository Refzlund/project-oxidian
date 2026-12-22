/**
 * Builds the self-contained server that Cloudflare's "Deploy to Cloudflare" button deploys: one bundled
 * `worker.js`, a plain `wrangler.jsonc`, and a `package.json` whose `deploy` script is `wrangler deploy`.
 * No workspace, no devflare: Cloudflare's builder only sees this folder.
 *
 *   bun scripts/bundle.ts <out-dir>
 */
import { join, resolve } from 'node:path';
import { buildProgram } from '@oxidian/cli/build';
import { licenceTexts } from '@oxidian/cli/licences';
import { DEPLOY_URL, SERVER_REPO } from '@oxidian/protocol';
import { SERVER_VERSION } from '../src/version';
import { UPDATE_SCRIPT, UPDATE_WORKFLOW } from './update-files';

export async function bundle(out: string): Promise<void> {
	const root = resolve(import.meta.dir, '..');
	// The program agents run is handed out by the server itself, so theirs is always the one that fits it.
	const program = await buildProgram();
	const result = await Bun.build({
		entrypoints: [join(root, 'src/worker/entry.ts')],
		target: 'browser',
		format: 'esm',
		external: ['cloudflare:workers'],
		minify: false,
		sourcemap: 'none',
		metafile: true,
		define: { OXIDIAN_PROGRAM: JSON.stringify(program.code), OXIDIAN_PROGRAM_HASH: JSON.stringify(program.hash) }
	});
	if (!result.success) throw new AggregateError(result.logs, 'bundle failed');
	const code = await result.outputs[0].text();
	await Bun.write(join(out, 'worker.js'), `// Oxidian sync server ${SERVER_VERSION}. Built from Project Oxidian; don't edit by hand.\n${await licenceTexts(Object.keys(result.metafile!.inputs))}${code}`);

	const wrangler = {
		$schema: 'node_modules/wrangler/config-schema.json',
		name: 'oxidian-sync',
		main: 'worker.js',
		compatibility_date: '2026-06-28',
		durable_objects: { bindings: [{ name: 'VAULT', class_name: 'VaultRoom' }] },
		migrations: [{ tag: 'v1', new_sqlite_classes: ['VaultRoom'] }],
		r2_buckets: [{ binding: 'CHUNKS', bucket_name: 'oxidian-sync' }],
		observability: { enabled: true }
	};
	await Bun.write(join(out, 'wrangler.jsonc'), JSON.stringify(wrangler, null, '\t') + '\n');

	const pkg = {
		name: 'project-oxidian-server',
		version: SERVER_VERSION,
		private: true,
		description: 'The sync server for Project Oxidian (Obsidian), on your own Cloudflare account.',
		scripts: { deploy: 'wrangler deploy' },
		devDependencies: { wrangler: '^4.50.0' },
		cloudflare: {
			bindings: {
				CHUNKS: { description: 'Where your files are stored (R2). Any name works; it only has to be unique in your account.' },
				VAULT: { description: 'One Durable Object per vault: who may see what, and the live notes.' }
			}
		}
	};
	await Bun.write(join(out, 'package.json'), JSON.stringify(pkg, null, '\t') + '\n');
	await Bun.write(join(out, '.gitignore'), 'node_modules/\n.wrangler/\n');
	await Bun.write(join(out, '.github/workflows/update.yml'), UPDATE_WORKFLOW);
	await Bun.write(join(out, '.github/oxidian-update.mjs'), UPDATE_SCRIPT);
	await Bun.write(
		join(out, 'README.md'),
		`# Project Oxidian sync server

The sync server for [Project Oxidian](https://github.com/Refzlund), an Obsidian plugin: every file in your vault,
live notes with cursors, and sharing with the people you invite, on your own Cloudflare account.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](${DEPLOY_URL})

1. Press the button, sign in to Cloudflare and GitHub, and deploy. R2 must be enabled in your Cloudflare account
   (the free tier covers a personal vault; Cloudflare may ask for a card on file).
2. Open your Worker's address (\`https://oxidian-sync.<you>.workers.dev\`) on the device you'll use most, and tap
   **Open in Obsidian**. That device becomes the first admin. The link works once, within an hour of the page first
   opening; until then anyone who finds the address could claim it, so do this straight after deploying.
3. Invite your other devices and people from **Settings → Oxidian → Sync**.

**Updates:** your copy updates itself. Its workflow **Update Oxidian server** (in *your* copy of this repository, the
one the Deploy button made) runs every 6 hours: it takes the newest release from \`${SERVER_REPO}\`, keeps your Worker and
bucket names, and pushes; Cloudflare then redeploys by itself. To update straight away, open **Actions → Update Oxidian
server → Run workflow**. If GitHub asks, enable Actions for the repository first. (GitHub pauses scheduled workflows
in repositories with no activity for 60 days; running it once by hand starts it again.)

**No "Update Oxidian server" under Actions?** Cloudflare's Deploy button can leave the workflow out of your copy.
Add it once: in your copy, create the file \`.github/workflows/update.yml\` with the contents of
[the public repository's](https://github.com/${SERVER_REPO}/blob/next/.github/workflows/update.yml), or let Oxidian's
button below add it.

**Updating from Obsidian:** **Settings → Oxidian → Updates → Check for server updates** runs that workflow for you
when a newer server is out, then waits until your server reports the new version; if your copy has no workflow, it
adds it first. It needs a fine-grained GitHub token (GitHub → Settings → Developer settings → Fine-grained tokens)
with access to only your copy and the permissions **Actions**, **Contents** and **Workflows** set to **Read and
write** (Actions alone is enough once the workflow is there), kept in Obsidian's keychain under **GitHub token**.
Without a token the button opens this workflow's page (if your copy has none yet, add it as above).

**Turning automatic updates off:** switch off "Update the server automatically" in Oxidian's settings, and add a
repository variable \`OXIDIAN_SERVER_URL\` with your server's address (Settings → Secrets and variables → Actions →
Variables), so the scheduled run can read that setting. Without the variable, scheduled runs always update.

**Live updates on the phone app:** when a note changes, the server asks Uidini's push relay
(\`https://push.oxidian.app\`) to wake each paired phone, which then fetches the change from this server. The relay
gets only a device id, that phone's push token and a signature; never a note. To turn it off, add the Worker
variable \`PUSH_RELAY\` = \`off\` (Cloudflare → your Worker → Settings → Variables and Secrets); phones then fetch
every 15 minutes and whenever the app is opened. A failed wake is logged in the Worker's logs, at most once every
10 minutes.

This repository is generated from the Project Oxidian sources; changes here are overwritten by the next release.
Server ${SERVER_VERSION}.
`
	);
}

if (import.meta.main) {
	const out = process.argv[2];
	if (!out) throw new Error('usage: bun scripts/bundle.ts <out-dir>');
	await bundle(resolve(out));
	console.log(`Bundled server ${SERVER_VERSION} into ${resolve(out)}`);
}
