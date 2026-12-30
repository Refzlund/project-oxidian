import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'
import { phoneAdapter, type PhoneDisk } from '../../testing/phone-adapter'
import { until } from '../../../../server/tests/harness'

/*
	The updater wired to Obsidian (`Updates`), on a phone: where it writes, whose turn it takes on a device that syncs,
	and how Oxidian reloads. What it installs and when is `updater.test.ts`.
*/

const MAIN = 'module.exports = class extends Plugin {};'.padEnd(200, ' ')
const release: Record<string, string> = {
	'main.js': MAIN,
	'manifest.json': JSON.stringify({ id: 'project-oxidian', version: '0.2.0' }),
	'styles.css': '.new{}'
}
const notices: string[] = []
/** What was asked of GitHub, the list of releases left out. */
const downloads: string[] = []
mock.module('obsidian', () => ({
	...obsidianStandIns,
	apiVersion: '1.15.1',
	Platform: { isDesktopApp: false, isMobile: true },
	Notice: class {
		constructor(text: string) {
			notices.push(text)
		}
	},
	requestUrl: async ({ url }: { url: string }) =>
		url.startsWith('https://api.github.com/')
			? { json: { tag_name: '0.2.0', assets: Object.keys(release).map((name) => ({ name, browser_download_url: `https://dl/${name}` })) } }
			: (downloads.push(url.replace('https://dl/', '')), { text: release[url.replace('https://dl/', '')] })
}))
const { Updates } = await import('./index')

const DIR = '.obsidian/plugins/project-oxidian'
/** What is due once the person has waited for a while. */
const laters: (() => void)[] = []
const before = (globalThis as { window?: unknown }).window
beforeEach(() => {
	notices.length = 0
	downloads.length = 0
	laters.length = 0
	;(globalThis as { window?: unknown }).window = { setTimeout: (run: () => void, ms: number) => (ms === 30_000 ? void laters.push(run) : globalThis.setTimeout(run, ms)) }
})
afterEach(() => {
	;(globalThis as { window?: unknown }).window = before
})

/** Oxidian 0.1.0 on a phone. `starts`: what Obsidian answers when asked to start it again; `sync`: its sync feature. */
function phone({ starts = async () => true, sync = null }: { starts?: () => Promise<boolean>; sync?: unknown } = {}) {
	const disk: PhoneDisk = new Map([['main.js', 'old code'], ['manifest.json', '{"id":"project-oxidian","version":"0.1.0"}'], ['data.json', '{"mine":true}']].map(([name, text]) => [`${DIR}/${name}`, { bytes: new TextEncoder().encode(text), mtime: 1 }]))
	const log: string[] = []
	const { app } = phoneAdapter(disk, (what) => void log.push(what))
	const plugins = {
		// As Obsidian 1.15.1: the manifest of a plugin it knows stays as it is, until that one is read by itself.
		manifests: { 'project-oxidian': { id: 'project-oxidian', version: '0.1.0', dir: DIR } } as Record<string, { id: string; version: string; dir: string }>,
		loadManifests: async () => {},
		loadManifest: async (dir: string) => {
			log.push('read the manifest again')
			plugins.manifests['project-oxidian'] = { ...JSON.parse(text('manifest.json')), dir }
		},
		disablePlugin: async () => void log.push('stop'),
		enablePlugin: async () => (log.push('start'), starts())
	}
	const local = new Map<string, unknown>()
	Object.assign(app, {
		plugins,
		loadLocalStorage: (key: string) => local.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => void (value === null ? local.delete(key) : local.set(key, value))
	})
	// (A device that syncs, unless the test's says otherwise.)
	const syncs = sync && { stand: { kind: 'on' }, stop: async () => void log.push('sync stops'), hurryOwnCode: () => {}, ...sync }
	const settings = { data: { updates: { auto: true } } }
	const updates = new Updates({ app, manifest: { id: 'project-oxidian', version: '0.1.0', dir: DIR }, sync: syncs, settings, registerInterval: () => {}, register: () => {} } as never)
	const text = (name: string) => new TextDecoder().decode(disk.get(`${DIR}/${name}`)?.bytes)
	return { updates, log, disk, text, local, settings, known: () => plugins.manifests['project-oxidian'].version }
}

