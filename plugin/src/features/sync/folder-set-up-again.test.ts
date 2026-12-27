import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { claimInvite, FOLDER_ID_FILE, generateKeys, keysFrom, STORE_DEVICE, STORE_FOLDER, SyncEngine } from '@oxidian/sync-client'
import { JOIN_FILE, PAIRED_FILE, seedCodeHash, SETUP_SEED_FILE } from '@oxidian/protocol'
import { online, until, World, type TestDevice } from '../../../../server/tests/harness'
import { copyOf, databaseOf, engines, folderCopied, newPhone, onScreen, pairingOf, PhoneObsidian, realFetch, told, type Phone } from '../../testing/phone-with-oxidian'
import { storeOf } from './device-store'
import { JOIN_SETTLES_MS } from './join-keys'
import { elsewhereText, standText } from './stand'

/*
	A phone whose vault folder was deleted and set up again at the same path, against the real server. Obsidian on Android keeps
	localStorage and IndexedDB by the folder's path, so the plugin finds the pairing and the sync database of the deleted folder in the
	new one. (Found 2026-12-26 for a phone whose join file was never used.)

	Two people have the vault, each with a laptop, and each with a private note that nobody else may ever get. After whatever a test did, both
	laptops have to hold exactly what they held before: nothing deleted, nothing twice, nothing of the other's.

	→ KEY: "Obsidian ends" is a phone that dies right after one step. `back`: Obsidian hadn't written its localStorage to the disk by then, so the
	  pairing from before is found again at the next start.
*/
setDefaultTimeout(300_000)

type Name = 'Arthur' | 'Basia'
const NAMES: Name[] = ['Arthur', 'Basia']
const NOTES = Array.from({ length: 24 }, (_, i) => `Notes/${String(i).padStart(2, '0')}.md`)
const ARCHIVE = [...Array.from({ length: 12 }, (_, i) => `Archive/${String(i).padStart(2, '0')}.md`), 'Archive/a.png', 'Archive/b.png', 'Archive/c.pdf', 'Archive/d.pdf']
const SHARED = [...NOTES, ...ARCHIVE].sort()
const diaryOf = (who: Name) => `Private/${who}.md`
/** Every file of the vault that one person has. */
const vaultOf = (who: Name) => [...SHARED, diaryOf(who)].sort()
const contentOf = (path: string) => (path.startsWith('Private/') ? `---\nprivate: true\n---\nonly for me: ${path}\n` : `what ${path} says\n`)

/** What the person wants on demand only as the vault is set up again, as the join file says it. The other files are on the phone. */
interface Left {
	files: string[]
	folders: { path: string; mode: 'demand' }[]
}
const demand = (path: string) => ({ path, mode: 'demand' as const })
const NOTHING: Left = { files: [], folders: [] }
/** Files here and there, less than half of any folder: for the old database they were deleted one by one, which goes for everyone without a question. */
const SINGLE: Left = ((files) => ({ files, folders: files.map(demand) }))(SHARED.filter((_, i) => i % 5 < 2))
/** A whole folder: for the old database it was emptied, which it asks about. "Delete for everyone" is one of the two answers. */
const FOLDER: Left = { files: ARCHIVE, folders: [demand('Archive')] }

const textOf = (phone: Phone, path: string) => {
	const file = phone.disk.get(path)
	return file ? new TextDecoder().decode(file.bytes) : null
}
const put = (phone: Phone, path: string, content: string) => phone.disk.set(path, { bytes: new TextEncoder().encode(content), mtime: Date.now() - 60_000 })
const visible = (paths: Iterable<string>) => [...paths].filter((path) => !path.startsWith('.')).sort()

let world: World
let laptops: Record<Name, TestDevice>
/** Each person's phone as today's Oxidian leaves it: all is synced, the folder has its id, and the database knows it. */
let phones: Record<Name, Phone>
let unwatch = () => {}

const opened: PhoneObsidian[] = []
const open = (phone: Phone, dieAfter?: number) => {
	const obsidian = new PhoneObsidian(phone, dieAfter)
	opened.push(obsidian)
	return obsidian
}
const closeAll = async () => {
	for (const obsidian of opened.splice(0)) await obsidian.close()
}

/** A code for one more device of somebody, as the phone app gets one. */
const deviceCode = (who: Name) => laptops.Arthur.engine.api.invite('device', false, undefined, { personId: laptops[who].info.personId })
const linkOf = (code: string) => `obsidian://oxidian-invite?${new URLSearchParams({ server: world.server.url, vault: world.vault, code })}`

/** A phone on which somebody joined with a link, and all has synced. */
async function joinedPhone(who: Name): Promise<Phone> {
	const phone = newPhone()
	PhoneObsidian.settlesMs = 0
	const obsidian = open(phone)
	await obsidian.sync.join(linkOf(await deviceCode(who)), 'Old phone')
	await obsidian.synced()
	await closeAll()
	PhoneObsidian.settlesMs = JOIN_SETTLES_MS
	expect(visible(phone.disk.keys())).toEqual(vaultOf(who))
	return phone
}

const quiet = { warn: console.warn, error: console.error, debug: console.debug }
beforeAll(async () => {
	world = new World()
	const arthur = await world.setup('Arthur')
	await online(arthur)
	for (const path of SHARED) arthur.fs.put(path, contentOf(path))
	await world.settle()
	const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia')
	await online(basia)
	laptops = { Arthur: arthur, Basia: basia }
	for (const who of NAMES) laptops[who].fs.put(diaryOf(who), contentOf(diaryOf(who)))
	await world.settle()
	console.warn = console.error = console.debug = () => {}
	unwatch = PhoneObsidian.watch()
	phones = { Arthur: await joinedPhone('Arthur'), Basia: await joinedPhone('Basia') }
	expect(await atLaptops()).toEqual([])
})
afterEach(async () => {
	await closeAll()
	const left = engines.atWork.size
	engines.atWork.clear()
	expect(left).toBe(0)
	engines.most = 0
	told.length = 0
	onScreen.clear()
	PhoneObsidian.settlesMs = JOIN_SETTLES_MS
	PhoneObsidian.inFront = true
	expect(await atLaptops()).toEqual([])
})
afterAll(async () => {
	unwatch()
	Object.assign(console, quiet)
	await world.stop()
})

/** What is wrong for anybody, on their own laptop: nothing may be, at any moment. */
async function atLaptops(): Promise<string[]> {
	await world.settle(2)
	return NAMES.flatMap((who) => {
		const { files } = laptops[who].fs
		const [has, is] = [visible(files.keys()), vaultOf(who)]
		return [
			...is.filter((path) => !has.includes(path)).map((path) => `${path} is gone from ${who}'s laptop`),
			...has.filter((path) => !is.includes(path)).map((path) => `${who}'s laptop has ${path}`),
			...is.filter((path) => has.includes(path) && laptops[who].fs.text(path) !== contentOf(path)).map((path) => `${path} isn't as it was on ${who}'s laptop`)
		]
	})
}

/** What isn't as it is to be on a phone on which somebody joined anew, and all has synced. */
async function notJoined(phone: Phone, who: Name, left = NOTHING): Promise<string[]> {
	const faults = await atLaptops()
	const pairing = pairingOf(phone)
	if (pairing?.deviceName !== 'New phone' || pairing.device.personId !== laptops[who].info.personId) return [...faults, `the pairing is ${JSON.stringify([pairing?.deviceName, pairing?.device.personName])}`]
	return [...faults, ...(await notOnPhone(phone, who, left))]
}

/** What isn't as it is to be in the folder and the database of a phone that syncs as somebody. */
async function notOnPhone(phone: Phone, who: Name, left = NOTHING): Promise<string[]> {
	const faults: string[] = []
	const [here, is] = [visible(phone.disk.keys()), vaultOf(who)]
	faults.push(...is.filter((path) => !here.includes(path)).map((path) => `${path} isn't on the phone`), ...here.filter((path) => !is.includes(path)).map((path) => `the phone has ${path}`))
	faults.push(...is.filter((path) => !left.files.includes(path) && textOf(phone, path) !== contentOf(path)).map((path) => `${path} isn't on the phone as it was`))
	faults.push(...left.files.filter((path) => textOf(phone, path) === contentOf(path)).map((path) => `${path} came down whole`))
	const said = (all: Left['folders']) => all.map(({ path, mode }) => `${path} ${mode}`).sort().join(', ')
	const choices = (await databaseOf(phone).get<Left['folders']>('device-modes')) ?? []
	if (said(choices) !== said(left.folders)) faults.push(`what it keeps: ${said(choices)}`)
	if (textOf(phone, FOLDER_ID_FILE)?.trim() !== (await databaseOf(phone).get<string>(STORE_FOLDER))) faults.push("the database doesn't know the folder")
	return faults
}

