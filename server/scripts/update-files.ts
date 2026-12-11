/**
 * The files the published repository carries so each deployed copy can update itself. Cloudflare's Deploy button
 * makes an independent copy (not a fork), so "Sync fork" isn't there; instead the copy has a GitHub Actions
 * workflow, "Update Oxidian server", that takes the newest server from the public repository and pushes it, and
 * Cloudflare redeploys on that push. The Worker and bucket names chosen at deploy are kept.
 */
import { SERVER_REPO } from '@oxidian/protocol';

export const UPDATE_WORKFLOW = `# Updates this copy of the Oxidian sync server to the newest release, then Cloudflare redeploys it.
# It runs by itself every 6 hours, and from this repository's Actions tab: "Update Oxidian server" → "Run workflow".
# Turning "Update the server automatically" off in Oxidian's settings stops the scheduled runs from updating, once
# the repository variable OXIDIAN_SERVER_URL holds your server's address (Settings → Secrets and variables →
# Actions → Variables). Running it by hand always updates.
name: Update Oxidian server
on:
  workflow_dispatch:
  schedule:
    - cron: "23 */6 * * *"
permissions:
  contents: write
jobs:
  update:
    # The public release repository carries this file too, for the copies to start from; it has nothing to update.
    if: github.repository != '${SERVER_REPO}'
    runs-on: ubuntu-latest
    steps:
      - name: Is automatic updating on?
        id: allowed
        env:
          SERVER: \${{ vars.OXIDIAN_SERVER_URL }}
          EVENT: \${{ github.event_name }}
        run: |
          if [ "$EVENT" != "schedule" ] || [ -z "$SERVER" ]; then echo "go=yes" >> "$GITHUB_OUTPUT"; exit 0; fi
          if curl -fsS --max-time 20 "\${SERVER%/}/api/health" | grep -q '"autoUpdate":false'; then
            echo "Automatic updates are off in Oxidian's settings."
            echo "go=no" >> "$GITHUB_OUTPUT"
          else
            echo "go=yes" >> "$GITHUB_OUTPUT"
          fi
      - uses: actions/checkout@v4
        if: steps.allowed.outputs.go == 'yes'
      - name: Fetch the newest server
        if: steps.allowed.outputs.go == 'yes'
        run: git fetch --depth 1 https://github.com/${SERVER_REPO}.git next
      - name: Apply it, keeping this copy's Worker and bucket names
        if: steps.allowed.outputs.go == 'yes'
        run: |
          git show FETCH_HEAD:.github/oxidian-update.mjs > "$RUNNER_TEMP/oxidian-update.mjs"
          node "$RUNNER_TEMP/oxidian-update.mjs" FETCH_HEAD
      - name: Commit and push (Cloudflare redeploys on the push)
        if: steps.allowed.outputs.go == 'yes'
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git add -A
          if git diff --cached --quiet; then echo "Already up to date."; exit 0; fi
          git commit -m "Update Oxidian server to $(node -p "require('./package.json').version")"
          git push
`;

/** Runs with plain Node in the workflow (no dependencies). Kept in the repo so a release can change how it updates. */
export const UPDATE_SCRIPT = `// Applies an Oxidian server release (a git ref, usually FETCH_HEAD) to this repository.
// Replaces the server's own files; merges wrangler.jsonc so this copy's names stay as they were chosen at deploy.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const ref = process.argv[2] ?? 'FETCH_HEAD';
const show = (file) => execFileSync('git', ['show', \`\${ref}:\${file}\`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

for (const file of ['worker.js', 'package.json', 'README.md', '.github/oxidian-update.mjs']) {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, show(file));
}

/** JSON with comments and trailing commas, as Cloudflare may have rewritten it. */
function parseJsonc(text) {
	let out = '';
	for (let i = 0, str = false; i < text.length; i++) {
		const c = text[i];
		if (str) {
			out += c;
			if (c === '\\\\') out += text[++i] ?? '';
			else if (c === '"') str = false;
		} else if (c === '"') {
			str = true;
			out += c;
		} else if (c === '/' && text[i + 1] === '/') {
			while (i < text.length && text[i] !== '\\n') i++;
			out += '\\n';
		} else if (c === '/' && text[i + 1] === '*') {
			i = text.indexOf('*/', i + 2) + 1 || text.length;
		} else out += c;
	}
	return JSON.parse(out.replace(/,(\\s*[}\\]])/g, '$1'));
}

const upstream = parseJsonc(show('wrangler.jsonc'));
const mine = existsSync('wrangler.jsonc') ? parseJsonc(readFileSync('wrangler.jsonc', 'utf8')) : {};
const merged = { ...mine, ...upstream };
// Names and ids chosen at deploy (and anything Cloudflare added) stay this copy's own.
for (const key of ['name', 'account_id', 'routes', 'route', 'workers_dev', 'vars']) if (key in mine) merged[key] = mine[key];
merged.r2_buckets = (upstream.r2_buckets ?? []).map((b) => {
	const own = (mine.r2_buckets ?? []).find((x) => x.binding === b.binding);
	return own ? { ...b, bucket_name: own.bucket_name } : b;
});
// Tells the server which repository it deploys from, so Oxidian's "Check for updates" can run this workflow.
if (/^[\\w.-]+\\/[\\w.-]+$/.test(process.env.GITHUB_REPOSITORY ?? '')) merged.vars = { ...(merged.vars ?? {}), OXIDIAN_REPO: process.env.GITHUB_REPOSITORY };
writeFileSync('wrangler.jsonc', JSON.stringify(merged, null, '\\t') + '\\n');
console.log('Updated to Oxidian server', JSON.parse(readFileSync('package.json', 'utf8')).version);
`;