test('a release takes the place of each old file, the manifest last, then Oxidian starts as the new version, from its manifest read again', async () => {
	const { updates, log, disk, text, known } = phone()
	expect(await updates.check(true)).toEqual({ kind: 'installed', from: '0.1.0', to: '0.2.0' })
	await Bun.sleep(5)
	expect(Object.keys(release).map(text)).toEqual(Object.values(release))
	expect(disk.size).toBe(4)
	expect(log.filter((what) => !what.startsWith('write '))).toEqual([
		`rename ${DIR}/styles.css.oxidian-part → ${DIR}/styles.css`,
		`replace ${DIR}/main.js`,
		`replace ${DIR}/manifest.json`,
		'read the manifest again',
		'stop',
		'start'
	])
	expect(known()).toBe('0.2.0')
	expect(notices).toEqual(['Project Oxidian updated to 0.2.0.'])
})

test("its folder is gone, and sync says whether it is still to bring what was in it: only then the release goes in", async () => {
	for (const isExpected of [true, false]) {
		const sync = { device: { device: {} }, serverHealth: async () => ({ protocol: 1 }), changeOwnCode: async (run: (coming: boolean, isExpected: () => boolean) => Promise<unknown>) => run(false, () => isExpected) }
		const { updates, disk, text } = phone({ sync })
		disk.clear()
		expect((await updates.check(true)).kind).toBe(isExpected ? 'installed' : 'failed')
		await Bun.sleep(5)
		expect([disk.size, isExpected && Object.keys(release).map(text)]).toEqual(isExpected ? [3, Object.values(release)] : [0, false])
	}
})

test("a reload that doesn't start it again is said, not dropped", async () => {
	const errors = console.error
	console.error = () => {}
	try {
		for (const starts of [async () => false, async () => Promise.reject(new Error('broken'))]) {
			notices.length = 0
			await phone({ starts }).updates.check(true)
			await Bun.sleep(5)
			expect(notices).toContain("Oxidian couldn't reload itself after its update. Restart Obsidian to use the new version.")
		}
	} finally {
		console.error = errors
	}
})

test('asked for again while a check waits for its turn (every 15 minutes, or the button): one install, one reload', async () => {
	let turn = () => {}
	const sync = {
		device: { device: {} },
		whoAmI: async () => ({ name: 'Arthur', admin: true }),
		serverHealth: async () => ({ protocol: 1 }),
		changeOwnCode: async (run: (coming: boolean) => Promise<unknown>) => {
			await new Promise<void>((resolve) => (turn = resolve))
			return run(false)
		}
	}
	const { updates, log } = phone({ sync })
	const asked = [updates.check(true)]
	await Bun.sleep(5)
	for (let i = 0; i < 3; i++) asked.push(updates.check(true))
	await Bun.sleep(5)
	turn()
	const results = await Promise.all(asked)
	await Bun.sleep(5)
	expect(results.map((r) => r.kind)).toEqual(['installed', 'installed', 'installed', 'installed'])
	expect(log.filter((what) => what === `replace ${DIR}/main.js` || what === 'start')).toEqual([`replace ${DIR}/main.js`, 'start'])
	expect(notices).toEqual(['Project Oxidian updated to 0.2.0.'])
	// Over, it can be asked for anew.
	const again = updates.check(true)
	expect(again).not.toBe(asked[0])
	await Bun.sleep(5)
	turn()
	await again
})