/** The phone's pairing and database are those of a plugin from before folders had ids (up to 0.2.0). */
async function asBeforeIds(phone: Phone): Promise<Phone> {
	await databaseOf(phone).delete(STORE_FOLDER)
	phone.disk.delete(FOLDER_ID_FILE)
	return phone
}

const NEW_ID = 'NewFolder1234'
/** What the phone app's list of downloaded files begins with. */
const seedOf = async (code: string) => `${JSON.stringify({ v: 2, server: world.server.url, vault: world.vault, code: await seedCodeHash(code), made: 1 })}\n`
const joinFile = (code: string, { folders } = NOTHING) => JSON.stringify({ server: world.server.url, vault: world.vault, code, vaultName: 'Family', deviceName: 'New phone', folders })

/**
 * The folder is deleted, and somebody's vault installed there: the files that they keep are there, and the join file says what else they
 * chose. Pairing and database are still those of the deleted folder.
 * @param how.id - the folder's own, as the phone app writes one; null: none, as its earlier versions and the other ways to set a vault up
 */
function installed(phone: Phone, who: Name, code: string, how: { id?: string | null; left?: Left } = {}): Phone {
	const { id = NEW_ID, left = NOTHING } = how
	phone.disk.clear()
	if (id) put(phone, FOLDER_ID_FILE, id)
	for (const path of vaultOf(who)) if (!left.files.includes(path)) put(phone, path, contentOf(path))
	put(phone, JOIN_FILE, joinFile(code, left))
	return phone
}

/** The ways to find a vault that was installed again, by what says that it was. */
const AGAIN: [string, (who: Name, on: Name, code: string, left?: Left) => Promise<Phone>][] = [
	['its id says that it is new', async (who, on, code, left) => installed(copyOf(phones[on]), who, code, { left })],
	['it has no id', async (who, on, code, left) => installed(copyOf(phones[on]), who, code, { left, id: null })],
	['it has an id, and the database is from before them', async (who, on, code, left) => installed(await asBeforeIds(copyOf(phones[on])), who, code, { left })],
	['neither it nor the database has one', async (who, on, code, left) => installed(await asBeforeIds(copyOf(phones[on])), who, code, { left, id: null })]
]
/** Those of them that prove nothing. */
const NO_PROOF = AGAIN.slice(1)

const oldDevice = (who: Name) => pairingOf(phones[who])!.device.deviceId
const PAIRING = 'localStorage oxidian-sync-device'
const isJoined = (phone: Phone) => pairingOf(phone)?.deviceName === 'New phone'
const questions = (requests: string[]) => requests.filter((request) => /^GET \/join\/.*\/info$/.test(request)).length
const claims = (requests: string[]) => requests.filter((request) => request.startsWith('POST') && request.endsWith('/claim')).length
/** How many devices somebody has on the server. */
const devices = async (who: Name) => (await laptops.Arthur.engine.api.people()).devices.filter((d) => d.personId === laptops[who].info.personId && !d.revoked).length

/**
 * Obsidian ends right after each of its steps, from the first until some of the new pairing's own sync's, and is opened again: with localStorage as it
 * was at the end, and as it was before all this.
 * @param make - the phone, for a code of `who`'s
 * @param first - the first step that is of interest
 * @returns what was wrong at any time, for anybody
 */
async function endedAnywhere(make: (code: string) => Phone | Promise<Phone>, who: Name, first = (_steps: string[]) => 1): Promise<string[]> {
	const whole = open(await make(await deviceCode(who)))
	await until(() => isJoined(whole.phone) && !!whole.sync.engine, 20_000)
	await whole.synced()
	const faults = await notJoined(whole.phone, who)
	const steps = [...whole.steps]
	await closeAll()
	const paired = steps.lastIndexOf(PAIRING) + 1
	expect(steps.findIndex((step) => step.endsWith('/claim'))).toBeGreaterThan(-1)
	expect(paired).toBeGreaterThan(steps.findIndex((step) => step.endsWith('/claim')))

	for (const back of [false, true])
		for (let after = first(steps); after <= paired + 8; after++) {
			const at = `ended after step ${after}, "${steps[after - 1]}"${back ? ', the old pairing back' : ''}`
			const phone = await make(await deviceCode(who))
			const had = structuredClone(phone.local)
			const before = await devices(who)
			const killed = open(phone, after)
			await until(() => killed.dead, 30_000)
			await closeAll()
			faults.push(...(await atLaptops()).map((fault) => `${at}: ${fault}`))

			if (back) phone.local = had
			const next = open(phone)
			await until(() => isJoined(phone) && !!next.sync.engine, 20_000).catch(() => faults.push(`${at}, opened again: ${standText(next.sync.stand)}`))
			if (next.sync.engine) await next.synced()
			faults.push(...(await notJoined(phone, who)).map((fault) => `${at}, opened again: ${fault}`))
			const made = (await devices(who)) - before
			if (made !== 1) faults.push(`${at}: ${made} devices were made`)
			await closeAll()
			told.length = 0
		}
	expect(engines.most).toBe(1)
	return faults
}

