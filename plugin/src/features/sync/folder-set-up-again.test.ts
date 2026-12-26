import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { claimInvite, FOLDER_ID_FILE, generateKeys, keysFrom } from '@oxidian/sync-client'
import { JOIN_FILE, PAIRED_FILE } from '@oxidian/protocol'
import { online, until, World, type TestDevice } from '../../../../server/tests/harness'
import { copyOf, databaseOf, engines, newPhone, pairingOf, PhoneObsidian, realFetch, told, type Phone } from '../../testing/phone-with-oxidian'
import { storeOf } from './device-store'

/*
	A phone whose vault folder was deleted and set up again at the same path, against the real server. Obsidian on Android keeps
	localStorage and IndexedDB by the folder's path, so the plugin finds the pairing and the sync database of the deleted folder in the
	new one. (Found 2026-12-26 for a phone whose plugin, 0.3.1, was too old to have recorded which folder its database lists.)
*/
setDefaultTimeout(120_000)

const NOTES = Array.from({ length: 24 }, (_, i) => `Notes/${String(i).padStart(2, '0')}.md`)
const ARCHIVE = [...Array.from({ length: 12 }, (_, i) => `Archive/${String(i).padStart(2, '0')}.md`), 'Archive/a.png', 'Archive/b.png', 'Archive/c.pdf', 'Archive/d.pdf']
const ALL = [...NOTES, ...ARCHIVE].sort()

/** What the person wants on demand only as the vault is set up again, 40 % of it, as the join file says it. The other files are on the phone. */
interface Left {
	files: string[]
	folders: { path: string; mode: 'demand' }[]
}
const demand = (path: string) => ({ path, mode: 'demand' as const })
/** Files here and there, less than half of any folder: for the old database they were deleted one by one, which goes for everyone without a question. */
const SINGLE: Left = ((files) => ({ files, folders: files.map(demand) }))(ALL.filter((_, i) => i % 5 < 2))
/** A whole folder: for the old database it was emptied, which it asks about. "Delete for everyone" is one of the two answers. */
const FOLDER: Left = { files: ARCHIVE, folders: [demand('Archive')] }
const keptBut = (left: Left) => ALL.filter((path) => !left.files.includes(path))
const contentOf = (path: string) => `what ${path} says\n`

const textOf = (phone: Phone, path: string) => {
	const file = phone.disk.get(path)
	return file ? new TextDecoder().decode(file.bytes) : null
}
const put = (phone: Phone, path: string, content: string) => phone.disk.set(path, { bytes: new TextEncoder().encode(content), mtime: Date.now() - 60_000 })
/** The vault's own files on the phone. */
const files = (phone: Phone) => [...phone.disk.keys()].filter((path) => !path.startsWith('.')).sort()

let world: World
let laptop: TestDevice
/** The phone's person: a member, not an admin. */
let basia: string
/** The phone before its folder was deleted: a database that lists every file of the vault, and no folder id with it. */
let before: Phone
let unwatch = () => {}

const opened: PhoneObsidian[] = []
const open = (phone: Phone, dieAfter?: number) => {
	const obsidian = new PhoneObsidian(phone, dieAfter)
	opened.push(obsidian)
	return obsidian
}

const onServer = async () => {
	await world.settle(2)
	const { files } = await laptop.engine.api.snapshot()
	return files.filter((f) => !f.deleted && !f.path.startsWith('.')).map((f) => f.path).sort()
}

const quiet = { warn: console.warn, error: console.error, debug: console.debug }
beforeAll(async () => {
	world = new World()
	laptop = await world.setup('Arthur')
	await online(laptop)
	for (const path of ALL) laptop.fs.put(path, contentOf(path))
	await world.settle()
	console.warn = console.error = console.debug = () => {}
	unwatch = PhoneObsidian.watch()

	before = newPhone()
	const first = open(before)
	const invite = new URLSearchParams({ server: world.server.url, vault: world.vault, code: await laptop.engine.api.invite('person') })
	await first.sync.join(`obsidian://oxidian-invite?${invite}`, 'Old phone', 'Basia')
	await first.synced()
	await opened.pop()!.close()
	basia = pairingOf(before)!.device.personId
	expect(files(before)).toEqual(ALL)
	await databaseOf(before).delete('store-folder')
	before.disk.delete(FOLDER_ID_FILE)
})
afterEach(async () => {
	for (const obsidian of opened.splice(0)) await obsidian.close()
	expect(engines.atWork.size).toBe(0)
	engines.most = 0
	told.length = 0
	// Whatever a test did, the vault is as it was for the next one.
	expect(await onServer()).toEqual(ALL)
})
afterAll(async () => {
	unwatch()
	Object.assign(console, quiet)
	await world.stop()
})