test("on a device that syncs, it writes only in the turn sync gives it", async () => {
	let turn = false
	const seen: boolean[] = []
	const sync = {
		device: { device: {} },
		whoAmI: async () => ({ name: 'Arthur', admin: true }),
		serverHealth: async () => ({ protocol: 1 }),
		changeOwnCode: async (run: (coming: boolean) => Promise<unknown>) => {
			turn = true
			const result = await run(false)
			seen.push(turn)
			turn = false
			return result
		}
	}
	const { updates, log } = phone({ sync })
	expect((await updates.check(true)).kind).toBe('installed')
	expect(seen).toEqual([true])
	expect(log.some((what) => what === `replace ${DIR}/main.js`)).toBe(true)

	// Sync can bring nothing here, and nobody can say whether this person is an admin: no other device installs it for this one.
	for (const stand of [{ kind: 'not-started', problem: 'no database' }, { kind: 'off', code: 'revoked' }]) {
		const stuck = phone({ sync: { ...sync, stand, whoAmI: async () => null } })
		expect((await stuck.updates.check(false)).kind).toBe('installed')
	}

	// (Not where sync runs, or its server only gives no answer now: then the server says who may.)
	for (const stand of [{ kind: 'on' }, { kind: 'unreachable', problem: '' }]) {
		const runs = phone({ sync: { ...sync, stand, whoAmI: async () => null } })
		expect((await runs.updates.check(false)).kind).toBe('available')
	}

	// Sync refuses it a turn (it isn't running yet): nothing is written, and the reason is told.
	const refused = phone({ sync: { ...sync, changeOwnCode: async () => Promise.reject(new Error("Sync isn't running on this device yet.")) } })
	notices.length = 0
	expect(await refused.updates.check(true)).toEqual({ kind: 'failed', message: "Sync isn't running on this device yet.", version: '0.2.0' })
	expect(refused.log).toEqual([])
	expect(notices).toEqual(["Project Oxidian couldn't be updated to 0.2.0: Sync isn't running on this device yet."])
})

/** An admin's phone whose sync is on something long: a turn comes at once when the person asked for it, and otherwise never. */
function busySync() {
	const waiting: (() => void)[] = []
	/** The turns asked for: whether the person asked. */
	const turns: boolean[] = []
	const sync = {
		device: { device: {} },
		stand: { kind: 'first', done: 1, total: 5000, more: false },
		whoAmI: async () => ({ name: 'Arthur', admin: true }),
		serverHealth: async () => ({ protocol: 1 }),
		changeOwnCode: async (run: (coming: boolean) => Promise<unknown>, asked: boolean) => {
			turns.push(asked)
			if (!asked) await new Promise<void>((resolve) => waiting.push(resolve))
			return run(false)
		},
		hurryOwnCode: () => {
			turns.push(true)
			for (const run of waiting.splice(0)) run()
		}
	}
	return { sync, turns }
}

test("the button overtakes an automatic check that waits for the end of a first sync: that one has its turn at once, and it's one download, one install, one reload", async () => {
	const { sync, turns } = busySync()
	const { updates, log } = phone({ sync })
	const automatic = updates.check(false)
	await Bun.sleep(10)
	expect(updates.doing).toBe('0.2.0 is downloaded, and goes in by itself once sync is done with everything it has to do. To have it on this device now, press Update now.')
	// (The button reads "Update now" by it.)
	expect(updates.last).toEqual({ kind: 'available', version: '0.2.0', reason: null })
	const pressed = updates.check(true)
	expect(updates.doing).toBe("0.2.0 is downloaded, and goes in as soon as sync is done with the file it's on…")
	expect(updates.check(true)).toBe(pressed)
	expect(updates.check(false)).toBe(pressed)
	// After a while of that, the page says what there is to do; no longer, once it goes on.
	expect(laters).toHaveLength(1)
	const done = { kind: 'installed', from: '0.1.0', to: '0.2.0' } as const
	expect(await Promise.race([pressed, Bun.sleep(1_000).then(() => 'still waiting')])).toEqual(done)
	expect(await automatic).toEqual(done)
	await Bun.sleep(10)
	expect(turns).toEqual([false, true])
	expect(log.filter((what) => what === `replace ${DIR}/main.js` || what === 'start')).toEqual([`replace ${DIR}/main.js`, 'start'])
	expect(downloads).toEqual(['main.js', 'manifest.json', 'styles.css'])
	expect(notices).toEqual(['Project Oxidian updated to 0.2.0.'])
})

test("asked for, and sync's server never answers: after half a minute the page says what the person can do, and not a word more once it went on", async () => {
	const { sync } = busySync()
	let go = () => {}
	const changeOwnCode = async (run: (coming: boolean) => Promise<unknown>) => {
		await new Promise<void>((resolve) => (go = resolve))
		return run(false)
	}
	const { updates } = phone({ sync: { ...sync, changeOwnCode } })
	const pressed = updates.check(true)
	await Bun.sleep(10)
	const waits = "0.2.0 is downloaded, and goes in as soon as sync is done with the file it's on…"
	expect([updates.doing, laters.length]).toEqual([waits, 1])
	laters[0]()
	expect(updates.doing).toBe(`${waits} If this doesn't go on, close and reopen Obsidian, and press Update now again.`)
	go()
	await pressed
	laters[0]()
	expect(updates.doing).toBe('')
})