describe('a vault installed again for the same person, where their earlier one was deleted', () => {
	const folders: [string, Left][] = [
		['files here and there', SINGLE],
		['a whole folder', FOLDER]
	]
	test.each(AGAIN.flatMap(([which, make]) => folders.map(([what, left]) => [which, what, make, left] as const)))(
		'joins anew with its join file: %s, and %s on demand. Nothing is deleted for anybody, and what the person chose is in place',
		async (_which, _what, make, left) => {
			const phone = await make('Basia', 'Basia', await deviceCode('Basia'), left)
			const before = structuredClone(databaseOf(phone).data)
			const obsidian = open(phone)
			await until(() => isJoined(phone), 60_000)
			await obsidian.synced()
			expect(await notJoined(phone, 'Basia', left)).toEqual([])
			// The old database is no pairing's any more, and is as it was.
			expect(storeOf(pairingOf(phone)!)).not.toBe(storeOf(pairingOf(phones.Basia)!))
			expect(phone.databases.get(storeOf(pairingOf(phones.Basia)!))!.data).toEqual(before)
			expect(textOf(phone, PAIRED_FILE)).toContain(laptops.Basia.info.personId)
			expect([engines.most, claims(obsidian.requests)]).toEqual([1, 1])
		}
	)

	test.each(NO_PROOF)('offline, where %s, nothing is touched, and the page says what is waited for; Oxidian can still be updated; back online it joins anew', async (_which, make) => {
		const phone = await make('Basia', 'Basia', await deviceCode('Basia'), SINGLE)
		const obsidian = open(phone)
		obsidian.offline = true
		await until(() => obsidian.sync.stand.kind === 'waits')
		expect(obsidian.sync.stand).toEqual({ kind: 'waits', problem: 'Failed to fetch' })
		expect(await obsidian.sync.changeOwnCode(async () => 'updated', true)).toBe('updated')
		// It asks again by itself, too.
		await until(() => questions(obsidian.requests) >= 2, 10_000)
		expect([obsidian.sync.stand.kind, obsidian.sync.engine === null, pairingOf(phone)!.device.deviceId]).toEqual(['waits', true, oldDevice('Basia')])
		expect(obsidian.steps).toEqual([])
		expect(obsidian.requests.length).toBe(questions(obsidian.requests))
		// It is said without the settings, once, and for as long as it is so.
		expect([told.length, [...onScreen]]).toEqual([1, [expect.stringContaining('Oxidian is waiting for your server (Failed to fetch)')]])

		// An update that is just being put in place is let finish first: sync looks at the files it writes.
		let written = () => {}
		const update = obsidian.sync.changeOwnCode(() => new Promise<void>((resolve) => (written = resolve)), true)
		obsidian.offline = false
		for (const event of ['online', 'visibilitychange', 'online']) obsidian.tell(event)
		await until(() => isJoined(phone), 20_000)
		await Bun.sleep(100)
		expect(obsidian.sync.engine === null).toBe(true)
		written()
		await update
		await obsidian.synced()
		expect([...onScreen].filter((words) => words.includes('waiting for your server'))).toEqual([])
		expect(await notJoined(phone, 'Basia', SINGLE)).toEqual([])
		expect([engines.most, claims(obsidian.requests)]).toEqual([1, 1])
	})

	test('a server that fails is no answer either: sync waits, and asks again by itself', async () => {
		const phone = await NO_PROOF[0][1]('Basia', 'Basia', await deviceCode('Basia'))
		const obsidian = open(phone)
		let failing = true
		obsidian.beforeRequest = (request) => {
			if (failing && request.endsWith('/info')) throw new TypeError('connection reset')
		}
		await until(() => obsidian.sync.stand.kind === 'waits')
		expect(obsidian.sync.engine).toBeNull()
		failing = false
		await until(() => isJoined(phone), 20_000)
		await obsidian.synced()
		expect(await notJoined(phone, 'Basia')).toEqual([])
	})

	test('joining fails, or is never answered: it hasn’t joined and says so, the old pairing never comes back, and the next start joins, as one device', async () => {
		for (const [, make] of AGAIN)
			for (const fails of [() => Promise.reject(new TypeError('Failed to fetch')), () => new Promise(() => {})]) {
				const phone = await make('Basia', 'Basia', await deviceCode('Basia'))
				const before = await devices('Basia')
				const obsidian = open(phone)
				obsidian.sync.claimMs = 300
				obsidian.beforeRequest = (request) => (request.endsWith('/claim') ? fails() : undefined)
				await until(() => told.some((words) => words.includes("couldn't join this vault by itself")), 20_000)
				expect([pairingOf(phone), obsidian.sync.engine, obsidian.sync.stand.kind]).toEqual([null, null, 'not-joined'])
				expect(standText(obsidian.sync.stand)).toContain("couldn't join this vault by itself")
				await closeAll()
				told.length = 0
				const next = open(phone)
				await until(() => isJoined(phone), 20_000)
				await next.synced()
				expect(await notJoined(phone, 'Basia')).toEqual([])
				expect((await devices('Basia')) - before).toBe(1)
				await closeAll()
			}
	})

	test('its code expired before Obsidian was opened: a folder that is new stays unjoined, and the person is told how to get a new link', async () => {
		const code = await deviceCode('Basia')
		const phone = installed(copyOf(phones.Basia), 'Basia', code, { left: SINGLE })
		await laptops.Arthur.engine.api.cancelInvite(code)
		const obsidian = open(phone)
		await until(() => told.length > 0, 20_000)
		expect(told).toEqual([expect.stringContaining('install it there again')])
		expect(standText(obsidian.sync.stand)).toContain('install it there again')
		const files = visible(phone.disk.keys())
		await closeAll()
		// The next start does no more, with the old pairing back too.
		for (const local of [phone.local, structuredClone(phones.Basia.local)]) {
			phone.local = local
			const next = open(phone)
			await until(() => told.length > 1, 20_000)
			expect([pairingOf(phone), next.sync.engine, visible(phone.disk.keys())]).toEqual([null, null, files])
			await closeAll()
			told.length = 1
		}
	})

	test('a link that leads nowhere: with Obsidian left open, the vault installed again meanwhile joins as the person comes back to it, or once it is online', async () => {
		for (const event of ['visibilitychange', 'online']) {
			const code = await deviceCode('Basia')
			const phone = installed(copyOf(phones.Basia), 'Basia', code)
			await laptops.Arthur.engine.api.cancelInvite(code)
			const obsidian = open(phone)
			await until(() => told.length > 0, 20_000)
			// As long as it's the same link, it is asked about each time, and told once.
			for (let times = 2; times < 4; times++) {
				obsidian.tell(event)
				await until(() => questions(obsidian.requests) === times, 10_000)
				await Bun.sleep(100)
			}
			expect([told.length, onScreen.size, pairingOf(phone)]).toEqual([1, 1, null])
			// (The app deletes the folder first: there is no file for a moment.)
			phone.disk.clear()
			obsidian.tell(event)
			await Bun.sleep(200)
			installed(phone, 'Basia', await deviceCode('Basia'), { id: 'NewerFolder12' })
			obsidian.tell(event)
			await until(() => isJoined(phone), 20_000)
			await obsidian.synced()
			expect(await notJoined(phone, 'Basia')).toEqual([])
			await closeAll()
			told.length = 0
			onScreen.clear()
		}
	})

	test.each(NO_PROOF)('its code expired before Obsidian was opened, where %s: the person is asked, and going on brings down what is missing', async (_which, make) => {
		const code = await deviceCode('Basia')
		const phone = await make('Basia', 'Basia', code, SINGLE)
		await laptops.Arthur.engine.api.cancelInvite(code)
		const obsidian = open(phone)
		await until(() => obsidian.sync.stand.kind === 'whose', 20_000)
		expect(obsidian.sync.stand).toEqual({ kind: 'whose', link: { is: 'dead' }, you: 'Basia' })
		expect([obsidian.steps, obsidian.sync.engine, told.length]).toEqual([[], null, 1])
		await obsidian.sync.goOn()
		await obsidian.synced()
		// (What the person chose in the join file is lost with its code.)
		expect([...(await atLaptops()), ...(await notOnPhone(phone, 'Basia'))]).toEqual([])
		expect([pairingOf(phone)!.device.deviceId, phone.disk.has(JOIN_FILE)]).toEqual([oldDevice('Basia'), false])
		await closeAll()
		// From now on the folder is its own.
		const next = open(phone)
		await next.synced()
		expect(questions(next.requests)).toBe(0)
	})

	test('Obsidian ends right after any one of its steps, where the folder is new: the next start joins, as the same device', async () => {
		expect(await endedAnywhere(async (code) => installed(copyOf(phones.Basia), 'Basia', code), 'Basia')).toEqual([])
	})

	test('Obsidian ends right after any one of its steps, where nothing says that it is: the next start joins, as the same device', async () => {
		expect(await endedAnywhere((code) => NO_PROOF[2][1]('Basia', 'Basia', code), 'Basia')).toEqual([])
	})

	test.each(['/info', '/claim'])('reloaded as the updater does it, once the old one has ended, as it asks for %s: the new one goes on from there', async (at) => {
		for (const [, make] of AGAIN) {
			const phone = await make('Basia', 'Basia', await deviceCode('Basia'))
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
			expect(await notJoined(phone, 'Basia')).toEqual([])
			expect(engines.most).toBe(1)
			expect(told.some((words) => words.includes('has been used'))).toBe(false)
			await closeAll()
		}
	})

	test.each(['/info', '/claim'])('reloaded with the old one not waited for, as it asks for %s: one engine in the folder in the end, never two, and it doesn’t say "Starting…" for good', async (at) => {
		for (const [, make] of AGAIN) {
			engines.most = 0
			const phone = await make('Basia', 'Basia', await deviceCode('Basia'))
			const before = await devices('Basia')
			const first = open(phone)
			let reloaded: PhoneObsidian | null = null
			first.beforeRequest = (request) => {
				if (reloaded || !request.endsWith(at)) return
				void first.unload()
				reloaded = open(phone)
			}
			await until(() => !!reloaded, 20_000)
			const next = reloaded as unknown as PhoneObsidian
			await until(() => !!next.sync.engine, 20_000)
			await next.synced()
			expect(first.sync.engine === null).toBe(true)
			expect([engines.most, next.sync.stand.kind]).toEqual([1, 'on'])
			expect(await notJoined(phone, 'Basia')).toEqual([])
			expect((await devices('Basia')) - before).toBe(1)
			await closeAll()
		}
	})

	test('the pairing of the join that was cut short is there at the new one’s start, or only comes during it: it starts all the same', async () => {
		// (The answer to the first one's claim is held back until the second one has looked, and found nobody paired.)
		const phone = installed(copyOf(phones.Basia), 'Basia', await deviceCode('Basia'))
		const first = open(phone)
		let [answer, asked] = [() => {}, 0]
		const held = new Promise<void>((resolve) => (answer = resolve))
		first.beforeRequest = (request) => (request.endsWith('/claim') ? (asked++, held) : undefined)
		await until(() => asked > 0, 20_000)
		void first.unload()
		const next = open(phone)
		next.beforeRequest = (request) => {
			if (!request.endsWith('/info')) return
			// (That one's requests are answered as this one's: only one Obsidian is open.)
			answer()
			return until(() => isJoined(phone), 20_000)
		}
		await until(() => !!next.sync.engine, 20_000)
		await next.synced()
		expect(claims(next.requests)).toBe(0)
		expect([engines.most, next.sync.stand.kind]).toEqual([1, 'on'])
		expect(await notJoined(phone, 'Basia')).toEqual([])
	})
})

