import { describe, expect, test } from 'bun:test'
import { SERVER_REPO } from '@oxidian/protocol'
import { updateServer, WATCH_MS, type GithubReply, type ServerUpdatePorts } from './server-updater'

/** Non-ASCII on purpose: the upload must encode UTF-8, not Latin-1. */
const WORKFLOW_TEXT = 'name: Update Oxidian server # Actions → Run\n'

interface Fake {
	ports: ServerUpdatePorts
	calls: string[]
	remembered: string[]
	versions: string[]
}

/** A server at 0.1.10 whose health turns to `after` once the workflow ran and `deployAfter` polls passed. */
function fake(o: {
	latest?: string
	repo?: string
	saved?: string
	token?: string | null
	deployAfter?: number
	after?: string
	routes?: Record<string, GithubReply>
	/** Replies given in turn before falling back to `routes`. */
	sequence?: Record<string, GithubReply[]>
}): Fake {
	const calls: string[] = []
	const remembered: string[] = []
	const versions: string[] = []
	let dispatched = false
	let polls = 0
	let clock = 0
	const routes: Record<string, GithubReply> = {
		'GET /repos/me/srv': { status: 200, json: { default_branch: 'main' } },
		'GET /repos/me/srv/actions/workflows/update.yml': { status: 200, json: { name: 'Update Oxidian server' } },
		'POST /repos/me/srv/actions/workflows/update.yml/dispatches': { status: 204, json: null },
		...o.routes
	}
	const ports: ServerUpdatePorts = {
		health: async () => {
			if (dispatched) polls++
			const v = dispatched && polls > (o.deployAfter ?? 2) ? (o.after ?? '0.1.16') : '0.1.10'
			versions.push(v)
			return { version: v, ...(o.repo ? { repo: o.repo } : {}) }
		},
		latest: async () => o.latest ?? '0.1.16',
		workflowSource: async () => WORKFLOW_TEXT,
		token: () => (o.token === undefined ? 'ghp_x' : o.token),
		savedRepo: () => o.saved ?? '',
		rememberRepo: (r) => remembered.push(r),
		github: async (method, path, body) => {
			calls.push(`${method} ${path}${body ? ' ' + JSON.stringify(body) : ''}`)
			const queued = o.sequence?.[`${method} ${path}`]
			const reply = queued?.length ? queued.shift()! : (routes[`${method} ${path}`] ?? { status: 404, json: null })
			if (method === 'POST' && path.endsWith('/dispatches') && reply.status === 204) dispatched = true
			return reply
		},
		sleep: async (ms) => void (clock += ms),
		now: () => clock,
		progress: () => {}
	}
	return { ports, calls, remembered, versions }
}