/** A code for one more device of the phone's person, as the phone app gets one. */
const deviceCode = () => laptop.engine.api.invite('device', false, undefined, { personId: basia })

const joinFile = (code: string, { folders } = SINGLE) => JSON.stringify({ server: world.server.url, vault: world.vault, code, vaultName: 'Family', deviceName: 'New phone', folders })

/**
 * The folder is deleted, and the phone app sets the vault up there again: the files that the person keeps are there, and the join file says what
 * else they chose. Pairing and database are still those of the deleted folder.
 */
function setUpAgain(code: string, left = SINGLE): Phone {
	const phone = copyOf(before)
	phone.disk.clear()
	for (const path of keptBut(left)) put(phone, path, contentOf(path))
	put(phone, JOIN_FILE, joinFile(code, left))
	return phone
}

/** What is wrong with the phone and the vault now: nothing may be, at any moment. */
async function lost(phone: Phone, left = SINGLE): Promise<string[]> {
	const [server, here] = [await onServer(), files(phone)]
	return [
		...ALL.filter((path) => !server.includes(path)).map((path) => `${path} was deleted for everyone`),
		...server.filter((path) => !ALL.includes(path)).map((path) => `${path} is new in the vault`),
		...keptBut(left).filter((path) => textOf(phone, path) !== contentOf(path)).map((path) => `${path} isn't on the phone as it was`),
		...here.filter((path) => !ALL.includes(path)).map((path) => `${path} is new on the phone`)
	]
}

/** What isn't as it is to be on a phone that joined anew and has synced. */
async function notJoined(phone: Phone, left = SINGLE): Promise<string[]> {
	const pairing = pairingOf(phone)
	const faults = await lost(phone, left)
	if (pairing?.deviceName !== 'New phone' || pairing.device.personId !== basia) return [...faults, `the pairing is ${JSON.stringify(pairing?.deviceName)}`]
	const choices = (await databaseOf(phone).get<Left['folders']>('device-modes')) ?? []
	const said = (all: Left['folders']) => all.map(({ path, mode }) => `${path} ${mode}`).sort().join(', ')
	if (said(choices) !== said(left.folders)) faults.push(`what it keeps: ${said(choices)}`)
	faults.push(...left.files.filter((path) => textOf(phone, path) === contentOf(path)).map((path) => `${path} came down whole`))
	if (phone.disk.has(JOIN_FILE)) faults.push('the join file is still there')
	return faults
}

const oldDevice = () => pairingOf(before)!.device.deviceId
const joinedAnew = (phone: Phone) => pairingOf(phone) !== null && pairingOf(phone)!.device.deviceId !== oldDevice()
const asksAboutCode = (requests: string[]) => requests.filter((request) => /^GET \/join\/.*\/info$/.test(request)).length
const claims = (requests: string[]) => requests.filter((request) => request.startsWith('POST') && request.endsWith('/claim')).length