describe('somebody else’s vault, installed where another person’s was deleted', () => {
	test('its id says that it is new: the phone joins as the new person, after whatever step Obsidian ends, and never syncs as the old one', async () => {
		const make = async (code: string) => {
			const phone = installed(copyOf(phones.Arthur), 'Basia', code)
			put(phone, SETUP_SEED_FILE, await seedOf(code))
			return phone
		}
		expect(await endedAnywhere(make, 'Basia')).toEqual([])
	})

	test('the claim’s answer is lost, or the code ran out, with the old pairing found again after: nothing of either ever reaches the other', async () => {
		for (const how of ['answer lost', 'expired'] as const) {
			const code = await deviceCode('Basia')
			const phone = installed(copyOf(phones.Arthur), 'Basia', code)
			const had = structuredClone(phone.local)
			if (how === 'expired') await laptops.Arthur.engine.api.cancelInvite(code)
			else {
				const obsidian = open(phone)
				await until(() => obsidian.steps.some((step) => step.endsWith('/claim')), 20_000)
				obsidian.dead = true
				await closeAll()
			}
			phone.local = had
			for (let start = 0; start < 2; start++) {
				const next = open(phone)
				if (how === 'expired') {
					await until(() => told.some((words) => words.includes('install it there again')), 20_000)
					await Bun.sleep(300)
					expect([next.sync.engine, pairingOf(phone)]).toEqual([null, null])
				} else {
					await next.synced()
					expect(await notJoined(phone, 'Basia')).toEqual([])
				}
				expect(await atLaptops()).toEqual([])
				await closeAll()
				told.length = 0
			}
		}
	})

	test.each(NO_PROOF)('nothing says whether it is new, as %s: nothing starts and nothing joins, the person is asked, and it stays so at every start', async (_which, make) => {
		for (const dead of [false, true]) {
			const code = await deviceCode('Basia')
			const phone = await make('Basia', 'Arthur', code)
			if (dead) await laptops.Arthur.engine.api.cancelInvite(code)
			const before = await devices('Basia')
			for (let start = 0; start < 2; start++) {
				const obsidian = open(phone)
				await until(() => obsidian.sync.stand.kind === 'whose', 20_000)
				for (const event of ['online', 'visibilitychange']) obsidian.tell(event)
				await Bun.sleep(300)
				expect(obsidian.sync.stand).toEqual({ kind: 'whose', link: dead ? { is: 'dead' } : { is: 'usable', person: 'Basia', vault: null }, you: 'Arthur' })
				expect([obsidian.steps, obsidian.requests.length - questions(obsidian.requests), obsidian.sync.engine]).toEqual([[], 0, null])
				// Said once, in both names, and never as something to do in this folder.
				expect(told).toEqual([expect.stringContaining('Go on as Arthur')])
				expect([...onScreen]).toEqual(told)
				expect(told[0]).toContain('in a new, empty folder')
				await closeAll()
				told.length = 0
				onScreen.clear()
			}
			expect(await atLaptops()).toEqual([])
			expect(await devices('Basia')).toBe(before)
		}
	})

	/** What the phone app writes, in its order, each a moment at which Obsidian may be opened. */
	const install = async (code: string, id: string | null): Promise<[string, string][]> => [
		...(id ? [[FOLDER_ID_FILE, id] as [string, string]] : []),
		[SETUP_SEED_FILE, await seedOf(code)],
		...vaultOf('Basia').map((path): [string, string] => [path, contentOf(path)]),
		[JOIN_FILE, joinFile(code)]
	]
	test.each([
		['with an id of its own', NEW_ID, false, 'joins'],
		['with no id', null, false, 'asks'],
		['with an id, the database being from before them', NEW_ID, true, 'asks'],
		['with no id, the database being from before them', null, true, 'asks']
	] as const)('an install that isn’t through, %s: nothing starts, whenever Obsidian is opened, and it goes on by itself once the join file is there', async (_which, id, isOld, then) => {
		const inOrder = (await install('any-code', id)).map(([path]) => path)
		const [listed, half, all] = [inOrder.indexOf(SETUP_SEED_FILE) + 1, 20, inOrder.length - 1]
		// (Without any id, a folder that is still empty is what old plugins left: only from the list of files on does it say what it is.)
		for (const so of isOld && !id ? [listed, half, all] : [...(id ? [1] : [0]), listed, half, all]) {
			const code = await deviceCode('Basia')
			const files = await install(code, id)
			const phone = copyOf(phones.Arthur)
			if (isOld) await asBeforeIds(phone)
			phone.disk.clear()
			for (const [path, text] of files.slice(0, so)) put(phone, path, text)
			const seen = so >= listed ? 'installing' : 'whose'
			for (let start = 0; start < 2; start++) {
				const obsidian = open(phone)
				await until(() => obsidian.sync.stand.kind === seen, 20_000)
				await Bun.sleep(100)
				expect({ so, steps: obsidian.steps, requests: obsidian.requests, engine: obsidian.sync.engine }).toEqual({ so, steps: [], requests: [], engine: null })
				expect([told.length, onScreen.size]).toEqual([1, 1])
				told.length = 0
				if (start === 0) onScreen.clear()
				if (start === 0) await closeAll()
			}
			expect(await atLaptops()).toEqual([])
			for (const [path, text] of files.slice(so)) put(phone, path, text)
			const [obsidian] = opened
			// (By itself, or as the person comes back from the app.)
			if (so !== all) obsidian.tell('visibilitychange')
			if (then === 'joins') {
				await until(() => isJoined(phone), 70_000)
				await obsidian.synced()
				expect(await notJoined(phone, 'Basia')).toEqual([])
				// (What stays is about something else: that she has no recovery link.)
				expect([...onScreen].filter((words) => words.includes('syncing'))).toEqual([])
				onScreen.clear()
			} else {
				await until(() => questions(obsidian.requests) > 0 && obsidian.sync.stand.kind === 'whose', 70_000)
				expect(obsidian.sync.stand).toEqual({ kind: 'whose', link: { is: 'usable', person: 'Basia', vault: null }, you: 'Arthur' })
				expect([obsidian.steps, claims(obsidian.requests)]).toEqual([[], 0])
				expect(await atLaptops()).toEqual([])
			}
			await closeAll()
			told.length = 0
		}
	})

	test('a link for somebody else in a person’s own folder that has lost its id: "Go on" keeps it theirs, after whatever step Obsidian ends', async () => {
		const make = async () => {
			const phone = await asBeforeIds(copyOf(phones.Arthur))
			put(phone, JOIN_FILE, joinFile(await deviceCode('Basia')))
			return phone
		}
		const goOn = async (obsidian: PhoneObsidian) => {
			await until(() => !!obsidian.sync.engine || obsidian.sync.stand.kind === 'whose', 20_000)
			await obsidian.sync.goOn()
		}
		const whole = open(await make())
		await goOn(whole)
		await whole.synced()
		expect([...(await atLaptops()), ...(await notOnPhone(whole.phone, 'Arthur'))]).toEqual([])
		const steps = [...whole.steps]
		await closeAll()
		const gone = steps.indexOf(`remove ${JOIN_FILE}`) + 1
		expect(gone).toBeGreaterThan(1)

		const faults: string[] = []
		for (let after = 1; after <= gone + 12; after++) {
			const at = `ended after step ${after}, "${steps[after - 1]}"`
			const phone = await make()
			const killed = open(phone, after)
			// RECOVER: a phone that died answers nobody.
			void goOn(killed).catch(() => {})
			await until(() => killed.dead, 30_000)
			await closeAll()
			const next = open(phone)
			await goOn(next)
			await next.synced()
			faults.push(...[...(await atLaptops()), ...(await notOnPhone(phone, 'Arthur'))].map((fault) => `${at}: ${fault}`))
			if (pairingOf(phone)!.device.deviceId !== oldDevice('Arthur')) faults.push(`${at}: it is another device`)
			await closeAll()
		}
		expect(faults).toEqual([])
	})

	test('an install that nobody goes on with: after an hour the person may say that the folder is this device’s, and it is', async () => {
		const phone = copyOf(phones.Arthur)
		for (const path of [FOLDER_ID_FILE, PAIRED_FILE]) phone.disk.delete(path)
		const write = async (ago: number) => phone.disk.set(SETUP_SEED_FILE, { bytes: new TextEncoder().encode(await seedOf('another-code')), mtime: Date.now() - ago })
		await write(50 * 60_000)
		const obsidian = open(phone)
		await until(() => obsidian.sync.stand.kind === 'installing', 20_000)
		await obsidian.sync.goOn()
		expect([obsidian.steps, obsidian.sync.engine, told.length]).toEqual([[], null, 1])
		await write(61 * 60_000)
		obsidian.tell('visibilitychange')
		await until(() => told.length === 2, 20_000)
		expect([obsidian.sync.stand, [...onScreen]]).toEqual([{ kind: 'installing', by: 'app', givenUp: true, you: 'Arthur' }, [expect.stringContaining('press "Go on as Arthur"')]])
		await obsidian.sync.goOn()
		await obsidian.synced()
		expect([...(await atLaptops()), ...(await notOnPhone(phone, 'Arthur'))]).toEqual([])
		expect(pairingOf(phone)!.device.deviceId).toBe(oldDevice('Arthur'))
	})

	test('unpaired, and joined as somebody else in the same folder: the pairing from before, found again, doesn’t sync there', async () => {
		const phone = copyOf(phones.Arthur)
		const had = structuredClone(phone.local)
		const obsidian = open(phone)
		await obsidian.synced()
		await obsidian.sync.unpair()
		for (const path of visible(phone.disk.keys())) phone.disk.delete(path)
		await obsidian.sync.join(linkOf(await deviceCode('Basia')), 'New phone')
		await obsidian.synced()
		expect(await notJoined(phone, 'Basia')).toEqual([])
		await closeAll()
		told.length = 0
		phone.local = had
		// (Its database was deleted. One that it shared with another vault, as long ago, wouldn't be.)
		for (const back of [false, true]) {
			if (back) phone.databases.set(storeOf(pairingOf(phones.Arthur)!), databaseOf(copyOf(phones.Arthur)))
			const next = open(phone)
			await until(() => next.sync.stand.kind === 'whose', 20_000)
			await Bun.sleep(300)
			expect([next.sync.stand, next.steps, next.sync.engine]).toEqual([{ kind: 'whose', link: { is: 'none' }, you: 'Arthur' }, [], null])
			await closeAll()
		}
	})
})