describe('server "Check for updates"', () => {
	test('a server on the newest version: nothing is run', async () => {
		const f = fake({ latest: '0.1.10', repo: 'me/srv' })
		expect(await updateServer(f.ports)).toEqual({ kind: 'current', version: '0.1.10' })
		expect(f.calls).toEqual([])
	})

	test('a newer server: runs the workflow on the default branch, then waits for the new version', async () => {
		const f = fake({ repo: 'me/srv' })
		expect(await updateServer(f.ports)).toEqual({ kind: 'updated', from: '0.1.10', to: '0.1.16' })
		expect(f.calls).toEqual([
			'GET /repos/me/srv',
			'GET /repos/me/srv/actions/workflows/update.yml',
			'POST /repos/me/srv/actions/workflows/update.yml/dispatches {"ref":"main"}'
		])
	})

	test('without a token it points at the workflow page instead', async () => {
		const f = fake({ repo: 'me/srv', token: null })
		const r = await updateServer(f.ports)
		expect(r.kind).toBe('manual')
		expect(r.kind === 'manual' && r.url).toBe('https://github.com/me/srv/actions/workflows/update.yml')
		expect(f.calls).toEqual([])
	})

	test('a server that does not know its repository: the one repository with the workflow is found and kept', async () => {
		const f = fake({
			routes: {
				'GET /user/repos?per_page=100&sort=pushed': { status: 200, json: [{ full_name: 'me/notes' }, { full_name: 'me/srv' }] },
				'GET /repos/me/srv/actions/workflows/update.yml': { status: 200, json: { name: 'Update Oxidian server' } },
				'GET /repos/me/notes/actions/workflows/update.yml': { status: 200, json: { name: 'Something else' } }
			}
		})
		expect((await updateServer(f.ports)).kind).toBe('updated')
		expect(f.remembered).toEqual(['me/srv'])
	})

	test('two candidate repositories: it asks for the repository rather than guess', async () => {
		const wf = { status: 200, json: { name: 'Update Oxidian server' } }
		const f = fake({
			routes: {
				'GET /user/repos?per_page=100&sort=pushed': { status: 200, json: [{ full_name: 'me/a' }, { full_name: 'me/b' }] },
				'GET /repos/me/a/actions/workflows/update.yml': wf,
				'GET /repos/me/b/actions/workflows/update.yml': wf
			}
		})
		const r = await updateServer(f.ports)
		expect(r.kind).toBe('manual')
		expect(f.calls.some((c) => c.includes('dispatches'))).toBe(false)
	})

	test('a repository set in settings is used when the server has none', async () => {
		const f = fake({ saved: 'me/srv' })
		expect((await updateServer(f.ports)).kind).toBe('updated')
		expect(f.calls[0]).toBe('GET /repos/me/srv')
		expect(f.remembered).toEqual([])
	})

	test('the repository set in settings wins over the one the server names', async () => {
		const f = fake({ saved: 'me/srv', repo: 'someone/else' })
		expect((await updateServer(f.ports)).kind).toBe('updated')
		expect(f.calls.every((c) => !c.includes('someone/else'))).toBe(true)
	})

	test('a token without the permission: says which one is missing, and dispatches nothing more', async () => {
		const f = fake({ repo: 'me/srv', routes: { 'POST /repos/me/srv/actions/workflows/update.yml/dispatches': { status: 403, json: null } } })
		const r = await updateServer(f.ports)
		expect(r.kind).toBe('failed')
		expect(r.kind === 'failed' && r.message).toContain('Actions: Read and write')
	})

	test('a redeploy slower than the watch: reported as started, with where to follow it', async () => {
		const f = fake({ repo: 'me/srv', deployAfter: 10_000 })
		const r = await updateServer(f.ports)
		expect(r.kind).toBe('started')
		expect(f.versions.length).toBeLessThanOrEqual(WATCH_MS / 15_000 + 2)
	})

	test('the public release repository saved in settings is ignored; the server-named copy is used', async () => {
		const f = fake({ saved: SERVER_REPO, repo: 'me/srv' })
		expect((await updateServer(f.ports)).kind).toBe('updated')
		expect(f.calls.some((c) => c.includes(SERVER_REPO))).toBe(false)
		expect(f.calls[0]).toBe('GET /repos/me/srv')
	})

	test('a server naming the public release repository: it is ignored and the copy is searched for', async () => {
		const f = fake({
			repo: SERVER_REPO,
			routes: { 'GET /user/repos?per_page=100&sort=pushed': { status: 200, json: [{ full_name: 'me/srv' }] } }
		})
		expect((await updateServer(f.ports)).kind).toBe('updated')
		expect(f.remembered).toEqual(['me/srv'])
		expect(f.calls.some((c) => c.includes(SERVER_REPO))).toBe(false)
	})

	test('the search skips the public release repository and finds a copy without the workflow by its marker file', async () => {
		const wf = { status: 200, json: { name: 'Update Oxidian server' } }
		const f = fake({
			routes: {
				'GET /user/repos?per_page=100&sort=pushed': { status: 200, json: [{ full_name: SERVER_REPO }, { full_name: 'me/notes' }, { full_name: 'me/copy' }] },
				[`GET /repos/${SERVER_REPO}/actions/workflows/update.yml`]: wf,
				'GET /repos/me/copy/contents/.github/oxidian-update.mjs': { status: 200, json: {} },
				'GET /repos/me/copy': { status: 200, json: { default_branch: 'main' } },
				'GET /repos/me/copy/actions/workflows/update.yml': wf,
				'POST /repos/me/copy/actions/workflows/update.yml/dispatches': { status: 204, json: null }
			},
			// The search's look finds no workflow, so only the marker file can identify the copy.
			sequence: { 'GET /repos/me/copy/actions/workflows/update.yml': [{ status: 404, json: null }] }
		})
		expect((await updateServer(f.ports)).kind).toBe('updated')
		expect(f.remembered).toEqual(['me/copy'])
		expect(f.calls).toContain('GET /repos/me/copy/contents/.github/oxidian-update.mjs')
		expect(f.calls.some((c) => c.includes(SERVER_REPO))).toBe(false)
	})

	test('a workflow just added that GitHub still does not list: says to try again, not that the token lacks Actions', async () => {
		const f = fake({
			repo: 'me/srv',
			routes: {
				'GET /repos/me/srv/actions/workflows/update.yml': { status: 404, json: null },
				'PUT /repos/me/srv/contents/.github/workflows/update.yml': { status: 201, json: {} },
				'POST /repos/me/srv/actions/workflows/update.yml/dispatches': { status: 404, json: null }
			}
		})
		const r = await updateServer(f.ports)
		expect(r.kind === 'failed' && r.message).toContain('again in a minute')
		expect(f.calls.filter((c) => c.includes('/dispatches'))).toHaveLength(5)
	})

	test('a refused dispatch of a workflow that was already there is not retried', async () => {
		const f = fake({ repo: 'me/srv', routes: { 'POST /repos/me/srv/actions/workflows/update.yml/dispatches': { status: 404, json: null } } })
		const r = await updateServer(f.ports)
		expect(r.kind === 'failed' && r.message).toContain('Actions: Read and write')
		expect(f.calls.filter((c) => c.includes('/dispatches'))).toHaveLength(1)
	})

	test('the file exists but GitHub lists no workflow (422 on adding it): says to turn Actions on', async () => {
		const f = fake({
			repo: 'me/srv',
			routes: {
				'GET /repos/me/srv/actions/workflows/update.yml': { status: 404, json: null },
				'PUT /repos/me/srv/contents/.github/workflows/update.yml': { status: 422, json: null }
			}
		})
		const r = await updateServer(f.ports)
		expect(r.kind === 'failed' && r.url).toBe('https://github.com/me/srv/settings/actions')
		expect(f.calls.some((c) => c.includes('/dispatches'))).toBe(false)
	})

	test('a copy without the workflow: it is added on the default branch (UTF-8), then run once GitHub knows it', async () => {
		const f = fake({
			repo: 'me/srv',
			routes: {
				'GET /repos/me/srv': { status: 200, json: { default_branch: 'trunk' } },
				'GET /repos/me/srv/actions/workflows/update.yml': { status: 404, json: null },
				'PUT /repos/me/srv/contents/.github/workflows/update.yml': { status: 201, json: {} },
				'POST /repos/me/srv/actions/workflows/update.yml/dispatches': { status: 204, json: null }
			},
			sequence: { 'POST /repos/me/srv/actions/workflows/update.yml/dispatches': [{ status: 404, json: null }] }
		})
		expect((await updateServer(f.ports)).kind).toBe('updated')
		const put = f.calls.find((c) => c.startsWith('PUT '))!
		const body = JSON.parse(put.slice(put.indexOf('{'))) as { content: string; branch: string }
		expect(body.branch).toBe('trunk')
		expect(Buffer.from(body.content, 'base64').toString('utf8')).toBe(WORKFLOW_TEXT)
		expect(f.calls.filter((c) => c.includes('/dispatches'))).toHaveLength(2)
	})

	test('a copy without the workflow and a token that may not add it: fails, opening a filled-in new-file page', async () => {
		const f = fake({
			repo: 'me/srv',
			routes: {
				'GET /repos/me/srv/actions/workflows/update.yml': { status: 404, json: null },
				'PUT /repos/me/srv/contents/.github/workflows/update.yml': { status: 403, json: null }
			}
		})
		const r = await updateServer(f.ports)
		expect(r.kind).toBe('failed')
		expect(r.kind === 'failed' && r.message).toContain('Workflows: Read and write')
		const url = new URL(r.kind === 'failed' ? r.url! : '')
		expect(url.pathname).toBe('/me/srv/new/main')
		expect(url.searchParams.get('filename')).toBe('.github/workflows/update.yml')
		expect(url.searchParams.get('value')).toBe(WORKFLOW_TEXT)
		expect(f.calls.some((c) => c.includes('/dispatches'))).toBe(false)
	})

	test('an unreachable server or GitHub: a plain failure', async () => {
		const f = fake({ repo: 'me/srv' })
		expect((await updateServer({ ...f.ports, health: async () => null })).kind).toBe('failed')
		expect((await updateServer({ ...f.ports, latest: async () => Promise.reject(new Error('offline')) })).kind).toBe('failed')
	})
})
