import { olderVersion, SERVER_REPO } from '@oxidian/protocol'

/**
 * The workflow each deployed copy of the server runs (see server/scripts/update-files.ts).
 * → GOTCHA: Cloudflare's Deploy button can leave `.github/workflows/` out of the copy it makes (its GitHub app may
 * not write workflow files), so a copy may have no workflow at all; `updateServer` adds it with the token.
 */
export const UPDATE_WORKFLOW_FILE = 'update.yml'
export const UPDATE_WORKFLOW_PATH = `.github/workflows/${UPDATE_WORKFLOW_FILE}`
export const UPDATE_WORKFLOW_NAME = 'Update Oxidian server'
/**
 * A file deployed copies carry, workflow or not, so a copy without the workflow can still be found. Checked on one
 * Deploy-button copy (2026-12-11): it had this file and no `.github/workflows/`.
 */
const COPY_MARKER = '.github/oxidian-update.mjs'
export const SERVER_README = `https://github.com/${SERVER_REPO}#readme`
/** Where a copy gets its workflow from: the public release it updates from. */
export const WORKFLOW_SOURCE = `https://raw.githubusercontent.com/${SERVER_REPO}/next/${UPDATE_WORKFLOW_PATH}`
const REPO = /^[\w.-]+\/[\w.-]+$/

export const isRepo = (s: string) => REPO.test(s.trim())

/**
 * @description Whether `s` can name the user's OWN server repository: a well-formed "owner/name" that isn't the
 * public release repository. The release repository carries the same workflow, so a search or a pasted link can land
 * on it; updates run there would update nothing of the user's.
 */
export const isOwnRepo = (s: string | undefined) => !!s && isRepo(s) && s.trim().toLowerCase() !== SERVER_REPO.toLowerCase()

export const workflowPage = (repo: string) => `https://github.com/${repo}/actions/workflows/${UPDATE_WORKFLOW_FILE}`

/** GitHub's "new file" page in `repo`, filled in with the workflow, for adding it by hand. */
export const addWorkflowPage = (repo: string, branch: string, text: string) =>
	`https://github.com/${repo}/new/${encodeURIComponent(branch)}?filename=${encodeURIComponent(UPDATE_WORKFLOW_PATH)}&value=${encodeURIComponent(text)}`

export interface GithubReply {
	status: number
	json: unknown
}