describe('a vault set up again where one was deleted, the old pairing and database still there', () => {
	test.each([
		['files here and there', SINGLE],
		['a whole folder', FOLDER]
	])('joins anew with its join file, which leaves out %s: nothing is deleted for anybody, and what the person chose is in place', async (_what, left) => {
		const phone = setUpAgain(await deviceCode(), left)
		const obsidian = open(phone)
		// (Or, with the old pairing still at work: until it has sent its deletes, or asks about them.)
		await until(async () => joinedAnew(phone) || obsidian.sync.progress?.state === 'paused' || (await onServer()).length < ALL.length, 60_000)
		await obsidian.synced()
		expect(await notJoined(phone, left)).toEqual([])
		// The old database is no pairing's any more, and is as it was.
		expect(storeOf(pairingOf(phone)!)).not.toBe(storeOf(pairingOf(before)!))
		expect(phone.databases.get(storeOf(pairingOf(before)!))!.data).toEqual(databaseOf(before).data)
		expect(textOf(phone, PAIRED_FILE)).toContain(basia)
		expect(engines.most).toBe(1)
		expect(claims(obsidian.requests)).toBe(1)
	})

	test('offline, sync waits and says so; Oxidian can still be updated; back online it joins anew', async () => {
		const phone = setUpAgain(await deviceCode())
		// (What says to the phone app whose notes these are.)
		put(phone, PAIRED_FILE, 'the old pairing')
		const obsidian = open(phone)
		obsidian.offline = true
		await until(() => obsidian.sync.stand.kind === 'waits')
		expect(obsidian.sync.stand).toEqual({ kind: 'waits', problem: 'Failed to fetch' })
		expect(obsidian.sync.engine).toBeNull()
		expect(pairingOf(phone)!.device.deviceId).toBe(oldDevice())
		expect(phone.disk.has(JOIN_FILE)).toBe(true)
		// Nothing but the question went out.
		expect(obsidian.requests.length).toBe(asksAboutCode(obsidian.requests))
		expect(await obsidian.sync.changeOwnCode(async () => 'updated', true)).toBe('updated')
		// It asks again by itself, too.
		await until(() => asksAboutCode(obsidian.requests) >= 2, 10_000)
		expect(obsidian.sync.stand.kind).toBe('waits')

		// An update that is just being put in place is let finish first: sync looks at the files it writes.
		let written = () => {}
		const update = obsidian.sync.changeOwnCode(() => new Promise<void>((resolve) => (written = resolve)), true)
		obsidian.offline = false
		for (const event of ['online', 'visibilitychange', 'online']) obsidian.tell(event)
		await until(() => pairingOf(phone) === null)
		await Bun.sleep(100)
		expect(claims(obsidian.requests)).toBe(0)
		expect(phone.disk.has(PAIRED_FILE)).toBe(false)
		written()
		await update
		await until(() => joinedAnew(phone), 20_000)
		await obsidian.synced()
		expect(await notJoined(phone)).toEqual([])
		expect(engines.most).toBe(1)
		expect(claims(obsidian.requests)).toBe(1)
	})

	test('a server that fails, or never answers, is no answer either: sync waits, and asks again by itself', async () => {
		const phone = setUpAgain(await deviceCode())
		const obsidian = open(phone)
		let failing = true
		obsidian.beforeRequest = (request) => {
			if (failing && request.endsWith('/info')) throw new TypeError('connection reset')
		}
		await until(() => obsidian.sync.stand.kind === 'waits')
		expect(obsidian.sync.engine).toBeNull()
		failing = false
		await until(() => joinedAnew(phone), 20_000)
		await obsidian.synced()
		expect(await notJoined(phone)).toEqual([])
	})

	test('its code expired before Obsidian was opened: in a folder that the phone app marked as new, nothing is deleted, and what is missing comes down', async () => {
		const code = await deviceCode()
		const phone = setUpAgain(code)
		put(phone, FOLDER_ID_FILE, 'NewFolder1234')
		await laptop.engine.api.cancelInvite(code)
		const obsidian = open(phone)
		await until(() => files(phone).length === ALL.length || obsidian.sync.progress?.state === 'idle', 20_000)
		await obsidian.synced()
		expect(await lost(phone)).toEqual([])
		expect(files(phone)).toEqual(ALL)
		// (With the old pairing. What the person chose in the join file is lost with its code.)
		expect(pairingOf(phone)!.device.deviceId).toBe(oldDevice())
	})

	test('Obsidian ends right after any one of its steps: nothing is ever deleted, and the next start goes on', async () => {
		// The steps up to the first of its own sync's (which has tests of its own), and a few of that.
		const whole = open(setUpAgain(await deviceCode()))
		await until(() => !!whole.sync.engine, 20_000)
		await whole.synced()
		expect(await notJoined(whole.phone)).toEqual([])
		const steps = [...whole.steps]
		await opened.pop()!.close()
		const tidied = steps.findIndex((step) => step === `remove ${JOIN_FILE}`)
		expect(tidied).toBeGreaterThan(3)
		const faults: string[] = []
		for (let after = 1; after <= Math.min(tidied + 4, steps.length); after++) {
			const at = `ended after step ${after}, "${steps[after - 1]}"`
			const phone = setUpAgain(await deviceCode())
			const killed = open(phone, after)
			await until(() => killed.dead, 20_000)
			await opened.pop()!.close()
			faults.push(...(await lost(phone)).map((fault) => `${at}: ${fault}`))

			const next = open(phone)
			// Its code was used, and the answer never got here: nothing can join by itself then, and it says so.
			const codeLost = !pairingOf(phone) && killed.steps.some((step) => step.startsWith('asked POST'))
			if (codeLost) {
				await until(() => next.sync.stand.kind === 'not-joined' && told.some((words) => words.includes('has been used')), 20_000)
				faults.push(...(await lost(phone)).map((fault) => `${at}, opened again: ${fault}`))
			} else {
				await until(() => !!next.sync.engine, 20_000)
				await next.synced()
				faults.push(...(await notJoined(phone)).map((fault) => `${at}, opened again: ${fault}`))
			}
			await opened.pop()!.close()
			told.length = 0
		}
		expect(faults).toEqual([])
		expect(engines.most).toBe(1)
	})

	test('reloaded as the updater does it, once the old one has ended: the new one goes on from there, in the middle of the join too', async () => {
		for (const at of ['/info', '/claim']) {
			const phone = setUpAgain(await deviceCode())
			const first = open(phone)
			let next: PhoneObsidian | null = null
			let ending = false
			first.beforeRequest = (request) => {
				if (ending || !request.endsWith(at)) return
				ending = true
				void first.unload().then(() => (next = open(phone)))
			}
			await until(() => !!next, 20_000)
			await until(() => !!next!.sync.engine, 20_000)
			await next!.synced()
			expect(await notJoined(phone)).toEqual([])
			expect(engines.most).toBe(1)
			expect(told.some((words) => words.includes('has been used'))).toBe(false)
			for (const obsidian of opened.splice(0)) await obsidian.close()
		}
	})

	test('reloaded with the old one not waited for: never two engines in the folder, and nothing lost', async () => {
		for (const at of ['/info', '/claim']) {
			engines.most = 0
			const phone = setUpAgain(await deviceCode())
			const first = open(phone)
			let reloaded: PhoneObsidian | null = null
			first.beforeRequest = (request) => {
				if (reloaded || !request.endsWith(at)) return
				void first.unload()
				reloaded = open(phone)
			}
			await until(() => !!reloaded, 20_000)
			await until(() => pairingOf(phone) !== null && joinedAnew(phone), 20_000)
			await Bun.sleep(200)
			expect(first.sync.engine).toBeNull()
			expect(engines.most).toBeLessThanOrEqual(1)
			expect(await lost(phone)).toEqual([])
			for (const obsidian of opened.splice(0)) await obsidian.close()

			const next = open(phone)
			await until(() => !!next.sync.engine, 20_000)
			await next.synced()
			expect(await notJoined(phone)).toEqual([])
			await opened.pop()!.close()
		}
	})
})

