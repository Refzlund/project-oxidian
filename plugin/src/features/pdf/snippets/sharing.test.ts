import { describe, expect, test } from 'bun:test'
import type { PathSetting } from '@oxidian/protocol'
import { accountKey, isSharingRecords, planSharing, SnippetsSharing, type SharingConnection, type SharingRecords } from './sharing'

/** A folder marked Private. */
const hidden = (target: string): PathSetting => ({ kind: 'folder', target, level: 'hidden' })

describe('planSharing', () => {
	test('the first time, the folder is marked and remembered as marked by this', () => {
		expect(planSharing(undefined, 'Oxidian/Snippets', [])).toEqual({ unmark: null, mark: 'Oxidian/Snippets', record: { folder: 'Oxidian/Snippets', marked: true } })
	})

	test('a folder the person marked already is left as it is, and not claimed', () => {
		expect(planSharing(undefined, 'Oxidian/Snippets', [hidden('oxidian/snippets')])).toEqual({ unmark: null, mark: null, record: { folder: 'Oxidian/Snippets', marked: false } })
	})

	test('once per folder value: a folder handled before is never looked at again, even if the person shared it since', () => {
		expect(planSharing({ folder: 'Oxidian/Snippets', marked: true }, 'Oxidian/Snippets/', [])).toBeNull()
		expect(planSharing({ folder: 'Oxidian/Snippets', marked: false }, ' Oxidian/Snippets', [])).toBeNull()
	})

	test('a new folder setting moves the mark this set', () => {
		const plan = planSharing({ folder: 'Old', marked: true }, 'New', [hidden('Old')])
		expect(plan).toEqual({ unmark: 'Old', mark: 'New', record: { folder: 'New', marked: true } })
	})

	test('the old folder is unmarked only if this marked it and it still is', () => {
		// The person marked the old folder themselves.
		expect(planSharing({ folder: 'Old', marked: false }, 'New', [hidden('Old')])?.unmark).toBeNull()
		// The person shared it again since: nothing to take away.
		expect(planSharing({ folder: 'Old', marked: true }, 'New', [])?.unmark).toBeNull()
	})

	test('the vault’s root is never marked, but moving to it still takes this mark away', () => {
		expect(planSharing(undefined, '/', [])).toEqual({ unmark: null, mark: null, record: { folder: '', marked: false } })
		expect(planSharing({ folder: 'Old', marked: true }, '', [hidden('Old')])).toEqual({ unmark: 'Old', mark: null, record: { folder: '', marked: false } })
	})

	test('only folder marks count: a Private file of the same name is not the folder', () => {
		expect(planSharing(undefined, 'Snips', [{ kind: 'file', target: 'Snips', level: 'hidden' }])?.mark).toBe('Snips')
	})
})

describe('records', () => {
	test('one per person on a server’s vault', () => {
		expect(accountKey({ server: 'https://s', vault: 'v1', personId: 'p1' })).not.toBe(accountKey({ server: 'https://s', vault: 'v1', personId: 'p2' }))
	})

	test('saved data is checked when loaded', () => {
		expect(isSharingRecords({})).toBe(true)
		expect(isSharingRecords({ a: { folder: 'S', marked: true } })).toBe(true)
		expect(isSharingRecords(null)).toBe(false)
		expect(isSharingRecords([])).toBe(false)
		expect(isSharingRecords({ a: { folder: 'S' } })).toBe(false)
	})
})

/** Sync's side in memory: the person's marks, the calls made, and failures to come. */
function fakeServer(version: string | null = '0.1.31', marks: PathSetting[] = []) {
	const calls: string[] = []
	let failing = 0
	let gate: Promise<void> | null = null
	const connection: SharingConnection = {
		serverVersion: version,
		account: 'acct',
		pathSettings: async () => {
			calls.push('list')
			await gate
			return marks.map((m) => ({ ...m }))
		},
		setPathSetting: async (_kind, target, level) => {
			calls.push(`${level ? 'mark' : 'unmark'} ${target}`)
			if (failing > 0) {
				failing--
				throw new Error('offline')
			}
			marks = marks.filter((m) => m.target.toLowerCase() !== target.toLowerCase())
			if (level) marks.push(hidden(target))
		}
	}
	return {
		connection,
		calls,
		marks: () => marks,
		fail: (times: number) => (failing = times),
		hold: () => {
			let release = () => {}
			gate = new Promise((resolve) => (release = resolve))
			return () => {
				gate = null
				release()
			}
		}
	}
}

/** A keeper over a fake server, with records in memory. */
function keeper(server: ReturnType<typeof fakeServer> | null, folder = 'Oxidian/Snippets', saved: SharingRecords = {}) {
	const state = { folder, records: saved, logged: [] as string[], changed: 0 }
	const sharing = new SnippetsSharing({
		connection: () => server?.connection ?? null,
		folder: () => state.folder,
		records: () => state.records,
		remember: (records) => (state.records = records),
		marksChanged: () => state.changed++,
		log: (message, error) => state.logged.push(error ? `${message}: ${(error as Error).message}` : message)
	})
	return { sharing, state }
}