export interface ServerUpdatePorts {
	/** The server's /api/health, or null when it can't be reached. */
	health(): Promise<{ version: string; repo?: string } | null>
	/** The newest published server version. */
	latest(): Promise<string>
	/** The newest release's update workflow (the text of update.yml), for a copy that lacks it. */
	workflowSource(): Promise<string>
	/** The GitHub token from Obsidian's keychain, or null. */
	token(): string | null
	/** The repository set in settings ("owner/name"), or ''. */
	savedRepo(): string
	/** Keeps a repository found through the token, so it needn't be looked for again. */
	rememberRepo(repo: string): void
	/** A request to api.github.com with the token; never throws for an HTTP status. */
	github(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<GithubReply>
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
	// The public release repository never counts, wherever it came from (an earlier search could have kept it).
	const saved = ports.savedRepo()
	const known = isOwnRepo(saved) ? saved.trim() : isOwnRepo(health.repo) ? health.repo!.trim() : null
	const token = ports.token()
	if (!token) {
		return {
			kind: 'manual',
			from,
			latest,
			url: known ? workflowPage(known) : SERVER_README,
			reason: known
				? `Run "${UPDATE_WORKFLOW_NAME}" on GitHub (if the page says there is no such workflow, the server README says how to add it), or add a GitHub token below so this button runs it.`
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
			reason: `The token doesn't show exactly one copy of the Oxidian server; enter your server repository below.`
		}
	}
	if (!known) ports.rememberRepo(repo)

	const info = await ports.github('GET', `/repos/${repo}`)
	if (info.status !== 200) return { kind: 'failed', message: denied(info.status, repo), url: workflowPage(repo) }
	const ref = (info.json as { default_branch?: string }).default_branch || 'main'

	const workflow = await ensureWorkflow(ports, repo, ref)
	if (typeof workflow === 'object') return workflow

	ports.progress(`Starting "${UPDATE_WORKFLOW_NAME}" in ${repo}…`)
	const run = await dispatch(ports, repo, ref, workflow === 'added')
	if (run.status === 404 && workflow === 'added') {
		return {
			kind: 'failed',
			message: `Added the workflow "${UPDATE_WORKFLOW_NAME}" to ${repo}, but GitHub hasn't listed it yet; press "Check now" again in a minute.`,
			url: workflowPage(repo)
		}
	}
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

/**
 * @description The copies of the server the token can see: repositories with the update workflow or the file every
 * copy carries, never the public release repository. Only a single match is used.
 * @returns The one copy, or null when there are none or several.
 */
async function findRepo(ports: ServerUpdatePorts): Promise<string | null> {
	const list = await ports.github('GET', '/user/repos?per_page=100&sort=pushed')
	if (list.status !== 200 || !Array.isArray(list.json)) return null
	const names = (list.json as { full_name?: string }[]).map((r) => r.full_name ?? '').filter(isOwnRepo).slice(0, 30)
	const found: string[] = []
	for (const name of names) {
		const wf = await ports.github('GET', `/repos/${name}/actions/workflows/${UPDATE_WORKFLOW_FILE}`)
		const hasWorkflow = wf.status === 200 && (wf.json as { name?: string }).name === UPDATE_WORKFLOW_NAME
		if (hasWorkflow || (await ports.github('GET', `/repos/${name}/contents/${COPY_MARKER}`)).status === 200) found.push(name)
	}
	return found.length === 1 ? found[0] : null
}

/**
 * @description Adds the update workflow to `repo` when it has none, from the newest release, so the update can run
 * (and the 6-hourly schedule starts). Commits to `ref`, which also makes Cloudflare redeploy the unchanged server.
 * @returns 'present' or 'added'; otherwise the result to report, with a page where the user can act.
 */
async function ensureWorkflow(ports: ServerUpdatePorts, repo: string, ref: string): Promise<'present' | 'added' | ServerUpdateResult> {
	const wf = await ports.github('GET', `/repos/${repo}/actions/workflows/${UPDATE_WORKFLOW_FILE}`)
	if (wf.status === 200) return 'present'
	if (wf.status !== 404) return { kind: 'failed', message: denied(wf.status, repo), url: workflowPage(repo) }

	ports.progress(`Adding the workflow "${UPDATE_WORKFLOW_NAME}" to ${repo}…`)
	let text: string
	try {
		text = await ports.workflowSource()
	} catch (e) {
		return { kind: 'failed', message: `Couldn't read the update workflow: ${e instanceof Error ? e.message : String(e)}` }
	}
	const put = await ports.github('PUT', `/repos/${repo}/contents/${UPDATE_WORKFLOW_PATH}`, {
		message: `Add the workflow "${UPDATE_WORKFLOW_NAME}"`,
		content: base64(text),
		branch: ref
	})
	if (put.status === 200 || put.status === 201) return 'added'
	// 422 without a `sha`: the file is already there, so GitHub's workflow list missed it (Actions off, most likely).
	if (put.status === 422) {
		return {
			kind: 'failed',
			message: `${repo} has ${UPDATE_WORKFLOW_PATH}, but GitHub doesn't list it as a workflow: turn Actions on for the repository (Settings → Actions, opened).`,
			url: `https://github.com/${repo}/settings/actions`
		}
	}
	return {
		kind: 'failed',
		message:
			put.status === 401
				? 'GitHub refused the token (it may have expired).'
				: `${repo} has no "${UPDATE_WORKFLOW_NAME}" workflow, and the token can't add it: give it "Contents: Read and write" and "Workflows: Read and write" too, or add the file on GitHub (opened).`,
		url: addWorkflowPage(repo, ref, text)
	}
}

/** GitHub can answer 404 for a workflow added a moment ago, so with `justAdded` a 404 is retried a few times. */
async function dispatch(ports: ServerUpdatePorts, repo: string, ref: string, justAdded: boolean): Promise<GithubReply> {
	const path = `/repos/${repo}/actions/workflows/${UPDATE_WORKFLOW_FILE}/dispatches`
	let run = await ports.github('POST', path, { ref })
	for (let attempt = 0; justAdded && run.status === 404 && attempt < DISPATCH_RETRIES; attempt++) {
		await ports.sleep(DISPATCH_RETRY_MS)
		run = await ports.github('POST', path, { ref })
	}
	return run
}
const DISPATCH_RETRIES = 4
const DISPATCH_RETRY_MS = 3_000

/** Base64 of the UTF-8 bytes (the workflow has non-ASCII text; `btoa` alone takes only Latin-1). */
function base64(text: string): string {
	let binary = ''
	for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte)
	return btoa(binary)
}

function denied(status: number, repo: string): string {
	if (status === 401) return 'GitHub refused the token (it may have expired).'
	if (status === 403 || status === 404)
		return `The token can't run workflows in ${repo}: give it access to that repository with "Actions: Read and write".`
	return `GitHub answered ${status}.`
}