/** Sync looks at the whole vault, as it does once a minute. What it can't do says so by itself. */
const looksAtAll = (obsidian: PhoneObsidian) => obsidian.sync.engine!.syncNow().catch(() => {})
const commits = (requests: string[]) => requests.filter((request) => request.startsWith('POST') && request.endsWith('/commit')).length
/** What the person was told, but for the devices that the tests before this one made. */
const toldOfThis = () => told.filter((words) => !words.startsWith('Sync: a new device'))
/** Whom the folder says it is synced as. */
const marked = (phone: Phone) => (JSON.parse(textOf(phone, PAIRED_FILE) ?? '{}') as { person?: string }).person ?? null

describe('a vault folder that changes while Obsidian stays open', () => {
	const PERSONS = [
		['the same person’s, with files on demand', 'Basia', 'Basia', SINGLE],
		['somebody else’s', 'Basia', 'Arthur', NOTHING]
	] as const
	const LOOKED: [string, boolean | null][] = [
		['nobody looked', null],
		['Obsidian looked from behind the other app', false],
		['Obsidian, in front, had begun to fill the folder again', true]
	]
	const FOUND: [string, (obsidian: PhoneObsidian) => unknown][] = [
		['as the person comes back to it', (obsidian) => obsidian.tell('visibilitychange')],
		['as sync looks at the vault', looksAtAll],
		// (With no look at the vault before: the first thing it does is a commit.)
		['as a file is deleted', (obsidian) => {
			obsidian.phone.disk.delete('Notes/05.md')
			obsidian.sync.engine!.fileDeleted('Notes/05.md')
		}]
	]
	test.each(PERSONS.flatMap(([whose, who, on, left]) => LOOKED.flatMap(([meanwhile, seen]) => FOUND.map(([how, find]) => [whose, meanwhile, how, { who, on, left, seen, find }] as const))))(
		'deleted, and a vault installed there: %s. Until then %s; %s, it joins anew. Nothing is deleted for anybody, and nothing of one reaches the other',
		async (_whose, _meanwhile, _how, { who, on, left, seen, find }) => {
			const phone = copyOf(phones[on])
			const obsidian = open(phone)
			await obsidian.synced()
			PhoneObsidian.inFront = false
			phone.disk.clear()
			if (seen !== null) {
				PhoneObsidian.inFront = seen
				const { engine } = obsidian.sync
				await looksAtAll(obsidian)
				if (seen) await until(() => marked(phone) !== null && !!obsidian.sync.engine, 20_000)
				else {
					// (From behind, nothing is written into it: whoever emptied it may be about to put a vault there.)
					await Bun.sleep(300)
					expect([[...phone.disk.keys()], obsidian.sync.engine === engine]).toEqual([[], true])
				}
			}
			installed(phone, who, await deviceCode(who), { left })
			PhoneObsidian.inFront = true
			await find(obsidian)
			await until(() => isJoined(phone), 60_000)
			await obsidian.synced()
			// (The third way took a file from the new folder before that was this device's: it comes back.)
			expect(await notJoined(phone, who, left)).toEqual([])
			expect([engines.most, marked(phone)]).toEqual([1, laptops[who].info.personId])
			// One vault was let go of. No other device was made, and none was asked about.
			expect([claims(obsidian.requests), told.filter((words) => words.includes('Go on as'))]).toEqual([1, []])
		}
	)

	test('replaced while the server is out of reach: it is noticed all the same, sync ends, and it joins once the server is back', async () => {
		const phone = copyOf(phones.Arthur)
		const obsidian = open(phone)
		await obsidian.synced()
		obsidian.offline = true
		installed(phone, 'Basia', await deviceCode('Basia'))
		await looksAtAll(obsidian)
		await until(() => obsidian.sync.engine === null && pairingOf(phone) === null, 20_000)
		obsidian.offline = false
		obsidian.tell('online')
		// (Without an answer, a device that isn't in a vault asks in the join form, whose link the person uses.)
		await obsidian.sync.join(linkOf((JSON.parse(textOf(phone, JOIN_FILE)!) as { code: string }).code), 'New phone')
		await obsidian.synced()
		expect(await notJoined(phone, 'Basia')).toEqual([])
	})

	test('replaced just as sync has started there, and what goes with it hasn’t yet: it joins anew all the same', async () => {
		const phone = await asBeforeIds(copyOf(phones.Arthur))
		put(phone, JOIN_FILE, joinFile(await deviceCode('Basia')))
		const obsidian = open(phone)
		await until(() => obsidian.sync.stand.kind === 'whose', 20_000)
		const code = await deviceCode('Basia')
		const { bindings } = obsidian.sync as unknown as { bindings: { refresh(): Promise<void> } }
		const { refresh } = bindings
		bindings.refresh = async () => {
			bindings.refresh = refresh
			await until(() => marked(phone) !== null)
			installed(phone, 'Basia', code)
			await Bun.sleep(1_500)
		}
		await obsidian.sync.goOn()
		await until(() => isJoined(phone), 20_000)
		await obsidian.synced()
		expect([await notJoined(phone, 'Basia'), engines.most]).toEqual([[], 1])
	})

	test.each(['closed', 'open'])('what a note holds in somebody else’s folder never goes into the note of the same name, which needs no commit: %s', async (is) => {
		const phone = copyOf(phones.Arthur)
		const obsidian = open(phone)
		await obsidian.synced()
		const engine = obsidian.sync.engine!
		const note = is === 'open' ? (await engine.openNote('Notes/00.md'))! : null
		const closed: string[] = []
		note?.onClosed((reason) => void closed.push(reason))
		installed(phone, 'Basia', await deviceCode('Basia'))
		const hers = 'what Notes/00.md says\nand a line that is only on her phone yet\n'
		put(phone, 'Notes/00.md', hers)
		// (It doesn't join before this test is over.)
		obsidian.beforeRequest = (request) => (request.startsWith('GET /join/') ? new Promise(() => {}) : undefined)
		// What a view that shows it asks before it takes in what is on the disk.
		if (note) expect([await engine.mayTakeIn(note.fileId, hers, contentOf('Notes/00.md')), closed]).toEqual([false, ['put-over']])
		else engine.fileChanged('Notes/00.md')
		await until(() => questions(obsidian.requests) > 0, 20_000)
		expect(obsidian.sync.engine).toBeNull()
		expect(await atLaptops()).toEqual([])
	})

	test.each([
		['deleted, all that is in it', (phone: Phone) => phone.disk.clear()],
		['deleted, and Obsidian wrote its own settings into it since', (phone: Phone) => {
			phone.disk.clear()
			put(phone, '.obsidian/workspace.json', '{}')
		}],
		['with only Oxidian’s own folder deleted, and three notes with it', (phone: Phone) => {
			for (const path of [...phone.disk.keys()]) if (path.startsWith('.oxidian/') || NOTES.slice(3, 6).includes(path)) phone.disk.delete(path)
		}]
	])('%s: it is filled again, as the same device, nothing is deleted for anybody, and the next start asks nothing', async (_what, take) => {
		const phone = copyOf(phones.Basia)
		const obsidian = open(phone)
		await obsidian.synced()
		take(phone)
		for (const path of NOTES.slice(3, 6)) obsidian.sync.engine!.fileDeleted(path)
		await looksAtAll(obsidian)
		await until(() => !!obsidian.sync.engine && marked(phone) !== null, 20_000)
		await obsidian.synced()
		expect([...(await atLaptops()), ...(await notOnPhone(phone, 'Basia'))]).toEqual([])
		expect([obsidian.sync.stand, engines.most, marked(phone)]).toEqual([{ kind: 'on' }, 1, laptops.Basia.info.personId])
		await closeAll()
		told.length = 0

		const next = open(phone)
		await next.synced()
		expect([...(await atLaptops()), ...(await notOnPhone(phone, 'Basia'))]).toEqual([])
		expect([pairingOf(phone)!.device.deviceId, toldOfThis()]).toEqual([oldDevice('Basia'), []])
	})

	test('a folder replaced in the middle of a first sync: from that moment on, nothing more of the one person’s comes down into the other’s', async () => {
		for (const at of [0.2, 0.6]) {
			const phone = newPhone()
			put(phone, JOIN_FILE, joinFile(await deviceCode('Arthur')))
			const obsidian = open(phone)
			await until(() => visible(phone.disk.keys()).length > vaultOf('Arthur').length * at, 20_000)
			installed(phone, 'Basia', await deviceCode('Basia'))
			await until(() => pairingOf(phone)?.device.personId === laptops.Basia.info.personId, 60_000)
			await obsidian.synced()
			expect(await notJoined(phone, 'Basia')).toEqual([])
			await closeAll()
		}
	})

	test('its id written a moment after the rest of the folder: that is no folder without one', async () => {
		const phone = copyOf(phones.Basia)
		const obsidian = open(phone)
		await obsidian.synced()
		const { engine } = obsidian.sync
		const id = phone.disk.get(FOLDER_ID_FILE)!
		phone.disk.delete(FOLDER_ID_FILE)
		const looked = looksAtAll(obsidian)
		await Bun.sleep(400)
		phone.disk.set(FOLDER_ID_FILE, id)
		await looked
		await Bun.sleep(100)
		expect([obsidian.sync.engine === engine, toldOfThis(), await notOnPhone(phone, 'Basia')]).toEqual([true, [], []])
	})

	test('a stranger’s files in it, with no id and nothing that says who puts them there: nothing starts, and the person is asked', async () => {
		const phone = copyOf(phones.Arthur)
		const obsidian = open(phone)
		await obsidian.synced()
		const before = commits(obsidian.requests)
		phone.disk.clear()
		for (const path of ['Basia/plans.md', 'Basia/letters.md', NOTES[0]]) put(phone, path, 'hers alone\n')
		for (const path of ['Basia/plans.md', NOTES[0]]) obsidian.sync.engine!.fileChanged(path)
		await until(() => obsidian.sync.stand.kind === 'whose', 20_000)
		expect([obsidian.sync.stand, obsidian.sync.engine, commits(obsidian.requests)]).toEqual([{ kind: 'whose', link: { is: 'none' }, you: 'Arthur' }, null, before])
		expect([visible(phone.disk.keys()), marked(phone)]).toEqual([['Basia/letters.md', 'Basia/plans.md', NOTES[0]], null])
		expect(await atLaptops()).toEqual([])
	})

	test.each([40, 100, 200])('deleted file by file, its id first, one each %i ms: nothing of that goes for anybody else, and once it is over it is filled again', async (every) => {
		const phone = copyOf(phones.Basia)
		const obsidian = open(phone)
		await obsidian.synced()
		const files = [...phone.disk.keys()].sort((a, b) => Number(b.startsWith('.oxidian/')) - Number(a.startsWith('.oxidian/')) || a.localeCompare(b))
		for (const path of files) {
			phone.disk.delete(path)
			obsidian.sync.engine?.fileDeleted(path)
			if (path === FOLDER_ID_FILE) obsidian.tell('visibilitychange')
			if (!path.startsWith('.oxidian/')) await Bun.sleep(every)
		}
		expect(await atLaptops()).toEqual([])
		await until(() => !!obsidian.sync.engine && marked(phone) !== null, 20_000)
		await obsidian.synced()
		expect([...(await atLaptops()), ...(await notOnPhone(phone, 'Basia'))]).toEqual([])
		expect([obsidian.sync.stand, engines.most]).toEqual([{ kind: 'on' }, 1])
	})

	test.each([
		['just before sync looks at it', false],
		['just as sync has started there', true]
	])('replaced %s, by somebody else’s, with a join file or without: it is never taken for this pairing’s', async (_when, isAfter) => {
		const { start } = SyncEngine.prototype
		try {
			for (const withFile of [true, false]) {
				const phone = copyOf(phones.Arthur)
				const code = await deviceCode('Basia')
				let isDone = false
				const replace = () => {
					isDone = true
					installed(phone, 'Basia', code)
					if (!withFile) phone.disk.delete(JOIN_FILE)
				}
				SyncEngine.prototype.start = async function () {
					if (!isDone && !isAfter) replace()
					await start.call(this)
					if (!isDone) replace()
				}
				const obsidian = open(phone)
				await until(() => isDone, 20_000)
				await until(() => (withFile ? isJoined(phone) : obsidian.sync.stand.kind === 'whose'), 20_000)
				if (withFile) await obsidian.synced()
				expect(withFile ? await notJoined(phone, 'Basia') : [...(await atLaptops()), marked(phone)]).toEqual(withFile ? [] : [null])
				expect(engines.most).toBe(1)
				await closeAll()
				told.length = 0
			}
		} finally {
			SyncEngine.prototype.start = start
		}
	})

	test('replaced as sync looks through a folder that has no id yet, as old plugins left it: that one’s id isn’t written over', async () => {
		const phone = await asBeforeIds(copyOf(phones.Arthur))
		phone.disk.delete(PAIRED_FILE)
		const code = await deviceCode('Basia')
		const obsidian = open(phone)
		const { adapter } = (obsidian.plugin.app as { vault: { adapter: { list(dir: string): Promise<unknown> } } }).vault
		const { list } = adapter
		adapter.list = async (dir) => {
			adapter.list = list
			const listed = await list(dir)
			installed(phone, 'Basia', code)
			return listed
		}
		await until(() => obsidian.sync.stand.kind === 'whose', 20_000)
		expect([textOf(phone, FOLDER_ID_FILE), marked(phone), obsidian.sync.engine]).toEqual([NEW_ID, null, null])
		expect([await atLaptops(), pairingOf(phone)!.device.deviceId]).toEqual([[], oldDevice('Arthur')])
	})

	test('Oxidian switched off while its sync is still ending for that: it begins nothing any more, as its next instance is at work by then', async () => {
		for (const how of ['another folder', 'no id'] as const) {
			const phone = copyOf(phones.Basia)
			const obsidian = open(phone)
			await obsidian.synced()
			const engine = obsidian.sync.engine!
			const { stop } = engine
			engine.stop = async () => {
				await stop.call(engine)
				await Bun.sleep(300)
			}
			if (how === 'no id') for (const path of [FOLDER_ID_FILE, PAIRED_FILE]) phone.disk.delete(path)
			else installed(phone, 'Basia', await deviceCode('Basia'))
			const inner = obsidian.sync as unknown as { stops: number }
			const before = inner.stops
			void looksAtAll(obsidian)
			await until(() => inner.stops > before, 20_000)
			await obsidian.unload()
			const [steps, files] = [obsidian.steps.length, [...phone.disk.keys()]]
			await Bun.sleep(how === 'no id' ? 3_500 : 1_000)
			expect([how, obsidian.sync.engine, engines.atWork.size, obsidian.steps.length - steps]).toEqual([how, null, 0, 0])
			expect([[...phone.disk.keys()], pairingOf(phone)?.device.deviceId]).toEqual([files, oldDevice('Basia')])
			await closeAll()
		}
	})

	test.each(['its new id can’t be written', 'what is there can’t be read'])('where %s: the page says that sync is off, why, and that it is tried again, which it is', async (what) => {
		const phone = copyOf(phones.Basia)
		const obsidian = open(phone)
		await obsidian.synced()
		const isRead = what.includes('read')
		const engine = obsidian.sync.engine!
		const { stop } = engine
		engine.stop = async () => {
			await stop.call(engine)
			await Bun.sleep(300)
		}
		const inner = obsidian.sync as unknown as { stops: number }
		const before = inner.stops
		if (isRead) installed(phone, 'Basia', await deviceCode('Basia'))
		else {
			for (const path of [FOLDER_ID_FILE, PAIRED_FILE]) phone.disk.delete(path)
			obsidian.locked.add(`write ${FOLDER_ID_FILE}`)
		}
		void looksAtAll(obsidian)
		await until(() => inner.stops > before, 20_000)
		if (isRead) obsidian.unreadable.add(FOLDER_ID_FILE)
		await until(() => obsidian.sync.stand.kind === 'not-started', 20_000)
		expect(obsidian.sync.stand).toEqual({ kind: 'not-started', problem: 'EBUSY: resource busy or locked', isTriedAgain: true })
		expect(told.filter((words) => words.startsWith('Oxidian:'))).toEqual(['Oxidian: sync could not start (EBUSY: resource busy or locked). It tries again by itself.'])
		obsidian.locked.clear()
		obsidian.unreadable.clear()
		await until(() => !!obsidian.sync.engine && (!isRead || isJoined(phone)), 30_000)
		await obsidian.synced()
		expect([...(await atLaptops()), ...(await notOnPhone(phone, 'Basia'))]).toEqual([])
		expect([obsidian.sync.stand, engines.most]).toEqual([{ kind: 'on' }, 1])
	})

	test('as the person comes back to it, the folder is looked at before anything is asked of the server', async () => {
		const phone = copyOf(phones.Arthur)
		const obsidian = open(phone)
		await obsidian.synced()
		installed(phone, 'Basia', await deviceCode('Basia'))
		const before = obsidian.requests.length
		obsidian.tell('visibilitychange')
		await until(() => questions(obsidian.requests) > 0, 20_000)
		// (It may have joined by now.)
		expect(obsidian.requests.slice(before)[0]).toEndWith('/info')
		await until(() => isJoined(phone), 20_000)
		await obsidian.synced()
		expect(await notJoined(phone, 'Basia')).toEqual([])
	})

	test('its id taken away again and again: sync doesn’t start over for ever. The person is asked, and goes on', async () => {
		const phone = copyOf(phones.Basia)
		const obsidian = open(phone)
		let starts = 0
		for (; obsidian.sync.stand.kind !== 'whose' && starts < 9; starts++) {
			await obsidian.synced()
			for (const path of [FOLDER_ID_FILE, PAIRED_FILE]) phone.disk.delete(path)
			const { engine } = obsidian.sync
			await looksAtAll(obsidian)
			await until(() => obsidian.sync.stand.kind === 'whose' || (!!obsidian.sync.engine && obsidian.sync.engine !== engine), 20_000)
		}
		expect([starts, obsidian.sync.stand]).toEqual([4, { kind: 'whose', link: { is: 'none' }, you: 'Basia' }])
		await obsidian.sync.goOn()
		await obsidian.synced()
		expect([...(await atLaptops()), ...(await notOnPhone(phone, 'Basia'))]).toEqual([])
	})

	test('a disk that gives no answer about the id says nothing: sync isn’t stopped for that, and sends nothing until it is read', async () => {
		const phone = copyOf(phones.Basia)
		const obsidian = open(phone)
		await obsidian.synced()
		const { engine } = obsidian.sync
		const [note, before] = [phone.disk.get('Notes/07.md')!, commits(obsidian.requests)]
		obsidian.unreadable.add(FOLDER_ID_FILE)
		phone.disk.delete('Notes/07.md')
		engine!.fileDeleted('Notes/07.md')
		obsidian.tell('visibilitychange')
		await looksAtAll(obsidian)
		await Bun.sleep(1_500)
		await looksAtAll(obsidian)
		expect([obsidian.sync.engine === engine, commits(obsidian.requests), toldOfThis()]).toEqual([true, before, []])
		expect(await atLaptops()).toEqual([])

		phone.disk.set('Notes/07.md', note)
		obsidian.unreadable.clear()
		await obsidian.synced()
		expect([obsidian.sync.engine === engine, obsidian.sync.stand, await notOnPhone(phone, 'Basia')]).toEqual([true, { kind: 'on' }, []])
	})

	test('a vault put on top of another person’s, whose files are still there: nothing is sent, and the person is asked, with a pairing or without', async () => {
		for (const without of [false, true]) {
			const phone = copyOf(phones.Arthur)
			put(phone, JOIN_FILE, joinFile(await deviceCode('Basia')))
			if (without) {
				phone.local.clear()
				phone.databases.clear()
			} else put(phone, FOLDER_ID_FILE, NEW_ID)
			const before = await devices('Basia')
			const obsidian = open(phone)
			await until(() => told.length > 0, 20_000)
			await Bun.sleep(300)
			expect([obsidian.sync.engine, claims(obsidian.requests), pairingOf(phone)?.device.deviceId ?? null]).toEqual([null, 0, without ? null : oldDevice('Arthur')])
			expect(told).toEqual([expect.stringMatching(without ? /^Oxidian doesn't join by itself here: this vault's join link is for Basia, .*synced as somebody else.*install it there again/ : /for Basia, .*Go on as Arthur/)])
			expect([await atLaptops(), await devices('Basia')]).toEqual([[], before])
			await closeAll()
			told.length = 0
			onScreen.clear()
		}
		// With a link for the very person whose it was, it joins by itself.
		const phone = copyOf(phones.Arthur)
		phone.local.clear()
		phone.databases.clear()
		put(phone, JOIN_FILE, joinFile(await deviceCode('Arthur')))
		const obsidian = open(phone)
		await until(() => isJoined(phone), 20_000)
		await obsidian.synced()
		expect(await notJoined(phone, 'Arthur')).toEqual([])
	})
})

