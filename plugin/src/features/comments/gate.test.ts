import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { buildAtLeast, type FileBuilds } from '@oxidian/protocol'
import { BuildGate, COMMENTS_MIN_BUILD, gateReason, NOT_DOWNLOADED, OLD_SERVER, syncBuilds, UNREGISTERED } from './gate'

/** The last release whose devices don't keep comments: every device on it reports this build. */
const LAST_WITHOUT_COMMENTS = '0.1.0'

test('the minimum build is newer than every release without comments', () => {
	// Equal to it, every old device would count as up to date and the gate would be open by construction.
	expect(buildAtLeast(LAST_WITHOUT_COMMENTS, COMMENTS_MIN_BUILD)).toBe(false)
})

test('once manifest.json is bumped for a release, that release is at least the minimum build', async () => {
	const { version } = (await Bun.file(join(import.meta.dir, '../../../manifest.json')).json()) as { version: string }
	// Still the last release's version: not bumped for the next release yet (release.ts refuses to publish it
	// again), so there is nothing to compare. Any newer version is the one about to ship, and its own devices
	// must count as up to date: a release older than the minimum would refuse every comment on every device.
	if (!buildAtLeast(LAST_WITHOUT_COMMENTS, version)) expect(buildAtLeast(version, COMMENTS_MIN_BUILD)).toBe(true)
	expect(buildAtLeast(version, LAST_WITHOUT_COMMENTS)).toBe(true)
})

test("the message names how many devices haven't updated", () => {
	expect(gateReason(null)).toBeNull()
	expect(gateReason({ devices: 3, behind: 0 })).toBeNull()
	expect(gateReason({ devices: 3, behind: 1 })).toBe('Waiting for 1 device to update')
	expect(gateReason({ devices: 3, behind: 2 })).toBe('Waiting for 2 devices to update')
})

test('without sync, or for a file sync has never seen, there is nobody to wait for', async () => {
	expect(new BuildGate(null).reason('a.md')).toBeNull()
	const gate = new BuildGate({ synced: () => false, builds: () => Promise.reject(new Error('never asked')) })
	await gate.check('a.md')
	expect(gate.reason('a.md')).toBeNull()
})

test('a synced file waits for the first answer, then follows it; a fresh answer is not asked again', async () => {
	let answer: FileBuilds = { devices: 2, behind: 1 }
	let asked = 0
	let now = 0
	const gate = new BuildGate({ synced: () => true, builds: async () => (asked++, answer) }, () => now)
	expect(gate.reason('a.md')).toMatch(/^Checking/)

	await Promise.all([gate.check('a.md'), gate.check('a.md')])
	expect(asked).toBe(1)
	expect(gate.reason('a.md')).toBe('Waiting for 1 device to update')

	answer = { devices: 2, behind: 0 }
	await gate.check('a.md')
	expect(asked).toBe(1)
	now = 10 * 60 * 1000
	await gate.check('a.md')
	expect(gate.reason('a.md')).toBeNull()
})

