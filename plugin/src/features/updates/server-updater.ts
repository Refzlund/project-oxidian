import { olderVersion } from '@oxidian/protocol'

/** The workflow every deployed copy of the server carries (see server/scripts/update-files.ts). */
export const UPDATE_WORKFLOW_FILE = 'update.yml'
export const UPDATE_WORKFLOW_NAME = 'Update Oxidian server'
export const SERVER_README = 'https://github.com/Refzlund/project-oxidian-server#readme'
const REPO = /^[\w.-]+\/[\w.-]+$/

export const isRepo = (s: string) => REPO.test(s.trim())
export const workflowPage = (repo: string) => `https://github.com/${repo}/actions/workflows/${UPDATE_WORKFLOW_FILE}`

export interface GithubReply {
	status: number
	json: unknown
}

export interface ServerUpdatePorts {
	/** The server's /api/health, or null when it can't be reached. */
	health(): Promise<{ version: string; repo?: string } | null>
	/** The newest published server version. */
	latest(): Promise<string>
	/** The GitHub token from Obsidian's keychain, or null. */
	token(): string | null
	/** The repository set in settings ("owner/name"), or ''. */
	savedRepo(): string
	/** Keeps a repository found through the token, so it needn't be looked for again. */
	rememberRepo(repo: string): void
	/** A request to api.github.com with the token; never throws for an HTTP status. */
	github(method: 'GET' | 'POST', path: string, body?: unknown): Promise<GithubReply>
	sleep(ms: number): Promise<void>
	now(): number
	/** What it's doing, for the settings line. */
	progress(text: string): void
}

export type ServerUpdateResult =
	| { kind: 'current'; version: string }
	| { kind: 'updated'; from: string; to: string }
	/** Started, but the server hadn't redeployed by the time it stopped watching. */
	| { kind: 'started'; from: string; latest: string; url: string }
	/** It can't run the workflow from here: the user runs it on GitHub. */
	| { kind: 'manual'; from: string; latest: string; url: string; reason: string }
	| { kind: 'failed'; message: string; url?: string }

export const WATCH_MS = 8 * 60_000
const POLL_MS = 15_000

/**
 * "Check for updates" for the sync server: when a newer server is out, runs the server repository's own
 * "Update Oxidian server" workflow with the user's GitHub token, then watches the server until it reports the
 * new version (Cloudflare redeploys on the workflow's push, usually within a few minutes). Without a token it
 * says where to run the workflow by hand.
 */
export async function updateServer(ports: ServerUpdatePorts): Promise<ServerUpdateResult> {
	const health = await ports.health()
	if (!health) return { kind: 'failed', message: "Couldn't reach your sync server." }
	let latest: string
	try {
		latest = await ports.latest()
	} catch (e) {
		return { kind: 'failed', message: `Couldn't look up the newest server: ${e instanceof Error ? e.message : String(e)}` }
	}
	const from = health.version
	if (!olderVersion(from, latest)) return { kind: 'current', version: from }

	// The one set here first: the token is the user's, so the server only names a repository when none is set.
	const known = isRepo(ports.savedRepo()) ? ports.savedRepo().trim() : health.repo && isRepo(health.repo) ? health.repo : null
	const token = ports.token()
	if (!token) {
		return {
			kind: 'manual',
			from,
			latest,
			url: known ? workflowPage(known) : SERVER_README,
			reason: known
				? `Run "${UPDATE_WORKFLOW_NAME}" on GitHub, or add a GitHub token below so this button runs it.`
				: `Run "${UPDATE_WORKFLOW_NAME}" in your copy of the server repository on GitHub, or add a GitHub token below so this button runs it.`
		}
	}

	ports.progress('Finding your server repository…')
	const repo = known ?? (await findRepo(ports))
	if (!repo) {
		return {
			kind: 'manual',
			from,
			latest,
			url: SERVER_README,
			reason: `The token doesn't show exactly one repository with the "${UPDATE_WORKFLOW_NAME}" workflow; enter your server repository below.`
		}
	}
	if (!known) ports.rememberRepo(repo)

	const info = await ports.github('GET', `/repos/${repo}`)
	if (info.status !== 200) return { kind: 'failed', message: denied(info.status, repo), url: workflowPage(repo) }
	const ref = (info.json as { default_branch?: string }).default_branch || 'main'
	ports.progress(`Starting "${UPDATE_WORKFLOW_NAME}" in ${repo}…`)
	const run = await ports.github('POST', `/repos/${repo}/actions/workflows/${UPDATE_WORKFLOW_FILE}/dispatches`, { ref })
	if (run.status !== 204 && run.status !== 200) return { kind: 'failed', message: denied(run.status, repo), url: workflowPage(repo) }

	const until = ports.now() + WATCH_MS
	while (ports.now() < until) {
		ports.progress(`Updating the server to ${latest}; Cloudflare redeploys it in a few minutes…`)
		await ports.sleep(POLL_MS)
		const now = await ports.health()
		if (now && now.version !== from) return { kind: 'updated', from, to: now.version }
	}
	return { kind: 'started', from, latest, url: workflowPage(repo) }
}

/** The repositories the token can see that carry the update workflow; only a single match is used. */
async function findRepo(ports: ServerUpdatePorts): Promise<string | null> {
	const list = await ports.github('GET', '/user/repos?per_page=100&sort=pushed')
	if (list.status !== 200 || !Array.isArray(list.json)) return null
	const names = (list.json as { full_name?: string }[]).map((r) => r.full_name ?? '').filter(isRepo).slice(0, 30)
	const found: string[] = []
	for (const name of names) {
		const wf = await ports.github('GET', `/repos/${name}/actions/workflows/${UPDATE_WORKFLOW_FILE}`)
		if (wf.status === 200 && (wf.json as { name?: string }).name === UPDATE_WORKFLOW_NAME) found.push(name)
	}
	return found.length === 1 ? found[0] : null
}

function denied(status: number, repo: string): string {
	if (status === 401) return 'GitHub refused the token (it may have expired).'
	if (status === 403 || status === 404)
		return `The token can't run workflows in ${repo}: give it access to that repository with "Actions: Read and write".`
	return `GitHub answered ${status}.`
}