test('a copy of the folder, opened as a vault of its own while the join may still get lost: it is not that device, and says what to do', async () => {
	const phone = newPhone()
	put(phone, JOIN_FILE, joinFile(await deviceCode('Basia')))
	const first = open(phone)
	await until(() => isJoined(phone), 20_000)
	await first.synced()
	await closeAll()
	const before = await devices('Basia')
	told.length = 0

	const copy = folderCopied(phone)
	const second = open(copy)
	await until(() => told.length > 0, 20_000)
	await Bun.sleep(300)
	expect([pairingOf(copy), second.sync.engine, told]).toEqual([null, null, [expect.stringContaining("This vault's join link has been used or has expired")]])
	expect(await devices('Basia')).toBe(before)
	await closeAll()
	// (The first one goes on as it was, also where its pairing got lost: the keys are still its own.)
	phone.local.clear()
	const again = open(phone)
	await until(() => isJoined(phone), 20_000)
	await again.synced()
	expect([await notJoined(phone, 'Basia'), await devices('Basia')]).toEqual([[], before])
})

test('a join file that came with another folder, just as the pairing before counts as safe: it stays, and this device joins with it', async () => {
	PhoneObsidian.settlesMs = 5_000
	const phone = newPhone()
	put(phone, JOIN_FILE, joinFile(await deviceCode('Arthur')))
	const obsidian = open(phone)
	await until(() => isJoined(phone), 20_000)
	const joined = Date.now()
	await obsidian.synced()
	expect(textOf(phone, JOIN_FILE)).not.toBeNull()
	installed(phone, 'Basia', await deviceCode('Basia'))
	const file = textOf(phone, JOIN_FILE)
	await Bun.sleep(joined + 6_000 - Date.now())
	expect([textOf(phone, JOIN_FILE), pairingOf(phone)!.device.personId]).toEqual([file, laptops.Arthur.info.personId])
	obsidian.tell('visibilitychange')
	await until(() => pairingOf(phone)?.device.personId === laptops.Basia.info.personId, 20_000)
	await obsidian.synced()
	expect(await notJoined(phone, 'Basia')).toEqual([])
})