test('an unreachable server keeps a known answer, and refuses when there is none', async () => {
	let fail = false
	let now = 0
	const gate = new BuildGate({ synced: () => true, builds: async () => {
		if (fail) throw new Error('offline')
		return { devices: 1, behind: 0 }
	} }, () => now)
	const warn = console.warn
	console.warn = () => {}
	try {
		fail = true
		await gate.check('b.md')
		expect(gate.reason('b.md')).toMatch(/^Can't reach/)

		fail = false
		await gate.check('b.md')
		expect(gate.reason('b.md')).toBeNull()

		fail = true
		now = 10 * 60 * 1000
		await gate.check('b.md')
		expect(gate.reason('b.md')).toBeNull()
	} finally {
		console.warn = warn
	}
})

test('a file sync hasn’t registered yet waits, then is asked about once sync has it', async () => {
	let registered = false
	let asked = 0
	const gate = new BuildGate(
		{ synced: () => registered, pending: () => !registered, builds: async () => (asked++, { devices: 2, behind: 0 }) },
		Date.now,
		5
	)
	expect(gate.reason('new.md')).toBe(UNREGISTERED)
	await gate.check('new.md')
	expect(asked).toBe(0)
	expect(gate.reason('new.md')).toBe(UNREGISTERED)

	registered = true
	await new Promise((resolve) => setTimeout(resolve, 30))
	expect(asked).toBe(1)
	expect(gate.reason('new.md')).toBeNull()
	gate.dispose()
})

test('a file sync leaves out (not pending) has nobody to wait for', () => {
	const gate = new BuildGate({ synced: () => false, pending: () => false, builds: () => Promise.reject(new Error('never asked')) })
	expect(gate.reason('Excluded/a.md')).toBeNull()
})

test("a note in a git repository or a per-device folder isn't waited for: sync's own rule decides, not a copy of it", async () => {
	const { willSync } = await import('@oxidian/sync-client')
	const { deviceFilesOf } = await import('@oxidian/paths')
	const scope = { configDir: '.obsidian', exclusions: [], gitRepos: ['Code/tool'], deviceFiles: deviceFilesOf('.obsidian', ['Private']) }
	const engine = {
		fileIdOf: () => null,
		placeholderOf: () => null,
		willSync: (path: string) => willSync(scope, path),
		api: { fileBuilds: () => Promise.reject(new Error('never asked')) }
	}
	const gate = new BuildGate(syncBuilds(() => engine, () => null), Date.now, 5)
	for (const path of ['Code/tool/README.md', 'Private/diary.md']) {
		await gate.check(path)
		expect(gate.reason(path)).toBeNull()
	}
	// A note sync will send still waits for sync to register it.
	await gate.check('Notes/new.md')
	expect(gate.reason('Notes/new.md')).toBe(UNREGISTERED)
	gate.dispose()
	// Without sync, nothing waits.
	expect(new BuildGate(syncBuilds(() => null, () => null)).reason('Notes/new.md')).toBeNull()
})

test('a file still only sync’s placeholder here (opened offline) refuses in every host, until it is downloaded (mutant: placeholders not asked)', async () => {
	let placeholder: { size: number } | null = { size: 40 }
	let asked = 0
	const engine = {
		fileIdOf: () => 'f1',
		willSync: () => true,
		placeholderOf: () => placeholder,
		api: { fileBuilds: async () => (asked++, { devices: 2, behind: 0 }) }
	}
	const gate = new BuildGate(syncBuilds(() => engine, () => null), Date.now, 5)
	expect(gate.reason('Lib/Board.md')).toBe(NOT_DOWNLOADED)
	await gate.check('Lib/Board.md')
	// Nothing to ask the server for while the file isn't here.
	expect(asked).toBe(0)
	expect(gate.reason('Lib/Board.md')).toBe(NOT_DOWNLOADED)

	// Sync downloads it (back online): the next look asks the server, and the gate follows its answer.
	placeholder = null
	await new Promise((resolve) => setTimeout(resolve, 30))
	expect(asked).toBe(1)
	expect(gate.reason('Lib/Board.md')).toBeNull()
	gate.dispose()
})

test('a sync server older than 0.1.32 is named as the reason, and never asked (it has no answer to give)', async () => {
	let asked = 0
	let serverVersion: string | null = '0.1.31'
	const engine = {
		fileIdOf: () => 'f1',
		willSync: () => true,
		placeholderOf: () => null,
		get serverVersion() {
			return serverVersion
		},
		api: { fileBuilds: async () => (asked++, { devices: 1, behind: 0 }) }
	}
	const gate = new BuildGate(syncBuilds(() => engine, () => null))
	await gate.check('a.md')
	expect(gate.reason('a.md')).toBe(OLD_SERVER)
	expect(OLD_SERVER).toContain('needs an update')
	expect(asked).toBe(0)

	// Before connecting, the version isn't known: not called old; once the server is new enough, it's asked.
	serverVersion = null
	expect(gate.reason('a.md')).not.toBe(OLD_SERVER)
	serverVersion = '0.1.32'
	await gate.check('a.md')
	expect(asked).toBe(1)
	expect(gate.reason('a.md')).toBeNull()
})