test('closed while its files are written: the next start looks at once, and puts it right, whatever a check that only waited counted for', async () => {
	const { sync } = busySync()
	const first = phone({ sync: { ...sync, changeOwnCode: async (run: (coming: boolean) => Promise<unknown>) => run(false) } })
	const { adapter } = (first.updates as unknown as { plugin: { app: { vault: { adapter: { stat(path: string): Promise<unknown> } } } } }).plugin.app.vault
	const stat = adapter.stat.bind(adapter)
	// (It ends as the manifest is to be written.)
	adapter.stat = (path) => (path.includes('manifest.json') ? new Promise(() => {}) : stat(path))
	void first.updates.checkIfDue()
	await until(() => first.text('main.js') === MAIN)
	expect(JSON.parse(first.text('manifest.json')).version).toBe('0.1.0')
	downloads.length = 0

	const next = phone({ sync: { ...sync, changeOwnCode: async (run: (coming: boolean) => Promise<unknown>) => run(false) } })
	for (const [key, value] of first.local) next.local.set(key, value)
	next.disk.clear()
	for (const [path, file] of first.disk) next.disk.set(path, file)
	await next.updates.checkIfDue()
	expect(downloads).toHaveLength(3)
	expect(Object.keys(release).map(next.text)).toEqual(Object.values(release))
	// Done, that counts as a check again.
	expect(next.updates.lastCheck).toBeGreaterThan(0)
})

test("short visits during a first sync, each closed before it is through: the release isn't downloaded at each of them, and the page still knows it", async () => {
	const { sync } = busySync()
	const first = phone({ sync })
	void first.updates.checkIfDue()
	await Bun.sleep(10)
	expect(downloads).toHaveLength(3)
	const next = phone({ sync })
	for (const [key, value] of first.local) next.local.set(key, value)
	;(next.updates as unknown as { plugin: { app: { workspace: object } } }).plugin.app.workspace = { onLayoutReady: (run: () => void) => run() }
	;(globalThis as unknown as { window: object }).window = { setTimeout: globalThis.setTimeout, setInterval: () => 0 }
	next.updates.register()
	await Bun.sleep(10)
	expect(downloads).toHaveLength(3)
	expect(next.updates.last).toEqual({ kind: 'available', version: '0.2.0', reason: null })
	// Six hours later it looks again.
	next.local.set('oxidian-last-update-check', String(Date.now() - 6 * 60 * 60_000))
	void next.updates.checkIfDue()
	await Bun.sleep(10)
	expect(downloads).toHaveLength(6)
})

test('pressed while an automatic check is writing its files, where no sync runs to give turns: still one install, one reload', async () => {
	const { updates, log } = phone()
	const write = { started: () => {}, go: () => {} }
	const started = new Promise<void>((resolve) => (write.started = resolve))
	const go = new Promise<void>((resolve) => (write.go = resolve))
	const { adapter } = (updates as unknown as { plugin: { app: { vault: { adapter: { stat(path: string): Promise<unknown> } } } } }).plugin.app.vault
	const stat = adapter.stat.bind(adapter)
	adapter.stat = async (path) => {
		if (path.includes('main.js')) {
			write.started()
			await go
		}
		return stat(path)
	}
	const automatic = updates.check(false)
	await started
	const pressed = updates.check(true)
	await Bun.sleep(10)
	write.go()
	expect((await Promise.all([automatic, pressed])).map(({ kind }) => kind)).toEqual(['installed', 'installed'])
	await Bun.sleep(10)
	expect(log.filter((what) => what === `replace ${DIR}/main.js` || what === 'start')).toEqual([`replace ${DIR}/main.js`, 'start'])
	expect(downloads).toHaveLength(3)
})