describe('a pairing that is this folder’s', () => {
	/** A code that a device of its person has used already. */
	const usedCode = async () => {
		const code = await deviceCode()
		await claimInvite(realFetch, world.server.url, world.vault, { code, deviceName: 'Other device' }, keysFrom(await generateKeys()))
		return code
	}

	test('with no join file it starts as ever: nobody is asked about a code', async () => {
		const phone = copyOf(before)
		const obsidian = open(phone)
		await obsidian.synced()
		expect(asksAboutCode(obsidian.requests)).toBe(0)
		expect(pairingOf(phone)!.device.deviceId).toBe(oldDevice())
		expect(files(phone)).toEqual(ALL)
	})

	test("its own join's leftover file goes, once the server says that its code was used, and sync starts; offline it waits for that word", async () => {
		const code = await usedCode()
		for (const offline of [false, true]) {
			const phone = copyOf(before)
			put(phone, JOIN_FILE, joinFile(code))
			const obsidian = open(phone)
			obsidian.offline = offline
			if (offline) {
				await until(() => obsidian.sync.stand.kind === 'waits')
				expect(phone.disk.has(JOIN_FILE)).toBe(true)
				obsidian.offline = false
				// (Nothing tells of the network: it finds out by itself.)
			}
			await obsidian.synced()
			expect(phone.disk.has(JOIN_FILE)).toBe(false)
			expect(pairingOf(phone)!.device.deviceId).toBe(oldDevice())
			expect(files(phone)).toEqual(ALL)
			expect(claims(obsidian.requests)).toBe(0)
			await opened.pop()!.close()
		}
	})

	test("a join file for a new person, or for another vault, leaves it alone", async () => {
		const person = copyOf(before)
		put(person, JOIN_FILE, joinFile(await laptop.engine.api.invite('person')))
		const other = copyOf(before)
		put(other, JOIN_FILE, JSON.stringify({ server: world.server.url, vault: 'another', code: await deviceCode() }))
		for (const phone of [person, other]) {
			const obsidian = open(phone)
			await obsidian.synced()
			expect(pairingOf(phone)!.device.deviceId).toBe(oldDevice())
			expect(files(phone)).toEqual(ALL)
			expect(asksAboutCode(obsidian.requests)).toBe(phone === person ? 1 : 0)
			expect(phone.disk.has(JOIN_FILE)).toBe(phone === other)
			await opened.pop()!.close()
		}
	})
})