test('a pairing from before each had a database of its own, whose database another vault of the same person took: it isn’t asked whose the folder is', async () => {
	const phone = await asBeforeIds(copyOf(phones.Basia))
	const { store: name, ...old } = pairingOf(phone)!
	const [[key]] = [...phone.local].filter(([, value]) => (value as { store?: string } | null)?.store === name)
	phone.local.set(key, old)
	phone.disk.delete(PAIRED_FILE)
	const shared = phone.databases.get(name!)!
	phone.databases.delete(name!)
	await shared.set(STORE_DEVICE, 'another-device')
	await shared.set(STORE_FOLDER, 'Another-folder')
	phone.databases.set(storeOf(old), shared)
	const obsidian = open(phone)
	await until(() => !!obsidian.sync.engine || obsidian.sync.stand.kind === 'whose', 20_000)
	await obsidian.synced()
	expect([obsidian.sync.stand, pairingOf(phone)!.device.deviceId]).toEqual([{ kind: 'on' }, oldDevice('Basia')])
	expect([...(await atLaptops()), ...(await notOnPhone(phone, 'Basia'))]).toEqual([])
	expect(await shared.get<string>(STORE_FOLDER)).toBe('Another-folder')
})

describe('a device that the server took out of the vault', () => {
	/** A phone of somebody's that was removed, in its own folder, with a join file. */
	const removed = async (who: Name, code: string) => {
		const phone = await joinedPhone(who)
		await laptops.Arthur.engine.api.revokeDevice(pairingOf(phone)!.device.deviceId)
		put(phone, JOIN_FILE, joinFile(code))
		return phone
	}

	test('joins again by itself with a link for its own person, after whatever step Obsidian ends', async () => {
		// (Not yet the steps of the old pairing's start: it is refused before it changes anything.)
		const faults = await endedAnywhere((code) => removed('Basia', code), 'Basia', (steps) => Math.max(1, steps.indexOf(`${PAIRING} gone`)))
		expect(faults).toEqual([])
	})

	test('never with one for somebody else: the person is told where to use it, and the page goes on saying that this device was removed', async () => {
		const phone = await removed('Arthur', await deviceCode('Basia'))
		const { deviceId } = pairingOf(phone)!.device
		const before = await devices('Basia')
		for (let start = 0; start < 2; start++) {
			const obsidian = open(phone)
			await until(() => told.some((words) => words.includes('is for Basia')), 20_000)
			// (The page says so a moment after.)
			await until(() => obsidian.sync.stand.kind === 'off', 20_000)
			expect(told).toContain(`Oxidian: ${elsewhereText({ person: 'Basia', vault: null })}`)
			expect([claims(obsidian.requests), pairingOf(phone)!.device.deviceId, phone.disk.has(JOIN_FILE)]).toEqual([0, deviceId, true])
			await closeAll()
			told.length = 0
		}
		expect(await devices('Basia')).toBe(before)
	})
})