test('pressed in the moment an automatic check has given way to a build on its way from the vault: one of their own follows it', async () => {
	let end = () => {}
	const turns: boolean[] = []
	const { sync } = busySync()
	const changeOwnCode = async (run: (coming: boolean) => Promise<unknown>, asked: boolean) => {
		turns.push(asked)
		const result = await run(!asked)
		if (!asked) await new Promise<void>((resolve) => (end = resolve))
		return result
	}
	const { updates, text } = phone({ sync: { ...sync, changeOwnCode, hurryOwnCode: () => {} } })
	const automatic = updates.check(false)
	await Bun.sleep(10)
	const pressed = updates.check(true)
	end()
	expect(await automatic).toMatchObject({ kind: 'available', reason: 'Another version is on its way from your vault to this device; it goes in first. To have this one now, press Update now.' })
	expect(await pressed).toEqual({ kind: 'installed', from: '0.1.0', to: '0.2.0' })
	expect(turns).toEqual([false, true])
	expect(text('main.js')).toBe(MAIN)
})

test("the button updates the device of someone who isn't an admin, also while an automatic check is about to leave it to the admins", async () => {
	let answer = () => {}
	const sync = {
		device: { device: {} },
		whoAmI: async () => {
			await new Promise<void>((resolve) => (answer = resolve))
			return { name: 'Basia', admin: false }
		},
		serverHealth: async () => ({ protocol: 1 }),
		changeOwnCode: async (run: (coming: boolean) => Promise<unknown>) => run(false)
	}
	const { updates, text } = phone({ sync })
	const automatic = updates.check(false)
	await Bun.sleep(5)
	const asked = updates.check(true)
	// Pressed twice: the one update answers both.
	expect(updates.check(true)).toBe(asked)
	answer()
	expect(await asked).toEqual({ kind: 'installed', from: '0.1.0', to: '0.2.0' })
	expect((await automatic).kind).toBe('installed')
	expect(text('main.js')).toBe(MAIN)
	expect(downloads).toHaveLength(3)
})

test('it starts as the new version only once the old one has stopped syncing, but not after waiting for that for ever', async () => {
	const sync = { device: { device: {} }, serverHealth: async () => ({ protocol: 1 }), changeOwnCode: async (run: (coming: boolean) => Promise<unknown>) => run(false) }
	const { updates, log } = phone({ sync })
	await updates.check(true)
	await Bun.sleep(5)
	expect(log.slice(-4)).toEqual(['sync stops', 'read the manifest again', 'stop', 'start'])

	// What sync is on never ends: the reload comes when it has waited long enough.
	const waits: { ms: number; run: () => void }[] = []
	;(globalThis as unknown as { window: object }).window = { setTimeout: (run: () => void, ms: number) => (ms ? void waits.push({ ms, run }) : void globalThis.setTimeout(run, 0)) }
	const hangs = phone({ sync: { ...sync, stop: () => new Promise(() => {}) } })
	await hangs.updates.check(true)
	await Bun.sleep(5)
	expect(hangs.log).not.toContain('start')
	// (The other wait is for sync before the update, and what the page then says of it.)
	expect(waits.map(({ ms }) => ms)).toEqual([30_000, 10_000])
	waits[1].run()
	await Bun.sleep(5)
	expect(hangs.log.at(-1)).toBe('start')
})

test('an update found and left to the admins is still told of after a restart, until this device has it', async () => {
	;(globalThis as unknown as { window: object }).window = { setTimeout: globalThis.setTimeout, setInterval: () => 0 }
	const sync = { device: { device: {} }, whoAmI: async () => ({ name: 'Basia', admin: false }), serverHealth: async () => ({ protocol: 1 }), changeOwnCode: async (run: (coming: boolean) => Promise<unknown>) => run(false) }
	const first = phone({ sync })
	await first.updates.check(false)
	const restarted = (local: Map<string, unknown>) => {
		const next = phone({ sync })
		for (const [key, value] of local) next.local.set(key, value)
		;(next.updates as unknown as { plugin: { app: { workspace: object } } }).plugin.app.workspace = { onLayoutReady: () => {} }
		next.updates.register()
		return next
	}
	const again = restarted(first.local)
	expect(again.updates.last).toEqual({ kind: 'available', version: '0.2.0', reason: null })
	await again.updates.check(true)
	expect(restarted(again.local).updates.last).toBeNull()
})