describe('SnippetsSharing', () => {
	test('marks the folder once, remembers it, and leaves other accounts’ records alone', async () => {
		const server = fakeServer()
		const { sharing, state } = keeper(server, 'Oxidian/Snippets', { other: { folder: 'X', marked: true } })
		await sharing.sync()
		expect(server.calls).toEqual(['list', 'mark Oxidian/Snippets'])
		expect(state.records).toEqual({ other: { folder: 'X', marked: true }, acct: { folder: 'Oxidian/Snippets', marked: true } })
		expect(state.changed).toBe(1)

		// Every later sync change: the server isn't asked again.
		await sharing.sync()
		expect(server.calls).toHaveLength(2)
	})

	test('the person’s own change afterwards is kept: shared again, it stays shared', async () => {
		const server = fakeServer()
		const { sharing } = keeper(server)
		await sharing.sync()
		await server.connection.setPathSetting('folder', 'Oxidian/Snippets', null)
		await sharing.sync()
		expect(server.marks()).toEqual([])
	})

	test('a new folder setting moves the mark', async () => {
		const server = fakeServer()
		const { sharing, state } = keeper(server, 'Old')
		await sharing.sync()
		state.folder = 'New'
		await sharing.sync()
		expect(server.marks()).toEqual([hidden('New')])
		expect(state.records.acct).toEqual({ folder: 'New', marked: true })
	})

	test('a folder the person had marked themselves stays marked when the setting moves on', async () => {
		const server = fakeServer('0.1.31', [hidden('Old')])
		const { sharing, state } = keeper(server, 'Old')
		await sharing.sync()
		expect(state.records.acct).toEqual({ folder: 'Old', marked: false })
		state.folder = 'New'
		await sharing.sync()
		expect(server.marks().map((m) => m.target).sort()).toEqual(['New', 'Old'])
	})

	test('nothing while sync isn’t connected, or before the server has said its release', async () => {
		const offline = keeper(null)
		await offline.sharing.sync()
		expect(offline.state.records).toEqual({})

		const server = fakeServer(null)
		const { sharing } = keeper(server)
		await sharing.sync()
		expect(server.calls).toEqual([])
	})

	test('a server without Private folders is skipped quietly, said once', async () => {
		const server = fakeServer('0.1.22')
		const { sharing, state } = keeper(server)
		await sharing.sync()
		await sharing.sync()
		expect(server.calls).toEqual([])
		expect(state.records).toEqual({})
		expect(state.logged).toHaveLength(1)
	})

	test('a failure is logged, nothing is remembered, and the next change tries again', async () => {
		const server = fakeServer()
		const { sharing, state } = keeper(server)
		server.fail(1)
		await sharing.sync()
		expect(state.records).toEqual({})
		expect(state.logged).toEqual(['the snippets folder could not be made Private (tried again on the next change): offline'])
		await sharing.sync()
		expect(server.marks()).toEqual([hidden('Oxidian/Snippets')])
		expect(state.records.acct).toEqual({ folder: 'Oxidian/Snippets', marked: true })
	})

	test('a move that failed half-way is finished next time, without taking away a mark it didn’t set', async () => {
		const server = fakeServer()
		const { sharing, state } = keeper(server, 'Old')
		await sharing.sync()
		state.folder = 'New'
		// The old mark goes; marking the new one fails.
		const original = server.connection.setPathSetting
		server.connection.setPathSetting = async (kind, target, level) => {
			if (level) throw new Error('offline')
			return original(kind, target, level)
		}
		await sharing.sync()
		expect(server.marks()).toEqual([])
		expect(state.records.acct).toEqual({ folder: 'Old', marked: true })
		server.connection.setPathSetting = original
		await sharing.sync()
		expect(server.marks()).toEqual([hidden('New')])
		expect(state.records.acct).toEqual({ folder: 'New', marked: true })
	})

	test('one run at a time: changes during a run are looked at once it’s done', async () => {
		const server = fakeServer()
		const { sharing, state } = keeper(server, 'Old')
		const release = server.hold()
		const first = sharing.sync()
		state.folder = 'New'
		void sharing.sync()
		void sharing.sync()
		release()
		await first
		// The run queued behind it starts by itself, once.
		await new Promise((resolve) => setTimeout(resolve, 10))
		expect(server.calls.filter((c) => c === 'list')).toHaveLength(2)
		expect(server.calls.filter((c) => c.startsWith('mark') || c.startsWith('unmark'))).toEqual(['mark Old', 'unmark Old', 'mark New'])
		expect(server.marks()).toEqual([hidden('New')])
	})
})
