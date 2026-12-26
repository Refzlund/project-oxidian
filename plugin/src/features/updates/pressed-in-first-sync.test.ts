import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'
import { online, until, World, type TestDevice } from '../../../../server/tests/harness'
import { build, code, install, OWN, type Build } from '../../../../server/tests/plugin-builds'
import { engines, newPhone, PhoneObsidian, published, type Phone } from '../../testing/phone-with-oxidian'

/*
	"Update now" on a phone in the middle of its first sync, with everything of it real: the button's own code (`Updates`), the sync
	feature, its engine, and a server. Whether the person asked goes through all of them, and lost in any one, the update would only go in
	once the vault is here.
*/
setDefaultTimeout(60_000)

const NOTES = 150
/** (Shorter, it is no release to the updater.) */
const long = (version: string): Build => ({ ...build(version), 'main.js': build(version)['main.js']!.padEnd(120) })
const [RUNS, VAULTS, RELEASE] = [long('0.17.1'), long('0.17.2'), long('0.18.0')]

let world: World
let laptop: TestDevice
const opened: PhoneObsidian[] = []
const open = (phone: Phone) => {
	const obsidian = new PhoneObsidian(phone)
	opened.push(obsidian)
	return obsidian
}
let unwatch = () => {}
let Updates: typeof import('./index').Updates
const quiet = { warn: console.warn, error: console.error, debug: console.debug }
beforeAll(async () => {
	;({ Updates } = await import('./index'))
	console.warn = console.error = console.debug = () => {}
})
afterEach(async () => {
	for (const obsidian of opened.splice(0)) await obsidian.close()
	unwatch()
	await world.stop()
	engines.atWork.clear()
	engines.most = 0
})
afterAll(() => void Object.assign(console, quiet))

const notesOn = (phone: Phone) => [...phone.disk.keys()].filter((path) => path.startsWith('Notes/')).length
/** The build in the plugin's folder on the phone. */
const buildOn = (phone: Phone): Build => Object.fromEntries(Object.keys(RUNS).map((name) => [name, new TextDecoder().decode(phone.disk.get(`${OWN}/${name}`)?.bytes)]))

/** A vault whose build of Oxidian is the last thing in its log, and a phone that has just joined it, some of its notes here. */
async function inItsFirstSync(kind: 'person' | 'device'): Promise<{ phone: Phone; obsidian: PhoneObsidian }> {
	world = new World()
	laptop = await world.setup('Arthur')
	await online(laptop)
	for (let i = 0; i < NOTES; i++) laptop.fs.put(`Notes/${i}.md`, `note ${i}\n`)
	await world.settle()
	install(laptop, VAULTS)
	await world.settle()
	const invite = new URLSearchParams({ server: world.server.url, vault: world.vault, code: await laptop.engine.api.invite(kind) })
	unwatch = PhoneObsidian.watch()
	Object.assign(published, { version: '0.18.0', files: RELEASE })
	const phone = newPhone()
	for (const [name, text] of Object.entries(RUNS)) phone.disk.set(`${OWN}/${name}`, { bytes: new TextEncoder().encode(text), mtime: Date.now() - 60_000 })
	const obsidian = open(phone)
	obsidian.beforeRequest = (request) => (/\/notes\//.test(request) ? Bun.sleep(15) : undefined)
	void obsidian.sync.join(`obsidian://oxidian-invite?${invite}`, 'Phone', kind === 'person' ? 'Basia' : undefined).catch(() => {})
	await until(() => notesOn(phone) > 20, 20_000)
	return { phone, obsidian }
}

for (const [who, kind, waiting] of [
	["someone who isn't an admin", 'person', false],
	['an admin', 'device', false],
	['an admin, whose phone has been waiting to install it by itself', 'device', true]
] as const)
	test(`pressed by ${who}: it is in at once, Oxidian is reloaded once, and the first sync goes on with it`, async () => {
		const { phone, obsidian } = await inItsFirstSync(kind)
		const reloads: string[] = []
		Object.assign(obsidian.plugin.app, {
			plugins: {
				manifests: {},
				enabledPlugins: new Set([obsidian.plugin.manifest.id]),
				loadManifests: async () => {},
				loadManifest: async () => {},
				disablePlugin: async () => void reloads.push('stop'),
				enablePlugin: async () => (reloads.push('start'), true)
			}
		})
		const updates = new Updates({ ...obsidian.plugin, sync: obsidian.sync } as never)
		if (waiting) {
			void updates.check(false)
			await until(() => updates.doing.includes('goes in by itself'))
		}
		expect(await updates.check(true)).toEqual({ kind: 'installed', from: '0.17.1', to: '0.18.0' })
		expect(notesOn(phone)).toBeLessThan(NOTES)
		expect(buildOn(phone)).toEqual(RELEASE)
		await until(() => reloads.includes('start'), 15_000)

		await obsidian.unload()
		const next = open(phone)
		await next.synced()
		await world.settle()
		await next.synced()
		expect(notesOn(phone)).toBe(NOTES)
		expect(buildOn(phone)).toEqual(RELEASE)
		expect(code(laptop.fs)).toEqual(kind === 'device' ? RELEASE : VAULTS)
		expect(reloads).toEqual(['stop', 'start'])
		expect(engines.most).toBe(1)
	})
