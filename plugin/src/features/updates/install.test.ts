import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'
import { phoneAdapter, type PhoneDisk } from '../../testing/phone-adapter'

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
			: { text: release[url.replace('https://dl/', '')] }
}))
const { Updates } = await import('./index')

const DIR = '.obsidian/plugins/project-oxidian'
const before = (globalThis as { window?: unknown }).window
beforeEach(() => {
	notices.length = 0
	;(globalThis as { window?: unknown }).window = { setTimeout: globalThis.setTimeout }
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
	const syncs = sync && { stand: { kind: 'on' }, stop: async () => void log.push('sync stops'), ...sync }
	const settings = { data: { updates: { auto: true } } }
	const updates = new Updates({ app, manifest: { id: 'project-oxidian', version: '0.1.0', dir: DIR }, sync: syncs, settings, registerInterval: () => {} } as never)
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

test("the button updates the device of someone who isn't an admin, also while an automatic check is leaving it to the admins", async () => {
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
	expect((await automatic).kind).toBe('available')
	expect(text('main.js')).toBe('old code')
	expect(await asked).toEqual({ kind: 'installed', from: '0.1.0', to: '0.2.0' })
	expect(text('main.js')).toBe(MAIN)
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
	expect(waits.map(({ ms }) => ms)).toEqual([10_000])
	waits[0].run()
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