test('a vault on a phone that has never joined one: when its server can’t be reached, the page goes on saying why nothing syncs', async () => {
	const phone = newPhone()
	put(phone, JOIN_FILE, joinFile(await deviceCode('Basia')))
	const obsidian = open(phone)
	obsidian.offline = true
	await until(() => told.length > 0)
	expect(standText(obsidian.sync.stand)).toContain("Oxidian couldn't reach this vault's server")
})

describe('a pairing that is this folder’s', () => {
	/** A code that a device of its person has used already. */
	const usedCode = async () => {
		const code = await deviceCode('Basia')
		await claimInvite(realFetch, world.server.url, world.vault, { code, deviceName: 'Other device' }, keysFrom(await generateKeys()))
		return code
	}

	test('starts as ever with no join file, also as a plugin from before folder ids left it: nobody is asked about a code', async () => {
		for (const phone of [copyOf(phones.Basia), await asBeforeIds(copyOf(phones.Basia))]) {
			const obsidian = open(phone)
			await obsidian.synced()
			expect([questions(obsidian.requests), pairingOf(phone)!.device.deviceId]).toEqual([0, oldDevice('Basia')])
			expect(await notOnPhone(phone, 'Basia')).toEqual([])
			await closeAll()
		}
	})

	/** What becomes of a healthy folder's ids: Android clears databases, and people delete files they don't know. */
	const LOST: [string, (phone: Phone) => unknown][] = [
		['the database is gone', (phone) => phone.databases.clear()],
		['the folder’s id is gone', (phone) => phone.disk.delete(FOLDER_ID_FILE)],
		['both are', (phone) => (phone.databases.clear(), phone.disk.delete(FOLDER_ID_FILE))],
		['the folder has another', (phone) => put(phone, FOLDER_ID_FILE, 'AnotherFolder12')],
		['the database knows none', (phone) => databaseOf(phone).delete(STORE_FOLDER)],
		['neither has one', asBeforeIds]
	]
	test.each(LOST)('starts where %s, as the folder says itself whose it is. What is missing in it comes back, and nothing is deleted', async (_what, lose) => {
		for (const missing of [[], [...NOTES.slice(0, 5), diaryOf('Basia')]]) {
			const phone = copyOf(phones.Basia)
			await lose(phone)
			for (const path of missing) phone.disk.delete(path)
			const obsidian = open(phone)
			await obsidian.synced()
			await Bun.sleep(500)
			await obsidian.synced()
			expect([...(await atLaptops()), ...(await notOnPhone(phone, 'Basia'))]).toEqual([])
			expect([questions(obsidian.requests), pairingOf(phone)!.device.deviceId, obsidian.sync.stand.kind]).toEqual([0, oldDevice('Basia'), 'on'])
			await closeAll()
			// From then on they know each other.
			const next = open(phone)
			await next.synced()
			expect(told.filter((words) => words.includes('Nothing was deleted')).length).toBeLessThanOrEqual(1)
			await closeAll()
			told.length = 0
			onScreen.clear()
		}
	})

	test.each(LOST.slice(0, 5))('doesn’t start where %s, and the folder says nothing of whose it is, or says somebody else’s: the person is asked', async (_what, lose) => {
		for (const says of [null, 'Arthur'] as const) {
			const phone = copyOf(phones.Basia)
			await lose(phone)
			const marker = textOf(phones.Arthur, PAIRED_FILE)!
			if (says) put(phone, PAIRED_FILE, marker)
			else phone.disk.delete(PAIRED_FILE)
			// (With nothing left to go by it starts, as after the setup program.)
			const nothing = !says && !phone.disk.has(FOLDER_ID_FILE) && !phone.databases.size
			const obsidian = open(phone)
			if (nothing) {
				await obsidian.synced()
				expect(await notOnPhone(phone, 'Basia')).toEqual([])
			} else {
				await until(() => obsidian.sync.stand.kind === 'whose', 20_000)
				expect([obsidian.steps, obsidian.sync.engine, onScreen.size]).toEqual([[], null, 1])
			}
			await closeAll()
			told.length = 0
			onScreen.clear()
		}
	})

	test('starts whatever join file lies in it, offline too. That goes once the server has let the device in, and if it is held by another program, sync goes on all the same', async () => {
		for (const code of [await usedCode(), await deviceCode('Basia'), await deviceCode('Arthur'), await laptops.Arthur.engine.api.invite('person')])
			for (const isLocked of [false, true]) {
				const phone = copyOf(phones.Basia)
				put(phone, JOIN_FILE, joinFile(code))
				const obsidian = open(phone)
				if (isLocked) obsidian.locked.add(JOIN_FILE)
				obsidian.offline = true
				await until(() => !!obsidian.sync.engine)
				await Bun.sleep(100)
				expect(phone.disk.has(JOIN_FILE)).toBe(true)
				obsidian.offline = false
				await obsidian.synced()
				await until(() => phone.disk.has(JOIN_FILE) === isLocked)
				expect([questions(obsidian.requests), claims(obsidian.requests), pairingOf(phone)!.device.deviceId]).toEqual([0, 0, oldDevice('Basia')])
				expect(await notOnPhone(phone, 'Basia')).toEqual([])
				await closeAll()
			}
	})

	test('a pairing made by hand is the folder’s from its first moment: whatever step Obsidian ends after, the next start syncs with it, or says that nobody joined', async () => {
		const whole = open(newPhone())
		await whole.sync.join(linkOf(await deviceCode('Basia')), 'New phone')
		const steps = [...whole.steps]
		await closeAll()
		const paired = steps.lastIndexOf(PAIRING) + 1
		expect(paired).toBeGreaterThan(1)
		for (let after = 1; after <= paired + 4; after++) {
			const phone = newPhone()
			const killed = open(phone, after)
			// RECOVER: a phone that died answers nobody.
			void killed.sync.join(linkOf(await deviceCode('Basia')), 'New phone').catch(() => {})
			await until(() => killed.dead, 20_000)
			await closeAll()
			const next = open(phone)
			if (after >= paired) await next.synced()
			else await Bun.sleep(100)
			expect({ after, step: steps[after - 1], stand: next.sync.stand.kind }).toEqual({ after, step: steps[after - 1], stand: after < paired ? 'not-joined' : 'on' })
			await closeAll()
		}
	})

	test('a new pairing leaves its join file for as long as it may still get lost, and the next starts ask nobody about it; then the file and the keys go', async () => {
		const keys = (phone: Phone) => phone.databases.get('oxidian-joining')?.data.size ?? 0
		const phone = newPhone()
		put(phone, JOIN_FILE, joinFile(await deviceCode('Basia')))
		for (let start = 0; start < 2; start++) {
			const obsidian = open(phone)
			await until(() => isJoined(phone), 20_000)
			await obsidian.synced()
			await Bun.sleep(100)
			expect([phone.disk.has(JOIN_FILE), keys(phone), questions(obsidian.requests), claims(obsidian.requests)]).toEqual([true, 1, start ? 0 : 1, start ? 0 : 1])
			await closeAll()
		}
		// By itself, too, while Obsidian stays open.
		const { at } = [...phone.databases.get('oxidian-joining')!.data.values()][0] as { at: number }
		PhoneObsidian.settlesMs = Date.now() - at + 4_000
		const obsidian = open(phone)
		await until(() => !!obsidian.sync.engine?.connected, 20_000)
		await Bun.sleep(100)
		expect([phone.disk.has(JOIN_FILE), keys(phone)]).toEqual([true, 1])
		await until(() => !phone.disk.has(JOIN_FILE) && keys(phone) === 0, 20_000)
		expect(await notJoined(phone, 'Basia')).toEqual([])
	})
})
